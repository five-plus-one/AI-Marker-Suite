// ========== 光大阅卷适配器 ==========

// 图片池：密号(mh) → 图片URL 的映射
// getDdb API 返回多份试卷，每份有 mh 和 imageData.vUrl
// 通过页面上显示的"密号"精确匹配当前试卷的图片
let _guangdaImagePool = {};

// XHR 拦截器：不限制域名，只处理 getDdb 相关请求
// 这样可以支持各种部署地址（如 http://202.104.21.72:40002/#/）
{
    const _guangdaOrigOpen = XMLHttpRequest.prototype.open;
    const _guangdaOrigSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function(method, url, ...args) {
        this._guangdaUrl = url;
        return _guangdaOrigOpen.call(this, method, url, ...args);
    };

    XMLHttpRequest.prototype.send = function(...args) {
        this.addEventListener('load', function() {
            try {
                const url = this._guangdaUrl || '';
                if (url.includes('getDdb') || url.includes('getDdbByNext')) {
                    const response = JSON.parse(this.responseText);
                    const vKs = response?.result?.vKs;

                    if (vKs && vKs.length > 0) {
                        // 将所有 vKs 中的试卷信息存入图片池
                        vKs.forEach(paper => {
                            const mh = paper?.mh;
                            const vUrl = paper?.imageData?.vUrl;
                            if (mh && vUrl && vUrl.length > 0) {
                                const validUrl = vUrl.find(u => u && (u.startsWith('http://') || u.startsWith('https://')));
                                if (validUrl) {
                                    _guangdaImagePool[mh] = validUrl;
                                }
                            }
                        });
                        const poolSize = Object.keys(_guangdaImagePool).length;
                        console.log(`🎯 [API拦截] 更新图片池，共 ${poolSize} 份试卷`);
                        // 打印当前池中的密号
                        Object.keys(_guangdaImagePool).forEach((mh, i) => {
                            console.log(`  📋 密号${i + 1}: ${mh}`);
                        });
                    }
                }
            } catch (e) {
                // 忽略解析错误
            }
        });
        return _guangdaOrigSend.call(this, ...args);
    };
}

