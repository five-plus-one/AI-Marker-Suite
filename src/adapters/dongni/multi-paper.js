function readDongniBatchBoard(scoreBoard, root) {
    if (!root) return null;
    const doc = root.ownerDocument;
    const board = doc.querySelector('#read-paper-score-board');
    const vm = board?.__vue__, parent = vm?.$parent;
    const query = scoreBoard._query();
    const exam = query.get('examPaperId'), block = query.get('readBlockId');
    if (!scoreBoard._visible(board) || vm?.$options?.name !== 'ScoreBoard' || vm.type !== 5 || parent?.type !== 5
        || vm.isHistory || parent.isHistory || parent.isLastCheck || parent.isTrialRead || parent.isPrincipal
        || vm.loading || parent.loading || parent.animationIng
        || !exam || !block || query.get('readPaperType') !== '1' || String(parent.readPaperType) !== '1'
        || String(parent.examPaperId) !== exam || String(parent.readBlockId) !== block
        || String(vm.currQuesBlock?.readBlockId) !== block) return null;

    const task = scoreBoard.getTaskIdentifier();
    const state = { doc, root, board, vm, parent, task };
    const unit = scoreBoard._unit(state);
    if (!unit || doc.querySelector('.question-block')?.textContent.trim().replace(/^题块[：:]\s*/, '') !== unit.label) return null;
    return { ...state, unit };
}

function readDongniBatch(scoreBoard, root) {
    const state = readDongniBatchBoard(scoreBoard, root);
    if (!state) return null;
    const { parent, vm, doc, unit, task } = state;
    const items = parent.itemBatchList;
    const cards = Array.from(root.querySelectorAll(':scope > li.img-li'));
    if (!Array.isArray(items) || items.length !== cards.length || !Array.isArray(parent.batchListChecked)) return null;

    const keys = new Set();
    const papers = [];
    for (const [index, item] of items.entries()) {
        if (!item) return null;
        const card = cards[index];
        const element = card.querySelector(':scope > .img-item');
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
        papers.push({ key, item, element, selected });
    }
    const blocked = Array.from(doc.querySelectorAll('.el-dialog__wrapper, .el-message-box__wrapper, .v-modal'))
        .some(element => scoreBoard._visible(element));
    const writable = vm.autoSubmit === false && !blocked && typeof vm.pointScoreChange === 'function'
        && typeof vm.$nextTick === 'function' && scoreBoard._markedCount(state) !== null;
    const selected = papers.filter(paper => paper.selected);
    if (selected.length !== parent.batchListChecked.length) return null;
    const paper = selected.length > 1 ? null : selected[0] || papers[0];
    if (paper) {
        const urls = scoreBoard._imageUrls(paper.element, paper.item);
        paper.imageUrls = urls.every(url => url.startsWith('https://cdn.dongni100.com/upload/answerCard/')) ? urls : [];
        paper.identity = JSON.stringify([task, paper.key]);
        paper.revision = JSON.stringify([paper.item.saveFileUrl, paper.imageUrls]);
    }
    return { ...state, paper, papers, selected, writable, score: unit.entry.score };
}

function dongniBatchStartError(state) {
    if (state.vm.autoSubmit !== false) return '请关闭阅卷平台的“自动提交”后继续';
    if (state.selected.length > 1) return '请取消答卷多选后继续';
    if (state.selected.length && state.score !== '') return '当前答卷已有待提交的分数，请在阅卷平台处理后继续';
    return '';
}

async function submitDongniBatchPaper(scoreBoard, readBatch, pending, guard, onDispatch) {
    const initial = readBatch();
    const matchesPending = state => state?.paper?.identity === pending.identity && state.paper.revision === pending.revision
        && state.unit.signature === pending.signature;
    if (!matchesPending(initial) || dongniBatchStartError(initial) || !scoreBoard._valid(pending.score, initial.unit)) return 'blocked';
    const { paper } = initial;
    const sameTarget = state => matchesPending(state) && state.vm === initial.vm && state.root === initial.root
        && state.paper.element === paper.element;
    let userAction = false;
    let dispatched = false;
    let scoreStaged = false;
    const canPrepare = state => sameTarget(state) && state.writable && state.paper.imageUrls.length
        && state.parent.isAllImgLoadOver?.() !== false && !userAction && !guard?.signal?.aborted && (!guard || guard.isCurrent());
    const tick = () => new Promise(resolve => initial.vm.$nextTick(resolve));
    const stopOnInput = event => {
        if (event.isTrusted) userAction = true;
    };
    if (!canPrepare(initial)) return 'blocked';
    const events = ['pointerdown', 'keydown', 'change'];
    for (const type of events) initial.doc.addEventListener(type, stopOnInput, true);
    try {
        if (!paper.selected) {
            paper.element.click();
            await tick();
        }

        let state = readBatch();
        if (!canPrepare(state) || !state.paper.selected) return 'blocked';
        scoreStaged = scoreBoard._setNativeScore(state, state.unit, pending.score);
        if (!scoreStaged) return 'blocked';
        await tick();

        state = readBatch();
        if (!canPrepare(state) || !state.paper.selected || !scoreBoard._scoreMatches(state, state.unit, pending.score)) return 'blocked';
        const button = scoreBoard._submitButton(state);
        if (!button) return 'blocked';

        onDispatch();
        dispatched = true;
        const retired = () => state.parent.itemBatchList.every(item => item.hide === true || String(item.examResultItemId) !== paper.key);
        const saved = await scoreBoard._confirmNativeSubmit(state, button, pending.score, guard?.signal, 1, retired);
        return saved ? 'saved' : 'unknown';
    } catch (error) {
        console.warn('[懂你] 提交答卷异常', error);
        return dispatched ? 'unknown' : 'blocked';
    } finally {
        for (const type of events) initial.doc.removeEventListener(type, stopOnInput, true);
        if (!dispatched && !userAction) {
            const state = readBatch();
            if (sameTarget(state) && state.writable && state.paper.selected) {
                if (scoreStaged) scoreBoard._setNativeScore(state, state.unit, initial.score ?? '');
                if (!paper.selected) state.paper.element.click();
            }
        }
    }
}
