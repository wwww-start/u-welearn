// 学习通全链路审计回归测试（刷课、视频内嵌题、答题、DeepSeek V4.1 Flash、页面模型）
// 用法：node tests/xuexitong-audit-regression.cjs
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeQuestion } = require('./lib/fake-xxt.cjs');

const ROOT = path.join(__dirname, '..');
let passed = 0;
let failed = 0;

function ok(cond, msg) {
  if (cond) {
    passed++;
    console.log('  PASS  ' + msg);
  } else {
    failed++;
    console.log('  FAIL  ' + msg);
  }
}

function loadScripts(files, extraCtx) {
  const ctx = Object.assign(
    {
      console: { log() {}, warn() {}, info() {}, error() {} },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      URL,
      URLSearchParams,
      AbortSignal,
      btoa,
      Uint8Array,
      ArrayBuffer,
      TextEncoder,
      JSON,
      Math,
      Number,
      String,
      Promise,
      Error,
      Map,
      Set,
      WeakSet,
      Object,
      Array,
      RegExp,
      Date,
      parseFloat,
      parseInt,
      isNaN,
      isFinite,
      Event: function Event(t) { this.type = t; },
      InputEvent: function InputEvent(t) { this.type = t; },
      window: null,
      location: {
        hostname: 'mooc1.chaoxing.com',
        pathname: '/mycourse/studentstudy',
        search: '?courseId=100&clazzId=200',
        href: 'https://mooc1.chaoxing.com/mycourse/studentstudy?courseId=100&clazzId=200',
      },
      document: {
        hidden: false,
        visibilityState: 'visible',
        body: { innerText: '' },
        documentElement: { getAttribute: () => null },
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: () => null,
      },
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      chrome: {
        runtime: {
          sendMessage: (_m, cb) => cb && cb({ success: true, data: '' }),
          onMessage: { addListener() {} },
          lastError: undefined,
        },
        storage: {
          local: { get: (_k, cb) => cb && cb({}), set() {}, remove() {} },
          sync: { get: async () => ({}) },
        },
      },
    },
    extraCtx || {}
  );
  ctx.window = ctx;
  ctx.window.addEventListener = () => {};
  vm.createContext(ctx);
  for (const f of files) {
    const code = fs.readFileSync(path.join(ROOT, f), 'utf8');
    vm.runInContext(code, ctx, { filename: f });
  }
  return ctx;
}

