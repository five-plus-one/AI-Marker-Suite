const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require('node:path').join(__dirname, '../src/adapters/xiaoleyouyue/adapter.js'), 'utf8');
function setup(options = {}) {
    class Input {
        constructor(title = '17(3.4)', max = 3) { this._value = ''; this.title = title; this.placeholder = `满分${max}分`; }
        get value() { return this._value; } set value(v) { this._value = String(v); }
        closest() { return { firstElementChild: { textContent: this.title } }; }
        getClientRects() { return [1]; }
    }
    const input = new Input(), inputs = [input], auto = { checked: true }, keyboard = { checked: true };
    keyboard.nextElementSibling = { click() { keyboard.checked = true; } };
    const url = 'https://yyaitantao.oss-cn-shenzhen.aliyuncs.com/fixture-1.png?x-oss-process=image%2Fcrop%2Cw_300%2Ch_80%2Cx_0%2Cy_0';
    const images = [{ src: url, complete: true, naturalWidth: 300, naturalHeight: 80, getClientRects: () => [1] }];
    const host = options.host || 'yy.eduer.co';
    const path = options.path || '/pages/exam/review/review.aspx';
    const w = { location: new URL(`https://${host}${path}?subjectid=10&blockid=20&id=30&type=0`),
        HTMLInputElement: Input, pageQuestionList: [{id:40,title:'17(3.4)',score:3,step:{type:0,score:''},koufen:false}],
        pageKey:'fixture-1', pageIndex:{cur:8,max:8},pageIsNew:true,pageLocking:false,
        pagePaperBasicSize:[{width:300,height:80}],getComputedStyle:()=>({display:'block',visibility:'visible'}),
        changeReviewTotal(){},layui:{form:{render(){}}}};
    let prefilter, clicks = 0, sent, active, blocked = false;
    function request(data, result) {
        const xhr = { done(fn){this.onDone=fn;return this;},fail(fn){this.onFail=fn;return this;},abort(){this.aborted=true;} };
        prefilter({url:'/pages/ReviewAction.ashx'},{data},xhr);
        active = xhr;
        if (result !== undefined) xhr.onDone?.(result);
        return xhr;
    }
    w.jQuery = { ajaxPrefilter(fn){prefilter=fn;} };
    const button = { getClientRects:()=>[1],click(){
        clicks++;
        const p = new URLSearchParams({subjectid:'10',blockid:'20',taskid:'30',type:'0',key:w.pageKey,code:'11',
            scores:JSON.stringify(w.pageQuestionList.map((q,i)=>({id:q.id,score:Number(inputs[i].value)})))});
        options.mutatePayload?.(p); sent=p;
        const xhr=request(p.toString());
        if(options.noResponse) return;
        options.onSaveResponse?.(w, options.response || {state:1});
        if(options.networkError) xhr.onFail?.(); else xhr.onDone?.(options.response || {state:1});
    }};
    w.document = { querySelectorAll(sel){
        if(sel.startsWith('.layui-layer')) return blocked ? [{getClientRects:()=>[1]}] : [];
        if(sel === '.quickmenu > .qlist > li .score-input') return inputs;
        if(sel === '.review_body > ul > li > img') return images;
        return [];
    },querySelector(sel){return ({'.quickmenu > .qlist':{},'input[name="autosubmit"]':auto,
        'input[name="scoremethod"][value="1"]':keyboard,'.quickmenu a[data-action="14"]':button})[sel] || null;} };
    vm.runInNewContext(source,{window:w,unsafeWindow:w,URL,URLSearchParams,setTimeout:fn=>{fn();return 1;},fetchImageAsBase64:async()=>{options.onFetch?.(w);return 'base64';}});
    return {a:w.__AI_MARKER_ADAPTER__,w,input,inputs,images,auto,keyboard,button,request,clicks:()=>clicks,sent:()=>sent,active:()=>active,block:()=>{blocked=true;}};
}
async function fill(s,scores=[2]) {assert.equal(await s.a.prepareGrading(),true);assert.equal((await s.a.gatherAnswerImages()).length,1);return s.a.fillScores(scores);}
test('platform task follows native scoring items, not counters or answer key',()=>{const s=setup(),key=s.a.getTaskIdentifier();s.w.pageKey='other';s.w.pageIndex={cur:9,max:9};assert.equal(s.a.getTaskIdentifier(),key);assert.equal(s.a.getQuestionContext().question,'17(3.4)');s.w.pageQuestionList[0].score=4;assert.notEqual(s.a.getTaskIdentifier(),key);});
test('native combined item stays one unit with its actual maximum',()=>{const s=setup(),units=s.a.getScoreInputs();assert.equal(units.length,1);assert.equal(units[0].label,'17(3.4)');assert.equal(units[0].maxScore,3);});
test('prepare disables automatic saving and selects keyboard',async()=>{const s=setup();s.keyboard.checked=false;assert.equal(await fill(s),true);assert.equal(s.auto.checked,false);assert.equal(s.keyboard.checked,true);assert.equal(s.input.value,'2');assert.equal(s.clicks(),0);});
test('zero and two-decimal scores are valid when native interval is empty',async()=>{for(const score of [0,1.25,3]){const s=setup();assert.equal(await fill(s,[score]),true);assert.equal(await s.a.submitGrade(),true);assert.equal(JSON.parse(s.sent().get('scores'))[0].score,score);}});
test('invalid scores, wrong count and missing snapshots do not fill',async()=>{for(const scores of [[-1],[4],[1.001],[NaN],[Infinity],['2'],[],[1,1]]){const s=setup();assert.equal(await fill(s,scores),false);assert.equal(await s.a.submitGrade(),false);assert.equal(s.clicks(),0);}assert.equal(setup().a.fillScores([2]),false);});
test('native fixed values and intervals are both respected',async()=>{const s=setup();s.w.pageQuestionList[0].step={type:0,score:'.5'};assert.equal(s.a.getTaskIdentifier(),null);s.w.pageQuestionList[0].step.score='0.5';await s.a.gatherAnswerImages();s.auto.checked=false;assert.equal(s.a.fillScores([1.25]),false);assert.equal(s.a.fillScores([1.5]),true);s.w.pageQuestionList[0].step={type:1,score:'0,1,3'};await s.a.gatherAnswerImages();assert.equal(s.a.fillScores([2]),false);assert.equal(s.a.fillScores([3]),true);});
test('multi-item order and maximum validation match native question IDs',async()=>{const s=setup();s.w.pageQuestionList.push({id:41,title:'18(1)',score:5,step:{type:0,score:'1'},koufen:false});s.inputs.push(new s.w.HTMLInputElement('18(1)',5));await s.a.prepareGrading();await s.a.gatherAnswerImages();assert.equal(s.a.fillScores([4,2]),false);assert.equal(s.a.fillScores([2,4]),true);assert.equal(await s.a.submitGrade(),true);assert.deepEqual(JSON.parse(s.sent().get('scores')),[{id:40,score:2},{id:41,score:4}]);});
test('unready images, expanded regions, history and other review types block grading',()=>{for(const mutate of [s=>s.images[0].complete=false,s=>s.images[0].naturalWidth=1,s=>s.w.pageExpandOpen=true,s=>s.w.pageExpandLoading=true,s=>s.w.pageLocking=true,s=>s.w.pageIndex.cur=7,s=>s.w.pageIsNew=false,s=>s.w.location.search='?subjectid=10&blockid=20&id=30&type=1',s=>s.w.location.search+='&id=31',s=>s.w.pageQuestionList[0].koufen=true,s=>s.images[0].src='https://example.com/a.png',s=>s.block(),s=>s.input.placeholder='满分4分',s=>s.input.title='other',s=>s.w.pagePaperBasicSize=[]]){const s=setup();mutate(s);assert.equal(s.a.getPaperIdentity(),null);}});
test('paper changes at fill, verification or submit prevent save',async()=>{for(const phase of ['fill','submit','verify']){const s=setup();await fill(s);if(phase!=='verify')s.w.pageKey='other';const result=phase==='fill'?s.a.fillScores([2]):await s.a.submitGrade({verify:async()=>{if(phase==='verify')s.w.pageKey='other';}});assert.equal(result,false);assert.equal(s.clicks(),0);}});
test('changed input, re-enabled auto submit and empty zero cannot save',async()=>{for(const mutate of [s=>s.input.value='',s=>s.input.value='1',s=>s.auto.checked=true,s=>s.keyboard.checked=false,s=>s.button.disabled=true]){const s=setup();await fill(s,[0]);mutate(s);assert.equal(await s.a.submitGrade(),false);assert.equal(s.clicks(),0);}});
test('save requires positive native response and is consumed once',async()=>{for(const state of [1,2]){const s=setup({response:{state}});await fill(s);assert.equal(await s.a.submitGrade(),true);assert.equal(await s.a.submitGrade(),false);assert.equal(s.clicks(),1);}for(const opts of [{response:{state:0}},{response:{state:100}},{response:{}},{response:{state:'1'}},{networkError:true},{noResponse:true}]){const s=setup(opts);await fill(s);assert.equal(await s.a.submitGrade(),false);assert.equal(s.a._submitted,null);}});
test('mismatched score requests are aborted before transmission',async()=>{for(const field of ['subjectid','blockid','taskid','type','key','scores']){const s=setup({mutatePayload:p=>p.set(field,'invalid')});await fill(s);assert.equal(await s.a.submitGrade(),false);assert.equal(s.active().aborted,true);}});
test('cancellation prevents save and next-paper wait',async()=>{const s=setup();await fill(s);assert.equal(await s.a.submitGrade({signal:{aborted:true}}),false);assert.equal(s.clicks(),0);await fill(s);assert.equal(await s.a.submitGrade(),true);assert.equal(await s.a.waitForNextPaper(null,{signal:{aborted:true}}),false);});
test('read observer invalidates old papers during loading and history, even when native isNew stays true',()=>{const s=setup(),before=s.a.getPaperIdentity();const xhr=s.request('subjectid=10&blockid=20&taskid=30&type=0&code=21');assert.equal(s.a.getPaperIdentity(),null);xhr.onDone({state:1,data:{key:s.w.pageKey}});assert.equal(s.a.getPaperIdentity(),null);assert.ok(before);});
test('read receipt must match native key, image, dimensions and task',()=>{const s=setup();const result={state:1,data:{key:'fixture-2',papers:[{path:s.images[0].src,size:{width:300,height:80}}]}};s.request('subjectid=10&blockid=20&taskid=30&type=0&code=10',result);assert.equal(s.a.getPaperIdentity(),null);s.w.pageKey='fixture-2';assert.ok(s.a.getPaperIdentity());s.images[0].src=s.images[0].src.replace('fixture-1','fixture-2');assert.equal(s.a.getPaperIdentity(),null);});
test('next paper requires saved response and stable changed key',async()=>{const s=setup();await fill(s);assert.equal(await s.a.waitForNextPaper(),false);assert.equal(await s.a.submitGrade(),true);assert.equal(await s.a.waitForNextPaper(),false);s.w.pageKey='fixture-2';assert.equal(await s.a.waitForNextPaper(),true);assert.equal(await s.a.waitForNextPaper(null,{paperId:'wrong'}),false);});
test('repeated read requests do not keep a loaded next paper unstable',async()=>{const s=setup();await fill(s);assert.equal(await s.a.submitGrade(),true);s.w.pageKey='fixture-2';const state=s.a._state.bind(s.a);s.a._state=()=>{const value=state();if(value)s.a._epoch=(s.a._epoch||0)+1;return value;};assert.equal(await s.a.waitForNextPaper(),true);});
test('late paper receipt survives an interleaved read request',async()=>{const s=setup();await fill(s);assert.equal(await s.a.submitGrade(),true);const next=s.request('subjectid=10&blockid=20&taskid=30&type=0&code=10');s.w.pageKey='fixture-2';s.images[0].src=s.images[0].src.replace('fixture-1','fixture-2');next.onDone({state:1,data:{key:'fixture-2',papers:[{path:s.images[0].src,size:{width:300,height:80}}]}});const history=s.request('subjectid=10&blockid=20&taskid=30&type=0&code=21');history.onDone({state:1,data:{key:'fixture-2'}});s.w.pageIsNew=true;s.w.pageIndex={cur:8,max:8};assert.ok(s.a.getPaperIdentity());assert.equal(await s.a.waitForNextPaper(),true);});
test('save response with next paper is accepted without a follow-up read',async()=>{let next;const s=setup({response:{state:1,data:{key:'fixture-2',papers:[{path:'https://yyaitantao.oss-cn-shenzhen.aliyuncs.com/fixture-2.png?x-oss-process=image%2Fcrop%2Cw_300%2Ch_80%2Cx_0%2Cy_0',size:{width:300,height:80}}]}},onSaveResponse:w=>{next=w;w.pageKey='fixture-2';w.document.querySelectorAll('.review_body > ul > li > img')[0].src='https://yyaitantao.oss-cn-shenzhen.aliyuncs.com/fixture-2.png?x-oss-process=image%2Fcrop%2Cw_300%2Ch_80%2Cx_0%2Cy_0';}});await fill(s);assert.equal(await s.a.submitGrade(),true);assert.ok(next);assert.equal(await s.a.waitForNextPaper(),true);});
test('multiple native images preserve order and must all finish loading',async()=>{const s=setup();s.images.push({...s.images[0],src:s.images[0].src.replace('fixture-1','fixture-2')});s.w.pagePaperBasicSize.push({width:300,height:80});const urls=await s.a.gatherAnswerImages();assert.equal(urls.length,2);assert.ok(urls[0].includes('fixture-1'));assert.ok(urls[1].includes('fixture-2'));s.images[1].complete=false;assert.equal(s.a.getPaperIdentity(),null);});
test('detached download verifies paper before and after image transfer',async()=>{const s=setup();let urls=await s.a.gatherAnswerImages();assert.equal(await s.a.fetchImageAsBase64(urls[0]),'base64');const t=setup({onFetch:w=>{w.pageKey='other';}});urls=await t.a.gatherAnswerImages();const detached=t.a.fetchImageAsBase64;await assert.rejects(detached(urls[0]),/答卷已切换/);});

