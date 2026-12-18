const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('./_adapter-matrix.js');

// 合成答卷：React 15 owner、原生输入事件、保存后追加历史与异步换卷。
function setup({ examId = 0, number = '2.5', title = number } = {}) {
    const sb = M.makeStub({ host: 'ls.xiaoxianai.cn', path: '/webPaper/newMarkPaper' });
    sb.setTimeout = (fn, ms) => setTimeout(fn, ms === 100 ? 0 : ms);
    const immutable = value => ({ size: value.length, toJS: () => structuredClone(value) });
    const history = [];
    const p = { submit() {}, getQuestion() {}, location: { exam_id: examId, ruleId: 'rule', paperInfo: { paper_uuid: 'exam' },
        questionsInfo: [{ number, score: 6, question_config: { mode: 1, valid_scores: Array.from({ length: 13 }, (_, i) => i / 2), valid_step: .5 } }] },
        state: { questionNum: number, questionIndex: -1, historyQuestionList: immutable(history), currentUuid: 'A',
            rotateDeg: 0, handleClip: 0, subjectiveQuestionAmount: 1, scoreInterval: 1 } };
    const owner = (el, instance) => { el.__reactInternalInstance$fixture = { _currentElement: { _owner: { _instance: instance } } }; return el; };
    const visible = () => ({ getClientRects: () => [{}] });
    class Input {
        constructor() { Object.assign(this, visible()); this._value = ''; this.writes = 0; }
        get value() { return this._value; }
        set value(v) { this._value = String(v); this.writes++; }
        dispatchEvent(e) { if (e.type === 'input') { row.score = this.value; row.revised = true; p.state.currentQuestionList = immutable([row]); } }
    }
    sb.HTMLInputElement = Input;
    const input = owner(new Input(), p), canvas = owner(visible(), { initCanvas() {}, props: {} });
    let row, response = 'ok', onSubmit, downloads = 0, draws = [];
    function next(id) {
        const path = examId ? `exams/answers/14000/exam/image-${id}/${number}_0_0.png`
            : `papers/school/exam/answers/image-${id}/${number}_0_0.jpg`;
        row = { id: `answer-${id}`, uuid: id, image_uuid: `image-${id}`, rule_id: 'rule', number, total_score: 6,
            score: 0, mark_status: 0, abnormal: 0, sub_scores_config: [], update_time: id,
            images: [{ number, urls: [`https://i3rx-registry.oss-cn-shanghai.aliyuncs.com/${path}?Signature=one`],
                effect_range: [42, 85, 1079, 733], subject_range: [0, 1, 1421, 1206, 903] }] };
        p.state.currentUuid = id; p.state.currentQuestionList = immutable([row]);
        Object.assign(canvas.__reactInternalInstance$fixture._currentElement._owner._instance.props,
            { uuid: id, url: row.images[0].urls[0], index: 0, questionNum: 0, rotate: 0, clipValue: 0, handleClip: 0 });
        input._value = '';
    }
    next('A');
    const button = { ...visible(), click() {
        onSubmit?.();
        if (response === 'failure') { p.state.showModal = true; return; }
        if (response === 'prompt') { p.state.showStepModal = true; return; }
        if (response === 'pending') return;
        history.push(structuredClone(row)); p.state.historyQuestionList = immutable(history);
        next('B'); p.state.questionIndex = history.length - 1;
    } };
    const selectors = { 'input[class*="styles__scoreInput___"]': input, '#dragDiv': { textContent: `${title}（6分）(可拖动)` },
        '#submitDiv > div[class*="styles__submit___"]': button, '.canvasW canvas': canvas };
    sb.document.querySelector = q => selectors[q] || null;
    sb.document.querySelectorAll = q => selectors[q] ? [selectors[q]] : [];
    sb.document.createElement = () => ({ getContext: () => ({ drawImage: (...args) => draws.push(args.slice(1)) }), toDataURL: () => 'data:image/png;base64,cropped' });
    sb.Image = class { naturalWidth = 1206; naturalHeight = 903; set src(v) { queueMicrotask(() => this.onload()); } };
    sb.fetchImageAsBase64 = async () => { downloads++; return 'original'; };
    assert.deepEqual(M.loadOne(sb, 'xiaoxianai').errors, []);
    return { a: sb.__AI_MARKER_ADAPTER__, sb, p, input, canvas, button, next, row: () => row,
        sync: () => { p.state.currentQuestionList = immutable([row]); }, response: v => { response = v; },
        onSubmit: fn => { onSubmit = fn; }, draws, downloads: () => downloads, history, immutable };
}

