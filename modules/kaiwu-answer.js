/**
 * 腾讯开悟教学平台（tencentarena.com）AI 自动答题控制器
 *
 * 特性：
 *   - 复用扩展配置的 AI 模型（默认 DeepSeek V4.1 Flash，经 background.js callAI 发起请求）
 *   - 逐题冰蓝高亮框 + 平滑滚动居中 + 完成绿色/失败红色标记
 *   - Ant Design Radio / Checkbox 幂等点击（防重复点击反选；多选题支持覆盖重答精准增删勾选）
 *   - 支持填空/简答 React 原生 setter + input/change 事件同步
 *   - 自动二轮防漏题补答：第一轮结束后回读 DOM，对未作答/失败题目自动补跑一轮
 *   - 全部题目作答完成后默认自动提交（无需人工二次确认；可通过 autoSubmit: false 关闭）
 */
(function () {
  "use strict";

  const state = {
    running: false,
    paused: false,
    stats: { total: 0, answered: 0, failed: 0, skipped: 0, alreadyAnswered: 0, submitted: 0 },
    logs: [],
  };

  function log(msg, level) {
    const entry = { ts: Date.now(), level: level || "info", msg: String(msg) };
    state.logs.push(entry);
    if (state.logs.length > 80) state.logs.shift();
    try {
      console.info("[腾讯开悟·答题]", msg);
    } catch (_) {}
  }

  function wait(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function callAI(prompt, modelConfig, maxTokens) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(
          {
            action: "callAI",
            prompt,
            config: modelConfig || undefined,
            maxTokens: maxTokens || 2048,
          },
          (resp) => {
            if (chrome.runtime.lastError) {
              return reject(new Error(chrome.runtime.lastError.message));
            }
            if (!resp || !resp.success) {
              return reject(new Error(resp?.error || "AI 请求失败"));
            }
            resolve(String(resp.answer || resp.data || resp.content || ""));
          }
        );
      } catch (e) {
        reject(e);
      }
    });
  }

  function buildPrompt(q, lettersOnly) {
    const typeMap = {
      single: "单选题（仅选 1 个字母）",
      multiple: "多选题（选出所有正确选项字母，如 ACD）",
      judge: "判断题（仅选 1 个选项字母）",
      fill: "填空题（按空顺序给出简洁准确答案）",
      short: "简答题（给出简洁准确的要点答案）",
    };
    const typeDesc = typeMap[q.type] || q.rawType || "客观题";
    const lines = [];
    lines.push("你是人工智能与计算机通识课专业助教，请准确解答下面这道腾讯开悟课程作业题。");
    lines.push("题型：" + typeDesc);
    lines.push("题干：" + (q.stem?.text || ""));
    if (q.options && q.options.length) {
      lines.push("选项：");
      q.options.forEach((o) => {
        lines.push(`${o.label}. ${o.text}`);
      });
    }

    if (lettersOnly) {
      lines.push('请只返回 JSON，不要多余解释，格式：{"answer":"A"} 或多选 {"answer":"ABC"}。');
      return lines.join("\n");
    }

    if (q.type === "single" || q.type === "judge") {
      lines.push('请严格返回 JSON：{"answer":"单个大写字母如 A","reason":"一句话理由"}');
    } else if (q.type === "multiple") {
      lines.push('请严格返回 JSON：{"answer":"所有正确的大写字母拼接如 ACD","reason":"一句话理由"}');
    } else if (q.type === "fill") {
      lines.push('请严格返回 JSON：{"answers":["第1空答案","第2空答案"],"reason":"一句话理由"}');
    } else {
      lines.push('请严格返回 JSON：{"answer":"简洁准确的作答文本","reason":"一句话理由"}');
    }
    return lines.join("\n");
  }

  /** 从 AI 回复中稳健提取 JSON 或选项字母 */
  function parseAIResponse(raw, q) {
    const text = String(raw || "").trim();
    if (!text) return null;

    // 1. 尝试剥离 markdown code fence 并解析 JSON
    let jsonObj = null;
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidates = [fence ? fence[1].trim() : "", text];
    const braceMatch = text.match(/\{[\s\S]*\}/);
    if (braceMatch) candidates.push(braceMatch[0]);

    for (const c of candidates) {
      if (!c) continue;
      try {
        const parsed = JSON.parse(c);
        if (parsed && typeof parsed === "object") {
          jsonObj = parsed;
          break;
        }
      } catch (_) {}
    }

    const validLabels = new Set((q.options || []).map((o) => o.label.toUpperCase()));

    if (q.type === "single" || q.type === "multiple" || q.type === "judge") {
      let ansStr = "";
      if (jsonObj) {
        if (Array.isArray(jsonObj.answers)) ansStr = jsonObj.answers.join("");
        else if (Array.isArray(jsonObj.answer)) ansStr = jsonObj.answer.join("");
        else if (jsonObj.answer != null) ansStr = String(jsonObj.answer);
      } else {
        ansStr = text;
      }

      // 判断题文字映射（正确/对/√ → 匹配对应选项）
      if (q.type === "judge" && q.options && q.options.length === 2) {
        const norm = ansStr.trim().toLowerCase();
        const isTrue = /^(正确|对|是|true|t|√|yes)$/.test(norm);
        const isFalse = /^(错误|错|否|false|f|×|no)$/.test(norm);
        if (isTrue || isFalse) {
          const hit = q.options.find((o) =>
            isTrue ? /正确|对|是|true|√/i.test(o.text) : /错误|错|否|false|×/i.test(o.text)
          );
          if (hit) return { letters: [hit.label] };
        }
      }

      // 提取合法选项字母（去重保序）
      const rawLetters = ansStr.toUpperCase().match(/[A-H]/g) || [];
      const letters = [];
      for (const ch of rawLetters) {
        if (validLabels.size && !validLabels.has(ch)) continue;
        if (!letters.includes(ch)) letters.push(ch);
      }
      if (!letters.length) return null;
      if (q.type === "single" || q.type === "judge") {
        return { letters: [letters[0]] };
      }
      return { letters };
    }

    // 填空 / 简答
    if (jsonObj) {
      if (Array.isArray(jsonObj.answers) && jsonObj.answers.length) {
        return { texts: jsonObj.answers.map((x) => String(x || "").trim()) };
      }
      if (jsonObj.answer != null && String(jsonObj.answer).trim()) {
        return { texts: [String(jsonObj.answer).trim()] };
      }
    }
    const plain = text.replace(/^```[\s\S]*?\n|```$/g, "").trim();
    return plain ? { texts: [plain] } : null;
  }

  function clickOptionNode(opt) {
    if (!opt || opt.disabled) return false;
    try {
      const target = opt.input || opt.node;
      if (target && typeof target.click === "function") {
        target.click();
        return true;
      }
    } catch (_) {}
    return false;
  }

  function setNativeValue(el, value) {
    if (!el) return false;
    try {
      if (el.isContentEditable) {
        el.focus();
        el.textContent = value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }
      const proto =
        el.tagName === "TEXTAREA"
          ? window.HTMLTextAreaElement?.prototype
          : window.HTMLInputElement?.prototype;
      const setter = proto && Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    } catch (_) {
      return false;
    }
  }

  /** 将解析出的答案幂等写入题目 DOM */
  async function applyAnswer(q, parsed) {
    if (!parsed) return false;

    if (q.type === "single" || q.type === "judge") {
      const targetLetter = parsed.letters && parsed.letters[0];
      if (!targetLetter) return false;
      const opt = (q.options || []).find((o) => o.label === targetLetter);
      if (!opt || opt.disabled) return false;
      if (!window.KWModel.isOptionSelected(opt)) {
        clickOptionNode(opt);
        await wait(120);
      }
      return window.KWModel.isOptionSelected(opt);
    }

    if (q.type === "multiple") {
      const wantSet = new Set(parsed.letters || []);
      if (!wantSet.size) return false;
      for (const opt of q.options || []) {
        if (opt.disabled) continue;
        const selected = window.KWModel.isOptionSelected(opt);
        const shouldSelect = wantSet.has(opt.label);
        if (selected !== shouldSelect) {
          clickOptionNode(opt);
          await wait(100);
        }
      }
      const nowPicked = (q.options || [])
        .filter((o) => window.KWModel.isOptionSelected(o))
        .map((o) => o.label);
      return nowPicked.length > 0 && nowPicked.every((l) => wantSet.has(l));
    }

    // 填空 / 简答
    const texts = parsed.texts || [];
    if (!texts.length || !q.inputs || !q.inputs.length) return false;
    let ok = false;
    q.inputs.forEach((inp, idx) => {
      const val = texts[idx] != null ? texts[idx] : texts[0];
      if (val && setNativeValue(inp, val)) ok = true;
    });
    return ok;
  }

  function liveMine(q) {
    if (!q) return "";
    if (q.options && q.options.length) {
      return q.options
        .filter((o) => window.KWModel.isOptionSelected(o))
        .map((o) => o.label)
        .join("");
    }
    if (q.inputs && q.inputs.length) {
      return q.inputs
        .map((inp) => String(inp.isContentEditable ? inp.textContent : inp.value || "").trim())
        .filter(Boolean)
        .join(" | ");
    }
    return "";
  }

  function verifyAll(questions) {
    const qs = questions || (window.KWModel ? window.KWModel.extractQuestions(document) : []);
    const unanswered = [];
    for (const q of qs) {
      const m = liveMine(q);
      if (!m) {
        unanswered.push({
          seq: q.seq,
          index: q.index,
          type: q.type,
          stem: (q.stem?.text || "").slice(0, 48),
        });
      }
    }
    return {
      total: qs.length,
      unansweredCount: unanswered.length,
      unanswered,
    };
  }

  async function answerSingleQuestion(q, modelConfig, options) {
    const overwrite = !!(options && options.overwrite);
    const existing = liveMine(q);
    if (existing && !overwrite) {
      window.KWModel.markQuestion(q.node, "done", "已有作答");
      return { status: "alreadyAnswered" };
    }
    if (q.readonly) {
      window.KWModel.markQuestion(q.node, "error", "已锁定只读");
      return { status: "skipped" };
    }

    window.KWModel.scrollToQuestion(q.node);
    window.KWModel.markQuestion(q.node, "active", "AI 思考中");
    await wait(180);

    let parsed = null;
    let lastErr = null;
    try {
      const raw = await callAI(buildPrompt(q, false), modelConfig, 2048);
      parsed = parseAIResponse(raw, q);
    } catch (e) {
      lastErr = e;
    }

    // 若客观题首轮解析失败，兜底仅要字母重问一次
    if (!parsed && (q.type === "single" || q.type === "multiple" || q.type === "judge")) {
      try {
        const raw2 = await callAI(buildPrompt(q, true), modelConfig, 512);
        parsed = parseAIResponse(raw2, q);
      } catch (e) {
        lastErr = e;
      }
    }

    if (!parsed) {
      window.KWModel.markQuestion(q.node, "error", "解析失败");
      log(`第 ${q.index} 题解析失败：${lastErr ? lastErr.message : "返回格式无法识别"}`, "error");
      return { status: "failed" };
    }

    const ok = await applyAnswer(q, parsed);
    if (ok) {
      const label = parsed.letters ? "已填 " + parsed.letters.join("") : "已填写";
      window.KWModel.markQuestion(q.node, "done", label);
      return { status: "answered" };
    }

    window.KWModel.markQuestion(q.node, "error", "写入未生效");
    log(`第 ${q.index} 题写入未生效`, "error");
    return { status: "failed" };
  }

  async function run(options) {
    if (state.running) {
      throw new Error("已有一轮答题在进行中，请等待完成或先点击停止");
    }
    const opts = options || {};
    const modelConfig = opts.modelConfig || null;
    state.running = true;
    state.paused = false;
    state.logs = [];
    state.stats = { total: 0, answered: 0, failed: 0, skipped: 0, alreadyAnswered: 0, submitted: 0 };

    try {
      const qs = window.KWModel ? window.KWModel.extractQuestions(document) : [];
      state.stats.total = qs.length;
      if (!qs.length) {
        return {
          stats: { ...state.stats },
          verify: { total: 0, unansweredCount: 0, unanswered: [] },
          logs: state.logs.slice(-20),
          hint: "未检测到题目，请先点击左侧「作业」进入作业答题页面。",
        };
      }

      if (window.KWModel.isWorkReadonly(document)) {
        return {
          stats: { ...state.stats },
          verify: verifyAll(qs),
          logs: state.logs.slice(-20),
          hint: "当前作业已提交（只读状态），无法再修改选项。",
        };
      }

      log(`共识别 ${qs.length} 道题，开始逐题作答…`);

      // 第一轮遍历
      for (const q of qs) {
        if (state.paused) {
          log("用户已暂停答题", "warning");
          break;
        }
        const r = await answerSingleQuestion(q, modelConfig, opts);
        if (r.status === "answered") state.stats.answered++;
        else if (r.status === "alreadyAnswered") state.stats.alreadyAnswered++;
        else if (r.status === "skipped") state.stats.skipped++;
        else state.stats.failed++;
        await wait(220);
      }

      // 第二轮防漏题自动补答（只重跑仍未作答且非只读的题目）
      if (!state.paused) {
        const freshQs = window.KWModel.extractQuestions(document);
        const missing = freshQs.filter((q) => !q.readonly && !liveMine(q));
        if (missing.length) {
          log(`第一轮结束检测到 ${missing.length} 道未答题目，自动启动第二轮防漏补答…`, "warning");
          for (const q of missing) {
            if (state.paused) break;
            const r = await answerSingleQuestion(q, modelConfig, { ...opts, overwrite: true });
            if (r.status === "answered") {
              state.stats.answered++;
              if (state.stats.failed > 0) state.stats.failed--;
            }
            await wait(240);
          }
        }
      }

      const verify = verifyAll(window.KWModel.extractQuestions(document));
      log(`作答结束：已写入 ${verify.total - verify.unansweredCount}/${verify.total} 题`);

      const shouldAutoSubmit = opts.autoSubmit !== false;
      let submitted = false;
      let hint = "";
      if (shouldAutoSubmit && !state.paused && verify.total > 0 && verify.unansweredCount === 0) {
        log("全部题目已作答，正在自动提交作业…");
        submitted = await submitPaper();
        if (submitted) {
          state.stats.submitted = 1;
          log("作业已自动提交");
        } else {
          log("自动提交未找到可用提交按钮，请在页面手动提交", "warning");
          hint = "未找到可用提交按钮，请在页面手动提交。";
        }
      } else if (shouldAutoSubmit && verify.unansweredCount > 0) {
        hint = `仍有 ${verify.unansweredCount} 题未作答，已跳过自动提交，请检查后再提交。`;
      }

      return {
        stats: { ...state.stats },
        verify,
        submitted,
        logs: state.logs.slice(-20),
        hint,
      };
    } finally {
      state.running = false;
    }
  }

  function pause() {
    state.paused = true;
  }

  /** 手动提交：仅在用户点击侧边栏「确认提交」并二次确认后调用 */
  async function submitPaper() {
    const btn = window.KWModel ? window.KWModel.findSubmitButton(document) : null;
    if (!btn) return false;
    try {
      btn.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (_) {}
    await wait(200);
    btn.click();
    await wait(500);
    // 若弹出 Ant Design 确认弹窗（.ant-modal-confirm-btns .ant-btn-primary），点击确认
    const confirmBtn = document.querySelector(
      ".ant-modal-confirm-btns button.ant-btn-primary, .ant-modal-footer button.ant-btn-primary"
    );
    if (confirmBtn && !confirmBtn.disabled) {
      confirmBtn.click();
    }
    return true;
  }

  function status() {
    return {
      running: state.running,
      paused: state.paused,
      stats: { ...state.stats },
      logs: state.logs.slice(-20),
    };
  }

  window.KWAnswer = {
    run,
    pause,
    verifyAll,
    submitPaper,
    status,
    liveMine,
    _parseAIResponse: parseAIResponse,
    _applyAnswer: applyAnswer,
  };
})();
