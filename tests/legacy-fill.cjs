// 旧版作业/章节测验（doHomeWorkNew）填充的幂等性测试
//
// 这是用户实际出问题的路径：学习页 → work 任务点 → doHomeWorkNew（.TiMu 结构）。
// 现象："选了以后又清除了选项"，到下一题时上一题变成没选的。
// 机制：addChoice(this) 是开关语义，脚本对已选中的选项再点一次就把它取消。
//
// 用法：node tests/legacy-fill.cjs
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeQuestion } = require('./lib/fake-xxt.cjs');

const ROOT = path.join(__dirname, '..');

let failures = 0;
let passes = 0;
function ok(cond, label, extra) {
  if (cond) {
    passes++;
    console.log('  PASS  ' + label);
  } else {
    failures++;
    console.log('  FAIL  ' + label + (extra ? '  → ' + extra : ''));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(a === e, label, '实际 ' + a + '，期望 ' + e);
}

function loadAll() {
  const ctx = {
    console: { log() {}, warn() {}, info() {}, error() {} },
    setTimeout,
    clearTimeout,
    Promise,
    JSON,
    Math,
    String,
    Number,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    Date,
    Error,
    isNaN,
    parseInt,
    parseFloat,
    Event: function () {},
    InputEvent: function () {},
    FileReader: function () {},
    fetch: async () => ({ blob: async () => ({}) }),
    createImageBitmap: async () => ({ width: 1, height: 1 }),
    OffscreenCanvas: function () {
      return { getContext: () => ({ drawImage() {} }), convertToBlob: async () => ({}) };
    },
    chrome: { runtime: { sendMessage() {}, lastError: null } },
  };
  ctx.window = ctx;
  ctx.document = {
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ appendChild() {}, setAttribute() {} }),
    body: { innerText: '', appendChild() {} },
    documentElement: {},
  };
  ctx.window.CXModel = {
    isAnswerSheetNode: () => false,
    extractQuestions: () => [],
    extractQuestionsDeep: () => [],
  };
  ctx.window.CXAI = { RELATION: { WORK: 'work', EXAM: 'exam' } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'modules', 'xuexitong-answer.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'modules', 'xuexitong-legacy.js'), 'utf8'), ctx);
  return { ctx, CX: ctx.window.CXAnswer, LG: ctx.window.CXLegacy };
}

const { ctx, CX, LG } = loadAll();

/* -------- 0. 先证明机制：盲点两次 = 答案被自己取消 -------- */
console.log('\n[0] 机制确认：addChoice 是开关，盲点两次会把答案取消');
{
  const t = makeQuestion({ labels: ['A', 'B', 'C', 'D'], type: 'single' });
  t.options.find((o) => o.label === 'C').node.click();
  eq(t.hidden.value, 'C', '点一次 C → 隐藏域 C');
  t.options.find((o) => o.label === 'C').node.click();
  eq(t.hidden.value, '', '再点一次 C → 隐藏域变空（这就是"选了又清除"）');
}

/* -------- 1. 已选中的题不再点 -------- */
console.log('\n[1] fillChoice：目标已选中 → 一次都不点');
{
  const t = makeQuestion({ labels: ['A', 'B', 'C', 'D'], type: 'single', selected: ['C'] });
  const r = LG.fillChoice(t.q, 'C、AGI 是通用人工智能的缩写');
  ok(r === true, '返回成功');
  eq(t.clicks, [], '没有发生任何点击');
  eq(t.hidden.value, 'C', '隐藏域仍是 C');
}

/* -------- 2. 答案里夹解释文字不会误点别的选项 -------- */
console.log('\n[2] fillChoice：正文里出现别的字母不会误点');
{
  const t = makeQuestion({ labels: ['A', 'B', 'C', 'D'], type: 'single', selected: ['C'] });
  LG.fillChoice(t.q, '答案是 C。A 项是应用程序接口，B 项也不完整');
  eq(t.clicks, [], '没有点击 A / B');
  eq(t.hidden.value, 'C', '仍是 C');
}
{
  const t = makeQuestion({ labels: ['A', 'B', 'C', 'D'], type: 'single' });
  LG.fillChoice(t.q, '答案是 C。A 项是应用程序接口，B 项也不完整');
  eq(t.clicks, ['C'], '未答题：只点了 C');
  eq(t.hidden.value, 'C', '隐藏域 C');
}

/* -------- 3. 单选只取第一个字母 -------- */
console.log('\n[3] fillChoice：单选只点一个选项');
{
  const t = makeQuestion({ labels: ['A', 'B', 'C', 'D'], type: 'single' });
  LG.fillChoice(t.q, 'AC');
  ok(t.clicks.length === 1, '只点了一次（旧实现会点 A 和 C）', '实际点了 ' + JSON.stringify(t.clicks));
  eq(t.hidden.value, 'A', '隐藏域 A');
}

/* -------- 4. 多选按集合写 -------- */
console.log('\n[4] fillChoice：多选写多个，重复调用不丢');
{
  const t = makeQuestion({ labels: ['A', 'B', 'C', 'D'], type: 'multiple' });
  LG.fillChoice(t.q, '答案：ACD');
  eq(t.clicks.sort(), ['A', 'C', 'D'], 'A、C、D 各点一次');
  const got = t.hidden.value.split('').sort().join('');
  eq(got, 'ACD', '隐藏域 ACD');
  const clicksBefore = t.clicks.length;
  LG.fillChoice(t.q, '答案：ACD');
  eq(t.clicks.length, clicksBefore, '第二次调用没有再点');
  eq(t.hidden.value.split('').sort().join(''), 'ACD', '答案仍在');
}

/* -------- 5. 判断题 -------- */
console.log('\n[5] fillJudgeByText：对/错 → 正确选项，幂等');
{
  const t = makeQuestion({
    labels: ['A', 'B'],
    type: 'judge',
    values: { A: 'true', B: 'false' },
  });
  const r = LG.fillJudgeByText(t.q, '对');
  ok(r === true, '写入成功');
  eq(t.clicks, ['A'], '点了 A');
  eq(t.hidden.value, 'true', '隐藏域 true');
  const n = t.clicks.length;
  LG.fillJudgeByText(t.q, '对');
  eq(t.clicks.length, n, '重复调用不再点');
  eq(t.hidden.value, 'true', '仍是 true');
}

/* -------- 6. 重入保护 -------- */
console.log('\n[6] run()：并发调用被挡住');
(async () => {
  ctx.window.__CX_LEGACY_RUNNING__ = true;
  const r = await LG.run({ modelConfig: null });
  ok(r && r.ok === false, '第二次调用被拒绝', JSON.stringify(r && r.ok));
  ok(/忽略/.test(String(r && r.hint)), '提示里说明了忽略的原因');
  ctx.window.__CX_LEGACY_RUNNING__ = false;

  /* -------- 7. verifyPage -------- */
  console.log('\n[7] verifyPage：按页面最终状态统计');
  const t1 = makeQuestion({ labels: ['A', 'B'], type: 'single', qid: '11', index: 1 });
  const t2 = makeQuestion({ labels: ['A', 'B'], type: 'single', qid: '12', index: 2 });
  LG.fillChoice(t1.q, 'B');
  const v = LG.verifyPage([t1.q, t2.q]);
  eq(v.total, 2, '总数 2');
  eq(v.unansweredCount, 1, '未作答 1');
  eq(v.unanswered[0].index, 2, '未作答的是第 2 题');

  console.log('\n结果：' + passes + ' 通过，' + failures + ' 失败');
  process.exit(failures ? 1 : 0);
})();