const GuangdaAdapter = {
    name: '光大阅卷',
    id: 'guangda',
    urlPatterns: GUANGDA_URL_PATTERNS,
    iconUrl: 'https://pj.yixx.cn/njs_2006/images/yuejuan.ico',

    shouldInitialize() {
        return GUANGDA_HOSTS.includes(window.location.hostname);
    },

    // 快速页面检查（不等待 DOM），用于 URL 变化监听器
    // 严格匹配：只在 /#/painter 路径下激活
    isMarkingPage() {
        const hash = window.location.hash;
        // 精确匹配 /painter 路径，排除其他如 /jdEntry、/list 等
        return hash === '#/painter' || hash.startsWith('#/painter?') || hash.startsWith('#/painter/');
    },

    async detectMarkingPage() {
        // 光大阅卷是 SPA，先检查 hash 路径是否为阅卷页面
        const hash = window.location.hash;
        // 精确匹配 /painter 路径
        const isPainterPage = hash === '#/painter' || hash.startsWith('#/painter?') || hash.startsWith('#/painter/');

        if (!isPainterPage) {
            console.log('🔎 [诊断] 光大阅卷 — 当前不在阅卷页面 (hash:', hash, ')');
            return false;
        }

        console.log('🔎 [诊断] 光大阅卷 — 开始检测批改页面...');
        try {
            // 等待关键元素出现（缩短超时时间）
            const result = await Promise.race([
                waitForElement(GUANGDA_SELECTORS.PAGE_DETECT_CANVAS, 5000).then(() => 'canvas'),
                waitForElement(GUANGDA_SELECTORS.PAGE_DETECT_SCORE, 5000).then(() => 'score-item'),
                waitForElement(GUANGDA_SELECTORS.PAGE_DETECT_SUBMIT, 5000).then(() => 'submit-btn'),
            ]).catch(() => null);

            if (result) {
                console.log(`✅ [诊断] 检测到批改页面元素: ${result}`);
                return true;
            }

            // 兜底检测（缩短等待时间）
            await new Promise(resolve => setTimeout(resolve, 1000));
            const hasCanvas = document.querySelector(GUANGDA_SELECTORS.ANSWER_CANVAS);
            const hasScore = document.querySelector(GUANGDA_SELECTORS.SCORE_ITEM);
            const hasBtn = document.querySelector(GUANGDA_SELECTORS.SUBMIT_BUTTON);
            const detected = !!(hasCanvas && hasScore && hasBtn);
            console.log(`🔎 [诊断] 兜底检测 — Canvas: ${!!hasCanvas}, 分数项: ${!!hasScore}, 提交: ${hasBtn}, 最终: ${detected}`);
            return detected;
        } catch (error) {
            console.error('❌ [诊断] detectMarkingPage 异常:', error);
            return false;
        }
    },

    questionContextOptional: true,

    getQuestionContext() {
        const title = document.querySelector(GUANGDA_SELECTORS.QUESTION_INFO)?.textContent?.match(/第\s*[\d０-９]+(?:[.．、-][\d０-９]+)*\s*题/)?.[0];
        const units = this.getScoreInputs().map(({ element, maxScore }, index, fields) => ({
            label: element.querySelector(GUANGDA_SELECTORS.SUB_QUESTION_LABEL)?.textContent
                || (fields.length === 1 ? title : ''),
            maxScore
        }));
        return nativeQuestionContext(units, title || undefined);
    },

    getTaskIdentifier() {
        // 光大阅卷是 SPA，使用 hash 路径
        // URL 格式: https://pj.yixx.cn/njs_2006/#/painter
        const url = new URL(window.location.href);
        const hash = url.hash;
        // 尝试从 painter 组件获取当前题目索引
        const painterEl = document.querySelector('#painter');
        const painterVm = painterEl?.closest('[data-v-]')?.__vue__;
        let questionIndex = '';
        if (painterVm) {
            // 尝试获取当前题目标识
            const data = painterVm.$data || {};
            questionIndex = data.currentKs || data.clickIndex || '';
        }
        return `guangda_${hash}_${questionIndex}`;
    },

    // 从 DOM 读取当前显示的密号（如 "1588-1-4"）
    _getCurrentMh() {
        // 查找包含"密号"文字的 label 元素
        const labels = document.querySelectorAll('.jl label, .hp-header label, label');
        for (const label of labels) {
            const text = label.textContent.trim();
            if (text.includes('密号')) {
                const match = text.match(/密号[：:]\s*(.+)/);
                if (match) {
                    return match[1].trim();
                }
            }
        }
        return '';
    },

    async gatherAnswerImages() {
        console.log('🖼️ [诊断] 光大阅卷 — 开始获取答题卡图片...');

        const startTime = Date.now();
        const maxWait = 8000;

        // 等待图片池中有当前密号的数据（最多 8 秒）
        while (Date.now() - startTime < maxWait) {
            const imageUrls = this._getImageUrlsFromPool();
            if (imageUrls.length > 0) {
                return imageUrls;
            }
            await new Promise(r => setTimeout(r, 300));
        }

        // 超时：尝试用 performance API 回退
        console.warn('⚠️ [诊断] 等待图片池超时，尝试回退方案');
        const perfUrls = this._getImageUrlsFromPerformance();
        if (perfUrls.length > 0) {
            console.log(`🖼️ [诊断] 从 performance 回退找到 ${perfUrls.length} 张图片`);
            return perfUrls;
        }

        console.warn('⚠️ [诊断] 未找到答题卡图片');
        return [];
    },

    // 从图片池中获取当前密号对应的图片
    _getImageUrlsFromPool() {
        const mh = this._getCurrentMh();
        if (!mh) {
            console.log('🖼️ [诊断] 未找到当前密号');
            return [];
        }

        const url = _guangdaImagePool[mh];
        if (url) {
            console.log(`🖼️ [诊断] 从图片池找到密号 ${mh} 的图片`);
            console.log(`  📷 图片: ${url.substring(0, 80)}...`);
            return [url];
        }

        return [];
    },

    // 从 performance API 获取图片 URL（备用方案，取最新一张）
    _getImageUrlsFromPerformance() {
        const entries = performance.getEntriesByType('resource');
        const imageUrls = entries
            .filter(e => e.initiatorType === 'img' || e.name.includes('.jpg') || e.name.includes('.png'))
            .filter(e => e.name.includes('rescenter') || e.name.includes('markpic'))
            .map(e => e.name);

        const uniqueUrls = [...new Set(imageUrls)].filter(url =>
            url.includes('.jpg') || url.includes('.png')
        );

        if (uniqueUrls.length > 0) {
            // 只返回最新的 1 张图片（避免预加载图片干扰）
            const latestUrl = uniqueUrls[uniqueUrls.length - 1];
            console.log(`🖼️ [诊断] 从 performance 找到 ${uniqueUrls.length} 张图片，使用最新的 1 张`);
            console.log(`  📷 图片: ${latestUrl.substring(0, 80)}...`);
            return [latestUrl];
        }

        return [];
    },

    async fetchImageAsBase64(url) {
        // 如果已经是 data URL，直接提取 base64
        if (url.startsWith('data:')) {
            return url.split(',')[1];
        }

        // 否则使用通用的下载方法
        return fetchImageAsBase64(url);
    },

    // legacy fillScore/_fillSubScores 已清理（X02 批，strict-a P2-2）：core 恒优先 fillScores
    // （main.js:491-502 / ui-submit-dialog.js:13-18），旧接口链不可达；_fillSubScores 的
    // `successCount > 0` 半成功谓词是 38 适配器唯一残留，随链移除。
    // _fillSingleScore/_fillSingleScoreInContainer/_fillScoreViaComponent 为同链遗留辅助，暂留待复用。

    // 填入单个分数（没有小题结构时）
    _fillSingleScore(score) {
        const scoreItems = document.querySelectorAll(GUANGDA_SELECTORS.SCORE_ITEM);
        console.log(`📝 [诊断] 找到 ${scoreItems.length} 个分数选项`);

        // 查找匹配的分数项
        let targetItem = null;
        for (const item of scoreItems) {
            const scoreText = item.textContent.trim();
            if (scoreText === String(score)) {
                targetItem = item;
                break;
            }
        }

        if (targetItem) {
            targetItem.click();
            console.log(`✅ [诊断] 已点击分数: ${score}`);
            return true;
        }

        console.log('📝 [诊断] 未找到匹配分数项，尝试调用组件方法...');
        return this._fillScoreViaComponent(score);
    },

    // 在指定小题容器中填入分数
    _fillSingleScoreInContainer(score, container) {
        if (!container) {
            console.warn('⚠️ [诊断] 小题容器不存在');
            return false;
        }

        // 获取该容器中的分数选项
        const scoreItems = container.querySelectorAll('.scores li');
        console.log(`📝 [诊断] 该小题有 ${scoreItems.length} 个分数选项`);

        // 查找匹配的分数项
        let targetItem = null;
        for (const item of scoreItems) {
            const scoreText = item.textContent.trim();
            if (scoreText === String(score)) {
                targetItem = item;
                break;
            }
        }

        if (targetItem) {
            targetItem.click();
            console.log(`✅ [诊断] 已点击分数: ${score}`);
            return true;
        }

        console.warn(`⚠️ [诊断] 未找到分数 ${score} 对应的选项`);
        return false;
    },

    // 通过 Vue 组件方法填入分数
    _fillScoreViaComponent(score) {
        try {
            // 查找 painter 组件实例
            const painterEl = document.querySelector('#painter');
            const painterVm = painterEl?.closest('[data-v-]')?.__vue__;

            if (painterVm) {
                // 尝试调用 clickSingleScore 方法
                if (typeof painterVm.clickSingleScore === 'function') {
                    painterVm.clickSingleScore(score);
                    console.log(`✅ [诊断] 通过组件方法 clickSingleScore(${score}) 填入分数`);
                    return true;
                }

                // 尝试直接设置当前分数
                if ('currentScoreIndex' in painterVm.$data) {
                    painterVm.currentScoreIndex = score;
                    console.log(`✅ [诊断] 通过设置 currentScoreIndex = ${score} 填入分数`);
                    return true;
                }
            }
        } catch (e) {
            console.error('❌ [诊断] 组件方法填入分数失败:', e);
        }

        console.warn('⚠️ [诊断] 无法填入分数');
        return false;
    },

    submitGrade(guard) {
        if (guard && !guard.isCurrent()) return false;
        console.log('📤 [诊断] 光大阅卷 — 开始提交分数...');

        // 查找"提交分数"按钮
        const submitBtn = document.querySelector(GUANGDA_SELECTORS.SUBMIT_BUTTON);
        if (submitBtn) {
            console.log('✅ [诊断] 找到提交按钮，点击中...');
            submitBtn.click();

            // 等待并处理"给分详情"二次确认弹窗
            this._handleConfirmDialog(guard);

            return true;
        }

        // 备选：查找包含"提交"文字的按钮
        const allButtons = document.querySelectorAll('button, span');
        for (const btn of allButtons) {
            if (btn.textContent.trim().includes('提交分数')) {
                console.log('✅ [诊断] 找到包含"提交分数"的按钮，点击中...');
                btn.click();
                this._handleConfirmDialog(guard);
                return true;
            }
        }

        // 尝试调用组件方法
        try {
            const painterEl = document.querySelector('#painter');
            const painterVm = painterEl?.closest('[data-v-]')?.__vue__;
            if (painterVm && typeof painterVm.commitDxj === 'function') {
                console.log('✅ [诊断] 调用组件方法 commitDxj 提交分数');
                painterVm.commitDxj();
                this._handleConfirmDialog(guard);
                return true;
            }
        } catch (e) {
            console.error('❌ [诊断] 组件方法提交失败:', e);
        }

        console.warn('⚠️ [诊断] 未找到提交按钮');
        return false;
    },

    // 提交失败弹窗（服务端异常，如空步骤分触发 NullPointerException，#275）自动恢复：
    // 平台前端在提交响应失败时弹「该卷提交失败…」（message 直显服务端异常文本），
    // 按钮「重新获取试卷」= 重新拉取试卷（getDdb，安全操作）。点击恢复避免批改流卡死。
    _autoRecoverCommitFail() {
        try {
            const btns = document.querySelectorAll('button');
            for (const b of btns) {
                if (b.textContent.trim() === '重新获取试卷' && b.getClientRects().length > 0) {
                    console.warn('⚠️ [诊断] 检测到平台「提交失败」弹窗（服务端异常），自动点击「重新获取试卷」恢复');
                    b.click();
                    return true;
                }
            }
        } catch (e) { /* 轮询中的异常不影响主流程 */ }
        return false;
    },

    // 处理"给分详情"二次确认弹窗
    _handleConfirmDialog(guard) {
        console.log('⏳ [诊断] 等待给分详情弹窗...');

        // 立即检查一次
        const immediateBtn = document.querySelector('.dialog-btns .sure');
        if (immediateBtn && (!guard || guard.isCurrent())) {
            console.log('✅ [诊断] 立即找到给分详情弹窗，自动点击确认');
            immediateBtn.click();
            return;
        }

        // 等待弹窗出现并自动点击确认
        let checkCount = 0, checking = false;
        const checkInterval = setInterval(async () => {
            if (guard && !guard.isCurrent()) { clearInterval(checkInterval); return; }
            if (checking) return;
            checkCount++;

            // 查找"确认"按钮（在 dialog-btns 容器中）
            const confirmBtn = document.querySelector('.dialog-btns .sure');
            if (confirmBtn) {
                checking = true;
                try { if (guard) await guard.verify(); }
                catch (_) { clearInterval(checkInterval); return; }
                if (guard && !guard.isCurrent()) { clearInterval(checkInterval); return; }
                console.log('✅ [诊断] 找到给分详情弹窗，自动点击确认');
                confirmBtn.click();
                clearInterval(checkInterval);
                return;
            }

            // 超时（最多等2秒，更快超时）
            if (checkCount >= 10) {
                clearInterval(checkInterval);
                console.log('⚠️ [诊断] 未检测到给分详情弹窗（可能未启用）');
            }
        }, 200);
    },

    getPaperWaitKeys() {
        const key = this._getCurrentMh();
        return key && key !== '-' ? [key] : [];
    },

    waitForNextPaper(_oldImageUrl, context = {}) {
        const oldKeys = context.paperWaitKeys ?? (context.paperId ? [context.paperId] : this.getPaperWaitKeys());
        return MarkingPaper.waitForChange(this, () => {
            this._autoRecoverCommitFail();
            if (MarkingPaper.visible(document.querySelector('.dialog-btns .sure'))) return [];
            return this.getPaperWaitKeys();
        }, oldKeys, context);
    },

    isRegradeMode() {
        // 检查是否是回评模式
        const buttons = document.querySelectorAll('button.mg-btn');
        for (const btn of buttons) {
            if (btn.textContent.includes('回评') || btn.textContent.includes('重评')) {
                return true;
            }
        }
        // 检查 painter 组件的 ishp 属性
        try {
            const painterEl = document.querySelector('#painter');
            const painterVm = painterEl?.closest('[data-v-]')?.__vue__;
            if (painterVm && 'ishp' in painterVm.$data) {
                return !!painterVm.ishp;
            }
        } catch (e) {
            // ignore
        }
        return false;
    },

    getScoreInputs() {
        const inputs = [];

        // 光大阅卷使用点击式评分，每个 .score.big-score 容器是一个评分单元
        const scoreWraps = document.querySelectorAll('.score.big-score');
        if (scoreWraps.length > 0) {
            scoreWraps.forEach((container, i) => {
                const label = container.querySelector('.xtList label');
                const questionNum = label ? label.textContent.trim() : `${i + 1}`;
                const scoreItems = container.querySelectorAll('.scores li');
                const scores = Array.from(scoreItems).map(li => parseInt(li.textContent.trim())).filter(n => !isNaN(n));
                const maxScore = scores.length > 0 ? Math.max(...scores) : 0;
                inputs.push({
                    element: container,
                    label: `第${questionNum}题`,
                    index: i,
                    maxScore,
                    type: 'click',
                    scores // 可选分数列表
                });
            });
            return inputs;
        }

        // 单题模式：返回整个评分区域
        const scoreItems = document.querySelectorAll(GUANGDA_SELECTORS.SCORE_ITEM);
        if (scoreItems.length > 0) {
            const scores = Array.from(scoreItems).map(li => parseInt(li.textContent.trim())).filter(n => !isNaN(n));
            const maxScore = scores.length > 0 ? Math.max(...scores) : 0;
            inputs.push({
                element: scoreItems[0]?.closest('.score') || scoreItems[0],
                label: '总分',
                index: 0,
                maxScore,
                type: 'click',
                scores
            });
        }

        return inputs;
    },

    fillScores(scores) {
        const inputs = this.getScoreInputs();
        if (inputs.length === 0) return false;

        // 数据安全：先全量校验、全部命中才点击（#275）。
        // 平台提交载荷的步骤分（pjdt.vPjxt[].vPjbz[].df）为空时，服务端拆箱会抛
        // NullPointerException 并弹出「该卷提交失败/重新获取试卷」；此前"任一小题命中
        // 即成功"会把未命中/未给分的小题连同空步骤分一起提交，必须整体拒绝，
        // 且不在页面上留下半点击状态。
        const planned = [];
        for (let i = 0; i < inputs.length; i++) {
            const input = inputs[i];
            const container = input.element;
            const score = scores[i];

            if (score === null || score === undefined) {
                console.warn(`⚠️ [诊断] ${input.label} 无 AI 分数（第 ${i + 1} 个小题缺失），拒绝提交`);
                return false;
            }
            if (input.type !== 'click') {
                console.warn(`⚠️ [诊断] ${input.label} 非点击式评分单元，无法填分，拒绝提交`);
                return false;
            }
            const scoreItems = container.querySelectorAll('.scores li');
            if (scoreItems.length === 0) {
                // 该小题没有任何给分档位 = 平台题块未配置分步分/给分档位
                console.warn(`⚠️ [诊断] ${input.label} 无给分档位（该题块未配置分步分/给分档位，请在平台命题设置中配置），拒绝提交`);
                return false;
            }
            let target = null;
            for (const item of scoreItems) {
                if (item.textContent.trim() === String(score)) { target = item; break; }
            }
            if (!target) {
                const opts = Array.from(scoreItems).map(li => li.textContent.trim()).join(',');
                console.warn(`⚠️ [诊断] ${input.label} 分数 ${score} 不在给分档位 [${opts}] 内（步长/档位与 AI 给分不一致），拒绝提交`);
                return false;
            }
            planned.push({ label: input.label, score, target });
        }

        // 全部命中，执行点击
        for (const p of planned) {
            p.target.click();
            console.log(`✅ [诊断] ${p.label} 分数 ${p.score} 已点击`);
        }
        return true;
    },

    detectSubQuestions() {
        const subQuestions = [];

        // 获取所有小题容器
        const scoreWraps = document.querySelectorAll('.score.big-score');
        console.log(`📝 [诊断] 找到 ${scoreWraps.length} 个小题容器`);

        scoreWraps.forEach((container, i) => {
            // 获取题号
            const label = container.querySelector('.xtList label');
            if (label) {
                const questionNum = label.textContent.trim();

                // 获取该小题的分数选项
                const scoreItems = container.querySelectorAll('.scores li');
                const scores = Array.from(scoreItems).map(li => parseInt(li.textContent.trim())).filter(n => !isNaN(n));

                // 计算最大分数
                const maxScore = scores.length > 0 ? Math.max(...scores) : 0;

                console.log(`📝 [诊断] 小题 ${i + 1}: 题号=${questionNum}, 可选分数=[${scores.join(',')}], 最高分=${maxScore}`);

                subQuestions.push({
                    index: i,
                    label: `第${questionNum}题`,
                    maxScore: maxScore,
                    scores: scores,
                });
            }
        });

        console.log(`📝 [诊断] 共识别 ${subQuestions.length} 个小题`);
        return subQuestions;
    },


};


