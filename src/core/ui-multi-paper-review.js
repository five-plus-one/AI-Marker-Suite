let activeMultiPaperReview;
let openingMultiPaperReview = false;

const MULTI_PAPER_MODES = { trial: '试改模式', normal: '普通模式', unattended: '无人模式' };
const MULTI_PAPER_STATUS = {
    queued: '等待评分', scoring: '正在评分', ready: '待提交', review: '待核对', failed: '评分失败',
    submitting: '正在提交', saved: '已提交', unknown: '提交待确认', stale: '答卷已变化', paused: '已暂停'
};

function multiPaperButton(id, label, action, primary = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = id;
    button.className = primary ? 'asd-confirm-btn' : 'asd-cancel-btn';
    button.textContent = label;
    button.onclick = action;
    return button;
}

function multiPaperSubScores(row, units) {
    return units.map((unit, index) => ({ label: unit.label, maxScore: unit.maxScore, roundStep: unit.step || 0.01,
        score: row.scores?.[index] ?? row.result?.subScores?.[index]?.score ?? null,
        comment: row.result?.subScores?.[index]?.comment || '' }));
}

function mountMultiPaperOverview(grid, choose, toggle, selectAll) {
    grid.classList.add('asd-batch-overview');
    grid.innerHTML = `
        <div class="asd-batch-summary">
            <div class="asd-batch-progress-line"><span class="asd-batch-question"></span><span class="asd-batch-numbers"></span></div>
            <progress aria-label="本屏答卷的批改进度"></progress>
            <div class="asd-batch-summary-actions">
                <span class="asd-batch-distribution"></span>
                <div class="asd-batch-select-actions" aria-label="选择答卷"></div>
            </div>
            <div class="asd-batch-status" role="status" hidden></div>
        </div>
        <ol class="asd-batch-papers" aria-label="本屏答卷"></ol>`;
    const list = grid.querySelector('ol');
    const summary = grid.querySelector('.asd-batch-question');
    const numbers = grid.querySelector('.asd-batch-numbers');
    const progress = grid.querySelector('progress');
    const status = grid.querySelector('[role=status]');
    const distribution = grid.querySelector('.asd-batch-distribution');
    const selection = grid.querySelector('.asd-batch-select-actions');
    const all = multiPaperButton('asd-batch-select-all', '全选', () => selectAll(true));
    const none = multiPaperButton('asd-batch-select-none', '取消全选', () => selectAll(false));
    const entries = new Map();
    return (state, selected, notice, active, groups) => {
        const keys = new Set(state.rows.map(row => row.key));
        for (const [key, entry] of entries) {
            if (keys.has(key)) continue;
            entry.node.remove();
            entries.delete(key);
        }
        for (const row of state.rows) {
            let entry = entries.get(row.key);
            if (!entry) {
                const node = document.createElement('li');
                node.className = 'asd-batch-paper';
                node.innerHTML = `
                    <label class="asd-batch-choice"><input type="checkbox"></label>
                    <button class="asd-batch-detail" type="button">
                        <img alt="" loading="lazy" hidden>
                        <span class="asd-batch-paper-copy">
                            <span class="asd-batch-paper-heading"><strong></strong><span class="asd-batch-badge"></span></span>
                            <span class="asd-batch-basis"></span>
                        </span>
                        <span class="asd-batch-points"></span>
                    </button>`;
                const input = node.querySelector('input');
                if (state.submitTogether) input.parentElement.remove();
                else input.onchange = () => toggle(row.key, input.checked);
                const button = node.querySelector('button');
                button.onclick = () => choose(row.key);
                entry = { node, input, button, image: node.querySelector('img'), label: node.querySelector('strong'),
                    badge: node.querySelector('.asd-batch-badge'), basis: node.querySelector('.asd-batch-basis'),
                    points: node.querySelector('.asd-batch-points') };
                entries.set(row.key, entry);
                list.append(node);
            }
            const label = row.position ? `第 ${row.position}/${row.batchSize} 份` : row.label;
            const badge = row.status === 'ready' && row.result?.blank ? '空白卡' : MULTI_PAPER_STATUS[row.status];
            entry.node.dataset.status = row.status;
            entry.node.classList.toggle('asd-batch-current', row.key === active);
            entry.input.setAttribute('aria-label', `选中${label}提交`);
            entry.input.checked = selected.has(row.key);
            entry.input.disabled = state.submitting || row.status !== 'ready';
            entry.button.setAttribute('aria-label', `查看${label}，${badge}`);
            entry.label.textContent = label;
            entry.badge.textContent = badge;
            entry.basis.textContent = (row.message || row.basis || row.result?.comment || '').replace(/\s+/g, ' ').slice(0, 140);
            entry.points.textContent = Number.isFinite(row.score) ?
                row.scores?.length > 1 ? `${row.score} 分（${row.scores.join(' / ')}）` : `${row.score} 分` : '—';
            const preview = row.result?.images?.[0];
            const src = preview ? 'data:image/png;base64,' + preview : row.imageUrls?.[0];
            entry.image.hidden = !src;
            if (src && entry.image.getAttribute('src') !== src) entry.image.src = src;
        }
        const finished = state.rows.filter(row => !['queued', 'scoring'].includes(row.status)).length;
        const saved = state.rows.filter(row => row.status === 'saved').length;
        summary.textContent = `题块 ${state.question} · 满分 ${state.rules.maxScore} 分`;
        numbers.textContent = `已评 ${finished}/${state.rows.length} · 已提交 ${saved}` +
            (state.submitTogether ? ' · 整批提交' : ` · 选中 ${selected.size}`);
        progress.max = Math.max(state.rows.length, 1);
        progress.value = finished;
        if (status.textContent !== notice) status.textContent = notice;
        status.hidden = !notice;
        distribution.textContent = groups ? '本次提交 · ' + groups : '';
        const ready = state.rows.filter(row => row.status === 'ready').length;
        if (ready && !state.submitTogether && !selection.children.length) selection.append(all, none);
        if (!ready && selection.children.length) selection.replaceChildren();
        all.disabled = state.submitting || selected.size === ready;
        none.disabled = state.submitting || selected.size === 0;
    };
}

