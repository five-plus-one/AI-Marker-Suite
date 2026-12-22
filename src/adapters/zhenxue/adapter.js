// 诊学网校内阅卷。页面使用 Vue 重渲染，批量模式下同一题会同时展示多份答卷缩略图。
const ZhenxueCampusAdapter = {
    name: '诊学网校内阅卷',
    id: 'zhenxue-campus',
    urlPatterns: ['https://*.51zhenxue.com/startReviewPaper*'],
    iconUrl: '',

    _route() {
        return /^\/startReviewPaper\/?$/i.test(window.location.pathname)
            && /(?:^|\.)51zhenxue\.com$/i.test(window.location.hostname);
    },
    _visible(element) {
        if (!element || element.getClientRects && element.getClientRects().length === 0) return false;
        const style = getComputedStyle(element);
        return style.display !== 'none' && style.visibility !== 'hidden';
    },
    _scoreInputs() {
        return [...document.querySelectorAll('form.questionScrollBox input.el-input__inner, input[id^="input_"]')]
            .filter(element => this._visible(element) && !element.disabled && !element.readOnly);
    },
    _scoreInput() {
        return this._scoreInputs()[0];
    },
    _formItem(input = this._scoreInput()) {
        if (!input) return null;
        return typeof input.closest === 'function' ? input.closest('.el-form-item') : input.parentElement || null;
    },
    _maxScore(input) {
        const box = this._formItem(input);
        const text = box?.textContent || '';
        const match = text.match(/(\d+(?:\.\d+)?)\s*分/);
        return match ? Number(match[1]) : 0;
    },
    _question(input) {
        const label = this._formItem(input)?.querySelector?.('.el-form-item__label');
        return label?.textContent?.replace(/\s+/g, ' ').trim() || '';
    },
    _images() {
        const batchMode = this._route() && this._isCheckedSwitch(this._batchSwitch()) && this._batchCards().length > 0;
        const selector = batchMode
            ? '.batchImgItem img'
            : '#singleReviewDom img, #singleImgDom img, .singleImgBox img';
        const images = [...document.querySelectorAll(selector)]
            .filter(image => this._visible(image) && image.complete && image.naturalWidth > 0
                && /^https?:/i.test(image.currentSrc || image.src)
                && !String(image.className || '').includes('collectImg')
                && !String(image.className || '').includes('exceptionImg')
                && !String(image.className || '').includes('temporaryImg'))
            .filter(image => batchMode ? image.closest('.batchImgItem') : true);
        if (batchMode) return images;
        // 单阅主图有时会同时渲染两次。不同图片并存时等待换卷完成。
        const unique = new Map(images.map(img => [this._normalizedImageUrl(img.currentSrc || img.src), img]));
        return unique.size === 1 ? [...unique.values()] : [];
    },
    _batchSwitch() {
        return [...document.querySelectorAll('input[type="checkbox"], .el-switch, [role="switch"]')]
            .find(element => {
                let current = element;
                for (let i = 0; i < 4 && current; i++, current = current.parentElement) {
                    if (/批量阅卷/.test(current.textContent || '')) return true;
                }
                return false;
            }) || null;
    },
    _isCheckedSwitch(element) {
        return element?.checked === true
            || element?.getAttribute?.('aria-checked') === 'true'
            || element?.classList?.contains('is-checked')
            || element?.closest?.('.el-switch')?.classList?.contains('is-checked');
    },
    _batchCards() {
        return [...document.querySelectorAll('.batchImgItem')]
            .filter(card => this._visible(card));
    },
    _normalizedImageUrl(url) {
        return String(url || '').replace(/[?&]t=[^&]*/g, '');
    },
    _reviewedCount() {
        const text = document.querySelector('.reviewed')?.textContent || document.body?.textContent || '';
        const match = text.match(/我的已阅量\s*[：:]\s*(\d+)/);
        return match ? Number(match[1]) : null;
    },
    _paperNumber() {
        return document.body?.textContent?.match(/试卷ID\s*[：:]\s*(\d+)/i)?.[1] || '';
    },
    _submitButton() {
        return [...document.querySelectorAll('button.submitBtn, .submitBtn')]
            .find(button => this._visible(button) && !button.disabled && !button.classList?.contains('is-loading'));
    },
    _submitEvent() {
        // 诊学网 MarkScoreFloat 在按下鼠标时校验表单并提交。
        // 油猴沙箱的 window 是代理对象，使用事件默认的空 view。
        return new MouseEvent('mousedown', {
            bubbles: true, cancelable: true, button: 0, buttons: 1
        });
    },
    _keyboardAutoSubmit() {
        return [...document.querySelectorAll('.markScoreBox label')].some(label =>
            label.textContent.includes('键盘自动提交') && label.querySelector('input')?.checked);
    },
    _batch() {
        if (!this._route() || !this._isCheckedSwitch(this._batchSwitch())) return null;
        const cards = this._batchCards();
        const inputs = this.getScoreInputs();
        const submit = this._submitButton();
        if (!cards.length || !inputs.length || !submit) return null;

        const papers = [];
        const taskKey = this.getTaskIdentifier();
        for (const card of cards) {
            const images = [...card.querySelectorAll('img')]
                .filter(image => this._visible(image) && image.complete && image.naturalWidth > 0
                    && /^https?:/i.test(image.currentSrc || image.src));
            if (!images.length) return null;
            const imageUrls = images.map(image => image.currentSrc || image.src);
            const imageKey = imageUrls.map(url => this._normalizedImageUrl(url)).join('|');
            papers.push({
                key: imageKey,
                revision: JSON.stringify([taskKey, imageKey]),
                imageUrls,
                element: card,
            });
        }

        if (new Set(papers.map(paper => paper.key)).size !== papers.length) return null;
        const units = inputs.map(({ label, maxScore, element }) => ({
            label, maxScore, step: Number(element.step) > 0 ? Number(element.step) : 0.01
        }));
        return {
            papers, inputs, submit, units,
            maxScore: units.reduce((total, unit) => total + unit.maxScore, 0),
            step: units[0].step,
            ready: inputs.every(input => !input.element.value.trim()),
        };
    },
    isMultiPaperMode() {
        return this._route() && this._isCheckedSwitch(this._batchSwitch()) && this._batchCards().length > 0;
    },
    readMultiPaperSnapshot() {
        const batch = this._batch();
        if (!batch) return null;
        return {
            taskKey: this.getTaskIdentifier(),
            question: this._question(),
            maxScore: batch.maxScore,
            step: batch.step,
            units: batch.units,
            papers: batch.papers.map(({ key, revision, imageUrls, element }) => ({ key, revision, imageUrls, element })),
            submissionReady: batch.ready,
            submitTogether: false,
        };
    },
    prepareMultiPaper() {
        const batch = this._batch();
        if (!batch) return '请等待批量答题卡图片加载完成。';
        if (!batch.ready) return '请先清空评分框中的分数，再开始批量批改。';
        return '';
    },
    _setScore(input, score) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(input, String(score)); else input.value = String(score);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new Event('blur', { bubbles: true }));
    },
    async _waitBatch(group, target, selected) {
        // 选卡会重绘整组缩略图并刷新时间戳。先等待图片就绪，再验证队列和选择。
        for (let i = 0; i < 60; i++) {
            if (group.signal?.aborted || !this._route() || !this._isCheckedSwitch(this._batchSwitch())) return null;
            const batch = this._batch();
            if (batch) {
                if (this.getTaskIdentifier() !== group.taskKey || !group.isCurrent()
                    || !batch.papers.some(item => item.key === target.key && item.revision === target.revision)) return null;
                if (selected ? this._onlySelected(batch, target)
                    : !batch.papers.some(item => item.element.classList.contains('is-active'))) return batch;
            }
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        return null;
    },
    async submitMultiPaperGroup(group) {
        const batch = this._batch();
        if (!batch || !group?.isCurrent?.() || group.signal?.aborted || group.taskKey !== this.getTaskIdentifier()
            || !Array.isArray(group.papers) || group.papers.length !== 1) return 'blocked';
        const target = group.papers[0];
        const paper = batch.papers.find(item => item.key === target.key);
        const scores = group.scores ?? [group.score];
        if (!batch.ready || !paper || paper.revision !== target.revision
            || !this._validate(scores, batch.inputs)) return 'blocked';

        const cancel = [...document.querySelectorAll('button')]
            .find(element => this._visible(element) && (element.textContent || '').replace(/\s+/g, '') === '全部取消');
        cancel?.click();
        await Promise.resolve();
        const cleared = await this._waitBatch(group, target, false);
        if (!cleared?.ready || group.signal?.aborted || !group.isCurrent()) return 'blocked';
        cleared.papers.find(item => item.key === target.key).element.click();
        await Promise.resolve();
        const current = await this._waitBatch(group, target, true);
        if (!current?.ready || !this._onlySelected(current, target) || !this._validate(scores, current.inputs)
            || group.signal?.aborted || !group.isCurrent()) return 'blocked';
        current.inputs.forEach(({ element }, index) => this._setScore(element, scores[index]));
        await Promise.resolve();
        const filled = await this._waitBatch(group, target, true);
        if (!filled || !this._onlySelected(filled, target) || !this._matchesScores(filled.inputs, scores)
            || group.signal?.aborted || !group.isCurrent()) return 'blocked';
        const reviewedCount = this._reviewedCount();
        if (reviewedCount === null) return 'blocked';
        const event = this._submitEvent();
        group.onDispatch?.();
        filled.submit.dispatchEvent(event);

        for (let i = 0; i < 150; i++) {
            if (group.signal?.aborted || !this._route() || !this._isCheckedSwitch(this._batchSwitch())) return 'unknown';
            if (this._reviewedCount() === reviewedCount + 1 && this.getTaskIdentifier() === group.taskKey) {
                const next = this._batch();
                if (next?.ready && !next.papers.some(item => item.key === target.key)) return 'saved';
                if (filled.papers.length === 1 && !this._batchCards().length
                    && filled.inputs.every(item => !item.element.value.trim())) return 'saved';
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return 'unknown';
    },
    _onlySelected(batch, target) {
        const selected = batch.papers.filter(item => item.element.classList.contains('is-active'));
        return selected.length === 1 && selected[0].key === target.key && selected[0].revision === target.revision;
    },
    submitMultiPapersIndividually: true,
    shouldInitialize() { return this._route(); },
    isMarkingPage() {
        return this._route() && !!this._scoreInput() && !!document.querySelector('.submitBtn');
    },
    async detectMarkingPage() {
        for (let i = 0; i < 75; i++) {
            if (this.isMarkingPage()) return true;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return false;
    },
    getTaskIdentifier() {
        if (!this.isMarkingPage()) return null;
        const params = new URLSearchParams(window.location.search);
        return `zhenxue-campus_${params.get('questionGroupId') || ''}_${params.get('markType') || ''}_${this._question()}`;
    },
    getQuestionContext() {
        const inputs = this.getScoreInputs();
        return inputs.length ? nativeQuestionContext(inputs, this.getTaskIdentifier()) : null;
    },
    getPaperIdentity() {
        const images = this._images();
        if (!images.length) return null;
        return JSON.stringify(images.map(image => this._normalizedImageUrl(image.currentSrc || image.src)));
    },
    async gatherAnswerImages() {
        const identity = this.getPaperIdentity();
        if (!identity) return [];
        this._imageSnapshot = {
            identity, number: this._paperNumber(), task: this.getTaskIdentifier(),
            urls: this._images().map(image => image.currentSrc || image.src)
        };
        return this._imageSnapshot.urls.slice();
    },
    async fetchImageAsBase64(url, signal, options) {
        if (this.isMultiPaperMode()) {
            const batch = this._batch();
            if (!batch?.papers.some(paper => paper.imageUrls.includes(url)))
                throw Error('答卷内容已变化，请重新读取');
            return fetchImageAsBase64(url, signal, options);
        }
        if (!this._imageSnapshot?.urls.includes(url) || this.getPaperIdentity() !== this._imageSnapshot.identity)
            throw Error('答卷内容已变化，请重新读取');
        return fetchImageAsBase64(url, signal);
    },
    getScoreInputs() {
        if (!this.isMarkingPage()) return [];
        const inputs = this._scoreInputs().map((element, index) => {
            const label = this._question(element);
            return { element, index, label, maxScore: this._maxScore(element), questionId: label };
        });
        return inputs.every(item => item.label && item.maxScore > 0) ? inputs : [];
    },
    detectSubQuestions() {
        const inputs = this.getScoreInputs();
        return inputs.length > 1 ? inputs : [];
    },
    _validate(scores, inputs) {
        return Array.isArray(scores) && inputs.length > 0 && scores.length === inputs.length
            && scores.every((score, index) => Number.isFinite(score) && score >= 0 && score <= inputs[index].maxScore);
    },
    _matchesScores(inputs, scores) {
        return this._validate(scores, inputs) && inputs.every(({ element }, index) =>
            element.value.trim() !== '' && Number(element.value) === scores[index]);
    },
    _sameSingle(snapshot) {
        return !!snapshot && !this._isCheckedSwitch(this._batchSwitch())
            && snapshot.task === this.getTaskIdentifier() && snapshot.number === this._paperNumber()
            && snapshot.identity === this.getPaperIdentity();
    },
    fillScores(scores) {
        this.lastFillError = '';
        const inputs = this.getScoreInputs();
        if (!this._validate(scores, inputs) || !this._sameSingle(this._imageSnapshot)) return false;
        if (this._keyboardAutoSubmit()) {
            this.lastFillError = '请先关闭诊学网的键盘自动提交，再继续批改';
            return false;
        }
        inputs.forEach(({ element }, index) => this._setScore(element, scores[index]));
        this._imageSnapshot.scores = [...scores];
        return this._matchesScores(inputs, scores);
    },
    requiresSubmissionReceipt: true,
    async submitGrade(guard = {}) {
        this.lastSubmitError = '';
        const snapshot = this._imageSnapshot;
        const button = this._submitButton();
        const count = this._reviewedCount();
        if (!button || count === null || guard.signal?.aborted || guard.isCurrent?.() === false
            || !this._sameSingle(snapshot) || snapshot.sent || this._keyboardAutoSubmit()
            || !this._matchesScores(this.getScoreInputs(), snapshot.scores)) return false;
        const event = this._submitEvent();
        snapshot.sent = true;
        this._submitted = snapshot;
        button.dispatchEvent(event);
        // 发送后只校验任务。平台换卷时原卷校验会按设计返回 false。
        for (let i = 0; i < 150; i++) {
            if (guard.signal?.aborted || guard.isCurrentTask?.() === false || !this._route()
                || this._isCheckedSwitch(this._batchSwitch())) return false;
            if (this._reviewedCount() === count + 1 && snapshot.task === this.getTaskIdentifier()) return true;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        this.lastSubmitError = '诊学网尚未确认保存，请核对已阅量和回评列表';
        return false;
    },
    async waitForNextPaper(oldUrl, guard = {}) {
        const previous = this._submitted;
        const oldKey = this._normalizedImageUrl(oldUrl);
        if (!previous || !oldKey || previous.identity !== JSON.stringify([oldKey])) return false;
        for (let i = 0; i < 50; i++) {
            if (guard.signal?.aborted || !this._route() || this._isCheckedSwitch(this._batchSwitch())) return false;
            const inputs = this.getScoreInputs();
            const identity = this.getPaperIdentity();
            const number = this._paperNumber();
            if (identity && identity !== previous.identity && (!previous.number || (number && number !== previous.number))
                && previous.task === this.getTaskIdentifier() && this._submitButton()
                && inputs.length && inputs.every(item => !item.element.value.trim())) return true;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return false;
    },
    isRegradeMode() { return /回评中|退出回评|复评中|重评中/.test(document.body.textContent || ''); }
};

(function registerZhenxueCampusAdapter() {
    if (!ZhenxueCampusAdapter.shouldInitialize()) return;
    let settled = false;
    const attempt = () => {
        if (settled || !ZhenxueCampusAdapter.isMarkingPage()) return false;
        const existing = window.__AI_MARKER_ADAPTER__;
        if (!existing) window.__AI_MARKER_ADAPTER__ = ZhenxueCampusAdapter;
        settled = true;
        observer?.disconnect();
        return true;
    };
    let observer;
    if (!attempt()) {
        observer = new MutationObserver(attempt);
        observer.observe(document.documentElement || document.body, { childList: true, subtree: true, attributes: true });
        attempt();
    }
})();
