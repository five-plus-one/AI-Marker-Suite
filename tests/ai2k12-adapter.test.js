const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStub, loadOne } = require('./_adapter-matrix');

const HOST = 'qm.ai2k12.com';
const SINGLE_HASH = '#/exam/grading-papers/proofreading2?checkAuthFlag=1&sampleFlag=1&helpFlag=0&id=1972870037231986605&readonly=0&checkRule=3&courseQuestionId=2133905905099067394&questionIndex=%E5%9B%9B-17';
const BATCH_HASH = '#/exam/grading-papers/proofreading2?checkAuthFlag=1&sampleFlag=1&helpFlag=0&id=1972870037231986605&readonly=0&checkRule=3&courseQuestionId=2133905905099067404&questionIndex=%E5%9B%9B-18-6';
const IMG = (id) => `https://m.ai2k12.com/ai-agent/2026/12/19_1972870037231986605/${id}.jpeg`;

function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
        contains: (c) => set.has(c),
        add: (c) => set.add(c),
        remove: (c) => set.delete(c),
        toggle: (c, force) => (force === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : (force ? set.add(c) : set.delete(c))),
    };
}

function createSingleFixture({ host = HOST, hash = SINGLE_HASH, checked = false, stepText = '步长1', autoNext = true } = {}) {
    const page = makeStub({ host, path: '/', hash });
    const visible = { getClientRects: () => [{}] };

    let submitted = 0;
    let pendingCount = 1885;
    let markedCount = 9;
    let pageIndicator = '10 /1894';

    const slices = [
        { ...visible, complete: true, naturalWidth: 1422, naturalHeight: 314, src: IMG('slice-1-a'), getAttribute(n) { return n === 'src' ? this.src : null; } },
        { ...visible, complete: true, naturalWidth: 1122, naturalHeight: 714, src: IMG('slice-2-a'), getAttribute(n) { return n === 'src' ? this.src : null; } },
        { ...visible, complete: true, naturalWidth: 1434, naturalHeight: 374, src: IMG('slice-3-a'), getAttribute(n) { return n === 'src' ? this.src : null; } },
    ];

    const questionSelectInput = { ...visible, value: '第 17 题' };
    const stepSelectInput = { ...visible, value: stepText };
    const totalValueEl = { ...visible, textContent: '(0 / 5)' };
    const totalLabelEl = { ...visible, textContent: '17 一题多问' };

    const cardStatus = {
        ...visible,
        classList: makeClassList(checked ? ['check-status', 'status-checked'] : ['check-status', 'status-unchecked']),
        textContent: checked ? '已阅' : '未阅',
    };
    const footerStatus = {
        ...visible,
        classList: makeClassList(checked ? ['check-status', 'status-checked'] : ['check-status', 'status-unchecked']),
        textContent: checked ? '已阅' : '未阅',
    };

    const defs = [
        { num: '17-1', type: '填空题 (1分)', max: 1, tags: ['0', '1'] },
        { num: '17-2', type: '解答题 (2分)', max: 2, tags: ['0', '1', '2'] },
        { num: '17-3', type: '填空题 (2分)', max: 2, tags: ['0', '1', '2'] },
    ];

    const syncTotal = () => {
        const vals = rows.map(r => r.input.value.trim()).filter(Boolean).map(Number);
        const sum = vals.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
        totalValueEl.textContent = `(${Math.round(sum * 10000) / 10000} / 5)`;
    };

    const rows = defs.map(def => {
        const input = {
            __proto__: page.HTMLInputElement.prototype,
            ...visible,
            disabled: false,
            readOnly: false,
            focus() {},
            getAttribute(name) {
                if (name === 'max' || name === 'aria-valuemax') return String(def.max);
                return null;
            },
            dispatchEvent(ev) {
                if (ev.type === 'input' || ev.type === 'change') syncTotal();
            },
        };
        input.value = checked ? '0' : '';
        const tags = def.tags.map(t => ({
            ...visible,
            textContent: t,
            click() {
                throw new Error('fillScores 不应点击 .tag-item（会绕过自动下一个开关直接提交）');
            },
        }));
        const itemEl = {
            ...visible,
            querySelector(sel) {
                if (sel === '.el-input-number input.el-input__inner') return input;
                if (sel === '.sub-num') return { textContent: def.num };
                if (sel === '.sub-type') return { textContent: def.type };
                return null;
            },
            querySelectorAll(sel) {
                if (sel === '.sub-tags .tag-item') return tags;
                return [];
            },
        };
        return { def, input, tags, itemEl };
    });

    const submitBtn = {
        ...visible,
        disabled: false,
        textContent: '确认并下一个',
        click() {
            submitted++;
            if (fixture.onSubmit) fixture.onSubmit();
        },
    };

    const autoNextSwitch = {
        ...visible,
        classList: makeClassList(autoNext ? ['el-switch', 'is-checked'] : ['el-switch']),
        input: { checked: autoNext },
        getAttribute(name) { return name === 'aria-checked' ? (this.input.checked ? 'true' : null) : null; },
        querySelector(sel) {
            if (sel === 'input[type="checkbox"]') return this.input;
            if (sel === '.el-switch__core') return this;
            return null;
        },
        click() {
            this.input.checked = !this.input.checked;
            this.classList.toggle('is-checked', this.input.checked);
        },
    };

    const totalCard = {
        ...visible,
        querySelector(sel) {
            if (sel === '.total-label') return totalLabelEl;
            if (sel === '.total-value') return totalValueEl;
            if (sel === '.total-footer .check-status') return footerStatus;
            return null;
        },
    };

    const panel = {
        ...visible,
        querySelector(sel) {
            if (sel === '.total-score-card') return totalCard;
            return null;
        },
        querySelectorAll(sel) {
            if (sel === '.sub-questions-list .sub-question-item') return rows.map(r => r.itemEl);
            if (sel === 'button.submit-btn, button.el-button--primary') return [submitBtn];
            return [];
        },
    };

    const singleRoot = {
        ...visible,
        querySelector(sel) {
            if (sel === '.right-panel') return panel;
            if (sel === '.answer-card .check-status') return cardStatus;
            return null;
        },
    };

    const pageControl = {
        ...visible,
        get textContent() { return `自动下一个 上一页 ${pageIndicator} 下一页`; },
        querySelector(sel) { return sel === '.el-switch' ? autoNextSwitch : null; },
    };

    const checkCount = {
        ...visible,
        querySelector(sel) {
            if (sel === '.checked') return { textContent: `已阅：${markedCount} 份` };
            if (sel === '.pending') return { textContent: `待阅：${pendingCount} 份` };
            return null;
        },
    };

    page.document.querySelector = (sel) => {
        if (sel === '.single-proofreading') return singleRoot;
        if (sel === '.proofreading2 .header-left .el-select input.el-input__inner') return questionSelectInput;
        if (sel === '.proofreading2 .check-count') return checkCount;
        if (sel === '.proofreading2 .header-right .page-control') return pageControl;
        return null;
    };
    page.document.querySelectorAll = (sel) => {
        if (sel === '.single-proofreading .mc-image-item img.mc-img') return slices;
        if (sel === '.step-select input.el-input__inner') return [stepSelectInput];
        return [];
    };

    page.Event = class { constructor(type) { this.type = type; } };
    page.fetchImageAsBase64 = async (url) => 'base64:' + url;
    page.nativeQuestionContext = (units, taskId) => units.length ? { question: units[0].label, units, taskId } : null;
    page.setTimeout = fn => { setImmediate(fn); return 0; };
    page.clearTimeout = () => {};
    page.setInterval = fn => setInterval(fn, 5);
    page.clearInterval = id => clearInterval(id);
    const { winner: adapter, errors } = loadOne(page, 'ai2k12');
    assert.deepEqual(errors, []);
    assert.ok(adapter, 'Ai2k12Adapter should register on qm.ai2k12.com');

    const fixture = {
        page,
        adapter,
        slices,
        rows,
        submitBtn,
        autoNextSwitch,
        get submitted() { return submitted; },
        advancePaper() {
            slices[0].src = IMG('slice-1-b');
            slices[1].src = IMG('slice-2-b');
            slices[2].src = IMG('slice-3-b');
            rows.forEach(r => { r.input.value = ''; });
            totalValueEl.textContent = '(0 / 5)';
            markedCount++;
            pendingCount--;
            pageIndicator = '11 /1894';
        },
        onSubmit: null,
    };
    return fixture;
}

