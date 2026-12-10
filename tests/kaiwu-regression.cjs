const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");

function createFakeElement(tag, attrs = {}, children = []) {
  const classes = new Set((attrs.className || "").split(/\s+/).filter(Boolean));
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    id: attrs.id || "",
    type: attrs.type || "",
    disabled: !!attrs.disabled,
    checked: !!attrs.checked,
    value: attrs.value || "",
    isContentEditable: !!attrs.contenteditable,
    textContent: attrs.textContent || "",
    attributes: { ...(attrs.attributes || {}) },
    children: [],
    parentElement: null,
    ownerDocument: null,
    isConnected: true,
    _clicked: 0,
    _events: [],
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        if (force === undefined) classes.has(c) ? classes.delete(c) : classes.add(c);
        else if (force) classes.add(c);
        else classes.delete(c);
      },
    },
    get className() {
      return [...classes].join(" ");
    },
    set className(v) {
      classes.clear();
      String(v || "").split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
    },
    getAttribute(k) {
      if (k === "class") return this.className;
      if (k === "id") return this.id || null;
      return k in this.attributes ? this.attributes[k] : null;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    removeAttribute(k) {
      delete this.attributes[k];
    },
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    },
    cloneNode(deep) {
      const copy = createFakeElement(tag, {
        id: this.id,
        type: this.type,
        disabled: this.disabled,
        checked: this.checked,
        value: this.value,
        className: this.className,
        textContent: this.children.length ? "" : this.textContent,
        attributes: { ...this.attributes },
      });
      if (deep) {
        for (const ch of this.children) copy.appendChild(ch.cloneNode(true));
      }
      return copy;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatchEvent(ev) {
      this._events.push(ev.type);
      const set = listeners.get(ev.type);
      if (set) set.forEach((fn) => fn(ev));
      return true;
    },
    click() {
      this._clicked++;
      if (this.type === "radio") {
        // Uncheck sibling radios in same .ant-radio-group
        let p = this.parentElement;
        while (p && !p.classList.contains("ant-radio-group")) p = p.parentElement;
        if (p) {
          walk(p, (n) => {
            if (n.type === "radio") n.checked = false;
            if (n.classList.contains("ant-radio-wrapper")) n.classList.remove("ant-radio-wrapper-checked");
          });
        }
        this.checked = true;
        if (this.parentElement && this.parentElement.classList.contains("ant-radio-wrapper")) {
          this.parentElement.classList.add("ant-radio-wrapper-checked");
        }
      } else if (this.type === "checkbox") {
        this.checked = !this.checked;
        if (this.parentElement && this.parentElement.classList.contains("ant-checkbox-wrapper")) {
          this.parentElement.classList.toggle("ant-checkbox-wrapper-checked", this.checked);
        }
      }
      if (typeof attrs.onClick === "function") attrs.onClick(this);
    },
    scrollIntoView() {},
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesSimple(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const found = [];
      walk(this, (node) => {
        if (node === this) return;
        for (const p of parts) {
          if (matchesCompound(node, p)) {
            if (!found.includes(node)) found.push(node);
            break;
          }
        }
      });
      return found;
    },
  };

  Object.defineProperty(el, "textContent", {
    get() {
      if (this.children.length) return this.children.map((c) => c.textContent).join(" ");
      return el._text;
    },
    set(v) {
      el._text = String(v || "");
    },
  });
  el._text = attrs.textContent || "";

  for (const ch of children) el.appendChild(ch);
  return el;
}

function walk(root, fn) {
  fn(root);
  for (const ch of root.children || []) walk(ch, fn);
}

