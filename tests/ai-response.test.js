const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync('src/core/ai-engine.js', 'utf8');
const officialEndpointCheck = source.slice(0, source.indexOf('const builtInOfficialEndpoints'));
// 切片从废图闸开始（callAIOnce 依赖 filterUsableImagesForAI，工单①）——
// 切片加载器对源码结构的耦合点：新增被调函数时必须同步扩展起点
const transport = source.slice(source.indexOf('function probeImageDimensions('), source.indexOf('// ========== 双评引擎 =========='));
const config = { endpoint: 'https://example.test/chat/completions', apiKey: 'test', model: 'vision' };
const event = (choice, usage) => `data: ${JSON.stringify({ choices: [choice], usage })}\n\n`;

// —— mock 已知盲区（审计 C1-M1/M2/M3/M4，勿当真实时序/传输语义的证明）——
//  1. setTimeout 是同步桩：退避等待
//     实际永不等待，延迟值与并发时序缺陷不可见 —— 只断言重试次数，不断言耗时。
//  2. onprogress 按 Tampermonkey 语义传「累计全文 responseText」（callAIOnce 依赖
//     累计重解析）；真实 GM_xmlhttpRequest 各版本行为差异需浏览器实测（审计 R5）。
//  3. onload 只给 {status, responseText}，无 statusText —— `responseText || res.statusText`
//     与 HTML 错误页清理分支未覆盖；真实用户主动暂停仍需浏览器验收。
function setup(responses, cfg, globalAborted = false) {
    const requests = [];
    const updates = [];
    const rechargeDialogs = [];
    const globalController = new AbortController();
    if (globalAborted) globalController.abort();
    const context = {
        console: { log() {}, warn() {}, error() {} },
        URL, TextEncoder, clearTimeout, document: {}, DIAGNOSTIC_SCRIPT_VERSION: 'test',
        isOfficialModelProvider: () => false,
        showInsufficientBalanceDialog: official => rechargeDialogs.push(official),
        window: { location: { hostname: 'grading.example' }, aiGradingState: { abortController: globalController } },
        setTimeout: callback => callback(),
        GM_xmlhttpRequest(options) {
            requests.push(JSON.parse(options.data));
            const response = responses.shift();
            // 超出预置次数的请求按网络错误收尾，避免 undefined 挂起测试进程
            if (!response) {
                queueMicrotask(() => options.onerror && options.onerror());
                return { abort() {} };
            }
            queueMicrotask(() => {
                if (response.kind === 'timeout') {
                    if (response.headers) options.onreadystatechange({ readyState: 2, status: 200, responseHeaders: response.headers });
                    options.ontimeout();
                } else if (response.kind === 'network') options.onerror();
                else if (response.chunks) {
                    // 流式响应：逐片触发 onprogress（responseText 为累计全文），
                    // 最后 onload 收尾 —— 复现「流式增量」真实调用序列
                    let acc = '';
                    for (const chunk of response.chunks) {
                        acc += chunk;
                        if (options.onprogress) options.onprogress({ responseText: acc });
                    }
                    options.onload({ status: response.status || 200, responseText: acc });
                } else {
                    options.onload({ status: response.status || 200, responseText: response.body, responseHeaders: response.headers });
                }
            });
            return { abort() {} };
        }
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/core/runtime.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync('src/core/diagnostic-log.js', 'utf8'), context);
    vm.runInContext(officialEndpointCheck + transport, context);
    return {
        call: () => context.callAI('题目', ['image'], cfg || config, (text) => updates.push(text)),
        requests,
        updates,
        rechargeDialogs,
        diagnostics: () => structuredClone(vm.runInContext('DiagnosticLog.read(0, Date.now()).entries', context)),
        context,
    };
}

test('编辑器 AI 识别不继承已结束批改轮次的取消信号', async () => {
    const body = event({ delta: { content: '识别完成' }, finish_reason: 'stop' });
    const e = setup([{ body }], { ...config }, true);
    assert.equal(await e.call(), '识别完成');
    assert.equal(e.requests.length, 1);
});

