// 享尚学阅卷：沿用原生取图、给分与保存流程；支持单卷阅卷与 xmyjbatch 批量阅卷。
const XIANGSHANGXUE_HOSTS = new Set(['xinluolk.fjjxhl.com', 'lyyj.fjjxhl.com']);
const XIANGSHANGXUE_BATCH_HOSTS = new Set(['xmyjbatch.fjjxhl.com']);
const XIANGSHANGXUE_BATCH_IMG_HOSTS = new Set(['apptest.fjjxhl.com']);
const XIANGSHANGXUE_BATCH_PATH = '/shiyue/xm/yuejuanApp/index.php/Home/Small/index';
const XIANGSHANGXUE_BATCH_LIST_PATH = '/shiyue/xm/yuejuanApp/index.php/Home/Small/get_tea_listinfo';
const XIANGSHANGXUE_BATCH_UPLOAD_PATH = '/shiyue/xm/yuejuanApp/index.php/Home/Small/piliang_upload_answer';
const XIANGSHANGXUE_BATCH_ANOMALY_PATH = '/shiyue/xm/yuejuanApp/index.php/Home/Small/pc_mark_anomaly';
const XiangshangxueAdapter = {
    id: 'xiangshangxue', name: '享尚学阅卷', iconUrl: '',
    urlPatterns: [
        '*://xinluolk.fjjxhl.com/lypaper/Base/lyReadPaper.aspx*',
        '*://lyyj.fjjxhl.com/lypaper/Base/lyReadPaper.aspx*',
        '*://xmyjbatch.fjjxhl.com/shiyue/xm/yuejuanApp/index.php/Home/Small/index*'
    ],
    _isSingleRoute(page) {
        return XIANGSHANGXUE_HOSTS.has(page?.location?.hostname)
            && page.location.pathname === '/lypaper/Base/lyReadPaper.aspx';
    },
    _batchRoute(page) {
        if (!XIANGSHANGXUE_BATCH_HOSTS.has(page?.location?.hostname)
            || page.location.pathname !== XIANGSHANGXUE_BATCH_PATH) return null;
        let url;
        try { url = new URL(page.location.href); } catch (_) { return null; }
        const q = url.searchParams;
        const teaid = q.get('teaid'), teachercode = q.get('teachercode')?.trim();
        if (q.getAll('teaid').length !== 1 || !/^[1-9]\d*$/.test(teaid || '')
            || q.getAll('teachercode').length !== 1 || !teachercode) return null;
        return { teaid, teachercode };
    },
    shouldInitialize() {
        return this._isSingleRoute(window) || !!this._batchRoute(window);
    },
    isMultiPaperMode() {
        return !!this._batchRoute(window);
    },
    _page() {
        const root = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        try {
            const page = root;
            return this._isSingleRoute(page) || this._batchRoute(page) ? page : null;
        } catch (_) { return null; }
    },
    _visible(el) {
        if (!el?.getClientRects().length) return false;
        const style = this._page()?.getComputedStyle(el);
        return style && style.display !== 'none' && style.visibility !== 'hidden';
    },
    _number(value) {
        return /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(String(value)) && Number.isFinite(Number(value)) ? Number(value) : NaN;
    },
    _task() {
        const w = this._page();
        if (!w || Number(w.gettype) !== 1 || Number(w.xmod) !== 0 || Number(w.jianfen) !== 0
            || Number(w.fbgf) !== 0 || Number(w.xzbj) !== 0 || w.isSwitchPaper) return null;
        const d = w.document, val = id => d.getElementById(id)?.value || '';
        const route = ['examsub', 'examtea', 'teaid', 'xmid'].map(val);
        const question = d.getElementById('pingyueti')?.textContent.trim();
        const max = this._number(d.getElementById('pingyuefen')?.textContent.trim());
        if (route.some(v => !/^\d+$/.test(v)) || !question || question !== val('teaname_') || !(max > 0)
            || max !== this._number(val('scores')) || d.getElementById('teafen')
            && max !== this._number(d.getElementById('teafen').textContent.trim())) return null;
        const inputs = Array.from(d.querySelectorAll('#xtlist input.fenshu'));
        const units = inputs.map((el, i) => {
            const max = this._number(el.getAttribute('fen'));
            const label = d.getElementById('btag' + i)?.textContent.trim();
            return max > 0 && max === this._number(el.name) && label && el.id === 'fenshu' + i
                ? { label: inputs.length === 1 ? question : question + '（' + label + '）', max } : null;
        });
        if (!units.length || units.some(u => !u) || Math.abs(units.reduce((n, u) => n + u.max, 0) - max) > 1e-7) return null;
        const allowed = w.scopart === '' ? null : String(w.scopart).split(',').map(v => this._number(v));
        if (allowed?.some(v => !Number.isFinite(v))) return null;
        const integer = !!d.getElementById('disxiaoshu')?.checked;
        return { route, question, units, inputs, allowed, integer, max,
            key: JSON.stringify([route, question, units, allowed, integer]) };
    },
    _observe() {
        if (this.isMultiPaperMode()) return this._observeBatch();
        const w = this._page();
        if (!w?.jQuery?.ajax || this._observedPage === w) return;
        const adapter = this, ajax = w.jQuery.ajax;
        this._observedPage = w; this._loading = false; this._epoch = (this._epoch || 0) + 1;
        w.jQuery.ajax = function (options, ...args) {
            let url;
            try { url = new URL(options?.url, w.location.href); } catch (_) { return ajax.call(this, options, ...args); }
            if (url.origin !== w.location.origin || url.pathname !== '/lypaper/Base/lyGetData.aspx') return ajax.call(this, options, ...args);
            const action = url.searchParams.get('action')?.toLowerCase();
            const read = action === 'getpaperinfo', write = /^putpaper/.test(action || '');
            if (!read && !write) return ajax.call(this, options, ...args);
            const pending = adapter._saving;
            const data = typeof options.data === 'string' ? new URLSearchParams(options.data) : new URLSearchParams(options.data || {});
            if (write && pending) {
                const expected = { examsub: pending.route[0], examtea: pending.route[1], teaid: pending.route[2],
                    id: pending.paper, teapos: pending.position, gettype: '1', pjsign: pending.pjsign,
                    scores: String(pending.scores.reduce((n, v) => n + v, 0)), xt: pending.scores.join(',') };
                const valid = !pending.request && action === pending.action && adapter._state(true)?.identity === pending.identity
                    && Object.entries(expected).every(([k, v]) => data.getAll(k).length === 1 && data.get(k) === v);
                if (!valid) { pending.failed = true; return false; }
                pending.request = true;
            }
            const epoch = adapter._epoch = (adapter._epoch || 0) + 1;
            adapter._loading = true;
            const success = options.success, error = options.error, complete = options.complete;
            return ajax.call(this, { ...options,
                success(result, ...rest) {
                    // 老版 jQuery 在连接中断时也可能进入 success(null)，交给原生错误路径恢复请求计数。
                    if (pending && write && (!result || typeof result !== 'object' || result.id == null)) {
                        pending.failed = true;
                        if (adapter._epoch === epoch) adapter._loading = false;
                        return error?.call(this, null, 'parsererror', new Error('保存响应不完整'));
                    }
                    // 正常保存响应直接返回下一份或末卷；负数错误码、回收和同卷响应均不能证明已保存。
                    if (pending && write) {
                        const id = String(result?.id);
                        pending.finalPaper = id === '-2';
                        pending.saved = (id === '-2' || /^[1-9]\d*$/.test(id) && id !== pending.paper)
                            && adapter._page() === w && adapter.getTaskIdentifier() === pending.key;
                        pending.failed = !pending.saved;
                    }
                    try { return success?.call(this, result, ...rest); }
                    finally { if (adapter._epoch === epoch) adapter._loading = false; }
                },
                error(...rest) {
                    if (pending && write) pending.failed = true;
                    if (adapter._epoch === epoch) adapter._loading = false;
                    return error?.apply(this, rest);
                },
                complete(...rest) {
                    if (adapter._epoch === epoch) adapter._loading = false;
                    return complete?.apply(this, rest);
                }
            }, ...args);
        };
    },
    _state(allowNativeProgress = false) {
        this._observe();
        const w = this._page(), task = this._task();
        // 原生提交先异步刷新进度；发送成绩时仍核对取卷状态与身份，允许该进度请求并行。
        if (!task || this._observedPage !== w || this._loading || !allowNativeProgress && Number(w.jQuery.active) > 0 || !/^[1-9]\d*$/.test(String(w.paperrowid))
            || ![0, 1].includes(Number(w.pjsign)) || Number(w.xmode) !== 0
            || task.inputs.some(el => !this._visible(el) || el.disabled || el.readOnly)) return null;
        const d = w.document;
        if (['selecttea', 'backmarkwindow', 'errorsubmitwindow', 'box5', 'box6', 'box7', 'selectwindow'].some(id => this._visible(d.getElementById(id)))) return null;
        const images = Array.from(d.querySelectorAll('#myimg img.teaimg'));
        const teapicsRaw = typeof w.teapics === 'string' ? w.teapics : (d.getElementById('teapics')?.value || '');
        const parts = String(teapicsRaw).split(';').filter(Boolean);
        if (!images.length || images.length !== parts.length) return null;
        const urls = [];
        for (const img of images) {
            let url;
            try { url = new URL(img.src); } catch (_) { return null; }
            if (url.origin !== w.location.origin || url.pathname !== '/lypaper/Base/lyImage.aspx'
                || url.searchParams.getAll('p').length !== 1 || !url.searchParams.get('p')
                || url.searchParams.get('type') !== 'jpeg' || !this._visible(img)
                || !img.complete || !(img.naturalWidth > 0) || !(img.naturalHeight > 0)) return null;
            urls.push(url.href);
        }
        return { ...task, page: w, paper: String(w.paperrowid), position: String(w.teapos), pjsign: String(w.pjsign), urls,
            identity: JSON.stringify([task.key, String(w.paperrowid), String(w.teapos), String(w.pjsign), this._epoch, urls]) };
    },
    getTaskIdentifier() { return this.isMultiPaperMode() ? (this._batchTask()?.key || null) : (this._task()?.key || null); },
    getPaperIdentity() { return this.isMultiPaperMode() ? null : (this._state()?.identity || null); },
    isMarkingPage() { return this.isMultiPaperMode() ? !!this.readMultiPaperSnapshot() : !!this._state(); },
    async detectMarkingPage() {
        for (let i = 0; i < 75; i++) {
            if (this.isMarkingPage()) return true;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return false;
    },
    getScoreInputs() {
        if (this.isMultiPaperMode()) {
            const t = this._batchTask();
            return t ? [{ index: 0, label: t.question, maxScore: t.max, roundStep: t.step }] : [];
        }
        const s = this._state();
        return s ? s.units.map((u, index) => ({ element: s.inputs[index], index, label: u.label, maxScore: u.max,
            roundStep: s.integer ? 1 : 0.01 })) : [];
    },
    getQuestionContext() {
        if (this.isMultiPaperMode()) {
            const t = this._batchTask();
            return t ? { question: t.question, units: [{ label: t.question, maxScore: t.max }] } : null;
        }
        const t = this._task();
        return t ? { question: t.question, units: t.units.map(u => ({ label: u.label, maxScore: u.max })) } : null;
    },
    detectSubQuestions() { const inputs = this.getScoreInputs(); return inputs.length > 1 ? inputs : []; },
    prepareGrading() {
        const s = this._state(), auto = s?.page.document.getElementById('autohuiche');
        if (!s || !auto) return false;
        auto.checked = false; auto.removeAttribute('checked');
        return !auto.checked && this.getPaperIdentity() === s.identity;
    },
    async gatherAnswerImages() { this._imageSnapshot = this._state(); return this._imageSnapshot?.urls.slice() || []; },
    async fetchImageAsBase64(url, signal, options) {
        const a = XiangshangxueAdapter;
        if (a.isMultiPaperMode()) {
            const owner = () => {
                const batch = a.readMultiPaperSnapshot();
                const row = batch?.papers.find(p => p.imageUrls.includes(url));
                return row && JSON.stringify([batch.taskKey, row.key, row.revision]);
            };
            const id = owner();
            if (!id || signal?.aborted) throw Error('答卷已切换，请重新读取');
            const data = await fetchImageAsBase64(url, signal, { ...options, autoRefreshOn403: false });
            if (signal?.aborted || owner() !== id) throw Error('答卷已切换，请重新读取');
            return data;
        }
        const snapshot = a._imageSnapshot;
        if (!snapshot || !snapshot.urls.includes(url) || a.getPaperIdentity() !== snapshot.identity) throw Error('答卷已切换，请重新读取');
        const data = await fetchImageAsBase64(url, signal);
        if (a.getPaperIdentity() !== snapshot.identity) throw Error('答卷已切换，请重新读取');
        return data;
    },
    fillScores(scores) {
        this._filled = null;
        const s = this._state(), fail = message => { this.lastFillError = message; return false; };
        if (!s || this._imageSnapshot?.identity !== s.identity || s.inputs.some((el, i) => el !== this._imageSnapshot.inputs[i])) return fail('答卷已切换，请重新批改');
        if (!Array.isArray(scores) || scores.length !== s.units.length || Array.from(scores).some((n, i) => typeof n !== 'number'
            || !Number.isFinite(n) || n < 0 || n > s.units[i].max || Math.abs(n * 100 - Math.round(n * 100)) > 1e-7
            || s.integer && !Number.isInteger(n) || s.allowed && !s.allowed.includes(n))) return fail('请核对各题的满分和允许分值');
        if (s.page.document.getElementById('autohuiche')?.checked !== false) return fail('请关闭平台自动提交后继续');
        const setter = Object.getOwnPropertyDescriptor(s.page.HTMLInputElement.prototype, 'value').set;
        s.inputs.forEach((el, i) => setter.call(el, String(scores[i])));
        // sumscore 会按平台自动提交开关继续操作，先核对开关再更新原生合计。
        s.page.sumscore();
        if (this.getPaperIdentity() !== s.identity || s.inputs.some((el, i) => el.value === '' || Number(el.value) !== scores[i])) return fail('分数填写失败，请核对后重试');
        this._filled = { ...s, scores: scores.slice(), action: Number(s.pjsign) === 0 ? 'putpaper' : 'putpaper2' };
        this.lastFillError = ''; return true;
    },
    async submitGrade(guard) {
        const filled = this._filled;
        this._filled = null;
        if (!filled || this._submitting) return false;
        this._submitting = true; this._submitted = null;
        try {
            if (guard?.signal?.aborted || guard?.isCurrent?.() === false) return false;
            await guard?.verify?.();
            const s = this._state(), w = s?.page;
            if (!s || guard?.signal?.aborted || guard?.isCurrent?.() === false || s.identity !== filled.identity
                || w !== filled.page || Number(w.leastViewTime) > 0 || w.document.getElementById('autohuiche')?.checked !== false
                || s.inputs.some((el, i) => el !== filled.inputs[i] || el.value === '' || Number(el.value) !== filled.scores[i])) return false;
            const button = w.document.getElementById('submitbtn');
            if (!this._visible(button) || button.disabled) return false;
            this._saving = { ...filled };
            // 原生按钮只提交当前焦点评分点；聚焦最后一项保证整组走原生校验。
            s.inputs[s.inputs.length - 1].focus();
            // 后台标签页可能不派发 focus；原生键盘直接读取 o，显式同步同一评分点。
            w.o = w.jQuery(s.inputs[s.inputs.length - 1]);
            button.click();
            for (let i = 0; i < 150; i++) {
                if (guard?.signal?.aborted || this.getTaskIdentifier() !== filled.key || this._saving.failed) return false;
                if (this._saving.saved) { this._submitted = { ...filled, finalPaper: this._saving.finalPaper }; return true; }
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            this.lastFillError = '未确认保存结果，请在阅卷平台核对后继续'; return false;
        } finally { this._saving = null; this._submitting = false; }
    },
    async waitForNextPaper(_oldImageUrl, guard = {}) {
        const old = this._submitted;
        if (!old || old.finalPaper || guard.paperId && guard.paperId !== old.identity || guard.taskId && guard.taskId !== old.key) return false;
        let candidate = null;
        for (let i = 0; i < 150; i++) {
            if (guard.signal?.aborted || this.getTaskIdentifier() !== old.key || this._page() !== old.page) return false;
            const s = this._state(), changed = s && s.paper !== old.paper && s.identity !== old.identity;
            if (changed && candidate === s.identity) return true;
            candidate = changed ? s.identity : null;
            if (String(old.page.paperrowid) === '-2') return false;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return false;
    },
    isRegradeMode() {
        if (this.isMultiPaperMode()) return false;
        const w = this._page();
        return !!w && (Number(w.gettype) !== 1 || Number(w.xmod) !== 0 || !!w.isSwitchPaper);
    },
    isGradingTaskComplete() {
        if (!this.isMultiPaperMode()) return false;
        const w = this._page(), vm = this._batchVm();
        return !!this._batchComplete && !!this._batchRoute(w) && Array.isArray(vm?.ruleForm?.tableData) && vm.ruleForm.tableData.length === 0;
    },
    _batchVm() {
        const w = this._page();
        return w && this._batchRoute(w) ? (w.document.getElementById('app')?.__vue__ || null) : null;
    },
    _batchTask() {
        const w = this._page(), route = this._batchRoute(w), vm = this._batchVm();
        if (!route || !vm) return null;
        const question = String(vm.smallcode ?? '').trim();
        const max = this._number(vm.fullscore);
        const step = this._number(vm.step);
        if (!question || !(max > 0) || !(step > 0)) return null;
        const examname = String(vm.examname ?? '').trim();
        const key = JSON.stringify([this.id, 'batch', route.teaid, route.teachercode, examname, question, max, step]);
        return { route, question, max, step, examname, key };
    },
    _parseBatchUploadPayload(raw) {
        if (raw && typeof raw === 'object') {
            return {
                teaid: String(raw.teaid ?? ''),
                teachercode: String(raw.teachercode ?? ''),
                studentArr: Array.isArray(raw.student_arr) ? raw.student_arr : null
            };
        }
        if (typeof raw === 'string') {
            const params = new URLSearchParams(raw);
            if (params.getAll('teaid').length !== 1 || params.getAll('teachercode').length !== 1) return null;
            const rows = new Map();
            for (const [k, v] of params.entries()) {
                const m = /^student_arr\[(\d+)\]\[(examcode|score)\]$/.exec(k);
                if (!m) continue;
                const idx = Number(m[1]);
                if (!rows.has(idx)) rows.set(idx, {});
                const row = rows.get(idx);
                if (Object.prototype.hasOwnProperty.call(row, m[2])) return null;
                row[m[2]] = v;
            }
            const studentArr = [];
            for (let i = 0; i < rows.size; i++) {
                if (!rows.has(i)) return null;
                studentArr.push(rows.get(i));
            }
            return { teaid: params.get('teaid'), teachercode: params.get('teachercode'), studentArr };
        }
        return null;
    },
    _observeBatch() {
        const w = this._page();
        if (!w?.jQuery?.ajax || this._observedPage === w) return;
        const adapter = this, ajax = w.jQuery.ajax;
        this._observedPage = w;
        this._batchLoading = false;
        this._batchEpoch = (this._batchEpoch || 0) + 1;
        this._batchReceipt = null;
        this._batchComplete = false;
        w.jQuery.ajax = function (options, ...args) {
            let url;
            try { url = new URL(options?.url, w.location.href); } catch (_) { return ajax.call(this, options, ...args); }
            if (url.origin !== w.location.origin) return ajax.call(this, options, ...args);
            const path = url.pathname;
            const isList = path === XIANGSHANGXUE_BATCH_LIST_PATH;
            const isUpload = path === XIANGSHANGXUE_BATCH_UPLOAD_PATH;
            const isAnomaly = path === XIANGSHANGXUE_BATCH_ANOMALY_PATH;
            if (!isList && !isUpload && !isAnomaly) return ajax.call(this, options, ...args);

            const pending = isUpload ? adapter._batchSaving : null;
            if (isUpload && pending) {
                const method = String(options.type || options.method || 'GET').toUpperCase();
                const payload = adapter._parseBatchUploadPayload(options.data);
                const routeNow = adapter._batchRoute(w);
                const valid = !pending.dispatched && method === 'POST' && !pending.signal?.aborted
                    && pending.isCurrent() && routeNow?.teaid === pending.route.teaid
                    && routeNow?.teachercode === pending.route.teachercode
                    && adapter.getTaskIdentifier() === pending.taskKey
                    && payload && payload.teaid === pending.route.teaid
                    && payload.teachercode === pending.route.teachercode
                    && Array.isArray(payload.studentArr) && payload.studentArr.length === pending.entries.length
                    && payload.studentArr.every((item, i) => {
                        const rawScore = item?.score;
                        const num = rawScore === '' || rawScore == null ? NaN : Number(rawScore);
                        return String(item?.examcode ?? '') === pending.entries[i].key
                            && Number.isFinite(num) && Math.abs(num - pending.entries[i].score) < 1e-7;
                    });
                if (!valid) {
                    pending.finish('blocked');
                    return false;
                }
                pending.onDispatch?.();
                pending.dispatched = true;
            }

            const epoch = adapter._batchEpoch = (adapter._batchEpoch || 0) + 1;
            if (isList || isUpload) adapter._batchLoading = true;
            const success = options.success, error = options.error, complete = options.complete;
            return ajax.call(this, { ...options,
                success(result, ...rest) {
                    if (isList && adapter._batchEpoch === epoch) {
                        adapter._batchLoading = false;
                        if (result && typeof result === 'object' && Number(result.code) === 200 && Array.isArray(result.data)) {
                            adapter._batchReceipt = result.data.map(item => ({
                                examcode: String(item?.examcode ?? ''),
                                urls: Array.isArray(item?.data) ? item.data.map(d => String(d?.url ?? '')) : []
                            }));
                            adapter._batchComplete = result.data.length === 0;
                        } else {
                            adapter._batchReceipt = null;
                            adapter._batchComplete = false;
                        }
                    } else if (isUpload) {
                        if (adapter._batchEpoch === epoch) adapter._batchLoading = false;
                        if (pending) {
                            const ok = result && typeof result === 'object' && Number(result.code) === 200
                                && adapter._page() === w && adapter.getTaskIdentifier() === pending.taskKey;
                            pending.finish(ok ? 'saved' : 'unknown');
                        }
                    } else if (isAnomaly && Number(result?.code) === 200) {
                        adapter._batchEpoch = (adapter._batchEpoch || 0) + 1;
                        adapter._batchReceipt = null;
                    }
                    try { return success?.call(this, result, ...rest); }
                    finally { if ((isList || isUpload) && adapter._batchEpoch === epoch) adapter._batchLoading = false; }
                },
                error(...rest) {
                    if ((isList || isUpload) && adapter._batchEpoch === epoch) adapter._batchLoading = false;
                    if (pending) pending.finish('unknown');
                    return error?.apply(this, rest);
                },
                complete(...rest) {
                    if ((isList || isUpload) && adapter._batchEpoch === epoch) adapter._batchLoading = false;
                    return complete?.apply(this, rest);
                }
            }, ...args);
        };
    },
    _batchBlocked(w, vm) {
        if (this._batchLoading || vm.dataloading || vm.tableloading || vm.picDialog || vm.ansDialog || vm.showImageViewer) return true;
        return Array.from(w.document.querySelectorAll(
            '.el-loading-mask, .el-dialog__wrapper, .el-message-box__wrapper, .el-image-viewer__wrapper'
        )).some(el => this._visible(el));
    },
    _batch() {
        this._observeBatch();
        const w = this._page(), task = this._batchTask(), vm = this._batchVm();
        if (!task || !vm || this._observedPage !== w || this._batchBlocked(w, vm) || this._batchComplete) return null;
        const tableData = vm.ruleForm?.tableData;
        const cards = Array.from(w.document.querySelectorAll('ul.paperList > li'));
        if (!Array.isArray(tableData) || !tableData.length || cards.length !== tableData.length) return null;
        const receipt = this._batchReceipt;
        if (receipt && receipt.length !== tableData.length) return null;
        const seen = new Set(), papers = [];
        for (let i = 0; i < cards.length; i++) {
            const item = tableData[i], card = cards[i];
            const key = String(item?.examcode ?? '').trim();
            if (!key || seen.has(key) || !this._visible(card) || !Array.isArray(item.data) || !item.data.length) return null;
            if (receipt && receipt[i]?.examcode !== key) return null;
            seen.add(key);
            const imgs = Array.from(card.querySelectorAll('.flex1 img'));
            if (imgs.length !== item.data.length) return null;
            const urls = [];
            for (let j = 0; j < imgs.length; j++) {
                const img = imgs[j];
                let url, dataUrl, receiptUrl;
                try {
                    url = new URL(img.src);
                    dataUrl = new URL(item.data[j]?.url, w.location.href);
                    if (receipt && receipt[i]?.urls[j]) receiptUrl = new URL(receipt[i].urls[j], w.location.href);
                } catch (_) { return null; }
                const allowedHost = url.origin === w.location.origin
                    || XIANGSHANGXUE_BATCH_IMG_HOSTS.has(url.hostname)
                    || XIANGSHANGXUE_HOSTS.has(url.hostname);
                if (!allowedHost || (url.protocol !== 'https:' && url.protocol !== 'http:')
                    || url.href !== dataUrl.href
                    || (receiptUrl && receiptUrl.href !== url.href)
                    || !this._visible(img) || !img.complete || !(img.naturalWidth > 0) || !(img.naturalHeight > 0)) return null;
                urls.push(url.href);
            }
            const input = card.querySelector('.numberDom input.el-input__inner');
            if (!input || !this._visible(input) || input.disabled || input.readOnly) return null;
            const label = card.querySelector('.paperTop span')?.textContent.trim() || ('序号 ' + (i + 1));
            const revision = JSON.stringify([key, this._batchEpoch || 0, urls]);
            papers.push({ key, revision, label, imageUrls: urls, item, card, input });
        }
        const papernum = String(vm.papernum ?? '').trim();
        const button = Array.from(w.document.querySelectorAll('button.optionBtn1'))
            .find(el => el.textContent.includes('提交批改结果')) || null;
        const ready = !!button && this._visible(button) && !button.disabled
            && /^[1-9]\d*$/.test(papernum) && Number(papernum) <= 200;
        return { task, vm, page: w, button, papers, ready };
    },
    readMultiPaperSnapshot() {
        const batch = this._batch();
        if (!batch) return null;
        return {
            taskKey: batch.task.key,
            question: batch.task.question,
            maxScore: batch.task.max,
            step: batch.task.step,
            allowMaxScore: true,
            papers: batch.papers.map(({ key, revision, label, imageUrls }) => ({ key, revision, label, imageUrls })),
            submissionReady: batch.ready,
            submitTogether: true
        };
    },
    getMultiPaperWaitingMessage() { return '请等待当前批次答卷和图片加载完成'; },
    prepareMultiPaper() {
        return this._batch()?.ready ? '' : this.getMultiPaperWaitingMessage();
    },
    async submitMultiPaperGroup(group) {
        const batch = this._batch();
        if (!batch?.ready || this._batchSaving || group.signal?.aborted || !group.isCurrent()
            || group.taskKey !== batch.task.key || group.papers.length !== batch.papers.length) return 'blocked';
        const targets = new Map(group.papers.map(p => [p.key, p]));
        const entries = batch.papers.map(paper => {
            const target = targets.get(paper.key);
            const score = target?.scores?.[0];
            if (!target || target.revision !== paper.revision || target.scores?.length !== 1
                || typeof score !== 'number' || !Number.isFinite(score)
                || score < 0 || score > batch.task.max
                || Math.abs(score * 100 - Math.round(score * 100)) > 1e-7
                || (score !== batch.task.max && Math.abs(score / batch.task.step - Math.round(score / batch.task.step)) > 1e-7)) {
                return null;
            }
            return { ...paper, score };
        });
        if (entries.some(v => !v)) return 'blocked';

        const previousScores = entries.map(e => e.item.stu_score);
        let outcome = 'blocked';
        let dispatched = false;
        try {
            for (const entry of entries) {
                entry.item.stu_score = entry.score;
            }
            batch.vm.$forceUpdate?.();
            await new Promise(resolve => typeof batch.vm.$nextTick === 'function' ? batch.vm.$nextTick(resolve) : setTimeout(resolve, 0));

            const afterFill = this._batch();
            if (!afterFill?.ready || afterFill.button !== batch.button || afterFill.task.key !== group.taskKey
                || afterFill.papers.length !== entries.length || group.signal?.aborted || !group.isCurrent()
                || afterFill.papers.some((paper, i) => {
                    const inputVal = paper.input.value;
                    return paper.revision !== entries[i].revision || paper.item !== entries[i].item
                        || Math.abs(Number(paper.item.stu_score) - entries[i].score) > 1e-7
                        || !paper.input.isConnected || inputVal === '' || !Number.isFinite(Number(inputVal))
                        || Math.abs(Number(inputVal) - entries[i].score) > 1e-7;
                })) {
                return 'blocked';
            }

            outcome = await new Promise(resolve => {
                let settled = false;
                const finish = status => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(dispatchTimer);
                    clearTimeout(responseTimer);
                    resolve(status);
                };
                const dispatchTimer = setTimeout(() => {
                    if (!this._batchSaving?.dispatched) finish('blocked');
                }, 1500);
                const responseTimer = setTimeout(() => {
                    finish(this._batchSaving?.dispatched ? 'unknown' : 'blocked');
                }, 20000);
                this._batchSaving = {
                    route: batch.task.route,
                    taskKey: batch.task.key,
                    entries,
                    signal: group.signal,
                    isCurrent: group.isCurrent,
                    onDispatch() { dispatched = true; group.onDispatch?.(); },
                    dispatched: false,
                    finish
                };
                batch.button.click();
            });
            return outcome;
        } finally {
            this._batchSaving = null;
            if (outcome === 'blocked' && !dispatched) {
                entries.forEach((entry, i) => { entry.item.stu_score = previousScores[i]; });
                batch.vm.$forceUpdate?.();
            }
        }
    }
};
if (XiangshangxueAdapter.shouldInitialize()) {
    XiangshangxueAdapter._observe();
    if (XiangshangxueAdapter.isMultiPaperMode()) {
        document.addEventListener('DOMContentLoaded', () => XiangshangxueAdapter._observe(), { once: true });
    }
    window.__AI_MARKER_ADAPTER__ = XiangshangxueAdapter;
}
