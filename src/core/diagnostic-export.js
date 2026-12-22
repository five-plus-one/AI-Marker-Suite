const DIAGNOSTIC_DEFAULT_RANGE = 2 * 60 * 60 * 1000;

function diagnosticFields(source, keys) {
    return Object.fromEntries(keys.flatMap(key => {
        const value = source?.[key];
        return Number.isFinite(value) || typeof value === 'boolean' || value === null ? [[key, value]] : [];
    }));
}

function diagnosticChoice(value, options) {
    return options.includes(value) ? value : undefined;
}

function diagnosticScoring(scoring) {
    return {
        ...diagnosticFields(scoring, ['maxScore', 'roundStep']),
        roundMethod: diagnosticChoice(scoring?.roundMethod, ['round', 'floor', 'ceil']),
        units: Array.isArray(scoring?.units) ? scoring.units.map(unit => diagnosticFields(unit, ['maxScore', 'roundStep'])) : [],
        diligence: diagnosticFields(scoring?.diligence, ['enabled', 'maxBonus', 'decayPower']),
    };
}

function diagnosticConfiguration(presets, providers, workflows, builtinProviders, state) {
    const providerNames = Object.keys(providers?.providers || {});
    const workflowList = Object.values(workflows?.workflows || {});
    const providerIndex = name => providerNames.indexOf(name) + 1 || undefined;
    const model = config => ({
        provider: providerIndex(config?.provider),
        model: diagnosticModelId(config?.model, providers?.providers?.[config?.provider]?.apiKey),
        reasoningEffort: diagnosticChoice(config?.reasoningEffort, ['', 'disabled', 'minimal', 'low', 'medium', 'high', 'xhigh']),
    });
    const presetList = Object.entries(presets?.list || {});
    const presetIndex = name => presetList.findIndex(([key]) => key === name) + 1 || undefined;
    return {
        activePreset: presetIndex(presets?.active),
        presets: presetList.map(([, config]) => ({
            gradingMode: diagnosticChoice(config.gradingMode, ['normal', 'trial', 'unattended']),
            outputMode: diagnosticChoice(config.outputMode ?? config.scoring?.outputMode, ['detailed', 'score-only']),
            workflow: workflowList.findIndex(workflow => workflow.id === config.workflowId) + 1 || undefined,
            provider: providerIndex(config.provider),
            model: diagnosticModelId(config.model, config.apiKey ?? providers?.providers?.[config.provider]?.apiKey),
            scoring: diagnosticScoring(config.scoring),
            batch: diagnosticFields(config.batchConfig, ['enabled', 'targetCount']),
            retries: {
                ...diagnosticFields(config.retryPolicy, ['maxRetries', 'retryOnTimeout', 'unattendedRetries']),
                unattendedAnswerFailure: diagnosticChoice(config.retryPolicy?.unattendedAnswerFailure, ['recover', 'pause', 'retry']),
            },
            paperGuard: diagnosticFields(config.paperGuard, ['enabled']),
            questionGuard: diagnosticFields(config.questionGuard, ['enabled']),
            blankDetection: diagnosticFields(config.blankDetection, ['enabled', 'threshold']),
            answerReview: diagnosticFields(config.answerReview, ['enabled', 'maxPending']),
            ...diagnosticFields(config, ['answerStatusCheck', 'answerChecks', 'referenceImageEvidenceCheck']),
            pacing: {
                ...diagnosticFields(config.humanPacing, ['enabled', 'recordDuration']),
                normalDelay: diagnosticFields(config.humanPacing?.normalDelay, ['enabled', 'min', 'max', 'minSeconds', 'maxSeconds']),
                unattendedDelay: diagnosticFields(config.humanPacing?.unattendedDelay, ['enabled', 'min', 'max', 'minSeconds', 'maxSeconds']),
                rest: diagnosticFields(config.humanPacing?.rest, ['enabled', 'everyCount', 'min', 'max', 'minSeconds', 'maxSeconds']),
            },
        })),
        providers: providerNames.map(name => {
            const provider = providers.providers[name];
            return {
                builtin: Object.prototype.hasOwnProperty.call(builtinProviders, name) ? name : undefined,
                endpointConfigured: !!provider.endpoint,
                keyConfigured: !!provider.apiKey,
                modelCount: Object.keys(provider.models || {}).length,
            };
        }),
        workflows: workflowList.map(workflow => ({
            primary: model(workflow.model),
            dualEvaluation: workflow.dualEval ? {
                ...diagnosticFields(workflow.dualEval, ['enabled', 'threshold']),
                mergeMode: diagnosticChoice(workflow.dualEval.mergeMode, ['round', 'floor', 'ceil', 'min', 'max']),
                secondary: model(workflow.dualEval.secondary),
                arbitration: model(workflow.dualEval.arbitration),
            } : null,
        })),
        runtime: diagnosticFields(state, ['isRunning', 'isPaused', 'saveImages', 'autoRefreshOn403']),
    };
}

