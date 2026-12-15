// C30 单题阅卷。名单包含已评和预取的学生，当前卷以阅卷组件为准。
const C30Adapter = {
    name: 'C30教育云',
    id: 'c30',
    urlPatterns: ['*://zy.iclass30.com/*'],
    iconUrl: '',
    requiresSubmissionReceipt: true,
    questionContextOptional: true,

    shouldInitialize() { return window.location.hostname === 'zy.iclass30.com'; },
    isMarkingPage() { return window.location.hash.includes('/webCorrect'); },

    async detectMarkingPage() {
        if (!this.isMarkingPage()) return false;
        try {
            return !!await waitForElement(C30_SELECTORS.PAGE, 8000);
        } catch (_) { return false; }
    },

    _grader() {
        // 输入组件和打分栏都持有 curStu，只有阅卷组件管理画布和保存。
        const root = typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
        const app = (root.document || document).querySelector('#app')?.__vue__;
        if (!app) return null;
        const todo = [app];
        while (todo.length) {
            const vm = todo.pop();
            if (vm._isDestroyed) continue;
            if (vm.curStu && vm.curQues && typeof vm.switchStu === 'function'
                && typeof vm.saveCorrectResult === 'function') return vm;
            todo.push(...(vm.$children || []));
        }
        return null;
    },

    _questionLabel() {
        const value = document.querySelector(C30_SELECTORS.QUESTION_SELECT)?.value?.trim();
        return value && value !== '请选择题目' ? value : this._grader()?.curQues.quesName || '';
    },

    getQuestionContext() {
        const label = this._questionLabel();
        if (!label) return null;
        const maxScore = this.getScoreInputs()[0]?.maxScore;
        return nativeQuestionContext([{ label, maxScore }], this.getTaskIdentifier());
    },

    getTaskIdentifier() {
        const work = this._getUrlParams().workId || this._grader()?.workId;
        return [work, this._questionLabel()].filter(Boolean).join('_') || window.location.href;
    },

    getGradingTaskIdentifier() {
        const vm = this._grader();
        return vm?.workId && vm.curQues.quesId && this._questionLabel() ? this.getTaskIdentifier() : '';
    },

    getScoreInputs() {
        const element = document.querySelector(C30_SELECTORS.SCORE_INPUT);
        if (!element) return [];
        const maxScore = Number(element.placeholder?.match(/满分\s*(\d+(?:\.\d+)?)/)?.[1] || 0);
        return [{ element, label: element.placeholder, index: 0, maxScore }];
    },

    _selected(vm) {
        if (!vm?.workId || !vm.curQues.quesId || !vm.curStu.shwId) return null;
        const key = JSON.stringify([vm.workId, vm.curQues.quesId, vm.curStu.shwId]);
        // 核心日志仅使用页内序号，原生卷号保留在适配器内。
        this._ids ||= new Map();
        if (!this._ids.has(key)) this._ids.set(key, 'c30-' + (this._ids.size + 1));
        return this._ids.get(key);
    },

    getSelectedPaperIdentity() { return this._selected(this._grader()); },

    _snapshot() {
        if (!this.isMarkingPage()) return null;
        const vm = this._grader();
        const id = this._selected(vm);
        if (!id || vm.isBatchCorrect || vm.isAudio || vm.isLoading || vm.isShowLoadErr || vm.noData
            || vm.isShowNoStu || vm.isShowEnd || vm.isSubmitIng || vm.scoreMask?.isShow
            || vm.curQues.isCorrect === 0 && vm.curQues.quesList?.length) return null;
        const canvas = document.querySelector(C30_SELECTORS.ANSWER_CANVAS);
        const [unit] = this.getScoreInputs();
        if (!canvas?.width || !canvas.height || !MarkingPaper.visible(canvas)
            || !unit || !MarkingPaper.visible(unit.element) || unit.element.disabled) return null;
        const student = vm.curStu;
        const resource = vm.stuResList?.[vm.stuResIndex || 0];
        if (!resource || !resource.source) return null;
        const task = this.getGradingTaskIdentifier();
        if (!task) return null;
        return { id, vm, task, canvas, unit, student, resource, work: vm.workId, question: vm.curQues.quesId,
            paper: student.shwId, review: Number(vm.isReview) === 2 };
    },

    _same(a, b) {
        return !!a && !!b && a.id === b.id && a.task === b.task && a.canvas === b.canvas
            && a.resource === b.resource && a.student === b.student && a.unit.element === b.unit.element;
    },

    getPaperIdentity() { return this._snapshot()?.id || null; },

    getPaperWaitKeys() {
        const id = this.getPaperIdentity();
        return id ? [id] : [];
    },

    async gatherAnswerImages() {
        const paper = this._snapshot();
        if (!paper || this._blocked === paper.id || (!paper.review && paper.student.correctState === 1)) return [];
        await new Promise(resolve => setTimeout(resolve, 150));
        if (!this._same(paper, this._snapshot())) return [];
        const data = paper.canvas.toDataURL('image/png');
        if (!data.startsWith('data:image/png;base64,') || data.length <= 1000
            || !this._same(paper, this._snapshot())) return [];
        this._captured = paper;
        return [data];
    },

    async fetchImageAsBase64(url) {
        return url.startsWith('data:') ? url.split(',')[1] : fetchImageAsBase64(url);
    },

    fillScores(scores) {
        this._pending = null;
        const paper = this._snapshot();
        this.lastFillError = '请核对当前答卷和分数后继续';
        if (!paper || !this._same(this._captured, paper) || this._blocked === paper.id
            || !paper.review && paper.student.correctState === 1 || !Array.isArray(scores)
            || scores.length !== 1 || !['number', 'string'].includes(typeof scores[0])
            || String(scores[0]).trim() === '') return false;
        const score = Number(scores[0]);
        if (!Number.isFinite(score) || score < 0 || !(paper.unit.maxScore > 0)
            || Number(paper.vm.curQues.quesScore) !== paper.unit.maxScore || score > paper.unit.maxScore) return false;
        this._pending = { paper, score };
        this.lastFillError = '';
        return true;
    },

    // 观察原站自己的请求，填分前就绑定本次保存。只读响应，不接管发送与重试。
    _observeSaves() {
        const page = typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
        const proto = (page.XMLHttpRequest || XMLHttpRequest).prototype;
        const open = proto.open, send = proto.send, adapter = this;
        const saves = new WeakSet();
        proto.open = function(method, url, ...rest) {
            saves.delete(this);
            try {
                const path = new URL(url, window.location.href).pathname;
                if (String(method).toUpperCase() === 'POST' && path.endsWith('/cloudexam/saveCorrectData')) saves.add(this);
            } catch (_) {}
            return open.call(this, method, url, ...rest);
        };
        proto.send = function(...args) {
            const attempt = adapter._saving;
            if (attempt && saves.has(this)) {
                try { adapter._bindReceipt(attempt, this, args[0]); }
                catch (_) { attempt.finish(false); }
            }
            return send.apply(this, args);
        };
    },

    _bindReceipt(attempt, xhr, body) {
        const fields = new URLSearchParams(body);
        const { paper, score } = attempt;
        const answers = JSON.parse(fields.get('correctJson'));
        if (attempt.sent || fields.get('workId') !== String(paper.work)
            || fields.get('shwId') !== String(paper.paper) || !Array.isArray(answers) || answers.length !== 1
            || String(answers[0].quesId) !== String(paper.question)
            || !['string', 'number'].includes(typeof answers[0].score)
            || String(answers[0].score).trim() === '' || Number(answers[0].score) !== score) {
            attempt.finish(false);
            return;
        }
        attempt.sent = true;
        xhr.addEventListener('loadend', () => {
            if (this._saving !== attempt) return;
            let result;
            try { result = typeof xhr.response === 'object' ? xhr.response : JSON.parse(xhr.responseText); }
            catch (_) {}
            attempt.finish(xhr.status >= 200 && xhr.status < 300 && result?.code === 1);
        }, { once: true });
    },

    _enterScore(paper, score) {
        const field = paper.unit.element;
        const shortcut = Array.from(field.closest('.score-tab')?.querySelectorAll(C30_SELECTORS.SCORE_BTN) || [])
            .find(button => MarkingPaper.visible(button) && button.textContent.trim() === String(score));
        if (shortcut) shortcut.click();
        else {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(field, String(score));
            field.dispatchEvent(new Event('input', { bubbles: true }));
        }
    },

    async submitGrade(guard = {}) {
        const pending = this._pending;
        if (!pending || this._saving || guard.signal?.aborted || guard.isCurrent?.() === false) return false;
        this._pending = null;
        const { paper, score } = pending;
        const field = paper.unit.element;
        this.lastSubmitError = '请核对当前答卷和打分栏后继续';
        if (!this._same(paper, this._snapshot()) || this._blocked === paper.id
            || !paper.review && (paper.student.correctState === 1 || field.value.trim())
            || field.readOnly || typeof paper.vm.getAutoCorrect !== 'function') return false;
        const auto = paper.vm.getAutoCorrect();
        const button = auto ? null : document.querySelector(C30_SELECTORS.SUBMIT);
        if (!auto && (!button || button.disabled || !MarkingPaper.visible(button))) return false;

        return new Promise(resolve => {
            const cancel = () => attempt.finish(false);
            const attempt = this._saving = { paper, score, sent: false, finish: ok => {
                if (this._saving !== attempt) return;
                this._saving = null;
                clearTimeout(timer);
                guard.signal?.removeEventListener('abort', cancel);
                this.lastSubmitError = ok ? '' : '未确认成绩已保存，请在阅卷平台核对后继续';
                if (ok) this._submitted = paper;
                if (ok || attempt.sent) this._blocked = paper.id;
                resolve(ok);
                guard.onObservation?.('c30-save', { sent: attempt.sent, accepted: ok });
            }};
            const timer = setTimeout(cancel, 16000);
            guard.signal?.addEventListener('abort', cancel, { once: true });
            try {
                this._enterScore(paper, score);
                if (!auto) {
                    // 手动提交模式只点击本打分栏的提交按钮。输入事件已触发保存时不再点击。
                    Promise.resolve().then(() => {
                        if (this._saving !== attempt || attempt.sent || paper.vm.isSubmitIng) return;
                        const value = paper.student.stuScores;
                        if (guard.isCurrent?.() === false || !this._same(paper, this._snapshot())
                            || paper.vm.getAutoCorrect() || !String(value ?? '').trim() || Number(value) !== score
                            || button !== document.querySelector(C30_SELECTORS.SUBMIT)
                            || !MarkingPaper.visible(button) || button.disabled) return cancel();
                        button.click();
                    }).catch(cancel);
                }
            } catch (_) { cancel(); }
        });
    },

    getPaperWaitProblem() {
        const vm = this._grader();
        if (vm?.isShowLoadErr && !vm.isLoading) return '上一份成绩已保存，请在阅卷平台重新加载当前答卷后继续';
        return '';
    },

    isGradingTaskComplete() {
        const vm = this._grader();
        return !!(vm && !vm.isLoading && !vm.isSubmitIng && (vm.isShowEnd || vm.isShowNoStu));
    },

    waitForNextPaper(_oldUrl, context = {}) {
        const old = context.paperId || context.paperWaitKeys?.[0] || this._submitted?.id || this.getPaperIdentity();
        const { signal } = context;
        if (!old || signal?.aborted) return Promise.resolve(false);
        const before = [this._submitted, this._captured].find(paper => paper?.id === old);
        const task = context.taskId || before?.task || this.getGradingTaskIdentifier();
        const deadline = Date.now() + 30000;
        return new Promise(resolve => {
            let previous;
            const finish = value => {
                clearInterval(timer);
                signal?.removeEventListener('abort', abort);
                resolve(value);
            };
            const abort = () => finish(false);
            const timer = setInterval(() => {
                if (signal?.aborted || Date.now() >= deadline || this.isGradingTaskComplete() || this.getPaperWaitProblem()
                    || !this.isMarkingPage()) return finish(false);
                const current = this._snapshot();
                if (current && (current.task !== task || before && current.question !== before.question)) return finish(false);
                if (!current || current.id === old || current.canvas === before?.canvas
                    || !current.review && (current.student.correctState === 1 || current.unit.element.value.trim())) {
                    previous = null;
                    return;
                }
                if (this._same(current, previous)) return finish(true);
                previous = current;
            }, 200);
            signal?.addEventListener('abort', abort, { once: true });
        });
    },

    isRegradeMode() { return Number(this._grader()?.isReview ?? this._getUrlParams().isReview) === 2; },

    _getUrlParams() {
        try {
            const data = new URLSearchParams(window.location.hash.split('?')[1] || '').get('data');
            if (data) return JSON.parse(data);
        } catch (_) {}
        return {};
    },
};

if (C30Adapter.shouldInitialize()) {
    C30Adapter._observeSaves();
    window.__AI_MARKER_ADAPTER__ = C30Adapter;
}
