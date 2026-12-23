const MARKER_TOOLS_ORIGIN = 'https://tools.aimarking.five-plus-one.com';
const MARKER_SERVICE_ORIGIN = 'https://api.aimarking.five-plus-one.com';
const MARKER_ACCOUNT_KEY = 'aimarker-connected-account-v1';
const MARKER_ACTIVE_CONNECTION = 'aimarker-active-connection-v1';
const MARKER_CONNECTION_PREFIX = 'aimarker-portal-flow-';
const MARKER_CONNECTION_LIFETIME = 10 * 60 * 1000;
const MARKER_SCRIPT_FLOW = '/v1/account/script-flows';
const markerFlowID = /^[a-f0-9]{32}$/;
const markerServiceKey = /^sk-[A-Za-z0-9_-]{16,256}$/;
const markerConnectionToken = /^mkc_[a-f0-9]{64}$/;
const markerInstallKey = 'aimarker-telemetry-install-v1';
const markerInstallPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
let markerConnection;

function markerRandomHex(bytes) {
    return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function markerUUID() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const id = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-');
}

function markerInstallID() {
    const saved = GM_getValue(markerInstallKey, '');
    if (markerInstallPattern.test(saved)) return saved;
    const id = markerUUID();
    GM_setValue(markerInstallKey, id);
    return id;
}

const MARKER_PRESET_OUT = 'ai-marker-preset-outgoing';
const MARKER_PRESET_IN = 'ai-marker-preset-incoming';

function portableMarkerPreset(name, source) {
    const sections = {
        question: 'text images format', answer: 'text images format', rubric: 'text images format',
        scoring: 'roundStep roundMethod maxScore units diligence', units: 'id index label maxScore roundStep',
        diligence: 'enabled maxBonus decayPower criteria', paperGuard: 'enabled', questionGuard: 'enabled',
        answerReview: 'enabled maxPending', answerChecks: 'blankPositive unreadable conflict',
        questionEvidence: 'enabled questions', questions: 'label maxScore roundStep',
        retryPolicy: 'maxRetries retryOnTimeout retryOnEmpty backoffBaseMs unattendedAnswerFailure unattendedRetries unattendedAnswerRetries autoResume resumeSeconds resumeLimit',
        blankDetection: 'enabled threshold', humanPacing: 'enabled normalDelay unattendedDelay rest recordDuration',
        normalDelay: 'min max', unattendedDelay: 'min max', rest: 'enabled everyCount restMin restMax',
        batchConfig: 'enabled targetCount'
    };
    function pick(keys, data) {
        const result = {};
        for (const key of keys.split(' ')) {
            const value = data?.[key];
            if (value == null) continue;
            if (key === 'images' && Array.isArray(value)) result[key] = value.filter(image => typeof image === 'string');
            else if (['questions', 'units'].includes(key) && Array.isArray(value)) result[key] = value.map(row => pick(sections[key], row));
            else if (sections[key] && typeof value === 'object') result[key] = pick(sections[key], value);
            else if (['string', 'boolean', 'number'].includes(typeof value)) result[key] = value;
        }
        return result;
    }
    const preset = pick('question answer rubric workflowId gradingMode scoring paperGuard questionGuard answerReview outputMode answerChecks answerStatusCheck referenceImageEvidenceCheck questionEvidence retryPolicy blankDetection humanPacing batchConfig', source);
    if (!name || !preset.answer || !preset.rubric) throw Error('方案内容不完整');
    return { type: 'ai-marker-preset', name, preset };
}

const markerPresetRevision = /^[a-f0-9]{32}$/;

function markerOwnedPresetLink(value) {
    return typeof value?.id === 'string' && markerPresetRevision.test(value.id)
        && typeof value.revision === 'string' && markerPresetRevision.test(value.revision)
        ? { id: value.id, revision: value.revision } : null;
}

