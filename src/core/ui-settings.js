const QUESTION_ONBOARDING_DISABLED = 'ai-grading-hide-question-onboarding';

function saveQuestionOnboardingPreference(disabled) {
    try {
        GM_setValue(QUESTION_ONBOARDING_DISABLED, disabled);
        return GM_getValue(QUESTION_ONBOARDING_DISABLED, false) === disabled;
    } catch (_) { return false; }
}

let settingsViewportCleanup, settingsActionToolbar, cloudToolbar;

const ANSWER_CHECK_SETTING_IDS = {
    blankPositive: 'answer-check-blank-positive',
    unreadable: 'answer-check-unreadable',
    conflict: 'answer-check-conflict'
};

function readAnswerCheckSettings(root) {
    return Object.fromEntries(Object.entries(ANSWER_CHECK_SETTING_IDS).map(([rule, id]) =>
        [rule, root.querySelector('#' + id)?.checked === true]));
}

function refreshAnswerCheckOptions(root) {
    const anyAnswerChecks = Object.values(readAnswerCheckSettings(root)).some(Boolean);
    const legacy = root.querySelector('#answer-status-check');
    if (legacy) legacy.checked = anyAnswerChecks;
    const pacing = root.querySelector('#human-pacing-enabled')?.checked === true;
    for (const [target, visible] of [
        ['auto-resume-options', root.querySelector('#auto-resume-enabled')?.checked],
        ['answer-status-options', anyAnswerChecks],
        ['scoped-question-options', root.querySelector('#scoped-question-evidence')?.checked],
        ['answer-review-options', root.querySelector('#answer-review-enabled')?.checked],
        ['human-pacing-delay-options', pacing],
        ['human-pacing-rest-area', pacing],
        ['human-pacing-rest-options', pacing && root.querySelector('#human-pacing-rest-enabled')?.checked]
    ]) {
        const options = root.querySelector('#' + target);
        if (!options) continue;
        options.hidden = !visible;
        options.querySelectorAll('input, select, textarea').forEach(field => { field.disabled = !visible; });
    }
}

