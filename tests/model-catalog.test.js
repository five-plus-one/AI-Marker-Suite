const test = require('node:test');
const assert = require('node:assert/strict');
const { env, load, vm, read, settle } = require('./_audit-harness');

function model(id, multiplier = 1, enabled = true) {
    return { id, name: id, family: 'Fixture', summary: '合成模型示例', vision: true, enabled, multiplier, multiplierLabel: multiplier + 'x' };
}

function catalog(revision = 1) {
    return { revision, defaultModelId: 'aimarker-fast', multiplierNote: '费用测试文案',
        recommendations: { normal: 'aimarker-fast', trial: 'qwen-demo', unattended: 'mimo-demo',
            dualPrimary: 'aimarker-fast', dualSecondary: 'qwen-demo', dualArbitration: 'aimarker-fast' },
        models: [model('aimarker-fast'), model('qwen-demo', 1.5), model('mimo-demo', 0.4)] };
}

function setup() {
    const e = env();
    const store = new Map();
    e.sb.GM_getValue = (key, fallback) => store.get(key) ?? fallback;
    e.sb.GM_setValue = (key, value) => store.set(key, value);
    Object.assign(e.sb.SCRIPT_CONFIG, { DEFAULT_ENDPOINT: 'https://api.ai.five-plus-one.com/v1/chat/completions' });
    load(e, 'src/core/ai-engine.js');
    vm.runInContext("ProviderManager.data.providers.Fixture = {apiKey:'fixture', models:{ 'local:custom': {label:'本地模型'} }}", e.sb);
    return { ...e, store };
}

test('云端模式推荐和双评角色生效，主副设置各自独立，停用后回到当前角色推荐', () => {
    const { sb } = setup();
    assert.equal(sb.applyOfficialModelCatalog(catalog()), true);
    const official = '5plus1官方';
    const workflow = { id: 'fixture', model: { provider: official, model: 'aimarker-fast' },
        dualEval: { enabled: false, secondary: { provider: official, model: 'aimarker-fast' }, arbitration: { provider: official, model: 'aimarker-fast' } } };
    const selected = { workflowId: 'fixture', primary: { provider: official, model: 'qwen-demo' },
        secondary: { provider: official, model: 'mimo-demo' }, arbitration: { provider: official, model: 'qwen-demo' } };
    const choice = (mode, role) => sb.getGradingModelChoice(workflow, selected, mode, role);
    assert.equal(choice('normal','primary').recommended,'aimarker-fast');
    assert.equal(choice('trial','primary').recommended,'qwen-demo');
    assert.equal(choice('unattended','primary').recommended,'mimo-demo');
    workflow.dualEval.enabled = true;
    assert.equal(choice('normal','primary').model.model,'qwen-demo');
    assert.equal(choice('normal','secondary').model.model,'mimo-demo');
    assert.equal(choice('normal','arbitration').model.model,'qwen-demo');
    const retired = catalog(2);
    retired.models[1].enabled = false;
    retired.recommendations.trial = 'aimarker-fast';
    retired.recommendations.dualSecondary = 'aimarker-fast';
    assert.equal(sb.applyOfficialModelCatalog(retired),true);
    assert.equal(choice('normal','primary').model.model,'aimarker-fast');
    assert.equal(choice('normal','primary').fallback,true);
    assert.equal(choice('normal','secondary').model.model,'mimo-demo');
    assert.equal(choice('normal','arbitration').model.model,'aimarker-fast');
    assert.equal(workflow.dualEval.arbitration.model,'aimarker-fast');
    assert.equal(workflow.model.model,'aimarker-fast');
    assert.equal(sb.quickModelChoices('Fixture').models[0].id,'local:custom');
});

