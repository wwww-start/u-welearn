/**
 * 学习通「章节练习 / 旧版作业」适配层（doHomeWorkNew）
 *
 * 实测结构（2026-10，6.2练习题 11 题）：
 *
 *   题目容器：.TiMu.newTiMu         （不是 .questionLi）
 *   题型标识：data 属性 —— 2=填空 3=判断 4=简答
 *   题干：.Zy_TItle .font-cxsecret  （字体加密 + 公式图片）
 *   填空/简答：UEditor 富文本
 *        <div class="blankItemInp">
 *          <div class="textDIV"><div class="edui-editor" id="edui457">
 *            <iframe> → body[contenteditable="true"]
 *   判断题：
 *        <li onclick="addChoice(this)" qid=… qtype="3" role="radio">
 *          <span class="num_option" name="answer<qid>" data="true">A</span>
 *          <a class="after">对</a>
 *        </li>
 *   答案存储：<input type="hidden" name="answer<qid>">
 *   提交：.btnSubmit.workBtnIndex    暂存：.btnSave.workBtnIndex
 *
 * 难点：题目藏在 studentstudy → knowledge/cards → ananas/modules/work → doHomeWorkNew
 *      四层 iframe 里，且每层跨域状态不同，必须递归访问同域 contentDocument。
 */
