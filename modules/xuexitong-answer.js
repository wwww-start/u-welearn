/**
 * 学习通答题控制器（作业 / 章节测验）
 *
 * 实测 DOM（2026-10）：
 *   容器 .fanyaMarking / .TiMu
 *   单题 .questionLi
 *   选项 .mark_letter li[role="option"]
 *   确认弹窗 #popok / #popno
 *   提交区 .problem-fixedbar（旧版）/ 页面底部按钮（新版）
 *
 * 策略：
 *   1. 若页面已含正确答案（回顾态 .rightAnswerContent），直接采用
 *   2. 否则走 AI：先 coze（图片，绕字体加密），失败再 model（DeepSeek，纯文本题）
 *   3. 填完核对 DOM，再提交；提交后校验得分/标记
 */
(function () {
  "use strict";

  // 防重复注入
  if (window.CXAnswer) return;
  const state = {
    running: false,
    paused: false,
    results: [],
    logs: [],
    stats: { total: 0, answered: 0, submitted: 0, failed: 0, alreadyAnswered: 0 },
  };

  function log(msg, level) {
    const line = { ts: Date.now(), level: level || "info", msg: String(msg) };
    state.logs.push(line);
    if (state.logs.length > 500) state.logs.shift();
    (level === "error" ? console.warn : console.log)("[学习通·答题]", msg);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------------- 答案归一化 ---------------- */

  /** 把 AI 返回的文本/数组统一成 {labels:[], texts:[]} */
  function normalizeAnswer(raw, question) {
    const out = { labels: [], texts: [], raw: raw };

    if (Array.isArray(raw)) {
      out.texts = raw.map((v) => String(v).trim()).filter(Boolean);
      // 若元素是纯字母，转 labels
      if (out.texts.every((t) => /^[A-Za-z]$/.test(t))) {
        out.labels = out.texts.map((t) => t.toUpperCase());
        out.texts = [];
      }
      return out;
    }

    const s = String(raw == null ? "" : raw).trim();

    // 0) 选项字母：统一交给 pickAnswerLetters。
    //    旧实现在这里用 /[^A-Z]/g 全量扒字母，"C、AGI 是…" 会扒出 C/A/G/I，
    //    单选于是被连点两个选项 —— 既是"选了又被清除"的来源，也是错题的来源。
    if (question.options.length) {
      const letters = pickAnswerLetters(s, {
        type: question.type,
        labels: question.options.map((o) => o.label),
      });
      if (letters.length) {
        out.labels = letters;
        return out;
      }
    }

    // 2.5) 判断题语义映射：AI 常答「对/错/√/×/正确/错误」，选项文本却是「正确/错误」或 T/F
    if (question.options.length >= 2 && (question.type === "judge" || question.options.length === 2)) {
      const YES = /^(对|正确|是|√|✓|true|t|yes|y)$/i;
      const NO = /^(错|错误|否|×|✗|false|f|no|n)$/i;
      const val = s.replace(/[。．.\s]/g, "");
      const isYes = YES.test(val);
      const isNo = NO.test(val);
      if (isYes || isNo) {
        const pick = question.options.find((o) => {
          const t = (o.text || "").trim().replace(/[。．.\s]/g, "");
          return isYes ? YES.test(t) : NO.test(t);
        }) || question.options[isYes ? 0 : 1];
        if (pick) {
          out.labels = [pick.label];
          return out;
        }
      }
    }

    // 3) 与选项文本匹配
    if (question.options.length) {
      for (const opt of question.options) {
        const t = (opt.text || "").trim();
        if (t && (s === t || s.includes(t))) out.labels.push(opt.label);
      }
      if (out.labels.length) return out;
    }

    // 4) 当作填空/简答文本
    out.texts = [s];
    return out;
  }

  /**
   * 题干文本是否可用。
   * 学习通的字体加密会渲染成"寙寑寗线"这类生僻字，特征是：
   * 几乎不含常用汉字、或出现私有区字符。文本可信时就没必要截图。
   */
  function looksEncrypted(text) {
    const t = String(text || "").trim();
    if (t.length < 4) return true;
    if (/[\uE000-\uF8FF]/.test(t)) return true;              // 私有区字符
    if (/锟斤拷|ï¿½/.test(t)) return true;                     // 编码损坏
    const cjk = (t.match(/[\u4e00-\u9fa5]/g) || []).length;
    if (cjk === 0) return true;
    // 字体加密的特征：整段几乎没有虚词/高频字（"的了在是和与不这可以对于"等），
    // 而是随机生僻字映射。用高频字密度判断比"是否含某个字"稳得多。
    const HOT = /[的是了在和与有不这个们上中下可以对于来到会能要就都而及其之者也把让从给为]/g;
    const hot = (t.match(HOT) || []).length;
    if (hot / cjk < 0.08) return true;
    return false;
  }
  /** 题干是否"公式/矩阵类"（图片公式 or 含数学符号）——这类题模型容易算错 */
  function isFormulaHeavy(question) {
    try {
      if (question.stem && question.stem.images && question.stem.images.length) return true;
      const t = String((question.stem && question.stem.text) || "");
      return /[√∫∑∏πλθ≤≥≠∞]|\\frac|\\sqrt|\\begin|[xyz]\s*\^|\d\s*[+-]\s*\d\s*[xyz]|矩阵|二次型|行列式|特征值|正交/.test(t);
    } catch (_) {
      return false;
    }
  }

  /* ---------------- 答案字母抽取（可单测） ---------------- */

  /**
   * 从 AI 返回文本里抽选项字母。
   *
   * 旧实现是 raw.replace(/[^A-Z]/g,"")，只要文本里出现大写字母就全收，
   * 于是「C、AGI 是通用人工智能的缩写…」被抽成 C/A/G/I，过滤成 A 和 C，
   * 单选题被连点两下：先选 C 再选 A（或反过来），
   * 表现就是**用户看到的"选了以后又被清掉/换了"**，同时错题率飙升。
   *
   * 现在的规则：
   *   1. 「答案 / 正确选项 / 选」后面那一小段
   *   2. 整串就是连写字母（ACD / AC）
   *   3. 开头 "C." / "C、" / "C)"
   *   4. 短文本（<=16 字符）里单独成词的字母
   * 连续大写段只有**每一个字符都是合法标签**时才展开（ACD 展开，AGI 忽略）。
   */
  function pickAnswerLetters(raw, ctx) {
    const c = ctx || {};
    const valid = new Set((c.labels || []).map((L) => String(L).toUpperCase()));
    const s = String(raw == null ? "" : raw).toUpperCase().trim();
    const single = /^(single|judge)$/.test(String(c.type || ""));

    const expand = (chunk) => {
      const out = [];
      for (const run of String(chunk || "").match(/[A-Z]{1,8}/g) || []) {
        if (run.length === 1) {
          if (valid.has(run)) out.push(run);
          continue;
        }
        const chars = [...run];
        if (chars.every((ch) => valid.has(ch))) out.push(...chars);
        // 否则是一个单词（AGI / API / TRUE），忽略
      }
      return out;
    };
    const dedupe = (arr) => {
      const seen = new Set();
      const out = [];
      for (const L of arr) {
        if (seen.has(L)) continue;
        seen.add(L);
        out.push(L);
      }
      return out;
    };
    const finish = (arr) => {
      let list = dedupe(arr);
      if (!list.length) return [];
      if (single) list = [list[0]];
      return list;
    };

    // 1) 明确的答案指示词
    const m1 = s.match(/(?:正确答案|答案|正确选项|选择|选|ANSWER)\s*(?:是|为|应该|应选|:|：)?\s*([A-Z][A-Z\s,，、/和与]{0,24})/);
    if (m1) {
      const got = finish(expand(m1[1]));
      if (got.length) return got;
    }

    // 2) 整串就是连写字母
    if (/^[A-Z](?:\s*[,，、/和与]?\s*[A-Z]){0,7}$/.test(s)) {
      const got = finish(expand(s));
      if (got.length) return got;
    }

    // 3) 开头 "C." / "C、" / "C)"
    const m3 = s.match(/^\s*([A-Z])\s*[.．、)）:：]/);
    if (m3 && valid.has(m3[1])) return finish([m3[1]]);

    // 4) 短文本里单独成词的字母（前后都不是字母/数字）
    if (s.length <= 16) {
      const toks = [];
      const re = /(?<![A-Z0-9])([A-Z])(?![A-Z0-9])/g;
      let mm;
      while ((mm = re.exec(s))) toks.push(mm[1]);
      const got = finish(toks.filter((L) => valid.has(L)));
      if (got.length) return got;
    }
    return [];
  }

  /* ---------------- 选中状态判定（幂等的基础） ---------------- */

  /**
   * 学习通（含超星旧版 doHomeWorkNew）的选项点击是**开关**语义：
   * addChoice(this) 在已选中的选项上再点一次 = 取消选中。
   * 因此盲点必然出问题——重复跑一次、重复点一次，选中就被自己抹掉了，
   * 用户看到的就是"选了以后又被清除"、"换题后上一题变成没选"。
   *
   * 下面的判定覆盖实测到的几种选中标记：
   *   span.num_option.check_answer        （旧版作业/测验，采集器实证）
   *   .answerBg / li 上的 cur / active / check_answer / selected
   *   input[type=radio|checkbox]:checked
   *   aria-checked="true"
   */
  const SELECTED_MARKS = ["check_answer", "checkAnswer", "cur", "active", "selected", "checked", "is-selected", "ansCur"];

  function hasSelectedMark(el) {
    if (!el) return false;
    try {
      if (el.tagName === "INPUT" && (el.type === "radio" || el.type === "checkbox") && el.checked) return true;
      if (el.getAttribute && el.getAttribute("aria-checked") === "true") return true;
      const cls = el.className;
      if (typeof cls === "string" && cls) {
        const parts = cls.split(/\s+/);
        for (const m of SELECTED_MARKS) if (parts.includes(m)) return true;
      }
    } catch (_) {}
    return false;
  }

  /** 该选项节点当前是否处于"已选中"状态 */
  function isOptionSelected(node) {
    if (!node) return false;
    if (hasSelectedMark(node)) return true;
    let kids = [];
    try { kids = [...node.querySelectorAll("*")]; } catch (_) {}
    for (const el of kids) if (hasSelectedMark(el)) return true;
    return false;
  }

  /** 选项写入隐藏域时真正使用的值（判断题是 data=true/false） */
  function optionValue(opt) {
    try {
      const n = opt.node && opt.node.querySelector ? opt.node.querySelector(".num_option") : null;
      const d = n && n.getAttribute("data");
      if (d) return String(d);
    } catch (_) {}
    return String(opt.label || "");
  }

  /** 实时读页面上这一题"我的答案"（不要用 extract 时的快照，那可能是旧的） */
  function liveMine(question) {
    const node = question && question.node;
    if (!node) return "";
    try {
      const hidden = node.querySelector(
        'input[id^="answer"]:not([id^="answertype"]):not([id^="answercheck"]):not([id^="answerId"]):not([id^="answerid"]), ' +
        'input[name^="answer"]:not([name^="answertype"]):not([name^="answercheck"]):not([name^="answerId"]):not([name^="answerid"])'
      );
      if (hidden) return String(hidden.value == null ? "" : hidden.value).trim();
    } catch (_) {}
    try {
      const stu = node.querySelector(".stuAnswerContent");
      if (stu) return String(stu.textContent || "").trim();
    } catch (_) {}
    return "";
  }

  /** 页面当前"已选中"的选项（用于 diff，避免盲点） */
  function selectedLabels(question) {
    const out = [];
    for (const o of (question && question.options) || []) {
      if (isOptionSelected(o.node)) out.push(String(o.label).toUpperCase());
    }
    if (out.length) return out;
    // DOM 没有标记时退回隐藏域
    const mine = liveMine(question);
    if (!mine) return [];
    for (const o of (question && question.options) || []) {
      const v = optionValue(o);
      if (!v) continue;
      if (mine === v || mine.toUpperCase().includes(v.toUpperCase())) {
        out.push(String(o.label).toUpperCase());
      }
    }
    return out;
  }

  const normSet = (arr) => [...new Set((arr || []).map((x) => String(x).toUpperCase()))].sort().join("");

  /**
   * 回读校验：页面记录的答案是否等于期望。
   * 先看隐藏域（最权威，学习通提交时读的就是它），再看 DOM 选中标记。
   *
   * 注意值的形态：选择题隐藏域是字母串（"AC"），判断题是 data（"true"/"false"）。
   * 所以按"每个期望值都是单字符"来判断要不要拆成字符集比较，
   * 否则 get("true") 会被拆成 t/r/u/e 与 "TRUE" 永远对不上。
   */
  function answerTokens(mine, asChars) {
    const s = String(mine == null ? "" : mine).toUpperCase().replace(/[^A-Z0-9]/g, "");
    return asChars ? [...s] : [s];
  }

  function sameTokens(a, b) {
    const A = [...new Set(a || [])].sort().join("|");
    const B = [...new Set(b || [])].sort().join("|");
    return A === B;
  }

  function verifyQuestionAnswer(question, wantLabels) {
    const want = (wantLabels || []).map((L) => String(L).toUpperCase());
    if (!want.length) return { ok: true, mine: liveMine(question), via: "noop" };
    const opts = question.options || [];
    const wantVals = want.map((L) => {
      const o = opts.find((x) => String(x.label).toUpperCase() === L);
      return String(o ? optionValue(o) : L).toUpperCase();
    });
    const asChars = wantVals.every((v) => v.length === 1);
    const mine = liveMine(question);
    if (mine) {
      const ok = sameTokens(answerTokens(mine, asChars), wantVals);
      return { ok, mine, via: "hidden", want: wantVals.join("") };
    }
    const sel = selectedLabels(question);
    return { ok: sameTokens(sel, want), mine: sel.join(""), via: "dom", want: want.join("") };
  }

  /* ---------------- 填充 ---------------- */

  /**
   * 点一个选项（**幂等**）：已经选中就不再点。
   * @returns {boolean} 该选项此刻是否处于选中状态
   */
  function clickOption(question, label) {
    const want = String(label || "").toUpperCase();
    const opt = (question.options || []).find((o) => String(o.label).toUpperCase() === want);
    if (!opt) return false;
    // 答题卡（题号导航）绝对不能点：点一下就是"跳到第 N 题"
    if (window.CXModel.isAnswerSheetNode && window.CXModel.isAnswerSheetNode(opt.node)) {
      log("跳过 " + want + "：目标属于答题卡/导航，不是选项", "warn");
      return false;
    }
    // ★ 关键：已选中就别再点。学习通的 addChoice 是开关，重复点会把答案清掉。
    if (isOptionSelected(opt.node)) return true;
    try {
      try { opt.node.scrollIntoView({ block: "center" }); } catch (_) {}
      // 移除 href 防止跳转（实测页面按钮常带 href）
      try { opt.node.removeAttribute("href"); } catch (_) {}
      opt.node.click();
      return true;
    } catch (e) {
      log("点击选项 " + want + " 失败：" + e.message, "warn");
      return false;
    }
  }

  /**
   * 取消选中一个已选选项（仅多选重答时用于清掉多余的旧选项）。
   */
  function unclickOption(question, label) {
    const want = String(label || "").toUpperCase();
    const opt = (question.options || []).find((o) => String(o.label).toUpperCase() === want);
    if (!opt) return false;
    if (window.CXModel.isAnswerSheetNode && window.CXModel.isAnswerSheetNode(opt.node)) return false;
    if (!isOptionSelected(opt.node)) return true;
    try {
      try { opt.node.scrollIntoView({ block: "center" }); } catch (_) {}
      try { opt.node.removeAttribute("href"); } catch (_) {}
      opt.node.click();
      return true;
    } catch (e) {
      log("取消选项 " + want + " 失败：" + e.message, "warn");
      return false;
    }
  }

  function fillText(question, values) {
    const li = question.node;
    // 富文本 / 输入框
    let inputs = [
      ...li.querySelectorAll('textarea, input[type="text"], .ans-input, [contenteditable="true"]'),
    ];
    // 填空/简答在考试页常用 UEditor：编辑区在 iframe 的 body[contenteditable] 里
    if (!inputs.length) {
      const inFrames = [];
      try {
        for (const fr of li.querySelectorAll("iframe")) {
          let d = null;
          try { d = fr.contentDocument; } catch (_) {}
          if (!d) continue;
          const body = d.querySelector('[contenteditable="true"], body');
          if (body) inFrames.push(body);
        }
      } catch (_) {}
      inputs = inFrames;
    }
    if (!inputs.length) return false;

    let ok = 0;
    inputs.forEach((el, i) => {
      const v = values[i] ?? values[0] ?? "";
      try {
        if (el.isContentEditable) {
          el.innerText = v;
        } else {
          el.value = v;
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        ok++;
      } catch (_) {}
    });
    return ok > 0;
  }

  /**
   * 回答单题。
   * 顺序：页面已有答案 → 超星 AI（若有）→ 自带模型（公式题带整题截图）
   */
  async function answerOne(question, options) {
    // 以前这里是解构形参，函数体却引用 opts.verifyFormula —— 未定义变量被外层
    // try/catch 静默吞掉，公式题的双采样复核从来没有真正跑过。现在显式取别名。
    const opts = options || {};
    const { relationType, modelConfig, prefer = "auto" } = opts;
    // 1) 页面已有标准答案
    if (question.answers.right) {
      const norm = normalizeAnswer(question.answers.right, question);
      return { ...norm, source: "page" };
    }

    const hasCoze = typeof window.showAssistant === "function";
    const hasFormulaImage = question.stem.images.length > 0;
    let ai = null;

    // 2) 优先超星内置 AI（图片识别最准），但考试页往往没有
    if (hasCoze && prefer !== "model") {
      ai = await window.CXAI.askByCoze(question, relationType, { preferScreenshot: true });
      if (ai.ok) {
        const norm = normalizeAnswer(ai.text, question);
        norm.source = ai.via;
        norm.rawAi = ai.text;
        return norm;
      }
    }

    // 3) 自带模型：**文本优先**。
    //    以前是 hasFormulaImage || !hasCoze —— hasCoze 恒为 false，导致每题都截图，
    //    而截图有水印、超长题还会被钳到视口内，模型看到的反而是最差的信息。
    //    现在只在这些情况下带图：题干含公式图片，或题干文本被字体加密/为空。
    let imageDataUrl = null;
    const stemTextBad = looksEncrypted(question.stem && question.stem.text);
    // 选项文本缺失（矩阵/公式选项常是渲染图）也必须带图，否则模型看不到选项
    const optionsTextMissing = question.options.length > 0 &&
      question.options.some((o) => String((o && o.text) || "").trim().length < 2);
    const needImage = hasFormulaImage || stemTextBad || optionsTextMissing;
    if (needImage) {
      try {
        const img = await window.CXAI.grabQuestionImage(question, { preferScreenshot: true });
        imageDataUrl = img.dataUrl;
      } catch (e) {
        log("第 " + (question.index ?? question.seq + 1) + " 题取图失败：" + e.message, "warn");
      }
    }

    ai = await window.CXAI.askByModel(question, modelConfig, imageDataUrl);
    if (!ai || !ai.ok) {
      return {
        labels: [],
        texts: [],
        source: "none",
        reason: (ai && ai.reason) || "AI 无结果",
      };
    }
    const norm = normalizeAnswer(ai.text, question);

    // 选择题拿不到标签（模型回了矩阵/公式）→ 强制重问一次，只要字母
    if (!norm.labels.length && question.options.length &&
        (question.type === "single" || question.type === "multiple") &&
        window.CXAI.askLettersOnly) {
      try {
        const retry = await window.CXAI.askLettersOnly(question, modelConfig, imageDataUrl);
        if (retry && retry.ok) {
          const norm2 = normalizeAnswer(retry.text, question);
          if (norm2.labels.length) {
            norm2.source = "model+retry";
            norm2.rawAi = ai.text;
            log("第 " + (question.index ?? question.seq + 1) + " 题答案非字母，已改用字母重问：" + retry.text);
            return norm2;
          }
        }
      } catch (_) {}
    }

    // 公式/矩阵类选择题：模型易算错，用另一种问法再算一次比对
    if (norm.labels.length && question.options.length && isFormulaHeavy(question) &&
        window.CXAI.askLettersOnly && (opts.verifyFormula !== false)) {
      try {
        const second = await window.CXAI.askLettersOnly(question, modelConfig, imageDataUrl);
        if (second && second.ok) {
          const norm2 = normalizeAnswer(second.text, question);
          const a = norm.labels.join("");
          const b = (norm2.labels || []).join("");
          const idx = question.index ?? question.seq + 1;
          if (b && a !== b) {
            log("第 " + idx + " 题两次作答不一致（" + a + " vs " + b + "），已采用第一次，请务必核对", "warn");
            norm.disagree = a + "|" + b;
            norm.source = (ai.via || "model") + "+复核不一致";
          } else if (b) {
            log("第 " + idx + " 题双采样一致：" + a);
            norm.source = (ai.via || "model") + "+双采样一致";
          }
        }
      } catch (_) {}
    }

    norm.source = norm.source || ai.via;
    norm.rawAi = ai.text;
    return norm;
  }

  /**
   * 写入一题（幂等 + 回读校验）。
   *
   * 旧实现只做一件事：把每个答案字母点一下。
   * 于是（1）已经选过又被点一次 → 学习通开关语义把它取消掉；
   *     （2）点完不看结果，页面因为异步渲染/翻页重建 DOM 把标记冲掉也发现不了。
   * 现在先读页面现状，只点"需要变的那个"，点完回读隐藏域确认。
   */
  async function applyOne(question, answer) {
    if (answer.labels.length) {
      const want = answer.labels.map((L) => String(L).toUpperCase());
      const before = selectedLabels(question);
      const single = /^(single|judge)$/.test(String(question.type || ""));
      // 单选/判断/多选：只有当前已选集合与目标集合完全一致才跳过（避免多选已选 ABC 而目标 AC 时误跳过）
      const alreadyOk = normSet(before) === normSet(want);
      if (alreadyOk && verifyQuestionAnswer(question, want).ok) {
        log("第 " + (question.index ?? question.seq + 1) + " 题已是目标答案，跳过点击（避免开关语义把答案清掉）");
        return true;
      }

      // 多选重答：先取消不在目标里的多余已选项
      if (!single) {
        const extras = before.filter((L) => !want.includes(L));
        for (const label of extras) {
          unclickOption(question, label);
          await sleep(150);
        }
      }

      let n = 0;
      for (const label of want) {
        if (clickOption(question, label)) n++;
        await sleep(150);
      }
      if (!n) return false;

      // 回读校验。
      // ⚠️ 只有在"页面确实读出了勾选/答案状态、但内容不对"时才补点；
      //    missing 由可读的状态算出来，只会是真正没选中的选项，补点是安全的。
      //    若整页都读不出状态（chk.mine 为空），补点等于把刚点上的答案再点一次，
      //    在开关语义下就是**取消**——宁可报"无法确认"，也不能把答案抹掉。
      let chk = verifyQuestionAnswer(question, want);
      if (!chk.ok && chk.mine) {
        await sleep(250);
        chk = verifyQuestionAnswer(question, want);
        if (!chk.ok) {
          const missing = want.filter((L) => !selectedLabels(question).includes(L));
          if (missing.length) {
            log(
              "第 " + (question.index ?? question.seq + 1) + " 题回读不一致（期望 " + want.join(",") +
              " 实际 " + (chk.mine || "-") + "），补点 " + missing.join(","),
              "warn"
            );
            for (const label of missing) clickOption(question, label);
            await sleep(250);
            chk = verifyQuestionAnswer(question, want);
          }
        }
      }
      if (!chk.ok) {
        if (!chk.mine) {
          log(
            "第 " + (question.index ?? question.seq + 1) + " 题已点击 " + want.join(",") +
            "，但读不出页面选中状态（不做补点，避免开关语义取消答案）。请人工核对。",
            "warn"
          );
          return true;
        }
        log(
          "第 " + (question.index ?? question.seq + 1) + " 题答案未能写入页面（期望 " + want.join(",") +
          " 实际 " + (chk.mine || "空") + "）",
          "error"
        );
      }
      return chk.ok;
    }
    if (answer.texts.length) {
      return fillText(question, answer.texts);
    }
    return false;
  }

  /** 整卷回读：返回仍未作答的题目（用于跑完给用户一个准确的结论） */
  function hasTextInputFilled(q) {
    if ((q.editors || []).some((e) => String((e.body && e.body.innerText) || "").replace(/\u200b/g, "").trim().length > 0)) {
      return true;
    }
    // 选择题/判断题不检查普通 input（避免误把 hidden/radio/answertype 当成已填文本）
    if (q && q.options && q.options.length) return false;
    const li = q && q.node;
    if (!li || !li.querySelectorAll) return false;
    try {
      const inputs = [...li.querySelectorAll('textarea, input[type="text"], .ans-input, [contenteditable="true"]')];
      for (const el of inputs) {
        if (el.tagName === "INPUT" && /^(hidden|radio|checkbox|button|submit)$/i.test(String(el.type || ""))) {
          continue;
        }
        const v = el.isContentEditable ? el.innerText : el.value;
        if (String(v || "").replace(/\u200b/g, "").trim().length > 0) return true;
      }
      for (const fr of li.querySelectorAll("iframe")) {
        let d = null;
        try { d = fr.contentDocument; } catch (_) {}
        const body = d && (d.querySelector('[contenteditable="true"]') || d.body);
        if (body && String(body.innerText || "").replace(/\u200b/g, "").trim().length > 0) return true;
      }
    } catch (_) {}
    return false;
  }

  function verifyAll(questions) {
    const list = questions || [];
    const unanswered = [];
    for (const q of list) {
      const mine = liveMine(q);
      const domSel = selectedLabels(q);
      const textFilled = hasTextInputFilled(q);
      const filled =
        (q.options && q.options.length ? !!(mine || domSel.length) : !!(mine || textFilled)) || textFilled;
      if (!filled) {
        unanswered.push({
          index: q.index ?? (q.seq != null ? q.seq + 1 : null),
          type: q.type,
          stem: String((q.stem && q.stem.text) || "").slice(0, 40),
        });
      }
    }
    return { total: list.length, unansweredCount: unanswered.length, unanswered };
  }

  /* ---------------- 提交 ---------------- */

  function isShown(el) {
    if (!el || !el.isConnected) return false;
    try {
      const st = (el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView : window).getComputedStyle(el);
      if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0")) return false;
      if (typeof el.getClientRects === "function") return el.getClientRects().length > 0;
    } catch (_) {}
    return el.offsetParent !== null;
  }

  function allSameOriginDocs() {
    const docs = [];
    const walk = (doc, depth) => {
      if (!doc || depth > 6) return;
      if (!docs.includes(doc)) docs.push(doc);
      let frames = [];
      try { frames = [...doc.querySelectorAll("iframe")]; } catch (_) {}
      for (const fr of frames) {
        let d = null;
        try { d = fr.contentDocument; } catch (_) {}
        if (d && d.body) walk(d, depth + 1);
      }
    };
    walk(document, 0);
    return docs;
  }

  async function confirmDialog() {
    await sleep(600);
    const docs = allSameOriginDocs();
    for (const doc of docs) {
      for (const sel of ["#popok", ".popBottom .confirm", ".AlertCon02 .confirm", ".confirm", '[class*="confirm"]']) {
        let btn = null;
        try { btn = doc.querySelector(sel); } catch (_) {}
        if (btn && isShown(btn)) {
          try {
            btn.removeAttribute("href");
            btn.click();
            log("已点确认弹窗：" + sel);
            await sleep(500);
            return true;
          } catch (_) {}
        }
      }
    }
    return false;
  }

  async function submitPaper() {
    const docs = allSameOriginDocs();
    let btn = null;
    for (const doc of docs) {
      let candidates = [];
      try {
        candidates = [
          ...doc.querySelectorAll('a, button, .btn, [class*="submit"], [onclick*="submit"]'),
        ].filter((el) => /提交|交卷|保存并提交/.test((el.textContent || "").trim()) && isShown(el));
      } catch (_) {}
      if (candidates.length) {
        btn = candidates[0];
        break;
      }
    }

    if (!btn) {
      log("未找到提交按钮", "warn");
      return false;
    }
    try {
      btn.removeAttribute("href");
      btn.click();
      log("已点击提交：" + (btn.textContent || "").trim().slice(0, 12));
      await confirmDialog();
      return true;
    } catch (e) {
      log("提交失败：" + e.message, "error");
      return false;
    }
  }

  /** 提交后校验 */
  async function verifyAfterSubmit(timeoutMs) {
    const deadline = Date.now() + (timeoutMs || 15000);
    while (Date.now() < deadline) {
      await sleep(800);
      for (const doc of allSameOriginDocs()) {
        let marked = [];
        try { marked = doc.querySelectorAll(".marking_dui, .marking_cuo, .mark_score"); } catch (_) {}
        if (marked.length) {
          const rights = doc.querySelectorAll(".marking_dui").length;
          const wrongs = doc.querySelectorAll(".marking_cuo").length;
          const scores = [...doc.querySelectorAll(".mark_score")].map((n) =>
            parseFloat((n.textContent || "0").replace(/[^\d.]/g, ""))
          );
          const total = scores.reduce((a, b) => a + (isNaN(b) ? 0 : b), 0);
          return { ok: true, rights, wrongs, totalScore: total };
        }
        try {
          if (doc.body && /已完成|已提交|待批阅/.test(doc.body.innerText || "")) {
            return { ok: true, text: "页面显示已完成/待批阅" };
          }
        } catch (_) {}
      }
    }
    return { ok: false, reason: "提交后未检测到判分标记" };
  }

  /* ---------------- 主流程 ---------------- */

  async function run(options) {
    const opts = Object.assign(
      {
        relationType: window.CXAI.RELATION.WORK,
        modelConfig: null,
        prefer: "auto",
        // 默认**不自动提交**：填完只把答案写进页面，等用户核对后手动提交
        autoSubmit: false,
        maxQuestions: 200,
        // 已有作答的题默认不覆盖（学习通选项是开关，重答会先取消再选，风险大）
        overwrite: false,
      },
      options || {}
    );

    if (state.running) return { ok: false, reason: "已在运行" };
    state.running = true;
    state.paused = false;
    state.results = [];
    // 每次运行必须重置：否则 answered/failed 会跨次累积，统计与提示对不上
    state.stats = { total: 0, answered: 0, submitted: 0, failed: 0, alreadyAnswered: 0 };
    const failedList = [];
    const disagreeList = [];

    const questions =
      (window.CXModel.extractQuestionsDeep || window.CXModel.extractQuestions)();
    state.stats.total = questions.length;
    log("扫描到 " + questions.length + " 道题，开始作答");

    const markQ = (node, st, lbl) => {
      try { if (window.CXModel && window.CXModel.markQuestion) window.CXModel.markQuestion(node, st, lbl); } catch (_) {}
    };
    const scrollQ = (q) => {
      try {
        if (window.CXModel && window.CXModel.scrollToQuestion) {
          window.CXModel.scrollToQuestion(q.node, q.doc, { smooth: true, topMargin: 56 });
        } else if (q.node && q.node.scrollIntoView) {
          q.node.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      } catch (_) {}
    };

    const slice = questions.slice(0, opts.maxQuestions);
    const failedSeqs = new Set();

    for (const q of slice) {
      if (state.paused) {
        log("已暂停");
        break;
      }
      if (q.answers.mine && !opts.overwrite) {
        state.stats.alreadyAnswered++;
        markQ(q.node, "done", "✓ 已有作答");
        log(`第 ${q.index ?? q.seq + 1} 题已有作答，跳过（不覆盖）`);
        continue;
      }

      scrollQ(q);
      markQ(q.node, "active", "AI 作答中…");
      await sleep(220);

      const answer = await answerOne(q, opts);
      const applied = await applyOne(q, answer);
      const rec = {
        seq: q.seq,
        index: q.index,
        type: q.type,
        source: answer.source,
        labels: answer.labels,
        texts: answer.texts,
        applied,
        reason: answer.reason,
      };
      state.results.push(rec);

      if (applied) {
        state.stats.answered++;
        markQ(q.node, "done", "✓ 已填写");
        if (answer.disagree && answer.disagree.indexOf("|") > 0) {
          const pair = answer.disagree.split("|");
          disagreeList.push({ index: q.index ?? q.seq + 1, first: pair[0], second: pair[1] });
        }
        log(
          `第 ${q.index ?? q.seq + 1} 题 [${q.type}] ← ${answer.source}: ` +
            (answer.labels.join(",") || answer.texts.join(" / ") || "-")
        );
      } else {
        state.stats.failed++;
        failedSeqs.add(q.seq);
        markQ(q.node, "error", "! 需核对");
        const reason = answer.reason ||
          (answer.labels && answer.labels.length ? "选项未匹配到页面元素" : "未取得可用答案");
        failedList.push({ index: q.index ?? q.seq + 1, type: q.type, reason });
        log(`第 ${q.index ?? q.seq + 1} 题填充失败：${reason}`, "error");
      }
      await sleep(500);
    }

    // 整卷二轮自动补答：对首轮失败或回读仍未填的题自动重试 1 轮，防漏题
    if (!state.paused) {
      const midVerify = verifyAll(slice);
      const missedIndices = new Set(midVerify.unanswered.map((u) => u.index));
      const retryList = slice.filter(
        (q) => failedSeqs.has(q.seq) || missedIndices.has(q.index ?? (q.seq != null ? q.seq + 1 : null))
      );
      if (retryList.length) {
        log("检测到 " + retryList.length + " 道失败/未填题，开始二轮自动补答…", "warn");
        for (const q of retryList) {
          if (state.paused) break;
          scrollQ(q);
          markQ(q.node, "active", "补答重试中…");
          await sleep(220);
          const answer2 = await answerOne(q, opts);
          const applied2 = await applyOne(q, answer2);
          if (applied2) {
            state.stats.answered++;
            if (failedSeqs.has(q.seq) && state.stats.failed > 0) state.stats.failed--;
            failedSeqs.delete(q.seq);
            const idxNum = q.index ?? q.seq + 1;
            const fi = failedList.findIndex((f) => f.index === idxNum);
            if (fi !== -1) failedList.splice(fi, 1);
            markQ(q.node, "done", "✓ 补答已填");
            log(`第 ${idxNum} 题二轮补答成功`);
          } else {
            markQ(q.node, "error", "! 仍未填");
          }
          await sleep(450);
        }
      }
    }

    let submitResult = null;
    if (opts.autoSubmit && state.stats.answered > 0 && !state.paused) {
      const submitted = await submitPaper();
      state.stats.submitted = submitted ? 1 : 0;
      submitResult = submitted ? await verifyAfterSubmit() : { ok: false, reason: "提交未成功" };
      log("提交结果：" + JSON.stringify(submitResult));
    }

    // 整卷回读：以页面最终状态为准，而不是"我点了几个"
    let verify = null;
    try {
      verify = verifyAll(questions);
      if (verify.unansweredCount) {
        log("回读发现仍有 " + verify.unansweredCount + " 题没有答案", "warn");
      } else if (verify.total) {
        log("回读确认 " + verify.total + " 题都已写入页面");
      }
    } catch (e) {
      log("回读校验异常：" + e.message, "warn");
    }

    state.running = false;

    // 全题都已有作答：不是识别失败，而是刻意不覆盖
    let hint = null;
    if (state.stats.total > 0 && state.stats.answered === 0 && state.stats.alreadyAnswered >= state.stats.total) {
      hint = "本页 " + state.stats.total + " 道题都已有作答记录，已全部跳过（不覆盖你的答案）。" +
        "如果要重答，请先在页面上清空作答，或走重考流程后再点「答题」。";
      log(hint, "warn");
    } else if (state.stats.total > 0 && state.stats.answered === 0 && state.stats.failed > 0) {
      hint = "全部作答失败，请查看上面每题的原因（取图失败 / API 报错 / 选项未匹配）。";
    }

    if (disagreeList.length) {
      const brief = disagreeList.slice(0, 12)
        .map((d) => "第" + d.index + "题(" + d.first + " 与 " + d.second + " 不一致)")
        .join("；");
      const line = "需人工核对 " + disagreeList.length + " 题 → " + brief + "。";
      hint = hint ? hint + " " + line : line;
    }

    if (failedList.length) {
      const brief = failedList.slice(0, 12)
        .map((f) => "第" + f.index + "题(" + (f.type || "?") + ")：" + f.reason)
        .join("；");
      const line = "未填写 " + failedList.length + " 题 → " + brief +
        (failedList.length > 12 ? " …" : "") + "。这些题一般是公式/矩阵类，建议手动补。";
      hint = hint ? hint + " " + line : line;
    }

    if (verify && verify.unansweredCount) {
      const brief = verify.unanswered.slice(0, 12)
        .map((u) => "第" + u.index + "题(" + (u.type || "?") + ")")
        .join("；");
      const line = "回读页面仍有 " + verify.unansweredCount + " 题未作答 → " + brief +
        (verify.unansweredCount > 12 ? " …" : "") + "。请手动确认这些题。";
      hint = hint ? hint + " " + line : line;
    }

    return {
      ok: true,
      stats: { ...state.stats },
      results: state.results,
      submitResult,
      verify,
      hint,
      logs: state.logs.slice(-50),
    };
  }

  window.CXAnswer = {
    run,
    // 供考试模块复用
    fillText,
    clickOption,
    applyOne,
    // 幂等/回读用的底层能力（考试模块、旧版模块共用同一套判定，避免各自盲点）
    isOptionSelected,
    selectedLabels,
    liveMine,
    verifyAll,
    verifyQuestionAnswer,
    pickAnswerLetters,
    looksEncrypted,
    pause() {
      state.paused = true;
      return { ok: true };
    },
    status() {
      return {
        running: state.running,
        paused: state.paused,
        stats: { ...state.stats },
        logs: state.logs.slice(-40),
      };
    },
    // 供调试
    normalizeAnswer,
    submitPaper,
    verifyAfterSubmit,
    answerOne,
  };
})();
