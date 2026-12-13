const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStub, loadOne } = require('./_adapter-matrix');

function fixture() {
    const page = makeStub({ host: 'xbzy.schcur.com', hash: '#/homework-correction', protocol: 'http:' });
    class Request extends EventTarget {
        open() {}
        send() {}
        finish(data, code = 200) {
            this.status = 200;
            this.responseText = JSON.stringify({ code, data });
            this.dispatchEvent(new Event('load'));
            this.dispatchEvent(new Event('loadend'));
        }
    }
    page.XMLHttpRequest = Request;
    page.URLSearchParams = URLSearchParams;
    const { winner, errors } = loadOne(page, 'schcur');
    assert.deepEqual(errors, []);
    const req = { taskId: '14', topicId: '27', classId: '34' };
    const post = (path, body = req, origin = 'https://tchr-cs.schcur.com') => {
        const xhr = new Request();
        xhr.open('POST', origin + '/teacher/taskJudgment/' + path);
        xhr.send(JSON.stringify(body));
        return xhr;
    };
    const model = id => ({
        topic: { basicType: 11, topicId: '27', topicNumberString: '66' },
        studentTopicAnswerBOList: [{ studentId: id, judgmentStatus: 0, topicJudgmentScore: 15,
            studentAnswerDetailBOList: [{ studentAnswer: 'https://img.example/a.png|https://img.example/b.png', topicScore: 15 }] }]
    });
    return { page, adapter: winner, req, post, model };
}

test('数字校本只处理按题批改，支持不同的作答图片结构', () => {
    const { page, adapter, req, model } = fixture();
    assert.ok(adapter.isMarkingPage());
    for (const hash of ['#/homework/center', '#/homework-correction?isNeatScore=1', '#/homework-correction-copy']) {
        page.location.hash = hash;
        assert.ok(!adapter.isMarkingPage());
    }
    page.location.hash = '#/homework-correction?third=1';
    assert.ok(adapter.isMarkingPage());
    const data = model('A');
    assert.equal(adapter._answer(req, data).urls.length, 2);
    data.studentTopicAnswerBOList[0] = { studentId: 'B', judgmentStatus: 1, studentAnswerDetailBOList: [],
        studentAnswer: 'https://img.example/graded.png', topicScore: 15 };
    assert.equal(adapter._answer(req, data).graded, true);
    for (const type of [8, 9, 10, 11]) {
        data.topic.basicType = type;
        assert.equal(adapter._answer(req, data).max, 15);
    }
    data.topic.basicType = 13;
    assert.equal(adapter._answer(req, data), null);
    data.topic.basicType = 11;
    data.studentTopicAnswerBOList.push({ studentId: 'C' });
    assert.equal(adapter._answer(req, data), null);
    assert.equal(adapter._answer({ ...req, topicId: 'wrong' }, model('D')), null);
});

test('数字校本保留新答卷，忽略旧请求和其他站点，失败后暂停读卷', () => {
    const { adapter, req, post, model } = fixture();
    const first = post('judgment-info-page');
    const second = post('judgment-info-page');
    second.finish(model('B'));
    first.finish(model('A'));
    assert.equal(adapter._activeAnswer.student, 'B');
    post('judgment-info-page', req, 'https://tchr-cs.schcur.com.example.org').finish(model('C'));
    assert.equal(adapter._activeAnswer.student, 'B');
    const failed = post('judgment-info-page');
    assert.equal(adapter._activeAnswer, null);
    failed.finish(model('D'), 500);
    assert.equal(adapter._activeAnswer, null);
    assert.equal(adapter._loading, null);
});

test('数字校本仅采信本班本题、本位学生及已填分数的保存结果', () => {
    const { adapter, req, post, model } = fixture();
    const row = { studentId: 'A', score: 0, smallScoreList: [0] };
    const payload = { ...req, judgmentTopicBOList: [row] };
    const confirmations = [];
    adapter._receipt = { source: adapter._answer(req, model('A')), score: 0, finish: data => confirmations.push(data) };
    const reply = { nextTopicId: req.topicId, isAllJudgment: false };
    for (const change of [
        { taskId: 'other' }, { topicId: 'other' }, { classId: 'other' },
        { judgmentTopicBOList: [{ ...row, studentId: 'B' }] }, { judgmentTopicBOList: [{ ...row, score: 1 }] },
        { judgmentTopicBOList: [{ ...row, smallScoreList: [1] }] }, { judgmentTopicBOList: [row, row] }
    ]) post('batch-judgment', { ...payload, ...change }).finish(reply);
    assert.equal(confirmations.length, 0);
    post('batch-judgment', payload).finish(reply);
    post('batch-judgment', payload).finish(reply);
    assert.equal(confirmations.length, 1);
    assert.equal(confirmations[0].nextTopicId, req.topicId);
});

test('九科星按班级和题目查找唯一学生，名单有重名时保留人工核对', () => {
    const page = makeStub({ host: 'jxp.jkxjxw.com', path: '/homework/homework/mark/154', search: '?classId=3&questionId=17' });
    page.URLSearchParams = URLSearchParams;
    const { winner, errors } = loadOne(page, 'jiukexing-homework');
    assert.deepEqual(errors, []);
    const row = { studentName: '示例甲', studentNumber: 'A', classId: 3, className: '一班', homeworkQuestionId: 17 };
    page.__JXH_HW_STATE__.markingCache = [row, { ...row, homeworkQuestionId: '21' }, { ...row, classId: 4 }];
    winner._getCurrentStudentName = () => row.studentName;
    winner.getQuestionContext = () => ({ units: [{ label: '第17题' }] });
    assert.equal(winner.getHomeworkContext(true)?.studentId, 'A');
    assert.equal(winner.getHomeworkContext(true)?.className, '一班');
    assert.equal(winner.getHomeworkContext(false)?.studentName, undefined);
    page.__JXH_HW_STATE__.markingCache.push({ ...row, studentNumber: 'B' });
    assert.equal(winner._studentEntry(row.studentName, '17'), null);
    page.location.pathname = '/homework/homework/correct/154';
    assert.equal(winner.getHomeworkContext(true), null);
});
