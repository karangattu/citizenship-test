"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");

const EXPECTED_STARRED = [2, 7, 12, 20, 30, 36, 38, 39, 44, 52, 61, 66, 74, 78, 86, 94, 113, 115, 121, 126];
const EXPECTED_DYNAMIC = [23, 29, 30, 38, 39, 57, 61, 62];
const CATEGORIES = ["American Government", "American History", "Symbols and Holidays"];
const EXPECTED_TERRITORIES = ["PR", "GU", "VI", "AS", "MP"];
const STATE_DEFAULT_FIELDS = ["senator", "representative", "governor"];

function loadGlobals(file, names) {
  const full = path.join(ROOT, file);
  const context = {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(full, "utf8"), context, { filename: file });
  const out = {};
  names.forEach(function (name) {
    if (!context[name]) throw new Error(file + " did not define " + name);
    out[name] = context[name];
  });
  return out;
}

function validateQuestions(questions) {
  const errors = [];
  if (!Array.isArray(questions)) return ["QUESTIONS is not an array"];
  if (questions.length !== 128) errors.push("expected 128 questions, got " + questions.length);

  const ids = new Set();
  const texts = new Set();
  const starredIds = [];
  const dynamicIds = [];

  questions.forEach(function (item, index) {
    const at = "question[" + index + "]";
    if (!item || typeof item !== "object") {
      errors.push(at + " is not an object");
      return;
    }
    if (!Number.isInteger(item.id)) {
      errors.push(at + " id is not an integer");
    } else {
      if (ids.has(item.id)) errors.push(at + " duplicate id " + item.id);
      ids.add(item.id);
      if (item.id !== index + 1) errors.push(at + " expected id " + (index + 1) + ", got " + item.id);
    }
    if (typeof item.question !== "string" || !item.question.trim()) {
      errors.push(at + " missing question text");
    } else {
      if (/[\u2022\n\r]/.test(item.question)) errors.push("Q" + item.id + " contains a bullet or line break");
      const key = item.question.toLowerCase().replace(/\s+/g, " ").trim();
      if (texts.has(key)) errors.push("Q" + item.id + " duplicates another question");
      texts.add(key);
    }
    if (!Array.isArray(item.answers) || item.answers.length === 0) {
      errors.push("Q" + item.id + " has no answers");
    } else {
      item.answers.forEach(function (answer, i) {
        if (typeof answer !== "string" || !answer.trim()) {
          errors.push("Q" + item.id + " answer[" + i + "] is empty");
        } else if (/[\u2022\n\r]/.test(answer)) {
          errors.push("Q" + item.id + " answer[" + i + "] contains a bullet or line break");
        } else if (answer.length > 400) {
          errors.push("Q" + item.id + " answer[" + i + "] is too long");
        }
      });
    }
    if (typeof item.starred !== "boolean") errors.push("Q" + item.id + " starred is not a boolean");
    if (item.starred) starredIds.push(item.id);
    if (item.dynamic) dynamicIds.push(item.id);
    if (CATEGORIES.indexOf(item.category) === -1) errors.push("Q" + item.id + " has unknown category: " + item.category);
    if (typeof item.subcategory !== "string" || !item.subcategory.trim()) errors.push("Q" + item.id + " is missing a subcategory");
  });

  if (starredIds.length !== 20) errors.push("expected 20 starred questions, got " + starredIds.length);
  if (starredIds.join(",") !== EXPECTED_STARRED.join(",")) errors.push("starred question ids changed: " + starredIds.join(","));
  if (dynamicIds.join(",") !== EXPECTED_DYNAMIC.join(",")) errors.push("dynamic question ids changed: " + dynamicIds.join(","));
  return errors;
}

function validateQuestionAudio(questions) {
  const dir = path.join(ROOT, "audio");
  let recorded;
  try {
    recorded = JSON.parse(fs.readFileSync(path.join(dir, "questions.json"), "utf8"));
  } catch (e) {
    return ["audio/questions.json could not be read: " + e.message];
  }
  const errors = [];
  for (const { id, question } of questions) {
    const clip = fs.statSync(path.join(dir, id + ".mp3"), { throwIfNoEntry: false });
    if (!clip || !clip.isFile() || !clip.size) errors.push("Q" + id + " has no recording");
    if (recorded?.[id] !== question) errors.push("Q" + id + " recording does not match the question text");
  }
  return errors;
}

