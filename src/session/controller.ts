import * as vscode from "vscode";
import { ConnectionError, Settings, Status } from "../shared/types";
import {
  buildBaseUrl,
  listModels,
  modelMatches,
  resetProviderCache,
  setLogger,
  warmup,
} from "../server/client";
import { needsReconnect, normalizeSettings } from "../shared/config";
import { applyLanguageRules } from "../shared/languages";
import { trackModel } from "../server/models";
import { UserStore } from "../session/users";
import { displayName } from "../shared/constants";

const ENABLED_KEY = "ai-assistant.enabled";

export class Controller implements vscode.Disposable {
  readonly users: UserStore;
  private _status: Status = "disabled";
  private _error = "";
  private _enabled: boolean;
  private timer?: NodeJS.Timeout;
  private runId = 0;
  private attempt = 0;
  private lostNotified = false;
  private ac?: AbortController;
  private emitter = new vscode.EventEmitter<void>();
  private switched = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  readonly onDidSwitchUser = this.switched.event;
  beforeConnect?: () => Promise<void>;

  constructor(
    private ctx: vscode.ExtensionContext,
    private log: vscode.OutputChannel,
  ) {
    this.users = new UserStore(ctx.globalState);
    this._enabled = ctx.globalState.get<boolean>(ENABLED_KEY, true);
    applyLanguageRules(this.settings.languages);
    setLogger(m => this.logLine(m));
  }

  get status() {
    return this._status;
  }
  get error() {
    return this._error;
  }
  get settings(): Settings {
    return this.users.active().settings;
  }
  get userId() {
    return this.users.active().id;
  }
  get userName() {
    return this.users.active().name;
  }
  get enabled() {
    return this._enabled;
  }

  private set(status: Status, error = "") {
    this._status = status;
    this._error = error;
    this.logLine(`status=${status}${error ? " error=" + error : ""}`);
    this.emitter.fire();
  }

  async init() {
    if (this._enabled) await this.connect(false);
    else this.set("disabled");
  }

  logLine(msg: string) {
    const safe = msg.replace(/(\/\/)[^\s/@]+@/g, "$1***@"); // hide user:pass@ in URLs
    this.log.appendLine(`[${new Date().toISOString()}] ${safe}`);
  }

  // save the active user's settings. only connection-related changes trigger a reconnect.
  async saveSettings(s: Settings): Promise<"off" | "reconnecting" | "applied"> {
    const next = normalizeSettings(s);
    const reconnect = needsReconnect(this.settings, next) || this._status !== "ready";
    await this.users.saveActive(next);
    applyLanguageRules(next.languages);
    this.logLine(`settings saved for ${this.userName}`);
    if (!this._enabled) {
      this.emitter.fire();
      return "off";
    }
    if (reconnect) {
      void this.connect(false);
      return "reconnecting";
    }
    this.emitter.fire();
    return "applied";
  }

  // ================= users
  async switchUser(id: string) {
    if (id === this.userId || !this.users.get(id)) return;
    this.cancel();

    clearTimeout(this.timer);
    await this.users.setActive(id);
    applyLanguageRules(this.settings.languages);
    this.logLine(`switched to user ${this.userName}`);
    this.switched.fire();
    if (this._enabled) void this.connect(false);
    else this.set("disabled");
  }
  async createUser(name: string) {
    const u = await this.users.create(name, this.settings); // starts as a copy of the current settings
    await this.switchUser(u.id);
  }
  async renameUser(name: string) {
    await this.users.rename(this.userId, name);
    this.emitter.fire();
  }
  async deleteUser(id: string): Promise<boolean> {
    const wasActive = id === this.userId;
    if (!(await this.users.remove(id))) return false;
    if (wasActive) {
      applyLanguageRules(this.settings.languages);
      this.cancel();

      this.switched.fire();
      if (this._enabled) void this.connect(false);
    }
    return true;
  }

  async start() {
    this._enabled = true;
    await this.ctx.globalState.update(ENABLED_KEY, true);
    await this.connect(false);
  }
  async restart() {
    await this.start();
  }
  async disable() {
    this.cancel();

    clearTimeout(this.timer);
    this._enabled = false;
    await this.ctx.globalState.update(ENABLED_KEY, false);
    this.set("disabled");
  }

  // connect, verify the model, warm it up, then switch to ready.
  private async connect(isRetry: boolean) {
    const id = ++this.runId;
    clearTimeout(this.timer);
    this.ac?.abort();
    const ac = (this.ac = new AbortController());
    if (!isRetry) {
      this.attempt = 0;
      resetProviderCache();
      this.set("starting");
    }
    const s = this.settings;
    if (!s.url.trim()) {
      this.set("error", "Not configured yet. Enter the server URL in the AI Assistant view.");
      return;
    }
    try {
      await this.beforeConnect?.();
      if (id !== this.runId) return;

      const { models } = await listModels(s, ac.signal);
      if (!s.model.trim())
        throw new ConnectionError(
          "No model selected yet. Pick one in the AI Assistant view.",
          "config",
        );
      if (models.length && !modelMatches(models, s.model)) {
        throw new ConnectionError(
          `The model "${s.model}" is not installed on the server.`,
          "model",
        );
      }
      await warmup(s, ac.signal);
      if (id !== this.runId) return;
      trackModel(buildBaseUrl(s.url, s.port), s.model);
      this.lostNotified = false;
      this.attempt = 0;
      this.set("ready");
      this.scheduleHealth(id);
    } catch (e: any) {
      if (id !== this.runId) return;
      this.onFailure(e, id);
    }
  }

  private onFailure(e: any, id: number) {
    const msg = e?.message ?? String(e);
    if (e instanceof ConnectionError && e.kind === "network") {
      this.set("reconnecting", msg);
      const delay = Math.min(30000, 3000 * 2 ** this.attempt++);
      this.timer = setTimeout(() => id === this.runId && void this.connect(true), delay);
    } else {
      this.set("error", msg);
    }
  }

  private scheduleHealth(id: number) {
    this.timer = setTimeout(async () => {
      if (id !== this.runId) return;
      try {
        const { models } = await listModels(this.settings, this.ac?.signal, { quiet: true });

        if (models.length && !modelMatches(models, this.settings.model)) {
          throw new ConnectionError(
            `The model "${this.settings.model}" is no longer available.`,
            "model",
          );
        }
        this.scheduleHealth(id);
      } catch (e: any) {
        if (id !== this.runId) return;
        if (!this.lostNotified) {
          this.lostNotified = true;
          void vscode.window
            .showWarningMessage(`${displayName}: connection lost. ${e?.message ?? ""}`, "Show Log")
            .then(c => c && vscode.commands.executeCommand("ai-assistant.showLog"));
        }
        this.onFailure(e, id);
      }
    }, 15000);
  }

  private cancel() {
    this.runId++;
    clearTimeout(this.timer);
    this.ac?.abort();
  }

  dispose() {
    this.cancel();
    clearTimeout(this.timer);
    this.emitter.dispose();
    this.switched.dispose();
  }
}
