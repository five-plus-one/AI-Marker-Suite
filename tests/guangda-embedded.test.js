const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStub, loadOne } = require('./_adapter-matrix.js');

function fixture(host = 'pj.yixx.cn') {
    const origin = `https://${host}`;
    const sb = makeStub({ host, path: '/njs_3025/iframe' });
    sb.location.origin = origin;
    sb.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
    sb.setTimeout = fn => setTimeout(fn, 0);
    sb.setInterval = fn => setInterval(fn, 1);
    sb.clearInterval = clearInterval;
    sb.abortableGradingDelay = async () => {};
    sb.fetchImageAsBase64 = async () => 'synthetic-image';
    sb.nativeQuestionContext = (units, question) => ({ units, question });
    const { winner: adapter, errors } = loadOne(sb, 'guangda');
    assert.deepEqual(errors, []);

    const visible = { getClientRects: () => [{}], isConnected: true };
    const task = { testh: 'TEST', kmh: 'G', dth: '182', dtmc: '18(2)' };
    const board = { $options: { name: 'painter' }, tz: task, isDrawDone: true, isplyj: 0, ishp: false, autoSubmit: false };
    const activeMode = { ...visible, textContent: '给分点' };
    const paperLabel = { ...visible };
    const group = { ...visible,
        querySelector: () => ({ textContent: task.dtmc }),
        querySelectorAll: () => [step] };
    let writes = 0, saves = 0, clicks = 0, withConfirm = true, receipt = true;
    const step = { ...visible, querySelectorAll: () => Array.from({ length: 7 }, (_, score) => ({
        ...visible, textContent: String(score), click() {
            writes++;
            board.vks[0].pjdt = { df: score, vPjxt: [{ isShow: true, sjtm: task.dtmc,
                vPjbz: [{ df: score, fullScore: 6, gfstr: '0;1;2;3;4;5;6' }] }] };
        }
    })) };
    const doc = {
        URL: `${origin}/njs_2002/pc`,
        location: new URL(`${origin}/njs_2002/pc#/painter`),
        querySelector: () => ({ closest: () => ({ __vue__: board }) }),
        querySelectorAll(selector) {
            return { '.score-type.active-type': [activeMode], '.score.big-score': [group], '.jl label': [paperLabel] }[selector] || [];
        }
    };
    const frame = { ...visible, contentWindow: { location: doc.location, document: doc } };
    sb.document.querySelector = () => frame;
    const panel = { autoSubmit: false, showDialog: false, records: [],
        $el: { querySelector: () => ({ ...visible, click() {
            clicks++;
            if (withConfirm) panel.showDialog = true;
            else save();
        } }) },
        $refs: { fsTipsDialog: { $refs: { sureBtn: { ...visible, click() {
            panel.showDialog = false;
            save();
        } } } } }
    };
    board.$refs = { scoreWrap: panel };
    board.$nextTick = async () => { panel.autoSubmit = board.autoSubmit; };
    function next(id, { draw = true } = {}) {
        const parts = ['front', 'back'].map(side => `https://rescenter-1301246127.cos.ap-guangzhou.myqcloud.com/fixture/${id}-${side}.jpg?t1=1`);
        const paper = { ...task, mh: id, ksh: id, ddh: '7', isSubmit: true, tjstatus: 0, imgUrl: parts,
            pjdt: { df: 0, vPjxt: [{ isShow: true, sjtm: task.dtmc,
                vPjbz: [{ df: '', fullScore: 6, gfstr: '0;1;2;3;4;5;6' }] }] } };
        board.vks = [paper];
        paperLabel.textContent = `密号：${paper.mh}`;
        if (draw) board.painter = { answer: { answers: [{ ksh: id, ddh: '7',
            img: parts.map(src => ({ src, complete: true, naturalWidth: 900, naturalHeight: 400 })) }] } };
    }
    function save() {
        saves++;
        if (!receipt) return;
        panel.records.push({ ...board.vks[0], ddh: 9 });
        next('paper-b');
    }
    next('paper-a');
    return { adapter, sb, panel, board, frame, activeMode, next,
        writes: () => writes, saves: () => saves, clicks: () => clicks,
        withConfirm: value => { withConfirm = value; }, receipt: value => { receipt = value; } };
}

test('gdyj.yixx.cn 的内嵌阅卷入口使用同源页面', () => {
    const { adapter, frame } = fixture('gdyj.yixx.cn');
    assert.equal(adapter.isMarkingPage(), true);
    frame.contentWindow.location = new URL('https://pj.yixx.cn/njs_2002/pc#/painter');
    assert.equal(adapter.isMarkingPage(), false);
});

