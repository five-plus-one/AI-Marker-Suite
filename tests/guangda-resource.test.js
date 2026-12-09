const assert = require('node:assert/strict');
const test = require('node:test');
const { makeStub, loadOne } = require('./_adapter-matrix.js');

const origin = 'https://gdyj.yixx.cn';
const resource = sample => origin + '/mark/res.do?rt=qtpj_kscqk&path=' + sample;

function fixture() {
    const sb = makeStub({ host: 'gdyj.yixx.cn', path: '/njs_44605/', hash: '#/painter' });
    sb.URL = URL;
    sb.document.baseURI = sb.location.href;
    sb.setTimeout = fn => setTimeout(fn, 0);
    sb.setInterval = fn => setInterval(fn, 1);
    sb.clearInterval = clearInterval;
    sb.fetchImageAsBase64 = async () => 'fixture-image';

    const task = { testh: 'test', kmh: 'G', dth: '18', dtmc: '18(2)' };
    const paper = path => ({ ...task, isSubmit: true, tjstatus: 0, imageData: { imageUrlPath_all: path } });
    const board = { $options: { name: 'painter' }, tz: task, isplyj: 0, ishp: false, vks: [paper(resource('current'))] };
    const entries = [];
    let submits = 0;
    const query = sb.document.querySelector;
    sb.document.querySelector = selector => {
        if (selector === '#painter') return { closest: query => query === '.page' ? { __vue__: board } : null };
        if (selector === 'span.submit-btn') return { click() { submits++; } };
        if (selector === '.dialog-btns .sure') return { getClientRects: () => [], click() {} };
        return query(selector);
    };
    sb.performance.getEntriesByType = () => entries;
    const { winner: adapter, errors } = loadOne(sb, 'guangda');
    assert.deepEqual(errors, []);
    assert.equal(adapter.id, 'guangda');
    const add = (name, options = {}) => entries.push({ name, initiatorType: 'img', responseStatus: 200, ...options });
    return { sb, adapter, board, paper, add, submits: () => submits };
}

test('直达页匹配当前 vks 的 res.do 原图，保留浏览器实际请求参数', async () => {
    const { adapter, add } = fixture();
    const requested = origin + '/mark/res.do?t1=0.92&path=current&rt=qtpj_kscqk';
    add(resource('prior'));
    add(requested);
    add(resource('next'));
    const initialId = adapter.getPaperIdentity();
    assert.ok(initialId);
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), [requested]);
    assert.equal(await adapter.fetchImageAsBase64(requested), 'fixture-image');
    assert.equal(adapter.getPaperIdentity(), initialId);
    assert.deepEqual(Array.from(adapter.getPaperWaitKeys()), [initialId]);
    assert.equal(adapter.submitGrade(), true);
});

test('资源尚未就绪时跳过前一份、其他请求类型和失败请求', () => {
    const { adapter, add, board, paper } = fixture();
    add(resource('prior'));
    add(resource('current'), { initiatorType: 'fetch' });
    assert.deepEqual(Array.from(adapter.getPaperWaitKeys()), []);
    add(resource('current'));
    add(resource('current') + '&t1=0.4', { responseStatus: 403 });
    assert.deepEqual(Array.from(adapter.getPaperWaitKeys()), []);
    add(resource('current') + '&t1=0.5', { responseStatus: 0 });
    assert.equal(adapter.getPaperWaitKeys().length, 1);

    board.vks = [paper('https://outside.invalid/mark/res.do?path=current&rt=qtpj_kscqk')];
    add(board.vks[0].imageData.imageUrlPath_all);
    assert.deepEqual(Array.from(adapter.getPaperWaitKeys()), []);
    board.vks = [paper(resource('current') + '&path=other')];
    assert.equal(adapter.getPaperIdentity(), '');
});

test('换卷时丢弃正在下载的旧图，再次提交需核对新答卷', async () => {
    const { adapter, add, board, paper, sb, submits } = fixture();
    add(resource('current'));
    await adapter.gatherAnswerImages();
    let finish;
    sb.fetchImageAsBase64 = (url, signal, options) => new Promise(resolve => {
        assert.equal(url, resource('current'));
        assert.equal(options.autoRefreshOn403, false);
        finish = resolve;
    });
    const pending = adapter.fetchImageAsBase64(resource('current'));
    const oldId = adapter.getPaperIdentity();
    board.vks = [paper(resource('new'))];
    assert.notEqual(adapter.getPaperIdentity(), oldId);
    finish('old-image');
    await assert.rejects(pending, /答卷已切换/);
    assert.equal(adapter.fillScores([1]), false);
    assert.equal(adapter.submitGrade(), false);
    assert.equal(submits(), 0);

    add(resource('new'));
    assert.equal(await adapter.waitForNextPaper(resource('current'), { paperId: oldId }), true);
    sb.fetchImageAsBase64 = async () => 'new-image';
    assert.deepEqual(Array.from(await adapter.gatherAnswerImages()), [resource('new')]);
    assert.equal(await adapter.fetchImageAsBase64(resource('new')), 'new-image');

    board.vks = [];
    assert.equal(adapter.submitGrade(), false);
    assert.equal(submits(), 0);
});

test('清单任务与当前答卷不一致时不使用已经加载的图片', () => {
    const { adapter, board, add } = fixture();
    add(resource('current'));
    board.tz = { ...board.tz, dth: 'other' };
    assert.equal(adapter.getPaperIdentity(), '');
    assert.deepEqual(Array.from(adapter.getPaperWaitKeys()), []);
});
