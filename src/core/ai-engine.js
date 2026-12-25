function isTrustedOfficialEndpoint(endpoint) {
    if (typeof endpoint !== 'string') return false;
    if (endpoint === 'https://api.ai.five-plus-one.com/regional/shaoxing/v1/chat/completions') return true;
    try {
        const url = new URL(endpoint);
        return /^[a-z0-9][a-z0-9-]*\.ai\.five-plus-one\.com$/.test(url.hostname)
            && endpoint === `https://${url.hostname}/v1/chat/completions`;
    } catch (_) { return false; }
}

const builtInOfficialEndpoints = [
    { id: 'primary', name: '主端点', endpoint: SCRIPT_CONFIG.DEFAULT_ENDPOINT },
    { id: 'hongKong', name: '香港端点', endpoint: 'https://api-hk.ai.five-plus-one.com/v1/chat/completions' },
    { id: 'shaoxing', name: '绍兴端点', endpoint: 'https://api.ai.five-plus-one.com/regional/shaoxing/v1/chat/completions' },
    { id: 'backup', name: '上海备用端点', endpoint: SCRIPT_CONFIG.SHANGHAI_ENDPOINT },
];
const builtInOfficialRoutes = { revision: 0, defaultEndpointId: 'primary', fallbackEndpointId: 'backup', endpoints: builtInOfficialEndpoints };
let officialApiRoutes = builtInOfficialRoutes;
let officialApiRoutesFromLegacyCache = false;
const officialApiRoutesStorageKey = 'ai-marker-official-api-routes-v3';
let officialApiRoutingRequest = null;
let officialApiRoutingChecked = 0;
let officialApiFallback = null;
let officialRouteCooldowns = new Map();

function resetOfficialRouteHealth() {
    officialApiFallback = null;
    officialRouteCooldowns = new Map();
}

function markOfficialRouteUnavailable(cooldowns, line) {
    cooldowns.set(line.endpoint, Date.now() + 60_000);
    if (cooldowns === officialRouteCooldowns && officialApiFallback?.line === line.id) officialApiFallback = null;
}

function applyOfficialApiRoutes(value, fromLegacyCache = false) {
    const { revision, official } = value || {};
    if (!Number.isSafeInteger(revision) || revision < officialApiRoutes.revision || !official) return false;
    const upgradesLegacyCache = officialApiRoutesFromLegacyCache && !fromLegacyCache && Array.isArray(official.endpoints);
    if (revision === officialApiRoutes.revision && !upgradesLegacyCache) return false;
    let { endpoints, defaultEndpointId, fallbackEndpointId } = official;
    if (endpoints === undefined) {
        const legacyUrls = [official.endpoint, official.hongKongEndpoint, official.shaoxingEndpoint, official.backupEndpoint];
        if (!legacyUrls[0] || !legacyUrls[3]
            || (legacyUrls[1] !== undefined && legacyUrls[1] !== builtInOfficialEndpoints[1].endpoint)
            || (legacyUrls[2] !== undefined && legacyUrls[2] !== builtInOfficialEndpoints[2].endpoint)) return false;
        endpoints = builtInOfficialEndpoints.flatMap((entry, index) => legacyUrls[index] === undefined ? []
            : [{ ...entry, endpoint: legacyUrls[index], name: entry.id === 'backup' && legacyUrls[index] !== SCRIPT_CONFIG.SHANGHAI_ENDPOINT
                ? '备用端点' : entry.name }]);
        defaultEndpointId = 'primary';
        fallbackEndpointId = 'backup';
    }
    if (!Array.isArray(endpoints) || !endpoints.length || endpoints.length > 24) return false;
    const ids = new Set();
    const addresses = new Set();
    const validated = [];
    for (const entry of endpoints) {
        const { id, name, endpoint } = entry || {};
        if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(id) || id === 'default'
            || typeof name !== 'string' || !name.trim() || name.length > 60 || /[\x00-\x1f\x7f]/.test(name)
            || !isTrustedOfficialEndpoint(endpoint) || ids.has(id) || addresses.has(endpoint)) return false;
        ids.add(id);
        addresses.add(endpoint);
        validated.push({ id, name: name.trim(), endpoint });
    }
    if (!ids.has(defaultEndpointId) || (fallbackEndpointId !== undefined && !ids.has(fallbackEndpointId))) return false;
    officialApiRoutes = { revision, defaultEndpointId, fallbackEndpointId, endpoints: validated };
    officialApiRoutesFromLegacyCache = fromLegacyCache && !Array.isArray(official.endpoints);
    resetOfficialRouteHealth();
    return true;
}

function refreshOfficialApiRoutes() {
    const url = SCRIPT_CONFIG.API_ROUTING_URL;
    if (officialApiRoutingRequest) return officialApiRoutingRequest;
    if (!url || (officialApiRoutingChecked && Date.now() - officialApiRoutingChecked < 300000)) return null;
    officialApiRoutingChecked = Date.now();
    try {
        applyOfficialApiRoutes(GM_getValue(officialApiRoutesStorageKey));
        if (!officialApiRoutes.revision) applyOfficialApiRoutes(GM_getValue('ai-marker-official-api-routes-v2'), true);
        if (!officialApiRoutes.revision) applyOfficialApiRoutes(GM_getValue('ai-marker-official-api-routes'), true);
    } catch (_) { /* 内置线路可用。 */ }
    officialApiRoutingRequest = requestPublicConfiguration(url, 8192).then(value => {
        if (applyOfficialApiRoutes(value)) {
            const { revision, ...official } = officialApiRoutes;
            try { GM_setValue(officialApiRoutesStorageKey, { revision, official }); }
            catch (_) { /* 本页仍可使用当前线路。 */ }
        }
    }).finally(() => { officialApiRoutingRequest = null; });
    return officialApiRoutingRequest;
}

async function retryConfiguration(read) {
    for (const delay of [0, 1000, 3000]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        const value = await read();
        if (value !== undefined) return value;
    }
}

function requestPublicConfiguration(url, maxSize, timeout = 3000) {
    return new Promise(resolve => {
        let request, settled = false;
        const finish = value => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
        };
        const timer = setTimeout(() => { finish(); request?.abort?.(); }, timeout);
        try {
            request = GM_xmlhttpRequest({
                method: 'GET', url, anonymous: true, redirect: 'error', nocache: true, timeout,
                onload(response) {
                    if (response.status !== 200 || (response.finalUrl && response.finalUrl !== url)
                        || typeof response.responseText !== 'string' || response.responseText.length > maxSize) {
                        finish();
                        return;
                    }
                    let value;
                    try { value = JSON.parse(response.responseText); } catch (_) { /* 保留本地配置。 */ }
                    finish(value);
                },
                onerror: () => finish(), ontimeout: () => finish(), onabort: () => finish(),
            });
        } catch (_) { finish(); }
    });
}

const MODEL_RECOMMENDATION_KEYS = ['normal', 'trial', 'unattended', 'dualPrimary', 'dualSecondary', 'dualArbitration'];
const OFFICIAL_MODEL_CACHE = 'ai-marker-official-model-catalog-v1';
const CATALOG_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
let officialModelCatalog = {
    schemaVersion: 1, revision: 0, defaultModelId: 'aimarker-fast', recommendations: {},
    models: [{ id: 'aimarker-fast', name: 'aimarker-fast', vision: true, enabled: true, multiplier: 1, multiplierLabel: '1x' }]
};
let officialModelRequest = null;
let officialModelCheckedAt = null;
let officialModelAccess;

function validModelCatalogLabel(value, limit, optional = false) {
    return (optional && (value === undefined || value === '')) || (typeof value === 'string' && value.trim().length > 0 &&
        value === value.trim() && Array.from(value).length <= limit && !/[\u0000-\u001f\u007f-\u009f]/.test(value));
}

function validateModelWorkflows(workflows, supported, ids) {
    if (!workflows || typeof workflows !== 'object' || Object.keys(workflows).length !== ids.length) return false;
    return ids.every(id => {
        const entry = workflows[id];
        if (typeof entry?.recommended !== 'boolean' || !supported(entry.primary)) return false;
        return id === 'dual' ? supported(entry.secondary) && supported(entry.arbitration) :
            entry.secondary === undefined && entry.arbitration === undefined;
    });
}

function validateCatalogThinkingPayload(payload) {
    if (payload === undefined) return true;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    for (const [key, value] of Object.entries(payload)) {
        if (key === 'reasoning_effort') {
            if (!['none', 'minimal', 'low', 'medium', 'high', 'max'].includes(value)) return false;
        } else if (key === 'thinking') {
            if (!value || typeof value !== 'object' || Array.isArray(value) || !['disabled', 'enabled'].includes(value.type)) return false;
        } else if (key === 'enable_thinking') {
            if (typeof value !== 'boolean') return false;
        } else {
            return false;
        }
    }
    return true;
}

function resolveModelThinkingOption(modelEntry, selectedThinking) {
    const thinking = modelEntry?.thinking;
    if (!thinking || !Array.isArray(thinking.options) || !thinking.options.length) return null;
    const key = typeof selectedThinking === 'string' ? selectedThinking.trim() : '';
    if (key && key !== 'auto' && key !== 'recommended') {
        const byId = thinking.options.find(opt => opt.id === key);
        if (byId) return byId;
        const byEffort = thinking.options.find(opt => opt.payload?.reasoning_effort === key);
        if (byEffort) return byEffort;
        if (key === 'disabled' || key === 'none') {
            const offOpt = thinking.options.find(opt => opt.id === 'off' || opt.payload?.reasoning_effort === 'none' || opt.payload?.thinking?.type === 'disabled');
            if (offOpt) return offOpt;
        }
    }
    return thinking.options.find(opt => opt.id === thinking.default) || thinking.options[0];
}

function isModelInOffPeak(modelEntry, now = new Date()) {
    const op = modelEntry?.offPeak;
    if (!op) return false;
    // Asia/Shanghai = UTC+8 (无夏令时)
    const utcMs = now instanceof Date ? now.getTime() : Number(now);
    if (!Number.isFinite(utcMs)) return false;
    const sh = new Date(utcMs + 8 * 60 * 60 * 1000);
    const day = sh.getUTCDay();
    if (op.weekendAllDay && (day === 0 || day === 6)) return true;
    const mins = sh.getUTCHours() * 60 + sh.getUTCMinutes();
    const parseMin = str => {
        const m = /^(\d{2}):(\d{2})$/.exec(str || '');
        if (!m) return -1;
        return Number(m[1]) * 60 + Number(m[2]);
    };
    return Array.isArray(op.weekdays) && op.weekdays.some(w => {
        const s = parseMin(w.start), e = parseMin(w.end);
        return s >= 0 && e > s && mins >= s && mins < e;
    });
}

function getEffectiveModelMultiplierLabel(modelEntry, now = new Date()) {
    if (!modelEntry) return '';
    if (isModelInOffPeak(modelEntry, now) && modelEntry.offPeak?.multiplierLabel) {
        return modelEntry.offPeak.multiplierLabel;
    }
    return modelEntry.multiplierLabel || '';
}

function defaultModelThinkingValue(modelEntry) {
    if (!modelEntry) return '';
    if (modelEntry.thinking?.default) return 'recommended';
    return modelEntry.defaultReasoning || '';
}

