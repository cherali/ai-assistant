# AI Assistant

Free, inline code completion + chat AI assistant for VS Code. Both run on a model server that **you** control: Ollama, or any OpenAI-compatible server (LM Studio, llama.cpp server, vLLM, and similar). Nothing is sent to a third-party AI service unless you point the extension at one.

---

## Contents

- [How it works](#how-it-works)
- [Features](#features)
- [Quick start](#quick-start)
- [Settings reference](#settings-reference)
- [Language rules](#language-rules)
- [Chat](#chat)
- [Web search and browsing](#web-search-and-browsing)
- [Users and server login](#users-and-server-login)
- [Commands and status bar](#commands-and-status-bar)
- [Privacy and security](#privacy-and-security)
- [Limitations](#limitations)
- [Troubleshooting](#troubleshooting)
- [Help guides](#help-guides)

---

## How it works

The extension does not run a model. It talks to a server over HTTP.

**Server detection.** It tries `/api/tags` (Ollama), then `/v1/models` (OpenAI-compatible). The result is remembered per server, so completions skip detection.

**Autocomplete**
1. You type. After a short pause (*Typing delay*), a request is sent. Any older request still in flight is cancelled.
2. The prompt is a **fill-in-the-middle (FIM)** prompt: the code before the cursor, the code after it, the file language, your code style (indent, quotes, semicolons) and snippets from recently active files.
3. A low temperature and stop tokens keep the output short and precise. Results are cached (LRU), so repeating a position is instant.
4. Some models refuse the `suffix` field. The extension detects that once per model and switches to a hand-built FIM prompt automatically.
5. The model is warmed up when you press Start, so the first suggestion is not slow.

**Chat**
1. Your message, the recent conversation, your system prompt and (optionally) the open file, selection, related project files and web results are combined within the context budget.
2. The reply streams token by token. Reasoning from "thinking" models is shown in a collapsible block and is **never** sent back to the model.
3. Conversations are saved per user (optional) and can be reopened from History.

**Browsing (Web button)**
- If the model lists the `tools` capability, it receives two tools, `web_search` and `fetch_page`, and decides what to look up. It can search, open a page, jump to a topic inside a long page, read more, and search again, up to **6 rounds** per reply. Each call shows as a short note above the reply.
- If the model has no tools capability, one search runs first and its results are added to your message.

**Users.** Several named users each have their own settings, chat history and recent-code memory. A user can also have an optional password for a chat server that asks for a login.

---

## Features

### Autocomplete
- Inline suggestions in every language
- FIM prompts with the code before and after the cursor
- Adapts to your style: indent, quotes, semicolons
- Uses snippets from recently active files
- Per-language comment rules (`#`, `--`, no comments, `;`) and an optional custom prompt
- Debounce, request cancellation, LRU cache, warm-up, keep-alive
- Automatic fallback for models that do not accept `suffix`
- Test connection (checks URL, port, model, and completes a tiny snippet)

### Server and hardware
- Ollama and OpenAI-compatible servers
- **Fetch** lists the server's models, with size and quantization chips
- Resource mode: auto, only GPU, only CPU
- GPU choice (NVIDIA), with a ready-made command to start a second Ollama on that GPU
- CPU thread count, keep-alive, context window up to 4M tokens (`32K`, `256k`, `1M` accepted)
- Live **resource usage**: CPU, RAM, GPU load, VRAM, and where each loaded model runs (Ollama)
- Unload one model, the plugin's models, or all models

### Chat
- Streaming replies, Stop, Retry after failures, Regenerate on the newest answer
- Copy on every message; **Edit** on your own messages (hover to show). Editing replaces that message and everything after it
- Markdown: headings, lists, task lists, tables, quotes, links, strikethrough, with syntax-highlighted code blocks (Copy and Insert at the cursor)
- Collapsible reasoning block for thinking models
- Share the open file and/or selection; **Project** button adds related files
- **Web** button: browsing tools or a search-then-answer fallback
- Starter prompts, "Chat can see" line, New chat
- History: open, delete, delete all (up to 30 conversations of 200 messages)
- Separate server, model and GPU for chat, or share the autocomplete server
- Optional per-user password for chat servers behind a login

### Web search
Engines: DuckDuckGo, Bing (public page), Google (API key + cx), SearXNG, Brave, Tavily, DeepSeek, Bocha. Exact package-version lookups (npm, crates.io, PyPI, GitHub) for package questions, a hard timeout, proxy support, and a **Test search** button with plain-language results.

### Management
- Multiple users (create, rename, delete, switch)
- JSON config: view, edit, paste, copy, import, export
- Status bar item with a details picker
- Warning message and automatic retry with backoff when a working connection drops

---

## Quick start

1. Install and start a model server. For Ollama:
   ```bash
   ollama pull qwen2.5-coder:7b
   ```
2. Open the **AI Assistant** icon in the activity bar.
3. In **Setup → Code completion**, enter the URL (for example `http://127.0.0.1`) and port (`11434` for Ollama), press **Fetch**, pick a model, then **Save**.
4. Press **Test connection**, then **Start**. Type in any file and suggestions appear inline (accept with `Tab`).
5. For chat: in **Chat settings**, switch on **Enable chat**, pick a model, **Save**, then open the **Chat** tab.

> Autocomplete needs a model that supports fill-in-the-middle (qwen2.5-coder, qwen3-coder, deepseek-coder, codellama and similar). Chat works best with an instruct/chat model.

---

## Settings reference

Settings are **global** (stored in the extension's global state, not in workspace config) and apply as soon as you press **Save**. Only connection-related changes (URL, port, model, resource, GPU, context window, CPU threads, keep-alive) cause a reconnect. Chat reads the **saved** settings, so press Save before chatting after a change.

Every value can also be set through the [JSON config](help/json-config.md).

### Autocomplete

| Setting | Default | Recommended | Why |
|---|---|---|---|
| **URL** | `http://127.0.0.1` | `http://127.0.0.1` | `localhost` is rewritten to `127.0.0.1` because it can resolve to IPv6 while the server listens on IPv4 only. |
| **Port** | `11434` | `11434` for Ollama | Optional. Leave empty for hosted servers on the default port. |
| **Model** | `qwen2.5-coder:7b` | A FIM coder model, 1.5B–7B | Small models answer fast. Latency matters more than size for inline suggestions. |
| **Quantization** | `any` | `any`, or `Q4_K_M` | Quantization is fixed inside the model file. This only **filters** the fetched list. |
| **Resource** | `auto` | `auto` | Ollama already prefers the GPU when the model fits. See [GPU and resources](help/gpu-and-resources.md). |
| **GPU** | `Auto` (-1) | `Auto` | Pick a GPU only on multi-GPU machines. |
| **Context window** | `4096` | `4096` | Completion sends at most ~24,000 characters of code, so a bigger window only costs memory and speed. See [Context window](help/context-window.md). |
| **Suggestion length** (max tokens) | `96` | 64–128 | Short outputs keep latency low. |
| **Temperature** | `0.1` | 0.1–0.2 | Low temperature gives stable, precise code. |
| **Typing delay** (ms) | `120` | 120–300 | Too low floods the server. Too high feels laggy. |
| **CPU threads** | `0` (server decides) | `0` | Set it only if CPU inference starves other apps. |
| **Keep-alive** | `30m` | `30m`, or Forever if VRAM is free | Reloading a model takes seconds and ruins the first suggestion. |
| **Use recent files** | On | On | Gives the model context from files you were just editing. Memory only. |
| **Learn code style** | On | On | Matches indent, quotes and semicolons to your file. |
| **Send instructions** | On | On | Adds the prompt below as comments at the top of the context. |
| **Instructions (prompt)** | built-in text | Built-in | Max 1,000 characters. **Restore default prompt** resets it. |
| **Language rules** | built-in lists | Built-ins | Add extra language ids when a language gets the wrong comment style. See [Language rules](#language-rules). |

### Chat settings

| Setting | Default | Recommended | Why |
|---|---|---|---|
| **Enable chat** | Off | On if used | The Chat tab stays locked until chat is enabled **and saved**. |
| **Use the code completion server** | On | On for one server | Turn it off to use a bigger model on another server. |
| **Chat model** | empty (reuses the autocomplete model) | An instruct model, 7B+ | Chat quality scales with size. |
| **GPU** | `Auto` | `Auto` | Same reasoning as autocomplete. |
| **System prompt** | short coding-assistant text | Short and specific | Max 4,000 characters. Short prompts leave more room for code. |
| **Context window** | `8192` | `8192`; **`16K`+ with Web or Project** | A page read adds up to ~8,000 characters, and project files take up to 35% of the window. |
| **Max reply length** | `1024` | `2048`; **`4096`+ for thinking models** | Thinking models spend tokens on reasoning first. At a low limit they can write no answer at all. |
| **Temperature** | `0.3` | 0.2–0.7 | Lower for code and facts, higher for brainstorming. |
| **Messages remembered** | `20` | 10–20 | Counts **messages** (not pairs), **per conversation**. A new chat starts from zero. |
| **Share the open file** | On | On | Chat sees the lines around your cursor. The Open file button turns it on or off per message. |
| **Share the selection** | On | On | The selected text is sent in full. |
| **Save chat history** | On | On | Stored unencrypted. Turn it off if conversations may hold sensitive code. |

### Web search

| Setting | Default | Recommended | Why |
|---|---|---|---|
| **Engine** | `bing` | `searxng` (self-hosted) or `brave` / `tavily` with a key | Bing and DuckDuckGo read public pages. They can be rate-limited, blocked or change without notice. |
| **Engine URL / cx** | empty | As required | Google needs a Search Engine ID (cx). SearXNG needs its address. |
| **API key** | empty | Required for Google, Brave, Tavily, DeepSeek, Bocha | Stored unencrypted in global state, and included in JSON copy and export. |
| **Results per search** | `5` | `5` | More results use more context for little gain. |
| **Search timeout (seconds)** | `15` (range 3–60) | `15`–`20` | A **hard overall deadline** for one search. |
| **Search proxy** | empty | Empty unless needed | When empty it follows VS Code `http.proxy`, then environment variables, then the Windows system proxy. SOCKS is not supported. |

Details and setup steps: [Web search guide](help/web-search.md).

### Per-message buttons (Chat tab)

| Button | Default | What it does |
|---|---|---|
| **Open file** | on | Sends the lines around your cursor (and the selection, if shared). Disabled for secret files. |
| **Project** | off | Adds related files from the open folder, up to 35% of the context window (max 60,000 characters). Skips dependency, build and cache folders and secret files. |
| **Web** | off | Lets the model search and read pages, or adds search results to your message. |

These three are remembered across reloads and need no Save.

### JSON config

The whole configuration can be exported and imported as JSON. **Apply to form** only fills the form. Press **Save** to keep it. Passwords are never part of the JSON. See the [JSON config reference](help/json-config.md).

---

## Language rules

Autocomplete writes part of its context as **comments** in the file's own syntax, so it must know the comment symbol of each language. **Setup → Tools → Languages** lets you add language ids to the built-in lists:

| Input | Effect |
|---|---|
| Comments start with `#` | Context header lines start with `# ` |
| Comments start with `--` | Context header lines start with `-- ` |
| No comment syntax | No context header for this language |
| Statements end with `;` | Style detection may report semicolons |

Quick example: `nim, cmake` in the first input makes those languages use `#`. Any language in none of the first three groups uses `//`.

Full guide with TypeScript examples, priority rules and edge cases: **[Language rules guide](help/language-rule.md)**.

---

## Chat

- **Send:** `Enter`. New line: `Shift+Enter`. **Stop:** the Stop button or `Escape`.
- **Edit** your own message (hover to show Copy and Edit). The message and everything after it are replaced and the model answers again. Editing is blocked while a reply is running, and if you have unsaved chat settings.
- **Retry** appears after an error or when a thinking model used its whole reply limit on reasoning. **Regenerate** appears on the newest answer only.
- **Code blocks** have **Copy** and **Insert** (insert at the cursor, or replace the selection).
- **Memory.** Only the open conversation is remembered, up to *Messages remembered*. **New chat** starts empty.
- **Markdown safety:** raw HTML is shown as text, images are never loaded, and only `http`, `https` and `mailto` links are active.
- **Budgets.** How much code, history and project text fits depends on the context window. See [Context window](help/context-window.md).

---

## Web search and browsing

| Model has `tools` capability | Behaviour |
|---|---|
| **Yes** | The model gets `web_search` and `fetch_page` and decides when to use them (max 6 rounds). `fetch_page` returns about 8,000 characters per call. On a long page the model can pass `find` to get the text around a name or heading. Pages are cached for 2 minutes. |
| **No** | One search runs before the model, and the results are added to your message (not the system prompt, because they are untrusted). |

Check a model with `ollama show <model>` and look for `tools` under Capabilities. A model can list `tools` and still use them poorly. If it ignores them, name a URL in your message.

**Safety:** pages on `localhost`, private ranges, link-local addresses and single-word hosts are never opened. This check runs on the first address, on every redirect, and (without a proxy) on the resolved IP address. Page text is treated as untrusted input and the model is told so. Pages up to 2 MB are read.

**Package questions** (for example "latest react version") also query npm, crates.io, PyPI and GitHub directly, so exact versions come from the registry.

**Test search** shows a plain-language result. The log has the raw error.

Engine setup (Google, SearXNG, Brave and others), proxy rules and troubleshooting: **[Web search guide](help/web-search.md)**.

---

## Users and server login

Each user has their own settings, chat history and recent-code memory.

Some chat servers sit behind a gateway that asks for a login. For those, a user can have an **optional password**:

- **Username:** the user's name in the panel.
- **Password:** set with the 🔑 button next to the user list. An empty value removes it.
- **Sent as:** HTTP Basic authentication, **only to the chat server's address** (same scheme, host and port).
- **Stored in:** VS Code's secret storage, not in settings or the JSON config.
- Use `https` for the chat server. The panel warns you about plain `http`.

Full guide: **[Users and server login](help/users-and-login.md)**.

---

## Commands and status bar

| Command | Purpose |
|---|---|
| `ai-assistant.start` | Connect and enable autocomplete |
| `ai-assistant.restart` | Reconnect |
| `ai-assistant.disable` | Turn autocomplete off |
| `ai-assistant.showDetails` | Open the status picker |
| `ai-assistant.openSettings` | Focus the panel |
| `ai-assistant.showLog` | Open the output log |

The status bar shows a spinner while connecting, a check when connected, an error icon on failure and a slashed circle when off. Click it for details and actions.

---

## Privacy and security

- Requests go to the server you configure, plus the search engine or sites you use when Web is on.
- **Web search** queries only the engine you chose. Package registries (npm, crates.io, PyPI, GitHub) are added only when the question looks like a package or version question. With browsing tools, the model writes the query itself.
- Secret-like files (`.env`, `*.env`, `.npmrc`, `.netrc`, `.htpasswd`, `.pem`, `.key`, `.p12`, `.pfx`, keystores, SSH keys, credentials files, Terraform state, and the `.ssh`, `.gnupg`, `.kube`, `.aws` and `.docker` config folders) are never sent, for completion, chat, project context or recent-file memory.
- Server passwords live in VS Code's secret storage. Settings, chat history and the search API key are stored **unencrypted** in global state. Chat history can contain code. Turn off **Save history** or delete conversations in the History menu if that matters.
- Recent-file memory is kept in memory only and is lost when VS Code closes.
- Page text from the web is untrusted. A malicious page could try to steer the model. Do not leave Web on for sensitive sessions.
- The output log records connection checks, chat and test requests, and failures. Individual completion requests are not logged.

---

## Limitations

- The model must support FIM for autocomplete. A chat-only model gives poor inline suggestions.
- Quantization cannot be changed from the extension. It is fixed inside the model file.
- GPU and VRAM readings need an NVIDIA GPU with `nvidia-smi`. CPU and RAM are system-wide, not per process. Model placement is reported only by Ollama.
- On OpenAI-compatible servers, resource mode, GPU choice, context window, threads and keep-alive have no effect. They are set at launch.
- Completion is non-streaming with short outputs. Chat streams.
- If chat and autocomplete use the **same** model with different context sizes, Ollama reloads it when switching.
- The context window is limited to 512–4,194,304 tokens. The model's own limit and the server's cap still apply. Very large windows can spill from VRAM into RAM.
- Chat status is checked on open, after Save and when the Chat tab opens. It is not polled.
- DuckDuckGo and Bing scraping can break or be blocked. Google's Custom Search API is restricted for new projects. SOCKS proxies are unsupported.
- Browsing depends on the model: small models may skip tools or call them badly, and a reply is limited to 6 tool rounds. Pages that need JavaScript to show their text come back empty. Markdown does not support math, footnotes or inline images. Highlighted languages are the ~36 in highlight.js's `common` bundle.
- Server login supports Basic authentication only.
- Retrying after a partly delivered reply can duplicate that turn in history.

---

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| No suggestions | Press **Start**. Run **Test connection**. Check the model is a FIM model and installed (`ollama list`). |
| "Model not found" | Press **Fetch** and pick from the list. The name must match, including the tag. |
| Chat tab locked | Enable chat in Setup and press **Save**. |
| Chat server answers 401 or 403 | Set the user's password with 🔑. The username is the user's panel name. See [Users and server login](help/users-and-login.md). |
| "Used its whole reply limit on reasoning" | Raise **Max reply length** to 4096 or more, then press **Retry**. |
| Model ignores the Web button | The model lacks `tools` (check `ollama show`), or Web is off. |
| Model could not reach a section of a long page | Use a model that follows tool instructions, or paste the page URL and the name you need. Raise the chat context window to 16K or more. |
| Web search failed | Run **Test search** and read the toast. Check the log for the raw error. Try another engine, or set **Proxy**. See [Web search guide](help/web-search.md). |
| Search "timed out" | Raise **Search timeout**. It is a hard limit for the whole search. |
| Wrong comment symbol in suggestions | Add the language id in **Languages**. See [Language rules guide](help/language-rule.md). |
| Slow first suggestion | Model loading. Use a longer **Keep-alive**. |
| Out of memory or very slow | Lower the **Context window**, or use a smaller model. See [GPU and resources](help/gpu-and-resources.md). |
| Config import shows "Ignored unknown setting" | A key is misspelled. See [JSON config reference](help/json-config.md). |
| Tables or code look wrong | Reload the window. Check no old CSS sets `white-space` on chat bubbles. |

Open the log from the panel's **Open log** button or the `ai-assistant.showLog` command.

---

## Help guides

| Guide | What it covers |
|---|---|
| [Language rules](help/language-rule.md) | The four Languages inputs, priority, built-in lists, examples |
| [JSON config reference](help/json-config.md) | Every key, type, range and validation rule |
| [Web search](help/web-search.md) | Setting up each engine, proxy order, tools, Test search |
| [Context window](help/context-window.md) | How characters are budgeted for completion and chat |
| [GPU and resources](help/gpu-and-resources.md) | Resource mode, GPU pinning, keep-alive, usage panel, unloading |
| [Users and server login](help/users-and-login.md) | Users, per-user data, passwords, Basic auth |

---

## License

Add your license here.
