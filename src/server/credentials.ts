import * as vscode from "vscode";

let secrets: vscode.SecretStorage | undefined;
let login: { user: string; pass: string } | undefined;
let origin = "";

const key = (id: string) => `ai-assistant.password.${id}`;

export function initCredentials(s: vscode.SecretStorage): void {
  secrets = s;
}

export async function hasPassword(id: string): Promise<boolean> {
  return !!(await secrets?.get(key(id)));
}

export async function setPassword(id: string, pass: string): Promise<void> {
  if (!secrets) return;
  if (pass) await secrets.store(key(id), pass);
  else await secrets.delete(key(id));
}

// call on start, user switch, rename, password change and Save.
export async function applyCredentials(id: string, name: string, chatBase: string): Promise<void> {
  const pass = (await secrets?.get(key(id))) ?? "";
  login = pass ? { user: name, pass } : undefined;
  try {
    origin = new URL(chatBase).origin;
  } catch {
    origin = "";
  }
}

// header for one request. empty unless the URL is the chat server itself.
export function authHeaders(url: string): Record<string, string> {
  if (!login || !origin) return {};
  try {
    if (new URL(url).origin !== origin) return {};
  } catch {
    return {};
  }
  const token = Buffer.from(`${login.user}:${login.pass}`, "utf8").toString("base64");
  return { Authorization: `Basic ${token}` };
}

export function isInsecureRemote(base: string): boolean {
  try {
    const u = new URL(base);
    if (u.protocol !== "http:") return false;
    const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return !(h === "localhost" || h === "::1" || /^127\./.test(h));
  } catch {
    return false;
  }
}
