const CongyiAdapter = {
    id: 'congyi',
    name: '从一教育',
    iconUrl: '',
    urlPatterns: ['https://yue.cyeeedu.com/*'],
    submitMultiPapersIndividually: true,
    _pending: null,
    _attempted: null,
    _submitting: false,

    _route(mode = 'read') {
        const { origin, pathname, hash } = window.location;
        if (origin !== 'https://yue.cyeeedu.com' || pathname !== '/') return null;
        const route = hash.match(/^#\/review\/(read|read-multiple)\/([1-9]\d*)\/([1-9]\d*)\/?$/);
        return route?.[1] === mode ? route.slice(2) : null;
    },
    shouldInitialize() {
        return (this.isMultiPaperMode() && !!document.querySelector('.multiple-mark .scoring-panel'))
            || (!!this._route() && !!document.querySelector('.subject-mark #scoringBoard')
                && !!document.querySelector('.subject-mark .subjectmark_content_svg'));
    },
    isMarkingPage() { return this.shouldInitialize(); },
    async detectMarkingPage() { return this.isMarkingPage(); },
    isMultiPaperMode() { return !!this._route('read-multiple'); },

    _one(root, selector) {
        const matches = [...root.querySelectorAll(selector)].filter(el => MarkingPaper.visible(el));
        return matches.length === 1 ? matches[0] : null;
    },
    _score(value) {
        const text = String(value ?? '').trim();
        return /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(text) ? Number(text) : NaN;
    },
    _imageSource(href) {
        try {
            const url = new URL(href);
            const key = MarkingPaper.imageKey(url.href);
            return url.origin === 'https://csourcen.cyeeedu.com' && !url.username && !url.password
                && key && /\.(?:jpe?g|png|webp)$/i.test(url.pathname)
                ? { url: url.href, key } : null;
        } catch (_) { return null; }
    },
    _layout() {
        const route = this._route();
        const root = route && this._one(document, '.subject-mark');
        const board = root && this._one(root, '#scoringBoard');
        const block = root && this._one(root, '.mark-header .block-name')?.textContent.trim();
        if (!board || !block) return null;
        const units = [...board.querySelectorAll('.score-list')].map((row, index) => {
            const element = this._one(row, 'input.score-input[type="text"], input.score-input:not([type])');
            const label = row.querySelector('.block-title')?.textContent.trim();
            const maxScore = this._score(element?.getAttribute('max'));
            return { element, label, maxScore, index };
        });
        const question = nativeQuestionContext(units);
        if (!question || units.some(unit => !unit.element || unit.element.disabled || unit.element.readOnly)) return null;
        const task = 'congyi_' + JSON.stringify(route);
        const scoring = JSON.stringify([block, question.units]);
        return { root, board, units, question, task, scoring };
    },
    _progress(root) {
        const panel = this._one(root, '.mark-header .content-progress');
        const counter = panel && this._one(panel, '.content-progress-step');
        const match = counter?.textContent.trim().match(/^进度\s*[:：]\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+|--)$/);
        const paper = counter?.nextElementSibling?.textContent.trim().match(/^试卷ID\s*[:：]\s*([1-9]\d*)/i)?.[1];
        if (!match || !paper) return null;
        const index = Number(match[1]), reviewed = Number(match[2]);
        const total = match[3] === '--' ? null : Number(match[3]);
        if (!Number.isSafeInteger(index) || !Number.isSafeInteger(reviewed)
            || (total !== null && (!Number.isSafeInteger(total) || reviewed > total))) return null;
        return { paper, index, reviewed, total };
    },
    _images(root) {
        const images = [...root.querySelectorAll('.subjectmark_content_svg svg.svg-wrapper > image')]
            .filter(el => MarkingPaper.visible(el)).map(element => {
                const href = element.getAttribute('href') || element.getAttribute('xlink:href');
                const source = href === element.getAttribute('src') && this._imageSource(href);
                return source ? { element, ...source } : null;
            });
        return images.length && images.every(Boolean) && new Set(images.map(image => image.key)).size === images.length
            ? images : [];
    },
    _paper() {
        const layout = this._layout();
        if (!layout) return null;
        const progress = this._progress(layout.root);
        if (!progress || progress.index !== progress.reviewed + 1
            || (progress.total !== null && progress.index > progress.total)) return null;
        const images = this._images(layout.root);
        if (!images.length) return null;
        const keys = images.map(image => image.key);
        const identity = JSON.stringify([layout.task, progress.paper, progress.index, keys]);
        const attemptKey = JSON.stringify([layout.task, progress.paper]);
        return { ...layout, progress, images, keys, identity, attemptKey };
    },
    _samePaper(before, now) {
        return now?.root === before.root && now.board === before.board && now.identity === before.identity
            && now.scoring === before.scoring
            && now.units.every((unit, index) => unit.element === before.units[index].element)
            && now.images.every((image, index) => image.element === before.images[index].element
                && image.url === before.images[index].url);
    },
    getTaskIdentifier() {
        const route = this._route() || this._route('read-multiple');
        return route ? 'congyi_' + JSON.stringify(route) : '';
    },
    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },
    get useDetectedScoreStep() { return this.isMultiPaperMode(); },
    getScoreInputs() {
        if (!this.isMultiPaperMode()) return this._layout()?.units || [];
        const panel = readCongyiMultiPaperPanel(this);
        return panel?.unit ? [{ ...panel.unit, element: panel.board, roundStep: panel.unit.step, index: 0 }] : [];
    },
    getQuestionContext() {
        if (this.isMultiPaperMode()) return nativeQuestionContext(this.getScoreInputs());
        return this._layout()?.question || null;
    },
    getSelectedPaperIdentity() { return this.getPaperIdentity(); },
    getPaperIdentity() { return this._paper()?.identity || null; },
    async gatherAnswerImages() { return this._paper()?.images.map(image => image.url) || []; },
    async fetchImageAsBase64(url, signal) {
        if (this.isMultiPaperMode()) return fetchCongyiMultiPaperImage(this, url, signal);
        const paper = this._paper();
        const changed = () => new Error('从一教育的答卷已切换，请核对后继续');
        if (!paper?.images.some(image => image.url === url)) throw changed();
        const image = await fetchImageAsBase64(url, signal, { autoRefreshOn403: false });
        if (!this._samePaper(paper, this._paper())) throw changed();
        return image;
    },
    _visibleNotice(selector) {
        return [...document.querySelectorAll(selector)].some(el => MarkingPaper.visible(el));
    },
    _blocked() {
        return this._visibleNotice('.el-loading-mask, .el-dialog__wrapper, .el-message-box__wrapper, .el-message--error');
    },
    _empty(paper) { return paper.units.every(unit => !unit.element.value.trim()); },
    _autoSubmit(board) {
        const control = this._one(board, '.submit-auto label');
        const checkbox = control?.querySelector('input[type="checkbox"]');
        return control?.textContent.trim() === '自动提交' && checkbox && !checkbox.disabled ? checkbox : null;
    },
    prepareGrading({ signal, verify } = {}) {
        verify?.();
        const paper = this._paper();
        if (signal?.aborted || !paper || this._blocked() || this._submitting || this._attempted === paper.attemptKey) {
            this.lastFillError = '请在从一教育打开一份待阅答卷，并确认评分栏可用';
            return false;
        }
        if (!this._empty(paper)) {
            this.lastFillError = '原站评分栏已有分数，请核对后继续';
            return false;
        }
        this.lastFillError = '';
        return true;
    },
    _validScores(paper, scores) {
        return Array.isArray(scores) && scores.length === paper.units.length
            && paper.units.every((unit, index) => {
                const score = scores[index];
                return Number.isFinite(score) && score >= 0 && score <= unit.maxScore && this._score(score) === score;
            });
    },
    fillScores(scores) {
        this._pending = null;
        if (!this.prepareGrading()) return false;
        const paper = this._paper();
        if (!paper || !this._validScores(paper, scores)) {
            this.lastFillError = '建议分数与原站给分项或满分不匹配，请核对后继续';
            return false;
        }
        this._pending = { paper, scores: [...scores] };
        return true;
    },
    _submitButton(board) {
        const button = this._one(board, 'button.submit-button');
        return button?.textContent.trim() === '提交' && !button.disabled
            && button.getAttribute('aria-disabled') !== 'true' ? button : null;
    },
    async submitGrade(guard) {
        const pending = this._pending;
        this._pending = null;
        if (!pending || this._submitting) return false;
        this._submitting = true;
        const { paper, scores } = pending;
        const current = () => !guard?.signal?.aborted && (!guard || guard.isCurrent())
            && !this._blocked() && this._samePaper(paper, this._paper());
        try {
            this.lastSubmitError = '答卷或评分栏已变化，请核对后重新批改';
            if (!current()) return false;
            await guard?.verify();
            if (!current() || !this._empty(paper) || !this._validScores(paper, scores)) return false;
            const button = this._submitButton(paper.board);
            if (!button) return false;
            const checkbox = this._autoSubmit(paper.board);
            if (checkbox?.checked) checkbox.click();
            this.lastSubmitError = '请关闭原站自动提交后继续';
            await abortableGradingDelay(0, guard?.signal);
            const safe = () => current() && this._autoSubmit(paper.board)?.checked === false
                && this._submitButton(paper.board) === button;
            if (!safe() || !this._empty(paper)) return false;
            this.lastSubmitError = '原站未能填写或提交分数，请核对评分栏';
            for (const [index, unit] of paper.units.entries()) {
                if (!safe() || unit.element.value.trim()) return false;
                unit.element.value = String(scores[index]);
                unit.element.dispatchEvent(new Event('input', { bubbles: true }));
            }
            // 等原站的输入校验和 Vue 更新完成，再检查输入值与自动提交开关。
            await abortableGradingDelay(0, guard?.signal);
            if (!safe() || paper.units.some((unit, index) => this._score(unit.element.value) !== scores[index])) return false;
            this._attempted = paper.attemptKey;
            this.lastSubmitError = '原站尚未确认保存，请核对阅卷进度';
            button.click();
            for (let attempt = 0; attempt < 100; attempt++) {
                if (guard?.signal?.aborted || this.getTaskIdentifier() !== paper.task
                    || (guard?.isCurrentTask && !guard.isCurrentTask())) return false;
                if (this._visibleNotice('.el-message--error, .el-message-box__wrapper')) {
                    this.lastSubmitError = '原站提示提交未完成，请核对原站提示和阅卷进度';
                    return false;
                }
                // reviewed 由原站保存成功后的流程更新。
                if (this._progress(paper.root)?.reviewed === paper.progress.index) {
                    this.lastSubmitError = '';
                    return true;
                }
                await abortableGradingDelay(100, guard?.signal);
            }
            return false;
        } catch (error) {
            if (error?.code === 'GRADING_CONTEXT_CHANGED') throw error;
            return false;
        } finally {
            this._submitting = false;
        }
    },
    isGradingTaskComplete() {
        if (this.isMultiPaperMode()) return isCongyiMultiPaperComplete(this);
        const root = this._route() && this._one(document, '.subject-mark');
        const progress = root && this._progress(root);
        return progress?.total > 0 && progress.reviewed === progress.total;
    },
    async waitForNextPaper(_oldUrl, options = {}) {
        let previous;
        try { previous = JSON.parse(options.paperId); } catch (_) { return false; }
        if (!Array.isArray(previous) || previous.length !== 4 || !Array.isArray(previous[3])) return false;
        const [task, paperId, index, keys] = previous;
        if (this.isGradingTaskComplete()) return false;
        return MarkingPaper.waitForChange(this, () => {
            const next = this._paper();
            return next && !this._blocked() && this._empty(next) && next.progress.paper !== paperId
                && next.progress.index === index + 1 ? next.keys : [];
        }, keys, { ...options, taskId: task }, 150, 10000);
    },
    readMultiPaperSnapshot() {
        const state = readCongyiMultiPaper(this);
        if (!state) return null;
        const { unit, taskKey, papers, submissionReady } = state;
        return { taskKey, question: unit.label, maxScore: unit.maxScore, units: [unit], submissionReady,
            papers: papers.map(({ key, revision, label, imageUrls, element }) =>
                ({ key, revision, label, imageUrls, element })) };
    },
    getMultiPaperWaitingMessage() {
        return readCongyiMultiPaperPanel(this)?.multiplePoints
            ? '此题有多个给分点，请在单份阅卷中逐项批改'
            : '请等待从一教育加载本批答卷和评分档位';
    },
    submitMultiPaperGroup(group) { return submitCongyiMultiPaper(this, group); },
    requestNextMultiPaperBatch() { advanceCongyiMultiPaper(this); },
};

(function registerCongyiAdapter() {
    if (window.location.origin !== 'https://yue.cyeeedu.com') return;
    const observer = new MutationObserver(register);
    function register() {
        if (!CongyiAdapter.shouldInitialize() || window.__AI_MARKER_ADAPTER__) return;
        window.__AI_MARKER_ADAPTER__ = CongyiAdapter;
        observer.disconnect();
        window.removeEventListener('hashchange', register);
    }
    observer.observe(document.documentElement || document, { childList: true, subtree: true });
    window.addEventListener('hashchange', register);
    register();
})();
