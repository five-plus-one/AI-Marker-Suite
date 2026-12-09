const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '../src/core/multi-paper-review.js'), 'utf8');
const { createMultiPaperReview, createMultiPaperReceipts } = vm.runInNewContext(source + '\n({ createMultiPaperReview, createMultiPaperReceipts })', { AbortController });
const nextTick = () => new Promise(resolve => setImmediate(resolve));
const paper = (key, revision = key) => ({ key, revision, label: key, imageUrls: [key] });

test('批量图片 403 留在阅卷页，单卷沿用已启用的刷新策略', async () => {
    const imageSource = readFileSync(path.join(__dirname, '../src/core/image.js'), 'utf8');
    const schedules = [], storageWrites = [];
    const { fetchImageAsBase64, createMultiPaperGrader } = vm.runInNewContext(
        imageSource + '\n' + source + '\n({ fetchImageAsBase64, createMultiPaperGrader })', {
            window: { aiGradingState: { autoRefreshOn403: true } },
            GM_xmlhttpRequest(options) {
                queueMicrotask(() => options.onload({ status: 403 }));
                return { abort() {} };
            },
            setTimeout(callback) { schedules.push(callback); },
            sessionStorage: { setItem: (...entry) => storageWrites.push(entry) },
            console: { log() {}, warn() {} }
        });
    const signal = new AbortController().signal;
    await assert.rejects(createMultiPaperGrader({}, {})(paper('https://example.test/answer.png'), signal), /状态码: 403/);
    assert.equal(schedules.length, 0);
    assert.deepEqual(storageWrites, []);
    await assert.rejects(fetchImageAsBase64('https://example.test/answer.png', signal), /页面刷新中/);
    assert.equal(schedules.length, 1);
    assert.deepEqual(storageWrites, [['ai-grading-auto-resume', 'true']]);
});

function fixture(options = {}) {
    let snapshot = {
        taskKey: 'exam-1/question-1',
        question: '第1题',
        maxScore: 2,
        step: 0.5,
        submissionReady: true,
        papers: ['A', 'B', 'C', 'D'].map(key => paper(key))
    };
    Object.assign(snapshot, options.snapshot);
    const requests = new Map();
    const writes = [];
    const review = createMultiPaperReview({
        concurrency: 2,
        receipts: options.receipts, onSaved: options.onSaved,
        readSnapshot: () => snapshot,
        grade: (value, signal) => new Promise((resolve, reject) => {
            requests.set(value.key, { value, signal, resolve, reject });
        }),
        submitGroup: async group => {
            writes.push({ score: group.score, keys: Array.from(group.papers, value => value.key) });
            if (options.submitGroup) return options.submitGroup(group, update);
            update({ papers: snapshot.papers.filter(value => !group.papers.some(target => target.key === value.key)) });
            return 'saved';
        }
    });
    function update(fields) { snapshot = { ...snapshot, ...fields }; }
    function status(key) { return review.view().rows.find(row => row.key === key)?.status; }
    return { review, update, requests, writes, status };
}

test('限制并发并逐份发布，快速答卷可先确认', async () => {
    const { review, requests, status, writes } = fixture();
    assert.equal(review.addVisiblePapers(), 4);
    assert.deepEqual([...requests.keys()], ['A', 'B']);
    requests.get('B').resolve({ score: 0, basis: '未作答' });
    await nextTick();
    assert.deepEqual([...requests.keys()], ['A', 'B', 'C']);
    assert.deepEqual(Array.from(review.view().rows, row => row.key), ['A', 'B', 'C', 'D']);
    assert.equal(status('A'), 'scoring');
    const plan = review.prepareConfirmation(['B']);
    assert.equal(plan[0].score, 0);
    requests.get('C').resolve({ score: 2 });
    await nextTick();
    assert.equal(await review.submit(plan), 'saved');
    assert.deepEqual(writes, [{ score: 0, keys: ['B'] }]);
    assert.equal(status('B'), 'saved');
    assert.equal(status('C'), 'ready');
});