function applyOfficialModelCatalogV2(catalog) {
    const {
        schemaVersion, revision, defaultModelId, pricingStandard, multiplierNote,
        presets, groups, recommendations, workflowTypes, models
    } = catalog || {};
    const currentSchema = officialModelCatalog.schemaVersion || 1;
    if (schemaVersion !== 2 || !Number.isSafeInteger(revision) || revision < 1 ||
        (currentSchema === 2 && revision <= officialModelCatalog.revision) ||
        !validModelCatalogLabel(multiplierNote, 200) || !Array.isArray(models) || !models.length || models.length > 80) return false;
    let validatedPricingStandard;
    if (pricingStandard !== undefined) {
        const { mode, badge, discountRate, discountLabel, showPrices, note } = pricingStandard || {};
        if (!['official_parity', 'discount', 'custom'].includes(mode) ||
            !validModelCatalogLabel(badge, 60) || !validModelCatalogLabel(note, 240) ||
            !validModelCatalogLabel(discountLabel, 40, true) ||
            (showPrices !== undefined && typeof showPrices !== 'boolean') ||
            !Number.isFinite(discountRate) || discountRate <= 0 || discountRate > 10) return false;
        validatedPricingStandard = { mode, badge, discountRate, discountLabel: discountLabel || '', showPrices: Boolean(showPrices), note };
    }
    const groupIds = new Set(['preset']);
    const validatedGroups = [];
    if (Array.isArray(groups)) {
        for (const group of groups) {
            const { id, name, description, enabled } = group || {};
            if (typeof id !== 'string' || !CATALOG_KEY_RE.test(id) || groupIds.has(id) ||
                typeof enabled !== 'boolean' || !validModelCatalogLabel(name, 40) ||
                !validModelCatalogLabel(description, 120, true)) return false;
            groupIds.add(id);
            validatedGroups.push({ id, name, description: description || '', enabled });
        }
    }
    const validated = new Map();
    const thinkingByModel = new Map();
    for (const model of models) {
        const {
            id, name, family, group, brand, description, summary, vision, enabled,
            multiplier, multiplierLabel, badges, offPeakNote, offPeak, pricing, thinking
        } = model || {};
        const desc = description ?? summary;
        if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._/\-]{0,95}$/.test(id) || validated.has(id) ||
            !validModelCatalogLabel(name, 60) || !validModelCatalogLabel(family, 60) ||
            !groupIds.has(group) || typeof brand !== 'string' || !CATALOG_KEY_RE.test(brand) ||
            !validModelCatalogLabel(desc, 200) || !validModelCatalogLabel(multiplierLabel, 30) ||
            !validModelCatalogLabel(offPeakNote, 120, true) ||
            typeof vision !== 'boolean' || typeof enabled !== 'boolean' ||
            !Number.isFinite(multiplier) || multiplier <= 0 || multiplier > 1000) return false;
        let validatedBadges;
        if (badges !== undefined) {
            if (!Array.isArray(badges) || badges.length > 4 || badges.some(b => !validModelCatalogLabel(b, 24))) return false;
            validatedBadges = [...badges];
        }
        let validatedPricing;
        if (pricing !== undefined) {
            const { input, output, offPeak, policy, discountLabel } = pricing || {};
            if (!validModelCatalogLabel(input, 32) || !validModelCatalogLabel(output, 32) ||
                !validModelCatalogLabel(offPeak, 48, true) || !validModelCatalogLabel(policy, 48, true) ||
                !validModelCatalogLabel(discountLabel, 32, true)) return false;
            validatedPricing = { input, output, offPeak: offPeak || '', policy: policy || '', discountLabel: discountLabel || '' };
        }
        let validatedThinking;
        if (thinking !== undefined) {
            const { default: defId, options } = thinking || {};
            if (!Array.isArray(options) || !options.length || options.length > 6) return false;
            const optIds = new Set();
            const validatedOptions = [];
            for (const opt of options) {
                const { id: optId, label, payload, maxOutputTokens } = opt || {};
                if (typeof optId !== 'string' || !CATALOG_KEY_RE.test(optId) || optIds.has(optId) ||
                    !validModelCatalogLabel(label, 24) || !validateCatalogThinkingPayload(payload) ||
                    (maxOutputTokens !== undefined && (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 0 || maxOutputTokens > 131072))) return false;
                optIds.add(optId);
                validatedOptions.push({ id: optId, label, payload: payload ? { ...payload } : undefined, maxOutputTokens: maxOutputTokens || 0 });
            }
            if (!optIds.has(defId)) return false;
            validatedThinking = { default: defId, options: validatedOptions };
            thinkingByModel.set(id, optIds);
        }
        let validatedOffPeak;
        if (offPeak !== undefined) {
            const { timezone, weekdays, weekendAllDay, multiplier: opMult, multiplierLabel: opLabel, badge: opBadge, input: opIn, output: opOut } = offPeak || {};
            if (timezone !== 'Asia/Shanghai' || !Number.isFinite(opMult) || opMult <= 0 || opMult > 1000 ||
                !validModelCatalogLabel(opLabel, 30) || !validModelCatalogLabel(opBadge, 24, true) ||
                !validModelCatalogLabel(opIn, 32, true) || !validModelCatalogLabel(opOut, 32, true) ||
                (weekdays !== undefined && (!Array.isArray(weekdays) || weekdays.length > 6 ||
                    weekdays.some(w => !/^\d{2}:\d{2}$/.test(w?.start || '') || !/^\d{2}:\d{2}$/.test(w?.end || ''))))) return false;
            validatedOffPeak = {
                timezone, weekdays: weekdays ? weekdays.map(w => ({ start: w.start, end: w.end })) : [],
                weekendAllDay: Boolean(weekendAllDay), multiplier: opMult, multiplierLabel: opLabel,
                badge: opBadge || '', input: opIn || '', output: opOut || ''
            };
        }
        validated.set(id, {
            id, name, family, group, brand, description: desc, summary: desc,
            vision, enabled, multiplier, multiplierLabel, badges: validatedBadges,
            offPeakNote: offPeakNote || '', offPeak: validatedOffPeak, pricing: validatedPricing, thinking: validatedThinking,
            defaultReasoning: validatedThinking?.default
        });
    }
    const supported = id => validated.get(id)?.enabled && validated.get(id)?.vision;
    if (!supported(defaultModelId) || !recommendations || Object.keys(recommendations).length !== MODEL_RECOMMENDATION_KEYS.length ||
        MODEL_RECOMMENDATION_KEYS.some(role => !supported(recommendations[role]))) return false;
    if (workflowTypes !== undefined && !validateModelWorkflows(workflowTypes, supported, ['single', 'dual'])) return false;
    const validatedPresets = [];
    if (Array.isArray(presets)) {
        const presetIds = new Set();
        for (const preset of presets) {
            const { id, name, icon, modelId, thinkingId, multiplierLabel: mLabel, badge } = preset || {};
            if (typeof id !== 'string' || !CATALOG_KEY_RE.test(id) || presetIds.has(id) ||
                !validModelCatalogLabel(name, 30) || typeof icon !== 'string' || !CATALOG_KEY_RE.test(icon) ||
                !validModelCatalogLabel(mLabel, 30) || !validModelCatalogLabel(badge, 24, true) ||
                !supported(modelId) || (thinkingId && !thinkingByModel.get(modelId)?.has(thinkingId))) return false;
            presetIds.add(id);
            validatedPresets.push({ id, name, icon, modelId, thinkingId: thinkingId || '', multiplierLabel: mLabel, badge: badge || '' });
        }
    }
    officialModelCatalog = {
        schemaVersion: 2, revision, defaultModelId, pricingStandard: validatedPricingStandard,
        multiplierNote, presets: validatedPresets, groups: validatedGroups,
        recommendations: Object.fromEntries(MODEL_RECOMMENDATION_KEYS.map(role => [role, recommendations[role]])),
        workflowTypes, models: [...validated.values()]
    };
    return true;
}

function applyOfficialModelCatalog(catalog) {
    if (catalog?.schemaVersion === 2) return applyOfficialModelCatalogV2(catalog);
    const { revision, defaultModelId, multiplierNote, recommendations, workflows, workflowTypes, models } = catalog || {};
    if ((officialModelCatalog.schemaVersion || 1) > 1) return false;
    if (!Number.isSafeInteger(revision) || revision <= officialModelCatalog.revision ||
        !validModelCatalogLabel(multiplierNote, 180) || !Array.isArray(models) || !models.length || models.length > 40) return false;
    const validated = new Map();
    for (const model of models) {
        const { id, name, family, summary, vision, enabled, multiplier, multiplierLabel, priceHint, defaultReasoning } = model || {};
        if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._/\-]{0,95}$/.test(id) || validated.has(id) ||
            !validModelCatalogLabel(name, 60) || !validModelCatalogLabel(family, 60) || !validModelCatalogLabel(summary, 150) ||
            !validModelCatalogLabel(multiplierLabel, 30) || !validModelCatalogLabel(priceHint, 40, true) ||
            typeof vision !== 'boolean' || typeof enabled !== 'boolean' ||
            !Number.isFinite(multiplier) || multiplier <= 0 || multiplier > 1000 ||
            (id === 'aimarker-fast' && multiplier !== 1) ||
            (defaultReasoning !== undefined && !['minimal', 'low', 'medium', 'high'].includes(defaultReasoning))) return false;
        validated.set(id, { id, name, family, summary, vision, enabled, multiplier, multiplierLabel, priceHint, defaultReasoning });
    }
    const supported = id => validated.get(id)?.enabled && validated.get(id)?.vision;
    if (!supported(defaultModelId) || !recommendations || Object.keys(recommendations).length !== MODEL_RECOMMENDATION_KEYS.length ||
        MODEL_RECOMMENDATION_KEYS.some(role => !supported(recommendations[role]))) return false;
    if (workflows !== undefined && !validateModelWorkflows(workflows, supported, ['fast', 'normal', 'dual'])) return false;
    if (workflowTypes !== undefined && !validateModelWorkflows(workflowTypes, supported, ['single', 'dual'])) return false;
    officialModelCatalog = {
        schemaVersion: 1, revision, defaultModelId, multiplierNote, recommendations: Object.fromEntries(MODEL_RECOMMENDATION_KEYS.map(role => [role, recommendations[role]])),
        workflows, workflowTypes, models: [...validated.values()]
    };
    return true;
}

function readOfficialModelCache() {
    try { applyOfficialModelCatalog(GM_getValue(OFFICIAL_MODEL_CACHE)); }
    catch (_) { /* 继续使用当前目录。 */ }
    return officialModelCatalog;
}

function refreshOfficialModelCatalog() {
    const url = SCRIPT_CONFIG.API_MODELS_URL;
    if (officialModelRequest) return officialModelRequest;
    if (!url || (officialModelCheckedAt !== null && Date.now() - officialModelCheckedAt < 300000)) return null;
    officialModelCheckedAt = Date.now();
    readOfficialModelCache();
    officialModelRequest = retryConfiguration(async () => {
        const value = await requestPublicConfiguration(url, 65536, 15000);
        readOfficialModelCache();
        if (applyOfficialModelCatalog(value)) {
            try { GM_setValue(OFFICIAL_MODEL_CACHE, officialModelCatalog); }
            catch (_) { /* 本页仍可使用当前目录。 */ }
            return true;
        }
        if (officialModelCatalog.revision > 0 && value?.revision === officialModelCatalog.revision) return true;
    }).finally(() => { officialModelRequest = null; });
    return officialModelRequest;
}

let configurationRefreshStarted = false;
function startConfigurationRefresh() {
    if (configurationRefreshStarted) return;
    configurationRefreshStarted = true;
    const refresh = () => {
        document.getElementById('ai-grading-settings')?.dispatchEvent(new Event('marker-quick-model-refresh'));
        void refreshOfficialModelCatalog();
        if (typeof refreshCloudNotices === 'function') void refreshCloudNotices();
        if (officialModelAccess) void refreshOfficialModelAccess();
        void renderChangelog();
    };
    setInterval(refresh, 30 * 60 * 1000);
    window.addEventListener('online', refresh);
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refresh();
    });
    void refreshOfficialModelCatalog();
    if (typeof refreshCloudNotices === 'function') void refreshCloudNotices();
}

function refreshOfficialModelAccess() {
    const providerName = '5plus1官方';
    const provider = ProviderManager.getProvider(providerName);
    const line = getOfficialApiLine(provider);
    const endpoint = line && getOfficialApiEndpoint(line);
    if (!endpoint || !isTrustedOfficialEndpoint(endpoint)) {
        officialModelAccess = undefined;
        return null;
    }
    const credentials = ProviderManager.getCredentialConfig(providerName);
    const apiKey = credentials.officialAccountId ? markerManagedAccount()?.apiKey : credentials.apiKey;
    if (!apiKey) {
        officialModelAccess = undefined;
        return null;
    }
    const url = new URL('/v1/models', endpoint).href;
    const previous = officialModelAccess;
    const sameCredential = previous?.url === url && previous.apiKey === apiKey;
    if (sameCredential && (previous.request || Date.now() - previous.checkedAt < 300000)) return previous.request;
    const access = { url, apiKey, checkedAt: Date.now(), ids: sameCredential ? previous.ids : undefined };
    officialModelAccess = access;
    access.request = retryConfiguration(() => new Promise(resolve => {
        if (officialModelAccess !== access) return resolve(null);
        let timer, request;
        const finish = ids => { clearTimeout(timer); resolve(ids); };
        timer = setTimeout(() => { finish(); request?.abort?.(); }, 15000);
        try {
            request = GM_xmlhttpRequest({
                method: 'GET', url, anonymous: true, redirect: 'error', timeout: 15000,
                headers: { Authorization: `Bearer ${apiKey}` },
                onload(response) {
                    if (response.status >= 400 && response.status < 500 && response.status !== 408) return finish(null);
                    if (response.status !== 200 || (response.finalUrl && response.finalUrl !== url) ||
                        typeof response.responseText !== 'string' || response.responseText.length > 1048576) return finish();
                    try {
                        const { data } = JSON.parse(response.responseText);
                        if (Array.isArray(data) && data.every(model => typeof model?.id === 'string')) {
                            return finish(new Set(data.map(model => model.id)));
                        }
                    } catch (_) { /* 维持本次连接已确认的可用模型。 */ }
                    finish();
                },
                onerror: () => finish(), ontimeout: () => finish(), onabort: () => finish()
            });
        } catch (_) { finish(); }
    })).then(ids => {
        if (ids) access.ids = ids;
    }).finally(() => { access.request = null; });
    return access.request;
}

function quickModelChoices(providerName) {
    const provider = ProviderManager.getProvider(providerName);
    const official = providerName === '5plus1官方' && isOfficialModelProvider(provider);
    if (official) {
        const catalog = readOfficialModelCache();
        void refreshOfficialModelCatalog();
        void refreshOfficialModelAccess();
        const permission = officialModelAccess?.ids;
        return { official, catalog, permission, checkingPermission: Boolean(officialModelAccess?.request && !permission),
            models: catalog.models.filter(model => model.enabled && model.vision && (!permission || permission.has(model.id))) };
    }
    return { official: false, models: Object.entries(provider?.models || {}).map(([id, info]) => ({ id, name: info?.label || id })) };
}

function builtinWorkflowType(workflow) {
    if (!workflow?.isBuiltin) return null;
    if (workflow.dualEval?.enabled) return workflow.id === 'dual' ? 'dual' : null;
    return workflow.id === 'fast' || workflow.id === 'normal' ? 'single' : null;
}

function catalogWorkflowType(catalog, type) {
    if (!catalog || !type) return null;
    return catalog.workflowTypes?.[type] || catalog.workflows?.[type === 'single' ? 'fast' : type];
}

function getGradingModelChoice(workflow, preferences, mode, role) {
    const original = role === 'primary' ? workflow?.model : workflow?.dualEval?.[role];
    if (!original?.provider) return null;
    const choices = quickModelChoices(original.provider);
    const { catalog, models } = choices;
    const recommendationKey = workflow.dualEval?.enabled ? {
        primary: 'dualPrimary', secondary: 'dualSecondary', arbitration: 'dualArbitration'
    }[role] : mode;
    const workflowType = builtinWorkflowType(workflow);
    const workflowRecommendation = catalogWorkflowType(catalog, workflowType)?.[role];
    const preferredRecommendation = workflowRecommendation || catalog?.recommendations[recommendationKey] || catalog?.defaultModelId;
    const recommended = [preferredRecommendation, catalog?.defaultModelId].find(id => models.some(model => model.id === id))
        || (choices.official ? models[0]?.id : undefined);
    const byWorkflow = preferences?.byWorkflow || {};
    const workflowPreferences = Object.hasOwn(byWorkflow, workflow.id) ? byWorkflow[workflow.id] :
        (preferences?.workflowId === workflow.id ? preferences : null);
    const selected = !original.explicit && workflowPreferences?.[role]?.provider === original.provider ? workflowPreferences[role].model : null;
    const preferred = selected ? models.find(model => model.id === selected) : null;
    const originalCatalogModel = catalog?.models.find(model => model.id === original.model);
    const permissionFallback = choices.permission && !choices.permission.has(selected || original.model);
    const fallback = !!(choices.official && (permissionFallback || (selected && !preferred) ||
        (originalCatalogModel && !originalCatalogModel.enabled) || (original.explicit && !originalCatalogModel)));
    // Preserve the configured model in presets that used the original normal workflow.
    const followsRecommendation = workflowType !== 'single' || workflow.id !== 'normal';
    const defaults = followsRecommendation && workflowRecommendation
        ? Object.values(WorkflowManager._getDefault().workflows).find(entry => entry.id === workflow.id) : null;
    const defaultModel = role === 'primary' ? defaults?.model : defaults?.dualEval?.[role];
    const useRecommendation = !original.explicit && workflowRecommendation && original.model !== recommended && original.model === defaultModel?.model;
    const effective = preferred || ((fallback || useRecommendation) ? models.find(model => model.id === recommended) : null);
    const model = !effective ? original : { ...original, model: effective.id,
        reasoningEffort: effective.id === original.model ? original.reasoningEffort || defaultModelThinkingValue(effective) : defaultModelThinkingValue(effective) };
    return { ...choices, original, model, recommended, fallback, permissionFallback };
}

