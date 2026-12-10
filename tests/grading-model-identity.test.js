const test = require('node:test');
const assert = require('node:assert/strict');
const { env, load, vm } = require('./_audit-harness');

function gradingFixture(responses) {
    const fixture = env();
    const { sb, cfg } = fixture;
    sb.GM_getValue = (_key, fallback) => fallback;
    sb.GM_setValue = () => {};
    load(fixture, 'src/core/config.js');
    load(fixture, 'src/core/score.js');
    load(fixture, 'src/core/ai-engine.js');
    load(fixture, 'src/core/prompt.js');
    sb.responses = responses;
    sb.workflow = {
        model: { provider: '5plus1官方', model: 'aimarker-fast' },
        dualEval: { enabled: true, threshold: 1,
            secondary: {provider: '校内模型', model: 'grader-b'},
            arbitration: {provider: '5plus1官方', model: 'aimarker-pro'} }
    };
    sb.transport = async (_prompt, _images, config) => {
        const response = sb.responses[config.model];
        if (typeof response === 'number') throw sb.withGradingModel(Object.assign(new Error('private response'), {
            status: response
        }), config);
        return response;
    };
    vm.runInContext(`
        ProviderManager.getCallConfig = (provider, model) => ({provider, model, endpoint:'https://grading.test', apiKey:'synthetic-secret'});
        callAIWithRetry = transport;
    `, sb);
    cfg.scoring = {maxScore:10, roundStep:1};
    return { ...fixture, grade: () => sb.callDualEvaluation(['synthetic'], {...cfg, workflowSnapshot: sb.workflow}) };
}
const parsed = score => '【答案复述】已作答\n【评分依据】按标准核对\n【得分】' + score;

test('双评及三评分别保存实际评分模型，依据带有对应标识', async () => {
    const e = gradingFixture({'aimarker-fast':parsed(2), 'grader-b':parsed(2), 'aimarker-pro':parsed(3)});
    const consensus = await e.grade();
    assert.equal(e.sb.formatGradingModel(consensus.dualEval.modelA), '5plus1API/aimarker-fast');
    assert.equal(e.sb.formatGradingModel(consensus.dualEval.modelB), '校内模型/grader-b');
    assert.match(consensus.scoringBasis, /【模型A】 5plus1API\/aimarker-fast/);
    assert.match(consensus.scoringBasis, /【模型B】 校内模型\/grader-b/);
    e.sb.responses['grader-b']=parsed(4);
    const result = await e.grade();
    assert.equal(result.dualEval.result, 'arbitration');
    assert.equal(e.sb.formatGradingModel(result.dualEval.arbitrationModel), '5plus1API/aimarker-pro');
});

test('双评单边、全边与仲裁错误均保留具体角色与 HTTP 状态', async () => {
    const e = gradingFixture({'aimarker-fast':404, 'grader-b':parsed(4), 'aimarker-pro':504});
    const checked = [];
    async function failure() {
        await assert.rejects(e.grade(), error => {
            const text = e.sb.gradingFailureMessage(error);
            checked.push(text);
            assert.ok(!text.includes('private response'));
            return true;
        });
    }
    await failure();
    e.sb.responses['grader-b']=502;
    await failure();
    e.sb.responses['aimarker-fast']=parsed(2);
    e.sb.responses['grader-b']=parsed(4);
    await failure();
    assert.match(checked[0], /模型A：接口不存在或模型未找到（HTTP 404） · 5plus1API\/aimarker-fast/);
    assert.match(checked[1], /模型A：.+HTTP 404.+aimarker-fast；模型B：网关错误（HTTP 502） · 校内模型\/grader-b/);
    assert.match(checked[2], /仲裁模型：网关错误（HTTP 504） · 5plus1API\/aimarker-pro/);
});

test('单份失败重试读取已保存配置而不重建当前答卷上下文', async () => {
    const { sb } = env();
    const context = sb.createGradingContext();
    context.configuration = {scoring:{maxScore:10},gradingMode:'normal', rubric:'原标准'};
    let version = 0;
    context.refreshScoreSettings = () => {
        if (version !== 1) return false;
        version++;
        context.configuration = {...context.configuration, rubric:'新标准'};
        context.gradingMode = 'trial';
        return true;
    };
    const calls = [];
    const result = await sb.requestGradingWithAnswerRecovery(context, async () => {
        calls.push(context.configuration.rubric);
        if (calls.length === 1) {
            version++;
            throw Object.assign(new Error('网关错误'), {status:502});
        }
        return {score: 1};
    });
    assert.deepEqual(calls, ['原标准','新标准']);
    assert.equal(result.score, 1);
    assert.equal(context.gradingMode, 'trial');
    assert.equal(sb.aiGradingState.activeRun, context);
});
