import * as path from "path";
import * as vscode from "vscode";
import { isSecretFile } from "./chatCore";

// build output, dependencies and tool caches from many ecosystems.
const EXCLUDE =
  "**/{node_modules,.git,.hg,.svn,dist,out,build,target,bin,obj,.venv,venv,env,__pycache__,.next,.nuxt,coverage,.idea," +
  ".vscode-test,.gradle,.dart_tool,Pods,.terraform,.cache,.pytest_cache,.mypy_cache," +
  "vendor,third_party,site-packages,bower_components,.yarn,.pnpm-store}/**";
const SKIP_EXT = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "ico",
  "svg",
  "pdf",
  "zip",
  "gz",
  "tar",
  "7z",
  "rar",
  "exe",
  "dll",
  "so",
  "dylib",
  "a",
  "o",
  "bin",
  "class",
  "jar",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "mp3",
  "mp4",
  "mov",
  "avi",
  "lock",
  "vsix",
  "map",
  "onnx",
  "gguf",
  "pyc",
  "db",
  "sqlite",
]);
const INDEX_STEMS = new Set(["index", "__init__", "mod"]); // files that stand for their folder

export interface ProjectContext {
  text: string;
  files: string[]; // relative paths whose content was included
}

const rel = (u: vscode.Uri) => vscode.workspace.asRelativePath(u, false).replace(/\\/g, "/");
const stripExt = (p: string) => p.replace(/\.\w{1,8}$/, "");