function getOfficialApiLine(provider) {
    if (typeof provider?.endpointLine === 'string' && provider.endpointLine
        && isTrustedOfficialEndpoint(provider.endpoint)) return provider.endpointLine;
    const endpoint = provider?.endpoint;
    if (endpoint === SCRIPT_CONFIG.DEFAULT_ENDPOINT) return 'default';
    return officialApiRoutes.endpoints.find(line => line.endpoint === endpoint)?.id
        || builtInOfficialEndpoints.find(line => line.endpoint === endpoint)?.id || '';
}

function isOfficialModelProvider(provider) {
    return !!getOfficialApiLine(provider);
}

function resolveOfficialApiLine(id, routes = officialApiRoutes) {
    return routes.endpoints.find(line => line.id === id)
        || routes.endpoints.find(line => line.id === routes.defaultEndpointId);
}

function getOfficialApiEndpoint(id) {
    return resolveOfficialApiLine(id).endpoint;
}

function getOfficialApiFallback(line, routes) {
    const fallbackId = routes.fallbackEndpointId === line.id ? routes.defaultEndpointId : routes.fallbackEndpointId;
    return routes.endpoints.find(entry => entry.id === fallbackId && entry.id !== line.id);
}

const OFFICIAL_ROUTE_TEST_TIMEOUTS_MS = [15_000, 30_000, 60_000, 120_000, 240_000];
const OFFICIAL_ROUTE_TEST_RETRY_DELAY_MS = 1_000;

function checkOfficialApiConnection(endpoint, apiKey, signal, timeoutMs) {
    return new Promise(resolve => {
        if (signal?.aborted) { resolve('cancelled'); return; }
        let request, settled = false;
        const finish = reason => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
            resolve(reason);
        };
        const stop = reason => {
            finish(reason);
            request?.abort();
        };
        const cancel = () => stop('cancelled');
        const timer = setTimeout(() => stop('timeout'), timeoutMs);
        signal?.addEventListener('abort', cancel, { once: true });
        try {
            request = GM_xmlhttpRequest({
                method: 'POST', url: endpoint, anonymous: true, redirect: 'error', timeout: timeoutMs,
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
                data: JSON.stringify({ model: SCRIPT_CONFIG.DEFAULT_MODEL, messages: [{ role: 'user', content: '回复：收到' }], max_tokens: 5 }),
                onload(response) {
                    if (response.finalUrl && response.finalUrl !== endpoint) { finish('network'); return; }
                    const status = Number(response.status);
                    let data;
                    try { data = JSON.parse(response.responseText); } catch (_) { /* 上游可能返回网页。 */ }
                    const errorCode = String(data?.error?.code || data?.error?.type || '');
                    if (status >= 200 && status < 300) finish(data?.choices?.[0]?.message && !data.error ? 'connected' : 'network');
                    else if (isBillingLimitError(status, errorCode)) finish('balance');
                    else if (status === 401 || (status === 403 && data?.error)) finish('invalid');
                    else if (status === 408 || status === 504) finish('timeout');
                    else if (isTrustedOfficialEndpoint(endpoint) && isOfficialAuthOutage(response, data)) finish('route-unavailable');
                    else if (status === 429 || (status >= 500 && status < 600)) finish('busy');
                    else if (!status || status === 403) finish('network');
                    else finish('service');
                },
                onerror: () => finish('network'),
                ontimeout: () => finish('timeout'),
                onabort: () => finish(signal?.aborted ? 'cancelled' : 'network'),
            });
        } catch (_) { finish('network'); }
    });
}

async function verifyOfficialApiKey(apiKey, { endpoint, line, signal, onRetry, onFallback } = {}) {
    await refreshOfficialApiRoutes();
    const selection = line || getOfficialApiLine({ endpoint }) || 'default';
    const routes = officialApiRoutes;
    const cooldowns = officialRouteCooldowns;
    const preferred = resolveOfficialApiLine(selection, routes);
    const verify = async (target, timeoutMs) => {
        const reason = await checkOfficialApiConnection(target.endpoint, apiKey, signal, timeoutMs);
        if (reason === 'route-unavailable') {
            markOfficialRouteUnavailable(cooldowns, target);
            return { success: false, reason: 'busy', routeUnavailable: true };
        }
        return reason === 'connected' ? { success: true, endpoint: target.endpoint, line: target.id,
            selection: routes.endpoints.some(entry => entry.id === selection) ? selection : 'default',
            preferred: preferred.id, revision: routes.revision } : { success: false, reason };
    };
    const transientReasons = ['busy', 'timeout', 'network'];
    const failures = new Set();
    const fallback = getOfficialApiFallback(preferred, routes);
    let target = preferred;
    let consecutiveNetworkErrors = 0;
    for (const [attempt, timeoutMs] of OFFICIAL_ROUTE_TEST_TIMEOUTS_MS.entries()) {
        const result = await verify(target, timeoutMs);
        if (!transientReasons.includes(result.reason)) return result;
        failures.add(result.reason);
        if (result.routeUnavailable) break;
        if (result.reason === 'network' && target === fallback) break;
        if (attempt === OFFICIAL_ROUTE_TEST_TIMEOUTS_MS.length - 1) break;
        consecutiveNetworkErrors = result.reason === 'network' ? consecutiveNetworkErrors + 1 : 0;
        if (fallback && target === preferred && consecutiveNetworkErrors >= 2) {
            target = fallback;
            onFallback?.();
            continue;
        }
        onRetry?.();
        try {
            await abortableGradingDelay(OFFICIAL_ROUTE_TEST_RETRY_DELAY_MS * 2 ** attempt, signal);
        } catch (_) {
            return { success: false, reason: 'cancelled' };
        }
    }
    if (signal?.aborted) return { success: false, reason: 'cancelled' };
    if (fallback && target === preferred) {
        onFallback?.();
        const result = await verify(fallback, OFFICIAL_ROUTE_TEST_TIMEOUTS_MS[1]);
        if (!transientReasons.includes(result.reason)) return result;
        failures.add(result.reason);
    }
    return { success: false, reason: transientReasons.find(reason => failures.has(reason)) };
}

function rememberVerifiedOfficialRoute(result) {
    if (!result.success || result.revision !== officialApiRoutes.revision) return;
    officialRouteCooldowns.delete(result.endpoint);
    officialApiFallback = result.line === result.preferred ? null
        : { preferred: result.preferred, line: result.line, expires: Date.now() + 300000 };
}

function isProviderDataValid(data) {
    const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
    return record(data?.providers) && Object.values(data.providers).every(provider => record(provider) &&
        (provider.models === undefined || record(provider.models)));
}

function isWorkflowDataValid(data) {
    const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
    return record(data?.workflows) && Object.values(data.workflows).every(record);
}

// ========== 供应商管理器 ==========
const ProviderManager = {
    data: null,
    init() {
        this._writeDisabled = false;
        this._storageBaseline = null;
        if (typeof configurationImportRecoveryBlocked !== 'undefined' && configurationImportRecoveryBlocked) { this._enterReadOnly(null); return; }
        let raw = null;
        try {
            raw = GM_getValue('ai-grading-providers-v2');
        } catch (e) {
            console.error('❌ ProviderManager init 读取失败，进入只读降级:', e);
            this._enterReadOnly(null);
            return;
        }
        if (raw) {
            try {
                this.data = JSON.parse(raw);
                if (!isProviderDataValid(this.data)) throw new Error('供应商数据格式不正确');
                this._storageBaseline = JSON.parse(raw);
            } catch (e) {
                // 解析失败：救原始字节 + 只读降级，绝不覆写清空（#293）
                this._enterReadOnly(raw, e);
                return;
            }
            // 迁移隔离（#293）：失败保留已加载数据
            try {
                this._migrateProviders();
            } catch (e) {
                console.error('[providers] 迁移失败（保留原数据继续）:', e);
            }
        } else {
            // 尝试迁移旧格式
            try {
                const oldSaved = GM_getValue('ai-grading-providers');
                this.data = oldSaved ? this._migrateFromV1(JSON.parse(oldSaved)) : this._getDefault();
                this._migrateProviders();
            } catch (e) {
                this._enterReadOnly(null, e);
                return;
            }
            saveInitialConfiguration(this, '供应商');
        }
    },
    // 只读降级（#293）：禁止保存覆写；原始字节存 rescue 键供恢复
    _enterReadOnly(raw, err) {
        if (err) console.error('❌ ProviderManager 数据解析失败，进入只读降级:', err);
        try { if (raw != null) GM_setValue('ai-grading-providers-v2-rescue', String(raw)); } catch (_) {}
        this.data = this._getDefault();
        this._degradedBase = JSON.parse(JSON.stringify(this.data));
        this._writeDisabled = true;
    },
    _migrateProviders() {
        let changed = false;
        const defaults = this._getDefault();

        // 确保内置供应商存在且模型正确
        for (const [name, defaultProvider] of Object.entries(defaults.providers)) {
            if (!defaultProvider.isBuiltin) continue;

            let provider = this.data.providers[name];
            if (!provider) {
                // 内置供应商不存在，添加它
                this.data.providers[name] = { ...defaultProvider };
                changed = true;
                console.log(`[ProviderManager] 添加内置供应商 "${name}"`);
                continue;
            }

            if (!provider.models || typeof provider.models !== 'object' || Array.isArray(provider.models)) {
                provider.models = {};
                changed = true;
            }
            if (name === '5plus1官方' && isOfficialModelProvider(provider) && provider.models['deepseek-fast']) {
                delete provider.models['deepseek-fast'];
                if (this.data.activeProvider === name && this.data.activeModel === 'deepseek-fast') this.data.activeModel = 'deepseek-flash';
                changed = true;
            }
            // 确保内置模型存在
            for (const [modelId, modelInfo] of Object.entries(defaultProvider.models)) {
                if (!provider.models[modelId]) {
                    provider.models[modelId] = { ...modelInfo };
                    changed = true;
                    console.log(`[ProviderManager] 添加内置模型 "${modelId}" 到供应商 "${name}"`);
                } else {
                    // 确保内置模型的 isBuiltin 标记正确
                    if (modelInfo.isBuiltin && !provider.models[modelId].isBuiltin) {
                        provider.models[modelId].isBuiltin = true;
                        changed = true;
                    }
                }
            }

            // 确保供应商的 isBuiltin 标记正确
            if (defaultProvider.isBuiltin && !provider.isBuiltin) {
                provider.isBuiltin = true;
                changed = true;
            }
        }

        if (changed) {
            saveInitialConfiguration(this, '供应商');
        }
    },
    _getDefault() {
        return {
            providers: {
                "5plus1官方": {
                    endpoint: SCRIPT_CONFIG.DEFAULT_ENDPOINT,
                    apiKey: "",
                    models: {
                        "aimarker-fast": { label: "快速批改", tags: ["轻量", "推荐"], isBuiltin: true },
                        "deepseek-flash": { label: "DeepSeek Flash", tags: ["快速", "内置"], isBuiltin: true },
                        "aimarker-pro": { label: "高精度批改", tags: ["专业", "推荐"], isBuiltin: true }
                    },
                    isBuiltin: true
                },
                "OpenAI兼容": {
                    endpoint: "https://api.openai.com/v1/chat/completions",
                    apiKey: "",
                    models: {
                        "gpt-4o": { label: "GPT-4o", tags: ["专业"] },
                        "gpt-4o-mini": { label: "GPT-4o Mini", tags: ["轻量"] }
                    }
                }
            },
            activeProvider: "5plus1官方",
            activeModel: "aimarker-fast"
        };
    },
    _migrateFromV1(oldData) {
        const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
        if (!record(oldData?.list) || Object.values(oldData.list).some(value => !record(value))) throw new Error('旧供应商数据格式不正确');
        const newData = this._getDefault();
        if (Object.hasOwn(oldData.list, '火山引擎')) {
            newData.providers['火山引擎'] = {
                endpoint: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
                apiKey: '',
                models: {
                    'doubao-seed-2-0-lite-260428': { label: '豆包 Seed Lite', tags: ['轻量'] },
                    'doubao-seed-2-0-pro-260215': { label: '豆包 Seed Pro', tags: ['专业'] },
                },
            };
        }
        if (oldData.list) {
            for (const [name, config] of Object.entries(oldData.list)) {
                if (!newData.providers[name]) {
                    newData.providers[name] = {
                        endpoint: config.endpoint || '',
                        apiKey: config.apiKey || '',
                        models: {}
                    };
                }
                newData.providers[name].endpoint = config.endpoint || newData.providers[name].endpoint;
                newData.providers[name].apiKey = config.apiKey || '';
                if (config.model) {
                    newData.providers[name].models[config.model] = { label: config.model, tags: [] };
                }
            }
        }
        if (oldData.active && newData.providers[oldData.active]) {
            newData.activeProvider = oldData.active;
            const provider = newData.providers[oldData.active];
            const modelKeys = Object.keys(provider.models);
            newData.activeModel = oldData.list?.[oldData.active]?.model || modelKeys[0] || '';
        }
        console.log('[ProviderManager] 已从 v1 格式迁移');
        return newData;
    },
    save() {
        if (typeof configurationImportRecoveryBlocked !== 'undefined' && configurationImportRecoveryBlocked) return false;
        if (this._writeDisabled) {
            // 惰性探活：读取恢复后合并原数据与保护期编辑（与 preset 对齐）。
            try {
                const probe = GM_getValue('ai-grading-providers-v2');
                const recovered = probe ? JSON.parse(probe) : null;
                if (isProviderDataValid(recovered)) {
                    this._storageBaseline = JSON.parse(probe);
                    this.data = mergeRecoveredData(recovered, this.data, this._degradedBase);
                    this._writeDisabled = false;
                    if (typeof showToast === 'function') showToast('供应商配置存储已恢复，请再次点击保存');
                    return false;
                }
            } catch (_) { /* 维持降级 */ }
            console.error('[providers] 存储处于只读降级，跳过保存以保护原数据（#293）');
            if (typeof showToast === 'function') showToast('⚠️ 供应商配置存储异常：本次修改未保存（原数据已保护）');
            return false;
        }
        return saveConfigurationEdits(this, 'ai-grading-providers-v2', '供应商', isProviderDataValid, ['activeProvider', 'activeModel']);
    },
    getProvider(name) {
        return Object.prototype.hasOwnProperty.call(this.data.providers, name) ? this.data.providers[name] : null;
    },
    saveOfficialConnection(endpoint, apiKey) {
        const provider = this.getProvider('5plus1官方');
        if (!provider) return false;
        const previous = { endpoint: provider.endpoint, endpointLine: provider.endpointLine, apiKey: provider.apiKey };
        const endpointLine = endpoint === 'default' || officialApiRoutes.endpoints.some(line => line.id === endpoint)
            ? endpoint : getOfficialApiLine({ endpoint });
        if (endpointLine !== 'default' && !officialApiRoutes.endpoints.some(line => line.id === endpointLine)) return false;
        const connection = { endpoint: getOfficialApiEndpoint(endpointLine), endpointLine, apiKey: apiKey ?? previous.apiKey };
        Object.assign(provider, connection);
        try {
            if (this.save() !== false) { resetOfficialRouteHealth(); return true; }
        } catch (_) { /* 保留已保存的连接。 */ }
        const current = this.getProvider('5plus1官方');
        const saved = current === provider ? previous : this._storageBaseline?.providers?.['5plus1官方'] || previous;
        if (current?.endpoint === connection.endpoint) current.endpoint = saved.endpoint;
        if (current?.endpointLine === connection.endpointLine) {
            if (saved.endpointLine) current.endpointLine = saved.endpointLine;
            else delete current.endpointLine;
        }
        if (apiKey !== undefined && current?.apiKey === connection.apiKey) current.apiKey = saved.apiKey;
        return false;
    },
    getCurrentProvider() {
        return this.data.providers[this.data.activeProvider] || {};
    },
    getCurrentModel() {
        const provider = this.getCurrentProvider();
        return provider.models?.[this.data.activeModel] || {};
    },
    getCurrentEndpoint() {
        const provider = this.getCurrentProvider();
        const line = this.data.activeProvider === '5plus1官方' ? getOfficialApiLine(provider) : '';
        return line ? getOfficialApiEndpoint(line) : provider.endpoint || SCRIPT_CONFIG.DEFAULT_ENDPOINT;
    },
    getCurrentApiKey() {
        return this.getCurrentProvider().apiKey || '';
    },
    getCredentialConfig(providerName) {
        const provider = this.getProvider(providerName);
        const account = providerName === '5plus1官方' && getOfficialApiLine(provider) &&
            typeof markerManagedAccount === 'function' ? markerManagedAccount() : null;
        return account ? { apiKey: '', officialAccountId: account.accountId } : { apiKey: provider?.apiKey || '' };
    },
    hasApiKey(providerName) {
        const credentials = this.getCredentialConfig(providerName);
        return Boolean(credentials.apiKey || credentials.officialAccountId);
    },
    getCurrentModelId() {
        return this.data.activeModel || '';
    },
    // 获取完整调用配置
    getCallConfig(providerName, modelId) {
        const provider = this.getProvider(providerName);
        if (!provider || !modelId) return null;
        const officialApiLine = providerName === '5plus1官方' ? getOfficialApiLine(provider) : '';
        const catalogModel = officialApiLine && readOfficialModelCache().models.find(model => model.id === modelId);
        if (catalogModel ? !catalogModel.enabled : !Object.hasOwn(provider.models || {}, modelId)) return null;
        return {
            provider: providerName,
            endpoint: officialApiLine ? getOfficialApiEndpoint(officialApiLine) : provider.endpoint,
            officialApiLine,
            ...this.getCredentialConfig(providerName),
            model: modelId
        };
    },
    // 添加供应商
    addProvider(name, config) {
        this.data.providers[name] = {
            endpoint: config.endpoint || '',
            apiKey: config.apiKey || '',
            models: config.models || {}
        };
        return this.save();
    },
    // 删除供应商
    deleteProvider(name) {
        const provider = this.data.providers[name];
        if (!provider) return false;
        if (provider.isBuiltin) {
            console.warn('⚠️ 不能删除内置供应商');
            return false;
        }
        if (Object.keys(this.data.providers).length <= 1) return false;
        delete this.data.providers[name];
        if (this.data.activeProvider === name) {
            this.data.activeProvider = Object.keys(this.data.providers)[0];
            const provider = this.getCurrentProvider();
            const modelKeys = Object.keys(provider.models || {});
            this.data.activeModel = modelKeys[0] || '';
        }
        return this.save();
    },
    // 添加模型
    addModel(providerName, modelId, label, tags) {
        const provider = this.data.providers[providerName];
        if (!provider) return false;
        provider.models[modelId] = { label: label || modelId, tags: tags || [] };
        return this.save();
    },
    // 删除模型
    deleteModel(providerName, modelId) {
        const provider = this.data.providers[providerName];
        if (!provider || !provider.models[modelId]) return false;
        // 内置模型不允许删除
        if (provider.models[modelId].isBuiltin) {
            console.warn('⚠️ 不能删除内置模型');
            return false;
        }
        if (Object.keys(provider.models).length <= 1) return false;
        delete provider.models[modelId];
        if (this.data.activeProvider === providerName && this.data.activeModel === modelId) {
            this.data.activeModel = Object.keys(provider.models)[0] || '';
        }
        return this.save();
    },
    // 设置当前活跃
    setActive(providerName, modelId) {
        if (this.data.providers[providerName]) {
            this.data.activeProvider = providerName;
            if (modelId && this.data.providers[providerName].models[modelId]) {
                this.data.activeModel = modelId;
            }
            return this.save();
        }
    }
};
ProviderManager.init();