function openMarkerPresetDraft(document, source) {
    const nonce = markerRandomHex(16);
    const key = MARKER_PRESET_OUT + ':' + nonce;
    GM_setValue(key, { document, source, expires: Date.now() + 600000 });
    try {
        const tab = GM_openInTab(MARKER_TOOLS_ORIGIN + '/#presets=local-' + nonce, { active: true, setParent: true });
        return { key, tab };
    } catch (error) {
        GM_deleteValue(key);
        throw error;
    }
}

function openMarkerPresets(send) {
    try {
        let hash = '#presets';
        if (send) {
            if (window.aiGradingState.hasUnsavedChanges) return showToast('请先保存当前方案再上传');
            const name = PresetManager.data.active;
            const nonce = markerRandomHex(16);
            const document = portableMarkerPreset(name, PresetManager.data.list[name]);
            GM_setValue(MARKER_PRESET_OUT, { document, nonce, expires: Date.now() + 600000 });
            hash += '=local-' + nonce;
        }
        GM_openInTab(MARKER_TOOLS_ORIGIN + '/' + hash, { active: true, setParent: true });
    } catch (_) { showToast('暂时无法打开云端方案，请稍后重试'); }
}

let presetConnectionState = '';

function installMarkerPresetTransfer() {
    const page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    if (page !== page.top || location.origin !== MARKER_TOOLS_ORIGIN || location.pathname !== '/') return;
    window.addEventListener('message', event => {
        const data = event.data;
        if ((event.source !== window && event.source !== page) || event.origin !== MARKER_TOOLS_ORIGIN || data?.type !== 'marker-preset-transfer'
            || typeof data.id !== 'string' || data.id.length > 64 || !location.hash.startsWith('#presets')) return;
        if (data.action === 'status') {
            window.postMessage({ type: 'marker-preset-connection', state: presetConnectionState }, MARKER_TOOLS_ORIGIN);
            return;
        }
        const reply = { type: 'marker-preset-result', id: data.id, ok: false };
        try {
            const localDraft = typeof data.nonce === 'string' && markerPresetRevision.test(data.nonce)
                && location.hash === '#presets=local-' + data.nonce;
            if (data.action === 'read' && localDraft) {
                const key = MARKER_PRESET_OUT + ':' + data.nonce;
                const draft = GM_getValue(key);
                if (draft && draft.expires <= Date.now()) GM_deleteValue(key);
                if (draft?.document && draft.expires > Date.now()) {
                    reply.document = draft.document;
                    reply.source = markerOwnedPresetLink(draft.source);
                    reply.confirmable = true;
                    reply.ok = true;
                    window.postMessage(reply, MARKER_TOOLS_ORIGIN);
                    return;
                }
                const saved = GM_getValue(MARKER_PRESET_OUT);
                if (saved && saved.expires <= Date.now()) GM_deleteValue(MARKER_PRESET_OUT);
                if (saved?.nonce === data.nonce && saved.expires > Date.now()) {
                    reply.document = saved.document;
                    reply.ok = true;
                    GM_deleteValue(MARKER_PRESET_OUT);
                }
            } else if (['saved', 'discard'].includes(data.action) && localDraft) {
                const key = MARKER_PRESET_OUT + ':' + data.nonce;
                const draft = GM_getValue(key);
                const result = markerOwnedPresetLink(data.source);
                if (draft?.document && draft.expires > Date.now()
                    && (data.action === 'discard' || (result && (!draft.source?.id || draft.source.id === result.id)))) {
                    GM_setValue(key, { expires: draft.expires, result: data.action === 'saved' ? result : null });
                    if (data.action === 'saved' && !markerPresetSession()) {
                        void authorizeMarkerPresets().then(auth => {
                            if (auth && !markerPresetSession()) GM_setValue(PRESET_SESSION, auth);
                        }).catch(() => {});
                    }
                    reply.ok = true;
                }
            } else if (data.action === 'receive' && data.document?.type === 'ai-marker-preset') {
                const document = portableMarkerPreset(data.document.name, data.document.preset);
                const ref = data.source;
                let source;
                if (/^[a-f0-9]{32}$/.test(ref?.revision)) {
                    if (/^[a-f0-9]{32}$/.test(ref.id)) source = { id: ref.id, revision: ref.revision };
                    else if (markerShareKey(ref.share)) source = { share: markerShareKey(ref.share), revision: ref.revision };
                }
                GM_setValue(MARKER_PRESET_IN, { document, source, expires: Date.now() + 600000 });
                reply.ok = true;
            }
        } catch (_) { reply.ok = false; }
        window.postMessage(reply, MARKER_TOOLS_ORIGIN);
    });
    if (location.hash.startsWith('#presets')) window.postMessage({ type: 'marker-preset-ready' }, MARKER_TOOLS_ORIGIN);
}

