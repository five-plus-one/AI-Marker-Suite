const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const calculator = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/core/score.js'), 'utf8') + '\nScoreCalculator');
const scoringConfig = { roundStep: 2, roundMethod: 'round' };
function calculate(aiScore, options = {}) {
    return calculator.calculate({ aiScore, scoringConfig, maxScore: 8, diligenceLevel: 0, ...options });
}

test('单总分保留步长调整前后的分数', () => {
    for (const raw of [1, 3, 5]) {
        const result = calculate(raw);
        assert.equal(result.finalScore, raw + 1);
        assert.equal(result.breakdown.adjustments.join(''), '原始得分 ' + raw + ' 分，按 2 分步长调整为 ' + (raw + 1) + ' 分');
    }
    assert.equal(calculate(0).breakdown.adjustments.length, 0);
    assert.equal(calculate(7, { maxScore: 7 }).breakdown.adjustments.length, 0);
    assert.equal(calculate(1, { scoringConfig: { roundStep: 1 } }).breakdown.adjustments.length, 0);
});

test('分项与总分按各自实际使用的步长说明', () => {
    const aiUnitScores = [{ score: 1, maxScore: 4, roundStep: 1 }, { score: 0.6, maxScore: 4, roundStep: 0.25 }];
    const split = calculate(1.6, { aiUnitScores });
    assert.equal(split.breakdown.adjustments.length, 1);
    assert.match(split.breakdown.adjustments[0], /第 2 项原始得分 0.6 分，按 0.25 分步长调整为 0.5 分/);
    const total = calculate(1.6, { aiUnitScores, totalOnly: true });
    assert.equal(total.breakdown.adjustments.length, 2);
    assert.equal(total.finalScore, 2);
});

test('给分、扣分和小数规则触发提示，题号与允许的满分跳过', () => {
    const warning = text => calculator.rubricWarning(text, { maxScore: 7, roundStep: 2 });
    for (const text of ['答对一个给1分', '每空 １ 分', '错一处扣0.5分', '计一分', '得**1**分']) assert.ok(warning(text));
    for (const text of ['第1问满分2分', '给7分', '不给1分', '写对得2分', '']) assert.equal(warning(text), '');
});
