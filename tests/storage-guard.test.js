// ========== #293 存储「加载失败→空默认→覆写清空」防护回归 ==========
// 事故：新教育老师配置方案被一次瞬态读取失败永久清空。
// 核心不变量：加载失败只读降级，原始存储分毫不动；迁移抛异常不丢主数据；
// 保存前旋转备份；历史读取失败不再显式重置。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(file, exports, store, opts = {}) {
    let src = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', file), 'utf8');
    if (opts.historyBudget) src = src.replace('40 * 1024 * 1024', String(opts.historyBudget));
    const quiet = { log: () => {}, warn: () => {}, error: () => {} };
    const sandbox = {
        console: quiet, window: opts.window || {}, document: null, TextEncoder, showToast: opts.showToast,
        SCRIPT_CONFIG: { DEFAULT_ENDPOINT: 'x', DEFAULT_MODEL: 'y', VERSION: '0' },
        GM_getValue: (k, d) => {
            if (opts.getThrows) throw new Error('storage read failed');
            return (k in store) ? store[k] : d;
        },
        GM_setValue: (k, v) => { store[k] = v; },
        Math, JSON, Date, Error, RegExp, String, Number, Array, Object,
        parseFloat, parseInt, isNaN, Promise, setTimeout, clearTimeout,
        fetch: async () => { throw new Error('no net'); },
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/core/runtime.js'), 'utf8'), sandbox);
    vm.runInContext(src + '\n;__exports__ = {' + exports + '};', sandbox);
    return sandbox.__exports__;
}

const RAW_OK = JSON.stringify({ list: { A: { provider: '5plus1' } }, active: 'A', bindings: {} });

// ---------- PresetManager ----------
test('配置解析失败：只读降级 + 原数据不覆写 + rescue 留底', () => {
    const store = { 'ai-grading-presets': '{bad json' };
    const { PresetManager: pm } = load('preset.js', 'PresetManager', store);
    pm.init();
    assert.strictEqual(pm._writeDisabled, true, '应进入只读降级');
    assert.strictEqual(pm.save(), false, '降级期保存必须被拦截');
    assert.strictEqual(store['ai-grading-presets'], '{bad json', '原数据不得被覆写');
    assert.strictEqual(store['ai-grading-presets-rescue'], '{bad json', '原始字节应存 rescue');
});

test('配置读取异常（标签休眠类）：零写入降级', () => {
    const store = {};
    const { PresetManager: pm } = load('preset.js', 'PresetManager', store, { getThrows: true });
    pm.init();
    assert.strictEqual(pm._writeDisabled, true);
    assert.strictEqual(pm.save(), false);
    assert.ok(!('ai-grading-presets' in store), '不得产生任何写入');
});

test('正常保存旋转备份到 -prev（误写可回滚）', () => {
    const store = { 'ai-grading-presets': RAW_OK };
    const { PresetManager: pm } = load('preset.js', 'PresetManager', store);
    pm.init();
    pm.data.list.B = {};
    assert.strictEqual(pm.save(), true);
    // 语义级断言：-prev 保留了包含旧内容 A 的上一版快照（init 期间迁移自保存可能已轮转一次）
    assert.ok(store['ai-grading-presets-prev'], '上一版应留底');
    const prev = JSON.parse(store['ai-grading-presets-prev']);
    assert.ok(prev.list.A, '留底内容是上一版数据');
    assert.ok(JSON.parse(store['ai-grading-presets']).list.B, '新数据已写入');
});

test('首次使用（无键）：初始化默认并保存（语义不变）', () => {
    const store = {};
    const { PresetManager: pm } = load('preset.js', 'PresetManager', store);
    pm.init();
    assert.strictEqual(pm._writeDisabled, false);
    assert.ok(pm.data.list['默认配置']);
    assert.ok(store['ai-grading-presets'], '首启仍正常落盘');
});

test('结构损坏进入只读降级，原始字节保留', () => {
    const raw = JSON.stringify({ list: null, active: 'A', bindings: {} });
    const store = { 'ai-grading-presets': raw };
    const { PresetManager: pm } = load('preset.js', 'PresetManager', store);
    pm.init();
    assert.strictEqual(pm._writeDisabled, true);
    assert.strictEqual(pm.save(), false);
    assert.strictEqual(store['ai-grading-presets'], raw);
    assert.strictEqual(store['ai-grading-presets-rescue'], raw);
});

