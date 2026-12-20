// Build public/i18n/<lang>.json from en.tsv + <lang>.tsv (id <TAB> translation).
// Checks that every {0},{1}… in the English text is also in the translation.
// node build.js            → all languages
// node build.js --pseudo   → writes a test dictionary (⟦English⟧) as "el" to find texts that are not translated
const fs = require("fs"), path = require("path");
const LANGS = ["el", "de", "fr", "it", "es", "pl", "ru", "ja", "zh"];
const en = new Map(fs.readFileSync(path.join(__dirname, "en.tsv"), "utf8").split("\n").filter(Boolean).map(l => { const i = l.indexOf("\t"); return [+l.slice(0, i), l.slice(i + 1)]; }));
const out = path.join(__dirname, "../../public/i18n");
fs.mkdirSync(out, { recursive: true });
const ph = s => (s.match(/\{\d+\}/g) || []).sort().join(",");
function build(lang, tr) {
  const s = {}, p = [], probs = [];
  for (const [id, text] of en) {
    let t = tr.get(id);
    if (t == null || t === "") continue;
    t = t.replace(/\\n/g, "\n");
    const isP = /\{\d+\}/.test(text);
    if (isP && ph(text) !== ph(t)) {
      // a translation may leave out a part that is only an English plural "s" ({n} right after a letter)
      const need = (text.match(/\{\d+\}/g) || []).filter(x => !new RegExp("[A-Za-z]\\" + x.replace("}", "\\}")).test(text));
      if (need.some(x => !t.includes(x)) || (t.match(/\{\d+\}/g) || []).some(x => !text.includes(x))) { probs.push(id + ": " + text + " → " + t); continue; }
    }
    if (isP) p.push([text, t]); else s[text] = t;
  }
  fs.writeFileSync(path.join(out, lang + ".json"), JSON.stringify({ s, p }));
  const missing = [...en.keys()].filter(id => !tr.get(id));
  console.log(lang, "texts", Object.keys(s).length, "patterns", p.length, "missing", missing.length, probs.length ? "\n  placeholder problems:\n  " + probs.join("\n  ") : "");
  return missing;
}
if (process.argv[2] === "--pseudo") {
  build("el", new Map([...en].map(([id, t]) => [id, "⟦" + t + "⟧"])));
} else {
  for (const lang of LANGS) {
    const f = path.join(__dirname, lang + ".tsv");
    if (!fs.existsSync(f)) { console.log(lang, "no file yet"); continue; }
    const tr = new Map(fs.readFileSync(f, "utf8").split("\n").filter(l => l.includes("\t")).map(l => { const i = l.indexOf("\t"); return [+l.slice(0, i), l.slice(i + 1)]; }));
    build(lang, tr);
  }
}
