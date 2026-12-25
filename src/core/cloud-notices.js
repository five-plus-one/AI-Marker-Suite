// ========== 云控通知与旧版本限制 ==========

const CLOUD_NOTICES_CACHE = 'ai-marker-cloud-notices-v1';
const CLOUD_NOTICES_DISMISSED_KEY = 'ai-marker-cloud-notices-dismissed-v1';
const CLOUD_NOTICE_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const CLOUD_NOTICE_VER_RE = /^[0-9]+(\.[0-9]+){1,3}$/;

let cloudNoticesState = { schemaVersion: 1, revision: 0, versionPolicy: null, notices: [] };
let cloudNoticesRequest = null;
let cloudNoticesCheckedAt = null;
const cloudNoticesSessionDismissed = new Set();
let cloudNoticeModalShownThisLoad = false;

function validNoticeHttpsUrl(raw, optional = false) {
    if (!raw) return optional;
    try {
        const u = new URL(raw);
        return u.protocol === 'https:' && Boolean(u.host) && raw.length <= 512;
    } catch (_) {
        return false;
    }
}

function validNoticeVersionString(value, optional = false) {
    if (!value) return optional;
    return typeof value === 'string' && CLOUD_NOTICE_VER_RE.test(value);
}

function compareBaseVersions(a, b) {
    const cleanA = String(a || '').split('-')[0];
    const cleanB = String(b || '').split('-')[0];
    if (typeof compareVersions === 'function') return compareVersions(cleanA, cleanB);
    const pa = cleanA.split('.').map(Number);
    const pb = cleanB.split('.').map(Number);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        const na = pa[i] || 0, nb = pb[i] || 0;
        if (na > nb) return 1;
        if (na < nb) return -1;
    }
    return 0;
}

function applyCloudNoticesConfig(raw) {
    if (!raw || typeof raw !== 'object') return false;
    const { schemaVersion, revision, versionPolicy, notices } = raw;
    if (schemaVersion !== 1 || !Number.isSafeInteger(revision) || revision < 1 ||
        revision <= cloudNoticesState.revision || !Array.isArray(notices) || notices.length > 50) return false;

    let validatedPolicy = null;
    if (versionPolicy && typeof versionPolicy === 'object') {
        const {
            recommendMinVersion = '', blockMinVersion = '', blockedVersions = [],
            warningTitle = '', warningMarkdown = '', blockTitle = '', blockMarkdown = '', updateUrl = ''
        } = versionPolicy;
        if (!validNoticeVersionString(recommendMinVersion, true) ||
            !validNoticeVersionString(blockMinVersion, true) ||
            !Array.isArray(blockedVersions) || blockedVersions.length > 50 ||
            blockedVersions.some(v => !validNoticeVersionString(v, false)) ||
            !validNoticeHttpsUrl(updateUrl, true)) return false;
        validatedPolicy = {
            recommendMinVersion, blockMinVersion, blockedVersions: [...blockedVersions],
            warningTitle: String(warningTitle || ''), warningMarkdown: String(warningMarkdown || ''),
            blockTitle: String(blockTitle || ''), blockMarkdown: String(blockMarkdown || ''),
            updateUrl
        };
    }

    const seen = new Set();
    const validatedNotices = [];
    for (const item of notices) {
        if (!item || typeof item !== 'object') return false;
        const {
            id, enabled, type, tone = 'info', priority = 0, title, markdown,
            dismissible = true, dismissMode = 'version', cooldownHours = 24,
            cta, audience, startsAt = '', expiresAt = ''
        } = item;
        if (typeof id !== 'string' || !CLOUD_NOTICE_KEY_RE.test(id) || seen.has(id) ||
            typeof enabled !== 'boolean' || !['modal', 'banner'].includes(type) ||
            !['info', 'promo', 'warning', 'danger'].includes(tone) ||
            !['forever', 'version', 'cooldown', 'session'].includes(dismissMode) ||
            typeof title !== 'string' || !title.trim() ||
            typeof markdown !== 'string' || !markdown.trim()) return false;
        if (cta !== undefined && cta !== null) {
            if (!cta || typeof cta.label !== 'string' || !cta.label.trim() || !validNoticeHttpsUrl(cta.url, false)) return false;
        }
        seen.add(id);
        validatedNotices.push({
            id, enabled, type, tone, priority: Number(priority) || 0,
            title: title.trim(), markdown,
            dismissible: dismissible !== false, dismissMode,
            cooldownHours: Math.max(0, Number(cooldownHours) || 0),
            cta: cta ? { label: cta.label.trim(), url: cta.url } : null,
            audience: audience && typeof audience === 'object' ? {
                channels: Array.isArray(audience.channels) ? [...audience.channels] : [],
                minVersion: String(audience.minVersion || ''),
                maxVersion: String(audience.maxVersion || ''),
                platforms: Array.isArray(audience.platforms) ? [...audience.platforms] : [],
                providers: Array.isArray(audience.providers) ? [...audience.providers] : [],
                accountIds: Array.isArray(audience.accountIds) ? audience.accountIds.map(Number).filter(n => n > 0) : []
            } : null,
            startsAt: String(startsAt || ''),
            expiresAt: String(expiresAt || '')
        });
    }

    cloudNoticesState = { schemaVersion: 1, revision, versionPolicy: validatedPolicy, notices: validatedNotices };
    return true;
}