// ========== 创建配置面板（侧边栏） ==========
function createSettingsPanel(options) {
    if (document.getElementById('ai-grading-settings')) return;
    if (document.getElementById('ai-settings-overlay')) return;
    ensureModalStyles();

    // 遮罩层
    const overlay = document.createElement('div');
    overlay.id = 'ai-settings-overlay';
    overlay.style.cssText = `
        position: fixed; top: 0; left: 0; right: 0; bottom: 0;
        background: rgba(0,0,0,0.25); backdrop-filter: blur(4px);
        z-index: 2147483638; opacity: 0; pointer-events: none;
        transition: opacity 0.3s cubic-bezier(0.16, 1, 0.3, 1);
    `;
    getUIRoot().appendChild(overlay);

    const panel = document.createElement('div');
    panel.id = 'ai-grading-settings';
    panel.style.setProperty('display', 'none', 'important');
    panel.innerHTML = `
        <style>
            /* 样式隔离：重置可能被平台影响的属性 */
            #ai-grading-settings, #ai-grading-settings * {
                box-sizing: border-box !important;
            }

            #ai-grading-settings {
                position: fixed !important;
                top: var(--fp-viewport-top, 0px) !important;
                right: var(--fp-viewport-right, 0px) !important;
                height: 100vh !important;
                height: min(100dvh, var(--fp-viewport-height, 100dvh)) !important;
                max-height: var(--fp-viewport-height, 100vh) !important;
                background: rgba(255, 255, 255, 0.96) !important;
                backdrop-filter: blur(24px) saturate(180%) !important; -webkit-backdrop-filter: blur(24px) saturate(180%) !important;
                border-left: 1px solid rgba(0,0,0,0.08) !important;
                box-shadow: -8px 0 40px rgba(0,0,0,0.08) !important;
                z-index: 2147483639 !important;
                font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif !important;
                display: flex !important; flex-direction: column !important;
                transform: translateX(100%) !important;
                transition: transform 0.35s cubic-bezier(0.16, 1, 0.3, 1) !important;
                margin: 0 !important; padding: 0 !important; border: none !important;
                border-radius: 0 !important;
                color: #1a1a1a !important;
                font-size: 14px !important; line-height: 1.5 !important;
            }
            #ai-grading-settings.open { transform: translateX(0) !important; }
            html[data-marker-settings-open] :is(#auto-submit-dialog, #asd-minimized-bar, #correction-panel) {
                z-index: 2147483637 !important;
            }
            #ai-grading-settings.minimized .settings-body { display: none !important; }
            #ai-grading-settings.minimized .settings-action-footer { display: none !important; }

            #ai-grading-settings .sidebar-header {
                padding: 20px 24px 16px !important;
                display: flex !important; justify-content: space-between !important; align-items: center !important;
                border-bottom: 1px solid rgba(0,0,0,0.06) !important;
                flex-shrink: 0 !important;
            }
            #ai-grading-settings .sidebar-header h3 {
                margin: 0 !important; font-size: 16px !important; font-weight: 600 !important;
                color: #1a1a1a !important; letter-spacing: 0.3px !important;
            }
            #ai-grading-settings .header-buttons { display: flex !important; gap: 6px !important; }
            #ai-grading-settings .header-btn {
                background: transparent !important; border: 1px solid rgba(0,0,0,0.08) !important; color: #666 !important;
                width: 28px !important; height: 28px !important; border-radius: 8px !important; cursor: pointer !important;
                transition: all 0.2s !important;
                display: flex !important; justify-content: center !important; align-items: center !important; font-size: 15px !important;
                padding: 0 !important; line-height: 1 !important;
            }
            #ai-grading-settings .header-btn:hover {
                background: rgba(0,0,0,0.04) !important; color: #1a1a1a !important; border-color: rgba(0,0,0,0.15) !important;
            }

            #ai-grading-settings .settings-body {
                flex: 1 !important; overflow-y: auto !important; overflow-x: hidden !important;
                scrollbar-width: thin !important; scrollbar-color: rgba(0,0,0,0.12) transparent !important;
            }
            #ai-grading-settings .settings-body::-webkit-scrollbar { width: 5px !important; }
            #ai-grading-settings .settings-body::-webkit-scrollbar-thumb { background: rgba(0,0,0,0.12) !important; border-radius: 4px !important; }

            #ai-grading-settings .save-btn {
                width: 100% !important; padding: 11px 16px !important; background: #1a1a1a !important;
                color: white !important; border: none !important;
                border-radius: 10px !important; font-size: 13px !important; font-weight: 600 !important;
                cursor: pointer !important; transition: all 0.2s !important;
                letter-spacing: 0.3px !important;
            }
            #ai-grading-settings .save-btn:hover { background: #333 !important; transform: translateY(-1px) !important; box-shadow: 0 4px 16px rgba(0,0,0,0.12) !important; }
            #ai-grading-settings .save-btn.highlight-save { background: #D93025 !important; }
            #ai-grading-settings .save-btn.highlight-save:hover { background: #B3261E !important; }

            /* 标签页 */
            #ai-grading-settings .settings-tabs {
                display: flex !important; border-bottom: 1px solid rgba(0,0,0,0.06) !important;
                background: rgba(0,0,0,0.01) !important;
            }
            #ai-grading-settings .settings-tab {
                flex: 1 !important; padding: 12px 0 !important; text-align: center !important;
                font-size: 13px !important; font-weight: 500 !important;
                color: #86868b !important; cursor: pointer !important; transition: all 0.2s !important;
                border-bottom: 2px solid transparent !important;
                position: relative !important;
            }
            #ai-grading-settings .settings-tab:hover { color: #1a1a1a !important; background: rgba(0,0,0,0.02) !important; }
            #ai-grading-settings .settings-tab.active { color: #1a1a1a !important; border-bottom-color: #1a1a1a !important; }
            #ai-grading-settings .tab-content { display: none !important; }
            #ai-grading-settings .tab-content.active { display: block !important; }

            /* 分组标题 */
            #ai-grading-settings .group-title {
                padding: 18px 24px 6px !important; font-size: 11px !important; font-weight: 700 !important; color: #aaa !important;
                text-transform: uppercase !important; letter-spacing: 1.2px !important;
                display: flex !important; align-items: center !important; gap: 8px !important;
            }
            #ai-grading-settings .group-title::after {
                content: '' !important; flex: 1 !important; height: 1px !important; background: rgba(0,0,0,0.06) !important;
            }
            #ai-grading-settings .group-title .config-warn {
                display: inline-flex !important; align-items: center !important; gap: 3px !important;
                font-size: 10px !important; font-weight: 600 !important; color: #D93025 !important; letter-spacing: 0 !important;
                text-transform: none !important; background: rgba(217,48,37,0.08) !important; padding: 2px 7px !important; border-radius: 4px !important;
            }

            /* 手风琴分组 */
            #ai-grading-settings .form-section {
                border-bottom: 1px solid rgba(0,0,0,0.04) !important;
            }
            #ai-grading-settings .form-section.highlight .section-header { background: rgba(0, 82, 255, 0.02) !important; }
            #ai-grading-settings .section-header {
                padding: 14px 24px !important; cursor: pointer !important; display: flex !important;
                justify-content: space-between !important; align-items: center !important;
                transition: background 0.15s !important; user-select: none !important;
            }
            #ai-grading-settings button.section-header { width: 100%; border: 0; background: transparent; }
            #ai-grading-settings button.section-header:focus-visible { outline: 2px solid var(--fp-primary, #2166ad); outline-offset: -2px; }
            #ai-grading-settings .section-header:hover { background: rgba(0,0,0,0.02) !important; }
            #ai-grading-settings .section-header :is(h4, .section-title) {
                margin: 0 !important; font-size: 12px !important; font-weight: 600 !important; color: #86868b !important;
                text-transform: uppercase !important; letter-spacing: 0.8px !important;
                display: flex !important; align-items: center !important; gap: 6px !important;
            }
            .section-header .section-badge {
                display: inline-block; width: 6px; height: 6px; border-radius: 50%;
                background: #D93025; flex-shrink: 0;
            }
            .section-arrow {
                width: 16px; height: 16px; color: #aaa; transition: transform 0.25s cubic-bezier(0.16, 1, 0.3, 1);
                flex-shrink: 0;
            }
            :is(.form-section,.settings-subsection).collapsed > .section-header .section-arrow { transform: rotate(-90deg); }
            :is(.form-section,.settings-subsection).collapsed > .section-body { display: none; }
            .section-body { padding: 0 24px 16px; }

            /* API 密钥警告横幅 */
            .api-key-warning {
                margin: 0 24px 12px; padding: 10px 14px;
                background: linear-gradient(135deg, #fff5f5 0%, #ffe8e8 100%);
                border: 1px solid rgba(217,48,37,0.2); border-radius: 8px;
                font-size: 12px; color: #D93025; font-weight: 500;
                display: flex; align-items: center; gap: 8px;
                line-height: 1.4;
            }
            .api-key-warning.hidden { display: none; }
            .api-key-warning .warn-icon { font-size: 14px; flex-shrink: 0; }

            .form-group { margin-bottom: 14px; }
            .form-group:last-child { margin-bottom: 0; }
            .form-group label { display: block; margin-bottom: 6px; color: #666; font-size: 12px; font-weight: 500; }
            .form-group input, .form-group select, .form-group textarea {
                width: 100%; padding: 9px 12px;
                background: rgba(0,0,0,0.02);
                border: 1px solid rgba(0,0,0,0.08); border-radius: 8px; box-sizing: border-box;
                font-family: inherit; font-size: 13px; color: #1a1a1a; transition: all 0.2s;
            }
            .form-group input:focus, .form-group select:focus, .form-group textarea:focus {
                outline: none; border-color: #0052FF; background: #fff; box-shadow: 0 0 0 3px rgba(0, 82, 255, 0.08);
            }
            .required-mark { color: #D93025 !important; margin-left: 2px; }
            .field-error {
                display: none; margin-top: 5px; font-size: 11px; color: #D93025 !important;
            }
            .field-error.visible { display: block; }
            .is-invalid {
                border-color: #D93025 !important; background: #fff8f7 !important;
            }
            .form-group input.readonly-field {
                background: rgba(0,0,0,0.04); color: #86868b; cursor: not-allowed;
                border-color: rgba(0,0,0,0.05);
            }
            .form-group textarea { min-height: 72px; resize: vertical; line-height: 1.5; }

            .scoring-table {
                width: 100%; border-collapse: separate; border-spacing: 0;
                border: 1px solid #e1e6ef; border-radius: 8px; overflow: hidden; background: #fff;
            }
            .scoring-table th,
            .scoring-table td {
                padding: 8px; border-bottom: 1px solid #eef2f7; font-size: 12px; text-align: left;
            }
            .scoring-table th {
                background: #f7f8fa; color: #667085 !important; font-weight: 700;
            }
            .scoring-table tr:last-child td { border-bottom: none; }
            .scoring-table .su-label-text {
                display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
                font-weight: 700; color: #172033 !important;
            }
            .scoring-table input,
            .scoring-table select {
                width: 100%; min-width: 0; height: 32px; padding: 6px 8px;
                border: 1px solid #d8dee8; border-radius: 6px; background: #fff;
                font-size: 12px; color: #172033 !important;
            }
            .scoring-table .su-del-btn {
                width: 28px !important; height: 28px !important; padding: 0 !important;
                justify-content: center !important; margin: 0 !important;
            }
            .scoring-table-footer {
                display: flex; justify-content: space-between; align-items: center;
                margin-top: 10px; padding: 8px 10px; background: #f7f8fa;
                border: 1px solid #e1e6ef; border-radius: 8px; font-size: 12px;
            }
            .scoring-total-value {
                font-size: 16px; font-weight: 800; color: #172033 !important;
            }
            .scoring-actions {
                display: flex; gap: 8px; margin-top: 10px;
            }
            .scoring-actions .preset-btn {
                flex: 1; justify-content: center; padding: 0 8px !important;
            }

            .checkbox-group { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
            #ai-grading-settings .checkbox-group input[type="checkbox"] {
                -webkit-appearance: auto !important; appearance: auto !important;
                accent-color: #0052FF !important; width: 15px !important; height: 15px !important;
                display: inline-block !important; visibility: visible !important; opacity: 1 !important;
            }
            .checkbox-group label { margin: 0; font-size: 13px; color: #1a1a1a; font-weight: 500; }

            /* flex 子项默认 min-width:auto，select 最小宽度随最长 option 撑开，
               长方案名会把同排按钮挤出容器——必须 min-width:0 限宽 + wrap 兜底（#268） */
            .preset-controls { display: flex; gap: 6px; margin-bottom: 12px; flex-wrap: wrap; }
            .preset-controls select {
                flex: 1 1 auto; min-width: 0; max-width: 100%;
                padding: 7px 10px; border-radius: 8px; border: 1px solid rgba(0,0,0,0.1);
                background: rgba(0,0,0,0.02); font-size: 13px;
            }
            .preset-btn {
                background: transparent; border: 1px solid rgba(0,0,0,0.1); border-radius: 8px;
                padding: 0 12px; cursor: pointer; font-size: 12px; font-weight: 500; color: #444; transition: all 0.2s;
                height: 34px; display: flex; align-items: center; flex-shrink: 0; white-space: nowrap;
            }
            .preset-btn:hover { background: rgba(0,0,0,0.03); color: #1a1a1a; border-color: rgba(0,0,0,0.2); }
            .preset-btn.danger:hover { color: #D93025; border-color: rgba(217,48,37,0.3); background: rgba(217,48,37,0.04); }

            .mode-segmented {
                display: flex; gap: 0; background: rgba(0,0,0,0.04); border-radius: 10px; padding: 3px;
            }
            .mode-segmented input[type="radio"] { display: none; }
            .mode-segmented label {
                flex: 1; text-align: center; padding: 9px 0; font-size: 13px; font-weight: 500;
                color: #666; cursor: pointer; border-radius: 8px; transition: all 0.25s;
            }
            .mode-segmented input[type="radio"]:checked + label {
                background: #1d1d1f; color: #fff; box-shadow: 0 2px 8px rgba(0,0,0,0.12);
            }
            .mode-segmented input[value="trial"]:checked + label { background: #7c3aed; }
            .mode-segmented input[value="unattended"]:checked + label { background: #D93025; }
            .mode-desc { font-size: 12px; color: #86868b; line-height: 1.5; margin-top: 8px; min-height: 32px; }
            #ai-grading-settings .marker-wallet-line {
                color-scheme: light only; color: #172033; background: #fff; border: 1px solid #dce3ed;
                border-radius: 10px; padding: 9px 12px; display: flex; flex-wrap: wrap; align-items: center;
                justify-content: space-between; gap: 6px 12px; min-width: 0; margin: 10px 0;
            }
            #ai-grading-settings .marker-wallet-line[hidden] { display: none !important; }
            #ai-grading-settings .marker-wallet-summary { display: flex; flex-wrap: wrap; gap: 2px 8px; align-items: baseline; }
            #ai-grading-settings .marker-wallet-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
            #ai-grading-settings .marker-wallet-actions :is(button,a) { min-height: 44px; }
            #ai-grading-settings .marker-wallet-actions .fp-embedded-text-link {
                border: 0; background: transparent; color: #2166ad; font: inherit;
                padding: 4px 8px; border-radius: 6px; cursor: pointer;
            }
            #ai-grading-settings .marker-wallet-actions .fp-embedded-text-link:hover { background: #f1f5f9; }
            #ai-grading-settings .marker-wallet-actions .fp-embedded-text-link:focus-visible { outline: 2px solid #2166ad; }
            #ai-grading-settings .marker-wallet-actions button[hidden] { display: none !important; }
            #ai-grading-settings .quick-model-panel {
                color-scheme: light only; color: #172033; background: #fff; border: 1px solid #dce3ed;
                border-radius: 12px; padding: 14px; display: grid; gap: 10px; min-width: 0;
            }
            #ai-grading-settings .quick-model-panel p { margin: 0; }
            #ai-grading-settings .quick-model-header { display: flex; align-items: center; gap: 4px 10px; min-width: 0; }
            #ai-grading-settings .quick-model-toggle {
                flex: 1; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
                gap: 2px 8px; min-width: 0; text-align: start; background: transparent; color: #172033;
                border: 0; border-radius: 6px; padding: 2px 4px;
            }
            #ai-grading-settings .quick-model-toggle strong { font-size: 15px; }
            #ai-grading-settings .quick-model-current {
                grid-column: 1; grid-row: 2; font-size: 12px; color: #425670; overflow-wrap: anywhere;
            }
            #ai-grading-settings .quick-model-arrow {
                grid-column: 2; grid-row: 1 / span 2; width: 7px; height: 7px; margin-inline-end: 3px;
                border: solid #425670; border-width: 0 2px 2px 0; transform: rotate(45deg);
            }
            #ai-grading-settings .quick-model-toggle[aria-expanded="true"] .quick-model-arrow { transform: rotate(225deg); }
            #ai-grading-settings .quick-model-body { display: grid; gap: 8px; }
            #ai-grading-settings .quick-model-body[hidden] { display: none !important; }
            #ai-grading-settings .quick-model-options { display: grid; gap: 4px; }
            #ai-grading-settings .quick-model-roles, #ai-grading-settings .quick-model-workflows {
                gap: 4px; padding: 4px;
                background: #f0f3f7; border: 1px solid #dce3ed; border-radius: 8px;
            }
            #ai-grading-settings .quick-model-roles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
            #ai-grading-settings .quick-model-panel .quick-model-role {
                padding: 4px 3px; background: transparent; color: #425670; border: 0; border-radius: 6px; font-size: 13px;
            }
            #ai-grading-settings .quick-model-panel .quick-model-role[aria-pressed="true"] {
                background: #172033 !important; color: #fff !important; font-weight: 700;
            }
            #ai-grading-settings .quick-model-workflows { display: flex; flex-wrap: wrap; }
            #ai-grading-settings .quick-model-workflows .quick-model-role {
                flex: 1 0 min(76px, 100%); min-width: 0; overflow-wrap: anywhere;
                display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 2px 5px;
            }
            #ai-grading-settings .quick-workflow-recommendation {
                padding: 1px 4px; border-radius: 4px; background: #e2efff; color: #214f81; font-size: 11px;
            }
            #ai-grading-settings .quick-model-role[aria-pressed="true"] .quick-workflow-recommendation {
                background: rgba(255, 255, 255, 0.18); color: #e7effa !important;
            }
            #ai-grading-settings .quick-model-panel .quick-model-edit {
                justify-self: end; border: 0; padding: 0 8px; background: transparent; color: #2166ad !important; font-size: 12px;
            }
            #ai-grading-settings .quick-model-panel button { min-height: 44px; font: inherit; cursor: pointer; }
            #ai-grading-settings .quick-model-panel button:focus-visible { outline: 2px solid #2166ad; outline-offset: 2px; }
            #ai-grading-settings .quick-model-option {
                display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 3px 8px; align-items: center;
                width: 100%; text-align: start; border: 1px solid #dce3ed; border-radius: 9px;
                padding: 5px 9px; color: #172033; background: #fff; overflow-wrap: anywhere;
            }
            #ai-grading-settings .quick-model-option:hover { background: #f3f6fa; }
            #ai-grading-settings .quick-model-option[aria-pressed="true"] { border-color: #2166ad; background: #edf5ff; }
            #ai-grading-settings .quick-model-tags { display: flex; flex-wrap: wrap; justify-content: end; gap: 3px; }
            #ai-grading-settings .quick-model-tags span { color: #234368; background: #e9f1fa; border-radius: 5px; font-size: 12px; padding: 2px 5px; }
            #ai-grading-settings .quick-model-option .marker-setting-note { grid-column: 1 / -1; }
            #ai-grading-settings .quick-model-fallback { color: #744c16; font-size: 12px; }
            #ai-grading-settings .answer-check-options { margin: 8px 0 0 12px; padding-inline-start: 12px; border-inline-start: 1px solid #dce3ed; }
            #ai-grading-settings .answer-check-options[hidden] { display: none !important; }
            .mode-desc.trial-desc { color: #7c3aed; }
            .mode-desc.unattended-desc { color: #D93025; }

            #ai-grading-settings .settings-action-footer {
                --settings-footer-side: 24px;
                --settings-footer-bottom: 16px;
                display: grid !important;
                grid-template-columns: minmax(0, 1fr) minmax(44px, 1.2fr) !important;
                gap: 8px !important;
                flex: none !important;
                border-top: 1px solid #e1e6ef !important;
                padding: 12px var(--settings-footer-side) var(--settings-footer-bottom) !important;
                padding-right: max(var(--settings-footer-side), env(safe-area-inset-right)) !important;
                padding-bottom: max(var(--settings-footer-bottom), env(safe-area-inset-bottom)) !important;
                padding-left: max(var(--settings-footer-side), env(safe-area-inset-left)) !important;
            }
            #ai-grading-settings .settings-secondary-actions {
                display: flex !important;
                justify-content: flex-end !important;
                min-width: 0 !important;
                gap: 8px !important;
            }
            #ai-grading-settings .settings-secondary-actions > button {
                flex: none !important;
                white-space: nowrap !important;
            }
            #ai-grading-settings .settings-action-footer button:focus-visible {
                outline: 2px solid var(--fp-primary, #2166ad) !important;
                outline-offset: 2px !important;
            }
            #ai-grading-settings .settings-secondary-actions > .fp-embedded-more {
                padding: 8px !important;
                border: 1px solid #d8dee8 !important;
                border-radius: 7px !important;
                background: #fff !important;
                color: #344054 !important;
            }
            .footer-btn {
                flex: 1; padding: 9px 12px; background: transparent; color: #666;
                border: 1px solid rgba(0,0,0,0.1); border-radius: 8px;
                font-size: 12px; font-weight: 500; cursor: pointer; transition: all 0.2s;
                display: flex; align-items: center; justify-content: center; gap: 5px;
            }
            .footer-btn:hover { background: rgba(0,0,0,0.03); color: #1a1a1a; border-color: rgba(0,0,0,0.2); }

            .api-key-link { display: inline-block; margin-top: 6px; font-size: 12px; color: #0052FF; text-decoration: none; font-weight: 500; }
            .api-key-link:hover { text-decoration: underline; }

            /* 关于页面样式 */
            .about-page { padding: 24px; }
            .about-header {
                text-align: center; margin-bottom: 24px; padding-bottom: 20px;
                border-bottom: 1px solid rgba(0,0,0,0.06);
            }
            .about-logo {
                width: 64px; height: 64px; margin: 0 auto 12px;
                background: linear-gradient(135deg, #1a1a1a 0%, #333 100%);
                border-radius: 16px; display: flex; align-items: center; justify-content: center;
                font-size: 28px; color: white;
            }
            .about-title { font-size: 18px; font-weight: 600; color: #1a1a1a; margin: 0 0 4px; }
            .about-version { font-size: 13px; color: #86868b; margin: 0; }
            .channel-badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 11px; font-weight: 500; vertical-align: middle; }
            .channel-badge-stable { background: rgba(52,199,89,0.12); color: rgba(52,199,89,0.9); }
            .channel-badge-preview { background: rgba(255,159,10,0.12); color: rgba(255,159,10,0.9); }
            .channel-badge-dev { background: rgba(88,86,214,0.12); color: rgba(88,86,214,0.9); }
            .about-channel-select { margin-top: 12px; text-align: center; }
            .about-channel-select label { font-size: 12px; color: #86868b; margin-right: 8px; }
            .about-channel-select select { padding: 4px 8px; border: 1px solid rgba(0,0,0,0.1); border-radius: 6px; font-size: 13px; background: #fff; cursor: pointer; }
            .about-channel-hint { font-size: 11px; color: #999; margin-top: 4px; }
            .about-section { margin-bottom: 20px; }
            .about-section-title {
                font-size: 12px; font-weight: 600; color: #86868b; text-transform: uppercase;
                letter-spacing: 0.8px; margin-bottom: 10px;
            }
            .about-links { display: flex; flex-direction: column; gap: 8px; }
            .about-link {
                display: flex; align-items: center; gap: 10px; padding: 10px 12px;
                background: rgba(0,0,0,0.02); border: 1px solid rgba(0,0,0,0.06);
                border-radius: 8px; color: #1a1a1a; text-decoration: none; font-size: 13px;
                transition: all 0.2s;
            }
            .about-link:hover { background: rgba(0,0,0,0.04); border-color: rgba(0,0,0,0.1); }
            .about-link-icon { font-size: 16px; width: 20px; text-align: center; }
            .about-link-icon-svg { display: grid; place-items: center; flex: none; }
            .about-link-text { flex: 1; }
            .about-link-desc { font-size: 11px; color: #86868b; margin-top: 2px; }
            .about-support {
                background: linear-gradient(135deg, #fff9e6 0%, #fff3cc 100%);
                border: 1px solid rgba(255,193,7,0.3); border-radius: 12px; padding: 20px;
                margin-top: 16px;
            }
            .about-support-title { font-size: 15px; font-weight: 600; color: #1a1a1a; margin: 0 0 10px; }
            .about-support-desc { font-size: 13px; color: #666; margin: 0 0 16px; line-height: 1.5; }
            .about-qrcodes { display: flex; gap: 20px; justify-content: center; }
            .about-qrcode { text-align: center; }
            .about-qrcode img {
                width: 140px; height: 140px; border-radius: 10px;
                border: 1px solid rgba(0,0,0,0.1); object-fit: cover;
                box-shadow: 0 2px 12px rgba(0,0,0,0.06);
            }
            .about-qrcode-label { font-size: 12px; color: #666; margin-top: 8px; font-weight: 500; }
            .about-copyright { text-align: center; font-size: 11px; color: #aaa; margin-top: 20px; padding-top: 16px; border-top: 1px solid rgba(0,0,0,0.04); }

            /* CHANGELOG 样式 */
            .changelog-section { margin-top: 20px; }
            .changelog-list { display: flex; flex-direction: column; gap: 0; }
            .changelog-version { padding: 12px 0; border-bottom: 1px solid rgba(0,0,0,0.04); }
            .changelog-version:last-child { border-bottom: none; }
            .changelog-version-header {
                display: flex; align-items: center; gap: 8px; cursor: pointer;
                user-select: none; padding: 2px 0;
            }
            .changelog-version-header:hover .changelog-ver { color: #0052FF; }
            .changelog-ver { font-size: 14px; font-weight: 600; color: #1a1a1a; transition: color 0.15s; }
            .changelog-date { font-size: 11px; color: #aaa; }
            .changelog-items {
                margin: 8px 0 0 0; padding: 0 0 0 14px; list-style: disc;
                font-size: 12px; color: #555; line-height: 1.7;
            }
            .changelog-items li { margin-bottom: 2px; }
            .changelog-items li::marker { color: #ccc; }
            .changelog-toggle {
                width: 14px; height: 14px; color: #bbb; transition: transform 0.2s;
                flex-shrink: 0;
            }
            .changelog-version.collapsed .changelog-toggle { transform: rotate(-90deg); }
            .changelog-version.collapsed .changelog-items { display: none; }

            /* UI refresh: explicit light theme and contrast-safe controls */
            #ai-grading-settings {
                width: min(560px, var(--fp-viewport-width, 100vw)) !important;
                background: #f7f8fa !important;
                border-left: 1px solid #e1e6ef !important;
                box-shadow: -24px 0 70px rgba(18,28,45,0.18) !important;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", sans-serif !important;
                color: #172033 !important;
                color-scheme: light only !important;
            }
            #ai-grading-settings,
            #ai-grading-settings :where(:not(.md-edit-btn)) { color: #172033 !important; }
            #ai-grading-settings .about-link-icon-svg,
            #ai-grading-settings .about-link-icon-svg * { color: inherit !important; }
            #ai-grading-settings .sidebar-header,
            #ai-grading-settings .settings-action-footer {
                background: #fff !important;
                border-color: #e1e6ef !important;
            }
            #ai-grading-settings .sidebar-header h3 {
                font-size: 20px !important;
                font-weight: 750 !important;
                letter-spacing: 0 !important;
            }
            #ai-grading-settings .header-title-wrap {
                min-width: 0 !important;
            }
            #ai-grading-settings .settings-current-line {
                margin-top: 3px !important;
                font-size: 12px !important;
                color: #667085 !important;
                white-space: nowrap !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
            }
            /* 长方案名单独省略号限宽，避免把行尾「未保存」徽标一起裁掉（#268） */
            #ai-grading-settings .settings-current-line #settings-current-preset {
                display: inline-block; max-width: 55%;
                overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
                vertical-align: bottom;
            }
            #ai-grading-settings .settings-unsaved-chip {
                display: none !important;
                margin-left: 6px !important;
                padding: 1px 6px !important;
                border-radius: 999px !important;
                background: #fff4f3 !important;
                color: #c2352b !important;
                font-size: 11px !important;
                font-weight: 700 !important;
                flex-shrink: 0;
            }
            #ai-grading-settings .settings-unsaved-chip.visible {
                display: inline-flex !important;
            }
            #ai-grading-settings .settings-body {
                overflow: hidden !important;
                display: flex !important;
                min-height: 0 !important;
            }
            #ai-grading-settings .settings-tabs {
                display: none !important;
            }
            #ai-grading-settings .settings-shell {
                flex: 1 !important;
                min-height: 0 !important;
                display: grid !important;
                grid-template-columns: 112px minmax(0, 1fr) !important;
                background: #fff !important;
            }
            #ai-grading-settings .settings-nav {
                padding: 12px 10px !important;
                border-right: 1px solid #e1e6ef !important;
                background: #f7f8fa !important;
                display: flex !important;
                flex-direction: column !important;
                gap: 4px !important;
                overflow-y: auto !important;
            }
            #ai-grading-settings .settings-nav-item {
                position: relative !important;
                width: 100% !important;
                min-height: 36px !important;
                padding: 0 26px 0 12px !important;
                border: 1px solid transparent !important;
                border-radius: 7px !important;
                background: transparent !important;
                color: #475467 !important;
                cursor: pointer !important;
                font-size: 13px !important;
                font-weight: 700 !important;
                text-align: left !important;
                transition: background 0.16s, color 0.16s, border-color 0.16s !important;
            }
            #ai-grading-settings .settings-nav-item:hover {
                background: #eef2f7 !important;
                color: #172033 !important;
            }
            #ai-grading-settings .settings-nav-item.active {
                background: #eaf2fb !important;
                border-color: #c9d9eb !important;
                color: #172033 !important;
            }
            #ai-grading-settings .settings-nav-item.active::before {
                content: '' !important;
                position: absolute !important;
                left: 0 !important;
                top: 8px !important;
                bottom: 8px !important;
                width: 3px !important;
                border-radius: 0 3px 3px 0 !important;
                background: #2166ad !important;
            }
            #ai-grading-settings .settings-nav-dot {
                display: none !important;
                position: absolute !important;
                right: 10px !important;
                top: 50% !important;
                width: 7px !important;
                height: 7px !important;
                margin-top: -3.5px !important;
                border-radius: 50% !important;
                background: #d93025 !important;
                box-shadow: 0 0 0 2px #fff !important;
            }
            #ai-grading-settings .settings-nav-item.has-missing .settings-nav-dot {
                display: block !important;
            }
            #ai-grading-settings .settings-pages {
                min-width: 0 !important;
                overflow-y: auto !important;
                overflow-x: hidden !important;
                scrollbar-width: thin !important;
                scrollbar-color: rgba(0,0,0,0.14) transparent !important;
                background: #fff !important;
            }
            #ai-grading-settings .settings-page {
                display: none !important;
                padding: 18px 20px 22px !important;
            }
            #ai-grading-settings .settings-page.active {
                display: block !important;
            }
            #ai-grading-settings .settings-page-title {
                margin: 0 0 14px !important;
                font-size: 15px !important;
                font-weight: 800 !important;
                color: #172033 !important;
            }
            #ai-grading-settings .settings-page-desc {
                margin: -8px 0 16px !important;
                font-size: 12px !important;
                color: #667085 !important;
                line-height: 1.55 !important;
            }
            #ai-grading-settings .settings-page .form-section {
                margin-bottom: 14px !important;
                border: 1px solid #e1e6ef !important;
                border-radius: 8px !important;
                overflow: hidden !important;
            }
            #ai-grading-settings .settings-page .section-header {
                padding: 12px 14px !important;
            }
            #ai-grading-settings .settings-page .section-body {
                padding: 0 14px 14px !important;
            }
            #ai-grading-settings .settings-page .about-page {
                padding: 0 !important;
            }
            #ai-grading-settings .settings-action-footer {
                align-items: center !important;
            }
            #ai-grading-settings .settings-action-footer .save-btn {
                min-width: 0 !important;
                min-height: 44px !important;
                padding: 9px 12px !important;
                border-radius: 7px !important;
            }
            @media (max-width: 520px) {
                #ai-grading-settings .settings-shell {
                    grid-template-columns: 92px minmax(0, 1fr) !important;
                }
                #ai-grading-settings .settings-nav {
                    padding: 10px 8px !important;
                }
                #ai-grading-settings .settings-nav-item {
                    padding-left: 9px !important;
                    padding-right: 20px !important;
                    font-size: 12px !important;
                }
                #ai-grading-settings .settings-page {
                    padding: 14px 14px 18px !important;
                }
                #ai-grading-settings .settings-action-footer {
                    --settings-footer-side: 12px;
                    --settings-footer-bottom: 12px;
                }
            }
            #ai-grading-settings .header-btn,
            #ai-grading-settings .preset-btn,
            #ai-grading-settings .footer-btn {
                background: #fff !important;
                border: 1px solid #d8dee8 !important;
                border-radius: 7px !important;
                color: #344054 !important;
                font-weight: 700 !important;
                box-shadow: none !important;
            }
            #ai-grading-settings .header-btn:hover,
            #ai-grading-settings .preset-btn:hover,
            #ai-grading-settings .footer-btn:hover {
                background: #f3f6fa !important;
                border-color: #c9d2df !important;
            }
            #ai-grading-settings .preset-btn.danger,
            #ai-grading-settings .footer-btn.danger,
            #ai-grading-settings .preset-btn.danger:hover,
            #ai-grading-settings .footer-btn.danger:hover {
                color: #c2352b !important;
                border-color: #efc5c1 !important;
            }
            #ai-grading-settings .marker-service-setting {
                border-top: 1px solid #e1e6ef; padding: 12px 0; margin: 0;
            }
            #ai-grading-settings .marker-setting-heading {
                display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; color: #172033;
            }
            #ai-grading-settings .marker-acct-action, #ai-grading-settings .marker-balance-link {
                min-height: 44px; display: inline-flex; align-items: center;
            }
            #ai-grading-settings .marker-balance-link { text-decoration: none; white-space: nowrap; }
            #ai-grading-settings .marker-account-linked {
                color: #16634e; background: #e8f5ef; font-size: 12px; border-radius: 12px; padding: 2px 8px;
            }
            #ai-grading-settings .marker-setting-note {
                color: #506077; font-size: 13px; line-height: 1.5; margin: 6px 0 0;
            }
            #ai-grading-settings .marker-setting-note:empty { display: none; }
            #ai-grading-settings .marker-route-setting summary {
                min-height: 44px; line-height: 44px; cursor: pointer; color: #506077; font-size: 13px;
            }
            #ai-grading-settings .marker-route-setting select { margin-bottom: 4px; }
            #ai-grading-settings .save-btn,
            #ai-grading-settings .mode-segmented input[type="radio"]:checked + label {
                background: #172033 !important;
                color: #fff !important;
                border-color: #172033 !important;
                box-shadow: none !important;
            }
            #ai-grading-settings .save-btn:hover {
                background: #0f1726 !important;
                box-shadow: 0 8px 18px rgba(18,28,45,0.18) !important;
            }
            #ai-grading-settings .save-btn.highlight-save {
                background: #c2352b !important;
                color: #fff !important;
            }
            #ai-grading-settings .settings-tabs {
                background: #fff !important;
                border-bottom: 1px solid #e1e6ef !important;
                padding: 0 16px !important;
            }
            #ai-grading-settings .settings-tab {
                color: #667085 !important;
                font-weight: 700 !important;
                border-bottom-width: 3px !important;
            }
            #ai-grading-settings .settings-tab.active {
                color: #172033 !important;
                border-bottom-color: #287047 !important;
            }
            #ai-grading-settings .group-title {
                color: #667085 !important;
                letter-spacing: 0.8px !important;
            }
            #ai-grading-settings .form-section {
                background: #fff !important;
                border-bottom: 1px solid #e1e6ef !important;
            }
            #ai-grading-settings .section-header:hover { background: #f3f6fa !important; }
            #ai-grading-settings .section-header :is(h4, .section-title) {
                color: #344054 !important;
                letter-spacing: 0.4px !important;
            }
            #ai-grading-settings .section-arrow { color: #667085 !important; }
            #ai-grading-settings .form-group label,
            #ai-grading-settings .checkbox-group label,
            #ai-grading-settings .about-section-title,
            #ai-grading-settings .changelog-date,
            #ai-grading-settings .about-version,
            #ai-grading-settings .about-link-desc,
            #ai-grading-settings .mode-desc,
            #ai-grading-settings .about-copyright {
                color: #667085 !important;
            }
            #ai-grading-settings .form-group input,
            #ai-grading-settings .form-group select,
            #ai-grading-settings .form-group textarea,
            #ai-grading-settings .preset-controls select {
                background: #fff !important;
                border: 1px solid #d8dee8 !important;
                border-radius: 7px !important;
                color: #172033 !important;
            }
            #ai-grading-settings .form-group input:focus,
            #ai-grading-settings .form-group select:focus,
            #ai-grading-settings .form-group textarea:focus,
            #ai-grading-settings .preset-controls select:focus {
                border-color: #2166ad !important;
                box-shadow: 0 0 0 3px rgba(33,102,173,0.12) !important;
                outline: none !important;
            }
            #ai-grading-settings .mode-segmented {
                background: #eef2f7 !important;
                border: 1px solid #d8dee8 !important;
                border-radius: 8px !important;
            }
            #ai-grading-settings .mode-segmented label {
                color: #475467 !important;
                border-radius: 6px !important;
                font-weight: 700 !important;
            }
            #ai-grading-settings .mode-segmented input[value="trial"]:checked + label,
            #ai-grading-settings .mode-segmented input[value="unattended"]:checked + label {
                color: #fff !important;
            }
            #ai-grading-settings .api-key-link,
            #ai-grading-settings .changelog-version-header:hover .changelog-ver {
                color: #2166ad !important;
            }
            #ai-grading-settings .api-key-warning {
                background: #fff4f3 !important;
                border-color: #efc5c1 !important;
                color: #c2352b !important;
            }
            #ai-grading-settings .about-logo {
                background: #172033 !important;
                color: #fff !important;
                border-radius: 12px !important;
            }
            #ai-grading-settings .about-link {
                background: #fff !important;
                border-color: #e1e6ef !important;
                border-radius: 8px !important;
            }
            #ai-grading-settings .about-link:hover {
                background: #f3f6fa !important;
                border-color: #cbd5e1 !important;
            }
            #ai-grading-settings .about-support {
                background: #fff7e6 !important;
                border-color: #f4d49a !important;
            }
            #ai-grading-settings .about-support-desc,
            #ai-grading-settings .about-qrcode-label,
            #ai-grading-settings .changelog-items {
                color: #475467 !important;
            }
        </style>

        <div class="sidebar-header">
            <div class="header-title-wrap">
                <h3>AI 批改助手</h3>
                <div class="settings-current-line">
                    当前方案：<span id="settings-current-preset">默认配置</span>
                    <span class="settings-unsaved-chip" id="settings-unsaved-chip">未保存</span>
                </div>
            </div>
            <div class="header-buttons">
                <button class="header-btn close-btn" title="关闭">×</button>
            </div>
        </div>

        <div class="settings-tabs">
            <div class="settings-tab active" data-tab="config">配置</div>
            <div class="settings-tab" data-tab="about">关于</div>
        </div>

        <div class="settings-body">
            <!-- 配置标签页 -->
            <div class="tab-content active" id="tab-config">

                <!-- ===== 基本 ===== -->
                <div class="group-title" id="group-basic">基本</div>

                <div class="form-section highlight">
                    <div class="section-header"><h4>选择与绑定方案</h4><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
                    <div class="section-body">
                        <div class="preset-controls">
                            <select id="preset-select"></select>
                            <button class="preset-btn" id="btn-new-preset">新建</button>
                            <button class="preset-btn danger" id="btn-del-preset">删除</button>
                        </div>
                        <div style="display:flex;gap:8px;margin-top:8px;">
                            <button class="footer-btn btn-export-preset" style="flex:1;">导出此方案</button>
                            <button class="footer-btn btn-import-preset" style="flex:1;">导入方案</button>
                        </div>
                        <div class="checkbox-group">
                            <input type="checkbox" id="bind-url-checkbox">
                            <label for="bind-url-checkbox">绑定至当前试题</label>
                        </div>
                    </div>
                </div>

                <div class="form-section">
                    <div class="section-header"><h4>运行模式</h4><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
                    <div class="section-body">
                        <div class="mode-segmented">
                            <input type="radio" name="grading-mode" value="normal" id="mode-normal">
                            <label for="mode-normal">普通模式</label>
                            <input type="radio" name="grading-mode" value="trial" id="mode-trial">
                            <label for="mode-trial">试改模式</label>
                            <input type="radio" name="grading-mode" value="unattended" id="mode-unattended">
                            <label for="mode-unattended">无人模式</label>
                        </div>
                        <div class="mode-desc" id="mode-desc">每批改一份，等待教师确认后提交。</div>
                    </div>
                </div>

                <!-- ===== 批改 ===== -->
                <div class="group-title" id="group-grading">批改</div>

                <div class="form-section">
                    <div class="section-header"><h4>题目与评卷标准</h4><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
                    <div class="section-body">
                        <div class="form-group"><label>题目内容</label><div class="md-preview-container" id="question-preview"><div class="md-preview-content"></div><button class="md-edit-btn" data-field="question" data-label="题目内容">编辑</button></div></div>
                        <div class="form-group"><label>参考答案<span class="required-mark">*</span></label><div class="md-preview-container" id="answer-preview"><div class="md-preview-content"></div><button class="md-edit-btn" data-field="answer" data-label="参考答案">编辑</button></div><div class="field-error" data-for="standard-answer">请填写参考答案</div></div>
                        <div class="form-group"><label>评卷标准<span class="required-mark">*</span></label><div class="md-preview-container" id="rubric-preview"><div class="md-preview-content"></div><button class="md-edit-btn" data-field="rubric" data-label="评卷标准">编辑</button></div><div class="field-error" data-for="grading-rubric">请填写评卷标准</div></div>
                    </div>
                </div>



                <div class="form-section">
                    <div class="section-header"><h4>云端方案</h4></div>
                    <div class="section-body">
                        <div class="fp-embedded-setting-row">
                            <strong id="cloud-current"></strong>
                            <button type="button" class="fp-embedded-text-link" id="cloud-preset-open" data-fp-tooltip="在工具站整理、编辑或下载方案">管理云端方案</button>
                        </div>
                        <div class="mode-desc" id="cloud-status" role="status"></div>
                        <div id="cloud-inbox" hidden>
                            <button type="button" class="preset-btn" id="cloud-preset-receive" data-fp-tooltip="确认后导入并切换方案">接收云端方案</button>
                        </div>
                        <div class="fp-embedded-action-choices" id="cloud-actions">
                            <button type="button" class="preset-btn" id="cloud-push" data-fp-tooltip="将当前方案保存到五加一账号">保存到云端</button>
                            <button type="button" class="preset-btn" id="cloud-list" data-fp-tooltip="从账号中选择要使用的方案">打开云端方案</button>
                            <button type="button" class="preset-btn" id="cloud-share" data-fp-tooltip="保存后生成分享码和链接">分享当前方案</button>
                        </div>
                        <div id="cloud-linked" hidden>
                            <button type="button" class="fp-embedded-text-link" id="cloud-sync" data-fp-tooltip="确认后用云端版本替换本地内容">获取最新版本</button>
                        </div>
                        <div class="form-group" id="cloud-library" hidden>
                            <label for="cloud-files">我的云端方案</label>
                            <select id="cloud-files"></select>
                            <button type="button" class="preset-btn" id="cloud-pull">导入并切换</button>
                        </div>
                        <div class="form-group">
                            <button type="button" id="cloud-import-toggle" class="fp-embedded-text-link" aria-controls="cloud-import-box" aria-expanded="false" data-fp-tooltip="输入他人发来的分享码或链接">使用分享码</button>
                            <div id="cloud-import-box" hidden>
                            <label for="cloud-key">分享码或分享链接</label>
                            <input type="text" id="cloud-key" placeholder="输入分享码或粘贴链接" autocomplete="off" maxlength="256">
                            <button type="button" class="preset-btn" id="cloud-import">打开分享方案</button>
                            </div>
                        </div>
                        <div id="cloud-result" hidden>
                            <div class="mode-desc">持有链接或分享码的人可以查看最新内容。在工具站取消分享后，两者同时失效。</div>
                            <div class="form-group"><label for="cloud-code">分享码</label><input id="cloud-code" readonly>
                            <button type="button" class="preset-btn" id="cloud-copy-code">复制分享码</button></div>
                            <div class="form-group"><label for="cloud-url">分享链接</label><input id="cloud-url" readonly>
                            <button type="button" class="preset-btn" id="cloud-copy-url">复制链接</button></div>
                        </div>

                    </div>
                </div>
                <div class="form-section">
                    <div class="section-header"><h4>配置引导</h4></div>
                    <div class="section-body">
                        <div class="checkbox-group">
                            <input type="checkbox" id="question-onboarding-enabled">
                            <label for="question-onboarding-enabled" style="display:flex;align-items:center;min-height:44px;">切换题目时自动显示配置引导</label>
                        </div>
                    </div>
                </div>
                <div class="form-section">
                    <div class="section-header"><h4>自动重试</h4><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
                    <div class="section-body">
                        <div class="checkbox-group"><input type="checkbox" id="auto-resume-enabled" aria-controls="auto-resume-options" checked><label for="auto-resume-enabled">异常暂停后自动继续</label></div>
                        <div class="mode-desc">当前步骤重试后仍未完成时，等待片刻再继续。手动暂停、达到目标份数或需要人工确认时保持暂停。</div>
                        <div id="auto-resume-options" class="answer-check-options">
                            <div class="form-group"><label for="auto-resume-seconds">等待时间（秒）</label>
                                <input type="number" id="auto-resume-seconds" min="1" max="300" step="1" value="5"></div>
                            <div class="form-group"><label for="auto-resume-limit">最多自动继续次数</label>
                                <input type="number" id="auto-resume-limit" min="1" max="30" step="1" value="5"></div>
                        </div>
                        <div class="settings-subsection collapsed">
                        <div class="section-header"><h4>各模式重试次数与超时处理</h4></div>
                        <div class="section-body">
                        <div class="form-group"><label for="retry-max-retries">普通和试改模式每步最多重试次数</label>
                            <input type="number" id="retry-max-retries" min="0" max="5" step="1" value="3"><div class="mode-desc">取图、评分或填分失败时先重试当前步骤。重新评分可能产生额外费用。</div></div>
                        <div class="form-group">
                            <label for="unattended-retries">无人模式每步最多重试次数</label>
                            <input type="number" id="unattended-retries" min="0" max="5" step="1" value="5">
                            <div class="mode-desc">拉取答卷、取得评分、复查和填分分别按此次数重试。</div>
                        </div>
                        <div class="checkbox-group"><input type="checkbox" id="retry-on-timeout" aria-describedby="retry-timeout-charge-note" checked><label for="retry-on-timeout">超时时也重试</label></div>
                        <div id="retry-timeout-charge-note" class="mode-desc">超时后服务端可能仍在生成。重试可能产生重复计费，可关闭此项。</div>
                        </div>
                        </div>
                    </div>
                </div>
                <div class="form-section">
                    <div class="section-header"><h4>作答防错核对<span style="color:#E67E22;font-size:10px;font-weight:600;">实验性</span></h4><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
                    <div class="section-body">
                        <input type="checkbox" id="answer-status-check" hidden>
                        <div id="answer-status-check-help" class="mode-desc">未选择规则时，按模型给出的有效分数继续。作答部分不清时，普通和无人模式保留可确认的得分。</div>
                        <div class="checkbox-group"><input type="checkbox" id="answer-check-blank-positive" aria-controls="answer-status-options"><label for="answer-check-blank-positive">空白卷却给了正分时核对</label></div>
                        <div class="checkbox-group"><input type="checkbox" id="answer-check-unreadable" aria-controls="answer-status-options"><label for="answer-check-unreadable">整卷无法辨认时核对</label></div>
                        <div class="checkbox-group"><input type="checkbox" id="answer-check-conflict" aria-controls="answer-status-options"><label for="answer-check-conflict">识别内容与作答状态矛盾时核对</label></div>
                        <div id="answer-status-options" class="answer-check-options" hidden>
                            <div class="mode-desc">普通模式先重试，仍需核对时请教师处理。试改模式会在本卷提示核对。</div>
                            <div class="form-group">
                                <label for="unattended-answer-recovery">无人模式遇到需核对的答卷</label>
                                <select id="unattended-answer-recovery" aria-describedby="unattended-answer-recovery-help" disabled>
                                    <option value="pause">暂停并交给教师核对</option>
                                    <option value="recover" selected>先复查原卷，空白判 0 分，有作答则重评</option>
                                    <option value="retry">直接重新评分</option>
                                </select>
                            </div>
                            <div id="unattended-answer-recovery-help" class="mode-desc">选择复查或重评后，将按无人模式的次数上限自动重试。仍无法确认时，请核对原卷。</div>
                        </div>
                        <div class="checkbox-group" style="margin-top:12px;"><input type="checkbox" id="answer-review-enabled" aria-controls="answer-review-options"><label for="answer-review-enabled">将无法辨认答卷的原图保存到评阅历史待复核</label></div>
                        <div class="mode-desc">默认关闭。开启后，需要人工核对无法辨认的答卷时，将原图和评分方案保存到评阅历史。</div>
                        <div id="answer-review-options" class="answer-check-options" hidden>
                            <div class="form-group"><label for="unattended-review-limit">待复核记录上限</label>
                                <input type="number" id="unattended-review-limit" min="1" max="50" step="1" value="5" disabled></div>
                            <div class="mode-desc">达到上限后，仍可继续批改可评分的答卷。</div>
                        </div>
                    </div>
                </div>

                <div id="special-answer-checks" class="form-section collapsed">
                    <button type="button" class="section-header" aria-expanded="false" aria-controls="special-answer-check-options"><span class="section-title">专项增强核对<span style="color:#E67E22;font-size:10px;font-weight:600;">实验性</span></span><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
                    <div class="section-body" id="special-answer-check-options">
                        <div class="checkbox-group" style="margin-top:12px;"><input type="checkbox" id="reference-image-evidence-check"><label for="reference-image-evidence-check">含参考配图题目先独立识图再评分</label></div>
                        <div class="mode-desc">每份多一次识图请求，适合几何、电路和图表题。</div>
                        <div class="checkbox-group" style="margin-top:12px;"><input type="checkbox" id="scoped-question-evidence" aria-controls="scoped-question-options"><label for="scoped-question-evidence">总分题按小问逐项核对</label></div>
                        <div class="mode-desc">先识别每个小问的作答，再逐问给分。平台有多个分数框时，自动使用平台题号和满分。</div>
                        <div id="scoped-question-options" class="answer-check-options" hidden>
                            <div class="form-group">
                                <label for="scoped-question-points">小问与满分清单</label>
                                <textarea id="scoped-question-points" rows="3" placeholder="（1）=4&#10;（2）=6&#10;（3）=7" disabled></textarea>
                            </div>
                            <div class="mode-desc">平台只有总分框时，每行填写一个「题号=满分」。</div>
                        </div>
                    </div>
                </div>

                <div class="form-section">
                    <div class="section-header"><h4>答卷与题号校验</h4></div>
                    <div class="section-body">
                        <div class="checkbox-group"><input type="checkbox" id="paper-guard-enabled" checked><label for="paper-guard-enabled">填分前校验答卷一致性</label></div>
                        <div class="mode-desc" style="font-size:11px;color:#86868b;margin-top:6px;">
                            批改期间若切换答卷，将暂停填分和提交。

                        </div>
                        <div class="checkbox-group" style="margin-top:12px;"><input type="checkbox" id="question-guard-enabled"><label for="question-guard-enabled" style="display:flex;align-items:center;min-height:44px;flex:1;">题号变化时暂停批改（实验性）</label></div>
                        <div class="mode-desc" id="question-guard-help" style="font-size:12px;margin-top:6px;">开启后核对页面题号与小题满分，换题时暂停，请先核对评分方案再继续。默认关闭。</div>
                    </div>
                </div>
                <div class="form-section">
                    <div class="section-header"><h4>提交延迟、休息与用时</h4></div>
                    <div class="section-body">
                        <div class="checkbox-group"><input type="checkbox" id="human-pacing-enabled" aria-controls="human-pacing-delay-options"><label for="human-pacing-enabled">随机延迟后提交</label></div>
                        <div class="mode-desc" style="font-size:11px;color:#86868b;margin-top:6px;">
                            开启后，普通和无人模式会在指定时间内随机等待。默认倒计时为普通 5 秒、无人 1 秒。
                        </div>
                        <div id="human-pacing-delay-options" class="answer-check-options" hidden>
                        <div class="form-group"><label>普通模式延迟区间（秒）</label>
                            <div style="display:flex;gap:8px;align-items:center;">
                                <input type="number" id="human-pacing-normal-min" min="0" max="300" step="1" value="5" style="width:90px;">
                                <span style="color:#86868b;">~</span>
                                <input type="number" id="human-pacing-normal-max" min="0" max="300" step="1" value="15" style="width:90px;">
                            </div>
                        </div>
                        <div class="mode-desc" id="human-pacing-normal-warn" style="font-size:11px;color:#E67E22;margin-top:4px;display:none;">
                            普通模式下限低于 5 秒可能来不及查看评分结果。来不及看时可点「暂停」冻结倒计时；要求逐份审阅请用试改模式。
                        </div>
                        <div class="form-group"><label>无人模式延迟区间（秒）</label>
                            <div style="display:flex;gap:8px;align-items:center;">
                                <input type="number" id="human-pacing-unattended-min" min="0" max="300" step="1" value="0" style="width:90px;">
                                <span style="color:#86868b;">~</span>
                                <input type="number" id="human-pacing-unattended-max" min="0" max="300" step="1" value="8" style="width:90px;">
                            </div>
                        </div>
                        </div>
                        <div id="human-pacing-rest-area" class="answer-check-options" hidden>
                        <div class="checkbox-group" style="margin-top:10px;"><input type="checkbox" id="human-pacing-rest-enabled" aria-controls="human-pacing-rest-options"><label for="human-pacing-rest-enabled">随机休息<span style="color:#E67E22;font-size:10px;font-weight:600;">实验性</span></label></div>
                        <div id="human-pacing-rest-options" class="answer-check-options" hidden>
                        <div class="form-group"><label>每批改
                            <input type="number" id="human-pacing-rest-every" min="1" max="500" step="1" value="20" style="width:70px;"> 份后，随机休息
                            <input type="number" id="human-pacing-rest-min" min="1" max="3600" step="1" value="30" style="width:80px;"> ~
                            <input type="number" id="human-pacing-rest-max" min="1" max="3600" step="1" value="180" style="width:80px;"> 秒
                        </label></div>
                        <div class="mode-desc" style="font-size:11px;color:#86868b;margin-top:4px;">
                            休息期间显示固定横幅与倒计时，可点「立即继续」跳过。
                        </div>
                        </div>
                        </div>
                        <div class="checkbox-group" style="margin-top:10px;"><input type="checkbox" id="human-pacing-record-duration" checked><label for="human-pacing-record-duration">记录每卷实际用时</label></div>
                        <div class="mode-desc" style="font-size:11px;color:#86868b;margin-top:4px;">
                            在评阅历史中显示每份答卷从开始批改到提交的用时。
                        </div>
                    </div>
                </div>
                <div class="form-section">
                    <div class="section-header"><h4>批阅份数</h4></div>
                    <div class="section-body">
                        <div class="checkbox-group">
                            <input type="checkbox" id="batch-enabled-checkbox">
                            <label for="batch-enabled-checkbox">启用批阅份数限制</label>
                        </div>
                        <div style="font-size:12px;color:#86868b;margin-top:4px;margin-bottom:12px;">达到目标份数后自动暂停批改</div>
                        <div class="form-group" id="batch-count-group">
                            <label>目标批阅份数</label>
                            <input type="number" id="batch-target-count" min="1" max="9999" placeholder="例如：50" style="width:100%;">
                        </div>
                        <div id="batch-status" style="font-size:12px;color:#86868b;margin-top:8px;"></div>
                        <div id="zhixue-quota-setting" class="settings-subsection answer-check-options" hidden>
                            <button type="button" class="section-header" aria-expanded="true" aria-controls="zhixue-quota-options">
                                <span class="section-title">智学网</span>
                                <svg class="section-arrow" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
                            </button>
                            <div class="section-body" id="zhixue-quota-options">
                        <div class="checkbox-group">
                            <input type="checkbox" id="zhixue-continue-quota" aria-describedby="zhixue-continue-quota-desc">
                            <label for="zhixue-continue-quota" style="display:flex;align-items:center;min-height:44px;flex:1;">本题分配量完成后继续多阅（实验性）</label>
                        </div>
                        <div id="zhixue-continue-quota-desc" class="mode-desc">适用于智学网考试阅卷的无人批改，默认关闭。开启后，平台允许多阅时会继续领取本题答卷，达到批阅目标或需要换题时停止。</div>
                    </div>
                </div>

                    </div>
                </div>
                <div class="form-section">
                    <div class="section-header"><h4>评分结果详略</h4></div>
                    <div class="section-body">
                        <div class="mode-segmented">
                            <input type="radio" name="output-mode" value="detailed" id="output-mode-detailed">
                            <label for="output-mode-detailed">详细（默认）</label>
                            <input type="radio" name="output-mode" value="score-only" id="output-mode-score-only">
                            <label for="output-mode-score-only">精简（仅分数）<span style="color:#E67E22;font-size:10px;font-weight:600;">实验性</span></label>
                        </div>
                        <div class="mode-desc" id="output-mode-desc">输出答案复述、评分依据、分数计算与评语，可解释性强。</div>
                    </div>
                </div>

                <div class="form-section">
                    <div class="section-header"><h4>分数设置</h4><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
                    <div class="section-body">
                        <div id="scoring-units-container">
                            <input type="hidden" id="scoring-round-step" value="1">
                            <input type="hidden" id="scoring-round-method" value="round">
                            <input type="hidden" id="scoring-max-score" value="0">
                            <table class="scoring-table">
                                <colgroup>
                                    <col style="width:40%;">
                                    <col style="width:24%;">
                                    <col style="width:26%;">
                                    <col style="width:10%;">
                                </colgroup>
                                <thead>
                                    <tr>
                                        <th>小题</th>
                                        <th>小题分<span class="required-mark">*</span></th>
                                        <th>步长</th>
                                        <th></th>
                                    </tr>
                                </thead>
                                <tbody id="scoring-units-list"></tbody>
                            </table>
                            <div id="scoring-step-warning" class="mode-desc" role="status" hidden></div>
                            <datalist id="su-step-presets"><option value="1"></option><option value="0.5"></option><option value="0.25"></option><option value="0.1"></option></datalist>
                            <div class="scoring-table-footer">
                                <span>总分</span>
                                <span><span class="scoring-total-value" id="scoring-total-score">0</span> 分</span>
                            </div>
                            <div class="scoring-actions">
                                <button class="preset-btn" id="btn-detect-inputs">${window.__AI_MARKER_ADAPTER__?.scoreDetectionLabel || '检测页面输入框'}</button>
                            </div>
                            <div class="mode-desc" style="font-size:12px;margin-top:8px;">${window.__AI_MARKER_ADAPTER__?.scoreDetectionDescription || (window.__AI_MARKER_ADAPTER__?.scoreDetectionLabel ? '读取当前题目的满分和分值间隔。' : '评分项根据页面输入框生成；如果没有正确检测，请联系作者适配。')}</div>
                        </div>
                        <div id="scoring-units-warning" style="display:none;margin-top:8px;padding:8px 12px;background:rgba(217,48,37,0.06);border:1px solid rgba(217,48,37,0.15);border-radius:8px;font-size:12px;color:#D93025;">
                            请为所有评分单元填写小题分后再保存
                        </div>
                    </div>
                </div>

                <!-- ===== AI 配置 ===== -->
                <div class="group-title" id="group-ai">AI 配置</div>

                <!-- 工作流选择 -->
                <div class="form-section highlight">
                    <div class="section-header"><h4>批改工作流</h4><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
                    <div class="section-body">
                        <div class="form-group">
                            <label>当前工作流</label>
                            <div class="preset-controls">
                                <select id="workflow-select"></select>
                                <button class="preset-btn" id="btn-edit-workflow">编辑</button>
                                <button class="preset-btn danger" id="btn-del-workflow">删除</button>
                                <button class="preset-btn" id="btn-new-workflow">新建</button>
                            </div>
                            <div id="workflow-desc" style="font-size:12px;color:#86868b;margin-top:4px;"></div>
                        </div>
                        <div id="workflow-model-info" style="font-size:12px;color:#666;background:rgba(0,0,0,0.02);padding:8px 12px;border-radius:6px;margin-top:8px;"></div>
                    </div>
                </div>

                <!-- 供应商模型管理 -->
                <div class="form-section">
                    <div class="section-header">
                        <h4>供应商与模型<span class="section-badge" id="api-key-badge" style="display:none;"></span></h4>
                        <svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    </div>
                    <div class="section-body">
                        <div class="form-group">
                            <label for="ai-provider">供应商</label>
                            <div class="preset-controls">
                                <select id="ai-provider"></select>
                                <button class="preset-btn" id="btn-new-provider">添加供应商</button>
                                <button class="preset-btn danger" id="btn-del-provider">删除供应商</button>
                            </div>
                        </div>
                        <div class="form-group" id="custom-endpoint-field"><label for="api-endpoint">服务网关 URL</label><input type="text" id="api-endpoint"></div>
                        <div class="marker-service-setting" id="official-account-field" hidden>${markerAccountControls()}</div>
                        <details id="manual-api-field" class="form-group" open>
                            <summary style="line-height:44px;cursor:pointer;">手动配置 API 密钥</summary>
                            <label for="api-key">API 密钥</label>
                            <input type="password" id="api-key" autocomplete="off" placeholder="输入 API 密钥">
                            <div id="api-key-link-container" hidden><a href="${markerAccountPortalUrl('/keys')}" target="_blank" rel="noopener noreferrer" class="api-key-link">获取 API 密钥</a></div>
                        </details>
                        <div class="form-group marker-service-setting" id="official-endpoint-field" hidden>
                            <div class="fp-embedded-setting-row">
                                <strong>批改线路</strong>
                                <button type="button" class="preset-btn marker-acct-action" id="official-route-test">测试线路</button>
                            </div>
                            <div class="fp-embedded-action-choices">
                                <p class="marker-setting-note" id="official-route-test-status" role="status"></p>
                                <button type="button" class="fp-embedded-text-link" id="official-route-use-tested" hidden></button>
                            </div>
                            <details class="marker-route-setting">
                                <summary>线路设置 · <span id="official-route-selection">自动选择</span></summary>
                                <select id="official-endpoint" aria-label="批改线路"></select>
                            </details>
                        </div>
                        ${markerWalletMarkup('ai')}
                        <section class="quick-model-panel" id="quick-model-for-ai" aria-label="工作流与模型"></section>
                        <div class="settings-subsection collapsed">
                            <div class="section-header"><h4>维护模型列表</h4></div>
                            <div class="section-body">
                            <div id="model-list" style="margin-bottom:8px;"></div>
                            <div style="display:flex;gap:8px;">
                                <input type="text" id="new-model-id" placeholder="模型ID (如 doubao-seed-2-0-mini)" style="flex:1 1 auto;min-width:0;">
                                <button class="preset-btn" id="btn-add-model">添加</button>
                            </div>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="api-key-warning hidden" id="api-key-warning">
                    <span class="warn-icon">!</span>
                    <span>请连接五加一账号或填写所选供应商的 API 密钥。</span>
                </div>

                <!-- 勤勉加分 -->
                <div class="form-section">
                    <div class="section-header"><h4>勤勉加分</h4><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
                    <div class="section-body">
                        <div class="checkbox-group">
                            <input type="checkbox" id="diligence-enabled">
                            <label for="diligence-enabled">启用勤勉加分</label>
                        </div>
                        <div style="font-size:12px;color:#86868b;margin-top:4px;margin-bottom:12px;">对态度认真但未踩中得分点的学生酌情加分，分数越高权重越低</div>
                        <div id="diligence-config-group">
                            <div class="form-group">
                                <label>最大勤勉分</label>
                                <input type="number" id="diligence-max-bonus" min="1" max="10" value="3">
                                <div style="font-size:11px;color:#86868b;margin-top:4px;">勤勉加分的上限，不超过满分</div>
                            </div>
                            <div class="form-group">
                                <label>衰减强度</label>
                                <select id="diligence-decay-power">
                                    <option value="1">缓慢衰减（高分也给少量加分）</option>
                                    <option value="2" selected>标准衰减（推荐）</option>
                                    <option value="3">快速衰减（仅低分有加分）</option>
                                </select>
                            </div>
                            <div class="form-group">
                                <label>自定义评估标准（可选）</label>
                                <textarea id="diligence-criteria" rows="3" placeholder="例如：字数较多(>15字)且书写较为工整&#10;留空则使用默认评估标准"></textarea>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- 空白答题卡检测 -->
                <div class="form-section">
                    <div class="section-header"><h4>空白答题卡检测</h4><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
                    <div class="section-body">
                        <div class="checkbox-group">
                            <input type="checkbox" id="blank-detection-enabled">
                            <label for="blank-detection-enabled">启用空白卡自动跳过</label>
                        </div>
                        <div style="font-size:12px;color:#86868b;margin-top:4px;margin-bottom:12px;">对没有作答内容的答题卡自动判0分并跳过，减少无效批改。</div>
                        <div id="blank-detection-config-group">
                            <div class="form-group">
                                <label>差异阈值</label>
                                <div style="display:flex;align-items:center;gap:10px;">
                                    <input type="range" id="blank-threshold" min="0.5" max="5" step="0.5" value="1" style="flex:1;">
                                    <span id="blank-threshold-value" style="font-size:13px;font-weight:600;min-width:36px;">1%</span>
                                </div>
                                <div style="font-size:11px;color:#86868b;margin-top:4px;">当前图与范本黑色像素占比的差异阈值，越小越严格</div>
                            </div>
                            <div class="form-group" style="border:1px solid rgba(0,0,0,0.06);border-radius:8px;padding:12px;background:rgba(0,0,0,0.01);">
                                <label style="margin-bottom:8px;">范本管理</label>
                                <div id="blank-ref-detail" style="font-size:12px;color:#86868b;margin-bottom:10px;">范本状态：未采集</div>
                                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                                    <label id="blank-upload-label" style="display:inline-flex;align-items:center;gap:4px;padding:6px 12px;background:#fff;border:1px solid #d8dee8;border-radius:6px;font-size:12px;cursor:pointer;color:#344054;transition:all 0.2s;">
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                                        上传图片采集
                                        <input type="file" id="blank-upload-input" accept="image/*" multiple style="display:none;">
                                    </label>
                                    <button id="blank-clear-ref-btn" style="display:none;padding:6px 12px;background:#fff;border:1px solid #d8dee8;border-radius:6px;font-size:12px;cursor:pointer;color:#D93025;transition:all 0.2s;">清除范本</button>
                                </div>
                                <div style="font-size:11px;color:#86868b;margin-top:8px;">上传空白答题卡图片作为范本，或在批改弹窗中点击「标记为空白卡」自动采集</div>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- ===== 其他 ===== -->
                <div class="group-title" id="group-other">其他</div>

                <div class="form-section">
                    <div class="section-header"><h4>答题卡图片</h4><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
                    <div class="section-body">
                        <div class="checkbox-group">
                            <input type="checkbox" id="save-images-checkbox">
                            <label for="save-images-checkbox">保存答题卡图片</label>
                        </div>
                        <div style="font-size:12px;color:#86868b;margin-top:4px;">关闭后不再保存图片到本地，可节省存储空间</div>
                    </div>
                </div>



                <div class="form-section">
                    <div class="section-header"><h4>备份、导入与重置</h4><svg class="section-arrow" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
                    <div class="section-body">
                        <div style="display:flex;gap:8px;">
                            <button class="footer-btn" id="btn-export-config" style="flex:1;">导出配置</button>
                            <button class="footer-btn" id="btn-import-config" style="flex:1;">导入配置</button>
                        </div>
                        <input type="file" id="import-config-file" accept=".json" style="display:none;">
                        <input type="file" id="import-preset-file" accept=".json" style="display:none;">
                        <div style="font-size:11px;color:#86868b;margin-top:4px;">「导出配置」为全量备份（含所有方案、供应商、工作流）；单方案导出/导入见「方案」或「批改」页</div>
                        <div style="margin-top:10px;">
                            <button class="footer-btn danger" id="btn-reset-config" style="width:100%;">恢复默认设置</button>
                        </div>
                        <div style="font-size:11px;color:#86868b;margin-top:4px;">重置方案、供应商和工作流，并解除此浏览器的五加一账号连接。</div>
                    </div>
                </div>
            </div>

            <!-- 关于标签页 -->
            <div class="tab-content" id="tab-about">
                <div class="about-page">
                    <div class="about-header">
                        <div class="about-logo">AI</div>
                        <h2 class="about-title">AI 批改助手</h2>
                        <p class="about-version">版本 ${SCRIPT_CONFIG.VERSION} <span class="channel-badge channel-badge-${getBuildChannel()}">${getBuildChannelLabel()}</span></p>
                        <div class="about-channel-select">
                            <label for="settings-channel-select">更新渠道</label>
                            <select id="settings-channel-select">
                                <option value="stable">稳定版</option>
                                <option value="preview">预览版</option>
                                <option value="dev">开发版</option>
                            </select>
                            <div class="about-channel-hint">切换渠道将从对应渠道获取更新</div>
                        </div>
                    </div>

                    <div class="about-section">
                        <div class="about-section-title">帮助与支持</div>
                        <div class="about-links">
                            <button type="button" id="btn-export-diagnostics" class="about-link" style="text-align:left;">
                                <span class="about-link-icon about-link-icon-svg">${FivePlusOneEmbeddedUI.renderDecorativeIcon('download')}</span>
                                <span class="about-link-text">
                                    <span>导出诊断包</span>
                                    <span class="about-link-desc" style="display:block;">汇集运行日志、阅卷记录和配置摘要</span>
                                </span>
                            </button>
                            <button type="button" id="btn-upload-diagnostics" class="about-link" style="text-align:left;">
                                <span class="about-link-icon about-link-icon-svg">${FivePlusOneEmbeddedUI.renderDecorativeIcon('upload')}</span>
                                <span class="about-link-text">
                                    <span>上传诊断包</span>
                                    <span class="about-link-desc" style="display:block;">登录五加一账号后提交给支持人员</span>
                                </span>
                            </button>
                            <a href="https://aimarking.five-plus-one.com/" target="_blank" class="about-link">
                                <span class="about-link-icon about-link-icon-svg">${FivePlusOneEmbeddedUI.renderDecorativeIcon('book-open')}</span>
                                <div class="about-link-text">
                                    <div>帮助文档</div>
                                    <div class="about-link-desc">查看使用教程和常见问题</div>
                                </div>
                            </a>
                            <a href="https://github.com/five-plus-one/AI-Marker-Suite" target="_blank" class="about-link">
                                <span class="about-link-icon about-link-icon-svg">${FivePlusOneEmbeddedUI.renderDecorativeIcon('git-branch')}</span>
                                <div class="about-link-text">
                                    <div>GitHub 仓库</div>
                                    <div class="about-link-desc">查看源代码、提交反馈</div>
                                </div>
                            </a>
                            <a href="https://r-l.ink/contact" target="_blank" class="about-link">
                                <span class="about-link-icon about-link-icon-svg">${FivePlusOneEmbeddedUI.renderDecorativeIcon('mail')}</span>
                                <div class="about-link-text">
                                    <div>联系作者</div>
                                    <div class="about-link-desc">反馈问题、请求适配更多平台</div>
                                </div>
                            </a>
                        </div>
                    </div>

                    <div class="about-support">
                        <div class="about-support-title">☕ 支持作者</div>
                        <div class="about-support-desc">如果这个工具对您有帮助，欢迎请作者喝杯咖啡！您的支持是持续更新的动力。</div>
                        <div class="about-qrcodes">
                            <div class="about-qrcode">
                                <img src="https://r-l.ink/paywx1" alt="微信赞赏" onerror="this.style.display='none'">
                                <div class="about-qrcode-label">微信赞赏</div>
                            </div>
                            <div class="about-qrcode">
                                <img src="https://r-l.ink/payzfb1" alt="支付宝赞赏" onerror="this.style.display='none'">
                                <div class="about-qrcode-label">支付宝赞赏</div>
                            </div>
                        </div>
                    </div>

                    <div style="margin-top:16px;">
                        <div class="about-section-title">关注公众号</div>
                        <div style="text-align:center;">
                            <img src="https://r-l.ink/wxmp1" alt="微信公众号" style="width:120px;height:120px;border-radius:8px;border:1px solid rgba(0,0,0,0.1);" onerror="this.style.display='none'">
                            <div style="font-size:11px;color:#86868b;margin-top:4px;">扫码关注公众号获取最新动态</div>
                        </div>
                    </div>

                    <div class="about-section" style="margin-top:20px;">
                        <div class="about-section-title">社区与交流</div>
                        <div class="about-links">
                            <a href="https://five-plus-one.com" target="_blank" class="about-link">
                                <span class="about-link-icon">🌐</span>
                                <div class="about-link-text">
                                    <div>作者主页</div>
                                    <div class="about-link-desc">五加一的星空</div>
                                </div>
                            </a>
                            <a href="https://r-l.ink/s/L9Akf" target="_blank" class="about-link">
                                <span class="about-link-icon">💬</span>
                                <div class="about-link-text">
                                    <div>微信交流群</div>
                                    <div class="about-link-desc">加入微信群交流讨论</div>
                                </div>
                            </a>
                            <a href="https://r-l.ink/s/WbMrR" target="_blank" class="about-link">
                                <span class="about-link-icon">👥</span>
                                <div class="about-link-text">
                                    <div>QQ 交流群</div>
                                    <div class="about-link-desc">加入QQ群交流讨论</div>
                                </div>
                            </a>
                        </div>
                    </div>

                    <div class="about-section changelog-section">
                        <div class="about-section-title">更新日志</div>
                        <div class="changelog-list" id="changelog-list"></div>
                    </div>

                    <div class="about-copyright">
                        <div>AI 批改助手 © ${new Date().getFullYear()} Five Plus One</div>
                        <div style="margin-top:4px;">Made with ❤️ for teachers</div>
                    </div>
                </div>
            </div>
        </div>

        <div class="settings-action-footer">
            <button class="save-btn" id="save-config-btn" type="button" data-fp-tooltip="保存方案">保存并启用</button>
            <div class="settings-secondary-actions" role="group" aria-label="设置操作">
                <button class="footer-btn" id="btn-history" type="button" data-fp-tooltip="评阅历史">评阅历史</button>
                <button class="footer-btn" id="btn-check-update" type="button" data-fp-tooltip="检查更新">检查更新</button>
            </div>
        </div>
    `;
    getUIRoot().appendChild(panel);
    setupSettingsMenuLayout(panel);
    bindQuickModelSettings(panel);
    bindMarkerWalletSettings(panel);

    // 遮罩层点击关闭
    overlay.onclick = () => closeSettingsPanel();
    panel.querySelector('.close-btn').onclick = () => closeSettingsPanel();

    // 标签页切换
    panel.querySelectorAll('.settings-tab').forEach(tab => {
        tab.onclick = () => {
            panel.querySelectorAll('.settings-tab').forEach(t => t.classList.remove('active'));
            panel.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
            tab.classList.add('active');
            panel.querySelector(`#tab-${tab.dataset.tab}`).classList.add('active');
        };
    });

    panel.querySelector('#btn-new-preset').onclick = handleNewPreset;
    panel.querySelector('#btn-del-preset').onclick = handleDeletePreset;
    panel.querySelector('#preset-select').onchange = handlePresetChange;
    panel.querySelector('#save-config-btn').onclick = saveAISettings;

    // Markdown 编辑事件（题目/答案/评分标准）— 点击整个预览容器打开编辑器
    panel.querySelectorAll('.md-preview-container').forEach(function (container) {
        container.onclick = function () {
            var btn = container.querySelector('.md-edit-btn');
            var field = btn ? btn.getAttribute('data-field') : null;
            var label = btn ? btn.getAttribute('data-label') || field : '';
            if (!field) return;
            var mdData = window.__aiMarkdownData || {};
            var fieldData = mdData[field] || { text: '', images: [], format: 'plain' };
            // 获取当前 AI 调用配置（用于 AI 识别功能）
            var callConfig = null;
            try {
                var wfId = document.getElementById('workflow-select')?.value || 'fast';
                var wf = WorkflowManager.getWorkflow(wfId);
                if (wf) {
                    var pName = wf.model?.provider || ProviderManager.data.activeProvider;
                    var mName = wf.model?.model || ProviderManager.data.activeModel;
                    const call = ProviderManager.getCallConfig(pName, mName);
                    if (call) callConfig = { ...call, reasoningEffort: wf.model?.reasoningEffort || '' };
                }
            } catch (e) { /* ignore */ }
            if (typeof openMarkdownEditor === 'function') {
                openMarkdownEditor({
                    field: field,
                    label: label,
                    initialText: fieldData.text,
                    initialImages: fieldData.images,
                    callConfig: callConfig,
                    onConfirm: function (newText, newImages) {
                        window.__aiMarkdownData[field] = {
                            text: newText,
                            images: newImages,
                            format: 'markdown',
                        };
                        if (typeof renderMarkdownPreview === 'function') {
                            renderMarkdownPreview(field, window.__aiMarkdownData[field]);
                        }
                        // 触发批改上下文提示更新
                        if (typeof updateGroupHints === 'function') updateGroupHints();
                        // 标记未保存，避免直接开始批改时跳过保存提示
                        if (typeof markUnsavedChanges === 'function') markUnsavedChanges();
                    },
                });
            }
        };
    });
    panel.querySelector('#btn-history').onclick = () => showHistoryPanel();
    const pageHistoryBtn = panel.querySelector('#btn-history-page');
    if (pageHistoryBtn) pageHistoryBtn.onclick = () => showHistoryPanel();
    panel.querySelector('#btn-check-update').onclick = function() { checkForUpdate(true, this); };

    // 渠道选择器
    const channelSelect = panel.querySelector('#settings-channel-select');
    if (channelSelect) {
        channelSelect.value = getChannelName();
        channelSelect.onchange = async () => {
            const newChannel = channelSelect.value;
            const channelInfo = SCRIPT_CONFIG.CHANNELS[newChannel] || {};
            const label = channelInfo.label || newChannel;
            if (await showConfirmModal(`确定要切换到${label}吗？\n\n切换后将从${label}渠道获取更新，可能安装不同稳定性的版本。`)) {
                GM_setValue('ai-grading-channel', newChannel);
                clearUnsavedChanges();
                showToast(`已切换到${label}，自动保存成功`);
                // 立即检查更新
                setTimeout(() => checkForUpdate(true), 500);
            } else {
                // 用户取消，恢复下拉框值
                channelSelect.value = getChannelName();
            }
        };
    }

    panel.querySelector('#btn-new-provider').onclick = handleNewProvider;
    panel.querySelector('#btn-del-provider').onclick = handleDeleteProvider;
    panel.querySelector('#ai-provider').onchange = handleProviderChange;
    const refreshAccount = bindMarkerAccountControls(panel, () => {
        if (panel.isConnected) updateUIVisibility();
    });
    panel.addEventListener('marker-account-refresh', () => refreshAccount());
    panel.querySelector('#official-endpoint').onchange = handleOfficialEndpointChange;
    const tokenLink = panel.querySelector('#api-key-link-container a');
    tokenLink.onclick = () => { tokenLink.href = markerAccountPortalUrl('/keys'); };
    bindOfficialRouteTest(panel);
    panel.querySelector('#btn-add-model').onclick = handleAddModel;
    panel.querySelector('#new-model-id').onkeydown = (e) => { if (e.key === 'Enter') handleAddModel(); };
    panel.querySelector('#workflow-select').onchange = handleWorkflowChange;
    panel.querySelector('#btn-edit-workflow').onclick = handleEditWorkflow;
    panel.querySelector('#btn-del-workflow').onclick = handleDeleteWorkflow;
    panel.querySelector('#btn-new-workflow').onclick = handleNewWorkflow;

    panel.querySelector('#btn-export-diagnostics').onclick = () => showDiagnosticExport();
    panel.querySelector('#btn-upload-diagnostics').onclick = event => { if (event.isTrusted) showDiagnosticExport(true); };

    // 配置导出
    panel.querySelector('#btn-export-config').onclick = () => {
        const exportData = {
            version: SCRIPT_CONFIG.VERSION,
            timestamp: new Date().toISOString(),
            presets: PresetManager.data,
            providers: ProviderManager.data,
            workflows: WorkflowManager.data,
        };
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const ts = new Date().toISOString().slice(0, 10);
        a.download = `ai-marker-config_${ts}.json`;
        a.click();
        URL.revokeObjectURL(url);
        // 密钥提示（#297）：导出文件含明文 API Key
        showToast('⚠️ 配置已导出（含明文 API Key），请勿公开分享');
    };
    // 配置导入
    const fileInput = panel.querySelector('#import-config-file');
    panel.querySelector('#btn-import-config').onclick = () => fileInput.click();
    fileInput.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const text = await file.text();
            const data = JSON.parse(text);
            if (!data.presets || !data.presets.list || typeof data.presets.list !== 'object') throw new Error('无效的配置文件');
            if (!await showConfirmModal(`确定要导入配置吗？\n文件：${escapeSettingsHtml(file.name)}\n将覆盖当前所有方案和服务商设置。`)) return;
            const prepared = prepareConfigurationImport(data);
            persistConfigurationImport(prepared);
            renderPresetDropdown();
            fillFormFromActivePreset();
            showToast('配置导入成功');
        } catch (err) {
            if (err) showToast('导入失败：' + (err.message || '文件格式错误'));
        } finally {
            fileInput.value = '';
        }
    };

    // ===== 单方案导出/导入（含题目/答案/评分标准的插入图片）=====
    // 按钮可能出现在「方案」「批改」等多页，统一用 class 绑定
    function handleExportPreset() {
        const presetName = PresetManager.data.active;
        const preset = PresetManager.data.list[presetName];
        if (!preset) { showToast('未找到当前方案'); return; }
        // 单方案自包含 JSON：question/answer/rubric 含 images[]（base64），完整携带
        const exportData = {
            type: 'ai-marker-preset',
            version: SCRIPT_CONFIG.VERSION,
            timestamp: new Date().toISOString(),
            name: presetName,
            preset: preset
        };
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const ts = new Date().toISOString().slice(0, 10);
        const safeName = String(presetName).replace(/[\\/:*?"<>|]/g, '_');
        a.download = `ai-marker-preset_${safeName}_${ts}.json`;
        a.click();
        URL.revokeObjectURL(url);
        // 密钥提示（#297）：方案含明文 API Key
        showToast(`⚠️ 方案「${presetName}」已导出（含图片与明文 API Key），请勿公开分享`);
    }

    const presetFileInput = panel.querySelector('#import-preset-file');
    const cloudControls = new Map(Array.from(panel.querySelectorAll('[id^=cloud-]'), el => [el.id.slice(6), el]));
    const cloud = id => cloudControls.get(id);
    const cloudStatus = message => { cloud('status').textContent = message; };
    let cloudBusy = false;
    const refreshInbox = () => {
        if (typeof MARKER_PRESET_IN === 'undefined') return;
        const incoming = GM_getValue(MARKER_PRESET_IN);
        cloud('inbox').hidden = !incoming || incoming.expires <= Date.now();
        if (!cloud('inbox').hidden) cloud('preset-receive').textContent = '接收「' + incoming.document.name + '」';
    };
    panel.addEventListener('marker-account-refresh', refreshInbox);
    window.addEventListener('focus', refreshInbox);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshInbox(); });
    if (typeof GM_addValueChangeListener === 'function') GM_addValueChangeListener(MARKER_PRESET_IN, refreshInbox);
    const cloudErrors = {
        sign_in_required: '未能连接账号，请重新选择刚才的操作并完成登录。',
        changed: '云端已更新，请先同步最新内容，再决定是否保存本地修改。',
        missing_source: '当前账号下找不到原方案，请重新打开云端方案。',
        invalid_preset: '请先保存完整的参考答案和评卷标准。',
        quota_exceeded: '云端空间不足，请先整理方案。',
        not_found: '方案已删除或分享已取消，请核对分享码。',
        duplicate_name: '云端已有同名方案，请先打开该方案，或为本地方案改名。',
        invalid_location: '请检查方案名称和所在文件夹。',
        storage_busy: '当前使用人数较多，请稍后重试。',
        item_limit: '方案数量已达上限，请先整理云端方案。'
    };
    const cloudReady = () => {
        const state = window.aiGradingState;
        const batch = typeof activeMultiPaperReview === 'undefined' ? null : activeMultiPaperReview?.review.view();
        return !state.isRunning && !isGradingContextCurrent(state.activeRun) && !state.hasUnsavedChanges
            && (!batch || (!batch.submitting && (batch.paused || batch.stopped)));
    };
    let pendingCloudDraft;
    function refreshCloudDraft() {
        if (!pendingCloudDraft) return;
        const { key, tab, doc, source, listener } = pendingCloudDraft;
        const saved = GM_getValue(key);
        if (saved?.document && saved.expires > Date.now() && !tab?.closed) return;
        pendingCloudDraft = undefined;
        if (typeof GM_removeValueChangeListener === 'function' && listener != null) GM_removeValueChangeListener(listener);
        GM_deleteValue(key);
        if (!saved?.result) return cloudStatus('可重新打开当前方案并保存到云端。');
        const current = PresetManager.data.list[doc.name];
        if (!current || !current.answer || !current.rubric || JSON.stringify(markerSource(doc.name)) !== JSON.stringify(source)
            || JSON.stringify(portableMarkerPreset(doc.name, current)) !== JSON.stringify(doc)) {
            return cloudStatus('云端已保存。请打开云端方案核对当前本地修改。');
        }
        markerSource(doc.name, saved.result);
        updateCloudSummary();
        cloudStatus('「' + doc.name + '」已保存到云端。');
    }
    window.addEventListener('focus', refreshCloudDraft);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshCloudDraft(); });
    function openSavedPresetDraft(name) {
        const doc = portableMarkerPreset(name, PresetManager.data.list[name]);
        const source = markerSource(name);
        pendingCloudDraft = { ...openMarkerPresetDraft(doc, source), doc, source };
        if (typeof GM_addValueChangeListener === 'function' && typeof GM_removeValueChangeListener === 'function') {
            pendingCloudDraft.listener = GM_addValueChangeListener(pendingCloudDraft.key, refreshCloudDraft);
        }
        cloudStatus('已在工具站打开「' + name + '」。请核对后保存到云端。');
    }
    async function cloudAction(action, openDraft = false) {
        if (cloudBusy) return;
        const state = window.aiGradingState;
        const name = PresetManager.data.active;
        const revision = gradingSettingsRevision();
        const idle = () => cloudReady() && name === PresetManager.data.active && gradingSettingsRevision() === revision;
        if (!idle()) return cloudStatus(state.hasUnsavedChanges ? '请先保存当前方案的修改。' : '请先暂停批改，再操作云端方案。');
        refreshCloudDraft();
        if (openDraft && pendingCloudDraft) return cloudStatus('请在已打开的工具站标签页确认保存。');
        cancelGradingResume();
        cloudBusy = true;
        cloud('result').hidden = true;
        try {
            if (markerPresetSession()) {
                try { await requestCloudPreset({ action: 'list' }); }
                catch (err) { if (err.status !== 401) throw err; }
            }
            if (!markerPresetSession() && openDraft && idle()) {
                return openSavedPresetDraft(name);
            }
            if (!markerPresetSession()) {
                const nonce = markerRandomHex(16);
                GM_setValue(PRESET_CONNECT, { nonce, expires: Date.now() + 180000 });
                cloudStatus('正在连接五加一账号。请在工具站完成登录，然后返回阅卷页继续。');
                const loginTab = GM_openInTab(MARKER_TOOLS_ORIGIN + '/#presets', { active: true, setParent: true });
                const deadline = Date.now() + 180000;
                while (Date.now() < deadline && !markerPresetSession() && GM_getValue(PRESET_CONNECT)?.nonce === nonce && !loginTab?.closed)
                    await new Promise(resolve => setTimeout(resolve, 500));
                if (!markerPresetSession()) {
                    if (GM_getValue(PRESET_CONNECT)?.nonce === nonce) GM_deleteValue(PRESET_CONNECT);
                    throw Error('sign_in_required');
                }
            }
            if (!idle()) return cloudStatus('当前批改状态已变化，请重新操作。');
            cloudStatus('正在处理「' + name + '」…');
            await action(name, idle);
        } catch (err) {
            if (openDraft && err.status === 401 && idle()) {
                try { return openSavedPresetDraft(name); } catch (draftError) { err = draftError; }
            }
            cloudStatus(cloudErrors[err.code] || cloudErrors[err.message] || '暂时无法操作云端方案，请稍后重试。');
        } finally { cloudBusy = false; }
    }
    const cloudClick = (id, fn) => { cloud(id).onclick = () => cloudAction(fn, id === 'push'); };
    async function pullCloud(source, idle, localName) {
        const doc = await requestCloudPreset(source.share
            ? { action: 'open', share: source.share } : { action: 'read', id: source.id });
        if (!idle()) return cloudStatus('本地状态已变化，请重新操作。');
        if (localName && doc.revision === source.revision) return cloudStatus('云端没有新的修改。');
        const name = localName || doc.name;
        const portable = portableMarkerPreset(name, doc.preset);
        const prompt = localName ? '用最新内容更新当前方案？本地修改将被覆盖。'
            : '导入并切换到「' + escapeSettingsHtml(name) + '」？请在批改前核对答案、评卷标准和工作流。';
        if (!await showConfirmModal(prompt) || !idle()) return cloudStatus('已取消同步。');
        if (!await importSinglePreset(portable, { idle, replace: !!localName })) return cloudStatus('本地方案保持不变。');
        markerSource(name, { id: source.id, share: source.share, revision: doc.revision });
        updateCloudSummary();
        cloudStatus('已切换到「' + name + '」。可随时同步最新内容。');
    }
    cloudClick('list', async () => {
        const { items } = await requestCloudPreset({ action: 'list' });
        const files = items.filter(row => !row.folder);
        cloud('files').replaceChildren(...files.map(item => new Option(cloudPresetPath(item, items), item.id)));
        cloud('library').hidden = files.length === 0;
        cloudStatus(files.length ? '请选择需要的云端方案。' : '云端还没有方案，可先保存当前方案。');
    });
    cloudClick('pull', (_, idle) => pullCloud({ id: cloud('files').value }, idle));
    cloud('import').onclick = () => {
        const share = markerShareKey(cloud('key').value);
        if (!share) return cloudStatus('请检查分享码或工具站分享链接。');
        void cloudAction(async (_, idle) => {
            await pullCloud({ share }, idle);
            cloud('key').value = '';
        });
    };
    cloudClick('sync', (name, idle) => {
        const source = markerSource(name);
        if (!source) return cloudStatus('当前方案尚未关联云端。请先保存到云端，或从云端导入。');
        return pullCloud(source, idle, name);
    });
    for (const id of ['push', 'share']) cloudClick(id, async (name, idle) => {
        const share = id === 'share';
        const prompt = share ? '分享「' + escapeSettingsHtml(name) + '」？持有链接或分享码的人将能查看题目、配图、答案、评分规则和后续更新。请确认没有学生个人信息。'
            : '将「' + escapeSettingsHtml(name) + '」保存到云端？若正在分享，分享内容也会更新。';
        if (!await showConfirmModal(prompt) || !idle()) return cloudStatus('已取消操作。');
        cloudStatus(share ? '正在生成分享码…' : '正在保存到云端…');
        const doc = portableMarkerPreset(name, PresetManager.data.list[name]);
        const item = await publishMarkerPreset(doc, markerSource(name), share);
        updateCloudSummary();
        cloudStatus(share ? '分享已就绪。' : '「' + name + '」已保存到云端。');
        if (share) {
            cloud('code').value = item.code;
            cloud('url').value = MARKER_TOOLS_ORIGIN + '/#presets=' + item.share;
            cloud('result').hidden = false;
        }
    });
    for (const id of ['code', 'url']) cloud('copy-' + id).onclick = async () => {
        const input = cloud(id);
        try { await navigator.clipboard.writeText(input.value); cloudStatus('已复制。'); }
        catch (_) { input.focus(); input.select(); cloudStatus('内容已选中，请手动复制。'); }
    };
    cloud('import-toggle').onclick = () => {
        const box = cloud('import-box');
        box.hidden = !box.hidden;
        cloud('import-toggle').setAttribute('aria-expanded', String(!box.hidden));
        if (!box.hidden) cloud('key').focus();
    };
    panel.querySelector('#cloud-preset-open').onclick = () => openMarkerPresets(false);
    panel.querySelector('#cloud-preset-receive').onclick = async () => {
        if (!cloudReady()) return showToast(window.aiGradingState.hasUnsavedChanges
            ? '请先保存当前方案。' : '请先暂停批改，再接收云端方案。');
        cancelGradingResume();
        const name = PresetManager.data.active;
        const revision = gradingSettingsRevision();
        const idle = () => cloudReady() && PresetManager.data.active === name && revision === gradingSettingsRevision();
        const incoming = GM_getValue(MARKER_PRESET_IN, null);
        if (!incoming || incoming.expires <= Date.now()) {
            GM_deleteValue(MARKER_PRESET_IN);
            refreshInbox();
            return showToast('请在工具站选择方案，点击“发送到阅卷页”。');
        }
        if (!await showConfirmModal(`接收方案「${escapeSettingsHtml(incoming.document.name)}」并切换到该方案？`)) return;
        if (await importSinglePreset(incoming.document, { idle: () => idle() && GM_getValue(MARKER_PRESET_IN)?.expires === incoming.expires })) {
            if (incoming.source) markerSource(incoming.document.name, incoming.source);
            if (GM_getValue(MARKER_PRESET_IN)?.expires === incoming.expires) GM_deleteValue(MARKER_PRESET_IN);
            refreshInbox();
            updateCloudSummary();
            cloudStatus('已接收并切换到「' + incoming.document.name + '」。');
        }
    };
    // 注意：批改页的按钮在 shell 重组时动态创建，绑定放到重组完成后（见文件末尾 buildSettingsShell 内）
    presetFileInput.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
            await importSinglePreset(JSON.parse(await file.text()));
        } catch (_) {
            showToast('导入失败，请检查方案文件');
        }
        presetFileInput.value = '';
    };
    async function importSinglePreset(data, options = {}) {
        try {
            if (data.type !== 'ai-marker-preset' || !data.name || !data.preset) {
                throw new Error('不是有效的单方案配置文件');
            }
            const importName = String(data.name).trim();
            if (!importName) throw new Error('方案名称为空');
            // 原型污染护栏（#299 H3）
            if (['__proto__', 'constructor', 'prototype'].includes(importName)) throw new Error('非法方案名称');
            const exists = !!PresetManager.data.list[importName];
            if (exists && !options.replace) {
                const ok = await showConfirmModal(`方案「${escapeSettingsHtml(importName)}」已存在。\n确定要覆盖它吗？\n\n选择「取消」则跳过导入，不影响现有方案。`);
                if (!ok) { presetFileInput.value = ''; return; }
            }
            if (options.idle && !options.idle()) return false;
            // 合并导入：只写入该方案，不影响其他方案/供应商/工作流
            // 导入净化（#296）+ 显式恢复意图解除只读降级（#297）
            PresetManager.data.list[importName] = PresetManager.sanitizePreset(data.preset);
            PresetManager.data.active = importName;
            // 导入旧版本方案时补全新字段（outputMode/retryPolicy 等），与启动时迁移同源
            if (typeof PresetManager.migrateAll === 'function') PresetManager.migrateAll();
            PresetManager._writeDisabled = false;
            if (PresetManager.save() === false) return;
            if (options.idle) {
                if (window.aiGradingState.isPaused) stopAutoGrading();
                if (typeof activeMultiPaperReview !== 'undefined') activeMultiPaperReview?.dispose();
            }
            if (typeof markerSource === 'function') markerSource(importName, null);
            renderPresetDropdown();
            fillFormFromActivePreset();
            showToast(`方案「${importName}」导入成功${exists ? '（已覆盖）' : ''}`);
            return true;
        } catch (err) {
            if (err) showToast('导入失败：' + (err.message || '文件格式错误'));
        }
    }

    // 恢复默认设置
    panel.querySelector('#btn-reset-config').onclick = async () => {
        if (await showConfirmModal('确定要恢复默认设置吗？\n\n将重置：\n• 所有配置方案\n• 供应商与模型\n• 工作流配置\n• 此浏览器的五加一账号连接\n\n此操作不可撤销！')) {
            PresetManager.data = {
                list: { "默认配置": { question: '', answer: '', rubric: '', workflowId: 'fast', gradingMode: 'normal', scoring: { roundStep: 1, roundMethod: 'round' } } },
                active: "默认配置",
                bindings: {}
            };
            if (PresetManager.save() === false) return;
            ProviderManager.data = ProviderManager._getDefault();
            if (ProviderManager.save() === false) return;
            WorkflowManager.data = WorkflowManager._getDefault();
            if (WorkflowManager.save() === false) return;
            if (!await disconnectMarkerAccount() || !saveQuestionOnboardingPreference(false)) {
                panel.dispatchEvent(new Event('marker-account-refresh'));
                showToast('方案与工作流已重置，部分本地设置未能恢复，请重试。');
                return;
            }
            panel.dispatchEvent(new Event('marker-account-refresh'));
            GM_setValue('ai-grading-show-onboarding', true);
            showToast('已恢复默认设置，正在刷新...');
            setTimeout(() => location.reload(), 800);
        }
    };

    const modeDescs = {
        normal: '每批改一份，5秒自动提交或手动确认。支持分数纠错。',
        trial: '试改模式：每次批改后暂停，教师确认分数后才提交。支持分数纠错和提示词优化。',
        unattended: '无人值守：错误时自动重试，静默运行，分析完成后1秒自动跳转提交。'
    };
    const modeDescClasses = { normal: '', trial: 'trial-desc', unattended: 'unattended-desc' };
    panel.querySelectorAll('input[name="grading-mode"]').forEach(radio => {
        radio.addEventListener('change', function() {
            const desc = panel.querySelector('#mode-desc');
            desc.textContent = modeDescs[this.value];
            desc.className = 'mode-desc ' + (modeDescClasses[this.value] || '');
            markUnsavedChanges();
        });
    });

    const questionOnboarding = panel.querySelector('#question-onboarding-enabled');
    questionOnboarding.checked = !GM_getValue(QUESTION_ONBOARDING_DISABLED, false);
    questionOnboarding.onchange = () => {
        if (saveQuestionOnboardingPreference(!questionOnboarding.checked)) return;
        questionOnboarding.checked = !GM_getValue(QUESTION_ONBOARDING_DISABLED, false);
        showToast('配置引导设置尚未保存，请重试。');
    };
    const inputs = panel.querySelectorAll('input:not([name="grading-mode"]):not(#question-onboarding-enabled), textarea, select:not(#preset-select):not(#settings-channel-select):not(#workflow-select)');
    inputs.forEach(input => {
        if (input.id.startsWith('cloud-')) return;
        input.addEventListener('input', () => { refreshScoringTotal(); validateRequiredFields({ showErrors: false }); markUnsavedChanges(); updateSettingsNavBadges(); updateSettingsHeaderStatus(); });
        input.addEventListener('change', () => { refreshScoringTotal(); validateRequiredFields({ showErrors: false }); markUnsavedChanges(); updateSettingsNavBadges(); updateSettingsHeaderStatus(); });
    });
    for (const id of [...Object.values(ANSWER_CHECK_SETTING_IDS), 'scoped-question-evidence', 'answer-review-enabled',
        'auto-resume-enabled', 'human-pacing-enabled', 'human-pacing-rest-enabled']) {
        panel.querySelector('#' + id).addEventListener('change', () => refreshAnswerCheckOptions(panel));
    }

    // API 密钥实时监听：输入变化时更新警告状态
    const apiKeyInput = panel.querySelector('#api-key');
    if (apiKeyInput) {
        apiKeyInput.addEventListener('input', () => {
            const hasKey = apiKeyInput.value.trim().length > 0 || hasSettingsAccount();
            const warning = document.getElementById('api-key-warning');
            const badge = document.getElementById('api-key-badge');
            if (warning) warning.classList.toggle('hidden', hasKey);
            if (badge) badge.style.display = hasKey ? 'none' : 'inline-block';
            updateGroupHints();
        });
    }

    // 批改上下文实时监听（编辑器确认后触发）
    // 注：实时监听现在由 MarkdownEditor 的 onConfirm 回调触发

    // 分数设置交互
    panel.querySelector('#btn-detect-inputs').onclick = () => {
        const adapter = window.__AI_MARKER_ADAPTER__;
        if (adapter && typeof adapter.getScoreInputs === 'function') {
            const inputs = adapter.getScoreInputs();
            if (inputs.length > 0) {
                const list = panel.querySelector('#scoring-units-list');
                list.innerHTML = '';
                inputs.forEach((inp, i) => addScoringUnitItem({ label: inp.label || `第${i + 1}题`,
                    maxScore: inp.maxScore || '', roundStep: (adapter.scoreDetectionLabel || adapter.useDetectedScoreStep) ? inp.roundStep : undefined, source: 'detected' }));
                refreshScoringTotal();
                validateRequiredFields({ showErrors: false });
                const hasEmpty = inputs.some(inp => !(inp.maxScore > 0));
                const detected = hasEmpty ? `已检测到 ${inputs.length} 个输入框，请填写小题分`
                    : `已读取 ${inputs.length} 个评分项`;
                showToast(adapter.scoreDetectionLabel ? `已读取当前题满分 ${inputs[0].maxScore} 分` : detected);
                markUnsavedChanges();
                updateSettingsNavBadges();
            } else {
                showToast(adapter.getScoreDetectionHint?.() || '未检测到分数输入框');
            }
        } else {
            showToast('当前平台不支持自动检测');
        }
    };

    loadSettings();
    renderChangelog();

    // 绑定方案导入导出按钮（方案页 + 批改页）
    // 必须在 createSettingsPanel 内绑定：handleExportPreset/presetFileInput 属于本函数作用域，
    // 且此时 setupSettingsMenuLayout 已执行完、动态按钮已创建
    panel.querySelectorAll('.btn-export-preset').forEach(btn => { btn.onclick = handleExportPreset; });
    panel.querySelectorAll('.btn-import-preset').forEach(btn => { btn.onclick = () => presetFileInput.click(); });

    // 初始化后打开侧边栏（除非调用方要求延迟打开，如 OOBE 场景）
    if (!options || !options.deferOpen) {
        requestAnimationFrame(() => {
            const state = window.aiGradingState;
            const batch = typeof activeMultiPaperReview !== 'undefined' && activeMultiPaperReview;
            if (!state.isRunning && !state.isPaused && !batch) openSettingsPanel();
        });
    }
}

