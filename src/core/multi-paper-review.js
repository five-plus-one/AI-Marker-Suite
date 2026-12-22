function multiPaperUnits(snapshot) {
    return snapshot.units?.length ? snapshot.units : [{
        maxScore: snapshot.maxScore, label: snapshot.question, step: snapshot.step,
        allowedScores: snapshot.allowedScores, allowMaxScore: snapshot.allowMaxScore
    }];
}

function validMultiPaperScore(score, rules) {
    if (!Number.isFinite(score) || score < 0 || score > rules.maxScore) return false;
    if (rules.allowedScores?.length) return rules.allowedScores.some(value => Math.abs(value - score) < 1e-8);
    if (rules.allowMaxScore && score === rules.maxScore) return true;
    const steps = score / rules.step;
    return Math.abs(steps - Math.round(steps)) < 1e-7;
}

function multiPaperScoreError(scores, units) {
    if (scores?.length !== units.length) return '请为每个给分点填写分数';
    const index = units.findIndex((unit, i) => !validMultiPaperScore(scores[i], unit));
    if (index === -1) return '';
    const unit = units[index];
    const options = unit.allowedScores?.length
        ? '可选分值为 ' + unit.allowedScores.join('、') + ' 分'
        : '可给 0 至 ' + unit.maxScore + ' 分，间隔 ' + unit.step + ' 分';
    return (units.length > 1 ? unit.label + '：' : '') + (Number.isFinite(scores[index]) ? scores[index] + ' 分不可用，' : '请填写分数，') + options;
}

function multiPaperTotal(scores) {
    return Math.round(scores.reduce((sum, value) => sum + value, 0) * 100) / 100;
}

function createMultiPaperGrader(adapter, config, mode = 'normal') {
    const imageReview = message => ({ reviewRequired: true, retryStage: 'image', retryReason: message, message });

    return async (paper, signal, { skipBlank = false, previousReview, requestRetryBudget } = {}) => {
        const fetchImage = adapter.fetchImageAsBase64?.bind(adapter) ?? fetchImageAsBase64;
        const downloads = await Promise.allSettled(paper.imageUrls.map(async url =>
            fetchImage(url, signal, { autoRefreshOn403: false, respectGlobalPause: false })));
        if (signal.aborted) return;
        const failedIndex = downloads.findIndex(download => download.status === 'rejected');
        if (failedIndex !== -1) {
            const { reason: error } = downloads[failedIndex];
            const reason = imageDownloadError(error?.code, error?.status).message;
            return imageReview(downloads.length > 1 ? `第 ${failedIndex + 1} 张答卷图片：${reason}` : reason);
        }
        const { kept, removed } = filterUsableImagesForAI(downloads.map(download => download.value));
        if (removed.length) {
            return imageReview(removed.map(({ index, reason }) => `第 ${index + 1} 张答卷图片：${reason}`).join('；'));
        }
        if (!kept.length) return imageReview('没有可读取的答卷图片');

        const blank = config.blankDetection;
        const reference = !skipBlank && blank?.enabled ? BlankDetector.getReference() : null;
        if (reference) {
            const ratios = await BlankDetector.calcBatchRatios(kept, reference.thresholds);
            if (signal.aborted) return;
            if (BlankDetector.isBlankSheet(ratios, reference, blank.threshold).isBlank) {
                return { scores: config.scoring.units.map(() => 0), score: 0, images: kept, blank: true,
                    comment: '空白答题卡，自动判 0 分', studentAnswer: '空白答题卡', answerStatus: 'blank',
                    blankRatios: { current: ratios, reference: reference.ratios, threshold: blank.threshold } };
            }
        }

        const request = { ...config, signal, imageGateRemovedCount: 0, outputObservation: { upgraded: false },
            unattendedRetryBudget: requestRetryBudget };
        const evaluate = request.workflowSnapshot?.dualEval?.enabled ? callDualEvaluation : callAIGrading;
        let result, scoreResult, evidenceError;
        try {
            if (previousReview?.recoverOriginal && !previousReview.answerStatusChecked) {
                const blank = await checkOriginalForBlank(() =>
                    confirmStudentAnswerStatus(kept, request), signal);
                if (signal.aborted) return;
                previousReview.answerStatusChecked = true;
                if (blank) result = makeBlankGradingResult(request);
            }
            result ||= await evaluate(kept, request);
            if (signal.aborted) return;
            requireGradingAnswerResult(result, config, mode);
            scoreResult = calculateGradingResult(result, request.scoring, request.scoring.maxScore);
            requireGradingAnswerResult(result, config, mode, scoreResult);
        } catch (error) {
            if (signal.aborted) return;
            if (error?.code !== 'GRADING_EVIDENCE_REVIEW' && error?.code !== 'GRADING_SCORE_INVALID' && !error?.scoreInvalid) throw error;
            result ||= error.gradingResult;
            evidenceError = error;
        }
        const answerStatus = getGradingAnswerStatus(result);
        const scoringDetails = result?._sections;
        const record = { images: kept, studentAnswer: result?.studentAnswer, comment: result?.comment,
            aiScore: result?.score, subScores: result?.subScores, answerStatus, scoringDetails,
            basis: scoringDetails?.['评分依据'] || result?.comment, dualEval: result?.dualEval || result?._dualEval,
            gradingModel: result?.gradingModel };
        if (evidenceError) {
            const action = gradingAnswerFailureAction(config, mode, evidenceError);
            const invalidScore = evidenceError.code === 'GRADING_SCORE_INVALID' || evidenceError.scoreInvalid;
            return { ...record, reviewRequired: true, recoverOriginal: action === 'recover',
                answerStatusChecked: previousReview?.answerStatusChecked,
                retryReason: action === 'review' ? '' : invalidScore ? '暂未获得有效分数' : '作答状态需要核对',
                message: gradingFailureMessage(evidenceError, evidenceError.message) };
        }

        const { finalScore, finalUnitScores, breakdown, diligenceLevel, bonus } = scoreResult;
        const scores = request.scoring.units?.length > 1 ? finalUnitScores?.map(unit => unit.score) : [finalScore];
        if (!scores || scores.length !== (request.scoring.units?.length || 1) || scores.some(score => !Number.isFinite(score))) {
            return { ...record, reviewRequired: true, retryReason: '暂未获得完整分数',
                message: gradingFailureMessage(withGradingModel(missingGradingScore(), record.gradingModel)) };
        }
        return { ...record, scores, score: finalScore, adjustments: breakdown?.adjustments, subScores: finalUnitScores || record.subScores,
            message: answerStatus === 'partial' ? '部分作答不清，已保留可确认的得分' : '',
            blank: isExplicitlyBlankGradingResult(result), diligence: bonus > 0
                ? { level: diligenceLevel, bonus, decayFactor: breakdown?.decayFactor || 0 } : null };
    };
}

