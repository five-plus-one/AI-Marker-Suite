const GRADING_TELEMETRY_PATH = '/v1/telemetry/heartbeat';
const GRADING_TELEMETRY_STORAGE = 'aimarker-telemetry-install-v1';
const GRADING_TELEMETRY_PRESETS = 'aimarker-telemetry-presets-v1';
const GRADING_HEARTBEAT_INTERVAL = 20000;
const telemetryUUIDPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const telemetryCredentialPattern = /(?:^|\/)(?:sk-[a-z0-9_-]+|mkc_[a-f0-9]{64}|eyj[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9_]+|xox[a-z]-[a-z0-9-]+)/i;

function telemetryField(value, pattern) {
    return typeof value === 'string' && pattern.test(value) && !telemetryCredentialPattern.test(value) ? value : '';
}

function telemetryQuestionNumber(value) {
    const label = typeof value === 'string' ? value.replace(/[①-⑳]/g, digit => '(' + digit.normalize('NFKC') + ')').normalize('NFKC').trim() :
        Number.isSafeInteger(value) ? String(value) : '';
    const number = label.replace(/^(?:第|小题)\s*/, '').replace(/\s*小?题$/, '');
    return /^(?:\d{1,3}(?:[.-]\d{1,3}){0,2}(?:\(\d{1,3}\)){0,2}|\(\d{1,3}\))$/.test(number) ? number : '';
}

function telemetryModel(config) {
    const identity = gradingModelIdentity(config);
    if (!identity) return { provider: '', model: '' };
    let provider = identity.provider === '5plus1API' ? identity.provider : 'custom';
    if (provider === 'custom' && config.endpoint) {
        try {
            const host = new URL(config.endpoint).hostname;
            if (/^[a-z0-9][a-z0-9.-]{0,94}\.[a-z]{2,}$/.test(host) && !/\.(?:local|internal|localhost)$/.test(host)) provider = host;
        } catch (_) { /* The workflow can still be counted without a hostname. */ }
    }
    return { provider, model: telemetryField(identity.model, /^[A-Za-z0-9][A-Za-z0-9._/-]{0,95}$/) };
}

