/**
 * build.js — Node.js 构建脚本
 * 将 src/core/ 和 src/adapters/ 下的模块合并，输出到 dist/
 *
 * 版本号唯一来源：src/core/config.js 中的 SCRIPT_CONFIG.VERSION
 * 修改版本时只需编辑 src/core/config.js，此处会自动提取。
 *
 * 用法: node build.js [--channel=stable|preview|dev|prtest] [--build=N] [--pr=N]
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { minify } = require('terser');
const { instrumentDiagnosticLogs } = require('./scripts/instrument-diagnostic-logs.cjs');

// ========== 解析命令行参数 ==========
const args = process.argv.slice(2);
function getArg(name) {
    const prefix = `--${name}=`;
    const arg = args.find(a => a.startsWith(prefix));
    return arg ? arg.slice(prefix.length) : null;
}
const CHANNEL = getArg('channel') || 'stable';   // stable | preview | dev
const BUILD_NUM = getArg('build');                // 可选，不传则 dev 自动用 commit count
const PR_NUMBER = getArg('pr');
if (!['stable', 'preview', 'dev', 'prtest'].includes(CHANNEL)) throw new Error('未知构建渠道');
if (CHANNEL === 'prtest' && (!/^[1-9]\d*$/.test(PR_NUMBER || '') || !/^[1-9]\d*$/.test(BUILD_NUM || ''))) {
    throw new Error('临时测试版需要有效的 PR 编号和构建号');
}

// ========== 配置 ==========
const SRC_DIR = path.join(__dirname, 'src');
const CORE_DIR = path.join(SRC_DIR, 'core');
const DIST_DIR = path.join(__dirname, 'dist');
const NODE_MODULES_DIR = path.join(__dirname, 'node_modules');

// 外部库（内联打包，按依赖顺序）
const VENDOR_LIBS = [
    { name: 'fiveplusone-embedded-ui', path: path.join(NODE_MODULES_DIR, '@fiveplusone/embedded-ui/index.cjs') },
    { name: 'dompurify', path: path.join(NODE_MODULES_DIR, 'dompurify/dist/purify.min.js') },
    { name: 'marked', path: path.join(NODE_MODULES_DIR, 'marked/lib/marked.umd.js') },
    { name: 'katex',  path: path.join(NODE_MODULES_DIR, 'katex/dist/katex.min.js') },
];

// KaTeX CSS（注入为 <style> 标签，字体 URL 改为 CDN 绝对路径）
const KATEX_CSS_PATH = path.join(NODE_MODULES_DIR, 'katex/dist/katex.min.css');
const KATEX_VERSION = JSON.parse(fs.readFileSync(path.join(NODE_MODULES_DIR, 'katex/package.json'), 'utf8')).version;
const KATEX_FONTS_CDN = `https://cdn.jsdelivr.net/npm/katex@${KATEX_VERSION}/dist/fonts/`;

// 核心模块加载顺序（顺序很重要：被依赖的模块先加载）
const CORE_MODULES = [
    'config.js',
    'state.js',
    'runtime.js',
    'marking-paper.js',
    'multi-paper-review.js',
    'preset.js',
    'score.js',           // ScoreCalculator (需在 prompt.js 之前)
    'ui-toast.js',
    'ui-modal.js',
    'ui-stream.js',
    'ui-button.js',
    'ui-multi-paper-review.js',
    'marker-account.js',
    'telemetry.js',
    'ai-engine.js',      // ProviderManager + callAI (需在 ui-settings 之前)
    'prompt.js',          // buildPrompt + parse 函数 (需在 ui-settings 之前)
    'ui-markdown.js',     // Markdown 渲染器 + 全屏编辑器 (需在 ui-settings 之前)
    'ui-settings.js',
    'ui-submit-dialog.js',
    'image.js',
    'blank-detector.js',  // 空白答题卡检测（需在 main.js 和 ui-settings.js 之前）
    'correction.js',
    'zip.js',              // 极简 ZIP 打包（导出材料包用，需在 history.js 之前）
    'homework-workbook.js',
    'homework-analysis.js',
    'history.js',
    'diagnostic-export.js',
    'ui-tools.js',  // 工具页面UI（/tools）
    'updater.js',
    'cloud-notices.js',
    'main.js',
];

// 构建配置
const BUILD_CONFIGS = [
    {
        name: 'all',
        outputFile: 'ai_marker.user.js',
        legacyOutputFiles: ['zhixue_ai_marking.user.js'],
        adapterModules: [
            'adapters/zhixue/selectors.js',
            'adapters/zhixue/homework.js',
            'adapters/zhixue/multi-paper.js',
            'adapters/zhixue/adapter.js',
            'adapters/qitian/selectors.js',
            'adapters/qitian/adapter.js',
            'adapters/qitian-new/selectors.js',
            'adapters/qitian-new/adapter.js',
            'adapters/haofenshu/selectors.js',
            'adapters/haofenshu/adapter.js',
            'adapters/wuyue/selectors.js',
            'adapters/wuyue/adapter.js',
            'adapters/hanhan/selectors.js',
            'adapters/hanhan/adapter.js',
            'adapters/guangda/selectors.js',
            'adapters/guangda/adapter.js',
            'adapters/guangda-2/selectors.js',
            'adapters/guangda-2/adapter.js',
            'adapters/yunyuejuan/selectors.js',
            'adapters/yunyuejuan/adapter.js',
            'adapters/huahanyun/selectors.js',
            'adapters/huahanyun/adapter.js',
            'adapters/dongni/selectors.js',
            'adapters/dongni/score-points.js',
            'adapters/dongni/read-paper.js',
            'adapters/dongni/multi-paper.js',
            'adapters/dongni/adapter.js',
            'adapters/xkw/selectors.js',
            'adapters/xkw/adapter.js',
            'adapters/xkw-cloud/adapter.js',
            'adapters/eiduo/adapter.js',
            'adapters/dcesa/adapter.js',
            'adapters/xinjiaoyu/selectors.js',
            'adapters/xinjiaoyu/adapter.js',
            'adapters/xinkao/selectors.js',
            'adapters/xinkao/adapter.js',
            'adapters/xinkao-2/selectors.js',
            'adapters/xinkao-2/adapter.js',
            'adapters/xinkao-campus/selectors.js',
            'adapters/xinkao-campus/adapter.js',
            'adapters/qiwang/adapter.js',
            'adapters/yunhen/adapter.js',
            'adapters/willclass/adapter.js',
            'adapters/xbzt/adapter.js',
            'adapters/yjzhixue/adapter.js',
            'adapters/dameijia/adapter.js',
            'adapters/runjian/selectors.js',
            'adapters/runjian/adapter.js',
            'adapters/xueba54/selectors.js',
            'adapters/xueba54/adapter.js',
            'adapters/jiukexing/selectors.js',
            'adapters/jiukexing/adapter.js',
            'adapters/huiyuejuan/selectors.js',
            'adapters/huiyuejuan/adapter.js',
            'adapters/lehua/selectors.js',
            'adapters/lehua/adapter.js',
            'adapters/huixuexing/selectors.js',
            'adapters/huixuexing/adapter.js',
            'adapters/yuejiaoxiangyun/selectors.js',
            'adapters/yuejiaoxiangyun/adapter.js',
            'adapters/haofenshuyize/selectors.js',
            'adapters/haofenshuyize/adapter.js',
            'adapters/keewing/selectors.js',
            'adapters/keewing/adapter.js',
            'adapters/qiguang/adapter.js',
            'adapters/zhenxue/adapter.js',
            'adapters/jzsmartedu/adapter.js',
            'adapters/z20esu/adapter.js',
            'adapters/wentongyun/adapter.js',
            'adapters/fuulea/selectors.js',
            'adapters/fuulea/adapter.js',
            'adapters/congyi/multi-paper.js',
            'adapters/congyi/adapter.js',
            'adapters/wuyuetong/selectors.js',
            'adapters/wuyuetong/adapter.js',
            'adapters/c30/selectors.js',
            'adapters/c30/adapter.js',
            'adapters/ameqp/selectors.js',
            'adapters/ameqp/adapter.js',
            'adapters/haoyuejuan/selectors.js',
            'adapters/haoyuejuan/adapter.js',
            'adapters/haiyun/selectors.js',
            'adapters/haiyun/adapter.js',
            'adapters/kaow/adapter.js',
            'adapters/txdat/adapter.js',
            'adapters/bolexue/adapter.js',
            'adapters/jiuwuyouping/selectors.js',
            'adapters/jiuwuyouping/adapter.js',
            'adapters/taowei/selectors.js',
            'adapters/taowei/adapter.js',
            'adapters/baishi/adapter.js',
            'adapters/sipd/selectors.js',
            'adapters/sipd/adapter.js',
            'adapters/nhcisc/selectors.js',
            'adapters/nhcisc/adapter.js',
            'adapters/kuyuu/selectors.js',
            'adapters/kuyuu/adapter.js',
            'adapters/ajia/selectors.js',
            'adapters/ajia/adapter.js',
            'adapters/kzedu/selectors.js',
            'adapters/kzedu/adapter.js',
            'adapters/yuejuan/selectors.js',
            'adapters/yuejuan/adapter.js',
            'adapters/jiukexing-homework/selectors.js',
            'adapters/jiukexing-homework/adapter.js',
            'adapters/schcur/adapter.js',
            'adapters/jingdouyun/selectors.js',
            'adapters/jingdouyun/adapter.js',
            'adapters/xfkj/selectors.js',
            'adapters/xfkj/adapter.js',
            'adapters/ruiya/selectors.js',
            'adapters/ruiya/adapter.js',
            'adapters/yuandingbang/selectors.js',
            'adapters/yuandingbang/adapter.js',
            'adapters/xiaoxianai/selectors.js',
            'adapters/xiaoxianai/adapter.js',
            'adapters/youfen/adapter.js',
            'adapters/xiaoleyouyue/adapter.js',
            'adapters/aitanjiu/adapter.js',
            'adapters/leascent/selectors.js',
            'adapters/leascent/adapter.js',
            'adapters/huixue/selectors.js',
            'adapters/huixue/adapter.js',
            'adapters/xiangshangxue/adapter.js',
            'adapters/qimingdaren/adapter.js',
            'adapters/jsedutech/adapter.js',
            'adapters/ai2k12/adapter.js',
            'adapters/chenji/adapter.js',
        ],
        header: {
            name: 'AI-Marker-Suite',
            namespace: 'https://aimarking.five-plus-one.com/',
            description: 'AI自动批改助手，支持智学网、数字校本平台、七天网络、好分数、五岳阅卷、阅小二、华翰云、光大阅卷、云阅卷、新教育、鑫考、鑫考(内网)、鑫考校园、鑫考云、启望阅卷、润建、54学霸、九科星、慧阅卷、乐华阅卷、慧学星、粤教翔云、云阅卷(好分数)、科耘、威科姆、C30、AMEQP、海云智评、九五优评、上进教育、南昊、酷鱼、A佳教育、云阅卷(开州)、正确阅卷、精斗云、小帆智能阅卷、睿芽、恒佳、悦卷通、云阅卷(华翰云)、懂你系统、学科网 e卷通、学科网云阅卷、启光优测、诊学网、焦作精准教学、东台智慧测评、浙江省 Z20 联盟、文通云、园丁邦云阅卷、小闲 AI 网上阅卷、丽升阅卷、天喻慧学（含惠州）、优分优学、小乐优阅、爱探究、享尚学、韬普教育云阅卷、百师联盟、爱多分、百分智考试服务、辽宁名校联盟阅卷服务平台、金太阳考试服务云平台、教学质量监测管理系统、云痕大数据、会课阅卷、小步智堂、云教智学、Fuulea 阅卷、从一教育、启鸣达人、浩恒教育云阅卷、晨计阅卷（希沃智慧考阅）等平台。识别手写答案、按标准评分，支持双评仲裁、分小题评分与评阅历史导出。',
            author: '5plus1',
            match: [
                '*://tools.aimarking.five-plus-one.com/',
                '*://ui.eiduo.com/exam-webapp/*',
                '*://dcesa.cn/*',
                '*://www.zhixue.com/*',
                '*://zhixue.com/*',
                '*://*.zhixue.com/*',
                '*://*.7net.cc/*',
                '*://yj5.7net.cc/*',
                '*://*.qt7.net/*',
                '*://*.qt7.cn/*',
                '*://*.haofenshu.com/*',
                '*://*.wylkyj.com/*',
                '*://www.haoyuejuan.com/*',
                '*://haoyuejuan.com/*',
                '*://*.yunyuejuan.net/*',
                '*://pj.yixx.cn/*',
                '*://gdyj.yixx.cn/*',
                '*://aisusheng.runjian.com/*',
                '*://*/Marking/*',
                '*://yunyuejuan.zhengrui-edu.com/MarkingOss/NormalReadOssPaper*',
                '*://exam.xinkaoyun.com/MarkingOss/NormalReadOssPaper*',
                '*://ercdmark.eduyunhen.com/*',
                '*://t.willclass.com/exams/judge/*',
                '*://cxbc.xbzt.cn/*',
                '*://www.yjzhixue.com/marking/*',
                '*://116.204.47.45/edei/awardPointAction!yuejuanjsp.action*',
                '*://www.xinjiaoyu.com/*',
                '*://aimarking.five-plus-one.com/*',
                '*://five-plus-one.github.io/*',
                '*://54xueba.cn/*',
                '*://marking.jkxjxw.com/*',
                '*://web.17yuejuan.cn/*',
                '*://main.lhsvr.cn/*',
                '*://www.hxxai.com/*',
                '*://rrtcp.gdedu.gov.cn/*',
                '*://haofenshuyize.com/*',
                '*://kaoshi.keewing.com/*',
                '*://*/OraOnlineCheck/OraCheck/Review*',
                '*://*.51zhenxue.com/startReviewPaper*',
                '*://jzjx.jzsmartedu.cn/dnpc/*',
                '*://z20esu.com/exam/teacher/index.jsp*',
                '*://*.z20esu.com/exam/teacher/index.jsp*',
                '*://z20esu.com/exam/monitor_group/index.jsp*',
                '*://*.z20esu.com/exam/monitor_group/index.jsp*',
                '*://smartedu.mydongtai.cn/dnpc/*',
                '*://www.wtjy.com/*',
                '*://wtjy.com/*',
                '*://ftbz.fuulea.com/mark*',
                '*://yue.cyeeedu.com/*',
                '*://yuejuan.yuandingbang.cn/web/*',
                '*://ls.xiaoxianai.cn/*',
                '*://liankao.1000cb.com/Home/Mark*',
                '*://120.55.199.134/*',
                '*://hb.leascent.com/home/index*',
                '*://yc05.591yj.cn/home/index*',
                '*://111.59.208.15/home/index*',
                '*://hx-webscan.tyhuixue.com/web-reviewer/*',
                '*://xinluolk.fjjxhl.com/lypaper/Base/lyReadPaper.aspx*',
                '*://lyyj.fjjxhl.com/lypaper/Base/lyReadPaper.aspx*',
                '*://xmyjbatch.fjjxhl.com/shiyue/xm/yuejuanApp/index.php/Home/Small/index*',
                '*://hx-webscan.hzjy.edu.cn/web-reviewer/*',
                '*://wyna.onlyets.com/*',
                '*://zy.iclass30.com/*',
                '*://*/AMEQP/Webroot/mar/*',
                '*://*/ameqp/Webroot/mar/*',
                '*://*/biluo/*',
                '*://zp.kaow.cn/*',
                '*://www.kaow.cn/read/read-normal/*',
                '*://www.txdat.net/read/read*',
                '*://117.35.200.198/OMS/Checking/NewMarking.aspx*',
                '*://*.timesphoenix.com/*',
                '*://timesphoenix.com/*',
                '*://*.taoweiedu.com/web/*',
                '*://ebs.bsedu.com/*',
                '*://*.sipd.cn/*',
                '*://sipd.cn/*',
                '*://nhcisc.com/*',
                '*://www.kuyuu.cn/*',
                '*://kuyuu.cn/*',
                '*://y.ajia.cn/*',
                '*://yyj.kzedu.cn/*',
                '*://www.yuejuan.com/*',
                '*://yuejuan.com/*',
                '*://jxp.jkxjxw.com/*',
                '*://xbzy.schcur.com/*',
                '*://znjxtec.zhixinhuixue.com/*',
                '*://zsytec.zhixinhuixue.com/*',
                '*://zsyteqxk.zhixinhuixue.com/*',
                '*://znjxteqxk.zhixinhuixue.com/*',
                '*://exam.wxy100.com/*',
                '*://*.xfkj.cc/*',
                '*://xfkj.cc/*',
                '*://ruiya.onlyets.com/*',
                '*://mxlm.onlyets.com/mark/v6/view/*',
                '*://hsjjlk.onlyets.com/mark/v6/view/*',
                '*://jtyjy.onlyets.com/mark/v6/view/*',
                '*://*.yuejuan51.com/*',
                '*://yuejuan51.com/*',
                '*://*.yuejuantong.com/*',
                '*://yuejuantong.com/*',
                '*://www.bfzks.com/*',
                '*://bfzks.com/*',
                '*://yj.lcedu.net.cn/*',
                '*://yuejuan.wzedu.cn/*',
                '*://*.lcedu.net.cn/*',
                '*://www.dongni100.com/*',
                '*://nicezhuanye.dongni100.com/*',
                '*://dongni100.com/*',
                '*://ejt.xkw.com/*',
                '*://yy.eduer.co/pages/exam/review/review.aspx*',
                '*://yy.eduer.co/pages/exam/review/review_batch.aspx*',
                '*://yy.2tt.net/pages/exam/review/review.aspx*',
                '*://yy.2tt.net/pages/exam/review/review_batch.aspx*',
                '*://hn.2tt.net/pages/exam/review/review.aspx*',
                '*://hn.2tt.net/pages/exam/review/review_batch.aspx*',
                '*://yuejuan.xkw.com/*',
                '*://*.yuejuan.xkw.com/*',
                '*://xycp.xkw.com/static-v2/exam/index.html*',
                '*://ks.qimingdaren.com/*',
                '*://www.jsedutech.com/*',
                '*://www.hheduc.com/*',
                '*://qm.ai2k12.com/*',
                '*://teacher.chenji100.com/*',
            ],
            include: [
                '/^https?:\/\/\\d+\\.\\d+\\.\\d+\\.\\d+:\\d+\\//',  // IP:端口 部署（光大阅卷等）
            ],
            icon: 'https://www.zhixue.com/favicon.ico',
            grant: ['GM_xmlhttpRequest', 'GM_setValue', 'GM_getValue', 'GM_listValues', 'GM_deleteValue', 'GM_addValueChangeListener', 'GM_removeValueChangeListener', 'GM_registerMenuCommand', 'GM_openInTab', 'unsafeWindow'],
            connect: [
                'api.ai.five-plus-one.com',
                'api-hk.ai.five-plus-one.com',
                'api-sx.ai.five-plus-one.com',
                'api-sh.ai.five-plus-one.com',
                'api.aimarking.five-plus-one.com',
                'tools.aimarking.five-plus-one.com',
                'zhixue-sc.oss-cn-hangzhou.aliyuncs.com',
                'eiduo-online.oss-cn-hangzhou.aliyuncs.com',
                'esabj.ks3-cn-beijing.ksyuncs.com',
                'qw-xinkao.oss-cn-hangzhou.aliyuncs.com',
                'osspic.xinkaoyun.com',
                'bucket1-1315484122.cos.ap-shanghai.myqcloud.com',
                'yjimage.oss-cn-hangzhou.aliyuncs.com',
                'static.7net.cc',
                'raw.githubusercontent.com',
                'yj-oss.yunxiao.com',
                'obs-yyj-sd.obs.cn-north-4.myhuaweicloud.com',
                'rescenter-1301246127.cos.ap-guangzhou.myqcloud.com',
                'yyj-xkw-1357989693.cos.ap-beijing.myqcloud.com',
                '10.6.0.214',
                'www.xinjiaoyu.com',
                'exam.xinjiaoyu.com',
                'resource.xinjiaoyu.com',
                'fxb-resource.obs.cn-north-4.myhuaweicloud.com',
                'cdnm.zhixinhuixue.net',
                'cdn1.zhixinhuixue.net',
                'guangxi-1308783540.cos.ap-guangzhou.myqcloud.com',
                'rjedu.runjian.com',
                'jty-scancard.obs.cn-north-4.myhuaweicloud.com',
                'oss.17yuejuan.cn',
                'zhengwuyun-1304451002.cos.ap-guangzhou.myqcloud.com',
                'pj-sdlc.cn-bj.ufileos.com',
                'kyasource.keewing.com',
                'static.wtjy.com',
                's-chengdu.100tifen.com',
                'csourcen.cyeeedu.com',
                'yuejuan-img.yuandingbang.cn',
                'img-oss.sdzdf.com',
                'bs-exam-bucket.oss-cn-beijing.aliyuncs.com',
                'i3rx-registry.oss-cn-shanghai.aliyuncs.com',
                'xzb-onlinemarking.oss-cn-beijing.aliyuncs.com',
                'yyaitantao.oss-cn-shenzhen.aliyuncs.com',
                'hnaitantao.oss-cn-qingdao.aliyuncs.com',
                'huixue-source-file.huijiaoyun.com',
                'xbzg-dxsy.oss-cn-beijing.aliyuncs.com',
                'kpy-card.yjzhixue.com',
                'xinluolk.fjjxhl.com',
                'lyyj.fjjxhl.com',
                'xmyjbatch.fjjxhl.com',
                'apptest.fjjxhl.com',
                'obsyj.lcedu.net.cn',
                'yuejuan.wzedu.cn',
                'cdn.dongni100.com',
                'oss-yuejuan-prod.oss-cn-hangzhou.aliyuncs.com',
                'static.zxxk.com',
                'zxxkstatic.zxxk.com',
                'ry-mark.oss-cn-beijing.aliyuncs.com',
                'imgal.kaow.cn',
                'tx-metacut.oss-cn-hangzhou.aliyuncs.com',
                'ynhhjy.oss-accelerate.aliyuncs.com',
                'm.ai2k12.com',
                'img-proc.chenji100.com',
                '*',
            ],
            runAt: 'document-start',
        },
    },
];

