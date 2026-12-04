const TXDAT_ORIGIN = 'https://www.txdat.net';
const TXDAT_ROUTE = '/read/read';
const TXDAT_IMAGE_ORIGIN = 'https://tx-metacut.oss-cn-hangzhou.aliyuncs.com';
const TXDAT_SUBMIT_URL = 'https://api.txdat.net/read/submit';
const TXDAT_SCORE_INPUT = '#scorePanel tr.key-tr input[type="text"][scores]';

const TxdatAdapter = {
    id: 'txdat',
    name: '铭牍阅卷',
    urlPatterns: [`${TXDAT_ORIGIN}${TXDAT_ROUTE}*`],
    useDetectedScoreStep: true,
    prefillUnboundScoreInputs: true,
    _attempted: new Set(),

    shouldInitialize() {
        return location.origin === TXDAT_ORIGIN && location.pathname === TXDAT_ROUTE;
    },

    isMarkingPage() { return this.shouldInitialize(); },

    _view() {
        if (!this.shouldInitialize()) return {};
        const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
        const $ = page.jQuery;
        if (typeof $ !== 'function') return {};
        const panel = $('#scorePanel').data('ems-scorepanel');
        return { $, panel, task: panel?._currentTask, viewer: $('#readView').data('ems-imageview') };
    },

    isRegradeMode() { return Number(this._view().task?.isdone) === 1; },

    getTaskIdentifier() {
        const task = this._view().task;
        const group = String(task?.groupid ?? '');
        if (!task?.examid || !/^\d+$/.test(group) || !task.itemid) return '';
        return JSON.stringify(['txdat', task.examid, group, task.itemid, task.tasktype, task.stage]);
    },

    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },

    getGradingStartError() {
        const { panel, task } = this._view();
        if (!task) return '';
        if (task.stage !== 'N' || task.tasktype !== 'N' || Number(task.isdone) !== 0) {
            return '请在铭牍阅卷打开尚未评阅的正常卷。';
        }
        if (panel.$currentBtn?.attr('scoretype') !== 'key') return '请在铭牍阅卷选择「键」给分。';
        if (document.querySelector('#showAllLink.btn-xszt')) return '请点击「显示子图」，回到当前题的答卷。';
        if (document.querySelectorAll(TXDAT_SCORE_INPUT).length > 1) return '请选择只有一个给分框的题目。';
        return '';
    },

    async detectMarkingPage() {
        for (let check = 0; this.shouldInitialize() && check < 50; check++) {
            if (this.isRegradeMode()) return false;
            if (this._paperSnapshot().ready || this.getGradingStartError()) return true;
            await abortableGradingDelay(200);
        }
        return false;
    },

    _scoreInput() {
        if (this.getGradingStartError()) return null;
        const inputs = document.querySelectorAll(TXDAT_SCORE_INPUT);
        const element = inputs[0];
        if (inputs.length !== 1 || !MarkingPaper.visible(element) || element.disabled || element.readOnly) return null;
        const text = element.closest('tr')?.querySelector('.first-td')?.textContent.trim() || '';
        const title = text.match(/^(.+?)\s*\((\d+(?:\.\d+)?)\s*分\)$/);
        if (!title) return null;
        const allowed = element.getAttribute('scores').split(',').map(value => value.trim()).filter(Boolean);
        const values = allowed.map(Number);
        const maxScore = Number(title[2]);
        if (maxScore <= 0 || values[0] !== 0 || values.at(-1) !== maxScore
            || allowed.some((value, index) => !/^\d+(?:\.\d+)?$/.test(value) || value !== String(values[index])
                || (index > 0 && values[index] <= values[index - 1]))) return null;
        const step = values[1];
        const roundStep = values.every((score, index) => Math.abs(score - index * step) < 1e-8) ? step : undefined;
        return { element, label: title[1].trim(), maxScore, roundStep, allowed, index: 0 };
    },

    getScoreInputs() {
        const score = this._scoreInput();
        return score ? [score] : [];
    },

    getQuestionContext() {
        return nativeQuestionContext(this.getScoreInputs(), this.getTaskIdentifier());
    },

    _imageUrl(value) {
        try {
            const url = new URL(value);
            return url.origin === TXDAT_IMAGE_ORIGIN && !url.username && !url.password && !url.hash ? url.href : '';
        } catch (_) { return ''; }
    },

    _paperSnapshot() {
        const { $, panel, task, viewer } = this._view();
        const taskId = this.getTaskIdentifier();
        const score = this._scoreInput();
        const url = this._imageUrl(task?.url);
        const image = viewer?.oImage;
        const footer = document.querySelector('#infoTasktype')?.textContent.trim();
        if (!taskId || !task?.taskid || !task.paperid || !score || !url || !panel._enable
            || footer !== `正常卷：${task.paperid}` || viewer?._state !== 'image' || viewer._loadError
            || !MarkingPaper.visible(viewer.canvas?.get(0)) || image?.src !== url
            || !image.complete || !image.naturalWidth || !image.naturalHeight) return { ready: false };

        const identity = JSON.stringify([taskId, task.taskid, task.paperid]);
        return { ready: true, $, panel, task, taskId, identity, score, url, urls: [url] };
    },

    _samePaper(paper, other) {
        return !!paper?.ready && !!other?.ready && paper.identity === other.identity && paper.task === other.task
            && paper.url === other.url && paper.score.element === other.score.element
            && paper.score.label === other.score.label && paper.score.allowed.join() === other.score.allowed.join();
    },

    getPaperIdentity() { return this._paperSnapshot().identity || ''; },
    gatherAnswerImages() { return MarkingPaper.gather(this); },

    async fetchImageAsBase64(url, signal) {
        const current = this._paperSnapshot();
        if (!this._samePaper(current, this._gatheredPaperSnapshot) || current.url !== url || signal?.aborted) {
            throw new Error('请重新读取铭牍阅卷的当前答卷。');
        }
        const data = await fetchImageAsBase64(url, signal, { autoRefreshOn403: false });
        if (!this._samePaper(current, this._paperSnapshot())) throw new Error('当前答卷已变化，请重新读取。');
        return data;
    },

    fillScores(scores) {
        const previous = this._filled;
        this._filled = null;
        this.lastFillError = this.getGradingStartError() || '请核对铭牍阅卷的当前答卷和可用分值。';
        const paper = this._paperSnapshot();
        if (this._submitting || !this._samePaper(paper, this._gatheredPaperSnapshot)
            || this._attempted.has(paper.identity) || scores?.length !== 1 || !Number.isFinite(scores[0])) return false;
        const { element, allowed } = paper.score;
        const value = String(scores[0]);
        if (!allowed.includes(value) || (element.value !== ''
            && !(this._samePaper(paper, previous?.paper) && element.value === previous.value))) return false;

        // 原站点击「提交」时读取评分框，键盘事件可能触发交卷。
        element.value = value;
        if (element.value !== value) return false;
        this._filled = { paper, value };
        this.lastFillError = '';
        return true;
    },

    _matchesSubmission(settings, task, value) {
        if (settings?.url !== TXDAT_SUBMIT_URL || String(settings.type).toUpperCase() !== 'POST'
            || typeof settings.data !== 'string') return false;
        const fields = new URLSearchParams(settings.data);
        return ['examid', 'groupid', 'taskid', 'itemid'].every(key => fields.get(key) === String(task[key]))
            && fields.get('score') === value && fields.get('subscore') === value;
    },

    async submitGrade(guard = {}) {
        const filled = this._filled;
        if (!filled || this._submitting) return false;
        this._submitting = true;
        this.lastSubmitError = '请在铭牍阅卷核对当前答卷的提交结果。';
        const { paper, value } = filled;
        const current = () => !guard.signal?.aborted && guard.isCurrent?.() !== false
            && this._samePaper(paper, this._paperSnapshot()) && paper.score.element.value === value;
        const requests = new Set();
        let accepted = false;
        let rejected = false;
        const observeSend = (_event, xhr, settings) => {
            if (this._matchesSubmission(settings, paper.task, value)) requests.add(xhr);
        };
        const observeComplete = (_event, xhr) => {
            if (!requests.has(xhr)) return;
            const response = xhr.responseJSON;
            accepted = xhr.status >= 200 && xhr.status < 300 && Number(response?.submit) === 1
                && response.stage === paper.task.stage && Number(paper.task.isdone) === 1;
            rejected = !accepted;
        };

        const events = paper.$(document);
        try {
            await guard.verify?.();
            const submit = document.querySelector('#scorePanel [btntype="submit"]');
            // 原站把确认内容和按钮放进同一个独立对话框容器。
            const confirm = paper.$('#confirmDialog').data('ems-dialog')?.$el?.get(0);
            if (filled !== this._filled || !current() || this._attempted.has(paper.identity)
                || !confirm || MarkingPaper.visible(confirm) || !MarkingPaper.visible(submit)
                || submit.getAttribute('aria-disabled') === 'true') return false;

            events.on('ajaxSend.aiMarkerTxdat', observeSend).on('ajaxComplete.aiMarkerTxdat', observeComplete);
            this._attempted.add(paper.identity);
            this._filled = this._saved = null;
            submit.click();
            if (MarkingPaper.visible(confirm)) {
                const ok = confirm.querySelector('button[key="ok"]');
                if (!current() || !MarkingPaper.visible(ok) || ok.disabled || requests.size
                    || confirm.querySelector('#confirmTD')?.textContent.trim() !== `${value}分`
                    || String(paper.task.score) !== value || String(paper.task.subscore) !== value) return false;
                ok.click();
            }

            for (let check = 0; check < 100 && !guard.signal?.aborted; check++) {
                if (requests.size > 1 || rejected) return false;
                if (accepted) {
                    this._saved = paper;
                    this.lastSubmitError = '';
                    return true;
                }
                if (!requests.size || guard.isCurrentTask?.() === false) return false;
                await abortableGradingDelay(200, guard.signal);
            }
        } catch (_) {
            return false;
        } finally {
            events.off('ajaxSend.aiMarkerTxdat', observeSend).off('ajaxComplete.aiMarkerTxdat', observeComplete);
            this._submitting = false;
        }
        return false;
    },

    isGradingTaskComplete() {
        return !!this._saved && [...document.querySelectorAll('.layui-layer-content')].some(element =>
            MarkingPaper.visible(element) && element.textContent.trim() === '您的评卷任务已完成，是否继续阅卷？');
    },

    async waitForNextPaper(_oldUrl, { paperId, taskId, signal } = {}) {
        const saved = this._saved;
        if (!saved || (paperId && saved.identity !== paperId) || (taskId && saved.taskId !== taskId)) return false;
        let candidate = null;
        try {
            for (let check = 0; check < 125 && !signal?.aborted; check++) {
                const activeTask = this.getTaskIdentifier();
                const displayedTask = this._view().task;
                if ((activeTask && activeTask !== saved.taskId) || this.isGradingTaskComplete()
                    || (displayedTask !== saved.task && this.isRegradeMode())) return false;
                const next = this._paperSnapshot();
                const changed = next.ready && next.identity !== saved.identity
                    && MarkingPaper.imageKey(next.url) !== MarkingPaper.imageKey(saved.url);
                if (changed && this._samePaper(next, candidate)) return true;
                candidate = changed ? next : null;
                await abortableGradingDelay(200, signal);
            }
        } catch (_) {}
        return false;
    }
};

if (TxdatAdapter.shouldInitialize()) window.__AI_MARKER_ADAPTER__ = TxdatAdapter;
