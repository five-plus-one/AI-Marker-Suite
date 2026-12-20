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
    _scoreInput() {
        return [...document.querySelectorAll('form.questionScrollBox input.el-input__inner, input[id^="input_"]')]
            .find(element => this._visible(element) && !element.disabled && !element.readOnly) || null;
    },
    _formItem(input = this._scoreInput()) {
        if (!input) return null;
        return typeof input.closest === 'function' ? input.closest('.el-form-item') : input.parentElement || null;
    },
    _maxScore() {
        const box = this._formItem();
        const text = box?.textContent || '';
        const match = text.match(/(\d+(?:\.\d+)?)\s*分/);
        return match ? Number(match[1]) : 0;
    },
    _question() {
        const label = this._formItem()?.querySelector?.('.el-form-item__label');
        return label?.textContent?.replace(/\s+/g, ' ').trim() || '';
    },
    _images() {
        const batchMode = this._route() && this._isCheckedSwitch(this._batchSwitch()) && this._batchCards().length > 0;
        const selector = batchMode
            ? '.batchImgItem img'
            : '#singleReviewDom img, #singleImgDom img, .singleImgBox img';
        return [...document.querySelectorAll(selector)]
            .filter(image => this._visible(image) && image.complete && image.naturalWidth > 0
                && /^https?:/i.test(image.currentSrc || image.src)
                && !String(image.className || '').includes('collectImg')
                && !String(image.className || '').includes('exceptionImg')
                && !String(image.className || '').includes('temporaryImg'))
            .filter(image => batchMode ? image.closest('.batchImgItem') : true);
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
    _batchCardKey(card) {
        if (!card) return '';
        return [...card.querySelectorAll('img')]
            .filter(image => this._visible(image) && image.complete && image.naturalWidth > 0
                && /^https?:/i.test(image.currentSrc || image.src))
            .map(image => this._normalizedImageUrl(image.currentSrc || image.src))
            .join('|');
    },
    _findBatchCard(key) {
        return this._batchCards().find(card => this._batchCardKey(card) === key) || null;
    },
    _reviewedCount() {
        const text = document.body?.textContent || '';
        const match = text.match(/我的已阅量\s*[：:]\s*(\d+)/);
        return match ? Number(match[1]) : null;
    },
    _batch() {
        if (!this._route() || !this._isCheckedSwitch(this._batchSwitch())) return null;
        const cards = this._batchCards();
        const input = this._scoreInput();
        const submit = [...document.querySelectorAll('button.submitBtn, .submitBtn')]
            .find(button => this._visible(button) && !button.disabled) || null;
        if (!cards.length || !input || !submit) return null;

        const papers = [];
        for (const [index, card] of cards.entries()) {
            const images = [...card.querySelectorAll('img')]
                .filter(image => this._visible(image) && image.complete && image.naturalWidth > 0
                    && /^https?:/i.test(image.currentSrc || image.src));
            if (!images.length) return null;
            const imageUrls = images.map(image => image.currentSrc || image.src);
            const imageKey = this._batchCardKey(card) || imageUrls.map(url => this._normalizedImageUrl(url)).join('|');
            papers.push({
                key: imageKey || `card-${index}`,
                revision: JSON.stringify([this.getTaskIdentifier(), imageKey || `card-${index}`]),
                imageUrls,
                element: card,
            });
        }

        const maxScore = this._maxScore();
        const rawStep = Number(input.step);
        const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 0.01;
        if (!(maxScore > 0)) return null;
        return {
            papers,
            input,
            submit,
            maxScore,
            step,
            ready: !input.value.trim() && !submit.disabled,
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
            papers: batch.papers.map(({ key, revision, imageUrls, element }) => ({ key, revision, imageUrls, element })),
            submissionReady: batch.ready,
            submitTogether: false,
        };
    },
    prepareMultiPaper() {
        const batch = this._batch();
        if (!batch) return '请等待批量答题卡图片加载完成。';
        if (batch.input.value.trim()) return '请先清空评分框中的分数，再开始批量批改。';
        return batch.ready ? '' : '请等待评分面板就绪。';
    },
    _setBatchScore(input, score) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(input, String(score)); else input.value = String(score);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new Event('blur', { bubbles: true }));
    },
    async _cancelBatchSelection() {
        const button = [...document.querySelectorAll('button')]
            .find(element => this._visible(element) && (element.textContent || '').replace(/\s+/g, '') === '全部取消');
        button?.click();
        for (let i = 0; i < 10; i++) {
            if (!this._batchCards().some(card => card.classList.contains('is-active'))) return true;
            await new Promise(resolve => setTimeout(resolve, 30));
        }
        return !this._batchCards().some(card => card.classList.contains('is-active'));
    },
    async submitMultiPaperGroup(group) {
        const batch = this._batch();
        if (!batch || !group?.isCurrent?.() || group.signal?.aborted || group.taskKey !== this.getTaskIdentifier()
            || !Array.isArray(group.papers) || group.papers.length !== 1) return 'blocked';
        const target = group.papers[0];
        const paper = batch.papers.find(item => item.key === target.key);
        const score = target.scores?.[0] ?? target.score;
        if (!paper || paper.revision !== target.revision || !Number.isFinite(score)
            || score < 0 || score > batch.maxScore) return 'blocked';

        if (!await this._cancelBatchSelection()) return 'blocked';
        const liveCard = this._findBatchCard(target.key);
        if (!liveCard) return 'blocked';
        liveCard.click();
        for (let i = 0; i < 20; i++) {
            if (group.signal?.aborted || !group.isCurrent()) return 'blocked';
            const selectedCard = this._findBatchCard(target.key);
            if (selectedCard?.classList.contains('is-active')) break;
            await new Promise(resolve => setTimeout(resolve, 30));
        }
        const selectedCard = this._findBatchCard(target.key);
        if (!selectedCard?.classList.contains('is-active')) return 'blocked';

        const currentBatch = this._batch();
        if (!currentBatch || currentBatch.papers.find(item => item.key === target.key)?.revision !== target.revision)
            return 'blocked';
        this._setBatchScore(currentBatch.input, score);
        if (currentBatch.input.value.trim() !== String(score) || currentBatch.submit.disabled) return 'blocked';
        const reviewedCount = this._reviewedCount();
        group.onDispatch?.();
        currentBatch.submit.click();

        for (let i = 0; i < 150; i++) {
            if (group.signal?.aborted) return 'unknown';
            const nextReviewedCount = this._reviewedCount();
            if (reviewedCount !== null && nextReviewedCount !== null && nextReviewedCount > reviewedCount) return 'saved';
            if (!this._findBatchCard(target.key)) return 'saved';
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return 'unknown';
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
        const input = this._scoreInput();
        const maxScore = this._maxScore();
        if (!input || !(maxScore > 0) || !this._question()) return null;
        return nativeQuestionContext([{ label: this._question(), maxScore }], this.getTaskIdentifier());
    },
    getPaperIdentity() {
        const images = this._images();
        if (!images.length) return null;
        return JSON.stringify(images.map(image => (image.currentSrc || image.src).replace(/[?&]t=[^&]*/g, '')));
    },
    async gatherAnswerImages() {
        const identity = this.getPaperIdentity();
        if (!identity) return [];
        this._imageSnapshot = { identity, urls: this._images().map(image => image.currentSrc || image.src) };
        return this._imageSnapshot.urls.slice();
    },
    async fetchImageAsBase64(url, signal) {
        if (this.isMultiPaperMode()) {
            const batch = this._batch();
            if (!batch?.papers.some(paper => paper.imageUrls.includes(url)))
                throw Error('答卷内容已变化，请重新读取');
            return fetchImageAsBase64(url, signal);
        }
        if (!this._imageSnapshot?.urls.includes(url) || this.getPaperIdentity() !== this._imageSnapshot.identity)
            throw Error('答卷内容已变化，请重新读取');
        return fetchImageAsBase64(url, signal);
    },
    getScoreInputs() {
        const input = this._scoreInput(), maxScore = this._maxScore();
        return this.isMarkingPage() && input && maxScore > 0
            ? [{ element: input, index: 0, label: this._question(), maxScore, questionId: this._question() }]
            : [];
    },
    detectSubQuestions() { return []; },
    _validate(scores, inputs) {
        return Array.isArray(scores) && scores.length === 1 && inputs.length === 1
            && typeof scores[0] === 'number' && Number.isFinite(scores[0])
            && scores[0] >= 0 && scores[0] <= inputs[0].maxScore;
    },
    fillScores(scores) {
        const inputs = this.getScoreInputs();
        if (!this._validate(scores, inputs)) return false;
        if (this.getPaperIdentity() !== this._imageSnapshot?.identity) return false;
        const input = inputs[0].element;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(input, String(scores[0])); else input.value = String(scores[0]);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new Event('blur', { bubbles: true }));
        return input.value === String(scores[0]);
    },
    async submitGrade(guard = {}) {
        if (guard.signal?.aborted || guard.isCurrent?.() === false) return false;
        const button = document.querySelector('.submitBtn');
        if (!button || button.disabled || !this.getScoreInputs()[0]?.element?.value) return false;
        const beforeIdentity = this.getPaperIdentity();
        const beforeReviewedCount = this._reviewedCount();
        button.click();
        for (let i = 0; i < 100; i++) {
            if (guard.signal?.aborted || guard.isCurrent?.() === false) return false;
            const nextIdentity = this.getPaperIdentity();
            const nextReviewedCount = this._reviewedCount();
            const identityChanged = beforeIdentity && nextIdentity && nextIdentity !== beforeIdentity;
            const countChanged = beforeReviewedCount === null || nextReviewedCount === null
                || nextReviewedCount > beforeReviewedCount;
            if (identityChanged && countChanged) return this.isMarkingPage();
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return false;
    },
    isRegradeMode() { return /回评|复评|重评/.test(document.body.textContent || ''); }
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