function readCloudNoticesCache() {
    try { applyCloudNoticesConfig(GM_getValue(CLOUD_NOTICES_CACHE)); } catch (_) {}
    return cloudNoticesState;
}

function refreshCloudNotices() {
    const url = SCRIPT_CONFIG.API_NOTICES_URL;
    if (cloudNoticesRequest) return cloudNoticesRequest;
    if (!url || (cloudNoticesCheckedAt !== null && Date.now() - cloudNoticesCheckedAt < 300000)) return null;
    cloudNoticesCheckedAt = Date.now();
    readCloudNoticesCache();
    cloudNoticesRequest = retryConfiguration(async () => {
        const value = await requestPublicConfiguration(url, 65536, 15000);
        readCloudNoticesCache();
        if (applyCloudNoticesConfig(value)) {
            try { GM_setValue(CLOUD_NOTICES_CACHE, cloudNoticesState); } catch (_) {}
            syncCloudNoticesUI();
            return true;
        }
        if (cloudNoticesState.revision > 0 && value?.revision === cloudNoticesState.revision) return true;
    }).finally(() => { cloudNoticesRequest = null; });
    return cloudNoticesRequest;
}

function getNoticeRuntimeContext(now = Date.now()) {
    const version = (typeof getCurrentScriptVersion === 'function' ? getCurrentScriptVersion() : SCRIPT_CONFIG.VERSION) || SCRIPT_CONFIG.VERSION;
    const channel = typeof getActiveChannel === 'function' ? getActiveChannel() : (version.includes('-dev') ? 'dev' : version.includes('-preview') ? 'preview' : 'stable');
    const platform = (typeof window !== 'undefined' && window.__AI_MARKER_ADAPTER__?.id) || '';
    let providerType = 'official';
    try {
        const wf = typeof WorkflowManager !== 'undefined' ? WorkflowManager.getActiveWorkflow?.() : null;
        const prov = wf?.model?.provider ? ProviderManager.getProvider?.(wf.model.provider) : null;
        providerType = (wf?.model?.provider === '5plus1官方' && isOfficialModelProvider?.(prov)) ? 'official' : 'custom';
    } catch (_) {}
    let accountId = 0;
    try {
        accountId = Number(typeof markerManagedAccount === 'function' ? markerManagedAccount()?.accountId : 0) || 0;
    } catch (_) {}
    return { version, baseVersion: String(version).split('-')[0], channel, platform, providerType, accountId, now };
}

function evaluateCloudVersionPolicy(policy = readCloudNoticesCache().versionPolicy, version = getNoticeRuntimeContext().version) {
    if (!policy) return { status: 'ok' };
    const base = String(version || '').split('-')[0];
    const isBlocked = (policy.blockedVersions || []).some(v => compareBaseVersions(base, v) === 0)
        || (policy.blockMinVersion && compareBaseVersions(base, policy.blockMinVersion) < 0);
    if (isBlocked) {
        return {
            status: 'blocked',
            title: policy.blockTitle || '当前脚本版本已停止支持，请更新后继续使用',
            markdown: policy.blockMarkdown || '您当前的脚本版本过旧，已无法继续启动批改。请更新至最新版本后重新开始。',
            updateUrl: policy.updateUrl || ''
        };
    }
    if (policy.recommendMinVersion && compareBaseVersions(base, policy.recommendMinVersion) < 0) {
        return {
            status: 'outdated',
            title: policy.warningTitle || '当前脚本版本较旧，建议更新',
            markdown: policy.warningMarkdown || '检测到您正在使用较旧版本，建议尽快更新以获得更稳定的阅卷体验。',
            updateUrl: policy.updateUrl || ''
        };
    }
    return { status: 'ok' };
}

