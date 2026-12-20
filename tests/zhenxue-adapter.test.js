const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStub, loadOne } = require('./_adapter-matrix');

function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
        contains: value => set.has(value),
        add: value => set.add(value),
        remove: value => set.delete(value),
        toggle: (value, force) => force === undefined ? (set.has(value) ? set.delete(value) : set.add(value)) : (force ? set.add(value) : set.delete(value)),
    };
}

function makeBatchFixture() {
    const page = makeStub({
        host: 'lhtest.51zhenxue.com',
        path: '/startReviewPaper',
        search: '?questionGroupId=92001&markType=1&classId=-1',
    });
    const visible = { getClientRects: () => [{}] };
    const input = {
        __proto__: page.HTMLInputElement.prototype,
        ...visible,
        _v: '', step: '1', disabled: false, readOnly: false,
        dispatchEvent() {},
    };
    const formItem = {
        ...visible,
        textContent: '11(1): 1分',
        querySelector: selector => selector === '.el-form-item__label' ? { textContent: '11(1)' } : null,
    };
    input.closest = selector => selector === '.el-form-item' ? formItem : null;
    const makeCard = index => {
        const image = {
            ...visible,
            complete: true,
            naturalWidth: 300,
            src: `https://img.example.test/card-${index}.png?t=123`,
            currentSrc: `https://img.example.test/card-${index}.png?t=123`,
        };
        const card = {
            ...visible,
            classList: makeClassList(),
            isConnected: true,
            querySelectorAll: selector => selector === 'img' ? [image] : [],
            click() { card.classList.add('is-active'); },
        };
        return card;
    };
    const cards = [0, 1].map(makeCard);
    const batchSwitch = { ...visible, checked: true, textContent: '批量阅卷' };
    const submit = {
        ...visible,
        disabled: false,
        click() {
            const active = cards.find(card => card.classList.contains('is-active'));
            if (active) input.value = '';
        },
    };
    const cancelSelection = {
        ...visible,
        textContent: '全部取消',
        click() {
            for (let index = 0; index < cards.length; index++) {
                const oldCard = cards[index];
                oldCard.classList.remove('is-active');
                oldCard.isConnected = false;
                cards[index] = makeCard(index);
            }
        },
    };
    page.document.querySelector = selector => {
        if (selector === '.submitBtn') return submit;
        if (selector === 'form.questionScrollBox input.el-input__inner') return input;
        if (selector === '.el-form-item') return formItem;
        if (selector === '.el-form-item__label') return { textContent: '11(1)' };
        return null;
    };
    page.document.querySelectorAll = selector => {
        if (/input\[type="checkbox"\]|\.el-switch|\[role="switch"\]/.test(selector)) return [batchSwitch];
        if (selector === '.batchImgItem') return cards;
        if (/button\.submitBtn|\.submitBtn/.test(selector)) return [submit];
        if (selector === 'button') return [cancelSelection, submit];
        if (/form\.questionScrollBox input|input\[id\^="input_"\]/.test(selector)) return [input];
        if (selector === '.batchImgItem img, img') return cards.map(card => card.querySelectorAll('img')[0]);
        return [];
    };
    page.Event = class { constructor(type) { this.type = type; } };
    page.document.body.textContent = '我的已阅量： 0';
    const originalSubmitClick = submit.click;
    submit.click = () => {
        originalSubmitClick();
        page.document.body.textContent = '我的已阅量： 1';
    };
    page.fetchImageAsBase64 = async url => `base64:${url}`;
    page.setTimeout = (fn, delay) => { setTimeout(fn, delay || 0); return 0; };
    const { winner: adapter, errors } = loadOne(page, 'zhenxue');
    assert.deepEqual(errors, []);
    return { adapter, cards, input };
}

function makeSingleFixture() {
    const page = makeStub({
        host: 'lhtest.51zhenxue.com',
        path: '/startReviewPaper',
        search: '?questionGroupId=92001&markType=1&classId=-1',
    });
    const visible = { getClientRects: () => [{}] };
    const input = {
        __proto__: page.HTMLInputElement.prototype,
        ...visible,
        _v: '', step: '1', disabled: false, readOnly: false,
        dispatchEvent() {},
    };
    const formItem = {
        ...visible,
        textContent: '11(1): 1分',
        querySelector: selector => selector === '.el-form-item__label' ? { textContent: '11(1)' } : null,
    };
    input.closest = selector => selector === '.el-form-item' ? formItem : null;
    const image = {
        ...visible,
        complete: true,
        naturalWidth: 300,
        src: 'https://img.example.test/single.png?t=123',
        currentSrc: 'https://img.example.test/single.png?t=123',
    };
    const batchSwitch = { ...visible, checked: false, textContent: '批量阅卷' };
    const submit = {
        ...visible,
        disabled: false,
        click() {
            image.src = 'https://img.example.test/single-next.png?t=456';
            image.currentSrc = image.src;
            page.document.body.textContent = '我的已阅量： 1';
        },
    };
    page.document.querySelector = selector => {
        if (selector === '.submitBtn') return submit;
        if (selector === 'form.questionScrollBox input.el-input__inner') return input;
        if (selector === '.el-form-item') return formItem;
        if (selector === '.el-form-item__label') return { textContent: '11(1)' };
        return null;
    };
    page.document.querySelectorAll = selector => {
        if (/input\[type="checkbox"\]|\.el-switch|\[role="switch"\]/.test(selector)) return [batchSwitch];
        if (/form\.questionScrollBox input|input\[id\^="input_"\]/.test(selector)) return [input];
        if (selector === '#singleReviewDom img, #singleImgDom img, .singleImgBox img') return [image];
        if (/button\.submitBtn|\.submitBtn/.test(selector)) return [submit];
        return [];
    };
    const { winner: adapter, errors } = loadOne(page, 'zhenxue');
    assert.deepEqual(errors, []);
    page.document.body.textContent = '我的已阅量： 0';
    return { adapter, image };
}

test('诊学网批量阅卷按答题卡逐张识别并提交', async () => {
    const fixture = makeBatchFixture();
    assert.ok(fixture.adapter.isMultiPaperMode());
    const initial = fixture.adapter.readMultiPaperSnapshot();
    assert.equal(initial.papers.length, 2);
    assert.equal(initial.submitTogether, false);
    assert.equal(fixture.adapter.submitMultiPapersIndividually, true);

    const first = initial.papers[0];
    let dispatched = false;
    const result = await fixture.adapter.submitMultiPaperGroup({
        taskKey: initial.taskKey,
        papers: [{ key: first.key, revision: first.revision, scores: [1] }],
        signal: new AbortController().signal,
        isCurrent: () => true,
        onDispatch: () => { dispatched = true; },
    });
    assert.equal(result, 'saved');
    assert.equal(dispatched, true);
    assert.equal(fixture.adapter.readMultiPaperSnapshot().papers.length, 2);
});

test('诊学网单阅模式读取主答题卡图片', async () => {
    const fixture = makeSingleFixture();
    assert.ok(!fixture.adapter.isMultiPaperMode());
    assert.ok(fixture.adapter.getPaperIdentity());
    assert.equal((await fixture.adapter.gatherAnswerImages()).length, 1);
});

test('诊学网单阅提交等待平台切换到下一份答卷', async () => {
    const fixture = makeSingleFixture();
    await fixture.adapter.gatherAnswerImages();
    assert.ok(fixture.adapter.fillScores([1]));
    const submitted = await fixture.adapter.submitGrade({
        signal: new AbortController().signal,
        isCurrent: () => true,
    });
    assert.equal(submitted, true);
    assert.match(fixture.image.currentSrc, /single-next\.png/);
});