// ---------- ProviderManager / WorkflowManager ----------
test('供应商/工作流解析失败：同款只读降级 + rescue', () => {
    const store = { 'ai-grading-providers-v2': '{bad', 'ai-grading-workflows': '{bad' };
    const { ProviderManager, WorkflowManager } = load('ai-engine.js', 'ProviderManager, WorkflowManager', store);
    ProviderManager.init();
    WorkflowManager.init();
    assert.strictEqual(ProviderManager._writeDisabled, true);
    assert.strictEqual(WorkflowManager._writeDisabled, true);
    assert.strictEqual(ProviderManager.save(), false);
    assert.strictEqual(WorkflowManager.save(), false);
    assert.strictEqual(store['ai-grading-providers-v2'], '{bad');
    assert.strictEqual(store['ai-grading-workflows'], '{bad');
    assert.strictEqual(store['ai-grading-providers-v2-rescue'], '{bad');
    assert.strictEqual(store['ai-grading-workflows-rescue'], '{bad');
});

// ---------- HistoryManager ----------
test('历史读取失败：不再显式重置存储（#293）', async () => {
    const store = { 'ai-grading-history': '[{"id":1}]' };
    const { HistoryManager } = load('history.js', 'HistoryManager', store, { getThrows: true });
    await HistoryManager.init();
    assert.strictEqual(store['ai-grading-history'], '[{"id":1}]', '原历史不得被重置为 []');
    assert.strictEqual(HistoryManager._writeDisabled, true);
});

test('历史解析失败：rescue 留底 + 不覆写', async () => {
    const store = { 'ai-grading-history': '{bad' };
    const { HistoryManager } = load('history.js', 'HistoryManager', store);
    await HistoryManager.init();
    assert.strictEqual(store['ai-grading-history'], '{bad', '损坏数据不得被覆写');
    assert.strictEqual(store['ai-grading-history-rescue'], '{bad');
    assert.strictEqual(HistoryManager._writeDisabled, true);
});

test('历史容量按消息的 UTF-8 字节计算，并将已有备份计入同一预算', async () => {
    const previous = JSON.stringify([{ id: 'old', aiComment: '留存' }]);
    const rescue = JSON.stringify([{ id: 'archive', aiComment: '评语'.repeat(14) }]);
    const store = { 'ai-grading-history': previous, 'ai-grading-history-rescue': rescue };
    const historyBudget = Buffer.byteLength(JSON.stringify(previous)) + Buffer.byteLength(JSON.stringify(rescue)) + 30;
    const { HistoryManager } = load('history.js', 'HistoryManager', store, { historyBudget });
    await HistoryManager.init();
    HistoryManager.records[0].aiComment += '批'.repeat(15);
    assert.equal(HistoryManager.save(), false);
    assert.throws(() => HistoryManager._persistReviewRecords(HistoryManager.records), /尚未保存/);
    assert.equal(store['ai-grading-history'], previous);
    assert.equal(store['ai-grading-history-rescue'], rescue);
});

test('超预算的历史仍可通过删除已导出的记录缩减，保留现有备份', async () => {
    const previous = JSON.stringify([{ id: 'old', aiComment: '评语'.repeat(30) }, { id: 'keep' }]);
    const rescue = JSON.stringify([{ id: 'archive', aiComment: '评语'.repeat(30) }]);
    const store = { 'ai-grading-history': previous, 'ai-grading-history-rescue': rescue };
    const { HistoryManager } = load('history.js', 'HistoryManager', store, { historyBudget: 120 });
    await HistoryManager.init();
    assert.equal(await HistoryManager.removeRecords(new Set(['old'])), true);
    assert.deepEqual(JSON.parse(store['ai-grading-history']).map(r => r.id), ['keep']);
    assert.equal(store['ai-grading-history-rescue'], rescue);
});

