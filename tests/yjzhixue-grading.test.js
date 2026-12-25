const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readSrc } = require('./_adapter-matrix');

const source = readSrc('src/adapters/yjzhixue/adapter.js');
const firstImage = 'https://kpy-card.yjzhixue.com/examCard/example/a.jpg?Signature=example';
const secondImage = 'https://kpy-card.yjzhixue.com/examCard/example/b.jpg?Signature=example';

function scene() {
    class Input extends EventTarget {
        get value() { return this.text || ''; }
        set value(text) { this.text = text; }
        getAttribute(name) { return { max: '4', min: '0' }[name] || null; }
        matches() { return false; }
    }

    const state = {
        topic: '第 22 题', code: '密号：sample-a', count: 1, urls: [firstImage],
        auto: false, board: '', clicks: 0, expired: false, refreshClicks: 0,
    };
    const refreshButton = {
        textContent: ' 刷新任务 ',
        click() { state.refreshClicks++; },
    };
    const expiredDialog = {
        textContent: '当前任务已过期 由于您长时间没有给分，当前任务已被系统回收！请刷新页面获取任务。 刷新任务',
        querySelectorAll: () => [refreshButton],
    };
    const storage = new Map();
    const sessionStorage = {
        getItem: key => (storage.has(key) ? storage.get(key) : null),
        setItem: (key, value) => { storage.set(key, String(value)); },
        removeItem: key => { storage.delete(key); },
    };
    const element = new Input();
    element.ownerDocument = { defaultView: { HTMLInputElement: Input, Event } };
    element.addEventListener('change', () => { state.board = element.value; });
    const button = {
        textContent: '提交给分(Enter键/鼠标右键)',
        getAttribute: () => null,
        matches: () => false,
        click() { state.clicks++; state.onSubmit?.(); },
    };
    const pane = {
        querySelector(selector) {
            if (selector.startsWith('.input-score')) return element;
            if (selector.startsWith('button.')) return button;
            if (selector.startsWith('.el-switch')) return state.auto ? {} : null;
            return null;
        },
        querySelectorAll: () => [element],
    };
    const document = {
        querySelector(selector) {
            return {
                '.el-breadcrumb .current-topic': { textContent: state.topic },
                '.el-breadcrumb .encode': { textContent: state.code },
                '.mark__body .mark-score-pane': pane,
                '.mark-score-pane': pane,
                '.score-board': { textContent: state.board },
                '.auto-revoke .auto-revoke-dialog, .el-dialog.auto-revoke-dialog': state.expired ? expiredDialog : null,
            }[selector] || null;
        },
        querySelectorAll(selector) {
            if (!selector.startsWith('.mark-toolbar')) return [];
            const label = { textContent: '完成量' };
            return [{ firstElementChild: label, children: [label, { textContent: String(state.count) }] }];
        },
    };
    const location = new URL('https://www.yjzhixue.com/marking/100/200/normal?itemId=22&topics=22');
    const window = {};
    vm.runInNewContext(source, {
        document, location, window, URL, URLSearchParams, sessionStorage,
        MarkingPaper: {
            visible: Boolean,
            snapshot: () => ({ ready: state.urls.length > 0, urls: state.urls }),
            async gather(adapter) {
                const snapshot = adapter._paperSnapshot();
                adapter._gatheredPaperSnapshot = snapshot;
                return snapshot.ready ? snapshot.urls : [];
            },
        },
        nativeQuestionContext: (units, question) => ({ units, question }),
        abortableGradingDelay: async () => {},
        fetchImageAsBase64: async url => url,
    });
    return { adapter: window.__AI_MARKER_ADAPTER__, state, location, element, sessionStorage };
}

test('云教智学通过平台确认分数和完成量，并等待同题的新答卷', async () => {
    const { adapter, state, element } = scene();
    assert.equal(await adapter.detectMarkingPage(), true);
    assert.equal(adapter.getQuestionContext().units[0].maxScore, 4);
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), [firstImage]);
    assert.equal(await adapter.fetchImageAsBase64(firstImage), firstImage);

    const paperId = adapter.getPaperIdentity(), taskId = adapter.getGradingTaskIdentifier();
    assert.equal(adapter.fillScores([0]), true);
    assert.equal(element.value, '0');
    state.onSubmit = () => { state.count++; };
    assert.equal(await adapter.submitGrade({ isCurrent: () => true }), true);
    assert.equal(await adapter.submitGrade(), false);
    assert.equal(state.clicks, 1);

    state.code = '密号：sample-b';
    assert.equal(await adapter.waitForNextPaper(firstImage, { paperId, taskId }), false);
    state.urls = [secondImage];
    assert.equal(await adapter.waitForNextPaper(firstImage, { paperId, taskId }), true);
});

