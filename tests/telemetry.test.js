const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const read = name => readFileSync(path.join(__dirname, '../src/core', name), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

function setup({ channel = 'preview', fail = false } = {}) {
    const calls = [], values = new Map(), timeouts = new Map(), intervals = new Map();
    const secret = 'sk-private-provider-secret';
    let id = 0, timer = 0, pageHide, proof = '';
    const create = vm.runInNewContext(read('runtime.js') + '\n' + read('telemetry.js') + '\ncreateGradingTelemetry', {
        SCRIPT_CONFIG: { VERSION: '1.21.43.38', CHANNEL: 'stable' },
        URL, ProviderManager: { getProvider: () => ({ endpoint: 'https://vendor.example/v1/key', apiKey: secret }) },
        setTimeout(callback, delay) { const key = ++timer; timeouts.set(key, { callback, delay }); return key; },
        clearTimeout(key) { timeouts.delete(key); },
        setInterval(callback, delay) { const key = ++timer; intervals.set(key, { callback, delay }); return key; },
        clearInterval(key) { intervals.delete(key); }
    });
    const grading = create({
        version: '1.21.43.38-preview.1234', channel,
        getValue: key => values.get(key), setValue: (key, value) => values.set(key, value),
        uuid: () => '00000000-0000-4000-8000-' + String(++id).padStart(12, '0'),
        getCredential: () => proof,
        send(payload, auth) {
            calls.push({ payload: JSON.parse(JSON.stringify(payload)), auth });
            return fail ? Promise.reject(new Error('unavailable')) : Promise.resolve();
        },
        onPageHide(callback) { pageHide = callback; return () => { pageHide = undefined; }; }
    });
    function start(dual = false, context) {
        return grading.start({ id: 'dongni' }, { provider: '5plus1官方', model: 'aimarker-fast', apiKey: secret,
            endpoint: 'https://official.example/v1/secret-path', question: 'private-question', answer: 'private-student-answer' },
        { id: 'student-name-in-workflow', dualEval: dual && { enabled: true,
            secondary: { provider: 'private-provider-label', model: 'vendor-model' },
            arbitration: { provider: '5plus1官方', model: 'aimarker-pro' } } }, 'trial', 15, undefined, context);
    }
    const tick = () => intervals.values().next().value.callback();
    return { calls, values, timeouts, intervals, start, tick, setProof: value => { proof = value; }, leave: () => pageHide?.() };
}

test('心跳只发送白名单字段，双评保留三套模型且排除凭据和答卷', async () => {
    const env = setup();
    env.setProof('existing-signed-connection');
    const review = env.start(true, { presetName: 'private-preset', question: '第１２题',
        units: [{ label: '（１）' }, { label: '12.2' }, { label: '12(2)①' }, { label: 'private-label' }] });
    await settle();
    review.add({ graded: 5, review: 1, submitted: 2, failed: 1, answer: 'private-delta' });
    assert.equal(env.calls.length, 1);
    assert.equal(env.intervals.values().next().value.delay, 20000);
    env.tick();
    await settle();
    const last = env.calls.at(-1);
    assert.deepEqual(Object.keys(last.payload).sort(), [
        'sessionId', 'installId', 'sequence', 'scriptVersion', 'channel', 'platform', 'gradingMode',
        'workflowId', 'provider', 'modelId', 'secondaryProvider', 'secondaryModelId', 'arbitrationProvider',
        'arbitrationModelId', 'batchTotal', 'status', 'graded', 'submitted', 'failed', 'review', 'progress'
    ].sort());
    assert.equal(last.auth, 'existing-signed-connection');
    assert.equal(last.payload.provider, '5plus1API');
    assert.equal(last.payload.secondaryProvider, 'vendor.example');
    assert.equal(last.payload.secondaryModelId, 'vendor-model');
    assert.equal(last.payload.arbitrationModelId, 'aimarker-pro');
    assert.equal(last.payload.workflowId, 'custom');
    assert.equal(last.payload.graded, 5);
    assert.equal(last.payload.submitted, 2);
    assert.match(last.payload.progress.presetId, /^[0-9a-f-]{36}$/);
    assert.equal(last.payload.progress.questionNumber, '12');
    assert.deepEqual(last.payload.progress.subquestionNumbers, ['(1)', '12.2', '12(2)(1)']);
    assert.doesNotMatch(JSON.stringify(last.payload), /private|secret|signed|student-name|accountId/i);
    env.leave();
    await settle();
    assert.equal(env.calls.at(-1).payload.status, 'stopped');
    assert.equal(env.intervals.size, 0);
});

test('匿名单评保留安装编号，暂停、继续和结束使用同一会话', async () => {
    const env = setup();
    const first = env.start();
    await settle();
    first.status('paused');
    await settle();
    first.status('running');
    await settle();
    first.stop();
    await settle();
    env.start();
    await settle();
    assert.deepEqual(env.calls.map(call => call.payload.status), ['running','paused','running','stopped','running']);
    const firstPayload = env.calls[0].payload, newPayload = env.calls.at(-1).payload;
    assert.equal(firstPayload.installId, newPayload.installId);
    assert.notEqual(firstPayload.sessionId, newPayload.sessionId);
    assert.equal(firstPayload.secondaryModelId, '');
    assert.ok(env.calls.every(c => c.auth === ''));
    assert.equal(env.values.size, 1);
});

test('认证状态切换后使用独立的会话计数，网络失败只进行静默退避', async () => {
    const env = setup();
    const session = env.start();
    await settle();
    session.add({ graded: 5 });
    env.tick();
    await settle();
    const first = env.calls.at(-1).payload;
    env.setProof('new-connection-proof');
    session.status('paused');
    await settle();
    assert.notEqual(env.calls.at(-1).payload.sessionId, first.sessionId);
    assert.equal(env.calls.at(-1).payload.graded, 0);
    assert.equal(env.calls.at(-1).auth, 'new-connection-proof');

    const offline = setup({ fail: true });
    const unavailable = offline.start();
    await settle();
    assert.equal(offline.calls.length, 1);
    const [timerKey, pending] = [...offline.timeouts.entries()][0];
    assert.equal(pending.delay, 2000);
    unavailable.add({ graded: 8, submitted: 1 });
    assert.equal(offline.calls.length, 1);
    offline.timeouts.delete(timerKey);
    pending.callback();
    await settle();
    assert.equal(offline.calls.at(-1).payload.graded, 8);
    assert.equal(offline.calls.at(-1).payload.submitted, 1);
    assert.ok([...offline.timeouts.values()].some(timer => timer.delay === 4000));
    unavailable.stop();
    await settle();
    assert.equal(offline.calls.at(-1).payload.status, 'stopped');
    assert.equal(offline.timeouts.size, 0);
    assert.equal(offline.intervals.size, 0);
});

test('稳定版同样开启上报并生成安装编号，未知渠道不上报', async () => {
    const stable = setup({ channel: 'stable' });
    const session = stable.start();
    await settle();
    assert.ok(session);
    assert.equal(stable.calls.length, 1);
    assert.equal(stable.calls[0].payload.channel, 'stable');
    assert.equal(stable.values.size, 1);
    session.stop();
    await settle();

    const unknown = setup({ channel: 'custom' });
    assert.equal(unknown.start(), undefined);
    assert.equal(unknown.calls.length, 0);
    assert.equal(unknown.values.size, 0);
});