function setSettingsExpanded(section, expanded) {
    section?.classList.toggle('collapsed', !expanded);
    section?.querySelector(':scope > .section-header')?.setAttribute('aria-expanded', String(expanded));
}

function revealSettingsField(field) {
    if (!field) return;
    for (let node = field.parentElement; node; node = node.parentElement) {
        if (node.classList.contains('collapsed')) setSettingsExpanded(node, true);
    }
    field.scrollIntoView({ block: 'center' });
    field.focus({ preventScroll: true });
}

function setupSettingsMenuLayout(panel) {
    if (!panel || panel.dataset.menuLayout === 'ready') return;
    panel.dataset.menuLayout = 'ready';

    const oldTabs = panel.querySelector('.settings-tabs');
    if (oldTabs) oldTabs.remove();

    const body = panel.querySelector('.settings-body');
    const configTab = panel.querySelector('#tab-config');
    const aboutTab = panel.querySelector('#tab-about');
    if (!body || !configTab) return;

    const navItems = [
        { id: 'grading', label: '批改', title: '本题批改', desc: '选择批改模式，核对参考答案、评卷标准和满分。' },
        { id: 'plan', label: '方案', title: '批改方案', desc: '为不同题目保存方案，切换题目时自动使用已绑定的方案。' },
        { id: 'ai', label: 'AI', title: '账号与模型', desc: '连接批改服务，选择模型或设置双评。' },
        { id: 'automation', label: '自动化', title: '连续批改', desc: '设置异常恢复、批阅份数和答卷核对规则。' },
        { id: 'data', label: '数据', title: '历史与备份', desc: '查看评阅记录，管理答题卡图片和配置备份。' },
        { id: 'about', label: '关于', title: '关于', desc: '查看版本、使用帮助和更新日志。' },
    ];

    const shell = document.createElement('div');
    shell.className = 'settings-shell';

    const nav = document.createElement('div');
    nav.className = 'settings-nav';
    navItems.forEach((item, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'settings-nav-item' + (idx === 0 ? ' active' : '');
        btn.dataset.page = item.id;
        btn.innerHTML = `<span>${item.label}</span><span class="settings-nav-dot"></span>`;
        nav.appendChild(btn);
    });

    const pagesRoot = document.createElement('div');
    pagesRoot.className = 'settings-pages';
    const pages = {};
    navItems.forEach((item, idx) => {
        const page = document.createElement('div');
        page.className = 'settings-page' + (idx === 0 ? ' active' : '');
        page.dataset.page = item.id;
        page.innerHTML = `<h4 class="settings-page-title">${item.title}</h4><div class="settings-page-desc">${item.desc}</div>`;
        pages[item.id] = page;
        pagesRoot.appendChild(page);
    });

    function moveSection(pageId, field, collapsed = false) {
        const section = configTab.querySelector('#' + field).closest('.form-section');
        section.classList.toggle('collapsed', collapsed);
        pages[pageId].appendChild(section);
    }

    moveSection('plan', 'preset-select');
    moveSection('plan', 'cloud-preset-open');
    moveSection('grading', 'mode-normal');
    const gradingModels = document.createElement('section');
    gradingModels.id = 'quick-model-for-grading';
    gradingModels.className = 'quick-model-panel';
    gradingModels.setAttribute('aria-label', '工作流与模型');
    pages.grading.appendChild(gradingModels);
    pages.grading.insertAdjacentHTML('beforeend', markerWalletMarkup('grading'));
    moveSection('grading', 'answer-preview');
    moveSection('grading', 'scoring-units-list');
    moveSection('grading', 'output-mode-detailed', true);
    moveSection('grading', 'blank-detection-enabled', true);
    moveSection('grading', 'diligence-enabled', true);
    const presetIOShortcut = document.createElement('div');
    presetIOShortcut.className = 'form-section collapsed';
    presetIOShortcut.innerHTML = `
        <div class="section-header"><h4>方案导入导出</h4></div>
        <div class="section-body">
            <div style="display:flex;gap:8px;">
                <button class="footer-btn btn-export-preset" style="flex:1;">导出此方案</button>
                <button class="footer-btn btn-import-preset" style="flex:1;">导入方案</button>
            </div>
            <div style="font-size:11px;color:#86868b;margin-top:4px;">导出/导入当前方案（含题目、答案、评卷标准及插入图片）</div>
        </div>
    `;
    pages.grading.appendChild(presetIOShortcut);
    moveSection('ai', 'ai-provider');
    moveSection('ai', 'workflow-select', true);
    const apiWarning = configTab.querySelector('#api-key-warning');
    if (apiWarning) pages.ai.appendChild(apiWarning);
    moveSection('plan', 'question-onboarding-enabled', true);
    moveSection('automation', 'auto-resume-enabled');
    moveSection('automation', 'batch-enabled-checkbox');
    moveSection('automation', 'paper-guard-enabled');
    moveSection('automation', 'human-pacing-enabled', true);
    moveSection('automation', 'answer-check-unreadable', true);
    moveSection('automation', 'scoped-question-evidence', true);
    const historyShortcut = document.createElement('div');
    historyShortcut.className = 'form-section';
    historyShortcut.innerHTML = `
        <div class="section-header"><h4>评阅历史</h4></div>
        <div class="section-body">
            <button class="footer-btn" id="btn-history-page" style="width:100%;">打开评阅历史</button>
        </div>
    `;
    pages.data.appendChild(historyShortcut);
    moveSection('data', 'save-images-checkbox');
    moveSection('data', 'btn-export-config', true);

    // 折叠时保留原控件、输入值与事件。所有分组沿用专项核对的原生按钮。
    const arrow = pagesRoot.querySelector('.section-arrow');
    pagesRoot.querySelectorAll('.section-header').forEach((header, index) => {
        const section = header.parentElement;
        const content = section.querySelector(':scope > .section-body');
        if (!content) return;
        if (header.tagName !== 'BUTTON') {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'section-header';
            const title = document.createElement('span');
            title.className = 'section-title';
            title.append(...header.querySelector('h4').childNodes);
            button.append(title, arrow.cloneNode(true));
            header.replaceWith(button);
            header = button;
        }
        content.id ||= 'marker-settings-group-' + index;
        header.setAttribute('aria-controls', content.id);
        setSettingsExpanded(section, !section.classList.contains('collapsed'));
        header.onclick = () => setSettingsExpanded(section, section.classList.contains('collapsed'));
    });

    const aboutPage = aboutTab?.querySelector('.about-page');
    if (aboutPage) pages.about.appendChild(aboutPage);

    shell.appendChild(nav);
    shell.appendChild(pagesRoot);
    body.replaceChildren(shell);

    nav.querySelectorAll('.settings-nav-item').forEach(btn => {
        btn.onclick = () => {
            nav.querySelectorAll('.settings-nav-item').forEach(item => item.classList.remove('active'));
            pagesRoot.querySelectorAll('.settings-page').forEach(page => page.classList.remove('active'));
            btn.classList.add('active');
            pagesRoot.querySelector(`.settings-page[data-page="${btn.dataset.page}"]`)?.classList.add('active');
            pagesRoot.scrollTop = 0;
            if (btn.dataset.page === 'data' && typeof HomeworkAnalysis !== 'undefined') HomeworkAnalysis.mountSettings(panel);
            panel.dispatchEvent(new Event('marker-wallet-refresh'));
            panel.dispatchEvent(new Event('marker-quick-model-refresh'));
        };
    });
}