test('非法模型目录、旧版本和离线请求维持现有模型与倍率', async () => {
    const { sb, store } = setup();
    const models = () => sb.quickModelChoices('5plus1官方').models;
    assert.equal(models().length,1);
    assert.equal(models()[0].multiplierLabel,'1x');
    assert.equal(sb.applyOfficialModelCatalog(catalog(3)),true);
    const bad = catalog(4);
    bad.models[0].multiplier = 0.5;
    assert.equal(sb.applyOfficialModelCatalog(bad),false);
    bad.models[0].multiplier = 1;
    bad.recommendations.trial = 'missing';
    assert.equal(sb.applyOfficialModelCatalog(bad),false);
    assert.equal(sb.applyOfficialModelCatalog(catalog(2)),false);
    assert.equal(models()[1].multiplierLabel,'1.5x');
    const delays = [];
    const timer = sb.setTimeout;
    sb.setTimeout = (fn, ms) => {
        if (ms === 15000) return timer(fn);
        delays.push(ms);
        queueMicrotask(fn);
    };
    let checks = 0;
    sb.SCRIPT_CONFIG.API_MODELS_URL = 'https://api.aimarking.five-plus-one.com/v1/api-models.json';
    sb.GM_xmlhttpRequest = request => { checks++; queueMicrotask(request.ontimeout); return { abort() {} }; };
    await sb.refreshOfficialModelCatalog();
    assert.equal(sb.refreshOfficialModelCatalog(),null);
    assert.equal(checks,3);
    assert.deepEqual(delays, [1000, 3000]);
    assert.equal(models().length,3);
    assert.equal(store.has('ai-marker-official-model-catalog-v1'),false);
});

test('模型目录慢请求中止后重试，同步请求合并，后台定期刷新并在恢复时补查', async () => {
    const { sb, store } = setup();
    let now = 0, aborts = 0;
    const callbacks = {}, timers = new Map(), requests = [], intervals = [];
    sb.Date = { now: () => now };
    sb.addEventListener = sb.document.addEventListener = (type, fn) => { callbacks[type] = fn; };
    sb.setTimeout = (fn, ms) => { timers.set(ms, fn); return ms; };
    sb.clearTimeout = id => timers.delete(id);
    sb.setInterval = (fn, ms) => intervals.push({ fn, ms });
    sb.renderChangelog = () => {};
    sb.SCRIPT_CONFIG.API_MODELS_URL = 'https://api.aimarking.five-plus-one.com/v1/api-models.json';
    sb.GM_xmlhttpRequest = req => { requests.push(req); return { abort() { aborts++; } }; };
    const reply = (req, value) => req.onload({ status: 200, responseText: JSON.stringify(value) });
    sb.startConfigurationRefresh();
    sb.startConfigurationRefresh();
    assert.equal(intervals.length, 1);
    assert.equal(intervals[0].ms, 1800000);
    const pending = sb.refreshOfficialModelCatalog();
    assert.equal(sb.refreshOfficialModelCatalog(), pending);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].timeout, 15000);
    timers.get(15000)();
    await settle();
    assert.equal(aborts, 1);
    timers.get(1000)();
    await settle();
    reply(requests[1], { revision: 6 });
    await settle();
    timers.get(3000)();
    await settle();
    reply(requests[2], catalog(6));
    await pending;
    reply(requests[0], catalog(7));
    assert.equal(store.get('ai-marker-official-model-catalog-v1').revision, 6);
    now += intervals[0].ms;
    intervals[0].fn();
    callbacks.online();
    assert.equal(requests.length, 4);
    reply(requests[3], catalog(6));
    await settle();
    now += 3600000;
    callbacks.visibilitychange();
    assert.equal(requests.length, 5);
    reply(requests[4], catalog(8));
    await settle();
    assert.equal(sb.readOfficialModelCache().revision, 8);
});

test('更新日志加载失败时保留本地内容，并在重试成功后刷新', async () => {
    const { sb, ids } = setup();
    const source = read('src/core/ui-settings.js');
    vm.runInContext(source.slice(source.indexOf('function renderChangelogContent'), source.indexOf('// ========== 侧边栏开关')), sb);
    const container = { isConnected: true, querySelectorAll: () => [] };
    ids.set('changelog-list', container);
    sb.SCRIPT_CONFIG.MANIFEST_URL = 'https://example.org/manifest.json';
    sb.SCRIPT_CONFIG.CHANGELOG = { '1': ['本地记录'] };
    const requests = [];
    const timer = sb.setTimeout;
    sb.setTimeout = (fn, ms) => ms === 15000 ? timer(fn) : queueMicrotask(fn);
    sb.GM_xmlhttpRequest = req => { requests.push(req); return {}; };
    const pending = sb.renderChangelog();
    assert.match(container.innerHTML, /本地记录/);
    requests[0].ontimeout();
    await settle();
    assert.equal(requests[1].timeout, 15000);
    requests[1].onload({ status: 200, responseText: JSON.stringify({ changelog: { '2': ['远端记录'] } }) });
    await pending;
    assert.match(container.innerHTML, /远端记录/);
});

