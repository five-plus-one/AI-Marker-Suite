const test = require('node:test');
const assert = require('node:assert/strict');
const { env, load } = require('./_audit-harness');

test('评分方式引导提供单评和双评两张卡片', () => {
    const fixture = env();
    const { sb } = fixture;
    sb.GM_getValue = (_key, fallback) => fallback;
    sb.ensureModalStyles = () => {};
    load(fixture, 'src/core/ui-settings.js');

    sb.showOnboardingDialog(true, 'new-question');
    const dialog = sb.getUIRoot().children[0];
    dialog.querySelector('#ob-preset-name').value = '语文练习';
    dialog.querySelector('#ob-next').onclick();

    const body = dialog.innerHTML.match(/class="ai-modal-body"[^>]*>([\s\S]*?)<div class="ai-modal-footer"/)[1];
    assert.deepEqual([...body.matchAll(/name="ob-workflow" value="([^"]+)"/g)].map(match => match[1]), ['fast', 'dual']);
    const copy = body.replace(/<[^>]+>/g, '').trim().replace(/\s+/g, ' ');
    assert.equal(copy, '单评模式 推荐 单个 AI 评分，速度快、费用低，适合大多数日常题型。 双评模式 两个 AI 独立评分，分差较大时自动仲裁复核，适合分值高或较复杂的题目。');
});
