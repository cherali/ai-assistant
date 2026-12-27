# Language rules

[← Back to README](../README.md)

Autocomplete writes some of its context as **comments** in the file's own syntax. It adds a header above your code with the language, the file name, your code style and snippets from recent files. To do that, it must know which comment symbol each language uses.

The extension has built-in lists for common languages. **Language rules** lets you add your own language ids when the built-in lists are wrong or missing one.

**Where:** Setup → Tools → Languages.

## Do you need this?

Usually not. Check it when:

- A language gets `//` comments in its context header but uses `#` or `--`.
- You use a language the lists don't know (Zig, Nim, GDScript, CMake and so on).
- A language has no comment syntax that fits (`;`, `%`, `REM`) and you want no header at all.
- Style detection never mentions semicolons for a language that uses them.

## The four inputs

| Input | Group name in JSON | What it does |
|---|---|---|
| **Comments start with #** | `hash` | Context header lines start with `# ` |
| **Comments start with --** | `dash` | Context header lines start with `-- ` |
| **No comment syntax** | `noComment` | No context header is sent for this language |
| **Statements end with ;** | `semi` | Style detection may report "semicolons" or "no semicolons" |

Any language that is not in `hash`, `dash` or `noComment` uses `//`.

The first three inputs decide the comment symbol, and they **compete**. The last one is separate and only affects style detection.

## How to fill an input

- Enter **VS Code language ids**, not file extensions. Use `gdscript`, not `gd`. Use `shellscript`, not `sh`.
- Separate ids with commas, spaces or both: `nim, cmake` and `nim cmake` are the same.
- Case doesn't matter. Everything is lowercased.
- An id must be 1–40 characters and use only `a-z`, `0-9`, `_`, `.`, `+` and `-`. **Invalid entries are dropped silently**, and duplicates are merged.
- Your ids are **added to** the built-in lists. You can't remove a built-in entry, but you can override it (see [Priority](#priority)).
- The rules are saved **per user**. They apply when you press **Save**, without a reconnect.

To find a file's language id, click the language name in the status bar (bottom right). The Select Language Mode picker lists the names. The id is usually the lowercase name without spaces. For an exact id, open the command palette and run **Developer: Inspect Editor Tokens and Scopes**.

## How the rules are applied

This TypeScript mirrors what the extension does. It is simplified, but the logic is the same.

```ts
// what you type in one input box becomes a clean list of ids.
function parseField(input: string): string[] {
  const ids = input
    .split(/[,\s]+/)                                // commas and spaces both separate
    .map((x) => x.trim().toLowerCase())
    .filter((x) => /^[a-z0-9_.+-]{1,40}$/.test(x)); // invalid ids are dropped
  return [...new Set(ids)];                         // duplicates removed
}

// the four groups. This is exactly what the settings and the JSON config store.
interface LanguageRules {
  hash: string[];       // "comments start with #"
  dash: string[];       // "comments start with --"
  noComment: string[];  // "no comment syntax"
  semi: string[];       // "statements end with ;"
}

// built-in lists + yours, merged into sets of lowercase ids.
function merge(builtIn: LanguageRules, yours: LanguageRules): Record<keyof LanguageRules, Set<string>> {
  const set = (k: keyof LanguageRules) => new Set([...builtIn[k], ...yours[k]].map((x) => x.toLowerCase()));
  return { hash: set('hash'), dash: set('dash'), noComment: set('noComment'), semi: set('semi') };
}

// which comment symbol does a language get? The ORDER of the checks is the priority.
function commentPrefix(lang: string, r: ReturnType<typeof merge>): '#' | '--' | '//' | null {
  if (r.noComment.has(lang)) return null; // 1st: no header at all
  if (r.hash.has(lang)) return '#';       // 2nd
  if (r.dash.has(lang)) return '--';      // 3rd
  return '//';                            // everything else
}
```

## Priority

If an id is in more than one group, the first match wins: `noComment`, then `hash`, then `dash`.

- To **override a built-in** `#` language (for example `r`), put it in **No comment syntax**.
- A built-in `#` language **can't be moved to `--`**, because `hash` is checked first. `dash` only wins over the default `//`.

## The built-in lists

