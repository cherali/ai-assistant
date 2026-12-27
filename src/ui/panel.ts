import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { readFileSync } from "fs";
import { randomBytes } from "crypto";
import { Controller } from "../session/controller";
import {
  buildBaseUrl,
  listModelInfos,
  listModels,
  modelMatches,
  request,
  streamChat,
  testConnection,
} from "../server/client";
import { buildChatMessages, ChatContext, isSecretFile } from "../chat/chatCore";
import { ChatStore, KV, chatKey, newId } from "../chat/chatStore";
import { buildProjectContext } from "../chat/projectContext";
import {
  chatBudgets,
  chatTarget,
  exportConfigJson,
  normalizeSettings,
  parseConfigJson,
} from "../shared/config";
import { GpuDevice, listGpus } from "../server/gpu";
import { trackModel, unloadAll, unloadModel, unloadTracked } from "../server/models";
import { ChatMessage, ChatSettings, ChatState, Settings } from "../shared/types";
import { Target, UsageMonitor } from "../server/usage";
import { proxyLabel, searchQuery, webSearch } from "../chat/webSearch";
import {
  applyCredentials,
  hasPassword,
  isInsecureRemote,
  setPassword,
} from "../server/credentials";

// messages that come from the webview. Every field is optional because the page is untrusted input.
interface WebMsg {
  type: string;
  id?: string;
  name?: string;
  server?: string;
  scope?: string;
  target?: string;
  text?: string;
  on?: boolean;
  project?: boolean;
  settings?: unknown;
  web?: boolean;
  file?: boolean;
  turn?: number;
  old?: string;
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const errStack = (e: unknown): string => (e instanceof Error ? (e.stack ?? e.message) : String(e));
const isAbort = (e: unknown): boolean => (e as { kind?: string } | undefined)?.kind === "aborted";

export class PanelProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private readonly monitor: UsageMonitor;
  private usageWanted = false;
  private store: ChatStore;
  private sessionId: string = newId();
  private history: ChatMessage[] = [];
  private chatAbort?: AbortController;
  private chatState: ChatState = "off";
  private chatText = "";
  private checkId = 0;
  private gpus?: GpuDevice[];
  private editorTimer?: NodeJS.Timeout;
  private readonly toolsCache = new Map<string, boolean>(); // "server|model" -> can the model call tools?
  private readonly disposables: vscode.Disposable[] = [];
  private viewDisposables: vscode.Disposable[] = [];

  constructor(
    private readonly c: Controller,
    private readonly state: KV,
    private readonly extUri: vscode.Uri,
  ) {
    this.store = new ChatStore(state, chatKey(c.userId));
    this.loadLatest();
    this.monitor = new UsageMonitor(
      () => this.targets(),
      sample => this.post({ type: "usageSample", sample }),
    );
    this.disposables.push(
      c.onDidChange(() => this.pushStatus()),
      c.onDidSwitchUser(() => this.onUserSwitched()),
      vscode.window.onDidChangeActiveTextEditor(() => this.queueEditorInfo()),
      vscode.window.onDidChangeTextEditorSelection(() => this.queueEditorInfo()),
    );
    void this.applyAuth();
  }

  private loadLatest(): void {
    const latest = this.store.list()[0];
    this.sessionId = latest?.id ?? newId();
    this.history = latest ? [...latest.messages] : [];
  }

  // the login for the chat server: the user's name plus the password kept in SecretStorage.
  // pass other settings (an unsaved form) to try a different chat server.
  private async applyAuth(s: Settings = this.c.settings): Promise<void> {
    let base = "";
    try {
      const t = chatTarget(s);
      base = buildBaseUrl(t.url, t.port);
    } catch {
      // no valid chat address yet
    }
    await applyCredentials(this.c.userId, this.c.userName, base);
  }