const PRESET_SESSION = 'aimarker-presets-session-v1';
const PRESET_CONNECT = 'aimarker-presets-pending-v1';
const PRESET_SOURCE = 'aimarker-presets-source-v1:';
const PRESET_ENDPOINT = '/v1/portal/presets';

function markerShareKey(value) {
    const input = String(value || '').trim();
    const prefix = MARKER_TOOLS_ORIGIN + '/#presets=';
    const key = input.startsWith(prefix) ? input.slice(prefix.length) : input;
    if (/^[a-f0-9]{64}\.[a-f0-9]{48}$/.test(key)) return key;
    const code = key.replace(/[\s-]/g, '').toUpperCase();
    return /^[A-Z2-7]{16}$/.test(code) ? code : '';
}

function markerPresetSession() {
    const auth = GM_getValue(PRESET_SESSION);
    return /^mps_[0-9a-f]{64}$/.test(auth?.grant) && auth.expires * 1000 > Date.now() ? auth : null;
}

async function authorizeMarkerPresets() {
    const response = await fetch(PRESET_ENDPOINT, { method: 'POST', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'authorize' }) });
    if (response.status === 401) return null;
    if (!response.ok) throw Error('connection_failed');
    const { grant, expires } = await response.json();
    if (!/^mps_[a-f0-9]{64}$/.test(grant) || !Number.isSafeInteger(expires)) throw Error('connection_failed');
    return { grant, expires };
}

// Only a recent request from the script can link the signed-in teacher portal.
async function finishPresetConnection() {
    if (window !== window.top || location.origin !== MARKER_TOOLS_ORIGIN || location.pathname !== '/'
        || location.hash !== '#presets') return;
    const request = GM_getValue(PRESET_CONNECT);
    if (!request || request.expires <= Date.now()) return;
    const announce = state => {
        presetConnectionState = state;
        window.postMessage({ type: 'marker-preset-connection', state }, MARKER_TOOLS_ORIGIN);
    };
    announce('pending');
    try {
        const auth = await authorizeMarkerPresets();
        if (!auth) return;
        if (GM_getValue(PRESET_CONNECT)?.nonce !== request.nonce || Date.now() >= request.expires) throw Error('connection_failed');
        GM_setValue(PRESET_SESSION, auth);
        GM_deleteValue(PRESET_CONNECT);
        announce('ready');
    } catch (_) {
        if (GM_getValue(PRESET_CONNECT)?.nonce === request.nonce) GM_deleteValue(PRESET_CONNECT);
        announce('failed');
    }
}

async function requestCloudPreset(command) {
    const auth = markerPresetSession();
    if (!auth) throw Object.assign(Error('sign_in_required'), { status: 401 });
    try {
        const result = await markerServiceRequest(PRESET_ENDPOINT, command, auth.grant, undefined, 'POST', 60000);
        if (markerPresetSession()?.grant !== auth.grant) throw Error('sign_in_required');
        return result;
    } catch (err) {
        if (err.status === 401) {
            if (markerPresetSession()?.grant === auth.grant) GM_deleteValue(PRESET_SESSION);
            throw Object.assign(Error('sign_in_required'), { status: 401 });
        }
        throw err;
    }
}

