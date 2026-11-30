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

    const state = { topic: '第 22 题', code: '密号：sample-a', count: 1, urls: [firstImage], auto: false, board: '', clicks: 0 };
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
        document, location, window, URL, URLSearchParams,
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
    return { adapter: window.__AI_MARKER_ADAPTER__, state, location, element };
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