function styleMultiPaperDialog(dialog) {
    const style = document.createElement('style');
    style.textContent = `
        #auto-submit-dialog.asd-batch {
            --fp-surface: #fff; --fp-surface-muted: #f7f8fa; --fp-ink: #172033;
            --fp-muted: #506077; --fp-line: #dce3ed; --fp-action: #172033; --fp-on-action: #fff;
            --fp-primary: #2166ad; --fp-danger: #b42318; --fp-warning: #925715;
            color-scheme: light only;
            color: var(--fp-ink); background: var(--fp-surface); border-color: var(--fp-line);
        }
        #auto-submit-dialog.asd-batch :is(.asd-header,.asd-footer,.asd-result,#asd-minimized-bar) {
            background:var(--fp-surface) !important;color:var(--fp-ink);border-color:var(--fp-line) !important;
        }
        #auto-submit-dialog.asd-batch #asd-minimized-bar span {color:var(--fp-ink) !important;}
        #auto-submit-dialog.asd-batch :is(.asd-grid,.asd-images,.asd-info-content,.asd-batch-paper) {
            background:var(--fp-surface-muted);border-color:var(--fp-line);color:var(--fp-ink);
        }
        #auto-submit-dialog.asd-batch :is(.asd-info-label,.asd-score-label,.asd-md-content,#asd-heading small,.asd-batch-basis,.asd-batch-numbers) {
            color:var(--fp-muted) !important;
        }
        #auto-submit-dialog.asd-batch :is(.asd-score-num,.asd-countdown-num) {color:var(--fp-ink);}
        #auto-submit-dialog.asd-batch :is(.ring-fill,#countdown-ring-fill) {stroke:var(--fp-primary);}
        #auto-submit-dialog.asd-batch :is(.ring-bg,.asd-countdown-ring circle:first-child) {stroke:var(--fp-line);}
        #auto-submit-dialog.asd-batch :is(.asd-confirm-btn,#restore-btn) {background:var(--fp-action) !important;color:var(--fp-on-action) !important;}
        #auto-submit-dialog.asd-batch :is(.asd-cancel-btn,#minimize-btn,#minimized-cancel-btn,.fp-embedded-more) {
            background:var(--fp-surface) !important;color:var(--fp-ink) !important;border-color:var(--fp-line) !important;
        }
        #auto-submit-dialog.asd-batch :is(button,input):focus-visible {outline:2px solid var(--fp-primary);outline-offset:2px;}
        #auto-submit-dialog.asd-batch button:disabled {opacity:.54;cursor:default;transform:none;box-shadow:none;}
        #auto-submit-dialog.asd-batch .asd-header {gap:8px 12px;}
        #auto-submit-dialog.asd-batch {z-index:2147483645 !important;}
        body:has(> .toast-notification.show) #auto-submit-dialog.asd-batch {
            max-height:min(90vh,calc(100dvh - 184px)) !important;
        }
        #auto-submit-dialog.asd-batch .asd-window-controls {order:1;flex:none;}
        #auto-submit-dialog.asd-batch .asd-window-controls button {display:grid;place-items:center;width:36px;height:36px;border-radius:7px;padding:0;}
        #auto-submit-dialog.asd-batch #minimize-btn {width:36px !important;height:36px !important;}
        #auto-submit-dialog.asd-batch #asd-batch-settings svg {width:18px;height:18px;}
        #auto-submit-dialog.asd-batch .asd-batch-navigation {display:flex;align-items:center;gap:6px;}
        #auto-submit-dialog.asd-batch .asd-batch-navigation button,
        #auto-submit-dialog.asd-batch .asd-batch-select-actions button,
        #auto-submit-dialog.asd-batch .asd-batch-paper-actions button {
            padding:6px 10px;min-height:36px;border-radius:7px;border:1px solid var(--fp-line);font-size:13px;font-weight:600;
        }
        .asd-batch-summary-actions {display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:5px 12px;}
        .asd-batch-distribution {color:var(--fp-muted);font-size:13px;}
        .asd-batch-select-actions,.asd-batch-paper-actions {display:flex;flex-wrap:wrap;gap:6px;}
        #auto-submit-dialog .asd-batch-receipt-actions:empty {display:none;}
        #auto-submit-dialog.asd-batch .asd-batch-status[hidden] {display:none !important;}
        @media (max-width:600px) {
            #auto-submit-dialog.asd-batch .asd-header {flex-wrap:wrap;}
            #auto-submit-dialog.asd-batch .asd-batch-navigation {order:2;width:100%;}
        }

        #auto-submit-dialog.asd-batch #asd-heading {display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;}
        #auto-submit-dialog.asd-batch #asd-heading:focus {outline:none;}
        #auto-submit-dialog.asd-batch #asd-heading small {font-size:12px;font-weight:600;}
        #auto-submit-dialog.asd-batch .asd-buttons {width:100%;min-width:0;}
        #auto-submit-dialog.asd-batch .asd-buttons button {padding-inline:12px;}
        #auto-submit-dialog.asd-batch .asd-batch-overview {grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr);}
        .asd-batch-summary {padding:12px 22px 8px;display:grid;gap:8px;}
        .asd-batch-progress-line {display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:5px 12px;font-size:13px;}
        .asd-batch-question {font-weight:650;}
        .asd-batch-summary progress {width:100%;height:8px;accent-color:var(--fp-primary);}
        .asd-batch-status,.asd-batch-detail-status {border:1px solid var(--fp-line);border-radius:8px;padding:9px 12px;font-size:13px;}
        .asd-batch-papers {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));
            align-content:start;gap:6px 9px;list-style:none;margin:0;padding:4px 22px 14px;overflow:auto;overscroll-behavior:contain;}
        .asd-batch-paper {display:flex;align-items:stretch;gap:4px;border:1px solid var(--fp-line);border-radius:9px;}
        .asd-batch-current {outline:2px solid var(--fp-primary);outline-offset:-2px;}
        .asd-batch-choice {display:grid;place-items:center;min-width:36px;min-height:40px;cursor:pointer;}
        .asd-batch-choice input {accent-color:var(--fp-primary);width:16px;height:16px;cursor:inherit;margin:0;}
        #auto-submit-dialog.asd-batch .asd-batch-detail {
            display:grid;flex:1 1 auto !important;grid-template-columns:92px minmax(0,1fr) auto;align-items:center;gap:10px;
            min-width:0;width:100%;min-height:48px;text-align:start;border:0;background:transparent;color:var(--fp-ink);
            padding:6px 10px 6px 0;white-space:normal !important;
        }
        .asd-batch-detail img {width:92px;height:40px;object-fit:contain;background:#fff;border:1px solid var(--fp-line);border-radius:5px;}
        .asd-batch-paper-copy {display:grid;gap:3px;min-width:0;}
        .asd-batch-paper-heading {display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;font-size:13px;}
        .asd-batch-badge {font-size:12px;color:var(--fp-muted);}
        [data-status="unknown"] .asd-batch-badge,[data-status="review"] .asd-batch-badge {color:var(--fp-warning);}
        [data-status="failed"] .asd-batch-badge {color:var(--fp-danger);}
        .asd-batch-basis {font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .asd-batch-points {color:var(--fp-ink);font-weight:650;font-size:13px;white-space:nowrap;}
        #auto-submit-dialog.asd-batch .asd-batch-result .asd-result {min-height:0;overscroll-behavior:contain;}
        #auto-submit-dialog.asd-batch .asd-batch-result .asd-score-wrap :not(svg,circle) {color:var(--fp-ink);}
        .asd-batch-receipt-actions {display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;}
        #auto-submit-dialog .asd-batch-receipt-actions button {padding:8px 12px;border:1px solid var(--fp-line);border-radius:7px;min-height:44px;}
        @media (pointer:coarse) { .asd-batch-choice {min-width:44px;min-height:44px;} }
        @media (max-width:600px) {
            .asd-batch-summary {padding-inline:12px;}
            .asd-batch-papers {padding-inline:12px;}
            #auto-submit-dialog.asd-batch .asd-header,#auto-submit-dialog.asd-batch .asd-footer {padding:10px 12px;}
            #auto-submit-dialog.asd-batch .asd-footer {flex-wrap:wrap;}
            #auto-submit-dialog.asd-batch .asd-batch-detail {grid-template-columns:68px minmax(0,1fr) auto;gap:7px;}
            .asd-batch-detail img {width:68px;}
        }
        @media (max-width:760px) {
            #auto-submit-dialog.asd-batch .asd-batch-result {display:flex !important;flex-direction:column;overflow:auto;}
            #auto-submit-dialog.asd-batch .asd-batch-result :is(.asd-images,.asd-result) {max-height:none;flex-shrink:0;}
        }
        `;

    dialog.prepend(style);
}

