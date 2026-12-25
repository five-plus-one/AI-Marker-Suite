const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStub, loadOne } = require('./_adapter-matrix');

const HOST = 'teacher.chenji100.com';
const PATH = '/correct';
const SEARCH = '?union_exam_id=1669631072658310144&paper_id=1670096008190674210&exam_id=1669633026587411494';
const COMMIT = '/api/mark_paper/task/commit_mark_result';
const POINT = '1670097380998956109';
const IMAGE_SELECTOR = '[data-answer-card] [class*="markStampWrap___"] img, [class*="exam_answer_card___"] [class*="markStampWrap___"] img';
const COMPLETION_SELECTOR = '.ant-modal-confirm-content, .ant-modal-confirm-btns, .ant-modal-body, .ant-message-notice, .ant-result-title, .ant-empty-description, .ant-empty-content, [class*="tips-content"]';
const IMG = (seq, answerId) =>
    `https://img-proc.chenji100.com/api/crop_img/scan_paper/join_image/1669631072658310144/1670096008190674210/1670139616885261385/ab12cd_answer_${answerId}.jpeg?x-tos-process=image/quality,q_80/format,webp&sign=1798462800-5e903c1605299a24-0-${String(seq).padStart(8, '0')}`;

// 夹具按真机观察到的平台行为模拟：分值按钮只写给聚焦卡片，打分后焦点移到下一张未打分的卡片，
// 「提交全部」把整屏答卷合成一次 commit_mark_result，成功后自动显示下一组。
function createFixture({
    host = HOST,
    path = PATH,
    search = SEARCH,
    perScreen = 1,
    activeTab = '点击打分',
    quickSubmit = 'auto',
    batchOn = false,
    records = true,
    step = '2',
    maxScore = 12,
    question = '19',
    buttonTexts = ['满分 12', '10', '8', '6', '4', '2', '0'],
    activateButton = false,
    paperOptions = [],
} = {}) {
    const page = makeStub({ host, path, search });
    const visible = { getClientRects: () => [{}] };

    let currentTab = activeTab;
    let currentQuick = quickSubmit;
    let currentBatch = batchOn;
    let currentQuestion = question;
    let seq = 0;
    let finished = 0;
    const modals = [];
    const completionNodes = [];
    const requests = [];
    const platform = { commitMode: 'ok', ungraded: 'none', taskType: 1, transportErrors: 0, lastClicked: '' };

    const makePaper = (withRecord = records, extra = {}) => {
        seq++;
        const taskId = String(1670147763460948990n + BigInt(seq));
        const studentId = String(1632056158644652070n + BigInt(seq));
        const answerId = String(1670138696692712580n + BigInt(seq));
        return {
            taskId,
            studentId,
            img: IMG(seq, answerId),
            score: null,
            focused: false,
            problem: false,
            recordId: withRecord ? `${studentId}_${POINT}_${taskId}` : null,
            ...extra,
        };
    };
    const screen = Array.from({ length: perScreen }, (_, index) => makePaper(records, paperOptions[index]));
    if (screen.length) screen[0].focused = true;

    const headerEl = {
        ...visible,
        get textContent() {
            return `阅卷 高二政治 | 当前批改题目：${currentQuestion} 进度 ${finished}/311 一屏批改 ${screen.length} 份 | 评分统计 阅卷记录 批改设置 | 全屏批阅`;
        },
    };
    const titleEl = {
        ...visible,
        get textContent() { return `当前批改题目：${currentQuestion}`; },
    };
    const progressEl = { ...visible, get textContent() { return `${finished}/311`; } };

    let cards = [];
    const buildCards = () => {
        cards = screen.map(paper => {
            const image = {
                ...visible,
                complete: true,
                naturalWidth: 828,
                naturalHeight: 1141,
                src: paper.img,
                getAttribute(name) { return name === 'src' ? this.src : null; },
            };
            const scoreWrapper = {
                ...visible,
                get textContent() { return paper.score === null ? '' : `${paper.score}`; },
            };
            const card = {
                ...visible,
                get className() {
                    return 'exam_answer_card___pj0qF' + (paper.focused ? ' exam_answer_card_focus___BqR8K' : '');
                },
                click() { platform.focus(paper); },
                querySelector(sel) {
                    if (sel === '[class*="card_header___"]') {
                        return {
                            getClientRects: () => [{}],
                            get textContent() { return `${currentQuestion} 满分: ${maxScore}分`; },
                            querySelector(sub) {
                                return sub === '[class*="question_name___"]' ? { textContent: currentQuestion } : null;
                            },
                        };
                    }
                    if (sel === '[class*="score_wrapper___"]') return scoreWrapper;
                    return null;
                },
                querySelectorAll(sel) {
                    return sel === IMAGE_SELECTOR ? [image] : [];
                },
            };
            if (paper.recordId) {
                card.__reactFiber$test = {
                    return: {
                        memoizedProps: {
                            data: { record_id: paper.recordId },
                            isProblem: paper.problem,
                            taskType: paper.taskType ?? platform.taskType,
                        },
                    },
                };
            }
            return card;
        });
    };
    buildCards();

    const commit = () => {
        const gradable = screen.filter(paper => !paper.problem);
        if (!gradable.length) return;
        const unscored = gradable.filter(paper => paper.score === null);
        if (unscored.length && platform.ungraded === 'none') {
            modals.push({ getClientRects: () => [{}], textContent: '当前页面存在未批改的任务，点击“取消”以继续批改' });
            return;
        }
        const payload = {
            union_exam_id: '1669631072658310144',
            paper_id: '1670096008190674210',
            exam_id: '1669633026587411494',
            task_type: platform.taskType,
            block_id: '1670097331631997971',
            results: gradable.map(paper => ({
                student_id: paper.studentId,
                task_id: paper.taskId,
                use_seconds: 23,
                result_details: [{
                    marking_point_id: POINT,
                    commit_score: paper.score === null ? (platform.ungraded === 'full' ? maxScore : 0) : paper.score,
                    mark_evaluate: 0,
                    mark_tags: [],
                }],
            })),
        };
        if (platform.commitMode === 'silent') return;
        if (platform.commitMode === 'tamper') {
            const detail = payload.results[0].result_details[0];
            detail.commit_score = detail.commit_score === 0 ? 2 : 0;
        }
        if (platform.commitMode === 'extra') {
            payload.results.push({ ...payload.results[0], task_id: '1', student_id: '1' });
        }
        const xhr = new page.XMLHttpRequest();
        xhr.open('POST', COMMIT + '?tenant_id=1632056002004174862');
        xhr.addEventListener('error', () => { platform.transportErrors++; });
        xhr.send(JSON.stringify(payload));
    };

    const advance = () => {
        finished += screen.filter(paper => !paper.problem).length;
        const count = screen.length;
        screen.splice(0, screen.length, ...Array.from({ length: count }, () => makePaper()));
        if (screen.length) screen[0].focused = true;
        buildCards();
    };

    platform.focus = target => {
        if (currentBatch) return;
        screen.forEach(paper => { paper.focused = paper === target; });
    };
    platform.giveScore = value => {
        const targets = currentBatch ? screen.filter(paper => !paper.problem) : screen.filter(paper => paper.focused);
        targets.forEach(paper => { paper.score = value; });
        if (currentBatch || targets.length === 0) return;
        const start = screen.indexOf(targets[0]);
        const unscored = screen.some(paper => paper.score === null && !paper.problem);
        if (!unscored) {
            if (currentQuick === 'auto') commit();
            return;
        }
        for (let offset = 1; offset <= screen.length; offset++) {
            const next = screen[(start + offset) % screen.length];
            if (next.score === null && !next.problem) {
                screen.forEach(paper => { paper.focused = paper === next; });
                return;
            }
        }
    };

    // 平台的 XMLHttpRequest：提交由平台代码发起，响应按 commitMode 异步给出。
    class PageXHR {
        constructor() {
            this.listeners = new Map();
            this.status = 0;
            this.responseText = '';
            this.responseType = '';
        }
        open(method, url) {
            this.method = String(method).toUpperCase();
            this.url = String(url);
        }
        setRequestHeader() {}
        abort() {}
        send(body) {
            this.body = body;
            requests.push({ xhr: this, payload: JSON.parse(body) });
            setTimeout(() => {
                if (platform.commitMode === 'network-error') {
                    this.dispatchEvent({ type: 'error' });
                    this.dispatchEvent({ type: 'loadend' });
                    return;
                }
                if (platform.commitMode === 'server-error') {
                    this.respond(200, { code: 500, message: '保存失败', data: null });
                    return;
                }
                this.respond(200, {
                    code: 200,
                    message: '',
                    data: {
                        progress_data: { my_finish_task_count: finished + screen.length, my_correct_task_count: 311 },
                        business_exception: 0,
                        result_items: [],
                    },
                });
                if (platform.commitMode === 'remain') return;
                if (platform.commitMode === 'complete') {
                    finished += screen.length;
                    screen.splice(0, screen.length);
                    buildCards();
                    completionNodes.push({ getClientRects: () => [{}], textContent: '暂无需要批改的任务' });
                    return;
                }
                advance();
            }, 15);
        }
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, new Set());
            this.listeners.get(type).add(fn);
        }
        removeEventListener(type, fn) {
            this.listeners.get(type)?.delete(fn);
        }
        dispatchEvent(event) {
            for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
            return true;
        }
        respond(status, payload) {
            this.status = status;
            this.responseText = JSON.stringify(payload);
            this.dispatchEvent({ type: 'load' });
            this.dispatchEvent({ type: 'loadend' });
        }
    }
    page.XMLHttpRequest = PageXHR;
    const originalSend = PageXHR.prototype.send;

    const stepEl = { ...visible, textContent: step };

    const handRadio = {
        get checked() { return currentQuick === 'hand'; },
        closest() { return { click() { currentQuick = 'hand'; } }; },
    };
    const autoRadio = {
        get checked() { return currentQuick === 'auto'; },
        closest() { return { click() { currentQuick = 'auto'; } }; },
    };
    const batchSwitch = {
        ...visible,
        parentElement: { textContent: '批量给分' },
        classList: { contains: c => c === 'ant-switch-checked' && currentBatch },
        getAttribute(name) { return name === 'aria-checked' ? (currentBatch ? 'true' : 'false') : null; },
        click() { currentBatch = !currentBatch; },
    };

    const scoreButtons = buttonTexts.map(text => {
        const btn = {
            ...visible,
            disabled: false,
            textContent: text,
            className: 'ant-btn score_btn___tCafr',
            getAttribute(name) {
                // 真机上点击打分的分值按钮没有选中态；activateButton 只用于覆盖按钮激活态兜底
                return name === 'aria-pressed' && activateButton && platform.lastClicked === text ? 'true' : null;
            },
            click() {
                platform.lastClicked = text;
                const m = /^(?:满分\s*)?(\d+(?:\.\d+)?)/.exec(text);
                if (m) platform.giveScore(Number(m[1]));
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
        click() { commit(); },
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
        if (sel === IMAGE_SELECTOR) return cards.flatMap(card => card.querySelectorAll(sel));
        if (sel === '.ant-modal-wrap, .ant-modal, .ant-drawer-open') return modals;
        if (sel === COMPLETION_SELECTOR) return completionNodes;
        return [];
    };

    page.fetchImageAsBase64 = async (url) => `b64:${url}`;
    page.nativeQuestionContext = (units, taskId) => units.length ? { question: units[0].label, units, taskId } : null;
    page.setTimeout = (fn, ms) => setTimeout(fn, ms);
    page.clearTimeout = id => clearTimeout(id);
    page.setInterval = fn => setInterval(fn, 5);
    page.clearInterval = id => clearInterval(id);

    const { winner: adapter, errors } = loadOne(page, 'chenji');
    assert.deepEqual(errors, []);
    assert.ok(adapter, 'ChenjiAdapter should register on teacher.chenji100.com');

    return {
        adapter,
        page,
        platform,
        screen,
        requests,
        modals,
        completionNodes,
        submitBtn,
        originalSend,
        get cards() { return cards; },
        get finished() { return finished; },
        get currentTab() { return currentTab; },
        get currentQuick() { return currentQuick; },
        get currentBatch() { return currentBatch; },
        setQuestion(q) { currentQuestion = q; },
    };
}

// 适配器在页面上下文里创建的数组与测试进程的原型不同，比较前先转成普通数据。
const plain = value => JSON.parse(JSON.stringify(value));

function submitGuard() {
    const controller = new AbortController();
    const guard = {
        signal: controller.signal,
        isCurrent: () => true,
        notDispatched: 0,
        observations: [],
        onNotDispatched() { guard.notDispatched++; },
        onObservation(stage, details) { guard.observations.push({ stage, ...details }); },
    };
    return guard;
}

function batchGroup(fx, scores, extra = {}) {
    const snapshot = fx.adapter.readMultiPaperSnapshot();
    assert.ok(snapshot, '应能读取同屏答卷');
    const controller = new AbortController();
    const group = {
        taskKey: snapshot.taskKey,
        papers: snapshot.papers.map((paper, index) => ({ key: paper.key, revision: paper.revision, scores: [scores[index]] })),
        signal: controller.signal,
        isCurrent: () => true,
        dispatched: 0,
        onDispatch() { group.dispatched++; },
        ...extra,
    };
    return { snapshot, group, controller };
}

async function prepareSingle(fx, score) {
    assert.equal(await fx.adapter.prepareGrading(), true);
    const images = await fx.adapter.gatherAnswerImages();
    assert.equal(images.length, 1);
    assert.equal(await fx.adapter.fetchImageAsBase64(images[0]), `b64:${images[0]}`);
    assert.equal(await fx.adapter.fillScores([score]), true);
    return images;
}

test('chenji: 正确识别任务标识与当前题满分步长（单份）', async () => {
    const fx = createFixture();
    assert.equal(fx.adapter.id, 'chenji');
    assert.equal(fx.adapter.allowEmbeddedFrame, true);
    assert.equal(fx.adapter.useDetectedScoreStep, true);
    assert.equal(fx.adapter.isMultiPaperMode(), false);
    assert.equal(fx.adapter.isMarkingPage(), true);
    assert.equal(await fx.adapter.detectMarkingPage(), true);

    const task1 = fx.adapter.getTaskIdentifier();
    assert.ok(task1.startsWith('chenji_'));
    assert.equal(fx.adapter.getGradingTaskIdentifier(), task1);

    const inputs = fx.adapter.getScoreInputs();
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].label, '19');
    assert.equal(inputs[0].maxScore, 12);
    assert.equal(inputs[0].roundStep, 2);

    // 切题后任务标识变化
    fx.setQuestion('20');
    assert.notEqual(fx.adapter.getGradingTaskIdentifier(), task1);
    assert.equal(fx.adapter.isRegradeMode(), false);
});