function markerSource(name, value) {
    const key = PRESET_SOURCE + name;
    if (value === null) GM_deleteValue(key);
    else if (value) GM_setValue(key, value);
    else return GM_getValue(key, null);
}

function cloudPresetPath(entry, items) {
    const names = [entry.name];
    const seen = new Set([entry.id]);
    while (entry.parent && !seen.has(entry.parent)) {
        seen.add(entry.parent);
        entry = items.find(item => item.id === entry.parent);
        if (!entry) break;
        names.unshift(entry.name);
    }
    return names.join(' / ');
}

async function publishMarkerPreset(document, link, share, command = requestCloudPreset) {
    const list = await command({ action: 'list' });
    let existing = link?.id ? list.items.find(item => item.id === link.id && !item.folder) : null;
    if (link?.id && !existing) throw Error('missing_source');
    if (existing && existing.revision !== link.revision) throw Error('changed');
    const name = existing?.name || document.name;
    const parent = existing?.parent || '';
    const updated = await command({ action: 'save', name, parent, id: existing?.id,
        revision: existing?.revision, preset: document.preset });
    const item = updated.items.find(row => row.name === name && row.parent === parent && !row.folder);
    if (!item) throw Error('changed');
    markerSource(document.name, { id: item.id, revision: item.revision });
    if (!share || (item.code && item.share)) return item;
    const shared = await command({ action: 'share', id: item.id, revision: item.revision });
    const result = shared.items.find(row => row.id === item.id);
    if (!result?.code || !result.share) throw Error('changed');
    markerSource(document.name, { id: result.id, revision: result.revision });
    return result;
}

function markerManagedAccount() {
    try {
        const account = GM_getValue(MARKER_ACCOUNT_KEY, null);
        return Number.isSafeInteger(account?.accountId) && account.accountId > 0 &&
            markerServiceKey.test(account.apiKey || '') ? account : null;
    } catch (_) { return null; }
}

function markerUploadCredential() {
    const account = markerManagedAccount();
    return typeof account?.uploadToken === 'string' && account.expiresAt * 1000 > Date.now() ? account : null;
}

function markerServiceRequest(path, body, token, signal, method = 'POST', timeoutMs) {
    const url = (path === '/v1/portal/connection' || path === '/v1/portal/presets' ? MARKER_TOOLS_ORIGIN : MARKER_SERVICE_ORIGIN) + path;
    return new Promise((resolve, reject) => {
        let request;
        const fail = error => {
            signal?.removeEventListener('abort', cancel);
            reject(error);
        };
        const cancel = () => {
            fail(Error('cancelled'));
            try { request?.abort?.(); } catch (_) { /* The caller is already released. */ }
        };
        if (signal?.aborted) return cancel();
        signal?.addEventListener('abort', cancel, { once: true });
        try {
            request = GM_xmlhttpRequest({
                method, url, anonymous: true, redirect: 'error', timeout: timeoutMs ?? (method === 'GET' ? 3000 : path === '/v1/diagnostics' ? 45000 : 15000),
                headers: { Accept: 'application/json', 'Content-Type': 'application/json',
                    ...(token ? { Authorization: 'Bearer ' + token } : {}) },
                ...(method === 'POST' ? { data: JSON.stringify(body) } : {}),
                onload(response) {
                    signal?.removeEventListener('abort', cancel);
                    try {
                        if (response.finalUrl && response.finalUrl !== url) throw Error('unexpected_response');
                        const data = response.status === 204 ? null : JSON.parse(response.responseText);
                        if (response.status < 200 || response.status >= 300) {
                            throw Object.assign(Error('service_error'), { status: response.status, code: data?.error });
                        }
                        resolve(data);
                    } catch (error) { fail(error); }
                },
                onerror: () => fail(Error('network')),
                ontimeout: () => fail(Error('network')),
                onabort: () => fail(Error(signal?.aborted ? 'cancelled' : 'network')),
            });
        } catch (error) { fail(error); }
    });
}