function matchesNoticeAudience(notice, ctx = getNoticeRuntimeContext()) {
    if (!notice || !notice.enabled) return false;
    if (notice.startsAt) {
        const startMs = Date.parse(notice.startsAt);
        if (Number.isFinite(startMs) && ctx.now < startMs) return false;
    }
    if (notice.expiresAt) {
        const endMs = Date.parse(notice.expiresAt);
        if (Number.isFinite(endMs) && ctx.now > endMs) return false;
    }
    const aud = notice.audience;
    if (!aud) return true;
    if (aud.channels?.length && !aud.channels.includes(ctx.channel)) return false;
    if (aud.minVersion && compareBaseVersions(ctx.baseVersion, aud.minVersion) < 0) return false;
    if (aud.maxVersion && compareBaseVersions(ctx.baseVersion, aud.maxVersion) > 0) return false;
    if (aud.platforms?.length && (!ctx.platform || !aud.platforms.includes(ctx.platform))) return false;
    if (aud.providers?.length && !aud.providers.includes(ctx.providerType)) return false;
    if (aud.accountIds?.length && (!ctx.accountId || !aud.accountIds.includes(ctx.accountId))) return false;
    return true;
}

function readDismissedNoticesMap() {
    try {
        const val = GM_getValue(CLOUD_NOTICES_DISMISSED_KEY, {});
        return val && typeof val === 'object' ? val : {};
    } catch (_) {
        return {};
    }
}

function isNoticeDismissed(notice, ctx = getNoticeRuntimeContext()) {
    if (!notice || !notice.dismissible) return false;
    if (cloudNoticesSessionDismissed.has(notice.id)) return true;
    const record = readDismissedNoticesMap()[notice.id];
    if (!record) return false;
    if (notice.dismissMode === 'forever') return true;
    if (notice.dismissMode === 'version') return record.version === ctx.baseVersion;
    if (notice.dismissMode === 'cooldown') {
        const waitMs = (notice.cooldownHours || 24) * 3600 * 1000;
        return Number.isFinite(record.at) && (ctx.now - record.at) < waitMs;
    }
    return false;
}

function dismissCloudNotice(notice, ctx = getNoticeRuntimeContext()) {
    if (!notice) return;
    cloudNoticesSessionDismissed.add(notice.id);
    if (notice.dismissMode === 'session') return;
    const map = readDismissedNoticesMap();
    map[notice.id] = { at: ctx.now, version: ctx.baseVersion };
    try { GM_setValue(CLOUD_NOTICES_DISMISSED_KEY, map); } catch (_) {}
}

function getActiveCloudNotices(type, ctx = getNoticeRuntimeContext()) {
    const state = readCloudNoticesCache();
    return (state.notices || [])
        .filter(n => (!type || n.type === type) && matchesNoticeAudience(n, ctx) && !isNoticeDismissed(n, ctx))
        .sort((a, b) => (b.priority || 0) - (a.priority || 0));
}

function renderCloudNoticeMarkdown(md) {
    const raw = String(md || '');
    let html = '';
    try {
        if (typeof window !== 'undefined' && window.marked && typeof window.marked.parse === 'function') {
            html = window.marked.parse(raw);
        } else {
            html = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
        }
    } catch (_) {
        html = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
    }
    const clean = typeof sanitizeRenderedHtml === 'function' ? sanitizeRenderedHtml(html) : html;
    if (typeof document === 'undefined') return clean;
    const tmp = document.createElement('div');
    tmp.innerHTML = clean;
    tmp.querySelectorAll('a[href]').forEach(a => {
        const href = a.getAttribute('href') || '';
        if (!validNoticeHttpsUrl(href, false)) {
            a.removeAttribute('href');
        } else {
            a.setAttribute('target', '_blank');
            a.setAttribute('rel', 'noopener noreferrer');
        }
    });
    return tmp.innerHTML;
}

function triggerCloudVersionUpdate(updateUrl) {
    if (validNoticeHttpsUrl(updateUrl, false)) {
        window.open(updateUrl, '_blank', 'noopener,noreferrer');
        return;
    }
    if (typeof checkForUpdates === 'function') {
        void checkForUpdates(true);
        return;
    }
    const channel = typeof getActiveChannel === 'function' ? getActiveChannel() : 'stable';
    const fallbackUrl = SCRIPT_CONFIG.CHANNELS?.[channel]?.scriptUrl || SCRIPT_CONFIG.UPDATE_CHECK_URL;
    if (validNoticeHttpsUrl(fallbackUrl, false)) window.open(fallbackUrl, '_blank', 'noopener,noreferrer');
}