```ts
const BUILT_IN: LanguageRules = {
  hash:      ['python', 'ruby', 'shellscript', 'bash', 'yaml', 'toml', 'dockerfile', 'makefile',
              'perl', 'r', 'powershell', 'properties', 'dotenv', 'elixir'],
  dash:      ['sql', 'lua', 'haskell', 'plsql', 'ada', 'elm'],
  noComment: ['json', 'markdown', 'plaintext', 'csv'],
  semi:      ['javascript', 'typescript', 'javascriptreact', 'typescriptreact', 'java', 'c', 'cpp',
              'csharp', 'php', 'rust', 'dart', 'kotlin'],
};
```

The panel shows the same lists under the inputs.

## Example: adding languages

Say you work with Nim, CMake and GDScript (all use `#`), Zig (`//` and `;`), and INI files (`;` comments, which the extension doesn't support).

| Input | You type |
|---|---|
| Comments start with # | `nim, cmake, gdscript` |
| Comments start with -- | *(empty)* |
| No comment syntax | `ini` |
| Statements end with ; | `zig` |

`zig` needs no comment entry, because `//` is already the default. In the JSON config tab, the same setup looks like this:

```json
{
  "languages": {
    "hash": ["nim", "cmake", "gdscript"],
    "dash": [],
    "noComment": ["ini"],
    "semi": ["zig"]
  }
}
```

A string also works in JSON, for example `"hash": "nim, cmake"`. Applying JSON only fills the form. Press **Save** to keep it.

For a Nim file, the context header sent before your code looks like this:

```text
# Language: nim
# File: main.nim
# Code style: 2-space indentation, double quotes
# --- current file ---
```

With a wrong rule (Nim treated as `//`), the same header would use `//`. Small models then get a confusing mix of syntax, which can make suggestions worse.

## Statements end with `;`

This group has nothing to do with comments. It tells **style detection** that the language *can* use semicolons, so the extension should check whether you do.

```ts
// runs only if "Learn my code style" is on and the language is in the `semi` group.
function detectSemicolons(lines: string[]): boolean | null {
  let withSemi = 0;
  let without = 0;
  for (const raw of lines) {                  // the first 20,000 characters of the file
    const t = raw.trim();
    if (t.endsWith(';')) withSemi++;
    else if (/[\w)\]'"`]$/.test(t) && !/^(if|for|while|else|import|export)\b/.test(t)) without++;
  }
  if (withSemi + without < 5) return null;    // too little evidence: say nothing
  return withSemi >= without;                 // true -> "semicolons", false -> "no semicolons"
}
```

- The result appears in the header as `semicolons` or `no semicolons`.
- Files with fewer than 5 relevant lines get no hint.
- Don't add languages that **forbid** semicolons (Python) or don't use them. A wrong entry only adds a misleading hint.

## Edge cases

- **Plain text files with an extension.** VS Code sometimes reports `plaintext` for a file that has a known extension (for example `.py`). The extension looks at the extension to pick the right rules for the **instructions** comment. The context header uses the language id VS Code reports, so fix a wrong id with **Change Language Mode** in VS Code.
- **CSS and HTML.** The instructions comment uses `/* … */` for `css`, `scss` and `less`, and `<!-- … -->` for `html`, `xml`, `vue` and `svelte`. These are fixed and not configurable. The context header uses the symbol from the rules above. To skip all comments for such a language, add it to **No comment syntax**.
- **Prose formats.** Markdown, LaTeX, reStructuredText, AsciiDoc and plain text never get code instructions.
- **Unsupported comment symbols** (`;`, `%`, `"`, `REM`). Add the language to **No comment syntax**. You lose the header but avoid a wrong symbol.

## Common mistakes

| Mistake | Result | Fix |
|---|---|---|
| Typing an extension (`py`, `gd`) | Never matches. The id is valid but unused | Use the language id (`python`, `gdscript`) |
| Using a symbol or a name with `#` (`#nim`, `C#`) | Entry silently dropped | Use the id only (`csharp`) |
| Putting a language in two groups | The first match wins (see Priority) | Keep it in one group |
| Expecting to remove a built-in entry | Built-ins always stay | Override it with **No comment syntax** |
| Forgetting Save | The rules are not applied | Press **Save** (no restart needed) |

