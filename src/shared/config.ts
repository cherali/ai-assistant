import {
  ChatSettings,
  DEFAULT_CHAT,
  DEFAULT_SETTINGS,
  LanguageRules,
  ResourceMode,
  SearchEngine,
  Settings,
} from "./types";
// some models support 1M tokens or more, so the limit is generous.
export const MIN_CONTEXT = 512;
export const MAX_CONTEXT = 4194304;

const LANG_KEYS = ["hash", "dash", "noComment", "semi"] as const;
const SEARCH_ENGINES: readonly SearchEngine[] = [
  "duckduckgo",
  "bing",
  "google",
  "searxng",
  "brave",
  "tavily",
  "deepseek",
  "bocha",
];

// accepts ["rust","zig"] or "rust, zig". Keeps lower-case, valid, unique ids.
function toIdList(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : String(v ?? "").split(/[,\s]+/);
  return [
    ...new Set(
      raw.map(x => String(x).trim().toLowerCase()).filter(x => /^[a-z0-9_.+-]{1,40}$/.test(x)),
    ),
  ];
}

// step 1: small validators. Invalid values keep the previous value and add a human-readable warning.
function readNumber(
  r: Record<string, unknown>,
  key: string,
  label: string,
  cur: number,
  min: number,
  max: number,
  int: boolean,
  warnings: string[],
): number {
  if (r[key] === undefined) return cur;
  const n = Number(r[key]);
  if (!Number.isFinite(n)) {
    warnings.push(`"${label}" is not a number. Kept ${cur}.`);
    return cur;
  }
  let c = Math.min(max, Math.max(min, n));
  if (int) c = Math.round(c);
  if (c !== n) warnings.push(`"${label}" must be between ${min} and ${max}. Using ${c}.`);
  return c;
}

function readBool(
  r: Record<string, unknown>,
  key: string,
  label: string,
  cur: boolean,
  warnings: string[],
): boolean {
  if (r[key] === undefined) return cur;
  if (typeof r[key] === "boolean") return r[key] as boolean;
  warnings.push(`"${label}" must be true or false. Kept ${cur}.`);
  return cur;
}

// step 2: validate the chat block.
export function normalizeChat(
  raw: unknown,
  base: ChatSettings = DEFAULT_CHAT,
  warnings: string[] = [],
): ChatSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: ChatSettings = { ...base };

  for (const k of Object.keys(r)) {
    if (!(k in DEFAULT_CHAT)) warnings.push(`Ignored unknown chat setting "${k}".`);
  }
  for (const k of ["url", "port", "model"] as const) {
    if (r[k] !== undefined) out[k] = String(r[k] ?? "").trim();
  }

  if (r.quantization !== undefined) {
    const v = String(r.quantization ?? "").trim();
    if (/^[A-Za-z0-9_]{1,16}$/.test(v)) out.quantization = v;
    else warnings.push(`"chat.quantization" looks wrong. Kept "${out.quantization}".`);
  }

  if (r.systemPrompt !== undefined) {
    const t = String(r.systemPrompt ?? "");
    out.systemPrompt = t.slice(0, 4000);
    if (t.length > 4000) warnings.push('"chat.systemPrompt" was cut to 4000 characters.');
  }

  // ================= web search
  if (r.searchEngine !== undefined) {
    const v = String(r.searchEngine ?? "")
      .trim()
      .toLowerCase() as SearchEngine;
    if (SEARCH_ENGINES.includes(v)) out.searchEngine = v;
    else
      warnings.push(
        `"chat.searchEngine" must be ${SEARCH_ENGINES.join(", ")}. Kept "${out.searchEngine}".`,
      );
  }
  if (r.searchUrl !== undefined) {
    const t = String(r.searchUrl ?? "").trim();
    out.searchUrl = t.slice(0, 300);
    if (t.length > 300) warnings.push('"chat.searchUrl" was cut to 300 characters.');
  }
  if (r.searchKey !== undefined) {
    const t = String(r.searchKey ?? "").trim();
    out.searchKey = t.slice(0, 300);
    if (t.length > 300) warnings.push('"chat.searchKey" was cut to 300 characters.');
  }
  if (r.searchProxy !== undefined) {
    out.searchProxy = String(r.searchProxy ?? "")
      .trim()
      .slice(0, 300);
  }

  out.searchResults = readNumber(
    r,
    "searchResults",
    "chat.searchResults",
    out.searchResults,
    1,
    10,
    true,
    warnings,
  );
  out.searchTimeout = readNumber(
    r,
    "searchTimeout",
    "chat.searchTimeout",
    out.searchTimeout,
    3,
    60,
    true,
    warnings,
  );
  // ----------------------

  out.enabled = readBool(r, "enabled", "chat.enabled", out.enabled, warnings);
  out.sameServer = readBool(r, "sameServer", "chat.sameServer", out.sameServer, warnings);
  out.includeFile = readBool(r, "includeFile", "chat.includeFile", out.includeFile, warnings);
  out.includeSelection = readBool(
    r,
    "includeSelection",
    "chat.includeSelection",
    out.includeSelection,
    warnings,
  );
  out.saveHistory = readBool(r, "saveHistory", "chat.saveHistory", out.saveHistory, warnings);
  out.temperature = readNumber(
    r,
    "temperature",
    "chat.temperature",
    out.temperature,
    0,
    1,
    false,
    warnings,
  );
  out.maxTokens = readNumber(
    r,
    "maxTokens",
    "chat.maxTokens",
    out.maxTokens,
    16,
    8192,
    true,
    warnings,
  );
  out.contextSize = readNumber(
    r,
    "contextSize",
    "chat.contextSize",
    out.contextSize,
    MIN_CONTEXT,
    MAX_CONTEXT,
    true,
    warnings,
  );
  out.historyLimit = readNumber(
    r,
    "historyLimit",
    "chat.historyLimit",
    out.historyLimit,
    0,
    100,
    true,
    warnings,
  );
  out.gpu = readNumber(r, "gpu", "chat.gpu", out.gpu, -1, 64, true, warnings);
  return out;
}