// module names and paths mentioned in source code. No language list: any import-like keyword counts.
function candidates(code: string): string[] {
  const out = new Set<string>();
  const kw =
    /(?:^|[\s;{(,])(?:import|from|require|require_relative|include|include_once|use|using|load|source|extern\s+crate|mod|module|package|library|part|export)\s+(?:static\s+|type\s+)?([A-Za-z_.][\w.:\\/\-]*)/gm;
  for (const m of code.matchAll(kw)) out.add(m[1]);
  for (const m of code.matchAll(/["'`<]([\w@.\-\/\\]{2,120})["'`>]/g)) out.add(m[1]);
  return [...out].slice(0, 300);
}

// the ways one candidate could be written as a project path.
function variants(cand: string, fromDir: string): string[] {
  const out: string[] = [];
  const push = (v: string) => {
    v = v.replace(/\/+$/, "");
    if (v.length >= 2 && !v.startsWith("../") && !out.includes(v)) out.push(v);
  };
  let c = cand.trim().replace(/\\/g, "/").replace(/::/g, "/");
  const py = c.match(/^(\.+)([A-Za-z_][\w.]*)$/); // from ..pkg.mod import x
  if (py) {
    push(
      path.posix.normalize(
        path.posix.join(fromDir, "../".repeat(py[1].length - 1), py[2].replace(/\./g, "/")),
      ),
    );
    return out;
  }
  if (c.startsWith("./") || c.startsWith("../"))
    c = path.posix.normalize(path.posix.join(fromDir, c));
  push(c);
  push(stripExt(c));
  if (!c.includes("/")) push(c.replace(/\./g, "/")); // com.company.Thing, pkg.module
  return out;
}

// of several files with the same suffix, take the one closest to the active file.
function closest(list: string[], from: string): string {
  const a = from.split("/");
  let best = list[0],
    bestScore = -1;
  for (const r of list) {
    const b = r.split("/");
    let n = 0;
    while (n < a.length - 1 && n < b.length - 1 && a[n] === b[n]) n++;
    if (n > bestScore) {
      bestScore = n;
      best = r;
    }
  }
  return best;
}

async function readText(u: vscode.Uri): Promise<string | undefined> {
  const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === u.toString());
  if (open) return open.getText(); // includes unsaved edits
  try {
    const st = await vscode.workspace.fs.stat(u);
    if (st.size > 300_000) return undefined;
    const buf = await vscode.workspace.fs.readFile(u);
    if (buf.includes(0)) return undefined; // binary
    return Buffer.from(buf).toString("utf8");
  } catch {
    return undefined;
  }
}

export async function buildProjectContext(o: {
  active?: vscode.TextDocument;
  question: string;
  budgetChars: number;
}): Promise<ProjectContext> {
  if (!vscode.workspace.workspaceFolders?.length) return { text: "", files: [] };

  const uris = await workspaceFiles();
  const byPath = new Map<string, vscode.Uri>();

  const reads = new Map<string, Promise<string | undefined>>();
  const read = (r: string) => {
    let p = reads.get(r);
    if (!p) reads.set(r, (p = readText(byPath.get(r)!)));
    return p;
  };

  for (const u of uris) {
    const r = rel(u);
    if (SKIP_EXT.has((r.split(".").pop() ?? "").toLowerCase())) continue;
    if (isSecretFile(u.fsPath)) continue; // .env, keys and similar never reach the model
    byPath.set(r, u);
  }
  if (!byPath.size) return { text: "", files: [] };

  // every path suffix points to its files: "c/d.ts", "d.ts" and "d" all find "a/b/c/d.ts".
  const index = new Map<string, string[]>();
  const addIdx = (k: string, r: string) => {
    const a = index.get(k);
    if (!a) index.set(k, [r]);
    else if (!a.includes(r)) a.push(r);
  };
  for (const r of byPath.keys()) {
    const full = r.split("/");
    const bare = stripExt(r).split("/");
    for (let i = 0; i < full.length; i++) addIdx(full.slice(i).join("/"), r);
    for (let i = 0; i < bare.length; i++) addIdx(bare.slice(i).join("/"), r);
    if (INDEX_STEMS.has(bare[bare.length - 1]) && bare.length > 1) {
      const dir = bare.slice(0, -1);
      for (let i = 0; i < dir.length; i++) addIdx(dir.slice(i).join("/"), r);
    }
  }

  const activeRel = o.active && o.active.uri.scheme === "file" ? rel(o.active.uri) : undefined;
  const picked: string[] = [];
  const add = (r?: string) => {
    if (r && r !== activeRel && byPath.has(r) && !picked.includes(r)) picked.push(r);
  };
  const resolve = (cand: string, from: string) => {
    const dir = path.posix.dirname(from);
    for (const v of variants(cand, dir)) {
      const hit = index.get(v);
      if (hit?.length) return closest(hit, from);
    }
    return undefined;
  };

  // 1. files the user names: "@src/a.ts", "a.ts", "src/a.ts".
  const tokens = new Set<string>();
  for (const m of o.question.matchAll(/@?([\w.\-\/\\]+\.\w{1,8})\b/g))
    tokens.add(m[1].replace(/\\/g, "/"));
  for (const t of [...tokens].slice(0, 8)) {
    const hit = index.get(t);
    if (hit?.length) add(closest(hit, activeRel ?? hit[0]));
  }
  const mentioned = [...picked];

  // 2. files that the open file and the named files refer to, in any language.
  const sources: { r: string; text: string }[] = [];
  if (o.active && activeRel) sources.push({ r: activeRel, text: o.active.getText() });
  for (const r of mentioned) {
    const t = await read(r);
    if (t) sources.push({ r, text: t });
  }
  for (const s of sources) for (const c of candidates(s.text)) add(resolve(c, s.r));

  // 3. neighbours: other files in the same folder as the open file.
  if (activeRel) {
    const dir = path.posix.dirname(activeRel);
    for (const r of [...byPath.keys()].sort()) if (path.posix.dirname(r) === dir) add(r);
  }

  // 4. assemble within the budget: the tree first (small), then file contents.
  let left = Math.max(2000, o.budgetChars);
  const all = [...byPath.keys()].sort();
  const treeCap = Math.min(4000, Math.floor(left * 0.2));
  let tree = "";
  for (const r of all) {
    if (tree.length + r.length + 1 > treeCap) {
      tree += "...\n";
      break;
    }
    tree += r + "\n";
  }
  left -= tree.length;

  const used: string[] = [];
  let body = "";
  for (const r of picked) {
    if (left < 800) break;
    const text = await read(r);
    if (!text) continue;
    const cap = Math.min(12000, left - 100);
    const cut = text.length > cap ? text.slice(0, cap) + "\n... (file cut)" : text;
    body += `\nFile: ${r}\n\`\`\`\n${cut}\n\`\`\`\n`;
    left -= cut.length + r.length + 20;
    used.push(r);
  }

  const text =
    "Project files (the folder open in VS Code):\n" +
    tree +
    (body ? "\nContents of related files:\n" + body : "");
  return { text, files: used };
}

let listing: { key: string; at: number; uris: vscode.Uri[] } | undefined;
async function workspaceFiles(): Promise<vscode.Uri[]> {
  const key = (vscode.workspace.workspaceFolders ?? []).map(f => f.uri.toString()).join("|");
  if (listing && listing.key === key && Date.now() - listing.at < 10_000) return listing.uris;
  const uris = await vscode.workspace.findFiles("**/*", EXCLUDE, 4000);
  listing = { key, at: Date.now(), uris };
  return uris;
}
