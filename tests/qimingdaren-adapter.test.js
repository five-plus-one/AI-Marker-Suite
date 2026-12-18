const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { makeStub, loadOne, loadAdapters, readSrc } = require('./_adapter-matrix');

const host = 'ks.qimingdaren.com';
const search = '?examId=101102&uniqueId=865ab1758f5440243e3a1c9668b57ef8&examPaperId=205122';
const IMAGE = student => 'https://tlhxx.oss-cn-chengdu.aliyuncs.com/srcImgOK/101102/205122/' + student
    + '/srcImgOK.png?x-oss-process=image/crop,x_68,y_675,w_1357,h_254';
const turn = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate, label) {
    for (let i = 0; i < 400 && !predicate(); i++) await turn();
    assert.ok(predicate(), label);
}

// 原站页面：Vue 实例保存答卷、满分和进度，分数框经 input 事件同步答卷得分，表单提交保存后加载下一份。
function fixture() {
    const page = makeStub({ host, path: '/readpaper/center', search });
    const visible = { getClientRects: () => [{}] };
    const question = { id: 337425, examPaperQuestionItemId: 337425, structureNumber: '1', score: 4, isStep: 0, isCut: 0, pointScale: 0, lowScoreWarn: 0 };
    const vmApp = { questions: [question], questionsIndex: 0, nowQuestions: null, pageType: 1, pageSize: 1, isCut: 0, scoreMode: 1,
        scoreMineReadonly: false, isCrosswise: false, markSaveSubmit: false, minReadTime: { full: 0, time: 0 }, ifScoreStep: 1, scoreFull: 4,
        scoreMine: '', timeV: 1797581136677, batchIntervalTime: 180,
        topProgress: [{ me: true, hasReadNum: 0, readNum: 371 }], totalProgress: { total: 371, hasRead: 0 } };
    page.vmApp = vmApp;
    const requests = [];
    page.XMLHttpRequest = class {
        constructor() { this.status = 0; this.responseText = ''; this.handlers = {}; requests.push(this); }
        open(method, url) { this.method = method; this.url = url; }
        setRequestHeader() {}
        send(body) { this.body = body; this.sent = true; }
        abort() {}
        addEventListener(type, handler) { (this.handlers[type] ||= []).push(handler); }
        removeEventListener() {}
        respond(status, text) { this.status = status; this.responseText = text; for (const handler of this.handlers.loadend || []) handler(); }
    };
    const input = { __proto__: page.HTMLInputElement.prototype, ...visible, readOnly: false, disabled: false, dispatchEvent(event) {
        if (event.type !== 'input') return;
        vmApp.scoreMine = this.value;
        for (const answer of vmApp.nowQuestions || []) if (answer.selected) answer.readScore = vmApp.scoreMine;
    } };
    const submit = { ...visible, disabled: false, click: () => save() };
    input.form = { querySelector: selector => selector === 'button[type="submit"]' ? submit : null };
    const image = { ...visible, complete: true, naturalWidth: 1355, naturalHeight: 254, src: '', getAttribute(name) { return name === 'src' ? this.src : null; } };
    const dialogs = [];
    page.document.querySelectorAll = selector => ({ '#scoreMine': [input], '#paperContent .papers-img img': [image],
        '.modal.in, .layui-layer:not(.layui-layer-loading)': dialogs,
        '.modal.in, .layui-layer:not(.layui-layer-loading):not(.layui-layer-msg)': dialogs })[selector] || [];
    page.Event = class { constructor(type) { this.type = type; } };
    page.abortableGradingDelay = async (ms, signal) => {
        if (signal?.aborted) throw new Error('用户主动暂停');
        await turn();
    };
    page.fetchImageAsBase64 = async () => 'image';
    page.setTimeout = handler => { setImmediate(handler); return 0; };
    page.clearTimeout = () => {};
    const { winner: adapter, errors } = loadOne(page, 'qimingdaren');
    assert.deepEqual(errors, []);
    function show(student) {
        input.value = '';
        vmApp.scoreMine = '';
        vmApp.markSaveSubmit = false;
        vmApp.nowQuestions = [{ examStudentSubjectiveId: student, examPaperQuestionItemId: 337425, scoreValue: 4, show: true, selected: true,
            readScore: '', files: [{ blockId: student, fileUrl: IMAGE(student) }] }];
        image.src = IMAGE(student) + '&v=' + vmApp.timeV;
    }
    function save() {
        // 原站校验未通过时只提示，不发出保存请求。
        if (vmApp.scoreMine === '') return;
        vmApp.markSaveSubmit = true;
        const answer = vmApp.nowQuestions[0];
        const request = new page.XMLHttpRequest();
        request.open('POST', '/api/marking/mark');
        request.send('examId=101102&examPaperId=205122&markType=0&v=3&questionScores=' + encodeURIComponent(JSON.stringify([{
            structureNumber: '1', examPaperQuestionItemId: 337425, examStudentSubjectiveId: answer.examStudentSubjectiveId, readScore: answer.readScore }])));
        return request;
    }
    // 原站收到保存结果后更新进度，再加载下一份答卷或提示任务完成。
    function reply(request, { code = 200, next = 1160596, meFinish = false, totalFinish = false } = {}) {
        // 原站接口用数字状态码，答卷得分按文本保存。
        request.respond(200, JSON.stringify(Number(code) === 200
            ? { msg: '成绩保存成功！', code: Number(code), data: { returnCount: 0, v: '3', meFinish, totalFinish }, yzcode: 0 }
            : { msg: '保存失败', code: Number(code), data: null, yzcode: 0 }));
        vmApp.markSaveSubmit = false;
        if (Number(code) !== 200) return;
        vmApp.topProgress[0].hasReadNum++;
        vmApp.totalProgress.hasRead++;
        if (meFinish || totalFinish) vmApp.nowQuestions = [];
        else show(next);
    }
    show(1158482);
    return { page, adapter, vmApp, question, input, submit, image, dialogs, requests, show, save, reply };
}