function matchesSimple(node, sel) {
  if (!node || !sel) return false;
  let s = sel.trim();
  // Handle attribute selectors like [type="radio"], [class*='next___'], [contenteditable='true']
  const attrMatches = [...s.matchAll(/\[([^\]=*^$|]+)(?:(\*?=)['"]?([^'"\]]+)['"]?)?\]/g)];
  s = s.replace(/\[[^\]]+\]/g, "");
  for (const m of attrMatches) {
    const [, attr, op, val] = m;
    const actual = attr === "type" ? node.type : attr === "contenteditable" ? (node.isContentEditable ? "true" : null) : node.getAttribute(attr);
    if (!op) {
      if (actual == null) return false;
    } else if (op === "*=") {
      if (!String(actual || "").includes(val)) return false;
    } else if (op === "=") {
      if (String(actual || "") !== val) return false;
    }
  }
  const notMatch = s.match(/:not\(\[type\]\)/);
  if (notMatch) {
    if (node.type) return false;
    s = s.replace(/:not\(\[type\]\)/g, "");
  }
  const idMatch = s.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch) {
    if (node.id !== idMatch[1]) return false;
    s = s.replace(/#[A-Za-z0-9_-]+/, "");
  }
  const clsMatches = [...s.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
  for (const c of clsMatches) {
    if (!node.classList.contains(c)) return false;
  }
  const tag = s.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  if (tag && node.tagName.toLowerCase() !== tag.toLowerCase()) return false;
  return true;
}

function matchesCompound(node, sel) {
  const tokens = sel.split(/\s+/).filter(Boolean);
  if (!tokens.length) return false;
  if (!matchesSimple(node, tokens[tokens.length - 1])) return false;
  let cur = node.parentElement;
  for (let i = tokens.length - 2; i >= 0; i--) {
    let matched = false;
    while (cur) {
      if (matchesSimple(cur, tokens[i])) {
        matched = true;
        cur = cur.parentElement;
        break;
      }
      cur = cur.parentElement;
    }
    if (!matched) return false;
  }
  return true;
}

function buildSandbox(href, bodyChildren, chromeOverrides = {}) {
  const head = createFakeElement("head");
  const body = createFakeElement("body", {}, bodyChildren);
  const doc = {
    title: "人工智能通识课 - 腾讯开悟教学平台",
    head,
    body,
    getElementById(id) {
      let hit = null;
      walk(head, (n) => { if (!hit && n.id === id) hit = n; });
      walk(body, (n) => { if (!hit && n.id === id) hit = n; });
      return hit;
    },
    createElement(tag) {
      return createFakeElement(tag);
    },
    querySelector(sel) {
      return body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return body.querySelectorAll(sel);
    },
  };
  walk(body, (n) => { n.ownerDocument = doc; });

  const messageListeners = [];
  const storageData = {};
  const sandbox = {
    console,
    URL,
    Event: class Event { constructor(type) { this.type = type; } },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    getComputedStyle: () => ({ display: "block", visibility: "visible", pointerEvents: "auto", cursor: "pointer" }),
    location: new URL(href),
    document: doc,
    chrome: {
      runtime: {
        lastError: null,
        sendMessage: chromeOverrides.sendMessage || ((_msg, cb) => cb && cb({ success: true, answer: '{"answer":"B"}' })),
        onMessage: {
          addListener(fn) { messageListeners.push(fn); },
        },
      },
      storage: {
        local: {
          set(obj, cb) { Object.assign(storageData, obj); cb && cb(); },
          get(k, cb) { cb && cb({ [k]: storageData[k] }); },
          remove(k, cb) { delete storageData[k]; cb && cb(); },
        },
      },
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  for (const file of [
    "modules/kaiwu-page-model.js",
    "modules/kaiwu-video.js",
    "modules/kaiwu-answer.js",
    "modules/kaiwu-entry.js",
  ]) {
    const code = fs.readFileSync(path.join(ROOT, file), "utf8");
    vm.runInContext(code, sandbox, { filename: file });
  }

  return { sandbox, doc, messageListeners, storageData };
}

function makeChoiceCard(index, typeLabel, stemText, opts, isCheckbox = false) {
  const serial = createFakeElement("span", { className: "kw5s-subject-content-title-serial", textContent: `${index}.` });
  const tag = createFakeElement("span", { className: "ant-tag", textContent: typeLabel });
  const typeWrap = createFakeElement("span", { className: "ant-tagv5 kw5s-subject-content-title-type" }, [tag]);
  const stemNode = createFakeElement("span", { textContent: stemText });
  const titleBox = createFakeElement("div", { className: "kw5s-subject-content-title-box" }, [typeWrap, stemNode]);
  const titleRow = createFakeElement("div", { className: "kw5s-subject-content-title" }, [serial, titleBox]);

  const groupCls = isCheckbox
    ? "ant-checkbox-group kw5s-subject-content-question kw5s-subject-content-question-not_submitted"
    : "ant-radio-group ant-radio-group-outline kw5s-subject-content-question kw5s-subject-content-question-not_submitted";

  const labels = opts.map(([letter, text, checked]) => {
    const inp = createFakeElement("input", {
      type: isCheckbox ? "checkbox" : "radio",
      className: isCheckbox ? "ant-checkbox-input" : "ant-radio-input",
      checked: !!checked,
    });
    const content = createFakeElement("span", { className: "kw5s-subject-content-question-label-content", textContent: text });
    const qLabel = createFakeElement("span", { className: "kw5s-subject-content-question-label" }, [
      createFakeElement("span", { textContent: `${letter}. ` }),
      content,
    ]);
    return createFakeElement(
      "label",
      {
        className:
          (isCheckbox ? "ant-checkbox-wrapper" : "ant-radio-wrapper") +
          (checked ? (isCheckbox ? " ant-checkbox-wrapper-checked" : " ant-radio-wrapper-checked") : ""),
      },
      [inp, qLabel]
    );
  });

  const group = createFakeElement("div", { className: groupCls }, labels);
  return createFakeElement("div", { className: "kw5s-subject-content-card" }, [titleRow, group]);
}

async function runTests() {
  // 1. Quiz extraction, DeepSeek JSON parsing, 2nd-pass retry, idempotency, no auto-submit
  let aiCallCount = 0;
  const q1 = makeChoiceCard(1, "单选题", "人工智能的英文缩写是？", [
    ["A", "VR", false],
    ["B", "AI", false],
    ["C", "AR", false],
  ]);
  const q2 = makeChoiceCard(
    2,
    "多选题",
    "以下哪些属于深度学习框架？",
    [
      ["A", "PyTorch", true], // pre-checked wrong/partial state
      ["B", "Notepad", true], // wrong pre-checked box that overwrite should uncheck
      ["C", "TensorFlow", false],
    ],
    true
  );
  const q3 = makeChoiceCard(3, "判断题", "大语言模型基于 Transformer 架构。", [
    ["A", "正确", false],
    ["B", "错误", false],
  ]);
  const submitBtn = createFakeElement("button", { className: "ant-btn ant-btn-primary ant-btn-lg", textContent: "提交作业" });
  const submitFooter = createFakeElement("div", { className: "submitFooter___znD7s" }, [submitBtn]);
  const contentWrap = createFakeElement("div", { className: "kw5s-subject-content" }, [q1, q2, q3, submitFooter]);

  const { sandbox, messageListeners } = buildSandbox(
    "https://tencentarena.com/p/edu/course-content/6044/6309/178230?fileId=814201&projectId=31988",
    [contentWrap],
    {
      sendMessage(msg, cb) {
        if (msg.action === "getActiveModelConfig") {
          return cb({ config: { model: "deepseek-flash", baseUrl: "https://api.deepseek.com" } });
        }
        if (msg.action === "callAI") {
          aiCallCount++;
          // Simulate transient failure on Q3 1st pass (both attempts), then succeed on 2nd pass
          if (msg.prompt.includes("Transformer")) {
            if (aiCallCount <= 4) return cb({ success: false, error: "transient timeout" });
            return cb({ success: true, answer: '```json\n{"answer":"正确"}\n```' });
          }
          if (msg.prompt.includes("深度学习框架")) {
            return cb({ success: true, answer: '{"answer":"AC","reason":"PyTorch 和 TensorFlow"}' });
          }
          return cb({ success: true, answer: '{"answer":"B","reason":"Artificial Intelligence"}' });
        }
        cb({ success: true });
      },
    }
  );

  // Verify site & params & pageType
  assert.strictEqual(sandbox.KWModel.detectSite(), "tencentarena");
  const params = sandbox.KWModel.parseParams();
  assert.strictEqual(params.courseId, "6044");
  assert.strictEqual(params.clazzId, "6309");
  assert.strictEqual(params.lessonId, "178230");
  assert.strictEqual(params.fileId, "814201");
  assert.strictEqual(sandbox.KWModel.detectPageType(), "work");

  // Verify extraction
  const qs = sandbox.KWModel.extractQuestions();
  assert.strictEqual(qs.length, 3);
  assert.strictEqual(qs[0].type, "single");
  assert.strictEqual(qs[1].type, "multiple");
  assert.strictEqual(qs[2].type, "judge");
  assert.strictEqual(qs[0].stem.text, "人工智能的英文缩写是？");

  // Run KWAnswer with overwrite: true to verify multi-select uncheck + 2nd-pass retry + auto-submit
  const result = await sandbox.KWAnswer.run({ overwrite: true });
  assert.strictEqual(result.verify.total, 3);
  assert.strictEqual(result.verify.unansweredCount, 0, "2nd pass should fill Q3 after transient 1st-pass failure");

  const afterQs = sandbox.KWModel.extractQuestions();
  assert.strictEqual(afterQs[0].answers.mine, "B");
  assert.strictEqual(afterQs[1].answers.mine, "AC", "Should uncheck B and check A, C");
  assert.strictEqual(afterQs[2].answers.mine, "A", "Judge '正确' should map to A");
  assert.strictEqual(result.submitted, true, "TencentArena homework should auto-submit by default");
  assert.strictEqual(result.stats.submitted, 1);
  assert.strictEqual(submitBtn._clicked, 1, "Should click submit button automatically without confirmation");

  // Also verify explicit autoSubmit: false still opts out
  const noSubRes = await sandbox.KWAnswer.run({ overwrite: false, autoSubmit: false });
  assert.strictEqual(noSubRes.submitted, false);
  assert.strictEqual(submitBtn._clicked, 1, "autoSubmit:false should not click submit again");

  // Verify entry cxStatus protocol
  let statusResp = null;
  messageListeners[0]({ action: "cxStatus" }, {}, (r) => { statusResp = r; });
  assert.strictEqual(statusResp.success, true);
  assert.strictEqual(statusResp.data.site, "tencentarena");
  assert.strictEqual(statusResp.data.platformLabel, "腾讯开悟");
  assert.strictEqual(statusResp.data.pageType, "work");

  // 2. Video controller: auto-switch from 课件 to MOOC, rate/muted, stall recovery, ended -> next lesson
  let moocClicked = 0;
  let nextClicked = 0;
  let playCalls = 0;
  let pauseCalls = 0;
  const videoEl = createFakeElement("video", { className: "vjs-tech" });
  videoEl.currentTime = 10;
  videoEl.duration = 120;
  videoEl.playbackRate = 1;
  videoEl.muted = false;
  videoEl.paused = true;
  videoEl.ended = false;
  videoEl.play = () => {
    playCalls++;
    videoEl.paused = false;
    return Promise.resolve();
  };
  videoEl.pause = () => {
    pauseCalls++;
    videoEl.paused = true;
  };

  const tcPlayer = createFakeElement("div", { className: "tcplayer video-js" }, [videoEl]);
  const moocMenu = createFakeElement("li", {
    className: "ant-menu-item ant-menu-item-only-child",
    textContent: "MOOC",
    onClick(el) {
      moocClicked++;
      el.classList.add("ant-menu-item-selected");
    },
  });
  const menuUl = createFakeElement("ul", { className: "ant-menu kw5s-course-menu-wrapper" }, [moocMenu]);
  const nextBtn = createFakeElement("div", {
    className: "next___gZscS",
    onClick() { nextClicked++; },
  });
  const topNav = createFakeElement("div", { className: "ant-dropdown-trigger" }, [nextBtn]);

  const vEnv = buildSandbox(
    "https://tencentarena.com/p/edu/course-content/6044/6309/178230?fileId=814203&projectId=31988",
    [topNav, menuUl, tcPlayer]
  );

  assert.strictEqual(vEnv.sandbox.KWModel.detectPageType(), "video");
  vEnv.sandbox.KWVideo.start({ rate: 2, autoNext: true, autoAnswer: false });
  assert.strictEqual(videoEl.muted, true);
  assert.strictEqual(videoEl.playbackRate, 2);
  assert.ok(playCalls >= 1, "Video play() should be called");

  // Trigger stall recovery (4 consecutive ticks with unchanged currentTime while playing)
  for (let i = 0; i < 5; i++) {
    vEnv.sandbox.KWVideo._checkStall(videoEl);
  }
  assert.ok(pauseCalls >= 1, "Stall recovery should pause and nudge currentTime");
  assert.ok(videoEl.currentTime > 10, "Stall recovery should nudge currentTime forward");

  // Trigger video ended -> advance to next lesson
  videoEl.ended = true;
  const advPromise = vEnv.sandbox.KWVideo._onVideoEnded();
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(nextClicked, 1, "Video ended should click top bar next lesson button");
  vEnv.sandbox.KWVideo.stop();
  await advPromise;

  console.log("PASS: kaiwu-regression.cjs (all assertions passed)");
}

runTests().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