test('chenji: 单份完整流程（切回点击打分/关自动提交/关批量给分 -> 取图 -> 填分 -> 核对提交并等回执 -> 换卷）', async () => {
    const fx = createFixture({ activeTab: '键盘打分', quickSubmit: 'auto', batchOn: true });

    assert.equal(fx.adapter.getGradingStartError(), '');
    assert.equal(await fx.adapter.prepareGrading(), true);
    assert.equal(fx.currentTab, '点击打分');
    assert.equal(fx.currentQuick, 'hand');
    assert.equal(fx.currentBatch, false);

    const taskId = fx.screen[0].taskId;
    const images = await prepareSingle(fx, 10);
    assert.equal(fx.screen[0].score, 10);

    const guard = submitGuard();
    assert.equal(await fx.adapter.submitGrade(guard), true);
    assert.equal(fx.requests.length, 1);
    assert.equal(fx.requests[0].payload.task_type, 1);
    assert.equal(fx.requests[0].payload.results.length, 1);
    assert.equal(fx.requests[0].payload.results[0].task_id, taskId);
    assert.equal(fx.requests[0].payload.results[0].result_details[0].commit_score, 10);
    assert.equal(guard.notDispatched, 0);
    assert.ok(guard.observations.some(item => item.stage === 'receipt'));
    assert.equal(guard.observations.at(-1).stage, 'advanced');
    assert.equal(fx.adapter.lastSubmissionOutcome, 'saved');
    assert.equal(fx.finished, 1);

    assert.equal(await fx.adapter.waitForNextPaper(images[0]), true);
    assert.equal(fx.adapter.isGradingTaskComplete(), false);
    // 请求层挂钩在提交结束后恢复
    assert.equal(fx.page.XMLHttpRequest.prototype.send, fx.originalSend);
});

