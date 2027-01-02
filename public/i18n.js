/* Winear.me languages (Dec 2026)
   English is written in index.html. For the other languages this script translates the page as it is
   shown: every text, placeholder, aria-label and title, and every alert/confirm/prompt, is looked up in
   /i18n/<lang>.json (made by tools/i18n/build.js from tools/i18n/<lang>.tsv).
   - Exact texts: "s" = { English: translation }.
   - Texts with changing parts: "p" = [[English pattern with {0},{1}…, translation], …].
   Elements with translate="no" (and the Administrator page) stay in English.
   Language: ?lang=xx in the address, else the visitor's choice (localStorage winear.lang), else the
   browser language, else English. Choosing a language reloads the page. */
(function () {
  "use strict";
  var LANGS = [["en", "English", "EN"], ["el", "Ελληνικά", "EL"], ["de", "Deutsch", "DE"], ["fr", "Français", "FR"], ["it", "Italiano", "IT"],
    ["es", "Español", "ES"], ["pl", "Polski", "PL"], ["ru", "Русский", "RU"], ["ja", "日本語", "JA"], ["zh", "中文", "ZH"]];
  var LOCALE = { en: "en-GB", el: "el-GR", de: "de-DE", fr: "fr-FR", it: "it-IT", es: "es-ES", pl: "pl-PL", ru: "ru-RU", ja: "ja-JP", zh: "zh-CN" };
  var VER = "20270102d";
  var codes = LANGS.map(function (l) { return l[0]; });
  function ok(c) { c = String(c || "").toLowerCase().slice(0, 2); return codes.indexOf(c) >= 0 ? c : ""; }
  function store(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function read(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }

  var qs = /[?&]lang=([a-z]{2})/i.exec(location.search), lang = ok(qs && qs[1]);
  if (lang) store("winear.lang", lang);
  if (!lang) lang = ok(read("winear.lang"));
  if (!lang) { var nl = navigator.languages || [navigator.language]; for (var i = 0; i < nl.length && !lang; i++) lang = ok(nl[i]); }
  if (!lang) lang = "en";
  document.documentElement.lang = lang;

  var W = window.WL = {
    lang: lang, langs: LANGS, locale: LOCALE[lang],
    name: function (c) { for (var i = 0; i < LANGS.length; i++) if (LANGS[i][0] === c) return LANGS[i][1]; return c; },
    englishName: { en: "English", el: "Greek", de: "German", fr: "French", it: "Italian", es: "Spanish", pl: "Polish", ru: "Russian", ja: "Japanese", zh: "Chinese (Simplified)" },
    set: function (c) { c = ok(c) || "en"; store("winear.lang", c); var u = new URL(location.href); u.searchParams.delete("lang"); location.replace(u.toString()); },
    t: function (s) { return s; }
  };

  /* ---------- dates in the chosen language (code that passes no locale gets this one) ---------- */
  if (lang !== "en") {
    ["toLocaleDateString", "toLocaleTimeString", "toLocaleString"].forEach(function (f) {
      var o = Date.prototype[f];
      Date.prototype[f] = function (loc, opt) { return o.call(this, loc === undefined || loc === "en" || loc === "en-GB" ? LOCALE[lang] : loc, opt); };
    });
  }
  if (lang !== "en" && window.Intl && Intl.DateTimeFormat) {
    var DTF = Intl.DateTimeFormat;
    var NDTF = function (loc, opt) { return new DTF(loc === undefined || loc === "en" ? LOCALE[lang] : loc, opt); };
    NDTF.prototype = DTF.prototype; NDTF.supportedLocalesOf = DTF.supportedLocalesOf.bind(DTF);
    try { Intl.DateTimeFormat = NDTF; } catch (e) {}
  }
  if (lang === "en") return;

  /* ---------- dictionary: saved copy on this browser, else download it (blocking, so nothing shows in English first) ---------- */
  var D = null, key = "winear.i18n." + lang;
  try { var c = JSON.parse(read(key) || "null"); if (c && c.v === VER) D = c; } catch (e) {}
  if (!D) {
    try {
      var x = new XMLHttpRequest(); x.open("GET", "/i18n/" + lang + ".json?v=" + VER, false); x.send();
      if (x.status === 200) { D = JSON.parse(x.responseText); D.v = VER; store(key, JSON.stringify(D)); }
    } catch (e) {}
  }
  if (!D) return;
  var S = D.s || {}, P = [];
  (D.p || []).forEach(function (pt) {
    var src = pt[0], parts = src.split(/\{(\d+)\}/), re = "^", lits = "", idx = [];
    for (var i = 0; i < parts.length; i++) {
      if (i % 2) { idx.push(+parts[i]); re += "(.*?)"; }
      else { re += parts[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); lits += parts[i]; }
    }
    var letters = lits.replace(/[^A-Za-z]/g, "").length;
    // short patterns ("in {0}", "{0} days") only match numbers and short words, never long names
    P.push({ re: new RegExp(re + "$"), idx: idx, to: pt[1], need: parts.filter(function (p, i) { return !(i % 2) && p.trim(); }).sort(function (a, b) { return b.length - a.length; })[0] || "", strict: letters < 10, len: lits.length });
  });
  P.sort(function (a, b) { return b.len - a.len; });

  var cache = new Map();
  function core(t, depth) {
    depth = depth || 0;
    if (Object.prototype.hasOwnProperty.call(S, t)) return S[t];
    if (depth > 2) return null;
    for (var i = 0; i < P.length; i++) {
      var p = P[i];
      if (p.need && t.indexOf(p.need) < 0) continue;
      var m = p.re.exec(t);
      if (!m) continue;
      var bad = false, vals = {};
      for (var j = 0; j < p.idx.length; j++) {
        var v = m[j + 1];
        if (p.strict && v.length > 24) { bad = true; break; }
        var vt = v.trim(), vr = vt && /[A-Za-z]/.test(vt) ? core(vt, depth + 1) : null;
        vals[p.idx[j]] = vr != null ? v.replace(vt, vr) : v;
      }
      if (bad) continue;
      return p.to.replace(/\{(\d+)\}/g, function (_, n) { return vals[n] != null ? vals[n] : ""; });
    }
    // "Done!" when only "Done" is listed, "Hello," when only "Hello" is…
    var m2 = /^(.*?[A-Za-z)])([.!?:,;…]+)$/.exec(t);
    if (m2 && Object.prototype.hasOwnProperty.call(S, m2[1])) return S[m2[1]] + (/^(ja|zh)$/.test(lang) ? m2[2].replace(/!/g, "！").replace(/\?/g, "？").replace(/:/g, "：").replace(/,/g, "，") : m2[2]);
    return null;
  }
  function tr(s) {
    if (s == null) return s;
    var str = String(s);
    if (!/[A-Za-z]/.test(str)) return str;
    if (cache.has(str)) return cache.get(str);
    var lead = /^\s*/.exec(str)[0], tail = /\s*$/.exec(str)[0], t = str.trim().replace(/\s+/g, " "), r = core(t), out = str;
    if (r != null) out = lead + r + tail;
    else if (str.indexOf("\n") >= 0) out = str.split("\n").map(function (l) { var q = core(l.trim().replace(/\s+/g, " ")); return q != null ? l.replace(l.trim(), q) : l; }).join("\n");
    if (cache.size > 5000) cache.clear();
    cache.set(str, out);
    return out;
  }
  W.t = tr;

  /* ---------- page ---------- */
  var ATTRS = ["placeholder", "aria-label", "title", "alt", "data-tip"];
  var SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, NOSCRIPT: 1, CODE: 1, PRE: 1 };
  var done = new WeakMap(); // node -> text we wrote
  function blocked(el) {
    for (var e = el; e && e.nodeType === 1; e = e.parentElement) {
      if (SKIP[e.tagName] || e.isContentEditable) return true;
      var a = e.getAttribute("translate"); if (a === "no") return true; if (a === "yes") return false;
      if (e.id === "adminPage") return true;
    }
    return false;
  }
  function doText(n) {
    var v = n.data; if (done.get(n) === v || !/[A-Za-z]/.test(v)) return;
    if (blocked(n.parentElement)) return;
    var r = tr(v); done.set(n, r); if (r !== v) n.data = r;
  }
  function doAttrs(el) {
    if (blocked(el.tagName === "TEXTAREA" ? el.parentElement : el)) return; // a text box: its hint, never what is typed in it
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i], v = el.getAttribute(a);
      if (v && /[A-Za-z]/.test(v)) { var r = tr(v); if (r !== v) el.setAttribute(a, r); }
    }
    if (el.tagName === "INPUT" && /^(button|submit|reset)$/i.test(el.type) && el.value) { var r2 = tr(el.value); if (r2 !== el.value) el.value = r2; }
  }
  function walk(root) {
    if (root.nodeType === 3) { doText(root); return; }
    if (root.nodeType !== 1 || SKIP[root.tagName]) return;
    if (blocked(root)) return;
    doAttrs(root);
    var tw = document.createTreeWalker(root, 5, null), n;
    while ((n = tw.nextNode())) { if (n.nodeType === 3) doText(n); else if (SKIP[n.tagName] && n.tagName !== "TEXTAREA") continue; else doAttrs(n); }
  }
  var mo = new MutationObserver(function (list) {
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (m.type === "childList") for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j]);
      else if (m.type === "characterData") doText(m.target);
      else if (m.type === "attributes" && m.target.nodeType === 1) { var v = m.target.getAttribute(m.attributeName); if (v && !blocked(m.target)) { var r = tr(v); if (r !== v) m.target.setAttribute(m.attributeName, r); } }
    }
  });
  // started from <head>: nodes the browser adds while reading the page arrive as mutations too
  walk(document.documentElement);
  mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  document.addEventListener("DOMContentLoaded", function () { walk(document.body); });

  /* ---------- pop-up messages ---------- */
  var A = window.alert, C = window.confirm, Pr = window.prompt;
  window.alert = function (m) { return A.call(window, tr(m)); };
  window.confirm = function (m) { return C.call(window, tr(m)); };
  window.prompt = function (m, d) { return Pr.call(window, tr(m), d); };
})();