// ========== 工作流管理器 ==========
const WorkflowManager = {
    data: null,
    init() {
        this._writeDisabled = false;
        this._storageBaseline = null;
        if (typeof configurationImportRecoveryBlocked !== 'undefined' && configurationImportRecoveryBlocked) { this._enterReadOnly(null); return; }
        let raw = null;
        try {
            raw = GM_getValue('ai-grading-workflows');
        } catch (e) {
            console.error('❌ WorkflowManager init 读取失败，进入只读降级:', e);
            this._enterReadOnly(null);
            return;
        }
        if (raw) {
            try {
                this.data = JSON.parse(raw);
                if (!isWorkflowDataValid(this.data)) throw new Error('工作流数据格式不正确');
                this._storageBaseline = JSON.parse(raw);
            } catch (e) {
                this._enterReadOnly(raw, e);
                return;
            }
            try {
                this._migrateWorkflows();
            } catch (e) {
                console.error('[workflows] 迁移失败（保留原数据继续）:', e);
            }
        } else {
            this.data = this._getDefault();
            saveInitialConfiguration(this, '工作流');
        }
    },
    // 只读降级（#293）：禁止保存覆写；原始字节存 rescue 键供恢复
    _enterReadOnly(raw, err) {
        if (err) console.error('❌ WorkflowManager 数据解析失败，进入只读降级:', err);
        try { if (raw != null) GM_setValue('ai-grading-workflows-rescue', String(raw)); } catch (_) {}
        this.data = this._getDefault();
        this._degradedBase = JSON.parse(JSON.stringify(this.data));
        this._writeDisabled = true;
    },
    _migrateWorkflows(providerMap = ProviderManager.data.providers) {
        let changed = false;
        const defaults = this._getDefault();
        const currentVersion = SCRIPT_CONFIG.VERSION;
        const lastMigratedVersion = this.data._migratedVersion || '';

        // 仅在版本升级时重置内置工作流的模型配置，避免覆盖用户手动修改
        const shouldMigrateDefaults = lastMigratedVersion !== currentVersion;

        for (const [name, wf] of Object.entries(defaults.workflows)) {
            if (!this.data.workflows[name]) { this.data.workflows[name] = wf; changed = true; }
        }
        for (const [name, wf] of Object.entries(this.data.workflows)) {
            for (const model of [wf.model, wf.dualEval?.secondary, wf.dualEval?.arbitration]) {
                if (model?.provider === '5plus1官方' && model.model === 'deepseek-fast' &&
                    isOfficialModelProvider(providerMap[model.provider])) {
                    model.model = 'deepseek-flash';
                    changed = true;
                }
            }
            if (wf.isBuiltin && defaults.workflows[name]) {
                const defaultWf = defaults.workflows[name];
                // 迁移 reasoningEffort 字段（始终执行，因为旧数据可能缺少此字段）
                if (wf.model && defaultWf.model && wf.model.reasoningEffort === undefined) {
                    wf.model.reasoningEffort = defaultWf.model.reasoningEffort || '';
                    changed = true;
                }
                // 仅在版本升级时补充缺失字段，不覆盖用户已修改的配置
                if (shouldMigrateDefaults) {
                    // 模型配置：仅补充缺失字段，不整体替换（用户可自定义 provider/model）
                    if (wf.model && defaultWf.model) {
                        for (const k of Object.keys(defaultWf.model)) {
                            if (wf.model[k] === undefined) {
                                wf.model[k] = defaultWf.model[k];
                                changed = true;
                            }
                        }
                    }
                    // 双评配置：仅补充新增字段，不覆盖用户已修改的值（如 threshold）
                    if (defaultWf.dualEval && wf.dualEval) {
                        for (const key of Object.keys(defaultWf.dualEval)) {
                            if (wf.dualEval[key] === undefined) {
                                wf.dualEval[key] = defaultWf.dualEval[key];
                                changed = true;
                            }
                        }
                        // secondary/arbitration 子对象：只填缺失字段，不整体替换
                        for (const subKey of ['secondary', 'arbitration']) {
                            if (defaultWf.dualEval[subKey] && wf.dualEval[subKey]) {
                                for (const k of Object.keys(defaultWf.dualEval[subKey])) {
                                    if (wf.dualEval[subKey][k] === undefined) {
                                        wf.dualEval[subKey][k] = defaultWf.dualEval[subKey][k];
                                        changed = true;
                                    }
                                }
                            } else if (defaultWf.dualEval[subKey] && !wf.dualEval[subKey]) {
                                wf.dualEval[subKey] = defaultWf.dualEval[subKey];
                                changed = true;
                            }
                        }
                    } else if (defaultWf.dualEval && !wf.dualEval) {
                        wf.dualEval = defaultWf.dualEval;
                        changed = true;
                    }
                }
            }
        }
        if (changed || shouldMigrateDefaults) {
            this.data._migratedVersion = currentVersion;
            console.log('[WorkflowManager] 已迁移内置工作流配置');
            saveInitialConfiguration(this, '工作流');
        }
    },
    _getDefault() {
        return {
            workflows: {
                "快速批改(推荐)": {
                    id: "fast",
                    description: "快速低价，适合大多数题型",
                    model: { provider: "5plus1官方", model: "aimarker-fast", reasoningEffort: "minimal" },
                    dualEval: null,
                    isBuiltin: true
                },
                "普通批改": {
                    id: "normal",
                    description: "响应速度较慢，消耗额度相对较高，准确度较高",
                    model: { provider: "5plus1官方", model: "aimarker-pro", reasoningEffort: "" },
                    dualEval: null,
                    isBuiltin: true
                },
                "双评模式(高精度)": {
                    id: "dual",
                    description: "兼顾准确度、速度与价格",
                    model: { provider: "5plus1官方", model: "aimarker-fast", reasoningEffort: "minimal" },
                    dualEval: {
                        enabled: true,
                        secondary: { provider: "5plus1官方", model: "aimarker-fast", reasoningEffort: "minimal" },
                        arbitration: { provider: "5plus1官方", model: "aimarker-pro", reasoningEffort: "" },
                        threshold: 2,
                        mergeMode: "round"
                    },
                    isBuiltin: true
                }
            },
            activeWorkflow: "fast"
        };
    },
    save() {
        if (typeof configurationImportRecoveryBlocked !== 'undefined' && configurationImportRecoveryBlocked) return false;
        if (this._writeDisabled) {
            // 惰性探活：读取恢复后合并原数据与保护期编辑（与 preset 对齐）。
            try {
                const probe = GM_getValue('ai-grading-workflows');
                const recovered = probe ? JSON.parse(probe) : null;
                if (isWorkflowDataValid(recovered)) {
                    this._storageBaseline = JSON.parse(probe);
                    this.data = mergeRecoveredData(recovered, this.data, this._degradedBase);
                    this._writeDisabled = false;
                    if (typeof showToast === 'function') showToast('工作流配置存储已恢复，请再次点击保存');
                    return false;
                }
            } catch (_) { /* 维持降级 */ }
            console.error('[workflows] 存储处于只读降级，跳过保存以保护原数据（#293）');
            if (typeof showToast === 'function') showToast('⚠️ 工作流配置存储异常：本次修改未保存（原数据已保护）');
            return false;
        }
        return saveConfigurationEdits(this, 'ai-grading-workflows', '工作流', isWorkflowDataValid, ['activeWorkflow']);
    },
    getWorkflow(id) {
        // 按 id 查找
        for (const [name, wf] of Object.entries(this.data.workflows)) {
            if (wf.id === id) return { ...wf, name };
        }
        // 按名称查找（兼容）
        if (this.data.workflows[id]) {
            return { ...this.data.workflows[id], name: id };
        }
        return null;
    },
    getActiveWorkflow() {
        return this.getWorkflow(this.data.activeWorkflow) || this.getWorkflow('fast');
    },
    getWorkflowModelConfig(workflowId, wf = this.getWorkflow(workflowId)) {
        if (!wf || !wf.model) return null;
        const callConfig = ProviderManager.getCallConfig(wf.model.provider, wf.model.model);
        if (callConfig && wf.model.reasoningEffort) {
            callConfig.reasoningEffort = wf.model.reasoningEffort;
        }
        if (callConfig) {
            callConfig.outputLimitEnabled = wf.outputLimitEnabled !== false;
            callConfig.maxOutputTokens = wf.maxOutputTokens || 2048;
        }
        return callConfig;
    },
    setActive(id) {
        this.data.activeWorkflow = id;
        return this.save();
    },
    addWorkflow(name, config) {
        this.data.workflows[name] = {
            id: config.id || name.toLowerCase().replace(/\s+/g, '-'),
            description: config.description || '',
            model: config.model || { provider: "", model: "", reasoningEffort: "" },
            dualEval: config.dualEval || null,
            isBuiltin: false
        };
        return this.save();
    },
    updateWorkflow(name, config) {
        if (!Object.hasOwn(this.data.workflows, name)) return false;
        const previous = this.data.workflows[name];
        const next = { ...previous, ...config };
        this.data.workflows[name] = next;
        try {
            if (this.save() === true) return true;
        } catch (error) {
            if (this.data.workflows[name] === next) this.data.workflows[name] = previous;
            throw error;
        }
        if (this.data.workflows[name] === next) this.data.workflows[name] = previous;
        return false;
    },
    deleteWorkflow(name) {
        const wf = this.data.workflows[name];
        if (!wf || wf.isBuiltin) return false;
        delete this.data.workflows[name];
        if (this.data.activeWorkflow === (wf.id || name)) {
            this.data.activeWorkflow = 'fast';
        }
        return this.save();
    },
    // 获取所有工作流列表
    getAll() {
        return Object.entries(this.data.workflows).map(([name, wf]) => ({
            ...wf, name
        }));
    }
};
WorkflowManager.init();

