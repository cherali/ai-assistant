# JSON config reference

[← Back to README](../README.md)

**Setup → Tools → JSON config** shows every setting as one JSON object. You can edit it, copy it, paste from the clipboard, import a file or export a file.

## The workflow

1. Open **JSON config**. It shows the current form.
2. Edit the text, or press **Paste** / **Import file**.
3. Press **Apply to form**. The extension validates the JSON and fills the form.
4. Check the notes in the toast, then press **Save**.

**Apply to form never saves.** If the JSON has edits you haven't applied, **Save** refuses and tells you.

## Validation rules

- The text must be a JSON **object**. An array or a plain value is rejected.
- Unknown keys are **ignored** with a note ("Ignored unknown setting …").
- A value of the wrong type or out of range **keeps the previous value** (or clamps to the nearest allowed value) and adds a note.
- Missing keys keep their current value, so a short JSON is fine:

```json
{ "model": "qwen2.5-coder:3b", "debounceMs": 200 }
```

## Top-level keys

```ts
interface Settings {
  url: string;            // server address, e.g. "http://127.0.0.1"
  port: string;           // "" or "1".."65535" (as text)
  model: string;          // model name, e.g. "qwen2.5-coder:7b"
  resource: 'auto' | 'gpu' | 'cpu';
  gpu: number;            // -1 = server decides, 0..64 = GPU index
  quantization: string;   // "any" or e.g. "Q4_K_M" (letters, digits, _ ; max 16)
  contextSize: number;    // 512 .. 4194304 tokens
  maxTokens: number;      // 8 .. 512 (suggestion length)
  keepAlive: string;      // "-1" or a number + s/m/h, e.g. "30m", "1h", "90s"
  cpuThreads: number;     // 0 .. 128 (0 = server decides)
  temperature: number;    // 0 .. 1
  debounceMs: number;     // 0 .. 2000
  useRecentFiles: boolean;
  learnStyle: boolean;
  promptOn: boolean;      // send the instructions with every suggestion
  prompt: string;         // max 1000 characters (cut with a note)
  languages: LanguageRules;
  chat: ChatSettings;
}
```

Numbers are rounded when a whole number is required, and clamped into the range. `contextSize` accepts only a number in JSON (`32768`). The `32K` shorthand works in the form field only.

## `languages`

```ts
interface LanguageRules {
  hash: string[] | string;       // comments start with #
  dash: string[] | string;       // comments start with --
  noComment: string[] | string;  // no comment syntax
  semi: string[] | string;       // statements end with ;
}
```

Each group accepts an array (`["nim", "cmake"]`) or a string (`"nim, cmake"`). Ids are lowercased, invalid ones are dropped. See the [Language rules guide](language-rule.md).

## `chat`

```ts
interface ChatSettings {
  enabled: boolean;
  sameServer: boolean;     // true = use the autocomplete url and port
  url: string;
  port: string;
  model: string;           // "" = reuse the autocomplete model
  quantization: string;
  gpu: number;             // -1 .. 64
  systemPrompt: string;    // max 4000 characters
  temperature: number;     // 0 .. 1
  maxTokens: number;       // 16 .. 8192 (max reply length)
  contextSize: number;     // 512 .. 4194304
  historyLimit: number;    // 0 .. 100 messages, per conversation
  includeFile: boolean;    // allow sharing the open file
  includeSelection: boolean;
  saveHistory: boolean;
  searchEngine: 'duckduckgo' | 'bing' | 'google' | 'searxng' | 'brave' | 'tavily' | 'deepseek' | 'bocha';
  searchUrl: string;       // SearXNG address, or the Google Search Engine ID (cx); max 300
  searchKey: string;       // API key; max 300
  searchResults: number;   // 1 .. 10
  searchTimeout: number;   // 3 .. 60 seconds
  searchProxy: string;     // "" or an http(s) proxy address; max 300
}
```

An unknown key inside `chat` is ignored with a note.

## Full example

```json
{
  "url": "http://127.0.0.1",
  "port": "11434",
  "model": "qwen2.5-coder:7b",
  "resource": "auto",
  "gpu": -1,
  "quantization": "any",
  "contextSize": 4096,
  "maxTokens": 96,
  "keepAlive": "30m",
  "cpuThreads": 0,
  "temperature": 0.1,
  "debounceMs": 120,
  "useRecentFiles": true,
  "learnStyle": true,
  "promptOn": true,
  "prompt": "Complete the code at the cursor.",
  "languages": { "hash": ["nim"], "dash": [], "noComment": [], "semi": [] },
  "chat": {
    "enabled": true,
    "sameServer": true,
    "model": "qwen2.5-coder:14b",
    "contextSize": 16384,
    "maxTokens": 2048,
    "searchEngine": "bing",
    "searchUrl": "http://127.0.0.1:8080"
  }
}
```

## Security notes

- The JSON includes `chat.searchKey` in clear text. **Remove it before sharing** an exported file.
- Passwords for server login are **never** included. They live in VS Code's secret storage. See [Users and server login](users-and-login.md).
- The config is **per user**. Export and import apply to the active user only.
