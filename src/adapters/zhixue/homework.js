// 智学网作业批改页的分数按钮会直接提交。
const ZhixueHomeworkAdapter = {
    id: 'zhixue',
    name: '智学网',
    iconUrl: 'https://www.zhixue.com/favicon.ico',
    scoreDetectionLabel: '读取当前题分值',
    urlPatterns: ['*://www.zhixue.com/*', '*://zhixue.com/*', '*://*.zhixue.com/*'],

    detectOnHashChange: true,

    isHomeworkApp() {
        return /^\/tfbwowbookweb\/?$/i.test(location.pathname);
    },

    _route() {
        if (!this.isHomeworkApp()) return null;
        const route = /^#\/(smarthw|pyjCorrect)\/?\?(.+)$/.exec(location.hash);
        if (!route) return null;
        const query = new URLSearchParams(route[2]);
        const hwId = query.get('hwId'), classId = query.get('classId');
        return hwId && classId ? { hwId, classId, pyj: route[1] === 'pyjCorrect' } : null;
    },

    shouldInitialize() {
        return !!this._route();
    },

    isMarkingPage() {
        return this.shouldInitialize() && !!document.querySelector('.smart-hw-container');
    },

    async detectMarkingPage() {
        for (let i = 0; i < 50 && this.shouldInitialize(); i++) {
            if (this.isMarkingPage()) {
                if (this._route().pyj) this._positionControls();
                return true;
            }
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return false;
    },

    _positionControls() {
        if (document.getElementById('ai-zhixue-homework-position')) return;
        // 避让智学网底部换人栏，分数表按列宽分配空间。
        const style = document.createElement('style');
        style.id = 'ai-zhixue-homework-position';
        style.textContent = `
            body:has(.smart-hw-container .action-buttons) > :is(.ai-grade-btn, .ai-history-btn, .ai-settings-btn) {
                translate: 0 -36px;
            }
            #ai-grading-settings .scoring-table { table-layout: fixed; }
            #ai-grading-settings .scoring-table col:last-child { width: 52px !important; }
            #ai-grading-settings .scoring-table col:first-child { width: auto !important; }
            body:has(.smart-hw-container) > .toast-notification { top: 72px !important; }
            @media (max-width: 560px) {
                #ai-grading-settings .scoring-table :is(th, td) { padding-inline: 2px; }
                #ai-grading-settings .scoring-table input { padding-inline: 3px; }
                body:has(.smart-hw-container) > .toast-notification { top: auto !important; bottom: min(236px, 40vh) !important; }
                body:has(#ai-grading-settings.open) > .toast-notification { bottom: 88px !important; }
                body:has(> .toast-notification.show) #ai-grading-settings.open .settings-body { padding-bottom: 72px !important; }
            }`;
        document.head.appendChild(style);
    },

    _view() {
        const route = this._route();
        if (!route) return null;
        const page = typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
        const root = page.document.querySelector('.smart-hw-container');
        const view = root?.__vue__;
        if (!route.pyj) return view?.$options?.name === 'ShuzhiCorrect' ? view : null;
        if (!this._isPyj(view) || String(view.hwId) !== route.hwId || String(view.curClassId) !== route.classId) return null;
        return view;
    },

    _isPyj(view) {
        return view?.$options?.name === 'PyjCorrect';
    },

    getTaskIdentifier() {
        const view = this._view();
        const topicId = view?.curTopicItem?.childQuestionId;
        if (!view?.hwId || !view.curClassId || !topicId || view.wholeMode || view.scoreSettingMode) return '';
        return 'zhixue-homework:' + JSON.stringify([view.hwId, view.curClassId, topicId, view.curBlankId || '']);
    },

    getHomeworkContext(includeStudent) {
        const view = this._view();
        if (!view || !this.getTaskIdentifier() || (view.curBlankId && !this._isPyj(view))) return null;
        const group = view.curClassId;
        const current = view.classList?.find?.(item => String(item.classId) === String(group));
        const student = view.curStudentItem;
        return {
            assignment: view.hwId, group, title: view.hwTitle || view.hwName || view.homeworkName,
            questionId: view.curBlankId ? JSON.stringify([view.curTopicItem.childQuestionId, view.curBlankId])
                : view.curTopicItem.childQuestionId,
            question: this.getScoreInputs()[0]?.label,
            className: current?.className || view.curClassItem?.className || student?.className,
            ...(includeStudent && { studentName: student?.studentName || student?.name, studentId: student?.studentId })
        };
    },

    getGradingTaskIdentifier() {
        return this.getTaskIdentifier();
    },

    _scorePanel(view) {
        const sidebar = view?.$el.querySelector('.sidebar-right-container');
        return sidebar?.querySelector('.operation-panel') || sidebar;
    },

    getScoreInputs() {
        const view = this._view();
        const panel = this._scorePanel(view);
        const label = panel?.querySelector('.correct-tool-title span')?.textContent.trim();
        const pyj = this._isPyj(view);
        const maxScore = Number(pyj ? view.maxScore : view?.curTopicItem?.standardScore);
        if (pyj) {
            const shown = panel?.querySelector('.correct-tool-info .green')?.textContent.trim();
            if (!this.getTaskIdentifier() || view.scoreType !== 'MARK' || Number(shown) !== maxScore
                || (view.curBlankId && view.curBlankItem?.blankId !== view.curBlankId)) return [];
        }
        if (!view || (!pyj && view.curBlankId) || !label || !Number.isFinite(maxScore) || maxScore <= 0
            || !MarkingPaper.visible(panel.querySelector('button.green-btn'))
            || !MarkingPaper.visible(panel.querySelector('button.red-btn'))) return [];
        const interval = panel.querySelector('.score-interval-select input')?.value;
        const roundStep = Number(/^(\d+(?:\.\d+)?)\s*分$/.exec(interval || '')?.[1]);
        return [{ label, maxScore, roundStep: roundStep > 0 ? roundStep : undefined }];
    },

    getGradingStartError() {
        const view = this._view();
        if (view?.wholeMode) return '请在智学网页面顶部选择“单题”，再开始批改。';
        if (view?.scoreSettingMode) return '请先完成分数设置，再开始批改。';
        return '';
    },

    getScoreDetectionHint() {
        const error = this.getGradingStartError();
        if (error) return error;
        const view = this._view();
        const panel = this._scorePanel(view);
        if (panel?.querySelector('.score-box') && !panel.querySelector('button.green-btn')) {
            return '本题按答案选项计分，请切换到有分值按钮的题目。';
        }
        if (view?.curBlankId && !this._isPyj(view)) return '请切换到整题评分后再读取分值。';
        return '当前题目的评分区尚未就绪，请等待作业加载后重试。';
    },

    getQuestionContext() {
        const units = this.getScoreInputs();
        if (!units.length) return null;
        return { question: units[0].label, units };
    },

    _selection(view = this._view()) {
        const task = this.getTaskIdentifier();
        const studentId = view?.curStudentItem?.studentId;
        if (!studentId || !task) return null;
        if (this._isPyj(view)) {
            const scanImageId = view.curStudentItem.scanImageId;
            const questionId = view.curTopicItem.questionId;
            if (!scanImageId || !questionId) return null;
            return { view, task, studentId, scanImageId, questionId,
                identity: task + ':' + JSON.stringify([studentId, scanImageId, questionId]) };
        }
        return { view, task, studentId, identity: task + ':' + JSON.stringify(studentId) };
    },

    getSelectedPaperIdentity() {
        return this._selection()?.identity || null;
    },

    _paper(selection = this._selection()) {
        if (!selection || selection.view.loading || selection.view.correctLoading) return null;
        const source = selection.view.cutImageList;
        const elements = [...selection.view.$el.querySelectorAll('.question-viewer .image-wrapper img')]
            .filter(image => MarkingPaper.visible(image));
        if (!Array.isArray(source) || !source.length || elements.length !== source.length) return null;
        const urls = elements.map(image => image.currentSrc || image.src);
        if (!elements.every((image, index) => {
            const expected = MarkingPaper.imageKey(source[index]);
            return image.complete && image.naturalWidth > 0 && image.naturalHeight > 0
                && expected && expected === MarkingPaper.imageKey(urls[index]);
        })) return null;
        if (!this._isPyj(selection.view)) return { ...selection, urls };
        const view = selection.view;
        const blank = view.curBlankId ? view.curBlankItem : null;
        if (view.curBlankId && blank?.blankId !== view.curBlankId) return null;
        if (!blank && view.totalBlanks?.length) return null;
        const areas = (blank || view.curStudentItem).answerAreaPositions;
        // 同一原图可能包含多道题，只接受本题或当前空对应的原图坐标。
        if (!Array.isArray(areas) || !areas.length) return null;
        const crops = new Map();
        for (const area of areas) {
            const index = source.indexOf(area.topicImageUrl);
            if (index < 0) return null;
            const image = elements[index], url = urls[index];
            const x = Math.round(area.x ?? area.left), y = Math.round(area.y ?? area.top);
            const width = Math.round(area.width), height = Math.round(area.height);
            if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0
                || x + width > image.naturalWidth || y + height > image.naturalHeight) return null;
            if (!crops.has(url)) crops.set(url, { width: image.naturalWidth, height: image.naturalHeight, boxes: [] });
            crops.get(url).boxes.push({ x, y, width, height });
        }
        return { ...selection, urls: urls.filter(url => crops.has(url)), crops };
    },

    _scoreButton(target, score) {
        const unit = this.getScoreInputs()[0];
        if (!unit || !Number.isFinite(score) || score < 0 || score > unit.maxScore) return null;
        const panel = this._scorePanel(target.view);
        const selector = score === 0 ? 'button.red-btn'
            : score === unit.maxScore ? 'button.green-btn' : '.score-btn-group .score-btn';
        const matches = [...panel.querySelectorAll(selector)].filter(button => MarkingPaper.visible(button)
            && (score === 0 ? button.textContent.trim() === '零分'
                : score === unit.maxScore ? button.textContent.trim() === '满分' : Number(button.textContent.trim()) === score)
            && !button.matches(':disabled,[aria-disabled="true"],.disabled,.is-disabled'));
        return matches.length === 1 ? matches[0] : null;
    },

    async prepareGrading({ signal, verify } = {}) {
        this._filled = null;
        const deadline = Date.now() + 3000;
        for (;;) {
            verify?.();
            const view = this._view();
            const [unit] = this.getScoreInputs();
            if (!unit) {
                this.lastFillError = this.getScoreDetectionHint();
                const panel = this._scorePanel(view);
                if (view?.wholeMode || view?.scoreSettingMode || (view?.curBlankId && !this._isPyj(view))
                    || (panel?.querySelector('.score-box') && !panel.querySelector('button.green-btn'))) return false;
            } else {
                const selection = this._selection(view);
                if (!selection && !view.loading && !view.correctLoading && this.getTaskIdentifier()) {
                    this.lastFillError = '请先选择一份作业答卷';
                    return false;
                }
                if (view.topicSaving) {
                    this.lastFillError = '智学网仍在保存分数，请稍候';
                } else if (view.loading || view.correctLoading) {
                    this.lastFillError = '当前答卷图片尚未就绪，请核对图片后继续';
                } else if (view.canNotEdit) {
                    this.lastFillError = '当前答卷为只读，请选择可评分的答卷';
                    return false;
                } else if (!this._paper(selection)) {
                    this.lastFillError = this._isPyj(view) ? '请确认当前小题的作答区域已显示，再开始批改。'
                        : '当前答卷图片尚未就绪，请核对图片后继续';
                } else if (PresetManager.getMaxScore() !== unit.maxScore) {
                    this.lastFillError = '评分方案满分与作业题目不一致，请调整后继续';
                    return false;
                } else {
                    this.lastFillError = '';
                    return true;
                }
            }
            if (Date.now() >= deadline) return false;
            await abortableGradingDelay(150, signal);
        }
    },

    getPaperIdentity() {
        return this._paper()?.identity || null;
    },

    gatherAnswerImages() {
        return this._paper()?.urls || [];
    },

    async fetchImageAsBase64(url, signal, options) {
        const paper = this._paper();
        if (!paper?.urls.includes(url)) throw new Error('答卷已切换，请重新读取。');
        const data = await fetchImageAsBase64(url, signal, options);
        const crop = paper.crops?.get(url);
        if (!crop) return data;
        const image = new Image();
        image.src = 'data:image/jpeg;base64,' + data;
        await image.decode();
        if (signal?.aborted) throw new Error('用户主动暂停');
        const current = this._paper();
        if (current?.identity !== paper.identity || JSON.stringify(current.crops?.get(url)) !== JSON.stringify(crop)
            || image.naturalWidth !== crop.width || image.naturalHeight !== crop.height) {
            throw new Error('答题区域已变化，请重新读取。');
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(...crop.boxes.map(box => box.width));
        canvas.height = crop.boxes.reduce((sum, box) => sum + box.height, 0);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('无法截取当前题的作答区域。');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        let offset = 0;
        for (const { x, y, width, height } of crop.boxes) {
            ctx.drawImage(image, x, y, width, height, 0, offset, width, height);
            offset += height;
        }
        const result = canvas.toDataURL('image/jpeg', 0.97).split(',')[1];
        if (!result) throw new Error('无法截取当前题的作答区域。');
        return result;
    },

    fillScores(scores) {
        this._filled = null;
        this.lastFillError = '当前作业的给分区没有这一分值，请核对评分方案和平台的分值间隔';
        const target = this._paper();
        const score = Array.isArray(scores) && scores.length === 1 ? scores[0] : NaN;
        if (!target || target.view.canNotEdit || target.view.topicSaving || this._submitting
            || !this._scoreButton(target, score)) return false;
        this._filled = { identity: target.identity, score, maxScore: this.getScoreInputs()[0].maxScore };
        this.lastFillError = '';
        return true;
    },

    async submitGrade(guard = {}) {
        if (this._submitting || !this._filled) return false;
        const filled = this._filled;
        this._filled = null;
        this._submitting = true;
        this.lastSubmitError = '请在智学网核对这份作业的保存状态后继续';
        try {
            await guard.verify?.();
            const target = this._paper();
            if (guard.signal?.aborted || guard.isCurrent?.() === false || target?.identity !== filled.identity) return false;
            if (target.view.canNotEdit || target.view.topicSaving || this.getScoreInputs()[0]?.maxScore !== filled.maxScore) {
                guard.onNotDispatched?.();
                return false;
            }
            const button = this._scoreButton(target, filled.score);
            if (!button) {
                guard.onNotDispatched?.();
                return false;
            }
            const saved = await this._confirmSave(button, { ...target, score: filled.score }, guard);
            if (saved) this.lastSubmitError = '';
            return saved;
        } finally { this._submitting = false; }
    },

    _confirmSave(button, filled, guard) {
        const page = typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
        const proto = page.XMLHttpRequest?.prototype;
        if (!proto) return false;
        const originalOpen = proto.open, originalSend = proto.send;
        const pyj = this._isPyj(filled.view);
        const path = pyj ? '/api-dihw-marking/online/hw/marking/correct'
            : filled.view.isEhw ? '/api-dihw-marking/online/ehw/marking/modifyScore' : '/api-dihw-marking/online/sz/marking/modifyScore';
        const expected = pyj ? {
            hwId: filled.view.hwId, classId: filled.view.curClassId, studentId: filled.studentId,
            scanImageId: filled.scanImageId, questionId: filled.questionId,
            childQuestionId: filled.view.curTopicItem.childQuestionId, stuScore: filled.score,
        } : {
            homeworkId: filled.view.hwId, classId: filled.view.curClassId, studentId: filled.studentId,
            childQuestionId: filled.view.curTopicItem.childQuestionId, modifyScore: filled.score,
        };
        const blankId = pyj ? filled.view.curBlankId || '' : '';
        const candidates = new WeakSet();
        return new Promise(resolve => {
            let request, timer, done = false;
            function restore() {
                if (proto.open === open) proto.open = originalOpen;
                if (proto.send === send) proto.send = originalSend;
            }
            function finish(saved) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                restore();
                request?.removeEventListener('loadend', receipt);
                guard.signal?.removeEventListener('abort', cancelled);
                resolve(saved);
            }
            function cancelled() { finish(false); }
            function receipt() {
                try {
                    const response = request.responseType === 'json' ? request.response : JSON.parse(request.responseText);
                    finish(request.status >= 200 && request.status < 300 && String(response?.code) === '10000000');
                } catch (_) { cancelled(); }
            }
            function open(method, url, ...rest) {
                candidates.delete(this);
                try {
                    const target = new URL(url, page.location.href);
                    if (String(method).toUpperCase() === 'POST' && target.origin === 'https://pyj.zhixue.com'
                        && target.pathname === path) candidates.add(this);
                } catch (_) { /* 其他原站请求沿用自身行为。 */ }
                return originalOpen.call(this, method, url, ...rest);
            }
            function send(body) {
                if (candidates.has(this)) {
                    let data;
                    try { data = JSON.parse(body); } catch (_) {}
                    if (data && String(data.blankId ?? '') === String(blankId)
                        && Object.entries(expected).every(([key, value]) => String(data[key]) === String(value))) {
                        request = this;
                        clearTimeout(timer);
                        timer = setTimeout(cancelled, 30000);
                        restore();
                        this.addEventListener('loadend', receipt, { once: true });
                    }
                }
                try { return originalSend.call(this, body); }
                catch (error) { if (this === request) cancelled(); throw error; }
            }
            try {
                if (guard.signal?.aborted) return cancelled();
                timer = setTimeout(cancelled, 8000);
                guard.signal?.addEventListener('abort', cancelled, { once: true });
                proto.open = open;
                proto.send = send;
                button.click();
            } catch (_) { cancelled(); }
        });
    },

    async waitForNextPaper(_oldImageUrl, guard = {}) {
        if (!guard.taskId || !guard.paperId) return false;
        let candidate;
        for (let i = 0; i < 125; i++) {
            if (guard.signal?.aborted) return false;
            const task = this.getTaskIdentifier();
            if (task && task !== guard.taskId) return false;
            const paper = this._paper();
            const next = paper?.identity !== guard.paperId && paper?.task === guard.taskId ? paper.identity : null;
            if (next && next === candidate) return true;
            candidate = next;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return false;
    },
};
