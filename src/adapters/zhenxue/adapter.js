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
        return [...document.querySelectorAll('.batchImgItem img, img')]
            .filter(image => this._visible(image) && image.complete && image.naturalWidth > 0
                && /^https?:/i.test(image.currentSrc || image.src)
                && !String(image.className || '').includes('collectImg')
                && !String(image.className || '').includes('exceptionImg')
                && !String(image.className || '').includes('temporaryImg'))
            .filter(image => image.closest('.batchImgItem'));
    },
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
        button.click();
        await new Promise(resolve => setTimeout(resolve, 500));
        return !guard.signal?.aborted && this.isMarkingPage();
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