function focusMultiPaperCard(paper, previous) {
    if (previous?.paper === paper && previous.mark.isConnected) return previous;
    previous?.mark.remove();
    if (previous) previous.paper.removeAttribute('data-ai-current-paper');
    if (!paper?.isConnected) return null;
    const doc = paper.ownerDocument;
    if (!doc.getElementById('ai-grading-current-paper-style')) {
        const style = doc.createElement('style');
        style.id = 'ai-grading-current-paper-style';
        style.textContent = `
            [data-ai-current-paper] {outline:3px solid var(--fp-primary,#2166ad);outline-offset:-3px;}
            [data-ai-current-paper="anchor"] {position:relative;}
            .ai-current-paper-label {position:absolute;inset-block-start:3px;inset-inline-end:3px;z-index:1;
                pointer-events:none;background:var(--fp-primary,#2166ad);color:var(--fp-on-action,#fff);border-radius:5px;
                padding:3px 7px;font:600 12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}
        `;
        doc.head.append(style);
    }
    const mark = doc.createElement('span');
    mark.className = 'ai-current-paper-label';
    mark.textContent = '当前批阅';
    mark.setAttribute('aria-hidden', 'true');
    paper.setAttribute('data-ai-current-paper', doc.defaultView.getComputedStyle(paper).position === 'static' ? 'anchor' : '');
    paper.append(mark);
    return { mark, paper };
}