function telemetryMetadata(adapter, config, workflow, mode, batchTotal) {
    const primary = telemetryModel(config);
    const resolve = selection => {
        if (!selection?.provider || !selection.model) return telemetryModel(null);
        const provider = ProviderManager.getProvider(selection.provider);
        return telemetryModel({ provider: selection.provider, model: selection.model, endpoint: provider?.endpoint,
            apiKey: provider?.apiKey });
    };
    const dual = workflow?.dualEval?.enabled ? workflow.dualEval : null;
    const secondary = resolve(dual?.secondary);
    const arbitration = resolve(dual?.arbitration);
    const workflowId = telemetryField(workflow?.id, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
    return {
        platform: telemetryField(adapter?.id, /^[a-z0-9-]{1,40}$/) || 'unknown',
        gradingMode: ['normal', 'trial', 'unattended'].includes(mode) ? mode : 'normal',
        workflowId: workflow?.isBuiltin || /^(?:wf[-_])?[0-9a-f]{8,36}$/i.test(workflowId) ? workflowId : workflow ? 'custom' : '',
        provider: primary.provider, modelId: primary.model,
        secondaryProvider: secondary.provider, secondaryModelId: secondary.model,
        arbitrationProvider: arbitration.provider, arbitrationModelId: arbitration.model,
        batchTotal: Number.isSafeInteger(batchTotal) && batchTotal >= 0 && batchTotal <= 1000000 ? batchTotal : 0
    };
}

function createGradingTelemetry({ version, channel, getValue, setValue, uuid, getInstallId, getCredential, send, onPageHide }) {
    const enabled = channel === 'dev' || channel === 'preview' || channel === 'stable';
    let installId, single;
    let rejectedCredential = '';
    function readCredential() {
        const credential = getCredential();
        return credential === rejectedCredential ? '' : credential;
    }
    function gradingProgress({ presetName, question, units } = {}) {
        let presetId;
        if (typeof presetName === 'string' && presetName) {
            const saved = getValue(GRADING_TELEMETRY_PRESETS) || {};
            const known = Object.hasOwn(saved, presetName) ? saved[presetName] : '';
            presetId = telemetryUUIDPattern.test(known || '') ? known : uuid();
            if (presetId !== known) setValue(GRADING_TELEMETRY_PRESETS, { ...saved, [presetName]: presetId });
        }
        const questionNumber = telemetryQuestionNumber(question);
        const subquestionNumbers = [...new Set((units || []).map(unit => telemetryQuestionNumber(unit?.label)).filter(Boolean))].slice(0, 64);
        if (presetId || questionNumber || subquestionNumbers.length) return { presetId, questionNumber, subquestionNumbers };
    }
    function start(adapter, config, workflow, mode, batchTotal, phase, context) {
        if (!enabled) return undefined;
        try {
            if (!installId) {
                if (getInstallId) installId = getInstallId();
                else {
                    const saved = getValue(GRADING_TELEMETRY_STORAGE);
                    installId = telemetryUUIDPattern.test(saved || '') ? saved : uuid();
                    if (installId !== saved) setValue(GRADING_TELEMETRY_STORAGE, installId);
                }
            }
            let sessionId = uuid();
            let metadata = telemetryMetadata(adapter, config, workflow, mode, batchTotal);
            let progress = gradingProgress(context);
            let status = 'running';
            let sequence = 0;
            let currentCredential = readCredential();
            const counts = { graded: 0, submitted: 0, failed: 0, review: 0 };
            let baseline = { ...counts };
            let pending = false, inFlight = false, retryDelay = 0, deferred, period, removePageHide;
            let finalAttempt = false;
            const flush = async () => {
                if (inFlight || deferred || !pending || finalAttempt) return;
                pending = false;
                inFlight = true;
                try {
                    const credential = readCredential();
                    if (credential !== currentCredential) {
                        if (sequence) {
                            sessionId = uuid();
                            sequence = 0;
                            baseline = { ...counts };
                        }
                        currentCredential = credential;
                    }
                    const payload = {
                        sessionId, installId, sequence: ++sequence, scriptVersion: version, channel,
                        ...metadata, ...(progress ? { progress } : {}), status,
                        graded: counts.graded - baseline.graded, submitted: counts.submitted - baseline.submitted,
                        failed: counts.failed - baseline.failed, review: counts.review - baseline.review
                    };
                    finalAttempt = status === 'stopped';
                    await send(payload, credential);
                    retryDelay = 0;
                } catch (error) {
                    if (error?.status === 401 && currentCredential) {
                        rejectedCredential = currentCredential;
                        if (status !== 'stopped') pending = true;
                        return;
                    }
                    if (status !== 'stopped') {
                        pending = true;
                        retryDelay = retryDelay ? Math.min(retryDelay * 2, 60000) : 2000;
                        deferred = setTimeout(() => {
                            deferred = undefined;
                            void flush();
                        }, retryDelay);
                    }
                } finally {
                    inFlight = false;
                    if (pending && !deferred) void flush();
                }
            };
            const publish = () => {
                pending = true;
                void flush();
            };
            const updateStatus = next => {
                if (status === 'stopped' || next === status) return;
                status = next;
                if (next === 'stopped') {
                    clearInterval(period);
                    clearTimeout(deferred);
                    deferred = undefined;
                    removePageHide?.();
                }
                publish();
            };
            const handle = {
                get stopped() { return status === 'stopped'; },
                update(nextConfig, nextWorkflow, nextMode, nextBatchTotal, nextContext) {
                    if (this.stopped) return;
                    try {
                        metadata = telemetryMetadata(adapter, nextConfig, nextWorkflow, nextMode, nextBatchTotal);
                        if (nextContext) progress = gradingProgress(nextContext);
                    } catch (_) { /* Keep the last valid dimensions. */ }
                },
                add(deltas) {
                    if (this.stopped) return;
                    for (const field of Object.keys(counts)) {
                        const change = deltas[field];
                        if (!Number.isSafeInteger(change) || change <= 0) continue;
                        counts[field] = Math.min(counts[field] + change, 1000000);
                    }
                },
                status: updateStatus,
                stop: () => updateStatus('stopped')
            };
            period = setInterval(() => {
                const next = phase?.();
                if (next && next !== status) updateStatus(next);
                else if (!handle.stopped) publish();
            }, GRADING_HEARTBEAT_INTERVAL);
            removePageHide = onPageHide?.(handle.stop);
            publish();
            return handle;
        } catch (_) {
            return undefined;
        }
    }
    return {
        start,
        single() { return single?.stopped ? undefined : single; },
        updateSingle(adapter, config, workflow, mode, batchTotal, phase, context) {
            if (this.single()) single.update(config, workflow, mode, batchTotal, context);
            else single = start(adapter, config, workflow, mode, batchTotal, phase, context);
            return this.single();
        }
    };
}

const GradingTelemetry = createGradingTelemetry({
    version: SCRIPT_CONFIG.VERSION,
    channel: SCRIPT_CONFIG.CHANNEL,
    getValue: key => GM_getValue(key, null),
    setValue: (key, value) => GM_setValue(key, value),
    uuid: () => markerUUID(),
    getInstallId: () => markerInstallID(),
    getCredential: () => markerAccountToken(),
    send: (payload, proof) => markerServiceRequest(GRADING_TELEMETRY_PATH, payload, proof, undefined, 'POST', 5000),
    onPageHide: stop => {
        window.addEventListener('pagehide', stop, { once: true });
        return () => window.removeEventListener('pagehide', stop);
    }
});
