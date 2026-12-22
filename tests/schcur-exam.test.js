const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStub, loadOne, loadAdapters } = require('./_adapter-matrix');

const host = 'znjxtec.zhixinhuixue.com';
const hash = '#/marking/taskv2/30?examGroupId=10&markingGroupId=20&topicType=7&onlyUnMarking=false';

function fixture(site = host) {
    const page = makeStub({ host: site, hash });
    const visible = { getClientRects: () => [{}] };
    const topic = { examGroupId: '10', markingGroupId: '20', topicId: 30, topicType: 7, topicNoText: '18.1',
        topicScore: 4, markedNum: 0, markingNum: 2, hasQuestion: 0, isMarkingStop: 0 };
    const vm = { query: { ...topic }, topic, isJdt: true, jdtAutoSubmit: false };
    const layer = {};
    const image = { $parent: layer, originImgWidth: 800, originImgHeight: 200 };
    const canvas = { ...visible, parentElement: { __vue__: image } };
    const automatic = { checked: false };
    const button = { ...visible, textContent: '提交', getAttribute: () => null, click: () => save() };
    const input = { __proto__: page.HTMLInputElement.prototype, ...visible, dispatchEvent(event) {
        if (event.type === 'input') vm.answers[0].scoring = Number(this.value);
        if (event.type === 'keydown' && event.key === 'Enter') save();
    } };
    const step = { value: '1' };
    const panel = { ...visible, querySelectorAll: sel => sel === '.correct-jdtinput input' ? [input] : [],
        querySelector: sel => ({
            '.correct-jdtanswer-right-head .el-select input': step,
            '.correct-jdtanswer-right-head input[type="checkbox"]': automatic,
            '.correct-jdtinput': { textContent: '得分： 分 分值：4分' },
            'button.correct-submit.is-jdt': button
        })[sel] };
    const root = { ...visible, __vue__: vm,
        querySelector: sel => ({ '.correct-select input': { value: '第18.1题' }, '.correct-jdtanswer-right-main': panel })[sel],
        querySelectorAll: sel => sel === '.correct-jdtanswer-canvas .rotateimg-wrap canvas' ? [canvas] : [] };
    page.document.querySelectorAll = sel => sel === '.correct-wrap' ? [root] : [];
    page.abortableGradingDelay = async () => {};
    page.KeyboardEvent = class { constructor(type, options) { this.type = type; this.key = options.key; } };
    page.fetchImageAsBase64 = async () => 'image';
    page.setTimeout = setTimeout;
    page.setInterval = setInterval;
    page.clearInterval = clearInterval;
    const { winner: adapter, errors } = loadOne(page, 'schcur');
    assert.deepEqual(errors, []);
    function show(id) {
        input.value = '';
        image.imgUrl = 'http://cdnm.zhixinhuixue.net/PP/CScut/' + id + '.jpg';
        layer.studentId = id;
        layer.answer = { studentId: id, answerUrl: image.imgUrl, sptrId: 'paper-' + id, topicId: 30, examGroupId: '10',
            score: 4, scoring: '', status: 0, isProblem: 0, isArbitration: 0 };
        vm.answers = [layer.answer];
    }
    const saved = [];
    function save() {
        saved.push(vm.answers[0].scoring);
        vm.answers[0].status = 1;
        topic.markedNum++;
        topic.markingNum--;
        if (topic.markingNum > 0) show('B');
    }
    show('A');
    return { adapter, page, root, vm, image, layer, topic, show, saved, input, button, automatic, step };
}

test('精准教学从我的进度进入解答题，按考试、阅卷组和题目区分任务', () => {
    const page = makeStub({ host, hash: '#/marking/taskv2?examGroupId=10' });
    const { winner, errors } = loadAdapters(page);
    assert.deepEqual(errors, []);
    assert.equal(winner.id, 'schcur');
    assert.equal(winner.isMarkingPage(), false);
    for (const route of [hash.replace('Type=7', 'Type=2'), hash.replace('GroupId=10', 'GroupId='), hash.replace('taskv2', 'problemv2')]) {
        page.location.hash = route;
        assert.equal(winner.isMarkingPage(), false);
    }
    page.location.hash = hash;
    assert.equal(winner.getTaskIdentifier(), 'schcur_exam_10_20_30');
    assert.equal(loadOne(makeStub({ host: host + '.example.org', hash }), 'schcur').winner, null);
});

