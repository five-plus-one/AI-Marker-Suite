const YJZHIXUE_ORIGIN = 'https://www.yjzhixue.com';
const YJZHIXUE_ROUTE = /^\/marking\/(\d+)\/(\d+)\/normal\/?$/;
const YJZHIXUE_IMAGE = '#screenshot-container .img-container > img.paper-img';
const YJZHIXUE_IMAGE_PATH = /^\/(?:examCard|cardInfo)\//;
const YJZHIXUE_SCORE = '.input-score .input-score-item input[role="spinbutton"]';
const YJZHIXUE_EXPIRED_DIALOG = '.auto-revoke .auto-revoke-dialog, .el-dialog.auto-revoke-dialog';
const YJZHIXUE_EXPIRED_RELOAD_KEY = 'ai-marker-yjzhixue-expired-reload';
const YJZHIXUE_EXPIRED_RELOAD_COOLDOWN_MS = 15000;

const YjzhixueAdapter = {
    name: '云教智学',
    id: 'yjzhixue',
    iconUrl: '',
    urlPatterns: [YJZHIXUE_ORIGIN + '/marking/*'],

    shouldInitialize() {
        return location.origin === YJZHIXUE_ORIGIN && YJZHIXUE_ROUTE.test(location.pathname);
    },

    getTaskIdentifier() {
        if (!this.shouldInitialize()) return '';
        const [, exam, paper] = YJZHIXUE_ROUTE.exec(location.pathname);
        const question = new URLSearchParams(location.search).get('itemId')?.trim();
        const label = document.querySelector('.el-breadcrumb .current-topic')?.textContent.trim();
        const topic = /^第\s*(.+?)\s*题$/.exec(label || '')?.[1]?.trim();
        return question && topic === question ? `yjzhixue:${exam}:${paper}:${question}` : '';
    },

    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },

    isMarkingPage() {
        return this.shouldInitialize() && !!document.querySelector('.mark__body .mark-score-pane');
    },

    isRegradeMode() {
        return document.querySelector('.mark__header .remark-tips .tips')?.textContent.trim() === '回评';
    },

    _modeError(pane) {
        if (document.querySelector('.mark-normal.quick-mark') || pane.querySelector('.quick-marking input:checked')) {
            return '请关闭云教智学的快速阅卷，再开始批改。';
        }
        if (pane.querySelector('.el-switch[title^="开启后，点击分数后"] input:checked')) {
            return '请关闭云教智学的自动提交，再开始批改。';
        }
        if (pane.querySelectorAll(YJZHIXUE_SCORE).length > 1) {
            return '云教智学当前支持每题只有一个给分框的正常卷。';
        }
        return '';
    },

    _expiredDialog() {
        const dialog = document.querySelector(YJZHIXUE_EXPIRED_DIALOG);
        if (!MarkingPaper.visible(dialog)) return null;
        const text = dialog.textContent || '';
        if (!text.includes('当前任务已过期') && !text.includes('已被系统回收')) return null;
        const button = [...dialog.querySelectorAll('button')].find(btn =>
            MarkingPaper.visible(btn) && /刷新任务/.test(btn.textContent.trim()));
        return { dialog, button: button || null };
    },

    _canAutoRefreshExpired() {
        const expired = this._expiredDialog();
        if (!expired?.button || this._refreshingExpired) return false;
        try {
            const last = Number(sessionStorage.getItem(YJZHIXUE_EXPIRED_RELOAD_KEY) || 0);
            if (last && Date.now() - last < YJZHIXUE_EXPIRED_RELOAD_COOLDOWN_MS) return false;
        } catch (_) {}
        return true;
    },

    _expiredMessage() {
        return this._refreshingExpired
            ? '云教智学当前任务已过期，正在刷新任务，请稍候。'
            : '云教智学当前任务已过期，请点击“刷新任务”重新获取答卷后再继续。';
    },

    _refreshExpiredTask() {
        const expired = this._expiredDialog();
        if (!expired?.button || !this._canAutoRefreshExpired()) return false;
        try {
            sessionStorage.setItem(YJZHIXUE_EXPIRED_RELOAD_KEY, String(Date.now()));
            sessionStorage.setItem('ai-grading-auto-resume', 'true');
        } catch (_) {}
        this._refreshingExpired = true;
        this._filled = this._saved = null;
        expired.button.click();
        return true;
    },

    getGradingStartError() {
        if (this._expiredDialog() && !this._canAutoRefreshExpired()) return this._expiredMessage();
        const pane = this.isMarkingPage() && document.querySelector('.mark-score-pane');
        return pane ? this._modeError(pane) : '';
    },

    _view() {
        const taskId = this.getTaskIdentifier();
        const pane = document.querySelector('.mark__body .mark-score-pane');
        if (!taskId || !pane || this.isRegradeMode() || this._expiredDialog() || this._modeError(pane)) return null;

        const code = document.querySelector('.el-breadcrumb .encode')?.textContent.trim();
        const paper = /^密号[：:]\s*([\w-]+)$/.exec(code || '')?.[1];
        const element = pane.querySelector(YJZHIXUE_SCORE);
        const button = pane.querySelector('button.submit-btn.el-button--small');
        if (!paper || !MarkingPaper.visible(element) || element.matches(':disabled') || element.readOnly
            || !MarkingPaper.visible(button) || !/^提交给分/.test(button.textContent.trim())) return null;

        const maxScore = Number(element.getAttribute('max'));
        if (!Number.isFinite(maxScore) || maxScore <= 0 || element.getAttribute('min') !== '0') return null;
        const images = MarkingPaper.snapshot(YJZHIXUE_IMAGE);
        if (!images.ready || !images.urls.every(href => {
            const url = new URL(href);
            return url.origin === 'https://kpy-card.yjzhixue.com' && YJZHIXUE_IMAGE_PATH.test(url.pathname)
                && !url.username && !url.password;
        })) return null;

        const paths = images.urls.map(url => new URL(url).pathname);
        return { taskId, paper, paths, urls: images.urls, identity: JSON.stringify([taskId, paper, paths]), element, button, maxScore };
    },

    getPaperIdentity() { return this._view()?.identity || ''; },

    async detectMarkingPage() {
        for (let count = 0; this.shouldInitialize() && count < 30; count++) {
            if (this.isRegradeMode()) return false;
            if (this._view() || this.getGradingStartError() || this._expiredDialog()) return true;
            await abortableGradingDelay(200);
        }
        return false;
    },

    getScoreInputs() {
        const view = this._view();
        if (!view) return [];
        const number = view.taskId.split(':').slice(3).join(':');
        return [{ element: view.element, index: 0, label: `第${number}题`, maxScore: view.maxScore }];
    },

    getQuestionContext() {
        return nativeQuestionContext(this.getScoreInputs(), this.getTaskIdentifier());
    },

    async gatherAnswerImages() {
        if (this._expiredDialog()) {
            this._refreshExpiredTask();
            return [];
        }
        const urls = await MarkingPaper.gather(this);
        if (!urls.length && this._expiredDialog()) {
            this._refreshExpiredTask();
        }
        return urls;
    },

    _paperSnapshot() {
        const view = this._view();
        return view ? { ...view, ready: true } : { ready: false };
    },

    _samePaper(a, b) {
        return !!a && !!b && a.identity === b.identity && a.maxScore === b.maxScore
            && a.urls.length === b.urls.length && a.urls.every((url, index) => url === b.urls[index]);
    },

    async fetchImageAsBase64(url, signal) {
        if (this._expiredDialog()) {
            this._refreshExpiredTask();
            throw new Error(this._expiredMessage());
        }
        const paper = this._gatheredPaperSnapshot;
        if (!this._samePaper(this._view(), paper) || !paper.urls.includes(url)) throw new Error('答卷已切换，请重新批改');
        const image = await fetchImageAsBase64(url, signal, { autoRefreshOn403: false });
        if (this._expiredDialog()) {
            this._refreshExpiredTask();
            throw new Error(this._expiredMessage());
        }
        if (this._gatheredPaperSnapshot !== paper || !this._samePaper(this._view(), paper)) {
            throw new Error('答卷已切换，请重新批改');
        }
        return image;
    },

    fillScores(scores) {
        this._filled = null;
        if (this._expiredDialog()) {
            this._refreshExpiredTask();
            this.lastFillError = this._expiredMessage();
            return false;
        }
        this.lastFillError = this.getGradingStartError() || '请核对云教智学当前答卷和分数后重新给分。';
        const view = this._view(), score = scores?.[0];
        if (!this._samePaper(view, this._gatheredPaperSnapshot) || this._submitting
            || this._attempted === view.identity || !Array.isArray(scores) || scores.length !== 1
            || !Number.isFinite(score) || score < 0 || score > view.maxScore) return false;

        const input = view.element, page = input.ownerDocument.defaultView;
        this._setScore(input, String(score), page);
        if (!this._samePaper(this._view(), view) || input.value === '' || Number(input.value) !== score) return false;
        this._filled = { view, score };
        this.lastFillError = '';
        return true;
    },

    _setScore(input, value, page) {
        Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, 'value').set.call(input, value);
        input.dispatchEvent(new page.Event('input', { bubbles: true }));
        input.dispatchEvent(new page.Event('change', { bubbles: true }));
    },

    _completedCount() {
        for (const link of document.querySelectorAll('.mark-toolbar .mark-toolbar__item .el-link--inner')) {
            if (link.firstElementChild?.textContent.trim() !== '完成量' || !MarkingPaper.visible(link)) continue;
            const value = link.children[1]?.textContent.trim();
            if (/^\d+$/.test(value || '')) return Number(value);
        }
        return null;
    },

    async submitGrade(guard = {}) {
        if (this._submitting) return false;
        if (this._expiredDialog()) {
            this._refreshExpiredTask();
            this.lastSubmitError = this._expiredMessage();
            return false;
        }
        this.lastSubmitError = this.getGradingStartError() || '请在云教智学核对当前答卷的保存结果。';
        const filled = this._filled;
        if (!filled) return false;

        this._submitting = true;
        try {
            await guard.verify?.();
            if (this._expiredDialog()) {
                this._refreshExpiredTask();
                this.lastSubmitError = this._expiredMessage();
                return false;
            }
            const view = this._view();
            if (filled !== this._filled || !this._samePaper(view, filled.view) || view.element !== filled.view.element
                || this._attempted === view.identity || guard.signal?.aborted || guard.isCurrent?.() === false
                || view.button.matches(':disabled') || view.button.getAttribute('aria-disabled') === 'true'
                || view.element.value.trim() === '' || Number(view.element.value) !== filled.score) return false;

            const displayed = document.querySelector('.score-board')?.textContent.trim();
            const count = this._completedCount();
            if (!displayed || Number(displayed) !== filled.score || count === null) return false;
            this._filled = this._saved = null;
            this._attempted = view.identity;
            view.button.click();
            for (let check = 0; check < 100 && !guard.signal?.aborted; check++) {
                if (this.getTaskIdentifier() !== view.taskId) return false;
                if (this._expiredDialog()) {
                    this._refreshExpiredTask();
                    this.lastSubmitError = this._expiredMessage();
                    return false;
                }
                // 平台仅在正常卷保存成功后更新当前完成量。
                if (this._completedCount() === count + 1) {
                    this._saved = view;
                    this.lastSubmitError = '';
                    return true;
                }
                await abortableGradingDelay(200, guard.signal);
            }
            return false;
        } catch (_) {
            return false;
        } finally {
            this._submitting = false;
        }
    },

    getPaperWaitProblem() {
        return this._expiredDialog() ? this._expiredMessage() : '';
    },

    isGradingTaskComplete() {
        return !!this._saved && this.getTaskIdentifier() === this._saved.taskId
            && !this.isMarkingPage() && MarkingPaper.visible(document.querySelector('.mark-normal .marking-no-data'));
    },

    async waitForNextPaper(_oldUrl, { paperId, taskId, signal } = {}) {
        const previous = this._saved;
        if (!previous || (paperId && paperId !== previous.identity) || (taskId && taskId !== previous.taskId)) return false;
        let candidate = null;
        try {
            for (let check = 0; check < 120 && !signal?.aborted; check++) {
                if (this._expiredDialog()) {
                    this._refreshExpiredTask();
                    return false;
                }
                if (this.getTaskIdentifier() !== previous.taskId || this.isGradingTaskComplete()) return false;
                const view = this._view();
                const next = view && view.paper !== previous.paper && !view.paths.some(path => previous.paths.includes(path))
                    ? view.identity : null;
                if (next && next === candidate) return true;
                candidate = next;
                await abortableGradingDelay(200, signal);
            }
        } catch (_) {}
        return false;
    },
};

if (YjzhixueAdapter.shouldInitialize()) window.__AI_MARKER_ADAPTER__ = YjzhixueAdapter;