test('chenji: 单份支持 0 分与满分 12 分', async () => {
    const fx0 = createFixture();
    await prepareSingle(fx0, 0);
    assert.equal(await fx0.adapter.submitGrade(submitGuard()), true);
    assert.equal(fx0.requests[0].payload.results[0].result_details[0].commit_score, 0);

    const fxFull = createFixture();
    await prepareSingle(fxFull, 12);
    assert.equal(await fxFull.adapter.submitGrade(submitGuard()), true);
    assert.equal(fxFull.requests[0].payload.results[0].result_details[0].commit_score, 12);
});

test('chenji: 单份安全守卫 — 步长无匹配按钮、已有人工得分、未更新得分均显式拦截', async () => {
    // 1. 分值不在当前步长按钮中
    const fxStep = createFixture();
    await fxStep.adapter.prepareGrading();
    await fxStep.adapter.gatherAnswerImages();
    assert.equal(await fxStep.adapter.fillScores([7]), false);
    assert.match(fxStep.adapter.lastFillError, /未找到分值按钮/);
    assert.equal(await fxStep.adapter.submitGrade(submitGuard()), false);
    assert.equal(fxStep.requests.length, 0);

    // 2. 已有人工得分拦截
    const fxScored = createFixture({ paperOptions: [{ score: 9 }] });
    assert.equal(await fxScored.adapter.prepareGrading(), false);
    assert.match(fxScored.adapter.lastFillError, /已有得分/);
    assert.equal(fxScored.screen[0].score, 9);

    // 3. 点击后既无 score_wrapper 更新也无按钮激活态则拒绝提交
    const fxNoop = createFixture();
    fxNoop.platform.giveScore = () => {};
    await fxNoop.adapter.prepareGrading();
    await fxNoop.adapter.gatherAnswerImages();
    assert.equal(await fxNoop.adapter.fillScores([12]), false);
    assert.match(fxNoop.adapter.lastFillError, /未检测到得分更新/);

    // 4. 分值按钮有激活态时，即使得分栏没有回显也放行
    const fxActive = createFixture({ activateButton: true });
    fxActive.platform.giveScore = () => {};
    await fxActive.adapter.prepareGrading();
    await fxActive.adapter.gatherAnswerImages();
    assert.equal(await fxActive.adapter.fillScores([12]), true);

    // 5. 平台「提交全部」不可用时不算已派发
    const fxDisabled = createFixture();
    await prepareSingle(fxDisabled, 8);
    fxDisabled.submitBtn.disabled = true;
    const guard = submitGuard();
    assert.equal(await fxDisabled.adapter.submitGrade(guard), false);
    assert.equal(guard.notDispatched, 1);
    assert.equal(fxDisabled.requests.length, 0);
});

