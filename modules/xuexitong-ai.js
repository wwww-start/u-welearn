/**
 * 学习通 AI 桥
 *
 * 两条取答案的路径：
 *
 *   A. 超星内置 AI 助手（Coze bot）—— 传题目截图，视觉模型现场解题
 *      优点：绕开字体加密；不需要提交；随时可用
 *      缺点：答案在 cozeIframe 内部渲染，需配合 xuexitong-coze-hook.js 采集
 *
 *   B. 扩展自带的 OpenAI 兼容模型（DeepSeek / GLM 等）—— 传题干文本
 *      优点：直接拿到结构化回答
 *      缺点：题干被字体加密时文本不可用，只适用于纯文本题
 *
 * 实测关键（2026-10）：
 *   - showAssistant(img, sourceInfo) 的 sourceInfo 必须是 JSON **字符串**，
 *     传对象会导致 CozeBotSDK.init 内 sourceInfo.trim() 抛错并被静默吞掉。
 *   - 无效图片（如 1×1）不会触发任何后端请求，必须传真实题目图。
 */
(function () {
  "use strict";

  // 防重复注入（popup 可能在页面已注入后再次 executeScript）
  if (window.CXAI) return;

  const COZE = {
    appId: "1192651262850",
    botId: "7429626930406326309",
  };

  /** 关系类型 */
  const RELATION = {
    WORK: "0",   // 作业
    EXAM: "1",   // 考试
    QUIZ: "2",   // 测验
    SELF: "3",   // 自测
  };

  const pending = new Map(); // objectId -> resolver

  /* ---------------- 消息通道：等待 coze-hook 回传 ---------------- */
  window.addEventListener("message", (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.__cxai !== true) return;
    if (d.kind === "answer") {
      const key = d.objectId || "__last__";
      const r = pending.get(key) || pending.get("__last__");
      if (r) {
        clearTimeout(r.timer);
        pending.delete(key);
        pending.delete("__last__");
        r.resolve(d.text || "");
      }
    }
  });

  function waitForAnswer(objectId, timeoutMs) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(objectId);
        pending.delete("__last__");
        resolve("");
      }, timeoutMs || 60000);
      if (objectId) pending.set(objectId, { resolve, timer });
      pending.set("__last__", { resolve, timer });
    });
  }

  /* ---------------- 图片获取 ---------------- */

  /** 通过 background 抓图并转 dataURL（避开 content script 的 CORS 限制） */
  async function fetchImageAsDataUrl(url) {
    const res = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ action: "fetchImageAsDataUrl", url }, (r) => {
        if (chrome.runtime.lastError) return resolve({ success: false, error: chrome.runtime.lastError.message });
        resolve(r || { success: false, error: "no response" });
      });
    });
    if (!res.success) throw new Error(res.error || "取图失败");
    return res.dataUrl;
  }

  /** 方法 B：题目自带图片 */
  async function imageFromQuestion(question) {
    const src = question?.stem?.images?.[0];
    if (!src) return null;
    return await fetchImageAsDataUrl(src);
  }

  /** 方法 A：截图 + 裁剪（需要 background 的 captureVisibleTab） */
  async function imageFromScreenshot(node) {
    if (!node) throw new Error("缺少题目节点");
    // 优先使用 CXModel.scrollToQuestion 精确滚顶层容器（兼容 4000px+ scrolling="no" iframe）
    if (window.CXModel && window.CXModel.scrollToQuestion) {
      try { window.CXModel.scrollToQuestion(node, node.ownerDocument, { smooth: false, topMargin: 56 }); } catch (_) {}
    } else {
      try {
        let cur = node;
        let doc = node.ownerDocument || document;
        let guard = 0;
        while (cur && guard++ < 8) {
          try { cur.scrollIntoView({ block: "center", behavior: "instant" }); } catch (_) {}
          const win = doc && doc.defaultView;
          if (!win || win === window) break;
          let fe = null;
          try { fe = win.frameElement; } catch (_) {}
          if (!fe) break;
          cur = fe;
          doc = fe.ownerDocument;
        }
        try { node.scrollIntoView({ block: "center", behavior: "instant" }); } catch (_) {}
      } catch (_) {}
    }
    await new Promise((r) => setTimeout(r, 260));
    // 跨 iframe 时 getBoundingClientRect 是**子文档坐标**，必须换算到顶层视口
    const rect =
      window.CXModel && window.CXModel.absoluteRect
        ? window.CXModel.absoluteRect(node)
        : (() => {
            const r = node.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          })();
    const cap = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ action: "captureVisibleTab" }, (r) => {
        if (chrome.runtime.lastError) return resolve({ success: false, error: chrome.runtime.lastError.message });
        resolve(r || { success: false, error: "no response" });
      });
    });
    if (!cap.success) throw new Error(cap.error || "截屏失败");
    return await cropDataUrl(cap.dataUrl, rect);
  }

  async function cropDataUrl(fullDataUrl, rect) {
    const blob = await (await fetch(fullDataUrl)).blob();
    const bmp = await createImageBitmap(blob);
    const dpr = window.devicePixelRatio || 1;
    const x = Math.max(0, Math.round(rect.x * dpr));
    const y = Math.max(0, Math.round(rect.y * dpr));
    const w = Math.min(bmp.width - x, Math.round(rect.width * dpr));
    const h = Math.min(bmp.height - y, Math.round(rect.height * dpr));
    // 裁剪过小（元素没进视口 / 坐标算错）会生成 1×1 图，
    // 模型接口会直接 400，表现为“调用成功但没答案”，所以这里提前报错。
    if (w < 20 || h < 20) {
      throw new Error("截图裁剪区域过小（" + w + "×" + h + "），题目可能未进入视口");
    }
    const canvas = new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
    canvas.getContext("2d").drawImage(bmp, x, y, w, h, 0, 0, w, h);
    const out = await canvas.convertToBlob({ type: "image/png" });
    return await new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.readAsDataURL(out);
    });
  }

  /**
   * 统一取图。
   * 默认走**整题截图**（含题干 + 全部选项），因为：
   *   - 公式是 <img>，题干文本会残缺
   *   - 只截题干图会丢选项
   * 只有在截图失败时才退回题干图片。
   */
  async function grabQuestionImage(question, { preferScreenshot = true } = {}) {
    if (preferScreenshot) {
      try {
        const d = await imageFromScreenshot(question.node);
        if (d) return { dataUrl: d, via: "screenshot" };
      } catch (_) {}
    }
    const d = await imageFromQuestion(question);
    if (d) return { dataUrl: d, via: "question-image" };
    throw new Error("无法获取题目图片：截图与题干图片均失败");
  }

  /* ---------------- 路径 A：超星 AI 助手 ---------------- */

  function buildSourceInfo(params, relationType, questionId) {
    return JSON.stringify({
      serverName: "mooc1",
      businessTag: "question_assistant",
      extraData: {
        courseId: params.courseId || "",
        clazzId: params.clazzId || "",
        personId: params.cpi || "",
        relationType: String(relationType),
        relationId: String(params.workId || params.examId || ""),
        questionType: "0",
        questionTypeId: "0",
        questionId: questionId || "0",
      },
    });
  }

  /**
   * 调超星 AI 助手，等 coze-hook 回传答案文本。
   * @returns {Promise<{ok:boolean, text:string, via:string, reason?:string}>}
   */
  async function askByCoze(question, relationType, opts) {
    if (typeof window.showAssistant !== "function") {
      return { ok: false, text: "", via: "coze", reason: "showAssistant 不存在，页面未加载 AI 助手" };
    }
    const params = window.CXModel.parseParams();
    let img;
    try {
      img = await grabQuestionImage(question, opts);
    } catch (e) {
      return { ok: false, text: "", via: "coze", reason: "取图失败：" + e.message };
    }

    const sourceInfo = buildSourceInfo(params, relationType, question.qid);
    const waiter = waitForAnswer(question.qid, opts?.timeoutMs || 60000);

    try {
      window.showAssistant(img.dataUrl, sourceInfo);
    } catch (e) {
      return { ok: false, text: "", via: "coze", reason: "调用失败：" + e.message };
    }

    const text = await waiter;
    return {
      ok: !!text,
      text,
      via: "coze/" + img.via,
      reason: text ? undefined : "AI 未在超时前返回文本（检查 coze-hook 是否注入）",
    };
  }

  /* ---------------- 路径 B：自带模型（DeepSeek 等） ---------------- */

  function buildAnswerPrompt(question, hasImage) {
    const typeMap = {
      single: "单选题",
      multiple: "多选题",
      judge: "判断题",
      fill: "填空题",
      short: "简答题",
      calc: "计算题",
    };
    const lines = [];
    lines.push("题型：" + (typeMap[question.type] || question.type || "未知"));
    lines.push("题干：" + question.stem.text);
    if (question.options.length) {
      lines.push("选项：");
      question.options.forEach((o) => lines.push("  " + o.label + ". " + o.text));
    }
    if (hasImage) {
      lines.push("");
      lines.push("【说明】上面的文字是题目原文，**以文字为主要依据**。");
      lines.push("随消息附带的截图只用于核对文字里缺失的公式/图形（截图可能带水印或被截断，不要以它为准）。");
      lines.push("两者冲突时，优先相信与选项文字自洽的那个结论。");
    } else if (question.stem.images && question.stem.images.length) {
      lines.push("");
      lines.push("【注意】题干中的公式是图片、未能转成文字，请结合选项文字与上下文推断。");
    }
    lines.push("");
    lines.push('只返回 JSON，不要解释。格式：{"answer":"<答案>","confidence":<0-1>}');
    lines.push("作答规则：");
    lines.push("1. 选择题：只给字母，多选连写如 \"AC\"；字母是截图中显示的 A/B/C/D。");
    lines.push("2. 判断题：只给「对」或「错」两个字。");
    lines.push("3. 填空题：直接给数值或表达式；有多个解时用英文逗号分隔，不要用「或」。");
    lines.push("4. 简答题：给一段可直接提交的文字说明，不要分点符号。");
    lines.push("5. 不要用 LaTeX 包裹（不要 \\( \\) 或 $ $），不要加引号。");
    lines.push("6. 保持最简形式，化简到底。");
    return lines.join("\n");
  }

  /**
   * 用扩展配置的模型答题。
   * @param {string} [imageDataUrl] 题目截图 dataURL；有值时走多模态（DeepSeek V4.1 Flash 已验证支持）
   */
  async function askByModel(question, modelConfig, imageDataUrl, opts) {
    const prompt = buildAnswerPrompt(question, !!imageDataUrl);

    const callOnce = (maxTokens, img) => new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { action: "callAI", config: modelConfig, prompt: img ? prompt : buildAnswerPrompt(question, false), imageDataUrl: img || null, maxTokens },
        (r) => {
          if (chrome.runtime.lastError) return resolve({ success: false, error: chrome.runtime.lastError.message });
          resolve(r || { success: false, error: "no response" });
        }
      );
    });

    const baseTokens = (opts && opts.maxTokens) || 8192;
    let usedImage = !!imageDataUrl;
    let res = await callOnce(baseTokens, imageDataUrl);
    // 推理把预算吃光 → 放大一倍再试一次
    if (!res.success && /EMPTY_CONTENT|空内容|max_tokens|截断/i.test(String(res.error || ""))) {
      res = await callOnce(baseTokens * 2, imageDataUrl);
    }
    // 若模型/网关不支持多模态 image_url 且题干有文字，自动降级为纯文本重试
    if (!res.success && imageDataUrl &&
        /image_url|multimodal|vision|unknown variant|unsupported|400|EMPTY_CONTENT/i.test(String(res.error || "")) &&
        question && question.stem && String(question.stem.text || "").trim().length >= 4) {
      usedImage = false;
      res = await callOnce(baseTokens, null);
    }
    if (!res.success) return { ok: false, text: "", via: "model", reason: res.error };
    const raw = String(res.data || "");
    // deepseek-flash 是推理模型：推理 token 也计入 max_tokens，
    // 预算被推理吃光时 content 返回空串（finish_reason=length），必须显式提示。
    if (!raw.trim()) {
      return {
        ok: false,
        text: "",
        via: "model",
        reason: "模型返回空内容（可能被 max_tokens 截断，或该模型不支持图片输入）",
      };
    }
    const parsed = parseModelAnswer(raw);
    return { ok: !!parsed, text: parsed, via: usedImage ? "model+image" : "model", raw };
  }

  /**
   * 选择题专用：模型有时把矩阵/公式当答案返回，这里强制只要字母。
   */
  async function askLettersOnly(question, modelConfig, imageDataUrl) {
    const opts = (question.options || []).map((o) => o.label + ". " + (o.text || "")).join("\n");
    const prompt = [
      "这是一道选择题，请只输出正确选项的字母（多选连写，例如 AC）。",
      "题干：" + ((question.stem && question.stem.text) || ""),
      opts ? "选项：\n" + opts : "（选项见截图）",
      "",
      '只返回 JSON，格式：{"answer":"<选项字母>"}，不要解释，不要公式。',
    ].join("\n");
    const callOnce = (maxTokens, img) => new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { action: "callAI", config: modelConfig, prompt, imageDataUrl: img || null, maxTokens },
        (r) => {
          if (chrome.runtime.lastError) return resolve({ success: false, error: chrome.runtime.lastError.message });
          resolve(r || { success: false, error: "no response" });
        }
      );
    });
    let res = await callOnce(4096, imageDataUrl);
    if (!res.success && /EMPTY_CONTENT|空内容|max_tokens|截断/i.test(String(res.error || ""))) {
      res = await callOnce(8192, imageDataUrl);
    }
    if (!res.success && imageDataUrl &&
        /image_url|multimodal|vision|unknown variant|unsupported|400|EMPTY_CONTENT/i.test(String(res.error || ""))) {
      res = await callOnce(4096, null);
    }
    if (!res.success) return { ok: false, text: "", reason: res.error };
    const raw = String(res.data || "").trim();
    // 先剥掉 JSON 外壳（避免 {"answer":"C"} 被正则误匹配成 "ANSWER"）
    const parsed = parseModelAnswer(raw);
    const candidate = Array.isArray(parsed) ? parsed.join("") : String(parsed || raw).trim();
    const labels = (question.options || []).map((o) => o.label);
    if (window.CXAnswer && window.CXAnswer.pickAnswerLetters && labels.length) {
      const picked = window.CXAnswer.pickAnswerLetters(candidate, { type: question.type, labels });
      if (picked.length) return { ok: true, text: picked.join(""), via: "model+retry" };
    }
    const m = candidate.toUpperCase().match(/[A-Z]{1,8}/);
    if (!m) return { ok: false, text: candidate.slice(0, 40), reason: "模型未给出字母" };
    return { ok: true, text: m[0], via: "model+retry" };
  }
  /**
   * 解析模型回答。
   * 实测问题：模型有时返回被截断的 JSON（如 {"answer":"\(x-3y+z+2=0\)" 缺右括号），
   * 直接 JSON.parse 会失败，把原始 JSON 当答案填进输入框。
   * 因此按「完整JSON → 正则提取 → 字母串 → 原文」四级降级。
   */
  function parseModelAnswer(raw) {
    let s = String(raw == null ? "" : raw).trim();
    if (!s) return "";
    // 剥掉 Markdown 代码块围栏（DeepSeek 常返回 ```json ... ```）
    s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

    // 1) 完整 JSON
    const jsonMatch = s.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const j = JSON.parse(jsonMatch[0]);
        const v = extractAnswerField(j);
        if (v != null && String(v).trim()) return v;
      } catch (_) {}
    }

    // 2) 截断的 JSON：正则抠 "answer" 字段
    const strField = s.match(/"answer"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (strField) {
      const v = cleanAnswerText(unescapeJsonString(strField[1]));
      if (v) return v;
    }
    const arrField = s.match(/"answer"\s*:\s*\[([\s\S]*?)\]/);
    if (arrField) {
      const parts = [...arrField[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)]
        .map((m) => cleanAnswerText(unescapeJsonString(m[1])))
        .filter(Boolean);
      if (parts.length) return parts;
    }

    // 3) 纯字母串（选择题）
    const letters = s.match(/\b[A-Z]{1,8}\b/g);
    if (letters && letters.length && !/[{}"]/.test(s)) {
      return letters[letters.length - 1];
    }

    // 4) 原样返回（去掉可能的 LaTeX 包裹和引号）
    return cleanAnswerText(s);
  }

  function extractAnswerField(obj) {
    if (obj == null) return null;
    const v = obj.answer != null ? obj.answer : obj['答案'] != null ? obj['答案'] : null;
    if (Array.isArray(v)) {
      const parts = v.map((x) => cleanAnswerText(String(x))).filter(Boolean);
      return parts.length ? parts : null;
    }
    if (v != null) return cleanAnswerText(String(v));
    return null;
  }

  function unescapeJsonString(v) {
    return String(v)
      .replace(/\\"/g, '"')
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t")
      .replace(/\\\//g, "/")
      .replace(/\\\\/g, "\\");
  }

  /** LaTeX → 普通数学符号，便于直接填进学习通输入框 */
  function latexToPlain(t) {
    let s = String(t);
    s = s.replace(/\\pm\b/g, "±").replace(/\\mp\b/g, "∓");
    s = s.replace(/\\times\b/g, "×").replace(/\\cdot\b/g, "·").replace(/\\div\b/g, "÷");
    s = s.replace(/\\pi\b/g, "π").replace(/\\alpha\b/g, "α").replace(/\\beta\b/g, "β");
    s = s.replace(/\\theta\b/g, "θ").replace(/\\lambda\b/g, "λ").replace(/\\infty\b/g, "∞");
    s = s.replace(/\\leq?\b/g, "≤").replace(/\\geq?\b/g, "≥").replace(/\\neq\b/g, "≠");
    s = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, "√$1");
    s = s.replace(/\\sqrt\s*([A-Za-z0-9])/g, "√$1");
    s = s.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "($1)/($2)");
    s = s.replace(/\^\{([^{}]*)\}/g, "^$1");
    s = s.replace(/_\{([^{}]*)\}/g, "_$1");
    s = s.replace(/\\left|\\right/g, "");
    s = s.replace(/\\[,;:!]/g, " ");
    s = s.replace(/\\[A-Za-z]+/g, ""); // 剩余未知命令
    s = s.replace(/[{}]/g, "");
    return s.replace(/\s+/g, " ").trim();
  }

  /** 去掉 LaTeX 行内包裹 \( \) 、$ $ ，以及包裹引号，并转成普通符号 */
  function cleanAnswerText(v) {
    let t = String(v == null ? "" : v).trim();

    // 1) 先剥掉行内包裹
    t = t.replace(/^\\\(/, "").replace(/\\\)$/, "").trim();
    t = t.replace(/^\$+|\$+$/g, "").trim();

    // 2) LaTeX 命令要在花括号**还在**的时候转换，
    //    否则 \frac{1}{2} 结尾的 } 会被下一步误删。
    if (/\\[A-Za-z]/.test(t)) t = latexToPlain(t);

    // 3) 最后清包裹引号。
    //    注意：不能无条件删首尾花括号，那会破坏尚未转换的 LaTeX 结构。
    t = t.replace(/^["'`]+|["'`]+$/g, "").trim();

    return t.trim();
  }

  window.CXAI = {
    COZE,
    RELATION,
    fetchImageAsDataUrl,
    grabQuestionImage,
    buildSourceInfo,
    askByCoze,
    askByModel,
    askLettersOnly,
    buildAnswerPrompt,
    parseModelAnswer,
  };
})();