(async () => {
  console.log('\n[1] 页面模型：多域名识别、个人空间识别、排除 answertype 隐藏域');
  {
    const c1 = loadScripts(['modules/xuexitong-page-model.js'], {
      location: { hostname: 'i.chaoxing.com', pathname: '/base', search: '?ws=1', href: 'https://i.chaoxing.com/base?ws=1' },
    });
    ok(c1.CXModel.detectSite() === 'chaoxing', 'i.chaoxing.com 识别为 chaoxing');
    ok(c1.CXModel.detectPageType() === 'space', 'i.chaoxing.com/base 识别为 space');

    const c2 = loadScripts(['modules/xuexitong-page-model.js'], {
      location: { hostname: 'mooc1.cxfanya.com', pathname: '/mooc2-ans/mycourse/stu', search: '', href: 'https://mooc1.cxfanya.com/mooc2-ans/mycourse/stu' },
    });
    ok(c2.CXModel.detectSite() === 'chaoxing', 'cxfanya.com 识别为 chaoxing');
    ok(c2.CXModel.detectPageType() === 'course-home', 'mycourse/stu 识别为 course-home');

    const c3 = loadScripts(['modules/xuexitong-page-model.js'], {
      location: { hostname: 'mooc1.chaoxing.cn', pathname: '/mooc2/work/dowork', search: '', href: 'https://mooc1.chaoxing.cn/mooc2/work/dowork' },
    });
    ok(c3.CXModel.detectSite() === 'chaoxing', 'chaoxing.cn 识别为 chaoxing');

    // 模拟 answertype 在 answer 前面：readAnswers 必须排除 answertype
    const fakeLi = {
      querySelector(sel) {
        if (sel.includes(':not([id^="answertype"])')) return { value: '' };
        if (sel.includes('input[id^="answer"]')) return { value: '0' };
        return null;
      },
    };
    const ans = c3.CXModel.readAnswers(fakeLi);
    ok(ans.mine === '', 'readAnswers 排除 answertype<qid> 隐藏域，未答题 mine 为空');
  }

  console.log('\n[2] DeepSeek V4.1 Flash：askLettersOnly 解包 JSON、多模态 400 自动降级文本、代码块 JSON 解析');
  {
    const sent = [];
    const ctx = loadScripts(['modules/xuexitong-page-model.js', 'modules/xuexitong-answer.js', 'modules/xuexitong-ai.js'], {
      chrome: {
        runtime: {
          sendMessage(msg, cb) {
            sent.push(msg);
            if (msg.action === 'callAI') {
              // 场景 A：askLettersOnly 收到 JSON {"answer":"C"}
              if (msg.prompt && msg.prompt.includes('只输出正确选项的字母')) {
                return cb({ success: true, data: '{"answer":"C"}' });
              }
              // 场景 B：带图请求被网关 400 拒绝，纯文本降级成功
              if (msg.imageDataUrl) {
                return cb({ success: false, error: 'API请求失败 (400): unknown variant `image_url`' });
              }
              return cb({ success: true, data: '```json\n{"answer":"AC","confidence":0.95}\n```' });
            }
            cb({ success: true });
          },
          lastError: undefined,
        },
      },
    });

    const q = {
      type: 'single',
      stem: { text: '下列哪项是正确的？', images: [] },
      options: [{ label: 'A', text: '甲' }, { label: 'B', text: '乙' }, { label: 'C', text: '丙' }],
    };
    const rLetters = await ctx.CXAI.askLettersOnly(q, { model: 'deepseek-flash' }, null);
    ok(rLetters.ok && rLetters.text === 'C', 'askLettersOnly 正确解析 {"answer":"C"} 为 C（而非 ANSWER）');

    const rFallback = await ctx.CXAI.askByModel(
      { type: 'multiple', stem: { text: '下列关于深度学习的说法正确的是？', images: [] }, options: [{ label: 'A', text: '1' }, { label: 'C', text: '2' }] },
      { model: 'deepseek-flash' },
      'data:image/png;base64,AAAA'
    );
    ok(rFallback.ok && rFallback.text === 'AC' && rFallback.via === 'model', '多模态 400 拒绝 image_url 时自动降级纯文本并解析 ```json 围栏');
  }

  console.log('\n[3] background.js：max_tokens 超过上限 400 自动回退 8192');
  {
    const reqs = [];
    const bgListeners = [];
    const bgCtx = {
      console: { log() {}, warn() {} },
      setTimeout, clearTimeout, AbortSignal, btoa, URL, URLSearchParams,
      TextEncoder, Uint8Array, ArrayBuffer, JSON, Math, Number, String, Promise, Error,
      fetch: async (_url, opts) => {
        const body = JSON.parse(opts.body);
        reqs.push(body.max_tokens);
        if (body.max_tokens > 8192) {
          return { ok: false, status: 400, text: async () => 'Invalid max_tokens: must be <= 8192' };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: '{"answer":"A"}' }, finish_reason: 'stop' }] }),
          text: async () => '',
        };
      },
      chrome: {
        runtime: { onMessage: { addListener: (fn) => bgListeners.push(fn) }, onInstalled: { addListener() {} } },
        storage: { sync: { get: async () => ({ aiModels: [], activeModelId: 'builtin-deepseek-v41-flash' }) } },
        sidePanel: { setPanelBehavior() {} },
        action: { onClicked: { addListener() {} } },
        tabs: { captureVisibleTab: async () => '' },
        scripting: { executeScript: async () => [] },
      },
    };
    vm.createContext(bgCtx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8'), bgCtx);
    const res = await new Promise((resolve) => {
      bgListeners[0](
        { action: 'callAI', config: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'sk-test' }, prompt: 'hi', maxTokens: 16384 },
        {},
        resolve
      );
    });
    ok(res.success && reqs[0] === 16384 && reqs[1] === 8192, 'background.js 遇到 400 max_tokens 自动回退 8192 成功');
  }

  console.log('\n[4] 现代答题 & 旧版答题：多选重答取消多余旧选项、判断题否定语义、多空填空、公式正则');
  {
    const ctx = loadScripts(['modules/xuexitong-page-model.js', 'modules/xuexitong-answer.js', 'modules/xuexitong-legacy.js']);

    // 4a. 多选重答：原选 AB，目标 AC → 必须取消 B、选 C，最终为 AC
    const mModern = makeQuestion({ labels: ['A', 'B', 'C', 'D'], type: 'multiple', selected: ['A', 'B'] });
    const appliedModern = await ctx.CXAnswer.applyOne(mModern.q, { labels: ['A', 'C'], texts: [] });
    ok(appliedModern && mModern.hidden.value === 'AC', 'CXAnswer.applyOne 多选重答 AB → AC 正确取消多余选项 B');

    const mLegacy = makeQuestion({ labels: ['A', 'B', 'C', 'D'], type: 'multiple', selected: ['A', 'B'] });
    const appliedLegacy = ctx.CXLegacy.fillChoice(mLegacy.q, 'AC');
    ok(appliedLegacy && mLegacy.hidden.value === 'AC', 'CXLegacy.fillChoice 多选重答 AB → AC 正确取消多余选项 B');

    // 4b. 判断题否定词不被 /对/ 误判
    const j1 = makeQuestion({ labels: ['A', 'B'], type: 'judge', values: { A: 'true', B: 'false' } });
    ctx.CXLegacy.fillJudgeByText(j1.q, '不对');
    ok(j1.hidden.value === 'false', 'CXLegacy.fillJudgeByText("不对") 填 false 而非 true');

    const j2 = makeQuestion({ labels: ['A', 'B'], type: 'judge', values: { A: 'true', B: 'false' } });
    ctx.CXLegacy.fillJudgeByText(j2.q, '不正确');
    ok(j2.hidden.value === 'false', 'CXLegacy.fillJudgeByText("不正确") 填 false 而非 true');

    const j3 = makeQuestion({ labels: ['A', 'B'], type: 'judge', values: { A: 'true', B: 'false' } });
    ctx.CXLegacy.fillJudgeByText(j3.q, 'A');
    ok(j3.hidden.value === 'true', 'CXLegacy.fillJudgeByText("A") 正确识别选项字母');

    // 4c. 多空填空题填写全部编辑器
    function makeEditor() {
      const body = {
        innerText: '',
        innerHTML: '',
        focus() {},
        appendChild(n) { this.innerText += (n.text || ''); },
        dispatchEvent() {},
        ownerDocument: null,
      };
      const doc = {
        defaultView: { focus() {}, InputEvent: function () {}, Event: function () {} },
        getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
        createRange: () => ({ selectNodeContents() {} }),
        execCommand: (_c, _u, v) => { body.innerText = v; return true; },
        createElement: () => ({ text: '\n' }),
        createTextNode: (t) => ({ text: t }),
      };
      body.ownerDocument = doc;
      return {
        container: { id: '', ownerDocument: { defaultView: {}, querySelector: () => null, getElementById: () => null }, closest: () => null },
        iframe: null,
        body,
      };
    }
    const ed1 = makeEditor();
    const ed2 = makeEditor();
    const filledMulti = await ctx.CXLegacy.fillText({ editors: [ed1, ed2] }, ['10', '20']);
    ok(filledMulti && ed1.body.innerText === '10' && ed2.body.innerText === '20', 'CXLegacy.fillText 支持多空填空（数组）');

    const ed3 = makeEditor();
    const ed4 = makeEditor();
    const filledComma = await ctx.CXLegacy.fillText({ editors: [ed3, ed4] }, 'alpha, beta');
    ok(filledComma && ed3.body.innerText === 'alpha' && ed4.body.innerText === 'beta', 'CXLegacy.fillText 支持多空填空（逗号分隔）');

    // 4c-2. 实页 Q6 懒加载 .InpDIV 填空占位：自动点击激活并双空写入
    const inpClicks = [];
    const inp1 = { textContent: '', click() { inpClicks.push(1); } };
    const inp2 = { textContent: '', click() { inpClicks.push(2); } };
    const ta1 = { value: '', dispatchEvent() {} };
    const ta2 = { value: '', dispatchEvent() {} };
    const q6Node = {
      querySelectorAll(sel) {
        if (sel === '.InpDIV') return [inp1, inp2];
        if (sel === 'textarea') return [ta1, ta2];
        return [];
      },
    };
    const filledLazy = await ctx.CXLegacy.fillText({ node: q6Node, editors: [] }, ['public', 'private']);
    ok(
      filledLazy && inpClicks.join(',') === '1,2' && ta1.value === 'public' && ta2.value === 'private' && inp1.textContent === 'public',
      'Q6 懒加载 .InpDIV 填空题自动点击激活并双空写入 textarea 与展示层'
    );
    const vLazy = ctx.CXLegacy.verifyPage([{ seq: 5, index: 6, type: 'fill', editors: [], node: q6Node }]);
    ok(vLazy.unansweredCount === 0, 'verifyPage 正确识别 .InpDIV / textarea 已填写状态');

    // 4d. verifyAll 识别现代填空 textarea 已填
    const modernFillQ = {
      index: 1,
      type: 'fill',
      stem: { text: '填空题' },
      options: [],
      editors: [],
      node: {
        querySelector: () => null,
        querySelectorAll(sel) {
          if (sel.includes('textarea')) return [{ value: '42', isContentEditable: false }];
          return [];
        },
      },
    };
    const vFill = ctx.CXAnswer.verifyAll([modernFillQ]);
    ok(vFill.unansweredCount === 0, 'CXAnswer.verifyAll 正确识别现代填空题 textarea 已作答');

    // 4e. 实测已完成章节测验（5 题 .TiMu 无 li[qid]、无 .edui-editor、无 .btnSubmit）直接跳过不调 AI
    const roDoc = { querySelector: () => null };
    const roQs = [
      { seq: 0, index: 1, type: 'single', options: [], editors: [], doc: roDoc },
      { seq: 1, index: 2, type: 'single', options: [], editors: [], doc: roDoc },
    ];
    ok(ctx.CXLegacy.isReadonlyCompleted(roQs) === true, '已完成章节测验（无选项/无编辑器/无提交按钮）被识别为只读已完成');
    ok(ctx.CXLegacy.isReadonlyCompleted([{ seq: 0, options: [{ label: 'A' }], editors: [], doc: roDoc }]) === false, '含可作答选项的测验不被误判为只读');
    // 4f. 跨 scrolling="no" 4121px iframe 精确下拉 + 高题干(678px)防误拒 + 冰蓝高亮框状态流转
    const leftScroller = {
      scrollTop: 0,
      scrollHeight: 4200,
      clientHeight: 720,
      scrollTo(o) { this.scrollTop = o.top; },
    };
    const q7Classes = new Set();
    const appendedBadges = [];
    const q7Node = {
      classList: {
        add(...cs) { cs.forEach((c) => q7Classes.add(c)); },
        remove(...cs) { cs.forEach((c) => q7Classes.delete(c)); },
      },
      querySelector: () => appendedBadges[0] || null,
      appendChild(b) { appendedBadges.push(b); },
      getBoundingClientRect: () => ({ x: 40, y: 3110 - leftScroller.scrollTop, width: 760, height: 678 }),
      ownerDocument: null,
    };
    const scrollCtx = loadScripts(['modules/xuexitong-page-model.js', 'modules/xuexitong-legacy.js'], {
      innerWidth: 1200,
      innerHeight: 720,
      document: {
        hidden: false,
        visibilityState: 'visible',
        head: { appendChild() {} },
        body: { innerText: '', scrollHeight: 720, clientHeight: 720 },
        documentElement: { getAttribute: () => null, scrollHeight: 720, clientHeight: 720 },
        scrollingElement: { scrollHeight: 720, clientHeight: 720 },
        getElementById: () => null,
        createElement: (tag) => ({ tagName: tag.toUpperCase(), className: '', textContent: '', remove() {} }),
        querySelector: () => null,
        querySelectorAll(sel) {
          if (sel === '.left') return [leftScroller];
          return [];
        },
      },
    });
    q7Node.ownerDocument = scrollCtx.document;
    scrollCtx.CXModel.scrollToQuestion(q7Node, scrollCtx.document, { smooth: true, topMargin: 56 });
    ok(leftScroller.scrollTop === 3110 - 56, 'scrollToQuestion 精确滚动外层 .left 容器到 Q7 (scrollTop=3054)');
    const visQ7 = await scrollCtx.CXLegacy.ensureVisible({ node: q7Node, doc: scrollCtx.document }, 2);
    ok(visQ7.ok === true, 'ensureVisible 放行 678px 高题干在 720px 视口内正常截屏（不再误判跳过）');

    scrollCtx.CXModel.markQuestion(q7Node, 'active', 'AI 作答中…');
    ok(q7Classes.has('cx-q-active') && appendedBadges[0].textContent === 'AI 作答中…', 'markQuestion(active) 套上冰蓝作答框与角标');
    scrollCtx.CXModel.markQuestion(q7Node, 'done', '✓ 已填写');
    ok(q7Classes.has('cx-q-done') && !q7Classes.has('cx-q-active'), 'markQuestion(done) 切换为绿色完成框');
    scrollCtx.CXModel.markQuestion(q7Node, 'error', '! 仍未填');
    ok(q7Classes.has('cx-q-error') && !q7Classes.has('cx-q-done'), 'markQuestion(error) 切换为红色需核对框');
  }

  console.log('\n[5] 刷视频控制器：多选内嵌题、AI 失败可重试、目录防死循环、ended 不重播');
  {
    let playCalls = 0;
    const cat0 = { className: 'posCatalog_select', isConnected: true, getClientRects: () => [{ width: 10, height: 10 }] };
    const cat1 = { className: 'posCatalog_select posCatalog_active', isConnected: true, getClientRects: () => [{ width: 10, height: 10 }] };
    const cat2 = { className: 'posCatalog_select', isConnected: true, getClientRects: () => [{ width: 10, height: 10 }] };

    let aiCallCount = 0;
    const submitClicks = [];
    const optClicks = [];
    const optA = { tagName: 'LI', textContent: 'A 选项一', querySelector: () => ({ checked: false, click() { this.checked = true; optClicks.push('A'); } }), click() { optClicks.push('A-li'); } };
    const optB = { tagName: 'LI', textContent: 'B 选项二', querySelector: () => ({ checked: false, click() { this.checked = true; optClicks.push('B'); } }), click() { optClicks.push('B-li'); } };
    const optC = { tagName: 'LI', textContent: 'C 选项三', querySelector: () => ({ checked: false, click() { this.checked = true; optClicks.push('C'); } }), click() { optClicks.push('C-li'); } };
    const submitBtn = { isConnected: true, textContent: '提交', getClientRects: () => [{ width: 40, height: 20 }], removeAttribute() {}, click() { submitClicks.push(1); } };
    const quizRoot = {
      isConnected: true,
      textContent: '多选题 共1题，已答对0题 下列哪些是正确的？ A 选项一 B 选项二 C 选项三 提交',
      getClientRects: () => [{ width: 300, height: 200 }],
      querySelector(sel) {
        if (sel.includes('videoquiz-submit')) return submitBtn;
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes('ans-videoquiz-opt')) return [optA, optB, optC];
        if (sel.includes('a,button,div,span')) return [submitBtn];
        return [];
      },
    };
    const fakeVideoDoc = {
      body: { innerText: '' },
      querySelector: () => null,
      querySelectorAll(sel) {
        if (sel === 'div,section,form') return [quizRoot];
        return [];
      },
    };
    const fakeVideo = {
      ownerDocument: fakeVideoDoc,
      duration: 120,
      currentTime: 120,
      playbackRate: 2,
      paused: true,
      ended: true,
      muted: false,
      addEventListener() {},
      play: () => { playCalls++; return Promise.resolve(); },
      pause() {},
    };

    const ctx = loadScripts(
      ['modules/xuexitong-page-model.js', 'modules/xuexitong-answer.js', 'modules/xuexitong-ai.js', 'modules/xuexitong-video.js'],
      {
        document: {
          hidden: false,
          visibilityState: 'visible',
          body: { innerText: '' },
          documentElement: { getAttribute: () => null },
          querySelector: () => null,
          querySelectorAll(sel) {
            if (sel.includes('posCatalog_select')) return [cat0, cat1, cat2];
            return [];
          },
          getElementById: () => null,
        },
        chrome: {
          runtime: {
            sendMessage(msg, cb) {
              if (msg.action === 'getActiveModelConfig') return cb({ success: true, config: { model: 'deepseek-flash' } });
              if (msg.action === 'callAI') {
                aiCallCount++;
                if (aiCallCount === 1) return cb({ success: false, error: '临时网络错误' });
                return cb({ success: true, data: '{"answer":"AC"}' });
              }
              cb({ success: true });
            },
            lastError: undefined,
          },
          storage: { local: { get: (_k, cb) => cb && cb({}), set() {}, remove() {} } },
        },
      }
    );

    const nextBtn = ctx.CXVideo.findNextButton();
    ok(nextBtn === cat2, 'findNextButton 定位 posCatalog_active 后的下一项（而非因 posCatalog_select 死循环点第 1 项）');

    const qInfo = ctx.CXVideo.readQuiz(quizRoot);
    ok(qInfo.type === 'multiple', 'readQuiz 正确识别多选题类型为 multiple');

    const firstTry = await ctx.CXVideo.handleVideoQuiz(fakeVideo, true, quizRoot);
    ok(firstTry === false && submitClicks.length === 0, '视频内嵌题 AI 首次失败时不提交且不永久锁死');

    const secondTry = await ctx.CXVideo.handleVideoQuiz(fakeVideo, true, quizRoot);
    ok(secondTry === true && optClicks.join(',') === 'A,C' && submitClicks.length === 1, '视频内嵌题重试成功且多选 A、C 全部选中并提交');

    // 验证 ended 视频不会被 keepAlive 重新 play
    ctx.CXVideo.start({ autoNext: false, autoAnswer: false });
    ctx.CXVideo.stop();
    ok(playCalls === 0, 'video.ended=true 时不会触发 keepAlive 重播');

    // 验证同页多视频时，第 1 个 ended 后自动选第 2 个未播完视频
    const v1 = { ended: true, paused: true, currentTime: 60, duration: 60 };
    const v2 = { ended: false, paused: false, currentTime: 10, duration: 100 };
    const ctxMulti = loadScripts(
      ['modules/xuexitong-page-model.js', 'modules/xuexitong-video.js'],
      {
        document: {
          hidden: false,
          visibilityState: 'visible',
          body: { innerText: '' },
          documentElement: { getAttribute: () => null },
          querySelector: () => null,
          querySelectorAll(sel) {
            if (sel === 'video') return [v1, v2];
            return [];
          },
          getElementById: () => null,
        },
      }
    );
    ok(ctxMulti.CXVideo.getVideo() === v2, '同页多视频时，第 1 个播完后 getVideo() 自动切到第 2 个未播完视频');

    // 验证 checkStall 在 !video.paused 且停滞超时时真正执行 pause+play 轻推恢复
    let stallPause = 0;
    let stallPlay = 0;
    const stalledV = {
      ended: false,
      paused: false,
      currentTime: 25,
      duration: 120,
      muted: false,
      pause() { stallPause++; },
      play() { stallPlay++; return Promise.resolve(); },
    };
    const origNow = Date.now;
    let fakeNow = 100000;
    const ctxStall = loadScripts(
      ['modules/xuexitong-page-model.js', 'modules/xuexitong-video.js'],
      { Date: Object.assign(function () { return new origNow(); }, { now: () => fakeNow }) }
    );
    ctxStall.CXVideo.checkStall(stalledV); // 记录初始时间
    fakeNow += 10000; // 10s 无进度增长（> 8s 阈值）
    ctxStall.CXVideo.checkStall(stalledV);
    ok(stallPause === 1 && stallPlay === 1 && stalledV.currentTime < 25, 'checkStall 卡顿超时后真正执行 pause + 轻推 currentTime + play 恢复');
  }

  console.log('\n结果：' + passed + ' 通过，' + failed + ' 失败');
  process.exit(failed ? 1 : 0);
})();