function markerWalletCredential(providerName) {
    if (providerName !== '5plus1官方') return null;
    const provider = ProviderManager.getProvider(providerName);
    if (!isOfficialModelProvider(provider)) return null;
    const managed = markerManagedAccount();
    if (managed) return { credential: markerAccountToken(managed), managed: true };
    const key = provider?.apiKey?.trim();
    return markerServiceKey.test(key || '') ? { credential: key, managed: false } : null;
}

function markerAccountToken(account = markerManagedAccount()) {
    if (markerConnectionToken.test(account?.connectionToken || '')) {
        return account.connectionToken;
    }
    return typeof account?.uploadToken === 'string' && account.expiresAt * 1000 > Date.now() ? account.uploadToken : '';
}

async function readMarkerAccountProfile(account, signal) {
    const token = markerAccountToken(account);
    if (!markerConnectionToken.test(token)) return null;
    const profile = await markerServiceRequest('/v1/portal/connection', null, token, signal, 'GET', 8000);
    if (profile?.accountId !== account.accountId || typeof profile.username !== 'string') throw Error('unexpected_response');
    return profile;
}

function markerWalletNeedsReconnect(credential, status) {
    return credential?.managed === true && (!credential.credential || status === 401 || status === 403);
}

async function readMarkerWallet(credential, signal) {
    const timeout = markerConnectionToken.test(credential) ? 8000 : undefined;
    const answer = await markerServiceRequest('/v1/account/wallet', null, credential, signal, 'GET', timeout);
    if (!Number.isFinite(answer?.balance) || !['CNY', 'USD', 'quota', 'custom'].includes(answer.unit)) throw Error('wallet_unavailable');
    if (answer.unit === 'CNY' || answer.unit === 'USD') {
        return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: answer.unit }).format(answer.balance);
    }
    const value = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: answer.unit === 'quota' ? 0 : 2 }).format(answer.balance);
    const symbol = answer.symbol;
    if (answer.unit === 'custom' && typeof symbol === 'string' && /^[^\d\w\s<>]{1,8}$/u.test(symbol)) return symbol + value;
    return value + (answer.unit === 'quota' ? ' 额度' : '');
}

function markerConnectionMessage(code) {
    return ({
        cancelled: '本次连接已取消。',
        expired: '授权已过期，请重新连接。',
        account_link_required: '这个邮箱已有服务账号。请先核对账号归属并完成关联，再回来连接。',
        account_unavailable: '此账号暂时无法使用 AI 服务。',
        key_limit: '此账号的 API 密钥数量已达上限。请在密钥管理中释放一个名额后重试。',
        account_service_unavailable: '账号连接服务暂不可用，请稍后重试。',
        login_failed: '五加一账号授权未完成，请重新连接。',
        tab_unavailable: '无法打开授权页，请检查脚本管理器后重试。',
        storage: '连接未能保存，请检查脚本管理器的存储权限后重试。',
        account_changed: '请授权当前已连接的五加一账号。',
        pending: '请在新标签页完成五加一账号授权。',
    })[code] || '账号连接未完成，请检查网络后重试。';
}