async function openMultiPaperReview(adapter) {
    if (!adapter?.isMultiPaperMode?.() || openingMultiPaperReview) return;
    if (activeMultiPaperReview?.show(adapter)) return;
    activeMultiPaperReview?.dispose();

    const snapshot = adapter.readMultiPaperSnapshot?.();
    if (!snapshot?.papers.length || !adapter.submitMultiPaperGroup) {
        showToast(adapter.getMultiPaperWaitingMessage?.() || '请等待本题答卷和评分板就绪');
        return;
    }
    const preset = PresetManager.getCurrentConfig();
    const units = multiPaperUnits(snapshot);
    const savedUnits = preset.scoring?.units || [];
    const configured = !savedUnits.length && units.length === 1 ? [{
        label: units[0].label, maxScore: PresetManager.getMaxScore(), roundStep: preset.scoring?.roundStep || units[0].step
    }] : savedUnits;
    if (PresetManager.getMaxScore() !== snapshot.maxScore || configured.length !== units.length ||
        configured.some((unit, index) => Number(unit.maxScore) !== units[index].maxScore)) {
        showToast(`请读取当前题分值并保存。题块 ${snapshot.question} 满分 ${snapshot.maxScore} 分`);
        openSettingsPanel();
        switchSettingsPage('grading');
        document.getElementById('btn-detect-inputs')?.focus();
        return;
    }
    let config;
    try {
        config = JSON.parse(JSON.stringify(PresetManager.getActiveCallConfig()));
    } catch (error) {
        showToast(gradingFailureMessage(error, '请在设置中核对评分方案和模型'));
        openSettingsPanel();
        return;
    }
    if ((!config.apiKey && !config.officialAccountId) || !extractFieldText(preset.answer).trim() ||
        !extractFieldText(preset.rubric).trim() || !PresetManager.validateScoringUnits().valid) {
        showToast('请在设置中核对参考答案、评分标准和模型');
        openSettingsPanel();
        return;
    }

    const pageUrl = window.location.href;
    openingMultiPaperReview = true;
    let startError;
    try {
        const warning = typeof ScoreCalculator !== 'undefined' &&
            ScoreCalculator.rubricWarning?.(extractFieldText(preset.rubric), { ...preset.scoring, units: configured });
        if (warning) {
            const revision = gradingSettingsRevision();
            const proceed = await showConfirmModal(warning + ' 确定按当前步长继续批改吗？取消可返回设置。');
            if (window.location.href !== pageUrl || revision !== gradingSettingsRevision()) return;
            if (!proceed) {
                openSettingsPanel();
                switchSettingsPage('grading');
                return;
            }
        }
        startError = await adapter.prepareMultiPaper?.();
        if (!startError && config.officialApiLine) await refreshOfficialModelAccess();
    } catch (error) {
        startError = gradingFailureMessage(error, '暂时无法读取答卷和评分板');
    } finally {
        openingMultiPaperReview = false;
    }
    if (window.location.href !== pageUrl || document.getElementById('ai-settings-overlay')?.style.pointerEvents === 'auto') return;
    const ready = adapter.readMultiPaperSnapshot();
    if (!ready || ready.taskKey !== snapshot.taskKey) {
        showToast(startError || '请等待本题答卷和评分板就绪');
        return;
    }
    const configuredScoring = (settings, scoringUnits) => ({ ...settings, maxScore: ready.maxScore,
        units: scoringUnits.map((unit, index) => ({ ...unit, label: units.length > 1 ? units[index].label : unit.label })) });
    config.workflowSnapshot = preset.workflowId ? (PresetManager.getGradingWorkflow?.(preset) ?? WorkflowManager.getWorkflow(preset.workflowId)) : null;
    config.scoring = configuredScoring(config.scoring, configured);
    config.settingsRevision = gradingSettingsRevision();
    let catalogRevision = readOfficialModelCache().revision;
    const presetName = PresetManager.data.active;
    const configMatches = () => presetName === PresetManager.data.active &&
        taskIdentifier === PresetManager.getTaskIdentifier();
    const forcedTrial = adapter.requiresGradingConfirmation?.();
    let mode = forcedTrial ? 'trial' :
        (MULTI_PAPER_MODES[preset.gradingMode] ? preset.gradingMode : 'normal');
    let pendingMode, committedMode;
    const taskIdentifier = PresetManager.getTaskIdentifier();
    window.aiGradingState.gradingMode = mode;
    const receipts = createMultiPaperReceipts(ready.taskKey, window.sessionStorage);
    const excluded = new Set();
    let settingsProblem = '';
    const pendingReviewIds = new Map();
    let pendingReviewWrites = Promise.resolve();
    let marker, dialog, mountedOverview, mountedRow, poll, activeKey, pendingFocusKey, nextFocusId;
    let minimized = false, correcting = false, disposed = false, submitting = false;
    let finished = false;
    let notice = startError || '';
    let resumeTimer, resumeAttempts = 0;
    let countdownEnd = null, countdownSeconds = 0, nextBatchWait, restCount = 0, resting = false;
    const quota = () => {
        const progress = window.aiGradingState.batchProgress;
        return progress.enabled && !progress.limitExempt && progress.targetCount > 0 ?
            Math.max(0, progress.targetCount - progress.currentCount) : Infinity;
    };
    const read = () => configMatches() && pageUrl === window.location.href ? adapter.readMultiPaperSnapshot() : null;

    function preservePendingReview(row) {
        const result = row.result;
        if (!isAnswerReviewEnabled(config) || result?.answerStatus !== 'unreadable' || !result.images?.length) return;
        const isCurrent = () => {
            const current = review.view().rows.find(paper => paper.key === row.key);
            return !disposed && current?.status === 'review' && current.result === result &&
                read()?.papers.some(paper => paper.key === row.key && paper.revision === row.revision);
        };
        const validate = () => {
            if (!isCurrent()) throw new Error('答卷状态已变更');
        };
        pendingReviewWrites = pendingReviewWrites.then(async () => {
            if (!isCurrent()) return;
            const context = { adapter, taskId: taskIdentifier, paperId: row.key, pageUrl, presetName,
                configuration: config, gradingMode: mode, base64DataArray: result.images, imageUrls: row.imageUrls };
            const id = await HistoryManager.savePendingReview(context,
                { score: result.aiScore, comment: result.comment, studentAnswer: result.studentAnswer, _sections: result.scoringDetails,
                    gradingModel: result.gradingModel, dualEval: result.dualEval },
                validate, validate);
            pendingReviewIds.set(row.key, id);
        }).catch(error => {
            if (!isCurrent()) return;
            console.warn('[待复核] 同屏答卷保存失败:', error);
            row.message = '待复核记录暂未保存，请在此核对原卷';
            render(review.view());
        });
    }

    async function saveHistory(rows) {
        let failed = false;
        let added = 0;
        for (const row of rows) {
            if (!Number.isFinite(row.score)) continue;
            const answer = row.result || {};
            const batchPaper = JSON.stringify([ready.taskKey, row.key]);
            if (HistoryManager.records?.some(record => record.batchPaper === batchPaper)) continue;
            const saved = await HistoryManager.add({
                questionLabel: ready.question, scoringSnapshot: answer.scoringSnapshot,
                batchPaper, presetName, taskIdentifier, pageUrl, gradingMode: mode, outputMode: getGradingOutputMode(config),
                scriptVersion: SCRIPT_CONFIG.VERSION, imageUrls: row.imageUrls || [], imageBase64s: answer.images || [],
                studentAnswer: answer.studentAnswer || '', answerStatus: answer.answerStatus || 'unknown',
                aiScore: answer.aiScore ?? row.score, aiComment: answer.comment || answer.basis || '',
                finalScore: row.score, subScores: multiPaperSubScores(row, units),
                isCorrected: answer.correction?.isCorrected || false, correctionReason: answer.correction?.correctionReason || '',
                dualEval: answer.dualEval || null, gradingModel: answer.dualEval ? null : answer.gradingModel, isBlankCard: !!answer.blank,
                durationMs: row.startedAt && config.humanPacing?.recordDuration !== false ? Date.now() - row.startedAt : null,
                pacingDelayMs: row.pacingDelayMs || 0
            });
            if (answer.blank) window.aiGradingState.blankDetection.blankCount++;
            if (!saved) failed = true;
            const pendingId = pendingReviewIds.get(row.key);
            if (pendingId && saved) {
                try {
                    HistoryManager.markReviewed(pendingId);
                    pendingReviewIds.delete(row.key);
                } catch (error) {
                    console.warn('[待复核] 未能更新已提交答卷的复核状态:', error);
                }
            }
            added++;
        }
        if (added) {
            updateBatchProgress(added);
            if (mode !== 'trial') restCount += added;
        }
        if (failed) {
            notice = '分数已提交，评阅历史暂未保存';
            throw new Error(notice);
        }
    }

    async function grade(paper, signal, options) {
        if (readOfficialModelCache().revision !== catalogRevision) refreshSettings();
        if (settingsProblem) return { reviewRequired: true, message: settingsProblem };
        const gradingId = typeof DiagnosticLog !== 'undefined' && DiagnosticLog.traceId?.();
        const request = { ...config, diagnosticGradingId: gradingId,
            diagnosticScope: { taskId: taskIdentifier, preset: presetName, questionLabel: ready.question } };
        const scoringSnapshot = typeof diagnosticScoring === 'function' ? diagnosticScoring(config.scoring) : undefined;
        if (gradingId) DiagnosticLog.record('core/ui-multi-paper-review.js', '读取本卷批改配置', {
            gradingId, taskId: taskIdentifier, preset: presetName, questionLabel: ready.question, scoring: scoringSnapshot
        });
        const result = await createMultiPaperGrader(adapter, request, mode)(paper, signal, options);
        if (result) result.scoringSnapshot = scoringSnapshot;
        return result;
    }
    const reviewRetryPolicy = nextMode => {
        const policy = getRetryPolicy(config);
        return { unattended: nextMode === 'unattended',
            resumePolicy: { ...getAutoResumePolicy(config), retryPolicy: config.retryPolicy },
            retryLimit: nextMode === 'unattended' ? getUnattendedRetryLimit(config) : policy.maxRetries,
            retryDelay: Math.min(1000, policy.backoffBaseMs) };
    };

    function refreshSettings() {
        if (disposed || !configMatches()) return;
        cancelBatchResume();
        catalogRevision = readOfficialModelCache().revision;
        const latestPreset = PresetManager.getCurrentConfig();
        const latestUnits = latestPreset.scoring?.units?.length ? latestPreset.scoring.units : configured.length === 1
            ? [{ ...configured[0], maxScore: PresetManager.getMaxScore() }] : [];
        settingsProblem = '';
        try {
            if (PresetManager.getMaxScore() !== ready.maxScore || latestUnits.length !== units.length ||
                latestUnits.some((unit, index) => Number(unit.maxScore) !== units[index].maxScore)) {
                throw new Error('请先读取并保存当前题块分值');
            }
            const nextConfig = JSON.parse(JSON.stringify(PresetManager.getActiveCallConfig()));
            if ((!nextConfig.apiKey && !nextConfig.officialAccountId) ||
                !extractFieldText(latestPreset.answer).trim() || !extractFieldText(latestPreset.rubric).trim()) {
                throw new Error('请先核对参考答案、评分标准和模型');
            }
            nextConfig.scoring = configuredScoring(nextConfig.scoring, latestUnits);
            nextConfig.workflowSnapshot = latestPreset.workflowId ? (PresetManager.getGradingWorkflow?.(latestPreset)
                ?? WorkflowManager.getWorkflow(latestPreset.workflowId)) : null;
            nextConfig.settingsRevision = gradingSettingsRevision();
            config = nextConfig;
        } catch (error) {
            settingsProblem = gradingFailureMessage(error, error.message);
        }
        const newMode = forcedTrial ? 'trial' : (MULTI_PAPER_MODES[latestPreset.gradingMode] ? latestPreset.gradingMode : 'normal');
        if (newMode !== mode) pendingMode = null;
        mode = newMode;
        window.aiGradingState.gradingMode = mode;
        review.setRetryPolicy(reviewRetryPolicy(mode));
        cancelCountdown();
        render(review.view());
    }

    function commitNextMode(state) {
        if (!pendingMode || !state.rows.length || state.rows.some(row => row.status !== 'saved')) return;
        const nextMode = pendingMode;
        pendingMode = null;
        if (applyNextGradingMode(nextMode, presetName, adapter, taskIdentifier)) {
            committedMode = nextMode;
        }
        closeDialog();
    }

    function prepareNextBatch() {
        if (resting) return false;
        if (restCount && config.humanPacing?.enabled && config.humanPacing.rest?.enabled) {
            resting = true;
            const count = restCount;
            restCount = 0;
            void pacingRestIfNeeded(count, () => !disposed && !review.view().paused)
                .catch(error => console.warn('[批改节奏] 休息已结束', error))
                .finally(() => { resting = false; });
            return false;
        }
        if (!committedMode) return true;
        committedMode = null;
        refreshSettings();
        closeDialog();
        return true;
    }
    let telemetry;
    const counted = new Map();
    let trackedOffset;
    const review = createMultiPaperReview({
        readSnapshot: read, grade, receipts,
        submitIndividually: adapter.submitMultiPapersIndividually === true,
        onSaved: saveHistory, onReview: preservePendingReview, startPaused: !!startError,
        ...reviewRetryPolicy(mode),
        submitGroup: group => adapter.submitMultiPaperGroup(group),
        onError(error) { console.warn('[阅卷] 同屏批改异常', error); },
        onChange: render
    });
    if (!review) {
        showToast('请核对本题的满分和给分档位');
        return;
    }

    if (typeof GradingTelemetry !== 'undefined') {
        telemetry = GradingTelemetry.start(adapter, config, config.workflowSnapshot, mode, ready.papers.length, undefined,
            { presetName, question: ready.question, units: config.scoring.units });
    }

    function selectedRows(state) {
        return state.rows.filter(row => row.status === 'ready' && !excluded.has(row.key)).slice(0, quota());
    }

    function updateMarker(state) {
        const blocked = correcting || state.paused || state.submitting || submitting || finished;
        const target = blocked ? null : state.rows.find(row => row.key === activeKey) ||
            state.rows.find(row => ['review', 'failed', 'unknown'].includes(row.status)) ||
            state.rows.find(row => row.status === 'scoring');
        const element = target && !['saved', 'stale'].includes(target.status) ?
            read()?.papers.find(paper => paper.key === target.key && paper.revision === target.revision)?.element : null;
        marker = focusMultiPaperCard(element, marker);
        return target?.key;
    }

    function closeDialog() {
        if (dialog) destroySubmitDialog(dialog);
        dialog = null;
        mountedRow = mountedOverview = null;
    }

    function cancel() {
        if (submitting) return;
        dispose();
        document.querySelector('.ai-grade-btn')?.focus();
        showToast('已取消本次批改');
    }

    function dispose() {
        disposed = true;
        cancelBatchResume();
        telemetry?.stop();
        clearInterval(poll);
        marker = focusMultiPaperCard(null, marker);
        closeDialog();
        if (correcting) document.getElementById('cor-close-btn')?.click();
        review.stop();
        if (activeMultiPaperReview?.review === review) activeMultiPaperReview = undefined;
    }

    function choose(key, focusId) {
        activeKey = key;
        nextFocusId = focusId;
        render(review.view());
    }

    function toggle(key, checked) {
        if (checked) excluded.delete(key);
        else excluded.add(key);
        render(review.view());
    }

    function selectAll(checked) {
        for (const row of review.view().rows) if (row.status === 'ready') {
            if (checked) excluded.delete(row.key);
            else excluded.add(row.key);
        }
        render(review.view());
    }

    function cancelCountdown() { countdownEnd = null; }

    function delaySeconds() {
        const pace = config.humanPacing;
        if (pace?.enabled) {
            const range = mode === 'unattended' ? pace.unattendedDelay : pace.normalDelay;
            const min = Math.max(0, Math.floor(range?.min ?? (mode === 'unattended' ? 0 : 5)));
            const max = Math.max(min, Math.floor(range?.max ?? (mode === 'unattended' ? 8 : 15)));
            return min + Math.floor(Math.random() * (max - min + 1));
        }
        return mode === 'unattended' ? 1 : 5;
    }

    function cancelBatchResume() {
        if (resumeTimer === undefined) return false;
        clearTimeout(resumeTimer);
        resumeTimer = undefined;
        notice = '已暂停';
        return true;
    }

    function pauseBlockedBatch(message, prepareRetries = 0) {
        const policy = getAutoResumePolicy(config);
        const canContinue = () => !disposed && !finished && !correcting && !settingsProblem && !isGradingSettingsOpen()
            && configMatches() && pageUrl === window.location.href && quota() > 0 && !review.view().needsVerification
            && !review.view().rows.some(row => row.status === 'stale');
        notice = message;
        if ((prepareRetries || (policy.enabled && resumeAttempts < policy.limit)) && canContinue() && resumeTimer === undefined) {
            if (prepareRetries) notice += '，正在重试…';
            else {
                resumeAttempts++;
                notice += `。${policy.seconds} 秒后自动继续（${resumeAttempts}/${policy.limit}）`;
            }
            resumeTimer = setTimeout(async () => {
                if (!cancelBatchResume() || !canContinue() || !review.view().paused) return;
                try { await resume(); }
                catch (_) { notice = '暂时无法读取当前答卷'; }
                if (canContinue() && review.view().paused) pauseBlockedBatch(notice, Math.max(0, prepareRetries - 1));
            }, prepareRetries ? reviewRetryPolicy(mode).retryDelay : policy.seconds * 1000);
        }
        review.setPaused(true);
    }

    async function submit() {
        const state = review.view();
        if (submitting || disposed || correcting || settingsProblem || isGradingSettingsOpen()) return;
        const keys = selectedRows(state).map(row => row.key);
        if (!keys.length) return;
        const plan = review.prepareConfirmation(keys);
        const pacingDelayMs = config.humanPacing?.enabled && countdownEnd !== null
            ? Math.min(countdownSeconds * 1000, Math.max(0, Date.now() - countdownEnd + countdownSeconds * 1000))
            : 0;
        cancelCountdown();
        if (!plan) {
            if (!state.paused) pauseBlockedBatch(read()?.startError || '请核对当前答卷和评分板后继续', reviewRetryPolicy(mode).retryLimit);
            return;
        }
        submitting = true;
        marker = focusMultiPaperCard(null, marker);
        try {
            const status = await review.submit(plan, pacingDelayMs);
            if (disposed) return;
            commitNextMode(review.view());
            if (status === 'unknown') {
                notice = '部分提交结果待确认。请先查看懂你的“阅卷历史”，再确认对应答卷的结果。';
                if (adapter.id !== 'dongni') notice = '部分提交结果待确认。请先查看阅卷平台的提交记录。';
                review.setPaused(true);
            } else if (status === 'blocked') {
                if (!review.view().paused) pauseBlockedBatch(notice || read()?.startError || '答卷或评分板已变化，请核对后继续');
            } else {
                resumeAttempts = 0;
                notice = '';
                activeKey = null;
                if (mode === 'trial' && review.view().paused) review.setPaused(false);
                if (quota() === 0) notice = '已达到本次批改份数';
            }
        } finally {
            submitting = false;
            if (!disposed) render(review.view());
        }
    }

    async function resume() {
        if (submitting || finished || quota() === 0) return;
        notice = await adapter.prepareMultiPaper?.() || read()?.startError || '';
        if (disposed || !configMatches() || correcting || isGradingSettingsOpen() || !review.view().paused) return;
        if (notice) {
            render(review.view());
            return;
        }
        activeKey = null;
        review.setPaused(false);
        if (!review.view().rows.length) review.addVisiblePapers(quota());
    }

    async function reconcile(row, saved) {
        if (disposed || !configMatches()) return;
        if (await review.reconcile(row.key, saved)) {
            activeKey = null;
            notice = saved ? '已登记原站的提交结果' : '可重新核对和提交这份答卷';
            if (saved) commitNextMode(review.view());
        } else notice = '请打开对应答卷后再确认';
        render(review.view());
    }

    function retry(row, skipBlank = false) {
        if (submitting) return;
        cancelCountdown();
        if (!review.retry(row.key, { skipBlank })) {
            notice = '请核对原卷后再重试';
            render(review.view());
        }
    }

    async function markBlank(row) {
        if (submitting) return;
        cancelCountdown();
        review.setPaused(true);
        const images = row.result?.images || [];
        try {
            if (!BlankDetector.hasReference() && images.length) {
                const ratios = (await BlankDetector.calcBatchRatios(images)).filter(value => !value.skipped);
                if (disposed || !configMatches()) return;
                if (ratios.length === images.length) BlankDetector.saveReference(ratios.map(v => v.ratio), ratios.map(v => v.threshold));
            }
        } catch (error) { console.warn('[阅卷] 空白卡范本保存失败', error); }
        if (disposed) return;
        if (!review.setScore(row.key, units.map(() => 0), {
            blank: true, comment: '空白答题卡，手动标记', studentAnswer: '空白答题卡', answerStatus: 'blank',
            scoringDetails: { '评分依据': '教师标记为空白卡' }, basis: '教师标记为空白卡'
        })) notice = '当前答卷无法登记为 0 分，请核对评分板';
        else notice = '已标记为空白卡，等待提交';
        render(review.view());
    }

    function correct(row) {
        if (submitting || correcting) return;
        cancelCountdown();
        correcting = true;
        review.setPaused(true);
        closeDialog();
        const answer = row.result || {};
        const reopen = () => { correcting = false; if (!disposed) render(review.view()); };
        showCorrectionPanel({
            score: row.score ?? answer.aiScore ?? null, comment: answer.comment || answer.basis || '',
            studentAnswer: answer.studentAnswer || '', imageUrls: row.imageUrls, base64DataArray: answer.images || [],
            config, callConfig: config, subScores: units.length > 1 ? multiPaperSubScores(row, units) : null,
            onAccept(total, correction) {
                if (!disposed && configMatches()) {
                    const scores = correction.correctedSubScores?.map(unit => unit.score) || [total];
                    const scoreError = multiPaperScoreError(scores, review.view().rules.units);
                    if (scoreError) notice = scoreError;
                    else if (review.setScore(row.key, scores, { correction, blank: answer.blank && total === 0 })) {
                        saveGradingPromptCorrection(correction);
                        refreshSettings();
                        notice = '已更新这份答卷的分数，等待提交';
                    } else notice = '当前答卷已变化，请核对原卷';
                }
                reopen();
            },
            onCancel: reopen
        });
    }

    function mount(node, row) {
        styleMultiPaperDialog(node);
        node.setAttribute('role', 'dialog');
        node.setAttribute('aria-modal', 'true');
        node.setAttribute('aria-labelledby', 'asd-heading');
        const heading = node.querySelector('#asd-heading');
        heading.tabIndex = -1;
        let nextModeControl;
        let modeBadge;
        if (!forcedTrial && !review.view().rows.every(paper => paper.status === 'saved')) {
            nextModeControl = mountNextGradingMode(node, mode, 'batch', () => pendingMode, nextMode => {
                if (!submitting && !review.view().submitting) pendingMode = nextMode;
            });
        } else {
            modeBadge = document.createElement('small');
            modeBadge.className = 'asd-current-mode';
            modeBadge.textContent = MULTI_PAPER_MODES[mode];
            heading.append(modeBadge);
        }
        const windowControls = node.querySelector('.asd-window-controls');
        const settings = multiPaperButton('asd-batch-settings', '', () => {
            openSettingsPanel();
            switchSettingsPage('grading');
        });
        settings.setAttribute('aria-label', '批改设置');
        settings.dataset.fpTooltip = '批改设置';
        const gear = document.querySelector('.ai-settings-btn svg')?.cloneNode(true);
        if (gear) settings.append(gear);
        else settings.textContent = '设置';
        windowControls.prepend(settings);
        if (row) {
            const nearby = review.view().rows;
            const position = nearby.findIndex(item => item.key === row.key);
            const navigation = document.createElement('nav');
            navigation.className = 'asd-batch-navigation';
            navigation.setAttribute('aria-label', '浏览本屏答卷');
            const back = multiPaperButton('asd-batch-back', '← 返回总览', () => { pendingFocusKey = row.key; choose(null); });
            const previous = multiPaperButton('asd-batch-previous', '上一份', () => choose(nearby[position - 1].key, 'asd-batch-previous'));
            const next = multiPaperButton('asd-batch-next', '下一份', () => choose(nearby[position + 1].key, 'asd-batch-next'));
            previous.disabled = position < 1;
            next.disabled = position < 0 || position === nearby.length - 1;
            navigation.append(back, previous, next);
            heading.after(navigation);
        }

        const grid = node.querySelector('.asd-grid');
        let status;
        if (!row) mountedOverview = mountMultiPaperOverview(grid, choose, toggle, selectAll);
        else {
            grid.classList.add('asd-batch-result');
            status = document.createElement('div');
            status.className = 'asd-batch-detail-status';
            status.setAttribute('role', 'status');
            grid.querySelector('.asd-result').prepend(status);
        }
        const confirm = node.querySelector('#confirm-submit-btn');
        const actions = node.querySelector('.asd-secondary-actions');
        actions.replaceChildren(multiPaperButton('cancel-submit-btn', '取消', cancel));
        const controls = [];
        const add = (container, id, label, action) => {
            const control = multiPaperButton(id, label, action);
            controls.push(control);
            container.append(control);
            return control;
        };
        const stateActions = document.createElement('div');
        stateActions.className = 'asd-batch-receipt-actions';
        if (row) status.after(stateActions);
        else grid.querySelector('.asd-batch-summary').append(stateActions);
        const continueOrCancel = () => {
            if (cancelBatchResume()) { render(review.view()); return; }
            resumeAttempts = 0;
            void resume();
        };
        const pause = add(actions, 'pause-cancel-btn', '暂停', () => {
            if (review.view().paused) continueOrCancel();
            else { cancelCountdown(); review.setPaused(true); }
        });
        const trialResume = multiPaperButton('asd-batch-resume', '继续', continueOrCancel);
        const rowActions = document.createElement('div');
        rowActions.className = 'asd-batch-paper-actions';
        if (row && ['ready', 'review', 'failed'].includes(row.status)) {
            add(actions, 'correction-btn', '分数有误', () => correct(row));
            add(rowActions, 'asd-batch-retry', '重试评分', () => retry(row));
            if (row.result?.blank) add(rowActions, 'not-blank-btn', '这不是空白卡', () => retry(row, true));
            else add(rowActions, 'mark-blank-btn', '标记为空白卡', () => markBlank(row));
            status.after(rowActions);
        }
        if (row?.status === 'unknown') {
            rowActions.classList.add('asd-batch-receipt-actions');
            rowActions.append(
                multiPaperButton('asd-batch-mark-saved', '原站已入账', () => reconcile(row, true)),
                multiPaperButton('asd-batch-unlock', '已核对，解锁重评', () => reconcile(row, false))
            );
            status.after(rowActions);
        }
        const clearLegacy = multiPaperButton('asd-batch-unlock-previous', '已核对原站阅卷记录，解锁继续', () => {
            try {
                receipts.clearLegacy();
                notice = '';
                render(review.view());
            } catch (error) { showToast('暂时无法更新提交确认，请重试'); }
        });

        confirm.onclick = submit;
        const countdown = node.querySelector('.asd-countdown');
        countdown.outerHTML = submitCountdownMarkup(0);
        const ring = node.querySelector('#countdown-display');
        const ringNumber = node.querySelector('#countdown-number');
        const fill = node.querySelector('#countdown-ring-fill');
        const secondary = FivePlusOneEmbeddedUI.enhanceToolbar(actions, { textLabels: true, moreLabel: '更多批改操作' });
        const cleanupDrag = node.cleanupListeners;
        node.cleanupListeners = () => {
            secondary.destroy();
            cleanupDrag?.();
        };
        node.addEventListener('keydown', event => {
            if (event.key === 'Escape' && !event.defaultPrevented && !event.target.closest('.fp-embedded-toolbar-menu')) {
                event.preventDefault();
                if (activeKey) choose(null);
                else if (!submitting && !review.view().submitting) cancel();
            }
            if (event.key !== 'Tab' || minimized) return;
            const focusables = [...node.querySelectorAll('button:not(:disabled),input:not(:disabled)')]
                .filter(element => element.getClientRects().length);
            if (!focusables.length) return;
            if (event.shiftKey && document.activeElement === focusables[0]) {
                event.preventDefault();
                focusables.at(-1).focus();
            } else if (!event.shiftKey && document.activeElement === focusables.at(-1)) {
                event.preventDefault();
                focusables[0].focus();
            }
        });
        node.updateBatchView = (state, selected, message, active, groups) => {
            mountedOverview?.(state, selected, message, active, groups);
            if (modeBadge && modeBadge.textContent !== MULTI_PAPER_MODES[mode]) modeBadge.textContent = MULTI_PAPER_MODES[mode];
            if (status) {
                status.textContent = row.status === 'unknown' ?
                    '请先到阅卷平台的阅卷历史核对这份答卷。确认已入账可登记结果，确认未入账可解锁重评。' :
                    (row.message || message || MULTI_PAPER_STATUS[row.status]);
            }
            node.querySelector('#asd-minimized-score').textContent = '已评 ' +
                state.rows.filter(paper => !['queued', 'scoring'].includes(paper.status)).length + '/' + state.rows.length;
            const platform = read();
            const completeBatch = !state.submitTogether || (selected.size === platform?.papers.length && !state.needsVerification);
            confirm.textContent = state.submitting ? '提交中…' : state.submitTogether ? `整批提交 ${state.rows.length} 份` : mode === 'trial'
                ? `提交已选 ${selected.size} 份`
                : selected.size ? `立即提交 ${selected.size} 份` : '立即提交';
            if (groups) confirm.setAttribute('aria-label', confirm.textContent + '，' + groups);
            else confirm.removeAttribute('aria-label');
            confirm.disabled = !!settingsProblem || state.submitting || submitting || !selected.size || !completeBatch || receipts.legacy() || !platform?.submissionReady;
            if (nextModeControl) {
                nextModeControl.setGradingMode(mode);
                for (const button of nextModeControl.children) button.disabled = state.submitting || submitting;
            }
            const canResume = state.paused && !finished && quota() !== 0;
            for (const button of controls) button.disabled = state.submitting || submitting;
            const relevantActions = [mode === 'trial' && canResume ? trialResume : null,
                !row && receipts.legacy() ? clearLegacy : null].filter(Boolean);
            if (relevantActions.length !== stateActions.children.length ||
                relevantActions.some((button, index) => button !== stateActions.children[index])) {
                stateActions.replaceChildren(...relevantActions);
            }
            pause.hidden = mode === 'trial';
            const resumeLabel = resumeTimer === undefined ? '继续' : '取消自动继续';
            trialResume.textContent = resumeLabel;
            trialResume.setAttribute('aria-label', resumeLabel);
            if (!pause.hidden) {
                pause.textContent = state.paused ? resumeLabel : '暂停';
                pause.disabled ||= state.paused && !canResume;
                pause.setAttribute('aria-label', pause.textContent);
                if (pause.dataset.fpMenuLabel) pause.dataset.fpMenuLabel = pause.textContent;
            }
            ring.style.setProperty('display', countdownEnd == null ? 'none' : '', countdownEnd == null ? 'important' : '');
            if (countdownEnd != null) {
                const remaining = Math.max(0, countdownEnd - Date.now());
                const seconds = Math.ceil(remaining / 1000);
                ringNumber.textContent = seconds;
                ring.setAttribute('aria-label', `${seconds} 秒后提交`);
                fill.style.strokeDashoffset = String(100.53 * (1 - Math.min(1, remaining / (countdownSeconds * 1000 || 1))));
            }
        };
    }

    function render(state) {
        if (disposed) return;
        if (telemetry && !state.stopped) {
            if (trackedOffset !== state.offset) {
                counted.clear();
                trackedOffset = state.offset;
            }
            telemetry.update(config, config.workflowSnapshot, mode, state.rows.length || ready.papers.length);
            const delta = { graded: 0, submitted: 0, failed: 0, review: 0 };
            for (const row of state.rows) {
                const fields = { ready: ['graded'], saved: ['graded', 'submitted'], failed: ['failed'], review: ['review'] }[row.status];
                if (!fields) continue;
                const observed = counted.get(row.key) || new Set();
                counted.set(row.key, observed);
                for (const field of fields) {
                    if (observed.has(field)) continue;
                    observed.add(field);
                    delta[field]++;
                }
            }
            telemetry.add(delta);
            const working = state.submitting || state.rows.some(row => row.status === 'queued' || row.status === 'scoring');
            telemetry.status(state.paused || correcting ? 'paused' : working ? 'running' : 'idle');
        }
        if (correcting) return;
        if (state.stopped) {
            dispose();
            showToast('题块或给分规则已变化，请核对后重新开始');
            return;
        }
        const target = state.rows.find(row => row.key === activeKey);
        const readyRows = selectedRows(state);
        const selected = new Set(readyRows.map(row => row.key));
        const active = updateMarker(state) || state.rows.find(row => ['unknown', 'review', 'failed'].includes(row.status))?.key;
        const anyUnsafe = state.rows.some(row => !['ready', 'saved'].includes(row.status));
        const platform = read();
        const platformReady = !!platform?.submissionReady && (!state.submitTogether || readyRows.length === platform.papers.length);
        const auto = mode !== 'trial' && !isGradingSettingsOpen() && !settingsProblem && !anyUnsafe && !state.paused && !state.needsVerification &&
            !activeKey && !submitting && !state.submitting && !finished && platformReady &&
            readyRows.length > 0 && state.rows.every(row => row.status !== 'ready' || selected.has(row.key));
        if (auto && countdownEnd === null) {
            countdownSeconds = delaySeconds();
            countdownEnd = Date.now() + countdownSeconds * 1000;
        } else if (!auto) cancelCountdown();

        const groups = new Map();
        for (const row of readyRows) {
            const key = row.scores.length > 1 ? row.scores.join(' / ') + ' 分' : row.score + ' 分';
            groups.set(key, (groups.get(key) || 0) + 1);
        }
        const distribution = [...groups].map(([label, count]) => label + ' × ' + count).join('、');
        const stalled = state.rows.some(row => ['review', 'failed', 'stale'].includes(row.status));
        const message = settingsProblem || notice || (state.needsVerification ? '请先核对阅卷平台的提交记录' :
            platform?.startError || (stalled ? '有答卷待核对，请查看对应答卷后继续' :
            state.paused ? '已暂停' : ''));
        const rowKey = target && JSON.stringify([target.key, target.status, target.score, target.scores, target.result?.blank]);
        if (isGradingSettingsOpen() && dialog?.isConnected && rowKey !== mountedRow) return;
        if (!dialog?.isConnected || (!minimized && rowKey !== mountedRow)) {
            closeDialog();
            mountedRow = rowKey;
            const answer = target?.result || {};
            dialog = showAutoSubmitDialog(target?.score ?? answer.aiScore ?? null,
                answer.comment === answer.scoringDetails?.['评分依据'] ? '' : (answer.comment || answer.basis),
                target ? multiPaperSubScores(target, units) : null, {
                    isBlankCard: answer.blank, blankRatios: answer.blankRatios, scoringDetails: answer.scoringDetails,
                    adjustments: answer.correction || target?.score !== answer.score ? null : answer.adjustments,
                    dualEval: answer.dualEval, gradingModel: answer.gradingModel, diligence: answer.diligence,
                    batchView: {
                        context: { adapter, configuration: config, imageUrls: target?.imageUrls || [], base64DataArray: answer.images || [] },
                        label: target ? (target.position ? `第 ${target.position}/${target.batchSize} 份答卷` : target.label) : '同屏答卷',
                        maxScore: ready.maxScore, mode, studentAnswer: answer.studentAnswer, mount: node => mount(node, target),
                        onCancel: cancel,
                        onMinimize: () => {
                            minimized = true;
                            dialog?.removeAttribute('aria-modal');
                        },
                        onRestore: () => {
                            minimized = false;
                            dialog?.setAttribute('aria-modal', 'true');
                            render(review.view());
                        }
                    }
                });
            const focusRow = pendingFocusKey && [...dialog.querySelectorAll('.asd-batch-detail')][state.rows.findIndex(row => row.key === pendingFocusKey)];
            pendingFocusKey = null;
            const targetControl = nextFocusId && dialog.querySelector('#' + nextFocusId + ':not(:disabled)');
            nextFocusId = undefined;
            (focusRow || targetControl || dialog.querySelector('#asd-heading'))?.focus({ preventScroll: true });
        }
        dialog.updateBatchView(state, selected, message, active, distribution);
    }

    function update() {
        if (disposed) return;
        if (pageUrl !== window.location.href || adapter !== window.__AI_MARKER_ADAPTER__) { dispose(); return; }
        if (!configMatches()) { dispose(); return; }
        const state = review.view();
        if (state.stopped) return;
        if (!submitting && !state.submitting) {
            review.refresh();
            if (!state.paused && !state.needsVerification && state.rows.length &&
                state.rows.every(row => row.status === 'saved')) {
                commitNextMode(state);
                if (adapter.isGradingTaskComplete?.()) {
                    finished = true;
                    notice = '本题已完成';
                } else if (quota() === 0) notice = '已达到本次批改份数';
                else if (state.submitTogether && read()?.papers.length > quota()) notice = quotaMessage;
                else {
                    adapter.requestNextMultiPaperBatch?.();
                    nextBatchWait ??= Date.now();
                    const delayed = Date.now() - nextBatchWait >= 8000;
                    notice = delayed ? '下一屏答卷还在加载，可以查看原站进度' : '正在加载下一屏答卷';
                    if (review.nextBatch(quota(), prepareNextBatch)) { notice = ''; nextBatchWait = undefined; }
                }
            }
        }
        render(review.view());
        if (countdownEnd != null && countdownEnd <= Date.now()) void submit();
    }

    initBatchProgress();
    const quotaMessage = '本次剩余份数不足一整批，请减少平台每批份数或切换到单评模式';
    if (ready.submitTogether && quota() > 0 && ready.papers.length > quota() && !receipts.list().length) {
        dispose();
        showToast(quotaMessage);
        return;
    }
    activeMultiPaperReview = {
        review, dispose,
        show(currentAdapter) {
            if (disposed || currentAdapter !== adapter || pageUrl !== window.location.href || !configMatches()) return false;
            if (minimized && dialog?.isConnected) dialog.querySelector('#restore-btn')?.click();
            else render(review.view());
            return true;
        },
        refreshSettings
    };
    review.addVisiblePapers(quota());
    if (startError) pauseBlockedBatch(startError, reviewRetryPolicy(mode).retryLimit);
    if (!quota() && !review.view().needsVerification) notice = '已达到本次批改份数';
    render(review.view());
    poll = setInterval(update, 200);
}