test('chenji: 提交内容与确认结果不一致时拦截不发，并让平台结束提交', async () => {
    for (const mode of ['tamper', 'extra']) {
        const fx = createFixture();
        await prepareSingle(fx, 8);
        fx.platform.commitMode = mode;
        const guard = submitGuard();
        assert.equal(await fx.adapter.submitGrade(guard), false);
        assert.equal(fx.requests.length, 0, '不一致的提交不得发出');
        assert.equal(guard.notDispatched, 1);
        assert.equal(fx.platform.transportErrors, 1, '平台提交应以网络错误结束');
        assert.equal(fx.adapter.lastSubmissionOutcome, 'blocked');
        assert.match(fx.adapter.lastSubmitError, /暂未发出/);
        assert.ok(guard.observations.some(item => item.stage === 'commit-blocked'));
        assert.equal(fx.finished, 0);
        assert.equal(fx.page.XMLHttpRequest.prototype.send, fx.originalSend);
        // 请求层恢复后，正常的提交不受影响
        fx.platform.commitMode = 'ok';
        await prepareSingle(fx, 8);
        assert.equal(await fx.adapter.submitGrade(submitGuard()), true);
        assert.equal(fx.finished, 1);
    }
});

test('chenji: 平台未发出提交时如实返回未派发', async () => {
    const fx = createFixture();
    await prepareSingle(fx, 6);
    fx.platform.commitMode = 'silent';
    const guard = submitGuard();
    assert.equal(await fx.adapter.submitGrade(guard), false);
    assert.equal(guard.notDispatched, 1);
    assert.equal(fx.adapter.lastSubmissionOutcome, 'blocked');
    assert.equal(fx.finished, 0);
    assert.equal(await fx.adapter.waitForNextPaper(fx.screen[0].img), false);
});

