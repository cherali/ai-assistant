import { DASH, HASH, NO_COMMENT } from "../shared/languages";
import { DEFAULT_PROMPT } from "../shared/types";

// prose formats: continued as text, so they get no code instructions.
const TEXT_LANGS = new Set([
  "plaintext",
  "markdown",
  "latex",
  "tex",
  "restructuredtext",
  "asciidoc",
  "text",
  "log",
]);
const CSS_LIKE = new Set(["css", "scss", "less"]);
const MARKUP = new Set(["html", "xml", "xsl", "vue", "svelte"]);

// used when VS Code reports "plaintext" for a file that has a known extension.
const EXT_LANG: Record<string, string> = {
  py: "python",
  rb: "ruby",
  sh: "shellscript",
  bash: "shellscript",
  ps1: "powershell",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascriptreact",
  ts: "typescript",
  mts: "typescript",
  tsx: "typescriptreact",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  hpp: "cpp",
  cs: "csharp",
  go: "go",
  rs: "rust",
  php: "php",
  kt: "kotlin",
  dart: "dart",
  swift: "swift",
  lua: "lua",
  sql: "sql",
  hs: "haskell",
  css: "css",
  scss: "scss",
  less: "less",
  html: "html",
  htm: "html",
  xml: "xml",
  vue: "vue",
  svelte: "svelte",
  json: "json",
  md: "markdown",
  r: "r",
  pl: "perl",
};

export function resolveLanguage(languageId: string, fileName: string): string {
  if (languageId !== "plaintext") return languageId;
  const base = fileName.split(/[\\/]/).pop() ?? "";
  if (!base.includes(".")) return "plaintext";
  return EXT_LANG[base.split(".").pop()!.toLowerCase()] ?? "plaintext";
}

// the instructions as comments in the file's own syntax, or '' for text files.
export function instructionHeader(prompt: string, languageId: string, fileName: string): string {
  const lang = resolveLanguage(languageId, fileName);
  if (TEXT_LANGS.has(lang) || NO_COMMENT.has(lang)) return "";
  const text = (prompt.trim() || DEFAULT_PROMPT)
    .slice(0, 1000)
    .replace(/\*\//g, "* /")
    .replace(/-->/g, "-- >");
  const lines = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  if (!lines.length) return "";
  if (HASH.has(lang)) return lines.map(l => "# " + l).join("\n") + "\n";
  if (DASH.has(lang)) return lines.map(l => "-- " + l).join("\n") + "\n";
  if (CSS_LIKE.has(lang)) return "/* " + lines.join(" ") + " */\n";
  if (MARKUP.has(lang)) return "<!-- " + lines.join(" ") + " -->\n";
  return lines.map(l => "// " + l).join("\n") + "\n";
}
