function readCongyiMultiPaperPanel(adapter) {
    const route = adapter._route('read-multiple');
    const root = route && adapter._one(document, '.multiple-mark');
    const vm = root?.__vue__;
    if (!vm || vm.$el !== root || String(vm.blockId) !== route[0] || String(vm.taskType) !== route[1]
        || !Array.isArray(vm.tasks) || !Array.isArray(vm.scores)) return null;
    if (vm.scores.length > 1) return { multiplePoints: true };
    const point = vm.scores[0];
    if (!point) return null;
    const label = String(point.name ?? '').trim();
    const key = String(point.pointId ?? '');
    const maxScore = adapter._score(point.orgScore);
    const step = adapter._score(vm.step);
    const board = adapter._one(root, '.scoring-panel .score-grid');
    if (!board || !label || !key || !(maxScore > 0) || !(step > 0)) return null;
    const allowedScores = [...board.querySelectorAll('.grid-score-btn:not(.doubt)')]
        .filter(el => MarkingPaper.visible(el)).map(el => adapter._score(el.textContent));
    if (!allowedScores.includes(0) || !allowedScores.includes(maxScore)
        || allowedScores.some(score => !Number.isFinite(score) || score > maxScore)
        || new Set(allowedScores).size !== allowedScores.length) return null;
    const unit = { key, label, maxScore, step, allowedScores };
    return { root, vm, board, route, unit, taskKey: adapter.getTaskIdentifier() };
}

function congyiUnscored(task) {
    return !task.submitted && !task.isDoubt && task.scores?.length === 1 && task.scores[0].stuScore === '';
}

function readCongyiMultiPaper(adapter) {
    const panel = readCongyiMultiPaperPanel(adapter);
    if (!panel?.unit) return null;
    const { root, vm, route, unit } = panel;
    const tasksByPaper = new Map(vm.tasks.map(task => [String(task.paperId ?? ''), task]));
    if (tasksByPaper.size !== vm.tasks.length) return null;
    const papers = [];
    for (const element of root.querySelectorAll('.papers-wrapper > .paper-item')) {
        if (!MarkingPaper.visible(element)) continue;
        const paperId = element.querySelector('.paper-header .paper-info')?.textContent
            .match(/^\s*[（(]\s*试卷\s*[:：]\s*([1-9]\d*)\s*[）)]\s*$/)?.[1];
        const task = tasksByPaper.get(paperId);
        if (!task) return null;
        if (!congyiUnscored(task)) continue;
        const key = String(task.id ?? '');
        const position = Number(task.sortIndex);
        if (!/^[1-9]\d*$/.test(key) || String(task.blockId || route[0]) !== route[0]
            || String(task.scores[0].pointId) !== unit.key || adapter._score(task.scores[0].orgScore) !== unit.maxScore
            || !Number.isSafeInteger(position) || position < 1 || !Array.isArray(task.blockImg)) return null;
        const sources = task.blockImg.map(url => adapter._imageSource(url));
        if (!sources.length || sources.some(source => !source)
            || new Set(sources.map(source => source.key)).size !== sources.length) return null;
        const images = [...element.querySelectorAll('.paper-images .image-container > img')];
        const matches = images.length === sources.length && images.every((image, i) => image.src === sources[i].url);
        const imageUrls = matches && images.every(image => image.complete && image.naturalWidth > 0 &&
            image.naturalHeight > 0 && image.currentSrc === image.src) ? sources.map(source => source.url) : [];
        const revision = JSON.stringify([paperId, position, sources.map(source => source.key)]);
        papers.push({ key, revision, label: '第 ' + position + ' 份', imageUrls, element, task });
    }
    if (new Set(papers.map(paper => paper.key)).size !== papers.length) return null;
    const reviewed = Number(vm.reviewedCount);
    const busy = vm.batchSubmitting || vm.batchMaxLoading || vm.batchZeroLoading ||
        vm.historyDialogVisible || vm.centerDialogVisible || vm.showDialog || vm.tasks.some(task => task.submitting);
    const submissionReady = Number.isSafeInteger(reviewed) && reviewed >= 0 && vm.autoSubmitAll === true &&
        !busy && !adapter._blocked() && papers.some(paper => paper.imageUrls.length);
    return { ...panel, papers, reviewed, submissionReady };
}

