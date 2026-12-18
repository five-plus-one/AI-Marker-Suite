// 启鸣达人大数据精准教学系统的单份评阅。答卷、满分和进度取自原站页面数据，输入和提交均使用页面上的控件。
const QimingdarenAdapter = {
    id: 'qimingdaren',
    name: '启鸣达人',
    iconUrl: '',
    urlPatterns: ['*://ks.qimingdaren.com/*'],
    useDetectedScoreStep: true,
    scoreDetectionLabel: '读取当前题分值',
    requiresSubmissionReceipt: true,

    shouldInitialize() {
        const { protocol, hostname } = window.location;
        return /^https?:$/.test(protocol) && hostname === 'ks.qimingdaren.com';
    },

    _page() {
        return typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
    },

    isMarkingPage() {
        return this.shouldInitialize() && window.location.pathname === '/readpaper/center';
    },

    _vm() { return this._page().vmApp || null; },

    // 任务按考试、科目和当前小题区分。答卷加载期间小题仍然可读。
    _task() {
        if (!this.isMarkingPage()) return null;
        const params = new URLSearchParams(window.location.search);
        const exam = params.get('examId'), paper = params.get('examPaperId');
        const vm = this._vm(), question = vm?.questions?.[vm.questionsIndex];
        if (!/^\d+$/.test(exam || '') || !/^\d+$/.test(paper || '') || !question?.id) return null;
        return { exam, paper, question, key: 'qimingdaren_' + JSON.stringify([exam, paper, question.id]) };
    },
    getTaskIdentifier() { return this._task()?.key || ''; },
    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },

    // 平台的提示和确认框由教师处理，助手不代为确认。保存中的加载提示不阻断观察。
    _dialogOpen() {
        return [...document.querySelectorAll('.modal.in, .layui-layer:not(.layui-layer-loading)')]
            .some(MarkingPaper.visible);
    },

    _idleDialog() {
        return [...document.querySelectorAll('.modal.in, .layui-layer:not(.layui-layer-loading)')]
            .find(el => MarkingPaper.visible(el) && /三分钟未进行打分操作|继续阅卷/.test(el.textContent || ''));
    },

    _continueIdleDialog() {
        const dialog = this._idleDialog();
        if (!dialog) return false;
        const button = [...dialog.querySelectorAll('.layui-layer-btn0, a, button')]
            .find(el => MarkingPaper.visible(el) && el.textContent.trim() === '继续');
        if (!button) return false;
        button.click();
        return true;
    },

    _board() {
        const task = this._task(), vm = this._vm();
        if (!task) return null;
        const inputs = [...document.querySelectorAll('#scoreMine')].filter(MarkingPaper.visible);
        const input = inputs[0], question = task.question;
        const max = Number(question.score), step = Number(vm.ifScoreStep);
        if (inputs.length !== 1 || !input?.form || input.readOnly || input.disabled
            || !(max > 0) || !Number.isFinite(max) || !(step > 0) || !Number.isFinite(step)) return null;
        return { task, vm, question, input, submit: input.form.querySelector('button[type="submit"]'), max, step };
    },

    // 当前显示的一份待阅答卷。合并题、步骤分、分点打分、批量、回评和横向排列需要教师手动给分。
    _paper() {
        const board = this._board();
        if (!board || this._dialogOpen()) return null;
        const { task, question, vm, max } = board;
        const [answer] = vm.nowQuestions || [];
        if (vm.pageType !== 1 || vm.pageSize !== 1 || vm.isCut === 2 || question.isStep === 1 || question.pointScale === 1
            || vm.scoreMode !== 1 || vm.scoreMineReadonly || vm.isCrosswise || vm.markSaveSubmit || vm.minReadTime?.time > 0
            || !answer || answer.show !== true || answer.selected !== true || answer.examStudentSubjectiveId == null
            || !board.submit || board.submit.disabled || !MarkingPaper.visible(board.submit)) return null;
        if (String(answer.examPaperQuestionItemId) !== String(question.examPaperQuestionItemId)
            || Number(answer.scoreValue) !== max || Number(vm.scoreFull) !== max) return null;
        const files = answer.files;
        if (!Array.isArray(files) || !files.length || files.length > 6) return null;
        // 页面上的图片须与这份答卷的切图地址逐一对应，且已全部解码。
        const urls = files.map(file => file.fileUrl + (file.fileUrl.includes('?') ? '&' : '?') + 'v=' + vm.timeV);
        const images = [...document.querySelectorAll('#paperContent .papers-img img')].filter(MarkingPaper.visible);
        if (images.length !== urls.length || images.some((image, i) => image.getAttribute('src') !== urls[i]
            || !image.complete || !(image.naturalWidth > 0) || !(image.naturalHeight > 0))) return null;
        const keys = MarkingPaper.imageKeys(urls);
        if (keys.length !== urls.length) return null;
        const identity = JSON.stringify([task.key, String(answer.examStudentSubjectiveId), keys]);
        return { ...board, answer, identity, urls, keys, images };
    },

    _paperSnapshot() {
        const paper = this._paper();
        return paper ? { ready: true, urls: paper.urls, keys: paper.keys, identity: paper.identity } : { ready: false };
    },

    getPaperIdentity() { return this._paper()?.identity || null; },
    getSelectedPaperIdentity() { return this.getPaperIdentity(); },
    getPaperWaitKeys(urls) { return MarkingPaper.imageKeys(urls); },

    async detectMarkingPage() {
        for (let i = 0; i < 30 && this.isMarkingPage(); i++) {
            if (this._board()) return true;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return false;
    },

    getScoreInputs() {
        const board = this._board(), number = String(board?.question.structureNumber ?? '').trim();
        return board && number
            ? [{ element: board.input, label: '第' + number + '题', index: 0, maxScore: board.max, roundStep: board.step }]
            : [];
    },

    getQuestionContext() {
        const units = this.getScoreInputs();
        return nativeQuestionContext(units, units.length ? this.getTaskIdentifier() : undefined);
    },

    // 不能自动给分的原因。loading 和 image 表示答卷仍在加载，其余情况由教师处理。
    _problem() {
        if (!this.isMarkingPage()) return { code: 'page', message: '请进入启鸣达人的阅卷页面后再批改。' };
        const vm = this._vm();
        if (!vm?.questions?.length) return { code: 'loading', message: '请等待阅卷页面加载完成。' };
        if (vm.pageType !== 1) return { code: 'review', message: '回评和被打回的试卷请在平台上手动给分。' };
        if (vm.isCut === 2) return { code: 'question', message: '合并题需要逐空给分，请在平台上手动批改。' };
        const question = vm.questions[vm.questionsIndex];
        if (question?.isStep === 1 || question?.pointScale === 1) return { code: 'question', message: '步骤分题目请在平台上手动批改。' };
        if (vm.scoreMode !== 1) return { code: 'mode', message: '请点击试卷右侧的「打分」，切回输入分数的模式。' };
        if (vm.isCrosswise) return { code: 'mode', message: '请先关闭答卷的横向排列。' };
        if (vm.pageSize !== 1) return { code: 'batch', message: '请在「批量批改」中改为每页 1 份后再使用批改助手。' };
        if (this._dialogOpen()) return { code: 'dialog', message: '请先处理平台上的提示或弹窗。' };
        if (!Array.isArray(vm.nowQuestions)) return { code: 'loading', message: '答卷尚未就绪，请等待加载，或点击平台上的「继续」阅卷。' };
        if (!vm.nowQuestions.length) return { code: 'empty', message: '当前没有可以批改的答卷。' };
        const board = this._board();
        if (!board) return { code: 'loading', message: '请等待阅卷页面的打分栏加载完成。' };
        if (String(vm.scoreMine).trim() !== '' || board.input.value.trim() !== '') return { code: 'filled', message: '分数框已有分数，请先核对或清空。' };
        if (!this._paper()) return { code: 'image', message: '请等待本份答卷的图片加载完成。' };
        return null;
    },

    getGradingStartError() { return this._problem()?.message || ''; },

    prepareGrading(options) {
        this._completed = false;
        this._notice = '';
        if (options?.signal && this._continueIdleDialog()) {
            return (async () => {
                for (let i = 0; i < 25 && !options.signal.aborted; i++) {
                    if (this._paper()) break;
                    await abortableGradingDelay(150, options.signal);
                }
                this.lastFillError = this.getGradingStartError();
                return !this.lastFillError;
            })();
        }
        this.lastFillError = this.getGradingStartError();
        return !this.lastFillError;
    },

    async gatherAnswerImages() {
        const continued = this._continueIdleDialog();
        const problem = this._problem();
        // 答卷、图片仍在加载或刚自动点击「继续阅卷」时继续等待，其余情况不取图。
        if (!continued && problem && problem.code !== 'loading' && problem.code !== 'image') return [];
        return MarkingPaper.gather(this);
    },

    _clipRect(image) {
        const container = image?.closest?.('.cut') || image?.parentElement;
        if (!container) return null;
        const raw = container.style?.clip || getComputedStyle(container).clip || '';
        const match = /^rect\(\s*([-\d.]+)px[\s,]+([-\d.]+)px[\s,]+([-\d.]+)px[\s,]+([-\d.]+)px\s*\)$/i.exec(raw.trim());
        if (!match) return null;
        const [, top, right, bottom, left] = match.map(Number);
        const w = image.offsetWidth || image.clientWidth, h = image.offsetHeight || image.clientHeight;
        if (!(w > 0) || !(h > 0) || !(right > left) || !(bottom > top)) return null;
        const sx = Math.max(0, Math.round(left * image.naturalWidth / w));
        const sy = Math.max(0, Math.round(top * image.naturalHeight / h));
        const sw = Math.min(image.naturalWidth - sx, Math.round((right - left) * image.naturalWidth / w));
        const sh = Math.min(image.naturalHeight - sy, Math.round((bottom - top) * image.naturalHeight / h));
        if (!(sw > 0) || !(sh > 0) || (sx === 0 && sy === 0 && sw >= image.naturalWidth && sh >= image.naturalHeight)) return null;
        return { sx, sy, sw, sh };
    },

    async _cropBase64(data, rect, signal) {
        const page = this._page();
        const img = new page.Image();
        await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = () => reject(new Error('答卷切图解码失败。'));
            img.src = 'data:image/png;base64,' + data;
        });
        if (signal?.aborted) throw new Error('用户主动暂停');
        const canvas = document.createElement('canvas');
        canvas.width = rect.sw;
        canvas.height = rect.sh;
        const ctx = canvas.getContext('2d');
        if (!ctx) return data;
        ctx.drawImage(img, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.sw, rect.sh);
        return canvas.toDataURL('image/png').split(',')[1];
    },

    async fetchImageAsBase64(url, signal) {
        const current = () => {
            const paper = this._paper();
            return paper && paper.identity === this._gatheredPaperSnapshot?.identity && paper.urls.includes(url) ? paper : null;
        };
        const before = current();
        if (!before) throw new Error('答卷已切换，请重新读取。');
        const index = before.urls.indexOf(url);
        const rect = this._clipRect(before.images?.[index]);
        const data = await fetchImageAsBase64(url, signal);
        if (!current()) throw new Error('答卷已切换，请重新读取。');
        if (!rect) return data;
        const cropped = await this._cropBase64(data, rect, signal);
        if (!current()) throw new Error('答卷已切换，请重新读取。');
        return cropped;
    },

    _fits(score, step) {
        return Math.abs(score / step - Math.round(score / step)) < 1e-9;
    },

    // 分数框、页面数据和答卷得分三处都显示同一个非空分数时，才确认是助手填入的分数。
    _matches(paper, filled) {
        const shown = paper && [paper.input.value, paper.vm.scoreMine, paper.answer.readScore].map(value => String(value).trim());
        return !!paper && shown.every(value => value !== '' && Number(value) === filled.score) && paper.identity === filled.identity
            && paper.input === filled.input && paper.answer === filled.answer && paper.max === filled.max && paper.step === filled.step;
    },

    async fillScores(scores) {
        this._filled = null;
        this.lastFillError = '请核对当前答卷和分数后再批改。';
        const paper = this._paper(), score = scores?.[0];
        if (!paper || this._saving || this._gatheredPaperSnapshot?.identity !== paper.identity || scores?.length !== 1
            || !Number.isFinite(score) || score < 0 || score > paper.max || !this._fits(score, paper.step)) return false;
        // 分数框里只能是空值或助手刚才填入的分数，保留教师的手动给分。
        const written = this._written;
        if ((String(paper.input.value).trim() !== '' || String(paper.vm.scoreMine).trim() !== '' || String(paper.answer.readScore).trim() !== '')
            && !(written?.identity === paper.identity && paper.input.value.trim() !== '' && Number(paper.input.value) === written.score)) {
            this.lastFillError = '分数框已有分数，请先核对或清空。';
            return false;
        }
        const filled = { identity: paper.identity, input: paper.input, answer: paper.answer, score, step: paper.step, max: paper.max };
        // 原站的分数框不支持自动提交。经原站输入框同步答卷得分，回读一致后才允许提交。
        const page = this._page(), signal = window.aiGradingState?.abortController?.signal;
        Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, 'value').set.call(paper.input, String(score));
        paper.input.dispatchEvent(new page.Event('input', { bubbles: true }));
        try { await abortableGradingDelay(80, signal); } catch (error) { if (!signal?.aborted) throw error; }
        if (!this._matches(this._paper(), filled)) return false;
        this._filled = filled;
        this._written = { identity: paper.identity, score };
        this.lastFillError = '';
        return true;
    },

    // 原站把答卷得分连同答卷编号一起保存。只观察这次提交发出的保存请求和平台的确认结果。
    _observeMark(body, xhr) {
        const receipt = this._receipt;
        if (!receipt?.pending) return;
        receipt.requested = true;
        if (receipt.sent) return;
        const text = typeof body === 'string' ? body : '';
        let rows = null;
        try {
            const fields = new URLSearchParams(text);
            if (/(?:^|&)markType=0(?:&|$)/.test(text)) rows = JSON.parse(fields.get('questionScores') || 'null');
        } catch (_) { /* 请求内容不是这份答卷的表单 */ }
        const [row] = Array.isArray(rows) ? rows : [];
        if (!Array.isArray(rows) || rows.length !== 1 || !row || String(row.examStudentSubjectiveId) !== receipt.student
            || String(row.examPaperQuestionItemId) !== receipt.item || Number(row.readScore) !== receipt.score) return;
        receipt.sent = true;
        xhr.addEventListener('loadend', () => {
            let reply = null;
            try {
                reply = xhr.status === 200 && xhr.responseText ? JSON.parse(xhr.responseText) : null;
            } catch (_) { /* 平台返回异常内容时按未保存处理 */ }
            receipt.saved = String(reply?.code) === '200' && !!reply.data && typeof reply.data === 'object';
            receipt.finish = receipt.saved ? reply.data : null;
            receipt.error = receipt.saved ? '' : (reply?.msg || ('HTTP ' + xhr.status));
        }, { once: true });
    },

    _finish(receipt, notice) {
        receipt.complete = true;
        this._completed = true;
        this._notice = notice;
        this.lastSubmitError = '';
        return true;
    },

    async submitGrade(guard = {}) {
        const filled = this._filled;
        this._filled = null;
        this.lastSubmitError = '请核对当前答卷和得分后再提交。';
        if (!filled || this._saving || guard.signal?.aborted) return false;
        await guard.verify?.();
        const paper = this._paper();
        if (!this._matches(paper, filled) || guard.signal?.aborted || guard.isCurrent?.() === false) return false;
        const { vm, answer, question, task, submit } = paper;
        if (submit.disabled || vm.minReadTime?.time > 0) return false;
        if (question.lowScoreWarn > 0 && filled.score < Number(question.lowScoreWarn)) {
            this.lastSubmitError = '得分低于平台的低分提示线，请在平台上确认分数并手动提交。';
            return false;
        }
        this._completed = false;
        this._notice = '';
        this.lastSubmitError = '平台尚未确认保存，请先核对这份答卷的得分。';
        this._saving = true;
        const receipt = this._receipt = { pending: true, from: filled.identity, to: '', task: task.key, requested: false, sent: false,
            saved: false, error: '', student: String(answer.examStudentSubjectiveId), item: String(question.examPaperQuestionItemId), score: filled.score };
        try {
            submit.click();
            for (let i = 0; i < 40 && !receipt.requested && !vm.markSaveSubmit; i++) {
                if (guard.signal?.aborted || task.key !== this.getTaskIdentifier()) return false;
                await abortableGradingDelay(50, guard.signal);
            }
            if (!receipt.requested && !vm.markSaveSubmit) {
                // 原站校验没有通过，未发出保存请求。
                receipt.pending = false;
                guard.onNotDispatched?.();
                this.lastSubmitError = '平台没有发出这份答卷的提交，请核对得分后重试。';
                return false;
            }
            for (let i = 0; i < 240; i++) {
                if (guard.signal?.aborted || task.key !== this.getTaskIdentifier()) return false;
                if (receipt.error) {
                    this.lastSubmitError = '平台未保存这份答卷：' + receipt.error;
                    return false;
                }
                if (receipt.saved) {
                    const finish = receipt.finish || {};
                    if (finish.meFinish || finish.totalFinish) {
                        return this._finish(receipt, finish.totalFinish ? '本题阅卷进度已全部完成。'
                            : '本题分配的答卷已批完，可在平台上选择下一题或帮阅。');
                    }
                    const next = this._paper();
                    if (next && next.identity !== filled.identity) {
                        receipt.to = next.identity;
                        this.lastSubmitError = '';
                        return true;
                    }
                    if (Array.isArray(vm.nowQuestions) && !vm.nowQuestions.length && i > 10) {
                        return this._finish(receipt, '本题已没有待批改的答卷，请在平台上核对阅卷进度。');
                    }
                    // 平台已确认保存。下一份尚未显示时由 waitForNextPaper 继续核对。
                    if (i >= 150) {
                        this.lastSubmitError = '';
                        return true;
                    }
                }
                await abortableGradingDelay(125, guard.signal);
            }
        } catch (error) {
            if (!guard.signal?.aborted) throw error;
            return false;
        } finally {
            receipt.pending = false;
            this._saving = false;
        }
        this.lastSubmitError = '平台尚未确认保存，请先核对这份答卷的得分。';
        return false;
    },

    isGradingTaskComplete() { return this._completed === true; },
    getPostSubmitNotice() { return this._completed ? this._notice : ''; },

    async waitForNextPaper(oldImageUrl, context = {}) {
        const receipt = this._receipt;
        if (!receipt?.saved || context.signal?.aborted || receipt.task !== this.getTaskIdentifier()) return false;
        if (context.taskId && context.taskId !== receipt.task) return false;
        if (context.paperId && context.paperId !== receipt.from) return false;
        const identity = this.getPaperIdentity();
        return !!identity && (receipt.to ? identity === receipt.to : identity !== receipt.from);
    },

    // 原站对每份答卷计时三分钟，到点收回并等待教师确认。助手处理当前答卷期间为其续时，若已弹出确认框则自动点击「继续」。
    _holdPaper() {
        const vm = this._vm(), state = window.aiGradingState;
        if (!vm || !state?.isRunning || state.isPaused) {
            this._held = null;
            return;
        }
        if (this._continueIdleDialog()) return;
        const identity = this.getPaperIdentity();
        if (!identity) {
            this._held = null;
            return;
        }
        if (this._held?.identity !== identity) this._held = { identity, since: Date.now() };
        // 同一份答卷最多续时十分钟，助手长时间没有进展时交还原站计时。
        if (Date.now() - this._held.since <= 10 * 60 * 1000 && vm.batchIntervalTime > 0 && vm.batchIntervalTime <= 60) vm.batchIntervalTime = 180;
    },

    initializePage() {
        const prototype = this._page().XMLHttpRequest?.prototype;
        if (!prototype || this._observing === prototype) return;
        this._observing = prototype;
        const adapter = this, open = prototype.open, send = prototype.send, marking = new WeakMap();
        prototype.open = function (method, url, ...rest) {
            marking.delete(this);
            try {
                const target = new URL(url, location.href);
                if (method.toUpperCase() === 'POST' && target.origin === location.origin && target.pathname === '/api/marking/mark') {
                    marking.set(this, true);
                }
            } catch (_) { /* 由原站处理地址错误 */ }
            return open.call(this, method, url, ...rest);
        };
        prototype.send = function (body) {
            if (marking.get(this)) {
                try { adapter._observeMark(body, this); } catch (_) { /* 原站请求继续执行 */ }
            }
            return send.apply(this, arguments);
        };
        this._holdTimer = setInterval(() => this._holdPaper(), 5000);
    }
};

if (QimingdarenAdapter.shouldInitialize() && !window.__AI_MARKER_ADAPTER__) {
    window.__AI_MARKER_ADAPTER__ = QimingdarenAdapter;
    QimingdarenAdapter.initializePage();
}
