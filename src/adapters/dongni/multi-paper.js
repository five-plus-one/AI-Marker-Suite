function readDongniBatchContext(scoreBoard) {
    if (!scoreBoard.shouldInitialize()) return null;
    const doc = scoreBoard._document();
    const board = doc.querySelector('#read-paper-score-board');
    const vm = board?.__vue__, parent = vm?.$parent;
    const query = scoreBoard._query();
    const exam = query.get('examPaperId'), block = query.get('readBlockId');
    if (vm?.$options?.name !== 'ScoreBoard' || vm.type !== 5 || parent?.type !== 5
        || vm.isHistory || parent.isHistory || parent.isLastCheck || parent.isTrialRead || parent.isPrincipal
        || !exam || !block || query.get('readPaperType') !== '1' || String(parent.readPaperType) !== '1'
        || String(parent.examPaperId) !== exam || String(parent.readBlockId) !== block
        || String(vm.currQuesBlock?.readBlockId) !== block) return null;
    return { doc, board, vm, parent, task: scoreBoard.getTaskIdentifier() };
}

function readDongniBatchBoard(scoreBoard) {
    const state = readDongniBatchContext(scoreBoard);
    if (!state || !scoreBoard._visible(state.board)) return null;
    const { doc, vm, parent } = state;
    if (vm.loading || parent.loading || parent.animationIng) return null;
    const unit = scoreBoard._unit(state);
    if (!unit || doc.querySelector('.question-block')?.textContent.trim().replace(/^题块[：:]\s*/, '') !== unit.label) return null;
    return { ...state, unit };
}

function readDongniBatch(scoreBoard, root) {
    const state = root && readDongniBatchBoard(scoreBoard);
    if (!state) return null;
    const { parent, vm, doc, unit } = state;
    const items = parent.itemBatchList;
    const cards = Array.from(root.querySelectorAll(':scope > li.img-li'));
    if (!Array.isArray(items) || items.length !== cards.length || !Array.isArray(parent.batchListChecked)) return null;

    const keys = new Set();
    const papers = [];
    for (const [index, item] of items.entries()) {
        if (!item) return null;
        const element = cards[index].querySelector(':scope > .img-item');
        if (item.hide === true) {
            if (element) return null;
            continue;
        }
        const imageView = parent.$refs?.['batch-img-draw-' + index]?.[0];
        const key = String(item.examResultItemId ?? '');
        if (!key || keys.has(key) || !scoreBoard._visible(element) || !imageView || imageView.$el !== element.firstElementChild
            || imageView.readItem !== item || imageView.saveFileUrl !== item.saveFileUrl || !item.saveFileUrl) return null;
        keys.add(key);
        const selected = item.active === true;
        if (element.classList.contains('active') !== selected || parent.batchListChecked.includes(item) !== selected) return null;
        if (!Array.isArray(imageView.saveFileUrlList) || !imageView.saveFileUrlList.length) return null;
        let declared;
        try { declared = [...new Set(imageView.saveFileUrlList.map(image => new URL(image.src, doc.location || window.location.href).href))]; }
        catch (_) { return null; }
        if (declared.some(url => !url.startsWith('https://cdn.dongni100.com/upload/answerCard/'))) return null;
        const urls = scoreBoard._imageUrls(element, item);
        const imageUrls = urls.length === declared.length && urls.every((url, i) => url === declared[i]) ? urls : [];
        const revision = JSON.stringify([item.saveFileUrl, declared]);
        papers.push({ key, revision, imageUrls, element, selected, item, position: index + 1, batchSize: items.length });
    }
    const blocked = Array.from(doc.querySelectorAll('.el-dialog__wrapper, .el-message-box__wrapper, .v-modal'))
        .some(element => scoreBoard._visible(element));
    const writable = vm.autoSubmit === false && !blocked && typeof vm.pointScoreChange === 'function'
        && typeof vm.$nextTick === 'function' && scoreBoard._markedCount(state) !== null;
    const selected = papers.filter(paper => paper.selected);
    if (selected.length !== parent.batchListChecked.length) return null;
    return { ...state, root, papers, selected, writable, score: unit.entry.score };
}