test('小闲识别原生题号、满分与答卷身份，签名刷新不换卷', async () => {
    const h = setup(), a = h.a, old = a.getPaperIdentity();
    assert.equal(a.getQuestionContext().question, '2.5'); assert.equal(a.getScoreInputs()[0].maxScore, 6);
    assert.equal((await a.gatherAnswerImages()).length, 1);
    h.row().images[0].urls[0] = h.row().images[0].urls[0].replace('one', 'two'); h.sync();
    h.canvas.__reactInternalInstance$fixture._currentElement._owner._instance.props.url = h.row().images[0].urls[0];
    assert.equal(a.getPaperIdentity(), old); h.next('C'); assert.notEqual(a.getPaperIdentity(), old);
});
test('小闲用括号显示末级题号时读取本题图片，并拒绝其他小题', async () => {
    const h = setup({ number: '2.41.1', title: '2.41(1)' });
    assert.equal(h.a.getQuestionContext().question, '2.41.1');
    const [url] = await h.a.gatherAnswerImages();
    assert.equal(await h.a.fetchImageAsBase64(url), 'cropped');
    const other = setup({ number: '2.41.1', title: '2.41(2)' });
    assert.equal((await other.a.gatherAnswerImages()).length, 0);
    assert.equal(other.a.fillScores([3]), false);
});

test('小闲联考用任务中的显示题号核对给分栏，按原题块读取图片', async () => {
    const h = setup({ examId: 18000, number: '2.4', title: '18(1)' });
    const task = h.a.getTaskIdentifier();
    h.p.location.questionsInfo[0].ques_name = '18(1)';
    assert.equal(h.a.getTaskIdentifier(), task);
    assert.equal(h.a.getQuestionContext()?.question, '18(1)');
    assert.equal(h.a.getScoreInputs()[0].label, '18(1)');
    const [url] = await h.a.gatherAnswerImages();
    assert.match(url, /\/2\.4_0_0\.png/);
    assert.equal(await h.a.fetchImageAsBase64(url), 'cropped');
    assert.equal(h.a.fillScores([3]), true);
    h.p.location.questionsInfo[0].ques_name = '18(2)';
    assert.equal(h.a.getPaperIdentity(), null);
    assert.equal(await h.a.submitGrade(), false);
    assert.equal(h.history.length, 0);
});

test('小闲显示题号只属于当前题，仍需核对满分和图片编号', async () => {
    for (const change of [
        h => { h.p.location.questionsInfo[0].ques_name = '18(2)'; },
        h => { h.p.location.questionsInfo[0].ques_name = ''; },
        h => { h.sb.document.querySelector('#dragDiv').textContent = '18(1)（5分）'; },
        h => {
            const image = h.row().images[0];
            image.urls[0] = image.urls[0].replace('2.4_', '18(1)_');
            h.canvas.__reactInternalInstance$fixture._currentElement._owner._instance.props.url = image.urls[0];
            h.sync();
        },
    ]) {
        const h = setup({ examId: 18000, number: '2.4', title: '18(1)' });
        h.p.location.questionsInfo[0].ques_name = '18(1)';
        h.p.location.questionsInfo.push({ number: '2.5', ques_name: '18(1)' });
        change(h);
        assert.equal((await h.a.gatherAnswerImages()).length, 0);
        assert.equal(h.a.fillScores([3]), false);
        assert.equal(h.input.writes, 0);
    }
});

