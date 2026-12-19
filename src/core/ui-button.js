// ========== UI 挂载点辅助函数 ==========
// 在 <frameset> 文档中，document.body 是 <frameset> 元素，不会渲染非 frame 子元素。
// 此时改用 document.documentElement (<html>) 作为挂载点。
function getUIRoot() {
    ensureUIIsolation();
    if (document.body && document.body.tagName === 'FRAMESET') {
        return document.documentElement;
    }
    return document.body;
}

// ========== UI 隔离（键盘 + 样式） ==========
// 宿主平台常见两类污染：
//   1. document/body 级全局快捷键（如阅卷平台数字键盘：Backspace=清除分数、数字键=输分），
//      会拦截脚本弹窗输入框里的编辑按键；
//   2. 全局 button/布局 CSS（Bootstrap 等）压窄脚本按钮导致文字竖排、网格错位
//      —— 对脚本 UI 根节点注入防御性 !important 样式（作用域仅限脚本 UI，不触碰平台 DOM）。
const AI_UI_ROOTS = [
    '#auto-submit-dialog', '#asd-minimized-bar',
    '.ai-modal-overlay', '#ai-diagnostic-export', '#correction-panel',
    '#ai-settings-overlay', '#ai-grading-settings',
    '#ai-md-editor-overlay', '#ai-md-editor', '.md-formula-panel',
    '#ai-crop-overlay', '.ai-img-choice-overlay', '.ai-recog-overlay',
    '#ai-history-overlay', '#ai-history-panel', '#ai-history-detail', '#ai-history-detail-drawer',
    '#ai-tools-page',
    '.fp-embedded-toolbar-menu',
    '.ai-grade-btn', '.ai-history-btn', '.ai-settings-btn',
    '#ai-batch-progress',
];
const AI_UI_ROOT_SELECTOR = AI_UI_ROOTS.join(', ');
// 按钮防御规则的作用域：
//   - 容器根节点 -> 命中其内部 button（拼成「X button」）
//   - 浮动按钮本身就是 button -> 必须命中自身（不能拼成「.ai-grade-btn button」，那是在找它的子孙）
// 同样注意 CSS 逗号列表里「A, B, C button」的 button 后缀只作用于 C，必须逐项拼接。
const AI_UI_SELF_BUTTONS = ['.ai-grade-btn', '.ai-history-btn', '.ai-settings-btn'];
const AI_UI_BUTTON_SELECTOR = AI_UI_ROOTS
    .map(s => (AI_UI_SELF_BUTTONS.indexOf(s) !== -1 ? s : s + ' button'))
    .join(', ');

// 判断事件源是否位于脚本 UI 内
function isAIUIEvent(e) {
    const t = e.target;
    return !!(t && t.closest && t.closest(AI_UI_ROOT_SELECTOR));
}

