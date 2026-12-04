#!/usr/bin/env node
/**
 * Renders APPLICATION_ANSWERS.md to `Alle-AI_Verify_Frontier_Application.pdf` with headless Edge
 * or Chrome. The PDF is always built from the markdown, so the two cannot drift apart.
 *
 * Usage: node scripts/build-application-pdf.mjs [--docx]
 *   --docx also writes a Word copy (Windows with Microsoft Word only), for uploading to Google Docs.
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "APPLICATION_ANSWERS.md");
const OUT = path.join(ROOT, "Alle-AI_Verify_Frontier_Application.pdf");

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function inline(text) {
  const codes = [];
  let s = text.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(`<code>${esc(c)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = esc(s)
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/&lt;(https?:[^&\s]+)&gt;/g, '<a href="$1">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:])/g, '$1<a href="$2">$2</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

function toHtml(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;
  const cells = (row) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (/^---+$/.test(line.trim())) { out.push("<hr>"); i++; continue; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }
    if (line.startsWith("|") && lines[i + 1] && /^\|[\s:|-]+\|?$/.test(lines[i + 1].trim())) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].startsWith("|")) rows.push(cells(lines[i++]));
      out.push(
        `<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>` +
          rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("") +
          "</tbody></table>"
      );
      continue;
    }
    if (line.startsWith(">")) {
      const buf = [];
      while (i < lines.length && lines[i].startsWith(">")) buf.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote>${inline(buf.join(" "))}</blockquote>`);
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        const nested = /^\s{2,}/.test(lines[i]);
        const text = inline(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ""));
        if (nested && items.length) items[items.length - 1].sub.push(text);
        else items.push({ text, sub: [] });
        i++;
      }
      const tag = ordered ? "ol" : "ul";
      out.push(
        `<${tag}>` +
          items.map((it) => `<li>${it.text}${it.sub.length ? `<ul>${it.sub.map((x) => `<li>${x}</li>`).join("")}</ul>` : ""}</li>`).join("") +
          `</${tag}>`
      );
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\||>|---+$|\s*([-*]|\d+\.)\s+)/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("\n");
}

const md = fs.readFileSync(SRC, "utf8");
const open = (md.match(/\[TODO/g) || []).length;
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Alle-AI Verify — Prezenti Frontier Application</title>
<style>
@page { size: A4; margin: 16mm; }
body { font-family: "Segoe UI", Helvetica, Arial, sans-serif; color: #111827; font-size: 10.5pt; line-height: 1.5; }
h1 { font-size: 19pt; margin: 0 0 8px; } h2 { font-size: 14pt; margin: 20px 0 6px; border-bottom: 1px solid #d1d5db; padding-bottom: 3px; }
h3 { font-size: 11.5pt; margin: 16px 0 4px; } h3, h2 { break-after: avoid; }
table { border-collapse: collapse; width: 100%; margin: 8px 0; font-size: 9.5pt; } th, td { border: 1px solid #d1d5db; padding: 4px 7px; text-align: left; vertical-align: top; }
th { background: #f3f4f6; } tr { break-inside: avoid; }
code { font-family: Consolas, monospace; font-size: 9pt; background: #f3f4f6; padding: 0 3px; border-radius: 3px; overflow-wrap: anywhere; }
a { color: #1d4ed8; text-decoration: none; overflow-wrap: anywhere; } blockquote { margin: 8px 0; padding: 4px 12px; border-left: 3px solid #9ca3af; color: #374151; }
hr { border: 0; border-top: 1px solid #e5e7eb; margin: 14px 0; } li { margin: 2px 0; }
</style></head><body>${toHtml(md)}</body></html>`;

const tmp = path.join(os.tmpdir(), `alle-ai-application-${Date.now()}.html`);
fs.writeFileSync(tmp, html);

const browsers = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];
const browser = browsers.find((b) => fs.existsSync(b));
if (!browser) {
  console.error("No Edge or Chrome found to print the PDF.");
  process.exit(1);
}
execFileSync(browser, ["--headless", "--disable-gpu", "--no-pdf-header-footer", `--print-to-pdf=${OUT}`, pathToFileURL(tmp).href], {
  stdio: "ignore",
  timeout: 120_000,
});
console.log(`Wrote ${OUT} (${Math.round(fs.statSync(OUT).size / 1024)} KB)${open ? ` — WARNING: ${open} [TODO] marker(s) remain` : ""}`);

// --docx: also save a Word copy (for uploading to Google Docs). Needs Microsoft Word on Windows.
if (process.argv.includes("--docx")) {
  const DOCX = OUT.replace(/\.pdf$/, ".docx");
  const q = (p) => p.replace(/'/g, "''");
  const ps = `$w = New-Object -ComObject Word.Application; $w.Visible = $false; try { $d = $w.Documents.Open('${q(tmp)}'); $w.ActiveWindow.View.Type = 3; $d.SaveAs2('${q(DOCX)}', 16); $d.Close() } finally { $w.Quit() }`;
  execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], { stdio: "inherit", timeout: 180_000 });
  console.log(`Wrote ${DOCX} (${Math.round(fs.statSync(DOCX).size / 1024)} KB)`);
}
fs.rmSync(tmp, { force: true });