test('小闲零分、满分、半分遵循题目规则，非法分不写入', () => {
    const { a, input } = setup();
    for (const score of [null, '', true, NaN, Infinity, -1, 6.5, 2.25, '2x']) {
        assert.equal(a.fillScores([score]), false); assert.equal(input.writes, 0);
    }
    for (const scores of [[], [2, 3]]) assert.equal(a.fillScores(scores), false);
    for (const value of [0, 2.5, 6]) { assert.equal(a.fillScores([value]), true); assert.equal(input.value, String(value)); }
});
test('小闲自动提交、批量、回评、题组、异常与加载过程均暂停给分', () => {
    for (const change of [h => { h.p.state.quickGrading = true; }, h => { h.p.state.batchMode = true; },
        h => { h.p.state.questionIndex = 0; }, h => { h.p.location.questionsInfo[0].isGroup = 2; },
        h => { h.p.state.showNext = true; }, h => { h.row().abnormal = 1; h.sync(); },
        h => { h.p.state.rotateDeg = 90; }, h => { h.p.location.exam_id = 'trial'; }]) {
        const h = setup(); change(h); assert.equal(h.a.getPaperIdentity(), null); assert.equal(h.a.fillScores([3]), false); assert.equal(h.input.writes, 0);
    }
});
test('小闲联考读取本题 PNG 并在切换联考任务后停止沿用旧答卷', async () => {
    const h = setup({ examId: 18000 });
    const task = h.a.getTaskIdentifier();
    const [url] = await h.a.gatherAnswerImages();
    assert.match(url, /\/exams\/answers\/14000\/exam\/image-A\/2\.5_0_0\.png/);
    assert.equal(await h.a.fetchImageAsBase64(url), 'cropped');
    h.p.location.exam_id = 18001;
    assert.notEqual(h.a.getTaskIdentifier(), task);
    await assert.rejects(h.a.fetchImageAsBase64(url), /切换/);
});
test('小闲联考拒绝其他试卷、答卷、题块和存储路径', async () => {
    for (const [from, to] of [
        ['/exam/', '/other/'], ['image-A', 'image-B'], ['2.5_0_0', '2.6_0_0'],
        ['/answers/', '/foreign/'], ['/14000/', '/unknown/'],
        ['/exams/answers/14000/exam/', '/papers/school/exam/answers/'],
        ['i3rx-registry.oss-cn-shanghai.aliyuncs.com', 'other.oss-cn-shanghai.aliyuncs.com'],
    ]) {
        const h = setup({ examId: 18000 });
        const image = h.row().images[0];
        image.urls[0] = image.urls[0].replace(from, to);
        h.canvas.__reactInternalInstance$fixture._currentElement._owner._instance.props.url = image.urls[0];
        h.sync();
        assert.equal((await h.a.gatherAnswerImages()).length, 0, from);
        assert.equal(h.a.fillScores([3]), false, from);
    }
});
test('小闲校验题块路径与原生 Canvas 归属，拒绝混卷和缺失区域', () => {
    for (const change of [h => { h.row().images[0].urls[0] = h.row().images[0].urls[0].replace('image-A', 'image-C'); },
        h => { h.row().images[0].effect_range = [1, 2]; }, h => { h.row().rule_id = 'other'; },
        h => { h.canvas.__reactInternalInstance$fixture._currentElement._owner._instance.props.uuid = 'old'; }]) {
        const h = setup(); change(h); h.sync(); assert.equal(h.a.getPaperIdentity(), null);
    }
});
test('小闲独立下载并裁切原图，复用 Canvas 像素不作为新图证据', async () => {
    const h = setup(); await h.a.gatherAnswerImages();
    const url = h.row().images[0].urls[0];
    const fetchFn = h.a.fetchImageAsBase64;
    assert.equal(await fetchFn(url), 'cropped');
    assert.deepEqual(h.draws[0], [42, 85, 1079, 733, 0, 0, 1079, 733]);
    await h.a.fetchImageAsBase64(url); assert.equal(h.downloads(), 1);
    h.next('B'); await assert.rejects(h.a.fetchImageAsBase64(url), /切换/);
    await h.a.gatherAnswerImages(); await h.a.fetchImageAsBase64(h.row().images[0].urls[0]); assert.equal(h.downloads(), 2);
});
test('小闲只有原生保存后追加的同卷同分历史可以确认提交', async () => {
    const h = setup(), old = h.a.getPaperIdentity(); assert.equal(h.a.fillScores([2.5]), true);
    assert.equal(await h.a.submitGrade({ isCurrent: () => h.a.getPaperIdentity() === old }), true); assert.equal(h.history[0].score, '2.5');
    assert.equal(await h.a.waitForNextPaper(), true); assert.equal(h.downloads(), 1);
});
test('小闲平台失败、低分确认、取消与改分不会确认保存', async () => {
    for (const response of ['failure', 'prompt']) {
        const h = setup(); h.response(response); h.a.fillScores([0]); assert.equal(await h.a.submitGrade(), false); assert.equal(h.history.length, 0);
    }
    for (const change of [h => h.next('C'), h => { h.input.value = '4'; }, h => { h.row().score = 4; h.sync(); }]) {
        const h = setup(); h.a.fillScores([3]); change(h); assert.equal(await h.a.submitGrade(), false); assert.equal(h.history.length, 0);
    }
    const h = setup(), c = new AbortController(); h.a.fillScores([3]); c.abort();
    assert.equal(await h.a.submitGrade({ signal: c.signal }), false);
});
test('小闲其他答卷历史、任务切换及等待中取消不能确认本次保存', async () => {
    const h = setup(); h.a.fillScores([3]); h.onSubmit(() => { h.row().uuid = 'foreign'; });
    assert.equal(await h.a.submitGrade(), false);
    const g = setup(), c = new AbortController(); g.response('pending'); g.a.fillScores([3]);
    g.onSubmit(() => c.abort()); assert.equal(await g.a.submitGrade({ signal: c.signal }), false);
    assert.equal(await g.a.waitForNextPaper(), false);
});
test('小闲允许嵌入 iframe 运行，且 main 帧门卫仅放行显式声明的适配器', () => {
    const h = setup();
    assert.equal(h.a.allowEmbeddedFrame, true);
    const fs = require('fs'), path = require('path');
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'main.js'), 'utf8');
    const buildSrc = fs.readFileSync(path.join(__dirname, '..', 'build.js'), 'utf8');
    assert.equal(buildSrc.includes('// @noframes'), false, 'build.js 不得注入 @noframes，否则无法进入嵌入 iframe');
    assert.match(mainSrc, /allowEmbeddedFrame !== true/);
});
test('小闲合并题组从 Canvas 组件读取原图和裁切范围，并完成给分与换卷', async () => {
    const quesGroup = ['8.23.1', '8.23.2', '8.24'];
    const number = JSON.stringify(quesGroup);
    const h = setup({ number, title: '23' });
    const q = h.p.location.questionsInfo[0];
    q.isGroup = 1; q.name = '23'; q.ques_group = quesGroup;
    const origQuery = h.sb.document.querySelector;
    const groupTitle = { textContent: '23（6分）' };
    h.sb.document.querySelector = sel => sel === '#dragDiv' ? null
        : (sel === 'span[class*="styles__problemTitle___"]' ? groupTitle : origQuery(sel));
    const mountGroup = id => {
        h.row().images = [];
        h.sync();
        const url = `https://i3rx-registry.oss-cn-shanghai.aliyuncs.com/papers/school/exam/answers/image-${id}/8.23.1_8.23.2_8.24_0_1.png?Signature=grp`;
        Object.assign(h.canvas.__reactInternalInstance$fixture._currentElement._owner._instance.props, {
            uuid: `image-${id}`, url, effectRange: h.immutable([85, 85, 1000, 220]), subjectRange: h.immutable([1, 393, 130, 1206, 903]),
        });
    };
    mountGroup('A');
    assert.equal(h.a.getQuestionContext()?.question, '23');
    assert.equal(h.a.getScoreInputs()[0]?.label, '23');
    const [url] = await h.a.gatherAnswerImages();
    assert.match(url, /8\.23\.1_8\.23\.2_8\.24_0_1\.png/);
    assert.equal(await h.a.fetchImageAsBase64(url), 'cropped');
    assert.deepEqual(h.draws[0], [85, 85, 1000, 220, 0, 0, 1000, 220]);
    const old = h.a.getPaperIdentity();
    assert.equal(h.a.fillScores([4.5]), true);
    const origClick = h.button.click;
    h.button.click = () => { origClick(); mountGroup('B'); };
    assert.equal(await h.a.submitGrade({ isCurrent: () => h.a.getPaperIdentity() === old }), true);
    assert.equal(await h.a.waitForNextPaper(), true);
    assert.notEqual(h.a.getPaperIdentity(), old);
});
test('小闲合并题组拒绝标题、图片归属、文件名或裁切范围不匹配', async () => {
    const quesGroup = ['8.23.1', '8.23.2', '8.24'];
    const makeGroup = () => {
        const h = setup({ number: JSON.stringify(quesGroup), title: '23' });
        const q = h.p.location.questionsInfo[0];
        q.isGroup = 1; q.name = '23'; q.ques_group = quesGroup;
        const origQuery = h.sb.document.querySelector;
        const groupTitle = { textContent: '23（6分）' };
        h.sb.document.querySelector = sel => sel === '#dragDiv' ? null
            : (sel === 'span[class*="styles__problemTitle___"]' ? groupTitle : origQuery(sel));
        h.row().images = [];
        h.sync();
        const url = 'https://i3rx-registry.oss-cn-shanghai.aliyuncs.com/papers/school/exam/answers/image-A/8.23.1_8.23.2_8.24_0_1.png?Signature=grp';
        Object.assign(h.canvas.__reactInternalInstance$fixture._currentElement._owner._instance.props, {
            uuid: 'image-A', url, effectRange: [85, 85, 1000, 220], subjectRange: [1, 393, 130, 1206, 903],
        });
        return { h, groupTitle, props: h.canvas.__reactInternalInstance$fixture._currentElement._owner._instance.props };
    };
    for (const mutate of [
        ({ groupTitle }) => { groupTitle.textContent = '24（6分）'; },
        ({ props }) => { props.uuid = 'image-B'; },
        ({ props }) => { props.url = props.url.replace('8.23.1_8.23.2_8.24_0_1', '7.22.1_0_1'); },
        ({ props }) => { props.effectRange = [85, 85]; },
    ]) {
        const ctx = makeGroup();
        mutate(ctx);
        assert.equal(ctx.h.a.getPaperIdentity(), null);
        assert.equal((await ctx.h.a.gatherAnswerImages()).length, 0);
        assert.equal(ctx.h.a.fillScores([3]), false);
    }
});
module.exports = { setup };
