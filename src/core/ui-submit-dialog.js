// ========== 填充分数及弹窗 ==========
async function fillScore(score, comment, subScores, runContext = window.aiGradingState.activeRun, extraInfo = {}) {
    try { await verifyGradingContext(runContext); requireGradingContextTarget(runContext); }
    catch (error) { if (isGradingContextCurrent(runContext)) { stopAutoGrading(); showToast(error.message); } return; }
    const adapter = window.__AI_MARKER_ADAPTER__;
    // 数据安全闸门（#296）：小题缺分不得进入填分/提交链（空分进平台=事故），显式失败待人工
    if (Array.isArray(subScores) && subScores.some(sq => sq && (sq.score === null || sq.score === undefined))) {
        console.error('❌ [填分] 小题分存在空值，拒绝自动填分（#296 null 闸门）');
        safeAlert('⚠️ AI 小题分不完整（存在空值），已拒绝自动填分。\n请人工核对后手动给分，或点「分数有误」重评。');
        showAutoSubmitDialog(score, comment, subScores, { ...extraInfo, runContext, fillFailed: true });
        return;
    }
    // 数值闸（N5 坑审计收口）：纠正流是唯一 NaN 入口——#296 null 闸只挡空值，
    // NaN/∞/负数/非数值同样不得进入填分/提交链（24 家全或无适配器无数值闸，core 统一收口）
    if (!validateScoresForFill([score].concat((subScores || []).map(sq => sq && sq.score)), '纠正流/手动填分')) {
        safeAlert('⚠️ 分数含非法数值（NaN/∞/负数），已拒绝自动填分。\n请人工核对后手动给分。');
        showAutoSubmitDialog(score, comment, subScores, { ...extraInfo, runContext, fillFailed: true });
        return;
    }
    let filled = false;
    if (adapter) {
        if (adapter.fillScores && subScores && subScores.length > 0) {
            filled = await adapter.fillScores(subScores.map(sq => sq.score));
        } else if (adapter.fillScores) {
            filled = await adapter.fillScores([score]);
        } else if (adapter.fillScore) {
            filled = adapter.fillScore({ total: score, subScores });
        }
    }
    if (!filled) {
        // 拒绝原因透出（#297）：适配器具体拒绝原因见上方控制台日志
        console.warn('未找到分数输入框或填分被拒绝（详见上方适配器日志），将直接弹出确认窗口');
        safeAlert(`⚠️ ${adapter?.lastFillError || '自动填分未完成，请核对页面分数输入框'}。\nAI打分结果：\n分数：${score}\n请核对后继续。`);
        showAutoSubmitDialog(score, comment, subScores, { ...extraInfo, runContext, fillFailed: true });
        return;
    }
    showAutoSubmitDialog(score, comment, subScores, { ...extraInfo, runContext });
    runContext.inputSnapshot = snapshotScoreInputs(adapter);
    return true;
}

// 等待下一份试卷（带自动重试）
// 平台加载下一份常有瞬态失败（Promise 报错后稍后才加载出来），超时不直接暂停，自动重试几轮
async function waitForNextPaperWithRetry(adapter, oldImgUrl, maxRounds = 3, runContext) {
    const diagnostic = typeof DiagnosticLog === 'undefined' ? undefined : DiagnosticLog;
    for (let round = 1; round <= maxRounds; round++) {
        // 用户已停止/暂停则立即退出，避免长时间等待后误重启批改
        if (!window.aiGradingState.isRunning || window.aiGradingState.isPaused) return true;
        if (runContext && !isGradingContextCurrent(runContext)) return true;
        if (stopIfGradingTaskChanged(runContext)) return false;
        const startedAt = Date.now();
        diagnostic?.grading('next-paper-wait-started', runContext, { round, maxRounds });
        let hasNext = false;
        let waitError, observation;
        try {
            hasNext = await adapter.waitForNextPaper(oldImgUrl, runContext ? {
                paperId: runContext.paperId, taskId: runContext.taskId, signal: runContext.controller.signal,
                ...(runContext.paperWaitKeys !== undefined ? { paperWaitKeys: runContext.paperWaitKeys } : {}),
                ...(adapter.id === 'zhixue' ? {
                    onDialog: diagnostic && (snapshot => diagnostic.grading('platform-dialog', runContext, { round, ...snapshot }, { persist: true })),
                    onWaitObserved: summary => { observation = summary; },
                } : {}),
                ...(runContext.continueZhixueQuota ? {
                    continueQuota: runContext.continueZhixueQuota,
                    onQuotaContinued: () => {
                        diagnostic?.grading('zhixue-quota-continue-requested', runContext, { round }, { persist: true });
                        showToast('正在继续领取本题答卷');
                    },
                } : {}),
            } : undefined);
        } catch (e) {
            waitError = e;
            console.warn('⚠️ 等待下一份试卷异常，将重试:', e);
        }
        if (stopIfGradingTaskChanged(runContext)) return false;
        if (hasNext && runContext?.paperId) {
            const nextPaper = readGradingPaperIdentity(adapter);
            hasNext = !!nextPaper && nextPaper !== runContext.paperId;
            if (!hasNext) console.warn('[答卷校验] 尚未确认下一份答卷标识，继续等待');
        }
        diagnostic?.grading('next-paper-wait-finished', runContext, {
            round, elapsedMs: Date.now() - startedAt, hasNext, cancelled: !!runContext?.controller.signal.aborted, ...observation,
        }, { error: waitError });
        if (hasNext) return true;
        if (adapter.isGradingTaskComplete?.() || adapter.getPaperWaitProblem?.()) return false;
        if (runContext && !isGradingContextCurrent(runContext)) return true;
        // 长等待期间状态可能已变，再次检查
        if (!window.aiGradingState.isRunning || window.aiGradingState.isPaused) return true;
        if (observation?.reason === 'zhixue-quota-prompt') return observation.reason;
        if (round < maxRounds) {
            console.warn(`⚠️ 第${round}次等待下一份试卷超时，自动重试中（${round}/${maxRounds - 1}）...`);
            showToast(`⚠️ 平台加载下一份试卷缓慢，自动重试中（${round}/${maxRounds - 1}）…`);
            if (runContext) {
                try { await abortableGradingDelay(2000, runContext.controller.signal); }
                catch (error) { if (!isGradingContextCurrent(runContext)) return false; throw error; }
            } else await new Promise(r => setTimeout(r, 2000));
        }
    }
    return false;
}

async function findPaperAfterUnconfirmedSubmission(context, ordinaryChecks = 0) {
    const budget = createUnattendedRetryBudget(context, 'submission-receipt', requireCurrentGradingContext);
    if (!context.paperId) return false;
    let observedPaper = null;
    do {
        if (!isGradingContextCurrent(context) || stopIfGradingTaskChanged(context)
            || PresetManager.data.active !== context.presetName) return false;
        try {
            requireGradingQuestionContext(context);
            const paper = readGradingPaperIdentity(context.adapter);
            if (paper && paper !== context.paperId && paper === observedPaper) return true;
            observedPaper = paper;
        } catch (error) {
            if (error.code !== 'GRADING_STEP_RETRY') throw error;
            observedPaper = null;
        }
        if (ordinaryChecks > 0) {
            ordinaryChecks--;
            await abortableGradingDelay(3000, context.controller.signal);
        } else if (!await budget.retry(3000, 'unconfirmed')) {
            break;
        }
    } while (true);
    return false;
}

// 批改节奏：按「每 N 份」计数，到点则随机休息（均在「下一份已出现」之后调用）
async function pacingRestIfNeeded(paperCount = 1, keepWaiting) {
    const hpCfg = (typeof PresetManager !== 'undefined' && PresetManager.getCurrentConfig)
        ? PresetManager.getCurrentConfig().humanPacing : null;
    if (!hpCfg || !hpCfg.enabled || !hpCfg.rest || !hpCfg.rest.enabled) return;

    const hpState = window.aiGradingState.humanPacing = window.aiGradingState.humanPacing || {};
    hpState.paperCount = (hpState.paperCount || 0) + paperCount;
    const every = Math.max(1, Math.floor(hpCfg.rest.everyCount) || 20);
    if (hpState.paperCount < every) return;

    hpState.paperCount %= every;
    const rMin = Math.max(1, Math.floor(hpCfg.rest.restMin) || 30);
    const rMax = Math.max(rMin, Math.floor(hpCfg.rest.restMax) || 180);
    const restSec = rMin + Math.floor(Math.random() * (rMax - rMin + 1));
    console.log(`☕ [批改节奏] 拟人休息 ${restSec}s`);
    await showPacingRestBanner(restSec, keepWaiting);
}

// 拟人休息横幅（批改节奏 · 实验性）：固定顶栏显示剩余时间，可点「立即继续」跳过
// 停止/暂停批改时自动收起。休息放在下一份已出现之后，平台会把休息时间计入下一份用时
function showPacingRestBanner(seconds, keepWaiting = () =>
    window.aiGradingState.isRunning && !window.aiGradingState.isPaused) {
    return new Promise((resolve) => {
        const old = document.getElementById('human-pacing-rest-banner');
        if (old) old.remove();

        let remain = Math.max(0, Math.floor(seconds));
        const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
        const banner = document.createElement('div');
        banner.id = 'human-pacing-rest-banner';
        banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647 !important;' +
            'background:#fff8e6;border-bottom:2px solid #f0c36d;color:#7a5b1e;' +
            'padding:12px 20px;display:flex;align-items:center;justify-content:center;gap:16px;' +
            'font-size:14px;font-weight:600;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;' +
            'box-shadow:0 4px 16px rgba(122,91,30,0.18);';
        banner.innerHTML = `
            <span>☕ 拟人休息中</span>
            <span style="font-family:'SF Mono',monospace;font-size:16px;" id="hpr-remain">${fmt(remain)}</span>
            <span style="font-weight:400;font-size:12px;color:#9a7a3a;">后自动继续</span>
            <button id="hpr-continue" style="padding:6px 16px;border:1px solid #d4a94e;background:#fff3d6;
                color:#7a5b1e;border-radius:8px;cursor:pointer;font-size:13px;font-weight:600;">立即继续</button>
        `;
        getUIRoot().appendChild(banner);

        let timer = null;
        const finish = () => {
            if (timer) clearInterval(timer);
            timer = null;
            if (banner.parentNode) banner.remove();
            resolve();
        };
        banner.querySelector('#hpr-continue').addEventListener('click', () => {
            console.log('☕ [批改节奏] 用户跳过休息');
            finish();
        });
        timer = setInterval(() => {
            // 停止/暂停批改时收起横幅（调用方会检查状态决定是否继续）
            if (!keepWaiting()) {
                finish();
                return;
            }
            remain--;
            const el = banner.querySelector('#hpr-remain');
            if (el) el.textContent = fmt(Math.max(0, remain));
            if (remain <= 0) {
                console.log('☕ [批改节奏] 休息结束');
                finish();
            }
        }, 1000);
    });
}