function validateStates(states, localQuestion) {
  const errors = [];
  if (!Array.isArray(states)) return ["STATES is not an array"];
  if (states.length !== 56) errors.push("expected 56 states/territories, got " + states.length);

  const codes = new Set();
  const names = new Set();
  let dc = null;
  states.forEach(function (s, i) {
    const at = "state[" + i + "]";
    if (!s || typeof s !== "object") { errors.push(at + " is not an object"); return; }
    if (typeof s.code !== "string" || !/^[A-Z]{2}$/.test(s.code)) errors.push(at + " has an invalid code");
    else if (codes.has(s.code)) errors.push(at + " duplicates code " + s.code);
    else codes.add(s.code);
    if (typeof s.name !== "string" || !s.name.trim()) errors.push(at + " is missing a name");
    else if (names.has(s.name)) errors.push(at + " duplicates name " + s.name);
    else names.add(s.name);
    if (s.code === "DC") dc = s;
    if (s.code !== "DC" && (typeof s.capital !== "string" || !s.capital.trim())) {
      errors.push(s.code + " is missing a capital");
    }
  });

  if (!dc) errors.push("District of Columbia entry is missing");
  else if (dc.capital !== null) errors.push("D.C. should have a null capital");
  EXPECTED_TERRITORIES.forEach(function (code) {
    if (!codes.has(code)) errors.push("missing territory " + code);
  });
  if (codes.size !== 56) errors.push("state/territory codes are not unique");

  const expectedFields = { 23: "senator", 29: "representative", 61: "governor", 62: "capital" };
  Object.keys(expectedFields).forEach(function (id) {
    if (!localQuestion || localQuestion[id] !== expectedFields[id]) {
      errors.push("LOCAL_QUESTION[" + id + "] should be " + expectedFields[id]);
    }
  });
  return errors;
}

function validateStateDefaults(defaults, states) {
  const errors = [];
  if (!defaults || typeof defaults !== "object" || Array.isArray(defaults)) {
    return ["STATE_DEFAULTS is not an object"];
  }
  const codes = {};
  states.forEach(function (s) { codes[s.code] = true; });
  Object.keys(defaults).forEach(function (code) {
    if (!codes[code]) errors.push("STATE_DEFAULTS has unknown state code " + code);
    const entry = defaults[code];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push("STATE_DEFAULTS[" + code + "] is not an object");
      return;
    }
    Object.keys(entry).forEach(function (field) {
      if (STATE_DEFAULT_FIELDS.indexOf(field) === -1) {
        errors.push("STATE_DEFAULTS[" + code + "] has unknown field " + field);
      }
    });
    STATE_DEFAULT_FIELDS.forEach(function (field) {
      if (typeof entry[field] !== "string" || !entry[field].trim()) {
        errors.push("STATE_DEFAULTS[" + code + "]." + field + " is missing or empty");
      }
    });
  });
  return errors;
}

function validateHtmlAssets() {
  const errors = [];
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const refs = [];
  const pattern = /(?:src|href)="(\.\/[^"#?]+)"/g;
  let match;
  while ((match = pattern.exec(html)) !== null) refs.push(match[1]);
  refs.forEach(function (ref) {
    const rel = ref.replace(/^\.\//, "");
    if (!rel || rel.endsWith("/")) return;
    if (!fs.existsSync(path.join(ROOT, rel))) errors.push("index.html references missing file: " + ref);
  });
  if (refs.indexOf("./questions.js") === -1) errors.push("index.html does not load questions.js");
  if (refs.indexOf("./state-data.js") === -1) errors.push("index.html does not load state-data.js");
  if (refs.indexOf("./study-tips.js") === -1) errors.push("index.html does not load study-tips.js");
  return errors;
}

function validateManifest() {
  const errors = [];
  const file = path.join(ROOT, "manifest.webmanifest");
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return ["manifest.webmanifest is not valid JSON: " + e.message];
  }
  if (!manifest.name || !manifest.short_name) errors.push("manifest is missing name or short_name");
  if (!manifest.start_url || !manifest.scope) errors.push("manifest is missing start_url or scope");
  if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
    errors.push("manifest has no icons");
  } else {
    manifest.icons.forEach(function (icon) {
      const rel = String(icon.src || "").replace(/^\.\//, "");
      if (!rel || !fs.existsSync(path.join(ROOT, rel))) errors.push("manifest icon is missing: " + icon.src);
      if (!icon.sizes || !icon.type) errors.push("manifest icon is missing sizes or type: " + icon.src);
    });
  }
  return errors;
}