test('同一次确认按分值依次保存，保存中的重复请求被忽略', async () => {
    let finish;
    const { review, requests, writes, status } = fixture({
        submitGroup: (group, update) => group.score === 2 ?
            new Promise(resolve => {
                finish = () => { update({ papers: ['B', 'C', 'D'].map(key => paper(key)) }); resolve('saved'); };
            }) : 'saved'
    });
    review.addVisiblePapers();
    requests.get('A').resolve({ score: 2 });
    requests.get('B').resolve({ score: 0.5 });
    await nextTick();
    const plan = review.prepareConfirmation(['B', 'A']);
    assert(Object.isFrozen(plan) && Object.isFrozen(plan[0].papers[0]));
    const save = review.submit(plan);
    assert.equal(await review.submit(plan), 'blocked');
    assert.equal(status('A'), 'submitting');
    assert.deepEqual(writes, [{ score: 2, keys: ['A'] }]);
    finish();
    assert.equal(await save, 'saved');
    assert.deepEqual(writes, [{ score: 2, keys: ['A'] }, { score: 0.5, keys: ['B'] }]);
});

test('未知保存状态保留已保存组并停止后续组', async () => {
    const { review, requests, writes, status } = fixture({
        submitGroup: (group, update) => {
            if (group.score === 2) {
                update({ papers: ['B', 'C', 'D'].map(key => paper(key)) });
                return 'saved';
            }
            return 'unknown';
        }
    });
    review.addVisiblePapers();
    requests.get('A').resolve({ score: 2 });
    requests.get('B').resolve({ score: 1 });
    await nextTick();
    requests.get('C').resolve({ score: 0 });
    await nextTick();
    assert.equal(await review.submit(review.prepareConfirmation(['C', 'B', 'A'])), 'unknown');
    assert.deepEqual(writes, [{ score: 2, keys: ['A'] }, { score: 1, keys: ['B'] }]);
    assert.equal(status('A'), 'saved');
    assert.equal(status('B'), 'unknown');
    assert.equal(status('C'), 'ready');
    assert.equal(review.prepareConfirmation(['B']), null);
    assert.equal(review.prepareConfirmation(['C'])[0].papers[0].key, 'C');
});

test('改分、切图变化和原生选卷变化要求重新核对', async () => {
    const { review, requests, update, writes, status } = fixture();
    review.addVisiblePapers();
    requests.get('A').resolve({ score: 1 });
    requests.get('B').resolve({ score: 2 });
    await nextTick();
    const plan = review.prepareConfirmation(['A', 'B']);
    assert.equal(review.setScore('A', 1.5), true);
    assert.equal(await review.submit(plan), 'blocked');
    const secondPlan = review.prepareConfirmation(['A']);
    update({ submissionReady: false });
    assert.equal(await review.submit(secondPlan), 'blocked');
    update({ submissionReady: true, papers: [paper('B', 'changed'), paper('A')] });
    review.refresh();
    assert.equal(status('B'), 'stale');
    assert.equal(review.prepareConfirmation(['B']), null);
    assert.deepEqual(writes, []);
});

test('识别失败可单独重试，疑难和非法分数需教师给分', async () => {
    const { review, requests, status } = fixture();
    review.addVisiblePapers();
    requests.get('A').reject(new Error('model unavailable'));
    requests.get('B').resolve({ score: 0, reviewRequired: true });
    await nextTick();
    assert.equal(status('A'), 'failed');
    assert.equal(status('B'), 'review');
    assert.equal(review.setScore('B', 0.2), false);
    assert.equal(review.setScore('B', 0), true);
    assert.equal(status('B'), 'ready');
    assert.equal(review.retry('A'), true);
    requests.get('C').resolve({ score: 2.5 });
    await nextTick();
    requests.get('A').resolve({ score: 1 });
    await nextTick();
    assert.equal(status('A'), 'ready');
    assert.equal(status('C'), 'review');
});

