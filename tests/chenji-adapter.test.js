const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStub, loadOne } = require('./_adapter-matrix');

const HOST = 'teacher.chenji100.com';
const PATH = '/correct';
const SEARCH = '?union_exam_id=1669631072658310144&paper_id=1669744753375233061&exam_id=1669631072658310148';
const IMG = (id) =>
    `https://img-proc.chenji100.com/api/crop_img/scan_paper/scan_image/rectified/f46bcc_1669744753375233061_${id}_rectified_original.jpeg?x-tos-process=image/crop,w_1381,h_349,x_163,y_1305/quality,q_80/format,webp&sign=1798430400-2d4e0c854113a3c6-0-40`;

function createFixture({
    host = HOST,
    path = PATH,
    search = SEARCH,
    activeTab = '点击打分',
    quickSubmit = 'hand',
    batchOn = false,
    perScreen = 1,
    cardCount = 1,
    step = '1.5',
    maxScore = 15,
    question = '56',
    buttonTexts = ['满分 15', '13.5', '12', '10.5', '9', '7.5', '6', '4.5', '3', '1.5', '0'],
    updateScoreWrapper = true,
    activateButton = false,
    initialScoreText = '',
} = {}) {
    const page = makeStub({ host, path, search });
    const visible = { getClientRects: () => [{}] };

    let currentTab = activeTab;
    let currentQuick = quickSubmit;
    let currentBatch = batchOn;
    let currentQuestion = question;
    let submitted = 0;
    let clickedScore = null;
    const modals = [];
    const completionNodes = [];

    const headerEl = {
        ...visible,
        textContent: `阅卷 高二英语 | 当前批改题目：${currentQuestion} 进度 211/240 一屏批改 ${perScreen} 份 | 评分统计 阅卷记录 批改设置 | 全屏批阅`,
    };
    const titleEl = {
        ...visible,
        get textContent() { return `当前批改题目：${currentQuestion}`; },
    };
    const progressEl = {
        ...visible,
        textContent: '211/240',
    };

    const image = {
        ...visible,
        complete: true,
        naturalWidth: 1381,
        naturalHeight: 349,
        src: IMG('1670029773256049674'),
        getAttribute(name) { return name === 'src' ? this.src : null; },
    };

    const scoreWrapper = {
        ...visible,
        textContent: initialScoreText,
    };

    const makeCard = (idx) => {
        const card = {
            ...visible,
            className: idx === 0 ? 'exam_answer_card___pj0qF exam_answer_card_focus___BqR8K' : 'exam_answer_card___pj0qF',
            click() {
                if (!this.className.includes('exam_answer_card_focus___')) {
                    this.className += ' exam_answer_card_focus___BqR8K';
                }
            },
            querySelector(sel) {
                if (sel === '[class*="card_header___"]') {
                    return {
                        textContent: `${currentQuestion} 满分: ${maxScore}分`,
                        querySelector(sub) {
                            if (sub === '[class*="question_name___"]') return { textContent: currentQuestion };
                            return null;
                        },
                    };
                }
                if (sel === '[class*="score_wrapper___"]') return idx === 0 ? scoreWrapper : { textContent: '' };
                return null;
            },
        };
        return card;
    };

    const cards = Array.from({ length: cardCount }, (_, idx) => makeCard(idx));

    const handRadio = {
        get checked() { return currentQuick === 'hand'; },
        click() { currentQuick = 'hand'; },
        closest() { return { click() { currentQuick = 'hand'; } }; },
    };
    const autoRadio = {
        get checked() { return currentQuick === 'auto'; },
        click() { currentQuick = 'auto'; },
        closest() { return { click() { currentQuick = 'auto'; } }; },
    };

    const batchSwitch = {
        ...visible,
        parentElement: { textContent: '批量给分' },
        classList: { contains: (c) => c === 'ant-switch-checked' && currentBatch },
        getAttribute(name) { return name === 'aria-checked' ? (currentBatch ? 'true' : 'false') : null; },
        click() { currentBatch = !currentBatch; },
    };

    const stepEl = { ...visible, textContent: step };

    const scoreButtons = buttonTexts.map(text => {
        const btn = {
            ...visible,
            disabled: false,
            textContent: text,
            className: 'ant-btn score_btn___tCafr',
            getAttribute(name) {
                if (name === 'aria-pressed') return activateButton && clickedScore === text ? 'true' : null;
                return null;
            },
            click() {
                clickedScore = text;
                const m = /^(?:满分\s*)?(\d+(?:\.\d+)?)/.exec(text);
                if (updateScoreWrapper && m) {
                    scoreWrapper.textContent = `${m[1]}分`;
                }
                if (activateButton) {
                    for (const b of scoreButtons) b.className = 'ant-btn score_btn___tCafr';
                    btn.className = 'ant-btn ant-btn-primary score_btn___tCafr';
                }
            },
        };
        return btn;
    });

    const submitBtn = {
        ...visible,
        disabled: false,
        textContent: '提交全部',
        classList: { contains: () => false },
        getAttribute: () => null,
        click() {
            submitted++;
            scoreWrapper.textContent = '';
            image.src = IMG(`1670029773256049${674 + submitted}`);
            progressEl.textContent = `${211 + submitted}/240`;
        },
    };

    const tabs = ['点击打分', '分步打分', '键盘打分'].map(label => ({
        ...visible,
        textContent: label,
        getAttribute(name) { return name === 'aria-selected' ? (currentTab === label ? 'true' : 'false') : null; },
        click() { currentTab = label; },
    }));

    const scoreTool = {
        ...visible,
        querySelector(sel) {
            if (sel === 'button[class*="expandBtn___"]') return { ...visible, textContent: '收起', click() {} };
            if (sel === '[class*="score_step_select___"]') return stepEl;
            if (sel === 'input.ant-radio-input[value="hand"]') return handRadio;
            if (sel === 'input.ant-radio-input[value="auto"]') return autoRadio;
            return null;
        },
        querySelectorAll(sel) {
            if (sel === '.ant-tabs [role="tab"]') return tabs;
            if (sel === '[class*="score_group___"] button[class*="score_btn___"]') {
                return currentTab === '点击打分' ? scoreButtons : [];
            }
            if (sel === 'button.ant-switch, .ant-switch') return [batchSwitch];
            if (sel === 'button[class*="submitBtn___"]') return [submitBtn];
            return [];
        },
    };

    page.document.querySelector = (sel) => {
        if (sel === '[class*="header___"]') return headerEl;
        if (sel === '[class*="title-tag___"] [class*="title___"]') return titleEl;
        if (sel === '[class*="progress-wrapper___"]') return progressEl;
        return null;
    };
    page.document.querySelectorAll = (sel) => {
        if (sel === '[data-answer-card], [class*="exam_answer_card___"]') return cards;
        if (sel === '[class*="ScoreTool___"]') return [scoreTool];
        if (sel === '[data-answer-card] [class*="markStampWrap___"] img, [class*="exam_answer_card___"] [class*="markStampWrap___"] img') {
            return [image];
        }
        if (sel === '.ant-modal-wrap, .ant-modal, .ant-drawer-open') return modals;
        if (sel === '.ant-modal-body, .ant-modal-confirm-content, .ant-message-notice, .ant-result-title, .ant-empty-description') {
            return completionNodes;
        }
        return [];
    };

    page.fetchImageAsBase64 = async (url) => `b64:${url}`;
    page.nativeQuestionContext = (units, taskId) => units.length ? { question: units[0].label, units, taskId } : null;
    page.setTimeout = fn => { setImmediate(fn); return 0; };
    page.clearTimeout = () => {};
    page.setInterval = fn => setInterval(fn, 5);
    page.clearInterval = id => clearInterval(id);

    const { winner: adapter, errors } = loadOne(page, 'chenji');
    assert.deepEqual(errors, []);
    assert.ok(adapter, 'ChenjiAdapter should register on teacher.chenji100.com');

    return {
        adapter,
        image,
        scoreWrapper,
        submitBtn,
        modals,
        completionNodes,
        get submitted() { return submitted; },
        get currentTab() { return currentTab; },
        get currentQuick() { return currentQuick; },
        get currentBatch() { return currentBatch; },
        setQuestion(q) { currentQuestion = q; },
    };
}