test('内置工作流从云端获得默认、角色推荐和模型下架回退，自定义工作流保留原规则', () => {
    const { sb } = setup();
    const current = catalog(2);
    current.models.push(model('aimarker-pro', 5.73));
    current.workflows = {
        fast: { recommended: true, primary: 'aimarker-fast' },
        normal: { recommended: false, primary: 'qwen-demo' },
        dual: { recommended: true, primary: 'aimarker-fast', secondary: 'aimarker-fast', arbitration: 'qwen-demo' }
    };
    assert.equal(sb.applyOfficialModelCatalog(current), true);
    assert.equal(sb.readOfficialModelCache().workflows.normal.recommended, false);
    const choice = (workflow, preferences, role) => {
        const configured = vm.runInContext(`WorkflowManager.getWorkflow('${workflow}')`, sb);
        return sb.getGradingModelChoice(configured, preferences, 'unattended', role);
    };
    assert.equal(choice('fast', null, 'primary').model.model, 'aimarker-fast');
    assert.equal(choice('normal', null, 'primary').model.model, 'aimarker-pro');
    assert.equal(choice('normal', null, 'primary').recommended, 'aimarker-fast');
    assert.equal(choice('dual', null, 'primary').recommended, 'aimarker-fast');
    assert.equal(choice('dual', null, 'secondary').model.model, 'aimarker-fast');
    assert.equal(choice('dual', null, 'arbitration').model.model, 'qwen-demo');
    const preferences = { byWorkflow: { dual: { secondary: { provider: '5plus1官方', model: 'mimo-demo' } } } };
    assert.equal(choice('dual', preferences, 'secondary').model.model, 'mimo-demo');
    assert.equal(choice('fast', preferences, 'primary').model.model, 'aimarker-fast');
    current.models[2].enabled = false;
    current.recommendations.unattended = 'aimarker-fast';
    assert.equal(sb.applyOfficialModelCatalog({ ...current, revision: 3 }), true);
    assert.equal(choice('dual', preferences, 'secondary').model.model, 'aimarker-fast');
    const invalid = { ...current, revision: 4, workflows: { ...current.workflows, dual: { ...current.workflows.dual, arbitration: 'missing' } } };
    assert.equal(sb.applyOfficialModelCatalog(invalid), false);
    const workflowTypes = {
        single: { recommended: true, primary: 'aimarker-fast' },
        dual: { recommended: true, primary: 'aimarker-fast', secondary: 'aimarker-fast', arbitration: 'aimarker-pro' }
    };
    const revision4 = { ...current, revision: 4, workflowTypes };
    assert.equal(sb.applyOfficialModelCatalog({ ...revision4, workflowTypes: { single: workflowTypes.single } }), false);
    assert.equal(sb.applyOfficialModelCatalog(revision4), true);
    assert.equal(choice('normal', null, 'primary').model.model, 'aimarker-pro');
    assert.equal(choice('normal', null, 'primary').recommended, 'aimarker-fast');
    assert.equal(choice('dual', null, 'arbitration').recommended, 'aimarker-pro');
    const legacyPreferences = { workflowId: 'normal', primary: { provider: '5plus1官方', model: 'qwen-demo' } };
    assert.equal(choice('normal', legacyPreferences, 'primary').model.model, 'qwen-demo');
});