test('启鸣达人只在阅卷系统的单份评阅页登记，按考试、科目和小题区分任务', () => {
    for (const path of ['/readpaper/center', '/readpaper']) {
        const { winner, errors } = loadAdapters(makeStub({ host, path, search }));
        assert.deepEqual(errors, []);
        assert.equal(winner.id, 'qimingdaren');
        assert.equal(winner.isMarkingPage(), path === '/readpaper/center');
        assert.equal(winner.getTaskIdentifier(), '');
    }
    for (const other of ['ks.qimingdaren.com.example.org', 'qimingdaren.com', 'www.qimingdaren.com']) {
        const { winner, errors } = loadAdapters(makeStub({ host: other, path: '/readpaper/center', search }));
        assert.deepEqual(errors, []);
        assert.equal(winner, null, other);
    }
    const f = fixture();
    assert.equal(f.adapter.getTaskIdentifier(), 'qimingdaren_' + JSON.stringify(['101102', '205122', 337425]));
    assert.equal(f.adapter.getGradingTaskIdentifier(), f.adapter.getTaskIdentifier());
    f.page.location.pathname = '/readpaper/arbitrators';
    assert.equal(f.adapter.isMarkingPage(), false);
    assert.equal(f.adapter.getTaskIdentifier(), '');
});

test('启鸣达人读取题号、满分和分数间隔，同题换答卷不改变题目', () => {
    const f = fixture();
    vm.runInContext(readSrc('src/core/runtime.js'), f.page);
    const context = f.page.readGradingQuestionContext(f.adapter);
    assert.equal(context.question, f.adapter.getTaskIdentifier());
    assert.deepEqual(Array.from(context.units, unit => [unit.label, unit.maxScore]), [['第1题', 4]]);
    f.show(1160596);
    assert.equal(f.page.readGradingQuestionContext(f.adapter).key, context.key);
    f.question.structureNumber = '17(2)';
    f.question.score = 6;
    f.vmApp.scoreFull = 6;
    f.vmApp.nowQuestions[0].scoreValue = 6;
    assert.deepEqual(Array.from(f.page.readGradingQuestionContext(f.adapter).units, unit => [unit.label, unit.maxScore]), [['第17(2)题', 6]]);
    delete f.question.structureNumber;
    assert.equal(f.page.readGradingQuestionContext(f.adapter), null);
});

