// 焦作精准教学：单份单评，原生评分板按钮或键盘输入。
const JzsmarteduAdapter = {
    ...DongniReadPaper,
    name: '焦作精准教学',
    id: 'jzsmartedu',
    urlPatterns: ['https://jzjx.jzsmartedu.cn/dnpc/*'],
    iconUrl: '',

    _application() {
        return window.location.hostname === 'jzjx.jzsmartedu.cn'
            && window.location.pathname === '/dnpc/';
    },
    _route() {
        return this._application() && /^#\/v2\/read-paper\/?(?:\?|$)/.test(window.location.hash);
    },
    shouldInitialize() {
        return this._route() && !!document.querySelector('#read-paper-score-board.page-read-paper-score-board')
            && !!document.querySelector('#tab-3') && !!document.querySelector('.body-center-main');
    },
    _query() {
        return new URLSearchParams(window.location.hash.split('?')[1] || '');
    },
    getTaskIdentifier() {
        const query = this._query();
        return `jzsmartedu_${new URL(window.location.href).origin}_${JSON.stringify([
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
        else if (existing !== JzsmarteduAdapter) console.warn('[焦作精准教学] 保留已注册的平台适配器');
        observer?.disconnect();
        window.removeEventListener('hashchange', attempt);
    };
    observer = new MutationObserver(attempt);
    observer.observe(document.documentElement || document.body, { childList: true, subtree: true });
    window.addEventListener('hashchange', attempt);
    attempt();
})();