function guangdaImageSource(value, page, requireResDo = false) {
    if (typeof value !== 'string' || !URL.canParse(value, page.document.baseURI)) return null;
    const url = new URL(value, page.document.baseURI);
    if (url.protocol !== 'https:' || url.origin !== page.location.origin || url.username || url.password) return null;
    if (requireResDo) {
        const paths = url.searchParams.getAll('path');
        if (!url.pathname.endsWith('/res.do') || paths.length !== 1 || !paths[0].trim()) return null;
    }
    const href = url.href;
    url.searchParams.delete('t1');
    const key = MarkingPaper.imageKey(url.href);
    return key ? { key, href } : null;
}

// 光大新入口的原站阅卷器使用 res.do 绘制答卷。
const GuangdaResourceAdapter = {
    ...GuangdaAdapter,

    shouldInitialize() { return window.location.hostname === 'gdyj.yixx.cn'; },

    _board() {
        if (!this.isMarkingPage()) return null;
        const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
        const painter = page.document.querySelector(GUANGDA_SELECTORS.PAINTER);
        if (!painter) return null;
        const root = painter.closest('.page')?.__vue__;
        const queue = root ? [root] : [];
        for (let element = painter, depth = 0; element && depth < 9; element = element.parentElement, depth++) {
            if (element.__vue__) queue.push(element.__vue__);
        }
        const visited = new Set();
        for (let index = 0; index < queue.length && index < 64; index++) {
            const vm = queue[index];
            if (visited.has(vm)) continue;
            visited.add(vm);
            if (vm.$options?.name === 'painter' && (vm.$refs?.painter === painter || (vm === root && !vm.$refs?.painter))) {
                return { page, vm };
            }
            if (Array.isArray(vm.$children)) queue.push(...vm.$children.slice(0, 12));
        }
        return null;
    },

    _resourcePaper() {
        const board = this._board();
        const vm = board?.vm;
        if (!vm || vm.ishp || Number(vm.isplyj) !== 0 || vm.vks?.length !== 1) return null;
        const paper = vm.vks[0];
        const task = vm.tz;
        if (!paper?.isSubmit || Number(paper.tjstatus) !== 0
            || !task?.testh || !task.kmh || !task.dth || !task.dtmc
            || ['testh', 'kmh', 'dth'].some(field => paper[field] !== task[field])) return null;

        // 直达页将最终绘图地址写回当前答卷，可能使用不同的图源地址。
        const hasRenderedSource = typeof paper.imgUrl === 'string' && !!paper.imgUrl.trim();
        const source = hasRenderedSource ? paper.imgUrl : paper.imageData?.imageUrlPath_all || paper.imageUrlPath_all;
        const imageSource = guangdaImageSource(source, board.page, !hasRenderedSource);
        if (!imageSource) return null;

        const current = JSON.stringify([task.testh, task.kmh, task.dth, task.dtmc, paper.ksh, imageSource.key]);
        if (this._resourceKey !== current) {
            this._resourceKey = current;
            this._resourceSerial = (this._resourceSerial || 0) + 1;
        }
        return { ...board, ...imageSource, paper, hasRenderedSource, identity: 'guangda-resource-' + this._resourceSerial };
    },

    _paperSnapshot() {
        const current = this._resourcePaper();
        if (!current) return { ready: false };
        if (current.hasRenderedSource) {
            const painter = current.vm.painter;
            const answers = painter?.answer?.answers;
            const answer = answers?.length === 1 ? answers[0] : null;
            const image = answer?.img;
            if (painter?.vks?.[0] !== current.paper || !answer || answer.ksh !== current.paper.ksh
                || !image?.complete || !image.naturalWidth || !image.naturalHeight
                || guangdaImageSource(answer.src, current.page)?.href !== current.href
                || guangdaImageSource(image.currentSrc || image.src, current.page)?.href !== current.href) {
                return { ready: false };
            }
            return { ready: true, identity: current.identity, urls: [current.href] };
        }
        // 按当前答卷绑定原站图片请求，保留图片地址的签名参数。
        const entry = current.page.performance.getEntriesByType('resource').findLast(resource =>
            resource.initiatorType === 'img' && guangdaImageSource(resource.name, current.page, true)?.key === current.key);
        const status = entry?.responseStatus;
        if (!entry || (status && (status < 200 || status >= 300) && status !== 304)) return { ready: false };
        return { ready: true, identity: current.identity, urls: [entry.name] };
    },

    _legacyPaper() {
        const vm = this._board()?.vm;
        const paper = vm?.vks?.length === 1 ? vm.vks[0] : null;
        const code = this._getCurrentMh();
        return !!(paper && code && String(paper.mh) === code && paper.imageData?.vUrl?.length
            && !paper.imageData.imageUrlPath_all && !paper.imageUrlPath_all && typeof paper.imgUrl !== 'string');
    },

    async gatherAnswerImages() {
        if (this._legacyPaper()) {
            this._readResourceIdentity = null;
            return GuangdaAdapter.gatherAnswerImages.call(this);
        }
        return MarkingPaper.gather(this);
    },

    getPaperIdentity() { return this._resourcePaper()?.identity || ''; },

    getPaperWaitKeys() {
        if (this._legacyPaper()) return GuangdaAdapter.getPaperWaitKeys.call(this);
        const snapshot = this._paperSnapshot();
        return snapshot.ready ? [snapshot.identity] : [];
    },

    async fetchImageAsBase64(url, signal) {
        if (this._legacyPaper() && this._getImageUrlsFromPool().includes(url)) {
            return GuangdaAdapter.fetchImageAsBase64.call(this, url);
        }
        const snapshot = this._gatheredPaperSnapshot;
        const matchesCurrent = () => {
            if (!snapshot || signal?.aborted || !snapshot.urls.includes(url)) return false;
            const current = this._paperSnapshot();
            return current.ready && snapshot.identity === current.identity;
        };
        if (!matchesCurrent()) throw new Error('请重新读取光大阅卷的当前答卷。');
        const result = await fetchImageAsBase64(url, signal, { autoRefreshOn403: false });
        if (!matchesCurrent()) throw new Error('答卷已切换，请重新读取。');
        this._readResourceIdentity = snapshot.identity;
        return result;
    },

    _canApplyScore() {
        return this._readResourceIdentity
            ? this._readResourceIdentity === this._paperSnapshot().identity
            : this._legacyPaper();
    },

    fillScores(scores) {
        if (!this._canApplyScore()) {
            this.lastFillError = '请重新读取光大阅卷的当前答卷。';
            return false;
        }
        return GuangdaAdapter.fillScores.call(this, scores);
    },

    submitGrade(guard) {
        if (!this._canApplyScore()) {
            this.lastSubmitError = '请重新读取光大阅卷的当前答卷。';
            return false;
        }
        return GuangdaAdapter.submitGrade.call(this, guard);
    }
};