// ========== 渲染 CHANGELOG ==========
function renderChangelogContent(container, changelog) {
    const versions = Object.keys(changelog);
    if (versions.length === 0) {
        container.innerHTML = '<div style="font-size:12px;color:#aaa;">暂无更新日志</div>';
        return;
    }

    const arrowSVG = '<svg class="changelog-toggle" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    let html = '';
    const escCl = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
    versions.forEach((ver, idx) => {
        const items = changelog[ver];
        const collapsedClass = idx === 0 ? '' : ' collapsed'; // 最新版本展开，其余折叠

        html += `<div class="changelog-version${collapsedClass}">`;
        html += `<div class="changelog-version-header">`;
        html += arrowSVG;
        html += `<span class="changelog-ver">v${escCl(ver)}</span>`;
        html += `</div>`;
        html += `<ul class="changelog-items">`;
        items.forEach(item => {
            // 远端 changelog 文本转义（#299）
            html += `<li>${escCl(item)}</li>`;
        });
        html += `</ul></div>`;
    });

    container.innerHTML = html;

    // 点击折叠/展开
    container.querySelectorAll('.changelog-version-header').forEach(header => {
        header.onclick = () => header.parentElement.classList.toggle('collapsed');
    });
}

let changelogRequest = null;
let changelogCheckedAt = null;
let remoteChangelogCache = null;

async function renderChangelog() {
    const container = document.getElementById('changelog-list');
    if (!container) return;
    if (!container.childElementCount) renderChangelogContent(container, remoteChangelogCache || SCRIPT_CONFIG.CHANGELOG || {});
    if (!changelogRequest && (changelogCheckedAt === null || Date.now() - changelogCheckedAt >= 300000)) {
        changelogCheckedAt = Date.now();
        changelogRequest = retryConfiguration(async () => {
            const url = SCRIPT_CONFIG.MANIFEST_URL + '?_t=' + Date.now();
            const manifest = await requestPublicConfiguration(url, 1048576, 15000);
            const log = manifest?.changelog;
            if (log && typeof log === 'object' && !Array.isArray(log) && Object.keys(log).length &&
                Object.values(log).every(lines => Array.isArray(lines) && lines.every(line => typeof line === 'string'))) {
                remoteChangelogCache = log;
                return true;
            }
        }).finally(() => { changelogRequest = null; });
    }
    if (!changelogRequest) return;
    await changelogRequest;
    if (remoteChangelogCache && container.isConnected) renderChangelogContent(container, remoteChangelogCache);
}

// ========== 侧边栏开关 ==========
let settingsReturnFocus;
const settingsCoveredDialogs = new Set();

function syncGradingModeControl(mode) {
    const gradingMode = Object.hasOwn(GRADING_MODE_LABELS, mode) ? mode : 'normal';
    const modeRadio = document.querySelector(`input[name="grading-mode"][value="${gradingMode}"]`);
    if (modeRadio) modeRadio.checked = true;
    const modeDescs = {
        normal: '每批改一份，5秒自动提交或手动确认。支持分数纠错。',
        trial: '试改模式：每次批改后暂停，教师确认分数后才提交。支持分数纠错和提示词优化。',
        unattended: '无人值守：错误时自动重试，静默运行，分析完成后1秒自动跳转提交。'
    };
    const modeDescClasses = { normal: '', trial: 'trial-desc', unattended: 'unattended-desc' };
    const desc = document.getElementById('mode-desc');
    if (desc) { desc.textContent = modeDescs[gradingMode]; desc.className = 'mode-desc ' + (modeDescClasses[gradingMode] || ''); }
}

function isGradingSettingsOpen() {
    return document.getElementById('ai-settings-overlay')?.style.pointerEvents === 'auto';
}

function coverGradingDialog(node) {
    if (!node || node.inert || !isGradingSettingsOpen()) return;
    node.inert = true;
    settingsCoveredDialogs.add(node);
}

function openSettingsPanel() {
    const panel = document.getElementById('ai-grading-settings');
    const overlay = document.getElementById('ai-settings-overlay');
    if (panel && overlay) {
        if (!isGradingSettingsOpen()) settingsReturnFocus = document.activeElement;
        overlay.style.pointerEvents = 'auto';
        overlay.style.opacity = '1';
        panel.inert = false;
        document.documentElement.setAttribute('data-marker-settings-open', '');
        document.querySelectorAll('#auto-submit-dialog, #asd-minimized-bar, #correction-panel').forEach(coverGradingDialog);
        syncZhixueQuotaSetting();
        if (!window.aiGradingState?.hasUnsavedChanges) {
            const activeMode = window.aiGradingState?.activeRun?.nextGradingMode || PresetManager.getCurrentConfig().gradingMode;
            syncGradingModeControl(activeMode);
        }
        if (typeof HomeworkAnalysis !== 'undefined') HomeworkAnalysis.mountSettings(panel);
        panel.style.setProperty('display', 'flex', 'important');
        settingsViewportCleanup ??= FivePlusOneEmbeddedUI.fitVisualViewport(panel, dockFloatingButtons);
        cloudToolbar ??= FivePlusOneEmbeddedUI.enhanceToolbar(panel.querySelector('#cloud-actions'), { textLabels: true, moreLabel: '更多方案操作' });
        settingsActionToolbar ??= FivePlusOneEmbeddedUI.enhanceToolbar(panel.querySelector('.settings-secondary-actions'), {
            textLabels: true,
            moreLabel: '更多设置操作',
        });
        panel.dispatchEvent(new Event('marker-account-refresh'));
        panel.dispatchEvent(new Event('marker-quick-model-refresh'));
        panel.getBoundingClientRect();
        panel.classList.add('open');
        panel.querySelector('.close-btn')?.focus({ preventScroll: true });
        panel.dispatchEvent(new Event('marker-quick-model-refresh'));
        panel.dispatchEvent(new Event('marker-wallet-refresh'));
    }
    // 按钮簇让位：按面板实际宽度计算，避免遮挡面板控件
    dockFloatingButtons();
}

function closeSettingsPanel({ immediate = false } = {}) {
    const panel = document.getElementById('ai-grading-settings');
    const overlay = document.getElementById('ai-settings-overlay');
    if (panel) {
        panel.inert = true;
        panel.classList.remove('open');
        panel.dispatchEvent(new Event('marker-quick-model-refresh'));
        panel.dispatchEvent(new Event('marker-wallet-refresh'));
    }
    settingsViewportCleanup?.();
    settingsViewportCleanup = null;
    cloudToolbar?.destroy();
    cloudToolbar = null;
    settingsActionToolbar?.destroy();
    settingsActionToolbar = null;
    if (overlay) { overlay.style.opacity = '0'; overlay.style.pointerEvents = 'none'; }
    for (const dialog of settingsCoveredDialogs) dialog.inert = false;
    settingsCoveredDialogs.clear();
    if (settingsReturnFocus?.isConnected) settingsReturnFocus.focus({ preventScroll: true });
    settingsReturnFocus = undefined;
    // 按钮簇归位
    undockFloatingButtons();
    // 等动画结束后隐藏
    const hide = () => {
        if (!panel || overlay?.style.pointerEvents === 'auto') return;
        panel.style.setProperty('display', 'none', 'important');
        panel.querySelector('#homework-analysis-settings')?.remove();
        document.documentElement.removeAttribute('data-marker-settings-open');
    };
    if (immediate) hide();
    else setTimeout(hide, 350);
}

function getZhixueQuotaSettingsAdapter() {
    const host = window.location.hostname;
    if (host !== 'zhixue.com' && !host.endsWith('.zhixue.com')) return null;
    const adapter = window.__AI_MARKER_ADAPTER__;
    return adapter?.id === 'zhixue' && typeof adapter.isQuotaContinuationEnabled === 'function'
        && typeof adapter.saveQuotaContinuation === 'function' && adapter.isMarkingPage?.()
        ? adapter : null;
}

function syncZhixueQuotaSetting(loadValue = false) {
    const section = document.getElementById('zhixue-quota-setting');
    if (!section) return;
    const adapter = getZhixueQuotaSettingsAdapter();
    const shouldLoad = loadValue || section.hidden;
    section.hidden = !adapter;
    if (adapter && shouldLoad) {
        document.getElementById('zhixue-continue-quota').checked = adapter.isQuotaContinuationEnabled();
    }
}

// ========== 加载与切换方案 ==========
function loadSettings() {
    const currentUrlId = PresetManager.getTaskIdentifier();

    if (PresetManager.data.bindings[currentUrlId] && PresetManager.data.list[PresetManager.data.bindings[currentUrlId]]) {
        PresetManager.data.active = PresetManager.data.bindings[currentUrlId];
        PresetManager.save();
    } else if (PresetManager.data.active !== "默认配置" && PresetManager.data.list["默认配置"]) {
        PresetManager.data.active = "默认配置";
        PresetManager.save();
    }

    renderPresetDropdown();
    fillFormFromActivePreset();
}

function renderPresetDropdown() {
    const select = document.getElementById('preset-select');
    if (!select) return;
    select.innerHTML = '';
    for (const name in PresetManager.data.list) {
        const option = document.createElement('option');
        option.value = name;
        option.textContent = name;
        select.appendChild(option);
    }
    select.value = PresetManager.data.active;
}

function updateCloudSummary() {
    const name = PresetManager.data.active;
    const source = typeof markerSource === 'function' && markerSource(name);
    document.getElementById('cloud-current').textContent = '当前方案 · ' + name;
    document.getElementById('cloud-linked').hidden = !source;
    const saveButton = document.getElementById('cloud-push');
    if (saveButton) saveButton.textContent = source?.share ? '保存为我的副本' : '保存到云端';
    cloudToolbar?.layout();
    document.getElementById('cloud-status').textContent = source?.share
        ? '来自他人分享。保存副本后可独立修改。'
        : source?.id ? '已关联云端。修改后请再次保存到云端。'
            : '仅保存在本机。保存到云端后，可在其他电脑上打开。';
}

