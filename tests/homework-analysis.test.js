const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function prepare() {
    const saved = new Map();
    const page = { assignment: 'work-1', group: 'class-1', title: '周末作业', questionId: 'q1', question: '第1题',
        studentName: '示例甲', studentId: 'private-id-123', className: '一班' };
    const events = [];
    const adapter = {
        id: 'fixture',
        getScoreInputs: () => [{ maxScore: 5 }, { maxScore: 10 }],
        getHomeworkContext(withName) {
            events.push(withName);
            if (page.exam) return null;
            const { studentName, studentId, ...work } = page;
            return withName ? page : work;
        }
    };
    const context = {
        window: { __AI_MARKER_ADAPTER__: adapter, location: { hostname: 'school.example' } },
        TextEncoder, GM_getValue: key => saved.get(key)
    };
    const source = ['zip', 'homework-workbook', 'homework-analysis'].map(name =>
        fs.readFileSync(path.join(__dirname, '..', 'src', 'core', name + '.js'), 'utf8')).join('\n');
    const { analysis, workbook } = vm.runInNewContext(source + '\n({analysis: HomeworkAnalysis, workbook: HomeworkWorkbook})', context);
    const enable = (className = '') => saved.set(analysis.current().key, { enabled: true, className });
    const capture = () => {
        const run = { adapter };
        analysis.capture(run);
        return () => analysis.beforeSubmit(run);
    };
    return { page, saved, adapter, analysis, workbook, events, enable, capture };
}

test('默认只保留作业与题目。共用域名的考试沿用原来的历史数据', () => {
    const { capture, events, enable, page, analysis } = prepare();
    const result = capture()();
    assert.equal(result.maxScore, 15);
    assert.equal(result.question, '第1题');
    assert.doesNotMatch(JSON.stringify(result), /一班|示例甲|private-id|student|class-1/);
    assert.ok(events.every(flag => !flag));
    enable();
    page.exam = true;
    assert.equal(analysis.current(), null);
    assert.equal(capture()(), undefined);
});

test('开关按作业和班级生效，班级可补填，提交前关闭后不再记名', () => {
    const { page, capture, enable, saved } = prepare();
    page.className = '';
    enable('二班');
    const result = capture()();
    assert.equal(result.className, '二班');
    assert.equal(result.studentName, '示例甲');
    assert.doesNotMatch(JSON.stringify(result), /private-id/);
    const submit = capture();
    saved.clear();
    assert.equal(submit().studentName, undefined);
    enable('二班');
    page.group = 'class-2';
    assert.equal(capture()().className, undefined);
    page.group = 'class-1';
    page.assignment = 'work-2';
    assert.equal(capture()().studentName, undefined);
});

test('记名时缺少姓名或班级会提示，阻止错配学生、题目或作业', () => {
    const { page, enable, capture } = prepare();
    enable();
    const submit = capture();
    page.studentName = '';
    assert.throws(capture, /显示当前学生姓名/);
    page.studentName = '示例甲';
    page.className = '';
    assert.throws(capture, /填写.*班级/);
    page.className = '一班';
    for (const field of ['studentName', 'studentId', 'assignment', 'group', 'questionId']) {
        const original = page[field];
        page[field] += '-changed';
        assert.throws(submit, /切换/, field);
        page[field] = original;
    }
    assert.equal(submit().studentName, '示例甲');
});

test('作业分析包含同一作业各班，重批只计最新成绩，按满分加权，同名不合并', () => {
    const { page, enable, capture, analysis } = prepare();
    enable();
    const scope = analysis.current().scope;
    const records = [];
    function add(finalScore, maxScore = 15) {
        records.push({ timestamp: records.length + 1, finalScore, homework: { ...capture()(), maxScore } });
    }
    add(7);
    add(12.5);
    page.questionId = 'q2';
    page.question = '第2题';
    add(5, 5);
    page.studentId = 'other-student';
    add(0, 5);
    page.group = 'class-2';
    page.className = '二班';
    enable();
    add(4, 5);
    page.assignment = 'work-other';
    add(100);
    records.push({ timestamp: 9, finalScore: 90 }, { timestamp: 10, finalScore: null, homework: { scope } });
    const tables = analysis.tables(records, scope);
    const byName = name => JSON.parse(JSON.stringify(tables.find(t => t.name === name).rows));
    const classes = byName('班级概览');
    assert.equal(classes.length, 2);
    assert.deepEqual(classes.find(r => r[1] === '一班'), ['周末作业', '一班', 3, 17.5, 25, 0.7, 1, 1]);
    const questions = byName('题目分析');
    assert.deepEqual(questions.find(r => r[0] === '一班' && r[1] === '第2题'), ['一班', '第2题', 5, 2, 2.5, 5, 0, 0.5, 1, 1]);
    const students = byName('学生得分');
    assert.equal(students.length, 3);
    assert.deepEqual(students.find(r => r[2] === 2), ['一班', '示例甲', 2, 17.5, 20, 0.875]);
    assert.equal(byName('批改明细').length, 4);
    assert.equal(analysis.tables(records, 'missing'), null);
    assert.equal(analysis.tables(records, undefined), null);
});

test('不以姓名猜测学生身份，匿名记录只出现在班级、题目统计与明细', () => {
    const { page, enable, capture, analysis } = prepare();
    const scope = analysis.current().scope;
    const r = { homework: capture()(), finalScore: 0, timestamp: 1 };
    assert.equal(analysis.tables([r], scope).length, 3);
    enable();
    page.studentId = '';
    const named = { ...r, homework: capture()() };
    const tables = analysis.tables([r, named, { ...named, finalScore: 1 }], scope);
    assert.equal(tables.find(t => t.name === '学生得分').rows.length, 2);
    assert.equal(tables.find(t => t.name === '批改明细').rows.length, 3);
});

test('Excel 使用数字、百分比和内联文本，保留中文且无法执行公式，内容只包含当前作业', () => {
    const { page, enable, capture, analysis, workbook } = prepare();
    enable();
    page.studentName = '=1+1<&"';
    const homework = capture()();
    const r = { timestamp: 1700000000000, finalScore: 7.5, homework, aiComment: '建议\u0001复习😀', studentAnswer: '@test' };
    const tables = analysis.tables([r, { ...r, homework: { ...homework, scope: 'other', studentName: '无关学生' } }], homework.scope);
    const data = Buffer.from(workbook.build(tables));
    const xml = data.toString();
    assert.equal(data.readUInt32LE(0), 0x04034b50);
    assert.match(xml, /xl\/worksheets\/sheet4.xml/);
    assert.match(xml, /<pane ySplit="1"/);
    assert.match(xml, /<autoFilter ref=/);
    assert.match(xml, /<c r="G2" s="2"><v>0.5<\/v>/);
    assert.match(xml, /=1\+1&lt;&amp;&quot;/);
    assert.match(xml, /建议复习😀/);
    assert.doesNotMatch(xml, /<f>|private-id|无关学生|studentKey|class-1|work-1/);
});