test('启鸣达人读取答卷切图，零分保存后核对下一份，末份提交后结束', async () => {
    const f = fixture();
    assert.equal(f.adapter.prepareGrading(), true);
    const [unit] = f.adapter.getScoreInputs();
    assert.deepEqual([unit.label, unit.maxScore, unit.roundStep, unit.element], ['第1题', 4, 1, f.input]);
    const [url] = await f.adapter.gatherAnswerImages();
    assert.equal(url, IMAGE(1158482) + '&v=' + f.vmApp.timeV);
    assert.equal(await f.adapter.fetchImageAsBase64(url), 'image');
    const task = f.adapter.getTaskIdentifier(), first = f.adapter.getPaperIdentity();
    assert.ok(first.includes('1158482'));
    for (const scores of [[NaN], [-1], [5], [0.5], [], [1, 2]]) assert.equal(await f.adapter.fillScores(scores), false, JSON.stringify(scores));
    assert.equal(await f.adapter.submitGrade(), false);
    assert.equal(f.requests.length, 0);
    assert.equal(await f.adapter.fillScores([0]), true);
    assert.deepEqual([f.input.value, f.vmApp.scoreMine, f.vmApp.nowQuestions[0].readScore], ['0', '0', '0']);
    const sending = f.adapter.submitGrade({ verify: async () => {} });
    await until(() => f.requests.length === 1, '发出一次保存请求');
    assert.equal(await f.adapter.submitGrade(), false, '阻止并发提交');
    const body = new URLSearchParams(f.requests[0].body);
    assert.equal(body.get('markType'), '0');
    assert.deepEqual(JSON.parse(body.get('questionScores')).map(row => [row.examStudentSubjectiveId, row.readScore]), [[1158482, '0']]);
    assert.equal(body.get("v") !== null, true);
    assert.equal(f.adapter.getPaperIdentity(), null, '保存进行中不提供可批改的答卷');
    assert.equal(f.requests.length, 1);
    f.reply(f.requests[0]);
    assert.equal(await sending, true);
    assert.equal(f.adapter.isGradingTaskComplete(), false);
    const second = f.adapter.getPaperIdentity();
    assert.notEqual(second, first);
    assert.equal(await f.adapter.waitForNextPaper(url, { paperId: first, taskId: task }), true);
    for (const context of [{ paperId: second, taskId: task }, { paperId: first, taskId: 'other-task' },
        { paperId: first, taskId: task, signal: { aborted: true } }]) {
        assert.equal(await f.adapter.waitForNextPaper(url, context), false, JSON.stringify(context));
    }
    assert.equal(await f.adapter.fillScores([2]), false, '新卷需重新取图');
    await f.adapter.gatherAnswerImages();
    assert.equal(await f.adapter.fillScores([3.5]), false, '按分数间隔 1 拒绝 3.5');
    f.vmApp.ifScoreStep = 0.5;
    assert.equal(await f.adapter.fillScores([3.5]), true);
    assert.equal([f.input.value, f.vmApp.scoreMine, f.vmApp.nowQuestions[0].readScore].join(), '3.5,3.5,3.5');
    const secondSend = f.adapter.submitGrade();
    await until(() => f.requests.length === 2, '第二份发出保存请求');
    f.reply(f.requests[1], { next: 2630933 });
    assert.equal(await secondSend, true);
    assert.equal(f.adapter.isGradingTaskComplete(), false);
    assert.equal(f.adapter.getPostSubmitNotice(), '');
    assert.equal(await f.adapter.waitForNextPaper(url, { paperId: second, taskId: task }), true);
    await f.adapter.gatherAnswerImages();
    assert.equal(await f.adapter.fillScores([4]), true);
    const last = f.adapter.submitGrade();
    await until(() => f.requests.length === 3, '末份发出保存请求');
    f.reply(f.requests[2], { meFinish: true });
    assert.equal(await last, true);
    assert.equal(f.adapter.isGradingTaskComplete(), true);
    assert.match(f.adapter.getPostSubmitNotice(), /本题分配的答卷已批完/);
    assert.equal(f.adapter.prepareGrading(), false);
    assert.equal(await f.adapter.waitForNextPaper(url, { paperId: 'paper' }), false);
});