for (const site of ['zsytec.zhixinhuixue.com', 'znjxteqxk.zhixinhuixue.com']) {
    test(site + ' 仅在解答题任务中启用批阅', () => {
        for (const route of ['#/home', '#/marking/list?type=1', '#/marking/progressv2?examGroupId=10']) {
            const { winner } = loadAdapters(makeStub({ host: site, hash: route }));
            assert.equal(winner.id, 'schcur');
            assert.equal(winner.isMarkingPage(), false);
        }
        assert.equal(loadOne(makeStub({ host: site + '.example.org', hash }), 'schcur').winner, null);
        assert.equal(fixture(site).adapter.prepareGrading(), true);
    });
}

test('数字校本考试读取原图，零分保存后核对换卷及末卷完成', async () => {
    const { adapter, saved, automatic, vm, step } = fixture();
    assert.equal(adapter.prepareGrading(), true);
    const [unit] = adapter.getScoreInputs();
    assert.equal(unit.label, '第18.1题');
    assert.equal(unit.maxScore, 4);
    assert.equal(unit.roundStep, 1);
    const [url] = await adapter.gatherAnswerImages();
    assert.equal(url, 'https://cdnm.zhixinhuixue.net/PP/CScut/A.jpg');
    assert.equal(await adapter.fetchImageAsBase64(url), 'image');
    for (const value of [NaN, -1, 0.5, 5]) assert.equal(await adapter.fillScores([value]), false);
    assert.equal(await adapter.fillScores([0]), true);
    assert.deepEqual(saved, []);
    assert.equal(await adapter.submitGrade(), true);
    assert.equal(await adapter.submitGrade(), false);
    assert.equal(await adapter.waitForNextPaper(url), true);
    step.value = '0.5';
    automatic.checked = vm.jdtAutoSubmit = true;
    await adapter.gatherAnswerImages();
    assert.equal(await adapter.fillScores([3.5]), true);
    assert.deepEqual(saved, [0]);
    assert.equal(await adapter.submitGrade(), true);
    assert.deepEqual(saved, [0, 3.5]);
    assert.equal(adapter.isGradingTaskComplete(), true);
    assert.equal(adapter.prepareGrading(), false);
});

test('数字校本考试按剩余份数核对首卷、过半和末卷', async () => {
    for (const [marked, remaining] of [[0, 435], [220, 215], [434, 1], [435, 0]]) {
        const { adapter, topic, saved } = fixture();
        topic.markedNum = marked;
        topic.markingNum = remaining;
        const [url] = await adapter.gatherAnswerImages();
        assert.equal(await adapter.fillScores([2]), true);
        assert.equal(await adapter.submitGrade(), remaining > 0);
        assert.deepEqual(saved, remaining ? [2] : []);
        assert.equal(adapter.isGradingTaskComplete(), remaining === 1);
        if (remaining > 1) assert.equal(await adapter.waitForNextPaper(url), true);
    }
});

test('数字校本考试拒绝混卷、未加载画布、分步打分、问题卷、复评和仲裁', () => {
    for (const change of [
        f => f.image.imgUrl += '.old', f => f.layer.imgLoading = true, f => f.image.imgLoadingFailed = true,
        f => f.layer.studentId = 'other', f => f.layer.answer.answerUrl = f.image.imgUrl = 'https://other.example/1.jpg',
        f => f.vm.isStepScore = true, f => f.vm.isArbitration = true, f => f.topic.hasQuestion = 1,
        f => f.topic.topicId++, f => f.topic.topicScore++, f => f.vm.answers.push({}),
        f => f.layer.answer.status = 1, f => f.layer.answer.isProblem = 1, f => f.layer.answer.isArbitration = 1
    ]) {
        const f = fixture();
        change(f);
        assert.equal(f.adapter.prepareGrading(), false, String(change));
    }
});

test('数字校本考试在下载、填分和提交前核对同一份答卷及分数', async () => {
    const f = fixture();
    const [url] = await f.adapter.gatherAnswerImages();
    f.page.fetchImageAsBase64 = async () => f.show('B');
    await assert.rejects(f.adapter.fetchImageAsBase64(url), /切换/);
    assert.equal(await f.adapter.fillScores([2]), false);
    for (const change of [g => g.show('B'), g => g.input.value = '3', g => g.layer.answer.scoring = 3,
        g => g.button.disabled = true, g => g.step.value = '0.5', g => g.layer.answer.status = 1]) {
        const g = fixture();
        g.adapter._gatheredPaperSnapshot = g.adapter._paperSnapshot();
        assert.equal(await g.adapter.fillScores([2]), true);
        assert.equal(await g.adapter.submitGrade({ verify: () => change(g) }), false);
        assert.deepEqual(g.saved, []);
    }
});

