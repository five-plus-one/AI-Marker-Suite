function readDongniBatch(scoreBoard, root) {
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
    const items = parent.itemBatchList;
    const cards = Array.from(root.querySelectorAll(':scope > li.img-li'));
    if (!unit || !Array.isArray(items) || items.length !== cards.length || !Array.isArray(parent.batchListChecked)) return null;
    if (doc.querySelector('.question-block')?.textContent.trim().replace(/^题块[：:]\s*/, '') !== unit.label) return null;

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
        const urls = scoreBoard._imageUrls(element, item);
        const imageUrls = urls.every(url => url.startsWith('https://cdn.dongni100.com/upload/answerCard/')) ? urls : [];
        papers.push({ key, label: '第 ' + (index + 1) + ' 张', revision: JSON.stringify([index, item.saveFileUrl]),
            imageUrls, element, selected });
    }
    const blocked = Array.from(doc.querySelectorAll('.el-dialog__wrapper, .el-message-box__wrapper, .v-modal'))
        .some(element => scoreBoard._visible(element));
    const writable = vm.autoSubmit === false && !blocked && typeof vm.pointScoreChange === 'function'
        && typeof vm.$nextTick === 'function' && scoreBoard._markedCount(state) !== null;
    return { ...state, unit, papers, writable, score: unit.entry.score };
}

function dongniBatchReady(state) {
    const { papers, parent } = state;
    if (!state.writable || !papers.length || papers.some(paper => !paper.imageUrls.length)) return false;
    return !papers.some(paper => paper.selected) ||
        (parent.itemBatchList.length === 1 && papers[0].selected && state.score === '');
}

async function submitDongniBatchGroup(scoreBoard, readBatch, group) {
    const initial = readBatch();
    if (!initial || !dongniBatchReady(initial) || initial.task !== group.taskKey ||
        !scoreBoard._valid(group.score, initial.unit) || group.signal.aborted || !group.isCurrent()) return 'blocked';

    const targets = new Map(group.papers.map(paper => [paper.key, paper.revision]));
    const original = new Map(initial.papers.map(paper => [paper.key, paper.revision]));
    if (!targets.size || targets.size !== group.papers.length ||
        group.papers.some(paper => original.get(paper.key) !== paper.revision)) return 'blocked';

    const sameBatch = state => state?.task === initial.task && state.vm === initial.vm &&
        state.root === initial.root && state.unit.signature === initial.unit.signature &&
        state.papers.length === original.size && state.papers.every(paper => original.get(paper.key) === paper.revision);
    let userAction = false;
    let dispatched = false;
    let scoreStaged = false;
    const canPrepare = state => sameBatch(state) && state.writable && !userAction && !group.signal.aborted
        && group.isCurrent() && state.papers.every(paper => paper.imageUrls.length);
    const matchesSelection = state => state.papers.every(paper => paper.selected === targets.has(paper.key));
    const tick = () => new Promise(resolve => initial.vm.$nextTick(resolve));
    const stopOnInput = event => {
        if (event.isTrusted && !event.target.closest?.('#ai-multi-paper-review, .ai-grade-btn')) userAction = true;
    };
    const events = ['pointerdown', 'keydown', 'change'];
    for (const type of events) initial.doc.addEventListener(type, stopOnInput, true);
    try {
        for (const [key] of targets) {
            const state = readBatch();
            if (!canPrepare(state)) return 'blocked';
            const paper = state.papers.find(paper => paper.key === key);
            if (paper.selected) continue;
            paper.element.click();
            await tick();
        }

        let state = readBatch();
        if (!canPrepare(state) || !matchesSelection(state)) return 'blocked';
        scoreStaged = scoreBoard._setNativeScore(state, state.unit, group.score);
        if (!scoreStaged) return 'blocked';
        await tick();

        state = readBatch();
        if (!canPrepare(state) || !matchesSelection(state) || !scoreBoard._scoreMatches(state, state.unit, group.score)) return 'blocked';
        const button = scoreBoard._submitButton(state);
        if (!button) return 'blocked';

        dispatched = true;
        const retired = () => state.parent.itemBatchList.every(item => item.hide === true || !targets.has(String(item.examResultItemId)));
        const saved = await scoreBoard._confirmNativeSubmit(state, button, group.score, group.signal, targets.size, retired);
        return saved ? 'saved' : 'unknown';
    } catch (error) {
        console.warn('[懂你] 批量给分异常', error);
        return dispatched ? 'unknown' : 'blocked';
    } finally {
        for (const type of events) initial.doc.removeEventListener(type, stopOnInput, true);
        if (!dispatched && !userAction) {
            const state = readBatch();
            if (sameBatch(state) && state.writable) {
                const selected = state.papers.filter(paper => paper.selected);
                if (selected.every(paper => targets.has(paper.key))) {
                    if (scoreStaged) scoreBoard._setNativeScore(state, state.unit, initial.score ?? '');
                    for (const paper of selected) {
                        if (!initial.papers.find(original => original.key === paper.key).selected) paper.element.click();
                    }
                }
            }
        }
    }
}