function validateServiceWorker() {
  const errors = [];
  const file = path.join(ROOT, "sw.js");
  if (!fs.existsSync(file)) return ["sw.js is missing"];
  const source = fs.readFileSync(file, "utf8");
  const shell = source.match(/var SHELL = \[([\s\S]*?)\];/);
  if (!shell) return ["sw.js is missing the SHELL list"];
  const entries = [];
  const pattern = /"([^"]+)"/g;
  let match;
  while ((match = pattern.exec(shell[1])) !== null) entries.push(match[1]);
  entries.forEach(function (entry) {
    if (entry === "./") return;
    const rel = entry.replace(/^\.\//, "");
    if (!fs.existsSync(path.join(ROOT, rel))) errors.push("sw.js caches a missing file: " + entry);
  });
  return errors;
}

function validateScriptSyntax() {
  const errors = [];
  ["app.js", "sw.js", "questions.js", "questions-es.js", "questions-zh.js", "state-data.js", "translations.js", "study-tips.js"].forEach(function (file) {
    try {
      // Parse only; never executes the code.
      new Function(fs.readFileSync(path.join(ROOT, file), "utf8"));
    } catch (e) {
      errors.push(file + " has a syntax error: " + e.message);
    }
  });
  return errors;
}

function validateQuestionTranslations(questions, locales) {
  const errors = [];
  if (!locales || typeof locales !== "object") return ["question translations are missing"];
  ["es", "zh"].forEach(function (locale) {
    const rows = locales[locale];
    const at = locale + " translations";
    if (!Array.isArray(rows)) { errors.push(at + " are not an array"); return; }
    if (rows.length !== questions.length) errors.push(at + " expected " + questions.length + " entries, got " + rows.length);
    const texts = new Set();
    rows.forEach(function (entry, index) {
      const english = questions[index];
      const where = at + " [" + index + "]" + (english ? " (Q" + english.id + ")" : "");
      if (!Array.isArray(entry) || entry.length !== 2) { errors.push(where + " should be [question, answers]"); return; }
      const question = entry[0];
      const answers = entry[1];
      if (typeof question !== "string" || !question.trim()) errors.push(where + " is missing question text");
      else {
        if (/[\u2022\n\r]/.test(question)) errors.push(where + " contains a bullet or line break");
        const key = question.toLowerCase().replace(/\s+/g, " ").trim();
        if (texts.has(key)) errors.push(where + " duplicates another question");
        texts.add(key);
      }
      if (!Array.isArray(answers) || answers.length === 0) errors.push(where + " has no answers");
      else {
        if (english && answers.length !== english.answers.length) {
          errors.push(where + " has " + answers.length + " answers, expected " + english.answers.length + " to match the English original");
        }
        answers.forEach(function (answer, i) {
          if (typeof answer !== "string" || !answer.trim()) errors.push(where + " answer[" + i + "] is empty");
          else if (/[\u2022\n\r]/.test(answer)) errors.push(where + " answer[" + i + "] contains a bullet or line break");
          else if (answer.length > 400) errors.push(where + " answer[" + i + "] is too long");
        });
      }
    });
  });
  return errors;
}

