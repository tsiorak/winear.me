// Extract English UI strings from public/index.html.
// Output: catalog.json = { strings: {text: count}, patterns: {pattern: count} }
// Patterns use {0},{1}… for ${…} parts of template literals.
const fs = require("fs");
const acorn = require("acorn");
const { Parser } = require("htmlparser2");

const src = fs.readFileSync(process.argv[2], "utf8");
const strings = new Map(), patterns = new Map(), where = new Map();
let BASE = 0;
const S = "\u0001"; // sentinel for ${}
const ATTRS = new Set(["placeholder", "aria-label", "title", "alt", "label", "value"]);

function hasWords(t) { return /[A-Za-z]{2,}/.test(t.replace(new RegExp(S + "\\d*" + S, "g"), "")); }
function looksLikeCode(t) {
  const s = t.trim();
  if (!s) return true;
  if (/^[a-z][a-zA-Z0-9_]*$/.test(s) && s.length < 25 && !/^(yes|no|or|and|from|to|by|at|on|off|free|new|open|closed|close|cancel|save|edit|delete|done|back|next|send|share|more|less|map|wines|events|story|news|tours|filters|stats|team|inbox|hours|photos|location|details|gallery|search|today|tomorrow|now|all|none)$/.test(s)) return true; // identifiers
  if (/^(https?:|mailto:|tel:|data:|#|\.|\/)/.test(s)) return true;
  if (/^[\w-]+(\.[\w-]+)+$/.test(s) && !/\s/.test(s)) return true; // a.b.c
  if (/^[#.\[]?[a-z-]+[\[\]=:#.\w"'\s,>()-]*$/.test(s) && /[\[\]#=>]/.test(s)) return true; // selectors
  if (/^[a-z-]+:\s*[^;]+;/.test(s)) return true; // css
  if (/^(M|m)[\d .,-]+/.test(s)) return true; // svg path
  if (/^[\d\s.,:%+-]+$/.test(s)) return true;
  if (/^[a-z]+(\s[a-z]+)*$/.test(s) && /\b(btn|pri|row|note|chk|grid|full|sp|lbl)\b/.test(s)) return true; // class lists
  return false;
}
function norm(t) { return t.replace(/\s+/g, " ").trim(); }
let LINE=0; const lines=new Map();
function add(text, kind) {
  const t = norm(text);
  if (!t || !hasWords(t) || looksLikeCode(t)) return;
  if (t.includes(S)) {
    let i = 0; const p = t.replace(new RegExp(S + "\\d*" + S, "g"), () => "{" + (i++) + "}");
    if (/^(\{\d+\}\s*)+$/.test(p)) return;
    patterns.set(p, (patterns.get(p) || 0) + 1); (lines.get(p)||lines.set(p,[]).get(p)).push(LINE);
  } else { strings.set(t, (strings.get(t) || 0) + 1); (lines.get(t)||lines.set(t,[]).get(t)).push(LINE); }
}
function htmlish(t) { return /<[a-zA-Z\/!]/.test(t); }
function scanHtml(frag) {
  let buf = ""; const flush = () => { if (buf) add(buf, "text"); buf = ""; };
  const p = new Parser({
    onattribute(name, value) { if (ATTRS.has(name)) add(value, "attr"); },
    ontext(t) { buf += t; },
    onopentag() { flush(); }, onclosetag() { flush(); }, onend() { flush(); },
  }, { decodeEntities: true, recognizeSelfClosing: true });
  p.write(frag); p.end(); flush();
}
function scanJs(code) {
  let ast;
  try { ast = acorn.parse(code, { ecmaVersion: "latest", sourceType: "script", allowReturnOutsideFunction: true }); }
  catch (e) { console.error("parse error", e.message); return; }
  const lineOf = (pos) => { let l = 1; for (let i = 0; i < pos; i++) if (code.charCodeAt(i) === 10) l++; return l; };
  const lineIdx=[0]; for(let i=0;i<code.length;i++) if(code.charCodeAt(i)===10) lineIdx.push(i+1);
  const ln=(pos)=>{let lo=0,hi=lineIdx.length-1;while(lo<hi){const m=(lo+hi+1)>>1;if(lineIdx[m]<=pos)lo=m;else hi=m-1;}return lo+1+BASE;};
  function flat(n, out) {
    if (n.type === "BinaryExpression" && n.operator === "+") { flat(n.left, out); flat(n.right, out); }
    else out.push(n);
    return out;
  }
  (function walk(n, parent) {
    if (!n || typeof n.type !== "string") return;
    if (n.start!=null) LINE=ln(n.start);
    if (n.type === "BinaryExpression" && n.operator === "+" && !(parent && parent.type === "BinaryExpression" && parent.operator === "+")) {
      const parts = flat(n, []);
      const hasStr = parts.some(x => (x.type === "Literal" && typeof x.value === "string") || x.type === "TemplateLiteral");
      if (hasStr) {
        let s = "", k = 0; const rest = [];
        for (const x of parts) {
          if (x.type === "Literal" && typeof x.value === "string") s += x.value;
          else if (x.type === "TemplateLiteral") { x.quasis.forEach((q, i) => { s += q.value.cooked ?? q.value.raw; if (i < x.expressions.length) { s += S + (k++) + S; rest.push(x.expressions[i]); } }); }
          else { s += S + (k++) + S; rest.push(x); }
        }
        if (htmlish(s)) scanHtml(s); else add(s, "cat");
        rest.forEach(x => walk(x, n));
        return;
      }
    }
    if (n.type === "Literal" && typeof n.value === "string") {
      // skip object keys, import names, property access
      if (parent && parent.type === "Property" && parent.key === n) return;
      const v = n.value;
      if (htmlish(v)) scanHtml(v); else add(v, "js");
    } else if (n.type === "TemplateLiteral") {
      if (parent && parent.type === "TaggedTemplateExpression") return;
      let s = "";
      n.quasis.forEach((q, i) => { s += q.value.cooked ?? q.value.raw; if (i < n.expressions.length) s += S + i + S; });
      if (htmlish(s)) scanHtml(s); else add(s, "tpl");
    }
    for (const k in n) {
      if (k === "parent") continue;
      const c = n[k];
      if (Array.isArray(c)) c.forEach(x => walk(x, n)); else if (c && typeof c.type === "string") walk(c, n);
    }
  })(ast, null);
}

// split html vs scripts
const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
let last = 0, m, html = "";
while ((m = scriptRe.exec(src))) {
  html += src.slice(last, m.index);
  if (!/src=/.test(m[1]) && !/type="application\/ld\+json"/.test(m[1])) { BASE = src.slice(0, m.index + m[0].indexOf(">") + 1).split("\n").length - 1; scanJs(m[2]); }
  last = m.index + m[0].length;
}
html += src.slice(last);
html = html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<svg[\s\S]*?<\/svg>/gi, m => (m.match(/aria-label="[^"]*"/g) || []).map(a => `<i ${a}></i>`).join(""));
scanHtml(html);
fs.writeFileSync(process.argv[3].replace(".json","-lines.json"), JSON.stringify(Object.fromEntries(lines)));
const out = { strings: Object.fromEntries([...strings].sort()), patterns: Object.fromEntries([...patterns].sort()) };
fs.writeFileSync(process.argv[3], JSON.stringify(out, null, 1));
console.log("strings", strings.size, "patterns", patterns.size,
  "words", [...strings.keys()].concat([...patterns.keys()]).join(" ").split(/\s+/).length);