test('同源内嵌阅卷读取当前小题、最大分和全部图像，跳过留在页面的旧图', async () => {
    const f = fixture(), a = f.adapter;
    assert.equal(await a.detectMarkingPage(), true);
    assert.equal(a.getQuestionContext().question, '18(2)');
    assert.equal(a.getScoreInputs()[0].maxScore, 6);
    assert.equal(a.getScoreInputs()[0].roundStep, 1);
    const sources = await a.gatherAnswerImages();
    assert.equal(sources.length, 2);
    assert.equal(await a.fetchImageAsBase64(sources[0]), 'synthetic-image');
    f.next('paper-b', { draw: false });
    assert.equal(a.getPaperIdentity(), '');
    assert.equal((await a.gatherAnswerImages()).length, 0);
    await assert.rejects(() => a.fetchImageAsBase64(sources[0]), /当前答卷/);
    f.frame.contentWindow.location = new URL('https://unrelated.example/#/painter');
    assert.equal(a.isMarkingPage(), false);
});

test('原站自动提交、回评、其他给分模式及无效分值都不会填写', async () => {
    const f = fixture(), a = f.adapter;
    await a.gatherAnswerImages();
    f.panel.autoSubmit = true;
    assert.equal(a.getGradingStartError(), '');
    assert.equal(a.fillScores([3]), false);
    f.panel.autoSubmit = false;
    f.board.ishp = true;
    assert.equal(a.fillScores([3]), false);
    f.board.ishp = false;
    f.activeMode.textContent = '键盘给分';
    assert.equal(a.fillScores([3]), false);
    f.activeMode.textContent = '给分点';
    for (const scores of [[7], ['3'], [3, 4], [NaN], Array(1)]) assert.equal(a.fillScores(scores), false);
    assert.equal(f.writes(), 0);
});

test('启动批改关闭原站自动提交，评分区更新后才允许写入', async () => {
    const f = fixture(), a = f.adapter;
    f.board.autoSubmit = f.panel.autoSubmit = true;
    let updatePanel;
    f.board.$nextTick = () => new Promise(resolve => {
        updatePanel = () => { f.panel.autoSubmit = f.board.autoSubmit; resolve(); };
    });
    await a.gatherAnswerImages();
    const preparation = a.prepareGrading();
    await Promise.resolve();
    assert.equal(f.board.autoSubmit, false);
    assert.equal(f.panel.autoSubmit, true);
    assert.equal(a.fillScores([3]), false);
    assert.equal(f.writes(), 0);
    updatePanel();
    assert.equal(await preparation, true);
    assert.equal(a.fillScores([3]), true);
    assert.equal(f.saves(), 0);
});

test('原站拒绝设置、任务离开或暂停时不会填分或提交', async () => {
    const refused = fixture();
    refused.board.autoSubmit = refused.panel.autoSubmit = true;
    refused.board.$nextTick = async () => {};
    assert.equal(await refused.adapter.prepareGrading(), false);
    assert.match(refused.adapter.lastFillError, /自动提交/);

    const moved = fixture();
    moved.board.autoSubmit = moved.panel.autoSubmit = true;
    moved.board.$nextTick = async () => {
        moved.frame.contentWindow.location = new URL('https://pj.yixx.cn/njs_2002/pc#/task');
    };
    assert.equal(await moved.adapter.prepareGrading(), false);

    const paused = fixture();
    paused.board.autoSubmit = paused.panel.autoSubmit = true;
    assert.equal(await paused.adapter.prepareGrading({ signal: AbortSignal.abort() }), false);
    assert.equal(paused.board.autoSubmit, true);
    assert.equal(paused.panel.autoSubmit, true);

    const changed = fixture();
    await changed.adapter.gatherAnswerImages();
    assert.equal(changed.adapter.fillScores([2]), true);
    changed.panel.autoSubmit = true;
    assert.equal(await changed.adapter.submitGrade(), false);
    assert.equal(changed.clicks(), 0);
});

test('合法零分经原生确认保存一次并等待新卷就绪', async () => {
    const f = fixture(), a = f.adapter;
    const sources = await a.gatherAnswerImages(), paperId = a.getPaperIdentity();
    assert.equal(a.fillScores([0]), true);
    assert.equal(f.saves(), 0);
    assert.equal(await a.submitGrade({ isCurrent: () => true }), true);
    assert.equal(f.saves(), 1);
    assert.equal(await a.waitForNextPaper(sources[0], { paperId }), true);
    assert.equal(await a.submitGrade({ isCurrent: () => true }), false);
    assert.equal(f.saves(), 1);
});

test('确认校验失败不会写入，回执缺失不会重复提交', async () => {
    const f = fixture(), a = f.adapter;
    await a.gatherAnswerImages();
    assert.equal(a.fillScores([2]), true);
    let checks = 0;
    assert.equal(await a.submitGrade({ verify: async () => { if (++checks > 1) throw Error('changed'); } }), false);
    assert.equal(f.saves(), 0);
    const g = fixture();
    g.withConfirm(false);
    g.receipt(false);
    await g.adapter.gatherAnswerImages();
    assert.equal(g.adapter.fillScores([2]), true);
    assert.equal(await g.adapter.submitGrade(), false);
    assert.equal(await g.adapter.submitGrade(), false);
    assert.equal(g.adapter.fillScores([2]), false);
    assert.equal(g.clicks(), 1);
});
