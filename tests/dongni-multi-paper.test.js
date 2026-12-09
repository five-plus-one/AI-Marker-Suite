const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function fixture() {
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
    const window = { removeEventListener() {},
        location: new URL('https://nicezhuanye.dongni100.com/v2/read-paper?examPaperId=paper&readBlockId=block&readPaperType=1') };
    const source = ['read-paper.js', 'multi-paper.js', 'adapter.js'].map(file =>
        fs.readFileSync(path.join(__dirname, '../src/adapters/dongni', file), 'utf8')).join('\n');
    vm.runInNewContext(source, { window, document, URLSearchParams, URL, getComputedStyle: () => ({}),
        setTimeout: queueMicrotask, MutationObserver: class { observe() {} disconnect() {} } });
    const adapter = window.__AI_MARKER_ADAPTER__;
    const submit = (indexes, score) => {
        const snapshot = adapter.readMultiPaperSnapshot();
        return adapter.submitMultiPaperGroup({ taskKey: snapshot.taskKey, score, isCurrent: () => true,
            signal: new AbortController().signal, papers: snapshot.papers.filter(paper => indexes.includes(paper.key)) });
    };
    return { adapter, read, cards, block, parent, vmBoard, saves, submit, refuseReceipt: () => { receipt = 'toast-only'; } };
}

test('懂你批量阅卷逐卡绑定图源，答卷未就绪时保持其他答卷可读取', async () => {
    const { adapter, cards, block } = fixture();
    assert.equal(await adapter.detectMarkingPage(), true);
    assert.equal(adapter.isMultiPaperMode(), true);
    assert.equal(adapter.getPaperIdentity(), null);
    const snapshot = adapter.readMultiPaperSnapshot();
    assert.equal(snapshot.question, '1(1)①');
    assert.equal(snapshot.maxScore, 1);
    assert.equal(snapshot.step, 0.01);
    assert.equal(snapshot.papers.length, 15);
    assert.equal(new Set(snapshot.papers.map(paper => paper.key)).size, 15);
    for (const [index, paper] of snapshot.papers.entries()) {
        assert.deepEqual(Array.from(paper.imageUrls), [cards[index].image.src]);
    }
    cards[0].image.complete = false;
    assert.equal(adapter.readMultiPaperSnapshot().papers[0].imageUrls.length, 0);
    assert.equal(adapter.readMultiPaperSnapshot().papers[1].imageUrls.length, 1);
    cards[0].imgVm.readItem = {};
    assert.equal(adapter.readMultiPaperSnapshot(), null);
    cards[0].imgVm.readItem = cards[1].imgVm.readItem;
    block.readBlockId = 'another-block';
    assert.equal(adapter.readMultiPaperSnapshot(), null);
});

test('懂你只派发同分命中的答卷，保留隐藏卡位并确认实际已阅计数', async () => {
    const { adapter, parent, saves, submit, refuseReceipt } = fixture();
    assert.equal(await submit(['1', '8'], 1), 'saved');
    assert.equal(adapter.readMultiPaperSnapshot().papers.length, 13);
    assert.equal(parent.readProgressInfo.myselfReadCount, 2);
    assert.equal(await submit(['2'], 0), 'saved');
    assert.deepEqual(saves, [{ keys: ['1', '8'], score: 1 }, { keys: ['2'], score: 0 }]);
    refuseReceipt();
    assert.equal(await submit(['3'], 0), 'unknown');
    assert.equal(parent.readProgressInfo.myselfReadCount, 3);
});

test('懂你保留原生已选答卷，并且固定档位与自动提交守卫在派发前生效', async () => {
    const { read, parent, vmBoard, saves, submit } = fixture();
    parent.itemBatchList[0].active = true;
    assert.equal(await submit(['1'], 1), 'blocked');
    assert.equal(parent.itemBatchList[0].active, true);
    parent.itemBatchList[0].active = false;
    vmBoard.autoSubmit = true;
    assert.equal(await submit(['1'], 1), 'blocked');
    vmBoard.autoSubmit = false;
    read.scoreOptions = ['0.5', '1'];
    assert.equal(await submit(['1'], 0), 'blocked');
    assert.equal(await submit(['1'], 0.5), 'saved');
    assert.deepEqual(saves, [{ keys: ['1'], score: 0.5 }]);
});
