// EleBuddy 智能阅卷平台（ai2k12.com，嵌入在 q.ai2k12.com 中的 qm.ai2k12.com/#/exam/grading-papers/proofreading2）。
// 使用 Vue 2 + Element UI，支持一题多问单份全屏批改（.single-proofreading）与单问多份网格批改（.correction-wrapper）。
const Ai2k12Adapter = {
    id: 'ai2k12',
    name: 'EleBuddy 智能阅卷',
    iconUrl: '',
    urlPatterns: ['*://qm.ai2k12.com/*'],
    allowEmbeddedFrame: true,
    useDetectedScoreStep: true,
    scoreDetectionLabel: '读取当前题分值',

    _singleImageSelector: '.single-proofreading .mc-image-item img.mc-img',

    shouldInitialize() {
        const { protocol, hostname } = window.location;
        return /^https?:$/.test(protocol) && hostname === 'qm.ai2k12.com';
    },

    _page() {
        return typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
    },

    _hashRoute() {
        const raw = (window.location.hash || '').replace(/^#/, '');
        if (!raw) return null;
        const qIndex = raw.indexOf('?');
        const routePath = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
        if (!/^\/exam\/grading-papers\/proofreading2(?:\/|$)/.test(routePath)) return null;
        const params = new URLSearchParams(qIndex >= 0 ? raw.slice(qIndex + 1) : '');
        return { routePath, params };
    },

    isMarkingPage() {
        return this.shouldInitialize() && !!this._hashRoute();
    },

    _questionSelectText() {
        const input = document.querySelector('.proofreading2 .header-left .el-select input.el-input__inner');
        return (input?.value || '').replace(/\s+/g, ' ').trim();
    },

    _mode() {
        if (!this.isMarkingPage()) return null;
        const singleRoot = document.querySelector('.single-proofreading');
        if (singleRoot && MarkingPaper.visible(singleRoot)) {
            const panel = singleRoot.querySelector('.right-panel');
            if (panel && MarkingPaper.visible(panel)) return 'single';
        }
        const batchRoot = document.querySelector('.correction-wrapper .check-item-wrapper');
        if (batchRoot && MarkingPaper.visible(batchRoot) && batchRoot.querySelector('.check-item')) {
            return 'batch';
        }
        return null;
    },

    isMultiPaperMode() {
        return this.isMarkingPage() && this._mode() === 'batch';
    },

    _step() {
        const inputs = [...document.querySelectorAll('.step-select input.el-input__inner')];
        for (const input of inputs) {
            if (!MarkingPaper.visible(input)) continue;
            const raw = (input.value || '').trim();
            const match = /(?:步长\s*)?(\d+(?:\.\d+)?)/.exec(raw);
            if (match) {
                const step = Number(match[1]);
                if (Number.isFinite(step) && step > 0) return step;
            }
        }
        return 1;
    },

    _allowedScores(max, step) {
        if (!(max > 0) || !Number.isFinite(max) || !(step > 0) || !Number.isFinite(step)) return [];
        const scores = [];
        for (let i = 0; i <= 1000; i++) {
            const value = Math.round(i * step * 10000) / 10000;
            if (value > max + 1e-9) break;
            scores.push(Math.min(value, max));
        }
        if (!scores.length || Math.abs(scores[scores.length - 1] - max) > 1e-6) {
            scores.push(max);
        }
        return scores;
    },

    _fitsStep(score, max, step) {
        if (!Number.isFinite(score) || score < -1e-9 || score > max + 1e-9) return false;
        if (Math.abs(score - max) < 1e-6 || Math.abs(score) < 1e-6) return true;
        if (!(step > 0) || !Number.isFinite(step)) return true;
        return Math.abs(score / step - Math.round(score / step)) < 1e-6;
    },

    _task() {
        const route = this._hashRoute();
        if (!route) return null;
        const examId = (route.params.get('id') || '').trim();
        if (!/^\d+$/.test(examId)) return null;
        const mode = this._mode();
        if (!mode) return null;
        const courseQuestionId = (route.params.get('courseQuestionId') || '').trim();
        const questionIndex = (route.params.get('questionIndex') || '').trim();
        const selectedLabel = this._questionSelectText();
        const questionLabel = selectedLabel || (questionIndex && questionIndex !== '0' ? questionIndex : '') || courseQuestionId;
        if (!questionLabel) return null;
        const readonly = route.params.get('readonly') === '1';
        return {
            examId,
            courseQuestionId,
            questionLabel,
            mode,
            readonly,
            key: 'ai2k12_' + JSON.stringify([examId, questionLabel, mode]),
        };
    },

    getTaskIdentifier() {
        return this._task()?.key || '';
    },

    getGradingTaskIdentifier() {
        return this.getTaskIdentifier();
    },

    _dialogOpen() {
        const selectors = '.el-dialog__wrapper, .el-message-box__wrapper, .el-drawer__wrapper';
        for (const wrap of document.querySelectorAll(selectors)) {
            if (!MarkingPaper.visible(wrap)) continue;
            const inner = wrap.querySelector('.el-dialog, .el-message-box, .el-drawer');
            if (!inner || MarkingPaper.visible(inner)) return true;
        }
        return false;
    },

    _progress() {
        const wrap = document.querySelector('.proofreading2 .check-count');
        if (!wrap) return null;
        const checkedMatch = /(\d+)/.exec(wrap.querySelector('.checked')?.textContent || '');
        const pendingMatch = /(\d+)/.exec(wrap.querySelector('.pending')?.textContent || '');
        if (!checkedMatch && !pendingMatch) return null;
        return {
            marked: checkedMatch ? Number(checkedMatch[1]) : null,
            pending: pendingMatch ? Number(pendingMatch[1]) : null,
        };
    },

    _pageIndicatorText() {
        const ctrl = document.querySelector('.proofreading2 .header-right .page-control');
        if (!ctrl) return '';
        const match = /(\d+)\s*\/\s*(\d+)/.exec(ctrl.textContent || '');
        return match ? `${match[1]}/${match[2]}` : '';
    },

    _autoNextSwitch() {
        const ctrl = document.querySelector('.proofreading2 .header-right .page-control');
        if (!ctrl) return null;
        const sw = ctrl.querySelector('.el-switch');
        if (!sw || !MarkingPaper.visible(sw)) return null;
        const core = sw.querySelector('.el-switch__core') || sw;
        const checked = sw.classList.contains('is-checked') || sw.getAttribute('aria-checked') === 'true';
        return { element: sw, core, checked };
    },

    _completionVisible() {
        const nodes = document.querySelectorAll('.el-message-box__message, .el-dialog__body, .el-message__content, .el-empty__description');
        for (const node of nodes) {
            if (!MarkingPaper.visible(node)) continue;
            if (/暂无待阅|阅卷已完成|没有更多|全部完成|已全部批改|已阅完/.test(node.textContent || '')) {
                return true;
            }
        }
        return false;
    },

    _parseTotalValue(text) {
        const match = /\(?\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*\)?/.exec((text || '').trim());
        if (!match) return null;
        return { current: Number(match[1]), max: Number(match[2]) };
    },

    _parseMaxFromElement(input, fallbackText) {
        const attrs = [input?.getAttribute('max'), input?.getAttribute('aria-valuemax')];
        for (const raw of attrs) {
            if (raw != null && raw !== '') {
                const n = Number(raw);
                if (Number.isFinite(n) && n > 0) return n;
            }
        }
        const match = /\(\s*(\d+(?:\.\d+)?)\s*分\s*\)/.exec(fallbackText || '');
        if (match) {
            const n = Number(match[1]);
            if (Number.isFinite(n) && n > 0) return n;
        }
        return null;
    },

    _isCheckedBadge(el) {
        if (!el || !MarkingPaper.visible(el)) return false;
        return el.classList.contains('status-checked') || (el.textContent || '').trim() === '已阅';
    },

    _singleBoard() {
        if (this._mode() !== 'single') return null;
        const root = document.querySelector('.single-proofreading');
        const panel = root?.querySelector('.right-panel');
        if (!root || !panel || !MarkingPaper.visible(panel)) return null;

        const step = this._step();
        const totalCard = panel.querySelector('.total-score-card');
        const totalLabel = (totalCard?.querySelector('.total-label')?.textContent || '').replace(/\s+/g, ' ').trim();
        const totalValueEl = totalCard?.querySelector('.total-value') || null;
        const totalInfo = this._parseTotalValue(totalValueEl?.textContent || '');

        const cardStatus = root.querySelector('.answer-card .check-status');
        const footerStatus = totalCard?.querySelector('.total-footer .check-status');
        const isChecked = this._isCheckedBadge(cardStatus) || this._isCheckedBadge(footerStatus);

        const rows = [];
        const subItems = [...panel.querySelectorAll('.sub-questions-list .sub-question-item')].filter(MarkingPaper.visible);
        if (subItems.length) {
            for (const item of subItems) {
                const input = item.querySelector('.el-input-number input.el-input__inner');
                if (!input || !MarkingPaper.visible(input) || input.disabled || input.readOnly) return null;
                const numText = (item.querySelector('.sub-num')?.textContent || '').trim();
                const typeText = (item.querySelector('.sub-type')?.textContent || '').trim();
                const maxScore = this._parseMaxFromElement(input, typeText);
                if (!(maxScore > 0)) return null;
                const tags = [...item.querySelectorAll('.sub-tags .tag-item')].filter(MarkingPaper.visible);
                rows.push({
                    element: input,
                    itemEl: item,
                    label: numText || `第${rows.length + 1}小题`,
                    maxScore,
                    roundStep: step,
                    tags,
                    index: rows.length,
                });
            }
        } else {
            const inputs = [...panel.querySelectorAll('.el-input-number input.el-input__inner')]
                .filter(el => MarkingPaper.visible(el) && !el.disabled && !el.readOnly);
            if (!inputs.length) return null;
            for (const input of inputs) {
                const maxScore = this._parseMaxFromElement(input, '') || (inputs.length === 1 ? totalInfo?.max : null);
                if (!(maxScore > 0)) return null;
                const container = input.closest('.sub-question-item, .score-box, .score-card') || panel;
                const tags = [...container.querySelectorAll('.tag-item, .score-tag')].filter(MarkingPaper.visible);
                rows.push({
                    element: input,
                    itemEl: container,
                    label: totalLabel || this._questionSelectText() || '当前题',
                    maxScore,
                    roundStep: step,
                    tags,
                    index: rows.length,
                });
            }
        }
        if (!rows.length) return null;

        const submitBtn = [...panel.querySelectorAll('button.submit-btn, button.el-button--primary')]
            .find(btn => MarkingPaper.visible(btn) && /确认/.test((btn.textContent || '').trim())) || null;
        if (!submitBtn) return null;

        return {
            root,
            panel,
            rows,
            step,
            totalLabel,
            totalValueEl,
            totalInfo,
            isChecked,
            submitBtn,
        };
    },

    _batch() {
        const task = this._task();
        if (!task || task.mode !== 'batch' || task.readonly || this._dialogOpen()) return null;
        const wrapper = document.querySelector('.correction-wrapper .check-item-wrapper');
        if (!wrapper || !MarkingPaper.visible(wrapper)) return null;

        const submitBtn = [...document.querySelectorAll('.proofreading2 .header-right .page-control button')]
            .find(btn => (btn.textContent || '').replace(/\s+/g, '') === '确认本页') || null;
        if (!submitBtn || submitBtn.disabled) return null;

        const cards = [...wrapper.querySelectorAll('.check-item')].filter(MarkingPaper.visible);
        if (!cards.length) return null;

        const step = this._step();
        const pageText = this._pageIndicatorText();
        const papers = [];
        let maxScore = null;
        let allImagesReady = true;

        for (let idx = 0; idx < cards.length; idx++) {
            const card = cards[idx];
            const statusEl = card.querySelector('.answer-images-area .check-status');
            if (this._isCheckedBadge(statusEl)) continue;

            const input = card.querySelector('.check-item-bottom .el-input-number input.el-input__inner');
            if (!input || !MarkingPaper.visible(input) || input.disabled || input.readOnly) {
                allImagesReady = false;
                continue;
            }
            const cardMax = this._parseMaxFromElement(input, card.textContent || '');
            if (!(cardMax > 0)) {
                allImagesReady = false;
                continue;
            }
            if (maxScore === null) {
                maxScore = cardMax;
            } else if (Math.abs(maxScore - cardMax) > 1e-6) {
                return null;
            }

            const imgs = [...card.querySelectorAll('.image-list .image-item .img-box img')].filter(MarkingPaper.visible);
            if (!imgs.length || imgs.some(img => !img.complete || !(img.naturalWidth > 0) || !(img.naturalHeight > 0))) {
                allImagesReady = false;
                continue;
            }
            const imageUrls = imgs.map(img => img.currentSrc || img.src).filter(Boolean);
            const imageKeys = MarkingPaper.imageKeys(imageUrls);
            if (imageKeys.length !== imgs.length) {
                allImagesReady = false;
                continue;
            }

            const tags = [...card.querySelectorAll('.check-item-bottom .score-tag')].filter(MarkingPaper.visible);
            const key = imageKeys.join('|');
            const revision = JSON.stringify([pageText, idx, imageKeys]);
            papers.push({
                key,
                revision,
                imageUrls,
                imageKeys,
                element: card,
                input,
                tags,
                maxScore: cardMax,
            });
        }

        if (!papers.length || !(maxScore > 0)) return null;
        const allowedScores = this._allowedScores(maxScore, step);
        if (!allowedScores.length) return null;

        const hasManualInput = papers.some(p => p.input.value.trim() !== '');
        const autoNextOn = !!this._autoNextSwitch()?.checked;
        return {
            task,
            question: task.questionLabel,
            maxScore,
            step,
            allowedScores,
            papers,
            submitBtn,
            pageText,
            ready: allImagesReady && !submitBtn.disabled && !hasManualInput && !autoNextOn,
        };
    },

    readMultiPaperSnapshot() {
        const batch = this._batch();
        if (!batch) return null;
        return {
            taskKey: batch.task.key,
            question: batch.question,
            maxScore: batch.maxScore,
            step: batch.step,
            allowedScores: batch.allowedScores,
            papers: batch.papers.map(({ key, revision, imageUrls, element }) => ({ key, revision, imageUrls, element })),
            submissionReady: batch.ready,
            submitTogether: true,
        };
    },

    getMultiPaperWaitingMessage() {
        if (!this.isMarkingPage()) return '请进入 EleBuddy 智能阅卷的阅卷页面后再批改。';
        if (this._task()?.readonly) return '当前为只读查看模式，无法打分。';
        if (this._dialogOpen()) return '请先关闭平台弹窗后再批改。';
        const wrapper = document.querySelector('.correction-wrapper .check-item-wrapper');
        if (wrapper && MarkingPaper.visible(wrapper)) {
            const cards = [...wrapper.querySelectorAll('.check-item')].filter(MarkingPaper.visible);
            if (cards.length && cards.every(c => this._isCheckedBadge(c.querySelector('.answer-images-area .check-status')))) {
                return '本页答卷均已评阅，请翻到未阅页或切换题目。';
            }
        }
        return '请等待本页答卷图片加载完成，并确保未阅卡片分数框为空。';
    },

    prepareMultiPaper() {
        this._completed = false;
        const sw = this._autoNextSwitch();
        if (sw?.checked) {
            sw.core.click();
        }
        const batch = this._batch();
        if (!batch) return this.getMultiPaperWaitingMessage();
        if (this._autoNextSwitch()?.checked) return '请先关闭顶部「自动下一个」开关后再批改。';
        return batch.ready ? '' : this.getMultiPaperWaitingMessage();
    },

    _paperSnapshot() {
        const task = this._task();
        if (!task || task.mode !== 'single' || this._dialogOpen()) {
            return { ready: false, keys: [], urls: [], identity: null };
        }
        const snap = MarkingPaper.snapshot(this._singleImageSelector);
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
            if (this._task() && (this._singleBoard() || this._batch())) {
                return true;
            }
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return false;
    },

    getScoreInputs() {
        if (!this.isMarkingPage() || !this._task()) return [];
        if (this.isMultiPaperMode()) {
            const batch = this._batch();
            if (!batch) return [];
            return [{
                label: batch.question,
                maxScore: batch.maxScore,
                roundStep: batch.step,
                index: 0,
            }];
        }
        const board = this._singleBoard();
        if (!board) return [];
        return board.rows.map(({ element, label, maxScore, roundStep, index }) => ({
            element,
            label,
            maxScore,
            roundStep,
            index,
        }));
    },

    getQuestionContext() {
        const units = this.getScoreInputs();
        return nativeQuestionContext(units, units.length ? this.getTaskIdentifier() : undefined);
    },

    isRegradeMode() {
        if (this._mode() !== 'single') return false;
        return !!this._singleBoard()?.isChecked;
    },

    getGradingStartError() {
        if (!this.isMarkingPage()) return '请进入 EleBuddy 智能阅卷的阅卷页面后再批改。';
        const task = this._task();
        if (!task) return '未能识别当前阅卷任务，请刷新页面后重试。';
        if (task.readonly) return '当前为只读查看模式，无法打分。';
        if (this._dialogOpen()) return '请先关闭平台弹窗后再批改。';
        if (task.mode === 'batch') return '';
        const board = this._singleBoard();
        if (!board) return '未找到右侧评分区域，请确认页面已加载完成。';
        if (board.isChecked) return '当前答卷已阅，请切换到未阅答卷后再使用自动批改。';
        if (!this._paperSnapshot().ready) return '请等待当前答卷图片加载完成。';
        return '';
    },

    async prepareGrading(options = {}) {
        this._completed = false;
        this._filled = null;
        const startError = this.getGradingStartError();
        if (startError) {
            this.lastFillError = startError;
            return false;
        }
        if (this.isMultiPaperMode()) {
            const err = this.prepareMultiPaper();
            this.lastFillError = err || '';
            return !err;
        }

        const board = this._singleBoard();
        const snapshot = this._paperSnapshot();
        if (!board || !snapshot.ready) {
            this.lastFillError = '当前答卷或评分面板尚未就绪，请稍候重试。';
            return false;
        }

        const sw = this._autoNextSwitch();
        if (sw?.checked) {
            sw.core.click();
            await new Promise(resolve => setTimeout(resolve, 120));
            if (this._autoNextSwitch()?.checked) {
                this.lastFillError = '请先关闭顶部「自动下一个」开关后再批改。';
                return false;
            }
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
        const current = () => {
            if (this.isMultiPaperMode()) {
                const batch = this._batch();
                const owner = batch?.papers.find(p => p.imageUrls.includes(url));
                return owner ? `${batch.task.key}:${owner.revision}` : null;
            }
            const snap = this._paperSnapshot();
            if (!snap.ready || this._gatheredPaperSnapshot?.identity !== snap.identity || !snap.urls.includes(url)) {
                return null;
            }
            return snap.identity;
        };
        const before = current();
        if (!before) {
            throw new Error('当前答卷已变化，请重新批改');
        }
        const base64 = await fetchImageAsBase64(url, signal);
        const after = current();
        if (signal?.aborted || !after || after !== before) {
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
        input.dispatchEvent(new page.Event('blur', { bubbles: false }));
    },

    _applyRowScore(input, tags, score) {
        const matchTag = (tags || []).find(tag => {
            const txt = (tag.textContent || '').trim();
            return txt !== '' && Math.abs(Number(txt) - score) < 1e-6;
        });
        if (matchTag) {
            matchTag.click();
            const raw = input.value.trim();
            if (raw !== '' && Math.abs(Number(raw) - score) < 1e-6) return;
        }
        input.focus();
        this._setInputValue(input, score);
    },

    async fillScores(scores) {
        this._filled = null;
        this.lastFillError = '请核对当前答卷和分数后再批改。';

        const snapshot = this._paperSnapshot();
        const board = this._singleBoard();
        if (!snapshot.ready || !board || board.isChecked || this._submitting
            || this._autoNextSwitch()?.checked
            || this._gatheredPaperSnapshot?.identity !== snapshot.identity
            || !Array.isArray(scores) || scores.length !== board.rows.length) {
            if (this._autoNextSwitch()?.checked) {
                this.lastFillError = '请先关闭顶部「自动下一个」开关后再批改。';
            }
            return false;
        }

        for (let i = 0; i < board.rows.length; i++) {
            const score = scores[i];
            if (!this._fitsStep(score, board.rows[i].maxScore, board.step)) {
                this.lastFillError = `第 ${i + 1} 项分数（${score}）不在允许范围内（0 ~ ${board.rows[i].maxScore}，步长 ${board.step}）。`;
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
            this._applyRowScore(board.rows[i].element, board.rows[i].tags, scores[i]);
        }

        await new Promise(resolve => setTimeout(resolve, 100));

        const afterSnapshot = this._paperSnapshot();
        const afterBoard = this._singleBoard();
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

        if (afterBoard.totalValueEl) {
            const parsed = this._parseTotalValue(afterBoard.totalValueEl.textContent || '');
            if (parsed && Math.abs(parsed.current - expectedTotal) >= 1e-6) {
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
        const board = this._singleBoard();
        if (!snapshot.ready || snapshot.identity !== filled.identity || !board
            || board.isChecked || board.submitBtn.disabled || board.rows.length !== filled.scores.length) {
            return false;
        }
        const valuesMatch = board.rows.every((row, i) => {
            const raw = row.element.value.trim();
            return raw !== '' && Math.abs(Number(raw) - filled.scores[i]) < 1e-6;
        });
        if (!valuesMatch) return false;
        if (board.totalValueEl) {
            const parsed = this._parseTotalValue(board.totalValueEl.textContent || '');
            if (parsed && Math.abs(parsed.current - filled.total) >= 1e-6) return false;
        }

        this._submitting = true;
        this._pendingSubmit = {
            identity: filled.identity,
            taskId: filled.taskId,
            pageText: this._pageIndicatorText(),
            marked: this._progress()?.marked ?? null,
        };
        this.lastSubmitError = '';
        board.submitBtn.click();
        return true;
    },

    async submitMultiPaperGroup(group) {
        const batch = this._batch();
        if (!batch || !batch.ready || this._submitting || group.signal?.aborted || !group.isCurrent()
            || group.taskKey !== batch.task.key || !Array.isArray(group.papers) || group.papers.length !== batch.papers.length) {
            return 'blocked';
        }

        const byKey = new Map(batch.papers.map(p => [p.key, p]));
        const plan = [];
        for (const target of group.papers) {
            const paper = byKey.get(target.key);
            const score = target.scores?.[0] ?? target.score;
            if (!paper || paper.revision !== target.revision || !Number.isFinite(score)
                || !batch.allowedScores.some(v => Math.abs(v - score) < 1e-6)) {
                return 'blocked';
            }
            plan.push({ paper, score });
        }

        this._completed = false;
        this._submitting = true;
        let dispatched = false;
        const oldPageText = batch.pageText;
        const oldKeys = batch.papers.map(p => p.key).join('||');
        try {
            for (const { paper, score } of plan) {
                this._applyRowScore(paper.input, paper.tags, score);
            }
            await new Promise(resolve => setTimeout(resolve, 100));

            if (group.signal?.aborted || !group.isCurrent()) return 'blocked';
            const allVerified = plan.every(({ paper, score }) => {
                const raw = paper.input.value.trim();
                return raw !== '' && Math.abs(Number(raw) - score) < 1e-6;
            });
            if (!allVerified || batch.submitBtn.disabled) return 'blocked';

            dispatched = true;
            batch.submitBtn.click();

            for (let i = 0; i < 150; i++) {
                if (group.signal?.aborted) return 'unknown';
                if (this._completionVisible() || this._progress()?.pending === 0) {
                    this._completed = true;
                    return 'saved';
                }
                const nextPageText = this._pageIndicatorText();
                const nextBatch = this._batch();
                if (nextBatch) {
                    const nextKeys = nextBatch.papers.map(p => p.key).join('||');
                    if (nextKeys !== oldKeys || (oldPageText && nextPageText && nextPageText !== oldPageText)) {
                        return 'saved';
                    }
                } else {
                    const allChecked = plan.every(({ paper }) =>
                        !paper.element.isConnected || this._isCheckedBadge(paper.element.querySelector('.answer-images-area .check-status')));
                    if (allChecked) return 'saved';
                }
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            return 'unknown';
        } finally {
            this._submitting = false;
        }
    },

    isGradingTaskComplete() {
        return this._completed === true || this._completionVisible();
    },

    async waitForNextPaper(oldImageUrl, context = {}) {
        const pending = this._pendingSubmit;
        const expectedTaskId = context.taskId || pending?.taskId || this.getTaskIdentifier();
        const oldIdentity = context.paperId || pending?.identity || null;

        try {
            for (let i = 0; i < 150; i++) {
                if (context.signal?.aborted) return false;
                if (expectedTaskId && this.getTaskIdentifier() !== expectedTaskId) return false;
                if (this._completionVisible() || this._progress()?.pending === 0) {
                    this._completed = true;
                    return false;
                }

                const snap = this._paperSnapshot();
                const board = this._singleBoard();
                if (snap.ready && board && !board.isChecked && oldIdentity && snap.identity !== oldIdentity) {
                    await new Promise(resolve => setTimeout(resolve, 150));
                    if (context.signal?.aborted) return false;
                    const settled = this._paperSnapshot();
                    const settledBoard = this._singleBoard();
                    if (settled.ready && settledBoard && !settledBoard.isChecked && settled.identity !== oldIdentity) {
                        this._written = null;
                        return true;
                    }
                }
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            return false;
        } finally {
            this._submitting = false;
            this._pendingSubmit = null;
        }
    },
};

if (Ai2k12Adapter.shouldInitialize() && !window.__AI_MARKER_ADAPTER__) {
    window.__AI_MARKER_ADAPTER__ = Ai2k12Adapter;
}
