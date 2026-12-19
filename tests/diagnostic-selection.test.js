const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

function setup() {
    const history = [
        { timestamp: 1, taskIdentifier: 'A', presetName: 'chem', scoringSnapshot: { roundStep: 2 }, originalScore: 1, finalScore: 2, studentAnswer: 'private' },
        { timestamp: 2, taskIdentifier: 'B', presetName: 'chem', finalScore: 3 },
        { timestamp: 3, taskIdentifier: 'A', presetName: 'other', finalScore: 4 },
        { timestamp: 4, finalScore: 5 }
    ];
    const entries = [
        { at: 1, sourceMessage: 'config', details: { taskId: 'A', preset: 'chem', gradingId: 'trace' } },
        { at: 2, sourceMessage: 'request', details: { gradingId: 'trace', body: 'private' } },
        { at: 3, sourceMessage: 'other', details: { taskId: 'B', preset: 'chem' } },
        { at: 4, sourceMessage: 'unknown' }
    ];
    const gradingEvents = [{ at: 2, taskIdentifier: 'A', presetName: 'chem' }, { at: 3 }];
    const sent = [];
    const ctx = vm.createContext({
        window: {}, navigator: {}, TextEncoder, SCRIPT_CONFIG: { VERSION: '1.21.75.1' },
        HistoryManager: { _readReviewRecords: () => history },
        DiagnosticLog: { read: () => ({ entries, gradingEvents }) },
        PresetManager: { data: { list: { other: { model: 'other' }, chem: { scoring: {roundStep:1}, model:'model', answer:'private' } } } },
        ProviderManager: { data: { providers: {} }, _getDefault: () => ({providers:{}}) },
        WorkflowManager: { data: { workflows: {} } }, diagnosticModelId: id => id,
        markerUploadCredential: () => ({ accountId: 'test' }), markerRandomHex: () => 'mock',
        MARKER_TOOLS_ORIGIN: 'https://example.test',
        markerServiceRequest: async (_, report) => {
            sent.push(structuredClone(report));
            const code = 'a'.repeat(40);
            return { code, receipt: report.id, url: 'https://example.test/#diagnostic=' + code };
        }
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/core/diagnostic-export.js'), 'utf8'), ctx);
    return { ctx, sent, source: ctx.diagnosticSource(0, 4) };
}

test('按题目和方案取交集，旧日志只按批改关联，保留完整时间导出', () => {
    const { ctx, source } = setup();
    const select = filters => ctx.diagnosticSelection(source, filters);
    assert.equal(select({task:'A'}).records.length, 2);
    assert.equal(select({preset:'chem'}).records.length, 2);
    assert.equal(select({task:'B',preset:'other'}).records.length, 0);
    assert.equal(select().records.length, 4);
    assert.equal(select().logs.gradingEvents.length, 2);
    const result = select({task:'A',preset:'chem'});
    assert.equal(result.logs.entries.length, 2);
    assert.equal(result.logs.gradingEvents.length, 1);
    assert.equal(result.logs.coverage.console.lastAt, 2);
    assert.equal(result.unknown + result.unknownEvents, 2);
    assert.equal(ctx.diagnosticQuestionTitle('work_18(1-3)'), '第 18(1-3) 题');
});

test('上传只发送筛选后的摘要，方案序号与摘要一致，逐卷步长独立于当前配置', async () => {
    const { ctx, source, sent } = setup();
    const status = {}, link = {};
    const form = {
        elements:{ namedItem: () => ({value:''}) }, addEventListener(){},
        querySelector: () => status, querySelectorAll: () => []
    };
    const dialog = { querySelector: name => name === 'form' ? form : link, addEventListener(){} };
    let click;
    const button = { style:{}, addEventListener(_,fn){ click=fn; } };
    const upload = ctx.setupDiagnosticUpload(dialog, button);
    const filters = {task:'A',preset:'chem'};
    await upload(0,4,filters,source);
    assert.equal(sent.length,0);
    click({isTrusted:true});
    await upload(0,4,filters,source);
    const [report] = sent;
    assert.equal(report.records.length,1);
    assert.equal(report.records[0].preset,1);
    assert.equal(report.configuration.presets.length,1);
    assert.equal(report.configuration.presets[0].scoring.roundStep,1);
    assert.equal(report.records[0].scoringSnapshot.roundStep,2);
    assert.equal(report.records[0].originalScore,1);
    assert.equal(report.logs.length,2);
    assert.doesNotMatch(JSON.stringify(report), /private|other|unknown/);
    assert.equal(link.hidden,false);
});
