const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname, '../src/core/marker-account.js'), 'utf8');
const origin = 'https://tools.aimarking.five-plus-one.com';

test('分享码、工具站链接和文件夹路径', () => {
    const { ctx } = bridge();
    const key = 'a'.repeat(64) + '.' + 'b'.repeat(48);
    assert.equal(ctx.markerShareKey('abcd-efgh ijkl-mnop'), 'ABCDEFGHIJKLMNOP');
    assert.equal(ctx.markerShareKey(origin + '/#presets=' + key), key);
    assert.equal(ctx.markerShareKey('https://example.org/#presets=' + key), '');
    assert.equal(ctx.markerShareKey('invalid'), '');
    assert.equal(ctx.cloudPresetPath({ id:'a', parent:'b', name:'阅读' }, [{ id:'b', name:'语文' }]), '语文 / 阅读');
});

test('首次分享、后续更新沿用链接和分享码，远端先修改时停止写入', async () => {
    const {ctx} = bridge();
    const doc = { name:'方案', preset:{ answer:'A', rubric:'B' } };
    const items = [];
    const calls = [];
    const cmd = async c => {
        calls.push(c.action);
        if (c.action === 'save') items[0] = { ...items[0], name:c.name, parent:c.parent, id:'id', revision:'saved' };
        if (c.action === 'share') Object.assign(items[0], { revision:'shared', code:'ABCDEFGHIJKLMNOP', share:'link' });
        return {items};
    };
    const created = await ctx.publishMarkerPreset(doc, null, true, cmd);
    assert.equal(created.code, 'ABCDEFGHIJKLMNOP');
    assert.equal(ctx.markerSource(doc.name).revision, 'shared');
    const updated = await ctx.publishMarkerPreset(doc, ctx.markerSource(doc.name), true, cmd);
    assert.equal(updated.share, created.share);
    items[0].revision = 'other';
    await assert.rejects(ctx.publishMarkerPreset(doc, ctx.markerSource(doc.name), false, cmd), /changed/);
    assert.deepEqual(calls, ['list','save','share','list','save','list']);
});

function bridge() {
    const storage = new Map();
    const local = {
        question: { text: '计算速度', images: ['abc'], key: 'private' },
        answer: { text: '答案' }, rubric: { text: '标准' }, retryPolicy: { resumeSeconds: 7, token: 'private' },
        apiKey: 'private', scoring: { units: [{ label: '一', maxScore: 10, token: 'private' }] },
        studentAnswer: 'private', provider: { key: 'private' }
    };
    const replies = [], window = { aiGradingState: {}, postMessage: data => data.type === 'marker-preset-result' ? replies.push(data) : assert.equal(data.type, 'marker-preset-ready'),
        addEventListener: (type, handler) => { window[type] = handler; } };
    window.top = window;
    const ctx = { window, crypto: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
        location: { origin, pathname: '/', hash: '#presets' },
        PresetManager: { data: { list: { test: local }, active: 'test' } },
        GM_getValue: key => storage.get(key), GM_setValue: (key, value) => storage.set(key, value),
        GM_deleteValue: key => storage.delete(key), GM_openInTab: url => {ctx.location.hash = new URL(url).hash;},
        showToast() {}
    };
    vm.runInNewContext(source, ctx);
    const send = (data, extra = {}) => window.message({ source: window, origin,
        data: { id: 'test', type: 'marker-preset-transfer', ...data }, ...extra });
    return { ctx, local, storage, send, replies };
}

test('工具站加载后立即接收首个方案请求，登录初始化可稍后执行', () => {
    const main = fs.readFileSync(path.join(__dirname, '../src/core/main.js'), 'utf8');
    const boot = main.slice(main.lastIndexOf('const adapter = window.__AI_MARKER_ADAPTER__;', main.indexOf("document.addEventListener('DOMContentLoaded', init)")), main.indexOf('async function runNewTaskOnboardingFlow'));
    const { ctx, send, replies } = bridge();
    Object.assign(ctx, { document: { readyState: 'complete' }, navigator: { userAgent: 'Chrome/120' },
        SCRIPT_CONFIG: { VERSION: 'test' }, setTimeout() {}, init() {} });
    vm.runInNewContext(boot, ctx);
    ctx.openMarkerPresets(true);
    send({ action: 'read', nonce: ctx.location.hash.slice('#presets=local-'.length) });
    assert.equal(replies[0].ok, true);
});

