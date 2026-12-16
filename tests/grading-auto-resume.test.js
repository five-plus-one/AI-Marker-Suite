const test = require('node:test');
const assert = require('node:assert/strict');
const { env, load } = require('./_audit-harness');

function flow(mode = 'unattended') {
    const e = env();
    load(e, 'src/core/main.js');
    const root = e.sb.getUIRoot;
    load(e, 'src/core/ui-button.js');
    e.sb.getUIRoot = root;
    e.sb.syncZhixueQuotaSetting = () => {};
    e.sb.updateBatchProgress = () => e.calls.progress++;
    load(e, 'src/core/ui-submit-dialog.js');
    e.state.gradingMode = e.cfg.gradingMode = mode;
    e.cfg.retryPolicy = { maxRetries: 0, unattendedRetries: 0 };
    const delays = new Map(), schedule = e.sb.setTimeout;
    e.sb.setTimeout = (callback, ms) => {
        const timer = schedule(callback);
        delays.set(timer, ms);
        return timer;
    };
    e.resume = async (ms = 5000) => {
        const timer = e.state.pendingResume?.timer;
        assert.equal(delays.get(timer), ms);
        const callback = e.timeouts.get(timer);
        e.timeouts.delete(timer);
        await callback();
    };
    return e;
}

test('普通、试改和无人模式每次异常默认五秒后继续，连续失败最多五次', async () => {
    for (const mode of ['normal', 'trial', 'unattended']) {
        const e = flow(mode);
        let calls = 0;
        e.sb.callAIGrading = async () => {
            calls++;
            throw Object.assign(new Error('filtered'), { code: 'AI_CONTENT_FILTER' });
        };
        await e.sb.startAutoGrading();
        for (let i = 1; i <= 5; i++) {
            assert.equal(calls, i);
            assert.equal(e.state.isPaused, true);
            await e.resume();
        }
        assert.equal(calls, 6);
        assert.ok(!e.state.pendingResume);
        assert.match(e.calls.toasts.at(-1), /敏感词/);
        assert.equal(e.calls.fill.length, 0);
    }
});

test('先重试当前步骤，再按方案等待恢复，成功后新一卷独立计数', async () => {
    for (const mode of ['normal', 'trial', 'unattended']) {
        const e = flow(mode);
        e.cfg.retryPolicy = { maxRetries: 1, unattendedRetries: 1, resumeLimit: 1, resumeSeconds: 7 };
        let attempts = 0;
        e.adapter.prepareGrading = () => ++attempts === 3;
        e.sb.showAutoSubmitDialog = () => {};
        await e.sb.startAutoGrading();
        assert.equal(attempts, 2);
        await e.resume(7000);
        assert.equal(e.calls.fill.length, 1);
        e.setPaper('B');
        await e.sb.startAutoGrading();
        await e.resume(7000);
        assert.equal(attempts, 7);
        assert.ok(!e.state.pendingResume);
        assert.equal(e.state.isPaused, true);
    }
});

test('等待期间取消、切题、切卷、修改设置和达到份数后均不再评分', async () => {
    for (const action of ['cancel', 'stop', 'paper', 'task', 'settings', 'target', 'leave']) {
        const e = flow();
        let calls = 0;
        e.sb.callAIGrading = async () => { calls++; throw new Error('暂时不可用'); };
        await e.sb.startAutoGrading();
        const callback = e.timeouts.get(e.state.pendingResume.timer);
        if (action === 'cancel') e.sb.toggleAutoGrading();
        if (action === 'stop') e.sb.stopAutoGrading();
        if (action === 'paper') e.setPaper('B');
        if (action === 'task') e.sb.PresetManager.getTaskIdentifier = () => 'new';
        if (action === 'settings') e.sb.notifyGradingSettingsSaved();
        if (action === 'target') e.state.batchProgress.reached = true;
        if (action === 'leave') e.sb.handleLeaveMarkingPage();
        await callback();
        assert.equal(calls, 1, action);
        assert.ok(!e.state.pendingResume, action);
    }
});

test('自动继续关闭、主动暂停、超时重试关闭及账户余额不足时保持暂停', async () => {
    for (const reason of ['disabled', 'pause', 'AI_TIMEOUT', 'BILLING_LIMIT']) {
        const e = flow();
        if (reason === 'disabled') e.cfg.retryPolicy.autoResume = false;
        if (reason === 'AI_TIMEOUT') e.cfg.retryPolicy.retryOnTimeout = false;
        e.sb.callAIGrading = async () => {
            if (reason === 'pause') e.sb.toggleAutoGrading();
            throw Object.assign(new Error(reason), { code: reason });
        };
        await e.sb.startAutoGrading();
        assert.equal(e.state.isPaused, true);
        assert.ok(!e.state.pendingResume);
    }
});

test('提交后仅恢复换卷检查，原卷不会重评、重复提交或重复计数', async () => {
    for (const sent of [true, false]) {
        const e = flow();
        e.adapter.submitGrade = async () => { e.calls.submit.push('A'); return sent; };
        e.adapter.waitForNextPaper = async () => false;
        const dialog = e.sb.showAutoSubmitDialog(8, '', null);
        await dialog.confirmSubmit();
        await e.resume();
        assert.equal(e.calls.fill.length, 0);
        e.setPaper('B');
        e.sb.showAutoSubmitDialog = () => {};
        await e.resume();
        assert.equal(e.calls.fill[0]?.paper, 'B');
        assert.equal(e.calls.submit.length, 1);
        assert.equal(e.calls.progress, Number(sent));
        assert.equal(e.calls.history.length, Number(sent));
    }
});