test('数字校本考试换图或进度单独变化时保留人工核对', async () => {
    for (const change of [f => f.show('B'), f => f.topic.markedNum++, f => f.layer.answer.status = 1,
        f => { f.topic.markedNum++; f.topic.markingNum--; },
        f => { f.layer.answer.status = 1; f.topic.markedNum++; },
        f => { f.layer.answer.status = 1; f.topic.markingNum--; },
        f => { f.layer.answer.status = 1; f.layer.answer.scoring = 2; f.topic.markedNum++; f.topic.markingNum--; }]) {
        const f = fixture();
        f.adapter._gatheredPaperSnapshot = f.adapter._paperSnapshot();
        f.button.click = () => change(f);
        assert.equal(await f.adapter.fillScores([4]), true);
        assert.equal(await f.adapter.submitGrade(), false);
        assert.equal(await f.adapter.submitGrade(), false);
        assert.equal(await f.adapter.isGradingTaskComplete(), false);
    }
});

function classPaper() {
    const f = fixture('zsytec.zhixinhuixue.com');
    f.page.location.hash = '#/marking/taskv2/30?examGroupId=10&clazzId=1411953886104350720&examId=1450312897836838912&onlyUnMarking=false';
    f.topic.markingGroupId = '30';
    Object.assign(f.vm.query, { markingGroupId: '30', clazzId: '1411953886104350720', examId: '1450312897836838912' });
    f.layer.answer.answerUrl = f.image.imgUrl = 'http://cdn1.zhixinhuixue.net/Yun/1234/10/5678/400/12.jpg';
    return f;
}

test('知心慧学缺少原分副本时保留已阅分数', async () => {
    const { adapter, topic, layer, input, saved } = classPaper();
    topic.markedNum = 31;
    topic.markingNum = 0;
    layer.answer.status = 1;
    layer.answer.scoring = 3;
    input.value = '3';
    assert.equal(await adapter.detectMarkingPage(), true);
    assert.match(adapter.getGradingStartError(), /已经批阅/);
    assert.equal((await adapter.gatherAnswerImages()).length, 0);
    assert.equal(await adapter.fillScores([2]), false);
    assert.equal(await adapter.submitGrade(), false);
    assert.equal(input.value, '3');
    assert.deepEqual(saved, []);
});

test('知心慧学班级阅卷按班级和考试区分任务，使用 HTTPS 取图并核对提交', async () => {
    const { adapter, saved } = classPaper();
    assert.equal(adapter.name, '知心慧学');
    assert.equal(await adapter.detectMarkingPage(), true);
    assert.equal(adapter.getTaskIdentifier(), 'schcur_class_10_1450312897836838912_1411953886104350720_30');
    const [url] = await adapter.gatherAnswerImages();
    assert.equal(url, 'https://cdn1.zhixinhuixue.net/Yun/1234/10/5678/400/12.jpg');
    assert.equal(await adapter.fetchImageAsBase64(url), 'image');
    assert.equal(await adapter.fillScores([2]), true);
    assert.equal(await adapter.submitGrade(), true);
    assert.deepEqual(saved, [2]);
    assert.equal(await adapter.waitForNextPaper(url), true);
});

test('知心慧学班级阅卷校验班级、考试、题型与图片归属', () => {
    for (const change of [f => f.vm.query.clazzId = '99', f => f.vm.query.examId = '88',
        f => f.topic.topicType = 5, f => f.page.location.hash += '&topicType=5',
        f => f.page.location.hash = f.page.location.hash.replace('examId=', 'x='),
        f => f.layer.answer.answerUrl = f.image.imgUrl = f.image.imgUrl.replace('/10/', '/11/')]) {
        const f = classPaper();
        change(f);
        assert.equal(f.adapter.prepareGrading(), false, String(change));
    }
});

function reviewedPaper(score = 3) {
    const f = classPaper();
    Object.assign(f.topic, { markedNum: 31, markingNum: 0 });
    Object.assign(f.layer.answer, { status: 1, scoring: score, studentName: '学生甲' });
    f.input.value = String(score);
    f.vm.topicStudentListIndex = 0;
    f.vm.topicStudentList = [[{ ...f.layer.answer }]];
    f.button.click = () => {
        f.saved.push(f.layer.answer.scoring);
        f.vm.topicStudentList[0] = [{ ...f.layer.answer }];
    };
    return f;
}