test('chenji: 正确识别嵌入 iframe、任务标识与当前题满分步长', async () => {
    const fx = createFixture();
    assert.equal(fx.adapter.id, 'chenji');
    assert.equal(fx.adapter.allowEmbeddedFrame, true);
    assert.equal(fx.adapter.useDetectedScoreStep, true);
    assert.equal(fx.adapter.isMarkingPage(), true);
    assert.equal(await fx.adapter.detectMarkingPage(), true);

    const task1 = fx.adapter.getTaskIdentifier();
    assert.ok(task1.startsWith('chenji_'));
    assert.equal(fx.adapter.getGradingTaskIdentifier(), task1);

    const inputs = fx.adapter.getScoreInputs();
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].label, '56');
    assert.equal(inputs[0].maxScore, 15);
    assert.equal(inputs[0].roundStep, 1.5);

    // 切题后任务标识变化
    fx.setQuestion('57');
    assert.notEqual(fx.adapter.getGradingTaskIdentifier(), task1);
});

test('chenji: 完整单份阅卷流程（切回点击打分/关自动提交/关批量给分 -> 取图 -> 填分 -> 提交 -> 换卷）', async () => {
    const fx = createFixture({
        activeTab: '键盘打分',
        quickSubmit: 'auto',
        batchOn: true,
    });

    assert.equal(await fx.adapter.prepareGrading(), true);
    assert.equal(fx.currentTab, '点击打分');
    assert.equal(fx.currentQuick, 'hand');
    assert.equal(fx.currentBatch, false);

    const imgs = await fx.adapter.gatherAnswerImages();
    assert.equal(imgs.length, 1);
    const b64 = await fx.adapter.fetchImageAsBase64(imgs[0]);
    assert.equal(b64, `b64:${imgs[0]}`);

    assert.equal(await fx.adapter.fillScores([13.5]), true);
    assert.equal(fx.scoreWrapper.textContent, '13.5分');

    assert.equal(fx.adapter.submitGrade(), true);
    assert.equal(fx.submitted, 1);

    assert.equal(await fx.adapter.waitForNextPaper(imgs[0]), true);
});

