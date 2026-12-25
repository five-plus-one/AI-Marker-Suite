// 晨计阅卷系统（希沃魔方·智慧考阅，mf.seewo.com 内嵌 t.seewo.com -> teacher.chenji100.com/correct）。
// React + UmiJS + Ant Design，答卷为单图裁切图（img-proc.chenji100.com）。
// 「一屏批改 1 份」为单份评阅；设为多份时每份答卷一张卡片，打分栏「点击打分」只给聚焦卡片打分，
// 「提交全部」把整屏答卷合成一次 commit_mark_result 提交，成功后平台自动显示下一组。
const CHENJI_COMMIT_PATH = '/api/mark_paper/task/commit_mark_result';
const CHENJI_COMPLETE_TEXT = /暂无需要批改的任务|暂无待阅|你的批改任务已完成|您已完成批改任务|您已完成全部待批改任务|阅卷已完成|没有更多|全部完成|当前题目已完成|已全部批改|已阅完|暂无可批改/;
const CHENJI_COMPLETE_BUTTON = /结束批改|批改下一题块/;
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

    // 「一屏批改」设为多份，或页面同时显示多张答卷卡片时，按同屏多份批改处理。
    isMultiPaperMode() {
        if (!this.isMarkingPage()) return false;
        const perScreen = this._batchPerScreenCount();
        return (perScreen !== null && perScreen > 1) || this._cards().length > 1;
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

    _cardImages(card) {
        return [...card.querySelectorAll(this._imageSelector)].filter(image => MarkingPaper.visible(image));
    },

    // 卡片组件的 data.record_id 由「学生 id_评分点 id_任务 id」组成，同一份答卷保持不变；问题卷不参与提交。
    _cardRecord(element) {
        try {
            const key = Object.keys(element).find(name => name.startsWith('__reactFiber$'));
            for (let node = key && element[key], i = 0; node && i < 12; node = node.return, i++) {
                const props = node.memoizedProps;
                const data = props?.data;
                if (data && typeof data.record_id === 'string') {
                    const [studentId, markingPointId, taskId] = data.record_id.split('_');
                    if (!/^\d+$/.test(taskId || '')) return null;
                    return {
                        recordId: data.record_id,
                        studentId: studentId || '',
                        markingPointId: markingPointId || '',
                        taskId,
                        problem: props.isProblem === true,
                        taskType: Number(props.taskType),
                    };
                }
            }
        } catch (_) { /* 组件结构变化时按未知答卷处理 */ }
        return null;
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
        const images = this._cardImages(card);
        const urls = images.map(image => image.src);
        const keys = urls.map(url => MarkingPaper.imageKey(url));
        return {
            element: card,
            questionName,
            maxScore: Number.isFinite(maxScore) && maxScore > 0 ? maxScore : null,
            scoreWrapper,
            shownScore: shownScore !== null && Number.isFinite(shownScore) ? shownScore : null,
            focused: cls.includes('exam_answer_card_focus___'),
            urls,
            keys,
            loaded: images.length > 0 && keys.every(Boolean)
                && images.every(image => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0),
            record: this._cardRecord(card),
        };
    },

    _paperKey(info) {
        if (info.record) return info.record.recordId;
        return info.keys.length === 1 ? info.keys[0] : JSON.stringify([...info.keys].sort());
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
        const nodes = document.querySelectorAll('.ant-modal-confirm-content, .ant-modal-confirm-btns, .ant-modal-body, .ant-message-notice, .ant-result-title, .ant-empty-description, .ant-empty-content, [class*="tips-content"]');
        for (const node of nodes) {
            if (!MarkingPaper.visible(node)) continue;
            const text = node.textContent || '';
            if (CHENJI_COMPLETE_TEXT.test(text) || CHENJI_COMPLETE_BUTTON.test(text)) return true;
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

    _submitUnavailable(board) {
        const button = board?.submitBtn;
        return !button || button.disabled === true
            || (typeof button.classList?.contains === 'function' && button.classList.contains('ant-btn-loading'))
            || button.getAttribute?.('aria-disabled') === 'true';
    },

    _boardProblem(board) {
        const tool = this._scoreTool();
        if (!board) {
            if (!tool) return '未找到右侧打分栏，请确认页面已加载完成。';
            if (!this._tab(tool, '点击打分')) return '未找到右侧「点击打分」标签页，请确认打分栏已展开。';
            return '请将右侧打分栏切换到「点击打分」后继续。';
        }
        if (board.autoRadio?.checked) return '请先将右侧打分栏「快捷提交」切换为「无」后再批改。';
        if (board.batchOn) return '请先关闭右侧打分栏的「批量给分」开关后再批改。';
        return '';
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
        return this.isMultiPaperMode() ? null : (this._paperSnapshot().identity || null);
    },

    getSelectedPaperIdentity() {
        return this.getPaperIdentity();
    },

    getPaperWaitKeys(urls) {
        return MarkingPaper.imageKeys(urls);
    },

    // 同屏多份：读取每张卡片的答卷标识、图片和现有分数；任一答卷图片未加载完成时返回 null。
    _multiPapers() {
        const task = this._task();
        if (!task || this._dialogOpen()) return null;
        const cards = this._cards();
        const tool = this._scoreTool();
        if (!cards.length || !tool) return null;
        const papers = [];
        const seen = new Set();
        for (const [index, element] of cards.entries()) {
            const info = this._cardInfo(element);
            if (!info || !info.loaded) return null;
            const key = this._paperKey(info);
            if (seen.has(key)) return null;
            seen.add(key);
            papers.push({ index, key, info, element });
        }
        const maxScore = papers[0].info.maxScore;
        if (!(maxScore > 0) || papers.some(paper => paper.info.maxScore !== maxScore)) return null;
        // 答卷集合变化才换版本；填分、焦点变化不影响进行中的评分。
        const signature = JSON.stringify(papers.map(paper => paper.key));
        if (this._screenSignature !== signature) {
            this._screenSignature = signature;
            this._screenEpoch = (this._screenEpoch || 0) + 1;
            this._multiWritten = new Map();
        }
        const board = this._clickBoard();
        const startError = this._boardProblem(board);
        return {
            task,
            board,
            papers,
            maxScore,
            epoch: this._screenEpoch,
            step: this._step(tool),
            startError,
            submissionReady: !startError && !this._submitUnavailable(board),
        };
    },

    _gradable(multi) {
        return multi.papers.filter(paper => !paper.info.record?.problem);
    },

    readMultiPaperSnapshot() {
        if (!this.isMarkingPage()) return null;
        const multi = this._multiPapers();
        if (!multi) return null;
        const papers = this._gradable(multi);
        if (!papers.length) return null;
        return {
            taskKey: multi.task.key,
            question: multi.task.questionLabel || papers[0].info.questionName,
            maxScore: multi.maxScore,
            step: multi.step,
            allowMaxScore: true,
            papers: papers.map((paper, index) => ({
                key: paper.key,
                revision: JSON.stringify([paper.key, multi.epoch]),
                label: `第 ${index + 1}/${papers.length} 份`,
                imageUrls: paper.info.urls.slice(),
                element: paper.element,
            })),
            submissionReady: multi.submissionReady,
            startError: multi.startError,
            submitTogether: true,
        };
    },

    getMultiPaperWaitingMessage() {
        return '请等待当前屏答卷和打分栏加载完成';
    },

    _sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    },

    // 切到「点击打分」、关闭快捷提交的自动提交和「批量给分」。切换标签页会改写快捷提交，所以先切标签再设「无」。
    async _prepareBoard() {
        if (this._dialogOpen()) return '请先关闭平台上的弹窗或抽屉后再批改。';
        const expandBtn = this._expandBtn(this._scoreTool());
        if (expandBtn && (expandBtn.textContent || '').replace(/\s+/g, '') === '展开') {
            expandBtn.click();
            await this._sleep(150);
        }

        let board = this._clickBoard();
        if (!board) {
            const tab = this._tab(this._scoreTool(), '点击打分');
            if (!tab) {
                return '未找到右侧「点击打分」标签页，请确认打分栏已展开。';
            }
            tab.click();
            for (let i = 0; i < 15; i++) {
                await this._sleep(100);
                board = this._clickBoard();
                if (board) break;
            }
        }
        if (!board) return '切换到「点击打分」标签页失败，请手动切换后重试。';

        if (board.autoRadio?.checked) {
            const target = board.handRadio?.closest?.('.ant-radio-wrapper') || board.handRadio;
            if (!target) return '请先将右侧打分栏「快捷提交」切换为「无」后再批改。';
            target.click();
            await this._sleep(100);
            board = this._clickBoard();
            if (!board || board.autoRadio?.checked) {
                return '请先将右侧打分栏「快捷提交」切换为「无」后再批改。';
            }
        }

        if (board.batchOn) {
            if (!board.batchSwitch) return '请先关闭右侧打分栏的「批量给分」开关后再批改。';
            board.batchSwitch.click();
            await this._sleep(100);
            board = this._clickBoard();
            if (!board || board.batchOn) {
                return '请先关闭右侧打分栏的「批量给分」开关后再批改。';
            }
        }
        return '';
    },

    async prepareMultiPaper() {
        if (!this.isMultiPaperMode()) return '请先将页面顶部「一屏批改」设为 2 份或以上，再开始批量阅卷。';
        const problem = await this._prepareBoard();
        if (problem) return problem;
        let multi = null;
        for (let i = 0; i < 30 && this.isMultiPaperMode(); i++) {
            multi = this._multiPapers();
            if (multi) break;
            await this._sleep(200);
        }
        if (!multi) return this.getMultiPaperWaitingMessage();
        return this._papersProblem(multi);
    },

    _papersProblem(multi) {
        const problem = this._boardProblem(multi.board);
        if (problem) return problem;
        // 已有人工分数的答卷不覆盖；脚本自己刚填入的分数可以继续提交。
        const scored = this._gradable(multi).some(paper => paper.info.shownScore !== null
            && this._multiWritten?.get(paper.key) !== paper.info.shownScore);
        return scored ? '当前屏有已打分的答卷，请先在平台上提交或清空后再开始批改。' : '';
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
        const cards = this._cards();
        const card = cards.length ? this._cardInfo(cards[0]) : null;
        const step = this._step(this._scoreTool());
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
        // 复评、仲裁等任务的批改类型不是普通批改（1）。
        return this._cards().some(card => {
            const record = this._cardRecord(card);
            return !!record && Number.isFinite(record.taskType) && record.taskType !== 1;
        });
    },

    getGradingStartError() {
        // 同屏多份由批量阅卷入口检查就绪状态。
        if (this.isMultiPaperMode()) return '';
        if (!this.isMarkingPage()) return '请进入希沃智慧考阅（晨计阅卷）的阅卷页面后再批改。';
        if (!this._task()) return '未能识别当前阅卷任务，请刷新页面后重试。';
        if (this._dialogOpen()) return '请先关闭平台上的弹窗或抽屉后再批改。';
        if (!this._scoreTool()) return '未找到右侧打分栏，请确认页面已加载完成。';
        if (!this._paperSnapshot().ready) return '请等待当前答卷图片加载完成。';
        return '';
    },

    async prepareGrading() {
        this._completed = false;
        this._filled = null;
        const startError = this.getGradingStartError();
        if (startError) {
            this.lastFillError = startError;
            return false;
        }
        const problem = await this._prepareBoard();
        if (problem) {
            this.lastFillError = problem;
            return false;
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
        if (!this.isMarkingPage() || this._dialogOpen() || this.isMultiPaperMode()) return [];
        return MarkingPaper.gather(this);
    },

    _imageOwner(url) {
        if (this.isMultiPaperMode()) {
            const multi = this._multiPapers();
            const paper = multi && this._gradable(multi).find(item => item.info.urls.includes(url));
            return paper ? JSON.stringify([multi.task.key, paper.key, multi.epoch]) : null;
        }
        const snapshot = this._paperSnapshot();
        if (!snapshot.ready || this._gatheredPaperSnapshot?.identity !== snapshot.identity || !snapshot.urls.includes(url)) return null;
        return JSON.stringify([snapshot.identity, [...new Set(snapshot.urls)].sort()]);
    },

    async fetchImageAsBase64(url, signal, options) {
        const owner = this._imageOwner(url);
        if (!owner || signal?.aborted) throw new Error('当前答卷已变化，请重新批改');
        // 同屏多份沿用核心的取图选项，但图片失效时不刷新页面打断整屏；单份评阅沿用全局设置。
        const base64 = this.isMultiPaperMode()
            ? await fetchImageAsBase64(url, signal, { ...options, autoRefreshOn403: false })
            : await fetchImageAsBase64(url, signal);
        if (signal?.aborted || this._imageOwner(url) !== owner) throw new Error('当前答卷已变化，请重新批改');
        return base64;
    },

    // 分值按钮只给聚焦卡片打分。点击卡片在「点击打分」模式下只转移焦点。
    async _writeScore(card, score, board, written) {
        const button = board.buttons.find(b => Math.abs(b.value - score) < 1e-6);
        if (!button) {
            this.lastFillError = `右侧打分栏未找到分值按钮 ${score}（当前步长 ${board.step}），请核对步长设置。`;
            return false;
        }
        if (!card.focused) {
            card.element.click();
            await this._sleep(60);
            if (!this._cardInfo(card.element)?.focused) {
                this.lastFillError = '未能选中当前答卷，请手动核对。';
                return false;
            }
        }
        button.element.click();
        await this._sleep(80);

        const after = this._cardInfo(card.element);
        if (!after) {
            this.lastFillError = '点击分值后答卷状态发生变化，请手动核对。';
            return false;
        }
        if (after.shownScore !== null) {
            if (Math.abs(after.shownScore - score) >= 1e-6) {
                this.lastFillError = '平台显示得分与写入分数不一致，请手动核对。';
                return false;
            }
        } else {
            const afterBtn = board.buttons.find(b => Math.abs(b.value - score) < 1e-6);
            if (!afterBtn || !this._isScoreButtonActive(afterBtn.element)) {
                this.lastFillError = '点击分值按钮后未检测到得分更新，请手动核对。';
                return false;
            }
        }
        written(score);
        return true;
    },

    async fillScores(scores) {
        this._filled = null;
        this.lastFillError = '请核对当前答卷和分数后再批改。';

        const snapshot = this._paperSnapshot();
        const card = this._activeCard();
        const board = this._clickBoard();
        if (!snapshot.ready || !card || !board || this._submitting || this._committing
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

        const identity = snapshot.identity;
        if (card.shownScore === null || Math.abs(card.shownScore - score) >= 1e-6) {
            if (!await this._writeScore(card, score, board, value => {
                this._written = { identity, scores: [value] };
            })) return false;
            const afterSnapshot = this._paperSnapshot();
            if (!afterSnapshot.ready || afterSnapshot.identity !== snapshot.identity) {
                this.lastFillError = '点击分值后答卷状态发生变化，请手动核对。';
                return false;
            }
        }

        this._filled = this._filledRecord(snapshot, card, score);
        this.lastFillError = '';
        return true;
    },

    _filledRecord(snapshot, card, score) {
        return {
            identity: snapshot.identity,
            taskId: snapshot.taskId,
            keys: snapshot.keys.slice(),
            scores: [score],
            total: score,
            key: this._paperKey(card),
            record: card.record || null,
        };
    },

    _path(url) {
        try {
            return new URL(url, window.location.href).pathname;
        } catch (_) { return ''; }
    },

    // 平台把整屏答卷合成一次提交；逐份核对任务、答卷、评分点和分数与确认结果一致。
    _commitProblem(body, entries, task) {
        let payload;
        try {
            payload = typeof body === 'string' ? JSON.parse(body) : body;
        } catch (_) {
            return '提交内容无法解析';
        }
        const results = payload?.results;
        if (!task || !Array.isArray(results) || !results.length) return '提交内容缺少答卷';
        if (Number(payload.task_type) !== 1) return '当前不是普通批改任务';
        if (String(payload.union_exam_id ?? '') !== task.unionExamId || String(payload.exam_id ?? '') !== task.examId
            || String(payload.paper_id ?? '') !== task.paperId) {
            return '提交任务与当前题目不一致';
        }
        if (results.length !== entries.length) return '提交答卷数量与当前屏不一致';

        const byTask = new Map();
        if (entries.every(entry => entry.record?.taskId)) {
            for (const entry of entries) byTask.set(entry.record.taskId, entry);
        }
        for (const [index, result] of results.entries()) {
            const entry = byTask.size ? byTask.get(String(result?.task_id ?? '')) : entries[index];
            const details = result?.result_details;
            const detail = details?.[0];
            if (!entry || !Array.isArray(details) || details.length !== 1) {
                return '提交答卷与当前屏不一致';
            }
            if (entry.record) {
                if (entry.record.studentId && String(result.student_id ?? '') !== entry.record.studentId) {
                    return '提交答卷与学生不一致';
                }
                if (entry.record.markingPointId && String(detail?.marking_point_id ?? '') !== entry.record.markingPointId) {
                    return '提交评分点不一致';
                }
            }
            if (Number(detail?.commit_score) !== entry.score) return '提交分数与确认结果不一致';
        }
        return '';
    },

    // 被拦截的请求以网络错误结束，平台的「提交中」状态才会复位。
    _rejectRequest(xhr) {
        try {
            if (typeof xhr?.dispatchEvent === 'function') {
                xhr.dispatchEvent(new Event('error'));
                xhr.dispatchEvent(new (typeof ProgressEvent === 'function' ? ProgressEvent : Event)('loadend'));
            }
        } catch (error) {
            console.warn(`[${this.name}] 未能通知平台结束提交:`, error);
        }
    },

    // 平台确认保存后，已提交的答卷会离开屏幕（保存失败的卡片会留在屏上）。
    _submittedGone(entries) {
        if (this._completed || this._completionVisible()) {
            this._completed = true;
            return true;
        }
        if (this._dialogOpen()) return true;
        const cards = this._cards();
        if (!cards.length) return true;
        const submitted = new Set(entries.map(entry => entry.key));
        return cards.every(card => {
            const info = this._cardInfo(card);
            return !!info && !submitted.has(this._paperKey(info));
        });
    },

    // 点击「提交全部」并跟踪平台的提交请求：核对发出的内容，等待平台回执和换组。
    _commitScreen(entries, guard = {}) {
        const proto = this._page()?.XMLHttpRequest?.prototype;
        const originalOpen = proto?.open, originalSend = proto?.send;
        const hooked = !!proto && typeof originalOpen === 'function' && typeof originalSend === 'function';
        const candidates = new WeakMap();
        const task = guard.task || this._task();
        const adapter = this;
        let settled = false, observed = null, dispatched = false;
        let dispatchTimer, responseTimer, postTimer, postDeadline = 0;
        const report = (stage, details = {}) => guard.onObservation?.(stage, { visibility: document.visibilityState, ...details });
        return new Promise(resolve => {
            const finish = (outcome, stage, details) => {
                if (settled) return;
                settled = true;
                clearTimeout(postTimer);
                clearTimeout(dispatchTimer);
                clearTimeout(responseTimer);
                if (hooked) {
                    if (proto.open === open) proto.open = originalOpen;
                    if (proto.send === send) proto.send = originalSend;
                }
                guard.signal?.removeEventListener?.('abort', cancelled);
                report(stage, { outcome, dispatched, ...details });
                resolve(outcome);
            };
            const cancelled = () => finish('unknown', 'cancelled');
            const gone = () => {
                if (adapter._submittedGone(entries)) return finish('saved', 'advanced');
                if (Date.now() >= postDeadline) return finish('unknown', 'papers-remained');
                postTimer = setTimeout(gone, 100);
            };
            const loaded = () => {
                const status = Number(observed.status);
                let data = null;
                try {
                    data = observed.responseType === 'json' ? observed.response : JSON.parse(observed.responseText || 'null');
                } catch (_) { /* 回执不可读时按结果待核对处理 */ }
                const body = data?.data;
                if (!(status >= 200 && status < 300) || data?.code !== 200 || !body || typeof body !== 'object') {
                    return finish('unknown', 'receipt-rejected', { status, code: data?.code });
                }
                report('receipt', { status, progress: body.progress_data || null });
                postDeadline = Date.now() + 3000;
                gone();
            };
            const failed = event => finish('unknown', 'transport-error', { type: event?.type });
            const open = function (method, url, ...args) {
                try {
                    if (String(method).toUpperCase() === 'POST' && adapter._path(String(url)) === CHENJI_COMMIT_PATH) {
                        candidates.set(this, true);
                    }
                } catch (_) { /* 非提交请求按原站行为处理 */ }
                return originalOpen.call(this, method, url, ...args);
            };
            const send = function (body) {
                if (!settled && !observed && candidates.has(this) && proto.send === send) {
                    const problem = adapter._commitProblem(body, entries, task);
                    if (problem) {
                        report('commit-blocked', { problem });
                        adapter._rejectRequest(this);
                        finish('blocked', 'commit-blocked', { problem });
                        return;
                    }
                    observed = this;
                    dispatched = true;
                    guard.onDispatch?.();
                    for (const type of ['load', 'error', 'timeout', 'abort']) {
                        this.addEventListener?.(type, type === 'load' ? loaded : failed);
                    }
                }
                return originalSend.call(this, body);
            };
            if (adapter._submitUnavailable({ submitBtn: guard.submitButton })) {
                return finish('blocked', 'submit-unavailable');
            }
            guard.signal?.addEventListener?.('abort', cancelled, { once: true });
            if (guard.signal?.aborted) return finish('unknown', 'cancelled');
            if (hooked) {
                proto.open = open;
                proto.send = send;
            }
            dispatchTimer = setTimeout(() => {
                if (!dispatched) finish('blocked', 'not-dispatched');
            }, 1500);
            responseTimer = setTimeout(() => {
                finish(dispatched ? 'unknown' : 'blocked', dispatched ? 'receipt-timeout' : 'not-dispatched');
            }, 20000);
            try {
                guard.submitButton.click();
            } catch (error) {
                return finish('blocked', 'click-failed', { message: error?.message });
            }
            // 拿不到平台请求层时，只依据已提交答卷离开屏幕判断保存结果。
            if (!hooked) {
                postDeadline = Date.now() + 3000;
                gone();
            }
        });
    },

    async submitGrade(guard = {}) {
        const filled = this._filled;
        this._filled = null;
        this.lastSubmitError = '请核对当前答卷和得分后再提交。';
        this.lastSubmissionOutcome = 'not-dispatched';

        const snapshot = this._paperSnapshot();
        const card = this._activeCard();
        const board = this._clickBoard();
        if (!filled || this._submitting || this._committing || guard.signal?.aborted || guard.isCurrent?.() === false
            || this._dialogOpen() || !snapshot.ready || snapshot.identity !== filled.identity || !card || !board
            || board.autoRadio?.checked || board.batchOn) {
            return false;
        }
        if (card.shownScore === null || Math.abs(card.shownScore - filled.scores[0]) >= 1e-6) return false;

        this._submitting = true;
        this._committing = true;
        try {
            if (typeof guard.verify === 'function') await guard.verify();
            const latest = this._paperSnapshot();
            const latestCard = this._activeCard();
            if (guard.signal?.aborted || guard.isCurrent?.() === false || !latest.ready || latest.identity !== filled.identity
                || !latestCard || latestCard.shownScore === null || Math.abs(latestCard.shownScore - filled.scores[0]) >= 1e-6) {
                return false;
            }

            this._submittedPaperSnapshot = {
                ready: true,
                keys: filled.keys.slice(),
                taskId: filled.taskId,
                identity: filled.identity,
                progress: this._progress(),
            };
            const outcome = await this._commitScreen(
                [{ key: filled.key, score: filled.scores[0], record: filled.record }],
                { ...guard, task: this._task(), submitButton: board.submitBtn });
            this.lastSubmissionOutcome = outcome;
            if (outcome === 'saved') {
                this._written = null;
                this.lastSubmitError = '';
                return true;
            }
            if (outcome === 'blocked') {
                guard.onNotDispatched?.();
                this.lastSubmitError = '平台暂未发出本次提交，请核对答卷和分数后重试。';
            } else {
                this.lastSubmitError = '平台尚未确认保存成功，请查看平台提示和阅卷记录后继续。';
            }
            return false;
        } finally {
            this._committing = false;
            this._submitting = false;
        }
    },

    async submitMultiPaperGroup(group = {}) {
        const task = this._task();
        const multi = this._multiPapers();
        const current = () => !(group.signal?.aborted || typeof group.isCurrent === 'function' && !group.isCurrent());
        if (!task || !multi || !multi.board || this._committing || this._submitting || !current()
            || group.taskKey !== task.key || this._boardProblem(multi.board) || this._submitUnavailable(multi.board)) {
            return 'blocked';
        }
        const papers = this._gradable(multi);
        const targets = new Map((group.papers || []).map(paper => [paper.key, paper]));
        if (!papers.length || papers.length !== group.papers?.length || targets.size !== papers.length) return 'blocked';

        const entries = [];
        for (const paper of papers) {
            const target = targets.get(paper.key);
            const score = target?.scores?.[0];
            const valid = target && target.revision === JSON.stringify([paper.key, multi.epoch])
                && target.scores?.length === 1 && typeof score === 'number' && Number.isFinite(score)
                && score >= 0 && score <= multi.maxScore
                && (score === multi.maxScore || Math.abs(score / multi.step - Math.round(score / multi.step)) < 1e-7);
            if (!valid) return 'blocked';
            entries.push({ key: paper.key, score, record: paper.info.record || null });
        }

        // 动任何卡片之前先核对整屏：任一答卷已有非脚本填入的分数时，不写入任何分数。
        for (const entry of entries) {
            const paper = multi.papers.find(item => item.key === entry.key);
            if (!paper || paper.info.record?.problem) return 'blocked';
            if (paper.info.shownScore !== null && this._multiWritten?.get(entry.key) !== paper.info.shownScore) return 'blocked';
        }

        for (const entry of entries) {
            if (!current()) return 'blocked';
            const screen = this._multiPapers();
            if (!screen || !screen.board || screen.epoch !== multi.epoch || screen.papers.length !== multi.papers.length) return 'blocked';
            const paper = screen.papers.find(item => item.key === entry.key);
            if (!paper || paper.info.record?.problem) return 'blocked';
            // 不是脚本填入的现有分数不覆盖，也不代为提交。
            if (paper.info.shownScore !== null && this._multiWritten?.get(entry.key) !== paper.info.shownScore) return 'blocked';
            if (paper.info.shownScore === entry.score) continue;
            if (!await this._writeScore(paper.info, entry.score, screen.board, value => {
                this._multiWritten?.set(entry.key, value);
            })) return 'blocked';
        }

        const after = this._multiPapers();
        if (!after || !after.board || after.epoch !== multi.epoch) return 'blocked';
        const afterPapers = this._gradable(after);
        // 整屏每份答卷都显示目标分数后才提交，平台不会给未批改的答卷补分。
        if (afterPapers.length !== entries.length || afterPapers.some(paper => {
            const entry = entries.find(item => item.key === paper.key);
            return !entry || paper.info.shownScore === null || Math.abs(paper.info.shownScore - entry.score) >= 1e-6;
        })) return 'blocked';

        return this._commitScreen(entries, { ...group, task, submitButton: after.board.submitBtn });
    },

    isGradingTaskComplete() {
        return this._completed === true || this._completionVisible();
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
                if (this.isGradingTaskComplete()) {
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