test('切题终止请求，同题下一批可追加且不复用先前答卷', async () => {
    const { review, requests, update, status, writes } = fixture();
    review.addVisiblePapers();
    update({ papers: [paper('B'), paper('E')] });
    review.refresh();
    assert.equal(status('A'), 'stale');
    assert.equal(review.addVisiblePapers(), 1);
    requests.get('A').resolve({ score: 2 });
    await nextTick();
    assert(requests.has('E'));
    update({ taskKey: 'exam-1/question-2' });
    review.refresh();
    assert.equal(requests.get('E').signal.aborted, true);
    requests.get('E').resolve({ score: 2 });
    await nextTick();
    assert.equal(status('E'), 'paused');
    assert.equal(review.addVisiblePapers(), 0);
    assert.deepEqual(writes, []);
});


test('同样总分的不同给分向量分别提交', async () => {
    const { review, requests } = fixture({ snapshot: { units: [
        { label: '①', maxScore: 1, step: 1 }, { label: '②', maxScore: 1, step: 1 }
    ] } });
    review.addVisiblePapers();
    requests.get('A').resolve({ scores: [1, 0] });
    requests.get('B').resolve({ scores: [0, 1] });
    await nextTick();
    const plan = review.prepareConfirmation(['A', 'B']);
    assert.deepEqual(Array.from(plan, group => Array.from(group.scores)), [[1, 0], [0, 1]]);
    assert.equal(await review.submit(plan), 'saved');
});

test('换批加载时保留状态，旧批全部入账后第 16 张接续', async () => {
    const cards = Array.from({ length: 15 }, (_, index) => paper(String(index + 1)));
    let snapshot = { taskKey: 'exam', question: '1', maxScore: 1, step: 1, papers: cards, submissionReady: true };
    const original = snapshot;
    const review = createMultiPaperReview({
        readSnapshot: () => snapshot, grade: async () => ({ score: 1 }),
        submitGroup: async () => { snapshot = null; return 'saved'; }
    });
    review.addVisiblePapers();
    await nextTick();
    const plan = review.prepareConfirmation(cards.map(card => card.key));
    assert.equal(await review.submit(plan), 'saved');
    assert.equal(review.nextBatch(), false);
    assert.equal(review.view().stopped, false);
    assert.equal(review.view().rows.length, 15);
    snapshot = { ...original, papers: [{ ...paper('16'), imageUrls: [] }] };
    assert.equal(review.nextBatch(), false);
    assert.equal(review.view().rows.length, 15);
    snapshot = { ...original, papers: [paper('16')] };
    assert.equal(review.nextBatch(), true);
    assert.equal(review.view().rows[0].key, '16');
    assert.equal(review.view().offset, 15);
});

test('旧记录迁移后，核对状态可以按答卷解除并在重开后恢复', async () => {
    const task = 'exam-1/question-1';
    const values = new Map([
        ['ai-multi-paper-pending:' + task, '1'],
        ['ai-grading-dongni-submit:' + task, 'A']
    ]);
    const storage = {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: key => values.delete(key)
    };
    const receipts = createMultiPaperReceipts(task, storage);
    assert.equal(values.has('ai-multi-paper-pending:' + task), false);
    assert.equal(values.has('ai-grading-dongni-submit:' + task), false);
    assert.equal(receipts.legacy(), true);
    const { review, requests, status } = fixture({ receipts, submitGroup: group => { group.onDispatch(); return 'unknown'; } });
    review.addVisiblePapers();
    assert.equal(status('A'), 'unknown');
    receipts.clearLegacy();
    assert.equal(await review.reconcile('A', false), true);
    assert.equal(status('A'), 'failed');
    requests.get('B').resolve({ score: 1 });
    await nextTick();
    assert.equal(await review.submit(review.prepareConfirmation(['B'])), 'unknown');
    const recovered = createMultiPaperReceipts(task, storage);
    assert.deepEqual(Array.from(recovered.list(), row => row.key), ['B']);
    recovered.clear(['B']);
    assert.equal(createMultiPaperReceipts(task, storage).list().length, 0);
});
