const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const source = ['core/marking-paper', 'adapters/aitanjiu/adapter'].map(file =>
    fs.readFileSync(path.join(__dirname, '../src', file + '.js'), 'utf8')).join('\n');
const query = 'subjectid=10&blockid=20&id=30&type=0';
const route = 'subjectid=10&blockid=20&taskid=30&type=0';
const host = 'hnaitantao.oss-cn-qingdao.aliyuncs.com';
function imagePath(key) {
    return 'https://' + host + '/' + key + '.jpg?x-oss-process=image%2Fcrop%2Cw_320%2Ch_96%2Cx_0%2Cy_0&x-oss-date=example';
}
const visible = { getClientRects: () => [1] };
class Input {
    constructor(question) {
        this._value = '';
        this.label = question.title;
        this.placeholder = (question.koufen ? '可扣' : '满分') + question.score + '分';
    }
    get value() { return this._value; }
    set value(value) { this._value = String(value); }
    closest() { return { firstElementChild: { textContent: this.label } }; }
    getClientRects() { return [1]; }
}
function scene(options = {}) {
    const url = new URL('https://hn.2tt.net/pages/exam/review/review.aspx?' + query);
    options.route?.(url);
    const questions = options.questions || [{ id: 18, title: '二.18', score: 6, koufen: false, step: { type: 0, score: '' } }];
    const fields = questions.map(q => new Input(q));
    const auto = { checked: true }, keyboard = { checked: false }, total = { textContent: '0' };
    const step = { value: options.step || '1' }, filter = [], requests = [];
    const images = [], modals = [];
    let clicks = 0;
    keyboard.nextElementSibling = { click() { keyboard.checked = true; } };
    const button = { ...visible, getAttribute: () => null, click() {
        clicks++;
        if (options.noEvent) return;
        const params = new URLSearchParams(route);
        params.set('code', '11');
        params.set('key', w.pageKey);
        params.set('scores', JSON.stringify(questions.map((q, i) => ({ id: q.id, score: Number(fields[i].value) }))));
        options.mutate?.(params);
        const xhr = request(params.toString());
        if (xhr.aborted) return;
        if (options.noResponse) return;
        if (options.fail) xhr.reject();
        else xhr.resolve(options.result || { state: 1, data: paper('next') });
    }};
    const doc = {
        addEventListener() {},
        querySelector(selector) {
            return ({
                'input[name="autosubmit"]': auto,
                'input[name="scoremethod"][value="1"]': keyboard,
                '.quickmenu a[data-action="14"]': button,
                '.review_total': total,
                'select[name="stepscore"]': step,
            })[selector] || null;
        },
        querySelectorAll(selector) {
            if (selector.startsWith('.layui-layer')) return modals;
            if (selector === '.quickmenu > .qlist > li .score-input') return fields;
            if (selector === '.review_body > ul > li > img') return images;
            return [];
        },
    };
    const w = {
        location: url, pageQuestionList: questions, pageIndex: { cur: 8, max: 8 }, pageIsNew: true,
        HTMLInputElement: Input, document: doc, jQuery: { ajaxPrefilter(fn) { filter.push(fn); } },
        layui: { form: { render() {} } },
        changeReviewTotal() { total.textContent = String(fields.reduce((sum, el) => sum + Number(el.value), 0)); },
    };
    function paper(key, count = 1) {
        return { key, papers: Array.from({ length: count }, (_, i) => ({
            path: imagePath(key + '-' + i), size: { width: 320, height: 96 },
        })) };
    }
    function render(data) {
        w.pageKey = data.key;
        w.pagePaperBasicSize = data.papers.map(p => p.size);
        images.splice(0, images.length, ...data.papers.map(p => ({ ...visible,
            src: p.path, complete: true, naturalWidth: p.size.width, naturalHeight: p.size.height })));
        fields.forEach(input => { input.value = ''; });
    }
    function request(data) {
        const xhr = { done(fn) { this.resolve = fn; }, fail(fn) { this.reject = fn; }, abort() { this.aborted = true; } };
        for (const observe of filter) observe({ url: '/pages/ReviewAction.ashx', data, type: 'POST' }, { data }, xhr);
        requests.push({ xhr, data: new URLSearchParams(data) });
        return xhr;
    }
    render(paper('start', options.count));
    vm.runInNewContext(source, {
        window: w, document: doc, unsafeWindow: w, URL, URLSearchParams, getComputedStyle: () => ({}),
        setTimeout(fn) { queueMicrotask(fn); return 1; }, clearTimeout() {},
        async fetchImageAsBase64(_url, _signal, settings) {
            assert.equal(settings.autoRefreshOn403, false);
            options.download?.(w);
            return 'image';
        },
    });
    return { a: w.__AI_MARKER_ADAPTER__, w, fields, auto, total, keyboard, step, button, images, modals, requests,
        render, paper, request, clicks: () => clicks, filters: () => filter.length };
}
async function ready(s) {
    assert.equal(await s.a.prepareGrading(), true);
    assert.equal((await s.a.gatherAnswerImages()).length, s.images.length);
}
test('爱探究只识别指定站点的待阅任务，隔离相似入口和历史卷', () => {
    for (const route of [
        u => u.host = 'hn.2tt.net.example.org', u => u.protocol = 'http:', u => u.port = '9443',
        u => u.pathname += '.html', u => u.pathname = '/pages/exam/review/list.aspx',
        u => u.searchParams.set('hindex', '3'), u => u.searchParams.set('type', '1'),
        u => u.searchParams.append('blockid', '21'), u => u.searchParams.delete('subjectid'),
        u => u.searchParams.set('id', '0'),
    ]) assert.equal(scene({ route }).a, undefined);
    const s = scene();
    assert.equal(s.a.id, 'aitanjiu');
    assert.equal(s.a.requiresSubmissionReceipt, true);
    assert.equal(s.a.getQuestionContext().question, '二.18');
    assert.equal(s.a.getScoreInputs()[0].maxScore, 6);
    assert.equal(s.a.getScoreInputs()[0].roundStep, 1);
    const task = s.a.getTaskIdentifier(), identity = s.a.getPaperIdentity();
    assert.ok(task && identity);
    assert.doesNotMatch(identity, /x-oss-date/);
    s.render(s.paper('other'));
    assert.equal(s.a.getTaskIdentifier(), task);
    assert.notEqual(s.a.getPaperIdentity(), identity);
    s.step.value = '0.5';
    assert.notEqual(s.a.getGradingTaskIdentifier(), task);
    assert.equal(s.filters(), 1);
});
test('单评先切换键盘与关闭自动提交，零分、满分和小数均需确认后才提交', async () => {
    for (const score of [0, 4.5, 6]) {
        const s = scene({ step: '0.5' });
        await ready(s);
        assert.equal(s.auto.checked, false);
        assert.equal(s.keyboard.checked, true);
        assert.ok(s.a.fillScores([score]));
        assert.equal(s.fields[0].value, String(score));
        assert.equal(s.total.textContent, String(score));
        assert.equal(s.clicks(), 0);
        assert.equal(await s.a.submitGrade(), true);
        assert.equal(await s.a.submitGrade(), false);
        assert.equal(s.clicks(), 1);
        assert.deepEqual(JSON.parse(s.requests[0].data.get('scores')), [{ id: 18, score }]);
    }
});
test('同一题块逐项校验满分、固定分、步长与扣分，填写前整组校验', async () => {
    const s = scene({ questions: [
        { id: 3, title: '18(1)', score: 4, step: { type: 0, score: '0.5' }, koufen: false },
        { id: 4, title: '18(2)', score: 3, step: { type: 1, score: '0,1,3' }, koufen: false },
        { id: 5, title: '18(3)', score: 2, step: { type: 0, score: '1' }, koufen: true },
    ] });
    assert.equal(s.a.detectSubQuestions().length, 3);
    await ready(s);
    for (const values of [[0, 2, 2], [3.3, 3, 1], [1, 1, -1], [2, 3, 3], [4, 3], Array(3), [1, '3', 2], [1, NaN, 1]]) {
        assert.equal(s.a.fillScores(values), false);
        assert.deepEqual(s.fields.map(el => el.value), ['', '', '']);
    }
    assert.ok(s.a.fillScores([3.5, 1, 1]));
    assert.deepEqual(s.fields.map(el => el.value), ['3.5', '1', '-1']);
    assert.ok(await s.a.submitGrade());
    assert.deepEqual(JSON.parse(s.requests[0].data.get('scores')), [{ id: 3, score: 3.5 }, { id: 4, score: 1 }, { id: 5, score: -1 }]);
});
test('单评使用阅卷页实际发出保存请求的表单组件', async () => {
    const e = scene();
    e.w.$ = e.w.jQuery;
    e.w.jQuery = { ajaxPrefilter() { throw Error('非当前表单组件'); } };
    await ready(e);
    assert.equal(e.a.fillScores([4]), true);
    assert.equal(await e.a.submitGrade(), true);
    assert.equal(e.requests.length, 1);
});

