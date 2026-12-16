const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '../src/core/multi-paper-review.js'), 'utf8');
const runtime = readFileSync(path.join(__dirname, '../src/core/runtime.js'), 'utf8');
const imageSource = readFileSync(path.join(__dirname, '../src/core/image.js'), 'utf8');
const engine = readFileSync(path.join(__dirname, '../src/core/ai-engine.js'), 'utf8');
const imageGate = engine.slice(engine.indexOf('function probeImageDimensions('), engine.indexOf('function filterUsableImagesForAI(')) +
    engine.match(/function filterUsableImagesForAI\(list\) \{[\s\S]*?\n\}/)[0];
const { createMultiPaperReview, createMultiPaperReceipts } = vm.runInNewContext(runtime + '\n' + source +
    '\n({ createMultiPaperReview, createMultiPaperReceipts })', { AbortController, setTimeout, clearTimeout });
const nextTick = () => new Promise(resolve => setImmediate(resolve));
const paper = (key, revision = key) => ({ key, revision, label: key, imageUrls: [key] });

test('评分失败显示可操作的原因，服务商错误正文不进入答卷卡', () => {
    const explain = vm.runInNewContext(runtime + '\n gradingFailureMessage', {});
    assert.match(explain({ code: 'AI_MODEL_ACCESS', message: 'private error payload' }), /令牌无权.*切换模型/);
    assert.match(explain({ code: 'BILLING_LIMIT' }), /余额不足/);
    assert.match(explain({ code: 'AI_TIMEOUT' }), /超时/);
    assert.match(explain({ code: 'AI_RESPONSE_INVALID' }), /返回格式异常/);
    assert.doesNotMatch(explain(new Error('private error payload')), /private/);
});