function dongniBatchStartError(state) {
    if (state.vm.autoSubmit !== false) return '请关闭右侧评分板的“自动提交”后继续';
    if (state.selected.length > 1 || (state.selected.length && state.papers.length > 1)) {
        return state.selected.length > 1
            ? '当前选中了多份答卷，请先点击右侧“取消全选”后继续'
            : '请先点击右侧“取消全选”后继续';
    }
    if (state.score !== '' && state.score != null) return '右侧评分板已有待提交的分数，请在阅卷平台处理后继续';
    return '';
}

async function submitDongniBatchGroup(scoreBoard, readBatch, group) {
    const initial = readBatch();
    if (!initial || initial.task !== group.taskKey || dongniBatchStartError(initial) ||
        group.scores?.length !== 1 || !scoreBoard._valid(group.scores[0], initial.unit)) return 'blocked';

    const targets = new Map(group.papers.map(paper => [paper.key, paper.revision]));
    const matching = paper => targets.get(paper.key) === paper.revision && paper.imageUrls.length > 0;
    if (!targets.size || targets.size !== group.papers.length || initial.papers.filter(matching).length !== targets.size ||
        initial.selected.some(paper => !matching(paper))) return 'blocked';

    let userAction = false;
    let dispatched = false;
    let scoreStaged = false;
    const clicked = new Set();
    const sameBoard = state => state?.task === initial.task && state.vm === initial.vm && state.root === initial.root
        && state.unit.signature === initial.unit.signature
        && state.papers.filter(matching).length === targets.size;
    const canPrepare = state => sameBoard(state) && state.writable && state.parent.isAllImgLoadOver?.() === true
        && !userAction && !group.signal.aborted && group.isCurrent();
    const exactSelection = state => state.selected.length === targets.size && state.selected.every(matching);
    const tick = () => new Promise(resolve => initial.vm.$nextTick(resolve));
    const stopOnInput = event => {
        if (event.isTrusted && !event.target.closest?.('#auto-submit-dialog')) userAction = true;
    };
    if (!canPrepare(initial)) return 'blocked';
    const events = ['pointerdown', 'keydown', 'change'];
    for (const type of events) initial.doc.addEventListener(type, stopOnInput, true);
    try {
        for (const paper of initial.papers) {
            if (!matching(paper) || paper.selected) continue;
            paper.element.click();
            clicked.add(paper.key);
        }
        await tick();

        let state = readBatch();
        if (!canPrepare(state) || !exactSelection(state)) return 'blocked';
        scoreStaged = scoreBoard._setNativeScore(state, state.unit, group.scores[0]);
        if (!scoreStaged) return 'blocked';
        await tick();

        state = readBatch();
        if (!canPrepare(state) || !exactSelection(state) || !scoreBoard._scoreMatches(state, state.unit, group.scores[0])) return 'blocked';
        const button = scoreBoard._submitButton(state);
        if (!button) return 'blocked';

        group.onDispatch();
        dispatched = true;
        const retired = () => state.parent.itemBatchList?.every(item => item.hide === true || !targets.has(String(item.examResultItemId)));
        const saved = await scoreBoard._confirmNativeSubmit(state, button, group.score, group.signal, targets.size, retired);
        return saved && !userAction ? 'saved' : 'unknown';
    } catch (error) {
        console.warn('[懂你] 提交答卷异常', error);
        return dispatched ? 'unknown' : 'blocked';
    } finally {
        for (const type of events) initial.doc.removeEventListener(type, stopOnInput, true);
        if (!dispatched && !userAction) {
            const state = readBatch();
            if (sameBoard(state) && state.writable && state.selected.every(matching)) {
                if (scoreStaged) scoreBoard._setNativeScore(state, state.unit, initial.score ?? '');
                for (const paper of state.selected) if (clicked.has(paper.key)) paper.element.click();
            }
        }
    }
}