(function () {
  "use strict";

  if (window.CXLegacy) return;

  function isDoc(node) {
    return !!node && typeof node.querySelectorAll === "function" && !!node.body;
  }

  /** 递归收集所有含题目的文档 */
  function findQuestionDocs() {
    const out = [];
    const walk = (doc, depth) => {
      if (depth > 6) return;
      try {
        if (doc.querySelector(".TiMu, .questionLi, .answerBg")) out.push(doc);
      } catch (_) {}
      let frames = [];
      try { frames = [...doc.querySelectorAll("iframe")]; } catch (_) {}
      for (const fr of frames) {
        let d = null;
        try { d = fr.contentDocument; } catch (_) {}
        if (isDoc(d)) walk(d, depth + 1);
      }
    };
    walk(document, 0);
    return out;
  }

  /** 元素在顶层窗口中的绝对矩形（用于整页截图裁剪） */
  function absoluteRect(node, doc) {
    const r = node.getBoundingClientRect();
    let x = r.x, y = r.y;
    let win = (doc || node.ownerDocument || document).defaultView;
    let guard = 0;
    while (win && win !== window && guard++ < 8) {
      const fe = win.frameElement;
      if (!fe) break;
      const fr = fe.getBoundingClientRect();
      x += fr.x;
      y += fr.y;
      win = win.parent;
    }
    return { x, y, width: r.width, height: r.height };
  }

  /* ---------------- 题型判定 ---------------- */

  /**
   * 题型由 .TiMu 的 data 属性标识（实测）：
   *   0 = 单选   1 = 多选   2 = 填空   3 = 判断   4 = 简答
   */
  const DATA_TYPE = {
    "0": "single",
    "1": "multiple",
    "2": "fill",
    "3": "judge",
    "4": "short",
  };

  const CHOICE_TYPES = { single: 1, multiple: 1 };

  function detectType(timu) {
    const d = timu.getAttribute("data");
    if (DATA_TYPE[d]) return DATA_TYPE[d];
    const head = (timu.querySelector(".newZy_TItle")?.textContent || "").trim();
    if (/填空/.test(head)) return "fill";
    if (/判断/.test(head)) return "judge";
    if (/简答|问答|论述/.test(head)) return "short";
    if (/单选/.test(head)) return "single";
    if (/多选/.test(head)) return "multiple";
    return "unknown";
  }

  function clean(v) {
    return String(v == null ? "" : v)
      .replace(/[\u200b-\u200f\ufeff]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function readQid(timu) {
    // 1) 判断题的 li 带 qid
    const li = timu.querySelector("li[qid]");
    if (li) return li.getAttribute("qid");
    // 2) 隐藏域的 name 通常形如 answertype214845208 / answer214845211，取尾部数字
    const hidden = timu.querySelector(
      'input[type="hidden"][name^="answertype"], input[type="hidden"][name^="answer"]'
    );
    if (hidden) {
      const m = (hidden.name || "").match(/(\d+)$/);
      if (m) return m[1];
    }
    return "";
  }

  /* ---------------- 题干与选项 ---------------- */

  function readStem(timu) {
    const holder = timu.querySelector(".Zy_TItle .font-cxsecret, .Zy_TItle");
    if (!holder) return { text: "", images: [], html: "" };
    const clone = holder.cloneNode(true);
    clone.querySelectorAll(".newZy_TItle").forEach((n) => n.remove());
    const images = [];
    clone.querySelectorAll("img").forEach((img) => {
      let src = img.getAttribute("data-original") || img.src || "";
      src = src.replace("375_1024", "origin").replace("750_1024", "origin");
      if (src) images.push(src);
    });
    return { text: clean(clone.textContent), images, html: clone.innerHTML || "" };
  }

  /**
   * 选项读取：判断题 / 单选 / 多选共用同一套 li 结构
   *   <li onclick="addChoice(this)" qid=… qtype=… role="radio|checkbox">
   *     <span class="num_option" data="A">A</span>
   *     <a class="after">选项内容（可能是图片）</a>
   *   </li>
   */
  function readChoiceOptions(timu) {
    return [...timu.querySelectorAll('li[qid][role="radio"], li[qid][role="checkbox"], li[onclick*="addChoice"]')].map((li, i) => {
      const num = li.querySelector(".num_option");
      const after = li.querySelector(".after");
      const label = clean(num?.textContent) || String.fromCharCode(65 + i);
      const imgs = [...(after ? after.querySelectorAll("img") : [])].map((img) =>
        (img.getAttribute("data-original") || img.src || "")
          .replace("375_1024", "origin")
          .replace("750_1024", "origin")
      ).filter(Boolean);
      return {
        index: i,
        label: label.toUpperCase(),
        value: num?.getAttribute("data") || "",
        text: clean(after?.textContent),
        images: imgs,
        raw: clean(li.textContent),
        node: li,
      };
    });
  }

  /* ---------------- 编辑器 ---------------- */

  /** 找到题目里的 UEditor 编辑区容器集合 */
  function findEditors(timu) {
    const list = [...timu.querySelectorAll(".edui-editor")];
    // 有的页面只有 1 个，有的多空多个
    return list.map((ed) => {
      const iframe = ed.querySelector("iframe");
      let body = null;
      try { body = iframe?.contentDocument?.body || null; } catch (_) {}
      return { container: ed, iframe, body };
    });
  }

  /**
   * 往 UEditor 写内容并触发同步。
   *
   * 关键：必须走浏览器原生编辑命令（execCommand('insertText')），
   * 直接改 innerHTML 会绕过编辑器内部状态，UEditor 不会记录内容、提交时读不到。
   * 思路参考「Paste Unlock & Simulated Typing」的原生插入方案。
   */
  function fillEditor(ed, text) {
    const value = String(text == null ? "" : text);
    const body = ed.body;
    if (!body) return { ok: false, reason: "未找到编辑区 iframe" };

    const doc = body.ownerDocument;
    const win = doc.defaultView || window;

    try {
      // 1) 聚焦编辑区（焦点在 iframe 内才能执行编辑命令）
      try { win.focus(); } catch (_) {}
      try { body.focus(); } catch (_) {}

      // 2) 选中全部内容，准备整体替换
      const sel = doc.getSelection();
      const range = doc.createRange();
      range.selectNodeContents(body);
      sel.removeAllRanges();
      sel.addRange(range);

      // 3) 原生编辑命令插入
      let inserted = false;
      try {
        inserted = doc.execCommand("insertText", false, value);
      } catch (_) {}

      // 4) 兜底：execCommand 失败或内容不符时写 DOM
      const got = (body.innerText || "").replace(/\u200b/g, "").trim();
      if (!inserted || got !== value.trim()) {
        body.innerHTML = "";
        const parts = value.split("\n");
        parts.forEach((line, i) => {
          if (i) body.appendChild(doc.createElement("br"));
          if (line) body.appendChild(doc.createTextNode(line));
        });
      }

      // 5) 派发原生输入事件（用 iframe 自己的构造器）
      try {
        body.dispatchEvent(
          new win.InputEvent("input", {
            bubbles: true,
            composed: true,
            inputType: "insertText",
            data: value,
          })
        );
      } catch (_) {
        try { body.dispatchEvent(new win.Event("input", { bubbles: true })); } catch (_) {}
      }
      try { body.dispatchEvent(new win.Event("keyup", { bubbles: true })); } catch (_) {}
      try { body.dispatchEvent(new win.Event("blur", { bubbles: true })); } catch (_) {}
    } catch (e) {
      return { ok: false, reason: "写入编辑区失败：" + e.message };
    }

    // 6) 同步到 textarea（UEditor 提交时读 textarea）
    const textareaId = (ed.container.id || "").replace(/^edui/, "");
    const tdoc = ed.container.ownerDocument;
    let ta = null;
    if (textareaId) {
      try { ta = tdoc.querySelector('textarea[name="' + textareaId + '"]'); } catch (_) {}
      if (!ta) { try { ta = tdoc.getElementById(textareaId); } catch (_) {} }
    }
    if (!ta) {
      ta = ed.container.closest(".TiMu")?.querySelector("textarea") || null;
    }
    if (ta) {
      try {
        ta.value = value;
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        ta.dispatchEvent(new Event("change", { bubbles: true }));
      } catch (_) {}
    }

    // 7) 若 UEditor 实例可定位，再走一次官方 API 兜底
    try {
      const UE = (ed.container.ownerDocument.defaultView || {}).UE;
      if (UE && UE.instants) {
        for (const key in UE.instants) {
          const inst = UE.instants[key];
          if (inst && inst.iframe && inst.iframe.dom === ed.iframe) {
            if (typeof inst.setContent === "function") inst.setContent(value);
            break;
          }
        }
      }
    } catch (_) {}

    const finalText = (ed.body?.innerText || "").replace(/\u200b/g, "").trim();
    return { ok: finalText === value.trim() || finalText.length > 0, text: finalText };
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* ---------------- 提取 ---------------- */

  function extract(docs) {
    const list = docs || findQuestionDocs();
    const out = [];
    let seq = 0;
    for (const doc of list) {
      for (const timu of doc.querySelectorAll(".TiMu")) {
        const type = detectType(timu);
        const stem = readStem(timu);
        const qid = readQid(timu);
        const editors = type === "fill" || type === "short" ? findEditors(timu) : [];
        // 判断题 / 单选 / 多选 共用 li 选项结构
        const options =
          type === "judge" || CHOICE_TYPES[type] ? readChoiceOptions(timu) : [];
        const hidden = timu.querySelector(
          'input[type="hidden"][name^="answer"]:not([name^="answertype"]):not([name^="answercheck"]):not([name^="answerId"]):not([name^="answerid"]), ' +
          'input[type="hidden"][id^="answer"]:not([id^="answertype"]):not([id^="answercheck"]):not([id^="answerId"]):not([id^="answerid"])'
        );
        const numEl = timu.querySelector(".Zy_TItle i");
        out.push({
          seq: seq++,
          qid,
          index: numEl ? parseInt(clean(numEl.textContent), 10) || null : null,
          type,
          score: null,
          titleRaw: clean(timu.querySelector(".newZy_TItle")?.textContent || ""),
          stem,
          options,
          answers: { mine: clean(hidden?.value || ""), right: "", score: "", judge: "" },
          node: timu,
          doc,
          editors,
          _legacy: true,
        });
      }
    }
    return out;
  }

  /* ---------------- 填充 ---------------- */

  /**
   * 学习通的 addChoice 是**开关**：在已选中的选项上再点一次就是取消。
   * 所以这里所有填充都必须"先看再点"——重复跑一次、重复点一下，
   * 都会把答案自己抹掉（用户实测现象："选了以后又清除了选项"）。
   */
  function cxAnswerApi() {
    return window.CXAnswer || null;
  }

  function isSelected(question, label) {
    const opt = question.options.find((o) => o.label === String(label).toUpperCase());
    if (!opt) return false;
    const api = cxAnswerApi();
    if (api && api.isOptionSelected) {
      try { return !!api.isOptionSelected(opt.node); } catch (_) {}
    }
    try {
      const num = opt.node.querySelector(".num_option, i");
      return !!num && /(^|\s)(check_answer|cur|active|selected)(\s|$)/.test(num.className || "");
    } catch (_) {
      return false;
    }
  }

  /** 该题隐藏域里现在记的答案 */
  function hiddenValue(question) {
    try {
      const h = question.node.querySelector(
        'input[type="hidden"][name^="answer"]:not([name^="answertype"]):not([name^="answercheck"]):not([name^="answerId"]):not([name^="answerid"]), ' +
        'input[type="hidden"][id^="answer"]:not([id^="answertype"]):not([id^="answercheck"]):not([id^="answerId"]):not([id^="answerid"])'
      );
      return clean(h && h.value);
    } catch (_) {
      return "";
    }
  }

  /** 选项写入隐藏域时用的值（判断题是 data=true/false） */
  function valueOf(question, label) {
    const opt = question.options.find((o) => o.label === String(label).toUpperCase());
    if (!opt) return String(label).toUpperCase();
    return String(opt.value || opt.label || "").toUpperCase();
  }

  /** 隐藏域值的分词：选择题是字母串（"AC"），判断题是 data（"true"/"false"） */
  function answerTokens(mine, asChars) {
    const s = String(mine == null ? "" : mine).toUpperCase().replace(/[^A-Z0-9]/g, "");
    return asChars ? [...s] : [s];
  }

  function sameTokens(a, b) {
    const A = [...new Set(a || [])].sort().join("|");
    const B = [...new Set(b || [])].sort().join("|");
    return A === B;
  }

  /** 点一个选项（幂等：已选中就不点） */
  function clickOne(question, label) {
    const target = question.options.find((o) => o.label === String(label).toUpperCase());
    if (!target) return false;
    if (isSelected(question, label)) return true;
    try {
      target.node.scrollIntoView({ block: "nearest" });
    } catch (_) {}
    try {
      target.node.click();
      return true;
    } catch (e) {
      return false;
    }
  }

  /** 取消选中一个已选选项（仅多选重答时用于清掉多余的旧选项） */
  function unclickOne(question, label) {
    const target = question.options.find((o) => o.label === String(label).toUpperCase());
    if (!target) return false;
    if (!isSelected(question, label)) return true;
    try { target.node.scrollIntoView({ block: "nearest" }); } catch (_) {}
    try {
      target.node.click();
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 把一组字母写进页面，并回读隐藏域确认。
   * @returns {boolean} 页面最终是否等于期望答案
   */
  function applyLabels(question, labels) {
    const want = (labels || []).map((L) => String(L).toUpperCase()).filter(Boolean);
    if (!want.length) return false;
    const wantVals = want.map((L) => String(valueOf(question, L)).toUpperCase());
    const asChars = wantVals.every((v) => v.length === 1);

    // 多选重答：先取消不在目标里的多余已选项
    if (question.type === "multiple") {
      for (const opt of question.options || []) {
        const L = String(opt.label).toUpperCase();
        if (!want.includes(L) && isSelected(question, L)) {
          unclickOne(question, L);
        }
      }
    }

    for (const L of want) clickOne(question, L);

    let mine = hiddenValue(question);
    if (!mine) {
      // 页面不写隐藏域时退回 DOM 标记
      const curSel = (question.options || []).filter((o) => isSelected(question, o.label)).map((o) => String(o.label).toUpperCase());
      return sameTokens(curSel, want);
    }
    if (sameTokens(answerTokens(mine, asChars), wantVals)) return true;

    // 补点缺失的那几个（只补缺失，绝不重复点已选中的）
    const missing = want.filter((L) => !isSelected(question, L));
    for (const L of missing) clickOne(question, L);
    mine = hiddenValue(question);
    if (!mine) {
      const curSel = (question.options || []).filter((o) => isSelected(question, o.label)).map((o) => String(o.label).toUpperCase());
      return sameTokens(curSel, want);
    }
    return sameTokens(answerTokens(mine, asChars), wantVals);
  }

  /** 判断题：按字母填 */
  function fillJudge(question, label) {
    return applyLabels(question, [label]);
  }

  /** 判断题：按"对/错"文本（或 A/B 字母）填 */
  function fillJudgeByText(question, text) {
    const raw = String(text == null ? "" : text).trim();
    if (!raw) return false;
    // 若直接给了选项字母（A/B），直接匹配选项
    if (/^[A-B]$/i.test(raw)) {
      return applyLabels(question, [raw.toUpperCase()]);
    }
    // 先判否定（防止「不对」「不正确」被 /对/ 误判为 true）
    const isFalse = /(不对|不正确|错|错误|否|×|✗|false)/i.test(raw) || /^[FN]$/i.test(raw);
    const isTrue = !isFalse && (/(对|正确|是|√|✓|true)/i.test(raw) || /^[TY]$/i.test(raw));
    if (!isFalse && !isTrue) return false;
    const wantTrue = isTrue;
    const target =
      question.options.find((o) => (wantTrue ? o.value === "true" : o.value === "false")) ||
      question.options.find((o) => {
        const s = String(o.text || "");
        return wantTrue ? /^(对|正确|是|√)/.test(s) : /^(错|错误|否|×)/.test(s);
      }) ||
      question.options.find((o) => o.label === (wantTrue ? "A" : "B"));
    if (!target) return false;
    return applyLabels(question, [target.label]);
  }

  /**
   * 选择题：按答案里的字母填。
   *
   * 旧实现 raw.replace(/[^A-Z]/g,"") 会把整段解释里的大写字母全当答案，
   * 单选题被连点多个选项（先选再换/再取消）。现在统一走
   * CXAnswer.pickAnswerLetters：只认"答案指示词后的字母 / 连写字母 / 选项前缀"，
   * 且单选只取第一个。
   */
  function fillChoice(question, answer) {
    const labels = question.options.map((o) => o.label);
    let letters = [];
    const api = cxAnswerApi();
    if (api && api.pickAnswerLetters) {
      try {
        letters = api.pickAnswerLetters(answer, { type: question.type, labels }) || [];
      } catch (_) {}
    }
    if (!letters.length) {
      // 兜底：非常保守——整串只有字母/分隔符时才认
      const raw = String(answer == null ? "" : answer).toUpperCase().trim();
      if (/^[A-Z](?:\s*[,，、/]?\s*[A-Z]){0,7}$/.test(raw)) {
        letters = raw.match(/[A-Z]/g) || [];
        const allValid = letters.every((L) => labels.includes(L));
        if (!allValid) letters = [];
      }
    }
    letters = [...new Set(letters)].filter((L) => labels.includes(L));
    if (!letters.length) return false;
    if (question.type === "single" || question.type === "judge") letters = [letters[0]];
    return applyLabels(question, letters);
  }

  /** 判断填空/简答是否已有内容（兼容 UEditor iframe、隐藏 textarea 与懒加载 .InpDIV） */
  function isTextQuestionFilled(q) {
    if ((q.editors || []).some((e) => (e.body?.innerText || "").replace(/\u200b/g, "").trim().length > 0)) {
      return true;
    }
    try {
      const node = q && q.node;
      if (!node || !node.querySelectorAll) return false;
      for (const ta of node.querySelectorAll("textarea")) {
        if (String(ta.value || "").replace(/\u200b/g, "").trim().length > 0) return true;
      }
      for (const div of node.querySelectorAll(".InpDIV")) {
        if (String(div.textContent || "").replace(/\u200b/g, "").trim().length > 0) return true;
      }
    } catch (_) {}
    return false;
  }

  /** 填空/简答：支持多空（数组或逗号/换行分隔）与学习通懒加载 .InpDIV 占位 */
  async function fillText(question, text) {
    const node = question && question.node;
    let editors = (question && question.editors) || [];
    const inpDivs = node && node.querySelectorAll ? [...node.querySelectorAll(".InpDIV")] : [];
    const textareas = node && node.querySelectorAll ? [...node.querySelectorAll("textarea")] : [];
    const slotCount = Math.max(editors.length, inpDivs.length, textareas.length);
    if (!slotCount) return false;

    let parts;
    if (Array.isArray(text)) {
      parts = text.map((x) => String(x == null ? "" : x).trim()).filter(Boolean);
    } else {
      const raw = String(text == null ? "" : text).trim();
      if (slotCount > 1) {
        const byLine = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        const byComma = raw.split(/[,，;；]/).map((s) => s.trim()).filter(Boolean);
        parts = byLine.length >= slotCount ? byLine : byComma.length >= slotCount ? byComma : [raw];
      } else {
        parts = [raw];
      }
    }
    if (!parts.length) return false;

    let okCount = 0;
    for (let i = 0; i < slotCount; i++) {
      const val = parts[i] != null ? parts[i] : parts[0];
      const inpDiv = inpDivs[i] || null;
      let ed = editors[i] || null;

      // 学习通填空题的 .edui-editor 默认隐藏，必须先点 .InpDIV 激活编辑器
      if (inpDiv) {
        const edHidden = !ed || !ed.body || (ed.container && ed.container.offsetParent === null);
        if (edHidden) {
          try { inpDiv.click(); } catch (_) {}
          await sleep(160);
          if (node) {
            editors = findEditors(node);
            question.editors = editors;
            ed = editors[i] || null;
          }
        }
      }

      let slotOk = false;
      if (ed && ed.body) {
        const r = fillEditor(ed, val);
        if (r && r.ok) slotOk = true;
      }
      // 同步写入对应 textarea 与 .InpDIV 展示层，确保隐藏态或失焦后值也不丢
      const ta = textareas[i] || null;
      if (ta) {
        try {
          ta.value = val;
          ta.dispatchEvent(new Event("input", { bubbles: true }));
          ta.dispatchEvent(new Event("change", { bubbles: true }));
          slotOk = true;
        } catch (_) {}
      }
      if (inpDiv) {
        try {
          if (!String(inpDiv.textContent || "").trim()) inpDiv.textContent = val;
          slotOk = true;
        } catch (_) {}
      }
      if (slotOk) okCount++;
    }
    return okCount > 0;
  }

  /* ---------------- 提交 ---------------- */

  function findSubmit(docs) {
    const list = docs || findQuestionDocs();
    for (const doc of list) {
      const btn = doc.querySelector(".btnSubmit, a.btnSubmit");
      if (btn) return { btn, doc };
    }
    return null;
  }

  function submit() {
    const hit = findSubmit();
    if (!hit) return { ok: false, reason: "未找到提交按钮 .btnSubmit" };
    try {
      hit.btn.click();
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: e.message };
    }
  }

  function saveDraft() {
    const list = findQuestionDocs();
    for (const doc of list) {
      const btn = doc.querySelector(".btnSave");
      if (btn) {
        try { btn.click(); return { ok: true }; } catch (e) { return { ok: false, reason: e.message }; }
      }
    }
    return { ok: false, reason: "未找到暂存按钮 .btnSave" };
  }

  /** 统计作答情况 */
  function stats() {
    const qs = extract();
    return {
      total: qs.length,
      byType: qs.reduce((a, q) => (a[q.type] = (a[q.type] || 0) + 1, a), {}),
      answered: qs.filter((q) => {
        // 判断题 / 选择题：看隐藏域（排除 answertype）
        if (q.type === "judge" || CHOICE_TYPES[q.type]) {
          return !!hiddenValue(q);
        }
        // 填空 / 简答：看编辑器 / textarea / .InpDIV
        return isTextQuestionFilled(q);
      }).length,
    };
  }

  /* ---------------- 截图（跨 iframe 坐标换算） ---------------- */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function sendBg(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (r) => {
        if (chrome.runtime.lastError) return resolve({ success: false, error: chrome.runtime.lastError.message });
        resolve(r || { success: false, error: "no response" });
      });
    });
  }

  /** 逐层滚动：优先用 CXModel.scrollToQuestion 精确滚外层容器，解决 4121px scrolling="no" iframe 滚不到底的问题 */
  function forceScrollTo(node, doc, smooth) {
    if (window.CXModel && window.CXModel.scrollToQuestion) {
      try {
        window.CXModel.scrollToQuestion(node, doc, { smooth: !!smooth, topMargin: 56 });
        return;
      } catch (_) {}
    }
    let current = node;
    let currentDoc = doc || node.ownerDocument || document;
    let guard = 0;
    while (guard++ < 8) {
      try { current.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" }); } catch (_) {}
      const win = currentDoc.defaultView;
      if (!win || win === window) break;
      const fe = win.frameElement;
      if (!fe) break;
      current = fe;
      currentDoc = fe.ownerDocument;
    }
    try { node.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" }); } catch (_) {}
  }

  /** 确认元素落在顶层视口内；按可见交集判定，避免 678px+ 高题干被误判不可见 */
  async function ensureVisible(question, tries) {
    const max = tries || 6;
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 720;
    const calcVis = (r) => {
      const visW = Math.min(vw, r.x + r.width) - Math.max(0, r.x);
      const visH = Math.min(vh, r.y + r.height) - Math.max(0, r.y);
      const minW = Math.min(Math.max(40, r.width * 0.5), 120);
      const minH = Math.min(Math.max(60, r.height * 0.55), vh * 0.55, 180);
      return { visW, visH, ok: visW >= minW && visH >= minH };
    };
    for (let i = 0; i < max; i++) {
      const r = absoluteRect(question.node, question.doc);
      const v = calcVis(r);
      if (v.ok) return { ok: true, rect: r, visH: v.visH, tries: i };
      forceScrollTo(question.node, question.doc, false);
      await sleep(280);
    }
    const r = absoluteRect(question.node, question.doc);
    const v = calcVis(r);
    return { ok: v.ok || v.visH >= 80, rect: r, visH: v.visH, tries: max };
  }

  /** 保留旧接口：只做滚动 */
  function revealNode(node, doc) {
    forceScrollTo(node, doc, true);
  }

  async function cropDataUrl(fullDataUrl, rect) {
    const blob = await (await fetch(fullDataUrl)).blob();
    const bmp = await createImageBitmap(blob);
    const dpr = window.devicePixelRatio || 1;
    const x = Math.max(0, Math.round(rect.x * dpr));
    const y = Math.max(0, Math.round(rect.y * dpr));
    const w = Math.min(bmp.width - x, Math.round(rect.width * dpr));
    const h = Math.min(bmp.height - y, Math.round(rect.height * dpr));
    if (w <= 0 || h <= 0) throw new Error("裁剪区域无效");
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext("2d").drawImage(bmp, x, y, w, h, 0, 0, w, h);
    const out = await canvas.convertToBlob({ type: "image/png" });
    return await new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.readAsDataURL(out);
    });
  }

  async function screenshotQuestion(question) {
    const vis = await ensureVisible(question);
    if (!vis.ok) {
      throw new Error(
        "题目无法滚动进视口（y=" + Math.round(vis.rect.y) + "），跳过截图"
      );
    }
    await sleep(200);
    const cap = await sendBg({ action: "captureVisibleTab" });
    if (!cap.success) throw new Error(cap.error || "截屏失败");
    const rect = absoluteRect(question.node, question.doc);
    // 再钳一次，确保不越界
    const clamped = {
      x: Math.max(0, rect.x),
      y: Math.max(0, rect.y),
      width: Math.min(rect.width, window.innerWidth - Math.max(0, rect.x)),
      height: Math.min(rect.height, window.innerHeight - Math.max(0, rect.y)),
    };
    if (clamped.width < 20 || clamped.height < 20) {
      throw new Error("裁剪区域过小（" + Math.round(clamped.width) + "×" + Math.round(clamped.height) + "）");
    }
    return await cropDataUrl(cap.dataUrl, clamped);
  }

  /* ---------------- 主流程 ---------------- */

  /**
   * 作答整页练习。
   * @param {object} opts {
   *   modelConfig, perQuestionTimeoutMs, maxQuestions, includeShortAnswer,
   *   overwrite=false（已有作答默认不覆盖）, saveDraftAfter=false
   * }
   */
  async function run(opts) {
    const options = Object.assign(
      {
        modelConfig: null,
        perQuestionTimeoutMs: 45000,
        maxQuestions: 100,
        includeShortAnswer: true,
        // 默认不覆盖已有作答：学习通的选项点击是开关语义，
        // 对着"已选中的选项"再点一次 = 取消选中，于是答案被自己的脚本清掉。
        overwrite: false,
        // 跑完（未提交时）点一下「暂时保存」，否则切任务点/刷新后答案全丢
        saveDraftAfter: false,
      },
      opts || {}
    );

    // 重入保护：并发两次 run 会把每个选项点两遍，等于把答案全部取消。
    if (window.__CX_LEGACY_RUNNING__) {
      return {
        ok: false,
        stats: { total: 0, answered: 0, failed: 0, skipped: 0, alreadyAnswered: 0 },
        results: [],
        hint: "已有一次答题正在进行。为避免重复点击把已选答案取消，本次调用已忽略。",
      };
    }
    window.__CX_LEGACY_RUNNING__ = true;
    window.__CX_LEGACY_PAUSED__ = false;
    try {
      return await runInner(options);
    } finally {
      window.__CX_LEGACY_RUNNING__ = false;
    }
  }

  function pause() {
    window.__CX_LEGACY_PAUSED__ = true;
    return { ok: true };
  }

  function verifyPage(questions) {
    const unanswered = [];
    for (const q of questions) {
      if (q.type === "fill" || q.type === "short") {
        if (!isTextQuestionFilled(q)) unanswered.push({ index: q.index, type: q.type, seq: q.seq });
        continue;
      }
      if (!hiddenValue(q) && !(q.options || []).some((o) => isSelected(q, o.label))) {
        unanswered.push({ index: q.index, type: q.type, seq: q.seq });
      }
    }
    return { total: questions.length, unansweredCount: unanswered.length, unanswered };
  }

  function markQ(node, state, label) {
    try {
      if (window.CXModel && window.CXModel.markQuestion) {
        window.CXModel.markQuestion(node, state, label);
      }
    } catch (_) {}
  }

  async function processOneQuestion(q, options, passLabel) {
    // 逐题平滑自动下拉 + 冰蓝高亮框（U校园同款视觉反馈）
    forceScrollTo(q.node, q.doc, true);
    markQ(q.node, "active", passLabel || "AI 作答中…");
    await sleep(220);

    // 取图策略：**文本优先**，只有题干/选项文本不可信或含公式图时才截图。
    let img = null;
    const api = cxAnswerApi();
    const stemText = String((q.stem && q.stem.text) || "");
    const stemBad = api && api.looksEncrypted ? api.looksEncrypted(stemText) : !stemText;
    const optTextMissing = (q.options || []).some((o) => String(o.text || "").trim().length < 2);
    const hasFormulaImg = !!(q.stem && q.stem.images && q.stem.images.length);
    if (stemBad || optTextMissing || hasFormulaImg) {
      try {
        img = await screenshotQuestion(q);
      } catch (e) {
        // 若截屏失败但题干文字仍有可读内容，降级纯文本继续作答而不是直接漏题
        if (stemText.length < 6) {
          markQ(q.node, "error", "! 取图失败");
          return { applied: false, error: "取图失败：" + e.message };
        }
      }
    }

    let ai = null;
    try {
      ai = await Promise.race([
        window.CXAI.askByModel(q, options.modelConfig, img),
        sleep(options.perQuestionTimeoutMs).then(() => ({ ok: false, reason: "超时" })),
      ]);
    } catch (e) {
      ai = { ok: false, reason: e.message };
    }

    if (!ai || !ai.ok) {
      markQ(q.node, "error", "! 作答失败");
      return { applied: false, error: (ai && ai.reason) || "AI 无结果" };
    }

    let applied = false;
    if (q.type === "judge") {
      applied = fillJudgeByText(q, ai.text);
    } else if (CHOICE_TYPES[q.type]) {
      applied = fillChoice(q, ai.text);
    } else {
      applied = await fillText(q, Array.isArray(ai.text) ? ai.text : String(ai.text || "").trim());
    }

    markQ(q.node, applied ? "done" : "error", applied ? "✓ 已填写" : "! 需核对");
    return {
      applied,
      answer: String(ai.text || "").slice(0, 80),
      via: ai.via,
      mine: hiddenValue(q),
    };
  }

  /** 判断抽取出的旧版测验是否全部为已完成/只读回顾态（无可作答控件且无提交按钮） */
  function isReadonlyCompleted(questions) {
    if (!questions || !questions.length) return false;
    const hasInteractive = questions.some(
      (q) =>
        (q.options && q.options.length > 0) ||
        (q.editors && q.editors.length > 0) ||
        !!(q.node && q.node.querySelector && q.node.querySelector(".InpDIV, textarea"))
    );
    if (hasInteractive) return false;
    const docs = [...new Set(questions.map((q) => q.doc).filter(Boolean))];
    const hasSubmit = docs.some((d) => {
      try { return !!d.querySelector(".btnSubmit, a.btnSubmit"); } catch (_) { return false; }
    });
    return !hasSubmit;
  }

  async function runInner(options) {
    const questions = extract();
    const results = [];
    const stats = { total: questions.length, answered: 0, failed: 0, skipped: 0, alreadyAnswered: 0, retried: 0 };

    // 实测：已完成的章节测验（如成绩 100 分）仍含 .TiMu/.Zy_TItle，但无 li[qid]、无 .edui-editor、无 .btnSubmit。
    // 直接跳过，避免白白截图和浪费 DeepSeek API 调用。
    if (isReadonlyCompleted(questions)) {
      stats.alreadyAnswered = questions.length;
      stats.skipped = questions.length;
      return {
        ok: true,
        readonly: true,
        stats,
        results,
        verify: { total: questions.length, unansweredCount: 0, unanswered: [] },
        drafted: false,
        hint: "当前章节测验已完成（只读回顾态，无可作答选项/提交按钮），已自动跳过，未调用 AI。",
      };
    }

    const slice = questions.slice(0, options.maxQuestions);
    const failedSeqs = new Set();

    for (const q of slice) {
      if (window.__CX_LEGACY_PAUSED__) break;
      const alreadyFilled =
        q.type === "fill" || q.type === "short" ? isTextQuestionFilled(q) : !!q.answers.mine;
      if (alreadyFilled && !options.overwrite) {
        stats.alreadyAnswered++;
        stats.skipped++;
        markQ(q.node, "done", "✓ 已有作答");
        results.push({ seq: q.seq, index: q.index, type: q.type, source: "existing", applied: true });
        continue;
      }
      if (q.type === "short" && !options.includeShortAnswer) {
        stats.skipped++;
        continue;
      }

      const r = await processOneQuestion(q, options, "AI 作答中…");
      if (r.applied) {
        stats.answered++;
      } else {
        stats.failed++;
        failedSeqs.add(q.seq);
      }
      results.push({
        seq: q.seq, index: q.index, type: q.type,
        answer: r.answer, via: r.via, applied: r.applied, mine: r.mine, error: r.error,
      });

      await sleep(380);
    }

    // 整卷二轮自动补答：对首轮失败或回读仍未填的题目再滚回重答 1 轮，最大限度杜绝漏题
    if (!window.__CX_LEGACY_PAUSED__) {
      const midVerify = verifyPage(slice);
      const missedSeqs = new Set(failedSeqs);
      for (const u of midVerify.unanswered) {
        if (u.seq != null) missedSeqs.add(u.seq);
      }
      const retryList = slice.filter(
        (q) => missedSeqs.has(q.seq) && !(q.type === "short" && !options.includeShortAnswer)
      );
      for (const q of retryList) {
        if (window.__CX_LEGACY_PAUSED__) break;
        stats.retried++;
        const r2 = await processOneQuestion(q, options, "补答重试中…");
        if (r2.applied) {
          stats.answered++;
          if (failedSeqs.has(q.seq) && stats.failed > 0) stats.failed--;
          failedSeqs.delete(q.seq);
        }
        results.push({
          seq: q.seq, index: q.index, type: q.type, retry: true,
          answer: r2.answer, via: r2.via, applied: r2.applied, mine: r2.mine, error: r2.error,
        });
        await sleep(380);
      }
    }

    const verify = verifyPage(questions);
    for (const u of verify.unanswered) {
      const q = questions.find((x) => x.seq === u.seq);
      if (q) markQ(q.node, "error", "! 仍未填");
    }

    // 未提交时先暂存，避免切任务点/刷新把答案冲掉
    let drafted = false;
    if (options.saveDraftAfter && stats.answered > 0) {
      try {
        const r = saveDraft();
        drafted = !!(r && r.ok);
      } catch (_) {}
    }

    let hint = null;
    if (stats.alreadyAnswered && !stats.answered && !stats.failed) {
      hint = "本页 " + stats.alreadyAnswered + " 题都已有作答，已按默认策略全部跳过（不覆盖、也不会因为重复点击而清空）。" +
        "要重答请先清空作答，或用「重答」模式。";
    }
    if (verify.unansweredCount) {
      const line = "回读仍有 " + verify.unansweredCount + " 题没写进页面：" +
        verify.unanswered.slice(0, 10).map((u) => "第" + u.index + "题(" + u.type + ")").join("；") + "。";
      hint = hint ? hint + " " + line : line;
    }

    return { ok: true, stats, results, verify, drafted, hint };
  }

  window.CXLegacy = {
    findQuestionDocs,
    absoluteRect,
    extract,
    stats,
    fillJudge,
    fillJudgeByText,
    fillChoice,
    fillText,
    fillEditor,
    findEditors,
    submit,
    saveDraft,
    detectType,
    ensureVisible,
    forceScrollTo,
    screenshotQuestion,
    revealNode,
    run,
    pause,
    // 幂等填充底层能力（便于自测与排查）
    isSelected,
    hiddenValue,
    valueOf,
    applyLabels,
    verifyPage,
    isReadonlyCompleted,
  };
})();