test('chenji: 平台回执失败或断网时结果待核对，不算未派发', async () => {
    for (const mode of ['server-error', 'network-error']) {
        const fx = createFixture();
        await prepareSingle(fx, 4);
        fx.platform.commitMode = mode;
        const guard = submitGuard();
        assert.equal(await fx.adapter.submitGrade(guard), false);
        assert.equal(fx.requests.length, 1);
        assert.equal(guard.notDispatched, 0, '已发出的提交不能当作未派发重试');
        assert.equal(fx.adapter.lastSubmissionOutcome, 'unknown');
        assert.match(fx.adapter.lastSubmitError, /尚未确认保存成功/);
    }
});

test('chenji: 平台提示阅卷完成时提交后结束', async () => {
    const fx = createFixture();
    const images = await prepareSingle(fx, 12);
    fx.platform.commitMode = 'complete';
    assert.equal(await fx.adapter.submitGrade(submitGuard()), true);
    assert.equal(fx.adapter.isGradingTaskComplete(), true);
    assert.equal(await fx.adapter.waitForNextPaper(images[0]), true);
});

test('chenji: 同屏多份 — 识别批量模式、读取答卷与版本、准备打分栏', async () => {
    const fx = createFixture({ perScreen: 2, activeTab: '分步打分', quickSubmit: 'auto', batchOn: true });
    const adapter = fx.adapter;
    assert.equal(adapter.isMultiPaperMode(), true);
    assert.equal(adapter.getGradingStartError(), '', '同屏多份交由批量入口检查');
    assert.equal(adapter.getPaperIdentity(), null);
    assert.deepEqual(plain(await adapter.gatherAnswerImages()), []);

    let snapshot = adapter.readMultiPaperSnapshot();
    assert.ok(snapshot);
    assert.equal(snapshot.taskKey, adapter.getTaskIdentifier());
    assert.equal(snapshot.question, '19');
    assert.equal(snapshot.maxScore, 12);
    assert.equal(snapshot.step, 2);
    assert.equal(snapshot.submitTogether, true);
    assert.equal(snapshot.papers.length, 2);
    assert.deepEqual(plain(snapshot.papers.map(paper => paper.key)), fx.screen.map(paper => paper.recordId));
    assert.deepEqual(plain(snapshot.papers.map(paper => paper.imageUrls)), fx.screen.map(paper => [paper.img]));
    // 答卷卡片随快照提供给核心，用于标记当前批阅的答卷
    snapshot.papers.forEach((paper, index) => assert.equal(paper.element, fx.cards[index]));
    assert.equal(snapshot.submissionReady, false);
    assert.match(snapshot.startError, /点击打分/);

    assert.equal(await adapter.prepareGrading(), false, '同屏多份不走单份流程');
    assert.equal(await adapter.prepareMultiPaper(), '');
    assert.equal(fx.currentTab, '点击打分');
    assert.equal(fx.currentQuick, 'hand');
    assert.equal(fx.currentBatch, false);
    snapshot = adapter.readMultiPaperSnapshot();
    assert.equal(snapshot.submissionReady, true);
    assert.equal(snapshot.startError, '');

    // 填分、焦点变化不改变答卷版本
    fx.platform.giveScore(6);
    fx.platform.focus(fx.screen[1]);
    const again = adapter.readMultiPaperSnapshot();
    assert.deepEqual(again.papers, snapshot.papers);
    assert.equal(adapter.isGradingTaskComplete(), false);

    // 「一屏批改 1 份」且只有一张卡片时是单份模式
    const single = createFixture();
    assert.equal(single.adapter.isMultiPaperMode(), false);
    assert.match(await single.adapter.prepareMultiPaper(), /一屏批改/);
});

