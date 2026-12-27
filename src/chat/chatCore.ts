import { ChatMessage, ChatSettings, Provider } from "../shared/types";

export interface ChatContext {
  fileName?: string;
  languageId?: string;
  selection?: string;
  fileText?: string;
}

export interface ParsedLine {
  text?: string;
  done?: boolean;
  error?: string;
}

const SECRET_NAME =
  /^(\.env(\..*)?|.*\.env|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.htpasswd|\.pgpass|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|secrets?\.(json|ya?ml|toml)|service[-_]?account.*\.json|terraform\.tfvars|.*\.(tfstate|pem|key|p12|pfx|jks|keystore|ppk|kdbx|gpg))$/;

export function isSecretFile(fsPath: string): boolean {
  const p = fsPath.replace(/\\/g, "/").toLowerCase();
  const name = p.slice(p.lastIndexOf("/") + 1);
  return (
    SECRET_NAME.test(name) ||
    /(^|\/)\.(ssh|gnupg|kube)\//.test(p) ||
    /(^|\/)\.aws\/(credentials|config)$/.test(p) ||
    /(^|\/)\.docker\/config\.json$/.test(p)
  );
}

// step 1: parse one streamed line. Ollama sends NDJSON, OpenAI-style servers send SSE ("data: {...}").
export function parseChatLine(
  provider: Provider,
  line: string,
): { text?: string; thinking?: string; error?: string } {
  let s = line.trim();
  if (!s) return {};
  if (provider === "openai") {
    if (!s.startsWith("data:")) return {};
    s = s.slice(5).trim();
    if (s === "[DONE]") return {};
  }
  let j: any;
  try {
    j = JSON.parse(s);
  } catch {
    return {};
  }
  if (j?.error) {
    return {
      error:
        typeof j.error === "string" ? j.error : String(j.error.message ?? JSON.stringify(j.error)),
    };
  }
  if (provider === "ollama") {
    return { text: j?.message?.content || undefined, thinking: j?.message?.thinking || undefined };
  }
  const d = j?.choices?.[0]?.delta ?? {};
  return {
    text: d.content || undefined,
    thinking: d.reasoning_content || d.reasoning || undefined,
  };
}

// step 2: keep only the most recent messages that fit the limit and the character budget.
export function trimHistory(
  history: ChatMessage[],
  limit: number,
  maxChars: number,
): ChatMessage[] {
  if (limit <= 0) return [];
  const out = history.slice(-limit);
  let total = out.reduce((n, m) => n + m.content.length, 0);
  while (out.length && total > maxChars) total -= out.shift()!.content.length;
  while (out.length && out[0].role !== "user") out.shift(); // a conversation should start with the user
  return out;
}

export function clipText(text: string, max: number): string {
  if (max <= 0) return "";
  return text.length <= max ? text : text.slice(0, max) + "\n… (cut)";
}

// step 3: build the message list. context goes in the system message, so history stays small.
export function buildChatMessages(
  chat: ChatSettings,
  history: ChatMessage[],
  userText: string,
  ctx: ChatContext,
  budgets: { file: number; history: number },
): ChatMessage[] {
  const fence = "```";
  const lang = ctx.languageId ?? "";
  const parts: string[] = [chat.systemPrompt.trim()];

  let used = 0;
  if (chat.includeSelection && ctx.selection?.trim()) {
    const sel = clipText(ctx.selection, budgets.file);
    used = sel.length;
    parts.push(
      `The user selected this code${ctx.fileName ? ` in ${ctx.fileName}` : ""}:\n${fence}${lang}\n${sel}\n${fence}`,
    );
  }
  if (chat.includeFile && ctx.fileText?.trim()) {
    const remaining = budgets.file - used;
    if (remaining > 200) {
      const file = clipText(ctx.fileText, remaining);
      parts.push(
        `The user is working in ${ctx.fileName ?? "a file"}${lang ? ` (${lang})` : ""}. File content (may be cut):\n${fence}${lang}\n${file}\n${fence}`,
      );
    }
  }

  return [
    { role: "system", content: parts.filter(Boolean).join("\n\n") },
    ...trimHistory(history, chat.historyLimit, budgets.history),
    { role: "user", content: userText },
  ];
}
