// CDP 的取消通知可能晚于 fulfillRequest 的失败响应。
async function isCancelledInterception(error, isCancelled, settle = ms => new Promise(resolve => setTimeout(resolve, ms))) {
    if (!/^Invalid InterceptionId\.?$/.test(error.message)) return false;
    if (isCancelled()) return true;
    await settle(150);
    return isCancelled();
}
function isFixtureBackgroundRequest(url, method) {
    if (url.href === 'https://api.aimarking.five-plus-one.com/v1/telemetry/heartbeat') return true;
    return method === 'GET' && url.origin === 'https://auto-update.aimarking.five-plus-one.com'
        && /^\/ota\/(?:(?:dev|preview)\/)?(?:manifest\.json|ai_marker\.user\.js)$/.test(url.pathname);
}
module.exports = { isCancelledInterception, isFixtureBackgroundRequest };
