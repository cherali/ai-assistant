import * as vscode from "vscode";
import { isSecretFile } from "../chat/chatCore";
import { completeDetailed } from "../server/client";
import { Controller } from "../session/controller";
import { budgetsFor } from "../shared/config";
import { cleanCompletion } from "./cleanup";
import { instructionHeader } from "./instructions";
import { buildPrompt, detectStyle, RecentContext } from "./prompt";

const STYLE_SCAN = 20000;

// a debounce that ends the moment the request is cancelled, and never leaves a listener behind.
function sleep(ms: number, token: vscode.CancellationToken): Promise<void> {
  return new Promise(resolve => {
    if (token.isCancellationRequested) return resolve();
    let sub: vscode.Disposable | undefined;
    const t = setTimeout(() => {
      sub?.dispose();
      resolve();
    }, ms);
    sub = token.onCancellationRequested(() => {
      clearTimeout(t);
      sub?.dispose();
      resolve();
    });
  });
}

export class CompletionProvider implements vscode.InlineCompletionItemProvider, vscode.Disposable {
  private cache = new Map<string, string>();
  private inflight?: AbortController;

  constructor(
    private c: Controller,
    private recent: () => RecentContext,
  ) {}

  dispose(): void {
    this.inflight?.abort();
    this.cache.clear();
  }

  async provideInlineCompletionItems(
    doc: vscode.TextDocument,
    pos: vscode.Position,
    ictx: vscode.InlineCompletionContext,
    token: vscode.CancellationToken,
  ) {
    if (this.c.status !== "ready") return;
    if (ictx.selectedCompletionInfo) return;
    if (!["file", "untitled"].includes(doc.uri.scheme) || isSecretFile(doc.fileName)) return;
    const s = this.c.settings;
    const uid = this.c.userId;

    if (s.debounceMs > 0) await sleep(s.debounceMs, token);
    if (token.isCancellationRequested || uid !== this.c.userId) return;

    const b = budgetsFor(s.contextSize);
    const before = doc.getText(
      new vscode.Range(new vscode.Position(Math.max(0, pos.line - 200), 0), pos),
    );
    const after = doc.getText(
      new vscode.Range(pos, new vscode.Position(Math.min(doc.lineCount - 1, pos.line + 80), 1e6)),
    );
    if (!before.trim()) return;
    const linePrefix = doc.lineAt(pos.line).text.slice(0, pos.character);

    // only the first 20000 characters are used, so only those are copied (was: the whole file on every keystroke).
    const style = s.learnStyle
      ? detectStyle(
          doc.getText(new vscode.Range(new vscode.Position(0, 0), doc.positionAt(STYLE_SCAN))),
          doc.languageId,
        )
      : undefined;
    const snippets = s.useRecentFiles
      ? this.recent().get(doc.languageId, doc.uri.toString(), b.snippets)
      : [];
    const { prompt, suffix } = buildPrompt({
      prefix: before,
      suffix: after,
      fileName: doc.fileName.split(/[\\/]/).pop() ?? doc.fileName,
      languageId: doc.languageId,
      style,
      snippets,
      maxPrefix: b.prefix,
      maxSuffix: b.suffix,
    });

    const header = s.promptOn ? instructionHeader(s.prompt, doc.languageId, doc.fileName) : "";
    const key = `${uid}|${s.model}|${s.contextSize}|${s.maxTokens}|${s.temperature}|${doc.languageId}|${header}|${before.slice(-600)}|${after.slice(0, 200)}`;
    let text = this.cache.get(key);
    if (text !== undefined) {
      this.cache.delete(key); // a real LRU: a hit moves the entry to the newest slot
      this.cache.set(key, text);
    }

    if (text === undefined) {
      this.inflight?.abort();
      const ac = new AbortController();
      this.inflight = ac;
      const sub = token.onCancellationRequested(() => ac.abort());
      try {
        const raw = await completeDetailed(
          s,
          { prompt: header + prompt, suffix, quiet: true },
          ac.signal,
        );
        text = cleanCompletion(raw.text, {
          linePrefix,
          suffix: after,
          truncated: raw.truncated,
          languageId: doc.languageId,
        });
      } catch (e: any) {
        if (e?.kind !== "aborted") this.c.logLine(`completion failed: ${e?.message}`);
        return;
      } finally {
        sub.dispose();
        if (this.inflight === ac) this.inflight = undefined;
      }
      if (uid !== this.c.userId) return;
      if (text) {
        this.cache.set(key, text);
        if (this.cache.size > 50) this.cache.delete(this.cache.keys().next().value as string);
      }
    }
    if (!text || token.isCancellationRequested) return;
    return [new vscode.InlineCompletionItem(text, new vscode.Range(pos, pos))];
  }
}