function ensureCloudNoticeStyles() {
    if (typeof document === 'undefined' || document.getElementById('ai-cloud-notice-styles')) return;
    const style = document.createElement('style');
    style.id = 'ai-cloud-notice-styles';
    style.textContent = `
        .cn-banner-stack { display: grid; gap: 8px; margin-bottom: 12px; }
        .cn-banner-stack:empty { display: none; margin: 0; }
        .cn-banner {
            border-radius: 11px; padding: 10px 12px; display: grid; gap: 6px;
            font-size: 12px; line-height: 1.5; border: 1px solid #dbeafe; background: #eff6ff; color: #1e3a8a;
        }
        .cn-banner.tone-promo { border-color: #ddd6fe; background: #f5f3ff; color: #4c1d95; }
        .cn-banner.tone-warning { border-color: #fde68a; background: #fffbeb; color: #92400e; }
        .cn-banner.tone-danger { border-color: #fecaca; background: #fef2f2; color: #991b1b; }
        .cn-banner-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .cn-banner-title { font-size: 12.5px; font-weight: 600; }
        .cn-banner-close {
            border: 0; background: transparent; color: currentColor; opacity: 0.6; cursor: pointer;
            font-size: 15px; line-height: 1; padding: 2px 4px; border-radius: 4px;
        }
        .cn-banner-close:hover { opacity: 1; background: rgba(0, 0, 0, 0.06); }
        .cn-md p { margin: 0 0 4px; }
        .cn-md p:last-child { margin-bottom: 0; }
        .cn-md ul, .cn-md ol { margin: 4px 0; padding-left: 18px; }
        .cn-md a { color: #2563eb; text-decoration: underline; }
        .cn-banner-actions { display: flex; gap: 8px; flex-wrap: wrap; padding-top: 2px; }
        .cn-cta-btn {
            border: 0; border-radius: 7px; padding: 4px 10px; font-size: 12px; font-weight: 500;
            cursor: pointer; background: #2563eb; color: #fff; text-decoration: none; display: inline-flex; align-items: center;
        }
        .cn-cta-btn:hover { background: #1d4ed8; }
        .cn-banner.tone-warning .cn-cta-btn { background: #d97706; }
        .cn-banner.tone-danger .cn-cta-btn { background: #dc2626; }
        .cn-banner.tone-promo .cn-cta-btn { background: #6d28d9; }
    `;
    document.head.appendChild(style);
}

function renderCloudNoticeBanners(panel = document.getElementById('ai-grading-settings')) {
    if (!panel) return;
    const host = panel.querySelector('#cloud-notice-banners');
    if (!host) return;
    ensureCloudNoticeStyles();
    const ctx = getNoticeRuntimeContext();
    const policy = evaluateCloudVersionPolicy(readCloudNoticesCache().versionPolicy, ctx.version);
    const banners = getActiveCloudNotices('banner', ctx);
    host.replaceChildren();

    if (policy.status === 'blocked' || policy.status === 'outdated') {
        const card = document.createElement('div');
        card.className = 'cn-banner ' + (policy.status === 'blocked' ? 'tone-danger' : 'tone-warning');
        card.setAttribute('role', 'status');
        const head = document.createElement('div');
        head.className = 'cn-banner-head';
        head.append(Object.assign(document.createElement('span'), { className: 'cn-banner-title', textContent: policy.title }));
        card.append(head);
        const body = document.createElement('div');
        body.className = 'cn-md';
        body.innerHTML = renderCloudNoticeMarkdown(policy.markdown);
        card.append(body);
        const actions = document.createElement('div');
        actions.className = 'cn-banner-actions';
        const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'cn-cta-btn', textContent: '立即更新' });
        btn.onclick = () => triggerCloudVersionUpdate(policy.updateUrl);
        actions.append(btn);
        card.append(actions);
        host.append(card);
    }

    for (const notice of banners) {
        const card = document.createElement('div');
        card.className = `cn-banner tone-${notice.tone || 'info'}`;
        const head = document.createElement('div');
        head.className = 'cn-banner-head';
        head.append(Object.assign(document.createElement('span'), { className: 'cn-banner-title', textContent: notice.title }));
        if (notice.dismissible) {
            const closeBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'cn-banner-close', textContent: '×', title: '关闭通知' });
            closeBtn.onclick = () => {
                dismissCloudNotice(notice, ctx);
                renderCloudNoticeBanners(panel);
            };
            head.append(closeBtn);
        }
        card.append(head);
        const body = document.createElement('div');
        body.className = 'cn-md';
        body.innerHTML = renderCloudNoticeMarkdown(notice.markdown);
        card.append(body);
        if (notice.cta) {
            const actions = document.createElement('div');
            actions.className = 'cn-banner-actions';
            const link = Object.assign(document.createElement('a'), {
                className: 'cn-cta-btn', textContent: notice.cta.label, href: notice.cta.url, target: '_blank', rel: 'noopener noreferrer'
            });
            actions.append(link);
            card.append(actions);
        }
        host.append(card);
    }
}

