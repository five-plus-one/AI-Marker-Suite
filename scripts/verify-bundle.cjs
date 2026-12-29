const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');
const M = require(path.join(ROOT, 'tests/_adapter-matrix.js'));
const Q = require(path.join(ROOT, 'tests/_qiguang-signature.js'));
const bundle = fs.readFileSync(path.join(ROOT, 'dist/ai_marker.user.js'), 'utf8');
const header = bundle.split('// ==/UserScript==', 1)[0];
const matchingRules = [...header.matchAll(/^\/\/ @match\s+(\S+)$/gm)].map(([, rule]) => rule);
if (matchingRules.length === 0 || matchingRules.some(rule => !rule.startsWith('*://'))) {
    throw new Error('The userscript must use *:// for all @match rules');
}
for (const route of ['/AMEQP/Webroot/mar/', '/ameqp/Webroot/mar/']) {
    if (!matchingRules.includes(`*://*${route}*`)) throw new Error(`Missing AMEQP entry ${route}`);
}
if (!matchingRules.includes('*://*.onlyets.com/mark/v6/view/*')) throw Error('缺少考试服务云平台租户阅卷入口');
if (!matchingRules.includes('*://ls.xiaoxianai.cn/*')) throw Error('缺少小闲站内跳转入口');
if (!matchingRules.includes('*://smartedu.mydongtai.cn/dnpc/*')) throw Error('缺少东台智慧测评入口');
for (const host of ['z20esu.com', '*.z20esu.com']) {
    for (const role of ['teacher', 'monitor_group']) {
        if (!matchingRules.includes('*://' + host + '/exam/' + role + '/index.jsp*')) throw Error('缺少 Z20 入口 ' + role);
    }
}
const examEntries = [
    { host: 'zsyteqxk.zhixinhuixue.com', hash: '#/marking/list?type=1' },
    { host: 'zsytec.zhixinhuixue.com', hash: '#/home' },
    { host: 'znjxteqxk.zhixinhuixue.com', hash: '#/marking/list?type=1' },
    { host: 'znjxtec.zhixinhuixue.com', hash: '#/marking/taskv2/30?examGroupId=10&markingGroupId=20&topicType=7' }
];
for (const { host } of examEntries) {
    if (!matchingRules.includes('*://' + host + '/*')) throw Error('缺少精准教学入口 ' + host);
}
const results = [];
const cases = [...M.ADAPTERS,
    ...examEntries.map(own => ({ dir: 'schcur', id: 'schcur', label: own.host, own })),
    ...['z20esu.com', 'campus.region.z20esu.com'].flatMap(host => ['teacher', 'monitor_group'].map(role => ({
        dir: 'z20esu', id: 'z20esu', own: { host, path: '/exam/' + role + '/index.jsp' }
    }))),
    { dir: 'jzsmartedu', id: 'dongtai', label: '东台智慧测评单评',
        own: { ...M.ADAPTERS.find(item => item.id === 'jzsmartedu').own, host: 'smartedu.mydongtai.cn' } },
    { dir: 'unknown', label: '东台登录', own: { host: 'smartedu.mydongtai.cn', path: '/dnpc/', hash: '#/login' } }, ...Q.deployments.map(form => ({ dir: 'qiguang', id: 'qiguang', label: form.label, own: form })),
    ...Q.rejections().map(form => ({ dir: 'unknown', label: form.label, own: form })),
    { dir: 'ruiya', name: '考试服务云平台', own: { host: 'hsjjlk.onlyets.com', path: '/mark/v6/view/fixture' } },
    { dir: 'ruiya', name: '考试服务云平台', own: { host: 'school-27.onlyets.com', path: '/mark/v6/view/fixture/' } },
    { dir: 'unknown', label: '考试服务云平台回评', own: { host: 'hsjjlk.onlyets.com', path: '/mark/re/list/fixture' } },
    { dir: 'ruiya', name: '金太阳考试服务云平台', own: { host: 'jtyjy.onlyets.com', path: '/mark/v6/view/fixture' } },
    { dir: 'unknown', label: '金太阳考试中心', own: { host: 'jtyjy.onlyets.com', path: '/mark/' } },
    { dir: 'leascent', id: 'leascent', label: '湖北丽升阅卷页',
        own: { host: 'hb.leascent.com', port: '84', protocol: 'http:', path: '/home/index' } },
    { dir: 'unknown', label: '湖北丽升登录页',
        own: { host: 'hb.leascent.com', port: '83', protocol: 'http:', path: '/' } },
    { dir: 'unknown', own: { host: 'example.com', path: '/' } }];
for (const item of cases) for (const storage of ['available', 'write-failure']) {
    const sb = M.makeStub(item.own), store = {};
    sb.document.readyState = 'interactive';
    sb.document.getElementById = () => null;
    sb.window.location = sb.location;
    sb.GM_getValue = (key, fallback) => store[key] ?? fallback;
    sb.GM_setValue = (key, value) => {
        if (storage === 'write-failure') throw Error('Storage write unavailable');
        store[key] = value;
    };
    sb.GM_registerMenuCommand = () => {};
    sb.URL = URL; sb.URLSearchParams = URLSearchParams;
    let error = null;
    try { vm.createContext(sb); vm.runInContext(bundle, sb, { timeout: 2000 }); }
    catch (e) { error = e.message; }
    const winner = sb.__AI_MARKER_ADAPTER__;
    const pass = !error && (item.dir === 'unknown' ? !winner : (item.id ? winner?.id === item.id : winner?.name === item.name));
    results.push({ adapter: item.dir, scenario: item.label || item.dir, storage, pass, winner: winner?.id || winner?.name || null, error });
}
console.log(JSON.stringify({ artifact: path.join(ROOT, 'dist/ai_marker.user.js'), cases: results.length, passed: results.filter(r => r.pass).length, results }, null, 2));
process.exitCode = results.every(r => r.pass) ? 0 : 1;
