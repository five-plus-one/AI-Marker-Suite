const test = require('node:test');
const assert = require('node:assert/strict');
const { env, load, vm } = require('./_audit-harness');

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
    let checks = 0;
    sb.SCRIPT_CONFIG.API_MODELS_URL = 'https://api.aimarking.five-plus-one.com/v1/api-models.json';
    sb.GM_xmlhttpRequest = request => { checks++; queueMicrotask(request.ontimeout); return { abort() {} }; };
    await sb.refreshOfficialModelCatalog();
    assert.equal(sb.refreshOfficialModelCatalog(),null);
    assert.equal(checks,1);
    assert.equal(models().length,3);
    assert.equal(store.has('ai-marker-official-model-catalog-v1'),false);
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