test('启鸣达人拒绝合并题、步骤分、批量、回评、横向、弹窗和未就绪的答卷', async () => {
    for (const change of [
        f => { f.vmApp.isCut = 2; }, f => { f.question.isStep = 1; }, f => { f.question.pointScale = 1; }, f => { f.vmApp.scoreMode = 2; },
        f => { f.vmApp.isCrosswise = true; }, f => { f.vmApp.pageType = 3; }, f => { f.vmApp.pageType = 2; },
        f => { f.dialogs.push({ getClientRects: () => [{}] }); }, f => { f.vmApp.nowQuestions = null; }, f => { f.vmApp.nowQuestions = []; },
        f => { f.input.value = '3'; }, f => { f.vmApp.scoreMine = 3; }, f => { f.image.complete = false; }, f => { f.image.naturalWidth = 0; },
        f => { f.image.src = IMAGE('other') + '&v=' + f.vmApp.timeV; }, f => { f.vmApp.timeV++; },
        f => { f.vmApp.nowQuestions[0].examPaperQuestionItemId = 337426; }, f => { f.vmApp.nowQuestions[0].scoreValue = 3; },
        f => { f.question.score = 3; }, f => { f.vmApp.nowQuestions[0].show = false; }, f => { f.vmApp.nowQuestions[0].selected = false; },
        f => { f.vmApp.nowQuestions[0].files = []; }, f => { f.vmApp.nowQuestions[0].files.push({ fileUrl: IMAGE('second') }); },
        f => { f.submit.disabled = true; }, f => { f.input.readOnly = true; }, f => { f.vmApp.markSaveSubmit = true; },
        f => { f.vmApp.minReadTime.time = 3; }, f => { f.vmApp.questions = []; }, f => { f.input.disabled = true; }
    ]) {
        const f = fixture();
        change(f);
        assert.equal(f.adapter.prepareGrading(), false, String(change));
        assert.match(f.adapter.lastFillError, /请|等待|没有/);
        assert.equal((await f.adapter.gatherAnswerImages()).length, 0, String(change));
    }
});

test('启鸣达人在下载、填分和提交前核对同一份答卷及分数', async () => {
    const f = fixture();
    const [url] = await f.adapter.gatherAnswerImages();
    f.page.fetchImageAsBase64 = async () => { f.show(1160596); return 'image'; };
    await assert.rejects(f.adapter.fetchImageAsBase64(url), /切换/);
    assert.equal(await f.adapter.fillScores([2]), false);
    assert.match(f.adapter.lastFillError, /请核对/);
    for (const change of [g => g.show(1160596), g => { g.input.value = '3'; }, g => { g.vmApp.scoreMine = 3; },
        g => { g.vmApp.nowQuestions[0].readScore = 3; }, g => { g.submit.disabled = true; }, g => { g.vmApp.ifScoreStep = 0.5; },
        g => { g.question.score = 3; }, g => { g.vmApp.markSaveSubmit = true; }, g => { g.vmApp.nowQuestions = null; },
        g => { g.dialogs.push({ getClientRects: () => [{}] }); }, g => { g.vmApp.minReadTime.time = 2; }]) {
        const g = fixture();
        await g.adapter.gatherAnswerImages();
        assert.equal(await g.adapter.fillScores([2]), true);
        assert.equal(await g.adapter.submitGrade({ verify: () => change(g) }), false, String(change));
        assert.deepEqual(g.requests, []);
    }
    const g = fixture();
    await g.adapter.gatherAnswerImages();
    assert.equal(await g.adapter.fillScores([2]), true);
    assert.equal(await g.adapter.submitGrade({ isCurrent: () => false }), false);
    assert.equal(await g.adapter.submitGrade({ signal: { aborted: true } }), false);
    assert.deepEqual(g.requests, []);
    // 同一份答卷可以重新填分，只有最后一次填入的分数用于提交。
    assert.equal(await g.adapter.fillScores([3]), true);
    assert.equal(g.input.value, '3');
    assert.equal(await g.adapter.fillScores([2]), true);
    const sending = g.adapter.submitGrade();
    await until(() => g.requests.length === 1, '重新填分后提交');
    assert.equal(JSON.parse(new URLSearchParams(g.requests[0].body).get('questionScores'))[0].readScore, '2');
    g.reply(g.requests[0], { next: 1160596 });
    assert.equal(await sending, true);
});