let _aiUIIsolationInstalled = false;
function ensureUIIsolation() {
    if (_aiUIIsolationInstalled) return;
    _aiUIIsolationInstalled = true;

    // ---- 1. 键盘隔离 ----
    // 实测（2026-10-23 y.ajia.cn）：平台用 jQuery 把全局打分快捷键绑在 body 上：
    //   body keydown [reset]：Backspace/Delete 且 target 非 <input> -> 触发清分数 + return false（取消删字）
    //   body keypress       ：非数字键 -> return false（吞掉空格/回车等默认行为）
    // 由于平台处理器与我们的隔离监听器挂在同一个 body 节点上，stopPropagation()
    // 挡不住同节点的其他监听器，必须用 stopImmediatePropagation()；
    // 且要区分两种时机，才能既掐死平台处理器、又不误伤脚本 UI 自身的按键处理器：
    //
    //  (a) body 捕获阶段 - 拦 keypress/keyup 和 Backspace/Delete 的 keydown。
    //      这几类不需要脚本 UI 自身的 JS 处理器（删字/输入走浏览器默认行为，
    //      stopImmediatePropagation 不取消默认行为），在到达 target 前就掐断，
    //      平台处理器无论注册先后都收不到。
    //  (b) body 冒泡阶段 - 拦其余 keydown（Enter、Ctrl+B、可打印字符等）。
    //      此时 target 上的处理器（Enter 关弹窗、Ctrl+B 加粗等）已执行完，
    //      再掐断后续 body 同节点的平台处理器。
    const shieldIfOurs = (e) => {
        if (!isAIUIEvent(e)) return;
        // IME 组字过程中不干预（keyCode 229 / isComposing）
        if (e.isComposing || e.keyCode === 229) return;
        const isEditKey = e.key === 'Backspace' || e.key === 'Delete'
            || e.keyCode === 8 || e.keyCode === 46;
        if (e.type === 'keypress' || e.type === 'keyup' || (e.type === 'keydown' && isEditKey)) {
            e.stopImmediatePropagation();
        }
    };
    const stopIfOurs = (e) => {
        if (!isAIUIEvent(e)) return;
        if (e.isComposing || e.keyCode === 229) return;
        e.stopImmediatePropagation();
    };
    const mount = (document.body && document.body.tagName === 'FRAMESET') ? document.documentElement : document.body;
    if (mount) {
        ['keydown', 'keypress', 'keyup'].forEach(type => {
            mount.addEventListener(type, shieldIfOurs, true);
            mount.addEventListener(type, stopIfOurs, false);
        });
    }

    // ---- 2. 嵌入界面公共样式边界与即时提示 ----
    FivePlusOneEmbeddedUI.installBoundary(document, AI_UI_ROOTS);
    FivePlusOneEmbeddedUI.installTooltips(document, AI_UI_ROOTS);

    // ---- 3. 样式防御 ----
    // (a) 按钮反制「压窄导致文字竖排」；
    // (b) 批改完成弹窗的布局保护：平台全局 CSS 会概率性打乱弹窗尺寸/网格/底部按钮排布
    //     （弹窗超出视口、按钮被挤变形、倒计时圆环错位）。只保布局，不碰 transform/定位——
    //     拖拽、最小化由 JS 管理 transform 与尺寸，加 !important 会锁死它们。
    //     弹窗的 width/max-width 用 !important 时，最小化需用 setProperty(..., 'important') 内联覆盖。
    if (document.getElementById('ai-ui-hardening-styles')) return;
    const style = document.createElement('style');
    style.id = 'ai-ui-hardening-styles';
    style.textContent = `
        ${AI_UI_ROOT_SELECTOR} {
            box-sizing: border-box !important;
            color-scheme: light only !important;
        }
        ${AI_UI_BUTTON_SELECTOR} {
            min-width: max-content;
            white-space: nowrap !important;
            word-break: keep-all !important;
            writing-mode: horizontal-tb !important;
            text-orientation: mixed !important;
            float: none !important;
            flex-shrink: 0 !important;
        }
        /* 批改完成弹窗：尺寸与布局保护（不含 transform/position，拖拽最小化自行管理） */
        #auto-submit-dialog {
            width: 880px !important;
            max-width: 94vw !important;
            max-height: 90vh !important;
            display: flex !important;
            flex-direction: column !important;
            overflow: hidden !important;
        }
        #auto-submit-dialog .asd-grid {
            display: grid !important;
        }
        #auto-submit-dialog .asd-footer {
            display: flex !important;
            align-items: center !important;
            justify-content: space-between !important;
        }
        #auto-submit-dialog .asd-buttons {
            display: flex !important;
            align-items: center !important;
            gap: 10px !important;
            flex-shrink: 0 !important;
        }
        #auto-submit-dialog .asd-countdown {
            position: relative !important;
            min-width: 36px !important;
            height: 36px !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            flex-shrink: 0 !important;
            white-space: nowrap !important;
        }
        #auto-submit-dialog .asd-countdown-ring {
            width: 36px !important;
            height: 36px !important;
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
        }
    `;
    document.head.appendChild(style);
}