function validateUiText(uiText) {
  const errors = [];
  if (!uiText || typeof uiText !== "object") return ["UI_TEXT is not an object"];
  ["en", "es", "zh"].forEach(function (locale) {
    if (!uiText[locale] || typeof uiText[locale] !== "object") errors.push("UI_TEXT." + locale + " is missing");
  });
  if (errors.length) return errors;
  const enKeys = Object.keys(uiText.en);
  if (enKeys.length < 80) errors.push("UI_TEXT.en has only " + enKeys.length + " keys");
  ["es", "zh"].forEach(function (locale) {
    enKeys.forEach(function (key) {
      const value = uiText[locale][key];
      if (typeof value !== "string" || !value.trim()) errors.push("UI_TEXT." + locale + "." + key + " is missing or empty");
    });
    Object.keys(uiText[locale]).forEach(function (key) {
      if (!(key in uiText.en)) errors.push("UI_TEXT." + locale + "." + key + " has no English original");
    });
  });
  return errors;
}

function validateStudyTips(tips, questions) {
  const errors = [];
  if (!tips || typeof tips !== "object" || Array.isArray(tips)) return ["STUDY_TIPS is not an object"];
  const ids = new Set(questions.map(function (q) { return q.id; }));
  const keys = Object.keys(tips);
  if (!keys.length) errors.push("STUDY_TIPS is empty");
  keys.forEach(function (key) {
    const id = Number(key);
    if (!Number.isInteger(id) || !ids.has(id)) {
      errors.push("STUDY_TIPS has unknown question id " + key);
      return;
    }
    const entry = tips[key];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push("STUDY_TIPS[" + key + "] is not an object");
      return;
    }
    ["en", "es", "zh"].forEach(function (locale) {
      const value = entry[locale];
      if (typeof value !== "string" || !value.trim()) {
        errors.push("STUDY_TIPS[" + key + "]." + locale + " is missing or empty");
      } else if (/[<>]/.test(value)) {
        errors.push("STUDY_TIPS[" + key + "]." + locale + " contains HTML");
      } else if (value.length > 400) {
        errors.push("STUDY_TIPS[" + key + "]." + locale + " is too long");
      }
    });
    Object.keys(entry).forEach(function (locale) {
      if (["en", "es", "zh"].indexOf(locale) === -1) errors.push("STUDY_TIPS[" + key + "] has unknown locale " + locale);
    });
  });
  return errors;
}

function validateStateText(states, stateText) {
  const errors = [];
  if (!stateText || typeof stateText !== "object") return ["STATE_TEXT is not an object"];
  const codes = {};
  states.forEach(function (st) { codes[st.code] = st; });
  ["es", "zh"].forEach(function (locale) {
    const map = stateText[locale];
    if (!map || typeof map !== "object") { errors.push("STATE_TEXT." + locale + " is missing"); return; }
    Object.keys(map).forEach(function (code) {
      if (!codes[code]) errors.push("STATE_TEXT." + locale + " has unknown state code " + code);
    });
    states.forEach(function (st) {
      const entry = map[st.code];
      if (!entry || typeof entry !== "object") { errors.push("STATE_TEXT." + locale + "." + st.code + " is missing"); return; }
      if (typeof entry.name !== "string" || !entry.name.trim()) errors.push("STATE_TEXT." + locale + "." + st.code + " is missing a name");
      if (st.code === "DC") {
        if (entry.capital !== null) errors.push("STATE_TEXT." + locale + ".DC capital should be null");
        if (typeof entry.note !== "string" || !entry.note.trim()) errors.push("STATE_TEXT." + locale + ".DC is missing its note");
      } else if (typeof entry.capital !== "string" || !entry.capital.trim()) {
        errors.push("STATE_TEXT." + locale + "." + st.code + " is missing a capital");
      }
    });
  });
  return errors;
}