// ========== 从 src/core/config.js 提取版本号 ==========
function extractVersion() {
    const configPath = path.join(CORE_DIR, 'config.js');
    const content = fs.readFileSync(configPath, 'utf8');
    const match = content.match(/VERSION\s*:\s*['"]([^'"]+)['"]/);
    if (!match) {
        throw new Error('无法从 src/core/config.js 解析 VERSION 字段，请检查格式。');
    }
    return match[1];
}

/**
 * 根据渠道和构建号计算最终版本号。
 * - stable:  使用 config.js 中的原始版本（如 1.21.5.115）
 * - preview: 原始版本-preview.N（如 1.21.5.115-preview.3）
 * - dev:     原始版本-dev.N（如 1.21.5.115-dev.47），N 默认为 git commit count
 */
function computeVersion(baseVersion) {
    if (CHANNEL === 'prtest') return `0.0.${PR_NUMBER}-prtest.${BUILD_NUM}`;
    if (CHANNEL === 'stable') return baseVersion;

    let buildNum = BUILD_NUM;
    if (!buildNum) {
        if (CHANNEL === 'dev') {
            // 自动使用当前分支的 commit 数量
            try {
                buildNum = execSync('git rev-list --count HEAD', { encoding: 'utf8' }).trim();
            } catch {
                buildNum = '0';
            }
        } else {
            buildNum = '1';
        }
    }
    return `${baseVersion}-${CHANNEL}.${buildNum}`;
}

