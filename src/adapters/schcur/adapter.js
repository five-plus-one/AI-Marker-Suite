// 数字校本平台的按题批改。只观察原站已经发出的请求，输入和提交均使用页面上的控件。
const SchcurAdapter = {
    id: 'schcur',
    name: '数字校本平台',
    iconUrl: '',
    urlPatterns: ['*://xbzy.schcur.com/*'],
    useDetectedScoreStep: true,
    scoreDetectionLabel: '读取当前题分值',

    shouldInitialize() {
        return window.location.hostname === 'xbzy.schcur.com';
    },

    isMarkingPage() {
        return this.shouldInitialize() && /^#\/homework-correction\/?(?:\?|$)/.test(location.hash)
            && !new URLSearchParams(location.hash.split('?')[1]).get('isNeatScore');
    },

    _page() {
        return typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
    },

    _task() {
        if (!this.isMarkingPage()) return null;
        const link = document.querySelector('a[href*="/homework/center/detail?taskId="], a[href*="/homework/thirdTask/detail?taskId="]');
        const assignment = link?.href.match(/[?&]taskId=(\d+)(?:&|$)/)?.[1];
        const question = document.querySelector('.w-180 .ant-select-selection-item')?.textContent.trim();
        const number = question?.match(/^第\s*([\d.-]+)\s*题/)?.[1];
        if (!(Number(assignment) > 0) || !number) return null;
        return { assignment, question, number, key: 'schcur_' + assignment + '_' + number };
    },

    getTaskIdentifier() { return this._task()?.key || ''; },
    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },

    _board() {
        if (!this.isMarkingPage()) return null;
        const boards = [...document.querySelectorAll('.scoringBoard.essay-board, .scoringBoard.exercise-board, .scoringBoard.answer-board')]
            .filter(MarkingPaper.visible);
        const header = document.querySelector('.ta-r.bg-eaf');
        if (boards.length !== 1 || !MarkingPaper.visible(header)) return null;
        const board = boards[0];
        const setting = name => [...header.querySelectorAll('label')].find(label => label.textContent.includes(name))
            ?.querySelector('input[type="checkbox"]');
        const automatic = setting('自动提交');
        const inputs = [...board.querySelectorAll('input.ant-input-number-input')].filter(MarkingPaper.visible);
        const input = inputs[0];
        const step = Number(board.querySelector('.scoringBoardHead .ant-select-selection-item')?.textContent);
        const max = Number(header.textContent.match(/分值\s*[：:]\s*(\d+(?:\.\d+)?)/)?.[1]);
        if (!automatic || automatic.disabled || inputs.length !== 1 || input.readOnly || input.disabled
            || ![0.5, 1].includes(step) || !(max > 0) || !Number.isFinite(max)
            || Number(input.getAttribute('aria-valuemin')) < 0
            || (input.hasAttribute('aria-valuemax') && Number(input.getAttribute('aria-valuemax')) !== max)) return null;
        return { header, board, input, step, max, automatic, showName: setting('显示学生姓名') };
    },

    getScoreInputs() {
        const task = this._task(), board = this._board();
        if (!task || !board) return [];
        return [{ label: task.question, maxScore: board.max, roundStep: board.step, element: board.input, index: 0 }];
    },

    getQuestionContext() {
        const units = this.getScoreInputs();
        return nativeQuestionContext(units, units[0]?.label);
    },

    // 已打开的批改页面可能早于脚本载入。仅从当前答卷的组件读取同一份作答和任务。
    _renderedAnswer() {
        const image = this._page().document.querySelector('.img-wrapper > img');
        if (!image) return null;
        const key = Object.keys(image).find(k => k.startsWith('__reactFiber$'));
        for (let node = image[key], i = 0; node && i < 32; node = node.return, i++) {
            const props = node.memoizedProps;
            if (props?.correctionInfo && props.judgmentInfo) return this._answer(props.correctionInfo, props.judgmentInfo);
        }
        return null;
    },

    _answer(request, data) {
        const students = data?.studentTopicAnswerBOList;
        if (students?.length !== 1 || ![8, 9, 10, 11].includes(Number(data.topic?.basicType))) return null;
        const student = students[0];
        const answer = student.studentAnswerDetailBOList?.[0] || student;
        const urls = answer.studentAnswer?.split('|').map(url => MarkingPaper.imageKey(url));
        const topic = data.topic.topicId || request.topicId;
        if (!student.studentId || !request.taskId || !topic || !urls?.length || urls.some(key => !key)) return null;
        if (request.topicId && String(request.topicId) !== String(topic)) return null;
        return {
            assignment: String(request.taskId), topic: String(topic),
            number: String(data.topic.topicNumberString || data.topic.topicNumber || ''),
            student: String(student.studentId), group: String(request.classId ?? student.classId ?? ''),
            className: student.className || data.className || request.className,
            max: Number(answer.topicScore ?? student.topicJudgmentScore),
            graded: Number(student.judgmentStatus) === 1, urls
        };
    },

    _paper() {
        const task = this._task(), board = this._board();
        if (!task || !board || this._loading ||
            [...document.querySelectorAll('.ant-spin-spinning, .ant-modal-wrap')].some(MarkingPaper.visible)) return null;
        const source = this._activeAnswer === undefined ? this._renderedAnswer() : this._activeAnswer;
        if (!source || source.assignment !== task.assignment || (source.number && source.number !== task.number) || source.max !== board.max) return null;
        const images = MarkingPaper.snapshot('.img-wrapper > img');
        if (!images.ready || JSON.stringify(images.keys) !== JSON.stringify(source.urls)) return null;
        // 仅在本页内比较学生和图片，历史、提示和诊断使用独立的答卷标识。
        const fingerprint = JSON.stringify([task.key, source.group, source.topic, source.student, images.keys]);
        if (fingerprint !== this._fingerprint) {
            this._fingerprint = fingerprint;
            this._index = (this._index || 0) + 1;
        }
        const identity = task.key + ':paper:' + this._index;
        return { ...board, task, source, images, identity, graded: source.graded || this._submitted?.identity === identity };
    },

    _paperSnapshot() {
        const paper = this._paper();
        return paper && !paper.graded ? { ...paper.images, identity: paper.identity } : { ready: false };
    },

    getPaperIdentity() { return this._paper()?.identity || null; },
    getSelectedPaperIdentity() { return this.getPaperIdentity(); },
    getPaperWaitKeys(urls) { return MarkingPaper.imageKeys(urls); },

    async detectMarkingPage() {
        for (let i = 0; i < 30 && this.isMarkingPage(); i++) {
            if (this.getScoreInputs().length) return true;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return false;
    },

    getGradingStartError() {
        if (!this._board()) return '请打开按题批改的作文或主观题，选择键盘打分。';
        if (this._paper()?.graded) return '这份作业已经批改，请选择待批改的学生。';
        return '';
    },

    prepareGrading() {
        this._completed = false;
        this.lastFillError = this.getGradingStartError() || (!this._paper() ? '请等待本份作答加载完成，再开始批改。' : '');
        return !this.lastFillError;
    },

    getHomeworkContext(includeStudent) {
        const task = this._task();
        if (!task || !this._board()) return null;
        const paper = this._paper();
        const source = paper?.source || this._activeAnswer;
        if (!source || source.assignment !== task.assignment) return null;
        const title = document.querySelector('.bgf .fw-700.fz-16.c222.lh-22')?.textContent.trim();
        return {
            assignment: task.assignment, questionId: source.topic, question: task.question, title, group: source.group,
            className: source.className || this._classes?.get(task.assignment + ':' + source.group),
            ...(includeStudent && paper ? {
                studentName: paper.showName?.checked ? paper.header.firstElementChild?.innerText.trim() : '', studentId: source.student
            } : {})
        };
    },

    async gatherAnswerImages() {
        if (!this.isMarkingPage() || this.getGradingStartError()) return [];
        return MarkingPaper.gather(this);
    },

    async fetchImageAsBase64(url, signal) {
        if (!this._paper()?.images.urls.includes(url)) throw new Error('作答已切换，请重新读取。');
        return fetchImageAsBase64(url, signal);
    },

    _valueMatches(paper, score) {
        const value = paper.input.value.trim();
        const caps = [...document.querySelectorAll('.img-wrapper > .capping')].filter(MarkingPaper.visible);
        return value !== '' && Number(value) === score && caps.length === 1 &&
            caps[0].textContent.trim() !== '' && Number(caps[0].textContent) === score;
    },

    async fillScores(scores) {
        this._filled = null;
        const paper = this._paper();
        this.lastFillError = '作答或题目已变化，请重新读取。';
        if (!paper || paper.graded || paper.identity !== this._gatheredPaperSnapshot?.identity) return false;
        const score = scores?.[0];
        if (scores?.length !== 1 || !Number.isFinite(score) || score < 0 || score > paper.max || !Number.isInteger(score / paper.step)) {
            this.lastFillError = '请核对本题满分和分值间隔，使用一个总分。';
            return false;
        }
        // 分值按钮可能立即交卷。只派发输入事件，待原站同步图片上的得分后再允许确认。
        const page = this._page();
        Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, 'value').set.call(paper.input, String(score));
        paper.input.dispatchEvent(new page.Event('input', { bubbles: true }));
        for (let i = 0; i < 16; i++) {
            await abortableGradingDelay(50, window.aiGradingState?.abortController?.signal);
            const current = this._paper();
            if (!current || current.identity !== paper.identity || current.input !== paper.input || current.graded || current.step !== paper.step || current.max !== paper.max) return false;
            if (this._valueMatches(current, score)) {
                this._filled = { identity: paper.identity, input: paper.input, score, step: paper.step, max: paper.max };
                this.lastFillError = '';
                return true;
            }
        }
        this.lastFillError = '平台尚未显示本次得分，请核对分数框。';
        return false;
    },

    async submitGrade(guard = {}) {
        const filled = this._filled;
        this._filled = null;
        this.lastSubmitError = '请核对当前作答和分数后再提交。';
        if (!filled || this._receipt || guard.signal?.aborted) return false;
        await guard.verify?.();
        const paper = this._paper();
        if (!paper || paper.graded || paper.identity !== filled.identity || paper.input !== filled.input ||
            paper.step !== filled.step || paper.max !== filled.max || !this._valueMatches(paper, filled.score) ||
            guard.signal?.aborted || guard.isCurrent?.() === false) return false;
        const manual = !paper.automatic.checked;
        const button = paper.board.querySelector('.submit-13th button');
        if (manual && (!MarkingPaper.visible(button) || button.disabled || button.getAttribute('aria-disabled') === 'true'
            || button.textContent.replace(/\s/g, '') !== '提交')) return false;
        this._completed = false;
        this.lastSubmitError = '平台尚未确认保存，请先核对这份作业的得分。';
        return new Promise(resolve => {
            const finish = data => {
                if (this._receipt !== receipt) return;
                clearTimeout(timer);
                guard.signal?.removeEventListener('abort', cancel);
                this._receipt = null;
                if (data) {
                    this.lastSubmitError = '';
                    this._submitted = {
                        identity: paper.identity, group: paper.source.group, topic: paper.source.topic, student: paper.source.student
                    };
                    this._completed = data.isAllJudgment === true || data.isAllJudgment === 1 ||
                        (data.nextTopicId != null && String(data.nextTopicId) !== paper.source.topic);
                }
                resolve(!!data);
            };
            const cancel = () => finish(null);
            const receipt = { source: paper.source, score: filled.score, finish };
            this._receipt = receipt;
            const timer = setTimeout(cancel, 12000);
            guard.signal?.addEventListener('abort', cancel, { once: true });
            try {
                if (manual) button.click();
                else paper.input.dispatchEvent(new (this._page().KeyboardEvent)('keydown',
                    { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13 }));
            } catch (_) { cancel(); }
        });
    },

    isGradingTaskComplete() { return this._completed === true; },

    async waitForNextPaper(oldUrl, context = {}) {
        if (this._completed) return false;
        const previous = context.paperWaitKeys || this._gatheredPaperSnapshot?.keys || MarkingPaper.imageKeys([oldUrl]);
        return MarkingPaper.waitForChange(this, () => {
            const paper = this._paper();
            if (!paper || paper.graded || paper.identity === context.paperId) return [];
            const old = this._submitted;
            if (old && (paper.source.student === old.student || paper.source.group !== old.group || paper.source.topic !== old.topic)) return [];
            return paper.images.keys;
        }, previous, context, 200, 12000);
    },

    // 三个原站接口分别提供班级目录、当前答卷和保存结果。通过作业、题目、学生及实际得分核对回执。
    _observe(kind, payload, xhr) {
        if (!payload?.taskId) return;
        const reply = () => {
            try {
                const json = xhr.responseType === 'json' ? xhr.response : JSON.parse(xhr.responseText);
                return xhr.status === 200 && json?.code === 200 ? json.data : null;
            } catch (_) { return null; }
        };
        if (kind === 'judgment-details') {
            xhr.addEventListener('load', () => {
                const rows = reply();
                if (!Array.isArray(rows)) return;
                this._classes = new Map(rows.filter(row => row?.classId && row.className)
                    .map(row => [payload.taskId + ':' + row.classId, row.className]));
            }, { once: true });
        } else if (kind === 'judgment-info-page') {
            this._activeAnswer = null;
            this._loading = xhr;
            xhr.addEventListener('loadend', () => {
                if (this._loading !== xhr) return;
                this._loading = null;
                try { this._activeAnswer = this._answer(payload, reply()); }
                catch (_) { this._activeAnswer = null; }
            }, { once: true });
        } else if (kind === 'batch-judgment') {
            const receipt = this._receipt;
            if (!receipt || receipt.sent) return;
            const {source, score} = receipt;
            const rows = payload.judgmentTopicBOList;
            if (String(payload.taskId) !== source.assignment || String(payload.topicId) !== source.topic ||
                String(payload.classId ?? '') !== source.group || rows?.length !== 1 ||
                String(rows[0]?.studentId) !== source.student || rows[0].score !== score ||
                rows[0].smallScoreList?.length !== 1 || rows[0].smallScoreList[0] !== score) return;
            receipt.sent = true;
            xhr.addEventListener('loadend', () => {
                const data = reply();
                receipt.finish(data && typeof data === 'object' && ('nextTopicId' in data || 'isAllJudgment' in data) ? data : null);
            }, { once: true });
        }
    },

    initializePage() {
        const prototype = this._page().XMLHttpRequest?.prototype;
        if (!prototype || this._observing === prototype) return;
        this._observing = prototype;
        const adapter = this, open = prototype.open, send = prototype.send;
        const types = new WeakMap();
        prototype.open = function (method, url, ...args) {
            types.delete(this);
            try {
                const target = new URL(url, location.href);
                const kind = /^\/teacher\/taskJudgment\/(judgment-details|judgment-info-page|batch-judgment)$/.exec(target.pathname)?.[1];
                if (method.toUpperCase() === 'POST' && target.hostname === 'tchr-cs.schcur.com' && kind) types.set(this, kind);
            } catch (_) { /* 由原站处理地址错误 */ }
            return open.call(this, method, url, ...args);
        };
        prototype.send = function (body) {
            const kind = types.get(this);
            if (kind) {
                try { adapter._observe(kind, JSON.parse(body), this); }
                catch (_) { /* 原站请求继续执行 */ }
            }
            return send.apply(this, arguments);
        };
    }
};

if (SchcurAdapter.shouldInitialize() && !window.__AI_MARKER_ADAPTER__) {
    window.__AI_MARKER_ADAPTER__ = SchcurAdapter;
    SchcurAdapter.initializePage();
}
