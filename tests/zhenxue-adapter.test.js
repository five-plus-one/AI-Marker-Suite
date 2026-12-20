const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStub, loadOne } = require('./_adapter-matrix');

const fs = require('node:fs');
const vm = require('node:vm');
const createMultiPaperReview = vm.runInNewContext(
    fs.readFileSync(require.resolve('../src/core/multi-paper-review.js'), 'utf8') + '\ncreateMultiPaperReview',
    { AbortController, setTimeout, clearTimeout });

function prepareEvents(page) {
    page.MouseEvent = class {
        constructor(type, options) {
            if (options.view != null) throw new TypeError('Failed to convert value to Window');
            this.type = type;
            Object.assign(this, options);
        }
    };
    page.setTimeout = fn => queueMicrotask(fn);
}

function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
        contains: value => set.has(value),
        add: value => set.add(value),
        remove: value => set.delete(value),
        toggle: (value, force) => force === undefined ? (set.has(value) ? set.delete(value) : set.add(value)) : (force ? set.add(value) : set.delete(value)),
    };
}

function makeBatchFixture(download, size = 2) {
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
    const cards = Array.from({ length: size }, (_, i) => makeCard(i));
    const events = [];
    let count = 0;
    prepareEvents(page);
    const batchSwitch = { ...visible, checked: true, textContent: '批量阅卷' };
    const submit = {
        ...visible,
        disabled: false,
        dispatchEvent(event) {
            assert.equal(event.type, 'mousedown');
            assert.equal(event.button, 0);
            const selected = cards.filter(card => card.classList.contains('is-active'));
            assert.equal(selected.length, 1);
            const index = cards.indexOf(selected[0]);
            events.push([index, input.value]);
            input.value = '';
            page.document.body.textContent = '我的已阅量： ' + (++count);
            queueMicrotask(() => { cards[index] = makeCard(10 + index); });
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
                cards[index] = makeCard(Number(oldCard.querySelectorAll('img')[0].src.match(/card-(\d+)/)[1]));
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
    page.fetchImageAsBase64 = download;
    const { winner: adapter, errors } = loadOne(page, 'zhenxue');
    assert.deepEqual(errors, []);
    return { adapter, cards, input, events, submit, page };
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
    prepareEvents(page);
    const images = [image], inputs = [input], events = [];
    const submit = {
        ...visible,
        disabled: false,
        dispatchEvent(event) {
            events.push(event.type);
            if (event.type !== 'mousedown') return;
            page.document.body.textContent = '我的已阅量： 1 试卷ID：101';
            queueMicrotask(() => {
                page.document.body.textContent = '我的已阅量： 1 试卷ID：102';
                input.value = '';
                image.src = image.currentSrc = 'https://img.example.test/single-next.png?t=456';
            });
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
        if (/form\.questionScrollBox input|input\[id\^="input_"\]/.test(selector)) return inputs;
        if (selector === '#singleReviewDom img, #singleImgDom img, .singleImgBox img') return images;
        if (/button\.submitBtn|\.submitBtn/.test(selector)) return [submit];
        return [];
    };
    const { winner: adapter, errors } = loadOne(page, 'zhenxue');
    assert.deepEqual(errors, []);
    page.document.body.textContent = '我的已阅量： 0 试卷ID：101';
    return { adapter, image, images, input, inputs, events, page, submit };
}

test('诊学网批量阅卷按答题卡逐张识别并提交', async () => {
    const fixture = makeBatchFixture();
    assert.ok(fixture.adapter.isMultiPaperMode());
    const initial = fixture.adapter.readMultiPaperSnapshot();
    assert.equal(initial.papers.length, 2);
    assert.equal(initial.submitTogether, false);
    assert.equal(fixture.adapter.submitMultiPapersIndividually, true);

    const review = createMultiPaperReview({
        readSnapshot: () => fixture.adapter.readMultiPaperSnapshot(),
        grade: async paper => ({ score: paper.key.includes('card-0') ? 0 : 1 }),
        submitIndividually: fixture.adapter.submitMultiPapersIndividually,
        submitGroup: group => fixture.adapter.submitMultiPaperGroup(group),
    });
    assert.equal(review.addVisiblePapers(), 2);
    await new Promise(resolve => setImmediate(resolve));
    const plan = review.prepareConfirmation(initial.papers.map(paper => paper.key));
    assert.equal(await review.submit(plan), 'saved');
    assert.deepEqual(fixture.events, [[1, '1'], [0, '0']]);
    assert.ok(review.view().rows.every(row => row.status === 'saved'));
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
    const [oldUrl] = await fixture.adapter.gatherAnswerImages();
    const initial = fixture.adapter.getPaperIdentity();
    assert.ok(fixture.adapter.fillScores([0]));
    const submitted = await fixture.adapter.submitGrade({
        signal: new AbortController().signal,
        isCurrent: () => fixture.adapter.getPaperIdentity() === initial,
        isCurrentTask: () => true,
    });
    assert.equal(submitted, true);
    assert.equal(await fixture.adapter.waitForNextPaper(oldUrl), true);
    assert.deepEqual(fixture.events, ['mousedown']);
    assert.match(fixture.image.currentSrc, /single-next\.png/);
});

test('单阅重复节点与时间戳更新保持同一份，阅量先增加时继续等图', async () => {
    const { adapter, images, image, page, submit } = makeSingleFixture();
    const initial = adapter.getPaperIdentity();
    images.push({ ...image, currentSrc: image.src.replace('123', '789') });
    const urls = await adapter.gatherAnswerImages();
    assert.equal(urls.length, 1);
    assert.equal(adapter.getPaperIdentity(), initial);
    assert.ok(adapter.fillScores([1]));
    submit.dispatchEvent = () => { page.document.body.textContent = '我的已阅量： 1 试卷ID：102'; };
    assert.ok(await adapter.submitGrade());
    assert.equal(await adapter.waitForNextPaper(urls[0]), false);
    images.pop();
    image.currentSrc = 'https://img.example.test/another.png';
    assert.equal(await adapter.waitForNextPaper(urls[0]), false);
});

test('单阅未收到保存确认时只按下一次', async () => {
    const { adapter, submit } = makeSingleFixture();
    await adapter.gatherAnswerImages();
    assert.ok(adapter.fillScores([0]));
    let sent = 0;
    submit.dispatchEvent = () => { sent++; };
    assert.equal(await adapter.submitGrade(), false);
    assert.equal(await adapter.submitGrade(), false);
    assert.equal(sent, 1);
});

test('多小题分数逐项校验，换卷后禁止提交旧分数', async () => {
    const { adapter, input, inputs, image, events } = makeSingleFixture();
    inputs.push({ __proto__: Object.getPrototypeOf(input), ...input, closest: () => ({
        textContent: '11(2): 2分', querySelector: () => ({ textContent: '11(2)' })
    }) });
    await adapter.gatherAnswerImages();
    assert.equal(adapter.detectSubQuestions().length, 2);
    assert.equal(adapter.fillScores([1]), false);
    assert.equal(adapter.fillScores([0, 3]), false);
    assert.ok(adapter.fillScores([0, 2]));
    assert.deepEqual(inputs.map(item => item.value), ['0', '2']);
    image.currentSrc = 'https://img.example.test/other.png';
    assert.equal(await adapter.submitGrade(), false);
    assert.deepEqual(events, []);
});

test('诊学网单阅暂停后切到批量，十卡独立下载双评并逐卡提交', async () => {
    const state = { isPaused: true, autoRefreshOn403: true };
    const downloads = [], calls = [];
    const read = name => fs.readFileSync(require.resolve('../src/core/' + name + '.js'), 'utf8');
    const { fetchImageAsBase64, createMultiPaperGrader } = vm.runInNewContext(
        [read('image'), read('runtime'), read('multi-paper-review'), '({ fetchImageAsBase64, createMultiPaperGrader })'].join('\n'), {
            window: { aiGradingState: state, btoa },
            GM_xmlhttpRequest(options) {
                downloads.push(options.url);
                const id = Number(options.url.match(/card-(\d+)/)[1]);
                queueMicrotask(() => options.onload({ status: 200, response: Uint8Array.of(id).buffer }));
            },
            filterUsableImagesForAI: kept => ({ kept, removed: [] }),
            callDualEvaluation: async ([image]) => {
                const id = atob(image).charCodeAt(0);
                calls.push(id);
                return { score: id % 2 };
            },
            calculateGradingResult: result => ({ finalScore: result.score }),
            isExplicitlyBlankGradingResult: () => false
        });
    const { adapter, cards, events } = makeBatchFixture(fetchImageAsBase64, 10);
    const first = adapter.readMultiPaperSnapshot().papers[0];
    await assert.rejects(fetchImageAsBase64(first.imageUrls[0]), { code: 'IMAGE_ABORTED' });
    const grade = createMultiPaperGrader(adapter, {
        workflowSnapshot: { dualEval: { enabled: true } }, scoring: { maxScore: 1, units: [] }
    });
    const controller = new AbortController();
    controller.abort();
    await grade(first, controller.signal);
    assert.equal(downloads.length, 0);
    const review = createMultiPaperReview({
        readSnapshot: () => adapter.readMultiPaperSnapshot(), grade,
        submitIndividually: true, submitGroup: group => adapter.submitMultiPaperGroup(group)
    });
    const keys = adapter.readMultiPaperSnapshot().papers.map(p => p.key);
    assert.equal(review.addVisiblePapers(), 10);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(downloads.length, 10);
    assert.equal(new Set(calls).size, 10);
    assert.equal(await review.submit(review.prepareConfirmation(keys)), 'saved');
    assert.deepEqual(events.sort((a,b) => a[0] - b[0]), cards.map((_, i) => [i, String(i % 2)]));
    assert.equal(state.isPaused, true);
});
