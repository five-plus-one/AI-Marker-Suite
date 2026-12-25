// 晨计阅卷系统（希沃魔方·智慧考阅，mf.seewo.com 内嵌 t.seewo.com -> teacher.chenji100.com/correct）。
// 使用 React + UmiJS + Ant Design，答卷为单图裁切图（img-proc.chenji100.com），
// 打分通过右侧 ScoreTool「点击打分」分值按钮与「提交全部」按钮完成。
const ChenjiAdapter = {
    id: 'chenji',
    name: '晨计阅卷（希沃智慧考阅）',
    iconUrl: '',
    urlPatterns: ['*://teacher.chenji100.com/*'],
    allowEmbeddedFrame: true,
    useDetectedScoreStep: true,
    scoreDetectionLabel: '读取当前题分值',

    _imageSelector: '[data-answer-card] [class*="markStampWrap___"] img, [class*="exam_answer_card___"] [class*="markStampWrap___"] img',

    shouldInitialize() {
        const { protocol, hostname } = window.location;
        return /^https?:$/.test(protocol) && hostname === 'teacher.chenji100.com';
    },

    _page() {
        return typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
    },

    isMarkingPage() {
        return this.shouldInitialize() && /^\/correct(?:\/|$)/.test(window.location.pathname);
    },

    _cards() {
        const seen = new Set();
        const out = [];
        for (const el of document.querySelectorAll('[data-answer-card], [class*="exam_answer_card___"]')) {
            if (seen.has(el) || !MarkingPaper.visible(el)) continue;
            seen.add(el);
            out.push(el);
        }
        return out;
    },

    _batchPerScreenCount() {
        const header = document.querySelector('[class*="header___"]');
        const text = (header?.textContent || '').replace(/\s+/g, ' ').trim();
        const match = /一屏批改\s*(\d+)\s*份/.exec(text);
        return match ? Number(match[1]) : null;
    },

    _questionLabelFromHeader() {
        const titleEl = document.querySelector('[class*="title-tag___"] [class*="title___"]');
        const text = (titleEl?.textContent || '').replace(/\s+/g, ' ').trim();
        const match = /当前批改题目\s*[：:]\s*(.+)$/.exec(text);
        return match ? match[1].trim() : '';
    },

    _cardInfo(card) {
        if (!card || !MarkingPaper.visible(card)) return null;
        const headerEl = card.querySelector('[class*="card_header___"]');
        const headerText = (headerEl?.textContent || '').replace(/\s+/g, ' ').trim();
        const nameEl = headerEl?.querySelector('[class*="question_name___"]');
        const questionName = (nameEl?.textContent || '').trim() || this._questionLabelFromHeader();
        const maxMatch = /满分\s*[：:]\s*(\d+(?:\.\d+)?)\s*分?/.exec(headerText);
        const maxScore = maxMatch ? Number(maxMatch[1]) : null;
        const scoreWrapper = card.querySelector('[class*="score_wrapper___"]') || null;
        const scoreText = (scoreWrapper?.textContent || '').replace(/\s+/g, ' ').trim();
        const scoreMatch = scoreText !== '' ? /(\d+(?:\.\d+)?)/.exec(scoreText) : null;
        const shownScore = scoreMatch ? Number(scoreMatch[1]) : null;
        const cls = typeof card.className === 'string' ? card.className : '';
        const focused = cls.includes('exam_answer_card_focus___');
        return {
            element: card,
            questionName,
            maxScore: Number.isFinite(maxScore) && maxScore > 0 ? maxScore : null,
            scoreWrapper,
            shownScore: shownScore !== null && Number.isFinite(shownScore) ? shownScore : null,
            focused,
        };
    },

    _activeCard() {
        const cards = this._cards();
        if (cards.length !== 1) return null;
        return this._cardInfo(cards[0]);
    },

    _task() {
        if (!this.isMarkingPage()) return null;
        const params = new URLSearchParams(window.location.search);
        const unionExamId = (params.get('union_exam_id') || '').trim();
        const examId = (params.get('exam_id') || '').trim();
        const paperId = (params.get('paper_id') || '').trim();
        if (!/^\d+$/.test(examId || paperId || unionExamId)) return null;
        const questionLabel = this._questionLabelFromHeader() || this._activeCard()?.questionName || '';
        return {
            unionExamId,
            examId,
            paperId,
            questionLabel,
            key: 'chenji_' + JSON.stringify([unionExamId, examId, paperId, questionLabel]),
        };
    },

    getTaskIdentifier() {
        return this._task()?.key || '';
    },

    getGradingTaskIdentifier() {
        const task = this._task();
        return task && task.questionLabel ? task.key : '';
    },

    _progress() {
        const el = document.querySelector('[class*="progress-wrapper___"]');
        const text = (el?.textContent || '').replace(/\s+/g, ' ').trim();
        const match = /(\d+)\s*\/\s*(\d+)/.exec(text);
        if (!match) return null;
        return { marked: Number(match[1]), total: Number(match[2]) };
    },

    _dialogOpen() {
        return [...document.querySelectorAll('.ant-modal-wrap, .ant-modal, .ant-drawer-open')]
            .some(el => MarkingPaper.visible(el));
    },

    _completionVisible() {
        const nodes = document.querySelectorAll('.ant-modal-body, .ant-modal-confirm-content, .ant-message-notice, .ant-result-title, .ant-empty-description');
        for (const node of nodes) {
            if (!MarkingPaper.visible(node)) continue;
            if (/暂无待阅|阅卷已完成|没有更多|全部完成|当前题目已完成|已全部批改|已阅完|暂无可批改/.test(node.textContent || '')) {
                return true;
            }
        }
        return false;
    },

    _scoreTool() {
        return [...document.querySelectorAll('[class*="ScoreTool___"]')]
            .find(el => MarkingPaper.visible(el)) || null;
    },

    _expandBtn(tool) {
        if (!tool) return null;
        const btn = tool.querySelector('button[class*="expandBtn___"]');
        return btn && MarkingPaper.visible(btn) ? btn : null;
    },

    _tab(tool, label) {
        const scope = tool || document;
        const tabs = scope.querySelectorAll('.ant-tabs [role="tab"]');
        for (const tab of tabs) {
            if (!MarkingPaper.visible(tab)) continue;
            const text = (tab.textContent || '').replace(/\s+/g, '').trim();
            if (text === label) return tab;
        }
        return null;
    },

    _step(tool) {
        const scope = tool || document;
        const el = scope.querySelector('[class*="score_step_select___"]');
        const text = (el?.textContent || '').replace(/\s+/g, ' ').trim();
        const match = /(\d+(?:\.\d+)?)/.exec(text);
        if (match) {
            const step = Number(match[1]);
            if (Number.isFinite(step) && step > 0) return step;
        }
        return 1;
    },

    _parseScoreButtonValue(btn) {
        const text = (btn?.textContent || '').replace(/\s+/g, ' ').trim();
        const match = /^(?:满分\s*)?(\d+(?:\.\d+)?)\s*分?$/.exec(text);
        if (!match) return null;
        const value = Number(match[1]);
        return Number.isFinite(value) && value >= 0 ? value : null;
    },

    _isScoreButtonActive(btn) {
        if (!btn) return false;
        const cls = typeof btn.className === 'string' ? btn.className : '';
        return btn.getAttribute('aria-pressed') === 'true'
            || cls.includes('ant-btn-primary')
            || /\bactive\b|\bselected\b/i.test(cls)
            || /active___|selected___/i.test(cls);
    },

    _clickBoard() {
        const tool = this._scoreTool();
        if (!tool) return null;
        const tab = this._tab(tool, '点击打分');
        if (!tab || tab.getAttribute('aria-selected') !== 'true') return null;

        const buttons = [];
        for (const btn of tool.querySelectorAll('[class*="score_group___"] button[class*="score_btn___"]')) {
            if (!MarkingPaper.visible(btn) || btn.disabled) continue;
            const value = this._parseScoreButtonValue(btn);
            if (value === null) continue;
            buttons.push({ element: btn, value });
        }
        if (!buttons.length) return null;

        const handRadio = tool.querySelector('input.ant-radio-input[value="hand"]') || null;
        const autoRadio = tool.querySelector('input.ant-radio-input[value="auto"]') || null;

        let batchSwitch = null;
        for (const sw of tool.querySelectorAll('button.ant-switch, .ant-switch')) {
            if (!MarkingPaper.visible(sw)) continue;
            const rowText = (sw.parentElement?.textContent || '').replace(/\s+/g, '');
            if (rowText.includes('批量给分')) {
                batchSwitch = sw;
                break;
            }
        }
        const batchOn = batchSwitch?.getAttribute('aria-checked') === 'true'
            || batchSwitch?.classList?.contains('ant-switch-checked') === true;

        const submitBtn = [...tool.querySelectorAll('button[class*="submitBtn___"]')]
            .find(btn => MarkingPaper.visible(btn) && /提交/.test((btn.textContent || '').trim())) || null;
        if (!submitBtn) return null;

        return {
            tool,
            tab,
            buttons,
            step: this._step(tool),
            handRadio,
            autoRadio,
            batchSwitch,
            batchOn,
            submitBtn,
        };
    },

    _paperSnapshot() {
        const task = this._task();
        if (!task || this._dialogOpen()) {
            return { ready: false, keys: [], urls: [], identity: null };
        }
        const cards = this._cards();
        if (cards.length !== 1) {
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
            if (this._task() && this._scoreTool() && (this._cards().length > 0 || this._clickBoard())) {
                return true;
            }
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return false;
    },

    getScoreInputs() {
        if (!this.isMarkingPage() || !this._task()) return [];
        const card = this._activeCard();
        const tool = this._scoreTool();
        const step = this._step(tool);
        if (card && card.maxScore) {
            return [{
                label: card.questionName || this._questionLabelFromHeader() || '当前题',
                maxScore: card.maxScore,
                roundStep: step,
                index: 0,
            }];
        }
        const board = this._clickBoard();
        if (board && board.buttons.length) {
            const maxScore = Math.max(...board.buttons.map(b => b.value));
            if (Number.isFinite(maxScore) && maxScore > 0) {
                return [{
                    label: this._questionLabelFromHeader() || '当前题',
                    maxScore,
                    roundStep: board.step,
                    index: 0,
                }];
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
        if (!this.isMarkingPage()) return '请进入希沃智慧考阅（晨计阅卷）的阅卷页面后再批改。';
        if (!this._task()) return '未能识别当前阅卷任务，请刷新页面后重试。';
        if (this._dialogOpen()) return '请先关闭平台上的弹窗或抽屉后再批改。';
        const batchCount = this._batchPerScreenCount();
        const cards = this._cards();
        if ((batchCount !== null && batchCount > 1) || cards.length > 1) {
            return '请先将页面顶部「一屏批改」切换为「1 份」后再开始批改。';
        }
        if (!this._scoreTool()) return '未找到右侧打分栏，请确认页面已加载完成。';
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

        const tool = this._scoreTool();
        const expandBtn = this._expandBtn(tool);
        if (expandBtn && (expandBtn.textContent || '').replace(/\s+/g, '') === '展开') {
            expandBtn.click();
            await new Promise(resolve => setTimeout(resolve, 150));
        }

        let board = this._clickBoard();
        if (!board) {
            const tab = this._tab(this._scoreTool(), '点击打分');
            if (!tab) {
                this.lastFillError = '未找到右侧「点击打分」标签页，请确认打分栏已展开。';
                return false;
            }
            tab.click();
            for (let i = 0; i < 15 && !signal?.aborted; i++) {
                await new Promise(resolve => setTimeout(resolve, 100));
                board = this._clickBoard();
                if (board) break;
            }
        }
        if (!board) {
            this.lastFillError = '切换到「点击打分」标签页失败，请手动切换后重试。';
            return false;
        }

        if (board.autoRadio?.checked) {
            const target = board.handRadio?.closest?.('.ant-radio-wrapper') || board.handRadio;
            if (target) target.click();
            await new Promise(resolve => setTimeout(resolve, 100));
            board = this._clickBoard();
            if (!board || board.autoRadio?.checked) {
                this.lastFillError = '请先将右侧打分栏「快捷提交」切换为「无」后再批改。';
                return false;
            }
        }

        if (board.batchOn) {
            if (board.batchSwitch) board.batchSwitch.click();
            await new Promise(resolve => setTimeout(resolve, 100));
            board = this._clickBoard();
            if (!board || board.batchOn) {
                this.lastFillError = '请先关闭右侧打分栏的「批量给分」开关后再批改。';
                return false;
            }
        }

        const snapshot = this._paperSnapshot();
        const card = this._activeCard();
        if (!snapshot.ready || !card) {
            this.lastFillError = '当前答卷图片尚未就绪，请稍候重试。';
            return false;
        }

        const written = this._written;
        if (card.shownScore !== null
            && !(written?.identity === snapshot.identity && Math.abs(written.scores?.[0] - card.shownScore) < 1e-6)) {
            this.lastFillError = '当前答卷已有得分，请先核对或清空后再批改。';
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

    async fillScores(scores) {
        this._filled = null;
        this.lastFillError = '请核对当前答卷和分数后再批改。';

        const snapshot = this._paperSnapshot();
        const card = this._activeCard();
        const board = this._clickBoard();
        if (!snapshot.ready || !card || !board || this._submitting
            || this._gatheredPaperSnapshot?.identity !== snapshot.identity
            || board.autoRadio?.checked || board.batchOn
            || !Array.isArray(scores) || scores.length !== 1) {
            return false;
        }

        const score = scores[0];
        const maxScore = card.maxScore || Math.max(...board.buttons.map(b => b.value));
        if (!Number.isFinite(score) || score < 0 || score > maxScore + 1e-6) {
            this.lastFillError = `分数 ${score} 超出允许范围（0 ~ ${maxScore}）。`;
            return false;
        }

        const written = this._written;
        if (card.shownScore !== null
            && !(written?.identity === snapshot.identity && Math.abs(written.scores?.[0] - card.shownScore) < 1e-6)) {
            this.lastFillError = '当前答卷已有得分，请先核对或清空后再批改。';
            return false;
        }

        const matchBtn = board.buttons.find(b => Math.abs(b.value - score) < 1e-6);
        if (!matchBtn) {
            this.lastFillError = `右侧打分栏未找到分值按钮 ${score}（当前步长 ${board.step}），请核对步长设置。`;
            return false;
        }

        if (!card.focused) {
            card.element.click();
            await new Promise(resolve => setTimeout(resolve, 60));
        }

        matchBtn.element.click();
        await new Promise(resolve => setTimeout(resolve, 80));

        const afterSnapshot = this._paperSnapshot();
        const afterCard = this._activeCard();
        const afterBoard = this._clickBoard();
        if (!afterSnapshot.ready || afterSnapshot.identity !== snapshot.identity || !afterCard || !afterBoard) {
            this.lastFillError = '点击分值后答卷状态发生变化，请手动核对。';
            return false;
        }

        if (afterCard.shownScore !== null) {
            if (Math.abs(afterCard.shownScore - score) >= 1e-6) {
                this.lastFillError = '平台显示得分与写入分数不一致，请手动核对。';
                return false;
            }
        } else {
            const afterBtn = afterBoard.buttons.find(b => Math.abs(b.value - score) < 1e-6);
            if (!afterBtn || !this._isScoreButtonActive(afterBtn.element)) {
                this.lastFillError = '点击分值按钮后未检测到得分更新，请手动核对。';
                return false;
            }
        }

        this._filled = {
            identity: snapshot.identity,
            taskId: snapshot.taskId,
            keys: snapshot.keys.slice(),
            scores: [score],
            total: score,
        };
        this._written = { identity: snapshot.identity, scores: [score] };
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
        const card = this._activeCard();
        const board = this._clickBoard();
        if (!snapshot.ready || snapshot.identity !== filled.identity || !card || !board
            || board.autoRadio?.checked || board.batchOn) {
            return false;
        }
        if (card.shownScore !== null && Math.abs(card.shownScore - filled.scores[0]) >= 1e-6) {
            return false;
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

if (ChenjiAdapter.shouldInitialize() && !window.__AI_MARKER_ADAPTER__) {
    window.__AI_MARKER_ADAPTER__ = ChenjiAdapter;
}