  // step 1: set up the webview and route its messages. Errors are logged, never swallowed.
  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.viewDisposables.forEach(d => d.dispose());
    this.viewDisposables = [];
    const vd = this.viewDisposables;

    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extUri, "media")],
    };
    const nonce = randomBytes(16).toString("base64");
    const media = (f: string) =>
      view.webview.asWebviewUri(vscode.Uri.joinPath(this.extUri, "media", f)).toString();
    const file = vscode.Uri.joinPath(this.extUri, "media", "index.html").fsPath;
    const values: Record<string, string> = {
      nonce,
      cspSource: view.webview.cspSource,
      script: media("webview.js"),
      css: media("webview.css"),
    };
    view.webview.html = readFileSync(file, "utf8").replace(
      /\{\{(\w+)\}\}/g,
      (_m, k: string) => values[k] ?? "",
    );

    view.webview.onDidReceiveMessage(
      (m: WebMsg) => {
        this.onMessage(m).catch((e: unknown) => {
          this.c.logLine(`panel error (${m?.type}): ${errStack(e)}`);
          this.post({
            type: "result",
            ok: false,
            message: `Something unexpected happened: ${errMsg(e)}`,
          });
        });
      },
      undefined,
      vd,
    );
    view.onDidChangeVisibility(
      () => {
        if (!view.visible) this.monitor.stop();
        else if (this.usageWanted) this.monitor.start();
      },
      undefined,
      vd,
    );
    view.onDidDispose(
      () => {
        this.monitor.stop();
        this.usageWanted = false;
        this.view = undefined;
        vd.forEach(d => d.dispose());
        vd.length = 0;
      },
      undefined,
      vd,
    );
  }

  dispose(): void {
    this.monitor.stop();
    this.chatAbort?.abort();
    clearTimeout(this.editorTimer);
    this.disposables.forEach(d => d.dispose());
    this.viewDisposables.forEach(d => d.dispose());
  }

  private post(msg: unknown): void {
    void this.view?.webview.postMessage(msg);
  }
  private pushStatus(): void {
    this.post({
      type: "status",
      status: this.c.status,
      error: this.c.error,
      model: this.c.settings.model,
    });
  }
  // "locked" marks users who have a password saved (the page shows a key next to the name).
  private async userList(): Promise<{ id: string; name: string; locked: boolean }[]> {
    return Promise.all(
      this.c.users
        .list()
        .map(async u => ({ id: u.id, name: u.name, locked: await hasPassword(u.id) })),
    );
  }
  private async pushUsers(): Promise<void> {
    this.post({ type: "users", active: this.c.userId, list: await this.userList() });
  }

  // the servers to ask for loaded models: autocomplete, and chat when it is on.
  private targets(): Target[] {
    const s = this.c.settings;
    const list: Target[] = [{ url: s.url, port: s.port }];
    if (s.chat.enabled) {
      const t = chatTarget(s);
      list.push({ url: t.url, port: t.port });
    }
    return list;
  }
  private bases(): string[] {
    const out: string[] = [];
    for (const t of this.targets()) {
      try {
        out.push(buildBaseUrl(t.url, t.port));
      } catch {
        // no URL yet
      }
    }
    return out;
  }
  private restartMonitor(): void {
    if (!this.usageWanted) return;
    this.monitor.stop();
    this.monitor.start();
  }
  private sessions(): { id: string; title: string; updatedAt: number; count: number }[] {
    return this.store
      .list()
      .map(s => ({ id: s.id, title: s.title, updatedAt: s.updatedAt, count: s.messages.length }));
  }

  // step 2: the open file, for the "Open file" button in the chat toolbar.
  private editorInfo(): { file: string; secret?: boolean; selLines?: number } {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !["file", "untitled"].includes(ed.document.uri.scheme)) return { file: "" };
    const d = ed.document;
    return {
      file: path.basename(d.fileName),
      secret: isSecretFile(d.fileName),
      selLines: ed.selection.isEmpty ? 0 : ed.selection.end.line - ed.selection.start.line + 1,
    };
  }
  private queueEditorInfo(): void {
    clearTimeout(this.editorTimer);
    this.editorTimer = setTimeout(
      () => this.post({ type: "editorInfo", info: this.editorInfo() }),
      200,
    );
  }

  // step 3: chat status for the header and the Chat tab.
  private setChat(state: ChatState, text: string): void {
    this.chatState = state;
    this.chatText = text;
    this.post({ type: "chatStatus", state, text });
  }

  private async checkChat(): Promise<void> {
    const s = this.c.settings;
    if (!s.chat.enabled) {
      this.setChat("off", "Turned off. Enable it in Setup if you want it.");
      return;
    }
    if (this.chatAbort) return; // a reply is running, so it is obviously working
    const t = chatTarget(s);
    if (!t.url.trim()) {
      this.setChat("error", "No server set.");
      return;
    }
    if (!t.model) {
      this.setChat("error", "No chat model chosen yet.");
      return;
    }
    const id = ++this.checkId;
    this.setChat("checking", `Checking ${t.model}…`);
    try {
      await this.applyAuth(s);
      const { models } = await listModels({ url: t.url, port: t.port });
      if (id !== this.checkId) return;
      if (models.length && !modelMatches(models, t.model)) {
        this.setChat("error", `The model "${t.model}" is not installed on the chat server.`);
      } else {
        this.setChat("ready", `${t.model} is ready.`);
      }
    } catch (e: unknown) {
      if (id === this.checkId) this.setChat("error", `Can't reach the chat server. ${errMsg(e)}`);
    }
  }

  // everything the page needs for the active user.
  private async sendInit(): Promise<void> {
    if (!this.gpus) this.gpus = await listGpus();
    await this.applyAuth();
    this.post({
      type: "init",
      settings: this.c.settings,
      status: this.c.status,
      error: this.c.error,
      model: this.c.settings.model,
      chatState: this.chatState,
      chatText: this.chatText,
      chatMessages: this.history,
      sessionId: this.sessionId,
      sessions: this.sessions(),
      editor: this.editorInfo(),
      gpus: this.gpus,
      platform: process.platform,
      users: { active: this.c.userId, list: await this.userList() },
    });
  }

  // A different user is now active: drop everything that belongs to the previous one.
  private onUserSwitched(): void {
    this.chatAbort?.abort();
    this.chatAbort = undefined;
    this.store = new ChatStore(this.state, chatKey(this.c.userId));
    this.loadLatest();
    this.chatState = "off";
    this.restartMonitor();
    void this.sendInit().then(() => this.checkChat());
  }

  // step 4: handle messages from the webview.
  private async onMessage(m: WebMsg): Promise<void> {
    switch (m.type) {
      case "ready":
        this.usageWanted = false;
        this.monitor.stop();
        await this.sendInit();
        void this.checkChat();
        break;

      case "save": {
        const s: Settings = normalizeSettings(m.settings);
        const outcome = await this.c.saveSettings(s);
        await this.applyAuth(); // the chat address may have changed
        const model = s.model || "your model";
        const message =
          outcome === "off"
            ? "Saved. Autocomplete is off, so press Start to use it."
            : outcome === "reconnecting"
              ? `Saved. Connecting to ${model} now.`
              : "Saved. It takes effect from your next suggestion.";
        this.toolsCache.clear(); // the model or server may have changed
        this.post({ type: "result", ok: true, message, settings: s });
        this.restartMonitor();
        void this.checkChat();
        break;
      }

      case "fetch": {
        const s: Settings = normalizeSettings(m.settings);
        const target = m.target === "chat" ? "chat" : "main";
        const server = target === "chat" ? chatTarget(s) : s;
        this.c.logLine(
          `fetching ${target} models from ${server.url}${server.port ? ":" + server.port : ""}`,
        );
        try {
          if (target === "chat") await this.applyAuth(s); // use the address typed in the form, saved or not
          const { models, provider } = await listModelInfos({ url: server.url, port: server.port });
          this.c.logLine(`fetched ${models.length} models (${provider})`);
          this.post({
            type: "models",
            target,
            infos: models,
            message: models.length
              ? `Found ${models.length} model${models.length === 1 ? "" : "s"} on your server. Pick one from the list.`
              : "The server is reachable, but it has no models installed. You can still type a name yourself.",
          });
        } catch (e: unknown) {
          this.c.logLine(`fetch models failed: ${errMsg(e)}`);
          this.post({
            type: "models",
            target,
            infos: [],
            error: `Couldn't load the model list. ${errMsg(e)}. You can still type the model name yourself.`,
          });
        } finally {
          if (target === "chat") await this.applyAuth(); // back to the saved address
        }
        break;
      }

      case "test": {
        const r = await testConnection(normalizeSettings(m.settings));
        this.c.logLine(`test: ${r.ok ? "OK" : "FAILED"} ${r.message}`);
        this.post({ type: "result", ok: r.ok, message: r.message });
        break;
      }

      case "start":
        await this.c.start();
        break;
      case "restart":
        await this.c.restart();
        break;
      case "disable":
        await this.c.disable();
        break;
      case "showLog":
        await vscode.commands.executeCommand("ai-assistant.showLog");
        break;

      case "usageToggle":
        this.usageWanted = !!m.on;
        if (this.usageWanted) this.monitor.start();
        else this.monitor.stop();
        break;

      // ----- users -----
      case "userSwitch":
        await this.c.switchUser(String(m.id));
        await this.applyAuth();
        await this.pushUsers();
        break;
      case "userNew": {
        const name = await vscode.window.showInputBox({
          prompt: "Name of the new user (starts with a copy of your current settings)",
          validateInput: v => (v.trim() ? undefined : "Enter a name"),
        });
        if (name?.trim()) await this.c.createUser(name.trim());
        await this.applyAuth();
        await this.pushUsers();
        break;
      }
      case "userRename": {
        const name = await vscode.window.showInputBox({
          prompt: "New name",
          value: this.c.userName,
          validateInput: v => (v.trim() ? undefined : "Enter a name"),
        });
        if (name?.trim()) await this.c.renameUser(name.trim());
        await this.applyAuth(); // the name is the login name
        await this.pushUsers();
        break;
      }
      case "userDelete": {
        const id = this.c.userId;
        const pick = await vscode.window.showWarningMessage(
          `Delete user "${this.c.userName}" with their settings and chat history?`,
          { modal: true },
          "Delete",
        );
        if (pick !== "Delete") break;
        if (await this.c.deleteUser(id)) {
          await this.state.update(chatKey(id), undefined);
          await setPassword(id, ""); // no secret left behind
        } else {
          this.post({ type: "result", ok: false, message: "You need at least one user." });
        }
        await this.applyAuth();
        await this.pushUsers();
        break;
      }
      case "userPassword": {
        const id = this.c.userId;
        const name = this.c.userName;
        const pass = await vscode.window.showInputBox({
          title: `Password for "${name}"`,
          prompt: `Sent to your chat server as a login (username "${name}"). Leave empty to remove it.`,
          password: true,
          ignoreFocusOut: true,
        });
        if (pass === undefined) break; // cancelled: keep the old one
        if (id !== this.c.userId) break; // the user changed while the box was open
        await setPassword(id, pass);
        await this.applyAuth();
        await this.pushUsers();
        let warn = "";
        try {
          const t = chatTarget(this.c.settings);
          if (pass && isInsecureRemote(buildBaseUrl(t.url, t.port))) {
            warn =
              " Warning: this server address starts with http, so the password travels unencrypted. Use https if you can.";
          }
        } catch {
          // no valid address yet
        }
        this.c.logLine(`password ${pass ? "set" : "removed"} for user "${name}"`);
        this.post({
          type: "result",
          ok: true,
          message:
            (pass ? "Password saved for this user." : "Password removed for this user.") + warn,
        });
        void this.checkChat();
        break;
      }

      // ================= unload models
      case "unload": {
        try {
          let n = 0;
          if (m.scope === "one") {
            const server = String(m.server);
            if (!this.bases().includes(server))
              throw new Error("That is not one of your configured servers.");
            await unloadModel(server, String(m.name));
            n = 1;
          } else if (m.scope === "mine") {
            n = await unloadTracked();
          } else {
            n = await unloadAll(this.bases());
          }
          this.c.logLine(`unloaded ${n} model(s) (${m.scope})`);
          this.post({
            type: "result",
            ok: true,
            message: n
              ? `Unloaded ${n} model${n === 1 ? "" : "s"}. The next request loads it again.`
              : "Nothing to unload.",
          });
        } catch (e: unknown) {
          this.post({ type: "result", ok: false, message: `Couldn't unload: ${errMsg(e)}` });
        }
        this.restartMonitor();
        break;
      }

      // ================= chat
      case "chatCheck":
        void this.checkChat();
        this.post({ type: "editorInfo", info: this.editorInfo() });
        break;
      case "chatSend":
        await this.chatSend(String(m.text ?? ""), !!m.project, !!m.web, m.file !== false);
        break;
      case "chatRegen": {
        if (this.chatAbort) break;
        const n = this.history.length;
        if (
          n >= 2 &&
          this.history[n - 1].role === "assistant" &&
          this.history[n - 2].role === "user"
        ) {
          const text = this.history[n - 2].content;
          this.history = this.history.slice(0, n - 2);
          await this.chatSend(text, !!m.project, !!m.web, m.file !== false);
        }
        break;
      }
      case "chatEdit": {
        if (this.chatAbort) break;
        const userIdx = this.history
          .map((x, i) => (x.role === "user" ? i : -1))
          .filter(i => i >= 0);
        const turn = Number(m.turn);
        let at =
          Number.isInteger(turn) &&
          turn >= 0 &&
          turn < userIdx.length &&
          this.history[userIdx[turn]].content === m.old
            ? userIdx[turn]
            : -1;
        for (let i = userIdx.length - 1; at < 0 && i >= 0; i--)
          if (this.history[userIdx[i]].content === m.old) at = userIdx[i];
        if (at >= 0) this.history = this.history.slice(0, at); // drop the edited message and everything after it
        await this.chatSend(String(m.text ?? ""), !!m.project, !!m.web, m.file !== false);
        break;
      }
      case "chatStop":
        this.chatAbort?.abort();
        break;
      case "chatNew":
        this.openSession(newId(), []);
        break;
      case "chatOpen": {
        const found = this.store.get(String(m.id));
        if (found) this.openSession(found.id, [...found.messages]);
        break;
      }
      case "chatDelete":
        await this.store.remove(String(m.id));
        if (m.id === this.sessionId) this.openSession(newId(), []);
        else this.post({ type: "chatSessions", sessions: this.sessions() });
        break;
      case "chatClearAll":
        await this.store.clear();
        this.openSession(newId(), []);
        break;
      case "copyText":
        await vscode.env.clipboard.writeText(String(m.text ?? ""));
        break;
      case "chatInsert": {
        const ed = vscode.window.activeTextEditor;
        if (!ed) {
          this.post({
            type: "chatNote",
            text: "Open a file in the editor first, then press Insert.",
          });
          break;
        }
        await ed.edit(b => b.replace(ed.selection, String(m.text ?? "")));
        break;
      }
      case "searchTest": {
        const chat = normalizeSettings(m.settings).chat;
        const t0 = Date.now();
        try {
          const r = await webSearch(chat, searchQuery("latest stable Node.js release"), 3000);
          const secs = ((Date.now() - t0) / 1000).toFixed(1);
          const n = r.hits.length;
          this.c.logLine(
            `search test (${chat.searchEngine}): ${n} result(s) via ${r.via} in ${secs} s`,
          );
          this.post({
            type: "searchResult",
            ok: true,
            message: `Web search success (${chat.searchEngine}). Took in ${secs} s.`,
          });
        } catch (e: unknown) {
          const err = errMsg(e);
          this.c.logLine(
            `search test (${chat.searchEngine}, Failed after ${Date.now() - t0} ms. \n Reason: ${err}`,
          );
          // only the raw reason is sent. the page turns it into a plain sentence.
          this.post({ type: "searchResult", ok: false, message: err });
        }
        break;
      }

      // ================= JSON
      case "applyJson":
        this.replyJson(String(m.text ?? ""));
        break;
      case "pasteJson":
        this.replyJson(await vscode.env.clipboard.readText());
        break;
      case "importFile": {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          filters: { JSON: ["json"] },
        });
        if (!picked?.[0]) break;
        const st = await vscode.workspace.fs.stat(picked[0]);
        if (st.size > 1_000_000) {
          this.post({
            type: "result",
            ok: false,
            message: "That file is too large to be a settings file.",
          });
          break;
        }
        const bytes = await vscode.workspace.fs.readFile(picked[0]);
        this.replyJson(Buffer.from(bytes).toString("utf8"));
        break;
      }
      case "copyJson":
        await vscode.env.clipboard.writeText(String(m.text ?? ""));
        this.post({ type: "result", ok: true, message: "Copied the JSON to your clipboard." });
        break;
      case "exportFile": {
        const parsed = parseConfigJson(String(m.text ?? ""), this.c.settings);
        if (!parsed.ok || !parsed.settings) {
          this.post({
            type: "result",
            ok: false,
            message: parsed.error ?? "Fix the JSON before exporting.",
          });
          break;
        }
        const dest = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(path.join(os.homedir(), "ai-assistant.config.json")),
          filters: { JSON: ["json"] },
        });
        if (!dest) break;
        await vscode.workspace.fs.writeFile(
          dest,
          Buffer.from(exportConfigJson(parsed.settings), "utf8"),
        );
        this.post({
          type: "result",
          ok: true,
          message: `Exported your settings to ${dest.fsPath}.`,
        });
        break;
      }
    }
  }

  private replyJson(text: string): void {
    const r = parseConfigJson(text, this.c.settings);
    this.post({
      type: "jsonParsed",
      ok: r.ok,
      error: r.error,
      warnings: r.warnings,
      settings: r.settings,
      text: r.ok && r.settings ? exportConfigJson(r.settings) : text,
    });
  }

  // step 5: switch to another conversation (or a fresh one). a running reply is stopped first.
  private openSession(id: string, messages: ChatMessage[]): void {
    this.chatAbort?.abort();
    this.chatAbort = undefined;
    this.sessionId = id;
    this.history = messages;
    this.post({ type: "chatLoaded", id, messages, sessions: this.sessions() });
    if (this.chatState === "working") void this.checkChat();
  }

  // step 6: chat. Uses the saved settings, streams the reply and saves the conversation.
  // "file" is the state of the open file button. when it is off, nothing from the editor is sent.
  private editorContext(chat: ChatSettings, file = true): ChatContext {
    if (!file) return {};
    const ed = vscode.window.activeTextEditor;
    if (!ed || !["file", "untitled"].includes(ed.document.uri.scheme)) return {};
    const d = ed.document;
    if (isSecretFile(d.fileName)) return {};
    const ctx: ChatContext = { fileName: path.basename(d.fileName), languageId: d.languageId };
    if (chat.includeSelection && !ed.selection.isEmpty) ctx.selection = d.getText(ed.selection);
    if (chat.includeFile) {
      // a bigger chat window can see more lines around the cursor.
      const span = Math.min(2000, Math.max(150, Math.round(chat.contextSize / 40)));
      const line = ed.selection.active.line;
      const range = new vscode.Range(
        Math.max(0, line - span),
        0,
        Math.min(d.lineCount - 1, line + span),
        1e6,
      );
      ctx.fileText = d.getText(range);
    }
    return ctx;
  }

  // the project text goes into the first system message, so the model sees one consistent instruction block.
  private async addProject(
    messages: ChatMessage[],
    chat: ChatSettings,
    question: string,
  ): Promise<void> {
    const budget = Math.min(60000, Math.floor(chat.contextSize * 4 * 0.35)); // about 35% of the window, in characters
    const p = await buildProjectContext({
      active: vscode.window.activeTextEditor?.document,
      question,
      budgetChars: budget,
    });
    this.c.logLine(`chat read ${p.files.length} project file(s): ${p.files.join(", ") || "none"}`);
    if (!p.text) {
      this.post({
        type: "chatNote",
        text: "Project is on, but no folder is open in VS Code, so there was nothing to read.",
      });
      return;
    }
    const first = messages[0];
    if (first && first.role === "system")
      messages[0] = { ...first, content: first.content + "\n\n" + p.text };
    else messages.unshift({ role: "system", content: p.text });
  }

  // asks Ollama whether the model lists "tools" among its capabilities.
  // when that cannot be found out (another kind of server, an older Ollama), tools are tried anyway.
  private async modelHasTools(
    url: string,
    port: string,
    model: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    let base: string;
    try {
      base = buildBaseUrl(url, port);
    } catch {
      return true;
    }
    const key = `${base}|${model}`;
    const known = this.toolsCache.get(key);
    if (known !== undefined) return known;
    try {
      const j = await request("POST", base + "/api/show", { model }, 5000, signal, { quiet: true });
      if (Array.isArray(j?.capabilities)) {
        const ok = (j.capabilities as unknown[]).includes("tools");
        this.toolsCache.set(key, ok);
        this.c.logLine(`${model} capabilities: ${(j.capabilities as unknown[]).join(", ")}`);
        return ok;
      }
    } catch {
      // not Ollama, or no answer: fall through
    }
    return true;
  }

  // fallback for models without tools: search first, then put the results in front of the user's question. the results are untrusted web text, so they go in the user message, not the system message.
  private async addWeb(
    messages: ChatMessage[],
    chat: ChatSettings,
    question: string,
    signal: AbortSignal,
  ): Promise<void> {
    const query = searchQuery(question);
    const budget = Math.min(6000, Math.floor(chat.contextSize * 4 * 0.2));
    this.post({ type: "chatPhase", text: `Searching the web (${chat.searchEngine})…` });
    const t0 = Date.now();
    try {
      const r = await webSearch(chat, query, budget, signal);
      this.c.logLine(
        `web search (${chat.searchEngine}) "${query}": ${r.hits.length} result(s) in ${Date.now() - t0} ms: ${r.hits.map(h => h.url).join(", ")}`,
      );
      const i = messages.length - 1;
      const last = messages[i];
      if (last && last.role === "user") {
        messages[i] = { ...last, content: `${r.text}\n\n---\nUser question:\n${last.content}` };
      } else {
        messages.push({ role: "user", content: r.text });
      }
    } catch (e: unknown) {
      if (signal.aborted) return;
      this.c.logLine(
        `web search failed after ${Date.now() - t0} ms (${await proxyLabel(chat)}): ${errMsg(e)}`,
      );
      this.post({
        type: "chatWebNote",
        text: `Web search failed (${errMsg(e)}). Answered without it.`,
      });
    } finally {
      this.post({ type: "chatPhase", text: "Thinking…" });
    }
  }

  private async chatSend(text: string, project: boolean, web: boolean, file = true): Promise<void> {
    const s = this.c.settings;
    const chat = s.chat;
    const fail = (error: string): void => this.post({ type: "chatDone", error });
    if (!text.trim()) return;
    if (!chat.enabled) return fail("Chat is turned off. Switch it on in Setup and press Save.");
    if (this.chatAbort) return fail("Please wait for the current reply to finish, or press Stop.");
    const target = chatTarget(s);
    if (!target.url.trim()) return fail("Add a server URL first.");
    if (!target.model) return fail("Pick a chat model first.");

    const sid = this.sessionId;
    const uid = this.c.userId;
    const base = this.history;
    const ac = new AbortController();
    this.chatAbort = ac; // set early, so a second send cannot start while the project is being read
    const userTs = Date.now();

    let messages: ChatMessage[];
    let browse = false;
    try {
      await this.applyAuth(s); // login for the chat server, before the first request
      messages = buildChatMessages(
        chat,
        base,
        text,
        this.editorContext(chat, file),
        chatBudgets(chat.contextSize, chat.maxTokens),
      );
      if (project) {
        try {
          await this.addProject(messages, chat, text);
        } catch (e: unknown) {
          this.c.logLine(`project context failed: ${errMsg(e)}`);
          this.post({ type: "chatNote", text: `Could not read the project: ${errMsg(e)}` });
        }
      }
      if (web) {
        browse = await this.modelHasTools(target.url, target.port, target.model, ac.signal);
        if (!browse) {
          this.post({
            type: "chatWebNote",
            text: `${target.model} has no tools capability, so search results are added to the prompt instead.`,
          });
          await this.addWeb(messages, chat, text, ac.signal);
        }
      }
    } catch (e: unknown) {
      if (this.chatAbort === ac) this.chatAbort = undefined; // never leave chat locked
      return fail(errMsg(e));
    }

    this.c.logLine(
      `chat (${this.c.userName}): sending ${messages.length} messages to ${target.model}` +
        `${file ? "" : " (no open file)"}${project ? " (with project)" : ""}${browse ? " (browsing tools)" : ""}`,
    );
    try {
      trackModel(buildBaseUrl(target.url, target.port), target.model);
    } catch {
      // an invalid URL is reported by the request below
    }
    this.setChat("working", `${target.model} is replying…`);
    this.post({ type: "chatStart" });

    // tokens are batched every 40 ms so the webview is not flooded.
    let reply = "";
    let thought = "";
    let pending = "";
    let pendingThink = "";
    let flushTimer: NodeJS.Timeout | undefined;
    const flush = (): void => {
      flushTimer = undefined;
      if (sid === this.sessionId) {
        if (pendingThink) this.post({ type: "chatToken", text: pendingThink, think: true });
        if (pending) this.post({ type: "chatToken", text: pending });
      }
      pending = "";
      pendingThink = "";
    };

    let failure: unknown;
    try {
      await streamChat(
        s,
        messages,
        (t: string, thinking?: boolean) => {
          if (thinking) {
            thought += t;
            pendingThink += t;
          } else {
            reply += t;
            pending += t;
          }
          if (!flushTimer) flushTimer = setTimeout(flush, 40);
        },
        ac.signal,
        {
          browse,
          onStatus: (line: string) => {
            if (sid === this.sessionId) this.post({ type: "chatWebNote", text: line });
          },
        },
      );
    } catch (e: unknown) {
      failure = e;
    }
    clearTimeout(flushTimer);
    flush();
    if (this.chatAbort === ac) this.chatAbort = undefined;
    if (uid !== this.c.userId) return; // the user switched meanwhile: this reply belongs to someone else's session

    const replyTs = Date.now();

    // save what was said, even if the reply was cut short.
    if (reply.trim()) {
      const userMsg: ChatMessage = { role: "user", content: text, ts: userTs };
      const botMsg: ChatMessage = {
        role: "assistant",
        content: reply,
        ts: replyTs,
        ...(thought ? { thinking: thought } : {}),
      };
      const next: ChatMessage[] = [...base, userMsg, botMsg].slice(-200);
      if (sid === this.sessionId) this.history = next;
      if (chat.saveHistory) {
        await this.store.save(sid, next);
        this.post({ type: "chatSessions", sessions: this.sessions() });
      }
    }
    if (sid !== this.sessionId) return;

    if (failure !== undefined && !isAbort(failure)) {
      this.c.logLine(`chat failed: ${errMsg(failure)}`);
      this.setChat("error", `The last reply failed. ${errMsg(failure)}`);
      this.post({ type: "chatDone", error: errMsg(failure), ts: replyTs });
    } else {
      this.setChat("ready", `${target.model} is ready.`);
      this.post({ type: "chatDone", ts: replyTs });
    }
  }

  refreshAuth(): Promise<void> {
    return this.applyAuth();
  }
}