test('用官方令牌核对模型范围，切换令牌后重新读取，不影响云端总目录', async () => {
    const { sb } = setup();
    assert.equal(sb.applyOfficialModelCatalog(catalog()), true);
    const provider = vm.runInContext("ProviderManager.getProvider('5plus1官方')", sb);
    const requestScopes = [];
    sb.GM_xmlhttpRequest = options => {
        requestScopes.push({ url: options.url, auth: options.headers.Authorization, redirected: options.redirect });
        const entitled = options.headers.Authorization === 'Bearer fixture-with-access'
            ? ['aimarker-fast', 'qwen-demo'] : ['aimarker-fast'];
        queueMicrotask(() => options.onload({ status: 200, responseText: JSON.stringify({ data: entitled.map(id => ({ id })) }) }));
        return { abort() {} };
    };
    provider.apiKey = 'fixture-limited';
    await sb.refreshOfficialModelAccess();
    assert.equal(sb.quickModelChoices('5plus1官方').models.length, 1);
    assert.equal(sb.readOfficialModelCache().models.length, 3);
    provider.apiKey = 'fixture-with-access';
    await sb.refreshOfficialModelAccess();
    assert.equal(sb.quickModelChoices('5plus1官方').models[1].id, 'qwen-demo');
    assert.equal(requestScopes.length, 2);
    assert.equal(requestScopes[0].url, 'https://api.ai.five-plus-one.com/v1/models');
    assert.equal(requestScopes[0].redirected, 'error');
    assert.equal(sb.aiHttpModelError(403, '', '该令牌无权访问模型 qwen3.8-flash'), 'AI_MODEL_ACCESS');
    assert.equal(sb.aiHttpModelError(404, 'model_not_found', ''), 'AI_MODEL_UNAVAILABLE');
});

test('余额查询只用官方 Tools API，不把凭证放入正文、URL或结果，第三方没有查询凭证', async () => {
    const { sb } = setup();
    const key = 'sk-unit-test-wallet-key-123456';
    load({sb}, 'src/core/marker-account.js');
    sb.testKey = key;
    vm.runInContext("ProviderManager.getProvider('5plus1官方').apiKey = testKey;", sb);
    assert.equal(sb.markerWalletCredential('Fixture'),null);
    assert.equal(sb.markerWalletCredential('5plus1官方').credential,key);
    let request;
    sb.GM_xmlhttpRequest = options => {
        request = options;
        queueMicrotask(() => options.onload({status:200,responseText:JSON.stringify({balance:0,unit:'CNY',username:key})}));
        return { abort() {} };
    };
    const displayed = await sb.readMarkerWallet(key);
    assert.match(displayed,/0\.00/);
    assert.equal(displayed.includes(key),false);
    assert.equal(request.url,'https://api.aimarking.five-plus-one.com/v1/account/wallet');
    assert.equal(request.method,'GET');
    assert.equal(request.data,undefined);
    assert.equal(request.headers.Authorization,'Bearer '+key);
    assert.equal(request.timeout,3000);
    sb.GM_xmlhttpRequest = options => { queueMicrotask(options.ontimeout); return {}; };
    await assert.rejects(() => sb.readMarkerWallet(key), error => error.message === 'network' && !String(error).includes(key));
});

test('余额需要重新授权的状态仅适用于已绑定的五加一账号', () => {
    const { sb } = setup();
    load({ sb }, 'src/core/marker-account.js');
    assert.equal(sb.markerWalletNeedsReconnect(null, 401), false);
    assert.equal(sb.markerWalletNeedsReconnect({ managed: false, credential: 'manual-key' }, 403), false);
    assert.equal(sb.markerWalletNeedsReconnect({ managed: true, credential: '' }), true);
    assert.equal(sb.markerWalletNeedsReconnect({ managed: true, credential: 'account-grant' }, 401), true);
    assert.equal(sb.markerWalletNeedsReconnect({ managed: true, credential: 'account-grant' }, 403), true);
    assert.equal(sb.markerWalletNeedsReconnect({ managed: true, credential: 'account-grant' }, 502), false);
});

