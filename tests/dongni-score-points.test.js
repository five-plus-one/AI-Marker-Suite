const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const code = readFileSync(path.join(__dirname, '../src/adapters/dongni/score-points.js'), 'utf8');
const { readDongniPointUnits, fillDongniPointScores } = vm.runInNewContext(
    code + '\n({ readDongniPointUnits, fillDongniPointScores })', { console: { warn() {} } });

function fixture() {
    const details = [
        { label: '甲', fullScore: 1, paperReadId: 'read', score: 0.5 },
        { label: '乙', fullScore: 1, paperReadId: 'read', score: '' }
    ];
    const parent = { scoreList: [{ label: '第6题', paperReadId: 'read', fullScore: 2, score: 0.5, pointDetail: details }] };
    const models = [{ itemType: 1 }, { itemType: 2 }, ...details.map((detail, index) => ({
        ...detail, index: '0-' + index, trueIndex: index + 2, choiceStatus: 2, step: 0.5
    }))];
    const vm = {
        boardType: '3', type: 1, autoSubmit: false, $nextTick: queueMicrotask,
        scorePointListModel: models, effectScoreList: models.slice(2),
        get scorePointList() { return parent.scoreList; },
        currQuesBlock: { paperRead: [{ paperReadId: 'read', structureNumber: '第6题',
            scoreValue: 2, pointNumber: 2, step: 0.5, pointDetail: details.map(point => ({
                scoreName: point.label, scoreValue: 1
            })) }] },
        $refs: Object.fromEntries(models.slice(2).map(entry => ['key-score-' + entry.trueIndex, [{ $el: {
            querySelector() { return { get value() { return String(entry.score); }, closest: () => ({}) }; }
        } }]])),
        pointScoreChange(score, index, entry) {
            entry.score = score;
            parent.scoreList[0].pointDetail[index - 2].score = score;
            parent.scoreList[0].score = parent.scoreList[0].pointDetail.reduce((sum, item) => sum + Number(item.score), 0);
        }
    };
    const state = { identity: 'sheet', data: [{ paperReadId: 'read' }], vm, parent, board: { contains: () => true,
        ownerDocument: { querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} } } };
    const scoreBoard = {
        _state: () => state, _images: () => ['paper'], _visible: () => true,
        _valid: (score, unit) => Number.isFinite(score) && score >= 0 && score <= unit.maxScore && score % 0.5 === 0,
        _fillError: () => false, _current: () => true
    };
    return { vm, state, scoreBoard };
}

test('给分点按原站位置排序，同一小题内保留独立满分与步长', () => {
    const { scoreBoard, state } = fixture();
    const units = readDongniPointUnits(scoreBoard, state);
    assert.deepEqual(Array.from(units, unit => [unit.label, unit.index, unit.trueIndex, unit.maxScore, unit.roundStep]),
        [['甲', 0, 2, 1, 0.5], ['乙', 1, 3, 1, 0.5]]);
    state.data[0].paperReadId = '另一小题';
    assert.equal(readDongniPointUnits(scoreBoard, state).length, 0);
});

test('父组件原地修改分值后写入失败，完整恢复给分点与小题分', async () => {
    const { scoreBoard, state, vm } = fixture();
    const change = vm.pointScoreChange;
    const before = JSON.stringify(state.parent.scoreList);
    vm.pointScoreChange = function (score, index, entry) {
        change.call(this, score, index, entry);
        if (index === 3) throw new Error('第二项写入失败');
    };
    assert.equal(await fillDongniPointScores(scoreBoard, state, [1, 1]), false);
    assert.equal(JSON.stringify(state.parent.scoreList), before);
    assert.deepEqual(vm.effectScoreList.map(entry => entry.score), [0.5, '']);
    assert.equal(scoreBoard._pending, undefined);
});