test('启鸣达人保留人工给分，教师改分后不提交', async () => {
    const f = fixture();
    f.input.value = '3';
    assert.equal(f.adapter.prepareGrading(), false);
    assert.match(f.adapter.lastFillError, /已有分数/);
    assert.equal((await f.adapter.gatherAnswerImages()).length, 0);
    const g = fixture();
    await g.adapter.gatherAnswerImages();
    assert.equal(await g.adapter.fillScores([2]), true);
    g.input.value = '1';
    g.input.dispatchEvent(new g.page.Event('input'));
    assert.equal(await g.adapter.submitGrade(), false);
    assert.deepEqual(g.requests, []);
    assert.equal(await g.adapter.fillScores([2]), false, '人工改分后不覆盖');
    assert.match(g.adapter.lastFillError, /已有分数/);
    g.input.value = '';
    g.input.dispatchEvent(new g.page.Event('input'));
    assert.equal(await g.adapter.fillScores([2]), true, '教师清空分数后可以重新填分');
});

test('启鸣达人按保存请求和平台回执确认提交，未确认时不算已提交', async () => {
    // 原站校验拦下提交：没有请求，明确未发出。
    let f = fixture();
    await f.adapter.gatherAnswerImages();
    assert.equal(await f.adapter.fillScores([2]), true);
    f.submit.click = () => {};
    let unsent = 0;
    assert.equal(await f.adapter.submitGrade({ onNotDispatched: () => unsent++ }), false);
    assert.deepEqual([unsent, f.requests.length], [1, 0]);
    assert.match(f.adapter.lastSubmitError, /没有发出/);
    assert.equal(f.adapter.isGradingTaskComplete(), false);
    // 平台拒绝保存。
    f = fixture();
    await f.adapter.gatherAnswerImages();
    assert.equal(await f.adapter.fillScores([2]), true);
    let sending = f.adapter.submitGrade();
    await until(() => f.requests.length === 1, '发出保存请求');
    f.reply(f.requests[0], { code: 500 });
    assert.equal(await sending, false);
    assert.match(f.adapter.lastSubmitError, /保存失败/);
    assert.equal(await f.adapter.submitGrade(), false);
    assert.equal(f.adapter.isGradingTaskComplete(), false);
    // 本题全部完成。
    f = fixture();
    await f.adapter.gatherAnswerImages();
    assert.equal(await f.adapter.fillScores([2]), true);
    sending = f.adapter.submitGrade();
    await until(() => f.requests.length === 1, '发出保存请求');
    f.reply(f.requests[0], { totalFinish: true });
    assert.equal(await sending, true);
    assert.match(f.adapter.getPostSubmitNotice(), /全部完成/);
    // 保存成功但下一份迟迟不显示：不算完成，也不把旧卷当作新卷。
    f = fixture();
    await f.adapter.gatherAnswerImages();
    const first = f.adapter.getPaperIdentity();
    assert.equal(await f.adapter.fillScores([2]), true);
    sending = f.adapter.submitGrade();
    await until(() => f.requests.length === 1, '发出保存请求');
    f.requests[0].respond(200, JSON.stringify({ code: '200', data: { v: 3 } }));
    f.vmApp.markSaveSubmit = false;
    assert.equal(await sending, true);
    assert.equal(f.adapter.isGradingTaskComplete(), false);
    assert.equal(await f.adapter.waitForNextPaper('', { paperId: first }), false);
    f.show(1160596);
    assert.equal(await f.adapter.waitForNextPaper('', { paperId: first }), true);
    assert.equal(await f.adapter.waitForNextPaper('', { paperId: first, taskId: 'other' }), false);
    // 保存成功但平台没有下一份。
    f = fixture();
    await f.adapter.gatherAnswerImages();
    assert.equal(await f.adapter.fillScores([2]), true);
    sending = f.adapter.submitGrade();
    await until(() => f.requests.length === 1, '发出保存请求');
    f.requests[0].respond(200, JSON.stringify({ code: '200', data: { v: 3 } }));
    f.vmApp.markSaveSubmit = false;
    f.vmApp.nowQuestions = [];
    assert.equal(await sending, true);
    assert.match(f.adapter.getPostSubmitNotice(), /没有待批改的答卷/);
    // 低分提示线、原站未发请求和发往其他答卷的请求都交给教师核对。
    for (const [change, expected, requested] of [
        [g => { g.question.lowScoreWarn = 3; }, 0, 0],
        [g => { g.submit.click = () => {}; }, 1, 0],
        [g => { g.submit.click = () => g.save().send('examId=1&markType=0&questionScores='
            + encodeURIComponent(JSON.stringify([{ examStudentSubjectiveId: 1, examPaperQuestionItemId: 337425, readScore: 2 }]))); }, 0, 1],
        [g => { g.submit.click = () => g.save().send('examId=1&markType=1&questionScores=[]'); }, 0, 1]
    ]) {
        const g = fixture();
        await g.adapter.gatherAnswerImages();
        assert.equal(await g.adapter.fillScores([2]), true);
        change(g);
        unsent = 0;
        assert.equal(await g.adapter.submitGrade({ onNotDispatched: () => unsent++ }), false, String(change));
        assert.deepEqual([unsent, g.requests.length], [expected, requested], String(change));
        assert.equal(g.adapter.isGradingTaskComplete(), false);
    }
});

