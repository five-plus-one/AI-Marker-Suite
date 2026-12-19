const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStub, loadOne } = require('./_adapter-matrix');

const HOST = 'www.jsedutech.com';
const PATH = '/oms/readPaper';
const SEARCH = '?examId=9152161984930210625&courseId=9&paperDetailId=6035679258584880509&arbitrationFlag=N&structureName=18%EF%BC%882%EF%BC%89%EF%BC%88%E5%8F%8C%E8%AF%84%EF%BC%89';
const IMG = (id, t = 1797599000000) =>
    `https://ynhhjy.oss-accelerate.aliyuncs.com/ems/ac/acr/tailor/2026/12/18/9152161984930210625/9/abc123def456/${id}/6035679258584880509.jpg?t=${t}`;

function createFixture({ host = HOST, activeTab = '加减', autoSubmitChecked = false, subRows = null } = {}) {
    const page = makeStub({ host, path: PATH, search: SEARCH });
    const visible = { getClientRects: () => [{}] };
    const hidden = { getClientRects: () => [] };

    let currentTab = activeTab;
    let submitted = 0;
    const modals = [];
    const completionNodes = [];

    const image = {
        ...visible,
        complete: true,
        naturalWidth: 1528,
        naturalHeight: 353,
        src: IMG('student001'),
        getAttribute(name) { return name === 'src' ? this.src : null; },
    };

    const headerItem = { ...visible, textContent: '题块: 18（2）（双评） / 分值6分' };
    const progressLine = { ...visible, textContent: '0/2450' };

    const totalEl = { ...visible, textContent: ' 分' };

    const rowDefs = subRows || [{ label: '18（2）（双评）', max: 6 }];
    let syncTotal = true;
    const rows = rowDefs.map(def => {
        const input = {
            __proto__: page.HTMLInputElement.prototype,
            ...visible,
            disabled: false,
            readOnly: false,
            focus() {},
            getAttribute(name) {
                if (name === 'max') return String(def.max);
                if (name === 'placeholder') return '输入分数';
                return null;
            },
            dispatchEvent(event) {
                if (event.type === 'input' && syncTotal) {
                    const vals = rows.map(r => r.input.value.trim()).filter(Boolean).map(Number);
                    if (!vals.length || vals.some(v => !Number.isFinite(v))) {
                        totalEl.textContent = ' 分';
                    } else {
                        const sum = Math.round(vals.reduce((a, b) => a + b, 0) * 10000) / 10000;
                        totalEl.textContent = `${sum} 分`;
                    }
                }
            },
        };
        input.value = '';
        const rowEl = {
            ...visible,
            querySelector(sel) {
                if (sel === 'input.ant-input[placeholder="输入分数"]') return input;
                if (sel === '[class*="tdNo___"]') return { textContent: def.label };
                if (sel === '[class*="tdFull___"]') return { textContent: String(def.max) };
                return null;
            },
        };
        return { def, input, rowEl };
    });

    const autoSubmit = {
        checked: autoSubmitChecked,
        click() { this.checked = !this.checked; },
    };
    const autoLabel = {
        textContent: '自动提交',
        querySelector(sel) { return sel === 'input[type="checkbox"]' ? autoSubmit : null; },
    };
    const submitBtn = {
        ...visible,
        disabled: false,
        textContent: '提交',
        classList: { contains: () => false },
        getAttribute: () => null,
        click() {
            submitted++;
            for (const r of rows) r.input.value = '';
            totalEl.textContent = ' 分';
            image.src = IMG(`student00${submitted + 1}`, 1797599000000 + submitted * 1000);
            progressLine.textContent = `${submitted}/2450`;
        },
    };

    const keyboardPanel = {
        getClientRects() { return currentTab === '键盘' ? [{}] : []; },
        querySelector(sel) {
            if (sel === '[class*="tdTotalValue___"]') return totalEl;
            if (sel === 'input.ant-input[placeholder="输入分数"]') return rows[0]?.input || null;
            return null;
        },
        querySelectorAll(sel) {
            if (sel === '[class*="tr___"]') return rows.map(r => r.rowEl);
            if (sel === 'label.ant-checkbox-wrapper') return [autoLabel];
            if (sel === 'button[type="submit"]') return [submitBtn];
            return [];
        },
    };

    const makeTab = (label, id, panelId) => ({
        ...visible,
        id,
        textContent: label,
        getAttribute(name) {
            if (name === 'aria-selected') return currentTab === label ? 'true' : 'false';
            if (name === 'aria-controls') return panelId;
            return null;
        },
        click() { currentTab = label; },
    });
    const tabs = [
        makeTab('加减', 'rc-tabs-0-tab-1', 'rc-tabs-0-panel-1'),
        makeTab('鼠标', 'rc-tabs-0-tab-2', 'rc-tabs-0-panel-2'),
        makeTab('键盘', 'rc-tabs-0-tab-3', 'rc-tabs-0-panel-3'),
        makeTab('标记', 'rc-tabs-0-tab-4', 'rc-tabs-0-panel-4'),
    ];

    page.document.getElementById = id => (id === 'rc-tabs-0-panel-3' ? keyboardPanel : null);
    page.document.querySelectorAll = sel => {
        if (sel === '[class*="header___"] [class*="item___"]') return [headerItem];
        if (sel === '[class*="processShowInner___"] [class*="line___"]') return [progressLine];
        if (sel === '.ant-modal-wrap, .ant-modal, .ant-drawer-open') return modals;
        if (sel.includes('.ant-modal-body')) return completionNodes;
        if (sel.includes('[role="tab"]')) return tabs;
        if (sel === '.ant-tabs-tabpane-active') return currentTab === '键盘' ? [keyboardPanel] : [hidden];
        if (sel.includes('img[alt="bg"]')) return [image];
        return [];
    };

    page.Event = class { constructor(type) { this.type = type; } };
    page.fetchImageAsBase64 = async () => 'ZmFrZUJhc2U2NA==';
    page.nativeQuestionContext = (units, taskId) => units.length ? { question: units[0].label, units, taskId } : null;

    // Fast timers for tests
    page.setTimeout = fn => { setImmediate(fn); return 0; };
    page.clearTimeout = () => {};
    page.setInterval = fn => setInterval(fn, 5);
    page.clearInterval = id => clearInterval(id);

    const { winner: adapter, errors } = loadOne(page, 'jsedutech');
    assert.deepEqual(errors, []);
    assert.ok(adapter, 'JsedutechAdapter should register on www.jsedutech.com');

    return {
        page, adapter, image, rows, totalEl, autoSubmit, submitBtn, modals, completionNodes,
        getCurrentTab: () => currentTab,
        getSubmitted: () => submitted,
        setSyncTotal: v => { syncTotal = v; },
    };
}