test('过大的损坏历史原样保留，启动时不再复制到备份', async () => {
    const raw = '{' + '评语'.repeat(60);
    const store = { 'ai-grading-history': raw };
    const { HistoryManager } = load('history.js', 'HistoryManager', store, { historyBudget: 120 });
    await HistoryManager.init();
    assert.equal(HistoryManager._writeDisabled, true);
    assert.deepEqual(store, { 'ai-grading-history': raw });
});

test('答题卡直接写入图片存储，历史保存过程从未写入新图片原文', async () => {
    const store = {};
    const { HistoryManager, ImageStore } = load('history.js', 'HistoryManager, ImageStore', store, {
        historyBudget: 1024, window: { aiGradingState: { saveImages: true } },
    });
    await HistoryManager.init();
    let finishImage;
    ImageStore.save = (_, images) => {
        assert.equal(images[0], 'A'.repeat(2048));
        return new Promise(resolve => { finishImage = resolve; });
    };
    HistoryManager.add({
        pageUrl: '/', taskIdentifier: 'task', imageBase64s: ['A'.repeat(2048)],
        imageUrls: ['data:image/jpeg;base64,' + 'A'.repeat(2048)],
    });
    const [record] = JSON.parse(store['ai-grading-history']);
    assert.equal(record.imageBase64s, undefined);
    assert.deepEqual(record.imageUrls, ['[图片已存储]']);
    assert.equal(store['ai-grading-history-rescue'], undefined);
    finishImage();
});

test('历史和备份达到 80% 提示一次，清理后再次跨线会重新提示', async () => {
    const store = { 'ai-grading-history-rescue': 'a'.repeat(38) };
    const messages = [];
    const { HistoryManager } = load('history.js', 'HistoryManager', store, {
        historyBudget: 100, showToast: message => messages.push(message),
    });
    await HistoryManager.init();
    HistoryManager.records = [{ id: 'test', comment: 'a'.repeat(20) }];
    assert.equal(HistoryManager.save(), true);
    assert.equal(HistoryManager.save(), true);
    assert.equal(messages.filter(message => message.includes('80%')).length, 1);
    assert.equal(await HistoryManager.removeRecords(new Set(['test'])), true);
    HistoryManager.records = [{ id: 'next', comment: 'a'.repeat(20) }];
    assert.equal(HistoryManager.save(), true);
    assert.equal(messages.filter(message => message.includes('80%')).length, 2);
});

test('无人批改在共享历史达到上限时保存本机记录和答题卡，局部写入失败会返回失败', async () => {
    const main = JSON.stringify([{ id: 'keep' }]);
    const store = { 'ai-grading-history': main, 'ai-grading-history-rescue': 'a'.repeat(55) };
    const { HistoryManager, ImageStore } = load('history.js', 'HistoryManager, ImageStore', store, {
        historyBudget: 100, window: { aiGradingState: { saveImages: true } },
    });
    await HistoryManager.init();
    const archived = new Map();
    ImageStore.saveLocalHistory = async (entry, images) => archived.set(entry.record.id, { entry, images });
    const makeRecord = () => ({
        gradingMode: 'unattended', pageUrl: '/', taskIdentifier: 'task',
        imageBase64s: ['image'], aiComment: '批'.repeat(50), finalScore: 3,
    });
    const record = makeRecord();
    assert.equal(await HistoryManager.add(record), true);
    assert.equal(store['ai-grading-history'], main);
    assert.deepEqual(archived.get(record.id).images, ['image']);
    assert.equal(HistoryManager.getById(record.id).finalScore, 3);
    assert.equal(await HistoryManager.update(record.id, { finalScore: 4 }), true);
    assert.equal(HistoryManager.getById(record.id).finalScore, 4);
    ImageStore.removeLocalHistory = async ids => ids.forEach(id => archived.delete(id));
    assert.equal(await HistoryManager.removeRecords(new Set([record.id])), true);
    assert.equal(archived.size, 0);
    ImageStore.saveLocalHistory = async () => { throw Error('quota'); };
    assert.equal(await HistoryManager.add(makeRecord()), false);
    assert.equal(store['ai-grading-history'], main);
});