// ========== 渠道 URL 配置 ==========
const CHANNEL_URLS = {
    prtest: {
        manifestUrl: `https://auto-update.aimarking.five-plus-one.com/ota/dev/prtest/${PR_NUMBER}.manifest.json`,
        scriptUrl: `https://auto-update.aimarking.five-plus-one.com/ota/dev/prtest/${PR_NUMBER}.user.js`,
    },
    stable: {
        manifestUrl: 'https://auto-update.aimarking.five-plus-one.com/ota/manifest.json',
        scriptUrl: 'https://auto-update.aimarking.five-plus-one.com/ota/ai_marker.user.js',
    },
    preview: {
        manifestUrl: 'https://auto-update.aimarking.five-plus-one.com/ota/preview/manifest.json',
        scriptUrl: 'https://auto-update.aimarking.five-plus-one.com/ota/preview/ai_marker.user.js',
    },
    dev: {
        manifestUrl: 'https://auto-update.aimarking.five-plus-one.com/ota/dev/manifest.json',
        scriptUrl: 'https://auto-update.aimarking.five-plus-one.com/ota/dev/ai_marker.user.js',
    },
};

// ========== 从 src/core/config.js 提取 CHANGELOG ==========
function extractChangelog() {
    const configPath = path.join(CORE_DIR, 'config.js');
    const content = fs.readFileSync(configPath, 'utf8');
    const match = content.match(/CHANGELOG\s*:\s*(\{[\s\S]*?\})\s*[,}]/);
    if (!match) return {};
    try {
        // 用 Function 安全求值
        const fn = new Function('return ' + match[1]);
        return fn() || {};
    } catch (e) {
        console.warn('  ⚠️ 解析 CHANGELOG 失败:', e.message);
        return {};
    }
}