// ========== 废图闸（工单①：图片进 AI 请求前的尺寸护栏）==========
// 实测事故：取图链把 942×4 的裁剪残片发给 API，触发
// 「Image dimensions are too small. Minimum allowed dimension: 14 pixels」整单 400 暂停。
// 规则：宽或高 <15px（API 地板 14px +1 安全边距）或极端比例 >100:1 的图片按废图剔除；
// 无法解析尺寸（未知格式）不误杀，按可用保留（合法长条题块图比例远低于 100:1）。
// 剔除后无图 = 显式失败（宁可不取，绝不让 AI 对空图盲评）。
function probeImageDimensions(data) {
    try {
        if (typeof data !== 'string' || !data) return null;
        let b64 = data;
        if (b64.slice(0, 5) === 'data:') {
            const comma = b64.indexOf(',');
            if (comma === -1) return null;
            b64 = b64.slice(comma + 1);
        }
        if (typeof atob !== 'function') return null;
        const bin = atob(b64);
        const b = i => bin.charCodeAt(i) & 0xff;
        const be16 = i => (b(i) << 8) | b(i + 1);
        const be32 = i => (((b(i) << 24) >>> 0) + (b(i + 1) << 16) + (b(i + 2) << 8) + b(i + 3)) >>> 0;
        // PNG：签名 8 字节，IHDR 宽/高在偏移 16..23（大端 32 位）
        if (bin.length >= 24 && b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) {
            return { width: be32(16), height: be32(20) };
        }
        // GIF：'GIF8'，宽/高在偏移 6..9（小端 16 位）
        if (bin.length >= 10 && b(0) === 0x47 && b(1) === 0x49 && b(2) === 0x46) {
            return { width: b(6) | (b(7) << 8), height: b(8) | (b(9) << 8) };
        }
        // JPEG：扫描 SOF 段取宽高
        if (bin.length >= 4 && b(0) === 0xff && b(1) === 0xd8) {
            let i = 2;
            while (i + 9 < bin.length) {
                if (b(i) !== 0xff) { i++; continue; }
                const marker = b(i + 1);
                if (marker === 0xff) { i++; continue; }
                if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
                if (marker === 0xd9 || marker === 0xda) break;
                const segLen = be16(i + 2);
                // SOF0..SOF15（DHT/JPG/DAC 除外）：段内偏移 5..8 为高×宽（大端 16 位）
                if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                    return { width: be16(i + 7), height: be16(i + 5) };
                }
                if (segLen < 2) break;
                i += 2 + segLen;
            }
            return null;
        }
        // WebP：RIFF....WEBP + VP8 / VP8L / VP8X 三种头
        if (bin.length >= 30 && b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 &&
            b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) {
            const four = bin.slice(12, 16);
            if (four === 'VP8X') {
                return { width: 1 + (b(24) | (b(25) << 8) | (b(26) << 16)), height: 1 + (b(27) | (b(28) << 8) | (b(29) << 16)) };
            }
            if (four === 'VP8 ') {
                return { width: (b(26) | (b(27) << 8)) & 0x3fff, height: (b(28) | (b(29) << 8)) & 0x3fff };
            }
            if (four === 'VP8L') {
                const bits = (b(21) | (b(22) << 8) | (b(23) << 16) | (b(24) << 24)) >>> 0;
                return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
            }
            return null;
        }
        return null;
    } catch (e) {
        return null;
    }
}

function filterUsableImagesForAI(list) {
    const kept = [];
    const removed = [];
    (list || []).forEach((item, index) => {
        if (typeof item !== 'string' || !item.trim()) {
            removed.push({ index, reason: '空图片数据' });
            return;
        }
        const size = probeImageDimensions(item);
        if (!size) {
            // 未知格式/尺寸不可解析：不误杀，保留
            kept.push(item);
            return;
        }
        const { width, height } = size;
        if (width < 15 || height < 15) {
            removed.push({ index, reason: `尺寸过小 ${width}×${height}（<15px）` });
            return;
        }
        const ratio = Math.max(width / height, height / width);
        if (ratio > 100) {
            removed.push({ index, reason: `极端比例 ${width}×${height}（${Math.round(ratio)}:1）` });
            return;
        }
        kept.push(item);
    });
    return { kept, removed };
}

// ========== 通用 AI 请求函数 ==========
function isBillingLimitError(status, code) {
    return status === 402 || ['insufficient_user_quota', 'insufficient_token_quota',
        'insufficient_quota', 'billing_hard_limit_reached'].includes(code);
}

function officialResponseId(response) {
    const headers = response?.responseHeaders;
    return typeof headers === 'string' ? /^x-oneapi-request-id:[ \t]*([0-9a-z_-]{1,96})[ \t]*\r?$/im.exec(headers)?.[1] : undefined;
}

// 官方鉴权在调用模型前终止。只接受与本次响应编号一致的完整错误，避免把上游模型错误当作线路故障。
function isOfficialAuthOutage(response, body) {
    const id = officialResponseId(response);
    if (response.status !== 500 || !id || !/^\d{23}[a-z0-9]{16}$/i.test(id)
        || response.responseHeaders.match(/^x-oneapi-request-id:/gim)?.length !== 1
        || !body?.error || Object.keys(body).length !== 1
        || Object.keys(body.error).length !== 3 || body.error.type !== 'new_api_error' || body.error.code !== '') return false;
    return ['数据库出错，请联系管理员', 'Database error, please contact the administrator']
        .some(message => body.error.message === message + ' (request id: ' + id + ')');
}

function officialRouteFailure() {
    return Object.assign(new Error('评分线路暂时不可用，请稍后重试'), { code: 'AI_ROUTE_UNAVAILABLE' });
}

function isAIContentFilter(payload) {
    const error = payload?.error ?? payload;
    if (/^content_filter$/i.test(payload?.choices?.[0]?.finish_reason || payload?.finish_reason)) return true;
    if (/^content_filter$/i.test(error?.code) || /^content_filter$/i.test(error?.type)) return true;
    const message = typeof error === 'string' ? error : error?.message;
    return typeof message === 'string' && /\bcontent_filter\b/i.test(message);
}

// 只读取失败回调中的错误和结束原因，避免将未完成的评分正文送入预览。
function hasContentFilterFailure(text) {
    if (typeof text !== 'string' || !/\bcontent_filter\b/i.test(text)) return false;
    try { return isAIContentFilter(JSON.parse(text)); }
    catch (_) {
        if (text.trim() === 'content_filter') return true;
        return text.split('\n').some(line => {
            if (!line.trimStart().startsWith('data:')) return false;
            try { return isAIContentFilter(JSON.parse(line.trimStart().slice(5))); }
            catch (_) { return false; }
        });
    }
}

function aiContentFilterError(status) {
    return Object.assign(new Error(AI_CONTENT_FILTER_MESSAGE), { code: 'AI_CONTENT_FILTER', status });
}

function aiHttpErrorMessage(status, billingLimit, modelError) {
    if (billingLimit) return '当前批改账户额度不足';
    if (modelError === 'AI_MODEL_ACCESS') return '当前令牌无权使用此模型，请切换模型';
    if (modelError === 'AI_MODEL_UNAVAILABLE') return '当前模型暂不可用，请切换模型';
    if (status === 429) return 'AI 服务繁忙，请稍后继续批改';
    if (status >= 500) return 'AI 服务暂时不可用，请稍后继续批改';
    if (status === 401) return 'AI 服务连接已失效，请检查账号连接或 API 密钥';
    return 'AI 服务暂时无法完成批改，请检查线路和模型设置';
}

function aiHttpModelError(status, code, detail) {
    if (status === 403 && (code === 'model_access_denied' || /令牌无权访问模型|token.*(?:not allowed|no access).*model/i.test(detail))) {
        return 'AI_MODEL_ACCESS';
    }
    if (code === 'model_not_found' || code === 'model_not_available' || code === 'model_not_supported') return 'AI_MODEL_UNAVAILABLE';
    return undefined;
}