test('云教智学在切题、快速给分设置和错误图片来源时停止写入', async () => {
    const { adapter, state, location, element } = scene();
    await adapter.gatherAnswerImages();
    assert.equal(adapter.fillScores([4]), true);

    state.auto = true;
    assert.match(adapter.getGradingStartError(), /关闭云教智学的自动提交/);
    assert.equal(await adapter.submitGrade(), false);
    state.auto = false;

    location.search = '?itemId=23';
    assert.equal(adapter.getGradingTaskIdentifier(), '');
    assert.equal(await adapter.submitGrade(), false);
    state.topic = '第 23 题';
    assert.equal(adapter.fillScores([2]), false);
    await assert.rejects(adapter.fetchImageAsBase64(firstImage), /答卷已切换/);
    assert.equal(element.value, '4');

    state.urls = ['https://www.yjzhixue.com/marking/reference.jpg'];
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), []);
    assert.equal(state.clicks, 0);
});

test('云教智学在平台完成量未更新时保留人工核对状态', async () => {
    const { adapter, state } = scene();
    await adapter.gatherAnswerImages();
    assert.equal(adapter.fillScores([2]), true);
    state.board = '1';
    assert.equal(await adapter.submitGrade(), false);
    assert.equal(state.clicks, 0);
    state.board = '2';
    assert.equal(await adapter.submitGrade(), false);
    assert.equal(adapter.fillScores([2]), false);
    assert.equal(state.clicks, 1);
});

test('云教智学支持带括号小题号与 cardInfo 答题卡路径并正常切卷', async () => {
    const { adapter, state, location, element } = scene();
    const cardA = 'https://kpy-card.yjzhixue.com/cardInfo/26-7/002337/26/12/24/100/200/s1/a.jpg?Signature=example&x-oss-process=image//crop,x_89,y_970';
    const cardB = 'https://kpy-card.yjzhixue.com/cardInfo/26-7/002337/26/12/24/100/200/s2/b.jpg?Signature=example&x-oss-process=image//crop,x_89,y_970';
    location.search = '?itemId=19%282%29&topics=19%281%29,19%282%29,19%283%29';
    state.topic = '第 19(2) 题';
    state.code = '密号：jpgvuamn2x0';
    state.urls = [cardA];

    assert.equal(await adapter.detectMarkingPage(), true);
    assert.equal(adapter.getGradingTaskIdentifier(), 'yjzhixue:100:200:19(2)');
    assert.deepEqual(Array.from(adapter.getQuestionContext().units, u => [u.label, u.maxScore]), [['第19(2)题', 4]]);
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), [cardA]);

    const paperId = adapter.getPaperIdentity(), taskId = adapter.getGradingTaskIdentifier();
    assert.equal(adapter.fillScores([2]), true);
    assert.equal(element.value, '2');
    state.onSubmit = () => { state.count++; };
    assert.equal(await adapter.submitGrade({ isCurrent: () => true }), true);

    state.code = '密号：jpgvuamn2x1';
    state.urls = [cardB];
    assert.equal(await adapter.waitForNextPaper(cardA, { paperId, taskId }), true);

    // 题号不一致或图片路径不在白名单内时必须拒绝
    state.topic = '第 19(1) 题';
    assert.equal(adapter.getGradingTaskIdentifier(), '');
    state.topic = '第 19(2) 题';
    state.urls = ['https://kpy-card.yjzhixue.com/other/a.jpg'];
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), []);
});

test('云教智学遇到当前任务已过期弹窗时停止写入并自动点击刷新任务', async () => {
    const { adapter, state, sessionStorage } = scene();
    await adapter.gatherAnswerImages();
    assert.equal(adapter.fillScores([2]), true);

    // 提交前出现任务过期弹窗：禁止提交、点击刷新任务并登记自动续跑
    state.expired = true;
    assert.equal(await adapter.detectMarkingPage(), true);
    assert.equal(adapter.getPaperIdentity(), '');
    assert.deepEqual(Array.from(adapter.getScoreInputs()), []);
    assert.equal(await adapter.submitGrade({ isCurrent: () => true }), false);
    assert.equal(state.clicks, 0);
    assert.equal(state.refreshClicks, 1);
    assert.equal(sessionStorage.getItem('ai-grading-auto-resume'), 'true');
    assert.match(adapter.lastSubmitError, /当前任务已过期/);
    assert.match(adapter.getPaperWaitProblem(), /当前任务已过期/);

    // 冷却期内不再重复触发自动刷新，防止刷新死循环
    assert.equal(adapter.fillScores([2]), false);
    assert.equal(state.refreshClicks, 1);
    assert.match(adapter.getGradingStartError(), /当前任务已过期/);
});

test('云教智学在取图阶段遇到任务已过期弹窗时立即刷新任务', async () => {
    const { adapter, state, sessionStorage } = scene();
    state.expired = true;
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), []);
    assert.equal(state.refreshClicks, 1);
    assert.equal(sessionStorage.getItem('ai-grading-auto-resume'), 'true');
});
