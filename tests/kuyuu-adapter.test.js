const assert = require('node:assert/strict');
const test = require('node:test');
const { env, load, settle } = require('./_audit-harness.js');

const paperSelector = '#infoTasktype';
const scoreSelector = '#scorePanel table.plg-score-table tr.key-tr input[type="text"]';
const submitSelector = '#scorePanel a[btntype="submit"]';
const confirmSelector = '.plg-dialog button[key="ok"]';

function setup() {
    const fixture = env();
    const { sb, state } = fixture;
    let now = 0;
    const timers = [];
    const paper = { textContent: '正常卷：5580018' };
    const events = [];
    class ScoreInput {
        isConnected = true;
        #value = '';
        get value() { return this.#value; }
        set value(value) { this.#value = String(value); }
        closest() { return null; }
        getAttribute() { return '0,1,2,3,4'; }
        dispatchEvent(event) { events.push(event.type); }
    }
    const input = new ScoreInput();
    const createButton = () => ({
        offsetParent: {}, isConnected: true, disabled: false, clicks: 0,
        click() { this.clicks++; },
    });
    const submit = createButton();
    const confirm = createButton();
    const location = { hostname: 'www.kuyuu.cn', pathname: '/read/read', search: '?examid=120&itemid=4' };
    let dialogButtons = [];
    sb.location = location;
    sb.HTMLInputElement = ScoreInput;
    sb.KeyboardEvent = sb.Event = class { constructor(type) { this.type = type; } };
    sb.setTimeout = (callback, delay) => { timers.push({ callback, at: now + delay }); };
    sb.document.querySelector = selector => {
        if (selector === paperSelector) return paper;
        if (selector === submitSelector) return submit;
        return null;
    };
    sb.document.querySelectorAll = selector => {
        if (selector === scoreSelector) return [input];
        if (selector === confirmSelector) return dialogButtons;
        return [];
    };
    load(fixture, 'src/adapters/kuyuu/selectors.js');
    load(fixture, 'src/adapters/kuyuu/adapter.js');
    const nextTimer = () => {
        timers.sort((a, b) => a.at - b.at);
        const timer = timers.shift();
        now = timer.at;
        return timer.callback();
    };
    return {
        adapter: sb.__AI_MARKER_ADAPTER__, input, events, state, location, paper, submit, confirm, nextTimer,
        showDialog(buttons = [confirm]) { dialogButtons = buttons; },
        async finishTimers() {
            while (timers.length) {
                nextTimer();
                await settle();
            }
        },
    };
}

test('Kuyuu fills a score without a guard and confirms a delayed dialog once', async () => {
    const f = setup();
    assert.equal(f.adapter.fillScores([0]), true);
    assert.equal(f.input.value, '0');
    assert.deepEqual(f.events, ['input', 'change', 'blur', 'keyup']);
    await f.nextTimer();
    f.showDialog();
    await f.finishTimers();
    assert.equal(f.confirm.clicks, 1);
});

test('Kuyuu checks the original paper, task, pause state, and abort signal before confirming', async t => {
    const changes = {
        'paper changed': f => { f.paper.textContent = '正常卷：5580019'; },
        'question changed': f => { f.location.search = '?examid=120&itemid=5'; },
        'paper identity missing': f => { f.paper.textContent = '加载中'; },
        'grading paused': f => { f.state.isPaused = true; },
        'countdown paused': f => { f.state.countdownPaused = true; },
        'grading canceled': f => { f.state.abortController.abort(); },
    };
    for (const [name, change] of Object.entries(changes)) {
        await t.test(name, async () => {
            const f = setup();
            f.state.abortController = new AbortController();
            assert.equal(f.adapter.fillScores([3]), true);
            f.showDialog();
            change(f);
            await f.finishTimers();
            assert.equal(f.confirm.clicks, 0);
        });
    }
});

test('Kuyuu rechecks the original paper after an asynchronous submission guard', async () => {
    const f = setup();
    let resolveVerification;
    const verification = new Promise(resolve => { resolveVerification = resolve; });
    let calls = 0;
    const submission = f.adapter.submitGrade({
        isCurrent: () => true,
        verify() { calls++; return verification; },
    });
    assert.equal(f.submit.clicks, 1);
    f.showDialog();
    f.nextTimer();
    await settle();
    assert.equal(calls, 1);
    f.paper.textContent = '正常卷：5580019';
    resolveVerification(true);
    await f.finishTimers();
    assert.equal(await submission, true);
    assert.equal(f.confirm.clicks, 0);
});

test('Kuyuu uses one current guard when filling and submitting the same paper', async () => {
    const f = setup();
    assert.equal(f.adapter.fillScores([3]), true);
    f.state.countdownPaused = true;
    let calls = 0;
    const guard = { confirmedByUser: true, verify() { calls++; return true; } };
    let completed = false;
    const submission = f.adapter.submitGrade(guard).then(accepted => {
        completed = true;
        f.state.isPaused = true;
        return accepted;
    });
    await settle();
    assert.equal(completed, false);
    f.showDialog();
    await f.finishTimers();
    assert.equal(await submission, true);
    assert.equal(f.submit.clicks, 1);
    assert.equal(f.confirm.clicks, 1);
    assert.equal(calls, 1);
});

test('Kuyuu reports a pending confirmation as unsuccessful when the running session is paused', async () => {
    const f = setup();
    const submission = f.adapter.submitGrade();
    f.showDialog();
    f.state.isPaused = true;
    await f.finishTimers();
    assert.equal(await submission, false);
    assert.equal(f.confirm.clicks, 0);
});

test('Kuyuu rejects ambiguous native confirmation buttons', async () => {
    const f = setup();
    const anotherButton = { ...f.confirm };
    const submission = f.adapter.submitGrade();
    f.showDialog([f.confirm, anotherButton]);
    await f.finishTimers();
    assert.equal(await submission, false);
    assert.equal(f.confirm.clicks, 0);
    assert.equal(anotherButton.clicks, 0);
});

test('Kuyuu rejects a missing target, invalid scores, and an aborted submit before writing or clicking', async () => {
    const f = setup();
    assert.equal(f.adapter.fillScores([2, 3]), false);
    assert.equal(f.adapter.fillScores([NaN]), false);
    f.paper.textContent = '';
    assert.equal(f.adapter.fillScores([3]), false);
    f.paper.textContent = '正常卷：5580018';
    const controller = new AbortController();
    controller.abort();
    assert.equal(await f.adapter.submitGrade({ signal: controller.signal }), false);
    assert.deepEqual(f.events, []);
    assert.equal(f.input.value, '');
    assert.equal(f.submit.clicks, 0);
    assert.equal(f.confirm.clicks, 0);
});

test('Kuyuu detects a paper change that happened before the next-paper wait began', async () => {
    const f = setup();
    const paperId = f.adapter.getPaperIdentity();
    f.paper.textContent = '正常卷：5580019';
    assert.equal(await f.adapter.waitForNextPaper(null, { paperId, taskId: f.adapter.getTaskIdentifier() }), true);
});
