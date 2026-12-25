const test = require('node:test');
const assert = require('node:assert/strict');
const { env, load } = require('./_audit-harness');

function setupNotices() {
    const e = env();
    const store = new Map();
    e.sb.GM_getValue = (key, fallback) => store.has(key) ? store.get(key) : fallback;
    e.sb.GM_setValue = (key, value) => store.set(key, value);
    load(e, 'src/core/updater.js');
    load(e, 'src/core/cloud-notices.js');
    return { ...e, store };
}

test('旧版本策略：区分正常、建议更新(outdated)与强制阻断(blocked)及指定黑名单版本', () => {
    const { sb } = setupNotices();
    const policy = {
        recommendMinVersion: '1.21.75.0',
        blockMinVersion: '1.21.70.0',
        blockedVersions: ['1.21.73.0'],
        warningTitle: '版本较旧',
        warningMarkdown: '建议更新',
        blockTitle: '版本过旧已停止支持',
        blockMarkdown: '请更新后继续'
    };
    assert.equal(sb.evaluateCloudVersionPolicy(policy, '1.21.77.6').status, 'ok');
    assert.equal(sb.evaluateCloudVersionPolicy(policy, '1.21.74.0').status, 'outdated');
    assert.equal(sb.evaluateCloudVersionPolicy(policy, '1.21.69.9').status, 'blocked');
    assert.equal(sb.evaluateCloudVersionPolicy(policy, '1.21.73.0').status, 'blocked');
    assert.equal(sb.evaluateCloudVersionPolicy(policy, '1.21.77.6-dev.1').status, 'ok');
});

test('云控通知定向过滤：渠道、版本区间、平台、供应商、账号白名单与时间窗口', () => {
    const { sb } = setupNotices();
    const cfg = {
        schemaVersion: 1,
        revision: 2,
        notices: [
            {
                id: 'desktop-promo',
                enabled: true,
                type: 'modal',
                tone: 'promo',
                priority: 100,
                title: '桌面版公测',
                markdown: '**免装油猴**，[立即体验](https://docs.aimarking.five-plus-one.com/)',
                dismissible: true,
                dismissMode: 'version',
                cta: { label: '了解详情', url: 'https://docs.aimarking.five-plus-one.com/' },
                audience: {
                    channels: ['stable', 'dev'],
                    minVersion: '1.21.70.0',
                    maxVersion: '1.21.80.0',
                    platforms: ['zhixue'],
                    providers: ['official'],
                    accountIds: [1001, 2002]
                },
                startsAt: '2026-12-01T00:00:00Z',
                expiresAt: '2027-01-01T00:00:00Z'
            }
        ]
    };
    assert.equal(sb.applyCloudNoticesConfig(cfg), true);
    const baseCtx = {
        version: '1.21.77.6', baseVersion: '1.21.77.6', channel: 'dev',
        platform: 'zhixue', providerType: 'official', accountId: 1001,
        now: Date.parse('2026-12-25T05:00:00Z')
    };
    assert.equal(sb.getActiveCloudNotices('modal', baseCtx).length, 1);
    assert.equal(sb.getActiveCloudNotices('banner', baseCtx).length, 0);
    assert.equal(sb.getActiveCloudNotices('modal', { ...baseCtx, channel: 'preview' }).length, 0);
    assert.equal(sb.getActiveCloudNotices('modal', { ...baseCtx, platform: 'haofenshu' }).length, 0);
    assert.equal(sb.getActiveCloudNotices('modal', { ...baseCtx, accountId: 9999 }).length, 0);
    assert.equal(sb.getActiveCloudNotices('modal', { ...baseCtx, providerType: 'custom' }).length, 0);
    assert.equal(sb.getActiveCloudNotices('modal', { ...baseCtx, now: Date.parse('2027-02-01T00:00:00Z') }).length, 0);

    // 关闭通知后本版本不再弹出，升级版本后重新命中
    const notice = sb.getActiveCloudNotices('modal', baseCtx)[0];
    sb.dismissCloudNotice(notice, baseCtx);
    assert.equal(sb.getActiveCloudNotices('modal', baseCtx).length, 0);
});

test('云控通知拒绝非 https 链接与非法结构', () => {
    const { sb } = setupNotices();
    assert.equal(sb.applyCloudNoticesConfig({
        schemaVersion: 1,
        revision: 1,
        notices: [{
            id: 'bad-cta', enabled: true, type: 'banner', title: 't', markdown: 'm',
            cta: { label: 'go', url: 'javascript:alert(1)' }
        }]
    }), false);
});