test('稀疏评分数组在写入任何原生值之前拒绝', async () => {
    const e = setup(), a = e.a;
    await a.prepareGrading?.();
    await a.gatherAnswerImages();
    const fields = a.getScoreInputs(), before = fields.map(unit => unit.element.value);
    assert.ok(fields.length > 0);
    assert.equal(a.fillScores(Array(fields.length)), false);
    assert.deepEqual(fields.map(unit => unit.element.value), before);
    assert.equal(await a.submitGrade(), false);
});

test('兼容 yy.2tt.net 域名完成完整初评与换卷，并拒绝非阅卷路径或近似域名', async () => {
    const s = setup({ host: 'yy.2tt.net' });
    assert.equal(s.a.shouldInitialize(), true);
    assert.equal(s.a.isMarkingPage(), true);
    assert.ok(s.a.getTaskIdentifier());
    assert.equal(await fill(s, [2]), true);
    assert.equal(await s.a.submitGrade(), true);
    assert.equal(JSON.parse(s.sent().get('scores'))[0].score, 2);
    s.w.pageKey = 'fixture-2';
    assert.equal(await s.a.waitForNextPaper(), true);

    for (const opts of [
        { host: 'yy.2tt.net.example.com' },
        { host: 'yy.2tt.net.example.com', path: '/pages/exam/review/review_batch.aspx' },
        { host: 'yy.2tt.net', path: '/manage/index' },
        { host: 'yy.2tt.net', path: '/pages/exam/review/list.aspx' },
    ]) {
        const bad = setup(opts);
        assert.equal(bad.a, undefined);
    }
});