function diagnosticRecords(records, start, end, presetNames) {
    return records.filter(record => Number.isFinite(record?.timestamp) && record.timestamp >= start && record.timestamp <= end)
        .sort((a, b) => a.timestamp - b.timestamp)
        .map(record => ({
            ...diagnosticFields(record, ['timestamp', 'aiScore', 'originalScore', 'finalScore', 'isCorrected', 'diligenceBonus', 'durationMs', 'pacingDelayMs']),
            scoringSnapshot: record.scoringSnapshot ? diagnosticScoring(record.scoringSnapshot) : undefined,
            preset: presetNames.indexOf(record.presetName) + 1 || undefined,
            status: diagnosticChoice(record.status, ['submitted', 'marked', 'pending']),
            reviewStatus: diagnosticChoice(record.reviewStatus, ['pending', 'reviewed']),
            gradingMode: diagnosticChoice(record.gradingMode, ['normal', 'trial', 'unattended']),
            answerStatus: diagnosticChoice(record.answerStatus, ['readable', 'partial', 'blank', 'unreadable', 'unknown']),
            subScores: Array.isArray(record.subScores) ? record.subScores.map(unit => diagnosticFields(unit, ['score', 'maxScore'])) : [],
            dualEvaluation: record.dualEval ? diagnosticFields(record.dualEval, ['scoreA', 'scoreB', 'diff', 'arbScore']) : null,
        }));
}

function diagnosticHistory() {
    try { return { history: HistoryManager._readReviewRecords(), historyFromStorage: true }; }
    catch (_) { return { history: HistoryManager.records, historyFromStorage: false }; }
}

// 只沿同一次批改的明确关联补齐旧日志，避免按时间猜测答卷归属。
function diagnosticSource(start, end) {
    const { history, historyFromStorage } = diagnosticHistory();
    const records = history.filter(row => Number.isFinite(row?.timestamp) && row.timestamp >= start && row.timestamp <= end)
        .sort((a, b) => a.timestamp - b.timestamp);
    const logs = DiagnosticLog.read(start, end);
    const traces = new Map();
    const scope = row => ({
        task: row.taskIdentifier || row.details?.taskId || '',
        preset: row.presetName || row.details?.preset || '',
        label: row.questionLabel || row.details?.questionLabel || ''
    });
    for (const entry of logs.entries) {
        const id = entry.details?.gradingId;
        if (id && (entry.details.taskId || entry.details.preset)) traces.set(id, scope(entry));
    }
    function identify(row) {
        const own = scope(row);
        return own.task || own.preset ? own : traces.get(row.details?.gradingId) || own;
    }
    return { records, logs, historyFromStorage, identify };
}

function diagnosticSelection(source, filters = {}) {
    const { records, logs, identify, historyFromStorage } = source;
    const { task, preset } = filters;
    const scoped = !!(task || preset);
    const names = new Set(preset ? [preset] : []);
    let unknown = 0, unknownEvents = 0;
    function matches(row, log = false) {
        const info = identify(row);
        if ((task && info.task && task !== info.task) || (preset && info.preset && preset !== info.preset)) return false;
        if ((task && !info.task) || (preset && !info.preset)) {
            if (log === 'event') unknownEvents++;
            else if (log) unknown++;
            return false;
        }
        if (info.preset) names.add(info.preset);
        return true;
    }
    const selected = scoped ? records.filter(row => matches(row)) : records;
    const entries = scoped ? logs.entries.filter(row => matches(row, true)) : logs.entries;
    const gradingEvents = scoped ? logs.gradingEvents.filter(row => matches(row, 'event')) : logs.gradingEvents;
    const coverage = (key, rows) => ({ ...logs.coverage?.[key], firstAt: rows[0]?.at ?? null, lastAt: rows.at(-1)?.at ?? null });
    return {
        records: selected, historyFromStorage, names, scoped, unknown, unknownEvents,
        logs: { ...logs, entries, gradingEvents, coverage: {
            console: coverage('console', entries), grading: coverage('grading', gradingEvents)
        } }
    };
}

