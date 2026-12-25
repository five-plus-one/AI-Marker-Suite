// 小乐优阅：原生题块、评分项和答卷绑定，支持单评与批量模式，保存响应确认后继续。
const XiaoleyouyueAdapter = {
    id: 'xiaoleyouyue', name: '小乐优阅', iconUrl: '',
    urlPatterns: [
        '*://yy.eduer.co/pages/exam/review/review.aspx*',
        '*://yy.eduer.co/pages/exam/review/review_batch.aspx*',
        '*://yy.2tt.net/pages/exam/review/review.aspx*',
        '*://yy.2tt.net/pages/exam/review/review_batch.aspx*',
    ],
    shouldInitialize() {
        return (window.location.hostname === 'yy.eduer.co' || window.location.hostname === 'yy.2tt.net')
            && (window.location.pathname === '/pages/exam/review/review.aspx'
                || window.location.pathname === '/pages/exam/review/review_batch.aspx');
    },
    isMultiPaperMode() {
        return window.location.pathname === '/pages/exam/review/review_batch.aspx' && this.shouldInitialize();
    },
    _page() { return typeof unsafeWindow !== 'undefined' ? unsafeWindow : window; },
    _number(v) {
        if (typeof v !== 'number' && (typeof v !== 'string' || !/^\d+(?:\.\d+)?$/.test(v))) return null;
        return Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null;
    },
    _route() {
        if (!this.shouldInitialize()) return null;
        const q = new URL(this._page().location.href).searchParams;
        if (['subjectid', 'blockid', 'id', 'type'].some(k => q.getAll(k).length !== 1)
            || q.get('type') !== '0' || ['subjectid', 'blockid', 'id'].some(k => !/^[1-9]\d*$/.test(q.get(k)))) return null;
        return { subjectid: q.get('subjectid'), blockid: q.get('blockid'), taskid: q.get('id'), type: '0' };
    },
    _task() {
        const w = this._page(), route = this._route(), questions = w.pageQuestionList;
        if (!route || !Array.isArray(questions) || !questions.length || (this.isMultiPaperMode() && questions.length !== 1)) return null;
        const units = questions.map(q => {
            const max = this._number(q.score), step = q.step;
            if (!q.id || !q.title || q.koufen !== false || !(max > 0) || !step) return null;
            const type = Number(step.type);
            const allowed = type === 1 && typeof step.score === 'string' ? step.score.split(',').map(n => this._number(n)) : null;
            const interval = step.score === '' ? null : this._number(step.score);
            if (type !== 0 && type !== 1 || type === 0 && step.score !== '' && !(interval > 0)
                || type === 1 && (!allowed?.length || allowed.some(n => n === null || n > max))) return null;
            // 固定分值配置在原站仍执行 parseFloat(score) 的整除检查。
            const nativeStep = type === 1 ? parseFloat(step.score) : interval;
            return { id: String(q.id), label: String(q.title), max, allowed, interval: nativeStep > 0 ? nativeStep : null };
        });
        if (units.some(u => !u) || new Set(units.map(u => u.id)).size !== units.length) return null;
        return { route, units, key: JSON.stringify([route, units]) };
    },
    getTaskIdentifier() { return this._task()?.key || null; },
    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },
    isGradingTaskComplete() { return !!this._complete && !!this._route(); },
    _visible(el) {
        if (!el?.getClientRects().length) return false;
        const style = this._page().getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
    },
    _blocked() {
        return Array.from(this._page().document.querySelectorAll('.layui-layer-shade, .layui-layer-loading, .layui-layer-page, .layui-layer-iframe, .panel-zhongcai')).some(el => this._visible(el));
    },
    _validRoute(params, route) {
        return !!route && Object.entries(route).every(([k, v]) => params.getAll(k).length === 1 && params.get(k) === v);
    },
    _observe() {
        const w = this._page(), $ = w.$?.ajaxPrefilter ? w.$ : w.jQuery;
        if (!$?.ajaxPrefilter || this._observing === $) return;
        $.ajaxPrefilter((options, original, xhr) => {
            let url;
            try { url = new URL(options.url, w.location.href); } catch (_) { return; }
            if (url.origin !== w.location.origin || url.pathname !== '/pages/ReviewAction.ashx') return;
            const rawData = options.data ?? original?.data;
            const data = typeof rawData === 'string' ? new URLSearchParams(rawData) : null;
            if (this.isMultiPaperMode()) {
                const code = data?.get('code'), pending = this._batchDispatch;
                if (pending) {
                    try {
                        if (pending.sent || !data || code !== '11' || data.getAll('code').length !== 1
                            || String(options.type).toUpperCase() !== 'POST' || url.search
                            || !this._validRoute(data, pending.task.route) || this.getTaskIdentifier() !== pending.task.key
                            || !pending.matches(data) || pending.signal?.aborted) throw Error();
                        pending.onDispatch?.();
                    } catch (_) {
                        xhr.abort();
                        return;
                    }
                    pending.sent = true;
                }
                if (!data || !['3', '10', '11', '21', '30'].includes(code)) return;
                const epoch = this._epoch = (this._epoch || 0) + 1;
                this._batchReceipt = null;
                this._complete = false;
                xhr.done(result => {
                    const current = this._epoch === epoch && this._validRoute(data, this._route())
                        && data.getAll('code').length === 1;
                    const ok = current && [1, 2].includes(result?.state);
                    if (ok && (code === '10' || code === '11')) {
                        this._complete = result.state === 2;
                        if (result.state === 1 && Array.isArray(result.data?.papers)) {
                            this._batchReceipt = result.data;
                        }
                    }
                    if (pending) pending.finish(ok ? 'saved' : 'unknown');
                });
                xhr.fail(() => pending?.finish('unknown'));
                return;
            }
            const pending = this._saving;
            if (pending && (!data || !['3', '10', '21'].includes(data.get('code')))) {
                let scores;
                try { scores = JSON.parse(data?.get('scores')); } catch (_) {}
                if (pending.request || !data || data.get('code') !== '11' || data.get('key') !== pending.paperKey
                    || Object.entries(pending.route).some(([k, v]) => data.getAll(k).length !== 1 || data.get(k) !== v)
                    || data.getAll('key').length !== 1 || data.getAll('scores').length !== 1 || data.getAll('code').length !== 1
                    || !Array.isArray(scores) || scores.length !== pending.scores.length
                    || scores.some((s, i) => String(s.id) !== pending.units[i].id || s.score !== pending.scores[i])) {
                    pending.failed = true; xhr.abort(); return;
                }
                pending.request = xhr;
                xhr.done(result => {
                    pending.saved = !!result && [1, 2].includes(result.state); pending.failed = !pending.saved;
                    // 平台可能在 code=11 的保存响应中直接带回下一份答卷，
                    // 此时不会再发送 code=10，需立即登记图片回执。
                    if (pending.saved && result?.data?.key && Array.isArray(result.data.papers)) {
                        this._paperReceipts ||= new Map();
                        this._paperReceipts.set(result.data.key, { key: result.data.key, papers: result.data.papers });
                        this._paper = this._paperReceipts.get(this._page().pageKey) || null;
                    }
                });
                xhr.fail(() => { pending.failed = true; });
            }
            if (!data || !['3', '10', '21'].includes(data.get('code'))) return;
            const epoch = this._epoch = (this._epoch || 0) + 1;
            this._loading = true; this._observedRead = true; this._paper = null;
            this._paperReceipts ||= new Map();
            const currentKey = this._page().pageKey;
            if (data.get('code') === '10' || !this._submitted || currentKey === this._submitted.paperKey) {
                this._paperReceipts.delete(currentKey);
            }
            xhr.done(result => {
                const route = this._route();
                if (data.get('code') === '10' && result?.state === 1 && result.data?.key && route
                    && Object.entries(route).every(([k, v]) => data.getAll(k).length === 1 && data.get(k) === v)) {
                    // code=10 回执可能晚于后续 code=21/3 读取完成。按答卷键
                    // 保存回执，避免后到的旧请求覆盖当前答卷。
                    this._paperReceipts.set(result.data.key, { key: result.data.key, papers: result.data.papers });
                    this._paper = this._paperReceipts.get(this._page().pageKey) || null;
                }
                if (this._epoch === epoch) this._loading = false;
            });
            xhr.fail(() => { if (this._epoch === epoch) this._loading = false; });
        });
        this._observing = $;
    },
    _state() {
        this._observe();
        const w = this._page(), task = this._task();
        if (!task || this.isMultiPaperMode() || !this._observing || this._loading || w.pageLocking || w.pageExpandLoading || w.pageExpandOpen
            || !w.pageIsNew || typeof w.pageKey !== 'string' || !w.pageKey || this._blocked()
            || !Number.isInteger(w.pageIndex?.cur) || w.pageIndex.cur !== w.pageIndex.max) return null;
        const paper = this._paperReceipts?.get(w.pageKey) || this._paper;
        if (this._observedRead && paper?.key !== w.pageKey) return null;
        const inputs = Array.from(w.document.querySelectorAll('.quickmenu > .qlist > li .score-input'));
        if (inputs.length !== task.units.length || inputs.some((el, i) => !this._visible(el) || el.disabled || el.readOnly
            || el.closest('li')?.firstElementChild?.textContent.trim() !== task.units[i].label
            || el.placeholder !== `满分${task.units[i].max}分`)) return null;
        const images = Array.from(w.document.querySelectorAll('.review_body > ul > li > img'));
        if (!images.length || images.length !== w.pagePaperBasicSize?.length
            || this._paper && this._paper.papers?.length !== images.length) return null;
        const urls = [];
        for (let i = 0; i < images.length; i++) {
            const img = images[i], size = w.pagePaperBasicSize[i];
            let url;
            try { url = new URL(img.src); } catch (_) { return null; }
            if (url.protocol !== 'https:' || url.hostname !== 'yyaitantao.oss-cn-shenzhen.aliyuncs.com'
                || url.port || url.username || url.password || !url.searchParams.get('x-oss-process')?.startsWith('image/crop,')
                || !img.complete || !this._visible(img) || img.naturalWidth !== size.width || img.naturalHeight !== size.height
                || !(size.width > 0) || !(size.height > 0)
            || paper && (paper.papers[i].path !== url.href
                || paper.papers[i].size?.width !== size.width || paper.papers[i].size?.height !== size.height)) return null;
            urls.push(url.href);
        }
        return { ...task, paperKey: w.pageKey, inputs, urls,
            identity: JSON.stringify([task.key, w.pageKey, this._epoch || 0, urls]) };
    },
    isMarkingPage() { return this.isMultiPaperMode() ? !!this.readMultiPaperSnapshot() : !!this._state(); },
    async detectMarkingPage() {
        for (let i = 0; i < 75 && this.shouldInitialize(); i++) {
            if (this.isMarkingPage()) return true;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return false;
    },
    getPaperIdentity() { return this._state()?.identity || null; },
    getScoreInputs() {
        if (this.isMultiPaperMode()) {
            const task = this._task();
            return task ? task.units.map((u, index) => ({ index, label: u.label, maxScore: u.max,
                ...(u.interval ? { roundStep: u.interval } : {}) })) : [];
        }
        const s = this._state();
        return s ? s.units.map((u, index) => ({ element: s.inputs[index], index, label: u.label, maxScore: u.max,
            ...(u.interval ? { roundStep: u.interval } : {}) })) : [];
    },
    getQuestionContext() {
        const task = this._task();
        return task ? { question: task.units.map(u => u.label).join('、'), units: task.units.map(u => ({ label: u.label, maxScore: u.max })) } : null;
    },
    detectSubQuestions() { const units = this.getScoreInputs(); return units.length > 1 ? units : []; },
    async prepareGrading() {
        const before = this._state(), w = this._page();
        if (!before) { this.lastFillError = '请进入初评，并等待当前答卷加载完成'; return false; }
        const auto = w.document.querySelector('input[name="autosubmit"]');
        const keyboard = w.document.querySelector('input[name="scoremethod"][value="1"]');
        if (!auto || !keyboard) return false;
        auto.checked = false;
        w.layui?.form?.render('checkbox');
        if (!keyboard.checked) keyboard.nextElementSibling?.click();
        return !auto.checked && keyboard.checked && this.getPaperIdentity() === before.identity;
    },
    async gatherAnswerImages() { this._imageSnapshot = this._state(); return this._imageSnapshot?.urls.slice() || []; },
    async fetchImageAsBase64(url, signal, options) {
        const a = XiaoleyouyueAdapter;
        if (a.isMultiPaperMode()) {
            const owner = () => {
                const batch = a.readMultiPaperSnapshot();
                const row = batch?.papers.find(p => p.imageUrls.includes(url));
                return row && JSON.stringify([batch.taskKey, row.key, row.revision]);
            };
            const id = owner();
            if (!id || signal?.aborted) throw new Error('答卷已切换，请重新读取');
            const data = await fetchImageAsBase64(url, signal, { ...options, autoRefreshOn403: false });
            if (signal?.aborted || owner() !== id) throw new Error('答卷已切换，请重新读取');
            return data;
        }
        const snapshot = a._imageSnapshot;
        if (!snapshot || !snapshot.urls.includes(url) || a.getPaperIdentity() !== snapshot.identity) throw new Error('答卷已切换，请重新读取');
        const data = await fetchImageAsBase64(url, signal);
        if (a.getPaperIdentity() !== snapshot.identity) throw new Error('答卷已切换，请重新读取');
        return data;
    },
    fillScores(scores) {
        this._filled = null;
        const s = this._state(), w = this._page(), fail = message => { this.lastFillError = message; return false; };
        if (!s || this._imageSnapshot?.identity !== s.identity
            || s.inputs.some((el, i) => el !== this._imageSnapshot.inputs[i])) return fail('答卷已切换，请重新批改');
        if (!Array.isArray(scores) || scores.length !== s.units.length || Array.from(scores).some((score, i) => {
            const u = s.units[i];
            return typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > u.max
                || Math.abs(score * 100 - Math.round(score * 100)) > 1e-7
                || u.allowed && !u.allowed.includes(score)
                || u.interval && Math.abs(score / u.interval - Math.round(score / u.interval)) > 1e-7;
        })) return fail('请核对各题的满分和给分档位');
        if (w.document.querySelector('input[name="autosubmit"]')?.checked !== false
            || !w.document.querySelector('input[name="scoremethod"][value="1"]')?.checked) return fail('请使用打分键盘，并关闭平台自动提交');
        const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
        s.inputs.forEach((input, i) => setter.call(input, String(scores[i])));
        // 原站提交直接读取输入值；键盘事件会触发自动提交。
        w.changeReviewTotal();
        if (this.getPaperIdentity() !== s.identity || s.inputs.some((el, i) => el.value === '' || Number(el.value) !== scores[i])) return fail('分数填写失败，请核对后重试');
        this._filled = { ...s, scores: scores.slice() }; this.lastFillError = '';
        return true;
    },
    async submitGrade(guard) {
        const filled = this._filled;
        this._filled = null;
        if (!filled || this._submitting) return false;
        this._submitting = true; this._submitted = null;
        try {
            if (guard?.signal?.aborted || guard?.isCurrent?.() === false) return false;
            await guard?.verify?.();
            const s = this._state(), w = this._page();
            if (guard?.signal?.aborted || guard?.isCurrent?.() === false || !s || s.identity !== filled.identity
                || w.document.querySelector('input[name="autosubmit"]')?.checked !== false
                || !w.document.querySelector('input[name="scoremethod"][value="1"]')?.checked
                || s.inputs.some((el, i) => el !== filled.inputs[i] || el.value === '' || Number(el.value) !== filled.scores[i])) return false;
            const button = w.document.querySelector('.quickmenu a[data-action="14"]');
            if (!this._visible(button) || button.disabled) return false;
            this._saving = { ...filled };
            button.click();
            for (let i = 0; i < 150; i++) {
                if (guard?.signal?.aborted || this.getTaskIdentifier() !== filled.key || this._saving.failed) return false;
                if (this._saving.saved) { this._submitted = filled; return true; }
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            this.lastFillError = '未确认保存结果，请在阅卷平台核对后继续';
            return false;
        } finally { this._saving = null; this._submitting = false; }
    },
    async waitForNextPaper(_oldImageUrl, guard = {}) {
        const previous = this._submitted;
        if (!previous || guard.paperId && guard.paperId !== previous.identity || guard.taskId && guard.taskId !== previous.key) return false;
        // 读取下一份时平台可能在同一答卷上重复发起 ReviewAction 请求。
        // `_epoch` 用于让旧读取结果失效，不能参与这里的稳定性判断，否则
        // 同一份新答卷会因为后台重复读取而一直被当成“仍在变化”。
        let candidate = null;
        for (let i = 0; i < 150; i++) {
            if (guard.signal?.aborted || this.getTaskIdentifier() !== previous.key) return false;
            const s = this._state();
            const stableKey = s && JSON.stringify([s.paperKey, s.urls]);
            const changed = s && s.paperKey !== previous.paperKey && stableKey;
            if (changed && candidate === stableKey) return true;
            candidate = changed ? stableKey : null;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return false;
    },
    isRegradeMode() {
        const w = this._page();
        return !this._route() || !!(w.pageIndex && w.pageIndex.cur < w.pageIndex.max)
            || !!(this._observedRead && !this._loading && !this._paper);
    },
    _disableBatchBox(name) {
        const w = this._page(), box = w.document.querySelector('input[name="' + name + '"]');
        if (!box || (box.checked && box.disabled)) return false;
        if (box.checked) {
            box.checked = false;
            w.layui?.form?.render('checkbox');
        }
        return !box.checked;
    },
    _batchImages(nodes, specs) {
        if (!nodes.length || (specs && specs.length !== nodes.length)) return null;
        const urls = [], keys = [];
        for (const [index, img] of nodes.entries()) {
            let url;
            try { url = new URL(img.src); } catch (_) { return null; }
            const crop = url.searchParams.get('x-oss-process');
            const rect = /^image\/crop,w_(\d+),h_(\d+),x_\d+,y_\d+$/.exec(crop);
            if (url.protocol !== 'https:' || url.hostname !== 'yyaitantao.oss-cn-shenzhen.aliyuncs.com'
                || url.port || url.username || url.password || url.hash
                || url.searchParams.getAll('x-oss-process').length !== 1 || !rect
                || !img.complete || !this._visible(img) || (img.currentSrc && img.currentSrc !== img.src)
                || !img.naturalWidth || !img.naturalHeight
                || (specs && (specs[index]?.path !== url.href
                    || Number(specs[index]?.size?.width) !== img.naturalWidth
                    || Number(specs[index]?.size?.height) !== img.naturalHeight))) return null;
            urls.push(url.href);
            keys.push([url.pathname, crop]);
        }
        return { urls, keys };
    },
    _batch() {
        this._observe();
        const task = this._task(), w = this._page(), doc = w.document;
        if (!task || !this.isMultiPaperMode() || this._complete || !this._observing || this._blocked()
            || (this._epoch && !this._batchReceipt) || w.pageLocking) return null;
        const display = doc.querySelector('select[name="display_num"]')?.value;
        const cards = [...doc.querySelectorAll('.review_body > ul > li')];
        const receipt = this._batchReceipt?.papers;
        if (!/^[1-9]\d*$/.test(display) || !cards.length || cards.length > Number(display)
            || (receipt && receipt.length !== cards.length)) return null;
        const unit = task.units[0], seen = new Set(), papers = [];
        let allowed, manual = false;
        for (const [i, card] of cards.entries()) {
            const key = card.getAttribute('data-key'), row = this._observing(card);
            if (!key?.trim() || key !== String(row.data('key')) || seen.has(key) || !card.classList.contains('paperitem')
                || (receipt && String(receipt[i]?.key) !== key)) return null;
            seen.add(key);
            if (!this._visible(card) || row.data('score') != null || card.querySelector('.keyboard > .current')) manual = true;
            const buttons = [...card.querySelectorAll('.keyboard > li[bin-event="item_score"]')];
            // 原站首位“满分”会重复最后一个分值，“疑”保留给人工处理。
            const values = [...new Set(buttons.map(el => this._number(el.getAttribute('data-value')))
                .filter(n => n !== null))].sort((a, b) => a - b);
            if (!values.length || !values.includes(unit.max) || values.some(n => n > unit.max)
                || (allowed && String(values) !== String(allowed))) return null;
            allowed = values;
            const nodes = [...card.querySelectorAll('.piclist > img')];
            const specs = receipt?.[i]?.imgs;
            if (receipt && !Array.isArray(specs)) return null;
            const images = this._batchImages(nodes, specs);
            if (!images) return null;
            papers.push({ key, revision: JSON.stringify([key, images.keys]), imageUrls: images.urls, element: card });
        }
        const button = doc.querySelector('a[bin-event="submit"]');
        const auto = doc.querySelector('input[name="chk_auto_submit"]');
        const hide = doc.querySelector('input[name="chk_hide_scored_paper"]');
        const startError = manual ? '请先核对平台已打分的答卷，打开一批待阅卷后继续'
            : auto?.checked !== false || hide?.checked !== false ? '请关闭自动提交和隐藏已打分图片' : '';
        return { task, unit, display, button, papers, allowed, startError, manual,
            ready: !startError && this._visible(button) && !button.disabled };
    },
    readMultiPaperSnapshot() {
        const batch = this._batch();
        if (!batch) return null;
        const { task, unit, papers, allowed, startError, ready } = batch;
        return { taskKey: task.key, question: unit.label, maxScore: unit.max,
            step: unit.interval || (allowed.every(Number.isInteger) ? 1 : 0.01),
            allowedScores: allowed, papers, startError, submissionReady: ready, submitTogether: true };
    },
    getMultiPaperWaitingMessage() { return '请等待整批答卷和分值加载完成，或切换到单评模式'; },
    prepareMultiPaper() {
        const batch = this._batch();
        if (!batch || batch.manual) return batch?.startError || this.getMultiPaperWaitingMessage();
        if (!this._disableBatchBox('chk_auto_submit') || !this._disableBatchBox('chk_hide_scored_paper'))
            return '请关闭自动提交和隐藏已打分图片';
        return this._batch()?.ready ? '' : this.getMultiPaperWaitingMessage();
    },
    async _saveBatch(task, button, matches, guard) {
        if (this._batchSaving || !this._visible(button) || button.disabled || button.getAttribute('aria-disabled') === 'true'
            || guard.signal?.aborted || guard.isCurrent?.() === false) return 'blocked';
        this._batchSaving = true;
        let timer, finish;
        const receipt = new Promise(resolve => { finish = resolve; });
        const request = { task, matches, finish, signal: guard.signal, onDispatch: guard.onDispatch };
        const cancel = () => finish('unknown');
        try {
            this._batchDispatch = request;
            try { button.click(); } finally { this._batchDispatch = null; }
            if (!request.sent) return 'blocked';
            guard.signal?.addEventListener?.('abort', cancel, { once: true });
            timer = setTimeout(cancel, 15000);
            return await receipt;
        } catch (_) {
            return request.sent ? 'unknown' : 'blocked';
        } finally {
            clearTimeout(timer);
            guard.signal?.removeEventListener?.('abort', cancel);
            this._batchSaving = false;
        }
    },
    async submitMultiPaperGroup(group) {
        const batch = this._batch();
        if (!batch?.ready || this._batchSaving || group.signal?.aborted || !group.isCurrent()
            || group.taskKey !== batch.task.key || group.papers.length !== batch.papers.length) return 'blocked';
        const w = this._page(), targets = new Map(group.papers.map(p => [p.key, p]));
        const entries = batch.papers.map(paper => {
            const target = targets.get(paper.key), value = target?.scores?.[0];
            if (target?.revision !== paper.revision || target.scores?.length !== 1 || !batch.allowed.includes(value)) return null;
            const key = [...paper.element.querySelectorAll('.keyboard > li[bin-event="item_score"]')]
                .find(el => this._number(el.getAttribute('data-value')) === value && this._visible(el));
            return key && { ...paper, keyButton: key, value };
        });
        if (entries.some(v => !v)) return 'blocked';
        const safe = () => !group.signal?.aborted && w.document.querySelector('input[name="chk_auto_submit"]')?.checked === false
            && w.document.querySelector('input[name="chk_hide_scored_paper"]')?.checked === false;
        const changed = [];
        let result = 'blocked';
        try {
            // 使用每份答卷下方的独立分值键，整批在一个原站请求中保存。
            for (const entry of entries) {
                if (!safe() || !entry.keyButton.isConnected || this._observing(entry.element).data('score') != null) return 'blocked';
                entry.keyButton.click();
                changed.push(entry);
                if (this._observing(entry.element).data('score') !== entry.value || !entry.keyButton.classList.contains('current')) return 'blocked';
            }
            const current = this._batch();
            if (!safe() || !current || current.button !== batch.button || current.task.key !== group.taskKey
                || current.display !== batch.display || current.papers.length !== entries.length || !group.isCurrent()
                || current.papers.some((paper, i) => paper.revision !== entries[i].revision || paper.element !== entries[i].element
                    || this._observing(paper.element).data('score') !== entries[i].value)) return 'blocked';
            result = await this._saveBatch(batch.task, batch.button, data => {
                if (!safe() || data.getAll('papers').length !== 1 || data.getAll('num').length !== 1
                    || data.get('num') !== batch.display || data.has('key') || data.has('scores')) return false;
                const submitted = JSON.parse(data.get('papers'));
                return Array.isArray(submitted) && submitted.length === entries.length
                    && submitted.every((p, i) => String(p?.key) === entries[i].key
                        && Array.isArray(p.scores) && p.scores.length === batch.task.units.length
                        && String(p.scores[0]?.id) === batch.task.units[0].id && p.scores[0].score === entries[i].value);
            }, group);
            return result;
        } finally {
            if (result === 'blocked') for (const entry of changed) {
                const row = this._observing(entry.element);
                if (row.data('score') === entry.value && entry.keyButton.classList.contains('current')) {
                    row.removeData('score');
                    entry.keyButton.classList.remove('current');
                }
            }
        }
    }
};
if (XiaoleyouyueAdapter.shouldInitialize()) {
    XiaoleyouyueAdapter._observe();
    if (typeof document !== 'undefined') {
        document.addEventListener('DOMContentLoaded', () => XiaoleyouyueAdapter._observe(), { once: true });
    }
    window.__AI_MARKER_ADAPTER__ = XiaoleyouyueAdapter;
}
