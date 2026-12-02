// 根据 2026-11-12 文通云单题现场构造；所有业务标识和图片均为测试数据。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { makeStub, ADAPTERS } = require('./_adapter-matrix');

module.exports = function fixture({ byClass = false } = {}) {
    const form = ADAPTERS.find(a => a.id === 'wentongyun').own;
    const hash = byClass ? '#/mark/new-mark-question?examPaperId=exam&sheetDetailId=sheet&questionNum=18&score=16&type=5&again=0&isClass=1&finshed=false' : form.hash;
    const sb = makeStub({ ...form, hash });
    const query = Object.fromEntries(new URLSearchParams(hash.split('?')[1]));
    const task = { examPaperId: query.examPaperId, sheetDetailId: query.sheetDetailId, questionNum: query.questionNum };
    const maximum = byClass ? 16 : 4;
    const state = { clicks: 0, polls: 0, blocked: false, mode: 'success', notices: [] };
    const visible = () => ({ getClientRects: () => [1], classList: { contains: () => false },
        matches(selector) { return selector.startsWith('.ban') && this.classList.contains('ban'); } });
    const root = { ...visible() }, board = { ...visible() };
    const parent = { $el: root, $refs: {}, queryData: query,
        scoreType: 1, loading: false, submiting: '', isRemarks: [], remarkScore: null, workloadData: { readCount: 0 },
        questionCommonData: { ...task, markType: 2, score: maximum,
            questionNumList: [task.questionNum], sheetDetailIdList: [task.sheetDetailId] } };
    const boardVm = { $el: board, $parent: parent, loading: false, submiting: '',
        gradeList: Array.from({ length: maximum + 1 }, (_, i) => i), getBoolean: () => false };
    parent.$refs.scoreBoard = boardVm; root.__vue__ = parent; board.__vue__ = boardVm;
    const image = { ...visible(), complete: true, naturalWidth: 981, naturalHeight: 242, src: '', currentSrc: '' };
    const students = ['A', 'B'].map(id => ({ id: 'student-' + id, score: null }));
    const rows = students.map((student, index) => ({ ...visible(),
        matches: selector => selector === '.list-item-active' && state.active === index,
        querySelector: selector => ({ textContent: selector === '.index' ? String(index + 1) : `${student.score ?? '-'} 分` }) }));
    const list = { matches: selector => selector === '.studentList', contains: row => rows.includes(row),
        querySelectorAll: () => [rows[state.active]] };
    const roster = { $el: list, studentQues: task.questionNum, classQues: null, studentList: students, $refs: { studentItem: rows } };
    root.contains = element => element === list;
    if (byClass) parent.$refs.studentList = roster;
    const advance = (id = 'B', sameImage = false) => {
        const questionUrl = `https://static.wtjy.com/temp/scan/test-${sameImage ? 'A' : id}.jpg?x-oss-process=image/crop,x_20,y_30,w_981,h_242&1794483221835`;
        parent.questionQetailsData = [{ ...task, id: byClass ? null : 'paper-' + id, scanRecordId: 'scan-' + id, studentId: 'student-' + id, questionUrl,
            type: 1, studentScore: null, changeScore: null, abnormalState: null, readCount: String(parent.workloadData.readCount) }];
        parent.scanRecordId = 'scan-' + id;
        parent.studentId = 'student-' + id;
        roster.subStuIndex = state.active = id === 'A' ? 0 : 1;
        image.src = questionUrl; image.currentSrc = questionUrl;
    };
    advance('A');
    const palette = boardVm.gradeList.map((score, index) => ({ ...visible(), textContent: `${score} 分`, click() {
        score = boardVm.gradeList[index];
        state.clicks++;
        const item = parent.questionQetailsData[0];
        parent.scoreBoard = [{ score, scanRecordId: item.scanRecordId, studentId: item.studentId,
            examPaperId: item.examPaperId, sheetDetailId: item.sheetDetailId, questionNum: item.questionNum, again: 0 }];
        if (state.mode === 'success') {
            if (byClass) students[roster.subStuIndex].score = score;
            else parent.workloadData.readCount++;
            advance('B', byClass);
        }
        if (state.mode === 'unconfirmed-class') { parent.workloadData.readCount++; advance(); }
        if (state.mode === 'reload-on-error') advance();
        if (state.mode === 'wrong-score') { parent.scoreBoard[0].score = 1; parent.workloadData.readCount++; advance(); }
        if (state.mode === 'wrong-paper') { parent.scoreBoard[0].scanRecordId = 'other'; parent.workloadData.readCount++; advance(); }
        if (state.mode === 'error') state.blocked = true;
        state.afterClick?.();
    } }));
    root.querySelectorAll = selector => selector.includes('.question-item > img') ? state.extraImage ? [image, state.extraImage] : [image] : [];
    board.querySelectorAll = () => palette;
    const select = sb.document.querySelector;
    sb.document.querySelector = selector => selector === '.mark .score-board' ? board : selector === '.mark' ? root : select(selector);
    sb.document.querySelectorAll = selector => selector === '.mark' ? [root] : selector === '.mark .score-board' ? [board]
        : selector.includes('.el-message-box__wrapper') && state.blocked ? [visible()] : [];
    sb.showToast = message => state.notices.push(message);
    sb.setTimeout = callback => { state.polls++; state.onPoll?.(); queueMicrotask(callback); return 0; };
    sb.fetchImageAsBase64 = async value => value;
    vm.createContext(sb);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/adapters/wentongyun/adapter.js'), 'utf8'), sb);
    return { sb, state, root, board, parent, boardVm, image, palette, advance, roster, adapter: sb.__AI_MARKER_ADAPTER__ };
};
