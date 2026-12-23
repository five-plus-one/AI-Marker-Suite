const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const primary = 'https://api.ai.five-plus-one.com/v1/chat/completions';
const backup = 'https://api-sh.ai.five-plus-one.com/v1/chat/completions';
const fixed = 'https://api-hk.ai.five-plus-one.com/v1/chat/completions';
const custom = 'https://custom.example/v1/chat/completions';
const id = '20260101000000123456789abcdef12Abcde123';
const message = '数据库出错，请联系管理员';
const outage = (detail = message, code = '', type = 'new_api_error') => ({
    status: 500,
    responseHeaders: 'Content-Type: application/json\r\nX-Oneapi-Request-Id: ' + id + '\r\n',
    responseText: JSON.stringify({ error: { type, code, message: detail + ' (request id: ' + id + ')' } })
});
const ok = { status: 200, responseText: '{"choices":[{"message":{"content":"收到"}}]}' };
const stream = 'data: {"choices":[{"delta":{"content":"部分内容"}}]}\n\n';
const network = req => req.onerror({ status: 0, responseText: '' });

function setup(...responses) {
    const urls = [], updates = [], delays = [];
    let now = 1000;
    const context = vm.createContext({
        SCRIPT_CONFIG: { DEFAULT_ENDPOINT: primary, SHANGHAI_ENDPOINT: backup, DEFAULT_MODEL: 'aimarker-fast' },
        console: { log() {}, warn() {}, error() {} }, URL, TextEncoder,
        window: { aiGradingState: {} }, document: {}, showInsufficientBalanceDialog() {},
        Date: class extends Date { static now() { return now; } },
        setTimeout(callback, ms) {
            if (ms === 120000) return setTimeout(callback, ms).unref();
            delays.push(ms);
            return setTimeout(callback, 0);
        },
        clearTimeout,
        GM_xmlhttpRequest(req) {
            urls.push(req.url);
            const response = responses.shift();
            assert.equal(req.method, 'POST');
            if (req.url !== custom) assert.equal(req.redirect, 'error');
            assert.ok(response, '出现额外的评分请求');
            queueMicrotask(() => typeof response === 'function' ? response(req) : req.onload({ finalUrl: req.url, ...response }));
            return { abort() { req.onabort?.(); } };
        }
    });
    for (const file of ['runtime', 'ai-engine']) {
        vm.runInContext(fs.readFileSync('src/core/' + file + '.js', 'utf8'), context, { filename: file + '.js' });
    }
    return {
        urls, updates, delays, context, tick(ms) { now += ms; },
        call: (config = {}) => context.callAI('评分练习', ['image'], {
            endpoint: primary, apiKey: 'fixture', officialApiLine: 'primary', model: 'aimarker-fast', ...config
        }, update => updates.push(update))
    };
}

test('流式过滤后连接中断仍提示检查敏感词，保留当前线路', async () => {
    const a = setup(req => {
        req.onprogress({ responseText: stream + 'data: {"choices":[{"finish_reason":"content_filter"}]}\n\n' });
        network(req);
    }, ok);
    assert.equal(await a.call(), '收到');
    assert.deepEqual(a.delays, [5000]);
    assert.deepEqual(a.urls, [primary, primary]);
});

test('请求异常结束时识别回调中的过滤原因，普通断网仍提示检查网络', async () => {
    for (const failure of [
        req => req.onerror({ responseText: '{"error":{"code":"content_filter"}}' }),
        req => req.ontimeout({ responseText: stream + 'data: {"error":{"type":"content_filter"}}' }),
        req => req.onabort({ responseText: 'content_filter' }),
    ]) {
        const a = setup(failure);
        await assert.rejects(a.call({ retryPolicy: { maxRetries: 0 } }), { code: 'AI_CONTENT_FILTER' });
        assert.deepEqual(a.urls, [primary]);
        assert.deepEqual(a.updates, []);
    }
    const a = setup(network);
    await assert.rejects(a.call({ retryPolicy: { maxRetries: 0 } }), { code: 'AI_NETWORK' });
});

test('主线路中断，备用鉴权失败后回到主线路，连续批改避开故障线路', async () => {
    const a = setup(network, outage(), ok, ok);
    assert.equal(await a.call(), '收到');
    assert.equal(await a.call(), '收到');
    assert.deepEqual(a.urls, [primary, backup, primary, primary]);
    assert.equal(a.updates.filter(s => s.includes('另一条')).length, 2);
    assert.deepEqual(a.delays, []);
});

test('上次成功的备用线路发生故障时立即撤销缓存，恢复后按用户设置选线', async () => {
    const a = setup(network, ok, outage(), ok, ok);
    await a.call();
    await a.call();
    await a.call();
    assert.deepEqual(a.urls, [primary, backup, backup, primary, primary]);
});

