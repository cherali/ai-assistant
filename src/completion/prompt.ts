import { DASH, HASH, NO_COMMENT, SEMI_LANGS } from "../shared/languages";
export interface StyleProfile {
  indent: "tabs" | { spaces: number } | null;
  quotes: "single" | "double" | null;
  semicolons: boolean | null;
}

export interface Snippet {
  key: string;
  fileName: string;
  languageId: string;
  text: string;
}

export function commentPrefix(languageId: string): string | null {
  if (NO_COMMENT.has(languageId)) return null;
  if (HASH.has(languageId)) return "#";
  if (DASH.has(languageId)) return "--";
  return "//";
}

// step 1: learn the user's style from the current file.
export function detectStyle(text: string, languageId = ""): StyleProfile {
  const lines = text.slice(0, 20000).split("\n");
  let tabs = 0;
  let spaces = 0;
  const diffs = new Map<number, number>();
  let prev = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line.startsWith("\t")) tabs++;
    const m = /^ +/.exec(line);
    const n = m ? m[0].length : 0;
    if (n > 0) spaces++;
    if (n > 0 || prev > 0) {
      const d = Math.abs(n - prev);
      if (d >= 2 && d <= 8) diffs.set(d, (diffs.get(d) ?? 0) + 1);
    }
    prev = n;
  }
  let indent: StyleProfile["indent"] = null;
  if (tabs > spaces && tabs > 0) indent = "tabs";
  else if (spaces > 0) {
    const best = [...diffs.entries()]
      .filter(([d]) => [2, 3, 4, 8].includes(d))
      .sort((a, b) => b[1] - a[1])[0];
    if (best) indent = { spaces: best[0] };
  }

  const single = (text.match(/'[^'\n]*'/g) ?? []).length;
  const double = (text.match(/"[^"\n]*"/g) ?? []).length;
  const quotes: StyleProfile["quotes"] =
    single + double < 3 ? null : single > double ? "single" : "double";

  let semicolons: boolean | null = null;
  if (SEMI_LANGS.has(languageId)) {
    let withSemi = 0;
    let without = 0;
    for (const l of lines) {
      const t = l.trim();
      if (/;$/.test(t)) withSemi++;
      else if (/[\w)\]'"`]$/.test(t) && !/^(if|for|while|else|import|export)\b/.test(t)) without++;
    }
    if (withSemi + without >= 5) semicolons = withSemi >= without;
  }
  return { indent, quotes, semicolons };
}

export function styleHint(s: StyleProfile): string {
  const parts: string[] = [];
  if (s.indent === "tabs") parts.push("tab indentation");
  else if (s.indent) parts.push(`${s.indent.spaces}-space indentation`);
  if (s.quotes) parts.push(`${s.quotes} quotes`);
  if (s.semicolons !== null) parts.push(s.semicolons ? "semicolons" : "no semicolons");
  return parts.length ? "Code style: " + parts.join(", ") : "";
}

// step 2: remember recently active code (small ring buffer).
export class RecentContext {
  private items = new Map<string, Snippet>();
  constructor(private max = 8) {}

  record(s: Snippet): void {
    if (!s.text.trim()) return;
    this.items.delete(s.key);
    this.items.set(s.key, s);
    while (this.items.size > this.max) {
      this.items.delete(this.items.keys().next().value as string);
    }
  }

  get(languageId: string, excludeKey: string, budget = 1500): Snippet[] {
    const newestFirst = [...this.items.values()].filter(i => i.key !== excludeKey).reverse();
    const sorted = [
      ...newestFirst.filter(i => i.languageId === languageId),
      ...newestFirst.filter(i => i.languageId !== languageId),
    ];
    const picked: Snippet[] = [];
    let used = 0;
    for (const sn of sorted) {
      if (used >= budget) break;
      const text = sn.text.slice(0, budget - used);
      picked.push({ ...sn, text });
      used += text.length;
    }
    return picked.reverse(); // the most relevant snippet ends up closest to the cursor
  }
}

// step 3: build the FIM prompt. context goes in as comments so any FIM model accepts it.
export interface PromptInput {
  prefix: string;
  suffix: string;
  fileName: string;
  languageId: string;
  style?: StyleProfile;
  snippets?: Snippet[];
  maxPrefix?: number;
  maxSuffix?: number;
}

export function buildPrompt(i: PromptInput): { prompt: string; suffix: string } {
  const c = commentPrefix(i.languageId);
  const header: string[] = [];
  if (c) {
    header.push(`${c} Language: ${i.languageId}`, `${c} File: ${i.fileName}`);
    const hint = i.style ? styleHint(i.style) : "";
    if (hint) header.push(`${c} ${hint}`);
    for (const sn of i.snippets ?? []) {
      header.push(`${c} --- related: ${sn.fileName} ---`);
      for (const l of sn.text.split("\n")) header.push(`${c} ${l}`);
    }
    header.push(`${c} --- current file ---`);
  }
  const prefix = i.prefix.slice(-(i.maxPrefix ?? 4000));
  const suffix = i.suffix.slice(0, i.maxSuffix ?? 1000);
  return { prompt: (header.length ? header.join("\n") + "\n" : "") + prefix, suffix };
}

// step 4: clean up the model output.
export function postProcess(raw: string, suffix: string): string {
  let t = raw.replace(/^```[\w-]*\n?/, "").replace(/\n?```\s*$/, "");
  if (!t.trim()) return "";
  const firstSuffixLine = suffix.split("\n")[0];
  if (firstSuffixLine.trim() && t.endsWith(firstSuffixLine)) {
    t = t.slice(0, t.length - firstSuffixLine.length); // do not duplicate text already after the cursor
  }
  return t.replace(/\s+$/, "");
}