// ---------- #293 审计修正点 ----------
test('降级期保存被拦时可见提示（不静默假成功）', () => {
    const toasts = [];
    const store = { 'ai-grading-presets': '{bad' };
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'preset.js'), 'utf8');
    const sandbox = {
        console: { log: () => {}, warn: () => {}, error: () => {} }, window: {}, document: null,
        SCRIPT_CONFIG: { DEFAULT_ENDPOINT: 'x', DEFAULT_MODEL: 'y' },
        GM_getValue: (k, d) => (k in store ? store[k] : d),
        GM_setValue: (k, v) => { store[k] = v; },
        showToast: (m) => { toasts.push(m); },
        Math, JSON, Date, Error, RegExp, String, Number, Array, Object, parseFloat, parseInt, isNaN,
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/core/runtime.js'), 'utf8'), sandbox);
    vm.runInContext(src + '\n;__exports__ = { PresetManager };', sandbox);
    const pm = sandbox.__exports__.PresetManager;
    pm.init();
    pm.save();
    assert.ok(toasts.length > 0, '拦截保存必须有可见提示');
    assert.ok(toasts.some(t => /未保存/.test(t)), '提示须说明未持久化');
});

test('降级期惰性探活：存储恢复后退出降级且保留内存修改（#297 语义）', () => {
    const store = { 'ai-grading-presets': '{bad' };
    const { PresetManager: pm } = load('preset.js', 'PresetManager', store);
    pm.init();
    assert.strictEqual(pm._writeDisabled, true);
    // 用户在保护期做的修改（内存）
    pm.data.list.UserEdit = { question: 'x' };
    // 模拟瞬态故障恢复：主键变回可解析
    store['ai-grading-presets'] = RAW_OK;
    const r = pm.save();
    assert.strictEqual(r, false, '本次保存仍未持久化（诚实返回）');
    assert.strictEqual(pm._writeDisabled, false, '降级应已解除');
    assert.ok(pm.data.list.UserEdit, '探活成功不得覆盖内存——用户修改必须保留（#297）');
    assert.strictEqual(pm.save(), true, '后续保存正常');
    assert.ok(JSON.parse(store['ai-grading-presets']).list.UserEdit, '再次保存后用户修改持久化');
    assert.ok(JSON.parse(store['ai-grading-presets']).list.A, '原方案必须同时保留');
});

test('历史图片迁移失败保留 base64（不得删除，#293 审计实锤）', async () => {
    const raw = JSON.stringify([{ id: 'r1', imageBase64s: ['AAA'], imageUrls: [] }]);
    const store = { 'ai-grading-history': raw };
    const m = load('history.js', 'HistoryManager, ImageStore', store);
    m.ImageStore.save = async () => { throw new Error('idb down'); };
    await m.HistoryManager.init();
    assert.ok(m.HistoryManager.records[0].imageBase64s, '迁移失败的 base64 必须保留');
    assert.deepStrictEqual(m.HistoryManager.records[0].imageBase64s, ['AAA']);
});

test('updater 恢复只补缺失键，不覆写现存配置', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'updater.js'), 'utf8');
    const m = src.match(/function restoreConfigIfMissing\([^)]*\) \{[\s\S]*?\n\}/);
    assert.ok(m, 'restoreConfigIfMissing 未找到');
    const store = {
        'ai-grading-presets': '{"list":{"NEW":{}}}',        // 现存（用户新版）
        'ai-grading-config-backup': JSON.stringify({ presets: '{"list":{"OLD":{}}}', providers: '{"providers":{}}' }),
    };
    const sandbox = {
        console: { log: () => {}, warn: () => {}, error: () => {} },
        GM_getValue: (k, d) => (k in store ? store[k] : d),
        GM_setValue: (k, v) => { store[k] = v; },
        JSON, String, Number, Array, Object,
    };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/core/runtime.js'), 'utf8'), sandbox);
    vm.runInContext(m[0] + '\n;__f = restoreConfigIfMissing;', sandbox);
    sandbox.__f();
    assert.strictEqual(store['ai-grading-presets'], '{"list":{"NEW":{}}}', '现存配置不得被备份覆写');
    assert.strictEqual(store['ai-grading-providers-v2'], '{"providers":{}}', '缺失键应从备份补回');
});

