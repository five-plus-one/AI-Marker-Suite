// 渲染点转义（#299）：历史记录含 #298 前落库的未转义 AI/学生文本，且数据须保持原样入库
// （入口转义会随保存逐轮累积）——在 HTML 渲染边界统一深转义字符串字段
function escHistDeep(obj) {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
    const walk = (v) => {
        if (typeof v === 'string') return esc(v);
        if (Array.isArray(v)) return v.map(walk);
        if (v && typeof v === 'object') {
            const o = {};
            for (const k of Object.keys(v)) o[k] = walk(v[k]);
            return o;
        }
        return v;
    };
    return walk(obj);
}

function historyScoreText(record) {
    return typeof record.finalScore === 'number' && Number.isFinite(record.finalScore) ? String(record.finalScore) : record.reviewStatus === 'reviewed' ? '已复核' : '待教师评分';
}

// ========== IndexedDB 图片存储 ==========
const ImageStore = {
    DB_NAME: 'ai-marker-images',
    STORE_NAME: 'images',
    DB_VERSION: 2,
    LOCAL_HISTORY: 'local-history',
    META_KEY: 'ai-img-meta',
    _db: null,
    _metaCache: null,

    _getMeta() {
        if (!this._metaCache) this._metaCache = GM_getValue(this.META_KEY, {});
        return this._metaCache;
    },
    _invalidateMetaCache() {
        this._metaCache = null;
    },

    async getDB() {
        if (this._db) {
            try { this._db.objectStoreNames; return this._db; }
            catch (e) { this._db = null; }
        }
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(this.DB_NAME, this.DB_VERSION);
            let blocked = false;
            req.onblocked = () => {
                blocked = true;
                reject(new Error('其它标签页正在使用答题卡存储'));
            };
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(this.STORE_NAME)) {
                    db.createObjectStore(this.STORE_NAME);
                }
                if (!db.objectStoreNames.contains(this.LOCAL_HISTORY)) {
                    db.createObjectStore(this.LOCAL_HISTORY);
                }
            };
            req.onsuccess = (e) => {
                if (blocked) { e.target.result.close(); return; }
                this._db = e.target.result;
                this._db.onclose = () => { this._db = null; };
                this._db.onversionchange = () => { this._db.close(); this._db = null; };
                resolve(this._db);
            };
            req.onerror = (e) => reject(e.target.error);
        });
    },

    async save(recordId, base64Array) {
        const db = await this.getDB();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE_NAME, 'readwrite');
            tx.objectStore(this.STORE_NAME).put(base64Array, recordId);
            tx.oncomplete = () => resolve();
            tx.onerror = (e) => reject(e.target.error);
        });
        // 同步元数据到 GM_setValue（跨域名可读）
        const bytes = base64Array.reduce((sum, s) => sum + (typeof s === 'string' ? s.length : 0), 0);
        const meta = this._getMeta();
        meta[recordId] = { origin: location.origin, size: bytes };
        GM_setValue(this.META_KEY, meta);
        this._metaCache = meta; // 直接更新缓存
    },

    async localHistoryTransaction(mode, operation) {
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction([this.LOCAL_HISTORY, this.STORE_NAME], mode);
            const request = operation(tx.objectStore(this.LOCAL_HISTORY), tx.objectStore(this.STORE_NAME));
            tx.oncomplete = () => resolve(request?.result);
            tx.onabort = () => reject(tx.error || new Error('本机记录操作已中断'));
        });
    },

    readLocalHistory() {
        return this.localHistoryTransaction('readonly', history => history.getAll());
    },

    saveLocalHistory(entry, images) {
        return this.localHistoryTransaction('readwrite', (history, imageStore) => {
            if (images?.length) imageStore.put(images, entry.record.id);
            return history.put(entry, entry.record.id);
        });
    },

    removeLocalHistory(ids) {
        return this.localHistoryTransaction('readwrite', (history, images) => {
            for (const id of ids) {
                history.delete(id);
                images.delete(id);
            }
        });
    },

    async get(recordId) {
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE_NAME, 'readonly');
            const req = tx.objectStore(this.STORE_NAME).get(recordId);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = (e) => reject(e.target.error);
        });
    },

    async getMany(recordIds) {
        if (!recordIds.length) return new Map();
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE_NAME, 'readonly');
            const store = tx.objectStore(this.STORE_NAME);
            const images = new Map();
            tx.oncomplete = () => resolve(images);
            tx.onabort = () => reject(tx.error || new Error('图片读取已中断'));
            for (const id of new Set(recordIds)) {
                const req = store.get(id);
                req.onsuccess = () => images.set(id, req.result || []);
            }
        });
    },

    async delete(recordId) {
        if (HistoryManager._readReviewRecords().some(r => r.id === recordId && r.reviewStatus === 'pending')) {
            throw new Error('请先完成本卷复核，再清理答卷图片');
        }
        const db = await this.getDB();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE_NAME, 'readwrite');
            tx.objectStore(this.STORE_NAME).delete(recordId);
            tx.oncomplete = () => resolve();
            tx.onerror = (e) => reject(e.target.error);
        });
        const meta = this._getMeta();
        delete meta[recordId];
        GM_setValue(this.META_KEY, meta);
        this._invalidateMetaCache();
    },

    async getSize() {
        // 优先从元数据读取（跨域名，O(1)）
        const meta = this._getMeta();
        if (Object.keys(meta).length > 0) {
            const totalBytes = Object.values(meta).reduce((sum, v) => sum + (v.size || 0), 0);
            return { totalBytes, count: Object.keys(meta).length };
        }
        // Fallback: 当前 origin 的 Storage Manager API
        try {
            if (navigator.storage && navigator.storage.estimate) {
                const est = await navigator.storage.estimate();
                return { totalBytes: est.usage || 0, quota: est.quota || 0, count: -1 };
            }
        } catch (e) { /* ignore */ }
        return { totalBytes: 0, count: 0 };
    },

    async clear() {
        if (HistoryManager.getPendingReviewCount() > 0) throw new Error('请先完成待复核记录，再清理图片');
        const db = await this.getDB();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE_NAME, 'readwrite');
            tx.objectStore(this.STORE_NAME).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = (e) => reject(e.target.error);
        });
        GM_deleteValue(this.META_KEY);
        this._invalidateMetaCache();
    },

    /** 获取图片三态：local(可导出) / remote(图片在其他平台，无法在此导出) / none(无图) */
    getImageStatus(recordId) {
        const local = HistoryManager.localRecords.get(recordId);
        if (local?.size) return { status: 'local', size: local.size };
        const meta = this._getMeta();
        const entry = meta[recordId];
        if (!entry) return { status: 'none' };
        if (entry.origin === location.origin) return { status: 'local', size: entry.size };
        return { status: 'remote', origin: entry.origin, size: entry.size };
    },

    /** 扫描当前 origin 的 IndexedDB 构建元数据（首次运行时调用） */
    async buildMetaFromIndexedDB() {
        try {
            const db = await this.getDB();
            const tx = db.transaction(this.STORE_NAME, 'readonly');
            const store = tx.objectStore(this.STORE_NAME);
            const req = store.openCursor();
            const meta = this._getMeta();
            let added = 0;
            await new Promise((resolve) => {
                req.onsuccess = (e) => {
                    const cursor = e.target.result;
                    if (cursor) {
                        if (!meta[cursor.key]) {
                            const bytes = Array.isArray(cursor.value)
                                ? cursor.value.reduce((sum, s) => sum + (typeof s === 'string' ? s.length : 0), 0)
                                : 0;
                            meta[cursor.key] = { origin: location.origin, size: bytes };
                            added++;
                        }
                        cursor.continue();
                    } else { resolve(); }
                };
                req.onerror = () => resolve();
            });
            if (added > 0) {
                GM_setValue(this.META_KEY, meta);
                this._invalidateMetaCache();
                console.log(`[ImageStore] 元数据已构建: 新增 ${added} 条，共 ${Object.keys(meta).length} 条`);
            }
        } catch (e) {
            console.warn('[ImageStore] 构建元数据失败:', e);
        }
    }
};

// ========== 评阅历史模块 ==========
// 油猴可能在启动时一起传输脚本和存储值，给其它数据留出空间。
const HISTORY_STORAGE_BUDGET = 40 * 1024 * 1024;

