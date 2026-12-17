"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const vm = require("vm");
const fs = require("fs");

const validate = require("../scripts/validate.js");
const ROOT = path.resolve(__dirname, "..");

const bank = validate.loadGlobals("questions.js", ["QUESTIONS"]).QUESTIONS;
const ui = validate.loadGlobals("translations.js", ["UI_TEXT", "CATEGORY_TEXT", "SUBCATEGORY_TEXT", "STATE_TEXT"]);
const translations = {
  es: validate.loadGlobals("questions-es.js", ["QUESTIONS_ES"]).QUESTIONS_ES,
  zh: validate.loadGlobals("questions-zh.js", ["QUESTIONS_ZH"]).QUESTIONS_ZH
};
const local = validate.loadGlobals("state-data.js", ["STATES", "LOCAL_QUESTION", "STATE_DEFAULTS"]);

test("question bank matches the official 2025 structure", function () {
  assert.deepEqual(validate.validateQuestions(bank), []);
  assert.equal(bank.length, 128);
  assert.equal(bank.filter(function (q) { return q.starred; }).length, 20);
});

test("every question has accepted answers and a known category", function () {
  bank.forEach(function (q) {
    assert.ok(Array.isArray(q.answers) && q.answers.length > 0, "Q" + q.id + " has answers");
    assert.ok(q.answers.every(function (a) { return typeof a === "string" && a.trim().length > 0; }), "Q" + q.id + " answers are strings");
    assert.ok(["American Government", "American History", "Symbols and Holidays"].indexOf(q.category) !== -1, "Q" + q.id + " category");
  });
});

test("state data covers 50 states, D.C., and five territories", function () {
  assert.deepEqual(validate.validateStates(local.STATES, local.LOCAL_QUESTION), []);
  assert.equal(local.STATES.length, 56);
  const capitals = {};
  local.STATES.forEach(function (s) { capitals[s.code] = s.capital; });
  assert.equal(capitals.CA, "Sacramento");
  assert.equal(capitals.MN, "Saint Paul");
  assert.equal(capitals.LA, "Baton Rouge");
  assert.equal(capitals.MO, "Jefferson City");
  assert.equal(capitals.PR, "San Juan");
  assert.equal(capitals.DC, null);
});

test("California state answers are pre-filled with verified current officials", function () {
  assert.deepEqual(validate.validateStateDefaults(local.STATE_DEFAULTS, local.STATES), []);
  assert.deepEqual(local.STATE_DEFAULTS.CA, {
    senator: "Alex Padilla",
    representative: "Kevin Mullin",
    governor: "Gavin Newsom"
  });
  const ca = local.STATES.find(function (s) { return s.code === "CA"; });
  assert.equal(ca.capital, "Sacramento");
});

test("validator rejects broken state defaults instead of passing silently", function () {
  assert.ok(validate.validateStateDefaults({ CA: { senator: "" } }, local.STATES).length > 0);
  assert.ok(validate.validateStateDefaults({ ZZ: { senator: "X", representative: "Y", governor: "Z" } }, local.STATES).length > 0);
  assert.ok(validate.validateStateDefaults({ CA: { senator: "X", representative: "Y", governor: "Z", mayor: "W" } }, local.STATES).length > 0);
});

test("index.html, manifest, and service worker assets exist", function () {
  assert.deepEqual(validate.validateHtmlAssets(), []);
  assert.deepEqual(validate.validateManifest(), []);
  assert.deepEqual(validate.validateServiceWorker(), []);
  assert.deepEqual(validate.validateScriptSyntax(), []);
});

test("validator catches a broken bank instead of passing silently", function () {
  const broken = bank.slice(0, 127);
  assert.ok(validate.validateQuestions(broken).length > 0, "short bank is rejected");

  const duplicated = JSON.parse(JSON.stringify(bank));
  duplicated[1].id = duplicated[0].id;
  assert.ok(validate.validateQuestions(duplicated).length > 0, "duplicate ids are rejected");

  const noAnswers = JSON.parse(JSON.stringify(bank));
  noAnswers[0].answers = [];
  assert.ok(validate.validateQuestions(noAnswers).length > 0, "empty answers are rejected");
});

