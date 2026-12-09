function dongniReadNumber(value) {
    return value == null || String(value).trim() === '' ? NaN : Number(value);
}

function dongniReadOptions(values, max) {
    if (values == null) return [];
    if (!Array.isArray(values)) return null;
    const options = values.map(dongniReadNumber);
    return options.every(score => Number.isFinite(score) && score >= 0 && score <= max) ? options : null;
}

function readDongniPointUnits(scoreBoard, state) {
    const { board, vm, parent, data } = state;
    if (!['1', '2', '3'].includes(vm.boardType) || typeof vm.pointScoreChange !== 'function' ||
        typeof vm.$nextTick !== 'function') return [];
    const reads = vm.currQuesBlock.paperRead;
    const models = vm.scorePointListModel;
    const entries = vm.effectScoreList;
    if (![reads, models, entries, parent.scoreList].every(Array.isArray) || reads.length !== data.length ||
        parent.scoreList.length !== reads.length || vm.scorePointList?.length !== reads.length) return [];

    const keyboard = vm.boardType === '3';
    const units = [];
    for (const [row, read] of reads.entries()) {
        const model = parent.scoreList[row], source = vm.scorePointList[row];
        const max = dongniReadNumber(read.scoreValue);
        const id = String(read.paperReadId ?? '');
        const label = String(read.structureNumber ?? '').trim();
        const count = dongniReadNumber(read.pointNumber);
        const options = dongniReadOptions(read.scoreOptions, max);
        const rowStep = read.step == null || read.step === '' ? 0 : dongniReadNumber(read.step);
        if (!id || !label || !source || !model || String(data[row].paperReadId) !== id ||
            String(source.paperReadId) !== id || String(model.paperReadId) !== id || model.label !== label || source.label !== label ||
            !Number.isFinite(max) || max <= 0 || !Number.isInteger(count) || count < 1 || !options ||
            !Number.isFinite(rowStep) || rowStep < 0) return [];
        const nested = count > 1;
        const detail = nested ? read.pointDetail : [read];
        if (!Array.isArray(detail) || detail.length !== count ||
            (nested ? model.pointDetail?.length !== count || source.pointDetail?.length !== count :
                model.pointDetail?.length || source.pointDetail?.length || read.pointDetail?.length > 1)) return [];

        let sum = 0;
        for (const [part, point] of detail.entries()) {
            const nativeIndex = nested ? row + '-' + part : String(row);
            const entry = entries[units.length];
            const parentEntry = nested ? model.pointDetail[part] : model;
            const pointLabel = nested ? String(point.scoreName ?? '').trim() : label;
            const unitMax = dongniReadNumber(point.scoreValue);
            const step = nested && point.step ? dongniReadNumber(point.step) : rowStep;
            if (!pointLabel || !entry || !parentEntry || entry.index !== nativeIndex || models[entry.trueIndex] !== entry ||
                !Number.isInteger(entry.trueIndex) || (entry.choiceStatus != null && entry.choiceStatus !== 2) ||
                entry.label !== pointLabel || parentEntry.label !== pointLabel || String(entry.paperReadId) !== id ||
                String(parentEntry.paperReadId) !== id || !(unitMax > 0) || !Number.isFinite(unitMax) ||
                Number(entry.fullScore) !== unitMax || Number(parentEntry.fullScore) !== unitMax ||
                !Number.isFinite(step) || step < 0 || Number(entry.step) !== step) return [];
            if (nested && point.scoreOptions?.length) return [];

            const input = keyboard ? vm.$refs?.['key-score-' + entry.trueIndex]?.[0]?.$el?.querySelector('input[placeholder="得分"]') : board;
            if (!input || !board.contains(input) || !scoreBoard._visible(input) || input.disabled || input.readOnly ||
                (keyboard && !input.closest('.keyboard'))) return [];

            sum += unitMax;
            const displayLabel = nested && reads.length > 1 ? label + ' ' + pointLabel : pointLabel;
            const unit = { element: input, label: displayLabel, index: units.length, trueIndex: entry.trueIndex,
                maxScore: unitMax, roundStep: step || 0.01, step, options: nested ? [] : options, entry,
                keyboard, row, part: nested ? part : null, groupOptions: nested ? options : [],
                groupLabel: label };
            unit.signature = JSON.stringify([vm.boardType, vm.type, id, nativeIndex, entry.trueIndex,
                displayLabel, unitMax, step, options]);
            units.push(unit);
        }
        if (Math.abs(sum - max) > 1e-8 || Number(source.fullScore) !== max || Number(model.fullScore) !== max) return [];
    }
    return units.length === entries.length && new Set(units.map(unit => unit.label)).size === units.length ? units : [];
}

