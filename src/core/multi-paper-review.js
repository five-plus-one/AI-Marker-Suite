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

function createMultiPaperGrader(adapter, config) {
    return async (paper, signal, { skipBlank = false } = {}) => {
        const fetchImage = adapter.fetchImageAsBase64?.bind(adapter) ?? fetchImageAsBase64;
        const images = await Promise.all(paper.imageUrls.map(url => fetchImage(url, signal, { autoRefreshOn403: false })));
        if (signal.aborted) return;
        const { kept, removed } = filterUsableImagesForAI(images);
        if (!kept.length || removed.length) {
            return { reviewRequired: true, message: '答卷图片不完整，请核对原卷' };
        }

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

        const request = { ...config, signal, imageGateRemovedCount: 0, outputObservation: { upgraded: false } };
        const evaluate = request.workflowSnapshot?.dualEval?.enabled ? callDualEvaluation : callAIGrading;
        const result = await evaluate(kept, request);
        const answerStatus = getGradingAnswerStatus(result);
        const scoringDetails = result?._sections;
        const record = { images: kept, studentAnswer: result?.studentAnswer, comment: result?.comment,
            aiScore: result?.score, subScores: result?.subScores, answerStatus, scoringDetails,
            basis: scoringDetails?.['评分依据'] || result?.comment, dualEval: result?.dualEval || result?._dualEval };
        if (!Number.isFinite(result?.score)) return { ...record, reviewRequired: true, message: '请核对作答并给分' };
        try {
            requireGradingEvidence(result, [result.score, ...(result.subScores || []).map(unit => unit.score)]);
        } catch (error) {
            if (error?.code === 'GRADING_EVIDENCE_REVIEW') return { ...record, reviewRequired: true, message: error.message };
            throw error;
        }

        const { finalScore, finalUnitScores, breakdown, diligenceLevel, bonus } =
            calculateGradingResult(result, request.scoring, request.scoring.maxScore);
        const scores = request.scoring.units?.length > 1 ? finalUnitScores?.map(unit => unit.score) : [finalScore];
        if (answerStatus === 'partial') {
            return { ...record, reviewRequired: true, message: '部分作答不清，请核对原卷' };
        }
        return { ...record, scores, score: finalScore, subScores: finalUnitScores || record.subScores,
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

function createMultiPaperReview({ readSnapshot, grade, submitGroup, receipts, onSaved, onChange, onError, concurrency = 3, startPaused = false }) {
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
    const slots = Math.max(1, Math.min(4, Math.trunc(concurrency) || 1));
    const rulesKey = snapshot => JSON.stringify(multiPaperUnits(snapshot).map(unit =>
        [unit.label, unit.maxScore, unit.step, Boolean(unit.allowMaxScore), unit.allowedScores?.length ? unit.allowedScores : null, unit.key]));
    const initialRules = rulesKey(initial);
    let working = 0;
    let stopped = false;
    let paused = startPaused;
    let pauses = 0;
    let submitting = false;
    let confirmation;
    let offset = 0;
    let pendingBatch;

    function view() {
        return {
            question: initial.question, rules: { maxScore: initial.maxScore, units }, stopped, paused, submitting,
            needsVerification: receipts?.legacy() || [...rows.values()].some(row => row.status === 'unknown'),
            rows: Array.from(rows.values(), row => ({ ...row })), offset
        };
    }

    function changed() {
        onChange?.(view());
    }

    function stop() {
        if (stopped) return;
        stopped = true;
        controller.abort();
        confirmation = undefined;
        for (const row of rows.values()) {
            if (row.status === 'queued' || row.status === 'scoring') row.status = 'paused';
        }
        queue.length = 0;
        changed();
    }

    function current() {
        if (stopped) return null;
        const snapshot = readSnapshot();
        if (!snapshot || !Array.isArray(snapshot.papers)) return null;
        if (snapshot.taskKey !== initial.taskKey || rulesKey(snapshot) !== initialRules) {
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
            row.status = 'stale';
            updated = true;
        }
        if (updated) changed();
        return true;
    }

    async function evaluate(row) {
        try {
            const paper = current()?.papers.get(row.key);
            if (!paper || paper.revision !== row.revision || !paper.imageUrls?.length) {
                row.status = 'failed';
                row.message = '答卷图片未就绪，请重试评分';
                return;
            }
            const result = await grade(paper, controller.signal, { skipBlank: row.skipBlank });
            if (row.status !== 'scoring' || stopped) return;
            const active = current();
            if (stopped) return;
            if (active && active.papers.get(row.key)?.revision !== row.revision) {
                row.status = 'stale';
                return;
            }
            row.result = result;
            row.basis = result?.basis || '';
            const scores = result?.scores ?? (units.length === 1 ? [result?.score] : null);
            const error = multiPaperScoreError(scores, units);
            row.message = result?.message || error;
            if (result?.reviewRequired || error) {
                row.status = 'review';
                return;
            }
            row.scores = scores;
            row.score = multiPaperTotal(scores);
            row.status = 'ready';
        } catch (error) {
            if (row.status !== 'scoring' || stopped) return;
            row.status = 'failed';
            row.message = '评分失败，请重试或手动给分';
            onError?.(error);
        }
    }

    function pump() {
        while (!stopped && !paused && working < slots && queue.length) {
            const row = queue.shift();
            if (row.status !== 'queued') continue;
            working++;
            row.status = 'scoring';
            evaluate(row).finally(() => {
                working--;
                pump();
                changed();
            });
        }
    }

    function setPaused(value) {
        if (value && !paused) {
            pauses++;
            pendingBatch = undefined;
        }
        paused = !!value;
        if (!paused) pump();
        changed();
    }

    function addVisiblePapers(limit = Infinity) {
        const present = current();
        if (!present || submitting) return 0;
        const pending = new Map((receipts?.list() || []).map(row => [row.key, row]));
        let added = 0;
        let index = 0;
        for (const paper of present.papers.values()) {
            index++;
            if (seen.has(paper.key) || rows.has(paper.key) || added >= limit) continue;
            const prior = pending.get(paper.key);
            const row = { ...paper, label: paper.label || `第 ${offset + index} 份`,
                status: prior ? 'unknown' : 'queued', score: prior?.score, scores: prior?.scores };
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

    function nextBatch(limit) {
        const present = current();
        const papers = present ? [...present.papers.values()] : [];
        if (paused || !papers.length || [...rows.values()].some(row => row.status !== 'saved') ||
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
        const groups = new Map();
        for (const key of keys) {
            const row = rows.get(key);
            if (row?.status !== 'ready' || present.papers.get(key)?.revision !== row.revision || multiPaperScoreError(row.scores, units)) return null;
            const vector = JSON.stringify(row.scores);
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

    async function submit(plan) {
        if (!plan || plan !== confirmation || submitting || stopped) return 'blocked';
        confirmation = undefined;
        submitting = true;
        const previousPauses = pauses;
        changed();
        const matches = (group, row) => row?.status === 'ready' && group.scores.every((score, index) => row.scores?.[index] === score);
        try {
            if (plan.some(group => group.papers.some(({ key }) => !matches(group, rows.get(key))))) return 'blocked';
            for (const group of plan) {
                const present = current();
                if (!present?.snapshot.submissionReady || group.papers.some(({ key, revision }) =>
                    present.papers.get(key)?.revision !== revision || !matches(group, rows.get(key)))) return 'blocked';

                const affected = group.papers.map(({ key }) => rows.get(key));
                for (const row of affected) row.status = 'submitting';
                changed();
                let dispatched = false;
                let result;
                try {
                    result = await submitGroup({
                        ...group, taskKey: initial.taskKey, signal: controller.signal,
                        isCurrent: () => !stopped && current()?.snapshot.taskKey === initial.taskKey,
                        onDispatch() { receipts?.begin(affected); dispatched = true; }
                    });
                } catch (error) {
                    onError?.(error);
                    result = dispatched ? 'unknown' : 'blocked';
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

    return { view, refresh, addVisiblePapers, nextBatch, retry, setScore, setPaused, prepareConfirmation, submit, reconcile, stop };
}
