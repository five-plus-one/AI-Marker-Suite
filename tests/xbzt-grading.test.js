const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readSrc } = require('./_adapter-matrix');

const source = readSrc('src/adapters/xbzt/adapter.js');
const origin = 'https://cxbc.xbzt.cn';
const host = 'https://xbzg-dxsy.oss-cn-beijing.aliyuncs.com';
const first = host + '/uploads/prod/student-answer/image/example/part-1.png';
const second = host + '/uploads/prod/student-answer/image/example/part-2.png';

function scene() {
    class Request extends EventTarget {
        open() {}
        send() {}
        reply(payload, status = 200) {
            this.status = status;
            this.responseText = JSON.stringify(payload);
            this.dispatchEvent(new Event('load'));
            this.dispatchEvent(new Event('loadend'));
        }
    }

    class Input extends EventTarget {
        max = '5';
        step = '0.5';
        score = '';
        get value() { return this.score; }
        set value(score) { this.score = score; }
        get valueAsNumber() { return this.score === '' ? NaN : Number(this.score); }
        matches() { return false; }
    }

    const page = { XMLHttpRequest: Request, HTMLInputElement: Input, Event };
    const element = new Input();
    element.ownerDocument = { defaultView: page };
    const label = { value: '1', options: [], selectedOptions: [{ textContent: '第1题' }] };
    const mode = { value: 'BY_QUESTION', options: [{ value: 'BY_STUDENT' }, { value: 'BY_QUESTION' }] };
    const canvas = { width: 400, height: 200 };
    const button = { textContent: '提交分数', getAttribute: () => null, matches: () => false, click() {} };
    const root = {
        querySelector: () => canvas,
        querySelectorAll: selector => ({
            button: [button], select: [mode, label], 'input[type="number"][min="0"][max][step]': [element],
        })[selector] || [],
    };
    const location = new URL(origin + '/task/10/grading?studentPaperId=21&questionNumber=1&answerId=31');
    const window = { ...page };
    const sandbox = vm.createContext({
        location, window, URL, URLSearchParams, Date, setTimeout, clearTimeout,
        document: { querySelector: () => root },
        MarkingPaper: { visible: Boolean },
        abortableGradingDelay: async () => {},
        fetchImageAsBase64: async url => url,
        nativeQuestionContext: (units, question) => ({ units, question }),
    });
    vm.runInContext(source, sandbox);
    const adapter = window.__AI_MARKER_ADAPTER__;

    function request(method, path, body) {
        const req = new Request();
        req.open(method, path);
        req.send(body && JSON.stringify(body));
        return req;
    }

    function paper(id = 21, answer = 31, number = 1, images = [first, second]) {
        return {
            status: true, code: 200,
            data: { paperId: id, questions: [
                { answerId: 41, questionNumber: 2, canGrade: true, markingStatus: 'PENDING', maxScore: 5, questionImageUrls: [
                    host + '/uploads/prod/student-answer/image/example/wrong-question.png',
                ] },
                { answerId: answer, questionNumber: number, canGrade: true, markingStatus: 'PENDING', maxScore: 5, questionImageUrls: images },
            ] },
        };
    }

    return { adapter, element, button, label, mode, location, request, paper };
}

test('小步智堂只获取当前题和当前答卷的原始图片', async () => {
    const { adapter, request, paper, location, label } = scene();
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), []);
    const old = request('GET', '/api/teaching/grading/tasks/10/papers/22');
    const current = request('GET', '/api/teaching/grading/tasks/10/papers/21');
    current.reply(paper());
    old.reply(paper(22, 32));
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), [first, second]);
    assert.equal(await adapter.fetchImageAsBase64(second), second);
    const [unit] = adapter.getScoreInputs();
    assert.equal(unit.maxScore, 5);
    assert.equal(unit.roundStep, 0.5);
    assert.equal(unit.label, '第1题');
    assert.equal(adapter.fillScores([2.25]), false);

    location.search = '?studentPaperId=21&questionNumber=2&answerId=41';
    label.value = '2';
    assert.equal(adapter.fillScores([2.5]), false);
    await assert.rejects(adapter.fetchImageAsBase64(second), /答卷已变化/);

    location.search = '?studentPaperId=21&questionNumber=1&answerId=31';
    label.value = '1';
    request('GET', '/api/teaching/grading/tasks/10/papers/21').reply(paper(21, 31, 1, [
        first, host + '/uploads/prod/general/image/example/reference.png',
    ]));
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), []);
});