test('鉴权错误只短期避让，过期后主动回到首选线路', async () => {
    const a = setup(outage('Database error, please contact the administrator'), ok, ok, ok);
    await a.call();
    a.tick(59999);
    await a.call();
    a.tick(1);
    await a.call();
    assert.deepEqual(a.urls, [primary, backup, backup, primary]);
});

test('两条线路都不可用时停止请求，保留简洁提示并在冷却后重试', async () => {
    const a = setup(outage(), outage(), ok);
    const budget = { remaining: 4 };
    const unavailable = error => {
        assert.equal(error.code, 'AI_ROUTE_UNAVAILABLE');
        assert.equal(a.context.gradingFailureMessage(error), '评分线路暂时不可用，请稍后重试');
        return true;
    };
    await assert.rejects(a.call({ requestBudget: budget }), unavailable);
    assert.equal(budget.remaining, 2);
    await assert.rejects(a.call({ requestBudget: budget }), unavailable);
    assert.equal(budget.remaining, 2);
    assert.deepEqual(a.urls, [primary, backup]);
    a.tick(60000);
    await a.call();
    assert.deepEqual(a.urls, [primary, backup, primary]);
});

test('最后一次网络错误保留本轮已确认的服务故障', async () => {
    const a = setup(network, outage(), network);
    await assert.rejects(a.call(), { code: 'AI_ROUTE_UNAVAILABLE', status: 500 });
    assert.deepEqual(a.urls, [primary, backup, primary]);
});

test('次数为零或共享次数已用完时停止，下一份答卷仍会避让', async () => {
    for (const limits of [{ retryPolicy: { maxRetries: 0 } }, { requestBudget: { remaining: 1 } }]) {
        const a = setup(outage(), ok);
        await assert.rejects(a.call(limits), { code: 'AI_ROUTE_UNAVAILABLE' });
        assert.deepEqual(a.urls, [primary]);
        await a.call();
        assert.deepEqual(a.urls, [primary, backup]);
    }
});

test('无人值守每次换线都先核验答卷并消耗原有重试次数', async () => {
    const a = setup(network, outage(), ok);
    const reasons = [];
    const budget = { remaining: 2, async retry(delay, reason) { reasons.push(reason); this.remaining--; return true; } };
    await a.call({ unattendedRetryBudget: budget });
    assert.equal(budget.remaining, 0);
    assert.deepEqual(reasons, ['alternate-route', 'alternate-route']);
    assert.deepEqual(a.urls, [primary, backup, primary]);
    const b = setup(network, outage());
    budget.remaining = 1;
    await assert.rejects(b.call({ unattendedRetryBudget: budget }), { code: 'AI_ROUTE_UNAVAILABLE' });
    assert.deepEqual(b.urls, [primary, backup]);
});

test('等待期间暂停或更换答卷时停止评分', async () => {
    const controller = new AbortController();
    const a = setup(outage());
    await assert.rejects(a.call({ signal: controller.signal, unattendedRetryBudget: {
        remaining: 3, async retry() { controller.abort(); return true; }
    } }), /主动暂停/);
    assert.deepEqual(a.urls, [primary]);
    const b = setup(outage());
    await assert.rejects(b.call({ unattendedRetryBudget: {
        remaining: 3, async retry() { throw Object.assign(new Error('已换卷'), { code: 'GRADING_CONTEXT_CHANGED' }); }
    } }), { code: 'GRADING_CONTEXT_CHANGED' });
    assert.deepEqual(b.urls, [primary]);
});

test('其他服务端错误、缺少编号、上下文不符或第三方响应沿用原重试策略', async () => {
    const db = outage();
    for (const response of [outage('模型计算失败'), outage(message, 'unknown'), outage(message, '', 'upstream'),
        { ...db, responseHeaders: '' }, { ...db, responseHeaders: db.responseHeaders.replace(id, id.slice(0, -1) + 'X') },
        { ...db, responseHeaders: db.responseHeaders + 'X-Oneapi-Request-Id: other\r\n' },
        { ...db, responseText: JSON.stringify({ ...JSON.parse(db.responseText), usage: {} }) },
        { status: 429, responseText: '{}' }, { status: 500, responseText: '数据库出错，请联系管理员' }]) {
        const a = setup(response, ok);
        await a.call();
        assert.deepEqual(a.urls, [primary, primary]);
    }
    const b = setup(db, ok);
    await b.call({ endpoint: custom, officialApiLine: undefined });
    assert.deepEqual(b.urls, [custom, custom]);
});