test('线路测试接受 20 秒后返回的正常响应，并在 30 秒后结束挂起的请求', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let request, aborts = 0;
    const context = vm.createContext({
        SCRIPT_CONFIG: { DEFAULT_ENDPOINT: config.endpoint, DEFAULT_MODEL: config.model },
        setTimeout, clearTimeout,
        GM_xmlhttpRequest(options) {
            request = options;
            return { abort() { aborts++; options.onabort(); } };
        },
    });
    vm.runInContext(source, context);

    const slow = context.checkOfficialApiConnection(config.endpoint, config.apiKey, undefined, 30_000);
    assert.equal(request.timeout, 30_000);
    t.mock.timers.tick(20_000);
    request.onload({ status: 200, responseText: '{"choices":[{"message":{"content":"收到"}}]}' });
    assert.equal(await slow, 'connected');
    assert.equal(aborts, 0);

    const stalled = context.checkOfficialApiConnection(config.endpoint, config.apiKey, undefined, 30_000);
    t.mock.timers.tick(30_000);
    assert.equal(await stalled, 'timeout');
    assert.equal(aborts, 1);
});

test('请求失败保留 HTTP 状态、供应商和模型，过滤上游敏感信息', async () => {
    for (const [status, reason] of [[404, '接口不存在或模型未找到'], [502, '网关错误'], [503, '网关错误'],
        [504, '网关错误'], [500, '服务端错误'], [401, '连接已失效'], [403, '服务拒绝访问'], [429, '请求过于频繁']]) {
        const e = setup([{ status, body: '{"error":{"message":"hidden-upstream-secret"}}' }], {
            ...config, provider: 'official', model: 'qwen3.8-flash', retryPolicy: { maxRetries: 0 }
        });
        await assert.rejects(e.call(), error => {
            assert.equal(error.status, status);
            assert.equal(error.provider, '5plus1API');
            assert.equal(error.model, 'qwen3.8-flash');
            assert.equal(error.modelTarget, '5plus1API/qwen3.8-flash');
            const display = e.context.gradingFailureMessage(error);
            assert.ok(display.includes(reason));
            assert.ok(display.includes('HTTP ' + status));
            assert.equal(display.split(error.modelTarget).length, 2);
            assert.ok(!display.includes('hidden-upstream-secret'));
            return true;
        });
    }
});

test('内容过滤用完请求重试次数后提示核对敏感词和可能的涉政内容', async () => {
    const filtered = { finish_reason: 'content_filter', message: { content: '得分：8' } };
    for (const response of [
        { body: JSON.stringify({ choices: [filtered] }) },
        { chunks: [event({ delta: { content: '得分：8' } }), event(filtered), 'data: [DONE]\n\n'] },
        { body: 'data: {"error":{"type":"content_filter","message":"private"}}\n\n' },
        { body: '{"error":{"code":"content_filter"}}' },
        { status: 400, body: '{"error":{"code":"content_filter","message":"private"}}' },
        { status: 503, body: '{"error":{"message":"finish_reason: content_filter (private)"}}' },
    ]) {
        const e = setup([response, response, response, response]);
        await assert.rejects(e.call(), error => {
            assert.equal(error.code, 'AI_CONTENT_FILTER');
            const display = e.context.gradingFailureMessage(error);
            assert.match(display, /检查.*敏感词/);
            assert.match(display, /可能.*涉政内容/);
            assert.doesNotMatch(display, /网络|private|content_filter|HTTP/i);
            return true;
        });
        assert.equal(e.requests.length, 4);
    }
});

test('内容过滤与其它请求错误共用次数，重试成功只采用完整评分', async () => {
    const filtered = { body: event({ delta: { content: '得分：2' }, finish_reason: 'content_filter' }) };
    const success = { body: event({ delta: { content: '得分：8' }, finish_reason: 'stop' }) };
    for (const unattended of [false, true]) {
        const budget = { remaining: 2, async retry() { this.remaining--; return true; } };
        const e = setup([filtered, { kind: 'network' }, success], { ...config,
            unattendedRetryBudget: unattended ? budget : undefined, retryPolicy: { maxRetries: 2 } });
        assert.equal(await e.call(), '得分：8');
        assert.equal(e.requests.length, 3);
        if (unattended) assert.equal(budget.remaining, 0);
    }
});

test('正常回答中提及过滤标记时仍可读取评分', async () => {
    const content = 'content_filter 是题目中的变量名。得分：8';
    const body = event({ delta: { content }, finish_reason: 'stop' });
    assert.equal(await setup([{ body }]).call(), content);
});

