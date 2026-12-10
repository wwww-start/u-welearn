/**
 * 腾讯开悟教学平台（tencentarena.com）总入口
 *
 * 复用与学习通侧边栏工作台一致的消息协议（cxStatus / cxScan / cxStartVideo /
 * cxStartAnswer / cxStop / cxVerify / cxSubmit / cxInspect / getStatus），
 * 并通过 platformLabel: "腾讯开悟" 让侧边栏动态展示当前平台。
 */
(function () {
  "use strict";

  if (window.__KW_ENTRY__) return;
  if (!window.KWModel || window.KWModel.detectSite() !== window.KWModel.SITE.TENCENTARENA) {
    return;
  }
  window.__KW_ENTRY__ = true;

  console.info("[腾讯开悟] 已加载 | 页面类型:", window.KWModel.detectPageType());

  function getModelConfig() {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ action: "getActiveModelConfig" }, (r) => {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(r?.config || null);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  function snapshot() {
    const pageType = window.KWModel.detectPageType(document);
    const params = window.KWModel.parseParams(location.href);
    const nav = window.KWModel.readTopNav(document);
    return {
      site: window.KWModel.SITE.TENCENTARENA,
      platformLabel: "腾讯开悟",
      pageType,
      moduleType: window.KWModel.currentModuleType(document),
      lessonTitle: nav.lessonTitle || "",
      params,
      video: window.KWVideo?.status?.() || null,
      answer: window.KWAnswer?.status?.() || null,
      exam: null,
      globalGuard: true, // 开悟使用标准 TCPlayer，无需 MAIN world 原型劫持守卫
    };
  }

  function inspectDom() {
    const counts = {};
    const selectors = [
      ".lessonItem___IADyy",
      "ul.kw5s-course-menu-wrapper li.ant-menu-item",
      "video.vjs-tech",
      ".tcplayer",
      ".kw5s-subject-content-card",
      "label.ant-radio-wrapper",
      "label.ant-checkbox-wrapper",
      ".submitFooter___znD7s button.ant-btn-primary",
      ".next___gZscS",
    ];
    for (const s of selectors) {
      try {
        counts[s] = document.querySelectorAll(s).length;
      } catch (_) {
        counts[s] = -1;
      }
    }
    const snap = {
      ts: new Date().toISOString(),
      site: "tencentarena",
      url: location.href,
      pageType: window.KWModel.detectPageType(document),
      title: document.title,
      params: window.KWModel.parseParams(location.href),
      counts,
    };
    try {
      chrome.storage.local.set({ cxInspect: snap });
    } catch (_) {}
    return snap;
  }

  chrome.runtime.onMessage.addListener((req, _sender, sendResponse) => {
    if (!req || !req.action) return;

    if (req.action === "cxStatus") {
      sendResponse({ success: true, data: snapshot() });
      return true;
    }

    if (req.action === "cxScan") {
      const pageType = window.KWModel.detectPageType(document);
      const qs = window.KWModel.extractQuestions(document);
      sendResponse({
        success: true,
        data: {
          pageType,
          count: qs.length,
          byType: qs.reduce((acc, q) => ((acc[q.type] = (acc[q.type] || 0) + 1), acc), {}),
          questions: qs.map((q) => ({
            seq: q.seq,
            index: q.index,
            qid: q.qid,
            type: q.type,
            stemText: (q.stem?.text || "").slice(0, 60),
            hasImage: (q.stem?.images || []).length > 0,
            optionCount: (q.options || []).length,
            answered: !!(q.answers && q.answers.mine),
          })),
        },
      });
      return true;
    }

    if (req.action === "cxInspect") {
      try {
        sendResponse({ success: true, data: inspectDom() });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    if (req.action === "cxStartVideo") {
      const r = window.KWVideo.start(req.options || {});
      sendResponse({ success: true, data: r });
      return true;
    }

    if (req.action === "cxStartAnswer" || req.action === "cxStartExam") {
      if (window.KWAnswer && window.KWAnswer.status().running) {
        sendResponse({
          success: false,
          error: "已有一轮答题在进行中，请等待完成或先点击「停止」。",
        });
        return true;
      }
      (async () => {
        const modelConfig = await getModelConfig();
        try {
          const r = await window.KWAnswer.run({
            modelConfig,
            autoSubmit: true,
            ...(req.options || {}),
          });
          sendResponse({ success: true, data: r });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    if (req.action === "cxStop") {
      window.KWVideo?.stop?.();
      window.KWAnswer?.pause?.();
      sendResponse({ success: true });
      return true;
    }

    if (req.action === "cxVerify") {
      const res = window.KWAnswer.verifyAll();
      sendResponse({ success: true, data: res });
      return true;
    }

    if (req.action === "cxSubmit") {
      (async () => {
        try {
          const submitted = await window.KWAnswer.submitPaper();
          sendResponse({ success: true, data: { submitted } });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    if (req.action === "getStatus") {
      const v = window.KWAnswer.verifyAll();
      sendResponse({
        site: "tencentarena",
        pageType: window.KWModel.detectPageType(document),
        questionCount: v.total,
        answeredCount: Math.max(0, v.total - v.unansweredCount),
        isRunning: !!window.KWVideo?.status?.().running || !!window.KWAnswer?.status?.().running,
      });
      return true;
    }
  });

  // 刷课续跑：如果之前正在刷课且发生了整页刷新，自动接续
  (async () => {
    try {
      const st = window.KWVideo && window.KWVideo.readResume ? await window.KWVideo.readResume() : null;
      if (!st) return;
      const pt = window.KWModel.detectPageType(document);
      if (pt === window.KWModel.PAGE.VIDEO || pt === window.KWModel.PAGE.COURSEWARE) {
        await new Promise((r) => setTimeout(r, 1500));
        window.KWVideo.start(st.options || {});
        console.info("[腾讯开悟] 检测到未完成的刷课任务，已自动续跑");
      }
    } catch (_) {}
  })();

  window.__KW_SNAPSHOT__ = snapshot;
})();
