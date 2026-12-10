const test = require('node:test');
const assert = require('node:assert/strict');
const { ADAPTERS, loadOne, makeStub } = require('./_adapter-matrix');

const ORIGINAL = 'https://s-chengdu.100tifen.com/fixture/fuulea/a.jpg?imageMogr2/thumbnail/735x';
const NEXT = ORIGINAL.replace('/a.jpg', '/b.jpg');

function fixture(maxima = [6], step = '1') {
    const form = ADAPTERS.find(platform => platform.id === 'fuulea').own;
    const sb = makeStub(form);
    const state = { clicks: [], writes: [], output: 'success' };
    const node = (extra = {}) => ({
        getClientRects: () => [1],
        querySelectorAll: () => [],
        querySelector: () => null,
        getAttribute: () => null,
        classList: { contains: () => false },
        ...extra,
    });
    const complete = node({ textContent: '0' }), remaining = node({ textContent: '2' });
    const image = node({ src: ORIGINAL, currentSrc: ORIGINAL, complete: true, naturalWidth: 735, naturalHeight: 206 });
    const choice = node({ textContent: '18' });
    const checkbox = node({ checked: false, disabled: false });
    const label = node({ textContent: '自动提交', querySelector: name => name === 'input[type="checkbox"]' ? checkbox : null });
    const stepChoice = node({ textContent: step });
    const inputs = maxima.map((max, index) => node({
        value: '', validity: { valid: true },
        getAttribute: name => name === 'data-detailid' ? String(901 + index) : name === 'placeholder' ? '满分' + max : null,
        dispatchEvent(event) {
            assert.equal(event.type, 'input');
            state.writes.push([index, this.value]);
            state.onInput?.(this, index);
            button.disabled = inputs.some(input => input.value === '');
        },
    }));
    const changeImage = url => { image.src = image.currentSrc = url; };
    const button = node({
        textContent: '提交', disabled: true,
        click() {
            state.clicks.push(inputs.map(input => input.value));
            if (state.output !== 'only-progress') changeImage(NEXT);
            if (state.output !== 'only-image') {
                complete.textContent = '1';
                remaining.textContent = '1';
            }
        },
    });
    const board = node({ querySelectorAll: name => name.includes('input.ant-input.number') ? inputs : [] });
    const sketch = node({ querySelectorAll: name => name.endsWith('img.select-none.w-full') ? [image] : [] });
    const panel = node({ querySelectorAll: name => ({
        '.question_score': [board],
        '.score-panel nz-select nz-select-item.ant-select-selection-item': [stepChoice],
        '.score-panel label': state.noAutoControl ? [] : [label],
        '.question_score .submit-btn > button.ant-btn-primary': [button],
    })[name] || [] });
    const card = (textContent, counter, active) => node({
        firstElementChild: { textContent },
        querySelector: () => counter,
        classList: { contains: name => active && !state.reviewed && name === 'header-action-card-active' },
    });
    const cards = [card('已阅', complete, false), card('剩余', remaining, true)];
    const root = node({ querySelectorAll: name => ({
        'fl-mark-panel .exercise-mark-panel': [panel],
        'fl-mark-top-header .mark-top-header nz-select nz-select-item.ant-select-selection-item': [choice],
        'fl-mark-top-header .mark-top-header .header-action-card': cards,
        'fl-mark-sketch': [sketch],
    })[name] || [] });
    sb.document.querySelectorAll = name => name === 'fl-mark' ? [root] : state.blocked ? [node()] : [];
    sb.abortableGradingDelay = async () => {};
    sb.nativeQuestionContext = (units, question) => ({
        question, units: units.map(({ label, maxScore }) => ({ label, maxScore })),
    });
    sb.fetchImageAsBase64 = async (url, _signal, options) => {
        assert.equal(options.logSourceUrl, false);
        assert.equal(options.autoRefreshOn403, false);
        state.onFetch?.();
        return url;
    };
    const { winner: adapter, errors } = loadOne(sb, 'fuulea');
    assert.deepEqual(errors, []);
    return { adapter, sb, state, image, changeImage, inputs, checkbox, button, choice, remaining, complete };
}

