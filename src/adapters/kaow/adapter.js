const KAOW_ROUTE = '/read/read-normal/';
const KAOW_HOST = 'www.kaow.cn';
const KAOW_IMAGE_HOST = 'imgal.kaow.cn';

const KaowAdapter = {
    id: 'kaow',
    name: '考网',
    urlPatterns: [`https://${KAOW_HOST}${KAOW_ROUTE}*`],
    useDetectedScoreStep: true,
    prefillUnboundScoreInputs: true,
    _attempted: new Set(),

    shouldInitialize() {
        return location.origin === `https://${KAOW_HOST}` && location.pathname.startsWith(KAOW_ROUTE);
    },

    _view() {
        if (!this.shouldInitialize()) return null;
        const root = (typeof unsafeWindow === 'undefined' ? document : unsafeWindow.document)
            .querySelector('#mainContainer.read-normal');
        const vm = root?.__vue__;
        return vm?.$options?.name === 'ReadNormal' ? { root, vm } : null;
    },

    isMarkingPage() { return this.shouldInitialize(); },
    isRegradeMode() { return this._view()?.vm.currentTaskInfo?.taskType === 'rescore'; },

    getTaskIdentifier() {
        if (!this.shouldInitialize()) return '';
        const divId = new URLSearchParams(location.search).get('divId') || '';
        return `kaow:${location.pathname.replace(/\/$/, '')}:${divId}`;
    },

    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },

    getGradingStartError() {
        const vm = this._view()?.vm;
        if (!vm?.currentTaskInfo?.taskType) return '';
        if (vm.currentTaskInfo.taskType !== 'normal' || vm.currentItemInfo?.pjStatus !== 'regular') {
            return '请在考网打开普通正评答卷。';
        }
        if (vm.subItemList?.length > 1) return '请选择只有一个给分框的题目。';
        if (vm.submitScoreMode !== 'keyBoard') return '请将考网切换到“键盘敲分”。';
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

    _scoreInput(view) {
        if (!view) return null;
        const { root, vm } = view;
        const rules = vm.subItemList;
        if (vm.currentTaskInfo?.taskType !== 'normal' || vm.currentItemInfo?.pjStatus !== 'regular'
            || vm.submitScoreMode !== 'keyBoard' || rules?.length !== 1) return null;
        const rule = rules[0];
        const inputs = [...root.querySelectorAll('.item-score-input input')].filter(MarkingPaper.visible);
        const element = inputs[0];
        const nativeInput = vm.$refs?.[rule.inputRef]?.[0]?.$el?.querySelector('input');
        const label = String(vm.currentItemInfo.itemId ?? '').trim();
        const maxScore = Number(rule.fullScore);
        if (inputs.length !== 1 || element !== nativeInput || element.disabled || element.readOnly
            || !label || label !== String(vm.itemId) || !Number.isFinite(maxScore) || maxScore <= 0
            || !Array.isArray(rule.scoreArray) || !rule.scoreArray.length
            || rule.scoreArray.some(score => !Number.isFinite(score) || score < 0 || score > maxScore)) return null;
        const allowed = [...new Set(rule.scoreArray)].sort((a, b) => a - b);
        const step = allowed[1] - allowed[0];
        const roundStep = step > 0 && allowed[0] === 0 && allowed.at(-1) === maxScore
            && allowed.every((score, index) => Math.abs(score - index * step) < 1e-8) ? step : undefined;
        return { element, rule, label, maxScore, allowed, roundStep };
    },

    getScoreInputs() {
        const score = this._scoreInput(this._view());
        if (!score) return [];
        const { element, label, maxScore, roundStep } = score;
        return [{ element, label, maxScore, roundStep, index: 0 }];
    },

    getQuestionContext() {
        return nativeQuestionContext(this.getScoreInputs(), this.getTaskIdentifier());
    },

    _imageUrl(source) {
        try {
            const url = new URL(source, location.href);
            if (!['http:', 'https:'].includes(url.protocol) || url.hostname !== KAOW_IMAGE_HOST
                || url.port || url.username || url.password || !url.searchParams.get('access_token')) return null;
            // Chrome 在 HTTPS 阅卷页上也会以 HTTPS 加载考网的答卷图片。
            url.protocol = 'https:';
            return url;
        } catch (_) { return null; }
    },

    _paperSnapshot() {
        const view = this._view();
        const input = this._scoreInput(view);
        if (!input) return { ready: false };
        const { root, vm } = view;
        const task = vm.currentTaskInfo;
        const taskId = this.getTaskIdentifier();
        if (!task.taskId || !task.encode || vm.loading || vm.Imageloading || vm.submitLoading
            || vm.problemVisible || vm.wordDialogStatus?.visible || !Array.isArray(task.imageList)) return { ready: false };
        const identity = JSON.stringify([taskId, task.taskId, task.encode]);
        const images = [...root.querySelectorAll('.image-wrap .draw-wrap > img')].filter(MarkingPaper.visible);
        const urls = task.imageList.map(item => this._imageUrl(item.imageUrl));
        if (!images.length || images.length !== urls.length || urls.some((url, index) => {
            const image = images[index];
            return !url || this._imageUrl(image.currentSrc || image.src)?.href !== url.href
                || !image.complete || !image.naturalWidth || !image.naturalHeight;
        })) return { ready: false };

        // 换卷时原站先更新密号，再异步更新图片。旧卷图片在这段时间仍可见。
        const keys = urls.map(url => url.pathname);
        if (this._imageOwners?.vm !== vm) this._imageOwners = { vm, papers: new Map() };
        const owners = this._imageOwners.papers;
        if (keys.some(key => owners.has(key) && owners.get(key) !== identity)) return { ready: false };
        keys.forEach(key => owners.set(key, identity));
        return { ready: true, identity, taskId, vm, ...input, images, urls: urls.map(url => url.href) };
    },

    _samePaper(a, b) {
        return a?.ready && b?.ready && a.vm === b.vm && a.identity === b.identity && a.element === b.element
            && a.rule === b.rule && a.maxScore === b.maxScore && a.allowed.join() === b.allowed.join()
            && a.urls.length === b.urls.length && a.urls.every((url, index) => url === b.urls[index] && a.images[index] === b.images[index]);
    },

    getPaperIdentity() { return this._paperSnapshot().identity || ''; },
    gatherAnswerImages() { return MarkingPaper.gather(this); },

    async fetchImageAsBase64(url, signal) {
        const current = this._paperSnapshot();
        if (signal?.aborted || !this._samePaper(current, this._gatheredPaperSnapshot) || !current.urls.includes(url)) {
            throw new Error('请重新读取考网当前答卷。');
        }
        const image = await fetchImageAsBase64(url, signal, { autoRefreshOn403: false });
        if (!this._samePaper(current, this._paperSnapshot())) throw new Error('当前答卷已变化，请重新读取。');
        return image;
    },

    fillScores(scores) {
        const prior = this._filled;
        this._filled = null;
        this.lastFillError = this.getGradingStartError() || '请核对考网当前答卷和可用分值。';
        const view = this._paperSnapshot();
        if (this._submitting || !this._samePaper(view, this._gatheredPaperSnapshot)
            || this._attempted.has(view.identity) || !Array.isArray(scores) || scores.length !== 1
            || !view.allowed.includes(scores[0])) return false;
        const { element, rule } = view;
        if ((element.value !== '' || rule.submitScore !== '') && !(this._samePaper(view, prior?.view)
            && element.value === prior.score && String(rule.submitScore) === prior.score)) {
            this.lastFillError = '考网已显示给分，请先核对当前答卷。';
            return false;
        }

        const score = String(scores[0]);
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(element, score);
        element.dispatchEvent(new Event('input', { bubbles: true }));
        // 原站在非回车 keyup 上校验给分，回车会直接提交。
        element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: score.at(-1) }));
        if (element.value !== score || String(rule.submitScore) !== score) return false;
        this._filled = { view, score };
        this.lastFillError = '';
        return true;
    },

    async submitGrade(guard = {}) {
        const filled = this._filled;
        if (!filled || this._submitting) return false;
        this.lastSubmitError = '请在考网核对当前答卷的提交结果。';
        this._submitting = true;
        try {
            await guard.verify?.();
            await filled.view.vm.$nextTick();
            const view = this._paperSnapshot();
            const root = this._view()?.root;
            const button = root?.querySelector('button.submit-score-button');
            const count = view.vm?.readProgress?.personalReadCntSys;
            if (guard.signal?.aborted || guard.isCurrent?.() === false || filled !== this._filled
                || !this._samePaper(view, filled.view) || this._attempted.has(view.identity) || !Number.isInteger(count)
                || view.element.value !== filled.score || String(view.rule.submitScore) !== filled.score
                || view.vm.submitDisabled || !MarkingPaper.visible(button) || button.disabled
                || button.getAttribute('aria-disabled') === 'true') return false;

            this._attempted.add(view.identity);
            this._filled = this._saved = null;
            button.click();
            for (let check = 0; check < 100 && !guard.signal?.aborted; check++) {
                if (!this._isSameTask(view) || guard.isCurrentTask?.() === false) return false;
                // 原站收到保存成功后才增加个人完成量，随后请求下一份答卷。
                if (view.vm.readProgress?.personalReadCntSys === count + 1) {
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

    _isSameTask(view) {
        return this.getTaskIdentifier() === view.taskId && this._view()?.vm === view.vm
            && view.vm.currentItemInfo?.pjStatus === 'regular' && !this.isRegradeMode();
    },

    isGradingTaskComplete() {
        const saved = this._saved;
        return !!saved && this._isSameTask(saved) && !saved.vm.currentTaskInfo?.taskId
            && [...document.querySelectorAll('.el-notification__title')].some(title =>
                MarkingPaper.visible(title) && title.textContent.trim() === '评卷完成');
    },

    async waitForNextPaper(_oldUrl, { paperId, taskId, signal } = {}) {
        const saved = this._saved;
        if (!saved || (paperId && saved.identity !== paperId) || (taskId && saved.taskId !== taskId)) return false;
        let candidate = null;
        try {
            for (let check = 0; check < 125 && !signal?.aborted; check++) {
                if (!this._isSameTask(saved) || this.isGradingTaskComplete()) return false;
                const view = this._paperSnapshot();
                const next = view.ready && view.identity !== saved.identity ? view : null;
                if (this._samePaper(next, candidate)) return true;
                candidate = next;
                await abortableGradingDelay(200, signal);
            }
        } catch (_) {}
        return false;
    }
};

if (KaowAdapter.shouldInitialize()) window.__AI_MARKER_ADAPTER__ = KaowAdapter;