test("the app wires every button it declares", function () {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
  const ids = [];
  const pattern = /id="(btn-[a-z-]+)"/g;
  let match;
  while ((match = pattern.exec(html)) !== null) ids.push(match[1]);
  assert.ok(ids.length > 10, "found the buttons");
  ids.forEach(function (id) {
    assert.ok(app.indexOf('"' + id + '"') !== -1, "app.js references " + id);
  });
  ["study-search", "study-filter", "study-starred"].forEach(function (id) {
    assert.ok(app.indexOf('"' + id + '"') !== -1, "app.js references " + id);
  });
});

test("service worker registration is present and scoped to the page", function () {
  const app = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
  assert.match(app, /serviceWorker\.register\("\.\/sw\.js"\)/);
});

test("every quiz question has a bundled recording for its current wording", function () {
  assert.deepEqual(validate.validateQuestionAudio(bank), []);
  assert.deepEqual(validate.validateQuestionAudio([{ id: 1, question: "An updated question." }]), [
    "Q1 recording does not match the question text"
  ]);
});


test("Spanish and Simplified Chinese translations cover every question and answer", function () {
  assert.deepEqual(validate.validateQuestionTranslations(bank, translations), []);
  assert.equal(translations.es.length, 128);
  assert.equal(translations.zh.length, 128);
  assert.match(translations.es[0][0], /¿/);
  assert.match(translations.zh[0][0], /政库|政体/);

  const droppedAnswer = JSON.parse(JSON.stringify(translations.es));
  droppedAnswer[0][1].pop();
  assert.ok(validate.validateQuestionTranslations(bank, { es: droppedAnswer, zh: translations.zh }).length > 0, "a missing translated answer is rejected");

  const missingRow = JSON.parse(JSON.stringify(translations.zh));
  missingRow.pop();
  assert.ok(validate.validateQuestionTranslations(bank, { es: translations.es, zh: missingRow }).length > 0, "a missing translated question is rejected");
});

test("UI strings exist in English, Spanish, and Simplified Chinese", function () {
  assert.deepEqual(validate.validateUiText(ui.UI_TEXT), []);
  assert.deepEqual(validate.validateI18n(), []);
  assert.ok(Object.keys(ui.UI_TEXT.en).length >= 80, "the full UI is translated");

  const broken = JSON.parse(JSON.stringify(ui.UI_TEXT));
  delete broken.es.heroTitle;
  assert.ok(validate.validateUiText(broken).length > 0, "a missing string is rejected");
});

test("study tips are plain-text, localized, and only reference real questions", function () {
  const tips = validate.loadGlobals("study-tips.js", ["STUDY_TIPS"]).STUDY_TIPS;
  assert.deepEqual(validate.validateStudyTips(tips, bank), []);
  assert.ok(Object.keys(tips).length >= 20, "curated study tips exist");
  assert.ok(tips[7] && tips[7].en && tips[7].es && tips[7].zh, "Q7 has tips in every language");

  const unknown = JSON.parse(JSON.stringify(tips));
  unknown[999] = { en: "x", es: "x", zh: "x" };
  assert.ok(validate.validateStudyTips(unknown, bank).length > 0, "unknown question ids are rejected");

  const withHtml = JSON.parse(JSON.stringify(tips));
  withHtml[7].en = "<b>bad</b>";
  assert.ok(validate.validateStudyTips(withHtml, bank).length > 0, "HTML in tips is rejected");

  const missingLocale = JSON.parse(JSON.stringify(tips));
  delete missingLocale[7].zh;
  assert.ok(validate.validateStudyTips(missingLocale, bank).length > 0, "missing translations are rejected");

  assert.ok(validate.validateStudyTips({}, bank).length > 0, "an empty tips file is rejected");
});

test("state names and capitals are translated for Spanish and Chinese", function () {
  assert.deepEqual(validate.validateStateText(local.STATES, ui.STATE_TEXT), []);
  assert.equal(ui.STATE_TEXT.es.NY.name, "Nueva York");
  assert.equal(ui.STATE_TEXT.zh.CA.name, "加利福尼亚州");
  assert.equal(ui.STATE_TEXT.zh.CA.capital, "萨克拉门托");
  assert.equal(ui.STATE_TEXT.zh.DC.capital, null);

  const broken = JSON.parse(JSON.stringify(ui.STATE_TEXT));
  delete broken.zh.CA;
  assert.ok(validate.validateStateText(local.STATES, broken).length > 0, "a missing state translation is rejected");
});

test("state data script parses in a clean context", function () {
  const context = {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "state-data.js"), "utf8"), context);
  assert.ok(Array.isArray(context.STATES));
  assert.equal(context.LOCAL_QUESTION[62], "capital");
});
