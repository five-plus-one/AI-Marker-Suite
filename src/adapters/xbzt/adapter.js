const XBZT_ORIGIN = 'https://cxbc.xbzt.cn';
const XBZT_ROUTE = /^\/task\/([1-9]\d*)\/grading\/?$/;
const XBZT_PAPER_API = /^\/api\/teaching\/grading\/tasks\/([1-9]\d*)\/papers\/([1-9]\d*)$/;
const XBZT_GRADE_API = /^\/api\/teaching\/grading\/tasks\/([1-9]\d*)\/papers\/([1-9]\d*)\/questions\/([1-9]\d*)\/grade$/;
const XBZT_ID = /^[1-9]\d*$/;
const XBZT_ASSET_ORIGIN = 'https://xbzg-dxsy.oss-cn-beijing.aliyuncs.com';

function xbztAnswerUrl(value) {
    try {
        const url = new URL(value);
        return url.origin === XBZT_ASSET_ORIGIN && !url.username && !url.password && !url.hash
            && /^\/uploads\/[^/]+\/student-answer\/image\//.test(url.pathname) ? url.href : null;
    } catch (_) { return null; }
}

function xbztResponse(request) {
    if (request.status < 200 || request.status >= 300) return null;
    try {
        const payload = request.responseType === 'json' ? request.response : JSON.parse(request.responseText);
        return payload?.code === 200 && payload.status === true ? payload : null;
    } catch (_) { return null; }
}