function diagnosticSettings(selection) {
    let presets = PresetManager.data, providers = ProviderManager.data, workflows = WorkflowManager.data;
    let runtime = window.aiGradingState;
    if (selection.scoped) {
        const list = Object.fromEntries(Object.entries(presets.list || {}).filter(([name]) => selection.names.has(name)));
        const configs = Object.values(list);
        const ids = new Set(configs.map(config => config.workflowId).filter(Boolean));
        const used = Object.entries(workflows.workflows || {}).filter(([, flow]) => ids.has(flow.id));
        const names = new Set(configs.map(config => config.provider));
        for (const [, flow] of used) {
            for (const model of [flow.model, flow.dualEval?.secondary, flow.dualEval?.arbitration]) {
                if (model?.provider) names.add(model.provider);
            }
        }
        presets = { active: selection.names.has(presets.active) ? presets.active : undefined, list };
        providers = { providers: Object.fromEntries(Object.entries(providers.providers || {}).filter(([name]) => names.has(name))) };
        workflows = { workflows: Object.fromEntries(used) };
        runtime = {};
    }
    const summary = diagnosticConfiguration(presets, providers, workflows, ProviderManager._getDefault().providers, runtime);
    // 同一方案可能已移用于其他题目。限定范围时使用逐卷快照，避免附带现行答案与评分标准。
    const details = selection.scoped ? {
        presets: { active: presets.active, list: Object.fromEntries(Object.entries(presets.list).map(([name, item]) =>
            [name, { scoring: diagnosticScoring(item.scoring), gradingMode: item.gradingMode }])) }
    } : { presets, providers, workflows, runtime };
    return { summary, details, presetNames: Object.keys(presets.list || {}) };
}

async function exportDiagnosticPackage(start, end, filters = {}, source = diagnosticSource(start, end)) {
    const selection = diagnosticSelection(source, filters);
    const { logs, records, historyFromStorage } = selection;
    const secrets = diagnosticSecrets();
    const include = filters.include || { logs: true, records: true, images: true, configuration: true };
    const files = { '导出说明.json': null };
    if (include.configuration) {
        const { summary, details } = diagnosticSettings(selection);
        files['配置摘要.json'] = summary;
        files['配置详情.json'] = diagnosticSnapshot(details, { secrets, omitImageData: true });
    }
    if (include.records) files['阅卷记录.json'] = null;
    if (include.logs) {
        files['运行日志.json'] = logs.entries;
        if (logs.gradingEvents.length) files['批改过程.json'] = logs.gradingEvents;
    }
    if (include.logs && (!include.records || !include.configuration || !include.images)) {
        // 可选内容关闭时，日志只保留事件摘要，排除请求正文、配置副本和图片地址。
        files['运行日志.json'] = logs.entries.map(({ at, level, source, sourceMessage, platform, version, errorType, httpStatus }) =>
            ({ at, level, source, message: sourceMessage || '运行日志', platform, version, errorType, httpStatus }));
        if (logs.gradingEvents.length) files['批改过程.json'] = logs.gradingEvents.map(({ at, event, platform, version, run }) =>
            ({ at, event, platform, version, run }));
    }
    const imageEntryLimit = ZipWriter.maxEntries - Object.keys(files).length;
    const entries = [], recordImages = [];
    const imageBudget = 64 * 1024 * 1024;
    let imageBytes = 0, imageCount = 0, imagesLimited = false;
    for (const [index, record] of (include.records && include.images ? records : []).entries()) {
        const imageFiles = [];
        try {
            const base64s = record.imageBase64s?.length ? record.imageBase64s : record.id ? await ImageStore.get(record.id) : null;
            for (const [imageIndex, base64] of (Array.isArray(base64s) ? base64s : []).entries()) {
                if (typeof base64 !== 'string' || !base64) continue;
                if (base64.length * 0.75 > imageBudget - imageBytes || entries.length >= imageEntryLimit) {
                    imagesLimited = true;
                    continue;
                }
                try {
                    const data = HistoryManager._base64ToBytes(base64);
                    const name = `答卷图片/${index + 1}/${imageIndex + 1}.png`;
                    entries.push({ name, data });
                    imageFiles.push(name);
                    imageBytes += data.length;
                    imageCount++;
                } catch (_) { /* 其他图片仍可导出。 */ }
            }
        } catch (_) { /* 图片可能存放在另一平台域名。 */ }
        recordImages.push(imageFiles);
    }
    const recordDetails = (include.records ? records : []).map(({ imageBase64s, homework, ...record }, index) => {
        if (!include.images) delete record.imageUrls;
        if (!include.configuration) { delete record.configurationSnapshot; delete record.scoringSnapshot; }
        return diagnosticSnapshot({ ...record, imageFiles: recordImages[index] || [] }, { secrets, omitImageData: true });
    });
    const metadata = {
        formatVersion: 3,
        scriptVersion: SCRIPT_CONFIG.VERSION,
        exportedAt: new Date().toISOString(),
        range: { start: new Date(start).toISOString(), end: new Date(end).toISOString() },
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        browser: navigator.userAgent,
        userscriptManager: typeof GM_info === 'undefined' ? undefined : {
            name: GM_info.scriptHandler, version: GM_info.version, injectInto: GM_info.injectInto,
        },
        environment: {
            language: navigator.language, platform: navigator.platform, viewport: [window.innerWidth, window.innerHeight],
            devicePixelRatio: window.devicePixelRatio, online: navigator.onLine,
        },
        platform: window.__AI_MARKER_ADAPTER__?.id,
        logCount: include.logs ? logs.entries.length : 0,
        gradingEventCount: include.logs ? logs.gradingEvents.length : 0,
        logCoverage: include.logs ? logs.coverage : undefined,
        filter: diagnosticSnapshot({ task: filters.task, preset: filters.preset, include }, { secrets }),
        unassignedLogCount: include.logs ? selection.unknown + selection.unknownEvents : 0,
        recordCount: recordDetails.length,
        imageCount,
        imagesLimited,
        logRetentionDays: logs.retentionDays,
        logStorageLimited: logs.storageLimited,
        historyFromStorage,
    };
    files['导出说明.json'] = metadata;
    if (include.records) files['阅卷记录.json'] = recordDetails;
    for (const [name, value] of Object.entries(files)) {
        entries.push({ name, data: ZipWriter._utf8(JSON.stringify(value, null, 2)) });
    }
    return { archive: ZipWriter.build(entries), metadata };
}