async function connectMarkerAccount({ expectedAccountId, onWaiting, signal } = {}) {
    if (signal?.aborted) throw Error('cancelled');
    if (markerConnection) throw Error('pending');
    const previous = expectedAccountId ? markerManagedAccount() : null;
    if (expectedAccountId && previous?.accountId !== expectedAccountId) throw Error('account_changed');
    const claim = markerRandomHex(32);
    const approval = markerRandomHex(32);
    const operation = { cancelled: false, controller: new AbortController() };
    markerConnection = operation;
    const cancel = () => cancelMarkerConnection(operation);
    signal?.addEventListener('abort', cancel, { once: true });
    let id, tab, saved = false;
    const checkCurrent = () => {
        if (operation.cancelled || GM_getValue(MARKER_ACTIVE_CONNECTION, '') !== claim) throw Error('cancelled');
    };
    try {
        if (typeof GM_openInTab !== 'function') throw Error('tab_unavailable');
        let installId;
        try {
            if (typeof GM_listValues === 'function') {
                for (const key of GM_listValues()) {
                    if (key.startsWith(MARKER_CONNECTION_PREFIX) && !(GM_getValue(key)?.expires > Date.now())) GM_deleteValue(key);
                }
            }
            GM_setValue(MARKER_ACTIVE_CONNECTION, claim);
            installId = markerInstallID();
        } catch (_) { throw Error('storage'); }
        checkCurrent();
        const start = await markerServiceRequest(MARKER_SCRIPT_FLOW, { claim, approval, expectedAccountId, installId }, null, operation.controller.signal);
        if (!markerFlowID.test(start?.id || '') || !Number.isInteger(start.expiresAt)) throw Error('unexpected_response');
        id = start.id;
        checkCurrent();
        const expires = Math.min(start.expiresAt * 1000, Date.now() + MARKER_CONNECTION_LIFETIME);
        if (expires <= Date.now()) throw Error('expired');
        try { GM_setValue(MARKER_CONNECTION_PREFIX + id, { approval, expires }); }
        catch (_) { throw Error('storage'); }
        tab = GM_openInTab(MARKER_TOOLS_ORIGIN + '/oauth/start?connect=' + id, { active: true, setParent: true });
        onWaiting?.();
        let delay = start.pollAfter;
        while (Date.now() < expires) {
            await new Promise(resolve => {
                let timer;
                operation.wake = () => { clearTimeout(timer); resolve(); };
                timer = setTimeout(operation.wake, Math.min(expires - Date.now(), Math.max(2, Math.min(15, Number(delay) || 2)) * 1000));
            });
            checkCurrent();
            if (Date.now() >= expires) break;
            const flow = GM_getValue(MARKER_CONNECTION_PREFIX + id, null);
            let account;
            try { account = await markerServiceRequest(MARKER_SCRIPT_FLOW + '/claim', { id, proof: claim }, null, operation.controller.signal); }
            catch (error) {
                checkCurrent();
                if (flow?.failure) throw Error(flow.failure);
                if (tab?.closed === true) throw Error('cancelled');
                if (error.status === 404) throw Error('expired');
                if (error.status && error.status < 500 && error.status !== 429) throw error;
                delay = 4;
                continue;
            }
            checkCurrent();
            if (account?.pollAfter) {
                if (flow?.failure) throw Error(flow.failure);
                if (tab?.closed === true) throw Error('cancelled');
                delay = account.pollAfter;
                continue;
            }
            if (!Number.isSafeInteger(account?.accountId) || account.accountId <= 0 || !markerServiceKey.test(account.apiKey || '') ||
                typeof account.uploadToken !== 'string' || !account.uploadToken || !Number.isInteger(account.expiresAt) ||
                account.expiresAt * 1000 <= Date.now() || (account.connectionToken !== undefined &&
                (!markerConnectionToken.test(account.connectionToken) || !Number.isInteger(account.connectionExpiresAt) ||
                    account.connectionExpiresAt * 1000 <= Date.now()))) throw Error('unexpected_response');
            if (previous) {
                const current = markerManagedAccount();
                if (account.accountId !== previous.accountId || current?.accountId !== previous.accountId ||
                    current.apiKey !== previous.apiKey || current.uploadToken !== previous.uploadToken ||
                    current.connectionToken !== previous.connectionToken) throw Error('account_changed');
            }
            try {
                GM_setValue(MARKER_ACCOUNT_KEY, {
                    accountId: account.accountId, apiKey: account.apiKey, uploadToken: account.uploadToken, expiresAt: account.expiresAt,
                    ...(account.connectionToken ? { connectionToken: account.connectionToken, connectionExpiresAt: account.connectionExpiresAt } : {}),
                });
                const current = markerManagedAccount();
                if (current?.uploadToken !== account.uploadToken || current.connectionToken !== account.connectionToken) throw Error('storage');
            } catch (_) { throw Error('storage'); }
            saved = true;
            if (previous?.connectionToken && previous.connectionToken !== account.connectionToken) {
                void revokeMarkerAccountToken(previous.connectionToken).catch(() => {});
            }
            return;
        }
        throw Error('expired');
    } finally {
        signal?.removeEventListener('abort', cancel);
        try {
            if (id) GM_deleteValue(MARKER_CONNECTION_PREFIX + id);
            if (GM_getValue(MARKER_ACTIVE_CONNECTION, '') === claim) GM_deleteValue(MARKER_ACTIVE_CONNECTION);
        } catch (_) { /* 授权会自行过期。 */ }
        if (id) void markerServiceRequest(MARKER_SCRIPT_FLOW + (saved ? '/complete' : '/cancel'), { id, proof: claim }).catch(() => {});
        if (saved || operation.cancelled) {
            try { tab?.close?.(); } catch (_) { /* 仍可手动切回阅卷页。 */ }
        }
        markerConnection = null;
    }
}

