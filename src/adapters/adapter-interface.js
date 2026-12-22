// ========== 平台适配器接口定义 ==========
// 本文档定义了 AI-Marker-Suite 平台适配器的标准接口。
// 每个平台适配器必须实现以下属性和方法。
// 核心模块通过 window.__AI_MARKER_ADAPTER__ 访问当前适配器。

/**
 * @typedef {Object} ScoreInputInfo
 * @property {HTMLInputElement} [element] - 分数输入框 DOM 元素
 * @property {string} label - 输入框标签（如 "第1题(a)"）
 * @property {number} index - 输入框序号
 * @property {number} [maxScore] - 从页面检测到的满分（可能为 0 或 undefined，核心层会强制用户填写）
 * @property {number} [roundStep] - 当前平台评分步长
 */

/**
 * @typedef {Object} ScoreFillRequest
 * @property {number} total - 总分（已含勤勉加分和取整）
 * @property {Array<{id: string, label: string, score: number}>} [subScores] - 各小题分数（已含勤勉加分分配和取整）
 * @property {string} [comment] - AI 评语（可选）
 */

/**
 * @typedef {Object} SubQuestionInfo
 * @property {string} label - 小题标签（如 "3(1)"、"a"）
 * @property {HTMLInputElement} element - 该小题对应的分数输入框 DOM 元素
 * @property {number} index - 小题序号
 */

/**
 * @typedef {Object} PlatformAdapter
 *
 * === 基本信息 ===
 * @property {string} name - 平台中文名，如 "智学网"
 * @property {string} id - 平台标识符，如 "zhixue"
 * @property {string[]} urlPatterns - URL 匹配模式（用于 @match）
 * @property {string} iconUrl - 平台图标 URL（用于 @icon）
 *
 * === 生命周期 ===
 * @property {() => boolean} shouldInitialize
 *   脚本启动时调用，判断当前页面是否属于该平台（轻量级 URL 检查）
 *
 * @property {boolean} [detectOnHashChange]
 *   路由变化时立即检测阅卷页，由适配器等待评分控件就绪。
 *
 * @property {() => Promise<boolean>} detectMarkingPage
 *   检测当前页面是否为批改页面（需包含答题卡图片和分数输入框）
 *
 * === 任务标识 ===
 * @property {() => string} getTaskIdentifier
 *   返回当前题目的唯一标识字符串，用于方案绑定和 URL 变化检测。
 *   同一题目应始终返回相同值，不同题目应返回不同值。
 * @property {() => string} [getGradingTaskIdentifier]
 *   返回原生题目基准，启用跨轮次切题停止保护。必须同题换学生保持不变，
 *   题号暂不可读时返回空串；不得包含学生、答卷或瞬态加载标识。
 *
 * === 图片获取 ===
 * @property {() => Promise<string[]>} gatherAnswerImages
 *   获取当前页面上所有答题卡图片的 URL 数组
 *
 * @property {(url: string, signal?: AbortSignal, options?: {autoRefreshOn403?: boolean}) => Promise<string>} fetchImageAsBase64
 *   下载指定 URL 的图片并返回 base64 编码数据（不含 data: 前缀）。
 *   可包含平台特定的错误处理（如 403 自动刷新）。
 *   批量阅卷传入 autoRefreshOn403: false，保证单份取图失败保留在当前阅卷页。
 *
 * === 分数输入（核心层据此构建评分单元配置）===
 * @property {() => ScoreInputInfo[]} getScoreInputs
 *   返回当前页面上可写入的评分单元（可通过输入框或分值按钮给分）。
 *   - 返回 1 个元素 → 单题模式
 *   - 返回 N 个元素 → N 个评分单元
 *   - maxScore 如果无法从 DOM 检测，返回 0 或 undefined，核心层会强制用户填写。
 *
 * === 分数填入 ===
 * @property {(scores: number[]) => boolean} fillScores
 *   按顺序将分数填入页面上的输入框。scores 数组长度与 getScoreInputs() 返回的输入框数量一致。
 *   返回 true 表示成功。
 *   【推荐实现】新 adapter 应优先实现此方法。
 *
 * @property {(request: ScoreFillRequest) => boolean} fillScore [deprecated]
 *   旧接口，保留向后兼容。核心层会自动将 fillScores 包装为 fillScore 调用。
 *   新 adapter 无需实现此方法。
 *
 * === 提交 ===
 * @property {() => boolean} submitGrade
 *   点击平台的"提交分数"按钮。返回 true 表示成功找到并点击。
 * @property {(imageUrls?: string[]) => string[]} [getPaperWaitKeys]
 *   在提交前读取本轮等待换卷的基准。图片平台可使用已评分的原图地址。
 *
 * @property {(oldImageUrl?: string, options?: {paperId?: string, taskId?: string, paperWaitKeys?: string[], signal?: AbortSignal}) => Promise<boolean>} waitForNextPaper
 *   提交后轮询等待下一份答卷加载完成。options.paperId 是本轮提交前记录的答卷标识，
 *   应优先于当前 DOM；taskId 限定原试题，oldImageUrl 兼容图片地址比较。signal 用于及时结束已取消的等待。
 *   返回 true 表示下一份答卷已就绪，返回 false 表示超时。
 * @property {() => boolean} [isGradingTaskComplete]
 *   提交成功后，由平台明确确认当前阅卷任务已完成时返回 true。
 *
 * === 状态查询 ===
 * @property {() => boolean} isRegradeMode
 *   当前是否处于平台回评/复核模式。
 *
 * @property {() => SubQuestionInfo[]} detectSubQuestions [deprecated]
 *   旧接口，保留向后兼容。新 adapter 应使用 getScoreInputs() 替代。
 *
 * === 可选钩子 ===
 * @property {() => {question: string, units: {label: string, maxScore: number}[]} | null} [getQuestionContext]
 *   从已确认的原生评分栏读取题号与小题满分；未就绪返回 null。
 *   不使用答卷编号、评分值、阅卷份数或生成的输入框下标代替题号。
 * @property {() => string} [getGradingStartError]
 *   返回当前阅卷模式需要用户处理的提示。返回空串时继续检查配置并批改。
 * @property {() => boolean} [requiresGradingConfirmation]
 *   当前阅卷模式逐份确认分数，使用试改流程。
 * @property {() => string} [getPostSubmitNotice]
 *   平台确认保存后，返回本次批改应停止并显示的提示。返回空串继续检查下一份答卷。
 * @property {() => boolean} [isMultiPaperMode]
 *   识别平台的同屏多卷页面，包括尚未就绪的批量页。批量页由独立入口处理。
 * @property {() => {taskKey: string, question: string, maxScore: number, step?: number, allowedScores?: number[], allowMaxScore?: boolean, submissionReady: boolean, submitTogether?: boolean, papers: {key: string, revision: string, label?: string, imageUrls: string[]}[]} | null} [readMultiPaperSnapshot]
 *   读取当前题目、稳定作答来源和现有分值规则。答卷仍在加载时可返回空图组；无法校验当前上下文时返回 null。
 * @property {(group: {taskKey: string, score?: number, papers: {key: string, revision: string, scores?: number[]}[], signal: AbortSignal, isCurrent: () => boolean, onDispatch: () => void}) => Promise<'saved'|'blocked'|'unknown'>} [submitMultiPaperGroup]
 *   submitTogether 为 true 时核对整批答卷，每份的 scores 一起交给原站保存。
 *   确认精确选卷、分数和题目后，通过原生操作逐组保存。saved 需要可信回执，blocked 表示尚未派发，unknown 表示可能已派发。
 */