// step 3: validate and clamp any settings object (from the form, the JSON tab or stored data).
export function normalizeSettings(
  raw: unknown,
  base: Settings = DEFAULT_SETTINGS,
  warnings: string[] = [],
): Settings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Settings = { ...base, chat: { ...base.chat }, languages: { ...base.languages } };

  for (const k of ["url", "port", "model"] as const) {
    if (r[k] !== undefined) out[k] = String(r[k] ?? "").trim();
  }

  if (r.resource !== undefined) {
    const v = String(r.resource);
    if (["auto", "gpu", "cpu"].includes(v)) out.resource = v as ResourceMode;
    else warnings.push(`"resource" must be auto, gpu or cpu. Kept "${out.resource}".`);
  }

  if (r.quantization !== undefined) {
    const v = String(r.quantization);
    if (/^[A-Za-z0-9_]{1,16}$/.test(v)) out.quantization = v;
    else warnings.push(`"quantization" looks wrong. Kept "${out.quantization}".`);
  }

  if (r.keepAlive !== undefined) {
    const v = String(r.keepAlive);
    if (/^(-1|\d{1,4}[smh])$/.test(v)) out.keepAlive = v;
    else warnings.push(`"keepAlive" must look like 30m, 1h or -1. Kept "${out.keepAlive}".`);
  }

  out.contextSize = readNumber(
    r,
    "contextSize",
    "contextSize",
    out.contextSize,
    MIN_CONTEXT,
    MAX_CONTEXT,
    true,
    warnings,
  );
  out.maxTokens = readNumber(r, "maxTokens", "maxTokens", out.maxTokens, 8, 512, true, warnings);
  out.temperature = readNumber(
    r,
    "temperature",
    "temperature",
    out.temperature,
    0,
    1,
    false,
    warnings,
  );
  out.debounceMs = readNumber(
    r,
    "debounceMs",
    "debounceMs",
    out.debounceMs,
    0,
    2000,
    true,
    warnings,
  );
  out.cpuThreads = readNumber(
    r,
    "cpuThreads",
    "cpuThreads",
    out.cpuThreads,
    0,
    128,
    true,
    warnings,
  );
  out.useRecentFiles = readBool(
    r,
    "useRecentFiles",
    "useRecentFiles",
    out.useRecentFiles,
    warnings,
  );
  out.learnStyle = readBool(r, "learnStyle", "learnStyle", out.learnStyle, warnings);
  out.gpu = readNumber(r, "gpu", "gpu", out.gpu, -1, 64, true, warnings);
  out.promptOn = readBool(r, "promptOn", "promptOn", out.promptOn, warnings);

  if (r.languages !== undefined) {
    if (r.languages && typeof r.languages === "object" && !Array.isArray(r.languages)) {
      const l = r.languages as Record<string, unknown>;
      const next: LanguageRules = { ...out.languages };
      for (const k of LANG_KEYS) if (l[k] !== undefined) next[k] = toIdList(l[k]);
      out.languages = next;
    } else {
      warnings.push('"languages" must be an object. Kept the current language rules.');
    }
  }

  if (r.prompt !== undefined) {
    const t = String(r.prompt ?? "");
    out.prompt = t.slice(0, 1000);
    if (t.length > 1000) warnings.push('"prompt" was cut to 1000 characters.');
  }

  if (r.chat !== undefined) {
    if (r.chat && typeof r.chat === "object" && !Array.isArray(r.chat)) {
      out.chat = normalizeChat(r.chat, base.chat, warnings);
    } else {
      warnings.push('"chat" must be an object. Kept the current chat settings.');
    }
  }
  return out;
}