test('启鸣达人在助手处理当前答卷期间为原站计时续时，暂停后交还原站', () => {
    const f = fixture();
    f.page.aiGradingState = { isRunning: true, isPaused: false };
    f.vmApp.batchIntervalTime = 50;
    f.adapter._holdPaper();
    assert.equal(f.vmApp.batchIntervalTime, 180);
    f.vmApp.batchIntervalTime = 120;
    f.adapter._holdPaper();
    assert.equal(f.vmApp.batchIntervalTime, 120, '未接近到点不改动');
    f.page.aiGradingState.isPaused = true;
    f.vmApp.batchIntervalTime = 50;
    f.adapter._holdPaper();
    assert.equal(f.vmApp.batchIntervalTime, 50);
    f.page.aiGradingState.isPaused = false;
    f.page.aiGradingState.isRunning = false;
    f.adapter._holdPaper();
    assert.equal(f.vmApp.batchIntervalTime, 50);
    f.page.aiGradingState.isRunning = true;
    f.vmApp.nowQuestions = null;
    f.adapter._holdPaper();
    assert.equal(f.vmApp.batchIntervalTime, 50, '没有答卷时不续时');
    f.show(1158482);
    f.vmApp.batchIntervalTime = 0;
    f.adapter._holdPaper();
    assert.equal(f.vmApp.batchIntervalTime, 0, '到点收回后不续时');
    f.vmApp.batchIntervalTime = 50;
    f.adapter._held = { identity: f.adapter.getPaperIdentity(), since: Date.now() - 11 * 60 * 1000 };
    f.adapter._holdPaper();
    assert.equal(f.vmApp.batchIntervalTime, 50, '同一份答卷最多续时十分钟');
});

