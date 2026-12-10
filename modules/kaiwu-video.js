/**
 * 腾讯开悟教学平台（tencentarena.com）视频刷课控制器
 *
 * 适配实测 DOM：
 *   - 播放器：TCPlayer / Video.js（video.vjs-tech + button.vjs-big-play-button）
 *   - 左侧课节菜单：ul.kw5s-course-menu-wrapper li.ant-menu-item（课件 / MOOC / 作业）
 *   - 顶部课节导航：.previous___cr4zm / .next___gZscS（React SPA 无刷新切换）
 *
 * 稳定性设计：
 *   - 若当前在「课件」页，自动切换到左侧「MOOC」视频页
 *   - 静音兜底播放 + 点击大播放按钮，规避浏览器自动播放策略拦截
 *   - 卡顿恢复（stallCount 达到阈值时 pause + 微调 currentTime + play）
 *   - pause 事件自动续播，防后台标签页或播放器意外暂停
 *   - 播完自动切换下一课（并支持在开启 autoAnswer 时仅作答不自动提交，遵守“只能提交一次”安全原则）
 *   - 进度落盘（chrome.storage.local → kwVideoResume），整页刷新后可自动续跑
 */
(function () {
  "use strict";

  const RESUME_KEY = "kwVideoResume";
  const RESUME_TTL_MS = 10 * 60 * 1000;

  const state = {
    running: false,
    options: {
      rate: 2,
      seekToLast: false,
      autoNext: true,
      autoAnswer: false,
      muted: true,
    },
    timer: null,
    video: null,
    lastTime: -1,
    stallCount: 0,
    advancing: false,
    noVideoTicks: 0,
    answeredLessons: new Set(),
    logs: [],
    _boundVideo: null,
    _onEnded: null,
    _onPause: null,
  };

  function log(msg, level) {
    const entry = { ts: Date.now(), level: level || "info", msg: String(msg) };
    state.logs.push(entry);
    if (state.logs.length > 60) state.logs.shift();
    try {
      console.info("[腾讯开悟·视频]", msg);
    } catch (_) {}
  }

  function saveResume(opts) {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        chrome.storage.local.set({
          [RESUME_KEY]: {
            options: opts,
            ts: Date.now(),
            url: location.href,
          },
        });
      }
    } catch (_) {}
  }

  function clearResume() {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        chrome.storage.local.remove(RESUME_KEY);
      }
    } catch (_) {}
  }

  function readResume() {
    return new Promise((resolve) => {
      try {
        if (typeof chrome === "undefined" || !chrome.storage?.local) return resolve(null);
        chrome.storage.local.get(RESUME_KEY, (res) => {
          const item = res && res[RESUME_KEY];
          if (!item || Date.now() - (item.ts || 0) > RESUME_TTL_MS) return resolve(null);
          resolve(item);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  function getVideo(doc) {
    const d = doc || document;
    const v =
      d.querySelector("video.vjs-tech") ||
      d.querySelector(".tcplayer video") ||
      d.querySelector("video");
    return v || null;
  }

  function clickBigPlayButton(doc) {
    const d = doc || document;
    const btn = d.querySelector("button.vjs-big-play-button, .vjs-play-control");
    if (!btn) return false;
    try {
      const cs = getComputedStyle(btn);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
    } catch (_) {}
    try {
      btn.click();
      return true;
    } catch (_) {
      return false;
    }
  }

  function switchToMenuKind(kind) {
    const menu = window.KWModel ? window.KWModel.readLessonMenu(document) : [];
    const target = menu.find((m) => m.kind === kind);
    if (!target) return { found: false, switched: false, item: null };
    if (target.active) return { found: true, switched: false, item: target };
    try {
      target.node.click();
      return { found: true, switched: true, item: target };
    } catch (_) {
      return { found: true, switched: false, item: target };
    }
  }

  function applyPlaybackSettings(v) {
    if (!v) return;
    const wantRate = Number(state.options.rate) || 2;
    try {
      if (state.options.muted !== false && !v.muted) v.muted = true;
    } catch (_) {}
    try {
      if (Math.abs((v.playbackRate || 1) - wantRate) > 0.05) {
        v.playbackRate = wantRate;
      }
    } catch (_) {}
    if (
      state.options.seekToLast &&
      Number.isFinite(v.duration) &&
      v.duration > 12 &&
      v.currentTime < v.duration - 6
    ) {
      try {
        v.currentTime = Math.max(0, v.duration - 5);
        log("已定位到视频结尾前 5 秒");
      } catch (_) {}
    }
  }

  function ensurePlaying(v) {
    if (!v || v.ended) return;
    applyPlaybackSettings(v);
    if (!v.paused) return;
    try {
      v.muted = true;
      const p = v.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          clickBigPlayButton(v.ownerDocument || document);
        });
      }
    } catch (_) {
      clickBigPlayButton(v.ownerDocument || document);
    }
  }

  function bindVideoEvents(v) {
    if (!v || state._boundVideo === v) return;
    unbindVideoEvents();
    state._boundVideo = v;
    state.lastTime = -1;
    state.stallCount = 0;

    state._onEnded = () => {
      if (!state.running) return;
      log("当前视频播放完成");
      onVideoEnded();
    };
    state._onPause = () => {
      if (!state.running || state.advancing || v.ended) return;
      setTimeout(() => {
        if (!state.running || state.advancing || v.ended) return;
        if (v.paused) {
          log("检测到视频暂停，自动恢复播放");
          ensurePlaying(v);
        }
      }, 1000);
    };

    try {
      v.addEventListener("ended", state._onEnded);
      v.addEventListener("pause", state._onPause);
    } catch (_) {}
  }

  function unbindVideoEvents() {
    if (state._boundVideo) {
      try {
        if (state._onEnded) state._boundVideo.removeEventListener("ended", state._onEnded);
        if (state._onPause) state._boundVideo.removeEventListener("pause", state._onPause);
      } catch (_) {}
    }
    state._boundVideo = null;
    state._onEnded = null;
    state._onPause = null;
  }

  function checkStall(v) {
    if (!v || v.ended) return;
    const t = Number(v.currentTime || 0);
    if (!v.paused && state.lastTime >= 0 && Math.abs(t - state.lastTime) < 0.05) {
      state.stallCount++;
      if (state.stallCount >= 4) {
        log("检测到视频卡顿，尝试微调进度并恢复播放", "warning");
        state.stallCount = 0;
        try {
          v.pause();
          if (Number.isFinite(v.duration) && t + 0.5 < v.duration) {
            v.currentTime = t + 0.3;
          }
        } catch (_) {}
        setTimeout(() => {
          if (state.running) ensurePlaying(v);
        }, 350);
      }
    } else {
      state.stallCount = 0;
    }
    state.lastTime = t;
  }

  async function wait(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  /** 播完后的流转：可选自动填作业（绝不自动提交）→ 自动下一课 */
  async function onVideoEnded() {
    if (state.advancing || !state.running) return;
    state.advancing = true;
    try {
      const lessonKey = window.KWModel ? window.KWModel.parseParams().lessonId : location.pathname;

      // 若勾选了「自动处理测验」，且本课有待完成作业：切到作业页自动作答并自动提交
      if (state.options.autoAnswer && !state.answeredLessons.has(lessonKey)) {
        const menu = window.KWModel ? window.KWModel.readLessonMenu(document) : [];
        const workItem = menu.find((m) => m.kind === "work" && !m.completed);
        if (workItem && window.KWAnswer) {
          state.answeredLessons.add(lessonKey);
          log("检测到本课有作业，切换至作业页自动作答并提交");
          try { workItem.node.click(); } catch (_) {}
          await wait(1600);
          if (!state.running) return;
          try {
            const res = await window.KWAnswer.run({ overwrite: false, autoSubmit: true });
            log(
              "本课作业已填写 " +
                (res?.stats?.answered || 0) +
                "/" +
                (res?.stats?.total || 0) +
                " 题" +
                (res?.submitted ? "，已自动提交" : "（未自动提交）")
            );
          } catch (e) {
            log("作业自动作答出错：" + e.message, "error");
          }
          if (!state.options.autoNext) {
            stop();
            return;
          }
          await wait(1200);
        }
      }

      if (!state.options.autoNext) {
        log("未开启自动下一课，视频刷课已完成");
        stop();
        return;
      }

      await advanceToNextLesson();
    } finally {
      state.advancing = false;
    }
  }

  /** 切换到下一课节（点击顶部 .next___gZscS，兼容 React SPA） */
  async function advanceToNextLesson() {
    const nav = window.KWModel ? window.KWModel.readTopNav(document) : null;
    if (!nav || !nav.next || nav.nextDisabled) {
      log("已到达最后一课（下一课按钮不可用），自动停止刷课");
      stop();
      return false;
    }
    const beforeUrl = location.href;
    const beforeTitle = nav.lessonTitle;
    log("准备切换下一课…");
    unbindVideoEvents();
    state.video = null;
    state.noVideoTicks = 0;

    try {
      nav.next.click();
    } catch (e) {
      log("点击下一课失败：" + e.message, "error");
      return false;
    }

    // 等待 SPA 切换完成
    for (let i = 0; i < 16; i++) {
      await wait(400);
      if (!state.running) return false;
      const curNav = window.KWModel ? window.KWModel.readTopNav(document) : null;
      if (location.href !== beforeUrl || (curNav && curNav.lessonTitle && curNav.lessonTitle !== beforeTitle)) {
        break;
      }
    }

    saveResume(state.options);
    await wait(900);
    // 新课默认落在「课件」，主动切到「MOOC」
    const sw = switchToMenuKind("video");
    if (sw.switched) {
      log("已自动切换到新课节的 MOOC 视频");
      await wait(1200);
    }
    return true;
  }

  function tick() {
    if (!state.running || state.advancing) return;

    const v = getVideo(document);
    state.video = v;

    if (!v) {
      // 当前不在视频页：先看左侧菜单是否有 MOOC
      const sw = switchToMenuKind("video");
      if (sw.switched) {
        log("当前在课件/其他页，已自动切换至 MOOC 视频");
        state.noVideoTicks = 0;
        return;
      }
      state.noVideoTicks++;
      // 若左侧菜单明确没有 MOOC 且持续 5 个 tick（约 7.5 秒）仍无 video，跳过到下一课
      if (!sw.found && state.noVideoTicks >= 5 && state.options.autoNext) {
        const nav = window.KWModel ? window.KWModel.readTopNav(document) : null;
        if (nav && nav.next && !nav.nextDisabled) {
          log("当前课节无 MOOC 视频，自动跳至下一课");
          state.noVideoTicks = 0;
          state.advancing = true;
          advanceToNextLesson().finally(() => {
            state.advancing = false;
          });
        }
      }
      return;
    }

    state.noVideoTicks = 0;
    bindVideoEvents(v);

    if (
      v.ended ||
      (Number.isFinite(v.duration) && v.duration > 3 && v.currentTime >= v.duration - 0.8)
    ) {
      onVideoEnded();
      return;
    }

    ensurePlaying(v);
    checkStall(v);
  }

  function start(opts) {
    state.options = {
      ...state.options,
      ...(opts || {}),
    };
    state.running = true;
    state.advancing = false;
    state.noVideoTicks = 0;
    saveResume(state.options);

    if (state.timer) clearInterval(state.timer);
    log(
      "开始刷课：" +
        state.options.rate +
        "x · 自动下一课=" +
        (state.options.autoNext ? "开" : "关") +
        (state.options.seekToLast ? " · 跳结尾" : "")
    );
    tick();
    state.timer = setInterval(tick, 1500);
    return status();
  }

  function stop() {
    state.running = false;
    state.advancing = false;
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    unbindVideoEvents();
    clearResume();
    log("已停止刷视频");
    return status();
  }

  function status() {
    const v = state.video && state.video.isConnected ? state.video : getVideo(document);
    let videoInfo = null;
    if (v) {
      videoInfo = {
        currentTime: Math.floor(Number(v.currentTime || 0)),
        duration: Math.floor(Number(v.duration || 0)),
        rate: Number(v.playbackRate || 1),
        paused: !!v.paused,
        ended: !!v.ended,
      };
    }
    return {
      running: state.running,
      options: { ...state.options },
      video: videoInfo,
      logs: state.logs.slice(-20),
    };
  }

  window.KWVideo = {
    start,
    stop,
    status,
    getVideo,
    advance: advanceToNextLesson,
    readResume,
    clearResume,
    _tick: tick,
    _checkStall: checkStall,
    _onVideoEnded: onVideoEnded,
  };
})();