function setupBatch(options = {}) {
    const host = options.host || 'yy.2tt.net';
    const url = new URL(`https://${host}/pages/exam/review/review_batch.aspx?subjectid=10&blockid=20&id=30&type=0`);
    const questions = options.questions || [{ id: 40, title: '二.21', score: 6, step: { type: 0, score: '' }, koufen: false }];
    const display = { value: options.display || '4' };
    const auto = { checked: options.autoChecked ?? true };
    const hide = { checked: options.hideChecked ?? true };
    const filter = [], requests = [], cache = new WeakMap();
    let clicks = 0;
    const mkBtn = (card, value) => {
        const classes = new Set();
        const btn = {
            isConnected: true,
            getClientRects: () => [1],
            getAttribute: name => name === 'data-value' ? String(value) : null,
            classList: {
                add: c => classes.add(c),
                remove: c => classes.delete(c),
                contains: c => classes.has(c),
            },
            click() {
                card._buttons.forEach(b => b.classList.remove('current'));
                classes.add('current');
                jQuery(card).data('score', Number(value));
            },
        };
        return btn;
    };
    const mkCard = key => {
        const imgUrl = `https://yyaitantao.oss-cn-shenzhen.aliyuncs.com/${key}.png?x-oss-process=image%2Fcrop%2Cw_300%2Ch_80%2Cx_0%2Cy_0&x-oss-date=example`;
        const img = { src: imgUrl, complete: true, naturalWidth: 300, naturalHeight: 80, getClientRects: () => [1] };
        const card = {
            classList: { contains: c => c === 'paperitem' },
            getClientRects: () => [1],
            getAttribute: name => name === 'data-key' ? key : null,
            _buttons: [],
            querySelector(sel) {
                if (sel === '.keyboard > .current') return card._buttons.find(b => b.classList.contains('current')) || null;
                return null;
            },
            querySelectorAll(sel) {
                if (sel === '.keyboard > li[bin-event="item_score"]') return card._buttons;
                if (sel === '.piclist > img') return [img];
                return [];
            },
        };
        card._buttons = [6, 0, 1, 2, 3, 4, 5, 6, -1].map(v => mkBtn(card, v));
        cache.set(card, { key });
        return card;
    };
    const cards = (options.keys || ['0_101', '0_102']).map(mkCard);
    function jQuery(el) {
        if (!cache.has(el)) cache.set(el, {});
        const row = cache.get(el);
        return {
            data(k, ...args) { return args.length ? (row[k] = args[0]) : row[k]; },
            removeData(k) { delete row[k]; },
        };
    }
    jQuery.ajaxPrefilter = fn => filter.push(fn);
    function request(data) {
        const xhr = { done(fn) { this.onDone = fn; return this; }, fail(fn) { this.onFail = fn; return this; }, abort() { this.aborted = true; } };
        for (const fn of filter) fn({ type: 'POST', url: '/pages/ReviewAction.ashx', data }, { data }, xhr);
        requests.push({ xhr, data: new URLSearchParams(data) });
        return xhr;
    }
    const button = {
        getClientRects: () => [1],
        getAttribute: () => null,
        click() {
            clicks++;
            const papers = cards.map(card => ({
                key: card.getAttribute('data-key'),
                scores: [{ id: questions[0].id, score: jQuery(card).data('score') }],
            }));
            const p = new URLSearchParams({
                subjectid: '10', blockid: '20', taskid: '30', type: '0', code: '11',
                num: display.value, papers: JSON.stringify(papers),
            });
            options.mutate?.(p);
            const xhr = request(p.toString());
            if (xhr.aborted || options.noResponse) return;
            if (options.fail) xhr.onFail?.();
            else xhr.onDone?.(options.result || { state: 1, data: { papers: [] } });
        },
    };
    const w = {
        location: url, pageQuestionList: questions, pageLocking: false,
        getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
        jQuery, $: jQuery, layui: { form: { render() {} } },
        document: {
            addEventListener() {},
            querySelector(sel) {
                return ({
                    'select[name="display_num"]': display,
                    'a[bin-event="submit"]': button,
                    'input[name="chk_auto_submit"]': auto,
                    'input[name="chk_hide_scored_paper"]': hide,
                })[sel] || null;
            },
            querySelectorAll(sel) {
                if (sel.startsWith('.layui-layer')) return [];
                if (sel === '.review_body > ul > li') return cards;
                return [];
            },
        },
    };
    vm.runInNewContext(source, {
        window: w, document: w.document, unsafeWindow: w, URL, URLSearchParams,
        setTimeout: fn => { queueMicrotask(fn); return 1; }, clearTimeout() {},
        fetchImageAsBase64: async () => 'base64-batch',
    });
    return { a: w.__AI_MARKER_ADAPTER__, w, cards, auto, hide, display, button, jQuery, requests, clicks: () => clicks };
}