// ========== 浮动按钮让位（设置面板打开时避免遮挡） ==========
// 直接按面板实际宽度计算让位距离并写内联样式，比 CSS 类匹配更可靠
function dockFloatingButtons() {
    const panel = document.getElementById('ai-grading-settings');
    const panelWidth = (panel && panel.offsetWidth) ? panel.offsetWidth : 440;
    const gap = 40;
    const panelRight = panel ? parseFloat(panel.style.getPropertyValue('--fp-viewport-right')) || 0 : 0;
    const offset = panelWidth + panelRight + gap;
    const btns = document.querySelectorAll('.ai-grade-btn, .ai-history-btn, .ai-settings-btn');
    btns.forEach(b => {
        b.style.setProperty('right', offset + 'px', 'important');
        b.style.setProperty('transition', 'right 0.3s cubic-bezier(0.16,1,0.3,1)', 'important');
    });
    const progress = document.getElementById('ai-batch-progress');
    if (progress) {
        // 进度条居中改为让开面板区域
        progress.style.setProperty('transform', 'translateX(-50%) translateX(-' + Math.round(panelWidth / 2) + 'px)', 'important');
        progress.style.setProperty('transition', 'transform 0.3s cubic-bezier(0.16,1,0.3,1)', 'important');
    }
}

function undockFloatingButtons() {
    const btns = document.querySelectorAll('.ai-grade-btn, .ai-history-btn, .ai-settings-btn');
    btns.forEach(b => {
        b.style.removeProperty('right');
        b.style.removeProperty('transition');
    });
    const progress = document.getElementById('ai-batch-progress');
    if (progress) {
        progress.style.removeProperty('transform');
        progress.style.removeProperty('transition');
    }
}