test('小步智堂通过原站按钮提交，并核对目标、分值、回执与下一卷', async () => {
    const { adapter, element, button, request, paper, location } = scene();
    request('GET', '/api/teaching/grading/tasks/10/papers/21').reply(paper());
    await adapter.gatherAnswerImages();
    assert.equal(adapter.fillScores([0]), true);
    assert.equal(element.value, '0');
    let clicks = 0;
    button.click = () => {
        clicks++;
        const payload = { score: 0, gradingMode: 'BY_QUESTION' };
        request('POST', '/api/teaching/grading/tasks/10/papers/99/questions/1/grade', payload)
            .reply({ status: true, code: 200 });
        request('POST', '/api/teaching/grading/tasks/10/papers/21/questions/1/grade', payload)
            .reply({ status: true, code: 200 });
    };
    const paperId = adapter.getPaperIdentity(), taskId = adapter.getTaskIdentifier();
    assert.equal(await adapter.submitGrade({ isCurrent: () => true }), true);
    assert.equal(await adapter.submitGrade(), false);
    assert.equal(clicks, 1);

    location.search = '?studentPaperId=22&questionNumber=1&answerId=32';
    request('GET', '/api/teaching/grading/tasks/10/papers/22').reply(paper(22, 32));
    assert.equal(await adapter.waitForNextPaper(first, { paperId, taskId }), true);
    location.search = '?studentPaperId=22&questionNumber=2&answerId=41';
    assert.equal(await adapter.waitForNextPaper(first, { paperId, taskId }), false);
});

test('小步智堂收到失败回执后保留待核对状态且不重复派发', async () => {
    const { adapter, button, request, paper } = scene();
    request('GET', '/api/teaching/grading/tasks/10/papers/21').reply(paper());
    await adapter.gatherAnswerImages();
    assert.equal(adapter.fillScores([3.5]), true);
    let clicks = 0;
    button.click = () => {
        clicks++;
        request('POST', '/api/teaching/grading/tasks/10/papers/21/questions/1/grade', { score: 3.5, gradingMode: 'BY_QUESTION' })
            .reply({ status: false, code: 409 });
    };
    assert.equal(await adapter.submitGrade(), false);
    assert.equal(adapter.fillScores([3.5]), false);
    assert.equal(await adapter.submitGrade(), false);
    assert.equal(clicks, 1);
});


test('小步智堂按人阅时提示切换且暂停脚本取图、填分和提交', async () => {
    const { adapter, button, element, mode, request, paper } = scene();
    request('GET', '/api/teaching/grading/tasks/10/papers/21').reply(paper());
    mode.value = 'BY_STUDENT';
    assert.match(adapter.getGradingStartError(), /左上角.*按题阅/);
    assert.equal(await adapter.detectMarkingPage(), true);
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), []);
    assert.equal(adapter.fillScores([0]), false);
    assert.equal(element.value, '');

    mode.value = 'BY_QUESTION';
    assert.equal(adapter.getGradingStartError(), '');
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), [first, second]);
    assert.equal(adapter.fillScores([2.5]), true);

    mode.value = 'BY_STUDENT';
    let clicks = 0;
    button.click = () => clicks++;
    assert.equal(await adapter.submitGrade(), false);
    assert.match(adapter.lastSubmitError, /按题阅/);
    assert.equal(clicks, 0);
});