test('chenji: 同屏多份取图沿用核心选项且不自动刷新页面，答卷切换后不再取图', async () => {
    const fx = createFixture({ perScreen: 2 });
    const calls = [];
    fx.page.fetchImageAsBase64 = async (url, signal, options) => { calls.push({ url, signal, options }); return `b64:${url}`; };
    const snapshot = fx.adapter.readMultiPaperSnapshot();
    const url = snapshot.papers[1].imageUrls[0];
    const signal = new AbortController().signal;

    assert.equal(await fx.adapter.fetchImageAsBase64(url, signal, { autoRefreshOn403: true, respectGlobalPause: false }), `b64:${url}`);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].signal, signal);
    assert.deepEqual(plain(calls[0].options), { autoRefreshOn403: false, respectGlobalPause: false });

    // 不属于当前屏答卷的图片、中止后的请求都不发出
    await assert.rejects(fx.adapter.fetchImageAsBase64('https://img.example/other.jpeg', signal), /答卷已变化/);
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(fx.adapter.fetchImageAsBase64(url, aborted.signal, {}), /答卷已变化/);
    assert.equal(calls.length, 1);

    // 单份评阅沿用全局取图设置
    const single = createFixture();
    single.page.fetchImageAsBase64 = async (image, _signal, options) => { calls.push({ url: image, options }); return `b64:${image}`; };
    await single.adapter.prepareGrading();
    const images = await single.adapter.gatherAnswerImages();
    await single.adapter.fetchImageAsBase64(images[0], new AbortController().signal, { autoRefreshOn403: false });
    assert.equal(calls[1].options, undefined);
});