function createBatchFixture({ allChecked = false } = {}) {
    const page = makeStub({ host: HOST, path: '/', hash: BATCH_HASH });
    const visible = { getClientRects: () => [{}] };

    let submitted = 0;
    let pageIndicator = '29 /127';
    let pendingCount = 586;
    const questionSelectInput = { ...visible, value: '第 18-6 题' };
    const stepSelectInput = { ...visible, value: '步长1' };

    const makeCard = (id, checked) => {
        const input = {
            __proto__: page.HTMLInputElement.prototype,
            ...visible,
            disabled: false,
            readOnly: false,
            focus() {},
            getAttribute(name) {
                if (name === 'max' || name === 'aria-valuemax') return '1';
                return null;
            },
            dispatchEvent() {},
        };
        input.value = checked ? '1' : '';
        const tags = ['0', '1'].map(t => ({
            ...visible,
            textContent: t,
            click() { input.value = t; },
        }));
        const status = {
            ...visible,
            classList: makeClassList(checked ? ['check-status', 'status-checked'] : ['check-status']),
            textContent: checked ? '已阅' : '未阅',
        };
        const img = {
            ...visible,
            complete: true,
            naturalWidth: 298,
            naturalHeight: 129,
            src: IMG(id),
            currentSrc: IMG(id),
            getAttribute(n) { return n === 'src' ? this.src : null; },
        };
        const card = {
            ...visible,
            isConnected: true,
            status,
            input,
            img,
            querySelector(sel) {
                if (sel === '.answer-images-area .check-status') return status;
                if (sel === '.check-item-bottom .el-input-number input.el-input__inner') return input;
                return null;
            },
            querySelectorAll(sel) {
                if (sel === '.image-list .image-item .img-box img') return [img];
                if (sel === '.check-item-bottom .score-tag') return tags;
                return [];
            },
        };
        return card;
    };

    const cards = [
        makeCard('c1', true),
        makeCard('c2', true),
        makeCard('c3', true),
        makeCard('c4', allChecked),
        makeCard('c5', allChecked),
        makeCard('c6', allChecked),
    ];

    const wrapper = {
        ...visible,
        querySelector(sel) { return sel === '.check-item' ? cards[0] : null; },
        querySelectorAll(sel) { return sel === '.check-item' ? cards : []; },
    };

    const submitBtn = {
        ...visible,
        disabled: false,
        textContent: '确认本页',
        click() {
            submitted++;
            if (fixture.onSubmit) fixture.onSubmit();
        },
    };

    const pageControl = {
        ...visible,
        get textContent() { return `自动下一个 6份 上一页 ${pageIndicator} 下一页 确认本页`; },
        querySelector() { return null; },
    };

    const checkCount = {
        ...visible,
        querySelector(sel) {
            if (sel === '.checked') return { textContent: '已阅：171 份' };
            if (sel === '.pending') return { textContent: `待阅：${pendingCount} 份` };
            return null;
        },
    };

    page.document.querySelector = (sel) => {
        if (sel === '.correction-wrapper .check-item-wrapper') return wrapper;
        if (sel === '.proofreading2 .header-left .el-select input.el-input__inner') return questionSelectInput;
        if (sel === '.proofreading2 .check-count') return checkCount;
        if (sel === '.proofreading2 .header-right .page-control') return pageControl;
        return null;
    };
    page.document.querySelectorAll = (sel) => {
        if (sel === '.proofreading2 .header-right .page-control button') return [submitBtn];
        if (sel === '.step-select input.el-input__inner') return [stepSelectInput];
        return [];
    };

    page.Event = class { constructor(type) { this.type = type; } };
    page.fetchImageAsBase64 = async (url) => 'base64:' + url;
    page.nativeQuestionContext = (units, taskId) => units.length ? { question: units[0].label, units, taskId } : null;
    page.setTimeout = fn => { setImmediate(fn); return 0; };
    page.clearTimeout = () => {};
    page.setInterval = fn => setInterval(fn, 5);
    page.clearInterval = id => clearInterval(id);
    const { winner: adapter, errors } = loadOne(page, 'ai2k12');
    assert.deepEqual(errors, []);
    assert.ok(adapter, 'Ai2k12Adapter should register on qm.ai2k12.com');

    const fixture = {
        page,
        adapter,
        cards,
        submitBtn,
        get submitted() { return submitted; },
        advanceBatch() {
            pageIndicator = '30 /127';
            cards.forEach((c, i) => {
                c.status.classList.remove('status-checked');
                c.status.textContent = '未阅';
                c.input.value = '';
                c.img.src = IMG(`next-${i}`);
                c.img.currentSrc = IMG(`next-${i}`);
            });
        },
        onSubmit: null,
    };
    return fixture;
}

