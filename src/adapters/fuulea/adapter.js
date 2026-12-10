const FuuleaAdapter = {
    name: 'Fuulea 阅卷',
    id: 'fuulea',
    iconUrl: '',
    urlPatterns: ['https://ftbz.fuulea.com/mark*'],
    _pending: null,
    _attempted: null,
    _submitting: false,

    _route() {
        const { origin, pathname, hash, search } = window.location;
        if (origin !== FUULEA_PAGE_ORIGIN || pathname !== '/mark' || hash) return null;
        const params = new URLSearchParams(search);
        const read = key => params.getAll(key).length === 1 ? params.get(key) : '';
        const exam = read('examId'), subject = read('subjectId');
        if (!/^[1-9]\d*$/.test(exam) || !/^[1-9]\d*$/.test(subject)
            || read('arbitration') !== 'false' || read('enter') !== '1' || read('mode') !== '0') return null;
        return { exam, subject };
    },
    shouldInitialize() {
        return !!this._route() && !!document.querySelector(FUULEA_SELECTORS.ROOT)
            && !!document.querySelector('fl-mark-panel') && !!document.querySelector(FUULEA_SELECTORS.SKETCH);
    },
    _one(root, selector) {
        const matches = Array.from(root.querySelectorAll(selector)).filter(el => MarkingPaper.visible(el));
        return matches.length === 1 ? matches[0] : null;
    },
    _blocked() {
        return Array.from(document.querySelectorAll(FUULEA_SELECTORS.BLOCKED)).some(el => MarkingPaper.visible(el));
    },
    _score(value) {
        const text = String(value ?? '').trim();
        return /^\d{1,3}(?:\.\d{1,2})?$/.test(text) ? Number(text) : NaN;
    },
    _layout() {
        const route = this._route();
        if (!route) return null;
        const root = this._one(document, FUULEA_SELECTORS.ROOT);
        if (!root) return null;
        const active = this._one(root, FUULEA_SELECTORS.QUESTION);
        const question = active?.textContent.trim().normalize('NFKC')
            .replace(/\s+/g, '').replace(/^第/, '').replace(/题$/, '');
        if (!/^\d{1,3}(?:\(\d{1,3}\))?$/.test(question || '')) return null;
        const panel = this._one(root, FUULEA_SELECTORS.PANEL);
        const board = panel && this._one(panel, FUULEA_SELECTORS.BOARD);
        if (!board) return null;
        const inputs = Array.from(board.querySelectorAll(FUULEA_SELECTORS.INPUT));
        const roundStep = this._score(this._one(panel, FUULEA_SELECTORS.STEP)?.textContent);
        const units = inputs.map((element, index) => {
            const maxText = element.getAttribute('placeholder')?.trim()
                .match(/^满分\s*[:：]?\s*(\d{1,3}(?:\.\d{1,2})?)\s*分?$/u)?.[1];
            const maxScore = this._score(maxText);
            const id = element.getAttribute('data-detailid')?.trim();
            const label = inputs.length === 1 ? question : '给分点 ' + (index + 1);
            return { id, element, label, maxScore, roundStep, index };
        });
        if (!units.length || !(roundStep > 0) || new Set(units.map(unit => unit.id)).size !== units.length
            || units.some(unit => !/^\d+$/.test(unit.id || '') || !(unit.maxScore > 0)
                || !MarkingPaper.visible(unit.element) || unit.element.disabled || unit.element.readOnly)) return null;
        // data-detailid 属于答卷明细，下一份答卷的同一题会换 ID。
        const task = 'fuulea_' + JSON.stringify([route.exam, route.subject, question]);
        const scoring = JSON.stringify([roundStep, units.map(unit => unit.maxScore)]);
        return { root, panel, question, units, task, scoring };
    },
    _progress(root) {
        const cards = Array.from(root.querySelectorAll(FUULEA_SELECTORS.COUNTER)).filter(el => MarkingPaper.visible(el));
        const match = label => cards.filter(card => card.firstElementChild?.textContent.trim() === label);
        const read = card => {
            const text = card.querySelector(FUULEA_SELECTORS.COUNT_VALUE)?.textContent.trim();
            return /^\d+$/.test(text || '') && Number.isSafeInteger(Number(text)) ? Number(text) : null;
        };
        const marked = match('已阅'), remaining = match('剩余');
        if (marked.length !== 1 || remaining.length !== 1) return null;
        const done = read(marked[0]), left = read(remaining[0]);
        return done === null || left === null ? null
            : { done, left, active: remaining[0].classList.contains('header-action-card-active') };
    },
    _original(root) {
        const sketch = this._one(root, FUULEA_SELECTORS.SKETCH);
        const image = sketch && this._one(sketch, FUULEA_SELECTORS.IMAGE);
        if (!image?.complete || !(image.naturalWidth > 0) || !(image.naturalHeight > 0)
            || !image.currentSrc || image.currentSrc !== image.src) return null;
        try {
            const url = new URL(image.currentSrc);
            if (url.origin !== FUULEA_IMAGE_ORIGIN || url.username || url.password
                || !/\/[^/]+\.(?:jpg|jpeg|png|webp)$/i.test(url.pathname)
                || !MarkingPaper.imageKey(url.href)) return null;
            // 裁剪及缩放参数交给原图下载，换卷只认不同的原图路径。
            return { image, url: url.href, key: url.pathname };
        } catch (_) { return null; }
    },
    _paper() {
        const layout = this._layout();
        if (!layout) return null;
        const progress = this._progress(layout.root), original = this._original(layout.root);
        if (!progress?.active || progress.left === 0 || !original) return null;
        return { ...layout, progress, original, identity: JSON.stringify([layout.task, original.key]) };
    },
    _samePaper(before, now) {
        return !!now && before.root === now.root && before.identity === now.identity
            && before.original.image === now.original.image && before.original.url === now.original.url
            && before.progress.done === now.progress.done && before.progress.left === now.progress.left
            && before.scoring === now.scoring
            && before.units.length === now.units.length
            && before.units.every((unit, index) => unit.element === now.units[index].element
                && unit.id === now.units[index].id);
    },
    getScoreInputs() { return this._layout()?.units || []; },
    getTaskIdentifier() { return this._layout()?.task || ''; },
    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },
    getQuestionContext() {
        const layout = this._layout();
        return layout ? nativeQuestionContext(layout.units, layout.question) : null;
    },
    getPaperIdentity() { return this._paper()?.identity || null; },
    getSelectedPaperIdentity() { return this.getPaperIdentity(); },
    isMarkingPage() { return this.shouldInitialize(); },
    async detectMarkingPage() { return this.isMarkingPage(); },
    async gatherAnswerImages() {
        const paper = this._paper();
        return paper ? [paper.original.url] : [];
    },
    async fetchImageAsBase64(url, signal) {
        const paper = this._paper();
        const changed = () => new Error('答卷已切换，请核对原图后继续');
        if (!paper || paper.original.url !== url) throw changed();
        const image = await fetchImageAsBase64(url, signal, { autoRefreshOn403: false });
        if (!this._samePaper(paper, this._paper())) throw changed();
        return image;
    },
    prepareGrading({ signal, verify } = {}) {
        this.lastFillError = '';
        verify?.();
        const paper = this._paper();
        if (signal?.aborted || !paper || this._blocked() || this._submitting || this._attempted === paper.identity) {
            this.lastFillError = '请核对当前待阅答卷和评分栏后继续';
            return false;
        }
        if (!this._disableAutoSubmit(paper.panel)) {
            this.lastFillError = '暂时无法关闭 Fuulea 的自动提交，请刷新阅卷页后重试';
            return false;
        }
        if (signal?.aborted || this._blocked() || !this._samePaper(paper, this._paper())) {
            this.lastFillError = '当前答卷或评分栏已变化，请重新批改';
            return false;
        }
        verify?.();
        return true;
    },
    _validScore(paper, unit, score) {
        if (!Number.isFinite(score) || score < 0 || score > unit.maxScore) return false;
        const cents = Math.round(score * 100);
        if (Math.abs(score * 100 - cents) > 1e-8) return false;
        if (cents % Math.round(unit.roundStep * 100) === 0 || score === unit.maxScore) return true;
        // 步长以外的分值只有在满分、半分等平台可见档位明确列出时才可写入。
        return paper.units.length === 1 && Array.from(paper.panel.querySelectorAll(FUULEA_SELECTORS.OPTIONS))
            .some(button => MarkingPaper.visible(button) && !button.disabled && this._score(button.textContent) === score);
    },
    fillScores(scores) {
        this._pending = null;
        if (!this.prepareGrading()) return false;
        const paper = this._paper();
        if (!paper || !Array.isArray(scores) || scores.length !== paper.units.length
            || !paper.units.every((unit, index) => this._validScore(paper, unit, scores[index]))) {
            this.lastFillError = '分值与平台给分点、满分或步长不匹配，请核对后继续';
            return false;
        }
        if (paper.units.some(unit => unit.element.value.trim() !== '')) {
            this.lastFillError = '平台给分框已有内容，请核对后继续';
            return false;
        }
        // 试改和确认阶段保留建议分数，提交入口才填写平台输入框。
        this._pending = { paper, scores: [...scores] };
        return true;
    },
    _autoSubmitControl(panel) {
        const labels = Array.from(panel.querySelectorAll(FUULEA_SELECTORS.AUTO_LABEL))
            .filter(label => MarkingPaper.visible(label) && label.textContent.trim() === '自动提交');
        const controls = labels.length === 1 ? labels[0].querySelectorAll('input[type="checkbox"]') : [];
        const control = controls.length === 1 ? controls[0] : null;
        return control && !control.disabled && control.getAttribute('aria-disabled') !== 'true' ? control : null;
    },
    _disableAutoSubmit(panel) {
        const control = this._autoSubmitControl(panel);
        if (!control) return false;
        if (control.checked === true) control.click();
        return control === this._autoSubmitControl(panel) && control.checked === false;
    },
    _write(element, value) {
        element.value = value;
        element.dispatchEvent(new Event('input', { bubbles: true }));
    },
    _stillPrepared(paper, guard) {
        return !guard?.signal?.aborted && !this._blocked() && this._samePaper(paper, this._paper())
            && this._autoSubmitControl(paper.panel)?.checked === false;
    },
    _nativeSaveStatus(startedAt) {
        const route = this._route();
        if (!route) return 0;
        const url = FUULEA_PAGE_ORIGIN + '/v2/exam/' + route.exam + '/mark/?arbitration=false';
        const requests = performance.getEntriesByName?.(url, 'resource') || [];
        const status = requests.findLast(entry => entry.startTime >= startedAt
            && (entry.initiatorType === 'xmlhttprequest' || entry.initiatorType === 'fetch'))?.responseStatus;
        if (status) return status;
        // 部分浏览器不提供失败请求的状态。原站也会用 Axios 默认错误文案提示。
        const errors = document.querySelectorAll(FUULEA_SELECTORS.ERROR);
        for (const notice of errors) {
            if (!MarkingPaper.visible(notice)) continue;
            const match = notice.textContent.trim().match(/^Request failed with status code ([45]\d{2})$/);
            if (match) return Number(match[1]);
        }
        return 0;
    },
    async submitGrade(guard) {
        const pending = this._pending;
        this._pending = null;
        if (!pending || this._submitting) return false;
        this.lastSubmitError = '当前答卷或评分栏已变化，请核对后重新批改';
        this._submitting = true;
        const { paper, scores } = pending;
        try {
            if (guard && !guard.isCurrent()) return false;
            if (guard) await guard.verify();
            if (guard?.signal?.aborted || this._blocked() || !this._samePaper(paper, this._paper())
                || (guard && !guard.isCurrent())) return false;
            if (paper.units.some(unit => unit.element.value.trim() !== '')) {
                this.lastSubmitError = 'Fuulea 评分栏已有分数，请核对后继续';
                return false;
            }
            if (!this._disableAutoSubmit(paper.panel)) {
                this.lastSubmitError = '暂时无法关闭 Fuulea 的自动提交，请刷新阅卷页后重试';
                return false;
            }
            if (!this._stillPrepared(paper, guard) || (guard && !guard.isCurrent())
                || paper.units.some(unit => unit.element.value.trim() !== '')
                || !paper.units.every((unit, index) => this._validScore(paper, unit, scores[index]))) return false;
            const button = this._one(paper.panel, FUULEA_SELECTORS.SUBMIT);
            if (!button || !/^提交(?:评分|分数)?$/.test(button.textContent.trim())) {
                this.lastSubmitError = '未找到 Fuulea 的提交按钮，请检查评分栏后重试';
                return false;
            }
            // Fuulea 会把空输入事件当作 0 分。保留已填写的内容，供阅卷人核对。
            this.lastSubmitError = 'Fuulea 未能提交分数，请核对评分栏中已填写的内容';
            for (const [index, unit] of paper.units.entries()) {
                if (!this._stillPrepared(paper, guard)) return false;
                this._write(unit.element, String(scores[index]));
                if (unit.element.validity?.valid === false || unit.element.classList.contains('ng-invalid')
                    || this._score(unit.element.value) !== scores[index]) return false;
            }
            for (let attempt = 0; attempt < 12 && button.disabled; attempt++) {
                if (!this._stillPrepared(paper, guard)) return false;
                await abortableGradingDelay(100, guard?.signal);
            }
            if (!this._stillPrepared(paper, guard) || button !== this._one(paper.panel, FUULEA_SELECTORS.SUBMIT)
                || button.disabled || button.getAttribute('aria-disabled') === 'true'
                || (guard && !guard.isCurrent())
                || !paper.units.every((unit, index) => unit.element.validity?.valid !== false
                    && !unit.element.classList.contains('ng-invalid')
                    && this._score(unit.element.value) === scores[index])) return false;
            this._attempted = paper.identity;
            this.lastSubmitError = 'Fuulea 尚未确认保存，请查看已阅记录后继续';
            const startedAt = performance.now();
            button.click();
            // 换图和计数单独变化都不能证实提交成功。
            for (let attempt = 0; attempt < 80; attempt++) {
                if (guard?.signal?.aborted || (guard?.isCurrentTask && !guard.isCurrentTask())) return false;
                const layout = this._layout();
                if (layout && layout.task !== paper.task) return false;
                const status = this._nativeSaveStatus(startedAt);
                if (status >= 400) {
                    console.warn('Fuulea 原站保存失败，HTTP', status);
                    this.lastSubmitError = status === 403
                        ? 'Fuulea 拒绝保存这份答卷，请查看原站提示并核对阅卷权限'
                        : 'Fuulea 未能保存这份答卷，请查看原站提示';
                    return false;
                }
                if (this._blocked()) {
                    this.lastSubmitError = 'Fuulea 显示保存失败，请查看原站提示';
                    return false;
                }
                const progress = this._progress(paper.root);
                if (progress?.done === paper.progress.done + 1 && progress.left === paper.progress.left - 1) {
                    const next = this._paper();
                    if ((next?.task === paper.task && next.original.key !== paper.original.key)
                        || (progress.left === 0 && (!this._original(paper.root) || button.disabled))) {
                        this.lastSubmitError = '';
                        return true;
                    }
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
    async waitForNextPaper(_oldUrl, options = {}) {
        let pair;
        try { pair = JSON.parse(options.paperId || this._attempted); } catch (_) { return false; }
        if (!Array.isArray(pair) || pair.length !== 2) return false;
        const [task, imageKey] = pair;
        if (typeof task !== 'string' || typeof imageKey !== 'string') return false;
        let previous = null;
        for (let attempt = 0; attempt < 80; attempt++) {
            if (options.signal?.aborted || this._blocked()) return false;
            const layout = this._layout();
            if (layout && layout.task !== task) return false;
            const paper = this._paper();
            const candidate = paper?.task === task && paper.original.key !== imageKey ? paper : null;
            if (candidate && previous && this._samePaper(previous, candidate)) return true;
            previous = candidate;
            try { await abortableGradingDelay(100, options.signal); }
            catch (_) { return false; }
        }
        return false;
    },
};

(function registerFuuleaAdapter() {
    if (!FuuleaAdapter._route()) return;
    const observer = new MutationObserver(register);
    function register() {
        if (!FuuleaAdapter.shouldInitialize()) return;
        if (!window.__AI_MARKER_ADAPTER__) window.__AI_MARKER_ADAPTER__ = FuuleaAdapter;
        observer.disconnect();
    }
    observer.observe(document.documentElement || document.body, { childList: true, subtree: true });
    register();
})();
