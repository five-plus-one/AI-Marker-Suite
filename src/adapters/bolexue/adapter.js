const BOLEXUE_ORIGIN = 'http://117.35.200.198:8090';
const BOLEXUE_ROUTE = '/oms/checking/newmarking.aspx';
const BOLEXUE_SCORE = '#upScore .scoreitem > input.score[type="text"]';
const BOLEXUE_REGION = '#upMain [tagtype="QuestionRegion"]';

const BolexueAdapter = {
    id: 'bolexue',
    name: '博乐学云阅卷系统',
    urlPatterns: ['*://117.35.200.198/OMS/Checking/NewMarking.aspx*'],
    useDetectedScoreStep: true,
    prefillUnboundScoreInputs: true,
    _attempted: new Set(),

    shouldInitialize() {
        return location.origin === BOLEXUE_ORIGIN && location.pathname.toLowerCase() === BOLEXUE_ROUTE;
    },

    isMarkingPage() {
        return this.shouldInitialize() && (!!document.querySelector('#form1 #btnMarkingMode') || this.isRegradeMode())
            && !!document.querySelector('#form1 #upMain') && !!document.querySelector('#form1 #upScore');
    },

    _page() { return typeof unsafeWindow === 'undefined' ? window : unsafeWindow; },

    _requestManager() { return this._page().Sys?.WebForms?.PageRequestManager?.getInstance(); },

    isRegradeMode() {
        return MarkingPaper.visible(document.querySelector('#form1 #upHeader #btnExitRemarking'));
    },

    requiresGradingConfirmation() { return this.isRegradeMode(); },

    getGradingStartError() {
        if (!this.isMarkingPage()) return '';
        if ([...document.querySelectorAll('#remarkPrompt, #upRemarkList > *')].some(MarkingPaper.visible)) {
            return '请先在博乐学打开要回评的答卷。';
        }
        if (this._page().document.AutoSubmitDelay > 0) {
            return '请先关闭博乐学的自动阅卷，再开始批改。';
        }
        return '';
    },

    _questionKey(element) {
        const major = element.getAttribute('majorquestionid');
        const minor = element.getAttribute('minorquestionid');
        return /^\d+$/.test(major ?? '') && /^\d+$/.test(minor ?? '') ? major + ':' + minor : '';
    },

    getScoreInputs() {
        const elements = [...document.querySelectorAll(BOLEXUE_SCORE)].filter(MarkingPaper.visible);
        const scores = elements.map((element, index) => {
            const title = element.parentElement.querySelector('label')?.textContent.normalize('NFKC')
                .match(/^\s*(\S+)\s*\(\s*(\d+(?:\.\d+)?)\s*分\s*\)\s*$/);
            const label = title?.[1];
            const maxScore = Number(element.getAttribute('standardscore'));
            const roundStep = Number(element.getAttribute('scorestep'));
            const key = this._questionKey(element);
            if (!key || !label || maxScore !== Number(title[2]) || !(maxScore > 0)
                || !(roundStep > 0 && roundStep <= maxScore) || element.disabled || element.readOnly) return null;
            return { element, label, maxScore, roundStep, index, key };
        });
        if (scores.some(score => !score) || new Set(scores.map(score => score.key)).size !== scores.length
            || new Set(scores.map(score => score.label)).size !== scores.length) return [];
        return scores;
    },

    getTaskIdentifier() {
        const scores = this.getScoreInputs();
        if (!scores.length) return '';
        // 以阅卷入口区分同题号的任务，评分方案绑定只储存摘要。
        let digest = 14695981039346656037n;
        for (const char of location.search) {
            digest = BigInt.asUintN(64, (digest ^ BigInt(char.codePointAt(0))) * 1099511628211n);
        }
        return JSON.stringify(['bolexue', digest.toString(16), scores.map(({ key, label, maxScore, roundStep }) =>
            [key, label, maxScore, roundStep])]);
    },

    getGradingTaskIdentifier() {
        const taskId = this.getTaskIdentifier();
        return taskId && this.isRegradeMode() ? taskId + ':review' : taskId;
    },

    getQuestionContext() {
        const taskId = this.getTaskIdentifier();
        return taskId ? nativeQuestionContext(this.getScoreInputs(), taskId) : null;
    },

    _count() {
        const value = document.querySelector('#lblMarkingCount')?.textContent.trim() || '';
        return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
    },

    _secret() {
        return document.querySelector('#lblSecretCode')?.textContent.trim().match(/^[0-9a-f]{8,}$/i)?.[0] || '';
    },

    _imageUrl(value) {
        if (!value) return '';
        try {
            const url = new URL(value, location.href);
            return url.origin === BOLEXUE_ORIGIN && !url.username && !url.password
                && /^\/oms\/tempimage\/[^/]+\.(?:gif|png|jpe?g|webp)$/i.test(url.pathname) ? url.href : '';
        } catch (_) { return ''; }
    },

    _paperSnapshot() {
        if (!this.isMarkingPage() || this.getGradingStartError()
            || this._requestManager()?.get_isInAsyncPostBack()) return { ready: false };
        const scores = this.getScoreInputs();
        const taskId = this.getTaskIdentifier();
        const secret = this._secret();
        const count = this._count();
        const review = this.isRegradeMode();
        if (!taskId || !secret || count === null) return { ready: false };

        const regions = [...document.querySelectorAll(BOLEXUE_REGION)].filter(MarkingPaper.visible);
        const images = [];
        const keys = new Set(scores.map(score => score.key));
        for (const region of regions) {
            const key = this._questionKey(region);
            const image = region.querySelector(':scope > img[alt="QuestionRegion"]');
            const url = this._imageUrl(region.getAttribute('questionimageurl'));
            if (!keys.has(key) || !url || !MarkingPaper.visible(image) || !image.complete || !image.naturalWidth
                || !image.naturalHeight || this._imageUrl(image.currentSrc || image.src) !== url) return { ready: false };
            images.push({ image, url, key });
        }
        if (!scores.every(score => images.some(image => image.key === score.key))) return { ready: false };

        // 图片的刷新参数会变，图片文件与答卷的归属不能变。
        const urls = images.map(image => image.url);
        const imageKeys = MarkingPaper.imageKeys(urls);
        if (imageKeys.length !== images.length) return { ready: false };
        const owner = JSON.stringify([taskId, secret]);
        const identity = review ? JSON.stringify([taskId, secret, 'review']) : owner;
        this._imageOwners ??= new Map();
        if (imageKeys.some(key => this._imageOwners.has(key) && this._imageOwners.get(key) !== owner)) {
            return { ready: false };
        }
        imageKeys.forEach(key => this._imageOwners.set(key, owner));
        return { ready: true, scores, taskId, secret, identity, count, review, images, urls, keys: imageKeys,
            values: scores.map(({ element }) => element.value) };
    },

    _samePaper(a, b) {
        return a?.ready && b?.ready && a.identity === b.identity && a.count === b.count
            && a.scores.length === b.scores.length && a.scores.every((score, index) => score.element === b.scores[index].element)
            && a.images.length === b.images.length && a.images.every(({ image, url, key }, index) =>
                image === b.images[index].image && url === b.images[index].url && key === b.images[index].key);
    },

    async detectMarkingPage() {
        for (let check = 0; this.isMarkingPage() && check < 50; check++) {
            if (this.getGradingStartError() || this._paperSnapshot().ready) return true;
            await abortableGradingDelay(200);
        }
        return false;
    },

    getPaperIdentity() { return this._paperSnapshot().identity || ''; },
    gatherAnswerImages() { return MarkingPaper.gather(this); },

    async fetchImageAsBase64(url, signal) {
        const paper = this._paperSnapshot();
        const image = paper.images?.find(entry => entry.url === url)?.image;
        if (signal?.aborted || !image || !this._samePaper(paper, this._gatheredPaperSnapshot)) {
            throw new Error('请重新读取博乐学的当前答卷。');
        }
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.getContext('2d').drawImage(image, 0, 0);
        const encoded = canvas.toDataURL('image/png').split(',')[1];
        if (!encoded) throw new Error('博乐学答卷图像未能读取，请重新加载。');
        return encoded;
    },

    _shownTotal() {
        return document.querySelector('#lblTotalScore')?.textContent.trim() ?? '';
    },

    _scoresMatch(paper, values) {
        const total = this._shownTotal();
        return total !== '' && Math.abs(Number(total) - values.reduce((sum, score) => sum + Number(score), 0)) < 1e-8
            && paper.scores.every(({ element }, index) => element.value === values[index]);
    },

    _applyScores(paper, values) {
        for (const { element, index } of paper.scores) {
            if (paper.review && element.value === values[index]) continue;
            element.value = values[index];
            element.dispatchEvent(new Event('input', { bubbles: true }));
        }
    },

    fillScores(scores) {
        const previous = this._filled;
        const paper = this._paperSnapshot();
        this.lastFillError = this.getGradingStartError() || '请核对博乐学当前答卷和可用分值。';
        if (this._submitting || !this._samePaper(paper, this._gatheredPaperSnapshot)
            || this._attempted.has(paper.identity) || !Array.isArray(scores) || scores.length !== paper.scores.length) return false;
        if (paper.scores.some(({ element, maxScore, roundStep }, index) => {
            const value = scores[index];
            const units = value / roundStep;
            return !Number.isFinite(value) || !/^\d{1,2}(?:\.\d{1,2})?$/.test(String(value))
                || value < 0 || value > maxScore || Math.abs(units - Math.round(units)) > 1e-8
                || (paper.review ? element.value !== this._gatheredPaperSnapshot.values[index]
                    : element.value !== '' && !(this._samePaper(paper, previous?.paper) && element.value === previous.values[index]));
        }) || document.querySelector('#upMain [marktype="9"], #upMain [marktype="10"]')) return false;

        const values = scores.map(String);
        this._filled = null;
        if (!paper.review) {
            this._applyScores(paper, values);
            if (!this._samePaper(paper, this._paperSnapshot()) || !this._scoresMatch(paper, values)) return false;
        }
        this._filled = { paper, values };
        this.lastFillError = '';
        return true;
    },

    _reviewSaved(original, values) {
        const paper = this._paperSnapshot();
        if (!paper.ready || paper.identity !== original.identity || paper.count !== original.count
            || paper.keys.length !== original.keys.length || paper.keys.some((key, index) => key !== original.keys[index])) return false;
        const total = this._shownTotal().trim();
        return paper.scores.every(({ element }, index) => element !== original.scores[index].element
            && element.defaultValue.trim() !== '' && Number(element.defaultValue) === Number(values[index])
            && Number(element.value) === Number(values[index]))
            && total !== '' && Math.abs(Number(total) - values.reduce((sum, score) => sum + Number(score), 0)) < 1e-8;
    },

    getPostSubmitNotice() {
        return this._saved?.review ? '回评分数已保存，可打开另一份答卷继续。' : '';
    },

    async submitGrade(guard = {}) {
        const filled = this._filled;
        if (!filled || this._submitting) return false;
        this._submitting = true;
        const { paper, values } = filled;
        this.lastSubmitError = paper.review ? '请在博乐学核对本次回评的保存结果。' : '请在博乐学核对当前答卷的提交结果。';
        const current = () => !guard.signal?.aborted && guard.isCurrent?.() !== false
            && this._samePaper(paper, this._paperSnapshot());
        let request = null;
        let interrupted = false;
        let complete = false;
        let successful = false;
        const begin = (_sender, args) => {
            if (!request && args.get_postBackElement() === button) request = args.get_request();
            else if (request) interrupted = true;
        };
        const end = (_sender, args) => {
            const response = args.get_response();
            if (!request || request !== response?.get_webRequest()) return;
            // endRequest may run after the executor has released the HTTP status.
            // PageRequestManager reports HTTP and postback failures through get_error().
            successful = !args.get_error() && response.get_responseAvailable()
                && !response.get_aborted() && !response.get_timedOut();
            complete = true;
        };
        let manager;
        let button;
        let reviewApplied = false;
        try {
            await guard.verify?.();
            manager = this._requestManager();
            button = document.querySelector('#upSubmit input#btnSubmit[type="submit"]');
            if (!manager || !current() || filled !== this._filled || this._attempted.has(paper.identity)
                || !MarkingPaper.visible(button) || button.disabled || button.hasAttribute('autoClick')) return false;
            if (paper.review) {
                if (!guard.confirmedByUser || !this._scoresMatch(paper, paper.values)
                    || document.querySelector('#upMain [marktype="9"], #upMain [marktype="10"]')) return false;
                reviewApplied = true;
                this._applyScores(paper, values);
                if (!current()) return false;
            }
            if (!this._scoresMatch(paper, values)) return false;
            manager.add_beginRequest(begin);
            manager.add_endRequest(end);
            this._attempted.add(paper.identity);
            this._filled = this._saved = null;
            button.click();
            if (!request) return false;
            for (let check = 0; check < 100 && !guard.signal?.aborted; check++) {
                if (interrupted || guard.isCurrentTask?.() === false || (complete && !successful)) return false;
                if (complete && (paper.review ? this._reviewSaved(paper, values) : this._count() === paper.count + 1)) {
                    this._saved = paper;
                    if (paper.review) this._attempted.delete(paper.identity);
                    this.lastSubmitError = '';
                    return true;
                }
                if (complete && !paper.review) return false;
                await abortableGradingDelay(200, guard.signal);
            }
        } catch (_) {
            return false;
        } finally {
            manager?.remove_beginRequest(begin);
            manager?.remove_endRequest(end);
            if (reviewApplied && !request && this._samePaper(paper, this._paperSnapshot())) {
                this._applyScores(paper, paper.values);
            }
            this._submitting = false;
        }
        return false;
    },

    async waitForNextPaper(_oldUrl, { paperId, taskId, signal } = {}) {
        const saved = this._saved;
        if (!saved || (paperId && saved.identity !== paperId) || (taskId && saved.taskId !== taskId)) return false;
        let candidate = null;
        try {
            for (let check = 0; check < 125 && !signal?.aborted; check++) {
                const activeTask = this.getTaskIdentifier();
                if ((activeTask && activeTask !== saved.taskId) || this.getGradingStartError()) return false;
                const paper = this._paperSnapshot();
                const ready = paper.ready && paper.secret !== saved.secret && paper.count === saved.count + 1
                    && paper.scores.every(({ element }) => element.value === '')
                    && !paper.keys.some(key => saved.keys.includes(key));
                if (ready && this._samePaper(paper, candidate)) return true;
                candidate = ready ? paper : null;
                await abortableGradingDelay(200, signal);
            }
        } catch (_) {}
        return false;
    }
};

if (BolexueAdapter.shouldInitialize()) window.__AI_MARKER_ADAPTER__ = BolexueAdapter;