test('Fuulea 仅以完整原图路径判断换卷，裁剪参数随原图保留', async () => {
    const f = fixture(), a = f.adapter;
    const first = a.getPaperIdentity();
    assert.ok(first);
    assert.equal(a.getQuestionContext().question, '18');
    assert.equal(a.getScoreInputs()[0].maxScore, 6);
    assert.equal((await a.gatherAnswerImages())[0], ORIGINAL);
    const resized = ORIGINAL.replace('735x', '650x');
    f.changeImage(resized);
    assert.equal(a.getPaperIdentity(), first);
    assert.equal(await a.fetchImageAsBase64(resized), resized);
    f.state.onFetch = () => f.changeImage(NEXT);
    await assert.rejects(a.fetchImageAsBase64(resized), /答卷已切换/);
    assert.notEqual(a.getPaperIdentity(), first);
    assert.equal(await a.waitForNextPaper(ORIGINAL, { paperId: first }), true);
});

test('Fuulea 未加载、旧图、跨域异常、已阅模式及缺评分点均不能写分', async () => {
    for (const invalidate of [
        f => { f.image.complete = false; },
        f => { f.image.naturalHeight = 0; },
        f => { f.image.src = NEXT; },
        f => f.changeImage('https://other.example/a.jpg'),
        f => f.changeImage('https://u@s-chengdu.100tifen.com/a.jpg'),
        f => f.changeImage('https://s-chengdu.100tifen.com/fixture/placeholder.jpg'),
        f => { f.state.reviewed = true; },
        f => { f.inputs[0].readOnly = true; },
        f => { f.remaining.textContent = '0'; },
    ]) {
        const f = fixture();
        invalidate(f);
        assert.equal((await f.adapter.gatherAnswerImages()).length, 0);
        assert.equal(f.adapter.fillScores([1]), false);
        assert.equal(await f.adapter.submitGrade(), false);
        assert.deepEqual(f.state.writes, []);
    }
});

test('Fuulea 单点和多点建议分在确认前暂存，原站关闭自动提交才可写分', async () => {
    const f = fixture([2, 4], '0.5'), a = f.adapter;
    assert.deepEqual(Array.from(a.getScoreInputs(), unit => unit.maxScore), [2, 4]);
    assert.equal(a.fillScores([0, 1.5]), true);
    assert.equal(a.fillScores([0, 1.25]), false);
    assert.equal(await a.submitGrade(), false);
    assert.equal(a.fillScores([0, 1.5]), true);
    f.checkbox.checked = true;
    assert.equal(await a.submitGrade(), false);
    assert.match(a.lastSubmitError, /自动提交/);
    assert.deepEqual(f.state.writes, []);
    f.checkbox.checked = false;
    assert.equal(a.fillScores([0, 1.5]), true);
    assert.equal(await a.submitGrade(), true);
    assert.deepEqual(f.state.clicks, [['0', '1.5']]);
    assert.equal(await a.submitGrade(), false);
});

test('Fuulea 保留手写分数，给分点拒绝分数时撤回本次写入', async () => {
    const f = fixture([2, 4]), a = f.adapter;
    f.inputs[0].value = '0';
    assert.equal(a.fillScores([0, 2]), false);
    assert.equal(f.inputs[0].value, '0');
    f.inputs[0].value = '';
    f.state.onInput = (input, index) => {
        if (index === 1 && input.value !== '') input.value = '3';
    };
    assert.equal(a.fillScores([0, 2]), true);
    assert.equal(await a.submitGrade(), false);
    assert.deepEqual(f.inputs.map(input => input.value), ['', '']);
    assert.deepEqual(f.state.clicks, []);
});

test('Fuulea 守卫期间换图、切题、提示弹窗或缺手动给分开关时保留平台原状', async () => {
    for (const modify of [
        f => f.changeImage(NEXT),
        f => { f.choice.textContent = '19'; },
        f => { f.state.blocked = true; },
        f => { f.state.noAutoControl = true; },
    ]) {
        const f = fixture();
        assert.equal(f.adapter.fillScores([0]), true);
        assert.equal(await f.adapter.submitGrade({ isCurrent: () => true, verify: () => modify(f) }), false);
        assert.deepEqual(f.state.writes, []);
        assert.deepEqual(f.state.clicks, []);
    }
});

test('Fuulea 换图或计数单独变化时不确认保存，也不重复点击旧卷', async () => {
    for (const outcome of ['only-image', 'only-progress']) {
        const f = fixture(), a = f.adapter;
        f.state.output = outcome;
        assert.equal(a.fillScores([2]), true);
        assert.equal(await a.submitGrade(), false);
        assert.equal(await a.submitGrade(), false);
        assert.deepEqual(f.state.clicks, [['2']]);
    }
});
