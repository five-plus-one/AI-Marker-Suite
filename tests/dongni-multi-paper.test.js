const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function fixture({ startsAtCenter = false } = {}) {
    const visible = { getClientRects: () => [{}] };
    const read = { scoreValue: 1, step: '0.000', scoreOptions: [] };
    const block = { readBlockId: 'block', paperRead: [read] };
    const entry = { label: '1(1)①', fullScore: 1, trueIndex: 0, score: '' };
    const items = Array.from({ length: 15 }, (_, index) => ({
        examResultItemId: String(index), saveFileUrl: '//cdn.dongni100.com/upload/answerCard/synthetic/' + index + '.jpg'
    }));
    const parent = {
        type: 5, readPaperType: '1', examPaperId: 'paper', readBlockId: 'block',
        itemBatchList: items, scoreList: [{ score: '' }], readProgressInfo: { myselfReadCount: 0 }, $refs: {},
        isAllImgLoadOver: () => true,
        get batchListChecked() { return items.filter(item => item.active && !item.hide); }
    };
    const vmBoard = {
        $options: { name: 'ScoreBoard' }, type: 5, boardType: '2', $parent: parent, currQuesBlock: block, autoSubmit: false,
        effectScoreList: [entry], scorePointListModel: [entry], $nextTick: queueMicrotask,
        pointScoreChange(score) { parent.scoreList[0].score = entry.score = score; }
    };
    const cards = items.map((item, index) => {
        const src = 'https:' + item.saveFileUrl;
        const wrap = {};
        const image = { ...visible, parentElement: wrap, src, getAttribute: () => item.saveFileUrl,
            complete: true, naturalWidth: 800, naturalHeight: 200 };
        const imgVm = { $el: wrap, readItem: item, saveFileUrl: item.saveFileUrl, showSrcList: [{ src: item.saveFileUrl }],
            saveFileUrlList: [{ src: item.saveFileUrl }] };
        parent.$refs['batch-img-draw-' + index] = [imgVm];
        wrap.__vue__ = imgVm;
        const element = { ...visible, firstElementChild: wrap, classList: { contains: () => Boolean(item.active) },
            querySelectorAll: () => [image], click: () => { item.active = !item.active; } };
        return { image, imgVm, querySelector: () => item.hide ? null : element };
    });
    const receipts = [], saves = [];
    let receipt = 'accepted';
    const button = { ...visible, textContent: '提交', click() {
        const keys = parent.batchListChecked.map(item => item.examResultItemId);
        const score = Number(entry.score);
        saves.push({ keys, score });
        receipts.push({ ...visible, textContent: '提交成功！' + score + '分' });
        if (receipt !== 'accepted') return;
        parent.readProgressInfo.myselfReadCount += keys.length;
        for (const item of parent.batchListChecked) { item.hide = true; item.active = false; }
        parent.scoreList[0].score = entry.score = '';
    } };
    const board = { ...visible, __vue__: vmBoard, querySelectorAll: () => [button] };
    const root = { ...visible, querySelectorAll: () => cards };
    const document = {
        querySelectorAll: selector => selector === '.batch-img-wrap' ? [root] :
            selector === '.el-message.el-message--success' ? receipts : [],
        querySelector: selector => ({
            '#read-paper-score-board': board, '.question-block': { textContent: '题块:1(1)①' }
        })[selector],
        addEventListener() {}, removeEventListener() {}
    };
    root.ownerDocument = document;
    const stored = new Map();
    const readPage = 'https://nicezhuanye.dongni100.com/v2/read-paper?examPaperId=paper&readBlockId=block&readPaperType=1';
    const window = { addEventListener() {}, removeEventListener() {},
        sessionStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value),
            removeItem: key => stored.delete(key) },
        location: new URL(startsAtCenter ? '/v2/center' : readPage, readPage) };
    const source = ['read-paper.js', 'multi-paper.js', 'adapter.js'].map(file =>
        fs.readFileSync(path.join(__dirname, '../src/adapters/dongni', file), 'utf8')).join('\n');
    let routeObserver;
    class Observer {
        constructor(callback) { this.callback = callback; }
        observe(target) {
            assert.ok(target, '页面根元素建立前可以观察文档');
            routeObserver ||= this;
        }
        disconnect() {}
    }
    if (!startsAtCenter) document.body = {};
    vm.runInNewContext(source, { window, document, URLSearchParams, URL, getComputedStyle: () => ({}),
        setTimeout: queueMicrotask, MutationObserver: Observer, console: { warn() {} }, showToast() {} });
    const adapter = window.__AI_MARKER_ADAPTER__;
    return { adapter, read, cards, entry, block, parent, vmBoard, saves, window, root,
        enterReading: () => {
            window.location = new URL(readPage);
            document.body = {};
            routeObserver.callback();
            return window.__AI_MARKER_ADAPTER__;
        },
        refuseReceipt: () => { receipt = 'toast-only'; } };
}

test('懂你在页面根元素建立前等待页内导航并注册阅卷台', async () => {
    const { adapter, enterReading } = fixture({ startsAtCenter: true });
    assert.equal(adapter, undefined);
    const reading = enterReading();
    assert.equal(reading.id, 'dongni');
    assert.equal(await reading.detectMarkingPage(), true);
});