// ========== 创建主按钮 ==========
function createMainButton() {
    if (document.querySelector('.ai-grade-btn')) return;
    document.querySelector('.ai-history-btn')?.remove();
    document.querySelector('.ai-settings-btn')?.remove();
    document.getElementById('ai-history-only-style')?.remove();
    const btn = document.createElement('button');
    btn.className = 'ai-grade-btn';
    btn.innerHTML = 'AI 批改';
    btn.onclick = toggleAutoGrading;

    const style = document.createElement('style');
    style.textContent = `
        /* 样式隔离：重置可能被平台影响的属性 */
        .ai-grade-btn, .ai-history-btn, .ai-settings-btn {
            all: initial;
            position: fixed !important;
            z-index: 99999 !important;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif !important;
            box-sizing: border-box !important;
            pointer-events: auto !important;
            visibility: visible !important;
            display: flex !important;
            opacity: 1 !important;
        }

        .ai-grade-btn {
            bottom: 40px !important; right: 40px !important;
            padding: 14px 32px !important;
            background: rgba(20, 20, 20, 0.88) !important;
            backdrop-filter: blur(16px) !important; -webkit-backdrop-filter: blur(16px) !important;
            color: #fff !important;
            border: 1.5px solid rgba(255,255,255,0.08) !important;
            border-radius: 40px !important;
            font-size: 14px !important; font-weight: 600 !important; letter-spacing: 0.3px !important;
            cursor: pointer !important;
            box-shadow: 0 12px 32px rgba(0,0,0,0.18), 0 2px 8px rgba(0,0,0,0.06) !important;
            transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1) !important;
            min-width: 140px !important; text-align: center !important;
            align-items: center !important; justify-content: center !important;
            line-height: 1 !important;
        }
        .ai-grade-btn:hover {
            transform: translateY(-2px) scale(1.02) !important;
            box-shadow: 0 16px 40px rgba(0,0,0,0.22), 0 4px 12px rgba(0,0,0,0.1) !important;
            background: rgba(0, 0, 0, 0.95) !important;
        }
        .ai-grade-btn:disabled { opacity: 0.5 !important; cursor: not-allowed !important; transform: none !important; box-shadow: none !important; }
        .ai-grade-btn.paused { border-color: rgba(230, 162, 60, 0.5) !important; background: rgba(30,30,30,0.92) !important; animation: btn-pulse-amber 2s infinite !important; }
        .ai-grade-btn.running { border-color: rgba(64, 158, 255, 0.5) !important; animation: btn-pulse-blue 2s infinite !important; }
        .ai-grade-btn.unattended { border-color: rgba(245, 108, 108, 0.5) !important; animation: btn-pulse-red 2s infinite !important; }
        .ai-grade-btn.trial { border-color: rgba(124, 58, 237, 0.5) !important; animation: btn-pulse-purple 2s infinite !important; }
        .ai-grade-btn.needs-save { background: rgba(245, 108, 108, 0.06) !important; color: #D93025 !important; border-color: rgba(217, 48, 37, 0.25) !important; box-shadow: none !important; animation: none !important; }

        @keyframes btn-pulse-blue { 0%,100% { box-shadow: 0 12px 32px rgba(0,0,0,0.18), 0 0 0 0 rgba(64,158,255,0.3); } 50% { box-shadow: 0 12px 32px rgba(0,0,0,0.18), 0 0 0 6px rgba(64,158,255,0); } }
        @keyframes btn-pulse-amber { 0%,100% { box-shadow: 0 12px 32px rgba(0,0,0,0.18), 0 0 0 0 rgba(230,162,60,0.3); } 50% { box-shadow: 0 12px 32px rgba(0,0,0,0.18), 0 0 0 6px rgba(230,162,60,0); } }
        @keyframes btn-pulse-red { 0%,100% { box-shadow: 0 12px 32px rgba(0,0,0,0.18), 0 0 0 0 rgba(245,108,108,0.3); } 50% { box-shadow: 0 12px 32px rgba(0,0,0,0.18), 0 0 0 6px rgba(245,108,108,0); } }
        @keyframes btn-pulse-purple { 0%,100% { box-shadow: 0 12px 32px rgba(0,0,0,0.18), 0 0 0 0 rgba(124,58,237,0.3); } 50% { box-shadow: 0 12px 32px rgba(0,0,0,0.18), 0 0 0 6px rgba(124,58,237,0); } }

        .ai-history-btn, .ai-settings-btn {
            right: 40px !important;
            width: 44px !important; height: 44px !important; border-radius: 50% !important;
            background: rgba(255,255,255,0.92) !important; backdrop-filter: blur(12px) !important; -webkit-backdrop-filter: blur(12px) !important;
            border: 1px solid rgba(0,0,0,0.08) !important;
            box-shadow: 0 4px 16px rgba(0,0,0,0.08) !important;
            cursor: pointer !important;
            align-items: center !important; justify-content: center !important;
            transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1) !important;
        }
        .ai-history-btn { bottom: 95px !important; }
        .ai-settings-btn { bottom: 150px !important; }
        .ai-history-btn:hover, .ai-settings-btn:hover {
            transform: translateY(-2px) scale(1.05) !important;
            box-shadow: 0 8px 24px rgba(0,0,0,0.12) !important;
            background: rgba(255,255,255,1) !important;
        }
        .ai-history-btn svg, .ai-settings-btn svg { width: 20px !important; height: 20px !important; color: #444 !important; }
    `;
    document.head.appendChild(style);
    getUIRoot().appendChild(btn);

    const histBtn = document.createElement('button');
    histBtn.className = 'ai-history-btn';
    histBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8v4l3 3"/><circle cx="12" cy="12" r="9"/><path d="M3 12h1"/><path d="M20 12h1"/><path d="M12 3v1"/><path d="M12 20v1"/></svg>';
    histBtn.title = '评阅历史';

    const settingsBtn = document.createElement('button');
    settingsBtn.className = 'ai-settings-btn';
    settingsBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>';
    settingsBtn.title = '批改配置';
    histBtn.onclick = () => showHistoryPanel();
    getUIRoot().appendChild(histBtn);

    settingsBtn.onclick = () => {
        const panel = document.getElementById('ai-grading-settings');
        if (panel?.classList.contains('open')) {
            closeSettingsPanel();
        } else {
            openSettingsPanel();
        }
    };
    getUIRoot().appendChild(settingsBtn);
}

