import { LanguageRules } from "./types";

// live sets. prompt.ts keeps using them with .has(), and applyLanguageRules() refills them in place.
export const HASH = new Set<string>();
export const DASH = new Set<string>();
export const NO_COMMENT = new Set<string>();
export const SEMI_LANGS = new Set<string>();

// built-in defaults.
export const DEFAULT_RULES: LanguageRules = {
  hash: [
    "python",
    "ruby",
    "shellscript",
    "bash",
    "yaml",
    "toml",
    "dockerfile",
    "makefile",
    "perl",
    "r",
    "powershell",
    "properties",
    "dotenv",
    "elixir",
  ],
  dash: ["sql", "lua", "haskell", "plsql", "ada", "elm"],
  noComment: ["json", "markdown", "plaintext", "csv"],
  semi: [
    "javascript",
    "typescript",
    "javascriptreact",
    "typescriptreact",
    "java",
    "c",
    "cpp",
    "csharp",
    "php",
    "rust",
    "dart",
    "kotlin",
  ],
};

function refill(target: Set<string>, base: string[], extra: string[]) {
  target.clear();
  for (const id of [...base, ...extra]) target.add(id.toLowerCase());
}

export function applyLanguageRules(extra: LanguageRules) {
  refill(HASH, DEFAULT_RULES.hash, extra.hash);
  refill(DASH, DEFAULT_RULES.dash, extra.dash);
  refill(NO_COMMENT, DEFAULT_RULES.noComment, extra.noComment);
  refill(SEMI_LANGS, DEFAULT_RULES.semi, extra.semi);
}

applyLanguageRules({ hash: [], dash: [], noComment: [], semi: [] });