function dongniScoreError(scoreBoard, scores, units) {
    if (!Array.isArray(scores) || scores.length !== units.length) return '请为每个给分点填写分数';
    const groupTotals = new Map();
    for (const [index, unit] of units.entries()) {
        const score = scores[index];
        if (!scoreBoard._valid(score, unit)) {
            const range = unit.options.length ? '可选分值为 ' + unit.options.join('、') + ' 分' :
                '可给 0 至 ' + unit.maxScore + ' 分，间隔 ' + unit.roundStep + ' 分';
            return unit.label + '：' + (Number.isFinite(score) ? score + ' 分不可用，' : '请填写分数，') + range;
        }
        if (unit.groupOptions?.length) {
            const subtotal = (groupTotals.get(unit.row)?.score || 0) + score;
            groupTotals.set(unit.row, { score: subtotal, unit });
        }
    }
    for (const { score, unit } of groupTotals.values()) {
        const total = Math.round(score * 100) / 100;
        if (!unit.groupOptions.includes(total)) return unit.groupLabel + '：小题合计 ' + total +
            ' 分不可用，可选合计为 ' + unit.groupOptions.join('、') + ' 分';
    }
    return '';
}

function dongniPointScoresMatch(state, units, scores, checkKeyboard = true) {
    const equals = (value, wanted) => wanted === '' ? value == null || String(value).trim() === '' : dongniReadNumber(value) === Number(wanted);
    const total = new Map();
    for (const [index, unit] of units.entries()) {
        const score = scores[index];
        const row = state.parent.scoreList[unit.row];
        const entry = unit.part == null ? row : row?.pointDetail?.[unit.part];
        if (!equals(unit.entry.score, score) || !equals(entry?.score, score) ||
            (checkKeyboard && unit.keyboard && !equals(unit.element.value, score))) return false;
        if (unit.part != null) total.set(unit.row, (total.get(unit.row) || 0) + Number(score));
    }
    return [...total].every(([row, sum]) => dongniReadNumber(state.parent.scoreList[row].score) === Math.round(sum * 100) / 100);
}

async function fillDongniPointScores(scoreBoard, state, scores) {
    const units = readDongniPointUnits(scoreBoard, state);
    if (state.vm.autoSubmit !== false) return scoreBoard._fillError('请关闭阅卷平台的“自动提交”后继续');
    const imageUrls = scoreBoard._images(state);
    if (!units.length || !imageUrls.length) return scoreBoard._fillError('请核对答卷和给分点，或切换到“键盘打分”');
    const error = dongniScoreError(scoreBoard, scores, units);
    if (error) return scoreBoard._fillError(error);
    if (Array.from(state.board.ownerDocument.querySelectorAll('.el-dialog__wrapper, .el-message-box__wrapper, .v-modal'))
        .some(element => scoreBoard._visible(element))) return scoreBoard._fillError('请先关闭阅卷平台的提示');
    if (scoreBoard._pointFillInProgress) return false;

    const pending = { state, units, imageUrls, scores: [...scores], score: Math.round(scores.reduce((sum, score) => sum + score, 0) * 100) / 100 };
    const oldScores = units.map(unit => unit.entry.score);
    const oldParentScores = state.parent.scoreList.map(row => Array.isArray(row.pointDetail)
        ? { ...row, pointDetail: row.pointDetail.map(point => ({ ...point })) } : { ...row });
    const oldParentValues = JSON.stringify(oldParentScores);
    const tick = () => new Promise(resolve => state.vm.$nextTick(resolve));
    const sameSheet = () => {
        const current = scoreBoard._state();
        return current?.vm === state.vm && current.identity === state.identity ? current : null;
    };
    let userAction = false;
    const watchInput = event => {
        if (event.isTrusted && !event.target.closest?.('#auto-submit-dialog,#correction-panel')) userAction = true;
    };
    const doc = state.board.ownerDocument;
    const events = ['pointerdown', 'keydown', 'change'];
    scoreBoard._pointFillInProgress = true;
    for (const event of events) doc.addEventListener(event, watchInput, true);
    try {
        for (const [index, unit] of units.entries()) {
            state.vm.pointScoreChange(String(scores[index]), unit.trueIndex, unit.entry);
        }
        if (!dongniPointScoresMatch(state, units, scores, false)) throw new Error('给分点写入后未同步到提交栏');
        await tick();
        if (userAction || !scoreBoard._current(pending, true)) throw new Error('阅卷平台的给分点已变化');
        scoreBoard._pending = pending;
        return true;
    } catch (cause) {
        if (!userAction && sameSheet()) {
            const current = readDongniPointUnits(scoreBoard, sameSheet());
            if (current.length === units.length && current.every((unit, i) => unit.signature === units[i].signature)) {
                for (const [index, unit] of current.entries()) unit.entry.score = oldScores[index];
                state.parent.scoreList = oldParentScores;
                await tick();
                const restored = sameSheet();
                const restoredUnits = restored && readDongniPointUnits(scoreBoard, restored);
                if (restored && (restoredUnits.length !== units.length || restoredUnits.some((unit, index) =>
                    String(unit.entry.score ?? '') !== String(oldScores[index] ?? '') ||
                    (unit.keyboard && unit.element.value !== String(oldScores[index] ?? ''))) ||
                    JSON.stringify(restored.parent.scoreList) !== oldParentValues)) {
                    return scoreBoard._fillError('请检查阅卷平台的给分点，确认每项分数后再继续');
                }
            }
        }
        console.warn('[懂你] 给分点写入未完成', cause);
        return scoreBoard._fillError('给分点未能全部填入，请核对评分板后重试');
    } finally {
        scoreBoard._pointFillInProgress = false;
        for (const event of events) doc.removeEventListener(event, watchInput, true);
    }
}
