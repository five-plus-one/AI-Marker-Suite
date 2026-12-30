const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { on } = require('node:events');
const { isCancelledInterception, isFixtureBackgroundRequest } = require('./browser-interception.cjs');
const { verifySettingsViewport } = require('./verify-settings-viewport.cjs');
const root = path.resolve(__dirname, '..');
const candidates = [process.env.CHROME_BIN, process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome', '/usr/bin/chromium'];
const browser = candidates.find(candidate => candidate && fs.existsSync(candidate));
if (!browser) throw Error('Chrome is required for browser acceptance');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function connect(url) {
    const socket = new WebSocket(url); let sequence = 0;
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const pending = new Map(), listeners = new Map();
    socket.onclose = () => {
        for (const handler of pending.values()) {
            clearTimeout(handler.timer);
            handler.reject(Error('Browser connection closed'));
        }
        pending.clear();
    };
    socket.onmessage = event => {
        const reply = JSON.parse(event.data);
        if (!reply.id) {
            if (reply.method) listeners.get(reply.sessionId)?.(reply);
            return;
        }
        const handler = pending.get(reply.id);
        if (!handler) return;
        clearTimeout(handler.timer);
        pending.delete(reply.id);
        if (reply.error) handler.reject(Error(reply.error.message));
        else handler.resolve(reply.result);
    };
    function send(method, params = {}, sessionId) {
        return new Promise((resolve, reject) => {
            const id = ++sequence;
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(Error('Browser command timed out: ' + method));
            }, 15000);
            pending.set(id, { resolve, reject, timer });
            socket.send(JSON.stringify({ id, method, params, sessionId }));
        });
    }
    return {
        socket, send,
        session(sessionId) {
            return {
                send: (method, params) => send(method, params, sessionId),
                onEvent: listener => listeners.set(sessionId, listener),
                close: () => listeners.delete(sessionId)
            };
        }
    };
}

async function verifyIsolatedStorage(browserClient, browserContextId, client, fixture) {
    const { browserContextId: seedContextId } = await browserClient.send('Target.createBrowserContext');
    let seedClient;
    try {
        const key = 'aimarker-ci-isolation';
        if (fixture === 'browser-context-cookies') {
            await browserClient.send('Storage.setCookies', {
                browserContextId: seedContextId,
                cookies: [{ name: key, value: 'seeded', url: 'https://isolation.fixture.invalid/' }]
            });
            const seed = await browserClient.send('Storage.getCookies', { browserContextId: seedContextId });
            const current = await browserClient.send('Storage.getCookies', { browserContextId });
            if (!seed.cookies.some(cookie => cookie.name === key && cookie.value === 'seeded') ||
                current.cookies.some(cookie => cookie.name === key)) throw Error('Browser contexts must isolate cookies');
            return;
        }

        const url = pathToFileURL(path.join(__dirname, 'ci/browser-context-isolation.html')).href;
        const { targetId } = await browserClient.send('Target.createTarget', { url: 'about:blank', browserContextId: seedContextId });
        const { sessionId } = await browserClient.send('Target.attachToTarget', { targetId, flatten: true });
        seedClient = browserClient.session(sessionId);
        for (const target of [seedClient, client]) {
            await target.send('Page.navigate', { url });
            for (let attempt = 0; ; attempt++) {
                const { result } = await target.send('Runtime.evaluate', {
                    expression: "document.title === 'Browser context storage isolation'", returnByValue: true
                });
                if (result.value) break;
                if (attempt === 100) throw Error('Browser context isolation page did not load');
                await pause(25);
            }
        }
        const storageKey = JSON.stringify(key);
        const seeded = await seedClient.send('Runtime.evaluate', {
            expression: "localStorage.setItem(" + storageKey + ", 'seeded'); localStorage.getItem(" + storageKey + ")",
            returnByValue: true
        });
        const current = await client.send('Runtime.evaluate', {
            expression: 'localStorage.getItem(' + storageKey + ')', returnByValue: true
        });
        if (seeded.result.value !== 'seeded' || current.result.value !== null) {
            throw Error('Browser contexts must isolate local storage');
        }
    } finally {
        seedClient?.close();
        await browserClient.send('Target.disposeBrowserContext', { browserContextId: seedContextId });
    }
}