test('懂你评分板先读取题号满分，再按每份答卷核对绑定原图', async () => {
    const { adapter, cards, block, parent } = fixture();
    cards[0].image.complete = false;
    assert.equal(await adapter.detectMarkingPage(), true);
    const [score] = adapter.getScoreInputs();
    assert.equal(score.label, '1(1)①');
    assert.equal(score.maxScore, 1);
    assert.equal(score.roundStep, 0.01);
    assert.equal(adapter.isMultiPaperMode(), true);
    assert.equal(adapter.getPaperIdentity(), null);
    assert.equal(adapter.readMultiPaperSnapshot().papers[0].imageUrls.length, 0);
    cards[0].image.complete = true;
    assert.deepEqual(Array.from(adapter.readMultiPaperSnapshot().papers[0].imageUrls), [cards[0].image.src]);
    parent.itemBatchList[1].active = true;
    assert.equal(adapter.readMultiPaperSnapshot().submissionReady, false);
    cards[0].imgVm.readItem = {};
    assert.equal(adapter.readMultiPaperSnapshot(), null);
    assert.equal(adapter.getScoreInputs().length, 1);
    cards[0].imgVm.readItem = parent.itemBatchList[0];
    block.readBlockId = 'another-block';
    assert.equal(adapter.readMultiPaperSnapshot(), null);
    assert.equal(adapter.getScoreInputs().length, 0);
});

function groupFor(adapter, keys, score, extra = {}) {
    const snapshot = adapter.readMultiPaperSnapshot();
    return { score, scores: [score], taskKey: snapshot.taskKey, signal: new AbortController().signal,
        papers: snapshot.papers.filter(paper => keys.includes(paper.key)), isCurrent: () => true, onDispatch() {}, ...extra };
}

test('懂你按档位保存精确选中的答卷组，待确认时只报告已派发的组', async () => {
    const { adapter, parent, saves, entry, refuseReceipt } = fixture();
    let dispatched = 0;
    const options = { onDispatch() { dispatched++; } };
    const first = groupFor(adapter, ['0', '2', '4'], 1, options);
    assert.equal(entry.score, '');
    assert.equal(parent.batchListChecked.length, 0);
    assert.equal(await adapter.submitMultiPaperGroup(first), 'saved');
    assert.equal(parent.readProgressInfo.myselfReadCount, 3);
    assert.equal(parent.itemBatchList[0].hide, true);
    refuseReceipt();
    assert.equal(await adapter.submitMultiPaperGroup(groupFor(adapter, ['1', '3'], 0, options)), 'unknown');
    assert.equal(dispatched, 2);
    assert.equal(parent.readProgressInfo.myselfReadCount, 3);
    assert.deepEqual(saves, [{ keys: ['0', '2', '4'], score: 1 }, { keys: ['1', '3'], score: 0 }]);
});

test('懂你原站多选、已有待提交分数和不可选分值均阻断写回', async () => {
    const { adapter, read, entry, parent, vmBoard, saves } = fixture();
    parent.itemBatchList[0].active = true;
    parent.itemBatchList[1].active = true;
    assert.match(await adapter.prepareMultiPaper(), /取消全选/);
    assert.equal(await adapter.submitMultiPaperGroup(groupFor(adapter, ['0', '1'], 1)), 'blocked');
    assert.equal(parent.batchListChecked.length, 2);
    parent.itemBatchList[0].active = parent.itemBatchList[1].active = false;
    entry.score = parent.scoreList[0].score = '1';
    assert.equal(await adapter.submitMultiPaperGroup(groupFor(adapter, ['1'], 0)), 'blocked');
    assert.equal(entry.score, '1');
    entry.score = parent.scoreList[0].score = '';
    vmBoard.autoSubmit = true;
    assert.equal(await adapter.prepareMultiPaper(), '');
    assert.equal(vmBoard.autoSubmit, false);
    read.scoreOptions = ['0.5', '1'];
    assert.equal(await adapter.submitMultiPaperGroup(groupFor(adapter, ['1'], 0)), 'blocked');
    assert.equal(await adapter.submitMultiPaperGroup(groupFor(adapter, ['1'], 0.5)), 'saved');
    assert.deepEqual(saves, [{ keys: ['1'], score: 0.5 }]);
});

test('懂你提交前撤销给分与选卡，换批短暂隐藏时保留阅卷页', async () => {
    const { adapter, parent, entry, vmBoard, saves, root } = fixture();
    parent.isAllImgLoadOver = () => false;
    assert.equal(await adapter.submitMultiPaperGroup(groupFor(adapter, ['0'], 0)), 'blocked');
    assert.equal(parent.batchListChecked.length, 0);
    parent.isAllImgLoadOver = () => true;
    const controller = new AbortController();
    vmBoard.pointScoreChange = score => {
        entry.score = parent.scoreList[0].score = score;
        if (score === '0') controller.abort();
    };
    assert.equal(await adapter.submitMultiPaperGroup(groupFor(adapter, ['0'], 0, { signal: controller.signal })), 'blocked');
    assert.equal(entry.score, '');
    assert.equal(parent.batchListChecked.length, 0);
    assert.deepEqual(saves, []);
    root.getClientRects = () => [];
    parent.loading = true;
    assert.equal(adapter.isMarkingPage(), true);
    assert.equal(adapter.readMultiPaperSnapshot(), null);
    root.getClientRects = () => [{}];
    parent.loading = false;
    assert.equal(adapter.readMultiPaperSnapshot().papers.length, 15);
    const old = adapter.readMultiPaperSnapshot().papers[0];
    const options = { paperId: JSON.stringify([adapter.getTaskIdentifier(), old.key]) };
    assert.equal(await adapter.waitForNextPaper(old.imageUrls[0], options), false);
    parent.itemBatchList[0].hide = true;
    assert.equal(await adapter.waitForNextPaper(old.imageUrls[0], options), true);
});