test('ai2k12 仅在 qm.ai2k12.com 初始化且允许在嵌入 iframe 中运行', () => {
    const f = createSingleFixture();
    assert.equal(f.adapter.id, 'ai2k12');
    assert.equal(f.adapter.allowEmbeddedFrame, true);
    assert.equal(f.adapter.shouldInitialize(), true);
    assert.equal(f.adapter.isMarkingPage(), true);
    assert.equal(f.adapter.isMultiPaperMode(), false);

    const shell = makeStub({ host: 'q.ai2k12.com', path: '/', hash: '#/?menuId=1' });
    assert.equal(loadOne(shell, 'ai2k12').winner, null);

    const taskList = makeStub({ host: HOST, path: '/', hash: '#/exam/grading-papers/paperTask' });
    const taskAdapter = loadOne(taskList, 'ai2k12').winner;
    assert.equal(taskAdapter.shouldInitialize(), true);
    assert.equal(taskAdapter.isMarkingPage(), false);
});

test('ai2k12 单份一题多问：读取 3 张切图、3 个小题，自动关闭「自动下一个」并完成打分与提交换卷', async () => {
    const f = createSingleFixture({ autoNext: true });
    const inputs = f.adapter.getScoreInputs();
    assert.equal(inputs.length, 3);
    assert.deepEqual(Array.from(inputs, i => [i.label, i.maxScore, i.roundStep]), [
        ['17-1', 1, 1],
        ['17-2', 2, 1],
        ['17-3', 2, 1],
    ]);

    assert.equal(await f.adapter.prepareGrading(), true);
    assert.equal(f.autoNextSwitch.input.checked, false);

    const urls = await f.adapter.gatherAnswerImages();
    assert.equal(urls.length, 3);
    const oldIdentity = f.adapter.getPaperIdentity();
    const imgData = await f.adapter.fetchImageAsBase64(urls[0]);
    assert.equal(imgData, 'base64:' + urls[0]);

    assert.equal(await f.adapter.fillScores([1, 2, 1]), true);
    assert.deepEqual(f.rows.map(r => r.input.value), ['1', '2', '1']);

    f.onSubmit = () => setImmediate(() => f.advancePaper());
    assert.equal(f.adapter.submitGrade({ isCurrent: () => true }), true);
    assert.equal(f.submitted, 1);

    const moved = await f.adapter.waitForNextPaper(urls[0], { paperId: oldIdentity });
    assert.equal(moved, true);
    assert.notEqual(f.adapter.getPaperIdentity(), oldIdentity);
});

