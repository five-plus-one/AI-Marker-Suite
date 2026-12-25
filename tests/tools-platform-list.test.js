const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const CHIP_PATTERN = /<span style="padding:4px 10px;background:rgba\(0,0,0,0\.04\);border-radius:6px;font-size:12px;color:#666;">([^<]+)<\/span>/g;
const COUNT_PATTERN = /<span class="ai-tools-status-label">支持平台<\/span>\s*<span class="ai-tools-status-value">(\d+) 个<\/span>/;

function readSource(file) {
    return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

function plain(value) {
    return JSON.parse(JSON.stringify(value));
}

function loadPlatforms() {
    const config = vm.runInNewContext(readSource('src/core/config.js') + '\nSCRIPT_CONFIG;');
    return plain(config.SUPPORTED_PLATFORMS);
}

// README「支持平台」折叠块里以「、」分隔的平台名称
function readmePlatforms() {
    const lines = readSource('README.md').split(/\r?\n/);
    const summary = lines.indexOf('<summary>查看支持平台</summary>');
    assert.notEqual(summary, -1, 'README 应保留「查看支持平台」折叠块');
    const text = lines.slice(summary + 1).map(line => line.trim()).find(Boolean);
    return text.replace(/。$/, '').split('、').map(name => name.trim());
}

// 只记录 innerHTML 的最小假 DOM，足以渲染工具页与「关于」弹窗
function renderToolsPage() {
    const elements = [];
    const createElement = (tag) => {
        const element = { tag, children: [], style: { setProperty() {} }, _html: '',
            set innerHTML(html) { this._html = String(html); },
            get innerHTML() { return this._html; },
            appendChild(child) { this.children.push(child); return child; },
            remove() {} };
        elements.push(element);
        return element;
    };
    const document = {
        createElement,
        getElementById: () => createElement('stub'),
        querySelector: () => null,
        head: { appendChild() {} },
        body: createElement('body'),
    };
    const context = vm.createContext({
        SCRIPT_CONFIG: vm.runInNewContext(readSource('src/core/config.js') + '\nSCRIPT_CONFIG;'),
        document, window: {}, console, Date,
        showHistoryPanel() {}, checkForUpdate() {}, resetBatchProgress() {},
        getUIRoot: () => ({ appendChild() {} }),
        getBuildChannel: () => 'stable', getBuildChannelLabel: () => '稳定版',
    });
    vm.runInContext(readSource('src/core/ui-tools.js'), context);
    vm.runInContext('createToolsPageUI(); showAboutPanel();', context);
    return elements.map(element => element.innerHTML).filter(Boolean);
}

test('支持平台清单与 README、package.json 一致，且包含晨计阅卷', () => {
    const platforms = loadPlatforms();
    assert.deepStrictEqual(platforms, readmePlatforms());
    assert.ok(platforms.includes('晨计阅卷（希沃智慧考阅）'));
    assert.equal(new Set(platforms).size, platforms.length, '平台名称不应重复');

    const description = JSON.parse(readSource('package.json')).description;
    const declared = /支持 (\d+) 个阅卷平台/.exec(description);
    assert.ok(declared, 'package.json 描述应写明支持平台数量');
    assert.equal(Number(declared[1]), platforms.length, 'package.json 的平台数量应与清单一致');
});

test('平台名称可直接嵌入页面模板', () => {
    for (const name of loadPlatforms()) {
        assert.doesNotMatch(name, /[<>&"'`\\]/);
    }
});

test('工具页状态区与「关于」弹窗按同一份清单渲染', () => {
    const platforms = loadPlatforms();
    const [page, about] = renderToolsPage();
    assert.ok(page && about, '应渲染出工具页和「关于」弹窗');

    const count = COUNT_PATTERN.exec(page);
    assert.ok(count, '状态区应显示「支持平台」数量');
    assert.equal(Number(count[1]), platforms.length);

    const chips = [...about.matchAll(CHIP_PATTERN)].map(match => match[1]);
    assert.deepStrictEqual(chips, platforms);
});