async function verifyGroup(browserClient, selected, bundle, exact = false) {
    async function verifyFixtures(client) {
        const results = [];
        await client.send('Page.enable');
        await client.send('Runtime.enable');
        await client.send('Network.enable');
        const argument = name => process.argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
        const captureDir = argument('capture-dir');
        const widths = argument('width') ? [Number(argument('width'))] : [1280, 420];
        const themes = argument('theme') ? [argument('theme')] : ['light', 'dark'];
        if (captureDir) {
            fs.mkdirSync(captureDir, { recursive: true });
            await client.send('Page.addScriptToEvaluateOnNewDocument', { source: `
                window.__captureBrowserFixture = async name => {
                    if (!['between-batches', 'automatic-answer-retry'].includes(name)) await new Promise(resolve => setTimeout(resolve, 360));
                    return new Promise(resolve => { window.__fixtureScreenshot = { name, resolve }; });
                };` });
        }

        async function captureFixture(runId, touch) {
            const reply = await client.send('Runtime.evaluate', { returnByValue: true, expression: `
                (() => {
                    if (!window.__fixtureScreenshot || top !== window) return null;
                    const selector = ['#ai-onboarding .ai-modal-card','#correction-panel .cor-container','#ai-history-detail-drawer','#ai-grading-settings.open','#asd-minimized-bar','#auto-submit-dialog']
                        .find(selector => document.querySelector(selector)?.getClientRects().length);
                    const rect = selector && document.querySelector(selector).getBoundingClientRect();
                    return { name: window.__fixtureScreenshot.name, clip: rect && {
                        x: Math.max(0, rect.left + scrollX), y: Math.max(0, rect.top + scrollY),
                        width: Math.min(innerWidth, rect.width), height: Math.min(innerHeight, rect.height), scale: 1
                    } };
                })()` });
            const capture = reply.result?.value;
            if (!capture) return;
            const prefix = path.join(captureDir, runId.replace(/-\d+$/, '') + (touch ? '-touch-' : '-') + capture.name.replace(/[^a-z0-9-]/gi, ''));
            const save = async (suffix, options = {}) => {
                const shot = await client.send('Page.captureScreenshot', { format: 'png', ...options });
                fs.writeFileSync(prefix + suffix + '.png', Buffer.from(shot.data, 'base64'));
            };
            await save('-page');
            if (capture.clip?.width && capture.clip?.height) await save('-dialog', { clip: capture.clip, captureBeyondViewport: true });
            await client.send('Runtime.evaluate', { expression: 'if (window.__fixtureScreenshot) { window.__fixtureScreenshot.resolve(); delete window.__fixtureScreenshot; }' });
        }

        const markviewOrigins = {
            yuejuantong: 'http://www.yuejuantong.com',
            bfzks: 'https://www.bfzks.com',
            mxlm: 'https://mxlm.onlyets.com',
            hsjjlk: 'https://hsjjlk.onlyets.com',
            'onlyets-tenant': 'https://school-27.onlyets.com',
            jtyjy: 'https://jtyjy.onlyets.com'
        };
        const markviewHosts = Object.values(markviewOrigins).map(origin => new URL(origin).hostname);
        const markviewPath = '/mark/v6/view/fixture';
        const fixtures = ['embedded-ui', 'diagnostic-export', 'workflow', 'model-catalog', 'api-endpoints', 'renderer', 'bundle', 'output-mode', 'subscore', 'xinkao-cloud', 'xinkao-campus', 'xinkao-intranet', 'xinkao-public', 'qiwang', 'marking-oss-xinkao', 'yunhen', 'willclass', 'qitian', 'taowei', 'yuejuantong', 'bfzks', 'mxlm', 'jtyjy', 'hsjjlk', 'onlyets-tenant', 'baishi', 'xkw-cloud', 'eiduo', 'dcesa', 'review-evidence', 'question-guard', 'startup', 'startup-registration', 'startup-navigation', 'qiguang',
            'browser-context-cookies', 'browser-context-local-storage', 'fuulea-single', 'fuulea-multi', 'fuulea-trial',
            'fuulea-forbidden', 'fuulea-foreign-route', 'congyi-trial', 'congyi-multi', 'congyi-rejected', 'congyi-navigation',
            'congyi-batch-flow', 'congyi-batch-rejected',
            'qiguang-original-deployment', 'qiguang-public-deployment', 'qiguang-private-deployment', 'qiguang-domain-deployment',
            'qiguang-late-deployment', 'qiguang-module-negative', 'qiguang-form-negative', 'ameqp-fast', 'ameqp-slow',
            'ameqp-multi', 'ameqp-fill-palette', 'ameqp-fill-keyboard', 'ameqp-fill-single', 'ameqp-unknown', 'ameqp-prefixed', 'ameqp-query', 'ameqp-unknown-multi', 'ameqp-mixed', 'qiguang-zhenxue-deployment',
            'qiguang-zhenxue-late', 'qiguang-zhenxue-module-negative',
            'dongtai-scoreboard', 'dongtai-single-flow', 'dongtai-spa', 'dongtai-late', 'dongtai-foreign-route',
            'z20esu', 'z20esu-group', 'jzsmartedu-ready', 'jzsmartedu-scoreboard', 'jzsmartedu-late', 'jzsmartedu-spa', 'jzsmartedu-foreign-route',
            'dongni-scoreboard', 'dongni-keyboard', 'dongni-spa', 'dongni-foreign-route',
            'dongni-nice-scoreboard', 'dongni-nice-keyboard', 'dongni-nice-adjust', 'dongni-nice-single-flow',
            'dongni-multi-paper', 'dongni-multi-paper-keyboard', 'dongni-multi-paper-trial', 'dongni-multi-paper-unattended',
            'dongni-multi-paper-spa', 'dongni-multi-paper-retry', 'dongni-multi-paper-interactions', 'dongni-multi-paper-conflict',
            'dongni-multi-paper-slow-load', 'dongni-multi-paper-errors', 'dongni-multi-paper-live-settings',
            'dongni-multi-paper-image-after-switch-trial', 'dongni-multi-paper-image-errors-trial', 'dongni-multi-paper-telemetry-trial',
            'dongni-multi-paper-switch-normal', 'dongni-multi-paper-switch-trial', 'dongni-multi-paper-switch-unattended',
            'dongni-multi-paper-recovery-unattended', 'dongni-multi-paper-recovery-normal', 'dongni-multi-paper-recovery-trial',
            'dongni-multi-paper-recovery-exhausted',
            'dongni-point-scores-1', 'dongni-point-scores-3', 'dongni-point-scores-4', 'dongni-point-scores-errors-1',
            'dameijia', 'kaow', 'txdat', 'txdat-trial', 'bolexue', 'bolexue-multi', 'bolexue-trial', 'bolexue-review',
            'jiukexing-ready', 'jiukexing-multi', 'jiukexing-late', 'jiukexing-spa', 'zhixue', 'zhixue-homework', 'zhixue-pyj',
            'zhixue-continuity-exam', 'zhixue-continuity-homework', 'zhixue-multi-paper', 'zhixue-multi-paper-container', 'haofenshu', 'yuandingbang',
            'hanhan', 'xinjiaoyu', 'schcur', 'wzedu-ready', 'wzedu-keyboard', 'wzedu-late', 'wzedu-spa', 'wzedu-bound', 'wzedu-review', 'youfen-ready', 'youfen-kaoshi', 'aitanjiu-single', 'aitanjiu-trial', 'aitanjiu-units', 'aitanjiu-batch', 'xiaoleyouyue-ready', 'xiaoleyouyue-multi', 'xiaoleyouyue-late', 'xiaoleyouyue-2tt', 'xiaoleyouyue-2tt-batch', 'xiaoxianai-ready', 'xiaoxianai-late', 'xiaoxianai-spa', 'xiaoxianai-exam', 'huixue-ready', 'huixue-late', 'huixue-spa', 'huizhou-ready', 'huizhou-late', 'huizhou-spa', 'xiangshangxue-ready', 'xiangshangxue-multi', 'xiangshangxue-late', 'qimingdaren', 'jsedutech', 'jsedutech-hheduc']
            .filter(fixture => !selected || fixture === selected || (!exact && fixture.startsWith(selected + '-')));
        if (!fixtures.length) throw Error('Unknown browser fixture');
        let consoleMessages = [];
        let interceptionEnabled = false, interceptionError, navigation = 0, cancelledInterceptions = 0;
        const cancelledRequests = new Set();
        const deploymentHtml = fs.readFileSync(path.join(root, 'tests/fixtures/qiguang-deployment.html'), 'utf8');
        const ameqpHtml = fs.readFileSync(path.join(root, 'tests/fixtures/ameqp.html'), 'utf8');
        const z20esuHtml = fs.readFileSync(path.join(root, 'tests/fixtures/z20esu.html'), 'utf8');
        const qimingdarenHtml = fs.readFileSync(path.join(root, 'tests/fixtures/qimingdaren.html'), 'utf8');
        const jsedutechHtml = fs.readFileSync(path.join(root, 'tests/fixtures/jsedutech.html'), 'utf8');
        const z20esuPaper = fs.readFileSync(path.join(root, 'tests/fixtures/z20esu-paper.html'), 'utf8');
        const jzsmarteduHtml = fs.readFileSync(path.join(root, 'tests/fixtures/jzsmartedu.html'), 'utf8');
        const fuuleaHtml = fs.readFileSync(path.join(root, 'tests/fixtures/fuulea.html'), 'utf8');
        const fuuleaAnswer = fs.readFileSync(path.join(root, 'tests/fixtures/fuulea-answer.png'));
        const congyiHtml = fs.readFileSync(path.join(root, 'tests/fixtures/congyi.html'), 'utf8');
        const congyiBatchHtml = fs.readFileSync(path.join(root, 'tests/fixtures/congyi-batch.html'), 'utf8');
        const dongniPointScoresHtml = fs.readFileSync(path.join(root, 'tests/fixtures/dongni-point-scores.html'), 'utf8');
        const dongniMultiPaperHtml = fs.readFileSync(path.join(root, 'tests/fixtures/dongni-multi-paper.html'), 'utf8');
        const dameijiaHtml = fs.readFileSync(path.join(root, 'tests/fixtures/dameijia.html'), 'utf8');
        const kaowHtml = fs.readFileSync(path.join(root, 'tests/fixtures/kaow.html'), 'utf8');
        const txdatHtml = fs.readFileSync(path.join(root, 'tests/fixtures/txdat.html'), 'utf8');
        const bolexueHtml = fs.readFileSync(path.join(root, 'tests/fixtures/bolexue.html'), 'utf8');
        const jiukexingHtml = fs.readFileSync(path.join(root, 'tests/fixtures/jiukexing.html'), 'utf8');
        const haofenshuHtml = fs.readFileSync(path.join(root, 'tests/fixtures/haofenshu.html'), 'utf8');
        const yuandingbangHtml = fs.readFileSync(path.join(root, 'tests/fixtures/yuandingbang.html'), 'utf8');
        const yuandingbangJpeg = fs.readFileSync(path.join(root, 'tests/fixtures/yuandingbang-answer.jpg'));
        const wzeduHtml = fs.readFileSync(path.join(root, 'tests/fixtures/wzedu.html'), 'utf8');
        const zhixueHtml = fs.readFileSync(path.join(root, 'tests/fixtures/zhixue.html'), 'utf8');
        const zhixuePyjHtml = fs.readFileSync(path.join(root, 'tests/fixtures/zhixue-pyj.html'), 'utf8');
        const zhixueHomeworkHtml = fs.readFileSync(path.join(root, 'tests/fixtures/zhixue-homework.html'), 'utf8');
        const zhixueContinuityHtml = fs.readFileSync(path.join(root, 'tests/fixtures/zhixue-continuity.html'), 'utf8');
        const zhixueMultiPaperHtml = fs.readFileSync(path.join(root, 'tests/fixtures/zhixue-multi-paper.html'), 'utf8');
        const xiangshangxueHtml = fs.readFileSync(path.join(root, 'tests/fixtures/xiangshangxue.html'), 'utf8');
        const huixueHtml = fs.readFileSync(path.join(root, 'tests/fixtures/huixue.html'), 'utf8');
        const youfenHtml = fs.readFileSync(path.join(root, 'tests/fixtures/youfen.html'), 'utf8');
        const aitanjiuHtml = fs.readFileSync(path.join(root, 'tests/fixtures/aitanjiu.html'), 'utf8');
        const xiaoleyouyueHtml = fs.readFileSync(path.join(root, 'tests/fixtures/xiaoleyouyue.html'), 'utf8');
        const xiaoxianaiHtml = fs.readFileSync(path.join(root, 'tests/fixtures/xiaoxianai.html'), 'utf8');
        const taoweiHtml = fs.readFileSync(path.join(root, 'tests/fixtures/taowei.html'), 'utf8');
        const taoweiPageHtml = fs.readFileSync(path.join(root, 'tests/fixtures/taowei-page.html'), 'utf8');
        const baishiHtml = fs.readFileSync(path.join(root, 'tests/fixtures/baishi.html'), 'utf8');
        const eiduoHtml = fs.readFileSync(path.join(root, 'tests/fixtures/eiduo.html'), 'utf8');
        const willclassHtml = fs.readFileSync(path.join(root, 'tests/fixtures/willclass.html'), 'utf8');
        const yunhenHtml = fs.readFileSync(path.join(root, 'tests/fixtures/yunhen.html'), 'utf8');
        const qiwangHtml = fs.readFileSync(path.join(root, 'tests/fixtures/qiwang.html'), 'utf8');
        const dcesaHtml = fs.readFileSync(path.join(root, 'tests/fixtures/dcesa.html'), 'utf8');
        const xkwCloudHtml = fs.readFileSync(path.join(root, 'tests/fixtures/xkw-cloud.html'), 'utf8');
        const wentongyunHtml = fs.readFileSync(path.join(root, 'tests/fixtures/wentongyun.html'), 'utf8');
        const qitianHtml = fs.readFileSync(path.join(root, 'tests/fixtures/qitian.html'), 'utf8');
        const schcurHtml = fs.readFileSync(path.join(root, 'tests/fixtures/schcur.html'), 'utf8');
        const xinjiaoyuHtml = fs.readFileSync(path.join(root, 'tests/fixtures/xinjiaoyu.html'), 'utf8');
        const hanhanHtml = fs.readFileSync(path.join(root, 'tests/fixtures/hanhan.html'), 'utf8');
        const xinkaoHtml = fs.readFileSync(path.join(root, 'tests/fixtures/xinkao.html'), 'utf8');
        const yuejuantongHtml = fs.readFileSync(path.join(root, 'tests/fixtures/yuejuantong.html'), 'utf8');
        const matchHeader = bundle.toString('utf8').split('// ==/UserScript==', 1)[0];
        const dongniCenterMatch = /^\/\/ @match\s+\*:\/\/nicezhuanye\.dongni100\.com\/\*\s*$/m.test(matchHeader);
        client.onEvent(event => {
            if (event.method === 'Network.loadingFailed' && !event.params.canceled) {
                consoleMessages.push('Network: ' + JSON.stringify({ error: event.params.errorText,
                    blocked: event.params.blockedReason, cors: event.params.corsErrorStatus }));
                if (consoleMessages.length > 16) consoleMessages.shift();
            }
            if (event.method === 'Network.loadingFailed' && (event.params.canceled || event.params.errorText === 'net::ERR_ABORTED')) cancelledRequests.add(event.params.requestId);
            if (event.method === 'Runtime.exceptionThrown') {
                consoleMessages.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
            }
            if (event.method === 'Runtime.consoleAPICalled') {
                consoleMessages.push(event.params.args.map(arg => arg.value ?? arg.description).join(' ').slice(0, 1500));
                if (consoleMessages.length > 16) consoleMessages.shift();
            }
            if (event.method !== 'Fetch.requestPaused') return;
            const requestNavigation = navigation;
            (async () => {
                const url = new URL(event.params.request.url);
                // Background checks can outlive their page. Dedicated update and telemetry tests supply GM responses.
                if (isFixtureBackgroundRequest(url, event.params.request.method)) {
                    try {
                        await client.send('Fetch.failRequest', { requestId: event.params.requestId, errorReason: 'Aborted' });
                    } catch (error) {
                        if (!/^Invalid InterceptionId\.?$/.test(error.message)) throw error;
                    }
                    return;
                }
                let body = '', type = 'text/plain', status = 404;
                if (url.hostname === 'www.wtjy.com' && url.pathname === '/') {
                    body = wentongyunHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'www.wtjy.com' && url.pathname === '/dist/ai_marker.user.js') {
                    body = bundle; type = 'application/javascript'; status = 200;
                } else if (url.hostname === 'static.wtjy.com' && url.pathname === '/fixture/answer.png') {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="620"><text x="20" y="40">Practice answer</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (url.origin === 'https://yue.cyeeedu.com' && url.pathname === '/') {
                    body = url.searchParams.get('fixture')?.startsWith('batch-') ? congyiBatchHtml : congyiHtml;
                    type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.origin === 'https://csourcen.cyeeedu.com' && /^\/fixture\/congyi\/[abcde]\.png$/.test(url.pathname)) {
                    body = fuuleaAnswer; type = 'image/png'; status = 200;
                } else if (url.origin === 'https://ftbz.fuulea.com' && ['/mark', '/marking'].includes(url.pathname)) {
                    body = fuuleaHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.origin === 'https://ftbz.fuulea.com' && url.pathname === '/v2/exam/101/mark/'
                    && url.search === '?arbitration=false' && event.params.request.method === 'POST') {
                    body = '{"detail":"合成场景拒绝保存"}'; type = 'application/json'; status = 403;
                } else if (url.origin === 'https://s-chengdu.100tifen.com' && /^\/fixture\/fuulea\/[ab]\.png$/.test(url.pathname)) {
                    body = fuuleaAnswer; type = 'image/png'; status = 200;
                } else if (url.hostname === 'xbzy.schcur.com') {
                    if (url.pathname === '/') {
                        body = schcurHtml; type = 'text/html; charset=utf-8'; status = 200;
                    } else if (url.pathname === '/dist/ai_marker.user.js') {
                        body = bundle; type = 'application/javascript'; status = 200;
                    } else if (url.pathname === '/fixture/answer.svg') {
                        body = '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="340"><text x="32" y="46">Practice</text></svg>';
                        type = 'image/svg+xml'; status = 200;
                    }
                } else if (url.hostname === 'www.xinjiaoyu.com') {
                    if (url.pathname === '/teacher/grading_center/homework/2/class/3/grading_by_question/17') {
                        body = xinjiaoyuHtml; type = 'text/html; charset=utf-8'; status = 200;
                    } else if (url.pathname === '/dist/ai_marker.user.js') {
                        body = bundle; type = 'application/javascript'; status = 200;
                    }
                } else if (url.hostname === 'wz.yunyuejuan.net') {
                    if (url.pathname === '/index') {
                        body = hanhanHtml; type = 'text/html; charset=utf-8'; status = 200;
                    } else if (url.pathname === '/dist/ai_marker.user.js') {
                        body = bundle; type = 'application/javascript'; status = 200;
                    } else if (url.pathname === '/__fixture/answer.svg') {
                        body = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="80"><text x="10" y="30">English practice</text></svg>';
                        type = 'image/svg+xml'; status = 200;
                    } else if (url.pathname === '/__fixture/save') {
                        const score = new URLSearchParams(event.params.request.postData).get('score');
                        status = event.params.request.method === 'POST' && score === '1' ? 200 : 400;
                    }
                } else if (url.hostname === '10.30.0.8' && ['/Marking/NormalReadPaper', '/Marking/DisPlay', '/biluo/display.jsp'].includes(url.pathname)) {
                    body = xinkaoHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (markviewHosts.includes(url.hostname) && url.pathname === markviewPath) {
                    body = yuejuantongHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 's3.taoweiedu.com' && url.pathname === '/web/main.jsp') {
                    body = taoweiHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 's3.taoweiedu.com' && url.pathname === '/web/mark/navi.jsp') {
                    body = taoweiPageHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 's3.taoweiedu.com' && url.pathname === '/dist/ai_marker.user.js') {
                    body = bundle; type = 'application/javascript'; status = 200;
                } else if (url.hostname === 'img-oss.sdzdf.com') {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="1194" height="1428"><rect width="1194" height="1428" fill="white"/><text x="20" y="40">Composition practice</text></svg>'; type = 'image/svg+xml'; status = 200;
                } else if (url.hostname === 'ui.eiduo.com' && url.pathname === '/exam-webapp/marking/index') {
                    body = eiduoHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'ui.eiduo.com' && /^\/__fixture\/paper-[ab]\.svg$/.test(url.pathname)) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="80"><text x="10" y="30">Physics practice</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (url.origin === 'https://t.willclass.com' && url.pathname === '/exams/judge/90001') {
                    body = willclassHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.origin === 'https://t.willclass.com' && /^\/exams\/api\/web\/examCenter\/(dynamic|ration)\/judge\/submit\/and\/fetch$/.test(url.pathname)) {
                    const payload = JSON.parse(event.params.request.postData || '{}');
                    const judge = payload.judgeInfo;
                    const scores = judge?.judgeList?.[0]?.judgeInfo;
                    const saved = payload.actionType === 2 && String(judge?.paperId) === '90001'
                        && String(judge?.studentId) === '101' && scores?.[0]?.score === 0 && scores?.[1]?.score === 3.5;
                    body = JSON.stringify(saved ? { status: 0, data: { judgeStudentId: 102 } } : { status: 4, msg: '保存失败' });
                    type = 'application/json'; status = 200;
                } else if (url.hostname === 'htfile-answer-sheet.oss-cn-beijing.aliyuncs.com'
                    && /^\/__fixture\/answer-[12]\.svg$/.test(url.pathname)) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320"><text x="10" y="30">Physics practice</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (url.origin === 'https://ercdmark.eduyunhen.com' && url.pathname === '/home/index') {
                    body = yunhenHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'bucket1-1315484122.cos.ap-shanghai.myqcloud.com' && url.pathname.startsWith('/19/wuhen/fixture-')) {
                    body = yuandingbangJpeg; type = 'image/jpeg'; status = 200;
                } else if (url.origin === 'https://apis.eduyunhen.com' && url.pathname === '/marking-main/exam/grad/read_over') {
                    body = JSON.stringify({ code: url.searchParams.get('result') === 'ok' ? 200 : 400 });
                    type = 'application/json'; status = 200;
                } else if (['yunyuejuan.zhengrui-edu.com', 'exam.xinkaoyun.com'].includes(url.hostname)
                    && url.pathname === '/MarkingOss/NormalReadOssPaper') {
                    body = qiwangHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (['qw-xinkao.oss-cn-hangzhou.aliyuncs.com', 'osspic.xinkaoyun.com'].includes(url.hostname)
                    && /^\/__fixture\/paper-[abc]-[01]\.jpg$/.test(url.pathname)) {
                    body = yuandingbangJpeg; type = 'image/jpeg'; status = 200;
                } else if (url.hostname === 'dcesa.cn' && url.pathname === '/') {
                    body = dcesaHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'esabj.ks3-cn-beijing.ksyuncs.com' && /^\/__fixture\/paper-[ab]\.jpg$/.test(url.pathname)) {
                    body = yuandingbangJpeg; type = 'image/jpeg'; status = 200;
                } else if (url.hostname === 'dcesa.cn' && url.pathname === '/exam/area/marking/normal/saveMarkingGfbbz') {
                    const payload = JSON.parse(event.params.request.postData || '{}');
                    const outcome = url.searchParams.get('outcome');
                    const ok = event.params.request.method === 'POST' && payload.ksdyNo === 'sample-exam'
                        && payload.subjectId === 1 && payload.pjdId === 'sample-site'
                        && (payload.gfbbzList?.[0]?.score === 0 || payload.gfbbzList?.[0]?.score === 2) && outcome !== 'rejected';
                    body = JSON.stringify({ code: ok ? 1000 : 2000 });
                    type = 'application/json'; status = 200;
                } else if (url.hostname === 'xycp.xkw.com' && url.pathname === '/static-v2/exam/index.html') {
                    body = xkwCloudHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'xycp.xkw.com' && url.pathname === '/v2/exam/mark/submit') {
                    const payload = JSON.parse(event.params.request.postData || '{}');
                    const outcome = url.searchParams.get('outcome');
                    let result = { exist: false, resultType: 2 };
                    if (event.params.request.method === 'POST' && payload.questionId === 12) {
                        if (outcome === 'last' && payload.sheetId === 'sheet-b' && payload.score === 15) result = { exist: false, resultType: 1 };
                        if (['saved', 'shared-sheet'].includes(outcome) && payload.sheetId === 'sheet-a'
                            && payload.studentId === 'student-a' && payload.score === 3) {
                            const sheetId = outcome === 'shared-sheet' ? payload.sheetId : 'sheet-b';
                            result = { exist: true, resultType: 0, data: { questionId: 12, sheetId, studentId: 'student-b', urls: ['fixture'] } };
                        }
                    }
                    body = JSON.stringify(outcome === 'session-expired' ? { code: -2 } : { code: 200, data: result });
                    type = 'application/json'; status = 200;
                } else if (url.hostname === 'yyj-xkw-1357989693.cos.ap-beijing.myqcloud.com' && url.pathname.startsWith('/__fixture/')) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="80"><text x="10" y="30">Math practice</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (url.hostname === 'ebs.bsedu.com' && url.pathname === '/tasklist') {
                    body = baishiHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'ebs.bsedu.com' && url.pathname === '/stage-api/task/teacher/assignment') {
                    const payload = JSON.parse(event.params.request.postData || '{}');
                    const ok = event.params.request.method === 'PUT' && payload.id === 'paper-a' && payload.score === 1.5;
                    body = JSON.stringify({ code: ok ? 200 : 500 }); type = 'application/json'; status = 200;
                } else if (url.hostname === 'yj.7net.cc' && url.pathname === '/Review') {
                    body = qitianHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'yj.7net.cc' && /^\/src\/(?:adapters\/qitian\/(?:selectors|adapter)|core\/(?:score|prompt|runtime))\.js$/.test(url.pathname)) {
                    body = fs.readFileSync(path.join(root, url.pathname.slice(1))); type = 'application/javascript'; status = 200;
                } else if (url.hostname === 'yj.7net.cc' && url.pathname === '/Review/guid') {
                    body = url.searchParams.get('case') === 'failure' ? '-ERR rejected' : '+OK saved'; status = 200;
                } else if (url.hostname === 'yuejuan.yuandingbang.cn' && url.pathname === '/web/mark/sjpy/sjpy_kspy.jsp') {
                    body = yuandingbangHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'yuejuan-img.yuandingbang.cn') {
                    body = yuandingbangJpeg; type = 'image/jpeg'; status = 200;
                } else if (url.hostname === 'yuejuan.yuandingbang.cn' && url.pathname === '/dist/ai_marker.user.js') {
                    body = bundle; type = 'application/javascript'; status = 200;
                } else if (url.hostname === 'xinluolk.fjjxhl.com' && url.pathname === '/lypaper/Base/lyReadPaper.aspx') {
                    body = xiangshangxueHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'xinluolk.fjjxhl.com' && url.pathname === '/lypaper/Base/lyImage.aspx') {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="1497" height="215"><rect width="1497" height="215" fill="white"/><text x="10" y="40">Fixture answer</text></svg>'; type = 'image/svg+xml'; status = 200;
                } else if (url.origin === 'https://hn.2tt.net' && ['/pages/exam/review/review.aspx', '/pages/exam/review/review_batch.aspx'].includes(url.pathname)) {
                    body = aitanjiuHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.origin === 'https://hnaitantao.oss-cn-qingdao.aliyuncs.com' && url.pathname.startsWith('/fixture-')) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="96"><rect width="320" height="96" fill="white"/><text x="12" y="48">18. Answer sheet</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (['yy.eduer.co', 'yy.2tt.net'].includes(url.hostname) && ['/pages/exam/review/review.aspx', '/pages/exam/review/review_batch.aspx'].includes(url.pathname)) {
                    body = xiaoleyouyueHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'yyaitantao.oss-cn-shenzhen.aliyuncs.com') {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="80"><rect width="300" height="80" fill="white"/><text x="10" y="40">Fixture answer 17(3.4)</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (['hx-webscan.tyhuixue.com', 'hx-webscan.hzjy.edu.cn'].includes(url.hostname) && ['/web-reviewer/', '/study-exam/'].includes(url.pathname)) {
                    body = huixueHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (['liankao.1000cb.com', 'kaoshi.1000cb.com'].includes(url.hostname) && url.pathname === '/Home/Mark') {
                    body = youfenHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'ls.xiaoxianai.cn' && ['/webPaper', '/webPaper/newMarkPaper'].includes(url.pathname)) {
                    body = xiaoxianaiHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'yue.haofenshu.com' && url.pathname.startsWith('/minions/subject/')) {
                    body = haofenshuHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'yue.haofenshu.com' && url.pathname.startsWith('/v1/baidu-raw/')) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="1494" height="673"><text x="10" y="40">fixture answer</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (url.hostname === 'www.zhixue.com' && url.pathname === '/htm-container-web/index.html' && url.searchParams.has('multi-paper')) {
                    body = zhixueMultiPaperHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'www.zhixue.com' && url.pathname === '/webmarking/marking/personal/') {
                    body = url.searchParams.has('multi-paper') ? zhixueMultiPaperHtml :
                        url.searchParams.has('continuity') ? zhixueContinuityHtml : zhixueHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (['www.zhixue.com', 'wap.zhixue.com'].includes(url.hostname) && url.pathname === '/tfbWowbookWeb/' && url.searchParams.has('pyj')) {
                    body = zhixuePyjHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'pyj.zhixue.com' && url.pathname === '/api-dihw-marking/online/hw/marking/correct') {
                    const payload = JSON.parse(event.params.request.postData || '{}');
                    body = JSON.stringify({ code: payload.stuScore === 2 ? '40000000' : '10000000' });
                    type = 'application/json'; status = 200;
                } else if (url.hostname === 'www.zhixue.com' && url.pathname === '/tfbWowbookWeb/') {
                    body = url.searchParams.has('continuity') ? zhixueContinuityHtml : zhixueHomeworkHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'pyj.zhixue.com' && url.pathname === '/api-dihw-marking/online/sz/marking/modifyScore') {
                    const payload = JSON.parse(event.params.request.postData || '{}');
                    body = JSON.stringify({ code: payload.modifyScore === 7.5 ? '40000000' : '10000000' });
                    type = 'application/json'; status = 200;
                } else if (url.hostname === 'yuejuan.wzedu.cn' && url.pathname === '/static-v2/exam/index.html') {
                    body = wzeduHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.hostname === 'yuejuan.wzedu.cn' && url.pathname === '/v2/union/mark/submit') {
                    body = JSON.stringify({ code: 200, data: { exist: true } }); type = 'application/json'; status = 200;
                } else if (url.hostname === 'yuejuan.wzedu.cn' && url.pathname.startsWith('/r/deployment:/')) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><text x="10" y="40">fixture answer</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (url.hostname === 'marking.jkxjxw.com' && ['/marking', '/task/taskDetail'].includes(url.pathname)) {
                    body = jiukexingHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.origin === 'https://www.kaow.cn' && url.pathname === '/read/read-normal/demo/') {
                    body = kaowHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.origin === 'https://www.txdat.net' && url.pathname === '/read/read') {
                    body = txdatHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.origin === 'http://117.35.200.198:8090' && url.pathname === '/OMS/Checking/NewMarking.aspx') {
                    body = bolexueHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.origin === 'http://117.35.200.198:8090' && /^\/OMS\/tempimage\/[a-d]\.png$/.test(url.pathname)) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="white"/><text x="30" y="65">合成答卷 ' + url.pathname.at(-5) + '</text></svg>';
                    type = 'image/svg+xml; charset=utf-8'; status = 200;
                } else if (url.origin === 'https://tx-metacut.oss-cn-hangzhou.aliyuncs.com' && /^\/fixture\/[a-d]\.svg$/.test(url.pathname)) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="914" height="310"><rect width="914" height="310" fill="white"/><text x="30" y="65">合成答卷：岩浆活动、地壳抬升、雨水淋溶</text></svg>';
                    type = 'image/svg+xml; charset=utf-8'; status = 200;
                } else if (url.origin === 'https://imgal.kaow.cn' && /^\/fixture\/[a-c]\.svg$/.test(url.pathname)) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="white"/><text x="50" y="100">合成答卷：向着理想奔跑</text></svg>';
                    type = 'image/svg+xml; charset=utf-8'; status = 200;
                } else if (url.host === '116.204.47.45:9999' && url.pathname === '/edei/awardPointAction!yuejuanjsp.action') {
                    body = dameijiaHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.host === '116.204.47.45:9999' && url.pathname === '/edei/imageAction!getTeacherAppScoreImage.action') {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="80"><rect width="480" height="80" fill="white"/><text x="10" y="48">合成答卷：任用贤人，减轻徭役和赋税</text></svg>';
                    type = 'image/svg+xml; charset=utf-8'; status = 200;
                } else if (url.hostname === 'cdn.dongni100.com' && /^\/upload\/answerCard\/fixture\/\d+\.svg$/.test(url.pathname)) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="190"><text x="7" y="50">合成作答</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (url.hostname === 'nicezhuanye.dongni100.com' && ['/v2/center', '/v2/read-paper'].includes(url.pathname)) {
                    const dongniMode = url.searchParams.get('mode');
                    body = dongniMode?.startsWith('multi-paper') ? dongniMultiPaperHtml :
                        dongniMode?.startsWith('point-scores') ? dongniPointScoresHtml : jzsmarteduHtml;
                    if (url.pathname === '/v2/center' && !dongniCenterMatch) {
                        body = body.replace('<script src="/__fixture/ai_marker.user.js"></script>', '');
                    }
                    type = 'text/html; charset=utf-8'; status = 200;
                } else if ((['jzjx.jzsmartedu.cn', 'smartedu.mydongtai.cn'].includes(url.hostname) && url.pathname === '/dnpc/')
                    || (url.hostname === 'www.dongni100.com' && ['/home', '/v2/read-paper', '/v2/read-paper/question-block'].includes(url.pathname))) {
                    body = jzsmarteduHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (url.pathname === '/OraOnlineCheck/OraCheck/Review') {
                    body = deploymentHtml;
                    if (url.hostname === 'crock.51zhenxue.com') body = body.replace(
                        '<script src="/Scripts/require.js" data-main="examOnlineOrc.js"></script>',
                        '<script src="/Scripts/app/dev/examOnlineOrc.js" data-requiremodule="examOnlineOrc"></script>');
                    if (url.searchParams.get('mode') === 'foreign-main') body = body
                        .replace('data-main="examOnlineOrc.js"', 'data-main="other.js"')
                        .replace('data-requiremodule="examOnlineOrc"', 'data-requiremodule="other"');
                    type = 'text/html; charset=utf-8'; status = 200;
                } else if (/^\/ameqp\/Webroot\/mar\/mar_mark\.aspx$/i.test(url.pathname)) {
                    body = ameqpHtml; type = 'text/html; charset=utf-8'; status = 200;
                } else if (/^\/answers\/(?:\d+|scan_\d+)_\d+_\d+_\d+\.svg$/.test(url.pathname)
                    || /^\/answers\/生物地理_\d+\.svg$/.test(decodeURIComponent(url.pathname)) || url.pathname === '/answers/image.ashx') {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><text x="10" y="40">answer ' + url.pathname + '</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (url.hostname === 'tlhxx.oss-cn-chengdu.aliyuncs.com' && url.pathname.startsWith('/srcImgOK/')) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="1357" height="254"><text x="20" y="50">合成作答 ' + url.pathname + '</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (url.hostname === 'ynhhjy.oss-accelerate.aliyuncs.com' && url.pathname.startsWith('/ems/')) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="1528" height="353"><text x="20" y="50">合成作答 ' + url.pathname + '</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                } else if (url.hostname === 'www.jsedutech.com' || url.hostname === 'www.hheduc.com') {
                    type = 'text/html; charset=utf-8'; status = 200;
                    if (url.pathname === '/oms/readPaper') body = jsedutechHtml;
                    else if (url.pathname === '/dist/ai_marker.user.js') { body = bundle; type = 'application/javascript'; }
                    else status = 404;
                } else if (url.hostname === 'ks.qimingdaren.com') {
                    type = 'text/html; charset=utf-8'; status = 200;
                    if (url.pathname === '/readpaper/center') body = qimingdarenHtml;
                    else if (url.pathname === '/dist/ai_marker.user.js') { body = bundle; type = 'application/javascript'; }
                    else if (url.pathname === '/api/marking/mark' && event.params.request.method === 'POST') {
                        const fields = new URLSearchParams(event.params.request.postData);
                        const [row] = JSON.parse(fields.get('questionScores') || '[]');
                        const saved = fields.get('markType') === '0' && row && row.readScore !== '';
                        // 三份合成答卷依次保存，最后一份保存后我的任务完成。
                        body = JSON.stringify(saved ? { msg: '成绩保存成功！', code: 200,
                            data: { v: 3, meFinish: row.examStudentSubjectiveId === 2630933, totalFinish: false, next: { 1158482: 1160596, 1160596: 2630933 }[row.examStudentSubjectiveId] } }
                            : { msg: '校验失败', code: 500, data: null });
                        type = 'application/json; charset=utf-8';
                    } else status = 404;
                } else if (['campus.region.z20esu.com', 'group.z20esu.com'].includes(url.hostname) && url.pathname.startsWith('/exam/')) {
                    type = 'text/html; charset=utf-8'; status = 200;
                    const group = url.hostname === 'group.z20esu.com';
                    const paper = z20esuPaper.replaceAll('MAX_SCORE', group ? '12' : '6').replace('QUESTION', group ? '19' : '322');
                    if (url.pathname === '/exam/teacher/index.jsp') body = z20esuHtml;
                    else if (url.pathname === '/exam/monitor_group/index.jsp') body = z20esuHtml.replace('id="mainFrame" ', '');
                    else if (url.pathname === '/exam/showimage') {
                        body = '<svg xmlns="http://www.w3.org/2000/svg" width="1486" height="525"><text x="20" y="50">合成作答 ' + url.searchParams.get('path') + '</text></svg>';
                        type = 'image/svg+xml';
                    } else if (url.pathname === '/exam/teacher/score_OK.jsp') {
                        const fields = new URLSearchParams(event.params.request.postData);
                        const count = { '4': 1, '2': 2 }[fields.get('score')];
                        const saved = event.params.request.method === 'POST' && fields.get('que_id') === '5' && count;
                        body = saved ? paper.replaceAll('SERIAL', String(100 + count)).replace('COUNT', String(count)) : '校验失败';
                        if (saved && count === 1) body += '<script>const panel = document.querySelector("#b"); panel.id = "loading"; setTimeout(() => panel.id = "b", 1900)</script>';
                    } else {
                        const next = url.searchParams.has('next');
                        body = paper.replaceAll('SERIAL', next ? '101' : '100').replace('COUNT', next ? '1' : '0');
                    }
                } else if (url.pathname === '/__fixture/ai_marker.user.js') {
                    body = bundle; type = 'text/javascript; charset=utf-8'; status = 200;
                } else if (url.pathname === '/Scripts/require.js' || url.pathname === '/Scripts/app/dev/examOnlineOrc.js') {
                    type = 'text/javascript'; status = 200;
                } else if (url.pathname === '/__fixture/answer.svg'
                    || (url.hostname === 'bs-exam-bucket.oss-cn-beijing.aliyuncs.com' && url.pathname.startsWith('/__fixture/'))) {
                    body = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="80"><text x="10" y="30">fixture answer</text></svg>';
                    type = 'image/svg+xml'; status = 200;
                }
                await client.send('Fetch.fulfillRequest', { requestId: event.params.requestId, responseCode: status,
                    responseHeaders: [{ name: 'Content-Type', value: type }, { name: 'Cache-Control', value: 'no-store' },
                        ...(['img-oss.sdzdf.com', 'bs-exam-bucket.oss-cn-beijing.aliyuncs.com', 'yyj-xkw-1357989693.cos.ap-beijing.myqcloud.com', 'esabj.ks3-cn-beijing.ksyuncs.com'].includes(url.hostname)
                            ? [{ name: 'Access-Control-Allow-Origin', value: '*' }] : []),
                        ...(url.hostname === 'pyj.zhixue.com' ? [
                            { name: 'Access-Control-Allow-Origin', value: event.params.request.headers.Origin === 'https://wap.zhixue.com' ? 'https://wap.zhixue.com' : 'https://www.zhixue.com' },
                            { name: 'Access-Control-Allow-Methods', value: 'POST,OPTIONS' },
                            { name: 'Access-Control-Allow-Headers', value: 'content-type' },
                        ] : []),
                        ...(url.hostname === 'htfile-answer-sheet.oss-cn-beijing.aliyuncs.com' ?
                            [{ name: 'Access-Control-Allow-Origin', value: 'https://t.willclass.com' }] : []),
                        ...(url.hostname === 'imgal.kaow.cn' ? [{ name: 'Access-Control-Allow-Origin', value: 'https://www.kaow.cn' }] : []),
                        ...(url.hostname === 'tx-metacut.oss-cn-hangzhou.aliyuncs.com' ? [{ name: 'Access-Control-Allow-Origin', value: 'https://www.txdat.net' }] : []),
                        ...(url.hostname === 's-chengdu.100tifen.com' ? [{ name: 'Access-Control-Allow-Origin', value: 'https://ftbz.fuulea.com' }] : []),
                        ...(url.hostname === 'csourcen.cyeeedu.com' ? [{ name: 'Access-Control-Allow-Origin', value: 'https://yue.cyeeedu.com' }] : []),
                        ...(url.origin === 'https://apis.eduyunhen.com' ? [
                            { name: 'Access-Control-Allow-Origin', value: 'https://ercdmark.eduyunhen.com' },
                            { name: 'Access-Control-Allow-Methods', value: 'POST,OPTIONS' },
                            { name: 'Access-Control-Allow-Headers', value: 'content-type' },
                        ] : []),
                        ...(url.hostname === 'yuejuan-img.yuandingbang.cn' ? [{ name: 'Access-Control-Allow-Origin', value: 'https://yuejuan.yuandingbang.cn' }] : [])],
                    body: Buffer.from(body).toString('base64') });
            })().catch(async error => {
                if (await isCancelledInterception(error, () => requestNavigation !== navigation || cancelledRequests.has(event.params.networkId))) {
                    cancelledInterceptions++;
                    return;
                }
                interceptionError = new Error(`${error.message} (${event.params.request.url}; request ${event.params.networkId}; navigation ${requestNavigation}/${navigation})`);
            });
        });
        for (const fixture of fixtures) for (const width of widths) for (const theme of themes) for (const touch of ['embedded-ui', 'diagnostic-export', 'api-endpoints', 'model-catalog', 'schcur', 'aitanjiu-single', 'aitanjiu-trial', 'aitanjiu-batch', 'zhixue-multi-paper', 'zhixue-multi-paper-container', 'zhixue-pyj', 'dongni-multi-paper', 'dongni-multi-paper-keyboard', 'dongni-multi-paper-switch-normal', 'dongni-point-scores-1', 'qiwang', 'marking-oss-xinkao', 'txdat-trial'].includes(fixture) ? [false, true] : [false]) {
            consoleMessages = [];
            await client.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
            await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
            await client.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 1 });
            if (fixture.startsWith('browser-context-')) {
                if (interceptionEnabled) {
                    await client.send('Fetch.disable');
                    interceptionEnabled = false;
                }
                await verifyIsolatedStorage(browserClient, browserContextId, client, fixture);
                results.push({ fixture, width, theme, touch, passed: true });
                continue;
            }
            const runId = `${fixture}-${width}-${theme}-${Date.now()}`;
            const startup = fixture.startsWith('startup');
            const mode = fixture === 'startup-registration' ? 'late-registration' : fixture === 'startup-navigation' ? 'spa-entry' : 'late-dom';
            const deployment = fixture.startsWith('qiguang-');
            const ameqp = fixture.startsWith('ameqp-');
            const fuulea = fixture.startsWith('fuulea-');
            const congyi = fixture.startsWith('congyi-');
            const dongtai = fixture.startsWith('dongtai-');
            const jzsmartedu = dongtai || fixture.startsWith('jzsmartedu-');
            const dongni = fixture.startsWith('dongni-');
            const dameijia = fixture === 'dameijia';
            const kaow = fixture === 'kaow';
            const txdat = ['txdat', 'txdat-trial'].includes(fixture);
            const bolexue = ['bolexue', 'bolexue-multi', 'bolexue-trial', 'bolexue-review'].includes(fixture);
            const jiukexing = fixture.startsWith('jiukexing-');
            const haofenshu = fixture === 'haofenshu';
            const yuandingbang = fixture === 'yuandingbang';
            const qitian = fixture === 'qitian';
            const schcur = fixture === 'schcur';
            const xinjiaoyu = fixture === 'xinjiaoyu';
            const hanhan = fixture === 'hanhan';
            const taowei = fixture === 'taowei';
            const markview = markviewOrigins[fixture];
            const baishi = fixture === 'baishi';
            const xkwCloud = fixture === 'xkw-cloud';
            const wentongyun = fixture === 'wentongyun';
            const eiduo = fixture === 'eiduo';
            const markingOss = ['qiwang', 'marking-oss-xinkao'].includes(fixture);
            const willclass = fixture === 'willclass';
            const yunhen = fixture === 'yunhen';
            const dcesa = fixture === 'dcesa';
            const xinkao = fixture.startsWith('xinkao-');
            const zhixue = ['zhixue', 'zhixue-continuity-exam', 'zhixue-multi-paper', 'zhixue-multi-paper-container'].includes(fixture);
            const zhixueHomework = fixture === 'zhixue-pyj' || fixture === 'zhixue-homework' || fixture === 'zhixue-continuity-homework';
            const continuity = fixture.startsWith('zhixue-continuity-') ? '&continuity=1' : '';
            const wzedu = fixture.startsWith('wzedu-');
            const huizhou = fixture.startsWith('huizhou-');
            const huixue = fixture.startsWith('huixue-') || huizhou;
            const xiaoxianai = fixture.startsWith('xiaoxianai-');
            const xiangshangxue = fixture.startsWith('xiangshangxue-');
            const youfen = fixture.startsWith('youfen-');
            const aitanjiu = fixture.startsWith('aitanjiu-');
            const xiaoleyouyue = fixture.startsWith('xiaoleyouyue-');
            let url = pathToFileURL(path.join(root, `tests/fixtures/${startup ? 'startup' : fixture}.html`)).href + '?run=' + runId + '&mode=' + mode;
            const qimingdaren = fixture === 'qimingdaren';
            const jsedutech = fixture === 'jsedutech' || fixture === 'jsedutech-hheduc';
            if (fixture === 'z20esu' || fixture === 'z20esu-group' || qimingdaren || jsedutech || deployment || ameqp || fuulea || congyi || jzsmartedu || dongni || dameijia || kaow || txdat || bolexue || jiukexing || zhixue || zhixueHomework || haofenshu || wzedu || xiaoxianai || huixue || youfen || aitanjiu || xiaoleyouyue || xiangshangxue || yuandingbang || qitian || hanhan || xinjiaoyu || schcur || taowei || xinkao || markview || baishi || xkwCloud || wentongyun || eiduo || dcesa || markingOss || yunhen || willclass) {
                if (!interceptionEnabled) { await client.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }); interceptionEnabled = true; }
                const origin = zhixue ? 'https://www.zhixue.com' : fixture.startsWith('qiguang-zhenxue-') ? 'https://crock.51zhenxue.com'
                    : fixture === 'qiguang-original-deployment' ? 'http://120.78.5.37:8091'
                    : fixture === 'qiguang-domain-deployment' ? 'https://mark.school.example'
                    : fixture === 'qiguang-private-deployment' ? 'http://10.15.0.8:8089' : 'http://192.0.2.20:8091';
                const deploymentMode = fixture === 'qiguang-late-deployment' || fixture === 'qiguang-zhenxue-late' ? 'late'
                    : fixture === 'qiguang-module-negative' || fixture === 'qiguang-zhenxue-module-negative' ? 'foreign-main'
                    : fixture === 'qiguang-form-negative' ? 'foreign-form' : 'ready';
                url = origin + '/OraOnlineCheck/OraCheck/Review?run=' + runId + '&mode=' + deploymentMode + '&SubjectId=subject&questionGroupId=group';
                if (ameqp) {
                    const directory = fixture === 'ameqp-fill-single' ? 'ameqp' : 'AMEQP';
                    url = `http://10.20.0.8/${directory}/Webroot/mar/mar_mark.aspx?run=${runId}&mode=${fixture.slice(6)}`;
                }
                if (fuulea) {
                    const route = fixture === 'fuulea-foreign-route' ? '/marking' : '/mark';
                    url = 'https://ftbz.fuulea.com' + route + '?examId=101&subjectId=7&arbitration=false&enter=1&mode=0'
                        + '&fixture=' + fixture.slice(7) + '&run=' + runId;
                }
                if (congyi) {
                    url = 'https://yue.cyeeedu.com/?run=' + runId + '&fixture=' + fixture.slice(7)
                        + '#/review/' + (fixture.startsWith('congyi-batch-') ? 'read-multiple'
                            : fixture === 'congyi-navigation' ? 'progress' : 'read') + '/101/1';
                }
                if (dameijia) url = 'http://116.204.47.45:9999/edei/awardPointAction!yuejuanjsp.action'
                    + '?exam=1&grade=2&subject=3&exampaperNum=4&groupNum=5&f_questionNum=5&f_questionName=14&cross_page=F&run=' + runId;
                if (kaow) url = 'https://www.kaow.cn/read/read-normal/demo/?divId=19&run=' + runId;
                if (txdat) url = 'https://www.txdat.net/read/read?run=' + runId + '&trial=' + (fixture === 'txdat-trial' ? '1' : '0');
                if (bolexue) url = 'http://117.35.200.198:8090/OMS/Checking/NewMarking.aspx?run=' + runId
                    + '&multi=' + (fixture === 'bolexue-multi' ? '1' : '0') + '&trial=' + (fixture === 'bolexue-trial' ? '1' : '0')
                    + '&review=' + (fixture === 'bolexue-review' ? '1' : '0');
                if (fixture === 'z20esu-group') url = 'https://group.z20esu.com/exam/monitor_group/index.jsp?run=' + runId;
                if (fixture === 'z20esu') url = 'https://campus.region.z20esu.com/exam/teacher/index.jsp?run=' + runId;
                if (qimingdaren) url = 'https://ks.qimingdaren.com/readpaper/center?run=' + runId;
                if (jsedutech) url = `https://${fixture === 'jsedutech-hheduc' ? 'www.hheduc.com' : 'www.jsedutech.com'}/oms/readPaper?run=${runId}`;
                if (jzsmartedu) {
                    const jzMode = fixture.slice(fixture.indexOf('-') + 1);
                    const route = jzMode === 'spa' ? '/home' : jzMode === 'foreign-route' ? '/v2/read-paper/question-block' : '/v2/read-paper';
                    const host = dongtai ? 'smartedu.mydongtai.cn' : 'jzjx.jzsmartedu.cn';
                    url = 'https://' + host + '/dnpc/?run=' + runId + '&mode=' + jzMode
                        + '#' + route + '?examPaperId=exam&readBlockId=block&readPaperType=1';
                }
                if (dongni) {
                    const dongniMode = fixture.slice('dongni-'.length);
                    const tenant = /^(nice-|multi-paper|point-scores)/.test(dongniMode);
                    const route = dongniMode === 'multi-paper-spa' ? '/v2/center' : dongniMode === 'spa' ? '/home'
                        : dongniMode === 'foreign-route' ? '/v2/read-paper/question-block' : '/v2/read-paper';
                    url = 'https://' + (tenant ? 'nicezhuanye.dongni100.com' : 'www.dongni100.com') + route
                        + '?run=' + runId + '&mode=' + dongniMode.replace(/^nice-/, '')
                        + '&examPaperId=' + (dongniMode.startsWith('multi-paper') ? runId : 'exam')
                        + '&readBlockId=9007199254740993&readPaperType=1';
                }
                if (jiukexing) url = 'https://marking.jkxjxw.com/' + (fixture === 'jiukexing-spa' ? 'task/taskDetail' : 'marking')
                    + '?run=' + runId + '&mode=' + fixture.slice(10) + '&examId=exam&subjectId=subject&questionBlockId=block&isdp=1';
            }
            if (haofenshu) url = 'https://yue.haofenshu.com/minions/subject/10500001/mark/1/normal/0?run=' + runId;
            if (yuandingbang) url = 'https://yuejuan.yuandingbang.cn/web/mark/sjpy/sjpy_kspy.jsp?ksdm=100&kmdm=B21&stbh=2&run=' + runId;
            if (taowei) url = 'http://s3.taoweiedu.com/web/main.jsp?run=' + runId;
            if (markview) url = markview + markviewPath + '?run=' + runId;
            if (eiduo) url = 'https://ui.eiduo.com/exam-webapp/marking/index?examId=1&subjectId=2&isArbitrate=false&check=false&run=' + runId;
            if (willclass) url = 'https://t.willclass.com/exams/judge/90001?run=' + runId + '#questionIds=401,402';
            if (yunhen) url = 'https://ercdmark.eduyunhen.com/home/index?run=' + runId;
            if (fixture === 'qiwang') url = 'https://yunyuejuan.zhengrui-edu.com/MarkingOss/NormalReadOssPaper?run=' + runId;
            if (fixture === 'marking-oss-xinkao') url = 'https://exam.xinkaoyun.com/MarkingOss/NormalReadOssPaper?score=17&run=' + runId;
            if (dcesa) url = 'https://dcesa.cn/?run=' + runId + '#/exam/area/sample-exam';
            if (xkwCloud) url = 'https://xycp.xkw.com/static-v2/exam/index.html?run=' + runId + '#/exam/index';
            if (wentongyun) url = 'https://www.wtjy.com/?run=' + runId
                + '#/mark/new-mark-question?examPaperId=exam&sheetDetailId=sheet&questionNum=18&score=16&type=5&again=0&isClass=1&finshed=false';
            if (baishi) url = 'https://ebs.bsedu.com/tasklist?projectId=exercise&run=' + runId;
            if (qitian) url = 'https://yj.7net.cc/Review?th=15&km=chemistry&run=' + runId;
            if (schcur) url = 'http://xbzy.schcur.com/?run=' + runId + '#/homework-correction';
            if (xinjiaoyu) url = 'https://www.xinjiaoyu.com/teacher/grading_center/homework/2/class/3/grading_by_question/17?run=' + runId;
            if (hanhan) url = 'http://wz.yunyuejuan.net/index?run=' + runId + '#/marking/grading?questionId=72';
            if (xinkao) url = 'http://10.30.0.8' + (fixture === 'xinkao-intranet' ? '/biluo/display.jsp' : fixture === 'xinkao-public' ? '/Marking/DisPlay' : '/Marking/NormalReadPaper') + '?mode=' + fixture.slice(7) + '&run=' + runId;
            if (zhixue) url = 'https://www.zhixue.com/webmarking/marking/personal/?run=' + runId + continuity +
                (fixture === 'zhixue-multi-paper' ? '&multi-paper=1' : '');
            if (fixture === 'zhixue-multi-paper-container') url = 'https://www.zhixue.com/htm-container-web/index.html?run=' +
                runId + '&multi-paper=1&app-1=' + encodeURIComponent(encodeURIComponent('/webmarking/demo/#/marking/personal/'));
            if (fixture === 'zhixue-pyj') url = 'https://' + (touch ? 'wap' : 'www') + '.zhixue.com/tfbWowbookWeb/?pyj=1&run=' + runId +
                '#/pyjCorrect/?hwId=homework-fixture&classId=fixture-class&from_newcontainer=true';
            else if (zhixueHomework) url = 'https://www.zhixue.com/tfbWowbookWeb/?run=' + runId + continuity + '#/smarthw/?hwId=homework-fixture&classId=fixture-class';
            if (wzedu) url = 'https://yuejuan.wzedu.cn/static-v2/exam/index.html?run=' + runId + '&mode=' + fixture.slice(6)
                + (fixture === 'wzedu-spa' ? '#/marking/gradingList/list' : '#/marking/grading?questionId=42&choiceIndex=0')
                + (fixture === 'wzedu-review' ? '&review=true&thisType=2&toNext=false' : '');
            if (huixue) url = 'https://' + (huizhou ? 'hx-webscan.hzjy.edu.cn' : 'hx-webscan.tyhuixue.com')
                + '/web-reviewer/?run=' + runId + '&mode=' + fixture.slice(huizhou ? 8 : 7) + (fixture.endsWith('-spa') ? '#/home' : '#/generalReview');
            if (xiangshangxue) url = 'https://xinluolk.fjjxhl.com/lypaper/Base/lyReadPaper.aspx?run=' + runId + '&mode=' + fixture.slice(14);
            if (youfen) url = 'http://' + (fixture === 'youfen-kaoshi' ? 'kaoshi' : 'liankao') + '.1000cb.com/Home/Mark?run=' + runId;
            if (aitanjiu) url = 'https://hn.2tt.net/pages/exam/review/' + (fixture === 'aitanjiu-batch' ? 'review_batch' : 'review')
                + '.aspx?subjectid=10&blockid=20&id=30&type=0&run=' + runId + '&mode=' + fixture.slice('aitanjiu-'.length);
            if (xiaoleyouyue) {
                const is2tt = fixture === 'xiaoleyouyue-2tt' || fixture === 'xiaoleyouyue-2tt-batch';
                const isBatch = fixture === 'xiaoleyouyue-2tt-batch';
                const host = is2tt ? 'yy.2tt.net' : 'yy.eduer.co';
                const page = isBatch ? 'review_batch.aspx' : 'review.aspx';
                const modeName = isBatch ? 'batch' : (is2tt ? 'ready' : fixture.slice(13));
                url = 'https://' + host + '/pages/exam/review/' + page + '?subjectid=10&blockid=20&id=30&type=0&run=' + runId + '&mode=' + modeName;
            }
            if (xiaoxianai) url = 'https://ls.xiaoxianai.cn/webPaper/newMarkPaper?run=' + runId + '&mode=' + fixture.slice(11);
            await client.send('Emulation.setFocusEmulationEnabled', { enabled: fixture === 'embedded-ui' || fixture.startsWith('zhixue-multi-paper') || fixture.startsWith('dongni-multi-paper') });
            navigation++;
            if (interceptionEnabled && url.startsWith('file:')) {
                await client.send('Fetch.disable');
                interceptionEnabled = false;
            }
            await client.send('Page.navigate', { url });
            let result;
            for (let count = 0; count < (ameqp || zhixue || schcur || fixture.startsWith('dongni-multi-paper') ? 650
                : startup || eiduo || qimingdaren || jsedutech || fixture === 'fuulea-trial' || fixture === 'congyi-trial' || fixture.startsWith('congyi-batch-') ? 400 : 200); count++) {
                if (interceptionError) throw interceptionError;
                if (captureDir) await captureFixture(runId, touch);
                const reply = await client.send('Runtime.evaluate', { expression: "document.getElementById('result')?.textContent || ''", returnByValue: true });
                if (reply.result?.value) {
                    const candidate = JSON.parse(Buffer.from(reply.result.value, 'base64').toString());
                    if (candidate.runId === runId) { result = candidate; break; }
                }
                await pause(50);
            }
            if (!result?.passed || Math.abs(result.width - width) > 1) {
                const page = await client.send('Runtime.evaluate', { expression: 'document.body.innerText.slice(-3000)', returnByValue: true });
                throw Error(JSON.stringify({ ...(result || { error: 'No browser result' }), consoleMessages, page: page.result?.value }));
            }
            results.push({ fixture, width, theme, touch, ...result });
        }
        if (fixtures.includes('embedded-ui')) {
            if (interceptionEnabled) await client.send('Fetch.disable');
            for (const width of [420, 1280]) {
                const runId = 'settings-viewport-' + width + '-' + Date.now();
                const fixtureUrl = pathToFileURL(path.join(root, 'tests/fixtures/embedded-ui.html')).href;
                await client.send('Emulation.resetPageScaleFactor');
                await client.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
                await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
                await client.send('Page.navigate', { url: fixtureUrl + '?run=' + runId + '&settingsViewport=1' });
                let ready = false;
                for (let attempt = 0; attempt < 100 && !ready; attempt++) {
                    const reply = await client.send('Runtime.evaluate', {
                        expression: 'window.settingsViewportReady', returnByValue: true,
                    });
                    ready = reply.result?.value === runId;
                    if (!ready) await pause(50);
                }
                if (!ready) throw Error('Settings viewport fixture failed to load');
                const row = results.find(result => result.fixture === 'embedded-ui'
                    && result.width === width && result.theme === 'light' && result.touch);
                row.settingsViewport = await verifySettingsViewport(client, width);
            }
        }
        if (interceptionError) throw interceptionError;
        return { passed: true, cancelledInterceptions, results };
    }

    const { browserContextId } = await browserClient.send('Target.createBrowserContext');
    let client;
    try {
        const { targetId } = await browserClient.send('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await browserClient.send('Target.attachToTarget', { targetId, flatten: true });
        client = browserClient.session(sessionId);
        return await verifyFixtures(client);
    } finally {
        client?.close();
        await browserClient.send('Target.disposeBrowserContext', { browserContextId });
    }
}

