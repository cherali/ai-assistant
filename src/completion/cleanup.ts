// stop sequences sent to the server. The first four are also used for OpenAI-style servers, because some of them accept at most four.
export const STOP_TOKENS = [
  "\n\n\n",
  "<|endoftext|>",
  "<|file_sep|>",
  "<|fim_pad|>",
  "<|im_end|>",
  "<|fim_prefix|>",
  "<|fim_suffix|>",
  "<|fim_middle|>",
  "<EOT>",
];
export const OPENAI_STOP = STOP_TOKENS.slice(0, 4);

export interface CleanContext {
  linePrefix: string; // text before the cursor on the current line
  suffix: string; // all text after the cursor
  truncated: boolean; // the server stopped because it hit the length limit
  languageId?: string;
}

const SPECIAL_SRC =
  "<\\|[^|<>\\n]{1,30}\\|>|<EOT>|<fim_(?:prefix|suffix|middle|pad)>|<(?:PRE|SUF|MID)>";
const LEADING_SPECIAL = new RegExp("^(?:\\s*(?:" + SPECIAL_SRC + "))+");
const ANY_SPECIAL = new RegExp(SPECIAL_SRC);

// "// ...", "# rest of the code", "/* remaining */" and similar lazy placeholders.
const PLACEHOLDER =
  /^\s*(?:\/\/|\/\*|<!--|#[ \t])\s*(?:\.{3}|…|rest of\b|remaining\b|and so on|etc\.?)[^\n]*$/i;
const BARE_DOTS = /^\s*(?:\.{3}|…)\s*$/;

function balance(t: string): number {
  let b = 0;
  for (const ch of t) {
    if ("([{".includes(ch)) b++;
    else if (")]}".includes(ch)) b--;
  }
  return b;
}

// stop the same line from repeating three times in a row (a classic small-model loop).
function cutRepeats(lines: string[]): string[] {
  const out: string[] = [];
  let run = 0;
  for (const l of lines) {
    const k = l.trim();
    if (k.length > 3 && out.length && out[out.length - 1].trim() === k) {
      run++;
      if (run >= 2) break;
    } else {
      run = 0;
    }
    out.push(l);
  }
  return out;
}

// if the answer ends with text that is already after the cursor, drop that duplicate part.
function trimSuffixOverlap(t: string, suffix: string): string {
  const ts = t.replace(/\s+$/, "");
  const ss = suffix.replace(/^\s+/, "");
  if (!ts || !ss) return t;
  const max = Math.min(ts.length, ss.length, 300);
  for (let k = max; k >= 1; k--) {
    const head = ss.slice(0, k);
    if (!head.trim() || !ts.endsWith(head)) continue;
    // a single closing bracket is only a duplicate when the answer has more closers than openers.
    if (k === 1 && !(")]}".includes(head) && balance(ts) < 0)) continue;
    return ts.slice(0, ts.length - k);
  }
  return t;
}

export function cleanCompletion(raw: string, ctx: CleanContext): string {
  let t = String(raw ?? "").replace(/\r\n/g, "\n");

  // step 1: special tokens. strip them at the start, and cut everything after the next one.
  t = t.replace(LEADING_SPECIAL, "");
  const sp = t.match(ANY_SPECIAL);
  if (sp && sp.index !== undefined) t = t.slice(0, sp.index);

  // step 2: markdown fences. markdown files can legitimately contain them, so they are left alone there.
  if (!/^(markdown|mdx)$/.test(ctx.languageId ?? "")) {
    const first = t.indexOf("```");
    if (first > 0 && /:\s*$/.test(t.slice(0, first))) {
      // "here is the code:" followed by a fence: drop the sentence and the fence line.
      const eol = t.indexOf("\n", first);
      t = eol >= 0 ? t.slice(eol + 1) : "";
    }
    const open = t.match(/^\s*```[^\n]*(?:\n|$)/);
    if (open) t = t.slice(open[0].length);
    const close = t.indexOf("```");
    if (close >= 0) t = t.slice(0, close);
  }

  // step 3: the model repeated what is already on the line, or added a space that is already there.
  const lp = ctx.linePrefix ?? "";
  const lpt = lp.trim();
  if (lpt.length >= 3) {
    const lead = (t.match(/^[ \t]*/) as RegExpMatchArray)[0];
    if (t.slice(lead.length).startsWith(lpt)) t = t.slice(lead.length + lpt.length);
  }
  if (/[ \t]$/.test(lp)) t = t.replace(/^[ \t]+/, "");

  // step 4: placeholder lines and loops.
  let lines = t.split("\n").filter(l => {
    if (PLACEHOLDER.test(l)) return false;
    if (ctx.languageId !== "python" && BARE_DOTS.test(l)) return false; // "..." is valid in Python stubs
    return true;
  });
  lines = cutRepeats(lines);
  t = lines.join("\n");

  // step 5: the answer was cut by the length limit. remove the unfinished last line (or last partial word).
  if (ctx.truncated) {
    t = t.replace(/\s+$/, "");
    const parts = t.split("\n");
    if (parts.length > 1) {
      parts.pop();
      t = parts.join("\n");
    } else {
      const m = t.match(/^[\s\S]*[\s,;(){}\[\].=+\-*\/<>:]/);
      t = m && m[0].trim() ? m[0] : "";
    }
  }

  // step 6: do not repeat what already follows the cursor, then drop trailing whitespace.
  t = trimSuffixOverlap(t, ctx.suffix ?? "");
  t = t.replace(/\s+$/, "");
  return t.trim() ? t : "";
}
