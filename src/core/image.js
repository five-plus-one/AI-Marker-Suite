// ========== 图片下载处理 ==========
function imageDownloadError(code, status) {
    const messages = {
        IMAGE_ABORTED: '用户主动暂停',
        IMAGE_REFRESH: '403错误，页面刷新中',
        IMAGE_NETWORK: '图片下载失败，无法连接图片服务器',
        IMAGE_TIMEOUT: '图片下载超时',
        IMAGE_EMPTY: '图片下载结果为空',
        IMAGE_FORMAT: '图片格式无效或无法读取'
    };
    const validStatus = Number.isInteger(status) && status >= 100 && status <= 599;
    const message = code === 'IMAGE_HTTP' && validStatus
        ? `图片下载失败（HTTP ${status}）`
        : Object.hasOwn(messages, code) ? messages[code] : '图片下载失败，请重新加载答卷';
    return Object.assign(new Error(message), { code, status });
}

function _fetchImageAsBase64Single(url, signal, autoRefreshOn403, respectGlobalPause) {
    let abortRequest;
    return new Promise((resolve, reject) => {
        if (signal?.aborted || (respectGlobalPause && window.aiGradingState.isPaused)) {
            return reject(imageDownloadError('IMAGE_ABORTED'));
        }

        const request = GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            responseType: 'arraybuffer',
            timeout: 30000,
            onload: function(response) {
                if (signal?.aborted) return reject(imageDownloadError('IMAGE_ABORTED'));
                if (response.status === 403 && autoRefreshOn403 && window.aiGradingState.autoRefreshOn403) {
                    console.warn('⚠️ 图片返回403，自动刷新页面...');
                    sessionStorage.setItem('ai-grading-auto-resume', 'true');
                    setTimeout(() => { if (!signal?.aborted) location.reload(); }, 1000);
                    return reject(imageDownloadError('IMAGE_REFRESH', 403));
                }
                if (response.status >= 200 && response.status < 300) {
                    const arrayBuffer = response.response;
                    if (!arrayBuffer?.byteLength) return reject(imageDownloadError('IMAGE_EMPTY'));
                    try {
                        let binary = '';
                        const bytes = new Uint8Array(arrayBuffer);
                        const len = bytes.byteLength;
                        for (let i = 0; i < len; i++) binary += String.fromCharCode(bytes[i]);

                        resolve(window.btoa(binary));
                    } catch {
                        reject(imageDownloadError('IMAGE_FORMAT'));
                    }
                } else {
                    reject(imageDownloadError(response.status === 0 ? 'IMAGE_NETWORK' : 'IMAGE_HTTP', response.status));
                }
            },
            onerror: () => reject(imageDownloadError('IMAGE_NETWORK')),
            ontimeout: () => reject(imageDownloadError('IMAGE_TIMEOUT')),
            onabort: () => reject(imageDownloadError('IMAGE_ABORTED'))
        });

        if (signal) {
            abortRequest = () => {
                reject(imageDownloadError('IMAGE_ABORTED'));
                request?.abort?.();
            };
            signal.addEventListener('abort', abortRequest, { once: true });
            if (signal.aborted) abortRequest();
        }
    }).finally(() => { if (abortRequest) signal?.removeEventListener('abort', abortRequest); });
}

// 带重试的图片下载（超时/网络错误自动重试1次）
async function fetchImageAsBase64(url, signal = window.aiGradingState.abortController?.signal, {
    autoRefreshOn403 = true, respectGlobalPause = true
} = {}) {
    try {
        return await _fetchImageAsBase64Single(url, signal, autoRefreshOn403, respectGlobalPause);
    } catch (error) {
        if (error?.code !== 'IMAGE_NETWORK' && error?.code !== 'IMAGE_TIMEOUT') throw error;
        console.warn(`⚠️ [图片重试] ${error.message}，1秒后重试`);
        await abortableGradingDelay(1000, signal);
        return _fetchImageAsBase64Single(url, signal, autoRefreshOn403, respectGlobalPause);
    }
}