function fillFormFromActivePreset() {
    const shareResult = document.getElementById('cloud-result');
    if (shareResult) {
        shareResult.hidden = true;
        for (const id of ['cloud-code', 'cloud-url', 'cloud-key']) document.getElementById(id).value = '';
        document.getElementById('cloud-library').hidden = true;
        updateCloudSummary();
    }
    // 设置面板可能未创建（如在非阅卷页面），直接返回
    if (!document.getElementById('ai-grading-settings')) return;
    const config = PresetManager.getCurrentConfig();
    const currentUrlId = PresetManager.getTaskIdentifier();

    // Markdown 预览渲染（兼容旧格式字符串和新格式对象）
    if (typeof renderMarkdownPreview === 'function' && typeof normalizeMarkdownField === 'function') {
        var qData = normalizeMarkdownField(config.question);
        var aData = normalizeMarkdownField(config.answer);
        var rData = normalizeMarkdownField(config.rubric);
        window.__aiMarkdownData = { question: qData, answer: aData, rubric: rData };
        renderMarkdownPreview('question', qData);
        renderMarkdownPreview('answer', aData);
        renderMarkdownPreview('rubric', rData);
    }
    // 重置校验状态：清除上一配置残留的错误高亮（showErrors:false 只清不高亮）
    if (typeof validateRequiredFields === 'function') validateRequiredFields({ showErrors: false });

    // 供应商下拉（仅用于管理供应商配置，默认选中 5plus1官方）
    renderProviderDropdown();
    const currentProviderSelect = document.getElementById('ai-provider');
    const defaultProvider = ProviderManager.data.providers['5plus1官方'] ? '5plus1官方' : Object.keys(ProviderManager.data.providers)[0];
    if (defaultProvider && currentProviderSelect) {
        currentProviderSelect.value = defaultProvider;
    }
    const providerName = currentProviderSelect?.value || defaultProvider;
    const provider = ProviderManager.getProvider(providerName);
    document.getElementById('api-endpoint').value = provider?.endpoint || '';
    document.getElementById('api-key').value = provider?.apiKey || '';

    // 模型列表
    renderModelList();

    // 工作流下拉
    renderWorkflowDropdown(config.workflowId);

    // 取整配置
    const scoring = config.scoring || { roundStep: 1, roundMethod: 'round' };
    const stepSelect = document.getElementById('scoring-round-step');
    const methodSelect = document.getElementById('scoring-round-method');
    if (stepSelect) stepSelect.value = scoring.roundStep;
    if (methodSelect) methodSelect.value = scoring.roundMethod;

    // 总分缓存（由分数表格自动计算）
    const maxScoreInput = document.getElementById('scoring-max-score');
    if (maxScoreInput) maxScoreInput.value = scoring.maxScore > 0 ? scoring.maxScore : '';

    // 勤勉加分配置
    const diligence = scoring.diligence || { enabled: false, maxBonus: 3, decayPower: 2, criteria: '' };
    const diligenceEnabled = document.getElementById('diligence-enabled');
    const diligenceConfigGroup = document.getElementById('diligence-config-group');
    if (diligenceEnabled) {
        diligenceEnabled.checked = diligence.enabled;
        diligenceEnabled.addEventListener('change', () => {
            if (diligenceConfigGroup) diligenceConfigGroup.style.display = diligenceEnabled.checked ? 'block' : 'none';
            markUnsavedChanges();
        });
    }
    const maxBonusInput = document.getElementById('diligence-max-bonus');
    if (maxBonusInput) maxBonusInput.value = diligence.maxBonus || 3;
    const decayPowerSelect = document.getElementById('diligence-decay-power');
    if (decayPowerSelect) decayPowerSelect.value = diligence.decayPower || 2;
    const criteriaTextarea = document.getElementById('diligence-criteria');
    if (criteriaTextarea) criteriaTextarea.value = diligence.criteria || '';
    if (diligenceConfigGroup) diligenceConfigGroup.style.display = diligence.enabled ? 'block' : 'none';

    // 空白答题卡检测配置
    const blankDetection = config.blankDetection || { enabled: false, threshold: 0.01 };
    const blankEnabled = document.getElementById('blank-detection-enabled');
    const blankConfigGroup = document.getElementById('blank-detection-config-group');
    if (blankEnabled) {
        blankEnabled.checked = blankDetection.enabled;
        blankEnabled.addEventListener('change', () => {
            if (blankConfigGroup) blankConfigGroup.style.display = blankEnabled.checked ? 'block' : 'none';
            markUnsavedChanges();
        });
    }
    const blankThreshold = document.getElementById('blank-threshold');
    const blankThresholdValue = document.getElementById('blank-threshold-value');
    if (blankThreshold) {
        const thresholdPct = (blankDetection.threshold || 0.01) * 100;
        blankThreshold.value = thresholdPct;
        if (blankThresholdValue) blankThresholdValue.textContent = thresholdPct + '%';
        blankThreshold.addEventListener('input', () => {
            if (blankThresholdValue) blankThresholdValue.textContent = blankThreshold.value + '%';
            markUnsavedChanges();
        });
    }
    // 范本详情显示与管理
    function refreshBlankRefDetail() {
        const detail = BlankDetector.getRatiosDetail();
        const refDetail = document.getElementById('blank-ref-detail');
        const clearBtn = document.getElementById('blank-clear-ref-btn');
        if (refDetail) {
            if (detail) {
                const ratioText = detail.ratios.map((r, i) => `图${i + 1}=${(r * 100).toFixed(3)}%`).join('，');
                const thresholdText = detail.thresholds
                    ? `<br><span style="font-family:monospace;font-size:11px;color:#666;">阈值: ${detail.thresholds.map(t => `图${detail.thresholds.indexOf(t)+1}=${t}`).join('，')}</span>`
                    : '<br><span style="font-size:11px;color:#999;">（旧范本，使用自适应阈值）</span>';
                refDetail.innerHTML = `<span style="color:#34A853;font-weight:600;">已采集 ${detail.count} 张图</span><br><span style="font-family:monospace;">${ratioText}</span>${thresholdText}`;
                if (clearBtn) clearBtn.style.display = 'inline-block';
            } else {
                refDetail.textContent = '范本状态：未采集';
                refDetail.style.color = '#86868b';
                if (clearBtn) clearBtn.style.display = 'none';
            }
        }
    }
    refreshBlankRefDetail();
    const blankClearRefBtn = document.getElementById('blank-clear-ref-btn');
    if (blankClearRefBtn) {
        blankClearRefBtn.addEventListener('click', () => {
            BlankDetector.clearReference();
            refreshBlankRefDetail();
            showToast('空白卡范本已清除');
        });
    }
    // 文件上传采集范本
    const blankUploadInput = document.getElementById('blank-upload-input');
    if (blankUploadInput) {
        blankUploadInput.addEventListener('change', async (e) => {
            const files = e.target.files;
            if (!files || files.length === 0) return;
            const base64Arr = [];
            for (const file of files) {
                const base64 = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => {
                        const result = reader.result;
                        // 去掉 data:image/xxx;base64, 前缀
                        const base64Data = result.split(',')[1];
                        resolve(base64Data);
                    };
                    reader.onerror = reject;
                    reader.readAsDataURL(file);
                });
                base64Arr.push(base64);
            }
            try {
                showToast('正在分析上传的图片...');
                const ratios = await BlankDetector.calcBatchRatios(base64Arr);
                const validResults = ratios.filter(r => !r.skipped);
                if (validResults.length > 0) {
                    BlankDetector.saveReference(validResults.map(r => r.ratio), validResults.map(r => r.threshold));
                    refreshBlankRefDetail();
                    showToast(`范本已采集（${validResults.length}张图）`);
                } else {
                    showToast('图片分析失败，请检查图片是否有效');
                }
            } catch (err) {
                console.warn('上传采集失败:', err);
                showToast('采集失败: ' + err.message);
            }
            e.target.value = ''; // 重置 input 允许重复上传同一文件
        });
    }
    if (blankConfigGroup) blankConfigGroup.style.display = blankDetection.enabled ? 'block' : 'none';

    syncGradingModeControl(config.gradingMode || 'normal');

    // 答卷校验（实验性开关）
    const paperGuardCfg = config.paperGuard || {};
    const paperGuardInput = document.getElementById('paper-guard-enabled');
    if (paperGuardInput) paperGuardInput.checked = paperGuardCfg.enabled !== false;
    const questionGuardInput = document.getElementById('question-guard-enabled');
    if (questionGuardInput) {
        const unavailable = !!window.__AI_MARKER_ADAPTER__ && !supportsQuestionGuard();
        questionGuardInput.checked = config.questionGuard?.enabled === true;
        questionGuardInput.disabled = unavailable;
        const hint = document.getElementById('question-guard-help');
        if (hint) hint.textContent = unavailable ? '当前阅卷平台暂不支持题号校验。'
            : '开启后核对页面题号与小题满分，换题时暂停，请先核对评分方案再继续。默认关闭。';
    }

    // 批改节奏（实验性开关）
    const humanPacingCfg = config.humanPacing || {};
    const hpEnabledInput = document.getElementById('human-pacing-enabled');
    if (hpEnabledInput) hpEnabledInput.checked = humanPacingCfg.enabled === true;
    const hpNormalMin = document.getElementById('human-pacing-normal-min');
    const hpNormalMax = document.getElementById('human-pacing-normal-max');
    const hpUnattendedMin = document.getElementById('human-pacing-unattended-min');
    const hpUnattendedMax = document.getElementById('human-pacing-unattended-max');
    const hpNormalDelay = humanPacingCfg.normalDelay || { min: 5, max: 15 };
    const hpUnattendedDelay = humanPacingCfg.unattendedDelay || { min: 0, max: 8 };
    if (hpNormalMin) hpNormalMin.value = hpNormalDelay.min ?? 5;
    if (hpNormalMax) hpNormalMax.value = hpNormalDelay.max ?? 15;
    if (hpUnattendedMin) hpUnattendedMin.value = hpUnattendedDelay.min ?? 0;
    if (hpUnattendedMax) hpUnattendedMax.value = hpUnattendedDelay.max ?? 8;
    const hpRestCfg = humanPacingCfg.rest || {};
    const hpRestEnabledInput = document.getElementById('human-pacing-rest-enabled');
    if (hpRestEnabledInput) hpRestEnabledInput.checked = hpRestCfg.enabled === true;
    const hpRestEvery = document.getElementById('human-pacing-rest-every');
    const hpRestMin = document.getElementById('human-pacing-rest-min');
    const hpRestMax = document.getElementById('human-pacing-rest-max');
    if (hpRestEvery) hpRestEvery.value = hpRestCfg.everyCount ?? 20;
    if (hpRestMin) hpRestMin.value = hpRestCfg.restMin ?? 30;
    if (hpRestMax) hpRestMax.value = hpRestCfg.restMax ?? 180;
    const hpRecordDurationInput = document.getElementById('human-pacing-record-duration');
    if (hpRecordDurationInput) hpRecordDurationInput.checked = humanPacingCfg.recordDuration !== false;

    // 普通模式下限过短时的提示
    const updateHumanPacingWarn = () => {
        const warn = document.getElementById('human-pacing-normal-warn');
        if (!warn || !hpNormalMin) return;
        warn.style.display = (parseInt(hpNormalMin.value, 10) < 5) ? 'block' : 'none';
    };
    if (hpNormalMin) {
        hpNormalMin.addEventListener('input', updateHumanPacingWarn);
        updateHumanPacingWarn();
    }

    // 输出模式
    const outputModeVal = config.outputMode === 'score-only' ? 'score-only' : 'detailed';
    const outputModeRadio = document.querySelector(`input[name="output-mode"][value="${outputModeVal}"]`);
    if (outputModeRadio) outputModeRadio.checked = true;
    const outputModeDescs = {
        detailed: '输出答案复述、评分依据、分数计算与评语，可解释性强。（推荐）',
        'score-only': '【实验性】只输出各小题分数与总分，批改速度更快（教师实测约 3 倍）。注意：纠错面板的「提示词优化」需要识别答案，此模式下不可用。'
    };
    const outputDescEl = document.getElementById('output-mode-desc');
    if (outputDescEl) outputDescEl.textContent = outputModeDescs[outputModeVal];

    // 自动重试配置
    document.querySelectorAll('input[name="output-mode"]').forEach(radio => {
        radio.addEventListener('change', () => {
            const d = document.getElementById('output-mode-desc');
            if (d) d.textContent = outputModeDescs[radio.value] || '';
        });
    });

    syncZhixueQuotaSetting(true);

    const retryPolicyCfg = getRetryPolicy(config);
    const resume = getAutoResumePolicy(config);
    document.getElementById('auto-resume-enabled').checked = resume.enabled;
    document.getElementById('auto-resume-seconds').value = resume.seconds;
    document.getElementById('auto-resume-limit').value = resume.limit;
    const retryMaxInput = document.getElementById('retry-max-retries');
    if (retryMaxInput) retryMaxInput.value = retryPolicyCfg.maxRetries;
    const retryTimeoutInput = document.getElementById('retry-on-timeout');
    if (retryTimeoutInput) retryTimeoutInput.checked = retryPolicyCfg.retryOnTimeout !== false;
    const answerChecks = getAnswerChecks(config);
    for (const [rule, id] of Object.entries(ANSWER_CHECK_SETTING_IDS)) {
        const input = document.getElementById(id);
        if (input) input.checked = answerChecks[rule];
    }
    const unattendedAnswerRecoveryInput = document.getElementById('unattended-answer-recovery');
    if (unattendedAnswerRecoveryInput) unattendedAnswerRecoveryInput.value = getUnattendedAnswerFailure(config);
    const unattendedRetriesInput = document.getElementById('unattended-retries');
    if (unattendedRetriesInput) unattendedRetriesInput.value = getUnattendedRetryLimit(config);
    const scopedEvidenceInput = document.getElementById('scoped-question-evidence');
    const scopedPointsInput = document.getElementById('scoped-question-points');
    if (scopedEvidenceInput) scopedEvidenceInput.checked = config.questionEvidence?.enabled === true;
    if (scopedPointsInput) {
        const questions = Array.isArray(config.questionEvidence?.questions) ? config.questionEvidence.questions : [];
        scopedPointsInput.value = questions.map(question => `${question?.label ?? ''}=${question?.maxScore ?? ''}`).join('\n');
    }
    const referenceImageEvidenceInput = document.getElementById('reference-image-evidence-check');
    if (referenceImageEvidenceInput) referenceImageEvidenceInput.checked = config.referenceImageEvidenceCheck === true;
    const reviewLimitInput = document.getElementById('unattended-review-limit');
    const answerReviewInput = document.getElementById('answer-review-enabled');
    if (answerReviewInput) answerReviewInput.checked = isAnswerReviewEnabled(config);
    if (reviewLimitInput) reviewLimitInput.value = getPendingReviewLimit(config);
    refreshAnswerCheckOptions(document);
    // 显示方案中实际启用的附加规则，便于换题时复核。
    for (const [id, enabled] of [
        ['answer-check-unreadable', Object.values(answerChecks).some(Boolean) || answerReviewInput?.checked],
        ['reference-image-evidence-check', referenceImageEvidenceInput?.checked || scopedEvidenceInput?.checked],
        ['human-pacing-enabled', hpEnabledInput?.checked],
        ['diligence-enabled', diligenceEnabled?.checked],
        ['blank-detection-enabled', blankEnabled?.checked],
        ['output-mode-score-only', document.getElementById('output-mode-score-only')?.checked],
    ]) {
        setSettingsExpanded(document.getElementById(id)?.closest('.form-section'), !!enabled);
    }

    document.getElementById('bind-url-checkbox').checked = (PresetManager.data.bindings[currentUrlId] === PresetManager.data.active);

    // 分数设置
    const unitsList = document.getElementById('scoring-units-list');
    unitsList.innerHTML = '';
    const units = config.scoring?.units || [];
    const adapter = window.__AI_MARKER_ADAPTER__;
    const prefersPageScores = adapter?.prefillUnboundScoreInputs && currentUrlId
        && PresetManager.data.bindings[currentUrlId] !== PresetManager.data.active;
    const detectedInputs = prefersPageScores || !units.length ? adapter?.getScoreInputs?.() || [] : [];
    const sameScores = units.length === detectedInputs.length && units.every((unit, index) =>
        unit.label === detectedInputs[index].label && Number(unit.maxScore) === detectedInputs[index].maxScore &&
        (!adapter.useDetectedScoreStep || !detectedInputs[index].roundStep || Number(unit.roundStep) === detectedInputs[index].roundStep));
    const useDetectedScores = detectedInputs.length > 0 && !sameScores;
    if (useDetectedScores) {
        detectedInputs.forEach((inp, i) => addScoringUnitItem({
            label: inp.label || `第${i + 1}题`,
            maxScore: inp.maxScore || '',
            roundStep: (adapter.scoreDetectionLabel || adapter.useDetectedScoreStep) ? inp.roundStep : undefined,
            source: 'detected'
        }));
        setSettingsExpanded(unitsList.closest('.form-section'), true);
        if (detectedInputs.some(inp => !(inp.maxScore > 0))) {
            setTimeout(() => showToast(`已检测到 ${detectedInputs.length} 个输入框，请填写小题分后保存`, 'info'), 300);
        }
    } else if (units.length > 0) {
        units.forEach(u => addScoringUnitItem(u));
    } else {
        addScoringUnitItem({ label: '总分', maxScore: scoring.maxScore > 0 ? scoring.maxScore : '', source: 'fallback' });
    }
    refreshScoringTotal();
    validateRequiredFields({ showErrors: false });

    // 初始化保存图片选项
    const saveImagesCheckbox = document.getElementById('save-images-checkbox');
    if (saveImagesCheckbox) {
        saveImagesCheckbox.checked = window.aiGradingState.saveImages;
        saveImagesCheckbox.addEventListener('change', () => {
            window.aiGradingState.saveImages = saveImagesCheckbox.checked;
            GM_setValue('ai-grading-save-images', saveImagesCheckbox.checked);
            showToast(saveImagesCheckbox.checked ? '已开启答题卡图片保存' : '已关闭答题卡图片保存');
        });
    }

    // 批阅份数配置
    const batchEnabledCheckbox = document.getElementById('batch-enabled-checkbox');
    const batchTargetCount = document.getElementById('batch-target-count');
    const batchCountGroup = document.getElementById('batch-count-group');
    const batchStatus = document.getElementById('batch-status');

    if (batchEnabledCheckbox && batchTargetCount) {
        const currentConfig = PresetManager.getCurrentConfig();
        const batchConfig = currentConfig.batchConfig || { enabled: false, targetCount: 0 };

        batchEnabledCheckbox.checked = batchConfig.enabled;
        batchTargetCount.value = batchConfig.targetCount || '';
        batchCountGroup.style.display = batchConfig.enabled ? 'block' : 'none';

        // 更新状态显示
        function updateBatchStatus() {
            if (batchStatus && window.aiGradingState.batchProgress.enabled) {
                const current = window.aiGradingState.batchProgress.currentCount;
                const target = window.aiGradingState.batchProgress.targetCount;
                batchStatus.textContent = `当前已批阅: ${current}/${target} 份`;
            }
        }
        updateBatchStatus();

        batchEnabledCheckbox.addEventListener('change', () => {
            batchCountGroup.style.display = batchEnabledCheckbox.checked ? 'block' : 'none';
            markUnsavedChanges();
        });

        batchTargetCount.addEventListener('input', () => {
            markUnsavedChanges();
        });
    }

    updateUIVisibility();
    clearUnsavedChanges();
    const savedScoreUnits = units.length ? units : scoring.maxScore > 0 ? [{ maxScore: scoring.maxScore, roundStep: scoring.roundStep }] : [];
    const matchingDongniScores = adapter?.id === 'dongni' && savedScoreUnits.length === detectedInputs.length &&
        savedScoreUnits.every((unit, index) => Number(unit.maxScore) === detectedInputs[index].maxScore &&
            (!detectedInputs[index].step || Number(unit.roundStep || scoring.roundStep) === detectedInputs[index].roundStep));
    if (prefersPageScores && useDetectedScores && !matchingDongniScores) markUnsavedChanges();
}

function escapeSettingsHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[ch]));
}

function addScoringUnitItem(data) {
    const list = document.getElementById('scoring-units-list');
    if (!list) return;
    const item = document.createElement('tr');
    item.className = 'scoring-unit-item';
    const index = list.querySelectorAll('.scoring-unit-item').length;
    const fallbackStep = parseFloat(document.getElementById('scoring-round-step')?.value) || 1;
    const stepVal = data?.roundStep || fallbackStep;
    const label = data?.label || `评分单元 ${index + 1}`;
    item.innerHTML = `
        <td><span class="su-label-text" title="${escapeSettingsHtml(label)}">${escapeSettingsHtml(label)}</span><input type="hidden" class="su-label" value="${escapeSettingsHtml(label)}"></td>
        <td><input type="number" class="su-max-score" min="0.1" step="0.1" placeholder="必填" value="${data?.maxScore || ''}"><div class="field-error">必填</div></td>
        <td><input type="number" class="su-round-step" list="su-step-presets" min="0.01" step="0.01" style="width:74px;" value="${stepVal}"></td>
        <td><button class="preset-btn danger su-del-btn" title="删除">×</button></td>
    `;
    item.querySelector('.su-del-btn').onclick = () => {
        item.remove();
        ensureAtLeastOneScoringUnit();
        refreshScoringTotal();
        validateRequiredFields({ showErrors: false });
        markUnsavedChanges();
        updateSettingsNavBadges();
    };
    item.querySelectorAll('input, select').forEach(el => {
        el.addEventListener('input', () => {
            refreshScoringTotal();
            validateRequiredFields({ showErrors: false });
            markUnsavedChanges();
            updateSettingsNavBadges();
        });
        el.addEventListener('change', () => {
            refreshScoringTotal();
            validateRequiredFields({ showErrors: false });
            markUnsavedChanges();
            updateSettingsNavBadges();
        });
    });
    list.appendChild(item);
    refreshScoringTotal();
}

function getScoringUnitsFromForm() {
    const items = document.querySelectorAll('#scoring-units-list .scoring-unit-item');
    const units = [];
    items.forEach((item, i) => {
        const label = item.querySelector('.su-label')?.value?.trim() || `第${i + 1}题`;
        const maxScore = parseFloat(item.querySelector('.su-max-score')?.value);
        // 步长支持自定义多种值（1.5/2/2.5…，#273）：归一化为正数且不超过 2 位小数
        let roundStep = parseFloat(item.querySelector('.su-round-step')?.value);
        if (!isFinite(roundStep) || roundStep <= 0) roundStep = 1;
        roundStep = Math.round(roundStep * 100) / 100;
        if (roundStep < 0.01 || roundStep > 10) roundStep = 1;
        units.push({
            label,
            maxScore: isNaN(maxScore) ? 0 : maxScore,
            index: i,
            roundStep
        });
    });
    return units;
}

function ensureAtLeastOneScoringUnit() {
    const list = document.getElementById('scoring-units-list');
    if (list && list.querySelectorAll('.scoring-unit-item').length === 0) {
        addScoringUnitItem({ label: '总分', source: 'fallback' });
    }
}

function refreshScoringTotal() {
    const totalEl = document.getElementById('scoring-total-score');
    const maxScoreInput = document.getElementById('scoring-max-score');
    const total = getScoringUnitsFromForm().reduce((sum, u) => sum + (u.maxScore || 0), 0);
    const display = Number.isInteger(total) ? String(total) : String(Math.round(total * 100) / 100);
    if (totalEl) totalEl.textContent = display;
    if (maxScoreInput) maxScoreInput.value = total > 0 ? display : '0';
}

function validateScoringUnits(options = {}) {
    const showErrors = options.showErrors !== false;
    const units = getScoringUnitsFromForm();
    const missing = units.filter(u => !u.maxScore || u.maxScore <= 0);
    const warning = document.getElementById('scoring-units-warning');
    if (warning) warning.style.display = showErrors && missing.length > 0 ? 'block' : 'none';
    document.querySelectorAll('#scoring-units-list .scoring-unit-item').forEach(item => {
        const input = item.querySelector('.su-max-score');
        const error = item.querySelector('.field-error');
        const value = parseFloat(input?.value);
        const invalid = !value || value <= 0;
        if (input) input.classList.toggle('is-invalid', showErrors && invalid);
        if (error) error.classList.toggle('visible', showErrors && invalid);
    });
    return missing.length === 0;
}

function validateRequiredFields(options = {}) {
    const showErrors = options.showErrors !== false;
    // 从 Markdown 数据中读取（兼容旧格式）
    var mdData = window.__aiMarkdownData || {};
    var answerText = ((mdData.answer?.text) || '').trim();
    var rubricText = ((mdData.rubric?.text) || '').trim();
    const answerMissing = !answerText;
    const rubricMissing = !rubricText;
    const scoringValid = validateScoringUnits({ showErrors });
    const warning = document.getElementById('scoring-step-warning');
    if (warning && typeof ScoreCalculator !== 'undefined') {
        warning.textContent = ScoreCalculator.rubricWarning(rubricText, {
            units: getScoringUnitsFromForm(),
            maxScore: Number(document.getElementById('scoring-max-score')?.value),
            roundStep: Number(document.getElementById('scoring-round-step')?.value)
        });
        warning.hidden = !warning.textContent;
    }

    // 更新预览容器的错误状态
    var answerPreview = document.getElementById('answer-preview');
    var rubricPreview = document.getElementById('rubric-preview');
    var answerError = document.querySelector('.field-error[data-for="standard-answer"]');
    var rubricError = document.querySelector('.field-error[data-for="grading-rubric"]');
    if (answerPreview) answerPreview.classList.toggle('is-invalid', showErrors && answerMissing);
    if (answerError) answerError.classList.toggle('visible', showErrors && answerMissing);
    if (rubricPreview) rubricPreview.classList.toggle('is-invalid', showErrors && rubricMissing);
    if (rubricError) rubricError.classList.toggle('visible', showErrors && rubricMissing);

    refreshScoringTotal();
    updateSettingsNavBadges();
    return {
        valid: !answerMissing && !rubricMissing && scoringValid,
        missing: [
            ...(answerMissing ? ['参考答案'] : []),
            ...(rubricMissing ? ['评卷标准'] : []),
            ...getScoringUnitsFromForm().filter(u => !u.maxScore || u.maxScore <= 0).map(u => `${u.label}小题分`)
        ]
    };
}

function switchSettingsPage(pageId) {
    const panel = document.getElementById('ai-grading-settings');
    const nav = panel?.querySelector('.settings-nav');
    const btn = nav?.querySelector(`.settings-nav-item[data-page="${pageId}"]`);
    if (btn) btn.click();
    document.getElementById('ai-grading-settings')?.dispatchEvent(new Event('marker-wallet-refresh'));
}

function updateUIVisibility() {
    const provider = document.getElementById('ai-provider').value;
    const apiKeyLink = document.getElementById('api-key-link-container');
    const manual = document.getElementById('manual-api-field');
    const accountField = document.getElementById('official-account-field');
    const apiKeyInput = document.getElementById('api-key');
    const apiKeyWarning = document.getElementById('api-key-warning');
    const apiKeyBadge = document.getElementById('api-key-badge');

    const official = provider === '5plus1官方';
    apiKeyLink.hidden = !official;
    accountField.hidden = !official;
    document.getElementById('btn-del-provider').hidden = official;
    manual.hidden = official && hasSettingsAccount();
    if (manual.hidden) manual.open = false;
    manual.querySelector('summary').hidden = !official;
    if (manual.dataset.official !== String(official)) {
        manual.dataset.official = String(official);
        manual.open = !official;
    }
    document.getElementById('official-endpoint-field').hidden = !official;
    document.getElementById('custom-endpoint-field').hidden = official;
    if (official) {
        refreshOfficialEndpointOptions();
        refreshOfficialApiRoutes()?.then(refreshOfficialEndpointOptions);
    }

    // API 密钥未填写时显示警告
    const hasKey = apiKeyInput.value.trim().length > 0 || hasSettingsAccount();
    if (apiKeyWarning) {
        apiKeyWarning.classList.toggle('hidden', hasKey);
    }
    if (apiKeyBadge) {
        apiKeyBadge.style.display = hasKey ? 'none' : 'inline-block';
    }

    // 分组标题提示
    updateGroupHints();
    updateSettingsNavBadges();
    updateSettingsHeaderStatus();
    document.getElementById('ai-grading-settings')?.dispatchEvent(new Event('marker-wallet-refresh'));
}

function hasSettingsAccount() {
    return document.getElementById('ai-provider')?.value === '5plus1官方' && Boolean(markerManagedAccount());
}

function updateGroupHints() {
    const apiKeyInput = document.getElementById('api-key');
    const hasKey = apiKeyInput?.value.trim() || hasSettingsAccount();
    const required = validateRequiredFields({ showErrors: false });

    const groupAI = document.getElementById('group-ai');
    const groupGrading = document.getElementById('group-grading');

    // AI 配置组：密钥未填写时显示红色提示
    if (groupAI) {
        const existingWarn = groupAI.querySelector('.config-warn');
        if (!hasKey) {
            if (!existingWarn) {
                const warn = document.createElement('span');
                warn.className = 'config-warn';
                warn.textContent = '请连接 AI 服务';
                groupAI.appendChild(warn);
            }
        } else if (existingWarn) {
            existingWarn.remove();
        }
    }

    // 批改组：未配置上下文时显示提示
    if (groupGrading) {
        const existingWarn = groupGrading.querySelector('.config-warn');
        if (!required.valid) {
            if (!existingWarn) {
                const warn = document.createElement('span');
                warn.className = 'config-warn';
                warn.textContent = '必填未完成';
                groupGrading.appendChild(warn);
            }
        } else if (existingWarn) {
            existingWarn.remove();
        }
    }

    updateSettingsNavBadges();
    updateSettingsHeaderStatus();
}

function updateSettingsHeaderStatus() {
    const presetLabel = document.getElementById('settings-current-preset');
    const presetSelect = document.getElementById('preset-select');
    if (presetLabel && presetSelect) {
        presetLabel.textContent = presetSelect.value || '默认配置';
    }

    const chip = document.getElementById('settings-unsaved-chip');
    if (chip) {
        chip.classList.toggle('visible', !!window.aiGradingState?.hasUnsavedChanges);
    }
}

function updateSettingsNavBadges() {
    const nav = document.querySelector('#ai-grading-settings .settings-nav');
    if (!nav) return;

    const apiKeyInput = document.getElementById('api-key');
    const endpointInput = document.getElementById('api-endpoint');
    const providerSelect = document.getElementById('ai-provider');
    const workflowSelect = document.getElementById('workflow-select');
    // 从 Markdown 数据读取（兼容旧格式）
    var _mdData = window.__aiMarkdownData || {};
    var _answerText = ((_mdData.answer?.text) || '').trim();
    var _rubricText = ((_mdData.rubric?.text) || '').trim();
    const scoringUnits = getScoringUnitsFromForm();
    const batchEnabled = document.getElementById('batch-enabled-checkbox')?.checked;
    const batchTarget = parseInt(document.getElementById('batch-target-count')?.value, 10) || 0;
    const currentProvider = ProviderManager.getProvider(providerSelect?.value);
    const hasModels = currentProvider && Object.keys(currentProvider.models || {}).length > 0;

    const missing = {
        plan: !document.getElementById('preset-select')?.value,
        grading: !_answerText || !_rubricText ||
            scoringUnits.some(u => !u.maxScore || u.maxScore <= 0),
        ai: (!apiKeyInput?.value.trim() && !hasSettingsAccount()) || !endpointInput?.value.trim() || !workflowSelect?.value || !hasModels,
        automation: !!batchEnabled && batchTarget <= 0,
        data: false,
        about: false,
    };

    for (const [page, isMissing] of Object.entries(missing)) {
        const item = nav.querySelector(`.settings-nav-item[data-page="${page}"]`);
        if (item) item.classList.toggle('has-missing', !!isMissing);
    }
}

// ========== 方案操作功能 ==========
function handlePresetChange() {
    PresetManager.data.active = document.getElementById('preset-select').value;
    if (PresetManager.save() === false) return;
    fillFormFromActivePreset();
}

async function handleNewPreset() {
    const name = await showPromptModal("请输入新的配置方案名称 (例如: 语文作文)：");
    if (!name || !name.trim()) return;
    if (PresetManager.data.list[name]) {
        showAlertModal("该方案名称已存在！");
        return;
    }
    // 新建空白配置（不复制当前配置，避免新配置继承旧内容导致预览/数据混淆）
    PresetManager.data.list[name] = {
        question: { text: '', images: [], format: 'markdown' },
        answer: { text: '', images: [], format: 'markdown' },
        rubric: { text: '', images: [], format: 'markdown' },
        workflowId: PresetManager.getCurrentConfig().workflowId || 'fast',
        gradingMode: PresetManager.getCurrentConfig().gradingMode || 'normal',
        scoring: { roundStep: 1, roundMethod: 'round' }
    };
    PresetManager.data.active = name;
    if (PresetManager.save() === false) return;
    renderPresetDropdown();
    fillFormFromActivePreset();
    showToast(`新方案「${name}」创建成功（空白配置，请填写参考答案和评卷标准）`);
}

async function handleDeletePreset() {
    const name = PresetManager.data.active;
    if (Object.keys(PresetManager.data.list).length <= 1) {
        showAlertModal("必须至少保留一个配置方案！");
        return;
    }
    if (await showConfirmModal(`确定要删除配置方案【${escapeSettingsHtml(name)}】吗？`)) {
        delete PresetManager.data.list[name];
        for (const url in PresetManager.data.bindings) {
            if (PresetManager.data.bindings[url] === name) delete PresetManager.data.bindings[url];
        }
        PresetManager.data.active = Object.keys(PresetManager.data.list)[0];
        if (PresetManager.save() === false) return;
        renderPresetDropdown();
        fillFormFromActivePreset();
        if (typeof markerSource === 'function') markerSource(name, null);
        showToast(`方案「${name}」已删除`);
    }
}

function renderProviderDropdown() {
    const select = document.getElementById('ai-provider');
    if (!select) { console.warn('⚠️ [UI] #ai-provider 未找到'); return; }
    const providers = ProviderManager.data?.providers || {};
    const count = Object.keys(providers).length;
    console.log(`📋 [UI] 渲染供应商下拉: ${count} 个供应商`);
    if (count === 0) console.warn('⚠️ [UI] ProviderManager.data.providers 为空');
    const currentValue = select.value;
    select.innerHTML = '';
    for (const name in providers) {
        const option = document.createElement('option');
        option.value = name;
        option.textContent = name;
        select.appendChild(option);
    }
    // 保持当前选中的供应商，如果没有则选中第一个
    if (currentValue && providers[currentValue]) {
        select.value = currentValue;
    }
}