test('自定义供应商显示名称或主机名，忽略 URL 中的凭证和路径', () => {
    const { context } = setup([]);
    const config = { endpoint: 'https://secret-user:secret-pass@vision.example.com/private-key?api_key=secret', model: 'vendor/vision:free' };
    assert.equal(context.formatGradingModel(config), 'vision.example.com/vendor/vision:free');
    assert.equal(context.formatGradingModel({ ...config, provider: '物理组' }), '物理组/vendor/vision:free');
    assert.equal(context.formatGradingModel({ ...config, model: 'sk-secret-secret' }), '');
    assert.equal(context.formatGradingModel(null), '');
    assert.equal(context.formatGradingModel({ model: 'undefined' }), '');
});

test('Ling 关闭长思考发送 thinking.disabled 并保留输出上限', async () => {
    const { call, requests } = setup([{ body: event({ delta: { content: '得分：8' }, finish_reason: 'stop' }) }],
        { ...config, model: 'Ling-3.2-flash', reasoningEffort: 'disabled' });
    assert.equal(await call(), '得分：8');
    assert.deepEqual(requests[0].thinking, { type: 'disabled' });
    assert.equal(Object.hasOwn(requests[0], 'reasoning_effort'), false);
    assert.equal(requests[0].max_tokens, 4096);
});

test('非 Ling 模型不发送 Ling 思考参数，错误选择在请求前拒绝', async () => {
    const body = event({ delta: { content: '得分：8' }, finish_reason: 'stop' });
    const ordinary = setup([{ body }], { ...config, reasoningEffort: 'minimal' });
    await ordinary.call();
    assert.equal(ordinary.requests[0].reasoning_effort, 'minimal');
    assert.equal(Object.hasOwn(ordinary.requests[0], 'thinking'), false);
    const invalid = setup([], { ...config, reasoningEffort: 'disabled' });
    await assert.rejects(invalid.call(), /仅支持 Ling/);
    assert.equal(invalid.requests.length, 0);
});

test('累计流只处理新数据，拆分 SSE 行和尾行不重复回调', async () => {
    const reasoning = event({ delta: { reasoning_content: '核对' }, finish_reason: null });
    const content = event({ delta: { content: '得分：8' }, finish_reason: null });
    const end = 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] });
    const { call, updates } = setup([{ chunks: [reasoning.slice(0, 12), reasoning.slice(12), content, end] }],
        { ...config });
    assert.equal(await call(), '得分：8');
    assert.deepEqual(updates, ['得分：8']);
});

test('默认请求携带输出上限并取得思考后的评分正文', async () => {
    const body = event({ delta: { reasoning_content: '思考'.repeat(6000) }, finish_reason: null }) +
        event({ delta: { content: '得分：12' }, finish_reason: null }) +
        event({ delta: {}, finish_reason: 'stop' }) + 'data: [DONE]\n\n';
    const { call, requests } = setup([{ body }]);
    assert.equal(await call(), '得分：12');
    assert.equal(requests[0].max_tokens, 4096);
    assert.equal(requests.length, 1);
});

test('输出上限截断时升级为接口额度重试一次', async () => {
    const truncated = event({ delta: { content: '得分：1' }, finish_reason: 'length' });
    const full = event({ delta: { content: '得分：8' }, finish_reason: null }) +
        event({ delta: {}, finish_reason: 'stop' }) + 'data: [DONE]\n\n';
    const { call, requests } = setup([{ body: truncated }, { body: full }]);
    assert.equal(await call(), '得分：8');
    assert.equal(requests.length, 2);
    assert.equal(requests[0].max_tokens, 4096);
    assert.equal(Object.hasOwn(requests[1], 'max_tokens'), false);
});

test('升级重试后仍截断则停止并报结果不完整', async () => {
    const truncated = event({ delta: { content: '得分：1' }, finish_reason: 'length' });
    const { call, requests } = setup([{ body: truncated }, { body: truncated }]);
    await assert.rejects(call(), /结果不完整/);
    assert.equal(requests.length, 2);
});

test('接口默认额度截断时不使用部分评分或重复请求', async () => {
    const body = event({ delta: { content: '得分：1' }, finish_reason: 'length' });
    const { call, requests } = setup([{ body }], { ...config, outputLimitEnabled: false });
    await assert.rejects(call(), /结果不完整/);
    assert.equal(requests.length, 1);
});

