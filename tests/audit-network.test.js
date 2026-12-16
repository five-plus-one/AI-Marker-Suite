const test = require('node:test');
const assert = require('node:assert/strict');
const {auditWithRetry} = require('../scripts/ci/common.cjs');

test('依赖审计在域名解析恢复后取得真实结果，持续故障时阻止发布', () => {
    const delays = [];
    const failure = Object.assign(Error('audit'), {stderr:Buffer.from('getaddrinfo ENOTFOUND registry.npmjs.org')});
    let attempts = 0;
    assert.equal(auditWithRetry(() => {
        if (++attempts <= 2) throw failure;
        return 'verified';
    }, ms => delays.push(ms)), 'verified');
    assert.deepEqual(delays, [5000,10000]);
    attempts = 0;
    assert.throws(() => auditWithRetry(() => { attempts++; throw failure; }, () => {}), failure);
    assert.equal(attempts, 3);
});

test('依赖审计发现风险或配置错误时直接失败', () => {
    for (const stderr of ['', '1 low severity vulnerability', '401 Unauthorized']) {
        const problem = Object.assign(Error('audit'), {stderr});
        assert.throws(() => auditWithRetry(() => { throw problem; }, () => assert.fail('unexpected retry')), problem);
    }
});