// ========== 仅历史按钮（非阅卷页面） ==========
function createHistoryOnlyButton() {
    if (document.querySelector('.ai-history-btn')) return;
    const style = document.createElement('style');
    style.id = 'ai-history-only-style';
    style.textContent = `
        .ai-history-btn {
            all: initial;
            position: fixed !important;
            bottom: 20px !important;
            right: 20px !important;
            z-index: 99999 !important;
            width: 44px !important;
            height: 44px !important;
            border-radius: 50% !important;
            background: rgba(255,255,255,0.92) !important;
            backdrop-filter: blur(12px) !important; -webkit-backdrop-filter: blur(12px) !important;
            border: 1px solid rgba(0,0,0,0.08) !important;
            box-shadow: 0 4px 16px rgba(0,0,0,0.08) !important;
            cursor: pointer !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1) !important;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif !important;
            box-sizing: border-box !important;
            pointer-events: auto !important;
            visibility: visible !important;
            opacity: 1 !important;
        }
        .ai-history-btn:hover {
            transform: translateY(-2px) scale(1.05) !important;
            box-shadow: 0 8px 24px rgba(0,0,0,0.12) !important;
            background: rgba(255,255,255,1) !important;
        }
        .ai-history-btn svg { width: 20px; height: 20px; color: #444; }
    `;
    document.head.appendChild(style);
    const btn = document.createElement('button');
    btn.className = 'ai-history-btn';
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8v4l3 3"/><circle cx="12" cy="12" r="9"/><path d="M3 12h1"/><path d="M20 12h1"/><path d="M12 3v1"/><path d="M12 20v1"/></svg>';
    btn.title = '评阅历史';
    btn.onclick = () => showHistoryPanel();
    getUIRoot().appendChild(btn);
}

// ========== 未保存状态管理 ==========
function markUnsavedChanges() {
    if (!window.aiGradingState.hasUnsavedChanges) {
        window.aiGradingState.hasUnsavedChanges = true;

        const btn = document.querySelector('.ai-grade-btn');
        if (btn && !window.aiGradingState.isRunning) {
            btn.textContent = '先保存配置';
            btn.classList.add('needs-save');
        }

        const saveBtn = document.getElementById('save-config-btn');
        if (saveBtn) {
            saveBtn.classList.add('highlight-save');
            saveBtn.textContent = '保存修改';
        }

        if (typeof updateSettingsHeaderStatus === 'function') updateSettingsHeaderStatus();
    }
}

function clearUnsavedChanges() {
    window.aiGradingState.hasUnsavedChanges = false;

    const btn = document.querySelector('.ai-grade-btn');
    if (btn && !window.aiGradingState.isRunning) {
        btn.classList.remove('needs-save');
    }

    const saveBtn = document.getElementById('save-config-btn');
    if (saveBtn) {
        saveBtn.classList.remove('highlight-save');
        saveBtn.textContent = '保存并启用';
    }

    updateMainButtonState();
    if (typeof updateSettingsHeaderStatus === 'function') updateSettingsHeaderStatus();
}

// ========== 配置完整性检查 ==========
function checkConfigReady() {
    const config = PresetManager.getActiveCallConfig();
    if (!config.apiKey && !config.officialAccountId) return { ready: false, message: '请先配置 AI 密钥' };
    const validation = PresetManager.validateScoringUnits();
    if (!validation.valid) {
        const labels = validation.missingMaxScore.map(u => u.label).join('、');
        return { ready: false, message: `请先配置满分：${labels}` };
    }
    return { ready: true };
}

function updateMainButtonState() {
    const btn = document.querySelector('.ai-grade-btn');
    if (!btn || window.aiGradingState.isRunning || window.aiGradingState.hasUnsavedChanges) return;
    const check = checkConfigReady();
    if (!check.ready) {
        btn.textContent = '请先完成配置';
        btn.classList.add('needs-config');
    } else {
        btn.textContent = 'AI 批改';
        btn.classList.remove('needs-config');
    }
}

