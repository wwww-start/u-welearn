// 答题写入的幂等性 / 字母抽取 单元测试
//
// 背景（用户实测现象）：
//   "选了以后又清除了选项（选了，但到下一题时上一题变成没有选的）"
// 根因：学习通的选项点击是**开关**语义（span.num_option.check_answer 加上/去掉），
//      旧代码每轮都盲点一遍，同一选项被点到第二次就把答案自己取消掉了。
//
// 用法：node tests/answer-apply.cjs
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeQuestion } = require('./lib/fake-xxt.cjs');

const SRC = path.join(__dirname, '..', 'modules', 'xuexitong-answer.js');
const src = fs.readFileSync(SRC, 'utf8');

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

function loadModule() {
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
  };
  ctx.window = ctx;
  ctx.window.CXModel = {
    isAnswerSheetNode: () => false,
    extractQuestions: () => [],
    extractQuestionsDeep: () => [],
  };
  ctx.window.CXAI = { RELATION: { WORK: 'work', EXAM: 'exam' } };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx.window.CXAnswer;
}

const CX = loadModule();

/* ---------------- 1. 字母抽取 ---------------- */
console.log('\n[1] pickAnswerLetters —— 只认答案，不扒解释文字');
const L4 = ['A', 'B', 'C', 'D'];

eq(
  CX.pickAnswerLetters('C、AGI 是通用人工智能的缩写', { type: 'single', labels: L4 }),
  ['C'],
  '单选：解释文字里的 AGI 不会被当成选项'
);
eq(
  CX.pickAnswerLetters('答案是 C', { type: 'single', labels: L4 }),
  ['C'],
  '单选："答案是 C"'
);
eq(
  CX.pickAnswerLetters('答案：A。因为 API 是应用程序接口', { type: 'single', labels: L4 }),
  ['A'],
  '单选："答案：A" 后面接 API 不会被误抽'
);
eq(
  CX.pickAnswerLetters('ACD', { type: 'multiple', labels: L4 }),
  ['A', 'C', 'D'],
  '多选：连写 ACD 正常展开'
);
eq(
  CX.pickAnswerLetters('答案：AC', { type: 'multiple', labels: L4 }),
  ['A', 'C'],
  '多选："答案：AC"'
);
eq(
  CX.pickAnswerLetters('B. 完整度', { type: 'single', labels: L4 }),
  ['B'],
  '单选："B. 完整度" 前缀式'
);
eq(
  CX.pickAnswerLetters('答案是 A，C 项虽然也对但不是最佳', { type: 'single', labels: L4 }),
  ['A'],
  '单选：答案指示词之后的第一个字母优先'
);
eq(
  CX.pickAnswerLetters('对', { type: 'judge', labels: ['A', 'B'] }),
  [],
  '判断题：语义答案不返回字母（交给语义映射）'
);

/* ---------------- 2. 选中状态判定 ---------------- */
console.log('\n[2] isOptionSelected —— 认出 check_answer');
{
  const t = makeQuestion({ labels: L4, type: 'single', selected: ['C'] });
  const optC = t.q.options.find((o) => o.label === 'C');
  const optA = t.q.options.find((o) => o.label === 'A');
  ok(CX.isOptionSelected(optC.node) === true, '已选 C 被识别为选中');
  ok(CX.isOptionSelected(optA.node) === false, '未选 A 被识别为未选中');
}

/* ---------------- 3. 幂等点击（核心回归） ---------------- */
console.log('\n[3] clickOption —— 已选中就不点（开关语义下重复点=取消）');
{
  const t = makeQuestion({ labels: L4, type: 'single', selected: ['C'] });
  const r = CX.clickOption(t.q, 'C');
  ok(r === true, '返回值仍是"已选中"');
  eq(t.clicks, [], '已选中的 C 一次都没有被点击');
  eq(t.hidden.value, 'C', '隐藏域仍然是 C');
}
{
  const t = makeQuestion({ labels: L4, type: 'single', selected: ['C'] });
  CX.clickOption(t.q, 'A');
  eq(t.clicks, ['A'], '改选 A：只点了一次 A');
  eq(t.hidden.value, 'A', '隐藏域变成 A');
}
{
  const t = makeQuestion({ labels: L4, type: 'single' });
  CX.clickOption(t.q, 'C');
  eq(t.clicks, ['C'], '未选题只点一次');
  eq(t.hidden.value, 'C', '隐藏域写入 C');
}

/* ---------------- 4. applyOne 重复执行必须不丢答案 ---------------- */
console.log('\n[4] applyOne 连续跑两次 —— 答案不能被自己抹掉');
(async () => {
  {
    const t = makeQuestion({ labels: L4, type: 'single' });
    const answer = { labels: ['C'], texts: [] };
    const r1 = await CX.applyOne(t.q, answer);
    const r2 = await CX.applyOne(t.q, answer);
    ok(r1 === true, '第 1 次 applyOne 成功');
    ok(r2 === true, '第 2 次 applyOne 成功（幂等）');
    eq(t.hidden.value, 'C', '两次之后隐藏域仍是 C');
    eq(t.clicks, ['C'], '全程只点了一次 C');
  }
  {
    const t = makeQuestion({ labels: L4, type: 'multiple' });
    const answer = { labels: ['A', 'C'], texts: [] };
    await CX.applyOne(t.q, answer);
    await CX.applyOne(t.q, answer);
    eq(t.clicks.slice().sort(), ['A', 'C'], '多选 A、C 各点一次');
    eq(t.hidden.value.split('').sort().join(''), 'AC', '多选隐藏域 = AC');
  }
  {
    const t = makeQuestion({ labels: ['A', 'B'], type: 'judge', values: { A: 'true', B: 'false' } });
    const r = await CX.applyOne(t.q, { labels: ['A'], texts: [] });
    ok(r === true, '判断题写入成功');
    eq(t.hidden.value, 'true', '判断题隐藏域 = true');
    await CX.applyOne(t.q, { labels: ['A'], texts: [] });
    eq(t.hidden.value, 'true', '判断题重复执行仍为 true');
    eq(t.clicks, ['A'], '判断题只点过一次');
  }

  /* ---------------- 5. 回读统计 ---------------- */
  console.log('\n[5] verifyAll —— 以页面最终状态为准');
  {
    const t1 = makeQuestion({ labels: ['A', 'B'], type: 'single', index: 1 });
    const t2 = makeQuestion({ labels: ['A', 'B'], type: 'single', qid: '2', index: 2 });
    await CX.applyOne(t1.q, { labels: ['B'], texts: [] });
    const v = CX.verifyAll([t1.q, t2.q]);
    ok(v.total === 2, '总数 2');
    ok(v.unansweredCount === 1, '未作答 1 题');
    ok(v.unanswered[0] && v.unanswered[0].index === 2, '未作答的是第 2 题');
  }

  /* ---------------- 6. 读不出状态时绝不重复点 ---------------- */
  console.log('\n[6] applyOne —— 页面读不出选中状态时不做补点（否则等于取消）');
  {
    const t = makeQuestion({ labels: L4, type: 'single', silent: true });
    const r = await CX.applyOne(t.q, { labels: ['C'], texts: [] });
    ok(r === true, '算作已写入（点击确实发生了）');
    eq(t.clicks, ['C'], '只点了一次，没有因为"校验不到"而补点');
  }

  console.log('\n结果：' + passes + ' 通过，' + failures + ' 失败');
  process.exit(failures ? 1 : 0);
})();