test('jsedutech: 任务标识、题块兜底读取与页面检测（默认加减标签页）', async () => {
    const f = createFixture({ activeTab: '加减' });
    assert.equal(f.adapter.isMarkingPage(), true);
    assert.equal(f.adapter.getTaskIdentifier(), 'jsedutech_["9152161984930210625","9","6035679258584880509","N"]');
    assert.equal(f.adapter.getGradingTaskIdentifier(), f.adapter.getTaskIdentifier());

    const inputs = f.adapter.getScoreInputs();
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].label, '18（2）（双评）');
    assert.equal(inputs[0].maxScore, 6);

    const detected = await f.adapter.detectMarkingPage();
    assert.equal(detected, true);
});

test('jsedutech: prepareGrading 自动切到键盘页并关闭自动提交，完成完整批改与换卷', async () => {
    const f = createFixture({ activeTab: '加减', autoSubmitChecked: true });
    const prepared = await f.adapter.prepareGrading();
    assert.equal(prepared, true);
    assert.equal(f.getCurrentTab(), '键盘');
    assert.equal(f.autoSubmit.checked, false);

    const urls = await f.adapter.gatherAnswerImages();
    assert.equal(urls.length, 1);
    assert.ok(urls[0].includes('student001'));

    const b64 = await f.adapter.fetchImageAsBase64(urls[0]);
    assert.equal(b64, 'ZmFrZUJhc2U2NA==');

    const filled = await f.adapter.fillScores([3.5]);
    assert.equal(filled, true);
    assert.equal(f.rows[0].input.value, '3.5');
    assert.equal(f.totalEl.textContent, '3.5 分');

    const submitted = f.adapter.submitGrade();
    assert.equal(submitted, true);
    assert.equal(f.getSubmitted(), 1);

    const nextReady = await f.adapter.waitForNextPaper(urls[0]);
    assert.equal(nextReady, true);
    assert.equal(f.adapter.isGradingTaskComplete(), false);
});