function callAIOnce(prompt, base64DataArray, config, onStreamUpdate, extraImages, maxTokens, maxCompletionTokens = null) {
    const fail = error => withGradingModel(error, config);
    let apiKey = config.apiKey;
    if (config.officialAccountId) {
        const account = markerManagedAccount();
        if (!account || account.accountId !== config.officialAccountId || !isTrustedOfficialEndpoint(config.endpoint)) {
            return Promise.reject(fail(Object.assign(new Error('五加一账号连接已变化，请确认账号后继续'), { status: 401 })));
        }
        apiKey = account.apiKey;
    }
    const catalogEntry = config.officialApiLine && typeof readOfficialModelCache === 'function'
        ? readOfficialModelCache().models.find(entry => entry.id === config.model) : null;
    if (catalogEntry && !catalogEntry.enabled) {
        return Promise.reject(fail(Object.assign(new Error('当前模型暂不可用，请切换模型'), { code: 'AI_MODEL_UNAVAILABLE' })));
    }
    if (config.officialApiLine && officialModelAccess?.ids && officialModelAccess.apiKey === apiKey &&
        officialModelAccess.url === new URL('/v1/models', config.endpoint).href &&
        !officialModelAccess.ids.has(config.model)) {
        return Promise.reject(fail(Object.assign(new Error('当前令牌无权使用此模型，请切换模型'), { code: 'AI_MODEL_ACCESS' })));
    }
    const signal = config.signal || (config.gradingRequest
        ? window.aiGradingState.abortController?.signal
        : undefined);
    let abortRequest, timeout, diagnosticRequest, diagnosticUsage, diagnosticResponseText;
    let diagnosticOutcome = 'error';
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Error('用户主动暂停'));
        // 合并额外图片（来自题目/答案/评分标准）+ 学生答题卡图片
        const studentImages = base64DataArray || [];
        const references = extraImages || [];
        var allImages = references.concat(studentImages);
        // 废图闸（请求组装汇聚点，工单①）：剔除尺寸异常的裁剪残片，防止 API 400 整单暂停。
        // main.js 下载循环已前置剔除；此处兜底覆盖回评/纠错等所有调用链。
        const rawImageCount = (allImages && allImages.length) || 0;
        const imgGate = filterUsableImagesForAI(allImages);
        const studentGate = filterUsableImagesForAI(studentImages);
        if (imgGate.removed.length > 0) {
            console.warn(`⚠️ [废图剔除] ${imgGate.removed.length} 张废图不进 AI 请求: ` +
                imgGate.removed.map(r => `#${r.index} ${r.reason}`).join('；'));
            allImages = imgGate.kept;
        }
        if ((studentImages.length > 0 && studentGate.kept.length === 0)
            || (config.gradingRequest && !config[STUDENT_GRADING_EVIDENCE] && studentGate.kept.length === 0)
            || (allImages.length === 0 && rawImageCount > 0)) {
            // 剔除后无图 = 显式失败（宁可不取）：绝不让 AI 对空图评分
            return reject(Object.assign(
                new Error('答题卡图片均不可用（废图剔除后无有效图片），请人工核查后继续批改'),
                { code: 'AI_IMAGE_INVALID', imageGateReasons: studentGate.removed.map(item => item.reason) }
            ));
        }
        // 部分剔除时必须告知 AI 只剩残卷（返修②）：误杀真面板时 AI 不得对残卷"照常出分"而不知情。
        // 剔除计数三来源合并：本层兜底剔除 + main.js 主流程剔除（config，显式 0 权威）+ 回评/纠错剔除（aiGradingState 兜底）
        const preRemoved = (config && config.imageGateRemovedCount != null) ? config.imageGateRemovedCount
            : ((typeof window !== 'undefined' && window.aiGradingState && window.aiGradingState.imageGateRemovedCount) || 0);
        const removedNote = imgGate.removed.length + (preRemoved || 0);
        const promptText = (removedNote > 0 && allImages.length > 0)
            ? `${prompt}\n\n【图片说明】已剔除 ${removedNote} 张废图（尺寸异常），请基于剩余图片评判。`
            : prompt;
        const messageContent = [{ type: "text", text: promptText }];
        const removedIndexes = new Set(imgGate.removed.map(item => item.index));
        references.concat(studentImages).forEach((base64Data, index) => {
            if (removedIndexes.has(index)) return;
            if (config.gradingRequest || references.length > 0) messageContent.push({ type: 'text', text: index < references.length
                ? '以下图片是教师提供的参考资料（题目、参考答案或评分标准），不属于学生作答，不能据此认定学生写出了答案。'
                : '以下图片是本次待批改的学生答卷。只评分学生实际写出的内容；答卷上的印刷题干与预印图形不属于学生作答。' });
            messageContent.push({ type: "image_url", image_url: { url: `data:image/png;base64,${base64Data}` } });
        });

        const requestBody = {
            model: config.model,
            messages: [{ role: "user", content: messageContent }],
            stream: true
        };
        if (maxCompletionTokens !== null) requestBody.max_completion_tokens = maxCompletionTokens;
        else if (maxTokens !== null) requestBody.max_tokens = maxTokens;

        // 如果配置了思考链深度，优先按云控模型思考配置组装请求体
        const thinkingOption = typeof resolveModelThinkingOption === 'function'
            ? resolveModelThinkingOption(catalogEntry, config.reasoningEffort) : null;
        if (thinkingOption) {
            if (thinkingOption.payload) Object.assign(requestBody, thinkingOption.payload);
        } else if (config.reasoningEffort === 'disabled') {
            if (!/^ling(?:-|$)/i.test(config.model || '')) return reject(new Error('关闭长思考选项目前仅支持 Ling 模型'));
            requestBody.thinking = { type: 'disabled' };
        } else if (config.reasoningEffort) {
            requestBody.reasoning_effort = config.reasoningEffort;
        }

        console.log('📤 发送模型请求', formatGradingModel(config));

        if (typeof DiagnosticLog !== 'undefined') {
            diagnosticRequest = DiagnosticLog.request(config.diagnosticCallId, config, requestBody);
        }

        let fullText = '';
        let buffer = '';
        let settled = false;
        let progressCallCount = 0;
        let finishReason = null;
        let usage = null;
        let reasoningChars = 0;
        let streamError = null;
        let contentFiltered = false;
        let streamDone = false;
        let sawSSE = false;
        let receivedHeaders = false;
        let receivedResponse = false;
        let parsedResponseLength = 0;

        function hasResponse(res) {
            return !!(receivedResponse || receivedHeaders || parsedResponseLength || res?.status || res?.responseHeaders
                || res?.responseText || res?.response || res?.loaded > 0);
        }

        function consumeResponse(responseText, final = false) {
            parseSSEBuffer(responseText.slice(parsedResponseLength));
            parsedResponseLength = responseText.length;
            if (final && buffer.trim()) parseSSEBuffer('\n');
        }

        function parseSSEBuffer(chunk) {
            buffer += chunk;
            const lines = buffer.split('\n');
            buffer = lines.pop();
            for (let line of lines) {
                line = line.trim();
                if (!line.startsWith('data:')) continue;
                sawSSE = true;
                const dataStr = line.substring(5).trim();
                if (dataStr === '[DONE]') { streamDone = true; continue; }
                if (!dataStr) continue;
                try {
                    const parsed = JSON.parse(dataStr);
                    contentFiltered ||= isAIContentFilter(parsed);
                    if (contentFiltered) continue;
                    if (parsed.error) streamError = parsed.error.message || '流式响应错误';
                    const choice = parsed.choices?.[0];
                    if (choice?.finish_reason) finishReason = choice.finish_reason;
                    if (parsed.usage) usage = parsed.usage;
                    reasoningChars += (choice?.delta?.reasoning_content || '').length;
                    const delta = choice?.delta?.content || '';
                    if (delta) {
                        fullText += delta;
                        if (onStreamUpdate) onStreamUpdate(fullText);
                    }
                } catch (e) {}
            }
        }

        // 部分脚本管理器在收到过滤事件后以连接中断或超时结束请求。
        function rejectTransportFailure(error, res) {
            const filtered = contentFiltered || hasContentFilterFailure(res?.responseText || buffer);
            reject(filtered ? aiContentFilterError(res?.status) : error);
        }

        const activeRun = typeof window === 'undefined' ? undefined : window.aiGradingState?.activeRun;
        const diagnosticRun = signal && activeRun?.controller.signal === signal ? activeRun : undefined;
        const diagnostic = diagnosticRun && typeof DiagnosticLog !== 'undefined' ? DiagnosticLog : undefined;
        const requestedAt = diagnostic ? Date.now() : 0;
        const reportTransport = (outcome, response) => {
            try {
                const requestId = config.officialApiLine ? officialResponseId(response) : undefined;
                diagnostic.grading('model-transport-finished', diagnosticRun, {
                    outcome, httpStatus: Number.isInteger(response?.status) ? response.status : undefined,
                    elapsedMs: Date.now() - requestedAt,
                    responseChars: typeof response?.responseText === 'string' ? response.responseText.length : undefined,
                    progressCallbacks: progressCallCount,
                    requestId: requestId !== apiKey && requestId !== config.apiKey && !requestId?.startsWith('sk-') ? requestId : undefined,
                });
            } catch (_) { /* 诊断信息与模型请求结果独立。 */ }
        };
        const request = GM_xmlhttpRequest({
            method: 'POST',
            url: config.endpoint,
            ...(config.officialApiLine || config.officialAccountId ? { redirect: 'error' } : {}),
            ...(config.officialAccountId ? { anonymous: true } : {}),
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            data: JSON.stringify(requestBody),
            timeout: 120000,
            onreadystatechange(res) {
                if (res.readyState === 2) diagnosticRequest?.response(res);
                if (res.readyState >= 2 && (res.status || res.responseHeaders)) receivedResponse = true;
                if (res.readyState >= 2 && res.status >= 200 && res.status < 300) receivedHeaders = true;
            },
            onprogress: function(res) {
                if (hasResponse(res)) receivedResponse = true;
                if (res.status >= 200 && res.status < 300) receivedHeaders = true;
                if (res.responseText) {
                    progressCallCount++;
                    if (progressCallCount === 1) {
                        console.log('✅ [诊断] onprogress 已触发，当前环境支持流式输出');
                    }
                    if (!settled && !signal?.aborted) {
                        if (diagnosticRequest) diagnosticResponseText = res.responseText;
                        consumeResponse(res.responseText);
                    }
                }
            },
            onload: function(res) {
                if (settled) return;
                settled = true;
                diagnosticRequest?.response(res);
                if (diagnostic) reportTransport('response', res);
                if (config.officialApiLine && res.finalUrl && res.finalUrl !== config.endpoint) {
                    return reject(new Error('官方端点响应地址已变化，请核对线路设置'));
                }
                const responseText = res.responseText || '';
                if (diagnosticRequest) diagnosticResponseText = responseText;
                console.log(`✅ [诊断] onload 触发 — HTTP状态: ${res.status}, onprogress累计触发次数: ${progressCallCount}, 响应长度: ${responseText.length} 字节`);
                if (res.status < 200 || res.status >= 300) {
                    if (contentFiltered || hasContentFilterFailure(responseText)) return reject(aiContentFilterError(res.status));
                    let errorMsg = responseText || res.statusText;
                    let errorCode;
                    let authOutage = false;
                    const responseStarted = receivedHeaders || sawSSE || /^\s*data:/m.test(responseText) || /^\s*data:/.test(buffer);
                    try {
                        const errObj = JSON.parse(responseText);
                        if (errObj.error?.message) errorMsg = errObj.error.message;
                        errorCode = errObj.error?.code || errObj.error?.type;
                        authOutage = config.officialApiLine && !responseStarted && isTrustedOfficialEndpoint(config.endpoint)
                            && isOfficialAuthOutage(res, errObj);
                    } catch (e) {}
                    console.error('❌ [诊断] 模型请求返回 HTTP', res.status, formatGradingModel(config));

                    const billingLimit = isBillingLimitError(res.status, errorCode);
                    if (billingLimit) showInsufficientBalanceDialog(isOfficialModelProvider(config));
                    const modelError = aiHttpModelError(res.status, errorCode, errorMsg);
                    const error = authOutage ? officialRouteFailure() : new Error(aiHttpErrorMessage(res.status, billingLimit, modelError));
                    error.status = res.status;
                    if (!authOutage) error.code = billingLimit ? 'BILLING_LIMIT' : modelError;
                    error.responseStarted = responseStarted;
                    error.routeUnavailable = !billingLimit && !responseStarted && (authOutage || [502, 503].includes(res.status)
                        || ([403, 451].includes(res.status) && /<html|<!doctype/i.test(responseText)));
                    return reject(error);
                }

                consumeResponse(responseText, true);

                if (!fullText && responseText) {
                    console.log('📝 [诊断] SSE解析无结果，尝试解析为普通JSON响应...');
                    try {
                        const jsonObj = JSON.parse(responseText);
                        contentFiltered ||= isAIContentFilter(jsonObj);
                        if (jsonObj.error) streamError = jsonObj.error.message || '响应错误';
                        if (jsonObj.usage) usage = jsonObj.usage;
                        if (jsonObj.choices && jsonObj.choices[0]) {
                            finishReason = jsonObj.choices[0].finish_reason || finishReason;
                            if (jsonObj.choices[0].message && jsonObj.choices[0].message.content) {
                                fullText = jsonObj.choices[0].message.content;
                            } else if (jsonObj.choices[0].delta && jsonObj.choices[0].delta.content) {
                                fullText = jsonObj.choices[0].delta.content;
                            }
                        }
                        if (!fullText && jsonObj.content) {
                            fullText = jsonObj.content;
                        }
                    } catch (e) {}
                }

                if (contentFiltered) return reject(aiContentFilterError(res.status));
                if (progressCallCount === 0 && typeof fullText === 'string' && fullText && onStreamUpdate) {
                    onStreamUpdate(fullText);
                }

                console.log('[AI响应]', { finishReason, usage, reasoningChars, contentChars: fullText.length });
                diagnosticUsage = usage;
                if (streamError) return reject(Object.assign(new Error('模型返回异常'), { code: 'AI_RESPONSE_INVALID' }));
                if (finishReason === 'length') {
                    const error = new Error(maxTokens === null
                        ? 'AI回答达到接口输出上限，结果不完整；请检查模型设置后继续批改'
                        : 'AI回答达到设定的输出上限，结果不完整');
                    error.code = 'OUTPUT_TRUNCATED';
                    if (Number.isSafeInteger(usage?.completion_tokens) && usage.completion_tokens > 0) {
                        error.completionTokens = usage.completion_tokens;
                    }
                    return reject(error);
                }
                if (finishReason && finishReason !== 'stop') return reject(Object.assign(new Error('AI响应未正常完成'), { code: 'AI_RESPONSE_INVALID' }));
                if (sawSSE && !finishReason && !streamDone) return reject(Object.assign(new Error('AI响应未完整结束，请检查网络后继续批改'), { code: 'AI_RESPONSE_INCOMPLETE' }));
                if (typeof fullText !== 'string' || !fullText.trim()) return reject(Object.assign(new Error('AI未返回可用内容，请检查模型输出设置'), { code: 'AI_RESPONSE_INVALID' }));
                diagnosticOutcome = 'success';
                resolve(fullText);
            },
            onerror: function(res) {
                if (settled) return;
                settled = true;
                diagnosticOutcome = 'network-error';
                if (diagnostic) reportTransport('network-error', res);
                const responseStarted = hasResponse(res);
                const error = Object.assign(new Error('网络连接中断，请检查网络后重试'), {
                    code: 'AI_NETWORK', responseStarted, routeUnavailable: !responseStarted
                });
                rejectTransportFailure(error, res);
            },
            onabort(res) {
                if (settled) return;
                settled = true;
                diagnosticOutcome = 'cancelled';
                if (diagnostic) reportTransport('aborted');
                if (signal?.aborted) return reject(new Error('用户主动暂停'));
                const responseStarted = hasResponse(res);
                rejectTransportFailure(Object.assign(new Error('网络连接中断，请检查网络后重试'), {
                    code: 'AI_NETWORK', responseStarted, routeUnavailable: !responseStarted
                }), res);
            },
            ontimeout: function(res) {
                if (settled) return;
                settled = true;
                diagnosticOutcome = 'timeout';
                if (diagnostic) reportTransport('timeout', res);
                rejectTransportFailure(Object.assign(new Error('请求超时'), { code: 'AI_TIMEOUT', responseStarted: hasResponse(res) }), res);
            }
        });

        // Tampermonkey redirects are blocked in fetch mode, whose Chrome timeout is handled here.
        if (config.officialApiLine && !settled) timeout = setTimeout(() => {
            if (settled) return;
            settled = true;
            diagnosticOutcome = 'timeout';
            if (diagnostic) reportTransport('timeout');
            rejectTransportFailure(Object.assign(new Error('请求超时'), { code: 'AI_TIMEOUT', responseStarted: hasResponse() }));
            request.abort();
        }, 120000);

        if (signal) {
            abortRequest = () => {
                if (!settled) {
                    settled = true;
                    diagnosticOutcome = 'cancelled';
                    if (diagnostic) reportTransport('aborted');
                    request.abort();
                    reject(new Error('用户主动暂停'));
                }
            };
            signal.addEventListener('abort', abortRequest, { once: true });
        }
    }).catch(error => { throw fail(error); }).finally(() => {
        diagnosticRequest?.finish(diagnosticOutcome, diagnosticUsage, diagnosticResponseText);
        if (timeout !== undefined) clearTimeout(timeout);
        if (abortRequest) signal?.removeEventListener('abort', abortRequest);
    });
}

// ========== 带重试的 AI 请求包装 ==========
function getOutputLimitPolicy(key) {
    if (!key) return null;
    const state = window.aiGradingState;
    if (!state.outputLimitPolicy || state.outputLimitPolicy.key !== key) {
        state.outputLimitPolicy = { key, recent: [], useProviderDefault: false };
    }
    return state.outputLimitPolicy;
}

function recordOutputLimitOutcome(config) {
    if (!config.outputLimitKey || config.outputLimitEnabled === false) return;
    const policy = getOutputLimitPolicy(config.outputLimitKey);
    policy.recent.push(Boolean(config.outputObservation?.upgraded));
    if (policy.recent.length > 5) policy.recent.shift();
    if (policy.recent.length === 5 && policy.recent.filter(Boolean).length >= 3) {
        policy.useProviderDefault = true;
    }
}

// ========== 瞬态错误退避重试（#211） ==========
// 超时 / 模型返回空内容 / 流式未完整结束，此前是零重试直接抛错 -> 主流程暂停，
// 请求重试设置（默认退避 5s/10s/15s）。
function classifyTransientError(error, policy) {
    const msg = (error && error.message) || '';
    if (msg.indexOf('用户主动暂停') !== -1) return null;              // 用户操作，不重试
    if (error?.code === 'AI_CONTENT_FILTER') return '触发内容过滤';
    if (error?.code === 'AI_NETWORK') return '网络连接中断';
    if (msg.indexOf('请求超时') !== -1) {
        // 超时时服务端可能仍在生成，重试会重复计费 —— 由 retryOnTimeout 控制
        return policy.retryOnTimeout ? '请求超时' : null;
    }
    if (msg.indexOf('AI未返回可用内容') !== -1) {
        return policy.retryOnEmpty ? '模型返回空内容' : null;
    }
    if (msg.indexOf('未完整结束') !== -1) return '响应未完整结束';
    if (error?.code === 'AI_RESPONSE_INVALID') return '暂未获得有效评分';
    return null;
}