test('chenji: 同屏多份 — 逐份填分、整屏核对后一次提交，保存后进入下一组', async () => {
    const fx = createFixture({ perScreen: 2 });
    assert.equal(await fx.adapter.prepareMultiPaper(), '');
    const { snapshot, group } = batchGroup(fx, [10, 6]);

    assert.equal(await fx.adapter.submitMultiPaperGroup(group), 'saved');
    assert.equal(group.dispatched, 1);
    assert.equal(fx.requests.length, 1, '整屏答卷合成一次提交');
    assert.equal(fx.requests[0].payload.task_type, 1);
    // 答卷标识为「学生 id_评分点 id_任务 id」
    const ids = snapshot.papers.map(paper => paper.key.split('_'));
    assert.deepEqual(fx.requests[0].payload.results.map(result => [result.task_id, result.student_id, result.result_details[0].commit_score]), [
        [ids[0][2], ids[0][0], 10],
        [ids[1][2], ids[1][0], 6],
    ]);
    assert.equal(fx.finished, 2);

    const next = fx.adapter.readMultiPaperSnapshot();
    assert.ok(next);
    assert.equal(next.taskKey, snapshot.taskKey);
    assert.equal(next.papers.length, 2);
    assert.ok(next.papers.every((paper, index) => paper.key !== snapshot.papers[index].key), '平台自动显示下一组');
    assert.notDeepEqual(next.papers.map(paper => paper.revision), snapshot.papers.map(paper => paper.revision));
    assert.equal(fx.adapter.isGradingTaskComplete(), false);
    assert.equal(fx.page.XMLHttpRequest.prototype.send, fx.originalSend);
});

test('chenji: 同屏多份 — 上次未发出的分数可以继续提交，改分后只重填变化的那份', async () => {
    const fx = createFixture({ perScreen: 2 });
    await fx.adapter.prepareMultiPaper();
    fx.platform.commitMode = 'silent';
    const first = batchGroup(fx, [10, 4]);
    assert.equal(await fx.adapter.submitMultiPaperGroup(first.group), 'blocked');
    assert.equal(first.group.dispatched, 0);
    assert.deepEqual(fx.screen.map(paper => paper.score), [10, 4]);
    assert.equal(await fx.adapter.prepareMultiPaper(), '', '脚本自己填入的分数可以继续提交');

    fx.platform.commitMode = 'ok';
    const clicked = fx.platform.lastClicked;
    const retry = batchGroup(fx, [10, 4]);
    assert.equal(await fx.adapter.submitMultiPaperGroup(retry.group), 'saved');
    assert.equal(fx.platform.lastClicked, clicked, '分数未变化时不再点分值按钮');
    assert.deepEqual(fx.requests[0].payload.results.map(result => result.result_details[0].commit_score), [10, 4]);

    const changedFx = createFixture({ perScreen: 2 });
    await changedFx.adapter.prepareMultiPaper();
    changedFx.platform.commitMode = 'silent';
    assert.equal(await changedFx.adapter.submitMultiPaperGroup(batchGroup(changedFx, [10, 4]).group), 'blocked');
    changedFx.platform.commitMode = 'ok';
    assert.equal(await changedFx.adapter.submitMultiPaperGroup(batchGroup(changedFx, [8, 4]).group), 'saved');
    assert.deepEqual(changedFx.requests[0].payload.results.map(result => result.result_details[0].commit_score), [8, 4]);
});