function saveGradingPromptCorrection(correctionInfo) {
    if (correctionInfo.newAnswer || correctionInfo.newRubric) {
        const activeName = PresetManager.data.active;
        const cfg = PresetManager.data.list[activeName];
        if (cfg) {
            if (correctionInfo.newAnswer) cfg.answer = correctionInfo.newAnswer;
            if (correctionInfo.newRubric) cfg.rubric = correctionInfo.newRubric;
            PresetManager.save();
            showToast('提示词已更新');
            // 同步更新 Markdown 数据和预览
            if (typeof normalizeMarkdownField === 'function') {
                window.__aiMarkdownData = window.__aiMarkdownData || {};
                if (correctionInfo.newAnswer) {
                    window.__aiMarkdownData.answer = normalizeMarkdownField(cfg.answer);
                    if (typeof renderMarkdownPreview === 'function') renderMarkdownPreview('answer', window.__aiMarkdownData.answer);
                }
                if (correctionInfo.newRubric) {
                    window.__aiMarkdownData.rubric = normalizeMarkdownField(cfg.rubric);
                    if (typeof renderMarkdownPreview === 'function') renderMarkdownPreview('rubric', window.__aiMarkdownData.rubric);
                }
            }
        }
    }
}

function submitCountdownMarkup(countdownSeconds) {
    return `<div class="asd-countdown" id="countdown-display">
                <svg class="asd-countdown-ring" viewBox="0 0 36 36">
                    <circle cx="18" cy="18" r="16" fill="none" stroke="rgba(0,0,0,0.06)" stroke-width="2.5"/>
                    <circle id="countdown-ring-fill" cx="18" cy="18" r="16" fill="none" stroke="#1d1d1f" stroke-width="2.5"
                        stroke-dasharray="100.53" stroke-dashoffset="0" stroke-linecap="round"
                        transform="rotate(-90 18 18)" style="transition: stroke-dashoffset 0.9s linear;"/>
                </svg>
                <span class="asd-countdown-num" id="countdown-number">${countdownSeconds}</span>
            </div>`;
}

function bindSubmitDialogWindow(dialog, { onCancel, onMinimize, onRestore }) {
    // 最小化/恢复
    const minimizedBar = dialog.querySelector('#asd-minimized-bar');
    const overlay = dialog.querySelector('.asd-overlay');
    const grid = dialog.querySelector('.asd-grid');
    const footer = dialog.querySelector('.asd-footer');

    dialog.querySelector('#minimize-btn').addEventListener('click', () => {
        // 隐藏主对话框内容
        // 防御样式（#ai-ui-hardening-styles）对 width/maxWidth 以及 .asd-grid/.asd-footer 的 display
        // 都用了 !important，普通内联 display:none 会被碾压（表现为最小化后仍显示全尺寸内容），
        // 必须同样带 important 覆盖（#271）
        overlay.style.setProperty('display', 'none', 'important');
        dialog.querySelector('.asd-header').style.setProperty('display', 'none', 'important');
        if (grid) grid.style.setProperty('display', 'none', 'important');
        if (footer) footer.style.setProperty('display', 'none', 'important');
        dialog.style.setProperty('width', 'auto', 'important');
        dialog.style.setProperty('max-width', 'none', 'important');
        dialog.style.setProperty('overflow', 'visible', 'important');
        dialog.style.borderRadius = '16px';
        dialog.style.top = 'auto';
        dialog.style.left = '50%';
        dialog.style.transform = 'translateX(-50%)';
        dialog.style.bottom = '20px';
        dialog.style.animation = 'none';
        dialog.style.boxShadow = '0 8px 24px rgba(0,0,0,0.12)';
        // 显示最小化浮动条
        if (minimizedBar) {
            minimizedBar.style.display = 'flex';
            minimizedBar.querySelector('#restore-btn').focus({ preventScroll: true });
        }
        onMinimize?.();
    });

    if (minimizedBar) {
        minimizedBar.querySelector('#restore-btn').addEventListener('click', () => {
            // 恢复主对话框（removeProperty 清除最小化写入的 important 内联，回落防御/基础样式）
            overlay.style.removeProperty('display');
            dialog.querySelector('.asd-header').style.removeProperty('display');
            if (grid) grid.style.removeProperty('display');
            if (footer) footer.style.removeProperty('display');
            dialog.style.removeProperty('width');
            dialog.style.removeProperty('max-width');
            dialog.style.removeProperty('overflow');
            dialog.style.borderRadius = '';
            dialog.style.top = '';
            dialog.style.left = '';
            dialog.style.transform = '';
            dialog.style.bottom = '';
            dialog.style.animation = '';
            dialog.style.boxShadow = '';
            minimizedBar.style.display = 'none';
            dialog.querySelector('#minimize-btn').focus({ preventScroll: true });
            onRestore?.();
        });

        minimizedBar.querySelector('#minimized-cancel-btn').addEventListener('click', onCancel);
    }

    // 拖动功能
    const dragHandle = dialog.querySelector('#asd-drag-handle');
    if (dragHandle) {
        let isDragging = false;
        let dragOffsetX = 0;
        let dragOffsetY = 0;

        dragHandle.style.touchAction = 'none';
        dragHandle.addEventListener('pointerdown', (e) => {
            if (!e.isPrimary || e.button !== 0 || e.target.closest('button, input, select, textarea, a')) return;
            isDragging = true;
            const rect = dialog.getBoundingClientRect();
            dragOffsetX = e.clientX - rect.left;
            dragOffsetY = e.clientY - rect.top;
            // 移除居中定位，使用绝对定位
            dialog.style.transform = 'none';
            dialog.style.left = rect.left + 'px';
            dialog.style.top = rect.top + 'px';
            getUIRoot().style.userSelect = 'none';
        });

        const onDialogMouseMove = (e) => {
            if (!isDragging) return;
            let newLeft = e.clientX - dragOffsetX;
            let newTop = e.clientY - dragOffsetY;
            // 边界限制
            const maxLeft = window.innerWidth - dialog.offsetWidth;
            const maxTop = window.innerHeight - dialog.offsetHeight;
            newLeft = Math.max(0, Math.min(newLeft, maxLeft));
            newTop = Math.max(0, Math.min(newTop, maxTop));
            dialog.style.left = newLeft + 'px';
            dialog.style.top = newTop + 'px';
        };
        const onDialogMouseUp = () => { isDragging = false; getUIRoot().style.userSelect = ''; };
        document.addEventListener('pointermove', onDialogMouseMove);
        document.addEventListener('pointerup', onDialogMouseUp);
        document.addEventListener('pointercancel', onDialogMouseUp);
        dialog.cleanupListeners = () => {
            document.removeEventListener('pointermove', onDialogMouseMove);
            document.removeEventListener('pointerup', onDialogMouseUp);
            document.removeEventListener('pointercancel', onDialogMouseUp);
            getUIRoot().style.userSelect = '';
        };
    }

}

function mountNextGradingMode(dialog, mode, scope, getPending, setPending) {
    let current = Object.hasOwn(GRADING_MODE_LABELS, mode) ? mode : 'normal';
    const next = scope === 'batch' ? '下一屏' : '下一份';
    const thisItem = scope === 'batch' ? '本屏' : '本份';
    const control = document.createElement('div');
    control.className = 'asd-next-mode';
    const group = document.createElement('div');
    group.className = 'fp-embedded-segmented';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', '从' + next + '起切换模式');
    const hint = document.createElement('span');
    hint.className = 'asd-next-mode-hint';
    hint.setAttribute('role', 'status');
    for (const [value, label] of Object.entries(GRADING_MODE_LABELS)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.mode = value;
        button.textContent = label.replace(/模式$/, '');
        button.setAttribute('aria-label', label);
        button.addEventListener('click', () => {
            setPending(value === current ? null : value);
            update();
        });
        group.append(button);
    }
    function update() {
        const pending = getPending();
        for (const button of group.children) {
            const value = button.dataset.mode;
            const label = GRADING_MODE_LABELS[value];
            if (value === current) {
                button.setAttribute('aria-current', 'true');
                button.removeAttribute('aria-pressed');
                button.dataset.fpTooltip = pending ? '取消切换，' + next + '继续使用' + label : '当前使用' + label;
            } else {
                button.removeAttribute('aria-current');
                button.setAttribute('aria-pressed', String(value === pending));
                button.dataset.fpTooltip = '从' + next + '起切换为' + label + '（不中断' + thisItem + '）';
            }
        }
        hint.textContent = pending ? next + '切至' + GRADING_MODE_LABELS[pending].replace(/模式$/, '') : '';
    }
    control.append(group, hint);
    dialog.querySelector('.asd-window-controls').before(control);
    update();
    group.setGradingMode = value => { if (current !== value) { current = value; update(); } };
    return group;
}