function renderModelList() {
    const container = document.getElementById('model-list');
    if (!container) return;
    const currentProviderName = document.getElementById('ai-provider')?.value;
    const provider = ProviderManager.getProvider(currentProviderName);
    const models = provider?.models || {};

    let html = '';
    for (const [id, info] of Object.entries(models)) {
        const tags = (info.tags || []).map(t => `<span style="display:inline-block;padding:1px 6px;margin-left:4px;font-size:10px;border-radius:3px;background:${t === '推荐' ? 'rgba(0,82,255,0.1)' : 'rgba(0,0,0,0.05)'};color:${t === '推荐' ? '#0052FF' : '#666'};">${t}</span>`).join('');
        const isBuiltin = info.isBuiltin;
        html += `<div style="display:flex;align-items:center;justify-content:space-between;padding:6px 10px;margin-bottom:4px;border-radius:6px;background:rgba(0,0,0,0.02);border:1px solid rgba(0,0,0,0.06);">`;
        html += `<div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><span style="font-size:12px;font-weight:500;">${info.label || id}</span>${tags}${isBuiltin ? '<span style="display:inline-block;padding:1px 6px;margin-left:4px;font-size:10px;border-radius:3px;background:rgba(217,48,37,0.08);color:#D93025;">内置</span>' : ''}</div>`;
        html += `<div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">`;
        if (!isBuiltin) {
            html += `<button class="preset-btn danger" style="padding:2px 6px;font-size:10px;" onclick="event.stopPropagation();deleteModel('${id}')">删除</button>`;
        }
        html += `</div></div>`;
    }
    if (Object.keys(models).length === 0) {
        html = '<div style="font-size:12px;color:#999;padding:8px;">暂无模型，请在下方添加</div>';
    }
    container.innerHTML = html;
}

// 暴露到页面全局作用域（供内联 onclick 使用，必须用 unsafeWindow）
const _unsafeWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
_unsafeWin.deleteModel = async function(modelId) {
    if (typeof ProviderManager === 'undefined') return;
    const currentProviderName = document.getElementById('ai-provider')?.value;
    const provider = ProviderManager.getProvider(currentProviderName);
    if (!provider || !provider.models || !provider.models[modelId]) return;
    if (provider.models[modelId].isBuiltin) {
        if (typeof showAlertModal === 'function') showAlertModal("内置模型不允许删除！");
        return;
    }
    const confirmFn = typeof showConfirmModal === 'function' ? showConfirmModal : confirm;
    if (await confirmFn(`确定要删除模型【${modelId}】吗？`)) {
        if (ProviderManager.deleteModel(currentProviderName, modelId) === false) return;
        if (typeof renderModelList === 'function') renderModelList();
        if (typeof showToast === 'function') showToast(`模型「${modelId}」已删除`);
    }
};

function handleProviderChange() {
    const name = document.getElementById('ai-provider').value;

    const provider = ProviderManager.getProvider(name);
    if (provider) {
        document.getElementById('api-endpoint').value = provider.endpoint || '';
        document.getElementById('api-key').value = provider.apiKey || '';
    }
    renderModelList();
    renderWorkflowInfo();
    updateUIVisibility();
    markUnsavedChanges();
}

function handleOfficialEndpointChange() {
    if (document.getElementById('ai-provider').value !== '5plus1官方') return;
    const line = document.getElementById('official-endpoint').value;
    const saved = ProviderManager.saveOfficialConnection(line);
    updateUIVisibility();
    showToast(saved ? (line === 'default' ? '已恢复自动选线' : `已改用${officialApiLineLabel(line)}`) : '线路设置尚未保存，请重试');
    return saved;
}

const OFFICIAL_ROUTE_DELAY_MESSAGES = {
    busy: '批改服务暂时繁忙，请稍后重试。',
    timeout: '批改线路响应超时，请稍后重试。',
};

function bindOfficialRouteTest(panel) {
    const select = panel.querySelector('#official-endpoint');
    const test = panel.querySelector('#official-route-test');
    const use = panel.querySelector('#official-route-use-tested');
    const status = panel.querySelector('#official-route-test-status');
    const keyInput = panel.querySelector('#api-key');
    let controller, testedLine;
    const clear = () => {
        controller?.abort();
        controller = null;
        testedLine = undefined;
        use.hidden = true;
        status.textContent = '';
        test.textContent = '测试线路';
    };
    select.addEventListener('change', clear);
    panel.querySelector('#ai-provider').addEventListener('change', clear);
    keyInput.addEventListener('input', clear);
    test.onclick = async () => {
        if (controller) {
            clear();
            status.textContent = '已取消线路测试。';
            return;
        }
        clear();
        const key = markerManagedAccount()?.apiKey || keyInput.value.trim();
        if (!key) { status.textContent = '请先连接五加一账号或填写 API 密钥。'; return; }
        const pending = new AbortController();
        controller = pending;
        test.textContent = '取消测试';
        status.textContent = '正在测试所选线路…';
        const choice = select.value;
        let result;
        try {
            result = await verifyOfficialApiKey(key, {
                line: choice, signal: pending.signal,
                onRetry: () => { status.textContent = '正在重试当前线路…'; },
                onFallback: () => { status.textContent = '正在测试另一条线路…'; },
            });
        } catch (_) { result = { success: false, reason: 'network' }; }
        if (controller !== pending) return;
        test.textContent = '测试线路';
        controller = null;
        if ((markerManagedAccount()?.apiKey || keyInput.value.trim()) !== key) {
            status.textContent = '连接信息已变化，请重新测试。';
            return;
        }
        if (!result.success) {
            status.textContent = result.reason === 'invalid' ? '连接未通过，请核对账号或 API 密钥。'
                : result.reason === 'balance' ? '批改账户余额不足，请充值后再测试。'
                    : result.reason === 'service' ? '线路可达，但批改请求未通过。请核对账户余额或模型权限。'
                    : OFFICIAL_ROUTE_DELAY_MESSAGES[result.reason] || '暂时无法连接批改服务，请检查网络或尝试其他线路。';
            return;
        }
        rememberVerifiedOfficialRoute(result);
        testedLine = result.line;
        const name = officialApiLineLabel(testedLine);
        status.textContent = name + '可用。';
        use.hidden = result.preferred === testedLine || result.revision !== officialApiRoutes.revision;
        use.textContent = use.hidden ? '' : `改用${name}`;
    };
    use.onclick = () => {
        if (!testedLine || !officialApiRoutes.endpoints.some(line => line.id === testedLine)) return;
        select.value = testedLine;
        if (handleOfficialEndpointChange()) use.hidden = true;
    };
}

function officialApiLineLabel(line) {
    const name = resolveOfficialApiLine(line).name;
    return line === 'default' ? '自动选择（' + name.replace(/（自动分流）$/, '') + '）' : name;
}

function refreshOfficialEndpointOptions() {
    const select = document.getElementById('official-endpoint');
    if (!select || document.getElementById('ai-provider')?.value !== '5plus1官方') return;
    const selected = getOfficialApiLine(ProviderManager.getProvider('5plus1官方'));
    const endpoints = officialApiRoutes.endpoints;
    select.replaceChildren(new Option(officialApiLineLabel('default'), 'default'),
        ...endpoints.map(line => new Option(line.name, line.id)));
    select.value = endpoints.some(line => line.id === selected) ? selected : 'default';
    document.getElementById('official-route-selection').textContent = select.value === 'default' ? '自动选择' : officialApiLineLabel(select.value);
    document.getElementById('api-endpoint').value = getOfficialApiEndpoint(select.value);
}

async function handleNewProvider() {
    const name = await showPromptModal('请输入供应商名称');
    if (!name || !name.trim()) return;
    if (ProviderManager.data.providers[name]) {
        showAlertModal("该供应商名称已存在！");
        return;
    }
    if (ProviderManager.addProvider(name, {
        endpoint: document.getElementById('api-endpoint').value,
        apiKey: document.getElementById('api-key').value,
        models: {}
    }) === false) return;
    renderProviderDropdown();
    document.getElementById('ai-provider').value = name;
    handleProviderChange();
    renderModelList();
    document.getElementById('api-key-link-container').hidden = true;
    showToast(`供应商「${name}」创建成功`);
}

async function handleDeleteProvider() {
    const name = document.getElementById('ai-provider').value;
    if (name === '5plus1官方') {
        showAlertModal("默认供应商「5plus1官方」不允许删除！");
        return;
    }
    if (Object.keys(ProviderManager.data.providers).length <= 1) {
        showAlertModal("必须至少保留一个供应商！");
        return;
    }
    if (await showConfirmModal(`确定要删除供应商【${escapeSettingsHtml(name)}】吗？`)) {
        if (ProviderManager.deleteProvider(name) === false) return;
        renderProviderDropdown();
        handleProviderChange();
        showToast(`供应商「${name}」已删除`);
    }
}

async function handleAddModel() {
    const modelId = document.getElementById('new-model-id').value.trim();
    if (!modelId) {
        showAlertModal("请输入模型 ID！");
        return;
    }
    const currentProviderName = document.getElementById('ai-provider')?.value;
    const provider = ProviderManager.getProvider(currentProviderName);
    if (!provider) return;
    if (provider.models && provider.models[modelId]) {
        showAlertModal("该模型已存在！");
        return;
    }
    if (ProviderManager.addModel(currentProviderName, modelId, modelId, []) === false) return;
    document.getElementById('new-model-id').value = '';
    renderModelList();
    renderWorkflowInfo();
    showToast(`模型「${modelId}」已添加到供应商「${currentProviderName}」（添加目标=设置页当前选中的供应商）`);
}

// ========== 工作流管理 ==========
const quickWorkflowLabels = { single: '单评', dual: '双评' };

function workflowDisplayName(workflow) {
    return quickWorkflowLabels[builtinWorkflowType(workflow)] || workflow?.name || '';
}

// Keep the original workflow IDs so each preset retains its model and request settings.
function selectableWorkflows(selectedId, config) {
    const workflows = WorkflowManager.getAll();
    const single = [selectedId, config.singleWorkflowId, 'fast', 'normal']
        .map(id => workflows.find(workflow => workflow.id === id))
        .find(workflow => builtinWorkflowType(workflow) === 'single');
    return [single, workflows.find(workflow => builtinWorkflowType(workflow) === 'dual'),
        ...workflows.filter(workflow => !builtinWorkflowType(workflow))].filter(Boolean);
}

function renderWorkflowDropdown(selectedId) {
    const select = document.getElementById('workflow-select');
    if (!select) return;
    const config = PresetManager.getCurrentConfig();
    const id = [selectedId, config.workflowId, WorkflowManager.data.activeWorkflow]
        .map(candidate => candidate && WorkflowManager.getWorkflow(candidate)).find(Boolean)?.id;
    const workflows = selectableWorkflows(id, config);
    select.innerHTML = '';
    for (const wf of workflows) {
        const option = document.createElement('option');
        option.value = wf.id;
        option.textContent = workflowDisplayName(wf);
        select.appendChild(option);
    }
    select.value = id || workflows[0]?.id || '';
    renderWorkflowInfo();
}

function markerWalletMarkup(location) {
    return '<div class="marker-wallet-line" id="marker-wallet' + (location === 'grading' ? '-grading' : '') + '" hidden>' +
        '<span class="marker-wallet-summary"><strong>5plus1API 余额</strong> <output role="status" data-marker-wallet-value></output></span>' +
        '<span class="marker-wallet-actions"><button type="button" class="preset-btn" data-marker-wallet-refresh data-fp-tooltip="查询最新余额">刷新</button>' +
        '<button type="button" class="preset-btn" data-marker-wallet-reconnect data-fp-tooltip="重新授权当前五加一账号" hidden>重新连接</button>' +
        '<a class="preset-btn marker-balance-link" data-marker-wallet-recharge target="_blank" rel="noopener noreferrer" data-fp-tooltip="打开五加一钱包">充值</a>' +
        '<button type="button" class="fp-embedded-text-link" data-marker-wallet-disconnect data-fp-tooltip="解除此浏览器的账号绑定" hidden>解除绑定</button>' +
        '<button type="button" class="fp-embedded-text-link" data-marker-wallet-cancel hidden>取消授权</button></span></div>';
}

function bindMarkerWalletSettings(panel) {
    const views = [...panel.querySelectorAll('.marker-wallet-line')];
    const cards = views.map(view => ({
        value: view.querySelector('[data-marker-wallet-value]'),
        refresh: view.querySelector('[data-marker-wallet-refresh]'),
        reconnect: view.querySelector('[data-marker-wallet-reconnect]'),
        disconnect: view.querySelector('[data-marker-wallet-disconnect]'),
        cancel: view.querySelector('[data-marker-wallet-cancel]')
    }));
    views.forEach(view => { view.querySelector('[data-marker-wallet-recharge]').href = markerAccountPortalUrl(); });
    const showValue = value => cards.forEach(card => { card.value.textContent = value; });
    let active, current, reconnection, needsReconnect = false, confirming = false, checkedAt = 0;
    function updateActions() {
        for (const card of cards) {
            card.refresh.hidden = needsReconnect || !!reconnection;
            card.refresh.disabled = !!active;
            card.reconnect.hidden = !needsReconnect;
            card.reconnect.disabled = !!reconnection;
            card.disconnect.hidden = !current?.managed;
            card.disconnect.disabled = !!reconnection || confirming;
            card.cancel.hidden = !reconnection;
        }
    }
    function clearRequest() {
        active?.abort();
        active = null;
    }
    function accountChanged() {
        panel.dispatchEvent(new Event('marker-account-refresh'));
        panel.dispatchEvent(new Event('marker-quick-model-refresh'));
    }
    async function sync(force = false) {
        const workflow = WorkflowManager.getWorkflow(panel.querySelector('#workflow-select').value);
        const principal = workflow?.model?.provider;
        const provider = panel.querySelector('#ai-provider').value;
        const credential = principal && principal !== '5plus1官方' ? null : markerWalletCredential(provider);
        views.forEach(view => { view.hidden = !credential; });
        if (current?.credential !== credential?.credential || current?.managed !== credential?.managed) {
            clearRequest();
            current = credential;
            needsReconnect = markerWalletNeedsReconnect(credential);
            checkedAt = 0;
        }
        if (!credential || !panel.classList.contains('open') ||
            !views.some(view => view.closest('.settings-page.active'))) {
            clearRequest();
            if (!credential) showValue('');
            updateActions();
            return;
        }
        updateActions();
        if (reconnection) return;
        if (needsReconnect) {
            showValue('重新连接账号后可读取余额');
            return;
        }
        if (active || (!force && checkedAt && Date.now() - checkedAt < 60000)) return;
        const request = new AbortController();
        active = request;
        updateActions();
        showValue('正在查询…');
        try {
            const balance = await readMarkerWallet(credential.credential, request.signal);
            if (!request.signal.aborted) showValue(balance);
        } catch (error) {
            if (request.signal.aborted) return;
            needsReconnect = markerWalletNeedsReconnect(credential, error.status);
            showValue(!credential.managed && error.status === 403 ? '请在 5plus1API 密钥设置中开启查询用户额度' :
                needsReconnect ? '重新连接账号后可读取余额' : '暂未获取余额，可稍后刷新');
        } finally {
            if (active === request) {
                checkedAt = Date.now();
                active = null;
                updateActions();
            }
        }
    }
    panel.addEventListener('marker-wallet-refresh', () => { void sync(); });
    for (const card of cards) {
        card.refresh.onclick = () => { void sync(true); };
        card.cancel.onclick = () => reconnection?.abort();
        card.reconnect.onclick = async event => {
            const account = markerManagedAccount();
            if (!event.isTrusted || !needsReconnect || !current?.managed || !account || reconnection || confirming) return;
            clearRequest();
            reconnection = new AbortController();
            updateActions();
            showValue('正在打开五加一账号授权页…');
            try {
                await connectMarkerAccount({
                    expectedAccountId: account.accountId, signal: reconnection.signal,
                    onWaiting: () => showValue(markerConnectionMessage('pending'))
                });
                current = undefined;
                needsReconnect = false;
                showToast('五加一账号已重新连接');
            } catch (error) {
                showValue(markerConnectionMessage(error.code || error.message));
            } finally {
                reconnection = null;
                if (needsReconnect) updateActions();
                else accountChanged();
            }
        };
        card.disconnect.onclick = async () => {
            const account = markerManagedAccount();
            if (!current?.managed || !account || reconnection || confirming) return;
            confirming = true;
            updateActions();
            let cancelled = false;
            try {
                cancelled = !await showConfirmModal('解除此浏览器的五加一账号绑定？之后仍可重新连接。');
                if (cancelled) return;
                const latest = markerManagedAccount();
                if (latest?.accountId !== account.accountId || latest?.uploadToken !== account.uploadToken ||
                    latest?.connectionToken !== account.connectionToken ||
                    latest?.apiKey !== account.apiKey) return;
                const disconnected = await disconnectMarkerAccount();
                showToast(disconnected ? '已解除五加一账号绑定' : '暂未解除账号绑定，请重试');
                accountChanged();
            } finally {
                confirming = false;
                updateActions();
                if (cancelled) card.disconnect.focus();
            }
        };
    }
}

function bindQuickModelSettings(panel) {
    const views = [...panel.querySelectorAll('.quick-model-panel')];
    let role = 'primary', timer;
    const observedRequests = new Set();
    const opened = new Set(views.filter(view => view.id === 'quick-model-for-ai'));
    const roles = { primary: '主模型', secondary: '副模型', arbitration: '仲裁模型' };
    const workflowSelect = panel.querySelector('#workflow-select');
    const label = (value, className = 'marker-setting-note') =>
        Object.assign(document.createElement('p'), { textContent: value, className });
    const button = (value, action) => {
        const element = Object.assign(document.createElement('button'), { type: 'button', textContent: value, className: 'preset-btn' });
        element.addEventListener('click', action);
        return element;
    };

    function paint() {
        const config = PresetManager.getCurrentConfig();
        const workflows = selectableWorkflows(workflowSelect.value, config);
        const workflow = workflows.find(entry => entry.id === workflowSelect.value);
        const reviewing = workflow?.dualEval?.enabled === true;
        const mode = panel.querySelector('input[name="grading-mode"]:checked')?.value || config.gradingMode || 'normal';
        const activeRole = reviewing ? role : 'primary';
        const choice = workflow && getGradingModelChoice(workflow, config.quickModels, mode, activeRole);
        const catalog = readOfficialModelCache();
        const formattedModel = candidate => {
            const id = candidate?.model?.model;
            const model = candidate?.models.find(entry => entry.id === id);
            return [model?.name || id, model?.multiplierLabel].filter(Boolean).join(' ');
        };
        const summary = [workflowDisplayName(workflow), reviewing
            ? ['主 ' + formattedModel(getGradingModelChoice(workflow, config.quickModels, mode, 'primary')),
                '副 ' + formattedModel(getGradingModelChoice(workflow, config.quickModels, mode, 'secondary'))].join(' / ')
            : formattedModel(choice)].filter(Boolean).join(' · ');
        for (const view of views) {
            const oldFocus = document.activeElement;
            const focusKey = view.contains(oldFocus) ? oldFocus.dataset.quickModelFocus : null;
            const header = document.createElement('div');
            header.className = 'quick-model-header';
            const toggle = button('', () => {
                if (opened.has(view)) opened.delete(view);
                else opened.add(view);
                paint();
            });
            toggle.className = 'quick-model-toggle';
            toggle.dataset.quickModelFocus = 'expand';
            toggle.setAttribute('aria-expanded', String(opened.has(view)));
            toggle.setAttribute('aria-controls', view.id + '-options');
            const title = Object.assign(document.createElement('strong'), { textContent: '工作流与模型' });
            const arrow = document.createElement('span');
            arrow.className = 'quick-model-arrow';
            arrow.setAttribute('aria-hidden', 'true');
            toggle.append(title, arrow);
            if (summary) {
                const current = Object.assign(document.createElement('span'), {
                    className: 'quick-model-current', textContent: '当前：' + summary
                });
                toggle.append(current);
            }
            header.append(toggle);
            const body = document.createElement('div');
            body.id = view.id + '-options';
            body.className = 'quick-model-body';
            body.hidden = !opened.has(view);
            view.replaceChildren(header, body);
            if (focusKey === 'expand') toggle.focus({ preventScroll: true });
            const workflowGroup = document.createElement('div');
            workflowGroup.className = 'quick-model-workflows';
            workflowGroup.setAttribute('role', 'group');
            workflowGroup.setAttribute('aria-label', '工作流');
            for (const entry of workflows) {
                const type = builtinWorkflowType(entry);
                const selector = button(workflowDisplayName(entry), () => {
                    if (workflowSelect.value === entry.id) return;
                    workflowSelect.value = entry.id;
                    handleWorkflowChange();
                });
                selector.className = 'quick-model-role';
                selector.dataset.quickModelFocus = 'workflow:' + (type || 'custom:' + entry.id);
                selector.setAttribute('aria-pressed', String(workflow?.id === entry.id));
                if (catalogWorkflowType(catalog, type)?.recommended) {
                    selector.append(Object.assign(document.createElement('span'), {
                        className: 'quick-workflow-recommendation', textContent: '推荐'
                    }));
                }
                workflowGroup.append(selector);
            }
            body.append(workflowGroup);
            if (workflow) {
                const edit = button('编辑工作流', handleEditWorkflow);
                edit.className = 'quick-model-edit';
                edit.dataset.quickModelFocus = 'edit';
                body.append(edit);
                if (focusKey === 'edit') edit.focus({ preventScroll: true });
            }
            if (focusKey?.startsWith('workflow:')) [...workflowGroup.children]
                .find(node => node.dataset.quickModelFocus === focusKey)?.focus({ preventScroll: true });
            if (choice?.checkingPermission) {
                body.append(label('正在核对令牌可用的模型…'));
                continue;
            }
            if (!choice?.models.length) {
                body.append(label(choice?.permission ? '当前令牌没有可用的阅卷模型，请检查密钥权限。' : '编辑工作流后即可选择模型。'));
                continue;
            }
            if (reviewing) {
                const roleGroup = document.createElement('div');
                roleGroup.className = 'quick-model-roles';
                roleGroup.setAttribute('role', 'group');
                roleGroup.setAttribute('aria-label', '模型角色');
                for (const [name, text] of Object.entries(roles)) {
                    const tab = button(text, () => { role = name; paint(); });
                    tab.className = 'quick-model-role';
                    if (name === 'arbitration') tab.dataset.fpTooltip = '达到工作流的分差条件时使用';
                    tab.dataset.quickModelFocus = name;
                    tab.setAttribute('aria-pressed', String(activeRole === name));
                    roleGroup.append(tab);
                }
                body.append(roleGroup);
            }
            if (choice.fallback) {
                const notice = label(choice.permissionFallback ? '当前令牌无权使用原选模型，已切换为可用的推荐模型。' :
                    choice.catalog.revision ? '原选模型已下架，已自动切换为当前推荐模型。' :
                    '暂时无法读取原选模型，已使用离线应急模型。', 'quick-model-fallback');
                notice.setAttribute('role', 'status');
                body.append(notice);
            }
            if (!choice.official) body.append(label(choice.original.provider));
            const options = document.createElement('div');
            options.className = 'quick-model-options';
            for (const model of choice.models) {
                const modelId = model.id;
                const item = button('', () => {
                    if (PresetManager.getCurrentConfig() !== config) { paint(); return; }
                    const selected = { ...choice.original, model: modelId, explicit: true,
                        reasoningEffort: modelId === choice.original.model ? choice.original.reasoningEffort : (model.defaultReasoning || '') };
                    const update = activeRole === 'primary' ? { model: selected } :
                        { dualEval: { ...workflow.dualEval, [activeRole]: selected } };
                    let saved = false;
                    try { saved = WorkflowManager.updateWorkflow(workflow.name, update); } catch (_) {}
                    if (!saved) showToast('模型暂未保存，请重试');
                    else notifyGradingSettingsSaved();
                    renderWorkflowInfo();
                });
                item.className = 'quick-model-option';
                item.dataset.quickModelFocus = modelId;
                item.dataset.fpTooltip = modelId;
                item.setAttribute('aria-pressed', String(modelId === choice.model.model));
                const name = Object.assign(document.createElement('strong'), { textContent: model.name });
                const tags = document.createElement('span');
                tags.className = 'quick-model-tags';
                const tag = text => Object.assign(document.createElement('span'), { textContent: text });
                if (model.multiplierLabel) tags.append(tag(model.multiplierLabel));
                if (modelId === choice.recommended && choice.catalog?.revision) tags.append(tag('推荐'));
                item.append(name, tags);
                if (model.summary) item.append(Object.assign(document.createElement('span'), {
                    textContent: model.summary, className: 'marker-setting-note'
                }));
                options.append(item);
            }
            body.append(options);
            if (choice.catalog?.multiplierNote) body.append(label(choice.catalog.multiplierNote));
            if (focusKey) [...view.querySelectorAll('[data-quick-model-focus]')]
                .find(node => node.dataset.quickModelFocus === focusKey)?.focus({ preventScroll: true });
        }
    }

    function refresh() {
        void refreshOfficialModelCatalog();
        paint();
        if (panel.classList.contains('open')) timer ??= setInterval(refresh, 300000);
        else if (timer) { clearInterval(timer); timer = null; }
        for (const request of [officialModelRequest, officialModelAccess?.request]) {
            if (!request || observedRequests.has(request)) continue;
            observedRequests.add(request);
            request.then(() => {
                observedRequests.delete(request);
                if (panel.isConnected) refresh();
            });
        }
    }

    panel.addEventListener('marker-quick-model-refresh', refresh);
    panel.addEventListener('change', event => {
        if (event.target.matches('input[name="grading-mode"]')) paint();
    });
}

function renderWorkflowInfo() {
    const configured = PresetManager.getCurrentConfig();
    const draft = WorkflowManager.getWorkflow(document.getElementById('workflow-select')?.value);
    const wf = draft?.id === configured.workflowId ? PresetManager.getGradingWorkflow?.(configured) || draft : draft;
    const panel = document.getElementById('ai-grading-settings');
    panel?.dispatchEvent(new Event('marker-quick-model-refresh'));
    panel?.dispatchEvent(new Event('marker-wallet-refresh'));
    const descEl = document.getElementById('workflow-desc');
    const infoEl = document.getElementById('workflow-model-info');

    if (descEl) {
        const descriptions = { single: '使用一个模型评分。', dual: '两个模型独立评分，分差过大时由第三个模型仲裁。' };
        descEl.textContent = descriptions[builtinWorkflowType(wf)] || wf?.description || '';
    }

    if (infoEl && wf) {
        const modelInfo = wf.model;
        const reasoningLabel = { disabled: '关闭长思考（Ling）', minimal: '最低', low: '轻度', medium: '中度', high: '深度' };
        const safe = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
        let html = `<div style="margin-bottom:4px;"><strong>主模型：</strong>${safe(modelInfo.provider)} / ${safe(modelInfo.model)}${modelInfo.reasoningEffort ? ' <span style="font-size:11px;color:#86868b;">(' + safe(reasoningLabel[modelInfo.reasoningEffort] || modelInfo.reasoningEffort) + ')</span>' : ''}</div>`;
        if (wf.dualEval && wf.dualEval.enabled) {
            const sec = wf.dualEval.secondary;
            const arb = wf.dualEval.arbitration;
            html += `<div style="margin-bottom:4px;"><strong>副模型：</strong>${safe(sec.provider)} / ${safe(sec.model)}${sec.reasoningEffort ? ' <span style="font-size:11px;color:#86868b;">(' + safe(reasoningLabel[sec.reasoningEffort] || sec.reasoningEffort) + ')</span>' : ''}</div>`;
            html += `<div style="margin-bottom:4px;"><strong>仲裁模型：</strong>${safe(arb.provider)} / ${safe(arb.model)}${arb.reasoningEffort ? ' <span style="font-size:11px;color:#86868b;">(' + safe(reasoningLabel[arb.reasoningEffort] || arb.reasoningEffort) + ')</span>' : ''}</div>`;
            html += `<div><strong>分差阈值：</strong>${wf.dualEval.threshold}分</div>`;
            const mergeModeLabels = { round: '平均后四舍五入', floor: '向下取整到梯度', ceil: '向上取整到梯度', min: '取低分', max: '取高分' };
            html += `<div><strong>合并策略：</strong>${safe(mergeModeLabels[wf.dualEval.mergeMode] || mergeModeLabels.round)}</div>`;
        }
        infoEl.innerHTML = html;
    }

    // 删除按钮：仅用户工作流可用
    const delBtn = document.getElementById('btn-del-workflow');
    if (delBtn) {
        if (wf && !wf.isBuiltin) {
            delBtn.style.display = '';
        } else {
            delBtn.style.display = 'none';
        }
    }
}

function handleWorkflowChange() {
    const select = document.getElementById('workflow-select');
    const id = select.value;
    const config = PresetManager.getCurrentConfig();
    const previous = config.workflowId;
    const previousSingle = config.singleWorkflowId;
    const workflow = WorkflowManager.getWorkflow(id);
    if (!workflow) return;
    const single = [workflow, WorkflowManager.getWorkflow(previous)]
        .find(entry => builtinWorkflowType(entry) === 'single');
    config.workflowId = id;
    if (single) config.singleWorkflowId = single.id;
    let persisted = false;
    try { persisted = PresetManager.save() === true; } catch (_) { /* 恢复已选方案。 */ }
    if (!persisted) {
        config.workflowId = previous;
        if (previousSingle === undefined) delete config.singleWorkflowId;
        else config.singleWorkflowId = previousSingle;
        select.value = previous;
        showToast('工作流暂未保存，请重试');
    } else {
        WorkflowManager.data.activeWorkflow = id;
        notifyGradingSettingsSaved();
    }
    renderWorkflowInfo();
}

async function handleDeleteWorkflow() {
    const wf = WorkflowManager.getWorkflow(document.getElementById('workflow-select').value);
    if (!wf) return;
    if (wf.isBuiltin) {
        showAlertModal("默认工作流不允许删除！");
        return;
    }
    if (await showConfirmModal(`确定要删除工作流【${escapeSettingsHtml(wf.name)}】吗？`)) {
        if (WorkflowManager.deleteWorkflow(wf.name) === false) return;
        renderWorkflowDropdown();
        showToast(`工作流「${wf.name}」已删除`);
    }
}

async function handleNewWorkflow() {
    const name = await showPromptModal("请输入工作流名称 (例如: 作文批改)：");
    if (!name || !name.trim()) return;
    if (WorkflowManager.data.workflows[name]) {
        showAlertModal("该工作流名称已存在！");
        return;
    }
    const firstProvider = Object.keys(ProviderManager.data.providers)[0];
    const firstModel = firstProvider ? Object.keys(ProviderManager.data.providers[firstProvider]?.models || {})[0] || '' : '';
    if (WorkflowManager.addWorkflow(name, {
        id: name.toLowerCase().replace(/\s+/g, '-'),
        description: '',
        model: { provider: firstProvider || '', model: firstModel, reasoningEffort: '' },
        dualEval: null
    }) === false) return;
    WorkflowManager.data.activeWorkflow = WorkflowManager.data.workflows[name].id;
    if (WorkflowManager.save() === false) return;
    renderWorkflowDropdown(WorkflowManager.data.activeWorkflow);
    showToast(`工作流「${name}」创建成功，正在打开编辑...`);
    // 自动弹出编辑窗口
    const wf = WorkflowManager.getActiveWorkflow();
    if (wf) showWorkflowEditModal(wf);
}

async function handleEditWorkflow() {
    const wf = WorkflowManager.getWorkflow(document.getElementById('workflow-select').value);
    if (!wf) return;
    showWorkflowEditModal(wf);
}