test('启鸣达人在出现三分钟未打分确认弹窗时自动点击继续，其他弹窗不代点', async () => {
    const f = fixture();
    let clicked = 0;
    const idleDialog = {
        getClientRects: () => [{}],
        textContent: '确认操作 你已经三分钟未进行打分操作，请确认是否继续阅卷？ 继续',
        querySelectorAll: () => [{
            getClientRects: () => [{}],
            textContent: ' 继续 ',
            click() {
                clicked++;
                f.dialogs.length = 0;
                f.show(1158482);
            },
        }],
    };
    f.vmApp.nowQuestions = null;
    f.dialogs.push(idleDialog);
    f.page.aiGradingState = { isRunning: true, isPaused: false };
    f.adapter._holdPaper();
    assert.equal(clicked, 1);
    assert.ok(f.adapter.getPaperIdentity());

    f.vmApp.nowQuestions = null;
    f.dialogs.push(idleDialog);
    assert.equal(await f.adapter.prepareGrading({ signal: new AbortController().signal }), true);
    assert.equal(clicked, 2);

    let otherClicked = 0;
    f.dialogs.push({
        getClientRects: () => [{}],
        textContent: '提示 分数低于低分提示线 确定',
        querySelectorAll: () => [{ getClientRects: () => [{}], textContent: '继续', click() { otherClicked++; } }],
    });
    assert.equal(await f.adapter.prepareGrading({ signal: new AbortController().signal }), false);
    assert.equal(otherClicked, 0);
});

test('启鸣达人按原站 .cut 的 clip:rect 裁切取图，保留页面实际可见小题区域', async () => {
    const f = fixture();
    const img = f.page.document.querySelectorAll('#paperContent .papers-img img')[0];
    img.offsetWidth = 680;
    img.offsetHeight = 127;
    img.closest = () => ({ style: { clip: 'rect(0px, 424px, 56px, 4px)' } });
    const drawn = [];
    f.page.Image = class {
        set src(_) { queueMicrotask(() => this.onload?.()); }
    };
    f.page.document.createElement = tag => tag === 'canvas' ? {
        getContext: () => ({ drawImage: (...args) => drawn.push(args) }),
        toDataURL: () => 'data:image/png;base64,cropped',
    } : {};
    const [url] = await f.adapter.gatherAnswerImages();
    const out = await f.adapter.fetchImageAsBase64(url);
    assert.equal(out, 'cropped');
    assert.deepEqual(drawn[0].slice(1), [8, 0, 837, 112, 0, 0, 837, 112]);
});