test('班级回评可重新取图，逐份确认后改分并核对平台保存副本', async () => {
    const { adapter, input, saved, topic } = reviewedPaper(0);
    assert.equal(adapter.prepareGrading(), true);
    assert.equal(adapter.requiresGradingConfirmation(), true);
    const [url] = await adapter.gatherAnswerImages();
    assert.equal(await adapter.fetchImageAsBase64(url), 'image');
    assert.equal(await adapter.fillScores([2]), true);
    assert.equal(input.value, '0');
    assert.equal(await adapter.submitGrade(), false);
    assert.equal(input.value, '0');
    assert.equal(await adapter.fillScores([2]), true);
    assert.equal(await adapter.submitGrade({ confirmedByUser: true }), true);
    assert.equal(await adapter.submitGrade({ confirmedByUser: true }), false);
    assert.equal(input.value, '2');
    assert.deepEqual(saved, [2]);
    assert.equal(topic.markingNum, 0);
    assert.equal(adapter.getPostSubmitNotice(), '');
    assert.equal(adapter.requiresGradingConfirmation(), false);
});

test('班级回评首次确认后自动进入下一份并继续改分', async () => {
    const f = reviewedPaper(0);
    const { adapter, input, layer, vm } = f;
    assert.equal(adapter.prepareGrading(), true);
    const [url] = await adapter.gatherAnswerImages();
    assert.equal(await adapter.fillScores([2]), true);
    assert.equal(await adapter.submitGrade({ confirmedByUser: true }), true);
    f.show('B');
    Object.assign(layer.answer, { status: 1, scoring: 1, studentName: '学生乙' });
    input.value = '1';
    vm.topicStudentList = [[{ ...layer.answer }]];
    assert.equal(await adapter.waitForNextPaper(url), true);
    assert.equal(adapter.requiresGradingConfirmation(), false);
    await adapter.gatherAnswerImages();
    assert.equal(await adapter.fillScores([2]), true);
    assert.equal(await adapter.submitGrade(), true);
});

test('回评时换人、手工改分、保存副本未更新均不能确认成功', async () => {
    for (const change of [f => f.show('B'), f => f.input.value = '1', f => f.vm.topicStudentList[0][0].scoring = 1,
        f => f.button.click = () => {}, f => f.vm.query.clazzId = 'other']) {
        const f = reviewedPaper();
        f.adapter._gatheredPaperSnapshot = f.adapter._paperSnapshot();
        assert.equal(await f.adapter.fillScores([3]), true);
        change(f);
        assert.equal(await f.adapter.submitGrade({ confirmedByUser: true }), false);
        assert.deepEqual(f.saved, []);
    }
});

test('班级阅卷按考试关联班级和题目，只按需读取与画布一致的可见学生姓名', () => {
    const f = reviewedPaper();
    const { adapter, vm, root } = f;
    vm.examGroup = { examName: '语文测试', clazzes: [{ clazzId: '11', clazzName: '一班' }, { clazzId: vm.query.clazzId, clazzName: '二班' }] };
    const query = root.querySelector;
    const label = { getClientRects: () => [{}], innerText: '学生姓名：学生甲' };
    root.querySelector = key => key === '.correct-jdt-stuname' ? label : query(key);
    const info = adapter.getHomeworkContext();
    assert.equal(info.assignment, '10');
    assert.equal(info.group, vm.query.clazzId);
    assert.equal(info.questionId, '30');
    assert.equal(info.className, '二班');
    assert.equal(info.studentName, undefined);
    assert.equal(adapter.getHomeworkContext(true).studentName, '学生甲');
    assert.equal(adapter.getHomeworkContext(true).studentId, 'A');
    label.innerText = '学生姓名：学生乙';
    assert.equal(adapter.getHomeworkContext(true), null);
    label.getClientRects = () => [];
    assert.equal(adapter.getHomeworkContext(true), null);
    assert.equal(fixture().adapter.getHomeworkContext(true), null);
});

test('我的进度进入班级阅卷时等待平台选题，题号就绪后自动检测', async () => {
    const { page, adapter } = classPaper();
    const route = page.location.hash;
    assert.equal(adapter.detectOnHashChange, true);
    for (const path of ['#/marking/taskv2?examGroupId=10', route.replace('/30?', '/0?')]) {
        page.location.hash = path;
        assert.equal(await adapter.detectMarkingPage(), false);
    }
    page.location.hash = route;
    assert.equal(await adapter.detectMarkingPage(), true);
});