function diagnosticDateInput(timestamp) {
    const date = new Date(timestamp);
    return new Date(timestamp - date.getTimezoneOffset() * 60 * 1000).toISOString().slice(0, 19);
}

function diagnosticUploadText(value, maxBytes) {
    if (typeof value !== 'string') return '';
    const { read } = new TextEncoder().encodeInto(value, new Uint8Array(maxBytes));
    return value.slice(0, read);
}

function setupDiagnosticUpload(dialog, button) {
    const form = dialog.querySelector('form');
    const status = form.querySelector('[data-export-status]');
    const description = form.elements.namedItem('description');
    let confirmed = false, pending, authorization;
    button.addEventListener('click', event => { confirmed = event.isTrusted; });
    form.addEventListener('input', () => { pending = null; });
    dialog.addEventListener('close', () => {
        if (authorization && authorization === markerConnection) cancelMarkerConnection();
    }, { once: true });
    return async (start, end, filters, source) => {
        if (!confirmed || button.disabled) return;
        confirmed = false;
        if (end - start > 7 * 86400000) {
            status.textContent = '请选择七天以内的时间范围。';
            return;
        }
        button.disabled = true;
        let account;
        try {
            account = markerUploadCredential();
            if (!account) {
                if (markerConnection) throw Error('pending');
                button.textContent = '等待授权…';
                status.textContent = '请在新标签页登录五加一账号。授权完成后，再确认上传。';
                const connection = connectMarkerAccount({ expectedAccountId: markerManagedAccount()?.accountId });
                authorization = markerConnection;
                await connection;
                status.textContent = '已连接五加一账号，请确认上传。';
                return;
            }
            const key = JSON.stringify([start, end, filters.task, filters.preset, description.value]);
            if (!pending || pending.accountId !== account.accountId || pending.key !== key) {
                const selection = diagnosticSelection(source, filters);
                const { summary: configuration, presetNames } = diagnosticSettings(selection);
                const logs = selection.logs.entries.map(({ at, level, source, sourceMessage, platform, version, errorType, httpStatus }) =>
                    ({ at, level, source: diagnosticUploadText(source, 160), message: diagnosticUploadText(sourceMessage || '运行日志', 720),
                        platform, version, errorType, httpStatus }));
                const records = diagnosticRecords(selection.records, start, end, presetNames);
                const report = {
                    id: markerRandomHex(16), version: SCRIPT_CONFIG.VERSION, platform: window.__AI_MARKER_ADAPTER__?.id,
                    browser: /(?:Edg|Chrome|Firefox|Version)\/[\d.]+/.exec(navigator.userAgent)?.[0],
                    description: description.value.trim(), logs,
                    start: new Date(start).toISOString(), end: new Date(end).toISOString(),
                    records, configuration,
                };
                if (logs.length > 32000 || records.length > 50000 ||
                    new TextEncoder().encode(JSON.stringify(report)).length > 16 * 1024 * 1024) {
                    status.textContent = '这段时间的诊断资料较多，请缩短时间范围再上传。';
                    return;
                }
                pending = { key, accountId: account.accountId, report };
            }
            status.textContent = '正在上传诊断包…';
            const report = pending.report;
            const result = await markerServiceRequest('/v1/diagnostics', report, account.uploadToken);
            const code = result?.code;
            if (!/^[a-f0-9]{40}$/.test(code || '') || result.receipt !== report.id ||
                result.url !== MARKER_TOOLS_ORIGIN + '/#diagnostic=' + code) throw Error('receipt');
            const link = dialog.querySelector('[data-report-link]');
            link.href = result.url;
            link.hidden = false;
            status.textContent = '诊断包已上传。问题编号 ' + code;
            button.style.display = 'none';
            for (const field of form.querySelectorAll('input, select, textarea')) field.disabled = true;
            form.querySelector('.ai-modal-btn-cancel').textContent = '完成';
        } catch (error) {
            if (error.status === 401 && account) {
                const current = markerManagedAccount();
                if (current?.uploadToken === account.uploadToken) {
                    try { GM_setValue(MARKER_ACCOUNT_KEY, { ...current, uploadToken: '', expiresAt: 0 }); }
                    catch (_) { /* 当前凭证仍会按服务器时效拒绝。 */ }
                }
                status.textContent = '上传授权已过期，请重新授权后再试。';
            } else if (error.status === 413) {
                status.textContent = '这段时间的诊断资料较多，请缩短时间范围再上传。';
            } else {
                status.textContent = account ? '上传暂未完成，请稍后重试。' : markerConnectionMessage(error.code || error.message);
            }
        } finally { authorization = null; button.disabled = false; button.textContent = '确认上传'; }
    };
}