function showWorkflowEditModal(wf) {
    // 确保模态框样式已加载
    ensureModalStyles();

    const providers = Object.keys(ProviderManager.data.providers);
    const providerOptions = providers.map(p => `<option value="${escapeSettingsHtml(p)}">${escapeSettingsHtml(p)}</option>`).join('');

    function getModelOptions(providerName, current) {
        const provider = ProviderManager.getProvider(providerName);
        if (!provider) return '';
        const official = providerName === '5plus1官方' && isOfficialModelProvider(provider);
        const catalog = official ? readOfficialModelCache().models : [];
        const options = new Map(official ? catalog.filter(item => item.enabled && item.vision).map(item => [item.id, item.name])
            : Object.entries(provider.models || {}).map(([id, info]) => [id, info.label || id]));
        if (current && !options.has(current)) {
            const entry = catalog.find(item => item.id === current);
            const name = entry?.name || provider.models?.[current]?.label || current;
            options.set(current, ProviderManager.getCallConfig(providerName, current) ? name : name + '（当前不可用）');
        }
        const opts = [...options].map(([id, name]) =>
            `<option value="${escapeSettingsHtml(id)}">${escapeSettingsHtml(name === id ? id : name + ' · ' + id)}</option>`
        ).join('');
        // 空态提示（#320）：模型为空时教师无从判断是没同步还是加错了供应商
        return opts || '<option value="">（该供应商暂无模型——请到设置页「AI 配置」先选中该供应商再添加模型）</option>';
    }

    const isDual = wf.dualEval && wf.dualEval.enabled;

    const reasoningEffortOptions = `<datalist id="wf-reasoning-options">
        <option value="disabled" label="关闭长思考（Ling）"><option value="minimal"><option value="low"><option value="medium"><option value="high">
    </datalist>`;

    const modal = document.createElement('div');
    modal.className = 'ai-modal-overlay';
    modal.innerHTML = `
        <div class="ai-modal-card" style="max-width:500px;max-height:85vh;display:flex;flex-direction:column;">
            <div class="ai-modal-header">编辑工作流</div>
            <div class="ai-modal-body" style="overflow-y:auto;flex:1;min-height:0;">
                ${reasoningEffortOptions}
                <div class="form-group"><label>名称</label><input type="text" id="wf-edit-name" value="${escapeSettingsHtml(workflowDisplayName(wf))}" ${wf.isBuiltin ? 'readonly' : ''}></div>
                <div class="form-group"><label>描述</label><input type="text" id="wf-edit-desc" value="${escapeSettingsHtml(wf.description || '')}"></div>
                <div class="checkbox-group"><input type="checkbox" id="wf-edit-output-limit" ${wf.outputLimitEnabled !== false ? 'checked' : ''}><label for="wf-edit-output-limit">限制单次回答长度</label></div>
                <div class="form-group" id="wf-output-limit-value"><label>回答长度上限 <span style="font-size:11px;color:#86868b;">(超出时会再尝试一次)</span></label><input type="number" id="wf-edit-max-output" min="1" step="1" value="${wf.maxOutputTokens || 2048}"></div>
                <div style="border-top:1px solid rgba(0,0,0,0.06);padding-top:12px;margin-top:8px;">
                    <div style="font-size:13px;font-weight:600;margin-bottom:10px;">主模型</div>
                    <div class="form-group"><label>供应商</label><select id="wf-edit-provider">${providerOptions}</select></div>
                    <div class="form-group"><label>模型</label><select id="wf-edit-model"></select></div>
                    <div class="form-group"><label>思考参数 <span style="font-size:11px;color:#86868b;">(Ling 可选 disabled 关闭长思考，留空使用模型默认设置)</span></label><input id="wf-edit-reasoning" list="wf-reasoning-options" placeholder="例如 minimal、low"></div>
                </div>
                <div style="border-top:1px solid rgba(0,0,0,0.06);padding-top:12px;margin-top:8px;">
                    <div class="checkbox-group">
                        <input type="checkbox" id="wf-edit-dual" ${isDual ? 'checked' : ''}>
                        <label for="wf-edit-dual">启用双评模式</label>
                    </div>
                    <div id="wf-dual-config" style="display:${isDual ? 'block' : 'none'};">
                        <div style="font-size:13px;font-weight:600;margin:10px 0;">副模型</div>
                        <div class="form-group"><label>供应商</label><select id="wf-edit-sec-provider">${providerOptions}</select></div>
                        <div class="form-group"><label>模型</label><select id="wf-edit-sec-model"></select></div>
                        <div class="form-group"><label>思考参数</label><input id="wf-edit-sec-reasoning" list="wf-reasoning-options" placeholder="留空则不发送"></div>
                        <div style="font-size:13px;font-weight:600;margin:10px 0;">仲裁模型</div>
                        <div class="form-group"><label>供应商</label><select id="wf-edit-arb-provider">${providerOptions}</select></div>
                        <div class="form-group"><label>模型</label><select id="wf-edit-arb-model"></select></div>
                        <div class="form-group"><label>思考参数</label><input id="wf-edit-arb-reasoning" list="wf-reasoning-options" placeholder="留空则不发送"></div>
                        <div class="form-group"><label>分差阈值 (分，设为0则两模型必须完全一致)</label><input type="number" id="wf-edit-threshold" value="${Number.isFinite(Number(wf.dualEval?.threshold)) ? Number(wf.dualEval.threshold) : 2}" min="0" step="0.01"></div>
                        <div class="form-group"><label>双评合并策略 <span style="font-size:11px;color:#86868b;">(两模型给分如何合成最终分)</span></label><select id="wf-edit-merge-mode">
                            <option value="round">平均后四舍五入</option>
                            <option value="floor">向下取整到梯度</option>
                            <option value="ceil">向上取整到梯度</option>
                            <option value="min">取低分</option>
                            <option value="max">取高分</option>
                        </select></div>
                    </div>
                </div>
            </div>
            <div class="ai-modal-footer">
                ${!wf.isBuiltin ? '<button class="ai-modal-btn-cancel" id="wf-edit-delete" style="margin-right:auto;color:#D93025;">删除</button>' : ''}
                <button class="ai-modal-btn-cancel" id="wf-edit-cancel">取消</button>
                <button class="ai-modal-btn-confirm" id="wf-edit-save">保存</button>
            </div>
        </div>
    `;
    getUIRoot().appendChild(modal);

    // 初始化下拉框
    const mainProvider = document.getElementById('wf-edit-provider');
    const mainModel = document.getElementById('wf-edit-model');
    const mainReasoning = document.getElementById('wf-edit-reasoning');
    const secProvider = document.getElementById('wf-edit-sec-provider');
    const secModel = document.getElementById('wf-edit-sec-model');
    const secReasoning = document.getElementById('wf-edit-sec-reasoning');
    const arbProvider = document.getElementById('wf-edit-arb-provider');
    const arbModel = document.getElementById('wf-edit-arb-model');
    const arbReasoning = document.getElementById('wf-edit-arb-reasoning');
    const outputLimitToggle = document.getElementById('wf-edit-output-limit');
    const maxOutputInput = document.getElementById('wf-edit-max-output');
    const syncOutputLimit = () => { document.getElementById('wf-output-limit-value').style.display = outputLimitToggle.checked ? '' : 'none'; };
    outputLimitToggle.onchange = syncOutputLimit;
    syncOutputLimit();

    // 已删除的供应商保持待选择状态，避免保存时静默改用其他服务。
    for (const select of [mainProvider, secProvider, arbProvider]) {
        const placeholder = document.createElement('option');
        placeholder.value = ''; placeholder.textContent = '请选择供应商';
        select.prepend(placeholder);
    }
    function resolveProvider(name) {
        return ProviderManager.getProvider(name) ? name : '';
    }

    const preset = PresetManager.getCurrentConfig();
    const editableModel = role => {
        const configured = role === 'primary' ? wf.model : wf.dualEval?.[role];
        if (configured?.explicit) return configured;
        return getGradingModelChoice(wf, preset.quickModels, preset.gradingMode, role)?.model || configured;
    };
    const primary = editableModel('primary');
    const resolvedMainProvider = resolveProvider(primary.provider);
    mainProvider.value = resolvedMainProvider;
    mainModel.innerHTML = getModelOptions(resolvedMainProvider, primary.model);
    mainModel.value = primary.model || '';
    mainReasoning.value = primary.reasoningEffort || '';

    {
        const secondary = editableModel('secondary') || primary;
        const arbitration = editableModel('arbitration') || primary;
        const resolvedSecProvider = resolveProvider(secondary.provider);
        secProvider.value = resolvedSecProvider;
        secModel.innerHTML = getModelOptions(resolvedSecProvider, secondary.model);
        secModel.value = secondary.model || '';
        secReasoning.value = secondary.reasoningEffort || '';

        const resolvedArbProvider = resolveProvider(arbitration.provider);
        arbProvider.value = resolvedArbProvider;
        arbModel.innerHTML = getModelOptions(resolvedArbProvider, arbitration.model);
        arbModel.value = arbitration.model || '';
        arbReasoning.value = arbitration.reasoningEffort || '';

        // 双评合并策略（工单②）：旧配置缺字段 = round
        const mergeModeSel = document.getElementById('wf-edit-merge-mode');
        const mm = wf.dualEval?.mergeMode;
        mergeModeSel.value = ['round', 'floor', 'ceil', 'min', 'max'].includes(mm) ? mm : 'round';
    }

    // 供应商变化时更新模型列表
    mainProvider.onchange = () => { mainModel.innerHTML = getModelOptions(mainProvider.value); };
    secProvider.onchange = () => { secModel.innerHTML = getModelOptions(secProvider.value); };
    arbProvider.onchange = () => { arbModel.innerHTML = getModelOptions(arbProvider.value); };

    // 双评开关
    document.getElementById('wf-edit-dual').onchange = (e) => {
        document.getElementById('wf-dual-config').style.display = e.target.checked ? 'block' : 'none';
    };

    // 关闭
    const close = () => modal.remove();
    modal.querySelector('#wf-edit-cancel').onclick = close;

    // 删除
    const deleteBtn = modal.querySelector('#wf-edit-delete');
    if (deleteBtn) {
        deleteBtn.onclick = async () => {
            if (await showConfirmModal(`确定要删除工作流【${escapeSettingsHtml(wf.name)}】吗？`)) {
                if (WorkflowManager.deleteWorkflow(wf.name) === false) return;
                renderWorkflowDropdown();
                close();
                showToast(`工作流「${wf.name}」已删除`);
            }
        };
    }

    // 保存
    modal.querySelector('#wf-edit-save').onclick = async () => {
        const dualEnabled = document.getElementById('wf-edit-dual').checked;
        const selections = [[mainProvider, mainModel], ...(dualEnabled ? [[secProvider, secModel], [arbProvider, arbModel]] : [])];
        if (selections.some(([p, m]) => !m.value || !ProviderManager.getCallConfig(p.value, m.value))) {
            showToast('请为每个模型选择有效的供应商和模型');
            return;
        }
        const thinkingSelections = [[mainModel, mainReasoning], ...(dualEnabled ? [[secModel, secReasoning], [arbModel, arbReasoning]] : [])];
        if (thinkingSelections.some(([model, reasoning]) => reasoning.value.trim() === 'disabled' && !/^ling(?:-|$)/i.test(model.value))) {
            showToast('关闭长思考选项目前仅支持 Ling 模型，请调整思考参数');
            return;
        }
        const threshold = Number(document.getElementById('wf-edit-threshold').value);
        if (dualEnabled && (!document.getElementById('wf-edit-threshold').value.trim() || !Number.isFinite(threshold) || threshold < 0)) {
            showToast('请填写有效的分差阈值');
            return;
        }
        const maxOutputTokens = Number(maxOutputInput.value);
        if (outputLimitToggle.checked && (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1)) {
            showToast('请填写有效的回答长度上限');
            return;
        }
        const config = {
            description: document.getElementById('wf-edit-desc').value,
            outputLimitEnabled: outputLimitToggle.checked,
            maxOutputTokens: outputLimitToggle.checked ? maxOutputTokens : (wf.maxOutputTokens || 2048),
            model: {
                provider: mainProvider.value,
                model: mainModel.value, explicit: true,
                reasoningEffort: mainReasoning.value.trim()
            },
            dualEval: dualEnabled ? {
                enabled: true,
                secondary: { provider: secProvider.value, model: secModel.value, explicit: true, reasoningEffort: secReasoning.value.trim() },
                arbitration: { provider: arbProvider.value, model: arbModel.value, explicit: true, reasoningEffort: arbReasoning.value.trim() },
                threshold,
                mergeMode: (function () { var v = document.getElementById('wf-edit-merge-mode').value; return ['round', 'floor', 'ceil', 'min', 'max'].includes(v) ? v : 'round'; })()
            } : null
        };

        try {
            let saved;
            if (wf.isBuiltin) {
                // 修改默认工作流需要确认
                if (!await showConfirmModal(`确定要修改默认工作流【${escapeSettingsHtml(workflowDisplayName(wf))}】吗？`)) return;
                saved = WorkflowManager.updateWorkflow(wf.name, config);
            } else {
                const newName = document.getElementById('wf-edit-name').value.trim();
                if (newName && newName !== wf.name) {
                    if (['__proto__', 'constructor', 'prototype'].includes(newName) || Object.prototype.hasOwnProperty.call(WorkflowManager.data.workflows, newName)) {
                        showToast('该工作流名称已存在，请换一个名称');
                        return;
                    }
                    // 重命名
                    delete WorkflowManager.data.workflows[wf.name];
                    WorkflowManager.data.workflows[newName] = { ...wf, ...config, name: undefined };
                    wf.name = newName;
                    if (WorkflowManager.data.activeWorkflow === wf.id) {
                        WorkflowManager.data.activeWorkflow = WorkflowManager.data.workflows[newName].id;
                    }
                    saved = WorkflowManager.save();
                } else {
                    saved = WorkflowManager.updateWorkflow(wf.name, config);
                }
            }
            if (saved === false) return;
        } catch (error) {
            console.error('[工作流] 保存失败:', error);
            showToast('工作流暂时无法保存，请稍后重试');
            return;
        }

        renderWorkflowDropdown();
        close();
        showToast(notifyGradingSettingsSaved() ? '工作流已保存，后续评分将使用新设置' : '工作流已保存');
    };
}

function saveAISettings(event) {
    const checkedMode = document.querySelector('input[name="grading-mode"]:checked');
    const gradingMode = checkedMode ? checkedMode.value : 'normal';

    const providerName = document.getElementById('ai-provider').value;
    const scoringUnits = getScoringUnitsFromForm();

    const requiredValidation = validateRequiredFields({ showErrors: true });
    const autoResume = document.getElementById('auto-resume-enabled')?.checked !== false;
    const resumeSeconds = document.getElementById('auto-resume-seconds');
    const resumeLimit = document.getElementById('auto-resume-limit');
    if (autoResume) {
        for (const field of [resumeSeconds, resumeLimit]) {
            if (field && (!field.value || !field.validity.valid)) {
                switchSettingsPage('automation');
                revealSettingsField(field);
                safeAlert(`请输入 ${field.min} 到 ${field.max} 之间的整数`);
                return;
            }
        }
    }
    if (!requiredValidation.valid) {
        switchSettingsPage('grading');
        setSettingsExpanded(document.getElementById('answer-preview')?.closest('.form-section'), true);
        setSettingsExpanded(document.getElementById('scoring-units-list')?.closest('.form-section'), true);
        const labels = requiredValidation.missing.join('、');
        safeAlert(`⚠️ 请先完成必填项：${labels}`);
        return;
    }

    const questionEvidenceEnabled = document.getElementById('scoped-question-evidence')?.checked === true;
    const oldQuestionEvidence = PresetManager.getCurrentConfig()?.questionEvidence;
    const questionEvidence = { enabled: questionEvidenceEnabled, questions: oldQuestionEvidence?.questions || [] };
    const questionPointsText = document.getElementById('scoped-question-points')?.value || '';
    if (questionEvidenceEnabled && scoringUnits.length <= 1) {
        questionEvidence.questions = questionPointsText.split(/\r?\n/).filter(line => line.trim()).map(line => {
            const parts = line.split(/[=＝]/);
            const value = parts[1]?.trim().normalize('NFKC');
            return { label: parts[0].trim(), maxScore: parts.length === 2 && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN };
        });
    }
    if (questionEvidenceEnabled) {
        try {
            getScopedQuestionPlan({ questionEvidence, scoring: {
                units: scoringUnits, maxScore: Number(document.getElementById('scoring-max-score')?.value)
            } });
        } catch (error) {
            switchSettingsPage('automation');
            revealSettingsField(document.getElementById('scoped-question-points'));
            safeAlert(error.message);
            return;
        }
    }

    // 保存供应商配置（仅保存当前编辑的供应商，不设置"活跃"供应商）
    const provider = ProviderManager.getProvider(providerName);
    if (provider) {
        if (providerName !== '5plus1官方') provider.endpoint = document.getElementById('api-endpoint').value;
        provider.apiKey = document.getElementById('api-key').value;
        if (ProviderManager.save() === false) return;
    }

    // 保存工作流选择
    const workflowId = document.getElementById('workflow-select')?.value;
    if (workflowId) {
        if (WorkflowManager.setActive(workflowId) === false) return;
    }

    // 满分非步长整数倍时提醒（不拦截保存：满分将作为特例允许给到，#273）
    try {
        const oddUnits = scoringUnits.filter(u => u.maxScore > 0 && u.roundStep > 0
            && Math.abs(u.maxScore / u.roundStep - Math.round(u.maxScore / u.roundStep)) > 1e-9);
        if (oddUnits.length > 0) {
            showToast('提示：' + oddUnits.map(u => u.label).join('、') + ' 的满分不是步长的整数倍，满分将作为特例允许');
        }
    } catch (e) { /* 提示失败不影响保存 */ }

    // 保存取整配置
    const roundStep = scoringUnits.length > 0
        ? Math.min(...scoringUnits.map(u => u.roundStep || 1))
        : (parseFloat(document.getElementById('scoring-round-step')?.value) || 1);
    const roundMethod = document.getElementById('scoring-round-method')?.value || 'round';

    // 保存勤勉加分配置
    const diligenceEnabled = document.getElementById('diligence-enabled')?.checked || false;
    const diligenceMaxBonus = parseInt(document.getElementById('diligence-max-bonus')?.value) || 3;
    const diligenceDecayPower = parseInt(document.getElementById('diligence-decay-power')?.value) || 2;
    const diligenceCriteria = document.getElementById('diligence-criteria')?.value?.trim() || '';

    // 保存批阅份数配置
    const batchEnabled = document.getElementById('batch-enabled-checkbox')?.checked || false;
    const batchTargetCount = parseInt(document.getElementById('batch-target-count')?.value) || 0;

    // 保存答卷校验开关
    const paperGuardEnabled = document.getElementById('paper-guard-enabled')?.checked !== false;
    const questionGuardEnabled = document.getElementById('question-guard-enabled')?.checked === true;

    // 保存输出模式
    const outputMode = document.querySelector('input[name="output-mode"]:checked')?.value || 'detailed';

    // 保存自动重试配置
    const retryLimit = Number.parseInt(document.getElementById('retry-max-retries')?.value, 10);
    const retryMaxRetries = Number.isInteger(retryLimit) ? Math.min(Math.max(retryLimit, 0), 5) : 3;
    const retryOnTimeout = document.getElementById('retry-on-timeout')?.checked !== false;
    const unattendedAnswerFailure = getUnattendedAnswerFailure({
        retryPolicy: { unattendedAnswerFailure: document.getElementById('unattended-answer-recovery')?.value }
    });
    const unattendedRetries = getUnattendedRetryLimit({
        retryPolicy: { unattendedRetries: document.getElementById('unattended-retries')?.valueAsNumber }
    });
    const reviewLimitText = document.getElementById('unattended-review-limit')?.value?.trim();
    const reviewLimitValue = reviewLimitText ? Number(reviewLimitText) : NaN;
    const reviewLimit = Number.isInteger(reviewLimitValue) && reviewLimitValue >= 1 && reviewLimitValue <= 50 ? reviewLimitValue : 5;

    // 保存空白答题卡检测配置
    const blankDetectionEnabled = document.getElementById('blank-detection-enabled')?.checked || false;
    const blankThresholdPct = parseFloat(document.getElementById('blank-threshold')?.value) || 1;
    const blankThreshold = blankThresholdPct / 100;  // 转为小数

    // 保存批改节奏配置（实验性）
    const clampDelayPair = (minId, maxId, defMin, defMax) => {
        let min = parseInt(document.getElementById(minId)?.value, 10);
        let max = parseInt(document.getElementById(maxId)?.value, 10);
        if (isNaN(min)) min = defMin;
        if (isNaN(max)) max = defMax;
        min = Math.min(Math.max(min, 0), 300);
        max = Math.min(Math.max(max, 0), 300);
        if (min > max) { const t = min; min = max; max = t; }
        return { min, max };
    };
    const humanPacingEnabled = document.getElementById('human-pacing-enabled')?.checked === true;
    const humanPacingNormalDelay = clampDelayPair('human-pacing-normal-min', 'human-pacing-normal-max', 5, 15);
    const humanPacingUnattendedDelay = clampDelayPair('human-pacing-unattended-min', 'human-pacing-unattended-max', 0, 8);
    const humanPacingRestEnabled = document.getElementById('human-pacing-rest-enabled')?.checked === true;
    const humanPacingRestEvery = Math.min(Math.max(parseInt(document.getElementById('human-pacing-rest-every')?.value, 10) || 20, 1), 500);
    const humanPacingRestRange = clampDelayPair('human-pacing-rest-min', 'human-pacing-rest-max', 30, 180);
    const humanPacingRecordDuration = document.getElementById('human-pacing-record-duration')?.checked !== false;

    // 从 Markdown 数据读取（兼容旧格式）
    var mdData = window.__aiMarkdownData || {};
    var questionData = mdData.question || { text: '', images: [], format: 'plain' };
    var answerData = mdData.answer || { text: '', images: [], format: 'plain' };
    var rubricData = mdData.rubric || { text: '', images: [], format: 'plain' };

    const config = {
        question: questionData,
        answer: answerData,
        rubric: rubricData,
        workflowId: workflowId || 'fast',
        gradingMode,
        scoring: {
            roundStep, roundMethod,
            maxScore: scoringUnits.length > 0
                ? scoringUnits.reduce((sum, u) => sum + (u.maxScore || 0), 0)
                : (parseFloat(document.getElementById('scoring-max-score')?.value) || 0),
            units: scoringUnits.length > 0 ? scoringUnits : [],
            diligence: {
                enabled: diligenceEnabled,
                maxBonus: diligenceMaxBonus,
                decayPower: diligenceDecayPower,
                criteria: diligenceCriteria
            }
        },
        paperGuard: { enabled: paperGuardEnabled },
        questionGuard: { enabled: questionGuardEnabled },
        answerReview: { enabled: document.getElementById('answer-review-enabled')?.checked === true, maxPending: reviewLimit },
        outputMode: outputMode,
        answerChecks: readAnswerCheckSettings(document),
        answerStatusCheck: Object.values(readAnswerCheckSettings(document)).some(Boolean),
        referenceImageEvidenceCheck: document.getElementById('reference-image-evidence-check')?.checked === true,
        questionEvidence,
        retryPolicy: {
            autoResume,
            resumeSeconds: resumeSeconds?.valueAsNumber || 5,
            resumeLimit: resumeLimit?.valueAsNumber || 5,
            maxRetries: retryMaxRetries,
            retryOnTimeout: retryOnTimeout,
            unattendedAnswerFailure,
            unattendedRetries
        },
        blankDetection: {
            enabled: blankDetectionEnabled,
            threshold: blankThreshold
        },
        humanPacing: {
            enabled: humanPacingEnabled,
            normalDelay: humanPacingNormalDelay,
            unattendedDelay: humanPacingUnattendedDelay,
            rest: {
                enabled: humanPacingRestEnabled,
                everyCount: humanPacingRestEvery,
                restMin: humanPacingRestRange.min,
                restMax: humanPacingRestRange.max
            },
            recordDuration: humanPacingRecordDuration
        },
        batchConfig: {
            enabled: batchEnabled,
            targetCount: batchTargetCount
        }
    };

    const activeName = PresetManager.data.active;

    // 保存前读取旧配置，用于合并和判断变化
    const oldConfig = PresetManager.data.list[activeName] || {};
    const oldBatchEnabled = oldConfig?.batchConfig?.enabled || false;
    const oldBatchTargetCount = oldConfig?.batchConfig?.targetCount || 0;

    // 合并而非覆盖：保留旧配置中不在 UI 中的字段（如 apiKey、subQuestions 等）
    PresetManager.data.list[activeName] = {
        ...oldConfig,
        ...config,
        scoring: { ...oldConfig?.scoring, ...config.scoring },
        batchConfig: { ...oldConfig?.batchConfig, ...config.batchConfig },
        retryPolicy: { ...oldConfig?.retryPolicy, ...config.retryPolicy },
        paperGuard: { ...oldConfig?.paperGuard, ...config.paperGuard },
        questionGuard: { enabled: config.questionGuard.enabled },
        humanPacing: {
            ...oldConfig?.humanPacing,
            ...config.humanPacing,
            normalDelay: { ...oldConfig?.humanPacing?.normalDelay, ...config.humanPacing.normalDelay },
            unattendedDelay: { ...oldConfig?.humanPacing?.unattendedDelay, ...config.humanPacing.unattendedDelay },
            rest: { ...oldConfig?.humanPacing?.rest, ...config.humanPacing.rest }
        },
        outputMode: config.outputMode
    };

    const currentUrlId = PresetManager.getTaskIdentifier();
    const bindChecked = document.getElementById('bind-url-checkbox').checked;
    if (bindChecked) {
        PresetManager.data.bindings[currentUrlId] = activeName;
    } else {
        if (PresetManager.data.bindings[currentUrlId] === activeName) {
            delete PresetManager.data.bindings[currentUrlId];
        }
    }

    // 保存结果真实化（#297）：只读降级/保存失败不得报"已保存"
    const savedOk = PresetManager.save();
    if (!savedOk) {
        safeAlert(`⚠️ 「${activeName}」尚未保存。\n请先导出本次修改，再核对其他页面的配置或稍后重试。`);
        return;
    }
    if (typeof DiagnosticLog !== 'undefined') {
        const previous = WorkflowManager.getWorkflow(oldConfig.workflowId)?.model;
        const selected = WorkflowManager.getWorkflow(config.workflowId)?.model;
        DiagnosticLog.record('core/ui-settings.js', '保存批改方案', {
            userEvent: event ? { type: event.type, trusted: event.isTrusted, detail: event.detail } : undefined,
            preset: activeName, taskId: currentUrlId,
            previousWorkflowId: oldConfig.workflowId, workflowId: config.workflowId,
            workflowChanged: oldConfig.workflowId !== config.workflowId,
            previousModel: diagnosticModelId(previous?.model ?? oldConfig.model,
                ProviderManager.getProvider(previous?.provider ?? oldConfig.provider)?.apiKey),
            selectedModel: diagnosticModelId(selected?.model,
                ProviderManager.getProvider(selected?.provider)?.apiKey),
        });
    }
    const zhixueAdapter = getZhixueQuotaSettingsAdapter();
    const zhixueQuotaSection = document.getElementById('zhixue-quota-setting');
    const zhixueQuotaInput = document.getElementById('zhixue-continue-quota');
    const quotaSaved = !zhixueAdapter || zhixueQuotaSection?.hidden !== false || !zhixueQuotaInput
        || zhixueQuotaInput.checked === zhixueAdapter.isQuotaContinuationEnabled()
        || zhixueAdapter.saveQuotaContinuation(zhixueQuotaInput.checked);
    if (quotaSaved) clearUnsavedChanges();
    const running = notifyGradingSettingsSaved();
    const modeLabel = { normal: '普通模式', trial: '试改模式', unattended: '无人模式' }[gradingMode];
    if (quotaSaved && running) showToast('设置已保存，后续评分将使用新设置');
    else safeAlert(quotaSaved ? `「${activeName}」已保存 — ${modeLabel}` : '评分方案已保存，智学网续批设置未保存，请重试。');

    // 仅当批阅份数配置发生变化时才重置计数
    const batchConfigChanged = (batchEnabled !== oldBatchEnabled) || (batchTargetCount !== oldBatchTargetCount);
    if (batchConfigChanged) {
        if (typeof resetBatchProgress === 'function') {
            resetBatchProgress();
        }
        if (batchEnabled && batchTargetCount > 0) {
            showToast(`📊 批阅份数已更新，计数已重置`);
        } else if (!batchEnabled && oldBatchEnabled) {
            showToast(`📊 已关闭按份数批改`);
        }
    }

    // 重新初始化批阅进度
    if (typeof initBatchProgress === 'function') {
        initBatchProgress();
    }
    if (typeof renderBatchProgress === 'function') {
        renderBatchProgress();
    }

    // 保存后自动关闭侧边栏
    if (quotaSaved) closeSettingsPanel();
}

// ========== 新手引导 ==========
let _onboardingDialogOpen = false; // 防止重复弹出
let _onboardingOverlayEl = null;   // 引导弹窗根元素（SPA 导航离开批改页时需主动关闭）
let _onboardingApiCheck = null;
let _onboardingReconnect = null;

// 关闭新手引导弹窗（供「离开批改页」生命周期清理调用）
function hideOnboardingDialog() {
    _onboardingReconnect?.abort();
    _onboardingReconnect = null;
    _onboardingApiCheck?.abort();
    _onboardingApiCheck = null;
    if (_onboardingOverlayEl) {
        _onboardingOverlayEl.remove();
        _onboardingOverlayEl = null;
    }
    if (_onboardingDialogOpen) {
        _onboardingDialogOpen = false;
        if (typeof setOnboardingUpdateNoticePaused === 'function') setOnboardingUpdateNoticePaused(false);
    }
}