test('启鸣达人支持批量批改（pageSize > 1）：按同分值分组勾选并提交，全部提交后拉取下一批', async () => {
    const f = fixture();
    f.vmApp.pageSize = 2;
    f.vmApp.scoreMode = 0;
    const cards = [1160710, 1160686].map(id => {
        const classes = new Set(['item', 'batch']);
        const img = { ...{ getClientRects: () => [{}] }, complete: true, naturalWidth: 1355, naturalHeight: 254,
            src: IMAGE(id) + '&v=' + f.vmApp.timeV, getAttribute(name) { return name === 'src' ? this.src : null; } };
        const card = {
            getClientRects: () => [{}],
            classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) },
            querySelector: sel => sel === '.selected' ? { click: () => classes.has('active') ? classes.delete('active') : classes.add('active') } : null,
            querySelectorAll: sel => sel === '.papers-img img' ? [img] : [],
        };
        return card;
    });
    f.vmApp.nowQuestions = [1160710, 1160686].map(id => ({
        examStudentSubjectiveId: id, examPaperQuestionItemId: 337425, scoreValue: 4, show: true, selected: false,
        readScore: '', files: [{ blockId: id, fileUrl: IMAGE(id) }],
    }));
    const origQSA = f.page.document.querySelectorAll;
    f.page.document.querySelectorAll = sel => sel === '#paperContent .item' ? cards : origQSA(sel);
    const input = origQSA('#scoreMine')[0];
    const submitBtn = input.form.querySelector('button[type="submit"]');
    submitBtn.click = () => {
        const activeCards = cards.filter(c => c.getClientRects().length);
        const activeRows = f.vmApp.nowQuestions.filter(a => a.show === true);
        const selectedIdx = activeCards.map((c, i) => c.classList.contains('active') ? i : -1).filter(i => i >= 0);
        const selectedRows = selectedIdx.map(i => activeRows[i]);
        const req = new f.page.XMLHttpRequest();
        req.open('POST', '/api/marking/mark');
        req.send('examId=101102&examPaperId=205122&markType=0&v=3&questionScores=' + encodeURIComponent(JSON.stringify(
            selectedRows.map(a => ({ examPaperQuestionItemId: 337425, examStudentSubjectiveId: a.examStudentSubjectiveId, readScore: f.vmApp.scoreMine }))
        )));
        queueMicrotask(() => {
            req.respond(200, JSON.stringify({ code: 200, msg: 'ok', data: { meFinish: false, totalFinish: false } }));
            const activeCards = cards.filter(c => c.getClientRects().length);
            const activeRows = f.vmApp.nowQuestions.filter(a => a.show === true);
            for (const i of selectedIdx) {
                activeCards[i].getClientRects = () => [];
                activeRows[i].show = false;
            }
            input.value = '';
            f.vmApp.scoreMine = '';
        });
    };

    assert.equal(f.adapter.isMultiPaperMode(), true);
    assert.equal(f.adapter.getGradingStartError(), '');
    assert.equal(f.adapter.prepareMultiPaper(), '');
    const snap = f.adapter.readMultiPaperSnapshot();
    assert.equal(snap.papers.length, 2);
    assert.equal(snap.submitTogether, false);
    assert.deepEqual([...snap.allowedScores], [0, 1, 2, 3, 4]);

    let dispatched = 0;
    const res1 = await f.adapter.submitMultiPaperGroup({
        taskKey: snap.taskKey,
        score: 4,
        scores: [4],
        isCurrent: () => true,
        signal: new AbortController().signal,
        onDispatch: () => dispatched++,
        papers: [{ key: '1160710', revision: snap.papers[0].revision }],
    });
    assert.equal(res1, 'saved');
    assert.equal(dispatched, 1);

    const snap2 = f.adapter.readMultiPaperSnapshot();
    assert.equal(snap2.papers.length, 1);
    assert.equal(snap2.submissionReady, true);
    const res2 = await f.adapter.submitMultiPaperGroup({
        taskKey: snap2.taskKey,
        score: 2,
        scores: [2],
        isCurrent: () => true,
        signal: new AbortController().signal,
        onDispatch: () => dispatched++,
        papers: [{ key: '1160686', revision: snap2.papers[0].revision }],
    });
    assert.equal(res2, 'saved');
    assert.equal(dispatched, 2);
    assert.equal(f.requests.length, 2);
    const p1 = JSON.parse(new URLSearchParams(f.requests[0].body).get('questionScores'));
    const p2 = JSON.parse(new URLSearchParams(f.requests[1].body).get('questionScores'));
    assert.deepEqual([p1[0].examStudentSubjectiveId, p1[0].readScore], [1160710, '4']);
    assert.deepEqual([p2[0].examStudentSubjectiveId, p2[0].readScore], [1160686, '2']);
});

test('启鸣达人在批量设置切回字符串 "1" 时仍按单份评阅正常工作', async () => {
    const f = fixture();
    f.vmApp.pageSize = '1';
    assert.equal(f.adapter.isMultiPaperMode(), false);
    assert.equal(f.adapter.getGradingStartError(), '');
    assert.equal(f.adapter.prepareGrading(), true);
    assert.equal((await f.adapter.gatherAnswerImages()).length, 1);
});