// ========== 批阅份数进度显示（支持拖动） ==========
function renderBatchProgress() {
    const batch = window.aiGradingState.batchProgress;
    if (!batch.enabled) {
        // 如果未启用，移除进度条
        const existing = document.getElementById('ai-batch-progress');
        if (existing) existing.remove();
        return;
    }

    let container = document.getElementById('ai-batch-progress');
    if (!container) {
        // 创建进度条容器
        container = document.createElement('div');
        container.id = 'ai-batch-progress';
        getUIRoot().appendChild(container);

        // 注入样式
        const style = document.createElement('style');
        style.id = 'ai-batch-progress-style';
        style.textContent = `
            #ai-batch-progress {
                position: fixed !important;
                top: 0 !important;
                left: 50% !important;
                transform: translateX(-50%) !important;
                z-index: 99998 !important;
                background: rgba(255, 255, 255, 0.95) !important;
                backdrop-filter: blur(12px) !important;
                border-bottom: 1px solid rgba(0,0,0,0.08) !important;
                box-shadow: 0 2px 12px rgba(0,0,0,0.06) !important;
                padding: 8px 20px !important;
                display: flex !important;
                align-items: center !important;
                gap: 12px !important;
                font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif !important;
                border-radius: 12px !important;
                min-width: 300px !important;
                transition: box-shadow 0.2s ease !important;
            }
            #ai-batch-progress.dragging {
                box-shadow: 0 8px 24px rgba(0,0,0,0.15) !important;
                opacity: 0.95 !important;
            }
            #ai-batch-progress .progress-drag-handle {
                cursor: grab !important;
                font-size: 16px !important;
                color: #999 !important;
                user-select: none !important;
                padding: 0 4px !important;
                line-height: 1 !important;
            }
            #ai-batch-progress .progress-drag-handle:active {
                cursor: grabbing !important;
            }
            #ai-batch-progress .progress-text {
                font-size: 13px !important;
                font-weight: 500 !important;
                color: #1a1a1a !important;
                white-space: nowrap !important;
            }
            #ai-batch-progress .progress-bar {
                flex: 1 !important;
                height: 8px !important;
                background: rgba(0,0,0,0.08) !important;
                border-radius: 4px !important;
                overflow: hidden !important;
            }
            #ai-batch-progress .progress-fill {
                height: 100% !important;
                background: #0052FF !important;
                border-radius: 4px !important;
                transition: width 0.3s ease !important;
            }
            #ai-batch-progress .progress-fill.complete {
                background: #34A853 !important;
            }
            #ai-batch-progress .progress-btn {
                padding: 4px 10px !important;
                font-size: 11px !important;
                font-weight: 500 !important;
                border: 1px solid rgba(0,0,0,0.12) !important;
                border-radius: 6px !important;
                background: transparent !important;
                color: #666 !important;
                cursor: pointer !important;
                transition: all 0.2s !important;
            }
            #ai-batch-progress .progress-btn:hover {
                background: rgba(0,0,0,0.04) !important;
                color: #1a1a1a !important;
            }
        `;
        document.head.appendChild(style);

        // 恢复保存的位置
        const savedPos = sessionStorage.getItem('ai-batch-progress-pos');
        if (savedPos) {
            try {
                const pos = JSON.parse(savedPos);
                container.style.left = pos.left + 'px';
                container.style.top = pos.top + 'px';
                container.style.transform = 'none';
            } catch (e) {}
        }

        // 实现拖动功能
        setupDraggable(container);
    }

    const current = batch.currentCount;
    const target = batch.targetCount;
    const percent = target > 0 ? Math.min((current / target) * 100, 100) : 0;
    const isComplete = target > 0 && current >= target;

    container.innerHTML = `
        <span class="progress-drag-handle" title="拖动移动位置">⠿</span>
        <span class="progress-text">📊 批阅进度: ${current}/${target} (${Math.round(percent)}%)</span>
        <div class="progress-bar">
            <div class="progress-fill${isComplete ? ' complete' : ''}" style="width: ${percent}%"></div>
        </div>
        <button class="progress-btn">重置</button>
    `;
    container.querySelector('.progress-btn').addEventListener('click', resetBatchProgress);
}