test('yy.2tt.net 与 yy.eduer.co 批量阅卷支持整批读取、关闭自动项、整批提交与异常回滚', async () => {
    for (const host of ['yy.2tt.net', 'yy.eduer.co']) {
        const s = setupBatch({ host });
        assert.equal(s.a.shouldInitialize(), true);
        assert.equal(s.a.isMultiPaperMode(), true);
        assert.equal(s.a.isMarkingPage(), true);
        const snap = s.a.readMultiPaperSnapshot();
        assert.equal(snap.submitTogether, true);
        assert.equal(snap.papers.length, 2);
        assert.deepEqual([...snap.allowedScores], [0, 1, 2, 3, 4, 5, 6]);
        assert.equal(snap.submissionReady, false);
        assert.equal(s.a.prepareMultiPaper(), '');
        assert.equal(s.auto.checked, false);
        assert.equal(s.hide.checked, false);
        assert.equal(s.a.readMultiPaperSnapshot().submissionReady, true);
        assert.equal(await s.a.fetchImageAsBase64(snap.papers[0].imageUrls[0]), 'base64-batch');

        const group = {
            taskKey: snap.taskKey,
            isCurrent: () => true,
            papers: [
                { key: snap.papers[0].key, revision: snap.papers[0].revision, scores: [5] },
                { key: snap.papers[1].key, revision: snap.papers[1].revision, scores: [0] },
            ],
        };
        assert.equal(await s.a.submitMultiPaperGroup(group), 'saved');
        assert.equal(s.clicks(), 1);
        assert.deepEqual(JSON.parse(s.requests[0].data.get('papers')), [
            { key: '0_101', scores: [{ id: 40, score: 5 }] },
            { key: '0_102', scores: [{ id: 40, score: 0 }] },
        ]);
    }

    const blocked = setupBatch({ host: 'yy.2tt.net', autoChecked: false, hideChecked: false });
    const snap = blocked.a.readMultiPaperSnapshot();
    const res = await blocked.a.submitMultiPaperGroup({
        taskKey: snap.taskKey,
        isCurrent: () => true,
        onDispatch() { throw new Error('模拟回执失败'); },
        papers: snap.papers.map(p => ({ key: p.key, revision: p.revision, scores: [3] })),
    });
    assert.equal(res, 'blocked');
    assert.equal(blocked.requests[0].xhr.aborted, true);
    assert.equal(blocked.jQuery(blocked.cards[0]).data('score'), undefined);
    assert.equal(blocked.cards[0].querySelector('.keyboard > .current'), null);
});
