// 爱探究智能阅卷系统。题块决定评分规则，当前待阅卷决定取图和保存范围。
const AitanjiuAdapter = {
    id: 'aitanjiu', name: '爱探究', iconUrl: '',
    urlPatterns: [
        'https://hn.2tt.net/pages/exam/review/review.aspx*',
        'https://hn.2tt.net/pages/exam/review/review_batch.aspx*',
    ],
    useDetectedScoreStep: true,
    requiresSubmissionReceipt: true,
    _page() { return typeof unsafeWindow === 'undefined' ? window : unsafeWindow; },
    _route() {
        if (window.location?.hostname !== 'hn.2tt.net') return null;
        const url = new URL(window.location.href), q = url.searchParams;
        if (url.origin !== 'https://hn.2tt.net' || url.username || url.password
            || !/^\/pages\/exam\/review\/review(?:_batch)?\.aspx$/.test(url.pathname)
            || ['subjectid', 'blockid', 'id', 'type'].some(k => q.getAll(k).length !== 1)
            || ['subjectid', 'blockid', 'id'].some(k => !/^[1-9]\d*$/.test(q.get(k)))
            || q.get('type') !== '0' || q.getAll('hindex').some(value => value !== '0')) return null;
        return { subjectid: q.get('subjectid'), blockid: q.get('blockid'), taskid: q.get('id'), type: '0' };
    },
    shouldInitialize() { return !!this._route(); },
    isMultiPaperMode() { return window.location.pathname.endsWith('/review_batch.aspx') && this.shouldInitialize(); },
    _number(value) {
        if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value))) return null;
        const n = Number(value);
        return Number.isFinite(n) && n >= 0 && Math.abs(Math.round(n * 100) - n * 100) < 1e-7 ? n : null;
    },
    _task() {
        const route = this._route(), w = this._page(), questions = w.pageQuestionList;
        if (!route || !Array.isArray(questions) || !questions.length || this.isMultiPaperMode() && questions.length !== 1) return null;
        const chosenStep = this._number(w.document.querySelector('select[name="stepscore"]')?.value);
        const units = Array.from(questions, q => {
            const max = this._number(q?.score), label = String(q?.title ?? '').trim();
            if (!q?.id || !label || !(max > 0) || ![false, 0, true, 1].includes(q.koufen) || !q.step) return null;
            const deduction = !!q.koufen;
            const { type, score } = q.step;
            if (![0, 1, '0', '1'].includes(type)) return null;
            let allowed, step, required;
            if (Number(type) === 1) {
                if (typeof score !== 'string') return null;
                allowed = score.split(',').map(v => this._number(deduction && v.startsWith('-') ? v.slice(1) : v));
                if (allowed.some(v => v === null || v > max)) return null;
                if (deduction) allowed = allowed.map(n => this._round(max - n));
                if (!allowed.includes(max)) allowed.push(max);
                // 单评的原站校验还要求能整除配置中的首个正分值。
                required = parseFloat(score);
                step = allowed.every(Number.isInteger) ? 1 : 0.01;
            } else {
                required = score === '' ? 0 : this._number(score);
                if (score !== '' && !(required > 0)) return null;
                step = required || chosenStep || 1;
            }
            return { id: String(q.id), label, max, deduction, step, required, allowed };
        });
        if (units.some(unit => !unit) || new Set(units.map(u => u.id)).size !== units.length) return null;
        const key = JSON.stringify([this.id, route, units]);
        return { route, units, key };
    },
    _round(n) { return Math.round(n * 100) / 100; },
    getTaskIdentifier() { return this._task()?.key || ''; },
    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },
    getQuestionContext() {
        const task = this._task();
        if (!task) return null;
        return { question: task.units.map(u => u.label).join('、'),
            units: task.units.map(u => ({ label: u.label, maxScore: u.max })) };
    },
    _blocked() {
        return [...this._page().document.querySelectorAll(
            '.layui-layer-shade, .layui-layer-loading, .layui-layer-page, .layui-layer-iframe, .panel-zhongcai'
        )].some(MarkingPaper.visible);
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
            const data = new URLSearchParams(options.data ?? original.data);
            const code = data.get('code'), pending = this._dispatch;
            // 只在助手触发原站按钮的同步调用中校验本次发送的表单。
            if (pending) {
                try {
                    if (pending.sent || code !== '11' || data.getAll('code').length !== 1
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
            if (!['3', '10', '11', '21', '30'].includes(code)) return;
            const epoch = this._epoch = (this._epoch || 0) + 1;
            this._receipt = null;
            this._complete = false;
            xhr.done(result => {
                const current = this._epoch === epoch && this._validRoute(data, this._route())
                    && data.getAll('code').length === 1;
                const ok = current && [1, 2].includes(result?.state);
                if (ok && (code === '10' || code === '11')) {
                    this._complete = result.state === 2;
                    if (result.state === 1 && Array.isArray(result.data?.papers)) {
                        this._receipt = result.data;
                    }
                }
                if (pending) pending.finish(ok ? 'saved' : 'unknown');
            });
            xhr.fail(() => pending?.finish('unknown'));
        });
        this._observing = $;
    },
    _images(nodes, sizes, receipt) {
        if (!nodes.length || sizes?.length !== nodes.length || (receipt && receipt.length !== nodes.length)) return null;
        const urls = [], keys = [];
        for (const [index, img] of nodes.entries()) {
            let url;
            try { url = new URL(img.src); } catch (_) { return null; }
            const crop = url.searchParams.get('x-oss-process');
            const rect = /^image\/crop,w_(\d+),h_(\d+),x_\d+,y_\d+$/.exec(crop);
            if (url.origin !== 'https://hnaitantao.oss-cn-qingdao.aliyuncs.com' || url.username || url.password
                || url.hash || url.searchParams.getAll('x-oss-process').length !== 1 || !rect
                || !img.complete || !MarkingPaper.visible(img) || (img.currentSrc && img.currentSrc !== img.src)
                || !sizes[index] || img.naturalWidth !== Number(sizes[index].width) || img.naturalHeight !== Number(sizes[index].height)
                || !img.naturalWidth || !img.naturalHeight
                || (receipt && (receipt[index]?.path !== url.href || Number(receipt[index].size?.width) !== img.naturalWidth
                    || Number(receipt[index].size?.height) !== img.naturalHeight))) return null;
            urls.push(url.href);
            keys.push([url.pathname, crop]);
        }
        return { urls, keys };
    },
    _paper() {
        this._observe();
        const w = this._page(), task = this._task(), key = w.pageKey;
        if (!task || this.isMultiPaperMode() || !this._observing || this._blocked() || this._complete || w.pageLocking
            || w.pageExpandLoading || w.pageExpandOpen || !w.pageIsNew || typeof key !== 'string' || !key.trim()
            || !Number.isInteger(w.pageIndex?.cur) || w.pageIndex.cur !== w.pageIndex.max
            || (this._epoch && this._receipt?.key !== key)) return null;
        const fields = [...w.document.querySelectorAll('.quickmenu > .qlist > li .score-input')];
        if (fields.length !== task.units.length || fields.some((field, i) => {
            const u = task.units[i];
            return !MarkingPaper.visible(field) || field.disabled || field.readOnly
                || field.closest('li')?.firstElementChild?.textContent.trim() !== u.label
                || field.placeholder !== (u.deduction ? '可扣' : '满分') + w.pageQuestionList[i].score + '分';
        })) return null;
        const nodes = [...w.document.querySelectorAll('.review_body > ul > li > img')];
        const images = this._images(nodes, w.pagePaperBasicSize, this._receipt?.papers);
        if (!images) return null;
        return { ...task, paperKey: key, fields, nodes, epoch: this._epoch, values: fields.map(el => el.value), ...images,
            identity: JSON.stringify([task.key, key, images.keys]) };
    },
    isMarkingPage() { return this.isMultiPaperMode() ? !!this.readMultiPaperSnapshot() : !!this._paper(); },
    async detectMarkingPage() {
        for (let i = 0; i < 75 && this.shouldInitialize(); i++) {
            if (this.isMarkingPage()) return true;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return false;
    },
    getPaperIdentity() { return this._paper()?.identity || null; },
    getSelectedPaperIdentity() { return this.getPaperIdentity(); },
    isGradingTaskComplete() { return !!this._complete && !!this._route(); },
    isRegradeMode() {
        const w = this._page();
        return !this._route() || !!(w.pageIndex && w.pageIndex.cur < w.pageIndex.max);
    },
    getScoreInputs() {
        const batch = this.isMultiPaperMode();
        const state = batch ? this._task() : this._paper();
        if (!state) return [];
        return state.units.map((unit, index) => ({ index, label: unit.label, maxScore: unit.max,
            roundStep: unit.step, ...(batch ? {} : { element: state.fields[index] }) }));
    },
    detectSubQuestions() { const units = this.getScoreInputs(); return units.length > 1 ? units : []; },
    _samePaper(a, b) {
        return !!a && !!b && a.identity === b.identity && a.epoch === b.epoch
            && a.fields.every((el, i) => el === b.fields[i]) && a.nodes.every((el, i) => el === b.nodes[i]);
    },
    _disableAuto(name) {
        const w = this._page(), box = w.document.querySelector('input[name="' + name + '"]');
        if (!box || (box.checked && box.disabled)) return false;
        if (box.checked) {
            box.checked = false;
            w.layui?.form?.render('checkbox');
        }
        return !box.checked;
    },
    _keyboardReady() {
        const doc = this._page().document;
        return doc.querySelector('input[name="autosubmit"]')?.checked === false
            && doc.querySelector('input[name="scoremethod"][value="1"]')?.checked === true;
    },
    _fail(message) { this.lastFillError = message; return false; },
    async prepareGrading({ signal, verify } = {}) {
        await verify?.();
        const before = this._paper(), doc = this._page().document;
        if (signal?.aborted || !before || this._saving || this._attempt === before.paperKey)
            return this._fail('请核对阅卷记录，等下一份答卷加载完成');
        const keyboard = doc.querySelector('input[name="scoremethod"][value="1"]');
        if (!keyboard || keyboard.disabled || (!keyboard.checked && doc.querySelector('.review_body .markitem .block_score, .quick_mark_item .block_score[data-score]:not([data-score="0"])')))
            return this._fail('请先核对已有打分标记，再切换到打分键盘');
        if (!this._disableAuto('autosubmit')) return this._fail('请关闭平台自动提交');
        if (!keyboard.checked) keyboard.nextElementSibling?.click();
        if (!this._keyboardReady() || !this._samePaper(before, this._paper())) return this._fail('请核对当前答卷并选择打分键盘');
        this.lastFillError = '';
        return true;
    },
    async gatherAnswerImages() {
        this._snapshot = this._paper();
        return this._snapshot?.urls.slice() || [];
    },
    async fetchImageAsBase64(url, signal, options) {
        const a = AitanjiuAdapter;
        const owner = () => {
            if (a.isMultiPaperMode()) {
                const batch = a.readMultiPaperSnapshot();
                const row = batch?.papers.find(p => p.imageUrls.includes(url));
                return row && JSON.stringify([batch.taskKey, row.key, row.revision]);
            }
            const paper = a._paper();
            return a._samePaper(a._snapshot, paper) && paper.urls.includes(url) && paper.identity;
        };
        const id = owner();
        if (!id || signal?.aborted) throw new Error('答卷已切换，请重新读取');
        const data = await fetchImageAsBase64(url, signal, { ...options, autoRefreshOn403: false });
        if (signal?.aborted || owner() !== id) throw new Error('答卷已切换，请重新读取');
        return data;
    },
    _nativeScore(score, unit) {
        if (typeof score !== 'number' || this._number(score) === null || score > unit.max) return null;
        const value = unit.deduction ? this._round(score - unit.max) : score;
        if (unit.allowed ? !unit.allowed.includes(score) :
            (score !== unit.max && Math.abs(value / unit.step - Math.round(value / unit.step)) > 1e-7)) return null;
        // 单评保存时平台用余数判断合法性。
        return unit.required > 0 && value % unit.required !== 0 ? null : value;
    },
    fillScores(scores) {
        const prior = this._filled;
        this._filled = null;
        const paper = this._paper(), w = this._page();
        if (this._saving || !this._samePaper(this._snapshot, paper) || this._attempt === paper.paperKey)
            return this._fail('请核对当前答卷，重新批改后再填分');
        if (!this._keyboardReady()) return this._fail('请选择打分键盘并关闭平台自动提交');
        if (!Array.isArray(scores) || scores.length !== paper.units.length)
            return this._fail('请逐项核对本题的分数');
        const values = Array.from(scores, (score, i) => this._nativeScore(score, paper.units[i]));
        if (values.includes(null)) return this._fail('请核对各项满分与可选分值');
        if (paper.fields.some((el, i) => el.value !== this._snapshot.values[i] &&
            !(this._samePaper(prior, paper) && el.value === String(prior.scores[i]))))
            return this._fail('平台分数已被修改，请核对后再批改');
        const set = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
        // 原站直接读取文本框，键盘和快捷打分事件会触发自动提交。
        paper.fields.forEach((el, i) => set.call(el, String(values[i])));
        w.changeReviewTotal();
        const total = w.document.querySelector('.review_total')?.textContent.trim();
        if (!this._samePaper(paper, this._paper()) || !this._keyboardReady() ||
            paper.fields.some((el, i) => el.value !== String(values[i])) ||
            !total || Math.abs(Number(total) - values.reduce((sum, v) => sum + v, 0)) > 1e-7 || !Number.isFinite(Number(total)))
            return this._fail('请核对各项分数与平台合计');
        this._filled = { ...paper, scores: values };
        this.lastFillError = '';
        return true;
    },
    _scoreMatch(actual, units, values) {
        return Array.isArray(actual) && actual.length === units.length
            && actual.every((s, i) => String(s?.id) === units[i].id && s.score === values[i]);
    },
    async _save(task, button, matches, guard) {
        if (this._saving || !MarkingPaper.visible(button) || button.disabled || button.getAttribute('aria-disabled') === 'true'
            || guard.signal?.aborted || guard.isCurrent?.() === false) return 'blocked';
        this._saving = true;
        let timer, finish;
        const receipt = new Promise(resolve => { finish = resolve; });
        const request = { task, matches, finish, signal: guard.signal, onDispatch: guard.onDispatch };
        const cancel = () => finish('unknown');
        try {
            this._dispatch = request;
            try { button.click(); } finally { this._dispatch = null; }
            if (!request.sent) return 'blocked';
            guard.signal?.addEventListener?.('abort', cancel, { once: true });
            timer = setTimeout(cancel, 15000);
            return await receipt;
        } catch (_) {
            return request.sent ? 'unknown' : 'blocked';
        } finally {
            clearTimeout(timer);
            guard.signal?.removeEventListener?.('abort', cancel);
            this._saving = false;
        }
    },
    async submitGrade(guard = {}) {
        const filled = this._filled;
        if (!filled || this._saving) return false;
        this._filled = this._submitted = null;
        this.lastSubmitError = '请核对当前答卷和平台分数后再提交';
        if (guard.signal?.aborted || guard.isCurrent?.() === false) return false;
        await guard.verify?.();
        const paper = this._paper();
        if (!this._samePaper(filled, paper) || !this._keyboardReady() || this._attempt === paper.paperKey ||
            paper.fields.some((el, i) => el.value !== String(filled.scores[i]))) return false;
        const button = this._page().document.querySelector('.quickmenu a[data-action="14"]');
        const status = await this._save(paper, button, data => this._keyboardReady()
            && data.getAll('key').length === 1 && data.get('key') === paper.paperKey
            && data.getAll('scores').length === 1 && !data.has('papers')
            && this._scoreMatch(JSON.parse(data.get('scores')), paper.units, filled.scores), guard);
        if (status === 'blocked') return false;
        this._attempt = paper.paperKey;
        if (status !== 'saved' || guard.signal?.aborted || guard.isCurrentTask?.() === false || this.getTaskIdentifier() !== paper.key) {
            this.lastSubmitError = '请到阅卷历史核对本次提交结果';
            return false;
        }
        this.lastSubmitError = '';
        this._submitted = paper;
        return true;
    },
    async waitForNextPaper(_url, guard = {}) {
        const prior = this._submitted;
        if (!prior || (guard.paperId && guard.paperId !== prior.identity) || (guard.taskId && guard.taskId !== prior.key)) return false;
        let candidate;
        for (let i = 0; i < 120; i++) {
            if (guard.signal?.aborted || this.isGradingTaskComplete() || this.getTaskIdentifier() !== prior.key) return false;
            const next = this._paper();
            if (next && next.paperKey !== prior.paperKey && next.fields.every(field => field.value === '')
                && !next.keys.some(key => prior.keys.some(old => old[0] === key[0] && old[1] === key[1]))) {
                if (this._samePaper(candidate, next)) return true;
                candidate = next;
            } else candidate = null;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return false;
    },
    _batch() {
        this._observe();
        const task = this._task(), w = this._page(), doc = w.document;
        if (!task || !this.isMultiPaperMode() || this._complete || !this._observing || this._blocked()
            || (this._epoch && !this._receipt) || w.pageLocking || task.units[0].deduction) return null;
        const display = doc.querySelector('select[name="display_num"]')?.value;
        const cards = [...doc.querySelectorAll('.review_body > ul > li')];
        const receipt = this._receipt?.papers;
        if (!/^[1-9]\d*$/.test(display) || !cards.length || cards.length > Number(display) || (receipt && receipt.length !== cards.length)) return null;
        const unit = task.units[0], seen = new Set(), papers = [];
        let allowed, manual = false;
        for (const [i, card] of cards.entries()) {
            const key = card.getAttribute('data-key'), row = this._observing(card);
            if (!key?.trim() || key !== String(row.data('key')) || seen.has(key) || !card.classList.contains('paperitem')
                || (receipt && String(receipt[i]?.key) !== key)) return null;
            seen.add(key);
            if (!MarkingPaper.visible(card) || row.data('score') != null || card.querySelector('.keyboard > .current')) manual = true;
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
            const sizes = specs?.map(s => s.size) || nodes.map(img => ({ width: img.naturalWidth, height: img.naturalHeight }));
            const images = this._images(nodes, sizes, specs);
            if (!images) return null;
            papers.push({ key, revision: JSON.stringify([key, images.keys]), imageUrls: images.urls, element: card });
        }
        const button = doc.querySelector('a[bin-event="submit"]');
        const auto = doc.querySelector('input[name="chk_auto_submit"]');
        const hide = doc.querySelector('input[name="chk_hide_scored_paper"]');
        const startError = manual ? '请先核对平台已打分的答卷，打开一批待阅卷后继续'
            : auto?.checked !== false || hide?.checked !== false ? '请关闭自动提交和隐藏已打分图片' : '';
        return { task, unit, display, button, papers, allowed, startError, manual,
            ready: !startError && MarkingPaper.visible(button) && !button.disabled };
    },
    readMultiPaperSnapshot() {
        const batch = this._batch();
        if (!batch) return null;
        const { task, unit, papers, allowed, startError, ready } = batch;
        return { taskKey: task.key, question: unit.label, maxScore: unit.max, step: unit.step,
            allowedScores: allowed, papers, startError, submissionReady: ready, submitTogether: true };
    },
    getMultiPaperWaitingMessage() { return '请等待整批答卷和分值加载完成，或切换到单评模式'; },
    prepareMultiPaper() {
        const batch = this._batch();
        if (!batch || batch.manual) return batch?.startError || this.getMultiPaperWaitingMessage();
        if (!this._disableAuto('chk_auto_submit') || !this._disableAuto('chk_hide_scored_paper'))
            return '请关闭自动提交和隐藏已打分图片';
        return this._batch()?.ready ? '' : this.getMultiPaperWaitingMessage();
    },
    async submitMultiPaperGroup(group) {
        const batch = this._batch();
        if (!batch?.ready || this._saving || group.signal?.aborted || !group.isCurrent()
            || group.taskKey !== batch.task.key || group.papers.length !== batch.papers.length) return 'blocked';
        const w = this._page(), targets = new Map(group.papers.map(p => [p.key, p]));
        const entries = batch.papers.map(paper => {
            const target = targets.get(paper.key), value = target?.scores?.[0];
            if (target?.revision !== paper.revision || target.scores?.length !== 1 || !batch.allowed.includes(value)) return null;
            const key = [...paper.element.querySelectorAll('.keyboard > li[bin-event="item_score"]')]
                .find(el => this._number(el.getAttribute('data-value')) === value && MarkingPaper.visible(el));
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
            result = await this._save(batch.task, batch.button, data => {
                if (!safe() || data.getAll('papers').length !== 1 || data.getAll('num').length !== 1
                    || data.get('num') !== batch.display || data.has('key') || data.has('scores')) return false;
                const submitted = JSON.parse(data.get('papers'));
                return Array.isArray(submitted) && submitted.length === entries.length
                    && submitted.every((p, i) => String(p?.key) === entries[i].key
                        && this._scoreMatch(p.scores, batch.task.units, [entries[i].value]));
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
    },
};

if (AitanjiuAdapter.shouldInitialize()) {
    AitanjiuAdapter._observe();
    document.addEventListener('DOMContentLoaded', () => AitanjiuAdapter._observe(), { once: true });
    window.__AI_MARKER_ADAPTER__ = AitanjiuAdapter;
}