function historyMessageBytes(value) {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

let historyCapacityNoticeShown = false;

function historyBackupBytes() {
    const rescue = GM_getValue('ai-grading-history-rescue');
    return rescue === undefined ? 0 : historyMessageBytes(rescue);
}

function warnHistoryCapacity(bytes) {
    const nearCapacity = bytes >= HISTORY_STORAGE_BUDGET * 0.8;
    if (nearCapacity && !historyCapacityNoticeShown && typeof showToast === 'function') {
        showToast('评阅历史已使用至少 80% 的保存空间，请尽快导出并整理旧记录。');
    }
    historyCapacityNoticeShown = nearCapacity;
}

function saveHistoryValue(json) {
    const bytes = historyMessageBytes(json);
    const totalBytes = bytes + historyBackupBytes();
    if (totalBytes > HISTORY_STORAGE_BUDGET) {
        const previous = GM_getValue('ai-grading-history');
        // 允许旧数据逐步减小，写入的单条消息本身仍需低于预算。
        if (bytes > HISTORY_STORAGE_BUDGET || !previous || bytes >= historyMessageBytes(previous)) return false;
    }
    GM_setValue('ai-grading-history', json);
    warnHistoryCapacity(totalBytes);
    return true;
}

const HistoryManager = {
    records: [],
    localRecords: new Map(),
    returnUrl: null,

    mergeLocalRecords(records, removed = new Set()) {
        return records.filter(record => !this.localRecords.has(record.id))
            .concat([...this.localRecords.values()].map(entry => entry.record).filter(record => !removed.has(record.id)))
            .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    },

    _readReviewRecords() {
        if (this._writeDisabled) throw new Error('评阅历史暂时无法保存，请恢复后继续批改');
        try {
            const raw = GM_getValue('ai-grading-history');
            const records = raw ? JSON.parse(raw) : [];
            if (!Array.isArray(records) || records.some(r => !r || typeof r !== 'object' || Array.isArray(r))) throw new Error('invalid history');
            return records;
        } catch (error) {
            console.error('[待复核] 读取历史失败:', error);
            throw new Error('待复核记录暂时无法读取，请恢复后继续批改');
        }
    },

    _persistReviewRecords(records) {
        try {
            const json = JSON.stringify(records);
            if (!saveHistoryValue(json)) throw new Error('review history capacity');
            if (GM_getValue('ai-grading-history') !== json) throw new Error('history readback mismatch');
            this.records = this.mergeLocalRecords(records);
        } catch (error) {
            console.error('[待复核] 保存历史失败:', error);
            throw new Error('待复核记录尚未保存，请恢复后继续批改');
        }
    },

    getPendingReviewCount() {
        return new Set(this._readReviewRecords().filter(r => r.reviewStatus === 'pending').map(r => r.id)).size;
    },

    async savePendingReview(context, result, validate = requireCurrentGradingContext, validateTarget = requireGradingContextTarget) {
        validate(context);
        const images = context.base64DataArray.slice();
        if (!images.length || images.some(image => typeof image !== 'string' || !image.trim())) throw new Error('待复核答卷图片未保存，请核对本卷');
        const prefix = JSON.stringify([location.origin, context.adapter?.id || '', context.taskId]);
        let records = this._readReviewRecords();
        let existing = null;
        // 没有原生答卷编号时，逐字比较已经保存的图片，不用有碰撞可能的短摘要代替卷号。
        {
            for (const record of records.filter(r => r.reviewOrigin === location.origin && r.taskIdentifier === context.taskId && r.reviewStatus === 'pending'
                && (!context.paperId || r.paperId === context.paperId))) {
                const saved = await ImageStore.get(record.id);
                validate(context);
                if (JSON.stringify(saved) === JSON.stringify(images)) { existing = record; break; }
            }
        }
        const id = existing?.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        const checkCapacity = current => {
            if (!existing && current.filter(record => record.reviewStatus === 'pending').length >= getPendingReviewLimit(context.configuration)) {
                throw new Error('待复核记录已达到允许数量，请先完成复核');
            }
        };
        checkCapacity(records);
        const bytes = images.reduce((total, value) => total + String(value).length, 0);
        if (bytes > 8 * 1024 * 1024 || (await ImageStore.getSize()).totalBytes + bytes > 50 * 1024 * 1024) {
            throw new Error('答卷图片缓存空间不足，请先导出并清理已复核记录');
        }
        validate(context);
        try {
            await ImageStore.save(id, images);
            if (JSON.stringify(await ImageStore.get(id)) !== JSON.stringify(images)) throw new Error('image readback mismatch');
        } catch (error) {
            console.error('[待复核] 保存答卷图片失败:', error);
            throw new Error('待复核答卷图片尚未保存，请恢复后继续批改');
        }
        validate(context);
        validateTarget(context);
        records = this._readReviewRecords();
        checkCapacity(records);
        const record = {
            id, timestamp: existing?.timestamp || Date.now(),
            aiScore: Number.isFinite(result?.score) ? result.score : null,
            aiComment: result?.comment || '', studentAnswer: result?.studentAnswer || '无法辨认',
            scoringDetails: result?._sections || null,
            gradingModel: result?.dualEval ? null : result?.gradingModel,
            dualEval: result?.dualEval || null,
            status: 'pending', finalScore: null,
            reviewStatus: 'pending', reviewReason: '作答无法辨认，需要教师核对原图并评分',
            reviewKey: context.paperId ? prefix + ':' + context.paperId : existing?.reviewKey || prefix + ':' + id,
            reviewOrigin: location.origin, paperId: context.paperId, platformName: context.adapter?.name || '',
            taskIdentifier: context.taskId, pageUrl: context.pageUrl, presetName: context.presetName,
            gradingMode: context.gradingMode || window.aiGradingState.gradingMode, outputMode: getGradingOutputMode(context.configuration), scriptVersion: SCRIPT_CONFIG.VERSION,
            imageUrls: context.imageUrls.slice(),
            configurationSnapshot: JSON.parse(JSON.stringify({ question: context.configuration.question, answer: context.configuration.answer,
                rubric: context.configuration.rubric, scoring: context.configuration.scoring, outputMode: context.configuration.outputMode }))
        };
        this._stripDataUrls(record);
        this._persistReviewRecords([record, ...records.filter(r => r.id !== id)]);
        return id;
    },

    markReviewed(id, reviewed = true) {
        const records = this._readReviewRecords();
        const record = records.find(r => r.id === id);
        if (!record) return false;
        record.reviewStatus = reviewed ? 'reviewed' : 'pending';
        record.reviewedAt = Date.now();
        this._persistReviewRecords(records);
        return true;
    },

    /** 将 imageUrls 中的 data:URL 替换为占位符，避免 base64 泄漏到 GM_setValue */
    _stripDataUrls(record) {
        if (Array.isArray(record.imageUrls)) {
            record.imageUrls = record.imageUrls.map(url =>
                typeof url === 'string' && url.startsWith('data:') ? '[图片已存储]' : url
            );
        }
    },

    async saveOnCurrentPlatform(record, images) {
        try {
            const size = images?.reduce((total, image) => total + image.length, 0) || 0;
            const entry = { record, size };
            await ImageStore.saveLocalHistory(entry, images);
            if (!this.localRecords.size && typeof showToast === 'function') {
                showToast('评阅历史空间不足，本卷已保存在本机。请在当前阅卷平台打开评阅历史导出。');
            }
            this.localRecords.set(record.id, entry);
            return true;
        } catch (error) {
            console.error('[历史] 本机记录保存失败:', error);
            return false;
        }
    },

    async init() {
        let saved;
        this._writeDisabled = false;
        try {
            saved = GM_getValue('ai-grading-history');
        } catch (e) {
            // 读取失败只读降级（#293）：绝不重置存储，原始历史保持原样
            console.warn('[历史] GM_getValue 读取失败，进入只读降级（不重置存储）:', e);
            this._writeDisabled = true;
            saved = null;
        }
        try {
            this.records = saved ? JSON.parse(saved) : [];
            if (!Array.isArray(this.records) || this.records.some(r => !r || typeof r !== 'object' || Array.isArray(r))) {
                throw new Error('历史记录格式不正确');
            }
        } catch (e) {
            // 解析失败：救下原始字节 + 只读降级（#293），旧历史优先于新写入
            console.warn('[历史] 历史数据解析失败，进入只读降级:', e);
            try {
                if (typeof saved === 'string' && GM_getValue('ai-grading-history-rescue') === undefined
                    && historyMessageBytes(saved) * 2 <= HISTORY_STORAGE_BUDGET) {
                    GM_setValue('ai-grading-history-rescue', saved);
                }
            } catch (_) {}
            this._writeDisabled = true;
            this.records = [];
        }

        // 迁移旧记录的 base64 到 IndexedDB + 清理 imageUrls 中的 data:URL
        for (const record of this.records) {
            if (!record.imageBase64s?.length && Array.isArray(record.imageUrls)) {
                const embedded = record.imageUrls.filter(url => typeof url === 'string' && url.startsWith('data:'));
                if (embedded.length) record.imageBase64s = embedded.map(url => url.slice(url.indexOf(',') + 1));
            }
        }
        const toMigrate = this.records.filter(r => r.imageBase64s && r.imageBase64s.length > 0);
        const hasDataUrls = this.records.some(r => Array.isArray(r.imageUrls) && r.imageUrls.some(u => typeof u === 'string' && u.startsWith('data:')));
        if (toMigrate.length > 0) {
            console.log(`[历史] 迁移 ${toMigrate.length} 条旧记录的图片到 IndexedDB...`);
            const results = await Promise.allSettled(
                toMigrate.map(r => ImageStore.save(r.id, r.imageBase64s))
            );
            let ok = 0, fail = 0;
            toMigrate.forEach((r, i) => {
                if (results[i].status === 'fulfilled') { delete r.imageBase64s; ok++; }
                else {
                    // 失败保留 base64 下次重试（#293）：删除会永久丢失答题卡图片
                    fail++;
                }
            });
            this.save();
            console.log(`[历史] 迁移完成: ${ok} 成功, ${fail} 失败`);
        } else if (hasDataUrls) {
            // 仅需清理 imageUrls 中的 data:URL
            this.save();
            console.log('[历史] 已清理 imageUrls 中的 base64 数据');
        }

        try {
            warnHistoryCapacity((saved ? historyMessageBytes(saved) : 0) + historyBackupBytes());
        } catch (error) {
            console.warn('[历史] 无法检查使用空间:', error);
        }
        if (typeof indexedDB !== 'undefined') {
            try {
                const entries = await ImageStore.readLocalHistory();
                const local = new Map(entries.map(entry => [entry.record.id, entry]));
                this.localRecords = local;
                if (local.size) this.records = this.mergeLocalRecords(this.records);
            } catch (error) {
                console.warn('[历史] 本机记录暂时无法读取:', error);
            }
        }

        // 诊断日志
        const json = JSON.stringify(this.records);
        console.log(`[历史] 记录数: ${this.records.length}, 存储大小: ${(json.length / 1024).toFixed(1)}KB`);

        // 在阅卷平台：扫描 IndexedDB 构建图片元数据（首次运行时）
        if (window.__AI_MARKER_ADAPTER__) {
            try {
                const existingMeta = GM_getValue(ImageStore.META_KEY, null);
                if (!existingMeta || Object.keys(existingMeta).length === 0) await ImageStore.buildMetaFromIndexedDB();
            } catch (error) { console.warn('[历史] 图片索引暂时无法读取:', error); }
        }
    },

    save(removedReviewIds = [], notify = true) {
        const unavailable = () => {
            if (notify && typeof showToast === 'function') showToast('历史记录暂时无法保存，请先导出评阅历史');
            return false;
        };
        if (this._writeDisabled) {
            console.warn('[历史] 存储处于只读降级，跳过保存以保护原历史');
            if (typeof showToast === 'function') showToast('历史记录暂时无法保存，请稍后重试');
            return false;
        }
        // 图片写入 IndexedDB 成功后剥离；迁移失败时保留可恢复的持久化副本。
        const ser = records => JSON.stringify(records.map(r => {
            const c = Object.assign({}, r);
            // 迁移成功后内存已删除该字段；失败时保留原持久化载荷直到可重试。
            if (!c.imageBase64s?.length) {
                delete c.imageBase64s;
                this._stripDataUrls(c);
            }
            return c;
        }));
        // 新标签页仍需保留其他页面保存的待复核卷；复核状态以最新持久化记录为准。
        let candidate;
        try {
            const remoteRecords = this._readReviewRecords();
            const removed = new Set(removedReviewIds);
            candidate = this.records.filter(r => !r.reviewKey && !this.localRecords.has(r.id))
                .concat(remoteRecords.filter(r => (r.reviewKey || this.localRecords.has(r.id))
                    && (r.reviewStatus === 'pending' || !removed.has(r.id))));
            candidate.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        } catch (_) { return unavailable(); }
        const trim = (records, count) => {
            const keep = new Set(records.filter(r => r.reviewStatus === 'pending').map(r => r.id));
            return records.filter((r, i) => i < count || keep.has(r.id));
        };
        try {
            const json = ser(candidate);
            if (!saveHistoryValue(json)) return unavailable();
            this.records = this.mergeLocalRecords(candidate, new Set(removedReviewIds));
            console.log(`[历史] 💾 保存成功: ${candidate.length} 条`);
            return true;
        } catch (error) {
            console.warn('[历史] 保存失败，保留已有记录:', error);
            return unavailable();
        }
    },

    async add(record) {
        record.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        record.timestamp = Date.now();
        record.status = record.status || 'submitted';
        record.isCorrected = record.isCorrected || false;
        record.pageUrl ??= window.location.pathname + window.location.hash;
        record.taskIdentifier ??= PresetManager.getTaskIdentifier();

        const imageBase64s = record.imageBase64s;
        delete record.imageBase64s;
        this._stripDataUrls(record);

        this.records.unshift(record);
        const unattended = record.gradingMode === 'unattended';
        const images = window.aiGradingState.saveImages ? imageBase64s : null;
        const saved = this.save([], !unattended);

        if (!saved && unattended) return this.saveOnCurrentPlatform(record, images);
        if (!images?.length) return saved;
        try {
            await ImageStore.save(record.id, images);
            return saved;
        } catch (error) {
            console.warn('[历史] 图片存入 IndexedDB 失败:', error);
            const current = this.getById(record.id);
            if (!current) return saved;
            if (unattended && await this.saveOnCurrentPlatform(current, images)) return true;
            current.imageBase64s = images;
            if (this.save([], !unattended)) return true;
            delete current.imageBase64s;
            return false;
        }
    },

    async update(id, updates) {
        delete updates.imageBase64s;
        this._stripDataUrls(updates);
        const local = this.localRecords.get(id);
        if (local) {
            const entry = { ...local, record: { ...local.record, ...updates } };
            try {
                await ImageStore.saveLocalHistory(entry);
                this.localRecords.set(id, entry);
                const index = this.records.findIndex(record => record.id === id);
                if (index >= 0) this.records[index] = entry.record;
                return true;
            } catch (error) {
                console.error('[历史] 本机记录更新失败:', error);
                return false;
            }
        }
        const record = this.getById(id);
        if (!record) return false;
        if (record.reviewKey) {
            const records = this._readReviewRecords();
            const stored = records.find(item => item.id === id);
            if (!stored) return false;
            Object.assign(stored, updates);
            this._persistReviewRecords(records);
            return true;
        }
        Object.assign(record, updates);
        return this.save();
    },

    getById(id) {
        return this.records.find(r => r.id === id);
    },

    markIncorrect(id) {
        return this.update(id, { status: 'marked' });
    },

    async removeRecords(ids) {
        const previous = this.records;
        const localIds = [...ids].filter(id => this.localRecords.has(id));
        const storedIds = new Set(localIds.length ? this._readReviewRecords().map(record => record.id) : []);
        const globalIds = [...ids].filter(id => !this.localRecords.has(id) || storedIds.has(id));
        this.records = previous.filter(record => !ids.has(record.id));
        if (globalIds.length && !this.save(globalIds)) {
            this.records = previous;
            return false;
        }
        try {
            if (localIds.length) await ImageStore.removeLocalHistory(localIds);
            for (const id of localIds) this.localRecords.delete(id);
            return true;
        } catch (error) {
            this.records = this.mergeLocalRecords(this.records);
            console.error('[历史] 本机记录删除失败:', error);
            if (typeof showToast === 'function') showToast('部分记录暂时无法删除，请重试');
            return false;
        }
    },

    async delete(id) {
        if (this._readReviewRecords().some(r => r.id === id && r.reviewStatus === 'pending')) {
            showToast('请先完成本卷复核，再删除记录');
            return false;
        }
        if (!await this.removeRecords(new Set([id]))) return false;
        ImageStore.delete(id).catch(() => {});
        return true;
    },

    exportCSV(records) {
        records = records || this.records;
        // 注意：新列一律追加在末尾，避免破坏既有列序（下游按列号解析的用户不受影响）
        const header = '时间,配置方案,模式,AI分数,最终分数,是否纠错,纠错理由,识别答案,AI评语,勤勉等级,勤勉加分,勤勉依据,双评模式,老师A得分,老师A评分依据,老师A分数计算,老师B得分,老师B评分依据,老师B分数计算,分差,双评结果,仲裁得分,仲裁分析,用时(秒),随机延迟(秒),复核状态,复核原因,评分模型,模型A,模型B,仲裁模型\n';
        const rows = records.map(r => {
            const time = new Date(r.timestamp).toLocaleString('zh-CN');
            const esc = s => '"' + String(s || '').replace(/"/g, '""') + '"';
            const d = r.dualEval;
            const modelCell = value => esc(formatGradingModel(value).replace(/^[+\-@=]/, char => "'" + char));
            const durSec = (r.durationMs !== null && r.durationMs !== undefined) ? (r.durationMs / 1000).toFixed(1) : '';
            const delaySec = (r.pacingDelayMs !== null && r.pacingDelayMs !== undefined) ? (r.pacingDelayMs / 1000).toFixed(1) : '';
            return [time, r.presetName, r.gradingMode, r.aiScore, r.finalScore,
                r.isCorrected ? '是' : '否', esc(r.correctionReason), esc(getGradingOutputText(r.studentAnswer, r, '识别答案', '')), esc(getGradingOutputText(r.aiComment, r, '评语', '')),
                r.diligenceLevel || 0, r.diligenceBonus || 0, esc(r.diligenceReason || ''),
                d ? '是' : '否',
                d?.scoreA ?? '', esc(d ? getGradingOutputText(d.detailA?.['评分依据'], r, '评分依据', '') : ''), esc(d ? getGradingOutputText(d.detailA?.['分数计算'], r, '分数计算', '') : ''),
                d?.scoreB ?? '', esc(d ? getGradingOutputText(d.detailB?.['评分依据'], r, '评分依据', '') : ''), esc(d ? getGradingOutputText(d.detailB?.['分数计算'], r, '分数计算', '') : ''),
                d?.diff ?? '',
                d?.result === 'consensus' ? '共识' : d?.result === 'arbitration' ? '仲裁' : d?.result === 'average-fallback' ? '取平均' : '',
                d?.arbScore ?? '', esc(d?.arbAnalysis ?? ''),
                durSec, delaySec, r.reviewStatus === 'pending' ? '待复核' : r.reviewStatus === 'reviewed' ? '已复核' : '', esc(r.reviewReason || ''),
                modelCell(d ? null : r.gradingModel), modelCell(d?.modelA), modelCell(d?.modelB), modelCell(d?.arbitrationModel)
            ].join(',');
        }).join('\n');
        this._download(header + rows, '评阅历史_' + this._fileTimestamp() + '.csv', 'text/csv;charset=utf-8');
    },

    exportJSON(records) {
        records = records || this.records;
        const exported = records.map(({ homework, ...record }) => {
            const dual = record.dualEval;
            const targets = dual ? { modelA: formatGradingModel(dual.modelA), modelB: formatGradingModel(dual.modelB),
                arbitration: formatGradingModel(dual.arbitrationModel) } : { grading: formatGradingModel(record.gradingModel) };
            const modelTargets = Object.fromEntries(Object.entries(targets).filter(([, value]) => value));
            return Object.keys(modelTargets).length ? { ...record, modelTargets } : record;
        });
        this._download(JSON.stringify(exported, null, 2), '评阅历史_' + this._fileTimestamp() + '.json', 'application/json');
    },

    // base64（可含 data: 前缀）→ Uint8Array
    _base64ToBytes(b64) {
        const clean = String(b64 || '').replace(/^data:[^,]+,/, '');
        const bin = atob(clean);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes;
    },

    /**
     * 导出「改卷材料包」ZIP：records.json + 图片文件，供本地 AI 生成改卷总结/失分点分析
     * 结构：
     *   records.json      — 完整改卷记录（含小题分、纠错、双评/仲裁字段）
     *   images/<id>/1.png — 按记录 ID 归档答题卡图片（仅当前平台可导出的；includeImages=false 时不打包）
     *   README.txt        — 使用说明
     *   MISSING_IMAGES.txt— 无图/跨平台图的记录清单（includeImages=false 时不生成）
     * @param {Array} records - 要导出的记录，默认全部
     * @param {Object} options - { includeImages = true } false 时只导出文字记录
     */
    async exportMaterialsPackage(records, options = {}) {
        const { includeImages = true, onProgress } = options;
        records = records || this.records;
        const entries = [];
        const missing = [];
        let imageCount = 0;

        if (includeImages) {
            let processed = 0;
            for (const r of records) {
                try {
                    const base64s = r.imageBase64s?.length ? r.imageBase64s : await ImageStore.get(r.id);
                    if (base64s && base64s.length) {
                        for (let i = 0; i < base64s.length; i++) {
                            try {
                                entries.push({
                                    name: `images/${r.id}/${i + 1}.png`,
                                    data: this._base64ToBytes(base64s[i])
                                });
                                imageCount++;
                            } catch (e) { /* 单张图解析失败不影响其他 */ }
                        }
                    } else {
                        missing.push(r.id);
                    }
                } catch (e) {
                    missing.push(r.id);
                }
                onProgress?.(++processed, records.length);
            }
        }

        // records.json：完整记录（不含 base64 图，图片单独归档）
        const cleanRecords = records.map(r => {
            const { imageBase64s, homework, ...rest } = r;
            return rest;
        });
        entries.push({
            name: 'records.json',
            data: ZipWriter._utf8(JSON.stringify({
                exportedAt: new Date().toISOString(),
                count: cleanRecords.length,
                records: cleanRecords
            }, null, 2))
        });

        const readme = [
            'AI 批改助手 — 改卷材料包',
            '========================',
            '',
            '本材料包用于生成「改卷总结 / 失分点分析」，可整体交给本地 AI 分析。',
            '',
            '目录结构：',
            '  records.json       — 完整改卷记录（分数、小题分、AI评语、纠错理由、双评/仲裁字段等）',
            includeImages
                ? '  images/<id>/N.png  — 按记录 ID 归档的答题卡图片'
                : '  （本次为无图导出，不含 images/ 目录）',
            includeImages
                ? '  MISSING_IMAGES.txt — 无图片或图片无法导出的记录清单'
                : '',
            '',
            `导出时间：${new Date().toLocaleString('zh-CN')}`,
            `记录数：${cleanRecords.length}，图片数：${imageCount}${includeImages ? '' : '（无图模式）'}`,
            '',
            includeImages ? '说明：图片按浏览器域名隔离存储，本材料包仅含当前平台的图片。' : '说明：本次导出选择了无图模式，仅包含文字记录。',
            includeImages ? '跨平台记录的图片无法导出，已在 MISSING_IMAGES.txt 中列出。' : ''
        ].filter(Boolean).join('\n');
        entries.push({ name: 'README.txt', data: ZipWriter._utf8(readme) });

        if (includeImages && missing.length) {
            entries.push({
                name: 'MISSING_IMAGES.txt',
                data: ZipWriter._utf8('以下记录没有可导出的答题卡图片（无图，或图片存储在其他平台域名下）：\n\n' + missing.join('\n') + '\n')
            });
        }

        const zipBytes = ZipWriter.build(entries);
        this._download(zipBytes, '改卷材料包_' + this._fileTimestamp() + '.zip', 'application/zip');
    },

    async exportHTML(records, options = {}) {
        const { includeImages = true, onProgress, fileHandle } = options;
        records = records || this.records;
        const modeLabel = { normal: '普通', unattended: '无人', trial: '试改' };
        const renderMd = window.__aiMarkdownRenderer
            ? function (t) { return window.__aiMarkdownRenderer.render(t || ''); }
            : function (t) { return (t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>'); };

        const renderRow = (r, base64s) => {
            const time = new Date(r.timestamp).toLocaleString('zh-CN');
            const mode = modeLabel[r.gradingMode] || r.gradingMode;
            const scoreText = r.isCorrected ? `${r.aiScore} → ${historyScoreText(r)} ✓` : historyScoreText(r);
            const correctedRow = r.isCorrected ? `<div style="color:#0052FF;font-size:12px;margin-top:4px;">纠错理由：${escHistDeep(r.correctionReason || '无')}</div>` : '';
            const markedRow = r.reviewStatus === 'pending' ? '<span style="color:#D93025;margin-left:8px;">待复核</span>'
                : r.status === 'marked' ? `<span style="color:#D93025;font-size:11px;margin-left:8px;">⚠ 待回评</span>` : '';
            const images = (r.imageUrls || []).map((url, j) => {
                const b64 = base64s[j];
                return b64 ? `<img src="data:image/png;base64,${escHistDeep(b64)}" style="max-width:100%;border-radius:6px;margin-top:8px;">` : '';
            }).join('');
            const d = r.dualEval;
            const modelText = value => {
                const target = formatGradingModel(value);
                return target ? `<div class="model-source">${escHistDeep(target)}</div>` : '';
            };
            const dualHtml = d ? `
                <div style="margin:8px 0;padding:10px 14px;background:#f8f8f8;border-radius:8px;border:1px solid #e5e5e5;">
                    <div style="font-size:12px;font-weight:600;color:#1d1d1f;margin-bottom:8px;">双评结果</div>
                    <div style="display:flex;gap:20px;font-size:12px;margin-bottom:6px;">
                        <span>分差: <strong style="color:${(d.diff || 0) > 2 ? '#D93025' : '#1d1d1f'};">${d.diff !== null ? escHistDeep(d.diff + '分') : '—'}</strong></span>
                        <span>判定: <strong style="color:${d.result === 'consensus' ? '#34A853' : d.result === 'arbitration' ? '#7c3aed' : '#86868b'};">${
                            d.result === 'consensus' ? '✓ 共识' : d.result === 'arbitration' ? '⚠ 仲裁' : d.result === 'average-fallback' ? '取平均' : escHistDeep(d.result)
                        }</strong></span>
                    </div>
                    <div style="margin-top:8px;padding:8px 12px;background:#fff;border-radius:6px;border:1px solid #eee;margin-bottom:6px;">
                        <div style="font-size:12px;font-weight:600;margin-bottom:4px;">老师A 评分：<strong>${d.scoreA !== null ? escHistDeep(d.scoreA + '分') : '失败'}</strong></div>
                        ${modelText(d.modelA)}
                        ${d.detailA ? `<div style="font-size:11px;color:#666;margin-bottom:4px;"><strong>评分依据：</strong><div class="md-content">${renderMd(getGradingOutputText(d.detailA['评分依据'], r, '评分依据'))}</div></div>` : ''}
                        ${d.detailA && d.detailA['分数计算'] ? `<div style="font-size:11px;font-weight:600;"><strong>分数计算：</strong><div class="md-content">${renderMd(d.detailA['分数计算'])}</div></div>` : ''}
                    </div>
                    <div style="margin-top:6px;padding:8px 12px;background:#fff;border-radius:6px;border:1px solid #eee;margin-bottom:6px;">
                        <div style="font-size:12px;font-weight:600;margin-bottom:4px;">老师B 评分：<strong>${d.scoreB !== null ? escHistDeep(d.scoreB + '分') : '失败'}</strong></div>
                        ${modelText(d.modelB)}
                        ${d.detailB ? `<div style="font-size:11px;color:#666;margin-bottom:4px;"><strong>评分依据：</strong><div class="md-content">${renderMd(getGradingOutputText(d.detailB['评分依据'], r, '评分依据'))}</div></div>` : ''}
                        ${d.detailB && d.detailB['分数计算'] ? `<div style="font-size:11px;font-weight:600;"><strong>分数计算：</strong><div class="md-content">${renderMd(d.detailB['分数计算'])}</div></div>` : ''}
                    </div>
                    ${d.result === 'arbitration' ? `
                    <div style="margin-top:6px;padding:8px 12px;background:rgba(124,58,237,0.04);border-radius:6px;border:1px solid rgba(124,58,237,0.15);">
                        <div style="font-size:12px;font-weight:600;color:#7c3aed;margin-bottom:4px;">仲裁结果：<strong>${d.arbScore !== undefined ? escHistDeep(d.arbScore + '分') : '—'}</strong></div>
                        ${modelText(d.arbitrationModel)}
                        ${d.arbAnalysis ? `<div style="font-size:11px;color:#666;line-height:1.5;"><strong>仲裁分析：</strong><div class="md-content">${renderMd(d.arbAnalysis)}</div></div>` : ''}
                    </div>` : ''}
                </div>
            ` : '';
            return `
                <div style="border:1px solid #e5e5e5;border-radius:10px;padding:16px;margin-bottom:12px;page-break-inside:avoid;">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                        <span style="color:#86868b;font-size:12px;">${time} · ${escHistDeep(r.presetName)} · ${escHistDeep(mode)}模式</span>
                        <span style="font-size:16px;font-weight:600;">${escHistDeep(scoreText)}${typeof r.finalScore === 'number' ? '分' : ''}${markedRow}</span>
                    </div>
                    ${correctedRow}
                    ${d ? '' : modelText(r.gradingModel)}
                    ${dualHtml}
                    <div style="font-size:13px;color:#4a4a4a;margin:8px 0;line-height:1.6;">
                        <div><strong>识别答案：</strong><div class="md-content">${renderMd(getGradingOutputText(r.studentAnswer, r, '识别答案', '未能识别'))}</div></div>
                        <div style="margin-top:4px;"><strong>AI评语：</strong><div class="md-content">${renderMd(getGradingOutputText(r.aiComment, r, '评语', '无'))}</div></div>
                    </div>
                    ${images ? `<div style="margin-top:8px;">${images}</div>` : ''}
                </div>
            `;
        };

        const imageStatuses = new Map(includeImages ? records.map(r => [r.id, ImageStore.getImageStatus(r.id).status]) : []);
        const remoteCount = records.filter(r => imageStatuses.get(r.id) === 'remote').length;
        const header = `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><title>评阅历史</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
<style>
    body { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif; max-width: 800px; margin: 0 auto; padding: 40px 20px; color: #1d1d1f; }
    h1 { font-size: 20px; margin-bottom: 4px; }
    :root { color-scheme: light only; background: #fff; }
    .meta { color: #86868b; font-size: 13px; margin-bottom: 24px; }
    .model-source { color: #475569; font-size: 12px; margin: 4px 0 8px; overflow-wrap: anywhere; }
    .md-content { display: inline; }
    .md-content p { margin: 0 0 6px; }
    .md-content ul, .md-content ol { margin: 4px 0; padding-left: 20px; }
    .md-content code { background: rgba(0,0,0,0.04); padding: 1px 4px; border-radius: 3px; font-size: 0.9em; }
    .md-content pre { background: #f6f8fa; padding: 12px; border-radius: 6px; overflow-x: auto; }
    .md-content pre code { background: none; padding: 0; }
    .md-content .katex { font-size: 1.05em; }
    .md-content table { border-collapse: collapse; margin: 8px 0; }
    .md-content th, .md-content td { border: 1px solid rgba(0,0,0,0.1); padding: 4px 8px; }
</style></head>
<body>
    <h1>评阅历史</h1>
    <div class="meta">导出时间：${new Date().toLocaleString('zh-CN')} · 共 ${records.length} 条记录</div>
    ${remoteCount > 0 ? `<div style="background:#fff3cd;border:1px solid #ffc107;border-radius:8px;padding:12px;margin-bottom:16px;font-size:13px;color:#856404;">⚠ ${remoteCount} 条记录的图片存储在其他阅卷平台，如需包含图片请在对应平台导出。</div>` : ''}
    `;
        const type = 'text/html;charset=utf-8';
        const parts = [];
        const writable = fileHandle ? await fileHandle.createWritable() : null;
        const writePart = part => writable ? writable.write(part) : parts.push(part);
        try {
            await writePart(header);
            if (!records.length) await writePart('<div style="color:#aaa;text-align:center;padding:40px;">暂无记录</div>');
            const batchSize = 24;
            for (let offset = 0; offset < records.length; offset += batchSize) {
                const batch = records.slice(offset, offset + batchSize);
                const toLoad = [];
                const images = new Map();
                if (includeImages) {
                    for (const r of batch) {
                        const status = imageStatuses.get(r.id);
                        if (status !== 'local') continue;
                        if (r.imageBase64s?.length) images.set(r.id, r.imageBase64s);
                        else toLoad.push(r.id);
                    }
                }
                const loaded = toLoad.length ? await ImageStore.getMany(toLoad) : new Map();
                const rows = batch.map(r => renderRow(r, images.get(r.id) || loaded.get(r.id) || []));
                await writePart(writable ? rows.join('') : new Blob(rows));
                onProgress?.(offset + batch.length, records.length);
                if (!writable && offset + batch.length < records.length) await new Promise(resolve => setTimeout(resolve, 0));
            }

            await writePart('</body></html>');
            if (writable) await writable.close();
            else this._download(new Blob(parts, { type }), '评阅历史_' + this._fileTimestamp() + '.html', type);
        } catch (error) {
            if (writable) {
                try { await writable.abort(); } catch (_) { /* 写入失败时流可能已关闭。 */ }
            }
            throw error;
        }
    },

    _fileTimestamp() {
        const d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + '_' +
            String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0') + String(d.getSeconds()).padStart(2, '0');
    },

    _download(content, filename, type) {
        // 二进制（Uint8Array）直接入 Blob，不加 BOM、不字符串化
        const isBinary = content instanceof Uint8Array;
        const BOM = (!isBinary && type.includes('csv')) ? '﻿' : '';
        const isBlob = content instanceof Blob;
        const blob = isBlob ? content : new Blob(isBinary ? [content] : [BOM + content], { type });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        try { a.click(); }
        finally {
            if (isBlob) setTimeout(() => URL.revokeObjectURL(url), 30000);
            else URL.revokeObjectURL(url);
        }
    },

    startRegrade(id) {
        const record = this.getById(id);
        if (!record) return;
        this.returnUrl = window.location.pathname + window.location.hash;
        window.aiGradingState.isRegrading = true;
        sessionStorage.setItem('ai-grading-regrade', JSON.stringify({ id, returnUrl: this.returnUrl }));
        window.location.href = record.pageUrl;
    },

    async finishRegrade(id, finalScore, correctionInfo) {
        this.update(id, {
            finalScore,
            isCorrected: correctionInfo.isCorrected,
            correctionReason: correctionInfo.correctionReason,
            status: 'submitted'
        });
        const returnUrl = this.returnUrl;
        window.aiGradingState.isRegrading = false;
        sessionStorage.removeItem('ai-grading-regrade');
        if (returnUrl) {
            showToast('回评完成，返回原页面...');
            setTimeout(() => { window.location.href = returnUrl; }, 1000);
        }
    }
};
HistoryManager.init().catch(e => console.error('[历史] 初始化失败:', e));

// ========== 存储诊断（控制台调用） ==========
(typeof unsafeWindow !== 'undefined' ? unsafeWindow : window).__aiDiag = function() {
    const data = GM_getValue('ai-grading-history');
    const raw = JSON.stringify(data);
    console.log('--- AI批改存储诊断 ---');
    console.log('脚本版本:', SCRIPT_CONFIG.VERSION);
    console.log('原始数据大小:', (raw.length / 1024 / 1024).toFixed(2), 'MB');
    let records;
    try { records = typeof data === 'string' ? JSON.parse(data) : (data || []); } catch (e) { console.warn('⚠️ 导入记录解析失败:', e); records = []; }
    console.log('记录数:', records.length);
    const withBase64 = records.filter(r => r.imageBase64s && r.imageBase64s.length > 0);
    console.log('含imageBase64s的记录:', withBase64.length, '条');
    if (withBase64.length > 0) {
        const b64Size = withBase64.reduce((s, r) => s + JSON.stringify(r.imageBase64s).length, 0);
        console.log('base64数据总量:', (b64Size / 1024 / 1024).toFixed(2), 'MB');
    }
    if (records.length > 0) {
        const sizes = records.map(r => JSON.stringify(r).length);
        console.log('单条记录最大:', Math.max(...sizes), 'bytes');
        console.log('单条记录字段:', Object.keys(records[0]));
    }
    // 导出到剪贴板（不含图片数据）
    const exportData = records.map(r => {
        const { imageBase64s, homework, ...rest } = r;
        return { ...rest, hasImages: !!(imageBase64s && imageBase64s.length > 0), imageSize: imageBase64s ? imageBase64s.length : 0 };
    });
    copy(JSON.stringify(exportData, null, 2));
    console.log('✅ 已复制到剪贴板（不含图片数据，请直接粘贴发送）');
    console.log('---');
};

// ========== 历史面板 UI ==========
function showHistoryPanel() {
    if (typeof activeMultiPaperReview !== 'undefined') activeMultiPaperReview?.suspendForSettings();
    const old = document.getElementById('ai-history-panel');
    if (old) { old.previousElementSibling?.id === 'ai-history-overlay' && old.previousElementSibling.remove(); old.remove(); return; }

    const overlay = document.createElement('div');
    overlay.id = 'ai-history-overlay';
    overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.25);backdrop-filter:blur(6px);z-index:2147483647;';
    getUIRoot().appendChild(overlay);

    const panel = document.createElement('div');
    panel.id = 'ai-history-panel';
    panel.innerHTML = `
        <style>
            #ai-history-panel {
                position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%);
                z-index: 2147483647; width: 920px; max-width: calc(100vw - 32px); height: min(760px, calc(100vh - 48px));
                background: #f7f8fa !important;
                border: 1px solid rgba(18,28,45,0.12); border-radius: 16px;
                box-shadow: 0 28px 80px rgba(18,28,45,0.24), 0 2px 8px rgba(18,28,45,0.08);
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", sans-serif;
                display: flex; flex-direction: column; overflow: hidden;
                animation: hist-panel-in 0.3s cubic-bezier(0.16,1,0.3,1);
                color-scheme: light only; color: #172033 !important;
            }
            @keyframes hist-panel-in { from { transform: translate(-50%, -50%) scale(0.96); opacity: 0; } to { transform: translate(-50%, -50%) scale(1); opacity: 1; } }

            #ai-history-panel, #ai-history-panel * {
                box-sizing: border-box; color: #172033 !important;
            }
            #ai-history-panel .hist-export-btn,
            #ai-history-panel .hist-export-btn *,
            #ai-history-panel .hist-export-fmt.active,
            #ai-history-panel .hist-export-fmt.active *,
            #ai-history-panel .hist-html-img.active,
            #ai-history-panel .hist-html-img.active *,
            #ai-history-panel .hist-pagination button.active,
            #ai-history-panel .hist-pagination button.active * {
                color: #fff !important;
            }
            #ai-history-panel button,
            #ai-history-panel input,
            #ai-history-panel select { font-family: inherit; }
            #ai-history-panel button { height: 32px; border-radius: 6px; cursor: pointer; transition: background 0.18s, border-color 0.18s, color 0.18s, box-shadow 0.18s; }
            #ai-history-panel button:focus-visible,
            #ai-history-panel input:focus-visible,
            #ai-history-panel select:focus-visible { outline: 2px solid rgba(25,118,210,0.28); outline-offset: 1px; }

            #ai-history-panel-inner { display:flex; flex-direction:column; flex:1; min-height:0; overflow:hidden; }
            .hist-header {
                padding: 18px 22px 16px; background: #ffffff;
                border-bottom: 1px solid #e5e8ef; display:flex; justify-content:space-between; align-items:flex-start; gap:16px;
            }
            .hist-title-row { display:flex; align-items:center; gap:10px; margin-bottom:8px; }
            .hist-header h3 { margin:0; font-size:20px; line-height:1.2; font-weight:700; color:#172033 !important; letter-spacing:0; }
            .hist-summary { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
            .hist-storage-item {
                display:flex; align-items:baseline; gap:6px; min-height:28px; padding:5px 9px;
                background:#f3f6fa; border:1px solid #e3e8f0; border-radius:6px; font-size:12px;
            }
            .hist-storage-item .label { color:#667085 !important; }
            .hist-storage-item .value { color:#172033 !important; font-weight:700; }
            .hist-storage-item.warn { border-color:#f0b8b3; background:#fff4f3; }
            .hist-storage-item.warn .value { color:#c2352b !important; }
            .hist-header-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:flex-end; }
            .hist-close-btn {
                width:32px; padding:0; border:1px solid #d8dee8; background:#fff; color:#667085 !important;
                font-size:18px; line-height:1;
            }
            .hist-close-btn:hover { background:#f3f6fa; color:#172033 !important; }

            .hist-toolbar {
                padding:12px 22px; background:#fbfcfe; border-bottom:1px solid #e5e8ef;
                display:flex; gap:10px; align-items:center; flex-wrap:wrap;
            }
            .hist-tools-left, .hist-tools-right { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
            .hist-tools-right { margin-left:auto; justify-content:flex-end; }
            .hist-ghost-btn {
                padding:0 12px; border:1px solid #d8dee8; background:#fff; color:#344054 !important;
                font-size:12px; font-weight:600;
            }
            .hist-ghost-btn:hover { background:#f3f6fa; border-color:#c9d2df; }
            .hist-ghost-btn.danger { color:#c2352b !important; border-color:#efc5c1; }
            .hist-ghost-btn.danger:hover { background:#fff4f3; border-color:#eaa9a2; }
            .hist-export-btn {
                padding:0 14px; background:#172033; color:#fff !important; border:1px solid #172033;
                font-size:12px; font-weight:700;
            }
            .hist-export-btn:hover { background:#0f1726; border-color:#0f1726; }
            .hist-export-group, .hist-html-opts { display:flex; gap:0; align-items:center; }
            .hist-export-fmt, .hist-html-img {
                padding:0 12px; border:1px solid #d8dee8; background:#fff; font-size:12px; font-weight:600; border-radius:0;
                color:#475467 !important;
            }
            .hist-export-fmt:first-child, .hist-html-img:first-child { border-radius:6px 0 0 6px; }
            .hist-export-fmt:last-child, .hist-html-img:last-child { border-radius:0 6px 6px 0; }
            .hist-export-fmt:not(:first-child), .hist-html-img:not(:first-child) { border-left:none; }
            .hist-export-fmt.active, .hist-html-img.active { background:#26354d; color:#fff !important; border-color:#26354d; }
            .hist-img-help-btn {
                display:inline-flex; align-items:center; height:32px; padding:0 10px; border:1px solid #bed4f2; border-radius:6px;
                background:#f1f7ff; color:#2166ad !important; font-size:12px; font-weight:600; cursor:pointer; white-space:nowrap;
            }
            .hist-img-help-btn:hover { background:#e7f1ff; }
            .hist-help-content { padding:0 22px 12px; background:#fbfcfe; border-bottom:1px solid #e5e8ef; }
            .hist-help-box { padding:12px 14px; background:#fff; border:1px solid #dce4ef; border-radius:8px; font-size:13px; line-height:1.7; color:#475467 !important; }
            .hist-help-note { background:#eef7f1; border:1px solid #cfe8d7; border-radius:6px; padding:8px 10px; font-size:12px; color:#287047 !important; }

            .hist-filter-toggle { padding:0 22px; background:#fbfcfe; border-bottom:1px solid #e5e8ef; }
            .hist-filter-toggle button {
                background:transparent; border:none; padding:0; height:38px; color:#667085 !important; font-size:12px;
                font-weight:700; display:flex; align-items:center; gap:6px;
            }
            .hist-filter-toggle button:hover { color:#172033 !important; }
            .hist-filter {
                padding:12px 22px; background:#fff; border-bottom:1px solid #e5e8ef; display:none;
                grid-template-columns: minmax(140px, 1fr) minmax(140px, 1fr) minmax(160px, 1.2fr) auto auto auto;
                gap:10px; align-items:center;
            }
            .hist-filter.open { display:grid; }
            .hist-filter input[type="date"], .hist-filter select, .hist-pagination select, .hist-pagination input {
                height:32px; padding:0 10px; border:1px solid #d8dee8; border-radius:6px; font-size:12px;
                background:#fff; color:#172033 !important; min-width:0;
            }
            .hist-filter button { padding:0 12px; border:1px solid #d8dee8; background:#fff; color:#344054 !important; font-size:12px; font-weight:700; }
            .hist-filter button.primary { background:#eef7f1; color:#287047 !important; border-color:#cfe8d7; }

            .hist-batch-bar {
                padding:10px 22px; border-bottom:1px solid #d6e4f5; display:none; align-items:center; flex-wrap:wrap; gap:8px;
                background:#f1f7ff;
            }
            .hist-batch-bar.open { display:flex; }
            .hist-batch-bar button:disabled { opacity:0.5; cursor:default; }
            .hist-batch-bar .batch-info { font-size:12px; color:#2166ad !important; font-weight:700; margin-right:auto; }
            .hist-item-check { display:none; margin-right:10px; flex-shrink:0; }
            .hist-batch-mode .hist-item-check { display:block; }
            .hist-item-check input { width:16px; height:16px; cursor:pointer; accent-color:#2166ad; }

            .hist-list { flex:1; min-height:0; overflow-y:auto; padding:16px 22px 18px; scrollbar-width:thin; background:#f7f8fa; }
            .hist-list::-webkit-scrollbar { width:8px; }
            .hist-list::-webkit-scrollbar-thumb { background:#c8d0dc; border-radius:8px; border:2px solid #f7f8fa; }
            .hist-item {
                display:grid; grid-template-columns:minmax(0, 1fr) auto; gap:16px; align-items:center;
                padding:14px 16px; background:#fff; border:1px solid #e1e6ef; border-radius:8px; margin-bottom:10px;
                transition:border-color 0.18s, box-shadow 0.18s, transform 0.18s;
            }
            .hist-item:hover { border-color:#cbd5e1; box-shadow:0 8px 22px rgba(18,28,45,0.08); transform:translateY(-1px); }
            .hist-item.marked { border-color:#f0b8b3; background:#fffafa; }
            .hist-item-main { min-width:0; }
            .hist-item-top { display:flex; align-items:center; gap:8px; min-width:0; margin-bottom:8px; }
            .hist-item-time { color:#667085 !important; font-size:12px; font-weight:700; white-space:nowrap; }
            .hist-model-list { display:flex; flex-wrap:wrap; gap:2px 12px; margin:4px 0; font-size:12px; color:var(--fp-muted,#475569); overflow-wrap:anywhere; }
            .hist-model-list span { min-width:0; }
            .hist-item-meta { color:#667085 !important; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
            .hist-item-tags { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:8px; }
            .hist-tag { display:inline-flex; align-items:center; height:20px; padding:0 7px; border-radius:5px; font-size:11px; font-weight:700; }
            .hist-tag.dual { background:#eef7f1; color:#287047 !important; }
            .hist-tag.arbitration { background:#f2edff; color:#6b4bc2 !important; }
            .hist-tag.image-local { background:#eef7f1; color:#287047 !important; }
            .hist-tag.image-remote { background:#fff7e6; color:#9a6700 !important; }
            .hist-tag.marked-tag { background:#fff0ef; color:#c2352b !important; }
            .hist-tag.corrected { background:#eaf2ff; color:#2166ad !important; }
            .hist-item-text {
                color:#344054 !important; font-size:13px; line-height:1.55; margin:0;
                display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
            }
            .hist-item-side { display:flex; align-items:center; gap:14px; }
            .hist-item-score { min-width:92px; text-align:right; color:#172033 !important; }
            .hist-score-label { display:block; color:#667085 !important; font-size:11px; font-weight:700; margin-bottom:2px; }
            .hist-score-value { display:flex; align-items:baseline; justify-content:flex-end; gap:4px; font-size:23px; line-height:1; font-weight:800; color:#172033 !important; }
            .hist-score-unit { font-size:12px; font-weight:700; color:#667085 !important; }
            .hist-score-value .arrow { color:#98a2b3 !important; font-size:14px; align-self:center; }
            .hist-score-value .corrected { color:#2166ad !important; }
            .hist-item-actions { display:flex; flex-direction:column; gap:6px; width:92px; }
            .hist-item-actions button { width:100%; padding:0 10px; border:1px solid #d8dee8; background:#fff; font-size:12px; font-weight:700; color:#344054 !important; }
            .hist-item-actions button.primary { background:#eef7f1; color:#287047 !important; border-color:#cfe8d7; }
            .hist-item-actions button.danger { color:#c2352b !important; border-color:#efc5c1; }
            .hist-item-actions button:hover { background:#f3f6fa; }
            .hist-empty {
                min-height:300px; display:flex; flex-direction:column; justify-content:center; align-items:center;
                text-align:center; color:#667085 !important; font-size:14px;
            }
            .hist-empty strong { color:#172033 !important; font-size:17px; margin-bottom:6px; }

            .hist-pagination {
                margin-top:12px; padding:12px; background:#fff; border:1px solid #e1e6ef; border-radius:8px;
                display:flex; align-items:center; gap:8px; flex-wrap:wrap;
            }
            .hist-pagination button { padding:0 10px; border:1px solid #d8dee8; background:#fff; font-size:12px; min-width:32px; color:#344054 !important; }
            .hist-pagination button:hover:not(:disabled) { background:#f3f6fa; }
            .hist-pagination button:disabled { opacity:0.4; cursor:not-allowed; }
            .hist-pagination button.active { background:#26354d; color:#fff !important; border-color:#26354d; }
            .hist-pagination .page-info { font-size:12px; color:#667085 !important; }
            .hist-pagination .page-jump { display:flex; align-items:center; gap:4px; margin-left:auto; }
            .hist-pagination .page-jump input { width:52px; text-align:center; }

            @media (max-width: 760px) {
                #ai-history-panel { width:calc(100vw - 16px); max-width:calc(100vw - 16px); height:calc(100vh - 16px); }
                .hist-header { flex-direction:column; align-items:stretch; padding:16px; }
                .hist-header-actions, .hist-tools-right { justify-content:flex-start; margin-left:0; }
                .hist-toolbar, .hist-filter-toggle, .hist-batch-bar, .hist-list { padding-left:16px; padding-right:16px; }
                .hist-filter { grid-template-columns:1fr; padding-left:16px; padding-right:16px; }
                .hist-item { grid-template-columns:1fr; gap:12px; }
                .hist-item-side { justify-content:space-between; align-items:flex-end; }
                .hist-item-actions { flex-direction:row; width:auto; }
                .hist-item-actions button { width:auto; }
                .hist-pagination .page-jump { margin-left:0; }
            }
        </style>
        <div id="ai-history-panel-inner">
            <div class="hist-header">
                <div>
                    <div class="hist-title-row">
                        <h3>评阅历史</h3>
                    </div>
                    <div class="hist-summary" id="hist-storage">
                        <div class="hist-storage-item"><span class="label">记录</span><span class="value" id="hist-storage-count">--</span></div>
                        <div class="hist-storage-item"><span class="label">记录占用</span><span class="value" id="hist-storage-db">--</span></div>
                        <div class="hist-storage-item"><span class="label">图片缓存</span><span class="value" id="hist-storage-img">--</span></div>
                        <div class="hist-storage-item"><span class="label">当前视图</span><span class="value" id="hist-count">共 ${HistoryManager.records.length} 条</span></div>
                    </div>
                </div>
                <div class="hist-header-actions">
                    <button class="hist-ghost-btn" id="hist-clear-images">清理图片</button>
                    <button class="hist-ghost-btn danger" id="hist-clear-old">清理30天前</button>
                    <button class="hist-ghost-btn danger" id="hist-clear-all">清空全部</button>
                    <button class="hist-close-btn" id="hist-close" title="关闭">&times;</button>
                </div>
            </div>
            <div class="hist-toolbar">
                <div class="hist-tools-left">
                    <button class="hist-ghost-btn" id="hist-batch-toggle">批量管理</button>
                    <div class="hist-export-group">
                        <button class="hist-export-fmt active" data-fmt="json">JSON</button>
                        <button class="hist-export-fmt" data-fmt="csv">CSV</button>
                        <button class="hist-export-fmt" data-fmt="html">HTML</button>
                        <button class="hist-export-fmt" data-fmt="zip">材料包ZIP</button>
                    </div>
                </div>
                <div class="hist-tools-right">
                    <div class="hist-html-opts" id="hist-html-opts" style="display:none;">
                        <button class="hist-html-img active" data-img="with" aria-pressed="true">有图</button>
                        <button class="hist-html-img" data-img="without" aria-pressed="false">无图</button>
                        <button type="button" id="hist-img-help" class="hist-img-help-btn" aria-controls="hist-img-help-content" aria-expanded="false">图片说明</button>
                    </div>
                    <button class="hist-export-btn" id="hist-export-btn">导出当前视图</button>
                </div>
            </div>
            <div id="hist-img-help-content" class="hist-help-content" style="display:none;">
                <div class="hist-help-box">
                    <div style="margin-bottom:8px;">图片存储在浏览器中，按网站域名隔离。在智学网保存的图片，只能在智学网页面导出。</div>
                    <div style="margin-bottom:6px;"><span style="color:#34A853;font-weight:500;">● 有图可导出</span> — 图片在当前网站，可直接导出</div>
                    <div style="margin-bottom:6px;"><span style="color:#856404;font-weight:500;">● 有图·无法导出</span> — 图片在其他网站，需切换到对应网站导出</div>
                    <div style="margin-bottom:8px;"><span style="color:#86868b;font-weight:500;">● 无图</span> — 未保存图片</div>
                    <div class="hist-help-note">此选项影响 HTML 和材料包ZIP 导出中的图片，不影响文本内容。CSV 和 JSON 导出不受影响。</div>
                </div>
            </div>
            <div class="hist-batch-bar" id="hist-batch-bar">
                <span class="batch-info" id="hist-batch-info">已选 0 条</span>
                <button class="hist-ghost-btn" id="hist-batch-select-all">全选本页</button>
                <button class="hist-ghost-btn" id="hist-batch-deselect">取消选择</button>
                <button class="hist-ghost-btn" id="hist-batch-export" disabled>导出选中</button>
                <button class="hist-ghost-btn danger" id="hist-batch-delete">删除选中</button>
            </div>
            <div class="hist-filter-toggle">
                <button id="hist-filter-toggle-btn"><svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M2 4h12M4 8h8M6 12h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg> 筛选条件</button>
            </div>
            <div class="hist-filter" id="hist-filter">
                <input type="date" id="hist-filter-start" title="开始日期">
                <span style="color:#aaa;font-size:12px;">~</span>
                <input type="date" id="hist-filter-end" title="结束日期">
                <select id="hist-filter-preset"><option value="">全部方案</option></select>
                <select id="hist-filter-status" aria-label="标记状态"><option value="">全部状态</option><option value="review">待复核</option><option value="marked">仅已标记·待回评</option><option value="submitted">仅未标记</option></select>
                <div id="hist-filter-images-wrap" style="display:none;"><select id="hist-filter-images"><option value="">全部图片</option><option value="local">有图可导出</option><option value="remote">有图·无法导出</option><option value="none">无图</option></select></div>
                <button class="primary" id="hist-filter-apply">筛选</button>
                <button id="hist-filter-reset">重置</button>
            </div>
            <div class="hist-list" id="hist-list"></div>
        </div>
    `;
    getUIRoot().appendChild(panel);
    const homeworkScope = typeof HomeworkAnalysis !== 'undefined' ? HomeworkAnalysis.current()?.scope : null;
    if (homeworkScope) HomeworkAnalysis.mountHistory(panel);

    let filterState = { startDate: '', endDate: '', presetName: '' };
    let paginationState = { page: 1, pageSize: 20 };
    let currentFilteredRecords = HistoryManager.records; // 当前筛选结果缓存，供分页和导出共用

    const presetSelect = document.getElementById('hist-filter-preset');
    const presetNames = [...new Set(HistoryManager.records.map(r => r.presetName).filter(Boolean))];
    presetNames.forEach(name => {
        const opt = document.createElement('option');
        opt.value = name; opt.textContent = name;
        presetSelect.appendChild(opt);
    });

    function getFilteredRecords() {
        return HistoryManager.records.filter(r => {
            if (filterState.presetName && r.presetName !== filterState.presetName) return false;
            if (filterState.markStatus) {
                const st = r.status || 'submitted';
                if (filterState.markStatus === 'review' ? r.reviewStatus !== 'pending' : st !== filterState.markStatus) return false;
            }
            if (filterState.startDate) {
                if (r.timestamp < new Date(filterState.startDate).getTime()) return false;
            }
            if (filterState.endDate) {
                if (r.timestamp > new Date(filterState.endDate).getTime() + 86400000) return false;
            }
            if (filterState.imageStatus) {
                const status = ImageStore.getImageStatus(r.id).status;
                if (status !== filterState.imageStatus) return false;
            }
            return true;
        });
    }

    function updateCount(filtered) {
        const el = document.getElementById('hist-count');
        if (!el) return;
        const total = HistoryManager.records.length;
        const filteredCount = filtered.length;
        const totalPages = Math.max(1, Math.ceil(filteredCount / paginationState.pageSize));
        const prefix = filteredCount === total ? `共 ${total} 条` : `筛选结果 ${filteredCount} / 共 ${total} 条`;
        el.textContent = filteredCount <= paginationState.pageSize
            ? prefix
            : `${prefix} · 第 ${paginationState.page}/${totalPages} 页`;
    }

    const close = () => { overlay.remove(); panel.remove(); };
    overlay.onclick = close;
    document.getElementById('hist-close').onclick = close;

    // 筛选折叠
    document.getElementById('hist-filter-toggle-btn').onclick = () => {
        document.getElementById('hist-filter').classList.toggle('open');
    };

    document.getElementById('hist-filter-apply').onclick = () => {
        filterState.startDate = document.getElementById('hist-filter-start').value;
        filterState.endDate = document.getElementById('hist-filter-end').value;
        filterState.presetName = presetSelect.value;
        filterState.markStatus = document.getElementById('hist-filter-status').value;
        filterState.imageStatus = document.getElementById('hist-filter-images').value;
        currentFilteredRecords = getFilteredRecords();
        paginationState.page = 1;
        updateCount(currentFilteredRecords);
        renderList(currentFilteredRecords);
    };
    document.getElementById('hist-filter-reset').onclick = () => {
        filterState = { startDate: '', endDate: '', presetName: '', markStatus: '', imageStatus: '' };
        document.getElementById('hist-filter-start').value = '';
        document.getElementById('hist-filter-end').value = '';
        presetSelect.value = '';
        document.getElementById('hist-filter-status').value = '';
        document.getElementById('hist-filter-images').value = '';
        currentFilteredRecords = HistoryManager.records;
        paginationState.page = 1;
        updateCount(currentFilteredRecords);
        renderList(currentFilteredRecords);
    };

    // 导出功能：格式选择器 + 图片选项（HTML / 材料包ZIP 共用）
    let exportFormat = 'json';
    let imageOption = 'with';

    function isImageAwareFormat() {
        return exportFormat === 'html' || exportFormat === 'zip';
    }

    function updateImageFilterVisibility() {
        const show = isImageAwareFormat() && imageOption === 'with';
        const wrap = document.getElementById('hist-filter-images-wrap');
        if (wrap) wrap.style.display = show ? 'block' : 'none';
        if (!show) {
            filterState.imageStatus = '';
            document.getElementById('hist-filter-images').value = '';
        }
    }

    panel.querySelectorAll('.hist-export-fmt').forEach(btn => {
        btn.onclick = () => {
            panel.querySelectorAll('.hist-export-fmt').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            exportFormat = btn.dataset.fmt;
            panel.querySelector('#hist-html-opts').style.display = isImageAwareFormat() ? 'flex' : 'none';
            if (!isImageAwareFormat()) setImageHelpOpen(false);
            updateImageFilterVisibility();
            currentFilteredRecords = getFilteredRecords();
            updateCount(currentFilteredRecords);
            renderList(currentFilteredRecords);
        };
    });

    panel.querySelectorAll('.hist-html-img').forEach(btn => {
        btn.onclick = () => {
            panel.querySelectorAll('.hist-html-img').forEach(item => {
                item.classList.toggle('active', item === btn);
                item.setAttribute('aria-pressed', String(item === btn));
            });
            imageOption = btn.dataset.img;
            if (imageOption === 'without') setImageHelpOpen(false);
            updateImageFilterVisibility();
            currentFilteredRecords = getFilteredRecords();
            updateCount(currentFilteredRecords);
            renderList(currentFilteredRecords);
        };
    });

    const imageHelpButton = panel.querySelector('#hist-img-help');
    const imageHelp = panel.querySelector('#hist-img-help-content');

    function setImageHelpOpen(open) {
        imageHelp.style.display = open ? 'block' : 'none';
        imageHelpButton.setAttribute('aria-expanded', String(open));
    }

    imageHelpButton.addEventListener('click', () => setImageHelpOpen(imageHelp.style.display === 'none'));

    panel.querySelector('#hist-export-btn').onclick = () => exportRecords(getFilteredRecords());

    async function exportRecords(records) {
        if (HistoryManager.htmlExportInProgress) return;
        const format = exportFormat;
        const includeImages = imageOption === 'with';
        const startedAt = Date.now();
        const exportRun = {};
        const diagnostic = typeof DiagnosticLog === 'undefined' ? undefined : DiagnosticLog;
        let recordCount = 0;
        let processed = 0;
        let nextProgressReport = 500;
        HistoryManager.htmlExportInProgress = true;
        let dialog;
        try {
            recordCount = records.length;
            const imageBytes = format === 'html' && includeImages ? records.reduce((total, record) => {
                const image = ImageStore.getImageStatus(record.id);
                return total + (image.status === 'local' && Number.isFinite(image.size) ? image.size : 0);
            }, 0) : 0;
            const saveDirectly = imageBytes >= 128 * 1024 * 1024 && typeof window.showSaveFilePicker === 'function';
            diagnostic?.grading('history-export-started', exportRun, {
                format, includeImages, recordCount, imageBytes, saveDirectly,
            }, { persist: true });
            let fileHandle;
            if (saveDirectly) {
                try {
                    fileHandle = await window.showSaveFilePicker({
                        suggestedName: '评阅历史_' + HistoryManager._fileTimestamp() + '.html',
                        types: [{ description: 'HTML', accept: { 'text/html': ['.html'] } }],
                    });
                } catch (error) {
                    if (error?.name === 'AbortError') {
                        diagnostic?.grading('history-export-finished', exportRun, { format, outcome: 'cancelled' }, { persist: true });
                        showToast('已取消导出');
                        return;
                    }
                    if (error?.name !== 'SecurityError' && error?.name !== 'NotSupportedError') throw error;
                    diagnostic?.grading('history-export-picker-unavailable', exportRun, { format }, { error });
                }
            }
            dialog = document.createElement('dialog');
            dialog.style.cssText = 'box-sizing:border-box;width:min(360px,calc(100% - 32px));padding:22px;border:1px solid #dce3ed;border-radius:12px;color:#172033;background:#fff;color-scheme:light only;font:inherit;';
            dialog.setAttribute('aria-labelledby', 'hist-export-progress-title');
            dialog.innerHTML = `
                <h2 id="hist-export-progress-title" style="margin:0 0 12px;font-size:17px;">正在导出评阅历史</h2>
                <p role="status" style="margin:0 0 10px;font-size:14px;"></p>
                <progress aria-label="导出进度" style="display:block;width:100%;"></progress>
            `;
            dialog.addEventListener('cancel', event => event.preventDefault());
            const status = dialog.querySelector('[role="status"]');
            const progress = dialog.querySelector('progress');
            const yieldToPaint = () => new Promise(resolve => setTimeout(resolve, 50));
            status.textContent = `正在生成文件 · 共 ${recordCount} 条`;
            getUIRoot().appendChild(dialog);
            dialog.showModal();
            await yieldToPaint();
            const options = {
                includeImages,
                fileHandle,
                onProgress(done, total) {
                    processed = done;
                    if (done >= nextProgressReport || done === total) {
                        nextProgressReport = done + 500;
                        diagnostic?.grading('history-export-progress', exportRun, { processed, total }, { persist: true });
                    }
                    if (done === total || done % 10 === 0 || format === 'html') {
                        status.textContent = `正在整理记录 · ${done} / ${total} 条`;
                        progress.max = total || 1;
                        progress.value = done;
                    }
                },
            };
            if (format === 'html') await HistoryManager.exportHTML(records, options);
            else if (format === 'zip') await HistoryManager.exportMaterialsPackage(records, options);
            else if (format === 'csv') HistoryManager.exportCSV(records);
            else HistoryManager.exportJSON(records);

            diagnostic?.grading('history-export-finished', exportRun, {
                format, includeImages, recordCount, elapsedMs: Date.now() - startedAt,
                outcome: fileHandle ? 'saved' : 'download-started',
            });
            showToast(fileHandle ? '已保存评阅历史' : '已开始下载评阅历史');
        } catch (error) {
            diagnostic?.grading('history-export-finished', exportRun, {
                format, includeImages, recordCount, processed, elapsedMs: Date.now() - startedAt, outcome: 'failed',
            }, { error, persist: true });
            console.error('导出评阅历史失败', error);
            showToast('评阅历史导出失败，请减少导出的记录后重试');
        } finally {
            HistoryManager.htmlExportInProgress = false;
            dialog?.close();
            dialog?.remove();
        }
    }

    // 批量管理
    const selectedIds = new Set();
    const batchBar = document.getElementById('hist-batch-bar');
    const batchExport = document.getElementById('hist-batch-export');
    batchExport.onclick = () => {
        const records = HistoryManager.records.filter(record => selectedIds.has(record.id));
        if (records.length) return exportRecords(records);
    };
    const listContainer = document.getElementById('ai-history-panel-inner');

    function updateBatchInfo() {
        const info = document.getElementById('hist-batch-info');
        if (info) info.textContent = `已选 ${selectedIds.size} 条`;
        batchExport.disabled = selectedIds.size === 0;
    }

    document.getElementById('hist-batch-toggle').onclick = () => {
        const isOpen = batchBar.classList.toggle('open');
        listContainer.classList.toggle('hist-batch-mode', isOpen);
        if (!isOpen) {
            listContainer.querySelectorAll('.hist-item-check input:checked').forEach(cb => { cb.checked = false; });
            selectedIds.clear();
            updateBatchInfo();
        }
    };

    document.getElementById('hist-batch-select-all').onclick = () => {
        // 全选当前页
        listContainer.querySelectorAll('.hist-item-check input').forEach(cb => {
            cb.checked = true;
            selectedIds.add(cb.dataset.id);
        });
        updateBatchInfo();
    };

    document.getElementById('hist-batch-deselect').onclick = () => {
        listContainer.querySelectorAll('.hist-item-check input').forEach(cb => {
            cb.checked = false;
        });
        selectedIds.clear();
        updateBatchInfo();
    };

    document.getElementById('hist-batch-delete').onclick = async () => {
        if (selectedIds.size === 0) { showToast('请先选择要删除的记录'); return; }
        if (HistoryManager._readReviewRecords().some(r => selectedIds.has(r.id) && r.reviewStatus === 'pending')) { showToast('请先完成选中记录的复核，再删除记录'); return; }
        if (await showConfirmModal(`确定要删除选中的 ${selectedIds.size} 条记录吗？`)) {
            if (HistoryManager._readReviewRecords().some(r => selectedIds.has(r.id) && r.reviewStatus === 'pending')) { showToast('请先完成选中记录的复核，再删除记录'); return; }
            if (!await HistoryManager.removeRecords(selectedIds)) return;
            for (const id of selectedIds) {
                if (!HistoryManager.getById(id)) await ImageStore.delete(id).catch(() => {});
            }
            selectedIds.clear();
            updateBatchInfo();
            currentFilteredRecords = getFilteredRecords();
            // 如果当前页已空且不在第一页，回退一页
            const totalPagesAfter = Math.max(1, Math.ceil(currentFilteredRecords.length / paginationState.pageSize));
            if (paginationState.page > totalPagesAfter) paginationState.page = totalPagesAfter;
            updateCount(currentFilteredRecords);
            renderList(currentFilteredRecords);
            loadStorageInfo();
            showToast('已删除选中记录');
        }
    };

    // 存储信息加载
    async function loadStorageInfo() {
        const dbKB = (historyMessageBytes(GM_getValue('ai-grading-history', '')) + historyBackupBytes()) / 1024;
        const countEl = document.getElementById('hist-storage-count');
        const dbEl = document.getElementById('hist-storage-db');
        const imgEl = document.getElementById('hist-storage-img');
        if (countEl) countEl.textContent = `${HistoryManager.records.length} 条`;
        if (dbEl) {
            dbEl.textContent = dbKB > 1024 ? `${(dbKB / 1024).toFixed(1)} MB` : `${dbKB.toFixed(1)} KB`;
            dbEl.closest('.hist-storage-item')?.classList.toggle('warn', dbKB * 1024 >= HISTORY_STORAGE_BUDGET * 0.8);
        }
        try {
            const imgInfo = await ImageStore.getSize();
            if (imgEl) {
                const imgBytes = imgInfo.totalBytes || 0;
                const imgMB = (imgBytes / 1024 / 1024).toFixed(1);
                const imgGB = (imgBytes / 1024 / 1024 / 1024).toFixed(2);
                if (imgBytes > 1024 * 1024 * 1024) {
                    imgEl.textContent = `${imgGB} GB`;
                } else {
                    imgEl.textContent = `${imgMB} MB`;
                }
            }
        } catch (e) {
            if (imgEl) imgEl.textContent = '未知';
        }
    }
    loadStorageInfo();

    // 清理图片缓存
    document.getElementById('hist-clear-images').onclick = async () => {
        if (HistoryManager.getPendingReviewCount() > 0) { showToast('请先完成待复核记录，再清理图片'); return; }
        if (await showConfirmModal('确定要清理所有图片缓存吗？历史记录保留，但导出HTML时将无法嵌入图片。')) {
            if (HistoryManager.getPendingReviewCount() > 0) { showToast('请先完成待复核记录，再清理图片'); return; }
            await ImageStore.clear().catch(() => {});
            loadStorageInfo();
            showToast('图片缓存已清理');
        }
    };

    // 清理30天前记录
    document.getElementById('hist-clear-old').onclick = async () => {
        const cutoff = Date.now() - 30 * 86400000;
        const oldRecords = HistoryManager.records.filter(r => r.timestamp < cutoff && r.reviewStatus !== 'pending');
        if (oldRecords.length === 0) {
            showToast('没有30天前的记录');
            return;
        }
        if (await showConfirmModal(`确定要删除 ${oldRecords.length} 条30天前的记录吗？`)) {
            if (!await HistoryManager.removeRecords(new Set(oldRecords.map(record => record.id)))) return;
            for (const record of oldRecords) {
                if (!HistoryManager.getById(record.id)) await ImageStore.delete(record.id).catch(() => {});
            }
            currentFilteredRecords = getFilteredRecords();
            const totalPagesAfter = Math.max(1, Math.ceil(currentFilteredRecords.length / paginationState.pageSize));
            if (paginationState.page > totalPagesAfter) paginationState.page = totalPagesAfter;
            updateCount(currentFilteredRecords);
            renderList(currentFilteredRecords);
            loadStorageInfo();
            showToast(`已清理 ${oldRecords.length} 条旧记录`);
        }
    };

    // 清空全部
    document.getElementById('hist-clear-all').onclick = async () => {
        if (HistoryManager.getPendingReviewCount() > 0) { showToast('请先完成待复核记录，再清空历史'); return; }
        if (await showConfirmModal('确定要清空所有评阅历史和图片缓存吗？此操作不可撤销。')) {
            if (HistoryManager.getPendingReviewCount() > 0) { showToast('请先完成待复核记录，再清空历史'); return; }
            const ids = new Set([...HistoryManager.records, ...HistoryManager._readReviewRecords()].map(record => record.id));
            if (!await HistoryManager.removeRecords(ids)) return;
            await ImageStore.clear().catch(() => {});
            currentFilteredRecords = [];
            paginationState.page = 1;
            updateCount([]);
            renderList([]);
            loadStorageInfo();
        }
    };

    function renderList(records) {
        const listEl = document.getElementById('hist-list');
        if (!listEl) return;
        if (!records || records.length === 0) {
            listEl.innerHTML = '<div class="hist-empty"><strong>暂无评阅记录</strong><span>完成一次批改后，这里会显示可筛选、可导出的历史记录。</span></div>';
            return;
        }

        // 分页切片
        const { page, pageSize } = paginationState;
        const totalPages = Math.max(1, Math.ceil(records.length / pageSize));
        const safePage = Math.min(Math.max(1, page), totalPages);
        paginationState.page = safePage;
        const startIdx = (safePage - 1) * pageSize;
        const pageRecords = records.slice(startIdx, startIdx + pageSize);

        const escapeHtml = (text) => String(text ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');

        // 渲染当前页记录
        listEl.innerHTML = pageRecords.map(r => {
            const sources = r.dualEval
                ? [[r.dualEval.modelA, 'A'], [r.dualEval.modelB, 'B'], [r.dualEval.arbitrationModel, '仲裁']]
                : [[r.gradingModel, '']];
            const modelSummary = sources.flatMap(([identity, label]) => {
                const target = formatGradingModel(identity);
                return target ? [`<span>${label ? label + ' · ' : ''}${escHistDeep(target)}</span>`] : [];
            }).join('');
            r = escHistDeep(r); // #299 渲染点转义（含存量记录）
            const time = new Date(r.timestamp).toLocaleString('zh-CN');
            const modeLabel = { normal: '普通', unattended: '无人', trial: '试改' }[r.gradingMode] || r.gradingMode;
            const scoreHtml = r.isCorrected
                ? `<span>${r.aiScore}</span><span class="arrow">&rarr;</span><span class="corrected">${r.finalScore}</span>`
                : `<span>${historyScoreText(r)}</span>`;
            const markedTag = r.reviewStatus === 'pending' ? '<span class="hist-tag marked-tag">待复核</span>'
                : r.status === 'marked' ? '<span class="hist-tag marked-tag">待回评</span>' : '';
            const correctedTag = r.isCorrected ? '<span class="hist-tag corrected">已纠错</span>' : '';
            const dualTag = r.dualEval ? `<span class="hist-tag ${r.dualEval.result === 'arbitration' ? 'arbitration' : 'dual'}">双评</span>` : '';
            const diligenceTag = r.diligenceBonus && r.diligenceBonus > 0 ? `<span class="hist-tag" style="color:#34A853;background:rgba(52,168,83,0.08);border-color:rgba(52,168,83,0.15);">+${r.diligenceBonus}勤勉</span>` : '';
            const showImageTag = isImageAwareFormat() && imageOption === 'with';
            const imgStatus = showImageTag ? ImageStore.getImageStatus(r.id) : null;
            const imageTag = showImageTag
                ? (imgStatus.status === 'local'
                    ? '<span class="hist-tag image-local">有图可导出</span>'
                    : imgStatus.status === 'remote'
                    ? '<span class="hist-tag image-remote">有图·无法导出</span>'
                    : '')
                : '';
            const answerText = getGradingOutputText(r.studentAnswer, r, '识别答案', '未能识别答案');
            const answerPreview = answerText.length > 110 ? `${answerText.slice(0, 110)}...` : answerText;
            const presetName = r.presetName || '未命名方案';
            return `
                <div class="hist-item ${r.status === 'marked' ? 'marked' : ''}" data-id="${r.id}">
                    <div class="hist-item-main">
                        <div class="hist-item-top">
                            <label class="hist-item-check"><input type="checkbox" data-id="${r.id}" ${selectedIds.has(r.id) ? 'checked' : ''}></label>
                            <span class="hist-item-time">${time}</span>
                            <span class="hist-item-meta">${presetName} · ${modeLabel}模式</span>
                        </div>
                        ${homeworkScope && r.homework?.scope === escHistDeep(homeworkScope) && r.homework.studentName
                            ? `<p class="hist-item-text">${r.homework.className} · ${r.homework.studentName} · ${r.homework.question}</p>` : ''}
                        ${modelSummary ? `<div class="hist-model-list">${modelSummary}</div>` : ''}
                        <p class="hist-item-text">答案：${answerPreview}</p>
                        <div class="hist-item-tags">${dualTag}${diligenceTag}${imageTag}${markedTag}${correctedTag}</div>
                    </div>
                    <div class="hist-item-side">
                        <div class="hist-item-score">
                            <span class="hist-score-label">${r.isCorrected ? '分数修正' : '最终分数'}</span>
                            <span class="hist-score-value">${scoreHtml}${typeof r.finalScore === 'number' ? '<span class="hist-score-unit">分</span>' : ''}</span>
                        </div>
                        <div class="hist-item-actions">
                            <button class="hist-detail-btn primary" data-id="${r.id}">详情</button>
                            ${r.reviewKey ? `<button class="hist-review-btn" data-id="${r.id}" style="min-height:44px;">${r.reviewStatus === 'pending' ? '完成复核' : '标为待复核'}</button>`
                                : r.status !== 'marked' ? `<button class="hist-mark-btn danger" data-id="${r.id}">标记</button>` : ''}
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        // 渲染分页控件
        if (records.length > pageSize) {
            const rangeStart = startIdx + 1;
            const rangeEnd = Math.min(startIdx + pageSize, records.length);
            // 页码按钮：最多显示 5 个页码
            let pageButtons = '';
            let pStart = Math.max(1, safePage - 2);
            let pEnd = Math.min(totalPages, pStart + 4);
            if (pEnd - pStart < 4) pStart = Math.max(1, pEnd - 4);
            for (let p = pStart; p <= pEnd; p++) {
                pageButtons += `<button class="hist-page-btn${p === safePage ? ' active' : ''}" data-page="${p}">${p}</button>`;
            }
            listEl.innerHTML += `
                <div class="hist-pagination">
                    <button class="hist-page-btn" data-page="1" ${safePage <= 1 ? 'disabled' : ''} title="首页">&laquo;</button>
                    <button class="hist-page-btn" data-page="${safePage - 1}" ${safePage <= 1 ? 'disabled' : ''} title="上一页">&lsaquo;</button>
                    ${pageButtons}
                    <button class="hist-page-btn" data-page="${safePage + 1}" ${safePage >= totalPages ? 'disabled' : ''} title="下一页">&rsaquo;</button>
                    <button class="hist-page-btn" data-page="${totalPages}" ${safePage >= totalPages ? 'disabled' : ''} title="末页">&raquo;</button>
                    <span class="page-info">${rangeStart}-${rangeEnd} / ${records.length}</span>
                    <select class="hist-page-size" title="每页条数">
                        <option value="10"${pageSize === 10 ? ' selected' : ''}>10条/页</option>
                        <option value="20"${pageSize === 20 ? ' selected' : ''}>20条/页</option>
                        <option value="50"${pageSize === 50 ? ' selected' : ''}>50条/页</option>
                        <option value="100"${pageSize === 100 ? ' selected' : ''}>100条/页</option>
                    </select>
                    <div class="page-jump">
                        <span class="page-info">跳至</span>
                        <input type="number" class="hist-page-jump" min="1" max="${totalPages}" value="${safePage}">
                    </div>
                </div>
            `;
        }

        // 事件绑定：记录详情/标记
        listEl.querySelectorAll('.hist-detail-btn').forEach(btn => {
            btn.onclick = () => showHistoryDetail(HistoryManager.getById(btn.dataset.id));
        });
        listEl.querySelectorAll('.hist-mark-btn').forEach(btn => {
            btn.onclick = async () => {
                if (!await HistoryManager.markIncorrect(btn.dataset.id)) return;
                currentFilteredRecords = getFilteredRecords();
                renderList(currentFilteredRecords);
                showToast('已标记为不正确');
            };
        });
        listEl.querySelectorAll('.hist-review-btn').forEach(btn => {
            btn.onclick = () => {
                try {
                    const pending = HistoryManager.getById(btn.dataset.id)?.reviewStatus === 'pending';
                    HistoryManager.markReviewed(btn.dataset.id, pending);
                    currentFilteredRecords = getFilteredRecords();
                    updateCount(currentFilteredRecords); renderList(currentFilteredRecords);
                    showToast(pending ? '已完成复核' : '已标为待复核');
                } catch (error) { showToast(error.message); }
            };
        });
        // 事件绑定：checkbox
        listEl.querySelectorAll('.hist-item-check input').forEach(cb => {
            cb.onchange = () => {
                if (cb.checked) selectedIds.add(cb.dataset.id);
                else selectedIds.delete(cb.dataset.id);
                updateBatchInfo();
            };
        });
        // 事件绑定：分页按钮
        listEl.querySelectorAll('.hist-page-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const p = parseInt(btn.dataset.page);
                if (!isNaN(p) && p >= 1 && p <= totalPages) {
                    paginationState.page = p;
                    renderList(records);
                    updateCount(records);
                    listEl.scrollTop = 0;
                }
            });
        });
        // 事件绑定：每页条数
        const pageSizeSelect = listEl.querySelector('.hist-page-size');
        if (pageSizeSelect) {
            pageSizeSelect.addEventListener('change', () => {
                paginationState.pageSize = parseInt(pageSizeSelect.value) || 20;
                paginationState.page = 1;
                renderList(currentFilteredRecords);
                updateCount(currentFilteredRecords);
            });
        }
        // 事件绑定：页码跳转
        const jumpInput = listEl.querySelector('.hist-page-jump');
        if (jumpInput) {
            jumpInput.addEventListener('keydown', e => {
                if (e.key === 'Enter') {
                    const p = parseInt(jumpInput.value);
                    if (!isNaN(p) && p >= 1 && p <= totalPages) {
                        paginationState.page = p;
                        renderList(records);
                        updateCount(records);
                        listEl.scrollTop = 0;
                    }
                }
            });
        }
    }

    currentFilteredRecords = HistoryManager.records;
    renderList(currentFilteredRecords);
}

// ========== 历史详情（右侧抽屉） ==========
function showHistoryDetail(record) {
    if (!record) return;
    document.getElementById('ai-history-detail')?.remove();
    document.getElementById('ai-history-detail-drawer')?.remove();

    const drawerOverlay = document.createElement('div');
    drawerOverlay.id = 'ai-history-detail';
    drawerOverlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.2);z-index:2147483647;opacity:0;transition:opacity 0.25s;';

    const drawer = document.createElement('div');
    drawer.id = 'ai-history-detail-drawer';
    drawer.style.cssText = `
        position:fixed;top:0;right:0;width:480px;max-width:94vw;height:100vh;color-scheme:light only;color:#172033;
        background:rgba(255,255,255,0.96);backdrop-filter:blur(32px) saturate(180%);
        border-left:1px solid rgba(0,0,0,0.06);
        box-shadow:-8px 0 40px rgba(0,0,0,0.08);
        z-index:2147483647;display:flex;flex-direction:column;
        font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","Inter",sans-serif;
        transform:translateX(100%);transition:transform 0.3s cubic-bezier(0.16,1,0.3,1);
        overflow:hidden;
    `;

    const modelText = value => {
        const target = formatGradingModel(value);
        return target ? `<div style="color:var(--fp-muted,#475569);font-size:12px;margin:4px 0 8px;overflow-wrap:anywhere;">${escHistDeep(target)}</div>` : '';
    };
    const models = record.dualEval ? {
        a: modelText(record.dualEval.modelA), b: modelText(record.dualEval.modelB),
        arbitration: modelText(record.dualEval.arbitrationModel)
    } : { grading: modelText(record.gradingModel) };
    record = escHistDeep(record); // #299 渲染点转义（含存量记录，数据层保持原样）
    const time = new Date(record.timestamp).toLocaleString('zh-CN');
    const modeLabel = { normal: '普通', unattended: '无人', trial: '试改' }[record.gradingMode] || record.gradingMode;
    // 批改节奏用时（脚本测量：开始处理 → 提交，含随机延迟）
    const durSec = (record.durationMs !== null && record.durationMs !== undefined) ? (record.durationMs / 1000).toFixed(1) : null;
    const delaySec = (record.pacingDelayMs) ? (record.pacingDelayMs / 1000).toFixed(1) : null;
    const durationCell = durSec !== null
        ? `<div><div style="font-size:11px;color:#86868b;text-transform:uppercase;font-weight:600;letter-spacing:0.5px;margin-bottom:4px;">用时</div><div style="font-size:13px;">${durSec}s${delaySec !== null ? ` <span style="color:#0f7b6c;font-size:11px;">(延迟 ${delaySec}s)</span>` : ''}<div style="font-size:10px;color:#999;margin-top:2px;">脚本测量，与平台记录可能差 1~2 秒</div></div></div>`
        : '';

    drawer.innerHTML = `
        <div style="padding:18px 24px 14px;border-bottom:1px solid rgba(0,0,0,0.06);display:flex;justify-content:space-between;align-items:center;flex-shrink:0;">
            <span style="font-size:15px;font-weight:600;color:#1d1d1f;">评阅详情</span>
            <button style="background:none;border:none;font-size:18px;cursor:pointer;color:#666;padding:4px 8px;border-radius:6px;transition:all 0.2s;" id="detail-close">&times;</button>
        </div>
        <div style="flex:1;overflow-y:auto;padding:20px 24px;scrollbar-width:thin;">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:16px;">
                <div><div style="font-size:11px;color:#86868b;text-transform:uppercase;font-weight:600;letter-spacing:0.5px;margin-bottom:4px;">时间</div><div style="font-size:13px;">${time}</div></div>
                <div><div style="font-size:11px;color:#86868b;text-transform:uppercase;font-weight:600;letter-spacing:0.5px;margin-bottom:4px;">方案 / 模式</div><div style="font-size:13px;">${record.presetName} &middot; ${modeLabel}</div></div>
                ${durationCell}
                ${record.homework?.studentName && typeof HomeworkAnalysis !== 'undefined' && record.homework.scope === escHistDeep(HomeworkAnalysis.current()?.scope)
                    ? `<div>${record.homework.className} · ${record.homework.studentName} · ${record.homework.question}</div>` : ''}
                <div><div style="font-size:11px;color:#86868b;text-transform:uppercase;font-weight:600;letter-spacing:0.5px;margin-bottom:4px;">${record.reviewKey ? '模型参考分（待核对）' : 'AI评分'}</div><div style="font-size:28px;font-weight:700;letter-spacing:-1px;">${record.aiScore}</div></div>
                <div><div style="font-size:11px;color:#86868b;text-transform:uppercase;font-weight:600;letter-spacing:0.5px;margin-bottom:4px;">${record.reviewStatus === 'pending' ? '待复核 · 提交分数' : '最终分数'}</div><div style="font-size:28px;font-weight:700;letter-spacing:-1px;color:${record.isCorrected ? '#0052FF' : '#1d1d1f'};">${historyScoreText(record)}${record.isCorrected ? ' &#10003;' : ''}</div></div>
            </div>
            ${record.subScores && record.subScores.length > 0 ? `
            <div style="margin-bottom:16px;">
                <div style="font-size:11px;color:#86868b;text-transform:uppercase;font-weight:600;letter-spacing:0.5px;margin-bottom:8px;">各小题得分</div>
                <div style="display:flex;flex-direction:column;gap:5px;">
                    ${record.subScores.map(sq => `
                    <div style="display:flex;justify-content:space-between;align-items:center;padding:7px 12px;background:rgba(0,0,0,0.02);border-radius:8px;border:1px solid rgba(0,0,0,0.04);">
                        <span style="font-size:13px;color:#1d1d1f;font-weight:500;">${sq.label}</span>
                        <span style="font-size:14px;font-weight:600;">${sq.score !== null ? sq.score : '—'}<span style="font-size:11px;color:#86868b;font-weight:normal;">/${sq.maxScore}</span></span>
                    </div>
                    ${sq.comment ? `<div class="hist-md-content" style="font-size:12px;color:#666;padding:0 12px 2px;">${sq.comment}</div>` : ''}
                    `).join('')}
                </div>
            </div>` : ''}
            ${record.diligenceBonus && record.diligenceBonus > 0 ? `
            <div style="margin-bottom:16px;">
                <div style="font-size:11px;color:#86868b;text-transform:uppercase;font-weight:600;letter-spacing:0.5px;margin-bottom:8px;">勤勉加分</div>
                <div style="padding:10px 14px;background:rgba(0,0,0,0.02);border-radius:8px;border:1px solid rgba(0,0,0,0.04);">
                    <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
                        <span style="font-size:12px;color:#666;">勤勉度等级</span>
                        <span style="font-size:13px;font-weight:600;">${record.diligenceLevel || 0}/5</span>
                    </div>
                    <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
                        <span style="font-size:12px;color:#666;">加分</span>
                        <span style="font-size:14px;font-weight:600;color:#34A853;">+${record.diligenceBonus}</span>
                    </div>
                    ${record.diligenceReason ? `<div style="font-size:12px;color:#666;margin-top:4px;">${record.diligenceReason}</div>` : ''}
                </div>
            </div>` : ''}
            ${record.isCorrected ? `<div style="background:rgba(0,82,255,0.04);border-left:3px solid #0052FF;padding:10px 14px;border-radius:0 8px 8px 0;font-size:12px;color:#0052FF;margin-bottom:16px;line-height:1.5;">${record.correctionReason || '已纠错'}</div>` : ''}
            ${models.grading || ''}
            ${record.dualEval ? `
            <div style="margin-bottom:16px;">
                <div style="font-size:11px;color:#86868b;text-transform:uppercase;font-weight:600;letter-spacing:0.5px;margin-bottom:8px;">双评结果</div>
                <div style="padding:10px 14px;background:rgba(0,0,0,0.02);border-radius:8px;border:1px solid rgba(0,0,0,0.04);margin-bottom:10px;">
                    <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
                        <span style="font-size:12px;color:#666;">分差</span>
                        <span style="font-size:13px;font-weight:600;color:${(record.dualEval.diff || 0) > 2 ? '#D93025' : '#1d1d1f'};">${record.dualEval.diff !== null ? record.dualEval.diff + '分' : '—'}</span>
                    </div>
                    <div style="display:flex;justify-content:space-between;">
                        <span style="font-size:12px;color:#666;">判定结果</span>
                        <span style="font-size:12px;font-weight:500;color:${record.dualEval.result === 'consensus' ? '#34A853' : record.dualEval.result === 'arbitration' ? '#7c3aed' : '#86868b'};">${
                            record.dualEval.result === 'consensus' ? '✓ 共识' :
                            record.dualEval.result === 'arbitration' ? '⚠ 三评仲裁' :
                            record.dualEval.result === 'average-fallback' ? '取平均' : record.dualEval.result
                        }</span>
                    </div>
                </div>
                <div style="padding:10px 14px;background:rgba(0,0,0,0.02);border-radius:8px;border:1px solid rgba(0,0,0,0.04);margin-bottom:10px;">
                    <div style="font-size:12px;font-weight:600;color:#1d1d1f;margin-bottom:8px;">老师A 评分</div>
                    ${models.a}
                    <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
                        <span style="font-size:12px;color:#666;">得分</span>
                        <span style="font-size:14px;font-weight:600;">${record.dualEval.scoreA !== null ? record.dualEval.scoreA + '分' : '失败'}</span>
                    </div>
                    ${record.dualEval.detailA ? `
                    <div style="margin-bottom:6px;">
                        <div style="font-size:11px;color:#86868b;margin-bottom:4px;">评分依据</div>
                        <div class="hist-md-content" style="font-size:12px;line-height:1.5;font-family:'SF Mono',monospace;background:rgba(255,255,255,0.6);padding:8px;border-radius:6px;white-space:pre-wrap;border:1px solid rgba(0,0,0,0.04);max-height:100px;overflow-y:auto;">${getGradingOutputText(record.dualEval.detailA['评分依据'], record, '评分依据')}</div>
                    </div>` : ''}
                    ${record.dualEval.detailA && record.dualEval.detailA['分数计算'] ? `
                    <div>
                        <div style="font-size:11px;color:#86868b;margin-bottom:4px;">分数计算</div>
                        <div class="hist-md-content" style="font-size:12px;font-weight:600;font-family:'SF Mono',monospace;background:rgba(255,255,255,0.6);padding:8px;border-radius:6px;border:1px solid rgba(0,0,0,0.04);">${record.dualEval.detailA['分数计算']}</div>
                    </div>` : ''}
                </div>
                <div style="padding:10px 14px;background:rgba(0,0,0,0.02);border-radius:8px;border:1px solid rgba(0,0,0,0.04);margin-bottom:10px;">
                    <div style="font-size:12px;font-weight:600;color:#1d1d1f;margin-bottom:8px;">老师B 评分</div>
                    ${models.b}
                    <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
                        <span style="font-size:12px;color:#666;">得分</span>
                        <span style="font-size:14px;font-weight:600;">${record.dualEval.scoreB !== null ? record.dualEval.scoreB + '分' : '失败'}</span>
                    </div>
                    ${record.dualEval.detailB ? `
                    <div style="margin-bottom:6px;">
                        <div style="font-size:11px;color:#86868b;margin-bottom:4px;">评分依据</div>
                        <div class="hist-md-content" style="font-size:12px;line-height:1.5;font-family:'SF Mono',monospace;background:rgba(255,255,255,0.6);padding:8px;border-radius:6px;white-space:pre-wrap;border:1px solid rgba(0,0,0,0.04);max-height:100px;overflow-y:auto;">${getGradingOutputText(record.dualEval.detailB['评分依据'], record, '评分依据')}</div>
                    </div>` : ''}
                    ${record.dualEval.detailB && record.dualEval.detailB['分数计算'] ? `
                    <div>
                        <div style="font-size:11px;color:#86868b;margin-bottom:4px;">分数计算</div>
                        <div class="hist-md-content" style="font-size:12px;font-weight:600;font-family:'SF Mono',monospace;background:rgba(255,255,255,0.6);padding:8px;border-radius:6px;border:1px solid rgba(0,0,0,0.04);">${record.dualEval.detailB['分数计算']}</div>
                    </div>` : ''}
                </div>
                ${record.dualEval.result === 'arbitration' ? `
                <div style="padding:10px 14px;background:rgba(124,58,237,0.04);border-radius:8px;border:1px solid rgba(124,58,237,0.12);">
                    <div style="font-size:12px;font-weight:600;color:#7c3aed;margin-bottom:8px;">三评仲裁</div>
                    ${models.arbitration}
                    <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
                        <span style="font-size:12px;color:#7c3aed;">仲裁得分</span>
                        <span style="font-size:14px;font-weight:600;color:#7c3aed;">${record.dualEval.arbScore !== undefined ? record.dualEval.arbScore + '分' : '—'}</span>
                    </div>
                    ${record.dualEval.arbAnalysis ? `
                    <div>
                        <div style="font-size:11px;color:#86868b;margin-bottom:4px;">仲裁分析</div>
                        <div class="hist-md-content" style="font-size:12px;line-height:1.5;font-family:'SF Mono',monospace;background:rgba(255,255,255,0.6);padding:8px;border-radius:6px;white-space:pre-wrap;border:1px solid rgba(0,0,0,0.04);max-height:100px;overflow-y:auto;">${record.dualEval.arbAnalysis}</div>
                    </div>` : ''}
                </div>` : ''}
            </div>` : ''}
            <div style="margin-bottom:14px;"><div style="font-size:11px;color:#86868b;text-transform:uppercase;font-weight:600;letter-spacing:0.5px;margin-bottom:6px;">识别答案</div><div class="hist-md-content" style="font-size:13px;line-height:1.6;font-family:'SF Mono',monospace;background:rgba(0,0,0,0.02);padding:12px;border-radius:8px;white-space:pre-wrap;border:1px solid rgba(0,0,0,0.04);">${getGradingOutputText(record.studentAnswer, record, '识别答案', '未能识别')}</div></div>
            <div style="margin-bottom:14px;"><div style="font-size:11px;color:#86868b;text-transform:uppercase;font-weight:600;letter-spacing:0.5px;margin-bottom:6px;">AI评语</div><div class="hist-md-content" style="font-size:13px;line-height:1.6;font-family:'SF Mono',monospace;background:rgba(0,0,0,0.02);padding:12px;border-radius:8px;white-space:pre-wrap;border:1px solid rgba(0,0,0,0.04);">${getGradingOutputText(record.aiComment, record, '评语', '无')}</div></div>
            ${record.reviewReason ? `<p>${record.reviewReason}。请在阅卷平台核对并修正分数，再完成复核。</p>` : ''}
            ${record.configurationSnapshot ? `<details style="margin-bottom:14px;"><summary>本卷评分方案</summary><p>题目：${extractFieldText(record.configurationSnapshot.question)}</p><p>参考答案：${extractFieldText(record.configurationSnapshot.answer)}</p><p>评分标准：${extractFieldText(record.configurationSnapshot.rubric)}</p></details>` : ''}
            <div id="detail-images-container"><div style="color:#aaa;font-size:12px;">加载图片中...</div></div>
        </div>
    `;

    getUIRoot().appendChild(drawerOverlay);
    getUIRoot().appendChild(drawer);

    // Markdown+KaTeX 渲染
    if (window.__aiMarkdownRenderer) {
        drawer.querySelectorAll('.hist-md-content').forEach(function (el) {
            var raw = el.textContent;
            if (raw) el.innerHTML = window.__aiMarkdownRenderer.render(raw);
        });
    }

    // 动画入场
    requestAnimationFrame(() => {
        drawerOverlay.style.opacity = '1';
        drawer.style.transform = 'translateX(0)';
    });

    const closeDetail = () => {
        drawerOverlay.style.opacity = '0';
        drawer.style.transform = 'translateX(100%)';
        setTimeout(() => { drawerOverlay.remove(); drawer.remove(); }, 300);
    };
    drawer.querySelector('#detail-close').onclick = closeDetail;
    drawerOverlay.onclick = closeDetail;

    // 从 IndexedDB 加载图片（三态判断）
    const imgContainer = drawer.querySelector('#detail-images-container');
    const imgStatus = ImageStore.getImageStatus(record.id);
    if (record.imageBase64s?.length || imgStatus.status === 'local') {
        // 有图·可导出：从当前 origin 的 IndexedDB 加载
        (record.imageBase64s?.length ? Promise.resolve(record.imageBase64s) : ImageStore.get(record.id)).then(base64s => {
            if (base64s && base64s.length > 0) {
                imgContainer.innerHTML = `<div style="font-size:11px;color:#86868b;text-transform:uppercase;font-weight:600;letter-spacing:0.5px;margin-bottom:6px;">答题卡图片</div>` +
                    base64s.map(b64 => `<img src="data:image/png;base64,${escHistDeep(b64)}" style="max-width:100%;border-radius:8px;margin-bottom:8px;">`).join('');
            } else {
                imgContainer.innerHTML = '<div style="color:#aaa;font-size:12px;">图片数据异常</div>';
            }
        }).catch(() => {
            imgContainer.innerHTML = '<div style="color:#aaa;font-size:12px;">图片加载失败</div>';
        });
    } else if (imgStatus.status === 'remote') {
        // 有图·无法导出（图片在其他阅卷平台的 IndexedDB 中）
        const originNames = { 'https://www.zhixue.com': '智学网', 'https://zhixue.com': '智学网',
            'https://pj.yixx.cn': '光大阅卷', 'https://yunyuejuan.net': '华翰云',
            'https://www.haofenshu.com': '好分数', 'https://wylkyj.com': '五岳阅卷',
            'https://yj5.7net.cc': '七天网络' };
        const originName = originNames[imgStatus.origin] || imgStatus.origin;
        const sizeMB = (imgStatus.size / 1024 / 1024).toFixed(1);
        imgContainer.innerHTML = `<div style="background:#fff3cd;border:1px solid #ffc107;border-radius:8px;padding:12px;font-size:13px;color:#856404;">
            图片存储在 ${originName}（${sizeMB} MB），请在该平台的阅卷页面查看和导出
        </div>`;
    } else {
        // 无图
        imgContainer.innerHTML = '<div style="color:#aaa;font-size:12px;">无图片数据（保存图片选项可能未开启）</div>';
    }
}