// 每次先遵循用户设置。截断重试遵循模型支持的输出参数。
async function callAI(prompt, base64DataArray, config, onStreamUpdate, extraImages) {
    const inputConfig = config || {};
    const gradingState = typeof window !== 'undefined' ? window.aiGradingState : undefined;
    console.log('[AI请求] 进入调用', {
        provider: inputConfig.provider || '',
        model: inputConfig.model || '',
        imageCount: Array.isArray(base64DataArray) ? base64DataArray.length : 0,
        hasApiKey: Boolean(inputConfig.apiKey || inputConfig.officialAccountId),
        officialApiLine: inputConfig.officialApiLine || ''
    });
    // 评分请求由主流程显式传入本轮 signal。编辑器中的 AI 识别和润色请求
    // 不能继承已经结束或暂停的批改轮次，否则请求会在发出前直接被取消。
    const gradingSignal = inputConfig.gradingRequest ? gradingState?.abortController?.signal : undefined;
    config = { ...inputConfig, signal: inputConfig.signal || gradingSignal };
    if (typeof DiagnosticLog !== 'undefined') config.diagnosticCallId = DiagnosticLog.traceId();
    const selection = config.officialApiLine || (config.provider === '5plus1官方' ? getOfficialApiLine(config) : '');
    if (selection) await refreshOfficialApiRoutes();
    const routes = selection ? officialApiRoutes : null;
    const preferred = routes ? resolveOfficialApiLine(selection, routes) : null;
    const alternate = preferred && getOfficialApiFallback(preferred, routes);
    const cooldowns = preferred && officialRouteCooldowns;
    const failed = new Set();
    const available = target => target && !failed.has(target) && !(cooldowns.get(target.endpoint) > Date.now());
    const other = target => target === preferred ? alternate : preferred;
    let routeFailure;
    let line = preferred, switched = false;
    if (preferred) {
        config.officialApiLine = preferred.id;
        if (alternate && officialApiFallback?.preferred === preferred.id && officialApiFallback.line === alternate.id
            && officialApiFallback.expires > Date.now()) line = alternate;
        if (!available(line)) line = other(line);
        config.endpoint = (line || preferred).endpoint;
    }
    const unattendedBudget = config.unattendedRetryBudget;
    const retryPolicy = getRetryPolicy(config);
    const budget = unattendedBudget ? null : config.requestBudget;
    if (budget) budget.remaining = Math.min(budget.remaining, retryPolicy.maxRetries + 1);
    const policy = getOutputLimitPolicy(config.outputLimitKey);
    const configuredLimit = Number(config.maxOutputTokens);
    const catalogForBudget = config.officialApiLine && typeof readOfficialModelCache === 'function'
        ? readOfficialModelCache().models.find(entry => entry.id === config.model) : null;
    const thinkingBudget = typeof resolveModelThinkingOption === 'function'
        ? (resolveModelThinkingOption(catalogForBudget, config.reasoningEffort)?.maxOutputTokens || 0) : 0;
    const baseLimit = Number.isSafeInteger(configuredLimit) && configuredLimit > 0 ? configuredLimit : 4096;
    let maxTokens = config.outputLimitEnabled === false || policy?.useProviderDefault
        ? null : Math.max(baseLimit, thinkingBudget);
    const supportsCompletionBudget = config.model === 'aimarker-fast' && isTrustedOfficialEndpoint(config.endpoint);
    let maxCompletionTokens = null;
    let retriedWithProviderDefault = false;
    let serverRetried = 0;
    let transientRetried = 0;
    for (let attempt = 0; ; attempt++) {
        if (config.signal?.aborted) throw new Error('用户主动暂停');
        requireGradingRequestSettings(config);
        if (preferred && !available(line)) throw withGradingModel(routeFailure || officialRouteFailure(), config);
        if (budget && budget.remaining-- <= 0) throw withGradingModel(new Error('AI请求次数已达到上限'), config);
        try {
            const result = await callAIOnce(prompt, base64DataArray, config, onStreamUpdate, extraImages, maxTokens, maxCompletionTokens);
            if (switched && !routeFailure && !config.signal?.aborted && cooldowns === officialRouteCooldowns && available(line)) {
                officialApiFallback = line === preferred ? null : { preferred: preferred.id, line: line.id, expires: Date.now() + 300000 };
            }
            if (retriedWithProviderDefault && config.outputObservation) config.outputObservation.upgraded = true;
            return result;
        } catch (error) {
            withGradingModel(error, config);
            // 已收到响应头或部分正文后，状态可能已被服务端消费。保留本次结果，
            // 避免重复计费和重复写入。尚未收到响应的网络中断仍会进入重试。
            if (config.signal?.aborted || (line && (error.responseStarted || error.code === 'AI_RESPONSE_INCOMPLETE'))) throw error;
            const authOutage = line && error.code === 'AI_ROUTE_UNAVAILABLE';
            if (authOutage) {
                routeFailure = error;
                failed.add(line);
                markOfficialRouteUnavailable(cooldowns, line);
            }
            const failure = routeFailure && error.routeUnavailable && !error.status ? routeFailure : error;
            if (failure !== error) throw failure;
            const canRetry = unattendedBudget ? unattendedBudget.remaining > 0
                : attempt < retryPolicy.maxRetries && (!budget || budget.remaining > 0);
            if (!canRetry) throw failure;
            const fallback = line && other(line);
            if (error.routeUnavailable && (!switched || authOutage) && available(fallback)) {
                if (unattendedBudget && !await unattendedBudget.retry(undefined, 'alternate-route')) throw failure;
                line = fallback;
                config.endpoint = line.endpoint;
                switched = true;
                if (typeof DiagnosticLog !== 'undefined') DiagnosticLog.record('core/ai-engine.js', '重试模型请求', {
                    callId: config.diagnosticCallId, reason: '切换端点', httpStatus: error.status,
                });
                onStreamUpdate?.('正在尝试另一条评分线路…');
                continue;
            }
            if (authOutage) throw error;
            if (error.code === 'OUTPUT_TRUNCATED' && (supportsCompletionBudget || maxTokens !== null)) {
                if (supportsCompletionBudget) {
                    // 豆包的总输出上限同时覆盖推理和评分正文。
                    const previousBudget = Math.max(4096, maxTokens ?? 0, maxCompletionTokens ?? 0, error.completionTokens ?? 0);
                    const retryBudgetCeiling = 16384;
                    if (previousBudget >= retryBudgetCeiling) throw error;
                    maxCompletionTokens = Math.min(previousBudget * 2, retryBudgetCeiling);
                }
                if (unattendedBudget && !await unattendedBudget.retry(undefined, 'output-limit')) throw error;
                retriedWithProviderDefault = !supportsCompletionBudget;
                maxTokens = null;
                if (typeof DiagnosticLog !== 'undefined') DiagnosticLog.record('core/ai-engine.js', '重试模型请求', {
                    callId: config.diagnosticCallId, reason: '输出达到上限', maxOutputTokens: maxCompletionTokens,
                });
                if (onStreamUpdate) onStreamUpdate('回答较长，正在继续分析…');
                continue;
            }
            // 5xx/429 可重试：最多2次，递增延迟（504等瞬态错误常需更长恢复窗口）
            const isServerError = error.code !== 'BILLING_LIMIT' && error.code !== 'AI_CONTENT_FILTER' &&
                (error.status === 429 || (error.status >= 500 && error.status < 600));
            const reason = classifyTransientError(error, retryPolicy);
            if (unattendedBudget) {
                if ((isServerError || reason || (error.routeUnavailable && !error.status))
                    && await unattendedBudget.retry(undefined, error.status || reason || 'network')) continue;
                throw failure;
            }
            if (isServerError && serverRetried < 2) {
                serverRetried++;
                const delay = error.status === 429 ? 5000 : (serverRetried === 1 ? 2000 : 5000);
                console.warn(`⚠️ [callAI] 服务端错误 ${error.status}，${delay}ms 后重试（第${serverRetried}次）`);
                if (typeof DiagnosticLog !== 'undefined') DiagnosticLog.record('core/ai-engine.js', '重试模型请求', {
                    callId: config.diagnosticCallId, reason: 'HTTP 响应错误', httpStatus: error.status, delayMs: delay,
                });
                await abortableGradingDelay(delay, config.signal);
                continue;
            }
            if (reason) {
                const delay = retryPolicy.backoffBaseMs * ++transientRetried;
                if (typeof DiagnosticLog !== 'undefined') DiagnosticLog.record('core/ai-engine.js', '重试模型请求', {
                    callId: config.diagnosticCallId, reason, delayMs: delay,
                });
                onStreamUpdate?.(`${reason}，${Math.round(delay / 1000)} 秒后自动重试（${attempt + 1}/${retryPolicy.maxRetries}）…`);
                await abortableGradingDelay(delay, config.signal);
                continue;
            }
            throw failure;
        }
    }
    throw new Error('AI请求次数已达到上限');
}

async function callAIWithRetry(prompt, base64DataArray, config, onStreamUpdate, extraImages) {
    return callAI(prompt, base64DataArray, config, onStreamUpdate, extraImages);
}

// ========== 双评引擎 ==========
// 双评合并取整策略（工单②）：wf.dualEval.mergeMode ∈ round | floor | ceil | min | max
//   round（默认）= 平均后四舍五入到评分梯度
//   floor / ceil = 平均后向下/向上取整到评分梯度（强制取整方法，不受 scoring.roundMethod 影响）
//   min / max = 取两模型低分/高分（不平均），外向吸附：min→floor（只降不升）、max→ceil（只升不降）
//     ——「取低分」绝不输出高于低分的值、「取高分」绝不输出低于高分的值（返修①，教师语义优先）
//     迁移影响：早期预览批 min/max 曾按 scoring.roundMethod 吸附，脱梯度分数的合并结果将变化（已在 CHANGELOG 注明）
//     交互规则（N3）：**钳制最高优先**——越界输入（如 max 侧超过单元满分）本身非法，
//     满分钳制覆盖外向承诺：max(8.8, 8.6) 满分 8 → 8（宁可压回满分也不输出越界值）；
//     合法输入（≤满分、≥0）下的外向语义不受影响
// 所有模式共用同一套步长吸附 + 满分钳制（ScoreCalculator.round 第三参）；
// 缺分（单侧 null/undefined 直取对侧、不吸附）与 NaN 传染语义与历史一致，不在此放松。
function mergeDualValue(scoreA, scoreB, snap, maxScore, mergeMode) {
    const mode = mergeMode || 'round';
    let raw;
    let method = 'round';
    if (mode === 'min') {
        raw = Math.min(scoreA, scoreB);
        // 外向吸附（返修①）：「取低分」只降不升 —— floor 到梯度，
        // 此前用 round 会把 min(1.5, 2) 抬成 2（取低分输出高分），违背教师承诺
        method = 'floor';
    } else if (mode === 'max') {
        raw = Math.max(scoreA, scoreB);
        // 外向吸附（返修①）：「取高分」只升不降 —— ceil 到梯度（round 会把 max 压低）
        method = 'ceil';
    } else {
        raw = (scoreA + scoreB) / 2;
        if (mode === 'floor') method = 'floor';
        else if (mode === 'ceil') method = 'ceil';
    }
    // 钳制最高优先（N3）：外向吸附后再钳制 [0, maxScore]——越界输入非法，钳制覆盖外向承诺
    return ScoreCalculator.round(raw, { roundStep: (snap && snap.roundStep) || 1, roundMethod: method }, maxScore);
}

// 双评小题分数合并（按 mergeMode 合并；评语有差异时并列两份）
function mergeDualSubScores(detailA, detailB, scoringConfig, mergeMode) {
    if (!detailA?.subScores || !detailB?.subScores ||
        detailA.subScores.length !== detailB.subScores.length) {
        return detailA?.subScores || null;
    }
    return detailA.subScores.map((sqA, i) => {
        const sqB = detailB.subScores[i];
        // 按小题取整步长合并（mergeMode 缺省 = round 时与历史 Math.round 平均逐值一致）
        const roundStep = sqA.roundStep || scoringConfig?.units?.[i]?.roundStep || scoringConfig?.roundStep || 1;
        const roundMethod = scoringConfig?.roundMethod || 'round';
        const unitMax = sqA.maxScore ?? sqB.maxScore;
        const mergedScore = (sqA.score !== null && sqA.score !== undefined && sqB.score !== null && sqB.score !== undefined)
            ? mergeDualValue(sqA.score, sqB.score, { roundStep, roundMethod }, unitMax, mergeMode)
            : (sqA.score ?? sqB.score);
        // 按评语内容决定是否并列（与给分是否相同无关）：措辞不同就都展示
        const cA = (sqA.comment || '').trim();
        const cB = (sqB.comment || '').trim();
        let comment = cA || cB;
        if (cA && cB && cA !== cB) {
            comment = `A: ${cA}；B: ${cB}`;
        }
        return { ...sqA, score: mergedScore, comment };
    });
}

// 双评详情重建：分数计算/评分依据必须与合并后的分数一致，不能沿用单模型原文
function buildDualEvalDetail(detailA, detailB, finalSubScores, finalScore, mergeMode) {
    const sections = { ...(detailA?._sections || {}) };
    if (finalSubScores && finalSubScores.length > 0) {
        const parts = finalSubScores.map(s =>
            `${s.label}得分${(s.score !== null && s.score !== undefined) ? s.score + '分' : '—'}`);
        sections['分数计算'] = `${parts.join(' + ')} = 总得分${finalScore}分`;
    } else {
        const mergeLabel = mergeMode === 'min' ? '双评取低分' : mergeMode === 'max' ? '双评取高分' : '双评平均';
        sections['分数计算'] = `${mergeLabel} = 总得分${finalScore}分`;
    }
    sections['评分依据'] = [[detailA, '模型A'], [detailB, '模型B']].flatMap(([detail, label]) => {
        const basis = detail?._sections?.['评分依据'];
        if (!basis) return [];
        const target = formatGradingModel(detail.gradingModel);
        return [`【${label}】${target ? ' ' + target : ''}\n${basis}`];
    }).join('\n\n');
    return {
        sections,
        scoringBasis: sections['评分依据'],
        calculation: sections['分数计算'],
        comment: sections['评分依据']
    };
}

function dualModelFailure(errors) {
    const settingsChanged = errors.find(error => error.code === 'GRADING_SETTINGS_CHANGED');
    if (settingsChanged) return settingsChanged;
    if (errors.length === 1) return errors[0];
    const error = new AggregateError(errors, '双评未能完成');
    error.code = 'DUAL_MODEL_FAILURE';
    if (errors.every(item => item.code === 'GRADING_SCORE_INVALID')) error.scoreInvalid = true;
    return error;
}