function cancelMarkerConnection(operation = markerConnection) {
    if (!operation) return;
    operation.cancelled = true;
    operation.controller.abort();
    operation.wake?.();
}

async function disconnectMarkerAccount() {
    cancelMarkerConnection();
    const previous = markerManagedAccount();
    try {
        GM_deleteValue(MARKER_ACTIVE_CONNECTION);
        await revokeMarkerAccountToken(previous?.connectionToken);
        const current = markerManagedAccount();
        if (current?.accountId !== previous?.accountId || current?.connectionToken !== previous?.connectionToken ||
            current?.uploadToken !== previous?.uploadToken || current?.apiKey !== previous?.apiKey) return false;
        GM_deleteValue(MARKER_ACCOUNT_KEY);
        return !GM_getValue(MARKER_ACCOUNT_KEY, null);
    } catch (_) { return false; }
}

async function revokeMarkerAccountToken(token) {
    if (markerConnectionToken.test(token || '')) await markerServiceRequest('/v1/account/disconnect', null, token, undefined, 'POST', 8000);
}

function markerAccountPortalUrl(path = '/wallet') {
    const url = new URL('https://platform.ai.five-plus-one.com/sign-in');
    url.searchParams.set('provider', '5plus1-account');
    url.searchParams.set('redirect', path);
    return url.href;
}

function markerAccountControls() {
    return `<div data-marker-account-controls>
        <div class="fp-embedded-setting-row">
            <div class="marker-setting-heading">
                <strong>五加一账号</strong>
                <span class="marker-account-linked" data-marker-linked hidden>已连接</span>
            </div>
            <div class="fp-embedded-action-choices">
                <a class="preset-btn marker-balance-link" data-marker-billing hidden href="${markerAccountPortalUrl()}" target="_blank" rel="noopener noreferrer">余额与充值</a>
                <button type="button" class="preset-btn marker-acct-action" data-marker-login>登录五加一账号</button>
                <button type="button" class="fp-embedded-text-link" style="display:none;" data-marker-disconnect>解除连接</button>
                <button type="button" class="fp-embedded-text-link" style="display:none;" data-marker-cancel>取消授权</button>
            </div>
        </div>
        <p class="marker-setting-note" data-marker-status role="status"></p>
    </div>`;
}