test('jsedutech: 支持多小题键盘行填分与合计校验', async () => {
    const f = createFixture({
        activeTab: '键盘',
        subRows: [
            { label: '18(1)', max: 4 },
            { label: '18(2)', max: 6 },
        ],
    });
    const inputs = f.adapter.getScoreInputs();
    assert.equal(inputs.length, 2);
    assert.equal(inputs[0].maxScore, 4);
    assert.equal(inputs[1].maxScore, 6);

    assert.equal(await f.adapter.prepareGrading(), true);
    const urls = await f.adapter.gatherAnswerImages();
    assert.equal(await f.adapter.fillScores([2.5, 4]), true);
    assert.equal(f.totalEl.textContent, '6.5 分');
    assert.equal(f.adapter.submitGrade(), true);
    assert.equal(await f.adapter.waitForNextPaper(urls[0]), true);
});

test('jsedutech: 拒绝超分、拒绝覆盖手动分数、合计不更新时拒绝提交', async () => {
    const f = createFixture({ activeTab: '键盘' });
    await f.adapter.gatherAnswerImages();

    // 超分拒绝
    assert.equal(await f.adapter.fillScores([7]), false);
    assert.equal(f.adapter.submitGrade(), false);

    // 教师手动输入不覆盖
    f.rows[0].input.value = '4';
    assert.equal(await f.adapter.prepareGrading(), false);
    assert.equal(await f.adapter.fillScores([3]), false);

    // 清空后，如果 React 合计未同步则拒绝
    f.rows[0].input.value = '';
    f.setSyncTotal(false);
    assert.equal(await f.adapter.fillScores([3]), false);
    assert.equal(f.adapter.submitGrade(), false);
});

test('jsedutech: 弹窗打开时阻断批改，完成弹窗触发任务完成', async () => {
    const f = createFixture({ activeTab: '键盘' });
    f.modals.push({ getClientRects: () => [{}] });
    assert.equal(await f.adapter.prepareGrading(), false);
    assert.deepEqual(Array.from(await f.adapter.gatherAnswerImages()), []);

    // 关闭弹窗后正常批改，提交后出现完成提示
    f.modals.length = 0;
    assert.equal(await f.adapter.prepareGrading(), true);
    const urls = await f.adapter.gatherAnswerImages();
    assert.equal(await f.adapter.fillScores([6]), true);
    f.submitBtn.click = () => {
        f.completionNodes.push({ getClientRects: () => [{}], textContent: '当前题块已完成，暂无待阅答卷' });
    };
    assert.equal(f.adapter.submitGrade(), true);
    assert.equal(await f.adapter.waitForNextPaper(urls[0]), true);
    assert.equal(f.adapter.isGradingTaskComplete(), true);
});

test('jsedutech: 兼容 www.hheduc.com 域名完成完整批改与换卷', async () => {
    const f = createFixture({ host: 'www.hheduc.com', activeTab: '加减', autoSubmitChecked: true });
    assert.equal(f.adapter.shouldInitialize(), true);
    assert.equal(f.adapter.isMarkingPage(), true);
    assert.equal(await f.adapter.detectMarkingPage(), true);
    assert.equal(await f.adapter.prepareGrading(), true);
    assert.equal(f.getCurrentTab(), '键盘');
    assert.equal(f.autoSubmit.checked, false);

    const urls = await f.adapter.gatherAnswerImages();
    assert.equal(urls.length, 1);
    assert.equal(await f.adapter.fillScores([5]), true);
    assert.equal(f.totalEl.textContent, '5 分');
    assert.equal(f.adapter.submitGrade(), true);
    assert.equal(f.getSubmitted(), 1);
    assert.equal(await f.adapter.waitForNextPaper(urls[0]), true);
});
