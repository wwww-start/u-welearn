/**
 * 腾讯开悟教学平台（tencentarena.com）页面模型
 *
 * 职责：
 *   1. 识别站点、URL 参数与页面类型（catalog / video / work / courseware / other）
 *   2. 采集课程目录、左侧课节菜单（课件 / MOOC / 作业）、顶部上一课/下一课导航
 *   3. 提取作业页题目（.kw5s-subject-content-card），支持单选、多选、判断、填空、简答
 *   4. 提供题目滚动定位（scrollToQuestion）与冰蓝/绿/红液态玻璃高亮框（markQuestion）
 */
(function () {
  "use strict";

  const SITE = {
    TENCENTARENA: "tencentarena",
    UNKNOWN: "unknown",
  };

  const PAGE = {
    CATALOG: "catalog",
    VIDEO: "video",
    WORK: "work",
    COURSEWARE: "courseware",
    OTHER: "other",
  };

  function detectSite(href) {
    try {
      const u = new URL(href || location.href);
      const h = u.hostname.toLowerCase();
      if (h === "tencentarena.com" || h.endsWith(".tencentarena.com")) {
        return SITE.TENCENTARENA;
      }
    } catch (_) {}
    return SITE.UNKNOWN;
  }

  function parseParams(href) {
    const out = { courseId: "", clazzId: "", lessonId: "", fileId: "", projectId: "" };
    try {
      const u = new URL(href || location.href);
      const m = u.pathname.match(/\/p\/edu\/course-content\/(\d+)(?:\/(\d+))?(?:\/(\d+))?/);
      if (m) {
        out.courseId = m[1] || "";
        out.clazzId = m[2] || "";
        out.lessonId = m[3] || "";
      }
      out.fileId = u.searchParams.get("fileId") || "";
      out.projectId = u.searchParams.get("projectId") || "";
    } catch (_) {}
    return out;
  }

  function cleanText(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  /** 读取左侧课节菜单项（课件 / MOOC / 作业） */
  function readLessonMenu(doc) {
    const d = doc || document;
    const items = [];
    const nodes = d.querySelectorAll(
      "ul.kw5s-course-menu-wrapper li.ant-menu-item, .kw5s-course-menu-wrapper .ant-menu-item"
    );
    nodes.forEach((el, idx) => {
      const text = cleanText(el.textContent);
      if (!text) return;
      const lower = text.toLowerCase();
      let kind = "other";
      if (lower.includes("mooc") || text.includes("视频")) kind = "video";
      else if (text.includes("作业") || text.includes("测验") || text.includes("练习") || text.includes("习题")) kind = "work";
      else if (text.includes("课件") || text.includes("实验指导") || text.includes("文档")) kind = "doc";
      const active = el.classList.contains("ant-menu-item-selected") ||
        el.getAttribute("aria-selected") === "true";
      const pending = text.includes("待完成") || text.includes("未完成");
      const completed = text.includes("已完成") || text.includes("已提交");
      items.push({ index: idx, text, kind, active, pending, completed, node: el });
    });
    return items;
  }

  /** 查找顶部上一课 / 下一课按钮 */
  function readTopNav(doc) {
    const d = doc || document;
    const prev = d.querySelector(".previous___cr4zm, [class*='previous___']");
    const next = d.querySelector(".next___gZscS, [class*='next___']");
    const titleEl = d.querySelector(".lessonSelect___Z9hgf, [class*='lessonSelect___']");
    const isDisabled = (el) => {
      if (!el) return true;
      if (el.disabled) return true;
      const cls = String(el.className || "").toLowerCase();
      if (cls.includes("disabled") || el.getAttribute("aria-disabled") === "true") return true;
      try {
        const cs = getComputedStyle(el);
        if (cs.pointerEvents === "none" || cs.cursor === "not-allowed") return true;
      } catch (_) {}
      return false;
    };
    return {
      prev,
      next,
      prevDisabled: isDisabled(prev),
      nextDisabled: isDisabled(next),
      lessonTitle: cleanText(titleEl ? titleEl.textContent : ""),
    };
  }

  /** 读取课程目录页课节列表 */
  function readCatalogLessons(doc) {
    const d = doc || document;
    const out = [];
    const cards = d.querySelectorAll(".lessonItem___IADyy, [class*='lessonItem___']");
    cards.forEach((el, idx) => {
      const titleEl = el.querySelector(".lessonTitle___L0KN4, [class*='lessonTitle___']");
      const fileEl = el.querySelector(".fileTypes___EYph4, [class*='fileTypes___']");
      const taskEl = el.querySelector(".task___hOB8q, [class*='task___']");
      const title = cleanText(titleEl?.getAttribute("aria-label") || titleEl?.textContent || el.textContent);
      const fileTypes = cleanText(fileEl?.textContent || "");
      out.push({
        index: idx,
        title,
        hasVideo: /mooc|视频/i.test(fileTypes),
        hasWork: !!taskEl || /作业/.test(el.textContent || ""),
        node: el,
      });
    });
    return out;
  }

  /** 判断当前页面类型（支持 React SPA 动态切换） */
  function detectPageType(doc, href) {
    const d = doc || document;
    const p = parseParams(href || location.href);

    if (d.querySelector(".kw5s-subject-content-card, .kw5s-subject-content")) {
      return PAGE.WORK;
    }
    if (d.querySelector("video.vjs-tech, .tcplayer video, video")) {
      return PAGE.VIDEO;
    }
    const menu = readLessonMenu(d);
    const activeItem = menu.find((m) => m.active);
    if (activeItem) {
      if (activeItem.kind === "work") return PAGE.WORK;
      if (activeItem.kind === "video") return PAGE.VIDEO;
      if (activeItem.kind === "doc") return PAGE.COURSEWARE;
    }
    if (p.lessonId) {
      if (d.querySelector("iframe#office-iframe, iframe.web-office-iframe")) {
        return PAGE.COURSEWARE;
      }
      return PAGE.COURSEWARE;
    }
    if (d.querySelector(".lessonItem___IADyy, [class*='lessonItem___']")) {
      return PAGE.CATALOG;
    }
    return PAGE.OTHER;
  }

  /** 当前课节模块类型（兼容 popup.js 的 TYPE_LABEL） */
  function currentModuleType(doc) {
    const pt = detectPageType(doc);
    if (pt === PAGE.VIDEO) return "video";
    if (pt === PAGE.WORK) return "work";
    if (pt === PAGE.COURSEWARE) return "doc";
    return null;
  }

  function normalizeQuestionType(rawText, hasRadio, hasCheckbox, hasTextInput, optionCount) {
    const t = cleanText(rawText);
    if (t.includes("多选")) return "multiple";
    if (t.includes("判断")) return "judge";
    if (t.includes("单选")) return "single";
    if (t.includes("填空")) return "fill";
    if (t.includes("简答") || t.includes("论述") || t.includes("问答") || t.includes("编程")) return "short";
    if (hasCheckbox) return "multiple";
    if (hasRadio) return optionCount === 2 ? "judge" : "single";
    if (hasTextInput) return "fill";
    return "single";
  }

  function isOptionSelected(opt) {
    if (!opt) return false;
    try {
      if (opt.input && opt.input.checked) return true;
      const node = opt.node;
      if (!node) return false;
      if (
        node.classList.contains("ant-radio-wrapper-checked") ||
        node.classList.contains("ant-checkbox-wrapper-checked")
      ) {
        return true;
      }
      if (node.querySelector(".ant-radio-checked, .ant-checkbox-checked")) {
        return true;
      }
      const inp = node.querySelector("input[type='radio'], input[type='checkbox']");
      if (inp && inp.checked) return true;
    } catch (_) {}
    return false;
  }

  function extractStemText(card) {
    const box = card.querySelector(".kw5s-subject-content-title-box, .kw5s-subject-content-title");
    if (!box) return cleanText(card.textContent).slice(0, 200);
    const clone = box.cloneNode(true);
    clone.querySelectorAll(
      ".kw5s-subject-content-title-type, .kw5s-subject-content-title-serial, .ant-tagv5, .ant-tag"
    ).forEach((el) => el.remove());
    return cleanText(clone.textContent);
  }

  function extractOptions(card) {
    const options = [];
    const labels = card.querySelectorAll(
      "label.ant-radio-wrapper, label.ant-checkbox-wrapper"
    );
    labels.forEach((labelEl, idx) => {
      const input = labelEl.querySelector("input[type='radio'], input[type='checkbox']");
      const labelBox = labelEl.querySelector(".kw5s-subject-content-question-label");
      const contentEl = labelEl.querySelector(".kw5s-subject-content-question-label-content");
      const rawFull = cleanText(labelBox ? labelBox.textContent : labelEl.textContent);
      let letter = "";
      let text = "";

      const m = rawFull.match(/^([A-Ha-h])\s*[.、:：)\]]\s*([\s\S]*)$/);
      if (m) {
        letter = m[1].toUpperCase();
        text = cleanText(contentEl ? contentEl.textContent : m[2]);
      } else {
        letter = String.fromCharCode(65 + idx);
        text = cleanText(contentEl ? contentEl.textContent : rawFull);
      }

      const imgs = [...labelEl.querySelectorAll("img")].map((im) => im.src).filter(Boolean);
      const disabled = !!(
        (input && input.disabled) ||
        labelEl.classList.contains("ant-radio-wrapper-disabled") ||
        labelEl.classList.contains("ant-checkbox-wrapper-disabled")
      );
      options.push({
        index: idx,
        label: letter,
        text,
        images: imgs,
        node: labelEl,
        input: input || null,
        disabled,
        selected: isOptionSelected({ node: labelEl, input }),
      });
    });
    return options;
  }

  function readMine(card, type, options, inputs) {
    if (options.length) {
      const picked = options.filter((o) => isOptionSelected(o)).map((o) => o.label);
      return picked.join("");
    }
    if (inputs.length) {
      const vals = inputs
        .map((inp) => cleanText(inp.isContentEditable ? inp.textContent : inp.value))
        .filter(Boolean);
      return vals.join(" | ");
    }
    return "";
  }

  /** 提取当前作业页全部题目 */
  function extractQuestions(doc) {
    const d = doc || document;
    const cards = [...d.querySelectorAll(".kw5s-subject-content-card")];
    return cards.map((card, seq) => {
      const serialEl = card.querySelector(".kw5s-subject-content-title-serial");
      const serialMatch = cleanText(serialEl ? serialEl.textContent : "").match(/(\d+)/);
      const index = serialMatch ? Number(serialMatch[1]) : seq + 1;

      const typeTagEl = card.querySelector(
        ".kw5s-subject-content-title-type .ant-tag, .kw5s-subject-content-title-type"
      );
      const rawType = cleanText(typeTagEl ? typeTagEl.textContent : "");
      const options = extractOptions(card);
      const hasRadio = !!card.querySelector(".ant-radio-group, input[type='radio']");
      const hasCheckbox = !!card.querySelector(".ant-checkbox-group, input[type='checkbox']");
      const inputs = [...card.querySelectorAll(
        "textarea, input[type='text'], input:not([type]), [contenteditable='true']"
      )].filter((el) => !el.disabled);

      const type = normalizeQuestionType(rawType, hasRadio, hasCheckbox, inputs.length > 0, options.length);
      const stemText = extractStemText(card);
      const stemImages = [...card.querySelectorAll(".kw5s-subject-content-title img")]
        .map((im) => im.src)
        .filter(Boolean);
      const mine = readMine(card, type, options, inputs);
      const readonly =
        (options.length > 0 && options.every((o) => o.disabled)) ||
        (!options.length && !inputs.length);

      return {
        seq,
        index,
        qid: card.getAttribute("data-qid") || card.id || `kw-${index}`,
        type,
        rawType: rawType || type,
        node: card,
        stem: { text: stemText, images: stemImages },
        options,
        inputs,
        readonly,
        answers: { mine },
      };
    });
  }

  /** 查找提交按钮（严格只查不点，除非用户手动确认） */
  function findSubmitButton(doc) {
    const d = doc || document;
    const direct = d.querySelector(
      ".submitFooter___znD7s button.ant-btn-primary, [class*='submitFooter'] button.ant-btn-primary"
    );
    if (direct && !direct.disabled) return direct;
    const buttons = [...d.querySelectorAll("button")];
    return buttons.find((b) => {
      if (b.disabled) return false;
      const t = cleanText(b.textContent);
      return t === "提交作业" || t === "提交" || t === "确认提交" || t === "交卷";
    }) || null;
  }

  /** 判断当前作业页是否已提交/只读 */
  function isWorkReadonly(doc) {
    const d = doc || document;
    const qs = extractQuestions(d);
    if (!qs.length) return false;
    const allReadonly = qs.every((q) => q.readonly);
    const hasSubmit = !!findSubmitButton(d);
    return allReadonly && !hasSubmit;
  }

  // ---- 冰蓝液态玻璃高亮框与平滑滚动 ----

  function ensureHighlightStyle(doc) {
    const d = doc || document;
    if (!d || !d.head || d.getElementById("kw-highlight-style")) return;
    const style = d.createElement("style");
    style.id = "kw-highlight-style";
    style.textContent = [
      ".kw-q-active {",
      "  outline: 2.5px solid #38bdf8 !important;",
      "  outline-offset: 4px !important;",
      "  border-radius: 14px !important;",
      "  box-shadow: 0 0 0 6px rgba(56, 189, 248, 0.22), 0 12px 28px -10px rgba(14, 165, 233, 0.35) !important;",
      "  transition: outline-color .22s ease, box-shadow .22s ease !important;",
      "  position: relative !important;",
      "}",
      ".kw-q-done {",
      "  outline: 2px solid #10b981 !important;",
      "  outline-offset: 3px !important;",
      "  border-radius: 14px !important;",
      "  box-shadow: 0 0 0 4px rgba(16, 185, 129, 0.16) !important;",
      "  transition: outline-color .22s ease, box-shadow .22s ease !important;",
      "  position: relative !important;",
      "}",
      ".kw-q-error {",
      "  outline: 2px solid #ef4444 !important;",
      "  outline-offset: 3px !important;",
      "  border-radius: 14px !important;",
      "  box-shadow: 0 0 0 4px rgba(239, 68, 68, 0.16) !important;",
      "  transition: outline-color .22s ease, box-shadow .22s ease !important;",
      "  position: relative !important;",
      "}",
      ".kw-q-active::after, .kw-q-done::after, .kw-q-error::after {",
      "  content: attr(data-kw-badge);",
      "  position: absolute; top: 8px; right: 12px; z-index: 20;",
      "  padding: 2px 10px; border-radius: 999px; font-size: 12px; font-weight: 600;",
      "  line-height: 1.5; pointer-events: none; backdrop-filter: blur(8px);",
      "}",
      ".kw-q-active::after { background: rgba(14, 165, 233, 0.92); color: #fff; }",
      ".kw-q-done::after { background: rgba(16, 185, 129, 0.92); color: #fff; }",
      ".kw-q-error::after { background: rgba(239, 68, 68, 0.92); color: #fff; }",
    ].join("\n");
    d.head.appendChild(style);
  }

  function markQuestion(node, state, label) {
    if (!node || !node.classList) return;
    const d = node.ownerDocument || document;
    ensureHighlightStyle(d);
    node.classList.remove("kw-q-active", "kw-q-done", "kw-q-error");
    if (state === "active") node.classList.add("kw-q-active");
    else if (state === "done") node.classList.add("kw-q-done");
    else if (state === "error") node.classList.add("kw-q-error");
    if (label) node.setAttribute("data-kw-badge", String(label));
    else node.removeAttribute("data-kw-badge");
  }

  function scrollToQuestion(node, doc) {
    if (!node) return;
    try {
      const d = doc || node.ownerDocument || document;
      const scroller = node.closest(".ant-scroll-bar") || d.querySelector(".container___Lus5z .ant-scroll-bar, .ant-scroll-bar.flex-1");
      if (scroller && scroller.scrollHeight > scroller.clientHeight + 20) {
        const sRect = scroller.getBoundingClientRect();
        const nRect = node.getBoundingClientRect();
        const targetTop = scroller.scrollTop + (nRect.top - sRect.top) - Math.max(40, (sRect.height - nRect.height) / 3);
        scroller.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
        return;
      }
      if (typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    } catch (_) {}
  }

  window.KWModel = {
    SITE,
    PAGE,
    detectSite,
    parseParams,
    cleanText,
    readLessonMenu,
    readTopNav,
    readCatalogLessons,
    detectPageType,
    currentModuleType,
    isOptionSelected,
    extractQuestions,
    findSubmitButton,
    isWorkReadonly,
    markQuestion,
    scrollToQuestion,
  };
})();