function bindMarkerAccountControls(container, onChange) {
    const controls = container.querySelector('[data-marker-account-controls]');
    const login = controls.querySelector('[data-marker-login]');
    const disconnect = controls.querySelector('[data-marker-disconnect]');
    const cancel = controls.querySelector('[data-marker-cancel]');
    const status = controls.querySelector('[data-marker-status]');
    const billing = controls.querySelector('[data-marker-billing]');
    const linked = controls.querySelector('[data-marker-linked]');
    let profileToken;
    function refresh(message) {
        if (typeof message === 'string' && !controls.isConnected) return;
        const account = markerManagedAccount();
        const connected = Boolean(account);
        login.style.display = connected ? 'none' : '';
        if (disconnect) disconnect.style.display = connected ? '' : 'none';
        status.textContent = message ?? (controls.dataset.markerAccountControls === 'onboarding' || connected
            ? '' : '登录后即可开通批改服务。');
        if (billing) {
            billing.hidden = !connected;
            linked.hidden = !connected;
            const token = markerAccountToken(account);
            if (profileToken !== token) {
                profileToken = token;
                linked.textContent = '已连接';
                if (markerConnectionToken.test(token)) void readMarkerAccountProfile(account).then(profile => {
                    if (profile && controls.isConnected && token === markerAccountToken()) {
                        linked.textContent = profile.displayName || profile.username || '已连接';
                    }
                }).catch(() => { if (profileToken === token) profileToken = undefined; });
            }
        }
        onChange?.();
    }
    login.onclick = async event => {
        if (!event.isTrusted) return;
        login.disabled = true;
        cancel.style.display = '';
        status.textContent = '正在打开五加一账号授权页…';
        try {
            await connectMarkerAccount({ onWaiting: () => { status.textContent = markerConnectionMessage('pending'); } });
            refresh();
        } catch (error) { refresh(markerConnectionMessage(error.code || error.message)); }
        finally { login.disabled = false; cancel.style.display = 'none'; }
    };
    cancel.onclick = () => cancelMarkerConnection();
    if (billing) billing.onclick = () => { billing.href = markerAccountPortalUrl(); };
    if (disconnect) {
        disconnect.onclick = async () => {
            disconnect.disabled = true;
            try {
                const disconnected = await disconnectMarkerAccount();
                refresh(disconnected ? '已解除本机连接，可随时重新登录。' : '暂未解除账号连接，请稍后重试。');
            } finally { disconnect.disabled = false; }
        };
    }
    refresh();
    return refresh;
}

async function finishMarkerAccount() {
    if (window !== window.top || location.origin !== MARKER_TOOLS_ORIGIN || location.pathname !== '/') return;
    const match = /^#script-connect=([a-f0-9]{32})(&login-error=1)?$/.exec(location.hash);
    if (!match) return;
    const [, id, loginError] = match;
    const root = document.documentElement;
    const key = MARKER_CONNECTION_PREFIX + id;
    const flow = GM_getValue(key, null);
    if (!flow || flow.expires <= Date.now()) {
        root.dataset.markerAccount = 'expired';
        return;
    }
    function fail(code) {
        root.dataset.markerAccount = code;
        if (GM_getValue(key, null)?.approval === flow.approval) GM_setValue(key, { ...flow, failure: code });
    }
    if (loginError) { fail('login_failed'); return; }
    root.dataset.markerAccount = 'connecting';
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            if (GM_getValue(key, null)?.approval !== flow.approval || flow.expires <= Date.now()) {
                root.dataset.markerAccount = 'expired';
                return;
            }
            const response = await fetch(MARKER_TOOLS_ORIGIN + '/v1/portal/connect', {
                method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
                headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000),
                body: JSON.stringify({ id, proof: flow.approval }),
            });
            const result = await response.json();
            if (response.ok && result.approved === true) {
                root.dataset.markerAccount = 'approved';
                return;
            }
            if (response.status !== 429 && response.status < 500) {
                fail(response.status === 401 ? 'login_failed' : result.error === 'connection_unavailable' ? 'expired' : result.error);
                return;
            }
        } catch (_) { /* 短暂中断可以在相同授权内重试。 */ }
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)));
    }
    fail('account_service_unavailable');
}
