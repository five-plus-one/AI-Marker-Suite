const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { verifyStableVersion, compareVersions } = require('../scripts/verify-stable-version.cjs');

test('稳定版版本必须高于上一发布，包括四段版本与三段历史标签', () => {
    for (const [current, previous] of [['1.21.18.0','1.21.18'], ['1.21.18.3','1.21.18.3'], ['1.21.17.9','1.21.18.0']]) {
        assert.throws(() => verifyStableVersion(current, previous));
    }
    assert.equal(verifyStableVersion('1.21.19.0', '1.21.18.3'), true);
    assert.equal(verifyStableVersion('1.21.18.4', '1.21.18'), true);
    assert.equal(compareVersions('1.21.10', '1.21.9.9'), 1);
    assert.throws(() => verifyStableVersion('1.21.18-preview.2', '1.21.17'));
});

test('每个发布入口在构建和发布前运行回归与实际产物验证', () => {
    for (const file of ['ci.yml', 'release.yml']) {
        const source = fs.readFileSync(path.join(__dirname, '../.forgejo/workflows', file), 'utf8');
        assert.match(source, /run: node (?:scripts\/ci\/build\.cjs|"\$CI_TOOLS\/scripts\/ci\/build\.cjs")/);
        if (file === 'ci.yml') {
            assert.match(source, /name: Checkout trusted source\s+if: \$\{\{ github.event_name != 'pull_request' \}\}/);
            assert.match(source, /name: Checkout trusted PR tools\s+if: \$\{\{ github.event_name == 'pull_request' \}\}[\s\S]*?ref: \$\{\{ github.event.pull_request.base.sha \}\}/);
            assert.match(source, /bootstrap\.cjs" prepare "\$CI_CHECKOUT_PATH"/);
            assert.match(source, /name: Checkout source revision\s+if: \$\{\{ github.event_name == 'pull_request' \}\}/);
            assert.match(source, /ref: \$\{\{ env.CI_SOURCE_COMMIT \}\}/);
        }
        assert.match(source, /needs: build/);
        assert.match(source, /image: aimarker-ci:/);
    }
    const build = fs.readFileSync(path.join(__dirname, '../scripts/ci/build.cjs'), 'utf8');
    const gates = ["C.npm(['audit','--audit-level=low'])", "C.npm(['test'])", 'C.npm(args)',
        "C.npm(['run','verify:bundle'])", "C.run(process.execPath,[C.path.join(__dirname,'browser.cjs'),", 'C.packageDelivery('];
    let position = -1;
    for (const gate of gates) {
        const next = build.indexOf(gate);
        assert.ok(next > position, gate);
        position = next;
    }
});

// Exercise the source publisher during trusted-base PR builds.
require('../scripts/ci/release.test.cjs');

require('../scripts/ci/install.test.cjs');
