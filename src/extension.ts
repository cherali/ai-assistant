import * as vscode from "vscode";
import { Controller } from "./session/controller";
import { StatusBar, showDetails } from "./statusBar";
import { PanelProvider } from "./ui/panel";
import { CompletionProvider } from "./completion/completion";
import { RecentContext } from "./completion/prompt";
import { isSecretFile } from "./chat/chatCore";
import { initCredentials } from "./server/credentials";
import { displayName } from "./shared/constants";

export function activate(ctx: vscode.ExtensionContext) {
  // step 0: credentials
  initCredentials(ctx.secrets);
  // step 1: output channel, controller and recent-code memory. the controller owns the settings, the connection state and the users. Everything else reads from it.
  const log = vscode.window.createOutputChannel(displayName);
  const controller = new Controller(ctx, log);

  // One recent-code memory per user, kept in memory only.
  const recents = new Map<string, RecentContext>();
  const recent = (): RecentContext => {
    let r = recents.get(controller.userId);
    if (!r) recents.set(controller.userId, (r = new RecentContext()));
    return r;
  };

  // step 2: UI. the status bar shows the connection. the panel is the sidebar view: it owns the setup form, the chat (requests, browsing tools, saved history in globalState) and the resource monitor.
  const statusBar = new StatusBar(controller);
  const panel = new PanelProvider(controller, ctx.globalState, ctx.extensionUri);
  controller.beforeConnect = () => panel.refreshAuth();

  ctx.subscriptions.push(
    log,
    controller,
    statusBar,
    panel,
    vscode.window.registerWebviewViewProvider("ai-assistant.view", panel),
  );

  // step 3: commands (usable from the palette, the view title and the status bar).
  const reg = (id: string, fn: () => unknown) =>
    ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));
  reg("ai-assistant.start", () => controller.start());
  reg("ai-assistant.restart", () => controller.restart());
  reg("ai-assistant.disable", () => controller.disable());
  reg("ai-assistant.showDetails", () => showDetails(controller));
  reg("ai-assistant.openSettings", () => vscode.commands.executeCommand("ai-assistant.view.focus"));
  reg("ai-assistant.showLog", () => log.show(true));

  // step 4: inline completion provider for every language.
  let provider = new CompletionProvider(controller, recent);
  ctx.subscriptions.push(
    provider,
    vscode.languages.registerInlineCompletionItemProvider({ pattern: "**" }, provider),
    controller.onDidSwitchUser(() => {
      const live = new Set(controller.users.list().map(u => u.id));
      for (const id of [...recents.keys()]) if (!live.has(id)) recents.delete(id);
    }),
  );

  // step 5: remember the code the user is actively working in. a snapshot of about 40 lines around the cursor is taken when the user leaves a file and when it is saved.
  const snapshot = (e?: vscode.TextEditor) => {
    if (!e || e.document.uri.scheme !== "file" || isSecretFile(e.document.fileName)) return;
    const d = e.document;
    const line = e.selection.active.line;
    const range = new vscode.Range(
      Math.max(0, line - 20),
      0,
      Math.min(d.lineCount - 1, line + 20),
      1e6,
    );
    recent().record({
      key: d.uri.toString(),
      fileName: d.fileName.split(/[\\/]/).pop() ?? d.fileName,
      languageId: d.languageId,
      text: d.getText(range),
    });
  };
  let last = vscode.window.activeTextEditor;
  ctx.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(e => {
      snapshot(last);
      last = e;
    }),
    vscode.workspace.onDidSaveTextDocument(d => {
      if (last?.document === d) snapshot(last);
    }),
  );

  // step 6: auto-start if the plugin was enabled last time.
  void controller.init();
}

export function deactivate() {}