function showCloudNoticeModal(notice, { forceBlock = false, updateUrl = '' } = {}) {
    if (typeof document === 'undefined' || !notice) return;
    if (document.getElementById('ai-cloud-notice-modal')) return;
    ensureCloudNoticeStyles();
    if (typeof ensureModalStyles === 'function') ensureModalStyles();
    const ctx = getNoticeRuntimeContext();
    const overlay = document.createElement('div');
    overlay.id = 'ai-cloud-notice-modal';
    overlay.className = 'ai-modal-overlay';
    const card = document.createElement('div');
    card.className = 'ai-modal-card';
    card.style.maxWidth = '460px';

    const header = document.createElement('div');
    header.className = 'ai-modal-header';
    header.textContent = notice.title;

    const body = document.createElement('div');
    body.className = 'ai-modal-body cn-md';
    body.innerHTML = renderCloudNoticeMarkdown(notice.markdown);

    const footer = document.createElement('div');
    footer.className = 'ai-modal-footer';

    const close = () => overlay.remove();
    if (!forceBlock && notice.dismissible !== false) {
        const dismissBtn = Object.assign(document.createElement('button'), {
            type: 'button', className: 'ai-modal-btn secondary',
            textContent: notice.dismissMode === 'forever' ? '不再提示' : '知道了'
        });
        dismissBtn.onclick = () => {
            dismissCloudNotice(notice, ctx);
            close();
        };
        footer.append(dismissBtn);
    }
    if (forceBlock) {
        const updateBtn = Object.assign(document.createElement('button'), {
            type: 'button', className: 'ai-modal-btn primary', textContent: '立即更新'
        });
        updateBtn.onclick = () => triggerCloudVersionUpdate(updateUrl);
        const laterBtn = Object.assign(document.createElement('button'), {
            type: 'button', className: 'ai-modal-btn secondary', textContent: '关闭'
        });
        laterBtn.onclick = close;
        footer.append(laterBtn, updateBtn);
    } else if (notice.cta) {
        const ctaBtn = Object.assign(document.createElement('a'), {
            className: 'ai-modal-btn primary', textContent: notice.cta.label,
            href: notice.cta.url, target: '_blank', rel: 'noopener noreferrer',
            style: 'text-decoration:none;display:inline-flex;align-items:center;'
        });
        ctaBtn.onclick = () => {
            dismissCloudNotice(notice, ctx);
            close();
        };
        footer.append(ctaBtn);
    }

    card.append(header, body, footer);
    overlay.append(card);
    if (!forceBlock && notice.dismissible !== false) {
        overlay.onclick = event => { if (event.target === overlay) { dismissCloudNotice(notice, ctx); close(); } };
    }
    document.body.appendChild(overlay);
}

function maybeShowCloudNoticeModal() {
    if (cloudNoticeModalShownThisLoad) return;
    const ctx = getNoticeRuntimeContext();
    const policy = evaluateCloudVersionPolicy(readCloudNoticesCache().versionPolicy, ctx.version);
    if (policy.status === 'blocked') {
        cloudNoticeModalShownThisLoad = true;
        showCloudNoticeModal({ title: policy.title, markdown: policy.markdown }, { forceBlock: true, updateUrl: policy.updateUrl });
        return;
    }
    const modals = getActiveCloudNotices('modal', ctx);
    if (modals.length) {
        cloudNoticeModalShownThisLoad = true;
        showCloudNoticeModal(modals[0]);
    }
}

function ensureCloudVersionAllowed() {
    const ctx = getNoticeRuntimeContext();
    const policy = evaluateCloudVersionPolicy(readCloudNoticesCache().versionPolicy, ctx.version);
    if (policy.status === 'blocked') {
        showCloudNoticeModal({ title: policy.title, markdown: policy.markdown }, { forceBlock: true, updateUrl: policy.updateUrl });
        return false;
    }
    return true;
}

function syncCloudNoticesUI() {
    renderCloudNoticeBanners();
    maybeShowCloudNoticeModal();
}