function validateI18n() {
  const errors = [];
  let ui;
  let esRows;
  let zhRows;
  let bank;
  let local;
  let tips;
  try {
    ui = loadGlobals("translations.js", ["UI_TEXT", "CATEGORY_TEXT", "SUBCATEGORY_TEXT", "STATE_TEXT"]);
    esRows = loadGlobals("questions-es.js", ["QUESTIONS_ES"]).QUESTIONS_ES;
    zhRows = loadGlobals("questions-zh.js", ["QUESTIONS_ZH"]).QUESTIONS_ZH;
    bank = loadGlobals("questions.js", ["QUESTIONS"]).QUESTIONS;
    local = loadGlobals("state-data.js", ["STATES"]);
    tips = loadGlobals("study-tips.js", ["STUDY_TIPS"]).STUDY_TIPS;
  } catch (e) {
    return ["i18n files could not be loaded: " + e.message];
  }
  errors.push.apply(errors, validateUiText(ui.UI_TEXT));
  errors.push.apply(errors, validateQuestionTranslations(bank, { es: esRows, zh: zhRows }));
  errors.push.apply(errors, validateStateText(local.STATES, ui.STATE_TEXT));
  errors.push.apply(errors, validateStudyTips(tips, bank));

  const categories = new Set();
  const subcategories = new Set();
  bank.forEach(function (q) { categories.add(q.category); subcategories.add(q.subcategory); });
  ["es", "zh"].forEach(function (locale) {
    categories.forEach(function (name) {
      const value = ui.CATEGORY_TEXT[locale] && ui.CATEGORY_TEXT[locale][name];
      if (typeof value !== "string" || !value.trim()) errors.push("CATEGORY_TEXT." + locale + " is missing: " + name);
    });
    subcategories.forEach(function (name) {
      const value = ui.SUBCATEGORY_TEXT[locale] && ui.SUBCATEGORY_TEXT[locale][name];
      if (typeof value !== "string" || !value.trim()) errors.push("SUBCATEGORY_TEXT." + locale + " is missing: " + name);
    });
  });

  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
  const referenced = new Set();
  let match;
  const htmlPattern = /data-i18n(?:-html|-aria|-ph|-title)?="([^"]+)"/g;
  while ((match = htmlPattern.exec(html)) !== null) referenced.add(match[1]);
  const appPattern = /\bt\("([A-Za-z]+)"\)/g;
  while ((match = appPattern.exec(app)) !== null) referenced.add(match[1]);
  referenced.forEach(function (key) {
    if (!(key in ui.UI_TEXT.en)) errors.push("missing UI_TEXT.en key referenced by the page: " + key);
  });
  return errors;
}

function validateAll() {
  const bank = loadGlobals("questions.js", ["QUESTIONS"]);
  const local = loadGlobals("state-data.js", ["STATES", "LOCAL_QUESTION", "STATE_DEFAULTS"]);
  const questionErrors = validateQuestions(bank.QUESTIONS);
  const errors = [].concat(
    questionErrors,
    questionErrors.length ? [] : validateQuestionAudio(bank.QUESTIONS),
    validateStates(local.STATES, local.LOCAL_QUESTION),
    validateStateDefaults(local.STATE_DEFAULTS, local.STATES),
    validateHtmlAssets(),
    validateManifest(),
    validateServiceWorker(),
    validateScriptSyntax(),
    validateI18n()
  );
  if (errors.length) {
    throw new Error("Validation failed:\n- " + errors.join("\n- "));
  }
  return { questions: bank.QUESTIONS.length, states: local.STATES.length };
}

module.exports = {
  loadGlobals: loadGlobals,
  validateQuestions: validateQuestions,
  validateQuestionAudio: validateQuestionAudio,
  validateStates: validateStates,
  validateStateDefaults: validateStateDefaults,
  validateHtmlAssets: validateHtmlAssets,
  validateManifest: validateManifest,
  validateServiceWorker: validateServiceWorker,
  validateScriptSyntax: validateScriptSyntax,
  validateQuestionTranslations: validateQuestionTranslations,
  validateUiText: validateUiText,
  validateStudyTips: validateStudyTips,
  validateStateText: validateStateText,
  validateI18n: validateI18n,
  validateAll: validateAll
};

if (require.main === module) {
  try {
    const summary = validateAll();
    console.log("Validation passed: " + summary.questions + " questions, " + summary.states + " states/territories.");
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