test('按顺序读取全部原图，下载前后确认图片、答卷、题块与加载状态', async () => {
    const s = scene({ count: 2 });
    await ready(s);
    const urls = await s.a.gatherAnswerImages();
    assert.deepEqual([...urls], [imagePath('start-0'), imagePath('start-1')]);
    const download = s.a.fetchImageAsBase64;
    assert.equal(await download(urls[1]), 'image');
    await assert.rejects(download(imagePath('elsewhere')), /重新读取/);
    const next = scene({ download(w) { w.pageKey = 'changed'; } });
    await ready(next);
    await assert.rejects(next.a.fetchImageAsBase64(next.images[0].src), /重新读取/);
    for (const mutate of [
        e => e.images[0].src = 'https://other.example.org/not-an-answer.jpg',
        e => e.images[0].src = e.images[0].src.replace(host, host + '.example.org'),
        e => e.images[0].src = e.images[0].src.split('?')[0],
        e => e.images[0].src += '&x-oss-process=image%2Fcrop',
        e => e.images[0].naturalWidth = 20, e => e.images[1].complete = false,
        e => e.w.pageExpandLoading = true, e => e.w.pageExpandOpen = true, e => e.w.pageLocking = true,
        e => e.w.pageIsNew = false, e => e.w.pageIndex.cur--, e => e.w.pageKey = '',
        e => e.w.pagePaperBasicSize = [], e => e.modals.push(visible), e => e.fields[0].label = '19',
        e => e.fields[0].placeholder = '满分8分', e => e.fields[0].readOnly = true, e => e.fields[0].disabled = true,
    ]) {
        const e = scene({ count: 2 });
        mutate(e);
        assert.equal(e.a.getPaperIdentity(), null, String(mutate));
        assert.equal((await e.a.gatherAnswerImages()).length, 0);
    }
});
test('取卷、填分和提交时重新核对答卷与每个输入框', async () => {
    for (const mutate of [
        e => e.w.pageKey = 'new', e => e.step.value = '0.5', e => e.w.location.searchParams.set('id', '33'),
        e => e.images[0] = { ...e.images[0] }, e => e.fields[0] = new Input(e.w.pageQuestionList[0]),
        e => e.auto.checked = true, e => e.keyboard.checked = false, e => e.fields[0].value = '1',
    ]) {
        const e = scene();
        await ready(e);
        mutate(e);
        assert.equal(e.a.fillScores([4]), false, String(mutate));
        assert.equal(e.clicks(), 0);
        const s = scene();
        await ready(s);
        assert.ok(s.a.fillScores([0]));
        assert.equal(await s.a.submitGrade({ verify() { mutate(s); } }), false);
        assert.equal(s.clicks(), 0);
    }
    const s = scene();
    await ready(s);
    assert.ok(s.a.fillScores([2]));
    assert.ok(s.a.fillScores([3]));
    assert.equal(await s.a.submitGrade({ signal: { aborted: true } }), false);
    assert.equal(s.clicks(), 0);
});
test('提交表单与已确认的题目、答卷、分值严格对应，异常结果不确认保存', async () => {
    for (const mutate of [
        ...['code', 'key', 'blockid', 'taskid', 'subjectid', 'type', 'scores'].map(field => p => p.set(field, 'bad')),
        p => p.append('scores', '[]'), p => p.append('key', 'start'), p => p.append('code', '11'),
        p => p.set('scores', '[{"id":18,"score":5}]'), p => p.set('scores', '[{"id":19,"score":2}]'),
    ]) {
        const s = scene({ mutate });
        await ready(s);
        assert.ok(s.a.fillScores([2]));
        assert.equal(await s.a.submitGrade(), false);
        assert.equal(s.requests[0].xhr.aborted, true);
    }
    for (const opts of [{ fail: true }, { noResponse: true }, { noEvent: true },
        { result: { state: 0 } }, { result: { state: '1' } }, { result: { state: 100 } }]) {
        const s = scene(opts);
        await ready(s);
        assert.ok(s.a.fillScores([1]));
        assert.equal(await s.a.submitGrade(), false);
        assert.equal(await s.a.waitForNextPaper(), false);
        assert.equal(await s.a.submitGrade(), false);
        assert.equal(s.clicks(), 1);
    }
});
test('单评确认原站随保存返回的下一卷、单独取卷及任务结束', async () => {
    for (const separate of [false, true]) {
        const s = scene(separate ? { result: { state: 1 } } : {});
        await ready(s);
        const paperId = s.a.getPaperIdentity(), taskId = s.a.getTaskIdentifier();
        assert.ok(s.a.fillScores([3]));
        assert.ok(await s.a.submitGrade());
        assert.equal(s.a.getPaperIdentity(), null);
        if (separate) s.request(route + '&code=10').resolve({ state: 1, data: s.paper('next') });
        s.render(s.paper('unrelated'));
        assert.equal(s.a.getPaperIdentity(), null);
        s.render(s.paper('next'));
        assert.ok(await s.a.waitForNextPaper(null, { paperId, taskId }));
        assert.equal(await s.a.waitForNextPaper(null, { paperId: 'wrong' }), false);
        assert.equal(s.a.fillScores([3]), false);
    }
    const s = scene({ result: { state: 2 } });
    await ready(s);
    s.a.fillScores([4]);
    assert.ok(await s.a.submitGrade());
    assert.ok(s.a.isGradingTaskComplete());
    assert.equal(await s.a.waitForNextPaper(), false);
});
test('历史卷、并发加载的旧回执及错题块回执不能恢复当前卷', () => {
    const s = scene();
    const stale = s.request(route + '&code=10');
    const history = s.request(route + '&code=21');
    assert.equal(s.a.getPaperIdentity(), null);
    history.resolve({ state: 1, data: s.paper('start') });
    stale.resolve({ state: 1, data: s.paper('start') });
    assert.equal(s.a.getPaperIdentity(), null);
    s.request(route.replace('taskid=30', 'taskid=31') + '&code=10').resolve({ state: 1, data: s.paper('start') });
    assert.equal(s.a.getPaperIdentity(), null);
    s.request(route + '&code=10').resolve({ state: 1, data: s.paper('start') });
    assert.ok(s.a.getPaperIdentity());
});