async function callDualEvaluation(base64DataArray, config, onStreamUpdate) {
    const sourceWorkflow = config.workflowSnapshot || WorkflowManager.getWorkflow(config.workflowId);
    const workflow = sourceWorkflow ? JSON.parse(JSON.stringify(sourceWorkflow)) : null;
    if (!workflow || !workflow.dualEval || !workflow.dualEval.enabled) {
        // 非双评模式，走普通流程
        return callAIGrading(base64DataArray, config, onStreamUpdate);
    }

    config = await readStudentGradingEvidence(base64DataArray, config, onStreamUpdate);
    const evidence = config[STUDENT_GRADING_EVIDENCE];
    if (evidence?.status === '未作答') return makeBlankGradingResult(config);

    const dualConfig = workflow.dualEval;
    const arbitrationSnapshot = ProviderManager.getCallConfig(dualConfig.arbitration?.provider, dualConfig.arbitration?.model);
    const threshold = dualConfig.threshold != null ? dualConfig.threshold : 2;

    // 获取主模型和副模型配置
    const primaryConfig = ProviderManager.getCallConfig(
        workflow.model.provider, workflow.model.model
    );
    if (primaryConfig && workflow.model.reasoningEffort) {
        primaryConfig.reasoningEffort = workflow.model.reasoningEffort;
    }
    const secondaryConfig = ProviderManager.getCallConfig(
        dualConfig.secondary?.provider, dualConfig.secondary?.model
    );
    if (secondaryConfig && dualConfig.secondary.reasoningEffort) {
        secondaryConfig.reasoningEffort = dualConfig.secondary.reasoningEffort;
    }

    const selectedSides = [[workflow.model, primaryConfig, 'a'], [dualConfig.secondary, secondaryConfig, 'b']];
    const unavailable = selectedSides.flatMap(([selection, callConfig, modelRole]) => callConfig ? []
        : [withGradingModel(Object.assign(new Error('双评模型配置不完整'), { code: 'AI_MODEL_UNAVAILABLE' }), { ...selection, modelRole })]);
    if (unavailable.length) throw dualModelFailure(unavailable);
    const sideConfig = (cfg, selection, modelRole) => ({
        ...config, officialApiLine: '', officialAccountId: undefined, provider: selection?.provider, ...cfg, modelRole
    });
    const sides = selectedSides.map(([selection, cfg, modelRole]) => sideConfig(cfg, selection, modelRole));
    const [configA, configB] = sides;

    console.log(`🔄 [双评] 启动双评模式 — 主模型: ${primaryConfig.model}, 副模型: ${secondaryConfig.model}, 阈值: ${threshold}分`);
    if (onStreamUpdate) onStreamUpdate('🔄 双评模式：正在并发调用两个模型...');

    // 并发调用（使用带重试的包装）
    const settled = await Promise.allSettled([
        callAIGrading(base64DataArray, configA, null),
        callAIGrading(base64DataArray, configB, null)
    ]);
    const [resultA, resultB] = settled;

    let scoreA = resultA.status === 'fulfilled' ? resultA.value.score : null;
    let scoreB = resultB.status === 'fulfilled' ? resultB.value.score : null;
    let detailA = resultA.status === 'fulfilled' ? resultA.value : null;
    let detailB = resultB.status === 'fulfilled' ? resultB.value : null;


    // 单侧解析为 null 时重试该侧一次（#287）：模型偶发格式漂移/漏段落不应让整批批改停摆。
    // 仅对「调用成功但解析失败」重试（rejected 的模型异常已走 callAIGrading 内部重试，不重复打）；
    // 重试仍不可解析则保留下方显式抛错，数据安全门不放松
    async function retryUnparsedSide(cfg, label, index) {
        console.warn(`⚠️ [双评] ${label} 结果不可解析（score=null），重试一次...`);
        if (onStreamUpdate) onStreamUpdate(`🔄 双评：${label}结果不可解析，正在重试...`);
        try {
            const r = await callAIGrading(base64DataArray, cfg, null);
            return (r && r.score !== null && r.score !== undefined) ? r : null;
        } catch (e) {
            console.warn(`⚠️ [双评] ${label} 重试失败:`, gradingFailureMessage(e));
            settled[index] = { status: 'rejected', reason: e };
            return null;
        }
    }
    if (!config.unattendedRetryBudget && scoreA === null && resultA.status === 'fulfilled') {
        detailA = await retryUnparsedSide(configA, '主模型', 0);
        scoreA = detailA ? detailA.score : null;
    }
    if (!config.unattendedRetryBudget && scoreB === null && resultB.status === 'fulfilled') {
        detailB = await retryUnparsedSide(configB, '副模型', 1);
        scoreB = detailB ? detailB.score : null;
    }

    const failed = [detailA, detailB].flatMap((detail, index) => {
        const outcome = settled[index];
        if (outcome.status === 'rejected') return [withGradingModel(outcome.reason, sides[index])];
        return (config.unattendedRetryBudget ? hasUsableGradingScores(detail) : Number.isFinite(detail?.score)) ? []
            : [withGradingModel(missingGradingScore(), sides[index])];
    });
    if (failed.length) throw dualModelFailure(failed);
    detailA = { ...detailA, gradingModel: gradingModelIdentity(configA) };
    detailB = { ...detailB, gradingModel: gradingModelIdentity(configB) };
    const modelA = detailA.gradingModel;
    const modelB = detailB.gradingModel;

    // 先检查原始两侧，再合并分数；不得用主模型的复述覆盖另一侧的空白或弃权结论。
    if (isAnswerStatusCheckEnabled(config) || evidence) requireCompatibleGradingEvidence(detailA, detailB, evidence ? undefined : config);

    const diff = Math.abs(scoreA - scoreB);
    const questionDiff = evidence?.questions ? Math.max(...detailA.subScores.map((unit, index) =>
        Math.abs(unit.score - detailB.subScores[index].score))) : 0;
    const arbitrationDiff = Math.max(diff, questionDiff);
    console.log(`🔄 [双评] 结果 — 主模型: ${scoreA}, 副模型: ${scoreB}, 分差: ${diff}`);

    // 分差在阈值内
    if (arbitrationDiff <= threshold) {
        // 总分合并同步走 mergeMode + roundStep 吸附 + 满分钳制（工单②；缺省 round 与原平均逐值一致）
        let finalScore = mergeDualValue(scoreA, scoreB, {
            roundStep: config.scoring?.roundStep || 1,
            roundMethod: config.scoring?.roundMethod || 'round'
        }, config.scoring?.maxScore, dualConfig.mergeMode);
        console.log(`✅ [双评] 分差在阈值内，合并分(${dualConfig.mergeMode || 'round'}): ${finalScore}`);

        // 处理分小题分数：对每个小题按 mergeMode 合并
        const finalSubScores = mergeDualSubScores(detailA, detailB, config.scoring, dualConfig.mergeMode);
        if (finalSubScores && detailA?.subScores && detailB?.subScores &&
            detailA.subScores.length === detailB.subScores.length) {
            console.log(`✅ [双评] 分小题平均: ${finalSubScores.map(s => s.label + '=' + s.score).join(', ')}`);

            // 总分与小题之和一致性校准（各自取整会导致偏差，以小题之和为准）
            const subSum = finalSubScores.reduce((s, u) => s + (u.score || 0), 0);
            const allScored = finalSubScores.every(u => u.score !== null && u.score !== undefined);
            if (allScored && Math.abs(subSum - finalScore) > 0.01) {
                console.warn(`⚠️ [双评] 小题之和(${subSum})与平均总分(${finalScore})不一致，以小题之和为准`);
                finalScore = subSum;
            }
        }

        // 详情重建：分数计算/评分依据跟随合并后的分数（不能沿用模型A原文）
        const detail = buildDualEvalDetail(detailA, detailB, finalSubScores, finalScore, dualConfig.mergeMode);

        // 勤勉度也取平均
        const avgDiligenceLevel = Math.round(((detailA?.diligenceLevel || 0) + (detailB?.diligenceLevel || 0)) / 2);
        const avgDiligenceReason = detailA?.diligenceLevel >= (detailB?.diligenceLevel || 0)
            ? (detailA?.diligenceReason || '') : (detailB?.diligenceReason || '');

        return {
            ...detailA,
            score: finalScore,
            rawScore: finalScore,
            subScores: finalSubScores,
            comment: detail.comment,
            scoringBasis: detail.scoringBasis,
            calculation: detail.calculation,
            _sections: detail.sections,
            diligenceLevel: avgDiligenceLevel,
            diligenceReason: avgDiligenceReason,
            dualEval: {
                scoreA, scoreB, diff, result: 'consensus', modelA, modelB,
                detailA: detailA?._sections || null,
                detailB: detailB?._sections || null,
                diligenceA: detailA?.diligenceLevel || 0,
                diligenceB: detailB?.diligenceLevel || 0
            }
        };
    }

    // 分差超阈值，触发三评仲裁
    console.log(`⚠️ [双评] 分差超阈值(${arbitrationDiff} > ${threshold})，启动三评仲裁...`);
    if (onStreamUpdate) onStreamUpdate(questionDiff > diff
        ? '小问评分有分歧，正在仲裁…' : `⚠️ 分差 ${diff} 分超阈值，正在进行三评仲裁...`);

    const arbConfig = arbitrationSnapshot;
    if (arbConfig && dualConfig.arbitration.reasoningEffort) {
        arbConfig.reasoningEffort = dualConfig.arbitration.reasoningEffort;
    }
    if (!arbConfig) {
        console.warn('⚠️ [三评] 仲裁模型配置不完整，按 mergeMode 合并 A/B');
        // 仲裁降级合并同步走 mergeMode + roundStep/roundMethod + 满分钳制（#289 二轮审计 A-1 + 工单②）
        const finalScore = mergeDualValue(scoreA, scoreB, {
            roundStep: config.scoring?.roundStep || 1,
            roundMethod: config.scoring?.roundMethod || 'round'
        }, config.scoring?.maxScore, dualConfig.mergeMode);
        const finalSubScores = mergeDualSubScores(detailA, detailB, config.scoring, dualConfig.mergeMode);
        const detail = buildDualEvalDetail(detailA, detailB, finalSubScores, finalScore, dualConfig.mergeMode);
        const avgLevel = Math.round(((detailA?.diligenceLevel || 0) + (detailB?.diligenceLevel || 0)) / 2);
        return {
            ...detailA,
            score: finalScore,
            rawScore: finalScore,
            subScores: finalSubScores,
            comment: detail.comment,
            scoringBasis: detail.scoringBasis,
            calculation: detail.calculation,
            _sections: detail.sections,
            diligenceLevel: avgLevel,
            diligenceReason: detailA?.diligenceReason || '',
            dualEval: { scoreA, scoreB, diff, result: 'average-fallback', modelA, modelB, detailA: detailA?._sections || null, detailB: detailB?._sections || null }
        };
    }

    const scoped = Boolean(evidence?.questions);
    const arbPrompt = scoped ? buildScopedQuestionScorePrompt(config, evidence, [detailA, detailB].map(detail =>
        detail.subScores.map(({ id, score }) => ({ id, score }))))
        : appendStudentGradingEvidence(buildArbitrationPrompt(config, detailA, detailB, threshold), evidence);
    const arbitration = { ...sideConfig(arbConfig, dualConfig.arbitration, 'arbitration'), gradingRequest: true };
    const arbResult = await callAIWithRetry(arbPrompt, evidence ? [] : base64DataArray, arbitration,
        scoped ? null : onStreamUpdate, collectFieldImages(config));

    // 多小题模式下用小题解析器，单题模式用结构化解析器
    const arbUnits = config.scoring?.units || [];
    const arbHasSub = arbUnits.length > 1 && detailA?.subScores && detailA.subScores.length > 0;
    let arbParsed;
    if (scoped) {
        arbParsed = parseScopedQuestionScores(arbResult, evidence, config);
    } else if (arbHasSub) {
        const arbSubQuestions = detailA.subScores.map(sq => ({ id: sq.id, label: sq.label, maxScore: sq.maxScore }));
        arbParsed = parseSubQuestionResponse(arbResult, { ...config, subQuestions: arbSubQuestions });
    } else {
        arbParsed = parseStructuredResponse(arbResult);
    }

    console.log(`✅ [三评] 仲裁结果: ${arbParsed.score}${arbHasSub ? '（多小题）' : ''}`);
    // 仲裁模型不评估勤勉度，取 A/B 平均
    const arbDiligenceLevel = Math.round(((detailA?.diligenceLevel || 0) + (detailB?.diligenceLevel || 0)) / 2);

    // 小题分兜底：仲裁漏给部分小题分时，用 A/B 合并结果补齐
    let arbSubScores = arbParsed.subScores || null;
    if (arbHasSub) {
        const fallbackSubScores = mergeDualSubScores(detailA, detailB, config.scoring, dualConfig.mergeMode);
        if (!arbSubScores && fallbackSubScores) {
            arbSubScores = fallbackSubScores;
            console.warn('⚠️ [三评] 仲裁未返回小题分，使用 A/B 合并结果兜底');
        } else if (arbSubScores && fallbackSubScores) {
            arbSubScores = arbSubScores.map((sq, i) => {
                if ((sq.score === null || sq.score === undefined) && fallbackSubScores[i]) {
                    console.warn(`⚠️ [三评] 仲裁缺少 ${sq.label} 小题分，使用 A/B 合并结果兜底`);
                    return { ...sq, score: fallbackSubScores[i].score, comment: fallbackSubScores[i].comment || sq.comment };
                }
                return sq;
            });
        }
    }

    // 总分与小题之和一致性校准（以小题之和为准，与共识路径规则一致）
    let arbFinalScore = arbParsed.score;
    if (arbSubScores && arbSubScores.length > 0) {
        const arbSubSum = arbSubScores.reduce((s, u) => s + (u.score || 0), 0);
        const arbAllScored = arbSubScores.every(u => u.score !== null && u.score !== undefined);
        if (arbAllScored && Math.abs(arbSubSum - arbFinalScore) > 0.01) {
            console.warn(`⚠️ [三评] 仲裁小题之和(${arbSubSum})与仲裁总分(${arbFinalScore})不一致，以小题之和为准`);
            arbFinalScore = arbSubSum;
        }
    }

    if (!scoped) arbParsed = applyStudentGradingEvidence(arbParsed, evidence, arbResult, arbFinalScore);
    if (!Number.isFinite(arbFinalScore)) throw withGradingModel(missingGradingScore(), arbitration);
    if (isAnswerStatusCheckEnabled(config) || evidence) {
        requireGradingEvidence(arbParsed, [arbFinalScore, ...(arbSubScores || []).map(unit => unit.score)], evidence ? undefined : config);
    }
    return {
        ...arbParsed,
        score: arbFinalScore,
        rawScore: arbFinalScore,
        subScores: arbSubScores,
        studentAnswer: arbParsed.studentAnswer || '未能识别',
        diligenceLevel: arbDiligenceLevel,
        diligenceReason: detailA?.diligenceReason || '',
        dualEval: {
            scoreA, scoreB, diff,
            result: 'arbitration', modelA, modelB, arbitrationModel: gradingModelIdentity(arbitration),
            arbScore: arbFinalScore,
            arbAnalysis: arbParsed._sections?.['仲裁分析'] || '',
            detailA: detailA?._sections || null,
            detailB: detailB?._sections || null,
            diligenceA: detailA?.diligenceLevel || 0,
            diligenceB: detailB?.diligenceLevel || 0
        }
    };
}
