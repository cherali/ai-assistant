import * as vscode from "vscode";
import { Controller } from "./session/controller";
import { Status } from "./shared/types";
import { displayName } from "./shared/constants";

const ICONS: Record<Status, string> = {
  disabled: "$(circle-slash)",
  starting: "$(loading~spin)",
  reconnecting: "$(loading~spin)", // not connected: show loading
  ready: "$(check)",
  error: "$(error)",
};

const LABELS: Record<Status, string> = {
  disabled: "Disabled",
  starting: "Starting…",
  reconnecting: "Reconnecting…",
  ready: "Connected",
  error: "Error",
};

export class StatusBar implements vscode.Disposable {
  private item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  private sub: vscode.Disposable;

  constructor(private c: Controller) {
    this.item.name = displayName;
    this.item.command = "ai-assistant.showDetails";
    this.sub = c.onDidChange(() => this.render());
    this.render();
    this.item.show();
  }

  // step 1: icon and text depend on status. The tooltip shows status and model on hover.
  private render() {
    const { status, settings, error } = this.c;
    this.item.text = `${ICONS[status]} ${displayName}`;
    this.item.backgroundColor =
      status === "error" ? new vscode.ThemeColor("statusBarItem.errorBackground") : undefined;
    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**${displayName}**\n\nStatus: ${LABELS[status]}\n\nModel: `);
    md.appendText(settings.model || "—");
    if (error) {
      md.appendMarkdown("\n\n");
      md.appendText(error); // escaped, so server text cannot inject links
    }

    this.item.tooltip = md;
  }

  dispose() {
    this.sub.dispose();
    this.item.dispose();
  }
}

// step 2: click opens a detail picker with only the useful actions.
interface Row extends vscode.QuickPickItem {
  run?: () => unknown;
}

export function showDetails(c: Controller) {
  const s = c.settings;
  const rows: Row[] = [
    { label: "Details", kind: vscode.QuickPickItemKind.Separator },
    { label: "$(pulse) Status", description: LABELS[c.status] },
    { label: "$(hubot) Model", description: s.model || "—" },
    { label: "$(globe) URL", description: s.url || "—" },
    { label: "$(plug) Port", description: s.port || "—" },
    { label: "$(chip) Resources", description: s.resource },
  ];
  if (c.error) rows.push({ label: "$(warning) Last error", description: c.error });
  rows.push({ label: "Actions", kind: vscode.QuickPickItemKind.Separator });
  if (c.status === "disabled") {
    rows.push({ label: "$(play) Start", run: () => c.start() });
  } else {
    rows.push({ label: "$(debug-restart) Restart", run: () => c.restart() });
    rows.push({ label: "$(stop-circle) Disable", run: () => c.disable() });
  }
  rows.push({
    label: "$(gear) Open settings",
    run: () => vscode.commands.executeCommand("ai-assistant.openSettings"),
  });

  const qp = vscode.window.createQuickPick<Row>();
  qp.title = displayName;
  qp.items = rows;
  qp.onDidAccept(() => {
    const picked = qp.selectedItems[0];
    if (picked?.run) {
      qp.hide();
      void picked.run();
    }
  });
  qp.onDidHide(() => qp.dispose());
  qp.show();
}