test('官方快速批改超时重试后按 4096、8192、16384 提额，并消耗总重试次数', async () => {
    const truncated = event({ delta: { content: '得分：1' }, finish_reason: 'length' }, { completion_tokens: 4096 });
    const exhaustedByReasoning = event({ delta: { reasoning_content: '核对' }, finish_reason: 'length' }, {
        completion_tokens: 8192, completion_tokens_details: { reasoning_tokens: 8192 },
    });
    const full = event({ delta: { content: '得分：8' }, finish_reason: 'stop' }, { completion_tokens: 9200 });
    const requestBudget = { remaining: 4 };
    const { call, requests, diagnostics } = setup([
        { kind: 'timeout' }, { body: truncated }, { body: exhaustedByReasoning }, { body: full },
    ], {
        ...config, endpoint: 'https://api.ai.five-plus-one.com/v1/chat/completions', model: 'aimarker-fast', outputLimitEnabled: false,
        requestBudget, retryPolicy: { maxRetries: 3 },
    });
    assert.equal(await call(), '得分：8');
    assert.equal(requests.length, 4);
    assert.equal(requestBudget.remaining, 0);
    assert.deepEqual(requests[1], requests[0]);
    assert.equal(Object.hasOwn(requests[0], 'max_tokens'), false);
    assert.equal(Object.hasOwn(requests[0], 'max_completion_tokens'), false);
    for (const [index, cap] of [[2, 8192], [3, 16384]]) {
        assert.equal(Object.hasOwn(requests[index], 'max_tokens'), false);
        assert.equal(requests[index].max_completion_tokens, cap);
    }
    const attempts = diagnostics().filter(entry => entry.message === '发出模型请求');
    assert.deepEqual(attempts.map(entry => entry.details.maxOutputTokens), [null, null, 8192, 16384]);
});

test('官方快速批改到达总输出重试上限，仍截断时停止', async () => {
    const truncated = event({ delta: { content: '得分：1' }, finish_reason: 'length' }, { completion_tokens: 9000 });
    const { call, requests } = setup([{ body: truncated }, { body: truncated }], {
        ...config, endpoint: 'https://api.ai.five-plus-one.com/v1/chat/completions', model: 'aimarker-fast', maxOutputTokens: 8192,
    });
    await assert.rejects(call(), error => error.code === 'OUTPUT_TRUNCATED');
    assert.equal(requests.length, 2);
    assert.equal(requests[0].max_tokens, 8192);
    assert.equal(Object.hasOwn(requests[1], 'max_tokens'), false);
    assert.equal(requests[1].max_completion_tokens, 16384);
});

test('关闭超时重试时保持旧行为：状态不明不重复发送请求', async () => {
    const { call, requests } = setup([{ kind: 'timeout' }], { ...config, retryPolicy: { retryOnTimeout: false } });
    await assert.rejects(call(), /请求超时/);
    assert.equal(requests.length, 1);
});

test('超时默认退避重试，全部失败后抛出超时错误', async () => {
    const { call, requests } = setup([
        { kind: 'timeout' }, { kind: 'timeout' }, { kind: 'timeout' }, { kind: 'timeout' }
    ]);
    await assert.rejects(call(), /请求超时/);
    assert.equal(requests.length, 4, '应为 1 次原始请求 + 3 次退避重试');
});

test('超时重试后成功则返回结果', async () => {
    const body = event({ delta: { content: '得分：9' }, finish_reason: null }) +
        event({ delta: {}, finish_reason: 'stop' }) + 'data: [DONE]\n\n';
    const { call, requests } = setup([{ kind: 'timeout' }, { body }]);
    assert.equal(await call(), '得分：9');
    assert.equal(requests.length, 2);
});

test('模型返回空内容默认退避重试', async () => {
    const empty = event({ delta: {}, finish_reason: 'stop' }) + 'data: [DONE]\n\n';
    const body = event({ delta: { content: '得分：5' }, finish_reason: null }) +
        event({ delta: {}, finish_reason: 'stop' }) + 'data: [DONE]\n\n';
    const { call, requests } = setup([{ body: empty }, { body }]);
    assert.equal(await call(), '得分：5');
    assert.equal(requests.length, 2);
});

test('关闭空响应重试时不重复发送请求', async () => {
    const empty = event({ delta: {}, finish_reason: 'stop' }) + 'data: [DONE]\n\n';
    const { call, requests } = setup([{ body: empty }], { ...config, retryPolicy: { retryOnEmpty: false } });
    await assert.rejects(call(), /未返回可用内容/);
    assert.equal(requests.length, 1);
});

test('maxRetries 可配置为 0 时等价于不重试', async () => {
    const responses = [{ kind: 'timeout' }, { status: 429, body: '限流' }, { status: 503, body: '暂时无法使用' },
        { body: event({ delta: {}, finish_reason: 'length' }) }];
    for (const response of responses) {
        const requestBudget = { remaining: 3 };
        const { call, requests } = setup([response], { ...config, requestBudget, retryPolicy: { maxRetries: 0 } });
        await assert.rejects(call());
        assert.equal(requests.length, 1);
        assert.equal(requestBudget.remaining, 0);
    }
});

