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

// 精准教学的考试阅卷由独立教师站点承载，答卷在跨域画布中显示。
const SchcurExamHosts = ['znjxtec.zhixinhuixue.com', 'zsytec.zhixinhuixue.com', 'zsyteqxk.zhixinhuixue.com', 'znjxteqxk.zhixinhuixue.com'];
const SchcurExamAdapter = {
    id: SchcurAdapter.id,
    name: '知心慧学',
    iconUrl: '',
    urlPatterns: SchcurExamHosts.map(host => '*://' + host + '/*'),
    useDetectedScoreStep: true,
    scoreDetectionLabel: SchcurAdapter.scoreDetectionLabel,
    _page: SchcurAdapter._page,
    detectOnHashChange: true,
    detectMarkingPage: SchcurAdapter.detectMarkingPage,
    getQuestionContext: SchcurAdapter.getQuestionContext,
    getGradingTaskIdentifier: SchcurAdapter.getGradingTaskIdentifier,
    getPaperIdentity: SchcurAdapter.getPaperIdentity,
    getSelectedPaperIdentity: SchcurAdapter.getSelectedPaperIdentity,
    getPaperWaitKeys: SchcurAdapter.getPaperWaitKeys,
    _paperSnapshot() {
        const paper = this._paper();
        if (!paper || (paper.graded && !this._reviewSource(paper))) return { ready: false };
        return { ...paper.images, identity: paper.identity, original: paper.answer.scoring, graded: paper.graded };
    },
    gatherAnswerImages: SchcurAdapter.gatherAnswerImages,
    prepareGrading() {
        this._reviewApprovalTask = null;
        return SchcurAdapter.prepareGrading.call(this);
    },

    shouldInitialize() { return SchcurExamHosts.includes(location.hostname); },

    _task() {
        if (!this.shouldInitialize()) return null;
        const match = /^#\/marking\/taskv2\/([1-9]\d*)\?(.+)$/.exec(location.hash);
        if (!match) return null;
        const params = new URLSearchParams(match[2]);
        const exam = params.get('examGroupId'), group = params.get('markingGroupId'), topic = match[1];
        // 班级阅卷从路径读取阅卷组，题型由当前题目核实。
        if (params.has('clazzId')) {
            const clazz = params.get('clazzId'), examId = params.get('examId');
            if (![exam, clazz, examId].every(id => /^[1-9]\d*$/.test(id)) ||
                (params.has('topicType') && params.get('topicType') !== '7') ||
                (params.has('markingGroupId') && group !== topic)) return null;
            return { exam, clazz, examId, group: topic, topic,
                key: ['schcur', 'class', exam, examId, clazz, topic].join('_') };
        }
        if (!/^\d+$/.test(exam) || !/^\d+$/.test(group) || params.get('topicType') !== '7') return null;
        return { exam, group, topic, key: ['schcur', 'exam', exam, group, topic].join('_') };
    },

    isMarkingPage() { return !!this._task(); },
    getTaskIdentifier() { return this._task()?.key || ''; },

    _board() {
        const task = this._task();
        if (!task) return null;
        const roots = [...this._page().document.querySelectorAll('.correct-wrap')].filter(MarkingPaper.visible);
        if (roots.length !== 1) return null;
        const root = roots[0], vm = root.__vue__, topic = vm?.topic;
        if (!vm?.isJdt || vm.isFullScreen || vm.isStepScore || vm.isArbitration || !topic ||
            topic.hasQuestion !== 0 || topic.isMarkingStop !== 0 || topic.topicType !== 7 ||
            String(topic.topicId) !== task.topic || topic.examGroupId !== task.exam ||
            topic.markingGroupId !== task.group || vm.query?.examGroupId !== task.exam ||
            vm.query.markingGroupId !== task.group ||
            (task.clazz && (vm.query.clazzId !== task.clazz || vm.query.examId !== task.examId))) return null;
        const question = root.querySelector('.correct-select input')?.value;
        const panel = root.querySelector('.correct-jdtanswer-right-main');
        if (!topic.topicNoText || question !== '第' + topic.topicNoText + '题' || !MarkingPaper.visible(panel)) return null;
        const inputs = [...panel.querySelectorAll('.correct-jdtinput input')].filter(MarkingPaper.visible);
        const input = inputs[0];
        const step = Number(panel.querySelector('.correct-jdtanswer-right-head .el-select input')?.value);
        const max = Number(panel.querySelector('.correct-jdtinput')?.textContent.match(/分值\s*[：:]\s*(\d+(?:\.\d+)?)\s*分/)?.[1]);
        const automatic = panel.querySelector('.correct-jdtanswer-right-head input[type="checkbox"]');
        if (inputs.length !== 1 || input.disabled || input.readOnly || !automatic || automatic.disabled ||
            automatic.checked !== vm.jdtAutoSubmit || !(max > 0) || max !== topic.topicScore ||
            ![0.5, 1].includes(step)) return null;
        return { task, root, panel, vm, topic, question, input, max, step, automatic };
    },

    getScoreInputs() {
        const board = this._board();
        return board ? [{ label: board.question, maxScore: board.max, roundStep: board.step, element: board.input, index: 0 }] : [];
    },

    _paper() {
        const board = this._board();
        if (!board) return null;
        const { vm, root, task, max } = board;
        if (vm.loading || vm.isSubmiting || vm.answerImgLoading || vm.isShowSubmitScore || vm.answers?.length !== 1 ||
            [...document.querySelectorAll('.el-dialog__wrapper, .el-message-box__wrapper, .v-modal')].some(MarkingPaper.visible)) return null;
        const answer = vm.answers[0];
        const canvases = [...root.querySelectorAll('.correct-jdtanswer-canvas .rotateimg-wrap canvas')].filter(MarkingPaper.visible);
        const image = canvases[0]?.parentElement.__vue__, layer = image?.$parent;
        if (canvases.length !== 1 || !answer?.studentId || !answer.sptrId || answer.isArbitration !== 0 ||
            answer.isProblem !== 0 || ![0, 1].includes(answer.status) || answer.score !== max ||
            String(answer.topicId) !== task.topic || answer.examGroupId !== task.exam ||
            !layer || layer.answer !== answer || layer.studentId !== answer.studentId || layer.imgLoading ||
            image.imgLoadingFailed || !image.originImgWidth || !image.originImgHeight || image.imgUrl !== answer.answerUrl) return null;
        const key = MarkingPaper.imageKey(image.imgUrl);
        const yun = /^https?:\/\/cdn1\.zhixinhuixue\.net\/Yun\/\d+\/(\d+)\/.+/.exec(key);
        if (!/^https?:\/\/cdnm\.zhixinhuixue\.net\/PP\/CScut\//.test(key) && yun?.[1] !== task.exam) return null;
        const url = image.imgUrl.replace(/^http:/, 'https:');
        const fingerprint = JSON.stringify([task.key, answer.sptrId, answer.studentId, key]);
        if (this._fingerprint !== fingerprint) {
            this._fingerprint = fingerprint;
            this._index = (this._index || 0) + 1;
        }
        const identity = task.key + ':paper:' + this._index;
        const graded = answer.status === 1 || (!!task.clazz && board.topic.markingNum === 0) || identity === this._submitted?.identity;
        return { ...board, answer, identity, graded,
            images: { ready: true, urls: [url], keys: MarkingPaper.imageKeys([url]) } };
    },

    getHomeworkContext(includeStudent = false) {
        const board = this._board();
        if (!board?.task.clazz) return null;
        const { task, vm, question } = board;
        const group = vm.examGroup?.clazzes?.find(row => String(row.clazzId) === task.clazz);
        const context = {
            assignment: task.exam, group: task.clazz, className: group?.clazzName || '',
            questionId: task.topic, question, title: vm.examGroup?.examName || ''
        };
        if (!includeStudent) return context;
        const paper = this._paper();
        const label = board.root.querySelector('.correct-jdt-stuname');
        const name = paper?.answer.studentName?.trim();
        if (!name || !MarkingPaper.visible(label) || label.innerText.replace(/^学生姓名s*[：:]s*/, '').trim() !== name) return null;
        return { ...context, studentName: name, studentId: String(paper.answer.studentId) };
    },

    // 回评时用原站保存的独立副本核对原分，保护教师正在编辑的分数。
    _reviewSource(paper) {
        if (!paper?.task.clazz || paper.answer.status !== 1) return null;
        const { vm, input, answer } = paper;
        const row = vm.topicStudentList?.[vm.topicStudentListIndex]?.[0];
        if (!row || row === answer || row.status !== 1 || row.studentId !== answer.studentId ||
            row.sptrId !== answer.sptrId || row.topicId !== answer.topicId ||
            !Number.isFinite(row.scoring) || row.scoring !== answer.scoring ||
            !input.value.trim() || Number(input.value) !== row.scoring) return null;
        return row;
    },

    requiresGradingConfirmation() {
        const paper = this._paper();
        return !!paper?.graded && this._reviewApprovalTask !== paper.task.key;
    },
    getPostSubmitNotice() { return ''; },

    getGradingStartError() {
        if (!this._board()) return '请打开解答题阅卷页，使用单题总分打分。';
        const paper = this._paper();
        if (this._reviewSource(paper)) return '';
        if (paper?.graded && paper.task.clazz) return '这份答卷已经批阅，请先核对原分并重新打开答卷。';
        if (paper?.graded) return '这份答卷已经批阅，请选择未阅答卷。';
        if (paper?.input.value.trim()) return '当前答卷已有得分，请先核对。';
        return '';
    },

    async fetchImageAsBase64(url, signal) {
        const current = () => {
            const paper = this._paper();
            return this._canRead(paper) && paper.images.urls[0] === url;
        };
        if (!current()) throw new Error('答卷已切换，请重新读取。');
        const data = await fetchImageAsBase64(url, signal);
        if (!current()) throw new Error('答卷已切换，请重新读取。');
        return data;
    },

    _canRead(paper) {
        const snapshot = this._gatheredPaperSnapshot;
        return paper && paper.identity === snapshot?.identity && paper.graded === snapshot.graded &&
            (!paper.graded || (this._reviewSource(paper) && snapshot.original === paper.answer.scoring));
    },

    _matches(paper, filled) {
        return paper && paper.graded === filled.graded && paper.identity === filled.identity && paper.input === filled.input &&
            paper.answer === filled.answer && paper.max === filled.max && paper.step === filled.step &&
            paper.input.value.trim() !== '' && Number(paper.input.value) === filled.score &&
            paper.answer.scoring === filled.score;
    },

    async fillScores(scores) {
        this._filled = null;
        this.lastFillError = '请核对当前答卷和分数，确认后再批改。';
        const paper = this._paper(), score = scores?.[0];
        if (!this._canRead(paper) || this._saving || scores?.length !== 1 ||
            (!paper.graded && (paper.input.value.trim() || paper.answer.scoring !== '')) ||
            !Number.isFinite(score) || score < 0 || score > paper.max || !Number.isInteger(score / paper.step)) return false;
        const { identity, input, answer, max, step } = paper;
        const filled = { identity, input, answer, max, step, score, graded: paper.graded };
        if (paper.graded) {
            // 等教师确认后才将建议分写入原站。
            this._filled = { ...filled, originalRow: this._reviewSource(paper) };
            this.lastFillError = '';
            return true;
        }
        return this._writeScore(filled);
    },

    async _writeScore(filled) {
        const { input, score } = filled;
        // 分值按钮可能触发自动提交。通过原站输入框同步总分，回读成功后才可提交。
        const page = this._page();
        Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, 'value').set.call(input, String(score));
        input.dispatchEvent(new page.Event('input', { bubbles: true }));
        await abortableGradingDelay(80, window.aiGradingState?.abortController?.signal);
        if (!this._matches(this._paper(), filled)) return false;
        if (!filled.graded) this._filled = filled;
        this.lastFillError = '';
        return true;
    },

    _confirmSave({ vm, topic, answer, identity, task }, score, before, remaining) {
        // 平台同时更新已阅和剩余份数，原卷得分与两项进度都吻合才确认保存。
        if (vm.isSubmiting || answer.status !== 1 || answer.isProblem !== 0 || answer.scoring !== score ||
            topic.markedNum !== before + 1 || topic.markingNum !== remaining - 1) return false;
        this._submitted = { identity, student: answer.studentId, task: task.key };
        this._completed = topic.markingNum === 0;
        this.lastSubmitError = '';
        return true;
    },

    async submitGrade(guard = {}) {
        const filled = this._filled;
        this._filled = null;
        this.lastSubmitError = '请核对当前答卷和得分后再提交。';
        if (!filled || this._saving || guard.signal?.aborted) return false;
        await guard.verify?.();
        const paper = this._paper();
        if (!paper || guard.signal?.aborted || guard.isCurrent?.() === false) return false;
        const { vm, topic, input, task, automatic, panel } = paper;
        const list = vm.topicStudentList, index = vm.topicStudentListIndex;
        this._reviewSaved = false;
        if (filled.graded) {
            if ((guard.confirmedByUser !== true && this._reviewApprovalTask !== task.key) ||
                !this._canRead(paper) || paper.answer !== filled.answer ||
                input !== filled.input || paper.max !== filled.max || paper.step !== filled.step ||
                this._reviewSource(paper) !== filled.originalRow) return false;
        } else if (!this._matches(paper, filled)) return false;
        const before = topic.markedNum, remaining = topic.markingNum;
        const button = panel.querySelector('button.correct-submit.is-jdt');
        if (!Number.isInteger(before) || !Number.isInteger(remaining) || before < 0 || remaining < (filled.graded ? 0 : 1) ||
            (!automatic.checked && (!MarkingPaper.visible(button) || button.disabled ||
                button.getAttribute('aria-disabled') === 'true' || button.textContent.trim() !== '提交'))) return false;
        this.lastSubmitError = '平台尚未确认保存，请先核对这份答卷的得分。';
        this._saving = true;
        this._completed = false;
        try {
            if (filled.graded && (!await this._writeScore(filled) || guard.signal?.aborted ||
                guard.isCurrent?.() === false || list[index]?.[0] !== filled.originalRow ||
                vm.topicStudentList !== list || vm.topicStudentListIndex !== index)) return false;
            if (automatic.checked) input.dispatchEvent(new (this._page().KeyboardEvent)('keydown',
                { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13 }));
            else button.click();
            for (let i = 0; i < 120; i++) {
                if (guard.signal?.aborted || task.key !== this.getTaskIdentifier()) return false;
                if (filled.graded) {
                    // 回评份数不变，保存成功后平台会替换这份答卷的副本。
                    const saved = list[index]?.[0];
                    if (!vm.isSubmiting && saved && saved !== filled.originalRow && saved.status === 1 &&
                        saved.sptrId === filled.answer.sptrId && saved.studentId === filled.answer.studentId &&
                        saved.topicId === filled.answer.topicId && saved.scoring === filled.score && saved.isProblem === 0) {
                        this._reviewApprovalTask = task.key;
                        this._submitted = { identity: filled.identity, student: filled.answer.studentId, task: task.key };
                        this._reviewSaved = true;
                        this.lastSubmitError = '';
                        return true;
                    }
                } else if (this._confirmSave(paper, filled.score, before, remaining)) return true;
                if (!vm.isSubmiting && i > 2) break;
                await abortableGradingDelay(100, guard.signal);
            }
            return false;
        } finally { this._saving = false; }
    },

    isGradingTaskComplete: SchcurAdapter.isGradingTaskComplete,

    async waitForNextPaper(oldUrl, context = {}) {
        const old = this._submitted;
        if (!old || this._completed || old.task !== this.getTaskIdentifier()) return false;
        return MarkingPaper.waitForChange(this, () => {
            const paper = this._paper();
            if (!paper || paper.identity === old.identity || paper.answer.studentId === old.student) return [];
            if (paper.graded) {
                if (!this._reviewSource(paper)) return [];
            } else if (paper.input.value.trim() || paper.answer.scoring !== '') return [];
            return paper.images.keys;
        }, context.paperWaitKeys || MarkingPaper.imageKeys([oldUrl]), context, 200, 12000);
    }
};

if (SchcurExamAdapter.shouldInitialize() && !window.__AI_MARKER_ADAPTER__) {
    window.__AI_MARKER_ADAPTER__ = SchcurExamAdapter;
}