function showAutoSubmitDialog(score, comment, subScores, extraInfo) {
    const batchView = extraInfo?.batchView;
    const runContext = batchView?.context || extraInfo?.runContext || window.aiGradingState.activeRun || createGradingContext(!window.aiGradingState.isRunning);
    if (!batchView && !isGradingContextCurrent(runContext)) return null;
    if (typeof GradingTelemetry !== 'undefined' && !batchView && !runContext.manual && !runContext.telemetryGraded) {
        runContext.telemetryGraded = true;
        const session = GradingTelemetry.single();
        session?.add({ graded: 1 });
        if ((runContext.gradingMode || window.aiGradingState.gradingMode) === 'trial') session?.status('idle');
    }
    if (!batchView && !runContext.imageUrls.length) runContext.imageUrls = (window.aiGradingState.currentImageUrls || []).slice();
    if (!batchView && !runContext.base64DataArray.length) runContext.base64DataArray = (window.aiGradingState.currentBase64DataArray || []).slice();
    // XSS 防御（#296）：AI 产出（学生答案/评语/评分依据/小题评语）均为不可信文本，
    // 模板插值进 innerHTML 前统一转义——入口一次性处理，覆盖全部下游插值点
    const escAi = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
    // 原始（未转义）评语/小题保留给纠错/重显链路，避免转义文本入库累积（#299）
    // #315 G4：入库/纠错/回评链一律用 raw——渲染边界（escHistDeep）已兜底，转义文本入库会逐轮累积
    const rawComment = comment;
    const rawSubScores = subScores;
    const rawStudentAnswer = batchView ? batchView.studentAnswer : window.aiGradingState.currentStudentAnswer;
    const rawExtraInfo = extraInfo;
    comment = escAi(comment);
    if (Array.isArray(subScores)) {
        subScores = subScores.map(s => (s && typeof s === 'object')
            ? Object.assign({}, s, { comment: escAi(s.comment), label: escAi(s.label) })
            : s);
    }
    if (extraInfo && typeof extraInfo === 'object') {
        const escVals = (obj) => {
            if (!obj || typeof obj !== 'object') return obj;
            const out = Object.assign({}, obj);
            for (const k of Object.keys(out)) { if (typeof out[k] === 'string') out[k] = escAi(out[k]); }
            return out;
        };
        extraInfo = Object.assign({}, extraInfo);
        if (extraInfo.scoringDetails) extraInfo.scoringDetails = escVals(extraInfo.scoringDetails);
        if (extraInfo.dualEval) {
            extraInfo.dualEval = Object.assign({}, extraInfo.dualEval, {
                detailA: escVals(extraInfo.dualEval.detailA),
                detailB: escVals(extraInfo.dualEval.detailB),
                // 仲裁分析（AI 文本）此前漏转义（#299 H1）
                arbAnalysis: escAi(extraInfo.dualEval.arbAnalysis),
            });
        }
        if (extraInfo.diligence) {
            extraInfo.diligence = Object.assign({}, extraInfo.diligence, { reason: escAi(extraInfo.diligence.reason) });
        }
    }
    const oldDialog = document.getElementById('auto-submit-dialog');
    if (oldDialog) destroySubmitDialog(oldDialog);

    const needsConfirmation = runContext.adapter?.requiresGradingConfirmation?.() === true;
    let mode = batchView?.mode || (needsConfirmation ? 'trial' : window.aiGradingState.gradingMode);
    const scoringDetails = extraInfo?.scoringDetails || null;
    const dualEval = extraInfo?.dualEval || null;
    const modelSource = identity => {
        const target = formatGradingModel(identity);
        return target ? `<div class="asd-model-source" style="overflow-wrap:anywhere;color:var(--fp-muted,#475569);font-size:12px;margin:4px 0 8px;">${escAi(target)}</div>` : '';
    };
    const rawScore = extraInfo?.rawScore || score;
    const diligence = extraInfo?.diligence || null;

    console.log(`🪟 [诊断] showAutoSubmitDialog 调用 — 分数: ${score}, 模式: ${mode}, 双评: ${!!dualEval}`);

    // 小题之和与最终得分一致性检查（不一致时给教师醒目提示）
    let subSum = null;
    if (subScores && subScores.length > 0 && subScores.every(sq => sq.score !== null && sq.score !== undefined)) {
        subSum = subScores.reduce((s, u) => s + (u.score || 0), 0);
    }
    const scoreMismatch = subSum !== null && Math.abs(subSum - score) > 0.01;

    if (!batchView) window.aiGradingState.countdownPaused = false;
    const studentAnswer = escAi(getGradingOutputText(rawStudentAnswer, runContext.configuration, '识别答案', '未能识别'));
    const imageUrls = runContext.imageUrls.slice();
    const isUnattended = mode === 'unattended';
    const isTrial = mode === 'trial';

    const canCountDown = !batchView && !runContext.manual && !extraInfo?.fillFailed;
    let pacing = PresetManager.getCurrentConfig()?.humanPacing || {};
    function sampleDelay(activeMode) {
        const unattended = activeMode === 'unattended';
        if (canCountDown && pacing?.enabled && activeMode !== 'trial') {
            const range = unattended ? pacing.unattendedDelay : pacing.normalDelay;
            const min = Math.max(0, Math.floor(range?.min ?? (unattended ? 0 : 5)));
            const max = Math.max(min, Math.floor(range?.max ?? (unattended ? 8 : 15)));
            return { seconds: min + Math.floor(Math.random() * (max - min + 1)), paced: true };
        }
        return { seconds: unattended ? 1 : 5, paced: false };
    }
    const initialDelay = sampleDelay(mode);
    const showCountdown = canCountDown && !isTrial;

    const headerLabel = batchView ? escAi(batchView.label) : isTrial ? '试改确认' : '批改完成';
    const modeTag = needsConfirmation ? '<small class="asd-current-mode">' + GRADING_MODE_LABELS.trial + '</small>' : '';
    const pacingTag = '<span class="asd-pacing" style="color:#0f7b6c;font-weight:normal;font-size:12px;margin-left:8px;"></span>';
    const isBlankCard = extraInfo?.isBlankCard || false;
    const blankRatios = extraInfo?.blankRatios || null;
    const blankTag = isBlankCard ? '<span style="color:#E67E22;font-weight:normal;font-size:12px;margin-left:8px;">[空白卡]</span>' : '';

    // 展示本轮发给模型的图片字节，避免再次读取可变 URL 后显示另一份图片。
    const previewImages = runContext.base64DataArray.length
        ? runContext.base64DataArray.map(data => `data:image/png;base64,${data}`) : imageUrls;
    const imagesHtml = previewImages.map(url => `<img src="${escAi(url)}" style="width: 100%; height: auto; display: block; border-bottom: 2px dashed rgba(0,0,0,0.06); margin-bottom: -2px;">`).join('');

    const correctionBtnHtml = `<button class="asd-cancel-btn" id="correction-btn" style="color:#D93025;border-color:rgba(217,48,37,0.2);" ${isUnattended ? 'hidden' : ''}>分数有误</button>`;
    const pauseBtnHtml = `<button class="asd-cancel-btn" id="pause-cancel-btn" ${isTrial ? 'hidden' : ''}>暂停</button>`;
    const confirmLabel = isTrial ? '确认提交' : '立即提交';
    const cancelBtnHtml = `<button class="asd-cancel-btn" id="cancel-submit-btn">取消</button>`;
    // 空白卡相关按钮：自动检测为空白时显示「这不是空白卡」，否则显示「标记为空白卡」
    let blankBtnHtml = '';
    {
        if (isBlankCard) {
            blankBtnHtml = `<button class="asd-cancel-btn" id="not-blank-btn" ${isUnattended ? 'hidden' : ''} style="color:#2166ad;border-color:rgba(33,102,173,0.2);">这不是空白卡</button>`;
        } else {
            blankBtnHtml = `<button class="asd-cancel-btn" id="mark-blank-btn" ${isUnattended ? 'hidden' : ''} style="color:#E67E22;border-color:rgba(230,126,34,0.2);">标记为空白卡</button>`;
        }
    }

    // 环形分数显示 — 根据分数计算百分比和颜色
    const maxScore = batchView?.maxScore || PresetManager.getMaxScore() || 100;  // UI 显示用，0 时回退 100 避免除零
    const pct = Number.isFinite(score) ? Math.min(score / maxScore, 1) : 0;
    const circumference = 2 * Math.PI * 44;
    const dashoffset = circumference * (1 - pct);
    const scoreColor = pct >= 0.6 ? '#1d1d1f' : '#D93025';

    const countdownHtml = showCountdown ? submitCountdownMarkup(initialDelay.seconds)
        : `<div class="asd-countdown" style="color:#7c3aed;font-size:12px;font-weight:500;">等待教师确认</div>`;

    const dialog = document.createElement('div');
    dialog.id = 'auto-submit-dialog';
    if (batchView) dialog.classList.add('asd-batch');
    dialog.innerHTML = `
        <style>
            #auto-submit-dialog {
                position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 2147483647 !important;
                background: rgba(255, 255, 255, 0.92);
                backdrop-filter: blur(32px) saturate(180%);
                -webkit-backdrop-filter: blur(32px) saturate(180%);
                border: 1px solid rgba(255, 255, 255, 0.6);
                border-radius: 24px;
                box-shadow: 0 40px 80px rgba(0,0,0,0.12), inset 0 1px 0 rgba(255,255,255,0.4);
                width: 880px; max-width: 94vw; max-height: 90vh; overflow: hidden;
                display: flex; flex-direction: column;
                font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif;
                animation: asd-enter 0.35s cubic-bezier(0.16, 1, 0.3, 1);
            }
            @keyframes asd-enter { from { transform: translate(-50%, -50%) scale(0.96); opacity: 0; } to { transform: translate(-50%, -50%) scale(1); opacity: 1; } }
            .asd-header { padding: 20px 32px; border-bottom: 1px solid rgba(0,0,0,0.06); font-size: 15px; font-weight: 600; color: #1d1d1f; display: flex; align-items: center; background: transparent; }
            .asd-grid { display: grid; grid-template-columns: 1.1fr 0.9fr; overflow: hidden; flex: 1; }
            .asd-images { border-right: 1px solid rgba(0,0,0,0.06); overflow-y: auto; background: rgba(0,0,0,0.01); padding: 28px; max-height: 520px; }
            .asd-images img { border-radius: 10px; box-shadow: 0 4px 16px rgba(0,0,0,0.06); }
            .asd-result { padding: 28px 32px; overflow-y: auto; display: flex; flex-direction: column; gap: 20px; max-height: 520px; }

            .asd-score-wrap { display: flex; align-items: center; gap: 20px; }
            .asd-score-ring { width: 100px; height: 100px; position: relative; flex-shrink: 0; }
            .asd-score-ring svg { width: 100%; height: 100%; transform: rotate(-90deg); }
            .asd-score-ring .ring-bg { fill: none; stroke: rgba(0,0,0,0.05); stroke-width: 5; }
            .asd-score-ring .ring-fill { fill: none; stroke: ${scoreColor}; stroke-width: 5; stroke-linecap: round; transition: stroke-dashoffset 0.8s cubic-bezier(0.16,1,0.3,1); }
            .asd-score-num { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); font-size: 32px; font-weight: 700; color: ${scoreColor}; letter-spacing: -1px; }
            .asd-score-meta { display: flex; flex-direction: column; gap: 4px; }
            .asd-score-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.6px; color: #86868b; font-weight: 600; }

            .asd-info-block { display: flex; flex-direction: column; gap: 6px; }
            .asd-info-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.6px; color: #86868b; font-weight: 600; }
            .asd-info-content { font-size: 13px; color: #4a4a4a; line-height: 1.6; white-space: pre-wrap; font-family: "SF Mono", "JetBrains Mono", Consolas, monospace; background: rgba(0,0,0,0.02); padding: 14px; border-radius: 10px; border: 1px solid rgba(0,0,0,0.04); }

            .asd-footer { padding: 16px 32px 20px; border-top: 1px solid rgba(0,0,0,0.06); background: rgba(255,255,255,0.4); display: flex; justify-content: space-between; align-items: center; gap: 10px; }
            .asd-countdown { position: relative; width: 36px; height: 36px; display: flex; align-items: center; justify-content: center; }
            .asd-countdown-ring { width: 36px; height: 36px; position: absolute; top: 0; left: 0; }
            .asd-countdown-num { font-size: 12px; font-weight: 600; color: #1d1d1f; font-family: "SF Mono", monospace; }
            .asd-buttons { display: flex; flex: 1; min-width: 0; gap: 10px; }
            .asd-secondary-actions { display: flex; flex: 1; min-width: 0; justify-content: flex-end; gap: 10px; }
            .asd-buttons button { flex: none; white-space: nowrap; padding: 10px 24px; border: none; border-radius: 10px; font-size: 13px; font-weight: 500; cursor: pointer; transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1); }
            .asd-cancel-btn { background: rgba(0,0,0,0.05); color: #1d1d1f; }
            .asd-cancel-btn:hover { background: rgba(0,0,0,0.09); }
            .asd-confirm-btn { background: #1d1d1f; color: white; box-shadow: 0 6px 16px rgba(0,0,0,0.12); }
            .asd-confirm-btn:hover { background: #000; transform: translateY(-1px); box-shadow: 0 10px 24px rgba(0,0,0,0.18); }
            .asd-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.25); backdrop-filter: blur(6px); z-index: -1; animation: asd-overlay-in 0.3s ease-out; }
            @keyframes asd-overlay-in { from { opacity: 0; } to { opacity: 1; } }

            #auto-submit-dialog {
                background: #fff;
                border: 1px solid #e1e6ef;
                border-radius: 16px;
                box-shadow: 0 28px 80px rgba(18,28,45,0.22), 0 2px 8px rgba(18,28,45,0.08);
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", sans-serif;
                color: #172033;
                color-scheme: light only;
            }
            #auto-submit-dialog,
            #auto-submit-dialog * { box-sizing: border-box; }
            #auto-submit-dialog .asd-header {
                padding: 18px 24px;
                background: #fff;
                border-bottom: 1px solid #e1e6ef;
                color: #172033;
                font-size: 18px;
                font-weight: 750;
            }
            #auto-submit-dialog #asd-heading:focus { outline: none; }
            #auto-submit-dialog button[hidden] { display:none !important; }
            #auto-submit-dialog .asd-header { flex-wrap: wrap; column-gap: 10px; }
            #auto-submit-dialog .asd-current-mode { color: #425670; font-size: 12px; margin-inline-start: 8px; }
            #auto-submit-dialog .asd-next-mode {
                display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; min-width: 0;
                cursor: default; color-scheme: light only;
            }
            #auto-submit-dialog .asd-next-mode-hint { color: #1d4ed8; font-size: 12px; white-space: nowrap; }
            #auto-submit-dialog .asd-next-mode-hint:empty { display: none; }
            @media (max-width: 460px) {
                #auto-submit-dialog .asd-next-mode { width: 100%; order: 2; }
            }
            #auto-submit-dialog .asd-grid {
                grid-template-columns: minmax(360px, 1.05fr) minmax(340px, 0.95fr);
                background: #f7f8fa;
            }
            #auto-submit-dialog .asd-images {
                background: #f7f8fa;
                border-right: 1px solid #e1e6ef;
                padding: 20px;
            }
            #auto-submit-dialog .asd-images img {
                border-radius: 8px;
                border: 1px solid #e1e6ef;
                box-shadow: 0 8px 22px rgba(18,28,45,0.08);
            }
            #auto-submit-dialog .asd-result {
                background: #fff;
                padding: 22px 24px;
                gap: 16px;
            }
            #auto-submit-dialog .asd-score-ring { width: 92px; height: 92px; }
            #auto-submit-dialog .asd-score-num {
                color: ${scoreColor};
                font-size: 30px;
            }
            #auto-submit-dialog .asd-score-label,
            #auto-submit-dialog .asd-info-label {
                color: #667085;
                letter-spacing: 0.4px;
            }
            #auto-submit-dialog .asd-info-content {
                background: #f7f8fa;
                border: 1px solid #e1e6ef;
                border-radius: 8px;
                color: #344054;
                font-family: "SF Mono", "JetBrains Mono", Consolas, monospace;
            }
            #auto-submit-dialog .asd-footer {
                padding: 14px 24px 18px;
                background: #fff;
                border-top: 1px solid #e1e6ef;
            }
            #auto-submit-dialog .asd-buttons button {
                min-height: 36px;
                border-radius: 7px;
                font-weight: 700;
            }
            #auto-submit-dialog .asd-cancel-btn {
                background: #fff;
                border: 1px solid #d8dee8;
                color: #344054;
            }
            #auto-submit-dialog .asd-cancel-btn:hover { background: #f3f6fa; }
            #auto-submit-dialog .asd-secondary-actions .fp-embedded-more {
                padding-inline: 12px;
                background: #fff;
                border: 1px solid #d8dee8;
                color: #344054;
            }
            #auto-submit-dialog .asd-confirm-btn {
                background: #172033;
                color: #fff;
                box-shadow: none;
            }
            #auto-submit-dialog .asd-confirm-btn:hover {
                background: #0f1726;
                box-shadow: 0 8px 18px rgba(18,28,45,0.18);
            }
            #auto-submit-dialog .asd-countdown-num { color: #172033; }
            @media (pointer: coarse) {
                #auto-submit-dialog .asd-buttons button { min-height: 44px; }
            }
            @media (max-width: 760px) {
                #auto-submit-dialog { width: calc(100vw - 20px); max-height: calc(100vh - 20px); }
                #auto-submit-dialog .asd-grid { grid-template-columns: 1fr; }
                #auto-submit-dialog .asd-images { max-height: 34vh; border-right: none; border-bottom: 1px solid #e1e6ef; }
                #auto-submit-dialog .asd-result { max-height: 42vh; }
            }
        </style>
        <div class="asd-overlay"></div>
        <div class="asd-header" id="asd-drag-handle" style="cursor:move;">
            <span id="asd-heading"><span class="asd-heading-text">${headerLabel}</span> ${batchView ? '' : modeTag}${pacingTag}${blankTag}</span>
            <div class="asd-window-controls" style="display:flex;gap:6px;margin-left:auto;">
                <button id="minimize-btn" style="background:none;border:1px solid #d8dee8;border-radius:6px;width:28px;height:28px;cursor:pointer;font-size:14px;color:#666;display:flex;align-items:center;justify-content:center;" aria-label="最小化评分弹窗" data-fp-tooltip="最小化">—</button>
            </div>
        </div>
        <div class="asd-grid">
            <div class="asd-images">${imagesHtml}</div>
            <div class="asd-result">
                <div class="asd-score-wrap">
                    <div class="asd-score-ring">
                        <svg viewBox="0 0 100 100">
                            <circle class="ring-bg" cx="50" cy="50" r="44"/>
                            <circle class="ring-fill" cx="50" cy="50" r="44"
                                stroke-dasharray="${circumference}"
                                stroke-dashoffset="${circumference}"
                                style="transition: stroke-dashoffset 0.8s cubic-bezier(0.16,1,0.3,1) 0.2s;"/>
                        </svg>
                        <span class="asd-score-num">${score ?? '—'}</span>
                    </div>
                    <div class="asd-score-meta">
                        <div class="asd-score-label">最终得分</div>
                        ${subScores && subScores.length > 0 ? `<div style="font-size:12px;color:#86868b;">满分 ${maxScore}</div>` : ''}
                        ${diligence && diligence.bonus > 0 ? `<div style="font-size:12px;color:#34A853;font-weight:500;">准确性 ${diligence.accuracyScore} + 勤勉 +${diligence.bonus}</div>` : ''}
                    </div>
                </div>
                ${!extraInfo?.correction?.isCorrected && extraInfo?.adjustments?.length ? `
                <div class="asd-info-block" role="status">
                    <div class="asd-info-content">${escAi(extraInfo.adjustments.join('。'))}</div>
                </div>` : ''}
                ${scoreMismatch ? `
                <div style="margin:8px 0 12px;padding:10px 14px;background:#FFF8E1;border:1px solid #FFE082;border-radius:8px;font-size:12px;color:#8D6E00;line-height:1.6;">
                    ⚠️ <b>分数不一致提示</b>：最终得分 ${score} 与各小题之和 ${subSum} 不一致（各小题会分别填入平台，请以小题为准，核对后再提交）
                </div>` : ''}
                ${subScores && subScores.length > 0 ? `
                <div class="asd-info-block">
                    <div class="asd-info-label">各小题得分</div>
                    <div style="display:flex;flex-direction:column;gap:6px;">
                        ${subScores.map(sq => `
                        <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;background:rgba(0,0,0,0.02);border-radius:8px;border:1px solid rgba(0,0,0,0.04);">
                            <span style="font-size:13px;color:#1d1d1f;font-weight:500;">${sq.label}</span>
                            <span style="font-size:14px;font-weight:600;color:${sq.score >= sq.maxScore * 0.6 ? '#1d1d1f' : '#D93025'};">${sq.score !== null ? sq.score : '—'}<span style="font-size:11px;color:#86868b;font-weight:normal;">/${sq.maxScore}</span></span>
                        </div>
                        ${sq.comment ? `<div class="asd-md-content" style="font-size:12px;color:#666;padding:0 12px 2px;">${sq.comment}</div>` : ''}
                        `).join('')}
                    </div>
                </div>` : ''}
                ${scoringDetails && scoringDetails['评分依据'] ? `
                <div class="asd-info-block">
                    <div class="asd-info-label">评分依据</div>
                    <div class="asd-info-content" style="max-height:120px;overflow-y:auto;">${scoringDetails['评分依据']}</div>
                </div>` : ''}
                ${scoringDetails && scoringDetails['分数计算'] ? `
                <div class="asd-info-block">
                    <div class="asd-info-label">分数计算</div>
                    <div class="asd-info-content" style="font-weight:600;">${scoringDetails['分数计算']}</div>
                </div>` : ''}
                ${dualEval ? '' : modelSource(extraInfo?.gradingModel)}
                ${dualEval ? `
                <div class="asd-info-block">
                    <div class="asd-info-label">双评结果</div>
                    <div style="padding:10px 14px;background:rgba(0,0,0,0.02);border-radius:8px;border:1px solid rgba(0,0,0,0.04);">
                        <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
                            <span style="font-size:12px;color:#666;">模型A / 模型B</span>
                            <span style="font-size:13px;font-weight:600;color:#1d1d1f;">${dualEval.scoreA !== null && dualEval.scoreA !== undefined ? dualEval.scoreA : '—'} / ${dualEval.scoreB !== null && dualEval.scoreB !== undefined ? dualEval.scoreB : '—'}</span>
                        </div>
                        <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
                            <span style="font-size:12px;color:#666;">分差</span>
                            <span style="font-size:13px;font-weight:600;color:${(dualEval.diff || 0) > 2 ? '#D93025' : '#1d1d1f'};">${dualEval.diff !== null ? dualEval.diff + '分' : '—'}</span>
                        </div>
                        <div style="display:flex;justify-content:space-between;">
                            <span style="font-size:12px;color:#666;">判定结果</span>
                            <span style="font-size:12px;font-weight:500;color:${dualEval.result === 'consensus' ? '#34A853' : dualEval.result === 'arbitration' ? '#7c3aed' : '#86868b'};">${
                                dualEval.result === 'consensus' ? '✓ 共识' :
                                dualEval.result === 'arbitration' ? '⚠ 三评仲裁' :
                                dualEval.result === 'average-fallback' ? '取平均分' : dualEval.result
                            }</span>
                        </div>
                    </div>
                </div>
                <div class="asd-info-block">
                    <div class="asd-info-label">老师A 评分</div>
                        ${modelSource(dualEval.modelA)}
                    <div style="padding:10px 14px;background:rgba(0,0,0,0.02);border-radius:8px;border:1px solid rgba(0,0,0,0.04);">
                        <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
                            <span style="font-size:12px;color:#666;">得分</span>
                            <span style="font-size:14px;font-weight:600;">${dualEval.scoreA !== null ? dualEval.scoreA + '分' : '失败'}</span>
                        </div>
                        ${dualEval.detailA ? `
                        <div style="margin-bottom:6px;">
                            <div style="font-size:11px;color:#86868b;margin-bottom:4px;">评分依据</div>
                            <div class="asd-md-content" style="font-size:12px;line-height:1.5;font-family:'SF Mono',monospace;background:rgba(255,255,255,0.6);padding:8px;border-radius:6px;white-space:pre-wrap;border:1px solid rgba(0,0,0,0.04);max-height:100px;overflow-y:auto;">${getGradingOutputText(dualEval.detailA['评分依据'], runContext.configuration, '评分依据')}</div>
                        </div>` : ''}
                        ${dualEval.detailA && dualEval.detailA['分数计算'] ? `
                        <div>
                            <div style="font-size:11px;color:#86868b;margin-bottom:4px;">分数计算</div>
                            <div class="asd-md-content" style="font-size:12px;font-weight:600;font-family:'SF Mono',monospace;background:rgba(255,255,255,0.6);padding:8px;border-radius:6px;border:1px solid rgba(0,0,0,0.04);">${dualEval.detailA['分数计算']}</div>
                        </div>` : ''}
                    </div>
                </div>
                <div class="asd-info-block">
                    <div class="asd-info-label">老师B 评分</div>
                        ${modelSource(dualEval.modelB)}
                    <div style="padding:10px 14px;background:rgba(0,0,0,0.02);border-radius:8px;border:1px solid rgba(0,0,0,0.04);">
                        <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
                            <span style="font-size:12px;color:#666;">得分</span>
                            <span style="font-size:14px;font-weight:600;">${dualEval.scoreB !== null ? dualEval.scoreB + '分' : '失败'}</span>
                        </div>
                        ${dualEval.detailB ? `
                        <div style="margin-bottom:6px;">
                            <div style="font-size:11px;color:#86868b;margin-bottom:4px;">评分依据</div>
                            <div class="asd-md-content" style="font-size:12px;line-height:1.5;font-family:'SF Mono',monospace;background:rgba(255,255,255,0.6);padding:8px;border-radius:6px;white-space:pre-wrap;border:1px solid rgba(0,0,0,0.04);max-height:100px;overflow-y:auto;">${getGradingOutputText(dualEval.detailB['评分依据'], runContext.configuration, '评分依据')}</div>
                        </div>` : ''}
                        ${dualEval.detailB && dualEval.detailB['分数计算'] ? `
                        <div>
                            <div style="font-size:11px;color:#86868b;margin-bottom:4px;">分数计算</div>
                            <div class="asd-md-content" style="font-size:12px;font-weight:600;font-family:'SF Mono',monospace;background:rgba(255,255,255,0.6);padding:8px;border-radius:6px;border:1px solid rgba(0,0,0,0.04);">${dualEval.detailB['分数计算']}</div>
                        </div>` : ''}
                    </div>
                </div>
                ${dualEval.result === 'arbitration' ? `
                <div class="asd-info-block">
                    <div class="asd-info-label">三评仲裁</div>
                        ${modelSource(dualEval.arbitrationModel)}
                    <div style="padding:10px 14px;background:rgba(124,58,237,0.04);border-radius:8px;border:1px solid rgba(124,58,237,0.12);">
                        <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
                            <span style="font-size:12px;color:#7c3aed;">仲裁得分</span>
                            <span style="font-size:14px;font-weight:600;color:#7c3aed;">${dualEval.arbScore !== undefined ? dualEval.arbScore + '分' : '—'}</span>
                        </div>
                        ${dualEval.arbAnalysis ? `
                        <div>
                            <div style="font-size:11px;color:#86868b;margin-bottom:4px;">仲裁分析</div>
                            <div class="asd-md-content" style="font-size:12px;line-height:1.5;font-family:'SF Mono',monospace;background:rgba(255,255,255,0.6);padding:8px;border-radius:6px;white-space:pre-wrap;border:1px solid rgba(0,0,0,0.04);max-height:100px;overflow-y:auto;">${dualEval.arbAnalysis}</div>
                        </div>` : ''}
                    </div>
                </div>` : ''}
                ` : ''}
                ${diligence && diligence.bonus > 0 ? `
                <div class="asd-info-block">
                    <div class="asd-info-label">勤勉加分</div>
                    <div style="padding:10px 14px;background:rgba(0,0,0,0.02);border-radius:8px;border:1px solid rgba(0,0,0,0.04);">
                        <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
                            <span style="font-size:12px;color:#666;">勤勉度等级</span>
                            <span style="font-size:13px;font-weight:600;">${diligence.level}/5</span>
                        </div>
                        <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
                            <span style="font-size:12px;color:#666;">衰减系数</span>
                            <span style="font-size:13px;">${diligence.decayFactor.toFixed(2)}</span>
                        </div>
                        <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
                            <span style="font-size:12px;color:#666;">加分</span>
                            <span style="font-size:14px;font-weight:600;color:#34A853;">+${diligence.bonus}</span>
                        </div>
                        ${diligence.reason ? `<div style="font-size:12px;color:#666;margin-top:4px;">${diligence.reason}</div>` : ''}
                    </div>
                </div>` : ''}
                ${blankRatios ? (() => {
                    const rows = blankRatios.current.map((c, i) => {
                        const ref = blankRatios.reference[i];
                        if (c.skipped || ref === undefined) return '';
                        const diff = Math.abs(c.ratio - ref);
                        const diffPct = (diff * 100).toFixed(3);
                        const thresholdPct = (blankRatios.threshold * 100).toFixed(1);
                        return `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;${i > 0 ? 'border-top:1px solid rgba(0,0,0,0.04);' : ''}">
                            <span style="font-size:12px;color:#666;">图${i + 1}</span>
                            <span style="font-family:monospace;font-size:12px;">
                                <span style="color:#172033;">当前 ${(c.ratio * 100).toFixed(3)}%</span>
                                <span style="color:#aaa;margin:0 4px;">|</span>
                                <span style="color:#86868b;">范本 ${(ref * 100).toFixed(3)}%</span>
                                <span style="color:#aaa;margin:0 4px;">|</span>
                                <span style="color:#34A853;font-weight:600;">差异 ${diffPct}%</span>
                            </span>
                        </div>`;
                    }).join('');
                    return `<div class="asd-info-block">
                        <div class="asd-info-label">空白卡检测详情 <span style="font-weight:normal;color:#34A853;">（阈值 ${(blankRatios.threshold * 100).toFixed(1)}%）</span></div>
                        <div style="padding:10px 14px;background:rgba(52,168,83,0.04);border-radius:8px;border:1px solid rgba(52,168,83,0.12);">${rows}</div>
                    </div>`;
                })() : ''}
                <div class="asd-info-block"><div class="asd-info-label">识别答案</div><div class="asd-info-content">${studentAnswer}</div></div>
                ${comment ? `<div class="asd-info-block"><div class="asd-info-label">评语</div><div class="asd-info-content" style="max-height:200px;overflow-y:auto;">${comment}</div></div>` : ''}
            </div>
        </div>
        <div class="asd-footer">
            ${countdownHtml}
            <div class="asd-buttons">
                <div class="asd-secondary-actions">
                    ${cancelBtnHtml}
                    ${blankBtnHtml}
                    ${correctionBtnHtml}
                    ${pauseBtnHtml}
                </div>
                <button class="asd-confirm-btn" id="confirm-submit-btn">${confirmLabel}</button>
            </div>
        </div>
        <!-- 最小化后的浮动条 -->
        <div id="asd-minimized-bar" aria-label="已最小化的评分弹窗" style="display:none; position:fixed; bottom:20px; left:50%; transform:translateX(-50%); z-index:2147483647; background:#fff; border:1px solid #e1e6ef; border-radius:12px; box-shadow:0 8px 24px rgba(0,0,0,0.12); padding:10px 20px; display:none; align-items:center; gap:12px; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Inter',sans-serif;">
            <span id="asd-minimized-score" style="font-size:18px;font-weight:700;color:${scoreColor};">${Number.isFinite(score) ? score + '分' : ''}</span>
            <span style="font-size:12px;color:#86868b;">${headerLabel}${isBlankCard ? ' [空白卡]' : ''}</span>
            <button id="restore-btn" style="background:#172033;color:#fff;border:none;border-radius:6px;padding:6px 14px;font-size:12px;font-weight:600;cursor:pointer;">恢复</button>
            <button id="minimized-cancel-btn" style="background:#fff;color:#344054;border:1px solid #d8dee8;border-radius:6px;padding:6px 14px;font-size:12px;font-weight:600;cursor:pointer;">取消</button>
        </div>
    `;
    getUIRoot().appendChild(dialog);

    // Markdown+KaTeX 渲染：所有文本内容区域
    if (window.__aiMarkdownRenderer) {
        dialog.querySelectorAll('.asd-info-content, .asd-md-content').forEach(function (el) {
            var raw = el.textContent;
            if (raw) el.innerHTML = window.__aiMarkdownRenderer.renderWithImages(raw, runContext.base64DataArray);
        });
    }

    // 环形分数动画
    requestAnimationFrame(() => {
        const ringFill = dialog.querySelector('.ring-fill');
        if (ringFill) ringFill.style.strokeDashoffset = dashoffset;
    });

    if (typeof coverGradingDialog === 'function') coverGradingDialog(dialog);
    if (batchView) {
        bindSubmitDialogWindow(dialog, batchView);
        batchView.mount(dialog);
        return dialog;
    }

    let nextModeControl;
    if (!needsConfirmation) {
        nextModeControl = mountNextGradingMode(dialog, mode, 'single', () => runContext.nextGradingMode, value => {
            if (isGradingContextCurrent(runContext)) runContext.nextGradingMode = value;
        });
    }

    if (typeof openSettingsPanel === 'function' && typeof switchSettingsPage === 'function') {
        const settings = document.createElement('button');
        settings.type = 'button';
        settings.id = 'asd-settings';
        settings.className = 'asd-close-btn';
        settings.setAttribute('aria-label', '批改设置');
        settings.dataset.fpTooltip = '批改设置';
        const icon = document.querySelector('.ai-settings-btn svg')?.cloneNode(true);
        if (icon) settings.append(icon);
        else settings.textContent = '设置';
        settings.onclick = () => { openSettingsPanel(); switchSettingsPage('grading'); };
        dialog.querySelector('.asd-window-controls').appendChild(settings);
    }

    // "分数有误" 按钮
    {
        dialog.querySelector('#correction-btn').addEventListener('click', () => {
            if (dialog.gradingDisposed || !isGradingContextCurrent(runContext)) return;
            if (dialog.countdownTimer) clearInterval(dialog.countdownTimer);
            destroySubmitDialog(dialog);
            showCorrectionPanel({
                score, comment: rawComment, studentAnswer: rawStudentAnswer, imageUrls,
                base64DataArray: runContext.base64DataArray,
                config: runContext.configuration,
                callConfig: PresetManager.getActiveCallConfig(),
                subScores: rawSubScores,
                async onAccept(finalScore, correctionInfo) {
                    try { await verifyGradingContext(runContext); } catch (error) { if (isGradingContextCurrent(runContext)) { stopAutoGrading(); showToast(error.message); } return; }
                    const correctedSubScores = correctionInfo.correctedSubScores || rawSubScores;
                    saveGradingPromptCorrection(correctionInfo);
                    await fillScore(finalScore, rawComment, correctedSubScores, runContext, {
                        ...rawExtraInfo, correction: { ...correctionInfo, aiScore: score, aiComment: rawComment }
                    });
                },
                onCancel() {
                    showAutoSubmitDialog(score, rawComment, rawSubScores, { ...rawExtraInfo, runContext, fillFailed: !!(extraInfo && extraInfo.fillFailed) });
                }
            });
        });
    }

    // "暂停" 按钮
    const pauseBtn = dialog.querySelector('#pause-cancel-btn');
    if (pauseBtn) {
        pauseBtn.addEventListener('click', () => {
            if (dialog.gradingDisposed || !isGradingContextCurrent(runContext)) return;
            if (!window.aiGradingState.countdownPaused) {
                window.aiGradingState.countdownPaused = true;
                pauseBtn.textContent = '撤销并退出';
                const cdDisplay = dialog.querySelector('#countdown-display');
                if (cdDisplay) {
                    // 倒计时容器固定 36px 是给圆环用的，「已暂停」三个字会被挤成竖排
                    cdDisplay.style.setProperty('width', 'auto', 'important');
                    cdDisplay.innerHTML = '<span style="font-size:12px;color:#86868b;">已暂停</span>';
                }
            } else {
                if (dialog.countdownTimer) clearInterval(dialog.countdownTimer);
                destroySubmitDialog(dialog);
                stopAutoGrading();
            }
        });
    }

    // "取消" 按钮 — 关闭对话框，不提交，恢复按钮状态
    const cancel = () => {
        if (dialog.gradingDisposed || !isGradingContextCurrent(runContext)) return;
        if (dialog.countdownTimer) clearInterval(dialog.countdownTimer);
        destroySubmitDialog(dialog);
        invalidateGradingRun();
        window.aiGradingState.isRunning = false;
        window.aiGradingState.countdownPaused = false;
        const btn = document.querySelector('.ai-grade-btn');
        if (btn) {
            btn.textContent = 'AI 批改';
            btn.classList.remove('running', 'paused', 'unattended', 'trial');
        }
        showToast('已取消本次批改');
    };
    dialog.querySelector('#cancel-submit-btn').addEventListener('click', cancel);
    bindSubmitDialogWindow(dialog, { onCancel: cancel });

    // "标记为空白卡" 按钮 — 采集范本 + 填0分 + 提交
    const markBlankBtn = dialog.querySelector('#mark-blank-btn');
    if (markBlankBtn) {
        markBlankBtn.addEventListener('click', async () => {
            if (dialog.gradingDisposed || !isGradingContextCurrent(runContext)) return;
            if (dialog.countdownTimer) clearInterval(dialog.countdownTimer);
            destroySubmitDialog(dialog);

            try {
                await verifyGradingContext(runContext);
                const base64Arr = runContext.base64DataArray;
                if (!BlankDetector.hasReference() && base64Arr.length > 0) {
                    const ratios = await BlankDetector.calcBatchRatios(base64Arr);
                    await verifyGradingContext(runContext);
                    const valid = ratios.filter(r => !r.skipped);
                    BlankDetector.saveReference(valid.map(r => r.ratio), valid.map(r => r.threshold));
                }
                await verifyGradingContext(runContext);
                requireGradingContextTarget(runContext);
                const units = runContext.configuration.scoring?.units || [];
                const zeros = units.length ? units.map(u => ({ ...u, score: 0 })) : null;
                const adapter = runContext.adapter;
                if (!adapter?.fillScores || !await safeFillScores(adapter, zeros ? zeros.map(() => 0) : [0], '空白卡填0')) {
                    throw new Error('0 分未成功填入，请手动给分并提交');
                }
                window.aiGradingState.currentStudentAnswer = '空白答题卡';
                const nextDialog = showAutoSubmitDialog(0, '空白答题卡，手动标记', zeros, { runContext, isBlankCard: true, manualBlank: true });
                await nextDialog?.confirmSubmit();
            } catch (error) {
                if (isGradingContextCurrent(runContext)) { stopAutoGrading(); showToast(error.message); }
            }
        });
    }

    // "这不是空白卡" 按钮 — 撤销空白判定，重新进行 AI 批改
    const notBlankBtn = dialog.querySelector('#not-blank-btn');
    if (notBlankBtn) {
        notBlankBtn.addEventListener('click', () => {
            if (dialog.gradingDisposed || !isGradingContextCurrent(runContext)) return;
            if (dialog.countdownTimer) clearInterval(dialog.countdownTimer);
            destroySubmitDialog(dialog);
            showToast('已撤销空白判定，正在重新批改...');
            // 设置跳过标记，避免下一次检测又判为空白
            window.aiGradingState.blankDetection.skipOnce = true;
            window.aiGradingState.errorRetryCount = 0;
            setTimeout(() => { if (isGradingContextCurrent(runContext)) startAutoGrading(); }, 300);
        });
    }

    // 确认提交主体（原 confirmSubmitFn；重入闩见下方包装）
    const diagnostic = typeof DiagnosticLog === 'undefined' ? undefined : DiagnosticLog;
    const runConfirmSubmitOnce = async (confirmedByUser) => {
        if (dialog.countdownTimer) clearInterval(dialog.countdownTimer);
        destroySubmitDialog(dialog);

        console.log('📊 [诊断] confirmSubmitFn 调用');

        const adapter = runContext.adapter;
        if (extraInfo?.fillFailed) throw new Error('请在阅卷平台手动给分并提交，然后继续批改');
        await retryUnattendedStep(runContext, 'submit-ready', () => verifyGradingContext(runContext));
        requireGradingContextTarget(runContext);
        if (mode === 'unattended' && !runContext.manual && adapter?.id === 'zhixue') {
            runContext.continueZhixueQuota = adapter.prepareQuotaContinuation?.(runContext.taskId, () =>
                isGradingContextCurrent(runContext) && window.aiGradingState.gradingMode === 'unattended'
                && PresetManager.data.active === runContext.presetName
                && PresetManager.getTaskIdentifier?.() === runContext.taskId);
        }
        diagnostic?.grading('platform-submit-started', runContext, {
            mode, continueSameQuestion: adapter?.id === 'zhixue' ? !!runContext.continueZhixueQuota : undefined,
        });
        const homework = typeof HomeworkAnalysis !== 'undefined' ? HomeworkAnalysis.beforeSubmit(runContext) : null;
        let submitAttempts = 0;
        let submitted;
        let submitError;
        try {
            submitted = await retryUnattendedStep(runContext, 'submit', async () => {
                if (!adapter?.submitGrade) return false;
                if (submitAttempts++) await fillGradingScoreValues(runContext, score, rawSubScores, '提交前重新填分');
                if (adapter.checkScoresBeforeSubmit) {
                    const issue = adapter.checkScoresBeforeSubmit(rawSubScores?.length
                        ? rawSubScores.map(unit => unit.score) : [score]);
                    if (issue) throw gradingContextError(issue);
                }
                runContext.paperWaitKeys = adapter.getPaperWaitKeys?.(runContext.imageUrls);
                let definitelyUnsent = false;
                runContext.submitMayHaveBeenSent = true;
                let accepted;
                const attemptStarted = Date.now();
                try {
                    accepted = await adapter.submitGrade({
                        confirmedByUser,
                        canReopenTask: () => !runContext.manual && isGradingContextCurrent(runContext)
                            && mode === (PresetManager.getCurrentConfig()?.gradingMode || 'normal')
                            && (mode !== 'trial' || confirmedByUser)
                            && (typeof isGradingSettingsOpen !== 'function' || !isGradingSettingsOpen())
                            && !window.aiGradingState.hasUnsavedChanges && PresetManager.data.active === runContext.presetName,
                        signal: runContext.controller.signal,
                        isCurrent: () => {
                            try { requireGradingContextTarget(runContext); return true; } catch (_) { return false; }
                        },
                        // 发送边界由适配器核对原生卷号与请求。页面可以正在切换显示。
                        isCurrentTask: () => {
                            try { requireGradingContextTarget(runContext, false, false); return true; } catch (_) { return false; }
                        },
                        verify: () => verifyGradingContext(runContext),
                        onNotDispatched: () => { definitelyUnsent = true; runContext.submitMayHaveBeenSent = false; },
                        onObservation: (stage, details) => diagnostic?.grading('platform-submit-observation', runContext, {
                            stage, elapsedMs: Date.now() - attemptStarted, ...details,
                        }),
                    });
                } catch (error) {
                    if (definitelyUnsent) throw gradingStepRetry(error.message);
                    if (error.code === 'GRADING_STEP_RETRY') throw new Error(error.message);
                    throw error;
                }
                if (!accepted && definitelyUnsent) throw gradingStepRetry(adapter.lastSubmitError || '平台暂时未发出提交');
                return accepted;
            });
        } catch (error) {
            if (adapter?.checkScoresBeforeSubmit && error.code === 'GRADING_CONTEXT_CHANGED') throw error;
            const wuyueUnsent = adapter?.id === 'wuyue' && adapter.lastSubmissionOutcome === 'not-dispatched';
            if (!isGradingContextCurrent(runContext) || (!wuyueUnsent
                && (!isUnattendedRun(runContext) || error.code === 'GRADING_STEP_RETRY'))) throw error;
            submitError = error;
        }
        diagnostic?.grading('platform-submit-returned', runContext, { adapterAccepted: !!submitted });
        if (submitted) {
            runContext.submissionConfirmed = true;
            runContext.resumeAttempts = 0;
            if (typeof GradingTelemetry !== 'undefined' && !runContext.manual) GradingTelemetry.single()?.add({ submitted: 1 });
            rememberPendingGradingPaper(runContext, true);
            // 更新批阅份数进度（在历史记录之前，避免存储异常导致计数丢失）
            if (typeof updateBatchProgress === 'function' && (!runContext.taskId || runContext.taskId === (PresetManager.getTaskIdentifier?.() || ''))) {
                console.log('📊 [诊断] 调用 updateBatchProgress');
                updateBatchProgress();
            }

            if (runContext.nextGradingMode) {
                applyNextGradingMode(runContext.nextGradingMode, runContext.presetName, adapter, runContext.taskId);
            }
            let historySaved = false;
            try {
                // 批改节奏：记录本卷用时（开始处理 → 提交，含随机延迟）与延迟时长
                const hpState = window.aiGradingState.humanPacing || {};
                const humanPacingRecordCfg = pacing;
                const durationMs = window.aiGradingState.cycleStartTime
                    ? (Date.now() - window.aiGradingState.cycleStartTime) : null;
                const historyEntry = {
                    ...(homework && { homework }),
                    presetName: runContext.presetName,
                    taskIdentifier: runContext.taskId, pageUrl: runContext.pageUrl,
                    questionLabel: runContext.questionBaseline?.units?.map(unit => unit.label).join('、'),
                    scoringSnapshot: typeof diagnosticScoring === 'function' ? diagnosticScoring(runContext.configuration?.scoring) : undefined,
                    originalScore: rawExtraInfo?.rawScore,
                    gradingMode: mode,
                    outputMode: getGradingOutputMode(runContext.configuration),
                    scriptVersion: SCRIPT_CONFIG.VERSION,
                    answerStatus: rawExtraInfo?.answerStatus || 'unknown',
                    imageUrls, studentAnswer: rawStudentAnswer,
                    aiScore: rawExtraInfo?.correction?.aiScore ?? score, aiComment: rawExtraInfo?.correction?.aiComment ?? rawComment,
                    finalScore: score, isCorrected: !!rawExtraInfo?.correction?.isCorrected, correctionReason: rawExtraInfo?.correction?.correctionReason || '',
                    imageBase64s: runContext.base64DataArray,
                    subScores: rawSubScores,
                    dualEval: rawExtraInfo?.dualEval || null,
                    gradingModel: rawExtraInfo?.dualEval ? null : rawExtraInfo?.gradingModel,
                    diligenceLevel: (rawExtraInfo && rawExtraInfo.diligence?.level) || 0,
                    diligenceBonus: (rawExtraInfo && rawExtraInfo.diligence?.bonus) || 0,
                    diligenceReason: (rawExtraInfo && rawExtraInfo.diligence?.reason) || '',
                    durationMs: humanPacingRecordCfg.recordDuration !== false ? durationMs : null,
                    pacingDelayMs: hpState.lastDelayMs || 0
                };
                if (rawExtraInfo?.regradeId) {
                    historySaved = await HistoryManager.update(rawExtraInfo.regradeId, {
                        finalScore: score, isCorrected: historyEntry.isCorrected,
                        correctionReason: historyEntry.correctionReason,
                        subScores: rawSubScores, status: 'submitted'
                    });
                } else {
                    historySaved = await HistoryManager.add(historyEntry);
                }
            } catch (e) {
                console.error('[历史] 提交后的记录保存失败:', e);
            }
            if (!isGradingContextCurrent(runContext)) return;
            window.aiGradingState.cycleStartTime = null;
            if (!historySaved) {
                diagnostic?.grading('grading-paused', runContext, { reason: 'history-save-failed' }, { persist: true });
                sessionStorage.removeItem('ai-grading-auto-resume');
                sessionStorage.removeItem('ai-grading-retry-count');
                rememberPendingGradingPaper(runContext, true, true);
                pauseAfterGradingFailure(runContext, '本卷分数已提交，评阅历史或答题卡未保存完整，请检查存储空间', null, true);
                return;
            }


            if (extraInfo?.manualBlank) {
                window.aiGradingState.blankDetection.blankCount++;
                showToast('空白卡已提交');
            }
        }
        if (!isGradingContextCurrent(runContext)) return;


        if (submitted) {
            const postSubmitNotice = adapter?.getPostSubmitNotice?.();
            if (postSubmitNotice) {
                stopAutoGrading();
                showToast(postSubmitNotice);
            } else if (adapter?.isGradingTaskComplete?.()) {
                stopAutoGrading();
                showToast('当前题块阅卷已完成');
            } else if (window.aiGradingState.isRunning && !window.aiGradingState.isPaused) {
                console.log('已点击提交，正在等待下一份试卷...');
                const oldImgUrl = window.aiGradingState.currentImageUrls[0];

                if (adapter && adapter.waitForNextPaper) {
                    const rounds = isUnattendedRun(runContext) ? getUnattendedRetryLimit(runContext.configuration) + 1 : 3;
                    const waitResult = await waitForNextPaperWithRetry(adapter, oldImgUrl, rounds, runContext);
                    if (!isGradingContextCurrent(runContext)) return;
                    if (adapter.isGradingTaskComplete?.()) {
                        stopAutoGrading();
                        showToast('当前题块阅卷已完成');
                    } else if (waitResult === true) {
                        if (!window.aiGradingState.pendingGradingPaper?.protectSubmittedPaper) {
                            window.aiGradingState.pendingGradingPaper = null;
                        }
                        // 批改节奏：随机休息（实验性）——休息放在下一份已出现之后，
                        // 平台侧会把休息时间计入下一份的「批改用时」，拟真度更高
                        await pacingRestIfNeeded();
                        if (!isGradingContextCurrent(runContext)) return;
                        console.log('继续批改...');
                        window.aiGradingState.cycleStartTime = Date.now();
                        setTimeout(() => { if (isGradingContextCurrent(runContext)) startAutoGrading(); }, 500);
                    } else {
                        // 不停止，改为暂停让用户决定
                        const quotaPrompt = waitResult === 'zhixue-quota-prompt';
                        const problem = adapter.getPaperWaitProblem?.();
                        diagnostic?.grading('grading-paused', runContext, {
                            reason: quotaPrompt ? waitResult : problem ? 'next-paper-load-failed' : 'next-paper-timeout',
                        }, { persist: true });
                        if (!quotaPrompt && !problem) console.warn('⚠️ 加载下一份试卷超时，暂停批改');
                        rememberPendingGradingPaper(runContext, true, true);
                        pauseAfterGradingFailure(runContext, quotaPrompt
                            ? '本题分配量已完成，请先处理智学网弹窗，再继续批改'
                            : problem || '下一份答卷加载超时，批改已暂停',
                            quotaPrompt ? gradingContextError('分配量已完成') : null, true);
                    }
                } else {
                    setTimeout(() => { if (isGradingContextCurrent(runContext)) startAutoGrading(); }, 500);
                }
            } else {
                window.aiGradingState.isRunning = false;
            }
        } else {
            const unattended = isUnattendedRun(runContext);
            const maxRetries = unattended ? getUnattendedRetryLimit(runContext.configuration) : 0;
            if (maxRetries && adapter?.recoverSubmission) {
                const canRecover = () => isGradingContextCurrent(runContext)
                    && PresetManager.data.active === runContext.presetName
                    && (!runContext.taskId || runContext.taskId === (PresetManager.getTaskIdentifier?.() || ''));
                const recovered = await adapter.recoverSubmission({
                    signal: runContext.controller.signal, isCurrent: canRecover, maxRetries
                });
                if (recovered && canRecover()) {
                    showToast('平台已重新获取答卷，正在重新核对评分');
                    // 此轮没有保存成功：不计数、不写成功历史，新轮次重新取图和评分。
                    window.aiGradingState.errorRetryCount = 0;
                    setTimeout(() => { if (canRecover()) startAutoGrading(); }, 500);
                    return;
                }
                if (!isGradingContextCurrent(runContext)) return;
            }
            const wuyueUnknown = adapter?.id === 'wuyue' && adapter.lastSubmissionOutcome === 'unknown';
            const ordinaryChecks = wuyueUnknown && mode === 'normal' && !runContext.manual ? 2 : 0;
            if (!adapter?.requiresSubmissionReceipt && (maxRetries || ordinaryChecks)
                && await findPaperAfterUnconfirmedSubmission(runContext, ordinaryChecks)
                && !adapter?.recoverSubmission) {
                showToast('已看到下一份答卷，继续批改');
                window.aiGradingState.cycleStartTime = Date.now();
                setTimeout(() => { if (isGradingContextCurrent(runContext)) startAutoGrading(); }, 500);
                return;
            }
            if (!isGradingContextCurrent(runContext)) return;
            diagnostic?.grading('grading-paused', runContext, { reason: 'platform-submit-rejected' }, { persist: true });
            console.warn('平台提交操作未完成，暂停等待核对');
            pauseSubmission(adapter?.lastSubmitError || submitError?.message || '平台未确认提交，请核对阅卷记录', submitError);
        }
    };

    function pauseSubmission(message, error) {
        const sent = runContext.submitMayHaveBeenSent;
        if (sent) rememberPendingGradingPaper(runContext, runContext.submissionConfirmed, true);
        if (extraInfo?.fillFailed || (sent && !runContext.submissionConfirmed &&
            (runContext.adapter?.requiresSubmissionReceipt || runContext.adapter?.recoverSubmission))) {
            error = gradingContextError(message);
        }
        pauseAfterGradingFailure(runContext, message, error, sent);
    }

    // 重入闩（strict-a C.2，🔴 数据安全）：「确认提交」按钮双击、点击×倒计时到期、
    // auto-confirm（countdownSeconds<=0）三入口并发时会双跑 HistoryManager.add + 双
    // submitGrade（双提交）。三入口统一经本闩：同一确认链只允许一次提交；
    // finally 释放覆盖全部早退/异常路径（#299 填分失败中止分支同样被闩住）。
    let confirmSubmitting = false;
    const confirmSubmitFn = async (event) => {
        if ((typeof isGradingSettingsOpen === 'function' && isGradingSettingsOpen()) ||
            (needsConfirmation && event?.type !== 'click')) return;
        if (confirmSubmitting || runContext.submissionStarted || dialog.gradingDisposed || !isGradingContextCurrent(runContext)) return;
        runContext.submissionStarted = true;
        confirmSubmitting = true;
        try {
            return await runConfirmSubmitOnce(event?.type === 'click');
        } catch (error) {
            if (isGradingContextCurrent(runContext)) {
                diagnostic?.grading('grading-paused', runContext, { reason: 'platform-submit-error' }, { error, persist: true });
                pauseSubmission(error.message, error);
            }
        } finally {
            confirmSubmitting = false;
        }
    };

    dialog.confirmSubmit = confirmSubmitFn;
    dialog.querySelector('#confirm-submit-btn').addEventListener('click', confirmSubmitFn);
    const actionToolbar = FivePlusOneEmbeddedUI.enhanceToolbar(dialog.querySelector('.asd-secondary-actions'), {
        textLabels: true,
        moreLabel: '更多提交操作',
    });
    const cleanupDrag = dialog.cleanupListeners;
    dialog.cleanupListeners = () => {
        dialog.cleanupListeners = null;
        actionToolbar.destroy();
        cleanupDrag?.();
    };
    diagnostic?.grading('submit-confirmation-shown', runContext, {
        mode, score: Number.isFinite(score) ? score : null, dual: !!dualEval,
        autoSubmitAfterMs: showCountdown ? initialDelay.seconds * 1000 : null, fillFailed: !!extraInfo?.fillFailed,
    });

    function startCountdown(delay) {
        clearInterval(dialog.countdownTimer);
        const state = window.aiGradingState;
        state.humanPacing ??= {};
        state.humanPacing.lastDelayMs = delay.paced ? delay.seconds * 1000 : 0;
        dialog.querySelector('.asd-pacing').textContent = delay.paced && mode !== 'trial' ? `[拟人节奏 · 延迟 ${delay.seconds}s]` : '';
        const block = dialog.querySelector('.asd-countdown');
        if (!canCountDown || mode === 'trial' || state.countdownPaused) {
            block.removeAttribute('id');
            block.textContent = state.countdownPaused ? '已暂停' : '等待教师确认';
            block.style.width = 'auto';
            return;
        }
        block.outerHTML = submitCountdownMarkup(delay.seconds);
        let remaining = delay.seconds;
        const update = () => {
            if (dialog.gradingDisposed || !isGradingContextCurrent(runContext)) { destroySubmitDialog(dialog); return; }
            if (state.countdownPaused || (typeof isGradingSettingsOpen === 'function' && isGradingSettingsOpen())) return;
            remaining = Math.max(0, remaining - 1);
            dialog.querySelector('#countdown-number').textContent = remaining;
            dialog.querySelector('#countdown-ring-fill').style.strokeDashoffset =
                100.53 * (1 - remaining / Math.max(1, delay.seconds));
            if (remaining === 0) confirmSubmitFn();
        };
        if (!remaining && !(typeof isGradingSettingsOpen === 'function' && isGradingSettingsOpen())) confirmSubmitFn();
        else dialog.countdownTimer = setInterval(update, 1000);
    }
    dialog.refreshGradingSettings = next => {
        if (needsConfirmation || dialog.gradingDisposed || confirmSubmitting) return;
        if (mode !== next) runContext.nextGradingMode = null;
        mode = next;
        pacing = PresetManager.getCurrentConfig()?.humanPacing || {};
        runContext.gradingMode = next;
        nextModeControl?.setGradingMode(next);
        const heading = mode === 'trial' ? '试改确认' : '批改完成';
        dialog.querySelector('.asd-heading-text').textContent = heading;
        dialog.querySelector('#confirm-submit-btn').textContent = mode === 'trial' ? '确认提交' : '立即提交';
        pauseBtn.hidden = mode === 'trial';
        dialog.querySelector('#correction-btn').hidden = mode === 'unattended';
        dialog.querySelector('#mark-blank-btn, #not-blank-btn').hidden = mode === 'unattended';
        startCountdown(sampleDelay(mode));
    };
    startCountdown(initialDelay);
    return dialog;
}
