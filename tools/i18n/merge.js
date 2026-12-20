// chunks/*.tsv (id, el, de, fr, it, es, pl, ru, ja, zh) → <lang>.tsv
const fs = require("fs"), path = require("path");
const LANGS = ["el", "de", "fr", "it", "es", "pl", "ru", "ja", "zh"];
const out = Object.fromEntries(LANGS.map(l => [l, new Map()]));
const dir = path.join(__dirname, "chunks");
for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".tsv")).sort()) {
  fs.readFileSync(path.join(dir, f), "utf8").split("\n").forEach((line, n) => {
    if (!line.trim()) return;
    const c = line.split("\t");
    if (c.length !== 10) { console.log(f + ":" + (n + 1) + " has " + c.length + " columns"); return; }
    LANGS.forEach((l, i) => { const t = c[i + 1].trim(); if (t) out[l].set(+c[0], t); });
  });
}
for (const l of LANGS) fs.writeFileSync(path.join(__dirname, l + ".tsv"), [...out[l]].sort((a, b) => a[0] - b[0]).map(r => r.join("\t")).join("\n") + "\n");
console.log("merged", out.el.size);