// step 4: parse the text from the JSON tab.
export interface ParseResult {
  ok: boolean;
  settings?: Settings;
  warnings: string[];
  error?: string;
}

export function parseConfigJson(text: string, base: Settings = DEFAULT_SETTINGS): ParseResult {
  const warnings: string[] = [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return {
      ok: false,
      warnings,
      error: `That isn't valid JSON: ${(e as never)?.["message"] ?? e}`,
    };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return {
      ok: false,
      warnings,
      error: 'The JSON must be an object like { "url": "http://127.0.0.1" }.',
    };
  }
  for (const k of Object.keys(data as object)) {
    if (!(k in DEFAULT_SETTINGS)) warnings.push(`Ignored unknown setting "${k}".`);
  }
  return { ok: true, settings: normalizeSettings(data, base, warnings), warnings };
}

export function exportConfigJson(s: Settings): string {
  return JSON.stringify(s, null, 2);
}

// step 5: only these fields need a reconnect and model reload. everything else applies on the next suggestion.
// chat settings never need one: chat reads them on every message.
export function needsReconnect(a: Settings, b: Settings): boolean {
  return (
    ["url", "port", "model", "resource", "gpu", "contextSize", "cpuThreads", "keepAlive"] as const
  ).some(k => a[k] !== b[k]);
}

// step 6: how many characters of code to send for autocomplete, derived from the context window.
// roughly 3.5 characters per token. the caps keep suggestions fast even with a huge window.
export function budgetsFor(contextSize: number) {
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
  return {
    prefix: clamp(contextSize * 1.8, 800, 24000), // characters before the cursor
    suffix: clamp(contextSize * 0.4, 200, 5000), // characters after the cursor
    snippets: clamp(contextSize * 0.3, 0, 6000), // recent-file snippets
  };
}

// step 7: where chat talks to. an empty chat model falls back to the autocomplete model.
export function chatTarget(s: Settings): { url: string; port: string; model: string } {
  const c = s.chat;
  return {
    url: c.sameServer ? s.url : c.url,
    port: c.sameServer ? s.port : c.port,
    model: c.model.trim() || s.model,
  };
}

// step 8: character budgets for chat context and history, derived from the chat context window.
export function chatBudgets(
  contextSize: number,
  maxTokens: number,
): { file: number; history: number } {
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
  const available = Math.max(256, contextSize - maxTokens); // room left after the reply
  const chars = available * 3.5;
  return { file: clamp(chars * 0.35, 0, 150000), history: clamp(chars * 0.45, 400, 300000) };
}

/*
ASSUMPTIONS (settings)
S1. Quantization is part of the model file and cannot change per request. The "preferred quantization"
    setting only filters the fetched model list.
S2. KV-cache quantization and flash attention are server-wide switches (OLLAMA_KV_CACHE_TYPE,
    OLLAMA_FLASH_ATTENTION), so they are not exposed here.
S3. Context window, keep-alive and CPU threads are applied through Ollama options. OpenAI-compatible servers
    set them at launch and ignore them.
S4. Changing context window, threads, keep-alive or resources makes Ollama reload the model once.
S5. Settings pasted or imported through the JSON tab are validated. Nothing is saved until the user presses Save.
S6. Chat is off by default. It reuses the global resource mode, CPU threads and keep-alive settings.
    It has its own server, model, GPU choice, context window and temperature.
S7. If chat and autocomplete use the same model with different context sizes, Ollama reloads the model
    when switching between them.
S8. The context window accepts 512 to 4,194,304 tokens. The model's own limit still applies, and the server
    may cap or reject a larger value. Huge windows need a lot of VRAM or RAM.
S9. Web search sends the query text only to the chosen engine. Package registries (npm, crates.io, PyPI, GitHub)
    are added only when the question looks like a package or version question. With browsing tools, the model
    writes the query itself. The search API key is stored unencrypted with the other settings, and it is included
    when you copy or export the JSON config.
S10. Browsing tools (web_search, fetch_page) run when the model lists the "tools" capability. A reply may use up to
     6 tool rounds. Each call has the Search timeout as its hard deadline. fetch_page returns 8,000 characters per
     call. For a long page the model passes "find" and gets the text around the first 3 matches (headings first),
     so it does not have to page through the whole document. Pages are cached for 2 minutes (4 pages at most),
     so repeated calls on one page do not download it again. Pages up to 2 MB are read, the rest is cut.
S11. Every tool result goes back into the conversation. A small chat context window (the default is 8K tokens)
     fills quickly after several page reads. Raise the chat context window if answers get cut or repeated.
S12. Passwords are not part of Settings or the JSON config. They live in VS Code SecretStorage, one per user,
     and are sent as HTTP Basic auth (user name + password) only to the chat server's origin.
S13. Web results pasted into the prompt (models without tools) go into the user message, not the system message,
     because they are untrusted.
*/