test('v2 模型目录覆盖旧版 v1 缓存，并按模型内置思考参数组装请求与输出上限', () => {
    const { sb } = setup();
    // 先加载高 revision 的 v1 缓存
    assert.equal(sb.applyOfficialModelCatalog(catalog(9)), true);
    // v2 revision 1 应能正常覆盖 v1 revision 9
    const v2 = {
        schemaVersion: 2,
        revision: 1,
        defaultModelId: 'aimarker-fast',
        pricingStandard: {
            mode: 'official_parity',
            badge: '与官价一致 · 无隐形加价',
            discountRate: 1,
            note: '按官方刊例价计费。'
        },
        multiplierNote: '以极致为 1.00x',
        presets: [
            { id: 'balanced', name: '均衡', icon: 'check', modelId: 'aimarker-fast', thinkingId: 'off', multiplierLabel: '0.17x', badge: '推荐' }
        ],
        groups: [{ id: 'domestic', name: '国产模型', enabled: true }],
        models: [
            {
                id: 'aimarker-fast', name: '均衡', family: '五加一官方', group: 'preset', brand: 'official',
                description: '五加一官方均衡档。', vision: true, enabled: true, multiplier: 0.17, multiplierLabel: '0.17x',
                thinking: {
                    default: 'off',
                    options: [
                        { id: 'off', label: '关闭', payload: { reasoning_effort: 'minimal' }, maxOutputTokens: 2048 },
                        { id: 'low', label: '轻度', payload: { reasoning_effort: 'low' }, maxOutputTokens: 4096 }
                    ]
                }
            },
            {
                id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', family: 'DeepSeek', group: 'domestic', brand: 'deepseek',
                description: '深度求索多模态 MoE 模型。', vision: true, enabled: true, multiplier: 0.29, multiplierLabel: '0.29x',
                badges: ['1214', '闲时半价'],
                pricing: { input: '¥2 / 1M', output: '¥8 / 1M', offPeak: '闲时 ¥1 / ¥4', policy: '与官价一致' },
                thinking: {
                    default: 'off',
                    options: [
                        { id: 'off', label: '关闭', payload: { reasoning_effort: 'none' }, maxOutputTokens: 2048 },
                        { id: 'low', label: '轻度', payload: { reasoning_effort: 'low' }, maxOutputTokens: 8192 },
                        { id: 'high', label: '深度', payload: { reasoning_effort: 'high' }, maxOutputTokens: 12288 }
                    ]
                }
            },
            {
                id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', family: '智谱', group: 'domestic', brand: 'glm',
                description: '智谱轻量多模态模型。', vision: true, enabled: true, multiplier: 0.11, multiplierLabel: '0.11x',
                thinking: {
                    default: 'low',
                    options: [
                        { id: 'low', label: '极速', payload: { reasoning_effort: 'low' }, maxOutputTokens: 2048 },
                        { id: 'high', label: '深度', payload: { reasoning_effort: 'high' }, maxOutputTokens: 8192 }
                    ]
                }
            }
        ],
        recommendations: {
            normal: 'aimarker-fast', trial: 'aimarker-fast', unattended: 'aimarker-fast',
            dualPrimary: 'aimarker-fast', dualSecondary: 'aimarker-fast', dualArbitration: 'aimarker-fast'
        },
        workflowTypes: {
            single: { recommended: true, primary: 'aimarker-fast' },
            dual: { recommended: true, primary: 'aimarker-fast', secondary: 'aimarker-fast', arbitration: 'aimarker-fast' }
        }
    };
    assert.equal(sb.applyOfficialModelCatalog(v2), true);
    const cached = sb.readOfficialModelCache();
    assert.equal(cached.schemaVersion, 2);
    assert.equal(cached.revision, 1);
    assert.equal(cached.pricingStandard.badge, '与官价一致 · 无隐形加价');
    const ds = cached.models.find(m => m.id === 'deepseek-flash');
    assert.equal(sb.resolveModelThinkingOption(ds, '').payload.reasoning_effort, 'none');
    assert.equal(sb.resolveModelThinkingOption(ds, '').maxOutputTokens, 2048);
    assert.equal(sb.resolveModelThinkingOption(ds, 'high').payload.reasoning_effort, 'high');
    assert.equal(sb.resolveModelThinkingOption(ds, 'high').maxOutputTokens, 12288);
    const glm = cached.models.find(m => m.id === 'glm-5.3-flash');
    assert.equal(sb.resolveModelThinkingOption(glm, 'none').payload.reasoning_effort, 'low');
});