function createMultiPaperReceipts(task, storage) {
    const key = 'ai-grading-batch-submit:' + task;
    const legacyKey = 'ai-multi-paper-pending:' + task;
    const legacyDongni = 'ai-grading-dongni-submit:' + task;
    let pending = new Map();
    let legacy = false;
    try {
        const saved = JSON.parse(storage.getItem(key) || '[]');
        pending = new Map(saved.filter(row => row.key).map(row => [row.key, row]));
        const previous = storage.getItem(legacyDongni);
        if (previous) pending.set(previous, { key: previous, label: '上次提交的答卷' });
        legacy = storage.getItem(legacyKey) !== null;
        if (previous || legacy) {
            storage.setItem(key, JSON.stringify([...pending.values()]));
            if (legacy) storage.setItem(key + ':previous', 'true');
            storage.removeItem(legacyKey);
            storage.removeItem(legacyDongni);
        }
        legacy ||= storage.getItem(key + ':previous') === 'true';
    } catch (error) {
        console.warn('[阅卷] 无法读取上次提交记录', error);
        legacy = true;
    }

    function write(next) {
        if (next.size) storage.setItem(key, JSON.stringify([...next.values()]));
        else storage.removeItem(key);
        pending = next;
    }
    return {
        list: () => [...pending.values()],
        legacy: () => legacy,
        begin(rows) {
            const next = new Map(pending);
            for (const { key, revision, label, score, scores } of rows) next.set(key, { key, revision, label, score, scores });
            write(next);
        },
        clear(keys) {
            const next = new Map(pending);
            keys.forEach(key => next.delete(key));
            write(next);
        },
        clearLegacy() {
            storage.removeItem(key + ':previous');
            legacy = false;
        }
    };
}