// 光大阅卷考试入口中的同源内嵌阅卷页。
const GuangdaEmbeddedAdapter = {
    name: '光大阅卷',
    id: 'guangda',
    urlPatterns: GUANGDA_URL_PATTERNS,
    iconUrl: 'https://pj.yixx.cn/njs_2006/images/yuejuan.ico',
    useDetectedScoreStep: true,
    prefillUnboundScoreInputs: true,

    shouldInitialize() {
        return GUANGDA_HOSTS.includes(window.location.hostname) && /^\/njs_\d+\/iframe\/?$/.test(window.location.pathname);
    },

    _view() {
        if (!this.shouldInitialize()) return null;
        const topPage = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
        try {
            const frame = topPage.document.querySelector(GUANGDA_EMBEDDED.FRAME);
            if (!MarkingPaper.visible(frame)) return null;
            const page = frame.contentWindow;
            if (page.location.origin !== topPage.location.origin
                || !/^#\/painter(?:[?/]|$)/.test(page.location.hash)) return null;
            const doc = page.document;
            const vm = doc.querySelector(GUANGDA_EMBEDDED.PAINTER)?.closest('.page')?.__vue__;
            if (vm?.$options?.name !== 'painter') return null;
            return { doc, vm, scorePanel: vm.$refs?.scoreWrap };
        } catch (_) {
            return null;
        }
    },

    isMarkingPage() { return !!this._view(); },

    async detectMarkingPage() {
        for (let check = 0; check < 20; check++) {
            if (this.isMarkingPage()) return true;
            await abortableGradingDelay(200);
        }
        return false;
    },

    isRegradeMode() { return !!this._view()?.vm.ishp; },

    getTaskIdentifier() {
        const view = this._view();
        const task = view?.vm.tz;
        if (!task?.testh || !task.kmh || !task.dth || !task.dtmc) return '';
        return JSON.stringify(['guangda', task.testh, task.kmh, task.dth, task.dtmc]);
    },

    getGradingTaskIdentifier() { return this.getTaskIdentifier(); },

    getGradingStartError() {
        const view = this._view();
        if (!view?.scorePanel) return '';
        if (view.vm.ishp || Number(view.vm.isplyj) !== 0) return '请在光大阅卷打开单份正常阅卷。';
        if (!this._pointsMode(view)) return '请将光大阅卷切换到“给分点”。';
        return '';
    },

    _nativeAutoSubmitOff(view) {
        return view?.vm?.autoSubmit === false && view.scorePanel?.autoSubmit === false;
    },

    async prepareGrading({ signal, verify } = {}) {
        this.lastFillError = '暂未关闭光大阅卷的自动提交，请刷新阅卷页后重试。';
        await verify?.();
        const view = this._view();
        if (signal?.aborted || !view?.scorePanel || this.getGradingStartError()) return false;
        const { vm } = view;
        if (!this._nativeAutoSubmitOff(view)) {
            if (typeof vm.autoSubmit !== 'boolean' || typeof vm.$nextTick !== 'function') return false;
            // 原站开关更新父组件的 autoSubmit，给分区在 Vue 渲染完成后接收该设置。
            if (vm.autoSubmit) vm.autoSubmit = false;
            await vm.$nextTick();
        }
        await verify?.();
        const current = this._view();
        if (signal?.aborted || current?.vm !== vm || !this._nativeAutoSubmitOff(current)
            || this.getGradingStartError()) return false;
        this.lastFillError = '';
        return true;
    },

    _pointsMode(view) {
        const mode = [...view.doc.querySelectorAll(GUANGDA_EMBEDDED.ACTIVE_MODE)].find(MarkingPaper.visible);
        return mode?.textContent.trim() === '给分点';
    },

    _scoreInputs(view, paper) {
        if (!view || !this._pointsMode(view)) return [];
        const units = paper?.pjdt?.vPjxt?.filter(unit => unit.isShow);
        const groups = [...view.doc.querySelectorAll(GUANGDA_EMBEDDED.SCORE_GROUP)].filter(MarkingPaper.visible);
        if (!units?.length || units.length !== groups.length) return [];

        const inputs = [];
        for (const [index, unit] of units.entries()) {
            const group = groups[index];
            const title = group.querySelector(GUANGDA_EMBEDDED.SUB_QUESTION_LABEL)?.textContent.trim();
            const boxes = [...group.querySelectorAll(GUANGDA_EMBEDDED.STEP)].filter(MarkingPaper.visible);
            if (!title || title !== unit.sjtm || !boxes.length || boxes.length !== unit.vPjbz?.length) return [];
            for (const [stepIndex, element] of boxes.entries()) {
                const step = unit.vPjbz[stepIndex];
                const maxScore = Number(step.fullScore);
                if (Number(step.gfspectype || 0) !== 0 || !(maxScore > 0) || !Number.isFinite(maxScore)) return [];
                const choices = new Map();
                const allowed = new Set(String(step.gfstr).split(';').map(value => value.trim()));
                for (const option of element.querySelectorAll(GUANGDA_EMBEDDED.SCORE_ITEM)) {
                    if (!MarkingPaper.visible(option)) continue;
                    const text = option.textContent.trim();
                    if (!/^\d+(?:\.\d+)?$/.test(text) || !allowed.has(text) || Number(text) > maxScore
                        || choices.has(Number(text))) return [];
                    choices.set(Number(text), option);
                }
                if (!choices.size) return [];
                const scores = [...choices.keys()].sort((a, b) => a - b);
                const interval = scores[1] - scores[0];
                const roundStep = interval > 0 && scores[0] === 0 && scores.at(-1) === maxScore
                    && scores.every((score, i) => Math.abs(score - i * interval) < 1e-8) ? interval : undefined;
                const label = boxes.length === 1 ? title : `${title} 步骤 ${step.gfstepdesc || stepIndex + 1}`;
                inputs.push({ element, label, maxScore, roundStep, index: inputs.length, scores, choices, step });
            }
        }
        return inputs;
    },

    getScoreInputs() {
        const view = this._view();
        return this._scoreInputs(view, view?.vm.vks?.[0]);
    },

    getQuestionContext() {
        const question = this._view()?.vm.tz?.dtmc;
        return question ? nativeQuestionContext(this.getScoreInputs(), question) : null;
    },

    _paperSnapshot() {
        const view = this._view();
        if (!view?.scorePanel || view.vm.ishp || Number(view.vm.isplyj) !== 0
            || !view.vm.isDrawDone || view.vm.vks?.length !== 1) return { ready: false };
        const { doc, vm } = view;
        const paper = vm.vks[0];
        const task = vm.tz;
        const taskId = this.getTaskIdentifier();
        const label = [...doc.querySelectorAll(GUANGDA_EMBEDDED.PAPER_LABEL)].find(element =>
            MarkingPaper.visible(element) && /^密号[：:]/.test(element.textContent.trim()));
        const mh = label?.textContent.trim().replace(/^密号[：:]\s*/, '').trim();
        if (!taskId || !mh || !paper.ksh || !paper.ddh || !paper.isSubmit || Number(paper.tjstatus) !== 0
            || String(paper.mh) !== mh || ['testh', 'kmh', 'dth'].some(key => paper[key] !== task[key])) return { ready: false };

        const answers = vm.painter?.answer?.answers;
        const answer = answers?.[0];
        if (answers?.length !== 1 || !answer || answer.cantDraw || String(answer.ksh) !== String(paper.ksh)
            || String(answer.ddh) !== String(paper.ddh) || !paper.imgUrl?.length || answer.img?.length !== paper.imgUrl.length) return { ready: false };
        const urls = [];
        const keys = [];
        for (const [index, image] of answer.img.entries()) {
            if (!image.complete || !image.naturalWidth || !image.naturalHeight) return { ready: false };
            const source = paper.imgUrl[index];
            if (!URL.canParse(source, doc.URL)) return { ready: false };
            const url = new URL(source, doc.URL);
            if ((image.currentSrc || image.src) !== url.href || url.protocol !== 'https:'
                || url.username || url.password || (url.origin !== doc.location.origin && url.hostname !== GUANGDA_EMBEDDED.IMAGE_HOST)) return { ready: false };
            urls.push(url.href);
            url.searchParams.delete('t1');
            keys.push(url.href);
        }
        return { ...view, paper, urls, keys, ready: true, taskId, identity: JSON.stringify([taskId, mh, paper.ksh, paper.ddh]) };
    },

    _samePaper(a, b) {
        return a?.ready && b?.ready && a.vm === b.vm && a.paper === b.paper && a.identity === b.identity
            && a.urls.length === b.urls.length && a.urls.every((url, index) => url === b.urls[index]);
    },

    getPaperIdentity() { return this._paperSnapshot()?.identity || ''; },
    gatherAnswerImages() { return MarkingPaper.gather(this); },

    async fetchImageAsBase64(url, signal) {
        const current = this._paperSnapshot();
        if (signal?.aborted || !this._samePaper(current, this._gatheredPaperSnapshot) || !current.urls.includes(url)) {
            throw new Error('请重新读取光大阅卷的当前答卷。');
        }
        const result = await fetchImageAsBase64(url, signal, { autoRefreshOn403: false });
        if (signal?.aborted || !this._samePaper(current, this._paperSnapshot())) throw new Error('答卷已切换，请重新读取。');
        return result;
    },

    _attempted: new WeakSet(),

    fillScores(scores) {
        this._filled = null;
        const view = this._paperSnapshot();
        const startError = this.getGradingStartError();
        const autoSubmitOff = this._nativeAutoSubmitOff(view);
        this.lastFillError = startError || (view.ready && !autoSubmitOff
            ? '光大阅卷的自动提交尚未关闭，请重新开始批改。'
            : '请核对光大阅卷的当前答卷与给分选项。');
        if (this._submitting || !this._samePaper(view, this._gatheredPaperSnapshot)
            || this._attempted.has(view.paper) || startError || !autoSubmitOff) return false;
        const inputs = this._scoreInputs(view, view.paper);
        if (!Array.isArray(scores) || !inputs.length || inputs.length !== scores.length) return false;
        const targets = inputs.map((input, index) => input.choices.get(scores[index]));
        if (targets.some(target => !target)) return false;
        for (const target of targets) {
            const current = this._paperSnapshot();
            if (!this._samePaper(view, current) || !this._nativeAutoSubmitOff(current)
                || !target.isConnected || !MarkingPaper.visible(target) || this.getGradingStartError()) return false;
            target.click();
        }
        if (!this._scoresMatch(view, scores)) return false;
        this._filled = { view, scores: [...scores] };
        this.lastFillError = '';
        return true;
    },

    _scoresMatch(view, scores) {
        const inputs = this._scoreInputs(view, view.paper);
        return inputs.length === scores.length && inputs.every((input, i) =>
            input.step.df !== '' && input.step.df != null && Number(input.step.df) === scores[i]);
    },

    async submitGrade(guard = {}) {
        const filled = this._filled;
        if (this._submitting || !filled) return false;
        this._submitting = true;
        this._saved = null;
        this.lastSubmitError = '请在光大阅卷核对当前答卷的提交结果。';
        try {
            await guard.verify?.();
            const { view, scores } = filled;
            const isCurrent = () => {
                const current = this._paperSnapshot();
                return !guard.signal?.aborted && guard.isCurrent?.() !== false
                    && this._samePaper(view, current) && current.scorePanel === view.scorePanel
                    && this._nativeAutoSubmitOff(current) && !this.getGradingStartError() && this._scoresMatch(view, scores);
            };
            const button = view.scorePanel.$el.querySelector(GUANGDA_EMBEDDED.SUBMIT);
            if (!isCurrent() || this._filled !== filled || this._attempted.has(view.paper)
                || !MarkingPaper.visible(button) || view.scorePanel.showDialog) return false;

            const { paper, scorePanel } = view;
            const oldRecords = new Set(scorePanel.records || []);
            this._attempted.add(paper);
            this._filled = null;
            button.click();
            let confirmed = false;
            for (let check = 0; check < 100 && !guard.signal?.aborted; check++) {
                if (this.getTaskIdentifier() !== view.taskId || guard.isCurrentTask?.() === false) return false;
                const record = scorePanel.records?.find(item => !oldRecords.has(item)
                    && String(item.ksh) === String(paper.ksh) && item.mh === paper.mh && Number(item.ddh) > 0
                    && Number(item.pjdt?.df) === scores.reduce((total, score) => total + score, 0));
                if (record) {
                    this._saved = view;
                    this.lastSubmitError = '';
                    return true;
                }
                const confirm = scorePanel.$refs?.fsTipsDialog?.$refs?.sureBtn;
                if (!confirmed && scorePanel.showDialog === true && MarkingPaper.visible(confirm)) {
                    await guard.verify?.();
                    if (!isCurrent() || !MarkingPaper.visible(confirm)) return false;
                    confirmed = true;
                    confirm.click();
                }
                await abortableGradingDelay(200, guard.signal);
            }
        } catch (_) {
            return false;
        } finally {
            this._submitting = false;
        }
        return false;
    },

    getPaperWaitKeys() {
        const view = this._paperSnapshot();
        return view.ready ? [view.identity, ...view.keys] : [];
    },

    waitForNextPaper(_oldImageUrl, context = {}) {
        const saved = this._saved;
        if (!saved || (context.paperId && context.paperId !== saved.identity)) return false;
        return MarkingPaper.waitForChange(this, () => this.getPaperWaitKeys(),
            [saved.identity, ...saved.keys], { ...context, taskId: saved.taskId });
    }
};

if (GuangdaEmbeddedAdapter.shouldInitialize()) window.__AI_MARKER_ADAPTER__ = GuangdaEmbeddedAdapter;
else if (GuangdaResourceAdapter.shouldInitialize()) window.__AI_MARKER_ADAPTER__ = GuangdaResourceAdapter;
else if (GuangdaAdapter.shouldInitialize()) window.__AI_MARKER_ADAPTER__ = GuangdaAdapter;