test('超时与服务端错误共享重试次数', async () => {
    const requestBudget = { remaining: Infinity };
    const { call, requests } = setup([
        { kind: 'timeout' }, { status: 503, body: '暂时无法使用' }, { kind: 'timeout' },
    ], { ...config, requestBudget, retryPolicy: { maxRetries: 2 } });
    await assert.rejects(call(), /请求超时/);
    assert.equal(requests.length, 3);
    assert.equal(requestBudget.remaining, 0);
});

test('明确的服务端错误退避重试（实现上限 2 次，#C1-A8 修正旧名「至多一次」）', async () => {
    const body = event({ delta: { content: '完成' }, finish_reason: 'stop' });
    const { call, requests } = setup([{ status: 503, body: '忙' }, { body }]);
    assert.equal(await call(), '完成');
    assert.equal(requests.length, 2);
});

test('服务端错误重试耗尽后抛出（1 次原始 + 2 次退避，共 3 次请求）', async () => {
    const { call, requests } = setup([
        { status: 503, body: '忙' }, { status: 503, body: '忙' }, { status: 503, body: '忙' },
    ]);
    await assert.rejects(call(), error => error.status === 503 && error.message.includes('服务暂时不可用'));
    assert.equal(requests.length, 3, 'serverRetried<2 的上限 = 最多 2 次服务端重试');
});

test('流式响应缺少结束标记时退避重试，耗尽后仍报未完整结束', async () => {
    const incomplete = event({ delta: { content: '得分：1' }, finish_reason: null });
    const { call, requests } = setup([
        { body: incomplete }, { body: incomplete }, { body: incomplete }, { body: incomplete }
    ]);
    await assert.rejects(call(), /未完整结束/);
    assert.equal(requests.length, 4, '应为 1 次原始请求 + 3 次退避重试');
});

test('限流后截断时停止请求并保留待核查状态', async () => {
    const truncated = event({ delta: { reasoning_content: '思考' }, finish_reason: 'length' });
    const { call, requests } = setup([
        { status: 429, body: JSON.stringify({ error: { message: 'rate limit' } }) },
        { body: truncated }
    ], { ...config, outputLimitEnabled: false });
    await assert.rejects(call(), /结果不完整/);
    assert.equal(requests.length, 2);
});

test('请求频率限流自动重试，确认为账户额度不足时提示充值', async () => {
    const network = setup([
        { status: 429, body: JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'request quota per minute exceeded' } }) },
        { body: event({ delta: { content: '得分：8' }, finish_reason: 'stop' }) },
    ]);
    assert.equal(await network.call(), '得分：8');
    assert.equal(network.requests.length, 2);
    assert.equal(network.rechargeDialogs.length, 0);

    const billing = setup([
        { status: 429, body: JSON.stringify({ error: { code: 'insufficient_user_quota', message: 'raw provider message' } }) },
    ]);
    await assert.rejects(billing.call(), error => error.code === 'BILLING_LIMIT' && error.message === '当前批改账户额度不足');
    assert.equal(billing.requests.length, 1);
    assert.equal(billing.rechargeDialogs.length, 1);
});

test('普通 JSON 响应的截断标记同样阻止评分', async () => {
    const body = JSON.stringify({ choices: [{ message: { content: '得分：1' }, finish_reason: 'length' }] });
    const { call, requests } = setup([{ body }], { ...config, outputLimitEnabled: false });
    await assert.rejects(call(), /结果不完整/);
    assert.equal(requests.length, 1);
});

// ---------- 流式增量路径（onprogress，审计 C1-M1 补覆盖）----------
test('流式增量：多分片 onprogress 累计拼接出完整评分（分片拼接）', async () => {
    // 分片边界故意切在一条 data: JSON 中间，验证跨片拼接；
    // onprogress 每次传累计全文，实现应重解析累计文本而非增量追加（否则会拼出重复文本）
    const c1 = 'data: {"choices":[{"delta":{"content":"得分："}';
    const c2 = ',"finish_reason":null}]}\n\n' +
        event({ delta: { content: '12' }, finish_reason: null }) +
        event({ delta: {}, finish_reason: 'stop' }) + 'data: [DONE]\n\n';
    const { call, requests, updates } = setup([{ chunks: [c1, c2] }]);
    assert.equal(await call(), '得分：12', '两个 delta 跨分片应拼接为完整正文');
    assert.equal(requests.length, 1);
    assert.ok(updates.includes('得分：'), 'onprogress 阶段应推送中间进度，实际: ' + JSON.stringify(updates));
    assert.equal(updates[updates.length - 1], '得分：12', '最后一条流式进度应为完整正文');
    assert.ok(updates.every(u => !u.includes('得分：得分')), '累计重解析不得产生重复拼接: ' + JSON.stringify(updates));
});