function createMultiPaperReview({ readSnapshot, grade, submitGroup, receipts, onSaved, onReview, onChange, onError, submitIndividually = false,
    concurrency = 3, startPaused = false, retryLimit = 0, retryDelay = 600, unattended = false, resumePolicy }) {
    const initial = readSnapshot();
    if (!initial?.taskKey || !Number.isFinite(initial.maxScore) || initial.maxScore <= 0) return null;
    const units = multiPaperUnits(initial).map(unit => Object.freeze({ ...unit,
        allowedScores: unit.allowedScores?.length ? Object.freeze([...unit.allowedScores]) : null }));
    if (units.some(unit => (!unit.allowedScores?.length && (!Number.isFinite(unit.step) || unit.step <= 0)) ||
        !Number.isFinite(unit.maxScore) || unit.maxScore <= 0 ||
        unit.allowedScores?.some(score => !Number.isFinite(score) || score < 0 || score > unit.maxScore)) ||
        Math.abs(multiPaperTotal(units.map(unit => unit.maxScore)) - initial.maxScore) > 1e-8) return null;

    const controller = new AbortController();
    const rows = new Map();
    const seen = new Set();
    const queue = [];
    const grading = new Map();
    const waitingRetries = new Map();
    const slots = Math.max(1, Math.min(4, Math.trunc(concurrency) || 1));
    const rulesKey = snapshot => JSON.stringify(multiPaperUnits(snapshot).map(unit =>
        [unit.label, unit.maxScore, unit.step, Boolean(unit.allowMaxScore), unit.allowedScores?.length ? unit.allowedScores : null, unit.key]));
    const initialRules = rulesKey(initial);
    const submitTogether = initial.submitTogether === true;
    let stopped = false;
    let paused = startPaused;
    let pauses = 0;
    let submitting = false;
    let confirmation;
    let offset = 0;
    let pendingBatch;

    function view() {
        return {
            question: initial.question, rules: { maxScore: initial.maxScore, units }, stopped, paused, submitting, submitTogether,
            needsVerification: receipts?.legacy() || [...rows.values()].some(row => row.status === 'unknown'),
            rows: Array.from(rows.values(), row => ({ ...row })), offset
        };
    }

    function changed() {
        onChange?.(view());
    }

    function abortPaper(row) {
        grading.get(row.key)?.controller.abort();
        waitingRetries.get(row.key)?.abort();
        grading.delete(row.key);
        waitingRetries.delete(row.key);
    }

    function stop() {
        if (stopped) return;
        stopped = true;
        controller.abort();
        confirmation = undefined;
        for (const row of rows.values()) {
            abortPaper(row);
            if (row.status === 'queued' || row.status === 'scoring') row.status = 'paused';
        }
        queue.length = 0;
        changed();
    }

    function current() {
        if (stopped) return null;
        const snapshot = readSnapshot();
        if (!snapshot || !Array.isArray(snapshot.papers)) return null;
        if (snapshot.taskKey !== initial.taskKey || rulesKey(snapshot) !== initialRules || (snapshot.submitTogether === true) !== submitTogether) {
            stop();
            return null;
        }
        const papers = new Map();
        for (const paper of snapshot.papers) {
            if (!paper.key || !paper.revision || papers.has(paper.key)) return null;
            papers.set(paper.key, paper);
        }
        return { snapshot, papers };
    }

    function refresh() {
        const present = current();
        if (!present) return false;
        let updated = false;
        for (const row of rows.values()) {
            if (['saved', 'submitting', 'unknown', 'stale'].includes(row.status)) continue;
            if (present.papers.get(row.key)?.revision === row.revision) continue;
            abortPaper(row);
            row.status = 'stale';
            updated = true;
        }
        if (updated) { pump(); changed(); }
        return true;
    }

    function queuePaper(row) {
        row.status = 'queued';
        row.message = '';
        queue.push(row);
    }

    function showRetry(row, reason, attempt) {
        row.message = `${reason}，正在自动重试（${attempt}/${retryLimit}）…`;
        changed();
    }

    function scheduleRowResume(row, message, error) {
        if (!resumePolicy?.enabled || paused || stopped || (row.resumeAttempts || 0) >= resumePolicy.limit
            || !canRetryGradingFailure(error, resumePolicy)) return false;
        const pending = new AbortController();
        waitingRetries.set(row.key, pending);
        row.resumeAttempts = (row.resumeAttempts || 0) + 1;
        row.retryCounts = { image: 0, score: 0 };
        row.pendingRetry = null;
        row.message = `${message}，${resumePolicy.seconds} 秒后自动继续（${row.resumeAttempts}/${resumePolicy.limit}）`;
        abortableGradingDelay(resumePolicy.seconds * 1000, pending.signal).then(() => {
            if (waitingRetries.get(row.key) !== pending) return;
            waitingRetries.delete(row.key);
            if (!resumePolicy?.enabled || row.resumeAttempts > resumePolicy.limit) {
                row.status = 'failed';
                row.message = message;
                changed();
                return;
            }
            if (current()?.papers.get(row.key)?.revision !== row.revision) row.status = 'stale';
            else { queuePaper(row); pump(); }
            changed();
        }).catch(error => { if (!pending.signal.aborted) onError?.(error); });
        return true;
    }

    function reviewOutcome(row, result) {
        const stage = result.retryStage || 'score';
        if (result.retryReason && row.retryCounts[stage] < retryLimit) {
            row.pendingRetry = result;
            if (paused) { queuePaper(row); return; }
            const retryController = new AbortController();
            waitingRetries.set(row.key, retryController);
            const attempt = row.retryCounts[stage] + 1;
            showRetry(row, result.retryReason, attempt);
            abortableGradingDelay(retryDelay * attempt, retryController.signal).then(() => {
                if (waitingRetries.get(row.key) !== retryController) return;
                waitingRetries.delete(row.key);
                queuePaper(row);
                pump();
                changed();
            }).catch(error => {
                if (!retryController.signal.aborted) onError?.(error);
            });
            return;
        }
        if (result.retryReason && scheduleRowResume(row, result.retryReason)) return;
        row.pendingRetry = null;
        row.status = 'review';
        row.message = result.message || '请核对原卷并给分';
        onReview?.(row);
    }

    async function evaluate(row, run) {
        const signal = run.controller.signal;
        try {
            const present = current();
            const paper = present?.papers.get(row.key);
            if (signal.aborted) return;
            if (present && paper?.revision !== row.revision) {
                row.status = 'stale';
                return;
            }
            const previousReview = row.pendingRetry;
            if (previousReview) {
                run.retryStage = previousReview.retryStage || 'score';
                showRetry(row, previousReview.retryReason, ++row.retryCounts[run.retryStage]);
            }
            const requestRetryBudget = unattended ? {
                get remaining() { return retryLimit - row.retryCounts.score; },
                async retry(delay) {
                    if (signal.aborted || paused || row.retryCounts.score >= retryLimit) return false;
                    run.retrying = true;
                    const attempt = ++row.retryCounts.score;
                    showRetry(row, '暂未收到评分结果', attempt);
                    await abortableGradingDelay(delay ?? retryDelay * attempt, signal);
                    return !signal.aborted && !paused && current()?.papers.get(row.key)?.revision === row.revision;
                }
            } : undefined;
            const result = !paper?.imageUrls?.length ?
                { reviewRequired: true, retryStage: 'image', retryReason: '答卷图片未就绪', message: '答卷图片未就绪，请核对原卷' }
                : await grade(paper, signal, { skipBlank: row.skipBlank, previousReview, requestRetryBudget });
            if (signal.aborted || row.status !== 'scoring' || stopped) return;
            run.retryStage = null;
            const active = current();
            if (stopped) return;
            if (active && active.papers.get(row.key)?.revision !== row.revision) {
                row.status = 'stale';
                return;
            }
            row.result = result;
            if (paper?.imageUrls?.length) row.imageUrls = paper.imageUrls;
            row.basis = result?.basis || '';
            const scores = result?.scores ?? (units.length === 1 ? [result?.score] : null);
            const error = multiPaperScoreError(scores, units);
            row.message = result?.message || error;
            if (result?.reviewRequired || error) {
                reviewOutcome(row, { ...result, message: row.message });
                return;
            }
            row.pendingRetry = null;
            row.scores = scores;
            row.score = multiPaperTotal(scores);
            row.status = 'ready';
        } catch (error) {
            if (signal.aborted || row.status !== 'scoring' || stopped) return;
            row.pendingRetry = null;
            if (error?.code === 'GRADING_SETTINGS_CHANGED') {
                queuePaper(row);
                return;
            }
            if (scheduleRowResume(row, gradingFailureMessage(error), error)) return;
            row.status = 'failed';
            row.message = gradingFailureMessage(error);
            onError?.(error);
        }
    }

    function pump() {
        while (!stopped && !paused && grading.size < slots && queue.length) {
            const row = queue.shift();
            if (row.status !== 'queued') continue;
            const run = { controller: new AbortController(), retrying: !!row.pendingRetry };
            grading.set(row.key, run);
            row.status = 'scoring';
            evaluate(row, run).finally(() => {
                if (grading.get(row.key) === run) grading.delete(row.key);
                pump();
                changed();
            });
        }
    }

    function setPaused(value) {
        if (value && !paused) {
            paused = true;
            pauses++;
            pendingBatch = undefined;
            for (const row of rows.values()) {
                const run = grading.get(row.key);
                if (row.status !== 'scoring' || !(waitingRetries.has(row.key) || run?.retrying)) continue;
                if (run?.retryStage) row.retryCounts[run.retryStage]--;
                abortPaper(row);
                queuePaper(row);
            }
        }
        paused = !!value;
        if (!paused) pump();
        changed();
    }

    function addVisiblePapers(limit = Infinity) {
        const present = current();
        if (!present || submitting) return 0;
        const pending = new Map((receipts?.list() || []).map(row => [row.key, row]));
        if (submitTogether && limit < present.papers.size && !pending.size) return 0;
        let added = 0;
        let index = 0;
        for (const paper of present.papers.values()) {
            index++;
            if (seen.has(paper.key) || rows.has(paper.key) || added >= limit) continue;
            const prior = pending.get(paper.key);
            const row = { ...paper, label: paper.label || `第 ${offset + index} 份`, retryCounts: { image: 0, score: 0 },
                status: prior ? 'unknown' : 'queued', startedAt: prior ? null : Date.now(), score: prior?.score, scores: prior?.scores };
            rows.set(row.key, row);
            if (!prior) queue.push(row);
            added++;
        }
        for (const [key, prior] of pending) {
            if (!rows.has(key)) rows.set(key, { ...prior, status: 'unknown', imageUrls: [] });
        }
        pump();
        changed();
        return added;
    }

    function nextBatch(limit, prepare = () => {}) {
        const present = current();
        const papers = present ? [...present.papers.values()] : [];
        if (paused || !papers.length || (submitTogether && papers.length > limit) || [...rows.values()].some(row => row.status !== 'saved') ||
            papers.some(paper => rows.has(paper.key) || seen.has(paper.key))) {
            pendingBatch = undefined;
            return false;
        }
        if (papers.some(paper => !paper.imageUrls?.length)) {
            const identity = JSON.stringify(papers.map(paper => [paper.key, paper.revision]));
            const now = Date.now();
            if (pendingBatch?.identity !== identity) pendingBatch = { identity, since: now };
            if (now - pendingBatch.since < 8000) return false;
        }
        if (prepare() === false) return false;
        pendingBatch = undefined;
        for (const key of rows.keys()) seen.add(key);
        offset += rows.size;
        rows.clear();
        return addVisiblePapers(limit) > 0;
    }

    function retry(key, { skipBlank = false } = {}) {
        const row = rows.get(key);
        if (!row || !['failed', 'review', 'ready'].includes(row.status) ||
            current()?.papers.get(key)?.revision !== row.revision) return false;
        row.status = 'queued';
        row.skipBlank = skipBlank;
        row.resumeAttempts = 0;
        row.pendingRetry = null;
        row.retryCounts = { image: 0, score: 0 };
        row.message = '';
        row.basis = '';
        row.score = row.scores = row.result = undefined;
        queue.push(row);
        pump();
        changed();
        return true;
    }

    function setScore(key, value, detail = {}) {
        const row = rows.get(key), scores = Array.isArray(value) ? [...value] : [value];
        if (!row || !['ready', 'review', 'failed'].includes(row.status) || multiPaperScoreError(scores, units) ||
            current()?.papers.get(key)?.revision !== row.revision) return false;
        row.scores = scores;
        row.score = multiPaperTotal(scores);
        row.status = 'ready';
        row.message = '';
        row.result = { ...row.result, ...detail };
        if (detail.basis) row.basis = detail.basis;
        changed();
        return true;
    }

    function prepareConfirmation(keys) {
        if (submitting || receipts?.legacy()) return null;
        confirmation = undefined;
        const present = current();
        if (!present?.snapshot.submissionReady || !keys.length || new Set(keys).size !== keys.length) return null;
        if (submitTogether && (keys.length !== present.papers.size || [...rows.values()].some(row => row.status === 'unknown'))) return null;
        const groups = new Map();
        for (const key of keys) {
            const row = rows.get(key);
            if (row?.status !== 'ready' || present.papers.get(key)?.revision !== row.revision || multiPaperScoreError(row.scores, units)) return null;
            if (submitTogether) {
                if (!groups.size) groups.set('batch', { papers: [] });
                groups.get('batch').papers.push(Object.freeze({ key, revision: row.revision, scores: Object.freeze([...row.scores]) }));
                continue;
            }
            const vector = submitIndividually ? key : JSON.stringify(row.scores);
            if (!groups.has(vector)) groups.set(vector, { score: row.score, scores: Object.freeze([...row.scores]), papers: [] });
            groups.get(vector).papers.push(Object.freeze({ key, revision: row.revision }));
        }
        confirmation = Object.freeze([...groups.values()].sort((a, b) => b.score - a.score).map(group =>
            Object.freeze({ ...group, papers: Object.freeze(group.papers) })));
        return confirmation;
    }

    async function recordSaved(affected) {
        for (const row of affected) row.status = 'saved';
        changed();
        try {
            await onSaved?.(affected);
        } catch (error) {
            onError?.(error);
            setPaused(true);
        }
    }

    async function reconcile(key, saved) {
        const row = rows.get(key);
        if (stopped || submitting || row?.status !== 'unknown') return false;
        const active = current()?.papers.get(key);
        if (!saved && active && row.revision && active.revision !== row.revision) return false;
        receipts?.clear([key]);
        if (saved) await recordSaved([row]);
        else if (active && row.scores && !multiPaperScoreError(row.scores, units)) row.status = 'ready';
        else if (active) {
            Object.assign(row, active, { status: 'failed', message: '请重新评分' });
        } else rows.delete(key);
        changed();
        return true;
    }

    async function submit(plan, pacingDelayMs = 0) {
        if (!plan || plan !== confirmation || submitting || stopped) return 'blocked';
        confirmation = undefined;
        submitting = true;
        const previousPauses = pauses;
        changed();
        const matches = (group, paper) => {
            const row = rows.get(paper.key);
            const scores = submitTogether ? paper.scores : group.scores;
            return row?.status === 'ready' && scores.every((score, index) => row.scores?.[index] === score);
        };
        try {
            if (plan.some(group => group.papers.some(paper => !matches(group, paper)))) return 'blocked';
            for (const group of plan) {
                const present = current();
                if (!present?.snapshot.submissionReady || (submitTogether && group.papers.length !== present.papers.size)
                    || group.papers.some(paper => present.papers.get(paper.key)?.revision !== paper.revision
                        || !matches(group, paper))) return 'blocked';

                const affected = group.papers.map(({ key }) => rows.get(key));
                for (const row of affected) {
                    row.status = 'submitting';
                    row.pacingDelayMs = pacingDelayMs;
                }
                changed();
                let dispatched = false;
                let result;
                for (let attempt = 0; ; attempt++) {
                    try {
                        result = await submitGroup({
                            ...group, taskKey: initial.taskKey, signal: controller.signal,
                            isCurrent: () => !stopped && current()?.snapshot.taskKey === initial.taskKey,
                            onDispatch() { receipts?.begin(affected); dispatched = true; }
                        });
                    } catch (error) {
                        onError?.(error);
                        result = dispatched ? 'unknown' : 'blocked';
                        break;
                    }
                    // 仅平台明确表示尚未发出，且原确认范围保持一致时重试。
                    if (result !== 'blocked' || dispatched || attempt >= retryLimit || stopped || paused) break;
                    try { await abortableGradingDelay(retryDelay * (attempt + 1), controller.signal); }
                    catch (_) { break; }
                    const next = current();
                    if (stopped || paused || pauses !== previousPauses || !next?.snapshot.submissionReady
                        || (submitTogether && group.papers.length !== next.papers.size)
                        || group.papers.some(paper => next.papers.get(paper.key)?.revision !== paper.revision
                            || rows.get(paper.key)?.status !== 'submitting')) break;
                }
                if (result === 'saved') {
                    await recordSaved(affected);
                    try { receipts?.clear(affected.map(row => row.key)); }
                    catch (error) { onError?.(error); setPaused(true); return 'blocked'; }
                    if (pauses !== previousPauses || stopped) return 'blocked';
                    continue;
                }
                for (const row of affected) row.status = result === 'blocked' && !dispatched ? 'ready' : 'unknown';
                changed();
                return result === 'blocked' && !dispatched ? 'blocked' : 'unknown';
            }
            return 'saved';
        } finally {
            submitting = false;
            refresh();
            changed();
        }
    }

    return {
        view, refresh, addVisiblePapers, nextBatch, retry, setScore, setPaused, prepareConfirmation, submit, reconcile, stop,
        setRetryPolicy(policy) {
            resumePolicy = policy.resumePolicy;
            unattended = policy.unattended;
            retryLimit = policy.retryLimit;
            retryDelay = policy.retryDelay ?? retryDelay;
        }
    };
}