// ========== 拖动逻辑（直接绑定到拖动手柄） ==========
function setupDraggable(element) {
    // 使用事件委托，在容器上监听 mousedown
    element.addEventListener('mousedown', (e) => {
        // 检查是否点击了拖动手柄
        if (!e.target.classList.contains('progress-drag-handle')) return;

        e.preventDefault();
        e.stopPropagation();

        const startX = e.clientX;
        const startY = e.clientY;

        // 获取当前位置
        const rect = element.getBoundingClientRect();
        const startLeft = rect.left;
        const startTop = rect.top;

        // 移除 transform，使用绝对定位（必须用 setProperty + important 覆盖 CSS !important）
        element.style.setProperty('transform', 'none', 'important');
        element.style.setProperty('left', startLeft + 'px', 'important');
        element.style.setProperty('top', startTop + 'px', 'important');

        element.classList.add('dragging');

        // mousemove 处理器
        const onMouseMove = (moveE) => {
            const deltaX = moveE.clientX - startX;
            const deltaY = moveE.clientY - startY;

            let newLeft = startLeft + deltaX;
            let newTop = startTop + deltaY;

            // 边界限制
            const maxLeft = window.innerWidth - element.offsetWidth;
            const maxTop = window.innerHeight - element.offsetHeight;
            newLeft = Math.max(0, Math.min(newLeft, maxLeft));
            newTop = Math.max(0, Math.min(newTop, maxTop));

            element.style.setProperty('left', newLeft + 'px', 'important');
            element.style.setProperty('top', newTop + 'px', 'important');
        };

        // mouseup 处理器
        const onMouseUp = () => {
            element.classList.remove('dragging');

            // 移除事件监听器
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);

            // 保存位置
            try {
                sessionStorage.setItem('ai-batch-progress-pos', JSON.stringify({
                    left: parseInt(element.style.left),
                    top: parseInt(element.style.top)
                }));
            } catch (e) {}
        };

        // 绑定事件到 window
        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
    });
}

// ========== 恢复批改（从暂停状态） ==========
function resumeGrading(btn) {
    cancelGradingResume();
    window.aiGradingState.questionGuardSession = null;
    window.aiGradingState.isRunning = true;
    window.aiGradingState.isPaused = false;
    window.aiGradingState.errorRetryCount = 0;

    const config = PresetManager.getCurrentConfig();
    window.aiGradingState.gradingMode = window.__AI_MARKER_ADAPTER__?.requiresGradingConfirmation?.()
        ? 'trial' : config.gradingMode || 'normal';
    if (config.questionGuard?.enabled === true && !supportsQuestionGuard()) {
        showToast('当前平台暂不支持题号校验，请核对题目和评分方案');
    }
    if (typeof GradingTelemetry !== 'undefined') GradingTelemetry.single()?.status('running');
    if (typeof DiagnosticLog !== 'undefined') {
        DiagnosticLog.grading('grading-resumed', null, { mode: window.aiGradingState.gradingMode }, { persist: true });
    }

    btn.classList.remove('paused', 'unattended', 'trial');
    btn.classList.add('running');
    if (window.aiGradingState.gradingMode === 'unattended') {
        btn.textContent = '自动批改中…';
        btn.classList.add('unattended');
    } else if (window.aiGradingState.gradingMode === 'trial') {
        btn.textContent = '试改中…';
        btn.classList.add('trial');
    } else {
        btn.textContent = '暂停';
    }

    closeSettingsPanel();
    startAutoGrading();
}