async function fetchCongyiMultiPaperImage(adapter, url, signal) {
    const previous = readCongyiMultiPaper(adapter);
    const paper = previous?.papers.find(item => item.imageUrls.includes(url));
    const error = () => new Error('从一教育的答卷已切换，请核对后继续');
    if (!paper) throw error();
    const image = await fetchImageAsBase64(url, signal, { autoRefreshOn403: false, respectGlobalPause: false });
    const current = readCongyiMultiPaper(adapter);
    if (current?.vm !== previous.vm || current.taskKey !== previous.taskKey || !current.papers.some(item =>
        item.key === paper.key && item.revision === paper.revision && item.imageUrls.includes(url))) throw error();
    return image;
}

async function submitCongyiMultiPaper(adapter, group) {
    if (group.signal?.aborted || !group.isCurrent() || group.papers.length !== 1 || group.scores?.length !== 1) return 'blocked';
    const before = readCongyiMultiPaper(adapter);
    if (!before?.submissionReady || before.taskKey !== group.taskKey ||
        !validMultiPaperScore(group.score, before.unit) || group.scores[0] !== group.score) return 'blocked';
    const target = group.papers[0];
    const paper = before.papers.find(item => item.key === target.key && item.revision === target.revision);
    if (!paper?.imageUrls.length) return 'blocked';
    const buttons = [...paper.element.querySelectorAll('.paper-score-bar .score-btn:not(.disabled):not(.doubt-btn)')]
        .filter(button => MarkingPaper.visible(button) && adapter._score(button.textContent) === group.score);
    if (buttons.length !== 1) return 'blocked';
    group.onDispatch();
    buttons[0].click();
    try {
        for (let i = 0; i < 120; i++) {
            if (group.signal?.aborted || !group.isCurrent() || adapter._visibleNotice('.el-message--error, .el-message-box__wrapper')) return 'unknown';
            const now = readCongyiMultiPaperPanel(adapter);
            if (now?.vm !== before.vm || now.taskKey !== before.taskKey ||
                !now.vm.tasks.includes(paper.task)) return 'unknown';
            if (paper.task.submitted === true && !paper.task.submitting &&
                adapter._score(paper.task.scores[0].stuScore) === group.score &&
                Number(now.vm.reviewedCount) === before.reviewed + 1) return 'saved';
            await abortableGradingDelay(100, group.signal);
        }
    } catch (_) { return 'unknown'; }
    return 'unknown';
}

function isCongyiMultiPaperComplete(adapter) {
    const vm = readCongyiMultiPaperPanel(adapter)?.vm;
    const total = Number(vm?.info?.progress?.total);
    return vm && total > 0 && Number(vm.reviewedCount) >= total;
}

let lastCongyiAdvance;
function advanceCongyiMultiPaper(adapter) {
    const current = readCongyiMultiPaperPanel(adapter);
    if (!current?.vm.tasks.length || isCongyiMultiPaperComplete(adapter) || adapter._blocked()) return;
    const { vm, root } = current;
    if (vm.batchSubmitting || vm.historyDialogVisible || vm.centerDialogVisible || vm.showDialog ||
        vm.tasks.some(task => task.submitting || (!task.submitted && !task.isDoubt))) return;
    const identity = JSON.stringify([current.taskKey, vm.tasks.map(task => String(task.id))]);
    if (lastCongyiAdvance?.vm === vm && lastCongyiAdvance.identity === identity) return;
    const button = adapter._one(root, '.scoring-panel button.submit-btn');
    if (!button || button.disabled || button.textContent.trim() !== '下一批') return;
    lastCongyiAdvance = { vm, identity };
    button.click();
}
