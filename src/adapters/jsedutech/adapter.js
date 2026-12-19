// 浩恒教育云阅卷平台（智慧教育云平台 / 红河州智慧教育平台，www.jsedutech.com / www.hheduc.com /oms/readPaper）。
// 使用 React + UmiJS + Ant Design，答卷为单图 OSS 切图，打分通过「键盘」标签页输入框与原站提交按钮完成。
const JsedutechAdapter = {
    id: 'jsedutech',
    name: '浩恒教育云阅卷',
    iconUrl: '',
    urlPatterns: ['*://www.jsedutech.com/*', '*://www.hheduc.com/*'],

    _imageSelector: '#drawWrapper img[alt="bg"], [class*="imageBox___"] img[alt="bg"]',

    shouldInitialize() {
        const { protocol, hostname } = window.location;
        return /^https?:$/.test(protocol) && (hostname === 'www.jsedutech.com' || hostname === 'www.hheduc.com');
    },

    _page() {
        return typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
    },

    isMarkingPage() {
        return this.shouldInitialize() && window.location.pathname === '/oms/readPaper';
    },

    _task() {
        if (!this.isMarkingPage()) return null;
        const params = new URLSearchParams(window.location.search);
        const examId = params.get('examId') || '';
        const courseId = params.get('courseId') || '';
        const paperDetailId = params.get('paperDetailId') || '';
        const arbitrationFlag = params.get('arbitrationFlag') || 'N';
        if (!/^\d+$/.test(examId) || !/^\d+$/.test(courseId) || !/^\d+$/.test(paperDetailId)) return null;
        return {
            examId,
            courseId,
            paperDetailId,
            arbitrationFlag,
            structureName: (params.get('structureName') || '').trim(),
            key: 'jsedutech_' + JSON.stringify([examId, courseId, paperDetailId, arbitrationFlag]),
        };
    },

    getTaskIdentifier() {
        return this._task()?.key || '';
    },

    getGradingTaskIdentifier() {
        return this.getTaskIdentifier();
    },

    _headerInfo() {
        const items = document.querySelectorAll('[class*="header___"] [class*="item___"]');
        for (const item of items) {
            const text = (item.textContent || '').replace(/\s+/g, ' ').trim();
            const match = /题块\s*[：:]\s*(.+?)\s*\/\s*分值\s*(\d+(?:\.\d+)?)\s*分/.exec(text);
            if (!match) continue;
            const label = match[1].trim();
            const maxScore = Number(match[2]);
            if (label && Number.isFinite(maxScore) && maxScore > 0) {
                return { label, maxScore };
            }
        }
        return null;
    },

    _progress() {
        const lines = document.querySelectorAll('[class*="processShowInner___"] [class*="line___"]');
        for (const line of lines) {
            const text = (line.textContent || '').trim();
            const match = /^(\d+)\s*\/\s*(\d+)$/.exec(text);
            if (match) {
                return { marked: Number(match[1]), total: Number(match[2]) };
            }
        }
        return null;
    },

    _dialogOpen() {
        return [...document.querySelectorAll('.ant-modal-wrap, .ant-modal, .ant-drawer-open')]
            .some(el => MarkingPaper.visible(el));
    },

    _completionVisible() {
        const nodes = document.querySelectorAll('.ant-modal-body, .ant-modal-confirm-content, .ant-message-notice, .ant-result-title, .ant-empty-description');
        for (const node of nodes) {
            if (!MarkingPaper.visible(node)) continue;
            if (/暂无待阅|阅卷已完成|没有更多|全部完成|当前题块已完成|已全部批改/.test(node.textContent || '')) {
                return true;
            }
        }
        return false;
    },

    _tab(label) {
        const tabs = document.querySelectorAll('#no-drag .ant-tabs [role="tab"], [class*="comp___"] .ant-tabs [role="tab"], .ant-tabs [role="tab"]');
        for (const tab of tabs) {
            if (!MarkingPaper.visible(tab)) continue;
            const text = (tab.textContent || '').replace(/\s+/g, '').trim();
            if (text === label) return tab;
        }
        return null;
    },

    _keyboardPanel() {
        const tab = this._tab('键盘');
        if (!tab || tab.getAttribute('aria-selected') !== 'true') return null;
        const panelId = tab.getAttribute('aria-controls');
        let panel = panelId ? document.getElementById(panelId) : null;
        if (!panel) {
            panel = [...document.querySelectorAll('.ant-tabs-tabpane-active')]
                .find(el => MarkingPaper.visible(el) && el.querySelector('input.ant-input[placeholder="输入分数"]')) || null;
        }
        if (!panel || !MarkingPaper.visible(panel)) return null;

        const header = this._headerInfo();
        const rowEls = [...panel.querySelectorAll('[class*="tr___"]')];
        const rows = [];
        for (const rowEl of rowEls) {
            const input = rowEl.querySelector('input.ant-input[placeholder="输入分数"]');
            if (!input || !MarkingPaper.visible(input) || input.disabled || input.readOnly) continue;
            const labelEl = rowEl.querySelector('[class*="tdNo___"]');
            const fullEl = rowEl.querySelector('[class*="tdFull___"]');
            const label = (labelEl?.textContent || '').trim() || header?.label || this._task()?.structureName || '当前题';
            const fullText = (fullEl?.textContent || '').trim();
            const parsedMax = fullText !== '' ? Number(fullText) : Number(input.getAttribute('max'));
            if (!Number.isFinite(parsedMax) || parsedMax <= 0) return null;
            rows.push({
                element: input,
                label,
                maxScore: parsedMax,
                index: rows.length,
            });
        }
        if (!rows.length) return null;

        const totalEl = panel.querySelector('[class*="tdTotalValue___"]');
        const labels = [...panel.querySelectorAll('label.ant-checkbox-wrapper')];
        const autoLabel = labels.find(el => (el.textContent || '').includes('自动提交')) || null;
        const autoSubmit = autoLabel?.querySelector('input[type="checkbox"]') || null;
        const submitBtn = [...panel.querySelectorAll('button[type="submit"]')]
            .find(btn => MarkingPaper.visible(btn) && (btn.textContent || '').replace(/\s+/g, '') === '提交') || null;
        if (!submitBtn) return null;

        return { tab, panel, rows, totalEl, autoLabel, autoSubmit, submitBtn };
    },

    _readTotalScore(totalEl) {
        if (!totalEl) return null;
        const text = (totalEl.textContent || '').trim();
        const match = /^(\d+(?:\.\d+)?)\s*分?$/.exec(text);
        return match ? Number(match[1]) : null;
    },

    _paperSnapshot() {
        const task = this._task();
        if (!task || this._dialogOpen()) {
            return { ready: false, keys: [], urls: [], identity: null };
        }
        const snap = MarkingPaper.snapshot(this._imageSelector);
        if (!snap.ready) {
            return { ready: false, keys: [], urls: [], identity: null };
        }
        return {
            ready: true,
            keys: snap.keys,
            urls: snap.urls,
            taskId: task.key,
            identity: JSON.stringify([task.key, [...new Set(snap.keys)].sort()]),
        };
    },

    getPaperIdentity() {
        return this._paperSnapshot().identity || null;
    },

    getSelectedPaperIdentity() {
        return this.getPaperIdentity();
    },

    getPaperWaitKeys(urls) {
        return MarkingPaper.imageKeys(urls);
    },

    async detectMarkingPage() {
        if (!this.isMarkingPage()) return false;
        for (let i = 0; i < 30 && this.isMarkingPage(); i++) {
            if (this._task() && this._tab('键盘') && (this._keyboardPanel() || this._headerInfo())) {
                return true;
            }
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return false;
    },

    getScoreInputs() {
        if (!this.isMarkingPage() || !this._task()) return [];
        const board = this._keyboardPanel();
        if (board) {
            return board.rows.map(({ element, label, maxScore, index }) => ({
                element,
                label,
                maxScore,
                index,
            }));
        }
        if (this._tab('键盘')) {
            const header = this._headerInfo();
            if (header) {
                return [{ label: header.label, maxScore: header.maxScore, index: 0 }];
            }
        }
        return [];
    },

    getQuestionContext() {
        const units = this.getScoreInputs();
        return nativeQuestionContext(units, units.length ? this.getTaskIdentifier() : undefined);
    },

    isRegradeMode() {
        return false;
    },

    getGradingStartError() {
        if (!this.isMarkingPage()) return '请进入浩恒教育云阅卷的阅卷页面后再批改。';
        if (!this._task()) return '未能识别当前阅卷题块，请刷新页面后重试。';
        if (this._dialogOpen()) return '请先关闭平台上的弹窗或抽屉后再批改。';
        if (!this._tab('键盘')) return '未找到右侧「键盘」打分标签页，请确认页面已加载完成。';
        if (!this._paperSnapshot().ready) return '请等待当前答卷图片加载完成。';
        return '';
    },

    async prepareGrading(options = {}) {
        this._completed = false;
        this._filled = null;
        const signal = options?.signal;
        const startError = this.getGradingStartError();
        if (startError) {
            this.lastFillError = startError;
            return false;
        }

        let board = this._keyboardPanel();
        if (!board) {
            const tab = this._tab('键盘');
            if (!tab) {
                this.lastFillError = '未找到「键盘」打分标签页。';
                return false;
            }
            tab.click();
            for (let i = 0; i < 15 && !signal?.aborted; i++) {
                await new Promise(resolve => setTimeout(resolve, 100));
                board = this._keyboardPanel();
                if (board) break;
            }
        }
        if (!board) {
            this.lastFillError = '切换到「键盘」打分标签页失败，请手动切换后重试。';
            return false;
        }

        if (board.autoSubmit?.checked) {
            board.autoSubmit.click();
            await new Promise(resolve => setTimeout(resolve, 100));
            board = this._keyboardPanel();
            if (!board || board.autoSubmit?.checked) {
                this.lastFillError = '请先取消勾选「键盘」页的「自动提交」后再批改。';
                return false;
            }
        }

        const snapshot = this._paperSnapshot();
        if (!snapshot.ready) {
            this.lastFillError = '当前答卷图片尚未就绪，请稍候重试。';
            return false;
        }

        const written = this._written;
        const hasManualScore = board.rows.some((row, idx) => {
            const val = row.element.value.trim();
            if (val === '') return false;
            return !(written?.identity === snapshot.identity && written.scores?.[idx] === Number(val));
        });
        if (hasManualScore) {
            this.lastFillError = '分数框已有分数，请先核对或清空。';
            return false;
        }

        this.lastFillError = '';
        return true;
    },

    async gatherAnswerImages() {
        if (!this.isMarkingPage() || this._dialogOpen()) return [];
        return MarkingPaper.gather(this);
    },

    async fetchImageAsBase64(url, signal) {
        const before = this._paperSnapshot();
        if (!before.ready || this._gatheredPaperSnapshot?.identity !== before.identity || !before.urls.includes(url)) {
            throw new Error('当前答卷已变化，请重新批改');
        }
        const base64 = await fetchImageAsBase64(url, signal);
        const after = this._paperSnapshot();
        if (signal?.aborted || !after.ready || after.identity !== before.identity) {
            throw new Error('当前答卷已变化，请重新批改');
        }
        return base64;
    },

    _setInputValue(input, value) {
        const page = this._page();
        const setter = Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, 'value')?.set;
        if (setter) {
            setter.call(input, String(value));
        } else {
            input.value = String(value);
        }
        input.dispatchEvent(new page.Event('input', { bubbles: true }));
        input.dispatchEvent(new page.Event('change', { bubbles: true }));
    },

    async fillScores(scores) {
        this._filled = null;
        this.lastFillError = '请核对当前答卷和分数后再批改。';

        const snapshot = this._paperSnapshot();
        const board = this._keyboardPanel();
        if (!snapshot.ready || !board || this._submitting
            || this._gatheredPaperSnapshot?.identity !== snapshot.identity
            || board.autoSubmit?.checked
            || !Array.isArray(scores) || scores.length !== board.rows.length) {
            return false;
        }

        for (let i = 0; i < board.rows.length; i++) {
            const score = scores[i];
            if (!Number.isFinite(score) || score < 0 || score > board.rows[i].maxScore) {
                this.lastFillError = `第 ${i + 1} 项分数超出允许范围（0 ~ ${board.rows[i].maxScore}）。`;
                return false;
            }
        }

        const written = this._written;
        const hasForeignValue = board.rows.some((row, idx) => {
            const val = row.element.value.trim();
            if (val === '') return false;
            return !(written?.identity === snapshot.identity && written.scores?.[idx] === Number(val));
        });
        if (hasForeignValue) {
            this.lastFillError = '分数框已有分数，请先核对或清空。';
            return false;
        }

        const expectedTotal = Math.round(scores.reduce((sum, s) => sum + s, 0) * 10000) / 10000;
        for (let i = 0; i < board.rows.length; i++) {
            board.rows[i].element.focus();
            this._setInputValue(board.rows[i].element, String(scores[i]));
        }

        await new Promise(resolve => setTimeout(resolve, 80));

        const afterSnapshot = this._paperSnapshot();
        const afterBoard = this._keyboardPanel();
        if (!afterSnapshot.ready || afterSnapshot.identity !== snapshot.identity
            || !afterBoard || afterBoard.rows.length !== scores.length) {
            return false;
        }

        const allMatched = afterBoard.rows.every((row, i) => {
            const raw = row.element.value.trim();
            return raw !== '' && Math.abs(Number(raw) - scores[i]) < 1e-6;
        });
        if (!allMatched) {
            this.lastFillError = '分数写入后回读不一致，请手动核对。';
            return false;
        }

        if (afterBoard.totalEl) {
            const shownTotal = this._readTotalScore(afterBoard.totalEl);
            if (shownTotal === null || Math.abs(shownTotal - expectedTotal) >= 1e-6) {
                this.lastFillError = '平台合计分数与写入分数不一致，请手动核对。';
                return false;
            }
        }

        this._filled = {
            identity: snapshot.identity,
            taskId: snapshot.taskId,
            keys: snapshot.keys.slice(),
            scores: scores.slice(),
            total: expectedTotal,
        };
        this._written = { identity: snapshot.identity, scores: scores.slice() };
        this.lastFillError = '';
        return true;
    },

    submitGrade(guard = {}) {
        const filled = this._filled;
        this._filled = null;
        this.lastSubmitError = '请核对当前答卷和得分后再提交。';

        if (!filled || this._submitting || guard.signal?.aborted || guard.isCurrent?.() === false || this._dialogOpen()) {
            return false;
        }
        const snapshot = this._paperSnapshot();
        const board = this._keyboardPanel();
        if (!snapshot.ready || snapshot.identity !== filled.identity || !board
            || board.autoSubmit?.checked || board.rows.length !== filled.scores.length) {
            return false;
        }
        const valuesMatch = board.rows.every((row, i) => {
            const raw = row.element.value.trim();
            return raw !== '' && Math.abs(Number(raw) - filled.scores[i]) < 1e-6;
        });
        if (!valuesMatch) return false;
        if (board.totalEl) {
            const shownTotal = this._readTotalScore(board.totalEl);
            if (shownTotal === null || Math.abs(shownTotal - filled.total) >= 1e-6) return false;
        }
        if (board.submitBtn.disabled || board.submitBtn.classList.contains('ant-btn-loading')
            || board.submitBtn.getAttribute('aria-disabled') === 'true') {
            return false;
        }

        this._submittedPaperSnapshot = {
            ready: true,
            keys: filled.keys.slice(),
            taskId: filled.taskId,
            identity: filled.identity,
            progress: this._progress(),
        };
        this._submitting = true;
        try {
            board.submitBtn.click();
            this.lastSubmitError = '';
            return true;
        } catch (error) {
            console.warn(`[${this.name}] 提交失败:`, error);
            return false;
        } finally {
            this._submitting = false;
        }
    },

    isGradingTaskComplete() {
        return this._completed === true;
    },

    async waitForNextPaper(oldImageUrl, context = {}) {
        const saved = this._submittedPaperSnapshot || this._gatheredPaperSnapshot;
        let oldKeys = [];
        if (Array.isArray(context.paperWaitKeys) && context.paperWaitKeys.length) {
            oldKeys = context.paperWaitKeys;
        } else if (saved?.keys?.length) {
            oldKeys = saved.keys;
        } else {
            const key = MarkingPaper.imageKey(oldImageUrl);
            if (key) oldKeys = [key];
        }
        if (!oldKeys.length || context.signal?.aborted) return false;

        const task = context.taskId || saved?.taskId || this.getTaskIdentifier();
        return new Promise(resolve => {
            let checks = 0;
            let candidate = null;
            let stable = 0;
            const finish = value => {
                clearInterval(timer);
                context.signal?.removeEventListener?.('abort', abort);
                resolve(value);
            };
            const abort = () => finish(false);
            const timer = setInterval(() => {
                if (context.signal?.aborted || !this.isMarkingPage() || (task && this.getTaskIdentifier() !== task)) {
                    return finish(false);
                }
                if (this._completionVisible()) {
                    this._completed = true;
                    this._written = null;
                    return finish(true);
                }
                const snapshot = this._paperSnapshot();
                const changed = snapshot.ready && !snapshot.keys.some(key => oldKeys.includes(key));
                stable = changed && candidate === snapshot.identity ? stable + 1 : changed ? 1 : 0;
                candidate = changed ? snapshot.identity : null;
                if (stable >= 2) {
                    this._written = null;
                    return finish(true);
                }
                if (++checks >= 125) {
                    console.warn(`[${this.name}] 等待下一份答卷超时`);
                    finish(false);
                }
            }, 200);
            context.signal?.addEventListener?.('abort', abort, { once: true });
            if (context.signal?.aborted) finish(false);
        });
    },
};

if (JsedutechAdapter.shouldInitialize()) {
    window.__AI_MARKER_ADAPTER__ = JsedutechAdapter;
}