test('上传方案使用一次性校验码，限定工具站、窗口、路径，保留题图和重试设置', () => {
    const { ctx, storage, send, replies } = bridge();
    ctx.location.origin = 'https://example.com';
    ctx.installMarkerPresetTransfer();
    assert.equal(ctx.window.message, undefined);
    ctx.location.origin = origin;
    ctx.installMarkerPresetTransfer();
    ctx.openMarkerPresets(true);
    const nonce = ctx.location.hash.slice('#presets=local-'.length);
    assert.match(nonce, /^[a-f0-9]{32}$/);
    const read = { action: 'read', nonce };
    send(read, { origin: 'https://example.com' });
    send(read, { source: {} });
    assert.equal(replies.length, 0);
    send({ ...read, nonce: '0'.repeat(32) });
    assert.equal(replies.pop().ok, false);
    send(read);
    const reply = replies.pop();
    assert.equal(reply.ok, true);
    assert.equal(reply.document.preset.question.images[0], 'abc');
    assert.equal(reply.document.preset.retryPolicy.resumeSeconds, 7);
    assert.equal(reply.document.preset.scoring.units[0].maxScore, 10);
    assert.doesNotMatch(JSON.stringify(reply), /private/);
    assert.equal(storage.size, 0);
    send(read);
    assert.equal(replies.pop().ok, false);
});

test('过期上传失效，接收仅暂存并等待教师确认', () => {
    const { ctx, storage, local, send, replies } = bridge();
    ctx.installMarkerPresetTransfer();
    ctx.openMarkerPresets(true);
    const saved = storage.get('ai-marker-preset-outgoing');
    saved.expires = 1;
    send({ action: 'read', nonce: saved.nonce });
    assert.equal(replies.pop().ok, false);
    assert.equal(storage.size, 0);
    ctx.location.hash = '#presets';
    send({action:'receive', document:{type:'ai-marker-preset', name:'新方案', preset:local},
        source:{share:'ABCDEFGHIJKLMNOP',revision:'a'.repeat(32), token:'private'}});
    assert.equal(replies.pop().ok, true);
    const incoming = storage.get('ai-marker-preset-incoming');
    assert.equal(incoming.document.name, '新方案');
    assert.equal(incoming.source.share, 'ABCDEFGHIJKLMNOP');
    assert.equal(incoming.source.revision, 'a'.repeat(32));
    assert.doesNotMatch(JSON.stringify(incoming), /private/);
    assert.ok(incoming.expires > Date.now());
    assert.equal(ctx.PresetManager.data.active, 'test');
    assert.equal(ctx.PresetManager.data.list['新方案'], undefined);
});

test('工具站与脚本沙箱使用不同窗口代理时支持双向传递', () => {
    const { ctx, storage, send, replies } = bridge();
    const page = ctx.unsafeWindow = {};
    ctx.window.top = page;
    page.top = {};
    ctx.installMarkerPresetTransfer();
    assert.equal(ctx.window.message, undefined);
    page.top = page;
    ctx.installMarkerPresetTransfer();
    ctx.openMarkerPresets(true);
    const read = { action: 'read', nonce: ctx.location.hash.slice('#presets=local-'.length) };
    send(read, { source: {} });
    send(read, { source: page, origin: 'https://example.org' });
    assert.equal(replies.length, 0);
    send(read, { source: page });
    const document = replies.pop().document;
    send({ action: 'receive', document }, { source: page });
    assert.equal(replies.pop().ok, true);
    assert.equal(storage.get('ai-marker-preset-incoming').document.name, document.name);
});
