// ========== 酷鱼网阅卷适配器 ==========
// jQuery 传统页面 + Canvas 答题卡（ems-imageview 插件），域名: www.kuyuu.cn
// 评阅页 URL: /read/read?schoolid=..&examgroup=..&examid=..&groupid=..&itemid=N
//
// 特点（均经控制台实测确认）：
// - 答题卡绘制在 canvas.ems-iv-img，跨域 tainted，toDataURL 不可用
//   真身是阿里云 OSS 图：ky-metacut.oss-cn-hangzhou.aliyuncs.com/{年}/{月}/{examid}/{试卷号}/{N}.jpg
//   取图走 Performance 资源条目 + 可见文本试卷号锁定，OSS 跨域需 GM_xmlhttpRequest 下载
// - 评分输入框在 #scorePanel 的「键」模式表格，带 scores 合法分数表属性
// - 键/鼠/批 三种打分模式，填分前确保「键」模式激活
// - 提交按钮 a[btntype="submit"]，另有满分/零分快捷按钮

const KuyuuAdapter = {
    name: '酷鱼网',
    id: 'kuyuu',
    urlPatterns: ['*://www.kuyuu.cn/*', '*://kuyuu.cn/*'],
    iconUrl: '',

    shouldInitialize() {
        return window.location.hostname.includes('kuyuu.cn');
    },

    isMarkingPage() {
        return /\/read\/read/i.test(window.location.pathname);
    },

    async detectMarkingPage() {
        if (!this.isMarkingPage()) {
            console.log('[酷鱼网] 当前不在评阅页面 (pathname:', window.location.pathname, ')');
            return false;
        }
        console.log('[酷鱼网] 开始检测批改页面...');
        try {
            const result = await Promise.race([
                waitForElement(KUYUU_SELECTORS.PAGE_DETECT_SCORE_PANEL).then(() => 'score-panel'),
                waitForElement(KUYUU_SELECTORS.ANSWER_CANVAS).then(() => 'canvas'),
            ]).catch(() => null);

            if (result) {
                console.log(`[酷鱼网] 检测到批改页面元素: ${result}`);
                return true;
            }

            // 兜底检测
            await new Promise(resolve => setTimeout(resolve, 2000));
            const hasPanel = document.querySelector(KUYUU_SELECTORS.PAGE_DETECT_SCORE_PANEL);
            const hasCanvas = document.querySelector(KUYUU_SELECTORS.ANSWER_CANVAS);
            const detected = !!(hasPanel && hasCanvas);
            console.log(`[酷鱼网] 兜底检测 - 评分面板: ${!!hasPanel}, Canvas: ${!!hasCanvas}, 最终: ${detected}`);
            return detected;
        } catch (error) {
            console.error('[酷鱼网] detectMarkingPage 异常:', error);
            return false;
        }
    },

    /**
     * 任务标识：取 URL 中稳定的 examid + itemid（避免 schoolid 等每次都可能变化的参数干扰）
     * 同一题目返回相同值，换题（itemid 变化）返回不同值
     */
    questionContextOptional: true,

    getQuestionContext() {
        const task = new URLSearchParams(window.location.search);
        if (!task.get('itemid')) return null;
        const units = this.getScoreInputs(true).map(({ element }) => {
            const label = element.closest('tr')?.querySelector(KUYUU_SELECTORS.MAX_SCORE_CELL)?.textContent;
            const options = (element.getAttribute('scores') || '').split(',').map(value => value.trim())
                .filter(value => /^\d+(?:\.\d+)?$/.test(value)).map(Number);
            const maxScore = label?.match(/(?:^|[（(\s])\s*(\d+(?:\.\d+)?)\s*分/)?.[1] || Math.max(0, ...options);
            return { label, maxScore };
        });
        return nativeQuestionContext(units, this.getTaskIdentifier());
    },

    getTaskIdentifier() {
        const params = new URLSearchParams(window.location.search);
        const examid = params.get('examid') || '';
        const itemid = params.get('itemid') || '';
        return `kuyuu:${examid}:${itemid}`;
    },

    /**
     * 获取当前试卷号（页脚 #infoTasktype，文本形如「正常卷：5580018」）
     * 实测确认这是当前卷的权威来源，比整页文本匹配更精准
     */
    _getCurrentPaperId() {
        const el = document.querySelector(KUYUU_SELECTORS.TASK_PAPER_ID);
        if (!el) return null;
        const m = (el.textContent || '').match(/(\d+)/);
        return m ? m[1] : null;
    },

    getPaperIdentity() {
        return this._getCurrentPaperId();
    },

    /**
     * 获取答题卡图片。
     * 实测结论（勿再改回猜测路径）：
     * - canvas.ems-iv-img 跨域 tainted，toDataURL 不可用
     * - 页面无答题卡 <img> 标签（只有 logo/二维码），img 策略无效
     * - 答题卡真身在阿里云 OSS: ky-metacut.oss-cn-hangzhou.aliyuncs.com/{年}/{月}/{examid}/{试卷号}/{N}.jpg
     * - 试卷会预加载多张（如 5580018~5580021），当前卷试卷号在页脚 #infoTasktype（如「正常卷：5580018」）
     * - OSS 直接 fetch 被 CORS 拦截，必须走 GM_xmlhttpRequest（fetchImageAsBase64）
     *
     * 策略：Performance 资源条目拿 OSS URL → 用页脚试卷号锁定当前卷
     */
    async gatherAnswerImages() {
        console.log('[酷鱼网] 开始获取答题卡图片...');

        // 1. 从 Performance 资源条目收集 OSS 答题卡 URL
        //    URL 带缓存穿透参数 ?_=xxx（每次加载不同），去重必须按路径、忽略 query
        const byPath = new Map(); // 归一化路径 -> 原始 URL
        try {
            const entries = performance.getEntriesByType('resource');
            for (const e of entries) {
                const name = e.name || '';
                if (!name.includes('ky-metacut')) continue;
                if (!/\.(png|jpe?g|gif|webp|bmp)(\?|$)/i.test(name)) continue;
                const path = name.split('?')[0]; // 归一化：去掉 cachebuster
                if (!byPath.has(path)) byPath.set(path, name);
            }
        } catch (e) {
            console.warn('[酷鱼网] Performance API 读取失败:', e);
        }

        if (!byPath.size) {
            console.warn('[酷鱼网] 未在 Performance 资源中找到 OSS 答题卡图片');
            return [];
        }
        console.log(`[酷鱼网] Performance 中找到 ${byPath.size} 张 OSS 候选图（已按路径去重）`);

        // 2. 页脚 #infoTasktype 取当前试卷号
        const paperId = this._getCurrentPaperId();
        if (!paperId) {
            console.warn('[酷鱼网] 未读到页脚试卷号 (#infoTasktype)，无法定位当前卷，拒绝猜测');
            return [];
        }
        console.log(`[酷鱼网] 当前试卷号: ${paperId}`);

        // 3. 用试卷号匹配，按图片序号排序（一张卷可能切成 N.jpg 多张，供 AI 顺序阅读）
        const matched = [...byPath.entries()]
            .filter(([path]) => {
                const m = path.match(/ky-metacut[^]*?\/(\d{6,})\/(\d+)\.(?:png|jpe?g|gif|webp|bmp)/i);
                return m && m[1] === paperId;
            })
            .sort((a, b) => {
                const na = parseInt((a[0].match(/\/(\d+)\.(?:png|jpe?g|gif|webp|bmp)/i) || [])[1] || '0', 10);
                const nb = parseInt((b[0].match(/\/(\d+)\.(?:png|jpe?g|gif|webp|bmp)/i) || [])[1] || '0', 10);
                return na - nb;
            })
            .map(([, url]) => url);

        if (matched.length) {
            console.log(`[酷鱼网] 锁定当前试卷图片 ${matched.length} 张（归一化路径）:`);
            matched.forEach((u, i) => console.log(`  [${i + 1}] ${u.split('?')[0]}`));
            return matched;
        }

        // 4. 匹配不到不猜测——宁可不取图，也不批错卷
        console.warn(`[酷鱼网] OSS 中未找到试卷 ${paperId} 的图片，拒绝猜测。候选路径:`,
            [...byPath.keys()].map(p => p.substring(p.lastIndexOf('/') - 12)));
        return [];
    },

    /**
     * 分数输入框：#scorePanel 键模式表格的 input[type=text]
     * maxScore 从 td.first-td 文本「xxx (15分)」提取
     */
    getScoreInputs(quiet = false) {
        const inputEls = Array.from(document.querySelectorAll(KUYUU_SELECTORS.SCORE_INPUT));
        const inputs = [];

        inputEls.forEach((el, i) => {
            let maxScore = 0;

            // 从同一行的 td.first-td 提取满分，格式: "18/20/21  (15分)"
            const row = el.closest('tr');
            const maxScoreCell = row ? row.querySelector(KUYUU_SELECTORS.MAX_SCORE_CELL) : null;
            if (maxScoreCell) {
                const match = maxScoreCell.textContent.match(/(\d+)\s*分/);
                if (match) maxScore = parseInt(match[1], 10) || 0;
            }

            // 兜底：从 input 的 scores 属性取最大合法分数
            if (!maxScore && el.getAttribute('scores')) {
                const scoreNums = el.getAttribute('scores')
                    .split(',')
                    .map(s => parseInt(s, 10))
                    .filter(n => !isNaN(n));
                if (scoreNums.length) maxScore = Math.max(...scoreNums);
            }

            // 小题标签：first-td 的题号部分
            let label = `第${i + 1}题`;
            if (maxScoreCell) {
                const text = maxScoreCell.textContent.trim().replace(/\s+/g, ' ');
                if (text) label = text;
            }

            inputs.push({ element: el, label, index: i, maxScore });
        });

        if (!quiet) console.log(`[酷鱼网] 找到 ${inputs.length} 个分数输入框`, inputs.map(x => `${x.label} 满分${x.maxScore}`));
        return inputs;
    },

    _beginScoreAction(guard) {
        const paperId = this.getPaperIdentity();
        const taskId = this.getTaskIdentifier();
        const params = new URLSearchParams(window.location.search);
        const state = window.aiGradingState;
        const run = state?.activeRun;
        const signal = state?.abortController?.signal;
        const hasTarget = !!(paperId && params.get('examid') && params.get('itemid'));
        const ownership = {};
        let invalidated = false;
        const sameTask = () => hasTarget && this._scoreAction === ownership && this.isMarkingPage() &&
            window.aiGradingState === state && state?.activeRun === run && !state?.isPaused &&
            !signal?.aborted && !guard?.signal?.aborted && this.getTaskIdentifier() === taskId;
        const action = {
            isCurrent: () => {
                invalidated ||= !sameTask() || this.getPaperIdentity() !== paperId || guard?.isCurrent?.() === false;
                return !invalidated;
            },
            canConfirm: () => action.isCurrent() && (!state?.countdownPaused || guard?.confirmedByUser === true),
            hasAdvanced: () => {
                const currentPaper = this.getPaperIdentity();
                return sameTask() && !!currentPaper && currentPaper !== paperId;
            },
            verify: () => guard?.verify?.()
        };
        this._scoreAction = ownership;
        return action;
    },

    fillScores(scores, guard) {
        const action = this._beginScoreAction(guard);
        if (!action.isCurrent() || !Array.isArray(scores) || !scores.length) return false;

        // 切换模式可能重绘打分表格，校验和写入使用切换后的同一组输入框。
        this._ensureKeyboardMode();
        if (!action.isCurrent()) return false;
        const inputs = this.getScoreInputs();
        if (scores.length !== inputs.length || Array.from(scores).some(score => !Number.isFinite(score) || score < 0) ||
            inputs.some(({ element }) => !element.isConnected || element.disabled || element.readOnly)) {
            console.warn('[酷鱼网] 分数与当前输入框不匹配，已停止填分');
            return false;
        }

        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        for (let i = 0; i < inputs.length; i++) {
            const input = inputs[i].element;
            const canWrite = () => action.isCurrent() && input.isConnected && !input.disabled && !input.readOnly;
            if (!canWrite()) return false;
            setter.call(input, scores[i]);

            // 页面会在输入事件中同步更新评分状态，逐次确认原卷与输入框仍有效。
            for (const type of ['input', 'change', 'blur', 'keyup']) {
                if (!canWrite()) return false;
                const EventType = type === 'keyup' ? KeyboardEvent : Event;
                input.dispatchEvent(new EventType(type, { bubbles: true }));
            }
        }
        if (!action.isCurrent()) return false;

        console.log(`[酷鱼网] 填入 ${inputs.length} 个分数`);
        this._autoConfirmScoreDialog(action);
        return true;
    },

    /**
     * 自动处理「分数确认」弹窗（实测结构）：
     *   <div class="plg-dialog">…<button key="ok" default="true">确定</button>…</div>
     * 弹窗可能在填分后或提交后出现，延迟不定，故多次重试。
     * 只点确定（key="ok"），绝不动取消（key="cancel"）。
     */
    async _autoConfirmScoreDialog(action) {
        const confirmed = new WeakSet();
        let awaitingConfirmation = false;
        const readButtons = () => Array.from(document.querySelectorAll('.plg-dialog button[key="ok"]'))
            .filter(button => button.isConnected && button.offsetParent !== null &&
                button.checkVisibility?.({ visibilityProperty: true }) !== false);

        // 保留原站延迟弹窗的观察窗口，也给连锁弹窗一次复查机会。
        for (const delay of [150, 250, 400, 700, 300]) {
            await new Promise(resolve => setTimeout(resolve, delay));
            if (!action.canConfirm()) return action.hasAdvanced();
            const buttons = readButtons();
            const unconfirmed = buttons.filter(button => !confirmed.has(button));
            if (!unconfirmed.length) continue;
            awaitingConfirmation = true;
            const [button] = unconfirmed;
            if (buttons.length !== 1 || button.disabled) continue;
            try {
                if (await action.verify() === false) continue;
            } catch (_) {
                continue;
            }
            if (!action.canConfirm()) return action.hasAdvanced();
            const currentButtons = readButtons();
            if (currentButtons.length !== 1 || currentButtons[0] !== button || button.disabled) continue;
            console.log('[酷鱼网] 检测到分数确认弹窗，自动点击确定');
            button.click();
            confirmed.add(button);
            awaitingConfirmation = false;
        }
        return action.hasAdvanced() || (action.canConfirm() && !awaitingConfirmation);
    },

    async submitGrade(guard) {
        const action = this._beginScoreAction(guard);
        if (!action.canConfirm()) return false;
        const btn = document.querySelector(KUYUU_SELECTORS.SUBMIT_BUTTON);
        if (!btn || !btn.isConnected || btn.disabled || btn.offsetParent === null) {
            console.warn('[酷鱼网] 未找到提交按钮');
            return false;
        }
        btn.click();
        console.log('[酷鱼网] 点击提交按钮');

        // 确认窗口结束后再允许主流程计入进度，避免达到份数上限后提前暂停。
        return this._autoConfirmScoreDialog(action);
    },

    async waitForNextPaper(_oldImageUrl, { paperId, taskId, signal } = {}) {
        const timeout = 30000;
        const interval = 500;
        const startTime = Date.now();
        const oldPaperId = paperId || this.getPaperIdentity();
        const oldTaskId = taskId || this.getTaskIdentifier();

        while (!signal?.aborted && Date.now() - startTime < timeout) {
            // 优先：页脚试卷号变化（实测权威切卷信号）
            const newPaperId = this._getCurrentPaperId();
            if (oldPaperId && newPaperId && newPaperId !== oldPaperId) {
                console.log(`[酷鱼网] 试卷号变化 ${oldPaperId} → ${newPaperId}，进入下一份`);
                return true;
            }

            // 次选：任务标识变化（URL itemid 变化 → 换题）
            if (this.getTaskIdentifier() !== oldTaskId) {
                console.log('[酷鱼网] 检测到任务标识变化，进入下一题');
                return true;
            }

            await new Promise(r => setTimeout(r, interval));
        }

        console.warn('[酷鱼网] 等待下一份答卷超时');
        return false;
    },

    detectSubQuestions() {
        return [];
    },

    isRegradeMode() {
        const bodyText = document.body.innerText || '';
        return bodyText.includes('回评');
    },

    /** 确保「键」打分模式激活 */
    _ensureKeyboardMode() {
        const keyMode = document.querySelector(KUYUU_SELECTORS.KEYBOARD_MODE);
        if (keyMode && !keyMode.classList.contains('key-active')) {
            keyMode.click();
            console.log('[酷鱼网] 切换到键盘打分模式');
        }
    },

    fetchImageAsBase64(url) {
        // 走核心层的 GM_xmlhttpRequest 下载（可绕过 CORS），带重试
        return fetchImageAsBase64(url);
    },

};

// 注册适配器
if (KuyuuAdapter.shouldInitialize()) {
    window.__AI_MARKER_ADAPTER__ = KuyuuAdapter;
    console.log('[酷鱼网] 适配器已注册');
}