test('批量图片 403 留在阅卷页，单卷沿用已启用的刷新策略', async () => {
    const schedules = [], storageWrites = [];
    const { fetchImageAsBase64, createMultiPaperGrader } = vm.runInNewContext(
        imageSource + '\n' + runtime + '\n' + source + '\n({ fetchImageAsBase64, createMultiPaperGrader })', {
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
    const outcome = await createMultiPaperGrader({}, {})(paper('https://example.test/answer.png'), signal);
    assert.equal(outcome.retryStage, 'image');
    assert.equal(outcome.message, '图片下载失败（HTTP 403）');
    assert.equal(outcome.retryReason, outcome.message);
    assert.equal(schedules.length, 0);
    assert.deepEqual(storageWrites, []);
    await assert.rejects(fetchImageAsBase64('https://example.test/answer.png', signal), /页面刷新中/);
    assert.equal(schedules.length, 1);
    assert.deepEqual(storageWrites, [['ai-grading-auto-resume', 'true']]);
});

function imageFixture(request) {
    const state = { isPaused: true };
    const downloads = [], evaluations = [];
    const { fetchImageAsBase64, createMultiPaperGrader } = vm.runInNewContext(
        imageSource + '\n' + imageGate + '\n' + runtime + '\n' + source + '\n({ fetchImageAsBase64, createMultiPaperGrader })', {
            atob,
            window: { aiGradingState: state, btoa },
            GM_xmlhttpRequest(options) {
                downloads.push(options.url);
                return request(options);
            },
            setTimeout(callback) { queueMicrotask(callback); },
            clearTimeout() {},
            console: { warn() {} },
            callAIGrading: async images => {
                evaluations.push(images);
                return { score: 3 };
            },
            calculateGradingResult: result => ({ finalScore: result.score }),
            isExplicitlyBlankGradingResult: () => false
        });
    return {
        state, downloads, evaluations, fetchImageAsBase64,
        grade: createMultiPaperGrader({}, { scoring: { maxScore: 3, units: [] } })
    };
}

function pngResponse(width, height) {
    const header = new Uint8Array(24);
    header.set([0x89, 0x50, 0x4e, 0x47]);
    const digits = new DataView(header.buffer);
    digits.setUint32(16, width);
    digits.setUint32(20, height);
    return { status: 200, response: header.buffer };
}

test('单份暂停残留不影响同屏十五张合法长条答卷，单份仍响应暂停', async () => {
    const env = imageFixture(options => {
        queueMicrotask(() => options.onload(pngResponse(1380, 28)));
        return { abort() {} };
    });
    const signal = new AbortController().signal;
    await assert.rejects(env.fetchImageAsBase64('single', signal), /用户主动暂停/);
    assert.equal(env.downloads.length, 0);
    const results = await Promise.all(Array.from({length: 15}, (_, i) => env.grade(paper(String(i)), signal)));
    assert.ok(results.every(result => result.score === 3));
    assert.equal(env.state.isPaused, true);
    assert.equal(env.downloads.length, 15);
    assert.equal(env.evaluations.length, 15);
});

test('同屏取图报告各自的 HTTP、超时、网络、空图与尺寸原因，并隔离敏感内容', async () => {
    const env = imageFixture(options => {
        const respond = {
            'http403': () => options.onload({ status: 403, responseText: 'private response' }),
            timeout: () => options.ontimeout(),
            network: () => options.onerror(),
            empty: () => options.onload({ status: 200, response: new ArrayBuffer(0) }),
            small: () => options.onload(pngResponse(900, 4)),
            wide: () => options.onload(pngResponse(3000, 20))
        };
        queueMicrotask(respond[options.url] ?? (() => options.onload(pngResponse(1380, 28))));
        return { abort() {} };
    });
    const signal = new AbortController().signal;
    for (const [url, expected] of [
        ['http403', /HTTP 403/], ['timeout', /图片下载超时/], ['network', /无法连接图片服务器/],
        ['empty', /图片下载结果为空/], ['small', /第 2 张.*尺寸过小.*900×4/], ['wide', /第 2 张.*极端比例.*3000×20/]
    ]) {
        const result = await env.grade({ imageUrls: ['good', url] }, signal);
        assert.equal(result.retryStage, 'image');
        assert.equal(result.retryReason, result.message);
        assert.match(result.message, expected);
        assert.doesNotMatch(result.message, /private|不完整/);
    }
    assert.deepEqual(env.evaluations, []);
});

test('取消同屏批改会中止取图且不产生图片异常记录', async () => {
    const controller = new AbortController();
    let aborts = 0;
    const env = imageFixture(options => ({ abort() { aborts++; options.onabort(); } }));
    const outcome = env.grade(paper('pending'), controller.signal);
    assert.equal(env.downloads.length, 1);
    controller.abort();
    assert.equal(await outcome, undefined);
    assert.equal(aborts, 1);
    assert.deepEqual(env.evaluations, []);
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
    const review = (options.createReview || createMultiPaperReview)({
        concurrency: options.concurrency ?? 2,
        resumePolicy: options.resumePolicy,
        receipts: options.receipts, onSaved: options.onSaved,
        retryLimit: options.retryLimit, retryDelay: options.retryDelay, unattended: options.unattended,
        onChange: options.onChange,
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

async function waitFor(condition) {
    const deadline = Date.now() + 1500;
    while (!condition()) {
        assert.ok(Date.now() < deadline, '答卷没有进入预期状态');
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

function grader(config, mode, responses, confirmation = () => 'written') {
    const grading = vm.runInNewContext(runtime + '\n' + source + '\ncreateMultiPaperGrader', {
        callAIGrading: async () => responses.shift(),
        filterUsableImagesForAI: images => ({ kept: images, removed: [] }),
        calculateGradingResult: result => ({ finalScore: result.score }),
        confirmStudentAnswerStatus: confirmation,
        makeBlankGradingResult: () => ({ score: 0, answerStatus: '未作答', studentAnswer: '未作答' }),
        isExplicitlyBlankGradingResult: result => result.answerStatus === '未作答'
    });
    return grading({ fetchImageAsBase64: async url => url }, { ...config, scoring: { maxScore: 1, units: [] } }, mode);
}

test('普通和无人保留部分不清的合法分数，核对开关关闭时也保留合法的无法辨认结果', async () => {
    const signal = new AbortController().signal;
    for (const mode of ['normal', 'unattended']) {
        for (const policy of ['recover', 'retry', 'pause']) {
            const config = { answerStatusCheck: false, retryPolicy: { unattendedAnswerFailure: policy } };
            const score = await grader(config, mode, [{ score: 1, answerStatus: '无法辨认' }])(paper('A'), signal);
            assert.equal(score.score, 1);
            assert.equal(score.reviewRequired, undefined);
        }
        const score = await grader({ answerStatusCheck: true }, mode, [
            { score: 1, answerStatus: '部分不清', studentAnswer: '山河破碎风飘絮' }
        ])(paper('A'), signal);
        assert.equal(score.score, 1);
        assert.equal(score.reviewRequired, undefined);
    }
    const trial = await grader({ answerStatusCheck: true }, 'trial', [{ score: 1, answerStatus: '部分不清' }])(paper('A'), signal);
    assert.equal(trial.reviewRequired, true);
    assert.equal(trial.retryReason, '');
    assert.match(trial.message, /部分作答不清/);
});

test('无人默认复查确认空白后给零分，有作答时重评，显式暂停策略保留人工核对', async () => {
    const signal = new AbortController().signal;
    for (const status of ['blank', 'written']) {
        let checks = 0;
        const run = grader({ answerStatusCheck: true }, 'unattended',
            [{ score: 0, answerStatus: '无法辨认' }, { score: 1, answerStatus: '可辨认' }], () => { checks++; return status; });
        const previousReview = await run(paper('A'), signal);
        assert.equal(previousReview.recoverOriginal, true);
        const score = await run(paper('A'), signal, { previousReview });
        assert.equal(score.score, status === 'blank' ? 0 : 1);
        assert.equal(checks, 1);
    }
    const run = grader({ answerStatusCheck: true, retryPolicy: { unattendedAnswerFailure: 'pause' } }, 'unattended',
        [{ score: 0, answerStatus: '无法辨认' }]);
    assert.equal((await run(paper('A'), signal)).retryReason, '');
});

test('缺图和不清楚的答卷会退避重试，另一份答卷可以先评分', async () => {
    const delays = [];
    const { review, update, requests, status } = fixture({
        concurrency: 1, retryLimit: 2, retryDelay: 10,
        snapshot: { papers: [{ ...paper('A'), imageUrls: [] }, paper('B')] },
        onChange: state => delays.push(...state.rows.map(row => row.message).filter(message => message?.includes('正在自动重试')))
    });
    review.addVisiblePapers();
    await waitFor(() => requests.has('B'));
    update({ papers: [paper('A'), paper('B')] });
    requests.get('B').resolve({ score: 1 });
    await waitFor(() => requests.has('A'));
    const first = requests.get('A');
    first.resolve({ reviewRequired: true, retryReason: '作答状态需要核对' });
    await waitFor(() => requests.get('A') !== first);
    requests.get('A').resolve({ score: 1 });
    await waitFor(() => status('A') === 'ready');
    assert.equal(status('B'), 'ready');
    assert.ok(delays.some(message => message.includes('答卷图片未就绪')));
    assert.ok(delays.some(message => message.includes('作答状态需要核对')));
});

test('暂停和换屏即时取消正在重评的请求，迟到的分数无法写回', async () => {
    for (const action of ['pause', 'switch', 'cancel']) {
        const { review, requests, update, status } = fixture({
            retryLimit: 1, retryDelay: 1, snapshot: { papers: [paper('A')] }
        });
        review.addVisiblePapers();
        const first = requests.get('A');
        first.resolve({ reviewRequired: true, retryReason: '暂未获得有效分数' });
        await waitFor(() => requests.get('A') !== first);
        const second = requests.get('A');
        if (action === 'pause') review.setPaused(true);
        if (action === 'switch') { update({ papers: [paper('B')] }); review.refresh(); }
        if (action === 'cancel') review.stop();
        assert.equal(second.signal.aborted, true);
        second.resolve({ score: 1 });
        await nextTick();
        assert.equal(status('A'), ({ pause: 'queued', switch: 'stale', cancel: 'paused' })[action]);
        if (action === 'pause') {
            review.setPaused(false);
            await waitFor(() => requests.get('A') !== second);
            requests.get('A').resolve({ score: 1 });
            await waitFor(() => status('A') === 'ready');
        }
    }
});

test('同屏逐卷自动继续，手动暂停和切卷中止等待，次数用完保留过滤原因', async () => {
    for (const action of ['pause', 'change', 'retry', 'disable']) {
        let wake;
        const createReview = vm.runInNewContext(runtime + '\n' + source + '\ncreateMultiPaperReview', {
            AbortController, setTimeout(callback, delay) { assert.equal(delay, 5000); wake = callback; }, clearTimeout() {}
        });
        const { review, requests, update } = fixture({
            createReview, resumePolicy: { enabled: true, seconds: 5, limit: 1 }, snapshot: { papers: [paper('A')] }
        });
        review.addVisiblePapers();
        const first = requests.get('A');
        const error = Object.assign(new Error(), { code: 'AI_CONTENT_FILTER' });
        first.reject(error);
        await nextTick();
        assert.match(review.view().rows[0].message, /自动继续/);
        if (action === 'pause') review.setPaused(true);
        if (action === 'disable') review.setRetryPolicy({ resumePolicy: { enabled: false } });
        if (action === 'change') update({ papers: [paper('A', 'new')] });
        wake();
        await nextTick();
        const second = requests.get('A');
        if (action === 'retry') {
            assert.notEqual(second, first);
            second.reject(error);
            await nextTick();
            assert.equal(review.view().rows[0].status, 'failed');
            assert.match(review.view().rows[0].message, /敏感词/);
        } else assert.equal(second, first);
        review.stop();
    }
});

test('自动重试耗尽才交给教师核对，手动重评仍可恢复', async () => {
    const { review, requests, status } = fixture({
        retryLimit: 1, retryDelay: 1, snapshot: { papers: [paper('A')] }
    });
    review.addVisiblePapers();
    const first = requests.get('A');
    const invalid = { reviewRequired: true, retryReason: '暂未获得有效分数', message: '请核对原卷并给分' };
    first.resolve(invalid);
    await waitFor(() => requests.get('A') !== first);
    requests.get('A').resolve(invalid);
    await waitFor(() => status('A') === 'review');
    assert.equal(review.retry('A'), true);
    requests.get('A').resolve({ score: 1 });
    await waitFor(() => status('A') === 'ready');
});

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

test('同屏提交只重试明确未发出的原卷，已发出、切卷或暂停立即停止', async () => {
    for (const reason of ['retry', 'sent', 'change', 'pause']) {
        const { review, requests, writes } = fixture({
            retryLimit: 1, retryDelay: 1, snapshot: { papers: [paper('A')] },
            submitGroup(group, update) {
                if (writes.length > 1) return 'saved';
                if (reason === 'sent') group.onDispatch();
                if (reason === 'change') update({ papers: [paper('A', 'changed')] });
                if (reason === 'pause') review.setPaused(true);
                return 'blocked';
            }
        });
        review.addVisiblePapers();
        requests.get('A').resolve({ score: 1 });
        await nextTick();
        const status = await review.submit(review.prepareConfirmation(['A']));
        assert.equal(status, reason === 'retry' ? 'saved' : reason === 'sent' ? 'unknown' : 'blocked');
        assert.equal(writes.length, reason === 'retry' ? 2 : 1);
        review.stop();
    }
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


test('整批评分等全部到齐，同一份确认保留每张答卷的独立分数', async () => {
    const snapshot = { taskKey: 'task', question: '18', maxScore: 6, step: 1,
        papers: [paper('A'), paper('B')], submitTogether: true, submissionReady: true };
    let release, writes = [];
    const review = createMultiPaperReview({
        readSnapshot: () => snapshot,
        grade: async p => p.key === 'A' ? { score: 5 } : new Promise(resolve => { release = resolve; }),
        submitGroup: async group => {
            group.onDispatch();
            writes.push(Array.from(group.papers, p => [p.key, ...p.scores]));
            return 'saved';
        }
    });
    assert.equal(review.addVisiblePapers(1), 0);
    assert.equal(review.addVisiblePapers(2), 2);
    await nextTick();
    assert.equal(review.prepareConfirmation(['A']), null);
    release({ score: 0 });
    await nextTick();
    assert.equal(review.prepareConfirmation(['A']), null);
    const keys = ['B', 'A'];
    const plan = review.prepareConfirmation(keys);
    assert.equal(plan.length, 1);
    assert.equal(Object.isFrozen(plan[0].papers[0].scores), true);
    snapshot.papers.push(paper('C'));
    assert.equal(await review.submit(plan), 'blocked');
    assert.equal(writes.length, 0);
    snapshot.papers.pop();
    assert.equal(await review.submit(review.prepareConfirmation(keys)), 'saved');
    assert.deepEqual(writes, [[['B', 0], ['A', 5]]]);
    assert.equal(review.view().rows.every(row => row.status === 'saved'), true);
    snapshot.papers = [paper('C'), paper('D')];
    assert.equal(review.nextBatch(1), false);
    assert.equal(review.view().rows[0].key, 'A');
});

test('整批发出后结果不明确时，每份都需核对，不能部分重试', async () => {
    const snapshot = { taskKey: 'task', question: '18', maxScore: 6, step: 1,
        papers: [paper('A'), paper('B')], submitTogether: true, submissionReady: true };
    const review = createMultiPaperReview({
        readSnapshot: () => snapshot, grade: async () => ({ score: 6 }),
        submitGroup: async group => { group.onDispatch(); throw Error('超时'); }
    });
    review.addVisiblePapers();
    await nextTick();
    assert.equal(await review.submit(review.prepareConfirmation(['A', 'B'])), 'unknown');
    assert.equal(review.view().rows.every(row => row.status === 'unknown'), true);
    assert.equal(review.prepareConfirmation(['A','B']), null);
    snapshot.submitTogether = false;
    review.refresh();
    assert.equal(review.view().stopped, true);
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