function showOnboardingDialog(forceShow, mode) {
    if (_onboardingDialogOpen) return; // 已打开，跳过
    _onboardingDialogOpen = true;

    mode = mode || 'first-launch';
    if (!forceShow && ProviderManager.hasApiKey('5plus1官方') && mode !== 'new-question') {
        _onboardingDialogOpen = false;
        return;
    }

    ensureModalStyles();

    const overlay = document.createElement('div');
    overlay.id = 'ai-onboarding';
    overlay.className = 'ai-modal-overlay';
    overlay.style.setProperty('z-index', '2147483647', 'important');
    _onboardingOverlayEl = overlay;
    if (typeof setOnboardingUpdateNoticePaused === 'function') setOnboardingUpdateNoticePaused(true);

    let currentStep = 1;
    let presetName = '';
    let gradingMode = 'trial';
    let selectedWorkflow = 'fast';
    let connectedBackup = '';
    let manualKeyEntry = false;
    let manualKeyDraft;
    let accountCheck;
    let celebrate = false;
    let needsGradingDetails = true;
    let detectedUnits = [];  // 检测到的小题列表

    function getStepInfo() {
        const isFirst = mode === 'first-launch';
        const hasApiStep = isFirst;
        // Steps: API → Name+Mode → Workflow → Context → Done
        const apiStep = hasApiStep && currentStep === 1;
        const nameModeStep = (hasApiStep && currentStep === 2) || (!hasApiStep && currentStep === 1);
        const workflowStep = (hasApiStep && currentStep === 3) || (!hasApiStep && currentStep === 2);
        const ctxStep = (hasApiStep && currentStep === 4) || (!hasApiStep && currentStep === 3);
        const doneStep = (hasApiStep && currentStep === 5) || (!hasApiStep && currentStep === 4);
        return { isFirst, hasApiStep, apiStep, nameModeStep, workflowStep, ctxStep, doneStep };
    }

    const sameAccountCredential = (a, b) => a && b && a.accountId === b.accountId && a.apiKey === b.apiKey;

    function render() {
        const s = getStepInfo();
        const account = s.apiStep && markerManagedAccount();
        if (s.apiStep && !sameAccountCredential(accountCheck, account)) accountCheck = null;
        const title = s.apiStep ? account ? '五加一账号已连接' : manualKeyEntry ? '输入 API 密钥' : '连接批改服务'
            : s.nameModeStep ? '配置方案' : s.workflowStep ? '选择评分方式' : s.ctxStep ? '填写批改资料' : '方案已保存';

        overlay.innerHTML = `
            <div class="ai-modal-card ${s.apiStep ? 'ai-onboarding-account' : s.workflowStep ? 'ai-onboarding-workflow' : ''}" role="dialog" aria-modal="true" aria-labelledby="ob-title"
                ${s.apiStep && !account && !manualKeyEntry ? 'data-marker-account-controls="onboarding"' : ''}
                style="max-height:85vh;display:flex;flex-direction:column;">
                <div class="ai-modal-header" style="display:flex;align-items:center;gap:10px;padding:20px 24px 12px;border-bottom:1px solid rgba(0,0,0,0.06);flex-shrink:0;">
                    ${s.apiStep || s.workflowStep ? '' : '<span aria-hidden="true" style="font-size:20px;">🎓</span>'}
                    <span id="ob-title">${title}</span>
                </div>
                <div class="ai-modal-body" style="overflow-y:auto;flex:1;min-height:0;padding:20px 24px;">
                    ${s.apiStep ? renderApiStep(account) : s.nameModeStep ? renderNameModeStep() : s.workflowStep ? renderWorkflowStep() : s.ctxStep ? renderCtxStep() : renderDoneStep()}
                </div>
                <div class="ai-modal-footer" style="padding:12px 24px 20px;border-top:1px solid rgba(0,0,0,0.06);flex-shrink:0;">
                    ${s.apiStep ? renderApiActions(account) : s.nameModeStep ? `
                        ${s.hasApiStep ? '<button class="ai-modal-btn-cancel" id="ob-back">上一步</button>' : '<button class="ai-modal-btn-cancel" id="ob-skip-question" style="min-height:44px;">跳过</button>'}
                        <button class="ai-modal-btn-confirm" id="ob-next" style="min-height:44px;">继续</button>
                    ` : s.workflowStep ? `
                        <button class="ai-modal-btn-cancel" id="ob-back">上一步</button>
                        <button class="ai-modal-btn-confirm" id="ob-next">继续</button>
                    ` : s.ctxStep ? `
                        <button class="ai-modal-btn-cancel" id="ob-skip-ctx">稍后填写</button>
                        <button class="ai-modal-btn-confirm" id="ob-next">保存并继续</button>
                    ` : `
                        <button class="ai-modal-btn-confirm" id="ob-start" style="flex:1;">${needsGradingDetails ? '补充批改资料' : '查看方案'}</button>
                    `}
                </div>
            </div>
        `;
        bindEvents(account);
        if (account && !accountCheck && !_onboardingReconnect) queueMicrotask(() => {
            if (!accountCheck) testOnboardingAccountRoute();
        });
    }

    function renderApiStep(account) {
        if (account) {
            const result = accountCheck?.result;
            const confirmed = Boolean(result?.success);
            const pieces = celebrate && confirmed
                ? Array.from({length: 8}, (_, index) => `<i style="--angle:${index * 45}deg;--piece:${index % 2 ? '#FCA948' : '#348B6B'}"></i>`).join('') : '';
            celebrate = false;
            const message = _onboardingReconnect ? '正在打开五加一账号授权页…'
                : accountCheck?.reconnectError || (confirmed ? `${resolveOfficialApiLine(result.line).name}已通过测试。`
                : result?.reason === 'balance' ? '5plus1API 批改账户余额不足。'
                    : result?.reason === 'service' ? '批改请求未通过。请核对账户余额或模型权限。'
                    : result?.reason === 'invalid' ? '当前账号连接无法使用，请重新连接账号。'
                        : result ? OFFICIAL_ROUTE_DELAY_MESSAGES[result.reason] || '暂时无法连接批改线路，请检查网络后重试。'
                            : '正在测试批改线路…');
            return `<div class="ai-onboarding-result" role="status">
                ${confirmed ? `<div class="ai-onboarding-check" aria-hidden="true">✓${pieces}</div>` : ''}
                ${confirmed ? '<strong>批改服务已就绪</strong>' : ''}
                <p id="ob-status">${escapeSettingsHtml(message)}</p>
                ${result?.reason === 'balance' ? `<a class="ai-onboarding-later" href="${markerAccountPortalUrl()}" target="_blank" rel="noopener noreferrer">查看余额与充值</a>` : ''}
                ${confirmed ? '<p>接下来，为当前题目配置批改方案。</p>' : ''}
            </div>`;
        }
        if (manualKeyEntry) return `
            <div class="ai-onboarding-manual" id="ob-api-manual">
                <label for="ob-apikey">API 密钥</label>
                <input class="ai-modal-input" type="password" id="ob-apikey" autocomplete="off"
                    placeholder="输入 5plus1API 密钥">
                <a class="fp-embedded-text-link" id="ob-get-apikey" href="${markerAccountPortalUrl('/keys')}" target="_blank" rel="noopener noreferrer">获取 API 密钥</a>
            </div>
            <p id="ob-status" data-marker-status role="status"></p>
        `;
        return `
            <p class="ai-onboarding-intro">登录后即可开通批改服务。</p>
            <div class="ai-onboarding-choices fp-embedded-action-choices">
                <button type="button" class="ai-modal-btn-confirm" data-marker-login>登录五加一账号</button>
                <a class="fp-embedded-text-link" id="ob-api-choice" href="#ob-api-manual">或使用已有 API 密钥</a>
            </div>
            <p id="ob-status" data-marker-status role="status"></p>
        `;
    }

    function renderApiActions(account) {
        const later = '<a class="ai-onboarding-later" href="#" id="ob-skip">稍后设置</a>';
        if (account) {
            const result = accountCheck?.result;
            if (_onboardingReconnect) {
                return later + '<button type="button" class="ai-modal-btn-cancel" data-marker-cancel>取消授权</button>';
            }
            const label = result?.success ? '配置批改方案'
                : result?.reason === 'invalid' ? '重新连接账号' : result ? '重试线路测试' : '正在测试…';
            return later + `<button type="button" class="ai-modal-btn-confirm" id="ob-next" ${result ? '' : 'disabled'}>${label}</button>`;
        }
        if (manualKeyEntry) return `
            <button type="button" class="ai-modal-btn-cancel" id="ob-api-back">返回</button>
            <button type="button" class="ai-modal-btn-confirm" id="ob-next">验证并继续</button>
        `;
        return later + '<button type="button" class="ai-modal-btn-cancel" data-marker-cancel style="display:none">取消授权</button>';
    }

    async function reconnectOnboardingAccount(account) {
        if (!overlay.isConnected || _onboardingReconnect || _onboardingApiCheck) return;
        if (!sameAccountCredential(account, markerManagedAccount())) {
            render();
            return;
        }
        const controller = new AbortController();
        _onboardingReconnect = controller;
        render();
        let error;
        try {
            await connectMarkerAccount({
                expectedAccountId: account.accountId,
                signal: controller.signal,
                onWaiting: () => {
                    if (controller === _onboardingReconnect && overlay.isConnected) {
                        overlay.querySelector('#ob-status').textContent = markerConnectionMessage('pending');
                    }
                },
            });
        } catch (failure) { error = failure; }
        if (controller !== _onboardingReconnect || !overlay.isConnected) return;
        _onboardingReconnect = null;
        if (error) {
            if (sameAccountCredential(accountCheck, markerManagedAccount())) {
                accountCheck.reconnectError = markerConnectionMessage(error.code || error.message);
            }
            render();
            return;
        }
        accountCheck = null;
        if (markerManagedAccount()) await testOnboardingAccountRoute();
        else render();
    }

    async function testOnboardingAccountRoute() {
        const account = markerManagedAccount();
        if (!overlay.isConnected || !getStepInfo().apiStep || !account || _onboardingApiCheck || _onboardingReconnect) return;
        const controller = new AbortController();
        _onboardingApiCheck = controller;
        accountCheck = { accountId: account.accountId, apiKey: account.apiKey };
        render();
        const showProgress = message => {
            if (controller === _onboardingApiCheck && overlay.isConnected) {
                overlay.querySelector('#ob-status').textContent = message;
            }
        };
        let result;
        try {
            result = await verifyOfficialApiKey(account.apiKey, {
                line: getOfficialApiLine(ProviderManager.getProvider('5plus1官方')),
                signal: controller.signal,
                onRetry: () => showProgress('正在重试当前线路…'),
                onFallback: () => showProgress('正在测试另一条线路…'),
            });
        } catch (_) { result = { success: false, reason: 'network' }; }
        if (controller !== _onboardingApiCheck || !overlay.isConnected) return;
        _onboardingApiCheck = null;
        if (!sameAccountCredential(account, markerManagedAccount())) {
            accountCheck = null;
            render();
            return;
        }
        accountCheck.result = result;
        rememberVerifiedOfficialRoute(result);
        celebrate = result.success;
        render();
    }

    function renderNameModeStep() {
        return `
            ${connectedBackup ? `<p role="status" style="font-size:13px;margin:0 0 14px;">已连接${escapeSettingsHtml(connectedBackup)}，可在供应商与模型设置中切换。</p>` : ''}
            <div class="form-group">
                <label for="ob-preset-name">配置方案名称</label>
                <input type="text" id="ob-preset-name" placeholder="例如: 语文作文、数学大题" value="${escapeSettingsHtml(presetName)}" style="width:100%;">
            </div>
            <div style="margin-top:16px;">
                <label style="display:block;margin-bottom:8px;color:#666;font-size:12px;font-weight:500;">批改模式</label>
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">
                    <label style="display:flex;flex-direction:column;align-items:center;gap:6px;padding:14px 8px;border:2px solid ${gradingMode==='normal'?'#0052FF':'rgba(0,0,0,0.08)'};border-radius:12px;cursor:pointer;transition:all 0.2s;background:${gradingMode==='normal'?'rgba(0,82,255,0.04)':'white'};text-align:center;">
                        <input type="radio" name="ob-grading-mode" value="normal" ${gradingMode==='normal'?'checked':''}>
                        <div style="font-size:20px;">📝</div>
                        <div style="font-size:13px;font-weight:600;color:#1d1d1f;">普通</div>
                        <div style="font-size:11px;color:#86868b;line-height:1.4;">等待确认<br>后提交</div>
                    </label>
                    <label style="display:flex;flex-direction:column;align-items:center;gap:6px;padding:14px 8px;border:2px solid ${gradingMode==='trial'?'#7c3aed':'rgba(0,0,0,0.08)'};border-radius:12px;cursor:pointer;transition:all 0.2s;background:${gradingMode==='trial'?'rgba(124,58,237,0.04)':'white'};text-align:center;position:relative;">
                        <input type="radio" name="ob-grading-mode" value="trial" ${gradingMode==='trial'?'checked':''}>
                        <span style="position:absolute;top:-8px;right:-8px;font-size:9px;background:#7c3aed;color:white;padding:2px 6px;border-radius:4px;font-weight:600;">推荐</span>
                        <div style="font-size:20px;">🔍</div>
                        <div style="font-size:13px;font-weight:600;color:#1d1d1f;">试改</div>
                        <div style="font-size:11px;color:#86868b;line-height:1.4;">支持纠错<br>和优化</div>
                    </label>
                    <label style="display:flex;flex-direction:column;align-items:center;gap:6px;padding:14px 8px;border:2px solid ${gradingMode==='unattended'?'#D93025':'rgba(0,0,0,0.08)'};border-radius:12px;cursor:pointer;transition:all 0.2s;background:${gradingMode==='unattended'?'rgba(217,48,37,0.04)':'white'};text-align:center;">
                        <input type="radio" name="ob-grading-mode" value="unattended" ${gradingMode==='unattended'?'checked':''}>
                        <div style="font-size:20px;">⚡</div>
                        <div style="font-size:13px;font-weight:600;color:#1d1d1f;">无人</div>
                        <div style="font-size:11px;color:#86868b;line-height:1.4;">全自动<br>自动重试</div>
                    </label>
                </div>
            </div>
            ${mode === 'new-question' ? `<label style="display:flex;align-items:center;gap:8px;min-height:44px;margin-top:12px;cursor:pointer;">
                <input type="checkbox" id="ob-disable-question-guidance" ${GM_getValue(QUESTION_ONBOARDING_DISABLED, false) ? 'checked' : ''}>
                不再自动弹出配置引导
            </label>` : ''}
            <div id="ob-status" role="status" style="font-size:12px;padding:8px 12px;border-radius:6px;margin-top:8px;display:none;"></div>
        `;
    }

    function renderWorkflowStep() {
        return `
            <div class="ob-workflow-options" role="radiogroup" aria-labelledby="ob-title">
                <label class="ob-workflow-option">
                    <input type="radio" name="ob-workflow" value="fast" ${selectedWorkflow === 'fast' ? 'checked' : ''}
                        aria-labelledby="ob-single-title" aria-describedby="ob-single-info">
                    <span class="ob-workflow-content">
                        <strong id="ob-single-title">${quickWorkflowLabels.single}模式 <span class="ob-workflow-recommendation">推荐</span></strong>
                        <span id="ob-single-info">单个 AI 评分，速度快、费用低，适合大多数日常题型。</span>
                    </span>
                </label>
                <label class="ob-workflow-option">
                    <input type="radio" name="ob-workflow" value="dual" ${selectedWorkflow === 'dual' ? 'checked' : ''}
                        aria-labelledby="ob-dual-title" aria-describedby="ob-dual-info">
                    <span class="ob-workflow-content">
                        <strong id="ob-dual-title">${quickWorkflowLabels.dual}模式</strong>
                        <span id="ob-dual-info">两个 AI 独立评分，分差较大时自动仲裁复核，适合分值高或较复杂的题目。</span>
                    </span>
                </label>
            </div>
        `;
    }

    function renderCtxStep() {
        // 尝试检测页面小题
        detectedUnits = [];
        try {
            var adapter = window.__AI_MARKER_ADAPTER__;
            if (adapter && typeof adapter.getScoreInputs === 'function') {
                var inputs = adapter.getScoreInputs();
                if (inputs.length > 0) {
                    detectedUnits = inputs.map(function (inp, i) {
                        return { label: inp.label || ('第' + (i + 1) + '题'), maxScore: inp.maxScore || '',
                            roundStep: (adapter.scoreDetectionLabel || adapter.useDetectedScoreStep) ? inp.roundStep : undefined };
                    });
                }
            }
        } catch (e) { /* ignore */ }

        var unitsHtml = '<div class="form-group"><label for="ob-total-score">满分</label>' +
            '<input type="number" id="ob-total-score" min="0" step="any" inputmode="decimal"></div>';
        if (detectedUnits.length > 0) {
            unitsHtml = '<div class="form-group" style="margin-top:12px;">' +
                '<label style="font-weight:600;">检测到 ' + detectedUnits.length + ' 个小题</label>' +
                '<div id="ob-units-list" style="margin-top:6px;">' +
                detectedUnits.map(function (u, i) {
                    return '<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">' +
                        '<span style="flex:1;font-size:13px;color:#1a1a1a;">' + escapeSettingsHtml(u.label) + '</span>' +
                        '<input type="number" class="ob-unit-score" data-index="' + i + '" placeholder="满分" min="0" step="1" value="' + (u.maxScore || '') + '" style="width:80px;padding:4px 8px;border:1px solid rgba(0,0,0,0.1);border-radius:6px;font-size:13px;">' +
                        '<span style="font-size:12px;color:#888;">分</span>' +
                        '</div>';
                }).join('') +
                '</div>' +
                '<div style="font-size:11px;color:#888;margin-top:4px;">请填写每个小题的满分值</div>' +
                '</div>';
        }

        return '<p style="font-size:13px;color:#666;line-height:1.6;margin-bottom:16px;">' +
            '开始批改前，请填写参考答案、评分标准和满分。题目内容可按需补充。' +
            '</p>' +
            '<div class="form-group">' +
            '<label>题目内容</label>' +
            '<div class="md-preview-container ob-md-field" data-field="question"><div class="md-preview-content"></div><button class="md-edit-btn" data-field="question" data-label="题目内容">编辑</button></div>' +
            '</div>' +
            '<div class="form-group">' +
            '<label>参考答案</label>' +
            '<div class="md-preview-container ob-md-field" data-field="answer"><div class="md-preview-content"></div><button class="md-edit-btn" data-field="answer" data-label="参考答案">编辑</button></div>' +
            '</div>' +
            '<div class="form-group">' +
            '<label>评分标准</label>' +
            '<div class="md-preview-container ob-md-field" data-field="rubric"><div class="md-preview-content"></div><button class="md-edit-btn" data-field="rubric" data-label="评分标准">编辑</button></div>' +
            '</div>' +
            unitsHtml;
    }

    function renderDoneStep() {
        const wfName = workflowDisplayName(WorkflowManager.getWorkflow(selectedWorkflow));
        const modeName = { normal: '普通模式', trial: '试改模式', unattended: '无人模式' }[gradingMode] || '试改模式';
        return `
            <div style="text-align:center;padding:20px 0;">
                <div style="font-size:13px;color:#666;line-height:1.8;">
                    当前试题已使用「${escapeSettingsHtml(presetName)}」方案。<br>
                    <span style="color:#1d1d1f;font-weight:500;">${wfName}</span> · <span style="color:#1d1d1f;font-weight:500;">${modeName}</span>
                </div>
                ${needsGradingDetails ? '<p style="margin:16px 0 0;color:#666;font-size:13px;">请补齐批改资料，再开始批改。</p>' : ''}
            </div>
        `;
    }

    function bindEvents(account) {
        const s = getStepInfo();

        if (s.apiStep) {
            const next = overlay.querySelector('#ob-next');
            const skip = overlay.querySelector('#ob-skip');
            if (skip) skip.onclick = event => {
                event.preventDefault();
                if (!account) cancelMarkerConnection();
                hideOnboardingDialog();
            };
            if (account) {
                if (_onboardingReconnect) {
                    const cancel = overlay.querySelector('[data-marker-cancel]');
                    cancel.onclick = () => _onboardingReconnect?.abort();
                    cancel.focus();
                    return;
                }
                const result = accountCheck?.result;
                next.onclick = result?.success ? () => {
                    if (!sameAccountCredential(account, markerManagedAccount())) { render(); return; }
                    currentStep++;
                    render();
                } : result?.reason === 'invalid' ? event => {
                    if (event.isTrusted) return reconnectOnboardingAccount(account);
                } : testOnboardingAccountRoute;
                if (result) next.focus();
                return;
            }
            if (!manualKeyEntry) {
                const login = overlay.querySelector('[data-marker-login]');
                bindMarkerAccountControls(overlay, () => {
                    if (login.isConnected && markerManagedAccount()) render();
                });
                overlay.querySelector('#ob-api-choice').onclick = event => {
                    event.preventDefault();
                    if (login.disabled) cancelMarkerConnection();
                    manualKeyEntry = true;
                    render();
                };
                login.focus();
                return;
            }
            const input = overlay.querySelector('#ob-apikey');
            input.value = manualKeyDraft ?? (ProviderManager.getProvider('5plus1官方')?.apiKey || '');
            input.focus();
            const keyLink = overlay.querySelector('#ob-get-apikey');
            keyLink.onclick = () => { keyLink.href = markerAccountPortalUrl('/keys'); };
            overlay.querySelector('#ob-api-back').onclick = () => {
                manualKeyDraft = input.value;
                _onboardingApiCheck?.abort();
                _onboardingApiCheck = null;
                manualKeyEntry = false;
                render();
                overlay.querySelector('#ob-api-choice')?.focus();
            };
            next.onclick = async () => {
                if (_onboardingApiCheck) return;
                if (markerConnection) { showStatus('请稍候片刻，再验证密钥。', 'progress'); return; }
                const key = input.value.trim();
                if (!key) { showStatus('请输入 API 密钥', 'error'); return; }

                // 清除之前的错误提示
                const statusEl = overlay.querySelector('#ob-status');
                if (statusEl) statusEl.style.display = 'none';

                const btn = overlay.querySelector('#ob-next');
                btn.disabled = true;
                input.disabled = true;
                btn.innerHTML = '<span class="upd-spinner-light"></span> 验证中...';

                // 确保 spinner 样式存在（浅色版本用于深色背景）
                if (!document.getElementById('upd-spinner-light-style')) {
                    const s = document.createElement('style');
                    s.id = 'upd-spinner-light-style';
                    s.textContent = '.upd-spinner-light{display:inline-block;width:12px;height:12px;border:2px solid rgba(255,255,255,0.3);border-top-color:#ffffff;border-radius:50%;animation:upd-spin .6s linear infinite;vertical-align:middle;margin-right:4px}@keyframes upd-spin{to{transform:rotate(360deg)}}';
                    document.head.appendChild(s);
                }

                const controller = new AbortController();
                _onboardingApiCheck = controller;
                const result = await verifyOfficialApiKey(key, {
                    line: getOfficialApiLine(ProviderManager.getProvider('5plus1官方')),
                    signal: controller.signal,
                    onRetry: () => showStatus('正在重试当前线路…', 'progress'),
                    onFallback: () => showStatus('正在测试另一条线路…', 'progress'),
                });
                if (controller !== _onboardingApiCheck) return;
                _onboardingApiCheck = null;
                if (!overlay.isConnected) return;
                btn.disabled = false; btn.textContent = '验证并继续';
                input.disabled = false;
                if (result.success) {
                    if (!ProviderManager.saveOfficialConnection(result.selection, key)) {
                        showStatus('连接设置尚未保存，请核对其他页面的修改', 'error');
                        return;
                    }
                    rememberVerifiedOfficialRoute(result);
                    manualKeyDraft = undefined;
                    connectedBackup = result.line !== result.preferred ? resolveOfficialApiLine(result.line).name : '';
                    currentStep++; render();
                } else if (result.reason === 'invalid') {
                    showStatus('密钥无效，请检查是否正确', 'error');
                } else if (result.reason === 'balance') {
                    showStatus('批改账户余额不足，请充值后重试。', 'error');
                } else if (result.reason === 'service') {
                    showStatus('已连接服务，但验证未完成。请检查账户余额和模型权限后重试。', 'error');
                } else {
                    showStatus(OFFICIAL_ROUTE_DELAY_MESSAGES[result.reason]
                        || '暂时无法连接 5plus1API。请检查网络后重试，或稍后在设置中选择端点。', 'error');
                }
            };
        } else if (s.nameModeStep) {
            if (s.hasApiStep) overlay.querySelector('#ob-back').onclick = () => { currentStep--; render(); };
            else {
                overlay.querySelector('#ob-skip-question').onclick = hideOnboardingDialog;
                const preference = overlay.querySelector('#ob-disable-question-guidance');
                preference.onchange = () => {
                    if (!saveQuestionOnboardingPreference(preference.checked)) {
                        preference.checked = !preference.checked;
                        showStatus('配置引导设置尚未保存，请重试。', 'error');
                        return;
                    }
                    const toggle = document.getElementById('question-onboarding-enabled');
                    if (toggle) toggle.checked = !preference.checked;
                };
            }
            overlay.querySelectorAll('input[name="ob-grading-mode"]').forEach(r => {
                r.onchange = () => {
                    presetName = overlay.querySelector('#ob-preset-name').value;
                    gradingMode = r.value;
                    render();
                    overlay.querySelector('input[name="ob-grading-mode"]:checked')?.focus();
                };
            });
            overlay.querySelector('#ob-next').onclick = () => {
                const name = overlay.querySelector('#ob-preset-name')?.value?.trim();
                if (!name) { showStatus('请输入配置方案名称', 'error'); return; }
                if (PresetManager.data.list[name]) { showStatus('该方案名称已存在', 'error'); return; }
                presetName = name;
                currentStep++; render();
            };
        } else if (s.workflowStep) {
            overlay.querySelector('#ob-back').onclick = () => { currentStep--; render(); };
            overlay.querySelectorAll('input[name="ob-workflow"]').forEach(r => {
                r.onchange = () => {
                    selectedWorkflow = r.value;
                    render();
                    overlay.querySelector('input[name="ob-workflow"]:checked')?.focus();
                };
            });
            overlay.querySelector('#ob-next').onclick = () => { currentStep++; render(); };
        } else if (s.ctxStep) {
            // 初始化 OOBE 的 Markdown 数据
            if (!window.__aiMarkdownData) window.__aiMarkdownData = {};

            // Markdown 编辑容器点击事件
            overlay.querySelectorAll('.ob-md-field').forEach(function (container) {
                container.onclick = function () {
                    var btn = container.querySelector('.md-edit-btn');
                    var field = btn ? btn.getAttribute('data-field') : null;
                    var label = btn ? btn.getAttribute('data-label') || field : '';
                    if (!field) return;
                    var fieldData = window.__aiMarkdownData[field] || { text: '', images: [], format: 'plain' };
                    if (typeof openMarkdownEditor === 'function') {
                        // 构建 callConfig（复用 ProviderManager 中已保存的 API Key）
                        var _callConfig = null;
                        try {
                            var _wfId = selectedWorkflow || 'fast';
                            var _wf = typeof WorkflowManager !== 'undefined' ? WorkflowManager.getWorkflow(_wfId) : null;
                            if (_wf) {
                                var _pName = _wf.model?.provider || (typeof ProviderManager !== 'undefined' ? ProviderManager.data.activeProvider : '');
                                var _mName = _wf.model?.model || (typeof ProviderManager !== 'undefined' ? ProviderManager.data.activeModel : '');
                                const call = ProviderManager.getCallConfig(_pName, _mName);
                                if (call) _callConfig = { ...call, reasoningEffort: _wf.model?.reasoningEffort || '' };
                            }
                        } catch (e) { /* ignore */ }
                        openMarkdownEditor({
                            field: field, label: label,
                            initialText: fieldData.text, initialImages: fieldData.images,
                            callConfig: _callConfig,
                            onConfirm: function (newText, newImages) {
                                window.__aiMarkdownData[field] = { text: newText, images: newImages, format: 'markdown' };
                                // 直接更新 OOBE overlay 内的预览（避免与设置面板的同名 ID 冲突）
                                var previewEl = container.querySelector('.md-preview-content');
                                if (previewEl) {
                                    if (window.__aiMarkdownRenderer && newText) {
                                        var resolved = typeof resolveMarkdownImages === 'function' ? resolveMarkdownImages(newText, newImages || []) : newText;
                                        previewEl.innerHTML = window.__aiMarkdownRenderer.render(resolved);
                                    } else if (newText) {
                                        previewEl.textContent = newText;
                                    } else {
                                        previewEl.innerHTML = '<span class="md-placeholder">点击编辑</span>';
                                    }
                                }
                            },
                        });
                    }
                };
            });

            overlay.querySelector('#ob-skip-ctx').onclick = function () { saveAndFinish(false); };
            overlay.querySelector('#ob-next').onclick = function () { saveAndFinish(true); };
        } else if (s.doneStep) {
            overlay.querySelector('#ob-start').onclick = () => {
                hideOnboardingDialog();
                GM_setValue('ai-grading-show-onboarding', false);
                setTimeout(() => {
                    openSettingsPanel();
                    if (needsGradingDetails) switchSettingsPage('grading');
                }, 300);
            };
        }
    }

    function showStatus(msg, type) {
        const el = overlay.querySelector('#ob-status');
        if (!el) return;
        el.style.display = 'block';
        el.style.background = type === 'error' ? 'rgba(217,48,37,0.08)' : 'rgba(100,116,139,0.12)';
        el.style.color = type === 'error' ? '#D93025' : 'inherit';
        el.textContent = msg;
    }

    function saveAndFinish(saveCtx) {
        var emptyField = { text: '', images: [], format: 'markdown' };
        var mdData = window.__aiMarkdownData || {};
        const newPreset = {
            question: saveCtx ? (mdData.question || emptyField) : emptyField,
            answer: saveCtx ? (mdData.answer || emptyField) : emptyField,
            rubric: saveCtx ? (mdData.rubric || emptyField) : emptyField,
            workflowId: selectedWorkflow, gradingMode: gradingMode,
            scoring: { roundStep: 1, roundMethod: 'round' }
        };

        // 保存小题数据（如果检测到）
        if (saveCtx) {
            var unitEls = overlay.querySelectorAll('.ob-unit-score');
            if (unitEls.length > 0) {
                var units = [];
                unitEls.forEach(function (inp, i) {
                    var label = detectedUnits[i] ? detectedUnits[i].label : ('第' + (i + 1) + '题');
                    var maxScore = parseFloat(inp.value) || 0;
                    units.push({ label: label, maxScore: maxScore, index: i, roundStep: detectedUnits[i]?.roundStep || 1 });
                });
                newPreset.scoring.units = units;
                newPreset.scoring.roundStep = Math.min(...units.map(unit => unit.roundStep));
                newPreset.scoring.maxScore = units.reduce(function (sum, u) { return sum + (u.maxScore || 0); }, 0);
            } else {
                const maxScore = overlay.querySelector('#ob-total-score')?.valueAsNumber;
                if (Number.isFinite(maxScore) && maxScore > 0) newPreset.scoring.maxScore = maxScore;
            }
        }
        PresetManager.data.list[presetName] = newPreset;
        PresetManager.data.active = presetName;
        PresetManager.data.bindings[PresetManager.getTaskIdentifier()] = presetName;
        if (PresetManager.save() === false) return;
        if (WorkflowManager.setActive(selectedWorkflow) === false) return;
        // 确保设置面板已创建（可能从非阅卷页面触发引导，面板尚未创建）
        if (!document.getElementById('ai-grading-settings')) {
            createMainButton();
            createSettingsPanel();
        }
        renderPresetDropdown();
        fillFormFromActivePreset();
        needsGradingDetails = !validateRequiredFields({ showErrors: false }).valid;
        currentStep = mode === 'first-launch' ? 5 : 4;
        render();
    }

    getUIRoot().appendChild(overlay);
    render();
}

// ========== 余额不足提示 ==========
function showInsufficientBalanceDialog(isOfficial) {
    ensureModalStyles();
    const overlay = document.createElement('div');
    overlay.className = 'ai-modal-overlay';
    overlay.style.setProperty('z-index', '2147483647', 'important');
    overlay.innerHTML = `
        <div class="ai-modal-card" style="max-width:420px;">
            <div class="ai-modal-header" style="display:flex;align-items:center;gap:10px;">
                <span style="font-size:20px;">⚠️</span>
                <span>余额不足</span>
            </div>
            <div class="ai-modal-body">
                <p style="font-size:13px;color:#666;line-height:1.6;margin-bottom:16px;">
                    ${isOfficial
                        ? '您的 5plus1 API 余额不足，无法继续批改。请前往充值页面完成充值。'
                        : '您的 API 余额不足，请前往对应平台充值后再试。'
                    }
                </p>
            </div>
            <div class="ai-modal-footer">
                <button class="ai-modal-btn-cancel" id="balance-close">关闭</button>
                ${isOfficial
                    ? '<button class="ai-modal-btn-confirm" id="balance-topup">前往充值</button>'
                    : ''
                }
            </div>
        </div>
    `;
    getUIRoot().appendChild(overlay);

    overlay.querySelector('#balance-close').onclick = () => overlay.remove();
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };

    if (isOfficial) {
        overlay.querySelector('#balance-topup').onclick = () => {
            window.open(markerAccountPortalUrl(), '_blank', 'noopener');
            overlay.remove();
        };
    }
}