// ========== 主按钮点击逻辑 ==========
function toggleAutoGrading(event) {
    if (cancelGradingResume()) {
        showToast('已取消自动继续，批改保持暂停');
        return;
    }
    if (typeof DiagnosticLog !== 'undefined') DiagnosticLog.record('core/ui-button.js', '切换批改运行状态', {
        running: window.aiGradingState.isRunning, paused: window.aiGradingState.isPaused,
        userEvent: event ? { type: event.type, trusted: event.isTrusted, detail: event.detail } : undefined,
    });
    const btn = document.querySelector('.ai-grade-btn');
    const adapter = window.__AI_MARKER_ADAPTER__;
    if (!window.aiGradingState.isRunning) {
        const startError = adapter?.getGradingStartError?.();
        if (startError) {
            showToast(startError);
            return;
        }
    }
    if (!window.aiGradingState.isRunning && !window.aiGradingState.hasUnsavedChanges &&
        adapter?.isMultiPaperMode?.()) {
        closeSettingsPanel({ immediate: true });
        openMultiPaperReview(adapter).catch(error => {
            console.error('[阅卷] 无法开启同屏批改', error);
            showToast('暂时无法打开同屏批改，请核对评分设置后重试');
        });
        return;
    }
    btn.disabled = true;
    setTimeout(() => btn.disabled = false, 800);

    if (!window.aiGradingState.isRunning && window.aiGradingState.hasUnsavedChanges) {
        safeAlert('配置已修改，请先点击配置面板上的【保存】按钮。');
        openSettingsPanel();
        const saveBtn = document.getElementById('save-config-btn');
        if (saveBtn) {
            saveBtn.style.transform = 'scale(1.02)';
            setTimeout(() => saveBtn.style.transform = 'scale(1)', 200);
        }
        return;
    }

    if (window.aiGradingState.isRunning) {
        if (typeof DiagnosticLog !== 'undefined') {
            DiagnosticLog.grading('grading-paused', window.aiGradingState.activeRun, { reason: 'user-action' }, { persist: true });
        }
        window.aiGradingState.isPaused = true;
        window.aiGradingState.isRunning = false;
        if (typeof GradingTelemetry !== 'undefined') GradingTelemetry.single()?.status('paused');
        invalidateGradingRun();

        // 清除无人值守模式的自动刷新标记，防止暂停后页面被自动重载
        sessionStorage.removeItem('ai-grading-auto-resume');
        sessionStorage.removeItem('ai-grading-retry-count');

        btn.textContent = '继续批改';
        btn.classList.remove('running', 'unattended');
        btn.classList.add('paused');

        const dialog = document.getElementById('auto-submit-dialog');
        if (dialog) dialog.remove();
        hideStreamPanel();
    } else {
        // 配置完整性检查
        const configCheck = checkConfigReady();
        if (!configCheck.ready) {
            openSettingsPanel();
            showToast(configCheck.message);
            return;
        }

        const batch = window.aiGradingState.batchProgress;

        // 批阅目标已达，弹窗询问用户意图
        if (batch.enabled && batch.reached) {
            showBatchTargetDialog(batch.targetCount).then(action => {
                if (action === 'stop') return; // 不再批阅，保持暂停
                if (action === 'reset') resetBatchProgress();
                if (action === 'continue') batch.limitExempt = true;
                resumeGrading(btn);
            });
            return;
        }

        resumeGrading(btn);
    }
}

// ========== 停止打分 ==========
function stopAutoGrading() {
    window.aiGradingState.acceptedStepWarning = null;
    if (typeof GradingTelemetry !== 'undefined') GradingTelemetry.single()?.stop();
    invalidateGradingRun();
    window.aiGradingState.gradingTaskId = null;
    window.aiGradingState.isRunning = false;
    window.aiGradingState.isPaused = false;
    window.aiGradingState.gradingMode = window.__AI_MARKER_ADAPTER__?.requiresGradingConfirmation?.()
        ? 'trial' : PresetManager.getCurrentConfig()?.gradingMode || 'normal';
    window.aiGradingState.errorRetryCount = 0;
    window.aiGradingState.outputLimitPolicy = null;
    if (window.aiGradingState.abortController) window.aiGradingState.abortController.abort();

    const btn = document.querySelector('.ai-grade-btn');
    if (btn) { btn.textContent = 'AI 批改'; btn.classList.remove('running', 'paused', 'unattended', 'trial'); }
    const dialog = document.getElementById('auto-submit-dialog');
    if (dialog) dialog.remove();
    hideStreamPanel();

    if (window.aiGradingState.hasUnsavedChanges) markUnsavedChanges();
}
