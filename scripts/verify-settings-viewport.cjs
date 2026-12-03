const assert = require('node:assert/strict');

async function evaluate(client, expression) {
    const reply = await client.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
    return reply.result.value;
}

const waitForLayout = 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))';

async function verifySettingsViewport(client, width) {
    const setViewport = height => client.send('Emulation.setDeviceMetricsOverride', {
        width, height, deviceScaleFactor: 1, mobile: true,
    });
    await evaluate(client, `(() => {
        const meta = document.createElement('meta');
        meta.name = 'viewport';
        meta.content = 'width=device-width, initial-scale=1';
        document.head.append(meta);
        openSettingsPanel();
        window.__aiMarkdownData.answer.text = '平板方案';
        window.__aiMarkdownData.rubric.text = '正确给分';
        document.querySelector('#scoring-units-list').replaceChildren();
        addScoringUnitItem({ label: '第 1 题', maxScore: 5 });
        markUnsavedChanges();
    })()`);
    await setViewport(900);
    const inspect = async () => {
        await evaluate(client, waitForLayout);
        return evaluate(client, `(() => {
            const save = document.getElementById('save-config-btn');
            const rect = save.getBoundingClientRect(), viewport = visualViewport;
            const x = (rect.left + rect.right) / 2 - viewport.offsetLeft;
            const y = (rect.top + rect.bottom) / 2 - viewport.offsetTop;
            const actions = document.querySelector('.settings-secondary-actions');
            return {
                height: viewport.height, buttonHeight: rect.height, x, y,
                inside: rect.left >= viewport.offsetLeft - 1 && rect.right <= viewport.offsetLeft + viewport.width + 1
                     && rect.top >= viewport.offsetTop - 1 && rect.bottom <= viewport.offsetTop + viewport.height + 1,
                dirty: window.aiGradingState.hasUnsavedChanges,
                visibleActions: Array.from(actions.querySelectorAll('.footer-btn'), button => button.id),
                more: !actions.querySelector('.fp-embedded-more').hidden,
            };
        })()`);
    };
    try {
        const normal = await inspect();
        assert(normal.inside && normal.dirty, '保存按钮和编辑状态在初始视口可达');

        // Make the narrow toolbar smaller than the two labelled buttons across host font sets.
        const pageScaleFactor = width === 420 ? 1.8 : 1.35;
        await client.send('Emulation.setPageScaleFactor', { pageScaleFactor });
        const zoomed = await inspect();
        assert(zoomed.height < 720 && zoomed.inside && zoomed.dirty && zoomed.buttonHeight >= 43.5,
            '可见视口缩小时保存按钮完整可达 ' + JSON.stringify(zoomed));
        if (width === 420) {
            assert(!normal.more && normal.visibleActions.join() === 'btn-history,btn-check-update',
                '容器宽度足够时按顺序展开');
            assert(zoomed.more, '辅助操作在变窄时进入更多菜单 ' + JSON.stringify(zoomed));
            const menu = await evaluate(client, `(() => {
                const more = document.querySelector('.settings-secondary-actions .fp-embedded-more');
                more.focus();
                more.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
                const menu = document.querySelector('.fp-embedded-toolbar-menu:not([hidden])');
                const visible = visualViewport, bounds = menu.getBoundingClientRect();
                const result = { focused: menu.contains(document.activeElement),
                    inside: bounds.top >= visible.offsetTop && bounds.bottom <= visible.offsetTop + visible.height
                        && bounds.left >= visible.offsetLeft && bounds.right <= visible.offsetLeft + visible.width + 1 };
                document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
                const closed = menu.hidden, returned = document.activeElement === more;
                let received = false;
                window.checkForUpdate = (force, button) => { received = force && button.id === 'btn-check-update'; };
                more.click();
                menu.querySelector('#btn-check-update').click();
                return { ...result, closed, returned, action: received && menu.hidden };
            })()`);
            assert(menu.focused && menu.inside && menu.closed && menu.returned && menu.action, '菜单可见、支持键盘并执行原操作');
            await client.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
            assert.deepEqual((await inspect()).visibleActions, normal.visibleActions, '视口恢复后操作自动按原序展开');
            await client.send('Emulation.setPageScaleFactor', { pageScaleFactor });
        }
        await setViewport(540);
        const target = await inspect();
        assert(target.height <= 540 && target.inside && target.dirty, '短窗口仍可触屏保存');
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: target.x, y: target.y }] });
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await evaluate(client, waitForLayout);
        const saved = await evaluate(client, `(() => {
            const saved = JSON.parse(GM_getValue('ai-grading-presets')).list[PresetManager.data.active];
            return { answer: saved.answer.text, dirty: window.aiGradingState.hasUnsavedChanges };
        })()`);
        assert.deepEqual(saved, { answer: '平板方案', dirty: false }, '触屏保存真实写入配置并清除未保存状态');
        const reopened = await evaluate(client, `(() => {
            loadSettings();
            openSettingsPanel();
            return { answer: window.__aiMarkdownData.answer.text, count: document.querySelectorAll('#save-config-btn').length };
        })()`);
        assert.deepEqual(reopened, { answer: '平板方案', count: 1 }, '再次打开侧栏读取已保存方案');
        return { visualHeight: zoomed.height, saved: true };
    } finally {
        await client.send('Emulation.resetPageScaleFactor');
    }
}

module.exports = { verifySettingsViewport };