const XbztAdapter = {
    name: '小步智堂',
    id: 'xbzt',
    iconUrl: '',
    urlPatterns: [XBZT_ORIGIN + '/*'],

    shouldInitialize() {
        return location.origin === XBZT_ORIGIN;
    },

    _onGradingRoute() {
        return this.shouldInitialize() && XBZT_ROUTE.test(location.pathname);
    },

    _route() {
        if (!this._onGradingRoute()) return null;
        const task = XBZT_ROUTE.exec(location.pathname)[1];
        const search = new URLSearchParams(location.search);
        const question = search.get('questionNumber'), paper = search.get('studentPaperId'), answer = search.get('answerId');
        if (![question, paper, answer].every(value => XBZT_ID.test(value || ''))) return null;
        return { task, question, paper, answer, taskId: `xbzt:${task}:${question}`, identity: `xbzt:${task}:${question}:${paper}:${answer}` };
    },

    _question(route = this._route()) {
        const observed = this._observedPaper;
        if (!route || !observed || observed.task !== route.task || observed.paper !== route.paper) return null;
        return observed.questions?.get(route.identity) || null;
    },

    _findModeSelect(selects) {
        return [...selects].find(select => [...select.options].some(option => option.value === 'BY_QUESTION'));
    },

    getGradingStartError() {
        if (!this._onGradingRoute()) return '';
        const selects = document.querySelector('.grading-workbench')?.querySelectorAll('select') || [];
        return this._findModeSelect(selects)?.value === 'BY_STUDENT'
            ? '请在小步智堂左上角切换为「按题阅」，再开始 AI 批改。' : '';
    },

    _view() {
        const route = this._route();
        const question = this._question(route);
        const root = this._onGradingRoute() && document.querySelector('.grading-workbench');
        if (!question || question.status !== 'PENDING' || question.canGrade !== true || !question.urls?.length || !root) return null;
        const canvas = root.querySelector('.fabric-whiteboard canvas.lower-canvas');
        const fields = [...root.querySelectorAll('input[type="number"][min="0"][max][step]')].filter(MarkingPaper.visible);
        const buttons = [...root.querySelectorAll('button')].filter(button =>
            button.textContent.trim() === '提交分数' && MarkingPaper.visible(button));
        if (!MarkingPaper.visible(canvas) || !canvas.width || !canvas.height || fields.length !== 1 || buttons.length !== 1) return null;
        const [element] = fields, [button] = buttons;
        const maxScore = Number(element.max), roundStep = Number(element.step);
        if (element.disabled || element.readOnly || element.matches(':disabled') || button.matches(':disabled')
            || button.getAttribute('aria-disabled') === 'true' || !(maxScore > 0) || maxScore !== question.maxScore
            || !Number.isFinite(roundStep) || roundStep <= 0) return null;
        const selects = [...root.querySelectorAll('select')];
        const mode = this._findModeSelect(selects);
        const label = selects.find(select => select.value === route.question && /^第.+题/.test(select.selectedOptions[0]?.textContent.trim()))
            ?.selectedOptions[0]?.textContent.trim().split(' · ')[0];
        if (!label || !mode || mode.disabled || this._hasNotice(root, 'span', '题目详情')
            || this._hasNotice(root, 'div.bg-green-600.select-none', '已阅')) return null;
        return { ...route, root, element, button, label, mode: mode.value, maxScore, roundStep, urls: question.urls };
    },

    _hasNotice(root, selector, text) {
        return [...root.querySelectorAll(selector)].some(element => element.textContent.trim() === text && MarkingPaper.visible(element));
    },

    getTaskIdentifier() { return this._route()?.taskId || ''; },
    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },
    getPaperIdentity() { return this._view()?.identity || ''; },
    isMarkingPage() { return this._onGradingRoute() && !!document.querySelector('.grading-workbench'); },
    isRegradeMode() {
        const status = this._question()?.status;
        return status === 'MANUAL_MARKED' || status === 'AUTO_MARKED' || (!!this._saved && this._saved.identity === this._route()?.identity);
    },

    async detectMarkingPage() {
        for (let count = 0; this._onGradingRoute() && count < 25; count++) {
            if (this._view()) return true;
            if (this.isRegradeMode()) return false;
            await abortableGradingDelay(200);
        }
        return false;
    },

    getScoreInputs() {
        const view = this._view();
        if (!view) return [];
        const { element, label, maxScore, roundStep } = view;
        return [{ element, label, maxScore, roundStep, index: 0 }];
    },

    getQuestionContext() {
        return nativeQuestionContext(this.getScoreInputs(), this.getTaskIdentifier());
    },

    async gatherAnswerImages() {
        const view = this._view();
        this._gathered = view?.mode === 'BY_QUESTION' ? view : null;
        return this._gathered?.urls.slice() || [];
    },

    _matches(view, gathered) {
        return !!view && !!gathered && view.identity === gathered.identity && view.mode === gathered.mode
            && view.urls.length === gathered.urls.length && view.urls.every((url, index) => url === gathered.urls[index]);
    },

    async fetchImageAsBase64(url, signal) {
        const gathered = this._gathered;
        if (!this._matches(this._view(), gathered) || !gathered.urls.includes(url)) throw new Error('当前答卷已变化，请重新读取');
        const image = await fetchImageAsBase64(url, signal, { autoRefreshOn403: false });
        if (this._gathered !== gathered || !this._matches(this._view(), gathered)) throw new Error('当前答卷已变化，请重新读取');
        return image;
    },

    fillScores(scores) {
        this._filled = null;
        const view = this._view(), score = scores?.[0];
        this.lastFillError = this.getGradingStartError() || '请核对小步智堂当前答卷和分数后重新给分';
        if (!this._matches(view, this._gathered) || this._pending || this._attempted === view.identity
            || !Array.isArray(scores) || scores.length !== 1 || !Number.isFinite(score) || score < 0 || score > view.maxScore
            || Math.abs(score / view.roundStep - Math.round(score / view.roundStep)) > 1e-8) return false;

        const element = view.element, page = element.ownerDocument.defaultView;
        const setValue = Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, 'value').set;
        setValue.call(element, String(score));
        element.dispatchEvent(new page.Event('input', { bubbles: true }));
        if (!this._matches(this._view(), view) || element.value === '' || element.valueAsNumber !== score) return false;
        this._filled = { view, score };
        this.lastFillError = '';
        return true;
    },

    async submitGrade(guard = {}) {
        if (this._pending) return false;
        const filled = this._filled;
        await guard.verify?.();
        const view = this._view();
        this.lastSubmitError = this.getGradingStartError() || '请在小步智堂核对当前答卷是否已保存';
        if (!filled || filled !== this._filled || !this._matches(view, filled.view) || this._pending
            || this._attempted === view.identity || view.element.value === '' || view.element.valueAsNumber !== filled.score
            || guard.signal?.aborted || guard.isCurrent?.() === false) return false;

        this._filled = this._saved = null;
        this._attempted = view.identity;
        const saved = await new Promise(resolve => {
            const finish = value => {
                clearTimeout(timer);
                guard.signal?.removeEventListener('abort', cancel);
                this._pending = null;
                resolve(value);
            };
            const cancel = () => finish(false);
            const timer = setTimeout(cancel, 15000);
            this._pending = { view, score: filled.score, finish, request: null };
            guard.signal?.addEventListener('abort', cancel, { once: true });
            try { view.button.click(); } catch (_) { cancel(); }
        });
        if (saved) {
            this._saved = view;
            this.lastSubmitError = '';
        }
        return saved;
    },

    isGradingTaskComplete() {
        const root = this._onGradingRoute() && document.querySelector('.grading-workbench');
        return !!this._saved && this.getTaskIdentifier() === this._saved.taskId
            && !!root && this._hasNotice(root, 'h3', '阅卷完成');
    },

    async waitForNextPaper(_oldUrl, { paperId, taskId, signal } = {}) {
        const previous = this._saved;
        if (!previous || (paperId && paperId !== previous.identity) || (taskId && taskId !== previous.taskId)) return false;
        let candidate;
        const deadline = Date.now() + 20000;
        while (!signal?.aborted && Date.now() < deadline) {
            const task = this.getTaskIdentifier();
            if ((task && task !== previous.taskId) || !this._onGradingRoute() || this.isGradingTaskComplete()) return false;
            const view = this._view();
            const next = view && view.paper !== previous.paper && view.mode === previous.mode ? view.identity : null;
            if (next && next === candidate) return true;
            candidate = next;
            try { await abortableGradingDelay(200, signal); } catch (_) { return false; }
        }
        return false;
    },

    observeWorkbench(page) {
        // 只观察原站已经发出的答卷读取及提交，不重复发起请求。
        const prototype = page.XMLHttpRequest.prototype;
        const { open, send } = prototype;
        const tracked = new WeakMap();
        const adapter = this;
        prototype.open = function(method, url, ...options) {
            const result = open.call(this, method, url, ...options);
            tracked.delete(this);
            if (adapter._onGradingRoute()) {
                try {
                    const target = new URL(url, XBZT_ORIGIN);
                    if (target.origin === XBZT_ORIGIN) {
                        const verb = String(method).toUpperCase();
                        const pattern = verb === 'GET' ? XBZT_PAPER_API : verb === 'POST' ? XBZT_GRADE_API : null;
                        const match = pattern?.exec(target.pathname);
                        if (match) tracked.set(this, match.slice(1));
                    }
                } catch (_) {}
            }
            return result;
        };
        prototype.send = function(body) {
            const match = tracked.get(this);
            if (match?.length === 2) adapter._observePaper(this, match);
            if (match?.length === 3) adapter._observeGrade(this, match, body);
            return send.apply(this, arguments);
        };
    },

    _observePaper(request, [task, paper]) {
        const observation = { task, paper };
        this._observedPaper = observation;
        request.addEventListener('load', () => {
            if (this._observedPaper !== observation) return;
            const payload = xbztResponse(request);
            const data = payload?.data?.data ?? payload?.data;
            if (String(data?.paperId) !== paper || !Array.isArray(data.questions)) return;
            const questions = new Map();
            for (const question of data.questions) {
                const key = String(question?.answerId);
                const number = String(question?.questionNumber);
                if (!XBZT_ID.test(key) || !XBZT_ID.test(number)) continue;
                const identity = `xbzt:${task}:${number}:${paper}:${key}`;
                if (questions.has(identity)) {
                    questions.set(identity, null);
                    continue;
                }
                const images = Array.isArray(question.questionImageUrls) ? question.questionImageUrls.map(xbztAnswerUrl) : [];
                questions.set(identity, {
                    urls: images.includes(null) ? [] : [...new Set(images)],
                    maxScore: Number(question.maxScore),
                    status: String(question.markingStatus || question.gradingStatus || '').toUpperCase(),
                    canGrade: question.canGrade,
                });
            }
            observation.questions = questions;
        }, { once: true });
    },

    _observeGrade(request, [task, paper, question], body) {
        const pending = this._pending;
        if (!pending || pending.request || task !== pending.view.task || paper !== pending.view.paper || question !== pending.view.question) return;
        try {
            const payload = JSON.parse(body);
            if (payload.score !== pending.score || payload.gradingMode !== pending.view.mode) return;
        } catch (_) { return; }
        pending.request = request;
        request.addEventListener('loadend', () => {
            if (this._pending !== pending) return;
            pending.finish(!!xbztResponse(request));
        }, { once: true });
    },
};

if (XbztAdapter.shouldInitialize()) {
    const xbztPage = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
    if (xbztPage.XMLHttpRequest) XbztAdapter.observeWorkbench(xbztPage);
    window.__AI_MARKER_ADAPTER__ = XbztAdapter;
}

