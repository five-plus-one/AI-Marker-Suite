const test = require('node:test');
const assert = require('node:assert/strict');
const { env, load } = require('./_audit-harness');

test('模式胶囊只预约下一份或下一屏，保留当前模式并可撤回', () => {
    const { sb, state } = env();
    load({ sb }, 'src/core/ui-submit-dialog.js');
    for (const [scope, next] of [['single', '下一份'], ['batch', '下一屏']]) {
        let pending = null;
        let accepting = true;
        const dialog = sb.document.createElement('div');
        const group = sb.mountNextGradingMode(dialog, 'unattended', scope, () => pending, mode => {
            if (accepting) pending = mode;
        });
        const hint = group.parentNode.children[1];
        const [normal, trial, current] = group.children;
        assert.equal(current.getAttribute('aria-current'), 'true');
        assert.equal(trial.getAttribute('aria-pressed'), 'false');
        assert.equal(hint.textContent, '');
        assert.match(trial.dataset.fpTooltip, new RegExp('从' + next + '起切换为试改模式'));

        trial.listeners.click();
        assert.equal(pending, 'trial');
        assert.equal(trial.getAttribute('aria-pressed'), 'true');
        assert.equal(hint.textContent, next + '切至试改');
        assert.equal(state.gradingMode, 'unattended');

        accepting = false;
        normal.listeners.click();
        assert.equal(trial.getAttribute('aria-pressed'), 'true');
        assert.equal(normal.getAttribute('aria-pressed'), 'false');

        accepting = true;
        current.listeners.click();
        assert.equal(pending, null);
        assert.equal(current.getAttribute('aria-current'), 'true');
        assert.equal(hint.textContent, '');
    }
});
