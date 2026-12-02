const DAMEIJIA_ORIGIN = 'http://116.204.47.45:9999';
const DAMEIJIA_MARKING = '/edei/awardPointAction!yuejuanjsp.action';
const DAMEIJIA_IMAGE = '/edei/imageAction!getTeacherAppScoreImage.action';

const DameijiaAdapter = {
    id: 'dameijia',
    name: '达美嘉',
    iconUrl: '',
    urlPatterns: [`http://116.204.47.45${DAMEIJIA_MARKING}*`],
    _attempted: new Set(),

    shouldInitialize() {
        return location.origin === DAMEIJIA_ORIGIN && location.pathname === DAMEIJIA_MARKING;
    },

    _page() {
        return typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
    },

    _task() {
        if (!this.shouldInitialize()) return null;
        const params = new URLSearchParams(location.search);
        const keys = ['exam', 'grade', 'subject', 'exampaperNum', 'groupNum', 'f_questionNum'];
        const values = keys.map(key => params.get(key));
        if (!values.every(value => value && /^\d+$/.test(value))) return null;
        return {
            id: `dameijia:${values.join(':')}`,
            question: values.at(-1),
            label: params.get('f_questionName'),
            crossPage: params.get('cross_page')
        };
    },

    getTaskIdentifier() { return this._task()?.id || ''; },
    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },
    getPaperIdentity() { return this._paperSnapshot().identity || ''; },

    isMarkingPage() {
        return this.shouldInitialize() && !!document.querySelector('#demoCanvas canvas');
    },

    isRegradeMode() {
        const vm = this._page().vm;
        return vm?.active2 === true || vm?.status === 'huiping';
    },

    _modeError(vm) {
        if (vm.tasklist?.length > 1 || vm.scoreRuleList?.length > 1 || vm.threePingInfo) {
            return '达美嘉当前支持普通单题阅卷。';
        }
        if (vm.panelType === 'biaofen') return '请将打分方式切换到“一键打分”或“键盘打分”。';
        if (vm.autoValue === true || document.querySelector('#auto')?.checked) {
            return '请关闭达美嘉的“自动提交”，再开始批改。';
        }
        if (vm.tasklist?.length === 1 && vm.tasklist[0].isException !== 'F') {
            return '请在达美嘉核对当前答卷的状态。';
        }
        return '';
    },

    getGradingStartError() {
        const vm = this._page().vm;
        return this.isMarkingPage() && vm?.status === 'yuejuan' ? this._modeError(vm) : '';
    },

    async detectMarkingPage() {
        for (let check = 0; this.shouldInitialize() && check < 40; check++) {
            if (this.isRegradeMode()) return false;
            if (this._paperSnapshot().ready || this.getGradingStartError()) return true;
            await abortableGradingDelay(200);
        }
        return false;
    },

    _paperSnapshot() {
        const task = this._task();
        const page = this._page();
        const vm = page.vm;
        const canvas = document.querySelector('#demoCanvas canvas');
        const unready = { ready: false };
        if (!task || !vm || vm.status !== 'yuejuan' || this.isRegradeMode() || this._modeError(vm)
            || vm.autoValue !== false || !vm.imgCompleted || vm.submitStatus || vm.inputDisabled
            || !['shubiao', 'shuzi'].includes(vm.panelType) || String(vm.groupEntiy?.stat) !== '1'
            || vm.tasklist?.length !== 1 || vm.scoreRuleList?.length !== 1 || !MarkingPaper.visible(canvas)) return unready;

        const entry = vm.tasklist[0];
        const rule = vm.scoreRuleList[0];
        const inputs = [...document.querySelectorAll('.panel .groupListDiv .item input.form-control')].filter(MarkingPaper.visible);
        const element = inputs[0];
        const maxScore = Number(entry.fullScore);
        const label = String(entry.groupName ?? '').trim();
        if (inputs.length !== 1 || element.disabled || String(entry.questionNum) !== task.question
            || String(rule.questionNum) !== task.question || (task.label && label !== task.label)
            || !label || !Number.isFinite(maxScore) || maxScore <= 0 || Number(rule.fullScore) !== maxScore) return unready;

        const paperId = String(entry.scoreId ?? '');
        const hcanvas = page.hcanvas;
        const image = hcanvas?.canvas === canvas ? hcanvas.getImage?.()?.image : null;
        if (!/^\d+$/.test(paperId) || !image?.complete || !image.naturalWidth || !image.naturalHeight || !image.src) return unready;
        const url = new URL(image.src, location.href);
        if (url.origin !== DAMEIJIA_ORIGIN || url.pathname !== DAMEIJIA_IMAGE
            || url.searchParams.get('scoreId') !== paperId || url.searchParams.get('crossPage') !== task.crossPage) return unready;

        const values = rule.qList1?.length ? rule.qList1 : rule.qList2;
        if (!Array.isArray(values) || !values.length) return unready;
        const allowed = values.map(value => value == null || value === '' ? NaN : Number(value));
        if (allowed.some(score => !Number.isFinite(score) || score < 0 || score > maxScore || !Number.isInteger(score * 2))) return unready;
        const step = Number(rule.buchang);
        const roundStep = String(rule.scoreRuleType) === '1' && (step === 1 || step === 0.5) ? step : undefined;
        return {
            ready: true, taskId: task.id, paperId, identity: JSON.stringify([task.id, paperId]), urls: [url.href],
            image, element, entry, vm, label, maxScore, allowed, roundStep
        };
    },

    getScoreInputs() {
        const view = this._paperSnapshot();
        return view.ready ? [{
            element: view.element, index: 0, label: `第${view.label}题`, maxScore: view.maxScore, roundStep: view.roundStep
        }] : [];
    },

    getQuestionContext() {
        return nativeQuestionContext(this.getScoreInputs(), this.getTaskIdentifier());
    },

    gatherAnswerImages() { return MarkingPaper.gather(this); },

    _samePaper(a, b) {
        return a?.ready && b?.ready && a.identity === b.identity && a.entry === b.entry
            && a.element === b.element && a.image === b.image && a.urls[0] === b.urls[0]
            && a.maxScore === b.maxScore && a.roundStep === b.roundStep && a.allowed.join() === b.allowed.join();
    },

    async fetchImageAsBase64(url, signal) {
        const view = this._paperSnapshot();
        if (signal?.aborted || !this._samePaper(view, this._gatheredPaperSnapshot) || url !== view.urls[0]) {
            throw new Error('请重新读取达美嘉当前答卷。');
        }
        // 使用原图，避免阅卷画布上的缩放、裁切和标记影响识别。
        const canvas = document.createElement('canvas');
        canvas.width = view.image.naturalWidth;
        canvas.height = view.image.naturalHeight;
        canvas.getContext('2d').drawImage(view.image, 0, 0);
        const data = canvas.toDataURL('image/png');
        if (!data.startsWith('data:image/png;base64,')) throw new Error('暂时无法读取达美嘉答卷图片。');
        return data.slice('data:image/png;base64,'.length);
    },

    fillScores(scores) {
        const previous = this._filled;
        this._filled = null;
        this.lastFillError = this.getGradingStartError() || '请核对达美嘉当前答卷与可选分值。';
        const view = this._paperSnapshot();
        const score = scores?.[0];
        if (this._submitting || !this._samePaper(view, this._gatheredPaperSnapshot)
            || this._attempted.has(view.identity) || !Array.isArray(scores) || scores.length !== 1
            || !view.allowed.includes(score)) return false;
        if (view.entry.score !== '' && !(this._samePaper(view, previous?.view) && view.entry.score === previous.score)) {
            this.lastFillError = '达美嘉已显示给分，请核对后继续。';
            return false;
        }
        // 平台分数框在一键打分时是只读控件，从阅卷状态渲染。
        view.entry.score = String(score);
        this._filled = { view, score: String(score) };
        this.lastFillError = '';
        return true;
    },

    async submitGrade(guard = {}) {
        const filled = this._filled;
        if (!filled || this._submitting) return false;
        this.lastSubmitError = this.getGradingStartError() || '请在达美嘉核对这一份答卷的提交结果。';
        this._submitting = true;
        try {
            await guard.verify?.();
            await filled.view.vm.$nextTick();
            const view = this._paperSnapshot();
            const button = document.querySelector('.panel .submitDiv button.submit');
            const count = view.vm?.perGroupInfo_curUserCompletedTotal;
            if (guard.signal?.aborted || guard.isCurrent?.() === false || !this._samePaper(view, filled.view)
                || filled !== this._filled || this._attempted.has(view.identity) || !Number.isInteger(count)
                || (filled.score !== '0' && view.vm.timeWarning) || view.entry.score !== filled.score
                || view.element.value !== filled.score || !MarkingPaper.visible(button) || button.disabled
                || button.getAttribute('aria-disabled') === 'true') return false;

            this._attempted.add(view.identity);
            this._filled = this._saved = null;
            button.click();
            for (let check = 0; check < 100 && !guard.signal?.aborted; check++) {
                if (this.getTaskIdentifier() !== view.taskId || this.isRegradeMode() || guard.isCurrentTask?.() === false) return false;
                // 原站保存请求成功后才增加个人工作量并开始取下一份。
                if (view.vm.perGroupInfo_curUserCompletedTotal === count + 1 && view.vm.tasklist?.[0] !== view.entry) {
                    this._saved = view;
                    this.lastSubmitError = '';
                    return true;
                }
                await abortableGradingDelay(200, guard.signal);
            }
        } catch (_) {
            return false;
        } finally {
            this._submitting = false;
        }
        return false;
    },

    isGradingTaskComplete() {
        const vm = this._page().vm;
        return !!this._saved && this._saved.taskId === this.getTaskIdentifier()
            && vm?.status === 'tishiinfo' && vm.tishi === '您的阅卷工作量已完成，不可多阅了';
    },

    async waitForNextPaper(_oldUrl, { paperId, taskId, signal } = {}) {
        const saved = this._saved;
        if (!saved || (paperId && saved.identity !== paperId) || (taskId && saved.taskId !== taskId)) return false;
        let candidate = null;
        try {
            for (let check = 0; check < 120 && !signal?.aborted; check++) {
                if (this.getTaskIdentifier() !== saved.taskId || this.isRegradeMode() || this.isGradingTaskComplete()) return false;
                const view = this._paperSnapshot();
                const next = view.ready && view.paperId !== saved.paperId ? view : null;
                if (this._samePaper(next, candidate)) return true;
                candidate = next;
                await abortableGradingDelay(200, signal);
            }
        } catch (_) {}
        return false;
    }
};

if (DameijiaAdapter.shouldInitialize()) window.__AI_MARKER_ADAPTER__ = DameijiaAdapter;