test('流式中断（缺结束标记）→ 瞬态退避重试后恢复（中断恢复）', async () => {
    // 第一请求：有正文但无 finish_reason / [DONE]（流式中断）→ 报「未完整结束」
    // → 瞬态退避重试（#211）→ 第二请求完整流式成功。验证中断后的自动恢复链路。
    const partial = event({ delta: { content: '得分：9' }, finish_reason: null });
    const good = event({ delta: { content: '得分：9' }, finish_reason: null }) +
        event({ delta: {}, finish_reason: 'stop' }) + 'data: [DONE]\n\n';
    const { call, requests, updates } = setup([{ chunks: [partial.slice(0, 30), partial.slice(30)] }, { chunks: [good] }]);
    assert.equal(await call(), '得分：9', '中断重试成功后应返回第二次的完整结果');
    assert.equal(requests.length, 2, '中断应触发 1 次瞬态退避重试');
    assert.ok(updates.some(u => u.includes('响应未完整结束')), '应向 UI 通知中断并自动重试，实际: ' + JSON.stringify(updates));
});


test('diagnostics preserve request models, gateway IDs and timeout retries across attempts', async () => {
    const { call, diagnostics, requests } = setup([
        { kind: 'timeout', headers: 'X-Oneapi-Request-Id: gateway-first\r\n' },
        {
            body: event({ delta: { content: 'private-student-answer' }, finish_reason: 'stop' },
                { prompt_tokens: 24, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 8 } }),
            headers: 'x-oneapi-request-id: gateway-second\r\nSet-Cookie: private-cookie\r\n',
        },
    ], {
        ...config, model: 'custom/vision:pro', apiKey: 'private-key',
        endpoint: 'https://private-user:private-password@example.test/private-path?secret=private-query',
        retryPolicy: { retryOnTimeout: true },
    });
    await call();
    const [first, timeout, retry, second, success] = diagnostics().map(entry => entry.details);
    assert.deepEqual(requests.map(request => request.model), ['custom/vision:pro', 'custom/vision:pro']);
    assert.equal(first.model, requests[0].model);
    assert.equal(first.endpoint, 'example.test');
    assert.equal(timeout.attemptId, first.attemptId);
    assert.equal(timeout.requestId, 'gateway-first');
    assert.equal(timeout.outcome, 'timeout');
    assert.equal(retry.reason, '请求超时');
    assert.equal(retry.callId, first.callId);
    assert.equal(second.callId, first.callId);
    assert.notEqual(first.attemptId, second.attemptId);
    assert.equal(success.attemptId, second.attemptId);
    assert.equal(success.requestId, 'gateway-second');
    assert.equal(success.httpStatus, 200);
    assert.equal(success.outcome, 'success');
    assert.deepEqual([success.inputTokens, success.outputTokens, success.cachedTokens], [24, 12, 8]);
    assert.match(first.url, /example\.test\/private-path/);
    assert.equal(first.body.messages[0].content[0].text, '题目');
    assert.match(success.responseText, /private-student-answer/);
    assert.equal(success.responseHeaders['set-cookie'], undefined);
    assert.doesNotMatch(JSON.stringify(diagnostics()), /private-(?:user|password|query|key|cookie)/);
});

test('批改诊断故障不改变模型返回结果，独立请求沿用原有传输流程', async () => {
    const body = event({ delta: { content: '得分：8' }, finish_reason: 'stop' });
    const controller = new AbortController();
    const { call, context } = setup([{ body }, { body }], { ...config, signal: controller.signal });
    let diagnosticCalls = 0;
    vm.runInContext('DiagnosticLog', context).grading = () => { diagnosticCalls++; throw Error('Diagnostic failure'); };
    assert.equal(await call(), '得分：8');
    assert.equal(diagnosticCalls, 0);
    context.window.aiGradingState.activeRun = { controller };
    assert.equal(await call(), '得分：8');
    assert.equal(diagnosticCalls, 1);
});