// ---------- 导入净化（#296） ----------
test('导入净化：危险 scoring 字段回落安全默认', () => {
    const store = {};
    const { PresetManager: pm } = load('preset.js', 'PresetManager', store);
    const clean = pm.sanitizePreset({
        question: 'q',
        scoring: {
            roundMethod: 'random',
            roundStep: '999',
            units: [{ label: 'A', maxScore: 'x', roundStep: 0.5 }, 'garbage']
        }
    });
    assert.strictEqual(clean.scoring.roundMethod, 'round', '非法 roundMethod 回落');
    assert.strictEqual(clean.scoring.roundStep, 1, '非法 roundStep 回落');
    assert.strictEqual(clean.scoring.units[0].roundStep, 0.5, '合法单元步长保留');
    assert.strictEqual(clean.scoring.units[0].maxScore, null, '非法满分须重新填写');
    assert.strictEqual(typeof clean.scoring.units[1], 'object', '垃圾单元清洗为对象');
    assert.strictEqual(JSON.stringify(pm.sanitizePreset(null)), '{}', 'null 不当方案');
    assert.strictEqual(JSON.stringify(pm.sanitizePreset([1, 2])), '{}', '数组不当方案');
});

test('导入净化：scoring.diligence 真字段净化（#315 G2，防 NaN 分）', () => {
    const store = {};
    const { PresetManager: pm } = load('preset.js', 'PresetManager', store);
    const clean = pm.sanitizePreset({ scoring: { diligence: { enabled: 'x', maxBonus: 'big', decayPower: 'abc' } } });
    assert.strictEqual(clean.scoring.diligence.enabled, false);
    assert.strictEqual(clean.scoring.diligence.maxBonus, 3);
    assert.strictEqual(clean.scoring.diligence.decayPower, 2, '真字段 decayPower 必须净化（NaN 分之源）');
    const good = pm.sanitizePreset({ scoring: { diligence: { enabled: true, maxBonus: 5, decayPower: 3 } } });
    assert.strictEqual(good.scoring.diligence.decayPower, 3, '合法值保留');
});

test('导入净化：diligence 非数值回落安全默认（#299 R3，防 NaN 分）', () => {
    const store = {};
    const { PresetManager: pm } = load('preset.js', 'PresetManager', store);
    const clean = pm.sanitizePreset({ diligence: { enabled: 'yes', maxBonus: 'big', decayPower: 'x' } });
    assert.strictEqual(clean.diligence.enabled, false);
    assert.strictEqual(clean.diligence.maxBonus, 3);
    assert.strictEqual(clean.diligence.decayPower, 2, '非法衰减指数回落 2（NaN 分之源）');
    const clean2 = pm.sanitizePreset({ diligence: { enabled: true, maxBonus: 5, decayPower: 3 } });
    assert.strictEqual(clean2.diligence.enabled, true);
    assert.strictEqual(clean2.diligence.maxBonus, 5);
    assert.strictEqual(clean2.diligence.decayPower, 3);
});

test('输入框按顺序区分明确零分、待填写和正分，整题满分须为正', () => {
    const inputs = [4, 0].map(maxScore => ({ label: '22.1', maxScore, element: { placeholder: '满分' + maxScore } }));
    const { PresetManager: pm } = load('preset.js', 'PresetManager', {}, {
        window: { __AI_MARKER_ADAPTER__: { getScoreInputs: () => inputs } }
    });
    const scoring = { units: [] };
    pm.getCurrentConfig = () => ({ scoring });
    assert.deepStrictEqual(Array.from(pm.getScoringUnits(), u => u.maxScore), [4, 0]);
    assert.equal(pm.validateScoringUnits().valid, true);
    inputs[1].element.placeholder = '';
    assert.equal(pm.validateScoringUnits().valid, false);
    for (const [values, valid] of [[[4, 0], true], [[0, 4], true], [[0, 0], false], [[4, null], false],
        [[4, ''], false], [[4, '0x'], false], [[4, -1], false], [[4, '0'], true]]) {
        scoring.units = pm.sanitizePreset({ scoring: { units: values.map(maxScore => ({ maxScore })) } }).scoring.units;
        assert.equal(pm.validateScoringUnits().valid, valid, JSON.stringify(values));
    }
});
