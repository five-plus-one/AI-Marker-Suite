// 只有作业适配器可以提供作业范围。姓名、班级不进入模型配置和评分请求。
const HomeworkAnalysis = {
    _snapshots: new WeakMap(),
    _temporary: new Map(),
    _views: new WeakMap(),

    current(adapter = window.__AI_MARKER_ADAPTER__, includeStudent = false) {
        const value = adapter?.getHomeworkContext?.(includeStudent);
        if (!value?.assignment || !value.questionId) return null;
        const scope = JSON.stringify([adapter.id, window.location.hostname, String(value.assignment)]);
        const group = String(value.group || '');
        const key = 'ai-grading-homework:' + JSON.stringify([scope, group]);
        return { ...value, group, scope, key };
    },

    preference(context) {
        const saved = context.group ? GM_getValue(context.key, null) : this._temporary.get(context.key);
        return {
            enabled: saved?.enabled === true,
            className: String(context.className || saved?.className || '').trim()
        };
    },

    // 给同一作业内的同名学生和重复批改生成独立键。原始学号不写入历史。
    _key(parts) {
        let a = 0x811c9dc5, b = 0x9e3779b9;
        const text = JSON.stringify(parts);
        for (let i = 0; i < text.length; i++) {
            a = Math.imul(a ^ text.charCodeAt(i), 16777619);
            b = Math.imul(b ^ text.charCodeAt(i), 2246822507);
        }
        return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
    },

    _snapshot(run) {
        const info = this.current(run.adapter);
        if (!info) return null;
        const preference = this.preference(info);
        const scoreUnits = run.questionBaseline?.units || run.adapter.getScoreInputs?.() || [];
        const maximum = scoreUnits.reduce((total, unit) => total + Number(unit.maxScore), 0);
        const meta = {
            scope: info.scope, title: String(info.title || '').trim(),
            questionId: String(info.questionId), question: String(info.question || '本题').trim(),
            maxScore: Number.isFinite(maximum) && maximum > 0 ? maximum : Number(run.configuration?.scoring?.maxScore) || null
        };
        if (preference.enabled) {
            const source = this.current(run.adapter, true);
            const studentName = String(source?.studentName || '').trim();
            if (!studentName || source.key !== info.key || source.questionId !== info.questionId) {
                throw new Error('请在作业平台显示当前学生姓名，或在设置的“数据”页关闭姓名和班级保存。');
            }
            if (!preference.className) throw new Error('请在设置的“数据”页填写本次作业的班级。');
            meta.studentName = studentName;
            meta.className = preference.className;
            if (source.studentId) meta.studentKey = this._key([info.key, String(source.studentId)]);
        }
        return { key: info.key, meta };
    },

    capture(run) {
        if (run.adapter?.getHomeworkContext) this._snapshots.set(run, this._snapshot(run));
    },

    // 原站成功后可能已显示下一位学生，提交前固定本份作业，成功后再写入。
    beforeSubmit(run) {
        if (!run.adapter?.getHomeworkContext) return null;
        const latest = this._snapshot(run);
        const initial = this._snapshots.get(run);
        if (initial === undefined) return latest?.meta;
        if (initial?.key !== latest?.key || initial?.meta.questionId !== latest?.meta.questionId
            || (initial?.meta.studentName && latest?.meta.studentName &&
                (initial.meta.studentName !== latest.meta.studentName || initial.meta.studentKey !== latest.meta.studentKey))) {
            throw new Error('作业、班级或学生已切换，请核对当前作答后重新批改。');
        }
        return latest?.meta;
    },

    mountSettings(panel) {
        const page = panel?.querySelector('.settings-page[data-page="data"]');
        if (!page) return;
        page.querySelector('#homework-analysis-settings')?.remove();
        const context = this.current();
        if (!context) return;
        const section = document.createElement('div');
        section.id = 'homework-analysis-settings';
        section.className = 'form-section';
        section.innerHTML = [
            '<div class="section-header"><h4>作业分析</h4></div>',
            '<div class="section-body">',
            '<div class="checkbox-group"><input type="checkbox" id="homework-save-student">',
            '<label for="homework-save-student">保存学生姓名和班级</label></div>',
            '<p class="marker-setting-note">仅对本次作业的当前班级生效。开启后随评阅历史保存在本机。</p>',
            '<div class="form-group" id="homework-class-field"><label for="homework-class">班级</label>',
            '<input id="homework-class" type="text" autocomplete="off" maxlength="80" placeholder="请输入当前班级">',
            '<p class="marker-setting-note" role="status"></p></div>',
            '</div>'
        ].join('');
        const save = section.querySelector('#homework-save-student');
        const field = section.querySelector('#homework-class-field');
        const input = field.querySelector('input');
        const note = field.querySelector('p');
        const preference = this.preference(context);
        save.checked = preference.enabled;
        input.value = preference.className;
        input.readOnly = !!context.className;
        const refresh = () => {
            field.hidden = !save.checked;
            field.style.display = save.checked ? '' : 'none';
            if (!save.checked) { note.textContent = ''; return; }
            const name = this.current(undefined, true)?.studentName;
            note.textContent = !name ? '请在作业平台显示学生姓名。'
                : !input.value.trim() ? '平台未显示班级，请填写后开始批改。' : '当前学生 · ' + name;
        };
        const persist = () => {
            if (context.key !== this.current()?.key) {
                this.mountSettings(panel);
                showToast('当前作业或班级已切换，请重新设置。');
                return;
            }
            const value = { enabled: save.checked, className: save.checked && !input.readOnly ? input.value.trim() : '' };
            try {
                if (!context.group) this._temporary.set(context.key, value);
                else if (!value.enabled && typeof GM_deleteValue === 'function') GM_deleteValue(context.key);
                else GM_setValue(context.key, value);
                refresh();
            } catch (_) {
                this.mountSettings(panel);
                showToast('作业设置未能保存，请重试。');
            }
        };
        save.addEventListener('change', persist);
        input.addEventListener('input', persist);
        refresh();
        const button = this.exportButton(context, 'footer-btn');
        button.style.width = '100%';
        section.querySelector('.section-body').appendChild(button);
        this._views.set(section, { key: context.key, refresh });
        page.insertBefore(section, page.querySelector('.form-section'));
    },

    exportButton(context, style) {
        const button = document.createElement('button');
        button.className = style;
        button.type = 'button';
        button.dataset.fpTooltip = '用 Excel 查看本次作业的班级、题目和学生得分';
        button.textContent = '导出本次作业分析';
        button.addEventListener('click', () => this.download(context.scope));
        return button;
    },

    mountHistory(panel) {
        const tools = panel?.querySelector('.hist-tools-right');
        if (!tools) return;
        tools.querySelector('#hist-homework-analysis')?.remove();
        const context = this.current();
        if (!context) return;
        const button = this.exportButton(context, 'hist-ghost-btn');
        button.id = 'hist-homework-analysis';
        this._views.set(button, { scope: context.scope });
        tools.prepend(button);
    },

    syncOpenViews() {
        const section = document.getElementById('homework-analysis-settings');
        const historyButton = document.getElementById('hist-homework-analysis');
        const panel = document.getElementById('ai-grading-settings');
        const dataPage = panel?.classList.contains('open') && panel.querySelector('.settings-page.active[data-page="data"]');
        if (!section && !historyButton && !dataPage) return;
        const context = this.current();
        if (historyButton && this._views.has(historyButton) && this._views.get(historyButton).scope !== context?.scope) {
            document.getElementById('ai-history-detail-drawer')?.querySelector('#detail-close')?.click();
            historyButton.closest('#ai-history-panel')?.querySelector('#hist-close')?.click();
        }
        const view = section && this._views.get(section);
        if (view?.key !== context?.key && (section || dataPage)) this.mountSettings(panel);
        else if (dataPage && view) view.refresh();
    },

    download(scope) {
        try {
            if (this.current()?.scope !== scope) return showToast('请在本次作业的批改页导出分析。');
            const source = HistoryManager.mergeLocalRecords(HistoryManager._readReviewRecords());
            const tables = this.tables(source, scope);
            if (!tables) return showToast('本次作业还没有已提交的评阅记录。');
            const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            const file = new Blob([HomeworkWorkbook.build(tables)], { type });
            HistoryManager._download(file, '作业分析_' + HistoryManager._fileTimestamp() + '.xlsx', type);
        } catch (_) {
            showToast('作业分析导出失败，请确认评阅历史可以正常打开。');
        }
    },

    tables(records, scope) {
        const selected = records.filter(r => scope && r.homework?.scope === scope && !r.reviewKey && Number.isFinite(r.finalScore))
            .sort((a, b) => b.timestamp - a.timestamp);
        if (!selected.length) return null;

        // 同名无法证明是同一个人。仅凭平台提供的学生标识合并跨题成绩。
        const seen = new Set(), classes = new Map(), questions = new Map(), students = new Map(), details = [];
        const group = (map, fields, id = fields) => {
            const key = JSON.stringify(id);
            if (!map.has(key)) map.set(key, {
                fields, count: 0, score: 0, max: 0, high: -Infinity, low: Infinity, full: 0, zero: 0, complete: true
            });
            return map.get(key);
        };
        const round = n => Math.round(n * 10000) / 10000;
        const rate = row => row.complete && row.max > 0 ? row.score / row.max : null;
        const update = (row, score, max) => {
            row.count++;
            row.score += score;
            if (max > 0) row.max += max;
            else row.complete = false;
            row.high = Math.max(score, row.high);
            row.low = Math.min(score, row.low);
            if (score === max && max > 0) row.full++;
            if (score === 0) row.zero++;
        };
        for (const record of selected) {
            const { title, question, questionId, className, studentName, studentKey, maxScore } = record.homework;
            if (studentKey) {
                const key = JSON.stringify([studentKey, questionId]);
                if (seen.has(key)) continue;
                seen.add(key);
            }
            const label = title || '本次作业';
            const cls = className || '未记录';
            const score = record.finalScore;
            const max = Number.isFinite(maxScore) && maxScore > 0 ? maxScore : null;
            update(group(classes, [label, cls], [cls]), score, max);
            update(group(questions, [cls, question, max], [cls, questionId, max]), score, max);
            if (studentName && className) {
                update(group(students, [cls, studentName], [cls, studentKey || 'record:' + details.length]), score, max);
            }
            details.push([label, cls, studentName || '', question, score, max, max ? score / max : null, record.aiScore,
                record.isCorrected ? '是' : '否', record.aiComment, record.correctionReason, record.studentAnswer,
                new Date(record.timestamp).toLocaleString('zh-CN', { hour12: false })]);
        }
        const sorted = map => [...map.values()].sort((a, b) =>
            a.fields.join(' ').localeCompare(b.fields.join(' '), 'zh-CN', { numeric: true }));
        const total = row => [row.count, round(row.score), row.complete ? round(row.max) : null, rate(row)];
        const sheets = [
            { name: '班级概览', widths: [38, 20, 14, 16, 16, 15, 15, 15], rates: [5],
                header: ['作业', '班级', '作答数', '得分合计', '满分合计', '得分率', '满分份数', '零分份数'],
                rows: sorted(classes).map(r => [...r.fields, ...total(r), r.full, r.zero]) },
            { name: '题目分析', widths: [20, 30, 12, 14, 14, 14, 14, 15, 15, 15], rates: [7],
                header: ['班级', '题目', '满分', '作答数', '平均分', '最高分', '最低分', '得分率', '满分份数', '零分份数'],
                rows: sorted(questions).map(r => [...r.fields, r.count, round(r.score / r.count), r.high, r.low, rate(r), r.full, r.zero]) }
        ];
        if (students.size) sheets.push({
            name: '学生得分', widths: [20, 20, 14, 16, 16, 15], rates: [5],
            header: ['班级', '姓名', '已批题数', '得分合计', '满分合计', '得分率'],
            rows: sorted(students).map(r => [...r.fields, ...total(r)])
        });
        sheets.push({
            name: '批改明细', widths: [36, 20, 16, 28, 13, 12, 15, 14, 14, 52, 35, 52, 24], rates: [6],
            header: ['作业', '班级', '姓名', '题目', '最终得分', '满分', '得分率', 'AI 评分', '已修正', '评语', '修正原因', '学生作答', '批改时间'],
            rows: details
        });
        return sheets;
    }
};