test('chenji: 同屏多份守卫 — 人工分数不覆盖、版本或分数不合法、中止时不提交', async () => {
    // 1. 已有人工分数的答卷不覆盖
    const fxManual = createFixture({ perScreen: 2, paperOptions: [{}, { score: 8 }] });
    assert.match(await fxManual.adapter.prepareMultiPaper(), /已打分的答卷/);
    const manual = batchGroup(fxManual, [10, 8]);
    assert.equal(await fxManual.adapter.submitMultiPaperGroup(manual.group), 'blocked');
    assert.equal(fxManual.requests.length, 0);
    assert.equal(fxManual.screen[0].score, null);
    assert.equal(fxManual.screen[1].score, 8);

    // 2. 版本不一致、份数不一致、分数不在步长上
    const fx = createFixture({ perScreen: 2 });
    await fx.adapter.prepareMultiPaper();
    const { snapshot, group, controller } = batchGroup(fx, [10, 6]);
    assert.equal(await fx.adapter.submitMultiPaperGroup({ ...group, papers: [{ ...group.papers[0], revision: 'stale' }, group.papers[1]] }), 'blocked');
    assert.equal(await fx.adapter.submitMultiPaperGroup({ ...group, papers: [group.papers[0]] }), 'blocked');
    assert.equal(await fx.adapter.submitMultiPaperGroup(batchGroup(fx, [7, 6]).group), 'blocked');
    assert.equal(await fx.adapter.submitMultiPaperGroup(batchGroup(fx, [12, 14]).group), 'blocked');
    assert.equal(fx.requests.length, 0);
    assert.equal(fx.screen.some(paper => paper.score !== null), false);

    // 3. 中止后不提交
    controller.abort();
    assert.equal(await fx.adapter.submitMultiPaperGroup(group), 'blocked');
    assert.equal(fx.requests.length, 0);
    assert.ok(snapshot);
});

test('chenji: 同屏多份 — 问题卷不参与填分与提交', async () => {
    const fx = createFixture({ perScreen: 2, paperOptions: [{}, { problem: true }] });
    assert.equal(await fx.adapter.prepareMultiPaper(), '');
    assert.equal(fx.adapter.readMultiPaperSnapshot().papers.length, 1);
    const { group } = batchGroup(fx, [10]);
    assert.equal(await fx.adapter.submitMultiPaperGroup(group), 'saved');
    assert.equal(fx.requests[0].payload.results.length, 1);
    assert.equal(fx.requests[0].payload.results[0].result_details[0].commit_score, 10);
});

test('chenji: 同屏多份 — 回执失败、断网或答卷未离开屏幕时结果待核对', async () => {
    for (const mode of ['server-error', 'network-error', 'remain']) {
        const fx = createFixture({ perScreen: 2 });
        await fx.adapter.prepareMultiPaper();
        fx.platform.commitMode = mode;
        const { group } = batchGroup(fx, [10, 6]);
        assert.equal(await fx.adapter.submitMultiPaperGroup(group), 'unknown');
        assert.equal(group.dispatched, 1);
        assert.equal(fx.requests.length, 1);
    }
});

test('chenji: 同屏多份 — 提交后平台提示阅卷完成', async () => {
    const fx = createFixture({ perScreen: 2 });
    await fx.adapter.prepareMultiPaper();
    fx.platform.commitMode = 'complete';
    const { group } = batchGroup(fx, [12, 0]);
    assert.equal(await fx.adapter.submitMultiPaperGroup(group), 'saved');
    assert.equal(fx.adapter.isGradingTaskComplete(), true);
    assert.equal(fx.adapter.readMultiPaperSnapshot(), null);
});

test('chenji: 拿不到答卷编号时按屏幕顺序核对提交内容', async () => {
    const fx = createFixture({ perScreen: 2, records: false });
    assert.equal(await fx.adapter.prepareMultiPaper(), '');
    const snapshot = fx.adapter.readMultiPaperSnapshot();
    assert.ok(snapshot.papers.every(paper => paper.key.startsWith('https://img-proc.chenji100.com/')));
    assert.notEqual(snapshot.papers[0].key, snapshot.papers[1].key);
    const { group } = batchGroup(fx, [8, 2]);
    assert.equal(await fx.adapter.submitMultiPaperGroup(group), 'saved');
    assert.deepEqual(fx.requests[0].payload.results.map(result => result.result_details[0].commit_score), [8, 2]);
});

test('chenji: 复评等非普通批改任务按回评处理', () => {
    const repeat = createFixture({ paperOptions: [{ taskType: 2 }] });
    assert.equal(repeat.adapter.isRegradeMode(), true);
    assert.equal(createFixture().adapter.isRegradeMode(), false);
});

test('chenji: 平台确认框打开时不读取答卷、不提交', async () => {
    const fx = createFixture();
    await prepareSingle(fx, 10);
    fx.modals.push({ getClientRects: () => [{}], textContent: '提示' });
    assert.equal(fx.adapter.getPaperIdentity(), null);
    assert.equal(await fx.adapter.submitGrade(submitGuard()), false);
    assert.equal(fx.requests.length, 0);
});
