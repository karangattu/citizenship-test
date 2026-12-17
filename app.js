/* US Citizenship quiz — 2025 civics test (128 Q). No build step. */
(function () {
  "use strict";

  var MODES = {
    standard: { total: 20, need: 12, pool: "all", labelKey: "modeStdLabel" },
    senior: { total: 10, need: 6, pool: "starred", labelKey: "modeSenLabel" },
    weak: { total: 20, need: 12, pool: "weak", labelKey: "modeWeakLabel" },
    missed: { total: 0, need: 0, pool: "missed", labelKey: "modeMissedLabel" }
  };

  var STATS_KEY = "civics-stats-v1";
  var PROGRESS_KEY = "civics-progress-v1";
  var LOCAL_KEY = "civics-local-v1";
  var ONBOARD_KEY = "civics-onboarded-v1";
  var INSTALL_KEY = "civics-install-dismissed-v1";
  var deferredInstallPrompt = null;
  var pendingResume = null;
  var gradingLock = false;
  var toastTimer = null;

  window.addEventListener("beforeinstallprompt", function (event) {
    event.preventDefault();
    deferredInstallPrompt = event;
    showInstallCard();
  });

  var LANG_KEY = "civics-lang-v1";
  var SUPPORTED_LANGS = ["en", "es", "zh"];
  var lang = loadLang();

  function loadLang() {
    try {
      var fromUrl = new URLSearchParams(location.search).get("lang");
      if (SUPPORTED_LANGS.indexOf(fromUrl) !== -1) return fromUrl;
    } catch (e) { /* ignore */ }
    try {
      var saved = localStorage.getItem(LANG_KEY);
      if (SUPPORTED_LANGS.indexOf(saved) !== -1) return saved;
    } catch (e) { /* ignore */ }
    return "en"; // English is the default; a saved choice or ?lang= wins.
  }

  function t(key, vars) {
    var dict = (typeof UI_TEXT !== "undefined" && UI_TEXT[lang]) || {};
    var fallback = (typeof UI_TEXT !== "undefined" && UI_TEXT.en) || {};
    var out = dict[key] || fallback[key] || key;
    if (vars) {
      Object.keys(vars).forEach(function (k) {
        out = out.split("{" + k + "}").join(String(vars[k]));
      });
    }
    return out;
  }

  function categoryText(en) {
    var m = (typeof CATEGORY_TEXT !== "undefined" && CATEGORY_TEXT[lang]) || {};
    return m[en] || en;
  }

  function subcategoryText(en) {
    var m = (typeof SUBCATEGORY_TEXT !== "undefined" && SUBCATEGORY_TEXT[lang]) || {};
    return m[en] || en;
  }

  // Display copy for a question in the current language. Internal fields stay English,
  // and the English recordings (audio/<id>.mp3) are unaffected by the display language.
  function localizedQuestion(q) {
    var rows = null;
    if (lang === "es" && typeof QUESTIONS_ES !== "undefined") rows = QUESTIONS_ES;
    if (lang === "zh" && typeof QUESTIONS_ZH !== "undefined") rows = QUESTIONS_ZH;
    if (!rows || !q) return q;
    var tr = rows[q.id - 1];
    if (!tr) return q;
    return {
      id: q.id, starred: q.starred, dynamic: q.dynamic,
      question: tr[0], answers: tr[1],
      category: categoryText(q.category), subcategory: subcategoryText(q.subcategory)
    };
  }

  function englishById() {
    var byId = {};
    bank().forEach(function (q) { byId[q.id] = q; });
    return byId;
  }

  function localizedState(code) {
    var info = stateInfo(code);
    if (!info) return null;
    var m = (typeof STATE_TEXT !== "undefined" && STATE_TEXT[lang] && STATE_TEXT[lang][code]) || null;
    return {
      code: info.code,
      name: m ? m.name : info.name,
      capital: m ? m.capital : info.capital,
      note: m && m.note ? m.note : info.note
    };
  }

  function applyStaticStrings() {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : lang;
    document.title = t("docTitle");
    var meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute("content", t("metaDesc"));
    document.querySelectorAll("[data-i18n]").forEach(function (el) {
      el.textContent = t(el.getAttribute("data-i18n"));
    });
    document.querySelectorAll("[data-i18n-html]").forEach(function (el) {
      el.innerHTML = t(el.getAttribute("data-i18n-html"));
    });
    document.querySelectorAll("[data-i18n-aria]").forEach(function (el) {
      el.setAttribute("aria-label", t(el.getAttribute("data-i18n-aria")));
    });
    document.querySelectorAll("[data-i18n-ph]").forEach(function (el) {
      el.setAttribute("placeholder", t(el.getAttribute("data-i18n-ph")));
    });
    document.querySelectorAll("[data-i18n-title]").forEach(function (el) {
      el.setAttribute("title", t(el.getAttribute("data-i18n-title")));
    });
    var sel = $("lang-select");
    if (sel) sel.value = lang;
  }

  function setLanguage(next) {
    if (SUPPORTED_LANGS.indexOf(next) === -1) return;
    lang = next;
    try { localStorage.setItem(LANG_KEY, next); } catch (e) { /* private mode */ }
    stopQuestionAudio();
    applyStaticStrings();
    rebuildStateOptions();
    fillLocalInputs();
    updateCapitalLine();
    renderHomeStats();
    renderResume();
    if (!$("view-quiz").classList.contains("hidden") && state.order.length) {
      var wasRevealed = state.revealed;
      renderQuestion();
      if (wasRevealed) revealAnswer();
    } else if (!$("view-results").classList.contains("hidden")) {
      renderBreakdown();
      renderResultsList();
      updateResultButtons();
    } else if (!$("view-study").classList.contains("hidden")) {
      renderStudy();
    }
  }

  var state = {
    mode: "standard",
    order: [],
    index: 0,
    correct: 0,
    wrong: 0,
    log: [], // {id, question, answers, category, starred, userCorrect}
    revealed: false,
    finishedEarly: false
  };

  function currentConfig() {
    var cfg = MODES[state.mode];
    if (state.mode === "missed") {
      var total = state.order.length || 1;
      return { total: total, need: Math.ceil(total * 0.6), pool: "missed", labelKey: cfg.labelKey };
    }
    return cfg;
  }

  function $(id) { return document.getElementById(id); }

  function icon(name) {
    return '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
  }

  function bank() { return (typeof QUESTIONS !== "undefined" ? QUESTIONS : (window.QUESTIONS || [])); }

  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // ---------- Per-question results (device only) ----------
  function loadStats() {
    try {
      var raw = JSON.parse(localStorage.getItem(STATS_KEY) || "{}");
      return raw && typeof raw === "object" ? raw : {};
    } catch (e) { return {}; }
  }

  function saveStats(stats) {
    try { localStorage.setItem(STATS_KEY, JSON.stringify(stats)); } catch (e) { /* private mode */ }
  }

  function recordStat(id, correct) {
    var stats = loadStats();
    var s = stats[id] || { seen: 0, correct: 0, wrong: 0, streak: 0, last: null, lastAt: null };
    s.seen++;
    if (correct) {
      s.correct++;
      s.streak = (s.streak || 0) + 1;
      s.last = "correct";
    } else {
      s.wrong++;
      s.streak = 0;
      s.last = "wrong";
    }
    s.lastAt = new Date().toISOString();
    stats[id] = s;
    saveStats(stats);
    return stats;
  }

  function statsSummary() {
    var stats = loadStats();
    var seen = 0, correctLast = 0, weak = 0;
    Object.keys(stats).forEach(function (id) {
      var s = stats[id];
      seen++;
      if (s.last === "correct") correctLast++;
      if (s.wrong > 0 && (s.last === "wrong" || s.correct === 0)) weak++;
    });
    return { stats: stats, seen: seen, correctLast: correctLast, weak: weak, total: bank().length };
  }

  function weightFor(stats, id) {
    var s = stats[id];
    if (!s) return 1.5;              // never seen: a bit more likely during weak practice
    if (s.last === "wrong") return 8; // missed last time: highest priority
    if (s.streak >= 2) return 0.5;    // known well: rare
    return 2;
  }

  function weightedSample(pool, n) {
    var stats = loadStats();
    var items = pool.slice();
    var out = [];
    while (out.length < n && items.length) {
      var total = 0;
      var weights = items.map(function (q) { var w = weightFor(stats, q.id); total += w; return w; });
      var r = Math.random() * total;
      var acc = 0, idx = items.length - 1;
      for (var i = 0; i < items.length; i++) {
        acc += weights[i];
        if (r <= acc) { idx = i; break; }
      }
      out.push(items[idx]);
      items.splice(idx, 1);
    }
    return out;
  }

  // ---------- Optional local answers (state-specific questions) ----------
  function loadLocal() {
    try {
      var v = JSON.parse(localStorage.getItem(LOCAL_KEY) || "null");
      return v && typeof v === "object" ? v : {};
    } catch (e) { return {}; }
  }

  function saveLocal(profile) {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(profile)); } catch (e) { /* ignore */ }
  }

  function stateInfo(code) {
    if (typeof STATES === "undefined") return null;
    for (var i = 0; i < STATES.length; i++) if (STATES[i].code === code) return STATES[i];
    return null;
  }

  function stateDefaults(code) {
    return (typeof STATE_DEFAULTS !== "undefined" && STATE_DEFAULTS[code]) || null;
  }

  function localFieldFor(qid) {
    return (typeof LOCAL_QUESTION !== "undefined" && LOCAL_QUESTION[qid]) || null;
  }

  function localAnswerFor(qid) {
    var field = localFieldFor(qid);
    if (!field) return "";
    var profile = loadLocal();
    if (!profile.state) return "";
    if (field === "capital") {
      var info = localizedState(profile.state);
      return info && info.capital ? info.capital : "";
    }
    return (profile[field] || "").trim();
  }

  function updateCapitalLine() {
    var sel = $("local-state");
    var line = $("local-capital");
    if (!sel || !line) return;
    var info = localizedState(sel.value);
    if (!info) { line.textContent = t("chooseState"); return; }
    line.textContent = info.note ? info.note : t("capitalLine", { capital: info.capital });
  }

  function fillLocalInputs() {
    var sel = $("local-state");
    if (!sel) return;
    var profile = loadLocal();
    var same = profile.state === sel.value;
    // Saved answers win; otherwise pre-fill verified officials for states that have them.
    var defaults = same ? null : stateDefaults(sel.value);
    $("local-senator").value = same ? (profile.senator || "") : ((defaults && defaults.senator) || "");
    $("local-rep").value = same ? (profile.representative || "") : ((defaults && defaults.representative) || "");
    $("local-governor").value = same ? (profile.governor || "") : ((defaults && defaults.governor) || "");
    var name = (localizedState(sel.value) || {}).name || "";
    $("local-status").textContent = same && profile.savedAt
      ? t("savedForState", { name: name })
      : defaults
        ? t("filledOfficials", { name: name })
        : "";
  }

  function rebuildStateOptions() {
    var sel = $("local-state");
    if (!sel || typeof STATES === "undefined") return;
    var current = sel.value;
    sel.innerHTML = "";
    STATES.forEach(function (s) {
      var opt = document.createElement("option");
      opt.value = s.code;
      opt.textContent = (localizedState(s.code) || s).name;
      sel.appendChild(opt);
    });
    if (current) sel.value = current;
  }

  function initLocalSetup() {
    var sel = $("local-state");
    if (!sel || typeof STATES === "undefined") return;
    rebuildStateOptions();
    var profile = loadLocal();
    if (profile.state) sel.value = profile.state;
    fillLocalInputs();
    updateCapitalLine();

    sel.addEventListener("change", function () {
      fillLocalInputs();
      updateCapitalLine();
    });

    $("btn-save-local").addEventListener("click", function () {
      var state = sel.value;
      if (!state) {
        $("local-status").textContent = t("pickStateFirst");
        return;
      }
      saveLocal({
        state: state,
        senator: $("local-senator").value.trim(),
        representative: $("local-rep").value.trim(),
        governor: $("local-governor").value.trim(),
        savedAt: new Date().toISOString()
      });
      fillLocalInputs();
      $("local-status").textContent = t("savedStateMsg", { name: (localizedState(state) || {}).name || "" });
    });
  }
  // ---------- In-progress quiz (device only) ----------
  function saveProgress() {
    if (!state.order.length) return;
    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify({
        mode: state.mode,
        orderIds: state.order.map(function (q) { return q.id; }),
        index: state.index,
        correct: state.correct,
        wrong: state.wrong,
        log: state.log,
        finishedEarly: state.finishedEarly
      }));
    } catch (e) { /* private mode */ }
  }

  function loadProgress() {
    try {
      var saved = JSON.parse(localStorage.getItem(PROGRESS_KEY) || "null");
      if (!saved || !Array.isArray(saved.orderIds) || !saved.orderIds.length) return null;
      if (!MODES[saved.mode]) return null;
      return saved;
    } catch (e) { return null; }
  }

  function clearProgress() {
    try { localStorage.removeItem(PROGRESS_KEY); } catch (e) { /* ignore */ }
    pendingResume = null;
    var banner = $("resume-banner");
    if (banner) banner.classList.add("hidden");
  }

  function renderResume() {
    var banner = $("resume-banner");
    if (!banner) return;
    pendingResume = loadProgress();
    if (!pendingResume || !pendingResume.log || !pendingResume.log.length) {
      banner.classList.add("hidden");
      return;
    }
    var cfg = MODES[pendingResume.mode];
    $("resume-text").textContent = t("resumeText", {
      mode: t(cfg.labelKey), done: pendingResume.log.length, total: pendingResume.orderIds.length,
      correct: pendingResume.correct, wrong: pendingResume.wrong
    });
    banner.classList.remove("hidden");
  }

  function resumeQuiz() {
    var saved = pendingResume || loadProgress();
    if (!saved) { showView("home"); return; }
    var byId = {};
    bank().forEach(function (q) { byId[q.id] = q; });
    var order = saved.orderIds.map(function (id) { return byId[id]; }).filter(Boolean);
    if (!order.length) { clearProgress(); showView("home"); return; }
    state.mode = saved.mode;
    state.order = order;
    state.index = Math.min(saved.index || 0, order.length - 1);
    state.correct = saved.correct || 0;
    state.wrong = saved.wrong || 0;
    state.log = Array.isArray(saved.log) ? saved.log : [];
    state.finishedEarly = !!saved.finishedEarly;
    $("quiz-need").textContent = currentConfig().need;
    showView("quiz");
    renderQuestion();
  }

  function showView(name) {
    ["home", "quiz", "results", "study"].forEach(function (v) {
      $("view-" + v).classList.toggle("hidden", v !== name);
    });
    document.querySelectorAll(".nav-btn").forEach(function (b) {
      var target = b.getAttribute("data-nav");
      b.classList.toggle("active", target === name || (name === "quiz" && target === "home") || (name === "results" && target === "home"));
    });
    window.scrollTo(0, 0);
    if (name !== "quiz") stopQuestionAudio();
    if (name === "study") renderStudy();
    if (name === "home") { renderHomeStats(); renderResume(); }
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function tipFor(id) {
    if (typeof STUDY_TIPS === "undefined" || !STUDY_TIPS) return "";
    var tip = STUDY_TIPS[id] || STUDY_TIPS[String(id)];
    if (!tip) return "";
    if (typeof tip === "string") return tip;
    return tip[lang] || tip.en || "";
  }

  function studyTipHtml(id) {
    var tip = tipFor(id);
    if (!tip) return "";
    return '<aside class="study-tip"><p class="study-tip-title">' + icon("star") + " " +
      esc(t("studyTipTitle")) + '</p><p class="study-tip-text">' + esc(tip) + "</p></aside>";
  }

  function setLive(text) {
    var el = $("quiz-live");
    if (el) el.textContent = text;
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function scrollToEl(el, block) {
    if (!el || !el.scrollIntoView) return;
    el.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: block || "start" });
  }

  function showToast(message) {
    var el = $("toast");
    if (!el) return;
    el.textContent = message;
    el.classList.remove("hidden");
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { el.classList.add("hidden"); }, 2000);
  }

  // ---------- Question audio and text ----------
  var questionAudio = null;

  function stopQuestionAudio() {
    if (!questionAudio) return;
    questionAudio.pause();
    questionAudio = null;
    $("btn-listen").textContent = t("listenBtn");
  }

  function toggleQuestionAudio() {
    if (questionAudio) { stopQuestionAudio(); return; }
    var q = state.order[state.index];
    if (!q) return;
    var audio = new Audio("./audio/" + q.id + ".mp3");
    var status = $("quiz-audio-status");
    questionAudio = audio;
    status.textContent = "";
    $("btn-listen").textContent = t("stopAudioBtn");
    function unavailable() {
      if (audio !== questionAudio) return;
      stopQuestionAudio();
      status.textContent = t("audioUnavailable");
    }
    audio.addEventListener("ended", function () {
      if (audio === questionAudio) stopQuestionAudio();
    }, { once: true });
    audio.addEventListener("error", unavailable, { once: true });
    audio.play().catch(unavailable);
  }

  function showQuestionText(visible) {
    var btn = $("btn-show-question");
    $("quiz-question").hidden = !visible;
    btn.textContent = visible ? t("hideQuestionBtn") : t("showQuestionBtn");
    btn.setAttribute("aria-expanded", String(visible));
  }

  // ---------- Quiz ----------
  function startQuiz(mode) {
    var all = bank();
    if (!all || !all.length) {
      alert(t("bankFailed"));
      return;
    }
    state.mode = mode;
    var cfg = MODES[mode];
    var pool;
    if (cfg.pool === "starred") {
      pool = all.filter(function (q) { return q.starred; });
      state.order = shuffle(pool).slice(0, cfg.total);
    } else if (cfg.pool === "weak") {
      // Missed questions first, then unseen, then the rest.
      var stats = loadStats();
      var weak = all.filter(function (q) {
        var s = stats[q.id];
        return s && s.wrong > 0 && (s.last === "wrong" || s.correct === 0);
      });
      var weakIds = {};
      weak.forEach(function (q) { weakIds[q.id] = true; });
      var unseen = all.filter(function (q) { return !stats[q.id] && !weakIds[q.id]; });
      var rest = all.filter(function (q) { return !weakIds[q.id] && stats[q.id]; });
      var ordered = weak.concat(shuffle(unseen)).concat(shuffle(rest));
      state.order = weightedSample(ordered, cfg.total);
    } else {
      pool = all.slice();
      state.order = shuffle(pool).slice(0, cfg.total);
    }
    state.index = 0;
    state.correct = 0;
    state.wrong = 0;
    state.log = [];
    state.finishedEarly = false;
    $("quiz-need").textContent = cfg.need;
    showView("quiz");
    renderQuestion();
  }

  function startMissedQuiz(ids) {
    var all = bank();
    if (!all || !all.length) {
      alert(t("bankFailed"));
      return;
    }
    var wanted = {};
    (ids || []).forEach(function (id) { wanted[id] = true; });
    var pool = all.filter(function (q) { return wanted[q.id]; });
    if (!pool.length) return;
    state.mode = "missed";
    state.order = shuffle(pool);
    state.index = 0;
    state.correct = 0;
    state.wrong = 0;
    state.log = [];
    state.finishedEarly = false;
    $("quiz-need").textContent = currentConfig().need;
    showView("quiz");
    renderQuestion();
  }

  function retryQuiz() {
    if (state.mode === "missed") {
      startMissedQuiz(state.order.map(function (q) { return q.id; }));
    } else {
      startQuiz(state.mode);
    }
  }

  function practiceMissed() {
    var ids = state.log.filter(function (r) { return !r.userCorrect; }).map(function (r) { return r.id; });
    startMissedQuiz(ids);
  }

  function failThreshold() {
    var cfg = currentConfig();
    return cfg.total - cfg.need + 1; // 9 for standard, 5 for senior
  }

  function updateScoreChips() {
    var cfg = currentConfig();
    $("quiz-correct").textContent = state.correct;
    $("quiz-wrong").textContent = state.wrong;
    var toPass = Math.max(0, cfg.need - state.correct);
    var toFail = Math.max(0, failThreshold() - state.wrong);
    var chipPass = $("chip-pass-next");
    var chipFail = $("chip-fail-next");
    if (chipPass && chipFail) {
      chipPass.classList.toggle("hidden", toPass === 0);
      chipFail.classList.toggle("hidden", toFail === 0);
      if (toPass > 0) $("quiz-to-pass").textContent = toPass;
      if (toFail > 0) $("quiz-to-fail").textContent = toFail;
    }
  }

  function renderQuestion() {
    var cfg = currentConfig();
    var q = state.order[state.index];
    stopQuestionAudio();
    $("quiz-audio-status").textContent = "";
    showQuestionText(false);
    state.revealed = false;
    gradingLock = false;
    var disp = localizedQuestion(q);
    $("quiz-progress-text").textContent = t("progressQuestion", {
      mode: t(cfg.labelKey), current: state.index + 1, total: state.order.length
    });
    $("quiz-progress-fill").style.width = ((state.index) / state.order.length * 100) + "%";
    updateScoreChips();
    $("quiz-category").textContent = disp.category + " · " + disp.subcategory;
    $("quiz-starred").classList.toggle("hidden", !q.starred);
    $("quiz-qnum").textContent = t("qOf", { id: q.id });
    $("quiz-question").textContent = disp.question;
    var bar = $("quiz-progress-bar");
    if (bar) {
      bar.setAttribute("aria-valuemax", String(state.order.length));
      bar.setAttribute("aria-valuenow", String(state.index));
    }
    $("quiz-answers").classList.add("hidden");
    $("quiz-answers").innerHTML = "";
    $("quiz-grade-row").classList.add("hidden");
    $("btn-reveal").classList.remove("hidden");
    saveProgress();
    $("btn-listen").focus({ preventScroll: true });
    scrollToEl($("quiz-card"), "start");
  }

  function revealAnswer() {
    var q = state.order[state.index];
    var disp = localizedQuestion(q);
    var box = $("quiz-answers");
    var items = disp.answers.map(function (a) { return "<li>" + esc(a) + "</li>"; }).join("");
    var officialEn = "";
    if (lang !== "en") {
      // The interview accepts the English wording; show it exactly as USCIS lists it.
      var enItems = q.answers.map(function (a) { return "<li>" + esc(a) + "</li>"; }).join("");
      officialEn = '<p class="muted official-note" style="margin:10px 0 0">' + esc(t("officialEnglishNote")) +
        '</p><p class="answers-title" style="margin-top:6px">' + esc(t("officialEnglishTitle")) +
        '</p><ul lang="en">' + enItems + "</ul>";
    }
    var note = q.dynamic
      ? '<p class="muted" style="margin:8px 0 0">' + icon("alert") + " " + t("dynamicNoteHtml") + "</p>"
      : "";
    if (localFieldFor(q.id)) {
      var mine = localAnswerFor(q.id);
      note += mine
        ? '<p class="your-answer"><strong>' + esc(t("yourSavedAnswer")) + "</strong> " + esc(mine) + "</p>"
        : '<p class="your-answer muted">' + esc(t("addYoursHome")) + "</p>";
    }
    box.innerHTML = '<p class="answers-title">' + esc(t(q.answers.length > 1 ? "answersTitleMany" : "answersTitleOne")) + "</p><ul>" + items + "</ul>" + officialEn + note + studyTipHtml(q.id);
    box.classList.remove("hidden");
    $("quiz-grade-row").classList.remove("hidden");
    $("btn-reveal").classList.add("hidden");
    state.revealed = true;
    setLive(t("liveRevealed"));
    scrollToEl(box, "center");
  }

  function grade(userCorrect) {
    if (!state.revealed) { revealAnswer(); return; }
    if (gradingLock) return;
    stopQuestionAudio();
    gradingLock = true;
    var q = state.order[state.index];
    state.log.push({
      id: q.id, question: q.question, answers: q.answers,
      category: q.category, starred: q.starred, userCorrect: !!userCorrect
    });
    if (userCorrect) state.correct++; else state.wrong++;
    recordStat(q.id, !!userCorrect);
    updateScoreChips();
    var card = $("quiz-card");
    card.classList.remove("flash-correct", "flash-wrong");
    card.classList.add(userCorrect ? "flash-correct" : "flash-wrong");
    var cfgLate = currentConfig();
    var message = userCorrect
      ? t("liveCorrect", { correct: state.correct, need: cfgLate.need })
      : t("liveWrong", { wrong: state.wrong });
    setLive(message + t("liveNext"));
    var advance = function () {
      card.classList.remove("flash-correct", "flash-wrong");
      gradingLock = false;
      var cfg = currentConfig();
      if (state.correct >= cfg.need || state.wrong >= failThreshold()) {
        state.finishedEarly = true;
        finishQuiz();
        return;
      }
      state.index++;
      if (state.index >= state.order.length) {
        finishQuiz();
      } else {
        renderQuestion();
      }
    };
    if (prefersReducedMotion()) advance();
    else window.setTimeout(advance, 450);
  }

  function renderBreakdown() {
    var box = $("results-breakdown");
    if (!box) return;
    var byCat = {};
    state.log.forEach(function (r) {
      if (!byCat[r.category]) byCat[r.category] = { total: 0, right: 0 };
      byCat[r.category].total++;
      if (r.userCorrect) byCat[r.category].right++;
    });
    var names = Object.keys(byCat);
    if (!names.length) { box.classList.add("hidden"); return; }
    var html = "<h3>" + esc(t("breakdownTitle")) + "</h3>";
    names.forEach(function (name) {
      var c = byCat[name];
      html += '<div class="breakdown-row"><span>' + esc(categoryText(name)) + '</span><strong>' + c.right + " / " + c.total + "</strong></div>";
    });
    box.innerHTML = html;
    box.classList.remove("hidden");
  }

  function renderResultsList() {
    var list = $("results-list");
    if (!list) return;
    var missedOnly = $("review-missed-only") && $("review-missed-only").checked;
    var rows = state.log.map(function (r, i) { return { r: r, i: i }; })
      .filter(function (row) { return !missedOnly || !row.r.userCorrect; });
    if (!rows.length) {
      list.innerHTML = "<p class=\"muted\">" + esc(t("nothingMissed")) + " " + icon("party") + "</p>";
      return;
    }
    var enById = englishById();
    list.innerHTML = rows.map(function (row) {
      var r = row.r, i = row.i;
      var cls = r.userCorrect ? "right" : "wrong";
      var tag = r.userCorrect
        ? '<span class="verdict right">' + esc(t("verdictCorrect")) + "</span>"
        : '<span class="verdict wrong">' + esc(t("verdictWrong")) + "</span>";
      var enQ = enById[r.id];
      var disp = enQ ? localizedQuestion(enQ) : r;
      var answers = disp.answers.map(function (a) { return "<li>" + esc(a) + "</li>"; }).join("");
      var officialEn = lang !== "en" && enQ
        ? '<p class="review-en"><span class="muted">' + esc(t("officialEnglishTitle")) + '</span> <span lang="en">' +
          enQ.answers.map(function (a) { return esc(a); }).join("; ") + "</span></p>"
        : "";
      return '<div class="review-item ' + cls + '">' +
        '<p class="review-q">' + (i + 1) + ". " + esc(disp.question) + "</p>" +
        '<div class="review-meta">' + esc(t("qOf", { id: r.id })) + " · " + esc(disp.category) + (r.starred ? " · 65/20 *" : "") + "</div>" +
        '<p class="review-verdict">' + tag + "</p>" +
        '<ul class="review-answers">' + answers + "</ul>" + officialEn + studyTipHtml(r.id) + "</div>";
    }).join("");
  }

  function finishQuiz() {
    var cfg = currentConfig();
    var asked = state.log.length;
    var passed = state.correct >= cfg.need;
    stopQuestionAudio();
    clearProgress();
    $("quiz-progress-fill").style.width = "100%";

    var banner = $("result-banner");
    banner.className = "card result-banner " + (passed ? "pass" : "fail");
    var detail;
    if (state.finishedEarly) {
      detail = state.correct >= cfg.need
        ? t("stoppedReached", { need: cfg.need })
        : t("stoppedWrong", { wrong: state.wrong });
      detail += " " + t("answeredOutOfHtml", { correct: state.correct, asked: asked });
    } else {
      detail = t("answeredOfHtml", { correct: state.correct, asked: asked });
    }
    banner.innerHTML =
      '<h2 style="margin:0">' + (passed ? icon("party") + " " + esc(t("passedTitle")) : icon("x") + " " + esc(t("failedTitle"))) + "</h2>" +
      '<div class="result-score">' + esc(t("scoreLine", { correct: state.correct, asked: asked })) + "</div>" +
      "<p>" + detail + "</p>" +
      "<p>" + t("neededLine", { need: cfg.need, total: cfg.total, kind: t(state.mode === "senior" ? "kindSenior" : state.mode === "missed" ? "kindDrill" : "kindStandard") }) + "</p>" +
      (passed ? "" : "<p>" + esc(t("focusNext")) + "</p>");

    var missedBox = $("review-missed-only");
    if (missedBox) missedBox.checked = false;
    renderBreakdown();
    renderResultsList();
    updateResultButtons();

    try {
      var key = "civics-best-" + state.mode;
      var prev = JSON.parse(localStorage.getItem(key) || "null");
      var entry = { score: state.correct, asked: asked, date: new Date().toISOString() };
      if (!prev || entry.score > prev.score) localStorage.setItem(key, JSON.stringify(entry));
      var n = parseInt(localStorage.getItem("civics-attempts") || "0", 10) + 1;
      localStorage.setItem("civics-attempts", String(n));
    } catch (e) { /* private mode */ }

    showView("results");
    banner.focus({ preventScroll: true });
  }

  // ---------- Study ----------
  function setAllStudy(open) {
    var items = document.querySelectorAll(".study-item");
    for (var i = 0; i < items.length; i++) items[i].open = open;
  }

  function renderStudy() {
    var q = ($("study-search").value || "").toLowerCase();
    var f = $("study-filter").value;
    var starredOnly = $("study-starred").checked;
    var missedOnly = $("study-missed") && $("study-missed").checked;
    var stats = loadStats();
    var all = bank();
    var rows = all.filter(function (item) {
      if (f !== "all" && item.category !== f) return false;
      if (starredOnly && !item.starred) return false;
      var s = stats[item.id];
      var isWeak = s && s.wrong > 0 && (s.last === "wrong" || s.correct === 0);
      if (missedOnly && !isWeak) return false;
      if (!q) return true;
      var mine = localFieldFor(item.id) ? localAnswerFor(item.id) : "";
      var dispQ = localizedQuestion(item);
      var haystack = item.question + " " + item.answers.join(" ") + " " + dispQ.question + " " +
        dispQ.answers.join(" ") + " " + dispQ.category + " " + dispQ.subcategory + " " + mine + " " + tipFor(item.id);
      return haystack.toLowerCase().indexOf(q) !== -1;
    });
    $("study-count").textContent = t("showingCount", { shown: rows.length, total: all.length });
    $("study-list").innerHTML = rows.map(function (item) {
      var disp = localizedQuestion(item);
      var answers = disp.answers.map(function (a) { return "<li>" + esc(a) + "</li>"; }).join("");
      var mine = localFieldFor(item.id) ? localAnswerFor(item.id) : "";
      var s = stats[item.id];
      var dot, cls, label;
      if (!s) { dot = "dot-unseen"; cls = "unseen"; label = t("statusUnseen"); }
      else if (s.last === "correct") { dot = "dot-correct"; cls = "ok"; label = t("statusCorrect"); }
      else { dot = "dot-wrong"; cls = "bad"; label = t("statusMissed"); }
      var officialEn = lang !== "en"
        ? '<p class="s-official"><span class="muted">' + esc(t("officialEnglishTitle")) + '</span> <span lang="en">' +
          item.answers.map(function (a) { return esc(a); }).join("; ") + "</span></p>"
        : "";
      return '<details class="study-item">' +
        '<summary><span class="dot ' + dot + '" aria-hidden="true"></span>' + esc(t("qOf", { id: item.id })) + ". " + esc(disp.question) +
        '<span class="s-status ' + cls + '">' + esc(label) + "</span>" +
        (item.starred ? ' <span class="badge star"></span>' : "") +
        '<div class="s-meta">' + esc(disp.category) + " · " + esc(disp.subcategory) + (item.dynamic ? " · " + esc(t("answerMayChange")) : "") + "</div></summary>" +
        "<ul>" + answers + "</ul>" + officialEn + studyTipHtml(item.id) +
        (mine ? '<p class="s-local"><strong>' + esc(t("yourAnswer")) + "</strong> " + esc(mine) + "</p>" : "") +
        "</details>";
    }).join("");
  }

  function shareResult() {
    var asked = state.log.length;
    var text = t("shareText", { correct: state.correct, asked: asked });
    var url = location.href.split("#")[0];
    if (navigator.share) {
      navigator.share({ title: t("siteTitle"), text: text, url: url }).catch(function () { /* dismissed */ });
      return;
    }
    var copy = text + " " + url;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(copy).then(function () { flashShare(t("copiedClipboard")); }, function () { flashShare(t("couldNotCopy")); });
    } else {
      flashShare(t("sharingUnsupported"));
    }
  }

  function flashShare(message) {
    var btn = $("btn-share");
    if (btn) {
      var original = btn.getAttribute("data-label") || btn.textContent;
      btn.setAttribute("data-label", original);
      btn.textContent = message;
      window.setTimeout(function () { btn.textContent = original; }, 2000);
    }
    showToast(message);
  }

  function renderHomeStats() {
    var summary = statsSummary();
    var pct = summary.total ? Math.round(summary.seen / summary.total * 100) : 0;
    $("coverage-count").textContent = t("seenCount", { seen: summary.seen, total: summary.total });
    $("coverage-fill").style.width = pct + "%";
    $("coverage-bar").setAttribute("aria-valuemax", String(summary.total));
    $("coverage-bar").setAttribute("aria-valuenow", String(summary.seen));

    var attempts = "0";
    var best = null;
    try {
      attempts = localStorage.getItem("civics-attempts") || "0";
      best = JSON.parse(localStorage.getItem("civics-best-standard") || "null");
    } catch (e) { /* ignore */ }

    var bits = [];
    if (attempts === "0") {
      bits.push(t("noQuizzes"));
    } else {
      bits.push(t("quizzesFinished", { n: attempts }));
      if (best) bits.push(t("bestScore", { score: best.score, asked: best.asked }));
    }
    if (summary.seen) {
      bits.push(t("correctLastTry", { correct: summary.correctLast, seen: summary.seen }));
    }
    $("home-stats").textContent = bits.join(" · ");

    var breakdown = $("progress-breakdown");
    if (breakdown) {
      var solid = summary.correctLast - summary.weak;
      if (summary.seen === 0) {
        breakdown.textContent = t("breakdownEmpty");
      } else {
        var unseen = summary.total - summary.seen;
        breakdown.textContent = t("breakdownLine", { solid: solid, weak: summary.weak, unseen: unseen });
      }
    }

    var weakBtn = $("btn-start-weak");
    if (weakBtn) {
      weakBtn.disabled = summary.seen === 0;
      weakBtn.textContent = summary.weak > 0
        ? t(summary.weak === 1 ? "weakCountOne" : "weakCountOther", { n: summary.weak })
        : t("weakPractice");
    }
  }

  function resetProgress() {
    var ok = window.confirm(t("resetConfirm"));
    if (!ok) return;
    try {
      localStorage.removeItem(STATS_KEY);
      localStorage.removeItem("civics-attempts");
      localStorage.removeItem("civics-best-standard");
      localStorage.removeItem("civics-best-senior");
      localStorage.removeItem("civics-best-weak");
    } catch (e) { /* ignore */ }
    renderHomeStats();
  }

  function updateResultButtons() {
    var count = state.log.filter(function (r) { return !r.userCorrect; }).length;
    ["btn-practice-missed", "btn-practice-missed-bottom"].forEach(function (id) {
      var btn = $(id);
      if (!btn) return;
      btn.classList.toggle("hidden", count === 0);
      if (count > 0) btn.textContent = t("practiceMissedBtn", { n: count });
    });
    var retryLabel = t(state.mode === "missed" ? "retryDrillBtn" : "retryBtn");
    ["btn-retry", "btn-retry-bottom"].forEach(function (id) {
      var btn = $(id);
      if (btn) btn.textContent = retryLabel;
    });
  }

  function initOnboarding() {
    var card = $("onboard-card");
    if (!card) return;
    var seen = false;
    try { seen = !!localStorage.getItem(ONBOARD_KEY); } catch (e) { /* ignore */ }
    card.classList.toggle("hidden", seen);
    var btn = $("btn-dismiss-onboard");
    if (!btn) return;
    btn.addEventListener("click", function () {
      try { localStorage.setItem(ONBOARD_KEY, "1"); } catch (e) { /* ignore */ }
      card.classList.add("hidden");
    });
  }

  function isStandalone() {
    return !!(window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true;
  }

  function isIos() {
    var ua = navigator.userAgent || "";
    return /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }

  function installDismissed() {
    try { return !!localStorage.getItem(INSTALL_KEY); } catch (e) { return false; }
  }

  function showInstallCard() {
    var card = $("install-card");
    if (!card || isStandalone() || installDismissed()) return;
    var ios = isIos();
    var btn = $("btn-install-app");
    var iosLine = $("install-ios");
    if (btn) btn.classList.toggle("hidden", ios || !deferredInstallPrompt);
    if (iosLine) iosLine.classList.toggle("hidden", !ios);
    card.classList.remove("hidden");
  }

  function initInstallHint() {
    var card = $("install-card");
    if (!card) return;
    var dismiss = $("btn-dismiss-install");
    if (dismiss) dismiss.addEventListener("click", function () {
      try { localStorage.setItem(INSTALL_KEY, "1"); } catch (e) { /* ignore */ }
      card.classList.add("hidden");
    });
    var installBtn = $("btn-install-app");
    if (installBtn) installBtn.addEventListener("click", function () {
      if (!deferredInstallPrompt) return;
      var promptEvent = deferredInstallPrompt;
      deferredInstallPrompt = null;
      promptEvent.prompt();
      if (promptEvent.userChoice && promptEvent.userChoice.then) {
        promptEvent.userChoice.then(function () {
          card.classList.add("hidden");
        }, function () {
          card.classList.add("hidden");
        });
      } else {
        card.classList.add("hidden");
      }
    });
    window.addEventListener("appinstalled", function () {
      deferredInstallPrompt = null;
      card.classList.add("hidden");
    });
    if (isStandalone() || installDismissed()) {
      card.classList.add("hidden");
      return;
    }
    if (isIos() || deferredInstallPrompt) showInstallCard();
  }

  // ---------- Wire ----------
  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") return;
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("./sw.js").catch(function () { /* offline support is optional */ });
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    applyStaticStrings();
    var langSel = $("lang-select");
    if (langSel) {
      langSel.addEventListener("change", function () { setLanguage(langSel.value); });
    }
    $("btn-start-standard").addEventListener("click", function () { startQuiz("standard"); });
    $("btn-start-senior").addEventListener("click", function () { startQuiz("senior"); });
    $("btn-start-weak").addEventListener("click", function () { startQuiz("weak"); });
    $("btn-reset-stats").addEventListener("click", resetProgress);
    $("btn-reveal").addEventListener("click", revealAnswer);
    $("btn-listen").addEventListener("click", toggleQuestionAudio);
    $("btn-show-question").addEventListener("click", function () {
      showQuestionText($("quiz-question").hidden);
    });
    $("btn-correct").addEventListener("click", function () { grade(true); });
    $("btn-wrong").addEventListener("click", function () { grade(false); });
    $("btn-quit").addEventListener("click", function () {
      if (state.log.length === 0) { clearProgress(); showView("home"); return; }
      var ok = window.confirm(t("quitConfirm"));
      if (ok) finishQuiz();
    });
    $("btn-resume").addEventListener("click", resumeQuiz);
    $("btn-discard").addEventListener("click", function () {
      clearProgress();
      renderHomeStats();
    });
    $("btn-retry").addEventListener("click", retryQuiz);
    $("btn-retry-bottom").addEventListener("click", retryQuiz);
    $("btn-practice-missed").addEventListener("click", practiceMissed);
    $("btn-practice-missed-bottom").addEventListener("click", practiceMissed);
    $("btn-home").addEventListener("click", function () { showView("home"); });
    $("btn-home-bottom").addEventListener("click", function () { showView("home"); });
    $("btn-share").addEventListener("click", shareResult);
    $("btn-review-study").addEventListener("click", function () { showView("study"); });
    $("btn-browse-study").addEventListener("click", function () { showView("study"); });
    var missedBox = $("review-missed-only");
    if (missedBox) missedBox.addEventListener("change", renderResultsList);
    var expandBtn = $("btn-expand-all");
    var collapseBtn = $("btn-collapse-all");
    if (expandBtn) expandBtn.addEventListener("click", function () { setAllStudy(true); });
    if (collapseBtn) collapseBtn.addEventListener("click", function () { setAllStudy(false); });
    document.querySelectorAll(".nav-btn").forEach(function (b) {
      b.addEventListener("click", function () { showView(b.getAttribute("data-nav")); });
    });
    ["study-search", "study-filter", "study-starred", "study-missed"].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.addEventListener("input", renderStudy);
      el.addEventListener("change", renderStudy);
    });
    renderHomeStats();
    renderResume();
    initLocalSetup();
    initOnboarding();
    initInstallHint();
    registerServiceWorker();
  });
})();