function diagnosticQuestionTitle(task, label) {
    const suffix = /(?:^|[_:])(?:第)?(\d{1,3}(?:[（(][\d,，、~～-]+[）)])?)题?$/.exec(task);
    const text = String(label || '').trim();
    if (suffix) return '第 ' + suffix[1] + ' 题';
    if (/^\d{1,3}$/.test(text)) return '第 ' + text + ' 题';
    return text && !/https?:|[a-z0-9]{15,}/i.test(text) ? text.slice(0, 48) : '阅卷任务';
}

function diagnosticPicker(form, upload) {
    const field = name => form.elements.namedItem(name);
    const taskField = field('task'), presetField = field('preset');
    const preview = form.querySelector('[data-export-preview]');
    let source, range, current = '';
    try { current = window.__AI_MARKER_ADAPTER__ ? readGradingTaskIdentifier() : ''; } catch (_) {}
    const read = select => select.selectedOptions[0]?.diagnosticValue || '';
    function options(select, title, choices) {
        const selected = read(select);
        if (selected && !choices.has(selected)) choices.set(selected, select.selectedOptions[0].textContent);
        select.replaceChildren(new Option(title, ''));
        for (const [key, label] of choices) {
            const option = new Option(label, String(select.options.length));
            option.diagnosticValue = key;
            select.add(option);
            if (selected === key) option.selected = true;
        }
    }
    function refresh() {
        const start = Date.parse(field('start').value), end = Date.parse(field('end').value) + 999;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
            preview.textContent = '';
            return;
        }
        const key = start + ':' + end;
        if (range !== key) {
            source = diagnosticSource(start, end);
            range = key;
            const tasks = new Map(), presets = new Map();
            if (current) tasks.set(current, '当前题目');
            const latest = new Map();
            for (const row of [...source.records, ...source.logs.entries, ...source.logs.gradingEvents]) {
                const { task, preset, label } = source.identify(row);
                if (preset) presets.set(preset, preset);
                if (!task) continue;
                const prev = latest.get(task);
                latest.set(task, { label: label || prev?.label, at: Math.max(prev?.at || 0, row.timestamp || row.at) });
            }
            const titles = new Map();
            for (const [task, info] of [...latest].sort((a, b) => b[1].at - a[1].at)) {
                const time = diagnosticDateInput(info.at).slice(5, 16).replace('T', ' ');
                const title = diagnosticQuestionTitle(task, info.label);
                const name = title + ' · ' + time;
                const ordinal = (titles.get(name) || 0) + 1;
                titles.set(name, ordinal);
                tasks.set(task, (task === current ? '当前题目 · ' : '') + name + (ordinal > 1 ? '（' + ordinal + '）' : ''));
            }
            for (const name of Object.keys(PresetManager.data.list || {})) presets.set(name, name);
            options(taskField, '全部题目', tasks);
            options(presetField, '全部方案', presets);
        }
        const filters = { task: read(taskField), preset: read(presetField) };
        const include = { records: true, logs: true, configuration: true };
        if (!upload) {
            field('images').disabled = !field('records').checked;
            for (const name of ['records', 'logs', 'configuration', 'images']) {
                include[name] = field(name).checked && !field(name).disabled;
            }
            filters.include = include;
        }
        const selection = diagnosticSelection(source, filters);
        const { records, logs, scoped, names } = selection;
        const unknown = selection.unknown + (upload ? 0 : selection.unknownEvents);
        const count = include.records ? records.length : 0;
        const logCount = include.logs ? logs.entries.length + (upload ? 0 : logs.gradingEvents.length) : 0;
        const hasSettings = !upload && include.configuration &&
            (!scoped || [...names].some(name => Object.hasOwn(PresetManager.data.list || {}, name)));
        let error = '';
        if (!include.logs && !include.records && !include.configuration) error = '请至少选择一项导出内容。';
        else if (!count && !logCount && !(hasSettings && (!filters.task || records.length || logs.entries.length || logs.gradingEvents.length))) {
            error = '没有匹配的记录，请调整时间、题目或方案。';
        }
        preview.textContent = error || [include.records && count + ' 条阅卷记录', include.logs && logCount + ' 条日志'].filter(Boolean).join('，');
        if (!error && !include.logs && !include.records) preview.textContent = '仅导出所选范围的评分配置。';
        if (include.logs && unknown) preview.textContent += ' 另有 ' + unknown + ' 条日志无法确认归属，已略过。';
        if (!upload && !error && include.logs && (!include.records || !include.configuration || !include.images)) {
            preview.textContent += ' 将仅保留日志摘要。';
        }
        return { source, filters, error };
    }
    form.addEventListener('input', event => {
        const name = event.target.name;
        if (name === 'description') return;
        if (name === 'range' && field('range').value !== 'custom') {
            const now = Date.now();
            field('start').value = diagnosticDateInput(field('range').value === 'today'
                ? new Date(now).setHours(0, 0, 0, 0) : now - DIAGNOSTIC_DEFAULT_RANGE);
            field('end').value = diagnosticDateInput(now);
        } else if (name === 'start' || name === 'end') field('range').value = 'custom';
        refresh();
    });
    refresh();
    return refresh;
}

