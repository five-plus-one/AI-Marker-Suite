// 区域智慧测评共用单份单评阅卷台，按部署区分任务和配置。
const isDongtai = window.location.hostname === 'smartedu.mydongtai.cn';
const JzsmarteduAdapter = {
    ...DongniReadPaper,
    name: isDongtai ? '东台智慧测评' : '焦作精准教学',
    id: isDongtai ? 'dongtai' : 'jzsmartedu',
    urlPatterns: isDongtai ? ['*://smartedu.mydongtai.cn/dnpc/*'] : ['*://jzjx.jzsmartedu.cn/dnpc/*'],
    iconUrl: '',

    _application() {
        const { hostname, protocol, pathname } = window.location;
        return pathname === '/dnpc/' && (isDongtai
            ? hostname === 'smartedu.mydongtai.cn' && protocol === 'https:'
            : hostname === 'jzjx.jzsmartedu.cn');
    },
    _route() {
        return this._application() && /^#\/v2\/read-paper\/?(?:\?|$)/.test(window.location.hash);
    },
    shouldInitialize() {
        if (!this._route()) return false;
        if (isDongtai) {
            const query = this._query();
            if (!query.get('examPaperId') || !query.get('readBlockId') || query.get('readPaperType') !== '1') return false;
        }
        return !!document.querySelector('#read-paper-score-board.page-read-paper-score-board')
            && !!document.querySelector('#tab-3') && !!document.querySelector('.body-center-main');
    },
    _query() {
        return new URLSearchParams(window.location.hash.split('?')[1] || '');
    },
    getTaskIdentifier() {
        const query = this._query();
        return `${this.id}_${new URL(window.location.href).origin}_${JSON.stringify([
            query.get('examPaperId'), query.get('readBlockId'), query.get('readPaperType')])}`;
    },
    fillScores(scores) {
        const filled = DongniReadPaper.fillScores.call(this, scores);
        if (!filled && this.lastFillError) this._notify(this.lastFillError);
        return filled;
    },
};

(function registerJzsmarteduAdapter() {
    if (!JzsmarteduAdapter._application()) return;
    let observer;
    const attempt = () => {
        if (!JzsmarteduAdapter.shouldInitialize()) return;
        const existing = window.__AI_MARKER_ADAPTER__;
        if (!existing) window.__AI_MARKER_ADAPTER__ = JzsmarteduAdapter;
        else if (existing !== JzsmarteduAdapter) console.warn('[' + JzsmarteduAdapter.name + '] 保留已注册的平台适配器');
        observer?.disconnect();
        window.removeEventListener('hashchange', attempt);
    };
    observer = new MutationObserver(attempt);
    observer.observe(document.documentElement || document.body, { childList: true, subtree: true });
    window.addEventListener('hashchange', attempt);
    attempt();
})();
