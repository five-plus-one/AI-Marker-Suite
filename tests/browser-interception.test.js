const test = require('node:test');
const assert = require('node:assert/strict');
const { isCancelledInterception, isFixtureBackgroundRequest } = require('../scripts/browser-interception.cjs');
test('only known background checks are retired during fixture navigation', () => {
    const host = 'https://auto-update.aimarking.five-plus-one.com';
    for (const channel of ['', 'dev/', 'preview/']) {
        for (const file of ['manifest.json?_t=123', 'ai_marker.user.js']) {
            const url = new URL(host + '/ota/' + channel + file);
            assert.equal(isFixtureBackgroundRequest(url, 'GET'), true);
            assert.equal(isFixtureBackgroundRequest(url, 'POST'), false);
        }
    }
    for (const path of ['https://xycp.xkw.com/v2/exam/mark/submit', 'https://example.com/ota/manifest.json',
        host + '/ota/answer.png', host + '/v1/chat/completions', host + '/ota/pr-1/manifest.json']) {
        assert.equal(isFixtureBackgroundRequest(new URL(path), 'GET'), false);
    }
});
test('late cancellation notification classifies a retired interception', async () => {
    let cancelled = false;
    setTimeout(() => { cancelled = true; }, 5);
    assert.equal(await isCancelledInterception(Error('Invalid InterceptionId.'), () => cancelled), true);
});
test('unexplained interception failures remain failures', async () => {
    assert.equal(await isCancelledInterception(Error('Invalid InterceptionId.'), () => false), false);
});
test('other protocol errors cannot be hidden by navigation', async () => {
    assert.equal(await isCancelledInterception(Error('Unknown method'), () => true), false);
});