test('chenji: 支持 0 分与满分 15 分按钮匹配', async () => {
    const fx0 = createFixture();
    assert.equal(await fx0.adapter.prepareGrading(), true);
    await fx0.adapter.gatherAnswerImages();
    assert.equal(await fx0.adapter.fillScores([0]), true);
    assert.equal(fx0.scoreWrapper.textContent, '0分');

    const fxFull = createFixture();
    assert.equal(await fxFull.adapter.prepareGrading(), true);
    await fxFull.adapter.gatherAnswerImages();
    assert.equal(await fxFull.adapter.fillScores([15]), true);
    assert.equal(fxFull.scoreWrapper.textContent, '15分');
});

test('chenji: 安全守卫 — 多份同屏、步长无匹配按钮、已有得分、未更新得分均显式拦截', async () => {
    // 1. 多份同屏拦截
    const fxBatch = createFixture({ perScreen: 4, cardCount: 4 });
    assert.match(fxBatch.adapter.getGradingStartError(), /一屏批改/);
    assert.equal(await fxBatch.adapter.prepareGrading(), false);

    // 2. 分值不在当前步长按钮中
    const fxStep = createFixture();
    await fxStep.adapter.prepareGrading();
    await fxStep.adapter.gatherAnswerImages();
    assert.equal(await fxStep.adapter.fillScores([11]), false);
    assert.match(fxStep.adapter.lastFillError, /未找到分值按钮/);
    assert.equal(fxStep.adapter.submitGrade(), false);

    // 3. 已有人工得分拦截
    const fxScored = createFixture({ initialScoreText: '9分' });
    assert.equal(await fxScored.adapter.prepareGrading(), false);
    assert.match(fxScored.adapter.lastFillError, /已有得分/);

    // 4. 点击后既无 score_wrapper 更新也无按钮激活态则拒绝提交
    const fxNoop = createFixture({ updateScoreWrapper: false, activateButton: false });
    await fxNoop.adapter.prepareGrading();
    await fxNoop.adapter.gatherAnswerImages();
    assert.equal(await fxNoop.adapter.fillScores([12]), false);
    assert.match(fxNoop.adapter.lastFillError, /未检测到得分更新/);

    // 5. 若按钮激活态更新（即使 score_wrapper 为空）则放行
    const fxActiveBtn = createFixture({ updateScoreWrapper: false, activateButton: true });
    await fxActiveBtn.adapter.prepareGrading();
    await fxActiveBtn.adapter.gatherAnswerImages();
    assert.equal(await fxActiveBtn.adapter.fillScores([12]), true);
});

test('chenji: 平台提示阅卷完成时 waitForNextPaper 标记完成并结束', async () => {
    const fx = createFixture();
    await fx.adapter.prepareGrading();
    const imgs = await fx.adapter.gatherAnswerImages();
    await fx.adapter.fillScores([12]);
    // 模拟提交后图片不变但出现完成提示
    fx.submitBtn.click = () => {
        fx.completionNodes.push({ getClientRects: () => [{}], textContent: '当前题目暂无待阅答卷' });
    };
    assert.equal(fx.adapter.submitGrade(), true);
    assert.equal(await fx.adapter.waitForNextPaper(imgs[0]), true);
    assert.equal(fx.adapter.isGradingTaskComplete(), true);
});
