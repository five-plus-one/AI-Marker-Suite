const test = require('node:test');
const assert = require('node:assert/strict');
const { waitingFixture } = require('./_platform-image-fixture');

function scene(options = {}) {
    const e = waitingFixture('c30'), a = e.adapter;
    const sent = [], buttons = [], saves = [];
    const button = { getClientRects: () => [{}], click() { buttons.push('submit'); save(); } };
    const find = e.sb.document.querySelector;
    e.sb.document.querySelector = s => s === e.selectors.SUBMIT ? button : find(s);
    e.grader.getAutoCorrect = () => !options.manual;
    e.input.closest = () => ({ querySelectorAll: () => [{
        getClientRects: () => [{}], textContent: String(options.score ?? 0),
        click() {
            buttons.push('score');
            e.grader.curStu.stuScores = options.score ?? 0;
            e.input.value = String(e.grader.curStu.stuScores);
            if (!options.manual) save();
        }
    }] });
    function save() {
        const req = new e.sb.XMLHttpRequest();
        const student = e.grader.curStu;
        const params = new URLSearchParams({
            workId: 'work', shwId: student.shwId,
            correctJson: JSON.stringify([{ quesId: 'q', score: student.stuScores }]), ...options.fields
        });
        req.addEventListener = (name, fn) => { if (name === 'loadend') saves.push(fn); };
        req.open('POST', 'https://homeworkservice.iclass30.com/homework/cloudexam/saveCorrectData');
        req.send(params.toString());
        sent.push(req);
        e.sb.setTimeout(() => {
            req.status = options.status ?? 200;
            req.response = { code: options.code ?? 1 };
            if (req.status === 200 && req.response.code === 1 && !options.fields) {
                student.correctState = 1;
                e.input.value = '';
                if (options.end) e.grader.isShowNoStu = true;
                else e.next();
            }
            saves.at(-1)?.();
        }, 300);
    }
    return { ...e, sent, buttons,
        async stage() {
            const paperId = a.getPaperIdentity();
            assert.ok(paperId);
            assert.equal((await e.run(a.gatherAnswerImages())).length, 1);
            assert.ok(a.fillScores([options.score ?? 0]));
            return { paperId, taskId: a.getTaskIdentifier(), paperWaitKeys: a.getPaperWaitKeys() };
        }
    };
}

for (const manual of [false, true]) {
    test('C30 同图不同卷，先确认本卷保存再接收已加载的新卷，自动提交=' + !manual, async () => {
        const e = scene({ manual, score: manual ? 8 : 0 }), a = e.adapter;
        const context = await e.stage();
        const pending = a.submitGrade();
        assert.equal(await a.submitGrade(), false);
        assert.equal(await e.run(pending), true);
        assert.deepEqual(e.buttons, manual ? ['score', 'submit'] : ['score']);
        assert.equal(e.sent.length, 1);
        assert.equal(await e.run(a.waitForNextPaper('', context)), true);
        assert.notEqual(a.getPaperIdentity(), context.paperId);
    });
}

test('C30 绑定提交请求的题目、任务、答卷与分数，拒绝失败和未知回执', async () => {
    for (const options of [{ code: 0 }, { status: 0 }, { status: 503 }, { fields: { shwId: 'other' } },
        { fields: { workId: 'other' } }, { fields: { correctJson: '[{"quesId":"q","score":null}]' } },
        { fields: { correctJson: '[{"quesId":"other","score":0}]' } },
        { fields: { correctJson: '[{"quesId":"q","score":1}]' } }]) {
        const e = scene(options);
        await e.stage();
        assert.equal(await e.run(e.adapter.submitGrade()), false, JSON.stringify(options));
        assert.equal(e.sent.length, 1);
    }
});

test('C30 切人、切题、撤销、标识缺失及图片错误时禁止写分', async () => {
    for (const mutate of [e => e.next(), e => e.grader.curQues.quesId = 'other',
        e => e.grader.curStu.shwId = null, e => e.grader.isShowLoadErr = true,
        e => e.grader.isLoading = true, e => e.grader.isBatchCorrect = true,
        e => e.grader.stuResList = [{ source: 'new' }], e => e.input.value = '5']) {
        const e = scene();
        await e.stage();
        mutate(e);
        assert.equal(await e.adapter.submitGrade(), false);
        assert.equal(e.sent.length, 0);
    }
    const e = scene();
    await e.stage();
    assert.equal(await e.adapter.submitGrade({ isCurrent: () => false }), false);
    assert.equal(e.sent.length, 0);
});

test('C30 画布更换且加载完成后才能继续，末卷与取消均结束等待', async () => {
    const e = scene(), a = e.adapter;
    const old = await e.stage();
    e.grader.isLoading = true;
    e.grader.curStu = { shwId: 'other', correctState: 0 };
    assert.equal((await a.gatherAnswerImages()).length, 0);
    e.grader.isLoading = false;
    e.grader.isShowLoadErr = true;
    assert.equal(a.getPaperIdentity(), null);
    assert.match(a.getPaperWaitProblem(), /重新加载/);
    assert.equal(await e.run(a.waitForNextPaper('', old)), false);
    e.grader.isShowLoadErr = false;
    const controller = new AbortController();
    e.sb.setTimeout(() => controller.abort(), 550);
    assert.equal(await e.run(a.waitForNextPaper('', { ...old, signal: controller.signal })), false);
    const last = scene({ end: true });
    const ctx = await last.stage();
    assert.equal(await last.run(last.adapter.submitGrade()), true);
    assert.equal(last.adapter.isGradingTaskComplete(), true);
    assert.equal(await last.run(last.adapter.waitForNextPaper('', ctx)), false);
});

test('C30 分数缺失、非数值、超出满分和多项分数均不可提交', async () => {
    const e = scene();
    await e.stage();
    for (const scores of [[], [null], [''], [' '], [false], [NaN], [Infinity], [-1], [13], [1, 2]]) {
        assert.equal(e.adapter.fillScores(scores), false);
    }
    assert.equal(await e.adapter.submitGrade(), false);
    assert.equal(e.sent.length, 0);
});