test('ai2k12 单份模式：已阅卷与只读模式禁止自动打分，非法分值被拒绝', async () => {
    const checked = createSingleFixture({ checked: true });
    assert.equal(checked.adapter.isRegradeMode(), true);
    assert.match(checked.adapter.getGradingStartError(), /已阅/);
    assert.equal(await checked.adapter.prepareGrading(), false);

    const ro = createSingleFixture({ hash: SINGLE_HASH.replace('readonly=0', 'readonly=1') });
    assert.match(ro.adapter.getGradingStartError(), /只读/);

    const f = createSingleFixture({ stepText: '步长1' });
    await f.adapter.prepareGrading();
    await f.adapter.gatherAnswerImages();
    assert.equal(await f.adapter.fillScores([1, 1.5, 1]), false);
    assert.match(f.adapter.lastFillError, /步长/);
});

test('ai2k12 多份网格模式：仅提取未阅卡片、整批填分并点击确认本页换页', async () => {
    const f = createBatchFixture();
    assert.equal(f.adapter.isMultiPaperMode(), true);

    const snap = f.adapter.readMultiPaperSnapshot();
    assert.ok(snap);
    assert.equal(snap.submitTogether, true);
    assert.equal(snap.maxScore, 1);
    assert.equal(snap.step, 1);
    assert.equal(snap.papers.length, 3);

    const imgData = await f.adapter.fetchImageAsBase64(snap.papers[0].imageUrls[0]);
    assert.equal(imgData, 'base64:' + snap.papers[0].imageUrls[0]);

    f.onSubmit = () => setImmediate(() => f.advanceBatch());
    const res = await f.adapter.submitMultiPaperGroup({
        taskKey: snap.taskKey,
        isCurrent: () => true,
        papers: snap.papers.map((p, idx) => ({
            key: p.key,
            revision: p.revision,
            scores: [idx === 1 ? 0 : 1],
        })),
    });
    assert.equal(res, 'saved');
    assert.equal(f.submitted, 1);
});

test('ai2k12 多份网格模式：全页已阅时返回 null 并提示翻页', () => {
    const f = createBatchFixture({ allChecked: true });
    assert.equal(f.adapter.readMultiPaperSnapshot(), null);
    assert.match(f.adapter.getMultiPaperWaitingMessage(), /已评阅/);
});
