// Make tools/i18n/en.tsv: the English texts to translate (id <TAB> text).
// Existing ids keep their number; new texts are added at the end; texts no longer on the site are dropped.
// Run: node extract.js ../../public/index.html catalog.json && node catalog.js
const fs = require("fs");
const c = require("./catalog.json"), L = require("./catalog-lines.json");
// line ranges of Administrator-only code (stays English): find them again if index.html changes a lot
const ADMIN_MARKERS = ["/* ---------- admin ---------- */", "/* ---------- admin page: winery requests and owners", "/* ---------- admin page: Gold requests and members", "/* ---------- Administrator \"View as\"", "/* ---------- administrator: announce and manage tours", "/* ---------- Administrator page → Users", "/* ---------- admin page: restaurants"];
const src = fs.readFileSync(__dirname + "/../../public/index.html", "utf8").split("\n");
const ADMIN = ADMIN_MARKERS.map(m => { const a = src.findIndex(l => l.includes(m)); if (a < 0) throw new Error("marker not found: " + m); let b = a + 1; while (b < src.length && !/^\/\* (-{5,}|={5,})/.test(src[b])) b++; return [a + 1, b + 1]; });
const adminOnly = k => (L[k] || []).length && L[k].every(l => ADMIN.some(([a, b]) => l >= a && l < b));
const DROP = new Set(fs.readFileSync(__dirname + "/skip.txt", "utf8").split("\n").map(s => s.trim()).filter(Boolean));
const noise = k => DROP.has(k) || /^[A-Z]{2,3}$/.test(k) || /^[A-Za-z_]+\/[A-Za-z_\/]+$/.test(k) || /^&/.test(k) || /^\(prefers/.test(k)
  || (/^[a-z0-9-]+$/.test(k) && k.length < 14 && /-|\d/.test(k)) || /^[A-Z][a-zA-Z]*Error$/.test(k) || /^ABCDEF/.test(k) || /^[a-z]+\/[a-z+.-]+$/.test(k)
  || (/^\{?\d/.test(k) && !/[a-z]{3}/i.test(k)) || /^(https?|www\.)/.test(k) || /\.json\?v=/.test(k) || /^\[data-|^\[|^style=|^class=|^aria-|^input\[|^linear-gradient|^hsl\(/.test(k)
  || /\\p\{L\}|\?$/.test(k) && /^[a-z\[\]\\{}?-]+$/.test(k) || /@/.test(k) && !/\s/.test(k);
const extra = fs.readFileSync(__dirname + "/extra.txt", "utf8").split("\n").map(s => s.trim()).filter(s => s && !s.startsWith("#"));
const keep = [...new Set([...Object.keys(c.strings), ...Object.keys(c.patterns)].filter(k => !noise(k) && !adminOnly(k)).concat(extra))];
const old = fs.existsSync(__dirname + "/en.tsv") ? fs.readFileSync(__dirname + "/en.tsv", "utf8").split("\n").filter(Boolean).map(l => l.split("\t")) : [];
const ids = new Map(old.map(([i, t]) => [t, +i]));
let next = old.reduce((m, [i]) => Math.max(m, +i + 1), 0);
const rows = keep.map(t => [ids.has(t) ? ids.get(t) : next++, t]).sort((a, b) => a[0] - b[0]);
fs.writeFileSync(__dirname + "/en.tsv", rows.map(r => r.join("\t")).join("\n") + "\n");
console.log("texts", rows.length, "new", rows.filter(r => !ids.has(r[1])).length, "admin-only skipped", [...Object.keys(c.strings), ...Object.keys(c.patterns)].filter(adminOnly).length);