test('已收到成功响应头、已输出或错误回调带有响应时保护本次结果', async () => {
    for (const response of [
        req => { req.onreadystatechange({ readyState: 2, status: 200 }); req.onerror(); },
        req => req.onerror({ responseText: stream }),
        req => req.onerror({ status: 200 }),
        req => req.onerror({ responseHeaders: 'Content-Type: text/event-stream' }),
        req => { req.onprogress({ loaded: 128 }); req.onerror(); },
        req => { req.onreadystatechange({ readyState: 2, status: 500 }); req.onerror(); },
        req => { req.onprogress({ responseText: stream }); req.ontimeout(); },
        req => { req.onprogress({ responseText: stream }); req.onerror(); },
        req => { req.onprogress({ responseText: stream }); req.onload(outage()); },
        req => { req.onreadystatechange({ readyState: 2, status: 200 }); req.onload(outage()); },
        { status: 200, responseText: stream },
        { status: 502, responseText: stream }
    ]) {
        const a = setup(response);
        await assert.rejects(a.call(), error => error.code !== 'AI_ROUTE_UNAVAILABLE' && !/额外/.test(error.message));
        assert.deepEqual(a.urls, [primary]);
    }
});

test('未收到响应的网络中止按普通瞬态错误重试', async () => {
    const a = setup(req => req.onabort(), ok);
    assert.equal(await a.call(), '收到');
    assert.deepEqual(a.urls, [primary, backup]);
});

test('计费限制、令牌失效或模型权限问题保留原因', async () => {
    for (const status of [401, 402, 403]) {
        const a = setup({ status, responseText: '{}' });
        await assert.rejects(a.call(), { status });
        assert.deepEqual(a.urls, [primary]);
    }
    const b = setup(outage(message, 'insufficient_quota'));
    await assert.rejects(b.call(), { code: 'BILLING_LIMIT' });
    assert.deepEqual(b.urls, [primary]);
});

test('手选线路只在首选和已授权备用之间切换，重新验证或配置更新后重新选线', async () => {
    const a = setup(network, outage(), ok, ok, outage(), ok);
    const selected = { officialApiLine: 'hongKong', endpoint: fixed };
    await a.call(selected);
    assert.deepEqual(a.urls, [fixed, backup, fixed]);
    a.context.rememberVerifiedOfficialRoute({ success: true, revision: 0, line: 'backup', preferred: 'backup', endpoint: backup });
    await a.call({ officialApiLine: 'backup' });
    await assert.rejects(a.call({ retryPolicy: { maxRetries: 0 } }));
    assert.ok(a.context.applyOfficialApiRoutes({ revision: 1, official: {
        defaultEndpointId: 'primary', endpoints: [{ id: 'primary', name: '新线路', endpoint: primary }]
    } }));
    await a.call();
    assert.deepEqual(a.urls, [fixed, backup, fixed, backup, primary, primary]);
});

test('手动测试连接遇到鉴权服务故障时直接验证可用的备用线路', async () => {
    const a = setup(outage(), ok);
    const result = await a.context.verifyOfficialApiKey('fixture', { endpoint: primary });
    assert.equal(result.success, true);
    assert.equal(result.endpoint, backup);
    assert.deepEqual(a.urls, [primary, backup]);
    const b = setup(outage(), outage());
    const failed = await b.context.verifyOfficialApiKey('fixture', { endpoint: primary });
    assert.equal(failed.reason, 'busy');
    assert.deepEqual(b.urls, [primary, backup]);
});

test('等待重试期间另一份请求确认线路不可用时停止访问', async () => {
    const a = setup(network, outage());
    await assert.rejects(a.call({ unattendedRetryBudget: {
        remaining: 2,
        async retry() {
            await assert.rejects(a.call({ officialApiLine: 'backup', retryPolicy: { maxRetries: 0 } }),
                { code: 'AI_ROUTE_UNAVAILABLE' });
            return true;
        }
    } }), { code: 'AI_ROUTE_UNAVAILABLE' });
    assert.deepEqual(a.urls, [primary, backup]);
});

test('旧配置的迟到故障不会改变新配置的线路选择', async () => {
    const a = setup(req => {
        assert.ok(a.context.applyOfficialApiRoutes({ revision: 1, official: {
            endpoint: primary, backupEndpoint: backup
        } }));
        req.onload(outage());
    }, ok);
    await assert.rejects(a.call({ retryPolicy: { maxRetries: 0 } }), { code: 'AI_ROUTE_UNAVAILABLE' });
    await a.call();
    assert.deepEqual(a.urls, [primary, primary]);
});

test('服务器响应刚开始时主动暂停，后续回调与超时均不会再次评分', async () => {
    const controller = new AbortController();
    const a = setup(req => {
        req.onprogress({ responseText: stream });
        controller.abort();
        req.onerror();
        req.ontimeout();
        req.onload(outage());
    });
    await assert.rejects(a.call({ signal: controller.signal }), /主动暂停/);
    assert.deepEqual(a.urls, [primary]);
});