/*
=====================================================================
REQUIREMENTS
=====================================================================
R1.  TypeScript VS Code extension named "ai-assistant": inline code completion and a chat,
     both running on a local or hosted inference server.
R2.  One sidebar view (activity bar) with two tabs:
     - Setup: user switcher, Autocomplete, Chat setup, Tools (resource usage, unload models, extra Languages)
     - Chat: the conversation. It is locked until chat is enabled in Setup and saved.
R3.  Autocomplete settings:
     - URL (required), port (optional), model, preferred quantization, resource mode (auto / only GPU / only CPU),
       GPU choice, context window, suggestion length, temperature, typing delay, CPU threads, keep-alive,
       recent-files and code-style toggles.
     - The model field, the quantization field and the context window are comboboxes: pick a preset or type any value.
       The context window accepts values such as 32K, 256k or 1M (512 up to 4M tokens).
     - "Fetch" lists the models on the server. It is disabled while the URL is empty and never blocks typing a name.
     - An optional custom completion prompt, and comment rules per language group (#, --, none, ;).
     - Save, Test connection, Start, Restart and Stop.
R4.  Users: several named users, each with their own settings, chat history and recent-code memory.
     Switching a user replaces everything the page shows. Deleting a user also deletes that user's chat history and saved password.
R5.  Settings are GLOBAL (extension globalState, not workspace config). Save applies immediately without
     restarting VS Code. Only connection-related changes trigger a reconnect.
R6.  Test connection checks URL, port and model, and lets the model complete a tiny snippet.
     Errors are shown in the view and written to the output log.
R7.  Status bar item "ai-assistant": spinner while connecting, check when connected, error icon on error,
     slashed circle when off. The tooltip shows status and model. A click opens a picker with the details
     and only the useful actions.
R8.  Start, Restart and Disable are available from the command palette, the view and the status bar.
     A warning message (with Show Log) appears if a working connection is lost, and the plugin retries with backoff.
R9.  Inline completion adapts to the file language, the user's code style (indent, quotes, semicolons)
     and recently active files.
R10. Speed and precision: fill-in-the-middle prompts, low temperature, debounce, request cancellation,
     LRU cache, model warm-up and keep-alive, context budgets derived from the context window.
R11. Chat settings: enable switch, own server and model (or the same server as autocomplete), GPU choice,
     system prompt, context window, reply length, temperature, remembered messages,
     share file, share selection, save history.
R12. Chat tab:
     - Streaming replies, Stop, Retry after a failure, Regenerate on the newest answer, Copy on every message.
     - Your own messages can be copied or edited. Editing replaces that message and everything after it.
     - Answers are rendered as markdown (headings, lists, tables, quotes, links, task lists) with syntax-highlighted
       code blocks that have Copy and Insert. Raw HTML and images are never rendered.
     - Reasoning from thinking models is shown in a collapsible block and is not sent back to the model.
     - One-click starter prompts, a line showing what chat can see, New chat.
     - History of past conversations (open, delete, delete all).
     - The Open file, Project and Web buttons choose, per message, what chat can use.
R13. Project button (per message): adds related files from the open folder to the prompt.
R14. Web button (per message):
     - A model that lists the "tools" capability gets web_search and fetch_page and decides what to look up.
       Each tool call is shown as a short note above the reply.
     - Other models get one search whose results are pasted into the prompt.
     - Search engines: DuckDuckGo, Bing (public page), Google (API key and cx), SearXNG, Brave, Tavily, DeepSeek, Bocha.
       Settings for result count, a hard timeout and an optional proxy. Package questions also use registry lookups.
     - Only the chosen engine is queried. Registry lookups run only for package or version questions.
       "Test search" in Chat settings checks the engine, key and proxy.
R15. Tools section: CPU, RAM, GPU load and VRAM (NVIDIA), where each loaded model runs (Ollama),
     and buttons to unload one, the plugin's, or all models. Polling runs only while it is visible.
R16. JSON config: view, edit, paste, copy, import and export the whole config. Applying only fills the form.
R17. Login: each user can store a password (key button). It is kept in SecretStorage and sent as HTTP Basic auth
     to the chat server's origin only. A warning is shown when that address is plain http and not local.
=====================================================================
ASSUMPTIONS
=====================================================================
A1.  The inference server is Ollama or an OpenAI-compatible server (LM Studio, llama.cpp server, vLLM).
     Detection tries /api/tags, then /v1/models.
A2.  The autocomplete model supports fill-in-the-middle (e.g. qwen2.5-coder, deepseek-coder, codellama).
     A model that refuses the "suffix" field gets a hand-built fill-in-the-middle prompt instead.
     The chat model should be an instruct or chat model, although base coder models also answer.
A3.  The extension does not run the model itself. GPU/CPU placement is applied through Ollama's options
     (num_gpu 0 = CPU only, 999 = all layers on GPU, main_gpu = chosen GPU, omitted = server decides).
     OpenAI-compatible servers choose their device at launch, so these settings do not affect them.
A4.  "Auto" is the best default because Ollama already prefers the GPU when the model fits in VRAM.
     Changing the mode makes Ollama reload the model once.
A5.  Node 18+ and VS Code 1.85+. Requests use node:http(s) with hard timeouts, not fetch.
     "localhost" is changed to 127.0.0.1, because it can resolve to IPv6 while the server listens on IPv4 only.
A6.  The extension ID and name are "ai-assistant"; the display name "AI Assistant" is assumed.
A7.  Settings and chat history are stored unencrypted in globalState. This includes the optional search API key.
     Passwords are stored in SecretStorage. Chat history can contain code and reasoning text. 
     It can be turned off or deleted in the Chat tab.
A8.  Secret-like files (.env and *.env, .npmrc, .netrc, .htpasswd, private keys, certificates, keystores, tfstate and
     tfvars, secrets/credentials/service-account files, and the .ssh, .gnupg, .kube, .aws and .docker config folders)
     are never sent to a model, for completion, chat, project context or recent-file memory. Project context skips dependency, build
     and cache folders and does not resolve third-party imports.
A9.  Recent-file memory is in memory only. Chat history keeps at most 30 conversations of 200 messages.
A10. Completion is non-streaming with short outputs to keep latency low. Chat streams.
A11. GPU load and VRAM come from nvidia-smi, so they work on NVIDIA only. CPU and RAM are system-wide numbers
     from Node's os module, not per-process. Model placement comes from Ollama's /api/ps.
A12. Quantization is fixed inside the model file. The quantization setting only filters the fetched list.
A13. Chat reads the SAVED settings. The panel asks the user to save first when chat settings have unsaved changes.
A14. If chat and autocomplete use the same model with different context sizes, Ollama reloads the model
     when switching between them.
A15. The context window is limited to 512..4,194,304 tokens. The model's own limit still applies,
     and the server may cap it. Autocomplete sends at most about 24,000 characters of code, so a huge
     window mostly costs memory there.
A16. The chat status is checked (server reachable and model installed) when the view opens, after Save,
     and when the Chat tab is opened. It is not polled in the background.
A17. Browsing tools need a model with the "tools" capability. Ollama reports it through /api/show; when that cannot be
     read, tools are tried anyway and a refusal falls back to answering without them. The model decides when to
     browse. Tool calls are limited to 6 rounds per reply. fetch_page can jump to a topic with "find".
     Pages on this computer or the local network are never opened, and redirects
     are checked too. Without a proxy the host name is also resolved and checked. With a proxy, the proxy resolves
     names, so only the host name is checked. Page text is untrusted input and is labelled that way for the model.
A18. Web search depends on the network. The Search timeout is a hard overall deadline for one search.
     Proxy use follows the Search proxy field, then VS Code's http.proxy, then environment variables, then the
     Windows system proxy (registry, PAC as a best guess). SOCKS is not supported. System lookups run
     asynchronously and are cached for 30 s. On Windows, requests may go through curl.exe.
A19. The output log does not record individual completion requests, only failures. Connection checks, chat and
     test requests are logged.
=====================================================================
*/