function showDiagnosticExport(upload = false) {
    if (document.getElementById('ai-diagnostic-export')) return;
    ensureModalStyles();
    const dialog = document.createElement('dialog');
    dialog.id = 'ai-diagnostic-export';
    dialog.className = 'ai-modal-card';
    dialog.setAttribute('aria-labelledby', 'ai-diagnostic-title');
    dialog.style.cssText = 'padding:0;min-width:0;width:min(92vw,460px);max-height:90vh;overflow:auto;';
    dialog.innerHTML = `
        <form>
            <div class="ai-modal-header" id="ai-diagnostic-title">${upload ? '上传诊断包' : '导出诊断包'}</div>
            <div class="ai-modal-body">
                <p>${upload ? '将运行日志摘要、阅卷结果和配置摘要发送给支持人员。' : '导出运行日志、批改过程、配置、阅卷内容和可读取的答卷图片，供问题排查。'}</p>
                <label>时间范围
                    <select class="ai-modal-input" name="range" style="min-height:44px;">
                        <option value="recent">最近 2 小时</option><option value="today">今天</option><option value="custom">自定义</option>
                    </select>
                </label>
                <label style="display:block;margin-top:12px;">开始时间
                    <input class="ai-modal-input" name="start" type="datetime-local" step="1" style="min-height:44px;" required autofocus>
                </label>
                <label style="display:block;margin-top:12px;">结束时间
                    <input class="ai-modal-input" name="end" type="datetime-local" step="1" style="min-height:44px;" required>
                </label>
                <label style="display:block;margin-top:12px;">阅卷题目
                    <select class="ai-modal-input" name="task" style="min-height:44px;"></select>
                </label>
                <label style="display:block;margin-top:12px;">评分方案
                    <select class="ai-modal-input" name="preset" style="min-height:44px;"></select>
                </label>
                ${upload ? '' : `
                <fieldset style="border:0;padding:0;margin:12px 0 0;min-width:0;">
                    <legend>导出内容</legend>
                    <div style="display:flex;flex-wrap:wrap;gap:0 16px;">
                    ${[['logs','运行日志和批改过程'],['records','阅卷记录'],['images','答卷图片'],['configuration','评分配置']].map(([name,label]) =>
                        `<label style="display:flex;align-items:center;min-height:44px;gap:6px;"><input type="checkbox" name="${name}" checked>${label}</label>`).join('')}
                    </div>
                </fieldset>`}
                <p data-export-preview aria-live="polite"></p>
                ${upload ? '<label style="display:block;margin-top:12px;">问题说明（选填）<textarea class="ai-modal-input" name="description" rows="3" maxlength="900"></textarea></label><a data-report-link hidden target="_blank" rel="noopener noreferrer">查看诊断报告</a>' : ''}
                <p data-export-status role="status" style="margin-bottom:0;"></p>
            </div>
            <div class="ai-modal-footer">
                <button type="button" class="ai-modal-btn-cancel" style="min-height:44px;">取消</button>
                <button type="submit" class="ai-modal-btn-confirm" style="min-height:44px;">${upload ? '确认上传' : '下载 ZIP'}</button>
            </div>
        </form>
    `;
    const form = dialog.querySelector('form');
    const startField = form.elements.namedItem('start');
    const endField = form.elements.namedItem('end');
    const status = dialog.querySelector('[data-export-status]');
    const now = Date.now();
    startField.value = diagnosticDateInput(now - DIAGNOSTIC_DEFAULT_RANGE);
    endField.value = diagnosticDateInput(now);
    const uploadButton = form.querySelector('[type=submit]');
    const refresh = diagnosticPicker(form, upload);
    const submitUpload = upload ? setupDiagnosticUpload(dialog, uploadButton) : null;
    form.addEventListener('input', () => { status.textContent = ''; });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const start = new Date(startField.value).getTime(), end = new Date(endField.value).getTime() + 999;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
            status.textContent = '请填写有效时间，结束时间应等于或晚于开始时间。';
            endField.focus();
            return;
        }
        if (uploadButton.disabled) return;
        const { source, filters, error } = refresh();
        if (error) { status.textContent = error; return; }
        const editable = [...form.querySelectorAll('input, select, textarea')].filter(input => !input.disabled);
        editable.forEach(input => { input.disabled = true; });
        if (submitUpload) {
            try { await submitUpload(start, end, filters, source); }
            finally {
                if (uploadButton.style.display !== 'none') editable.forEach(input => { input.disabled = false; });
            }
            return;
        }
        uploadButton.disabled = true;
        try {
            const { archive, metadata } = await exportDiagnosticPackage(start, end, filters, source);
            if (!dialog.open) return;
            HistoryManager._download(archive, 'AI批改助手诊断包_' + HistoryManager._fileTimestamp() + '.zip', 'application/zip');
            dialog.close();
            showToast(`诊断包已下载（${metadata.logCount + metadata.gradingEventCount} 条日志，${metadata.recordCount} 条阅卷记录）`);
        } catch (error) {
            console.error('[诊断导出] 下载失败:', error);
            status.textContent = '下载暂未完成，请重试。';
        } finally {
            editable.forEach(input => { input.disabled = false; });
            uploadButton.disabled = false;
        }
    });
    dialog.querySelector('.ai-modal-btn-cancel').onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    getUIRoot().appendChild(dialog);
    dialog.showModal();
}

if (window === window.top && typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('导出诊断包', () => showDiagnosticExport());
}
