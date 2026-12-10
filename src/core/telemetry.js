const GRADING_TELEMETRY_PATH = '/v1/telemetry/heartbeat';
const GRADING_TELEMETRY_STORAGE = 'aimarker-telemetry-install-v1';
const telemetryUUIDPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const telemetryCredentialPattern = /(?:^|\/)(?:sk-[a-z0-9_-]+|eyj[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9_]+|xox[a-z]-[a-z0-9-]+)/i;

function telemetryField(value, pattern) {
    return typeof value === 'string' && pattern.test(value) && !telemetryCredentialPattern.test(value) ? value : '';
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

function createGradingTelemetry({ version, channel, getValue, setValue, uuid, getCredential, send, onPageHide }) {
    const enabled = channel === 'dev' || channel === 'preview';
    let installId, single;
    function start(adapter, config, workflow, mode, batchTotal, phase) {
        if (!enabled) return undefined;
        try {
            if (!installId) {
                const saved = getValue(GRADING_TELEMETRY_STORAGE);
                installId = telemetryUUIDPattern.test(saved || '') ? saved : uuid();
                if (installId !== saved) setValue(GRADING_TELEMETRY_STORAGE, installId);
            }
            let sessionId = uuid();
            let metadata = telemetryMetadata(adapter, config, workflow, mode, batchTotal);
            let status = 'running';
            let sequence = 0;
            let currentCredential = getCredential();
            const counts = { graded: 0, submitted: 0, failed: 0, review: 0 };
            let baseline = { ...counts };
            let pending = false, inFlight = false, retryDelay = 0, deferred, period, removePageHide;
            let finalAttempt = false;
            const flush = async () => {
                if (inFlight || deferred || !pending || finalAttempt) return;
                pending = false;
                inFlight = true;
                try {
                    const credential = getCredential();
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
                        ...metadata, status,
                        graded: counts.graded - baseline.graded, submitted: counts.submitted - baseline.submitted,
                        failed: counts.failed - baseline.failed, review: counts.review - baseline.review
                    };
                    finalAttempt = status === 'stopped';
                    await send(payload, credential);
                    retryDelay = 0;
                } catch (_) {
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
                update(nextConfig, nextWorkflow, nextMode, nextBatchTotal) {
                    if (this.stopped) return;
                    try {
                        metadata = telemetryMetadata(adapter, nextConfig, nextWorkflow, nextMode, nextBatchTotal);
                    } catch (_) { /* Keep the last valid dimensions. */ }
                },
                add(deltas) {
                    if (this.stopped) return;
                    let due = false;
                    for (const field of Object.keys(counts)) {
                        const change = deltas[field];
                        if (!Number.isSafeInteger(change) || change <= 0) continue;
                        const next = Math.min(counts[field] + change, 1000000);
                        due ||= field === 'submitted' || Math.floor(next / 5) > Math.floor(counts[field] / 5);
                        counts[field] = next;
                    }
                    if (due) publish();
                },
                status: updateStatus,
                stop: () => updateStatus('stopped')
            };
            period = setInterval(() => {
                const next = phase?.();
                if (next && next !== status) updateStatus(next);
                else if (!handle.stopped) publish();
            }, 45000);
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
        updateSingle(adapter, config, workflow, mode, batchTotal, phase) {
            if (this.single()) single.update(config, workflow, mode, batchTotal);
            else single = start(adapter, config, workflow, mode, batchTotal, phase);
            return this.single();
        }
    };
}

const GradingTelemetry = createGradingTelemetry({
    version: SCRIPT_CONFIG.VERSION,
    channel: SCRIPT_CONFIG.CHANNEL,
    getValue: key => GM_getValue(key, null),
    setValue: (key, value) => GM_setValue(key, value),
    uuid: () => {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 15) | 64;
        bytes[8] = (bytes[8] & 63) | 128;
        const id = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
        return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-');
    },
    getCredential: () => markerUploadCredential()?.uploadToken || '',
    send: (payload, proof) => markerServiceRequest(GRADING_TELEMETRY_PATH, payload, proof, undefined, 'POST', 5000),
    onPageHide: stop => {
        window.addEventListener('pagehide', stop, { once: true });
        return () => window.removeEventListener('pagehide', stop);
    }
});