// ========== 从 src/core/config.js 提取 CHANGELOG_DATES ==========
function extractChangelogDates() {
    const configPath = path.join(CORE_DIR, 'config.js');
    const content = fs.readFileSync(configPath, 'utf8');
    const match = content.match(/CHANGELOG_DATES\s*:\s*(\{[\s\S]*?\})\s*[,}]/);
    if (!match) return {};
    try {
        const fn = new Function('return ' + match[1]);
        return fn() || {};
    } catch (e) {
        console.warn('  ⚠️ 解析 CHANGELOG_DATES 失败:', e.message);
        return {};
    }
}

// ========== 生成 manifest.json ==========
function generateManifest(version) {
    const changelog = extractChangelog();
    const changelogDates = extractChangelogDates();
    const channelUrl = CHANNEL_URLS[CHANNEL] || CHANNEL_URLS.stable;
    const manifest = {
        version: version,
        channel: CHANNEL,
        releaseDate: new Date().toISOString().slice(0, 10),
        downloadUrl: channelUrl.scriptUrl,
        changelog: changelog,
        changelogDates: changelogDates,
    };
    const manifestPath = path.join(DIST_DIR, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    const sizeKB = (fs.statSync(manifestPath).size / 1024).toFixed(1);
    console.log(`  ✅ 生成: dist/manifest.json (${sizeKB} KB) [渠道: ${CHANNEL}]`);
}

// ========== 构建逻辑 ==========

function readModule(filePath, moduleName) {
    if (!fs.existsSync(filePath)) {
        throw new Error(`模块文件不存在: ${filePath}`);
    }
    const content = fs.readFileSync(filePath, 'utf8');
    const divider = `\n// ========== [Module: ${moduleName}] ==========\n`;
    return divider + (moduleName === 'core/diagnostic-log.js'
        ? content : instrumentDiagnosticLogs(content, moduleName)) + '\n';
}

/**
 * 读取外部库源码并生成内联代码。
 * - marked.js / katex.js 直接内联（它们会注册为全局变量）
 * - katex.css 转为运行时注入的 <style> 标签（字体 URL 替换为 CDN 绝对路径）
 */
function buildVendorCode() {
    let code = '\n// ========== [Vendor Libraries] ==========\n';

    // 内联 JS 库
    for (const lib of VENDOR_LIBS) {
        if (!fs.existsSync(lib.path)) {
            throw new Error(`外部库文件不存在: ${lib.path}`);
        }
        const libCode = fs.readFileSync(lib.path, 'utf8');
        code += `\n// --- vendor: ${lib.name} ---\n${libCode}\n`;
        const sizeKB = (Buffer.byteLength(libCode, 'utf8') / 1024).toFixed(1);
        console.log(`  📚 vendor/${lib.name}.js (${sizeKB} KB)`);
    }

    // KaTeX CSS → 注入为 <style> 标签
    if (fs.existsSync(KATEX_CSS_PATH)) {
        let css = fs.readFileSync(KATEX_CSS_PATH, 'utf8');
        // 将相对路径 fonts/ 替换为 CDN 绝对路径
        css = css.replace(/url\(fonts\//g, `url(${KATEX_FONTS_CDN}`);
        // 转义反引号和 $ 符号，防止破坏模板字符串
        css = css.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$/g, '\\$');
        code += `
// --- vendor: katex CSS injection ---
(function() {
    var __katexCSS = \`${css}\`;
    var style = document.createElement('style');
    style.setAttribute('data-vendor', 'katex');
    style.textContent = __katexCSS;
    (document.head || document.documentElement).appendChild(style);
})();
`;
        const cssSizeKB = (Buffer.byteLength(css, 'utf8') / 1024).toFixed(1);
        console.log(`  📚 vendor/katex.css (${cssSizeKB} KB, 字体从 CDN 加载)`);
    }

    return code;
}

function generateHeader(config, version) {
    const h = config.header;
    const channelUrl = CHANNEL_URLS[CHANNEL] || CHANNEL_URLS.stable;
    const lines = ['// ==UserScript=='];
    // prtest 与主脚本同 name+namespace：Tampermonkey 以 name+namespace 组合识别脚本身份，
    // 统一后 PR 临时测试版安装时替换正式版，避免两个脚本双开（#144）
    lines.push(`// @name         ${h.name}`);
    lines.push(`// @namespace    ${h.namespace || 'https://aimarking.five-plus-one.com/'}`);
    lines.push(`// @version      ${version}`);
    lines.push(`// @description  ${h.description}`);
    lines.push(`// @author       ${h.author || '5plus1'}`);
    lines.push(`// @downloadURL  ${channelUrl.scriptUrl}`);
    lines.push(`// @updateURL    ${CHANNEL === 'prtest' ? channelUrl.scriptUrl : channelUrl.manifestUrl.replace('manifest.json', 'ai_marker.user.js')}`);
    for (const m of h.match) lines.push(`// @match        ${m}`);
    if (h.include) {
        for (const i of h.include) lines.push(`// @include      ${i}`);
    }
    if (h.icon) lines.push(`// @icon         ${h.icon}`);
    for (const g of h.grant) lines.push(`// @grant        ${g}`);
    for (const c of h.connect) lines.push(`// @connect      ${c}`);
    if (h.runAt) lines.push(`// @run-at       ${h.runAt}`);
    lines.push('// ==/UserScript==');
    return lines.join('\n') + '\n';
}

async function build() {
    const BASE_VERSION = extractVersion();
    const VERSION = computeVersion(BASE_VERSION);

    console.log(`\n🔨 开始构建 AI-Marker-Suite v${VERSION} [渠道: ${CHANNEL}]...\n`);

    // 确保 dist 目录存在
    if (!fs.existsSync(DIST_DIR)) {
        fs.mkdirSync(DIST_DIR, { recursive: true });
        console.log(`📁 创建目录: dist/`);
    }

    for (const buildConfig of BUILD_CONFIGS) {
        console.log(`\n📦 构建平台: ${buildConfig.name}`);

        // 构建外部库代码（marked.js + KaTeX）
        let modulesContent = buildVendorCode() + `\nconst DIAGNOSTIC_SCRIPT_VERSION = ${JSON.stringify(VERSION)};\n`
            + readModule(path.join(CORE_DIR, 'diagnostic-log.js'), 'core/diagnostic-log.js');

        // 读取适配器模块（需在核心模块之前加载，以便 window.__AI_MARKER_ADAPTER__ 可用）
        if (buildConfig.adapterModules) {
            for (const mod of buildConfig.adapterModules) {
                const filePath = path.join(SRC_DIR, mod);
                if (fs.existsSync(filePath)) {
                    modulesContent += readModule(filePath, mod);
                    console.log(`  ✅ ${mod}`);
                } else {
                    console.log(`  ⏭️  ${mod} (跳过，文件不存在)`);
                }
            }
        }

        // 读取核心模块
        for (const mod of CORE_MODULES) {
            const filePath = path.join(CORE_DIR, mod);
            try {
                let content = readModule(filePath, `core/${mod}`);
                // 构建时注入渠道和完整版本号到 config.js 的 SCRIPT_CONFIG 对象中
                if (mod === 'config.js') {
                    // 将 VERSION 替换为带后缀的完整版本号（如 1.21.6.100-dev.231）
                    if (VERSION !== BASE_VERSION) {
                        content = content.replace(
                            /VERSION\s*:\s*['"][^'"]+['"]/,
                            `VERSION: '${VERSION}'`
                        );
                    }
                    content = content.replace(
                        /}\s*;\s*$/,
                        `    CHANNEL: '${CHANNEL}',\n};`
                    );
                }
                modulesContent += content;
                console.log(`  ✅ core/${mod}`);
            } catch (e) {
                console.error(`  ❌ ${e.message}`);
                process.exit(1);
            }
        }

        // 用 IIFE 包裹所有模块代码
        const bootstrap = readModule(path.join(SRC_DIR, 'adapters/leascent/bootstrap.js'), 'adapters/leascent/bootstrap.js');
        const iife = `
(function() {
    'use strict';

${bootstrap}
    const leascentSchoolStartup = captureLeascentSchoolQuestions();
    function start() {
    // Some grading pages replace the standard Map runtime with a legacy implementation.
    const Map = (() => {
        const available = globalThis.Map;
        if (typeof available?.prototype?.set === 'function' && typeof available.prototype.has === 'function') return available;
        const frame = document.createElement('iframe');
        frame.hidden = true;
        document.documentElement.appendChild(frame);
        try { return frame.contentWindow.Map; }
        finally { frame.remove(); }
    })();
${modulesContent}
    }
    // 小闲从登录页、首页进入阅卷时复用同一文档（含嵌入 ejt.xkw.com/yuejuan/wsyj 的 iframe）。进入阅卷模块后再启动助手。
    if (window.location.hostname === 'ls.xiaoxianai.cn') {
        const inWebPaper = () => /^\\/webPaper(?:\\/|$)/.test(window.location.pathname);
        if (!inWebPaper()) {
            const timer = setInterval(() => {
                if (!inWebPaper()) return;
                clearInterval(timer);
                start();
            }, 500);
            return;
        }
    }
    if (document.readyState === 'loading' && (!document.body || !document.currentScript)) {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
`;

        // 压缩 IIFE 部分（保留 UserScript header 可读）
        console.log(`  ⏳ 压缩中...`);
        const minified = await minify(iife, {
            compress: { passes: 2, drop_console: false },
            mangle: { toplevel: false },
            format: { comments: false }
        });

        if (minified.error) {
            console.error(`  ❌ 压缩失败: ${minified.error}`);
            process.exit(1);
        }

        // 最终输出 = 头部 + 压缩后的 IIFE
        const header = generateHeader(buildConfig, VERSION);
        const output = header + minified.code;

        // 写入主输出文件
        const outputFile = path.join(DIST_DIR, buildConfig.outputFile);
        fs.writeFileSync(outputFile, output, 'utf8');
        const rawKB = (Buffer.byteLength(iife, 'utf8') / 1024).toFixed(1);
        const minKB = (Buffer.byteLength(minified.code, 'utf8') / 1024).toFixed(1);
        const totalKB = (fs.statSync(outputFile).size / 1024).toFixed(1);
        console.log(`  ✅ 输出: dist/${buildConfig.outputFile} (${totalKB} KB, 压缩前 ${rawKB} KB → 压缩后 ${minKB} KB)`);

        // 写入兼容文件副本（旧文件名保持可用）
        const legacyFiles = buildConfig.legacyOutputFiles || [];
        for (const legacyName of legacyFiles) {
            if (legacyName !== buildConfig.outputFile) {
                const legacyFile = path.join(DIST_DIR, legacyName);
                fs.writeFileSync(legacyFile, output, 'utf8');
                console.log(`  ✅ 兼容: dist/${legacyName}`);
            }
        }
    }

    // 生成 manifest.json（轻量级更新检查文件）
    generateManifest(VERSION);

    console.log(`\n✅ 全部构建完成！\n`);
}

build();
