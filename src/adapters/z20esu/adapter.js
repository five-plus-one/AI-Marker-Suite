// 教师和监控小组长工作台在同源主框架中切换正评、回评和管理页。
const Z20esuAdapter = {
    id: 'z20esu',
    name: '浙江省 Z20 联盟',
    urlPatterns: [
        '*://z20esu.com/exam/teacher/index.jsp*', '*://*.z20esu.com/exam/teacher/index.jsp*',
        '*://z20esu.com/exam/monitor_group/index.jsp*', '*://*.z20esu.com/exam/monitor_group/index.jsp*'
    ],
    requiresSubmissionReceipt: true,

    shouldInitialize() {
        const { protocol, hostname, pathname } = window.location;
        return /^https?:$/.test(protocol) && /(^|\.)z20esu\.com$/i.test(hostname)
            && (pathname === '/exam/teacher/index.jsp' || pathname === '/exam/monitor_group/index.jsp');
    },

    _mainFrame() {
        const frames = document.querySelectorAll('frame#mainFrame, frame[name="main"]');
        return frames.length === 1 ? frames[0] : null;
    },

    _page() {
        if (!this.shouldInitialize()) return null;
        const frame = this._mainFrame();
        const doc = frame?.contentDocument;
        if (!doc || !frame.getClientRects().length) return null;
        const url = new URL(doc.URL);
        const result = url.pathname === '/exam/teacher/score_OK.jsp';
        if (url.origin !== window.location.origin || (!result && url.pathname !== '/exam/teacher/test_paper.jsp')) {
            this._exam = null;
            return null;
        }
        if (doc.readyState === 'loading') return null;
        // POST 直接返回下一份正评表单，地址栏可能没有试卷参数。
        const queryExam = url.searchParams.get('paper_id');
        const formExam = doc.querySelector('#form3 input[name="paper_id"]')?.value;
        if (queryExam && formExam && queryExam !== formExam) return null;
        const exam = queryExam ?? formExam ?? (result && this._exam?.frame === frame ? this._exam.id : null);
        const question = doc.querySelector('#b select[name="que_id"]');
        const label = question?.selectedOptions[0]?.text.trim();
        const input = doc.querySelector('#b input#sco[name="score"]');
        const submit = doc.querySelector('input#Submit[type="submit"]');
        const form = input?.form;
        if (!exam || !question?.value || !label || !form || form.id !== 'form3' || submit?.form !== form
            || form.method !== 'post' || new URL(form.action).origin !== url.origin
            || new URL(form.action).pathname !== '/exam/teacher/score_OK.jsp'
            || !input.getClientRects().length || !submit.getClientRects().length) return null;
        const maxScore = Number(input.parentElement.textContent.match(/(?:<=|≤)\s*(\d+(?:\.\d+)?)/)?.[1]);
        const marks = Array.from(doc.querySelectorAll('input[name="zongfen"][type="button"]'))
            .filter(button => !button.disabled && /^\d+(?:\.\d+)?$/.test(button.value))
            .map(button => Number(button.value));
        if (!(maxScore > 0) || !marks.includes(0) || !marks.includes(maxScore)) return null;
        this._exam = { frame, id: exam };
        const task = 'z20esu_' + JSON.stringify([url.origin, exam, question.value, label]);
        const labels = Array.from(doc.querySelectorAll('#b .H1'), el => el.textContent.trim());
        const read = pattern => labels.map(text => text.match(pattern)?.[1]).find(Boolean);
        const serial = read(/^试卷密号[：:]\s*(\d+)$/);
        const count = Number(read(/^您已评阅[：:]\s*(\d+)$/));
        const images = doc.querySelectorAll('#divimage img[id^="ClickImage"]');
        const image = images.length === 1 ? images[0] : null;
        const src = image?.currentSrc;
        const ready = serial && image?.complete && image.naturalWidth && image.naturalHeight
            && src && src === image.src && new URL(src).origin === url.origin
            && new URL(src).pathname === '/exam/showimage' && new URL(src).searchParams.has('path');
        const id = ready ? JSON.stringify([task, serial, src]) : null;
        return { frame, doc, task, label, serial, count, image, src, id, input, submit, maxScore, marks };
    },

    // 换卷期间只保留任务标识。取图、填分和确认回执仍需完整的新页面。
    _transitionTask() {
        const frame = this._mainFrame();
        if (!this._transition || this._transition.frame !== frame || !this.shouldInitialize()) return '';
        const doc = frame?.contentDocument;
        if (!doc || !frame.getClientRects().length) return '';
        const url = new URL(doc.URL);
        return url.origin === window.location.origin && url.pathname === '/exam/teacher/score_OK.jsp'
            ? this._transition.task : '';
    },

    isMarkingPage() { return !!this.getTaskIdentifier(); },
    async detectMarkingPage() { return !!this._page(); },
    getTaskIdentifier() { return this._page()?.task || this._transitionTask(); },
    getPaperIdentity() { return this._page()?.id || null; },
    getScoreInputs() {
        const page = this._page();
        return page ? [{ element: page.input, label: page.label, index: 0, maxScore: page.maxScore }] : [];
    },
    getQuestionContext() { return nativeQuestionContext(this.getScoreInputs(), this.getTaskIdentifier()); },

    async gatherAnswerImages() {
        const page = this._page();
        if (!page?.id) return [];
        // 使用已解码的原图，避免再次请求带访问参数的图片。
        const canvas = document.createElement('canvas');
        canvas.width = page.image.naturalWidth;
        canvas.height = page.image.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(page.image, 0, 0);
        const data = canvas.toDataURL('image/jpeg', 0.96);
        if (!data.startsWith('data:image/jpeg;base64,') || page.id !== this.getPaperIdentity()) return [];
        this._collected = page.id;
        return [data];
    },

    async fetchImageAsBase64(data) { return data.split(',')[1]; },

    _writable(page, score) {
        return page?.id && Number.isInteger(page.count) && Number.isFinite(score)
            && score >= 0 && score <= page.maxScore && page.marks.includes(score)
            && !page.input.readOnly && !page.input.disabled && !page.submit.disabled
            && !page.doc.querySelector('input[name="zidongtijiao"]:checked')
            && !page.doc.querySelector('#b select[name="biaozhi"] option:checked:not([value="0"])');
    },

    _matches(pending) {
        const page = this._page();
        return this._writable(page, pending.score) && page.id === pending.id && page.count === pending.count
            && page.maxScore === pending.maxScore && page.input === pending.input && page.submit === pending.submit
            && page.input.value.trim() !== '' && Number(page.input.value) === pending.score;
    },

    fillScores(scores) {
        const previous = this._pending;
        this._pending = null;
        const page = this._page();
        this.lastFillError = '请核对当前答卷、总分和打分板允许的分值。';
        if (page?.doc.querySelector('input[name="zidongtijiao"]:checked')) {
            this.lastFillError = '请先关闭阅卷平台的自动提交。';
            return false;
        }
        if (this._submitting || !Array.isArray(scores) || scores.length !== 1
            || !this._writable(page, scores[0]) || page.id !== this._collected || page.id === this._sent) return false;
        if (page.input.value.trim() && !(previous && this._matches(previous))) {
            this.lastFillError = '总分框已有分数，请核对后再继续。';
            return false;
        }
        const pending = { ...page, score: scores[0] };
        page.input.value = String(pending.score);
        for (const type of ['input', 'change']) {
            page.input.dispatchEvent(new page.doc.defaultView.Event(type, { bubbles: true }));
            if (!this._matches(pending)) return false;
        }
        this._pending = pending;
        this.lastFillError = '';
        return true;
    },

    async submitGrade(guard) {
        const pending = this._pending;
        this._pending = null;
        if (!pending || this._submitting || guard?.signal?.aborted || !this._matches(pending)) return false;
        this._submitting = true;
        try {
            await guard?.verify?.();
            if (guard?.signal?.aborted || guard?.isCurrent?.() === false || !this._matches(pending)) return false;
            this._sent = pending.id;
            this._receipt = null;
            this.lastSubmitError = '请在进度查询或正评回评中核对本卷是否已保存。';
            this._transition = { frame: pending.frame, task: pending.task };
            pending.submit.click();
            for (let i = 0; i < 120; i++) {
                if (guard?.signal?.aborted) return false;
                const next = this._page();
                if (next && (next.frame !== pending.frame || next.task !== pending.task)) return false;
                if (next?.id && next.serial !== pending.serial && next.src !== pending.src
                    && next.count === pending.count + 1 && !next.input.value.trim()) {
                    this._receipt = { from: pending.id, to: next.id, task: next.task };
                    this.lastSubmitError = '';
                    return true;
                }
                await new Promise(resolve => setTimeout(resolve, 125));
            }
            return false;
        } finally {
            this._transition = null;
            this._submitting = false;
        }
    },

    async waitForNextPaper(oldImageUrl, options = {}) {
        const receipt = this._receipt;
        return !!receipt && !options.signal?.aborted && (!options.taskId || options.taskId === receipt.task)
            && (!options.paperId || options.paperId === receipt.from) && this.getPaperIdentity() === receipt.to;
    },
};

if (Z20esuAdapter.shouldInitialize() && !window.__AI_MARKER_ADAPTER__) {
    window.__AI_MARKER_ADAPTER__ = Z20esuAdapter;
}