async function main() {
    const messages = process.argv.includes('--ci-browser-worker')
        ? on(process, 'message', { close: ['disconnect'] }) : null;
    const exactWorker = process.argv.includes('--ci-browser-exact');
    const scriptPath = process.argv.find(arg => arg.startsWith('--script='))?.slice(9);
    const bundle = fs.readFileSync(scriptPath || path.join(root, 'dist/ai_marker.user.js'));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aimarker-browser-'));
    const flags = ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-background-networking',
        '--allow-file-access-from-files', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'];
    if (messages) flags.unshift('--disable-background-timer-throttling', '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows');
    if (messages && process.platform === 'linux') flags.unshift('--disable-dev-shm-usage');
    const useChildReaper = process.env.CI === 'true' && process.platform === 'linux' && process.arch === 'x64';
    const child = useChildReaper
        ? spawn('perl', [path.join(__dirname, 'ci', 'chromium-subreaper.pl'), browser, ...flags], { stdio: 'ignore' })
        : spawn(browser, flags, { windowsHide: true, stdio: 'ignore' });
    let browserClient;
    try {
        const activePort = path.join(profile, 'DevToolsActivePort');
        let endpoint;
        for (let count = 0; count < 200; count++) {
            if (fs.existsSync(activePort)) {
                try {
                    const fields = fs.readFileSync(activePort, 'utf8').trim().split(/\r?\n/);
                    if (/^[1-9]\d*$/.test(fields[0]) && fields[1]?.startsWith('/devtools/browser/')) {
                        endpoint = fields;
                        break;
                    }
                } catch (error) {
                    if (!['EBUSY', 'ENOENT', 'EACCES'].includes(error.code)) throw error;
                }
            }
            await pause(100);
        }
        if (!endpoint) throw Error('Chrome debugging endpoint unavailable');
        const [port, browserPath] = endpoint;
        browserClient = await connect('ws://127.0.0.1:' + port + browserPath);
        if (messages) {
            const active = new Set();
            for await (const [request] of messages) {
                if (!exactWorker) {
                    const result = await verifyGroup(browserClient, request, bundle);
                    if (process.connected) process.send(result.results);
                    continue;
                }
                const verification = verifyGroup(browserClient, request.fixture, bundle, true)
                    .then(result => {
                        if (process.connected) process.send({ id: request.id, results: result.results });
                    }, error => {
                        if (process.connected) process.send({ id: request.id, error: error.stack || error.message });
                    }).finally(() => active.delete(verification));
                active.add(verification);
            }
            await Promise.all(active);
        } else {
            const selected = process.argv.find(arg => arg.startsWith('--fixture='))?.slice(10);
            const report = await verifyGroup(browserClient, selected, bundle);
            console.log(JSON.stringify(report));
        }
    } finally {
        if (browserClient) { try { await browserClient.send('Browser.close'); } catch (_) {} browserClient.socket.close(); }
        await Promise.race([new Promise(resolve => child.once('exit', resolve)), pause(2000)]);
        if (child.exitCode == null) child.kill();
        // The absolute target was created by mkdtemp directly under the OS temp directory.
        if (path.dirname(profile) === path.resolve(os.tmpdir()) && path.basename(profile).startsWith('aimarker-browser-')) {
            try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (_) {}
        }
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
    if (process.connected) process.disconnect();
});
