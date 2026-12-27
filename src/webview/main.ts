import "./webview.css";
import { DEFAULT_PROMPT, DEFAULT_SETTINGS } from "../shared/types";
import type { Settings } from "../shared/types";
import { DEFAULT_RULES } from "../shared/languages";
import { renderMarkdownInto } from "./markdown";

declare function acquireVsCodeApi(): {
  postMessage(m: unknown): void;
  getState(): any;
  setState(s: unknown): void;
};
const vs = acquireVsCodeApi();
const $ = (id: string): any => document.getElementById(id);
const NL = "\n";

function h(tag: string, cls = "", text = ""): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
const chip = (t: string, k = "") => h("span", "chip" + (k ? " " + k : ""), t);
const note = (t: string) => h("div", "hint", t);
const gb = (b: number) => (b / 1073741824).toFixed(1) + " GB";
const norm = (n: string) => String(n || "").replace(":latest", "");
const split = (v: string) => v.split(/[,\s]+/).filter(Boolean);

// time for history rows: today shows the time, other days show the date.
const when = (t: number) => {
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
};
// time for chat messages: the time today, "Dec 24, 14:05" on other days.
function fmtTime(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const t = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString()
    ? t
    : d.toLocaleDateString([], { month: "short", day: "numeric" }) + ", " + t;
}
function timeEl(ts?: number): HTMLElement | null {
  if (!ts) return null;
  const e = h("span", "time", fmtTime(ts));
  e.title = new Date(ts).toLocaleString();
  return e;
}

// JSON with sorted keys, so two objects with the same values always compare equal.
const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(
          Object.entries(val as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
        )
      : val,
  );

// ================= elements
const el = {
  url: $("url"),
  port: $("port"),
  model: $("model"),
  quant: $("quant"),
  maxTokens: $("maxTokens"),
  temp: $("temp"),
  debounce: $("debounce"),
  keep: $("keep"),
  threads: $("threads"),
  recent: $("recent"),
  style: $("style"),
  gpu: $("gpu"),
};
const ce = {
  on: $("chatOn"),
  same: $("cSame"),
  url: $("cUrl"),
  port: $("cPort"),
  model: $("cModel"),
  quant: $("cQuant"),
  system: $("cSystem"),
  temp: $("cTemp"),
  max: $("cMax"),
  hist: $("cHist"),
  file: $("cFile"),
  sel: $("cSel"),
  save: $("cSave"),
  gpu: $("cGpu"),
  engine: $("cEngine"),
  sUrl: $("cSearchUrl"),
  sKey: $("cSearchKey"),
  sN: $("cSearchN"),
  sT: $("cSearchT"),
  sProxy: $("cSearchProxy"),
};
const lg = { hash: $("lHash"), dash: $("lDash"), noComment: $("lNo"), semi: $("lSemi") };

// styled dropdowns repaint their label from the hidden <select> when its value is set from code.
const selectPaints: (() => void)[] = [];
const syncSelects = () => selectPaints.forEach(p => p());

// ---------- state ----------
let cur: Settings = DEFAULT_SETTINGS;
let resource = "auto",
  status = "disabled",
  statusError = "",
  statusModel = "",
  busy: string | null = null;
let saved = "",
  jsonEdited = false,
  usageOn = false,
  tab = "setup";
let chatBusy = false,
  curEl: HTMLElement | null = null,
  curText = "",
  lastUser = "";
let curThink = "",
  stopped = false;
let sessions: any[] = [],
  sessionId = "",
  editor: any = { file: "" };
let chatState = "off",
  chatText = "";
let gpus: { index: number; name: string; memTotalBytes: number }[] = [],
  platform = "win32";
let users: { id: string; name: string; locked?: boolean }[] = [],
  activeUser = "";

let projectOn = false; // the "Project" button in Chat: decided per message, no Save needed
let fileOn = true; // the "Open file" button in Chat: decided per message, no Save needed
let webOn = false; // the "Web" button in Chat: decided per message, no Save needed

const ENGINES: Record<string, { hint: string; url?: [string, string]; key?: boolean }> = {
  duckduckgo: {
    hint: "No account needed. It reads the plain results page, so it can be rate limited or break.",
  },
  bing: {
    hint: "No key. Microsoft retired the Bing Search API, so this reads the public results page and can break.",
  },
  google: {
    hint: "Needs a Google API key and a Programmable Search Engine ID (cx). Google limits this API for new users.",
    url: ["Search Engine ID (cx)", "a1b2c3d4e5f6g7h8i"],
    key: true,
  },
  searxng: {
    hint: 'Most private and stable. Your SearXNG must allow JSON: add "json" under search.formats in settings.yml.',
    url: ["SearXNG address", "http://127.0.0.1:8080"],
  },
  brave: { hint: "Needs a Brave Search API key from brave.com/search/api.", key: true },
  tavily: { hint: "Needs a Tavily API key. Results are written for AI models.", key: true },
  deepseek: {
    hint: "Uses the DeepSeek Search API with your DeepSeek API key. Queries are cut to 128 characters.",
    key: true,
  },
  bocha: { hint: "Needs a Bocha API key from open.bochaai.com.", key: true },
};

const RES_TEXT: Record<string, string> = {
  auto: "The server decides. It uses your GPU when the model fits, and shares the work with the CPU if not.",
  gpu: "Puts every layer on the GPU. Fastest for 7B models and larger.",
  cpu: "Keeps the model on the CPU. Best for small models (1.5B or less) on a modern processor.",
};
const STARTERS: [string, string][] = [
  ["Explain this code", "Explain what this code does, step by step."],
  ["Find bugs", "Look for bugs or risky parts in this code and explain how to fix them."],
  ["Write tests", "Write unit tests for this code."],
  ["Make it cleaner", "Suggest a cleaner or faster version of this code."],
  ["Add comments", "Add clear comments to this code."],
];

// ================= context window: 32K, 256k, 1M or a plain number
const CTX_PRESETS: [number, string][] = [
  [1024, "fastest"],
  [2048, ""],
  [4096, "recommended"],
  [8192, "more code"],
  [16384, ""],
  [32768, ""],
  [65536, ""],
  [131072, "heavy"],
  [262144, "very heavy"],
  [524288, ""],
  [1048576, "needs huge memory"],
];
function fmtCtx(n: number) {
  if (n >= 1048576 && n % 1048576 === 0) return n / 1048576 + "M";
  if (n >= 1024 && n % 1024 === 0) return n / 1024 + "K";
  return String(n);
}
function parseCtx(t: string): number | null {
  t = String(t).trim().toLowerCase().replace(/[ ,]/g, "");
  let mult = 1;
  const last = t.slice(-1);
  if (last === "k") {
    mult = 1024;
    t = t.slice(0, -1);
  } else if (last === "m") {
    mult = 1048576;
    t = t.slice(0, -1);
  }
  const n = Number(t);
  if (!isFinite(n) || n <= 0) return null;
  const v = Math.round(n * mult);
  return v >= 512 && v <= 4194304 ? v : null;
}
function makeCtx(id: string, hintId: string, chat: boolean, start: number) {
  const input = $(id),
    menu = $(id + "Menu"),
    hint = $(hintId),
    wrap = input.parentElement as HTMLElement;
  let value = start,
    isOpen = false,
    active = -1;
  const showHint = () => {
    const n = parseCtx(input.value) || value;
    let t = chat
      ? "How much conversation and code chat can hold at once."
      : "Code completion sends at most about 24,000 characters of code, so a huge window only costs memory.";
    let warn = false;
    if (n > 131072) {
      t =
        "Very large: the memory cache for the window grows with its size and can spill from VRAM into RAM. Check Resource usage after saving.";
      warn = true;
    } else if (n > 32768) {
      t = "Large window: needs plenty of memory. Make sure your model supports " + fmtCtx(n) + ".";
      warn = true;
    }
    hint.textContent = t;
    hint.className = "hint" + (warn ? " warn" : "");
  };
  const setValue = (n: number) => {
    value = n;
    input.value = fmtCtx(n);
    showHint();
  };
  const commit = () => {
    const n = parseCtx(input.value);
    if (n) value = n;
    input.value = fmtCtx(value);
    showHint();
  };
  const render = () => {
    menu.textContent = "";
    CTX_PRESETS.forEach((p, i) => {
      const row = h(
        "div",
        "item" + (i === active ? " active" : "") + (p[0] === value ? " cur" : ""),
      );
      row.appendChild(h("span", "name", fmtCtx(p[0])));
      row.appendChild(h("span", "note", p[1]));
      row.addEventListener("mousedown", ev => {
        ev.preventDefault();
        setValue(p[0]);
        close();
        updateDirty();
      });
      menu.appendChild(row);
    });
    menu.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  };
  const open = () => {
    active = CTX_PRESETS.findIndex(p => p[0] === value);
    render();
    menu.hidden = false;
    isOpen = true;
    wrap.classList.add("open");
  };
  const close = () => {
    menu.hidden = true;
    isOpen = false;
    wrap.classList.remove("open");
  };
  input.addEventListener("focus", () => {
    input.select();
    open();
  });
  input.addEventListener("input", showHint);
  input.addEventListener("blur", () => {
    commit();
    close();
    updateDirty();
  });
  input.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) open();
      else {
        active = Math.min(active + 1, CTX_PRESETS.length - 1);
        render();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (isOpen) {
        active = Math.max(active - 1, 0);
        render();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (isOpen && active >= 0 && !parseCtx(input.value)) setValue(CTX_PRESETS[active][0]);
      else commit();
      close();
      updateDirty();
    } else if (e.key === "Escape") close();
  });
  $(id + "Chev").addEventListener("mousedown", (e: Event) => {
    e.preventDefault();
    if (isOpen) close();
    else {
      input.focus();
      open();
    }
  });
  setValue(start);
  return { get: () => parseCtx(input.value) || value, set: setValue };
}
const ctxMain = makeCtx("ctx", "ctxHint", false, 4096);
const ctxChat = makeCtx("cCtx", "cCtxHint", true, 8192);

// ================= model combobox
function makeCombo(input: HTMLInputElement, box: HTMLElement, quant?: () => string) {
  const menu = $(input.id + "Menu"),
    wrap = input.parentElement as HTMLElement;
  let infos: any[] = [],
    isOpen = false,
    active = -1,
    shown: any[] = [];
  const visible = (q: string) => {
    let list = infos;
    const pq = quant ? quant() : "any";
    if (pq.toLowerCase() !== "any") {
      const only = list.filter(i => (i.quantization || "").toLowerCase() === pq.toLowerCase());
      if (only.length) list = only;
    }
    return q ? list.filter(i => i.name.toLowerCase().includes(q.toLowerCase())) : list;
  };
  const open = (f: string) => {
    shown = visible(f);
    active = shown.findIndex(i => i.name === input.value.trim());
    renderMenu();
    menu.hidden = false;
    isOpen = true;
    wrap.classList.add("open");
  };
  const close = () => {
    menu.hidden = true;
    isOpen = false;
    wrap.classList.remove("open");
  };
  const choose = (name: string) => {
    input.value = name;
    close();
    renderInfo();
    updateDirty();
    refresh();
  };
  function renderMenu() {
    menu.textContent = "";
    if (!shown.length) {
      menu.appendChild(
        h(
          "div",
          "empty",
          infos.length
            ? "No model matches. What you typed will be used as the model name."
            : "No models loaded yet. Press Fetch, or just type a name.",
        ),
      );
      return;
    }
    shown.forEach((i, idx) => {
      const row = h(
        "div",
        "item" + (idx === active ? " active" : "") + (i.name === input.value.trim() ? " cur" : ""),
      );
      row.appendChild(h("span", "name", i.name));
      const b = h("span", "chips");
      if (i.parameterSize) b.appendChild(chip(i.parameterSize));
      if (i.quantization) b.appendChild(chip(i.quantization, "cyan"));
      row.appendChild(b);
      row.addEventListener("mousedown", ev => {
        ev.preventDefault();
        choose(i.name);
      });
      menu.appendChild(row);
    });
    menu.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }
  function renderInfo() {
    box.textContent = "";
    const n = input.value.trim();
    if (!n) return;
    const i = infos.find(x => x.name === n || x.name === n + ":latest");
    if (i) {
      if (i.parameterSize) box.appendChild(chip(i.parameterSize));
      if (i.quantization) box.appendChild(chip(i.quantization, "cyan"));
      if (i.sizeBytes) box.appendChild(chip(gb(i.sizeBytes)));
      box.appendChild(chip("installed", "ok"));
    } else if (infos.length) box.appendChild(chip("not found on this server", "cyan"));
  }
  input.addEventListener("focus", () => open(""));
  input.addEventListener("input", () => {
    open(input.value.trim());
    renderInfo();
  });
  input.addEventListener("blur", close);
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) open("");
      else {
        active = (active + 1) % Math.max(shown.length, 1);
        renderMenu();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (isOpen) {
        active = (active - 1 + shown.length) % Math.max(shown.length, 1);
        renderMenu();
      }
    } else if (e.key === "Enter" && isOpen && active >= 0 && shown[active]) {
      e.preventDefault();
      choose(shown[active].name);
    } else if (e.key === "Escape") close();
  });
  $(input.id + "Chev").addEventListener("mousedown", (e: Event) => {
    e.preventDefault();
    if (isOpen) close();
    else {
      input.focus();
      open("");
    }
  });
  return {
    set: (l: any[]) => {
      infos = l || [];
      renderInfo();
    },
    infos: () => infos,
    renderInfo,
    refreshOpen: () => {
      if (isOpen) open("");
    },
  };
}
const mainCombo = makeCombo(el.model, $("modelInfo"), () => el.quant.value.trim() || "any");
const chatCombo = makeCombo(ce.model, $("cModelInfo"), () => ce.quant.value.trim() || "any");

// replaces a native <select> with a styled dropdown the real select stays hidden and keeps the value, so the rest of the code does not change.
function enhanceSelect(sel: HTMLSelectElement) {
  sel.hidden = true;
  const wrap = h("div", "combo");
  const btn = h("button", "in selbtn") as HTMLButtonElement;
  btn.type = "button";
  const label = h("span", "sellabel");
  btn.appendChild(label);
  const menu = h("div", "menu");
  menu.hidden = true;
  wrap.appendChild(btn);
  wrap.appendChild(menu);
  sel.insertAdjacentElement("afterend", wrap);
  let isOpen = false,
    active = -1;

  const paint = () => {
    label.textContent = sel.selectedOptions[0]?.textContent ?? "";
  };
  function render() {
    menu.textContent = "";
    Array.from(sel.options).forEach((o, i) => {
      const row = h(
        "div",
        "item" + (i === active ? " active" : "") + (i === sel.selectedIndex ? " cur" : ""),
      );
      row.appendChild(h("span", "name", o.textContent ?? ""));
      row.addEventListener("mousedown", ev => {
        ev.preventDefault();
        pick(i);
      });
      menu.appendChild(row);
    });
    menu.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }
  function open() {
    active = sel.selectedIndex;
    render();
    menu.hidden = false;
    isOpen = true;
    wrap.classList.add("open");
  }
  function close() {
    menu.hidden = true;
    isOpen = false;
    wrap.classList.remove("open");
  }
  function pick(i: number) {
    const o = sel.options[i];
    if (!o) return;
    sel.value = o.value;
    paint();
    close();
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }
  btn.addEventListener("click", () => (isOpen ? close() : open()));
  btn.addEventListener("blur", close);
  btn.addEventListener("keydown", (e: KeyboardEvent) => {
    const last = sel.options.length - 1;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) open();
      else {
        active = Math.min(active + 1, last);
        render();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (isOpen) {
        active = Math.max(active - 1, 0);
        render();
      }
    } else if (e.key === "Enter" && isOpen) {
      e.preventDefault();
      pick(active);
    } else if (e.key === "Escape") close();
  });
  selectPaints.push(paint);
  paint();
}
[el.keep, el.gpu, ce.gpu, ce.engine, $("user")].forEach(s => enhanceSelect(s as HTMLSelectElement));

// ================= quantization: pick from a list or type any value
// values found on the server (from the model Fetch) come first. no internet access is needed.
const QUANTS = ["any", "Q2_K", "Q3_K_M", "Q4_0", "Q4_K_M", "Q5_K_M", "Q6_K", "Q8_0", "F16"];
function quantOptions(combo: { infos: () => any[] }): [string, string][] {
  const found = new Set<string>(
    combo
      .infos()
      .map(i => String(i.quantization || "").toUpperCase())
      .filter(Boolean),
  );
  const out: [string, string][] = [["any", "no filter"]];
  found.forEach(q => out.push([q, "on your server"]));
  QUANTS.slice(1).forEach(q => {
    if (!found.has(q.toUpperCase())) out.push([q, ""]);
  });
  return out;
}
function makeSuggest(input: HTMLInputElement, options: () => [string, string][]) {
  const menu = $(input.id + "Menu"),
    wrap = input.parentElement as HTMLElement;
  let isOpen = false,
    active = -1,
    picking = false,
    shown: [string, string][] = [];
  function render() {
    menu.textContent = "";
    if (!shown.length) {
      menu.appendChild(h("div", "empty", "No match. What you typed will be used."));
      return;
    }
    shown.forEach((o, i) => {
      const row = h(
        "div",
        "item" +
          (i === active ? " active" : "") +
          (o[0].toLowerCase() === input.value.trim().toLowerCase() ? " cur" : ""),
      );
      row.appendChild(h("span", "name", o[0]));
      row.appendChild(h("span", "note", o[1]));
      row.addEventListener("mousedown", ev => {
        ev.preventDefault();
        choose(o[0]);
      });
      menu.appendChild(row);
    });
    menu.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }
  function open(f: string) {
    const q = f.toLowerCase();
    shown = options().filter(o => !q || o[0].toLowerCase().includes(q));
    active = shown.findIndex(o => o[0].toLowerCase() === input.value.trim().toLowerCase());
    render();
    menu.hidden = false;
    isOpen = true;
    wrap.classList.add("open");
  }
  function close() {
    menu.hidden = true;
    isOpen = false;
    wrap.classList.remove("open");
  }
  function choose(v: string) {
    input.value = v;
    close();
    picking = true;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    picking = false;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  input.addEventListener("focus", () => open(""));
  input.addEventListener("input", () => {
    if (!picking) open(input.value.trim());
  });
  input.addEventListener("blur", () => {
    close();
    if (!input.value.trim()) input.value = "any";
  });
  input.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) open("");
      else {
        active = Math.min(active + 1, shown.length - 1);
        render();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (isOpen) {
        active = Math.max(active - 1, 0);
        render();
      }
    } else if (e.key === "Enter" && isOpen && active >= 0 && shown[active]) {
      e.preventDefault();
      choose(shown[active][0]);
    } else if (e.key === "Escape") close();
  });
  $(input.id + "Chev").addEventListener("mousedown", (e: Event) => {
    e.preventDefault();
    if (isOpen) close();
    else {
      input.focus();
      open("");
    }
  });
}
makeSuggest(el.quant, () => quantOptions(mainCombo));
makeSuggest(ce.quant, () => quantOptions(chatCombo));

// ================= GPU selectors
function fillGpu(sel: HTMLSelectElement, value: number) {
  sel.textContent = "";
  const add = (v: number, t: string) => {
    const o = document.createElement("option");
    o.value = String(v);
    o.textContent = t;
    sel.appendChild(o);
  };
  add(-1, gpus.length ? "Auto (server decides)" : "Auto (no NVIDIA GPU list available)");
  gpus.forEach(g =>
    add(
      g.index,
      "GPU " +
        g.index +
        " · " +
        g.name +
        (g.memTotalBytes ? " · " + Math.round(g.memTotalBytes / 1073741824) + " GB" : ""),
    ),
  );
  if (value >= 0 && !gpus.some(g => g.index === value))
    add(value, "GPU " + value + " (not detected)");
  sel.value = String(value);
}
function launchCmd(g: number): string {
  const port = 11435 + g;
  return platform === "win32"
    ? '$env:CUDA_VISIBLE_DEVICES="' +
        g +
        '"; $env:OLLAMA_HOST="127.0.0.1:' +
        port +
        '"; ollama serve'
    : "CUDA_VISIBLE_DEVICES=" + g + " OLLAMA_HOST=127.0.0.1:" + port + " ollama serve";
}
function gpuHelp(sel: HTMLSelectElement, help: string, copy: string) {
  const g = Number(sel.value);
  $(help).hidden = g < 0;
  $(copy).onclick = () => {
    vs.postMessage({ type: "copyText", text: launchCmd(g) });
    notice(
      "Copied. Run it in a terminal, then use port " +
        (11435 + g) +
        " for this feature and press Save.",
      "ok",
    );
  };
}
function updateGpuHelp() {
  gpuHelp(el.gpu, "gpuHelp", "gpuCopy");
  gpuHelp(ce.gpu, "cGpuHelp", "cGpuCopy");
}

// ================= form <-> object
function form(): Settings {
  return {
    url: el.url.value.trim(),
    port: el.port.value.trim(),
    model: el.model.value.trim(),
    resource: resource as any,
    gpu: Number(el.gpu.value),
    quantization: el.quant.value.trim() || "any",
    contextSize: ctxMain.get(),
    maxTokens: Number(el.maxTokens.value),
    keepAlive: el.keep.value,
    cpuThreads: Number(el.threads.value),
    temperature: Number(el.temp.value),
    debounceMs: Number(el.debounce.value),
    useRecentFiles: el.recent.checked,
    learnStyle: el.style.checked,
    promptOn: $("pOn").checked,
    prompt: $("pText").value,
    languages: {
      hash: split(lg.hash.value),
      dash: split(lg.dash.value),
      noComment: split(lg.noComment.value),
      semi: split(lg.semi.value),
    },
    chat: {
      enabled: ce.on.checked,
      sameServer: ce.same.checked,
      url: ce.url.value.trim(),
      port: ce.port.value.trim(),
      model: ce.model.value.trim(),
      quantization: ce.quant.value.trim() || "any",
      gpu: Number(ce.gpu.value),
      systemPrompt: ce.system.value,
      temperature: Number(ce.temp.value),
      maxTokens: Number(ce.max.value),
      contextSize: ctxChat.get(),
      historyLimit: Number(ce.hist.value),
      includeFile: ce.file.checked,
      includeSelection: ce.sel.checked,
      saveHistory: ce.save.checked,
      searchEngine: ce.engine.value as any,
      searchUrl: ce.sUrl.value.trim(),
      searchKey: ce.sKey.value.trim(),
      searchResults: Number(ce.sN.value) || 5,
      searchTimeout: Number(ce.sT.value) || 15,
      searchProxy: ce.sProxy.value.trim(),
    },
  };
}
function setSelect(sel: HTMLSelectElement, value: unknown) {
  const v = String(value);
  if (!Array.from(sel.options).some(o => o.value === v)) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = v;
    sel.appendChild(o);
  }
  sel.value = v;
}
function fill(s: Settings) {
  el.url.value = s.url;
  el.port.value = s.port;
  el.model.value = s.model;
  el.quant.value = s.quantization;
  setSelect(el.keep, s.keepAlive);
  ctxMain.set(s.contextSize);
  el.maxTokens.value = String(s.maxTokens);
  el.threads.value = String(s.cpuThreads);
  el.debounce.value = String(s.debounceMs);
  el.temp.value = String(s.temperature);
  $("tempOut").textContent = Number(s.temperature).toFixed(2);
  el.recent.checked = s.useRecentFiles;
  el.style.checked = s.learnStyle;
  $("pOn").checked = s.promptOn;
  $("pText").value = s.prompt || DEFAULT_PROMPT;

  fillGpu(el.gpu, s.gpu);
  lg.hash.value = s.languages.hash.join(", ");
  lg.dash.value = s.languages.dash.join(", ");
  lg.noComment.value = s.languages.noComment.join(", ");
  lg.semi.value = s.languages.semi.join(", ");
  const c = s.chat;
  ce.on.checked = c.enabled;
  ce.same.checked = c.sameServer;
  ce.url.value = c.url;
  ce.port.value = c.port;
  ce.model.value = c.model;
  ce.quant.value = c.quantization || "any";
  ce.system.value = c.systemPrompt;
  ce.temp.value = String(c.temperature);
  $("cTempOut").textContent = Number(c.temperature).toFixed(2);
  ce.max.value = String(c.maxTokens);
  ctxChat.set(c.contextSize);
  ce.hist.value = String(c.historyLimit);
  ce.file.checked = c.includeFile;
  ce.sel.checked = c.includeSelection;
  ce.save.checked = c.saveHistory;
  setSelect(ce.engine, c.searchEngine || "duckduckgo");
  ce.sUrl.value = c.searchUrl || "";
  ce.sKey.value = c.searchKey || "";
  ce.sN.value = String(c.searchResults || 5);
  ce.sT.value = String(c.searchTimeout || 15);
  ce.sProxy.value = c.searchProxy || "";

  fillGpu(ce.gpu, c.gpu);
  setResource(s.resource);
  syncChatUi();
  updateGpuHelp();
  mainCombo.renderInfo();
  chatCombo.renderInfo();
  syncSelects();
  refresh();
}
function setResource(v: string) {
  resource = v;
  document
    .querySelectorAll("#seg button")
    .forEach((b: any) => b.classList.toggle("on", b.dataset.v === v));
  $("resHint").textContent = RES_TEXT[v] || "";
}
const isDirty = () => stable(form()) !== saved;
function updateDirty() {
  const d = isDirty();
  $("dirty").textContent = d ? "You have unsaved changes" : "All changes saved";
  $("dirty").className = d ? "dirty on" : "dirty";
  $("save").classList.toggle("pulse", d);
}

// =================  toast (floats over the page, hides after 10 seconds)
let toastTimer: number | undefined;
function hideToast() {
  clearTimeout(toastTimer);
  $("toast").hidden = true;
}
function armToast() {
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(hideToast, 10000);
}
function notice(text: string, kind = "info") {
  if (!text) {
    hideToast();
    return;
  }
  $("toastText").textContent = text;
  $("toast").className = "toast " + (kind === "err" ? "error" : kind);
  $("toast").hidden = false;
  armToast();
}
$("toastX").onclick = hideToast;
$("toast").addEventListener("mouseenter", () => clearTimeout(toastTimer)); // reading it? it stays
$("toast").addEventListener("mouseleave", armToast);

// ================= header, users
function paintTop() {
  const model = statusModel || "no model";
  const map: Record<string, string> = {
    disabled: "Off",
    starting: "Connecting to " + model + "…",
    reconnecting: "Cannot reach the server, retrying…",
    ready: "Ready · " + model,
    error: "Needs attention",
  };
  let t = map[status] || "Off";
  if (cur.chat.enabled)
    t +=
      " · Chat " +
      (
        {
          off: "off",
          checking: "checking",
          ready: "ready",
          working: "replying",
          error: "needs attention",
        } as any
      )[chatState];
  $("sub").textContent = t;
  $("sub").title = statusError || t;
  $("orb").className =
    "orb " + (status === "starting" || status === "reconnecting" ? "spin" : status);
  $("toggle").textContent = status === "disabled" ? "Start" : "Stop";
  $("toggle").className = "btn small" + (status === "disabled" ? " primary" : "");
}
function renderUsers() {
  const sel = $("user");
  sel.textContent = "";
  users.forEach(u => {
    const o = document.createElement("option");
    o.value = u.id;
    o.textContent = u.name + (u.locked ? " 🔑" : "");
    sel.appendChild(o);
  });
  sel.value = activeUser;
  $("uDel").disabled = users.length <= 1;
  syncSelects();
}
$("uKey").onclick = () => vs.postMessage({ type: "userPassword" });
function paintChat() {
  const titles: any = {
    off: "Off",
    checking: "Checking…",
    ready: "Ready",
    working: "Replying…",
    error: "Needs your attention",
  };
  const dot =
    chatState === "ready"
      ? "ready"
      : chatState === "error"
        ? "error"
        : chatState === "working" || chatState === "checking"
          ? "work"
          : "";
  $("pillDot").className = "dot " + dot;
  $("pillText").textContent = norm(cur.chat.model || cur.model) || "no model";
  const tip = chatText || titles[chatState];
  $("pillText").title = tip;
  $("pillDot").title = tip;
  paintTop();
}

// ================= busy state
const chatUrl = () => (ce.same.checked ? el.url.value.trim() : ce.url.value.trim());
function setBusy(k: string | null) {
  busy = k;
  refresh();
}
function refresh() {
  const hasUrl = !!el.url.value.trim();
  $("fetch").disabled = !!busy || !hasUrl;
  $("fetch").textContent = busy === "fetch" ? "Fetching…" : "Fetch";
  $("cFetch").disabled = !!busy || !chatUrl();
  $("cFetch").textContent = busy === "cfetch" ? "Fetching…" : "Fetch";
  $("test").disabled = !!busy || !hasUrl;
  $("test").textContent = busy === "test" ? "Testing…" : "Test connection";
  $("restart").hidden = status === "disabled";
}
let watchdog: any;
function arm(ms: number) {
  clearTimeout(watchdog);
  watchdog = setTimeout(() => {
    setBusy(null);
    notice(
      "The extension did not answer in time. Open the log for details. You can still type the model name yourself.",
      "err",
    );
  }, ms);
}

// ================= resource usage
function meter(label: string, pct: number | null, text: string) {
  const wrap = h("div", "meter"),
    head = h("div", "mhead");
  head.appendChild(h("span", "", label));
  head.appendChild(h("span", "v", text));
  const track = h("div", "mtrack"),
    f = h("div", "mfill");
  const p = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  if (p >= 85) f.classList.add("hot");
  f.style.width = p + "%";
  track.appendChild(f);
  wrap.appendChild(head);
  wrap.appendChild(track);
  return wrap;
}
function renderUsage(s: any) {
  const box = $("usageBody");
  box.textContent = "";
  box.appendChild(
    meter("CPU", s.cpuPercent, s.cpuPercent == null ? "measuring…" : s.cpuPercent + "%"),
  );
  box.appendChild(
    meter(
      "RAM",
      s.ramTotalBytes ? Math.round((s.ramUsedBytes / s.ramTotalBytes) * 100) : 0,
      gb(s.ramUsedBytes) + " / " + gb(s.ramTotalBytes),
    ),
  );
  if (s.gpus && s.gpus.length) {
    s.gpus.forEach((g: any) => {
      box.appendChild(
        meter("GPU " + g.name, g.utilPercent, g.utilPercent == null ? "n/a" : g.utilPercent + "%"),
      );
      if (g.memTotalBytes)
        box.appendChild(
          meter(
            "VRAM",
            g.memUsedBytes == null ? null : Math.round((g.memUsedBytes / g.memTotalBytes) * 100),
            g.memUsedBytes == null ? "n/a" : gb(g.memUsedBytes) + " / " + gb(g.memTotalBytes),
          ),
        );
    });
  } else box.appendChild(note("GPU load and VRAM need an NVIDIA GPU with nvidia-smi installed."));
  box.appendChild(h("div", "usub", "Loaded models"));
  if (s.models === null) box.appendChild(note("Model placement is only reported by Ollama."));
  else if (!s.models.length)
    box.appendChild(
      note("No model is loaded right now. It loads on the first suggestion or chat message."),
    );
  else {
    const many = new Set(s.models.map((m: any) => m.server || "")).size > 1;
    const autoName = norm(cur.model),
      chatName = norm(cur.chat.model || cur.model);
    s.models.forEach((m: any) => {
      const row = h("div", "mrow"),
        head = h("div", "head");
      head.appendChild(h("span", "name", m.name));
      const un = h("button", "btn small", "Unload");
      un.onclick = () => {
        notice("Unloading " + m.name + "…", "info");
        vs.postMessage({ type: "unload", scope: "one", server: m.server, name: m.name });
      };
      head.appendChild(un);
      row.appendChild(head);
      const c = h("div", "chips"),
        nm = norm(m.name);
      if (autoName && nm === autoName) c.appendChild(chip("code completion"));
      if (cur.chat.enabled && chatName && nm === chatName) c.appendChild(chip("chat", "cyan"));
      c.appendChild(chip(gb(m.sizeBytes)));
      if (!m.sizeBytes) c.appendChild(chip("size unknown"));
      else if (m.vramBytes >= m.sizeBytes * 0.98) c.appendChild(chip("All on GPU", "ok"));
      else if (m.vramBytes <= 0) c.appendChild(chip("All on CPU", "cyan"));
      else
        c.appendChild(
          chip(Math.round((m.vramBytes / m.sizeBytes) * 100) + "% on GPU, rest on CPU", "cyan"),
        );
      if (many && m.server) c.appendChild(chip(m.server.replace(/^https?:\/\//, "")));
      row.appendChild(c);
      box.appendChild(row);
    });
    const btns = h("div", "btns top6");
    const mine = h("button", "btn small", "Unload plugin's models");
    mine.title =
      "Models this session loaded through the plugin. Starts empty after a VS Code restart.";
    mine.onclick = () => vs.postMessage({ type: "unload", scope: "mine" });
    const all = h("button", "btn small", "Unload all");
    all.onclick = () => vs.postMessage({ type: "unload", scope: "all" });
    btns.appendChild(mine);
    btns.appendChild(all);
    box.appendChild(btns);
  }
}
// measure only while Resource usage is open, the Tools section is open and the Setup tab is visible.
function syncUsage() {
  const want = tab === "setup" && $("usageFold").open && $("toolsSect").open;
  if (want === usageOn) return;
  usageOn = want;
  const box = $("usageBody");
  box.textContent = "";
  box.appendChild(note("Measuring…"));
  vs.postMessage({ type: "usageToggle", on: want });
}
$("usageFold").addEventListener("toggle", syncUsage);
$("toolsSect").addEventListener("toggle", syncUsage);

// ================= chat
const chatEnabledSaved = () => !!cur.chat.enabled;
function syncChatUi() {
  $("cServer").hidden = ce.same.checked;
  $("cTempOut").textContent = Number(ce.temp.value).toFixed(2);
  const e = ENGINES[ce.engine.value] || ENGINES.duckduckgo;
  $("cSearchUrlBox").hidden = !e.url;
  if (e.url) {
    $("cSearchUrlLab").textContent = e.url[0];
    ce.sUrl.placeholder = e.url[1];
  }
  $("cSearchKeyBox").hidden = !e.key;
  $("cEngineHint").textContent = e.hint;
}

function updateLock() {
  const on = chatEnabledSaved();
  $("tabChat").classList.toggle("locked", !on);
  $("tabChat").title = on ? "" : "Turn on chat in Setup and press Save";
  if (!on && tab === "chat") showTab("setup");
  paintTop();
}
// the toolbar button shows whether the open file is sent, and which file it is.
function paintSees() {
  const b = $("btnFile");
  if (!b) return;
  const noFile = !editor.file;
  const secret = !!editor.secret;
  b.disabled = noFile || secret;
  b.classList.toggle("on", fileOn && !noFile && !secret);
  b.setAttribute("aria-pressed", String(fileOn && !noFile && !secret));
  b.title = noFile
    ? "No file is open"
    : secret
      ? editor.file + " is hidden because it looks like a secret file"
      : (fileOn ? "Included: " : "Not included: ") +
        editor.file +
        (cur.chat.includeSelection && editor.selLines > 0
          ? " (+ " + editor.selLines + " selected lines)"
          : "");
}
function setFile(on: boolean) {
  fileOn = on;
  vs.setState({ ...(vs.getState() || {}), file: on });
  paintSees();
}
$("btnFile").onclick = () => setFile(!fileOn);

function setProject(on: boolean) {
  projectOn = on;
  vs.setState({ ...(vs.getState() || {}), project: on });
  const b = $("btnProject");
  b.setAttribute("aria-pressed", String(on));
  b.classList.toggle("on", on);
  b.title = on ? "Project files are included" : "Project files are not included";
}
$("btnProject").onclick = () => setProject(!projectOn);

function setWeb(on: boolean) {
  webOn = on;
  vs.setState({ ...(vs.getState() || {}), web: on });
  const b = $("btnWeb");
  b.setAttribute("aria-pressed", String(on));
  b.classList.toggle("on", on);
  b.title = on ? "Web search is on" : "Web search is off";
}
$("btnWeb").onclick = () => setWeb(!webOn);

let searchWatch: number | undefined;
function finishSearchTest(ok: boolean, message: string) {
  clearTimeout(searchWatch);
  const b = $("cSearchTest");
  b.disabled = false;
  b.textContent = "Test search";
  notice(message, ok ? "ok" : "err");
}
$("cSearchTest").onclick = () => {
  if ($("cSearchTest").disabled) return;
  const secs = Math.min(60, Math.max(3, Number(ce.sT.value) || 15));
  $("cSearchTest").disabled = true;
  $("cSearchTest").textContent = "Testing…";
  notice("Testing web search. It gives up after " + secs + " s.", "info");
  clearTimeout(searchWatch);
  // if the extension never answers, the page reports the error itself.
  searchWatch = window.setTimeout(
    () =>
      finishSearchTest(
        false,
        "No answer after " +
          (secs + 14) +
          " s. The search is blocked or stuck. Check your network, VPN or proxy, or try another engine. Open the log for details.",
      ),
    (secs + 14) * 1000,
  );
  vs.postMessage({ type: "searchTest", settings: form() });
};

function setChatBusy(b: boolean) {
  chatBusy = b;
  $("chatSend").hidden = b;
  $("chatStop").hidden = !b;
}
const updateEmpty = () => {
  $("chatEmpty").hidden = $("chatLog").children.length > 0;
};
const nearBottom = () => {
  const l = $("chatLog");
  return l.scrollHeight - l.scrollTop - l.clientHeight < 60;
};
const toBottom = (smooth = false) => {
  const l = $("chatLog");
  l.style.scrollBehavior = smooth ? "smooth" : "auto";
  l.scrollTop = l.scrollHeight;
};
$("chatLog").addEventListener("scroll", () => {
  $("toBottom").hidden = nearBottom();
});
$("toBottom").onclick = () => toBottom(true);

// copy and Insert buttons of code blocks. one handler for the whole log, because the answer is rebuilt while it streams.
$("chatLog").addEventListener("click", (e: Event) => {
  const b = (e.target as HTMLElement).closest("button[data-act]") as HTMLElement | null;
  if (!b) return;
  const code = b.closest(".codeblock")?.querySelector("pre code")?.textContent ?? "";
  if (b.dataset.act === "copy") {
    vs.postMessage({ type: "copyText", text: code });
    b.textContent = "Copied";
    setTimeout(() => {
      if (b.isConnected) b.textContent = "Copy";
    }, 1200);
  } else if (b.dataset.act === "insert") {
    vs.postMessage({ type: "chatInsert", text: code });
  }
});

// markdown: the parsing, highlighting and sanitizing live in markdown.ts.
function renderRich(box: HTMLElement, text: string) {
  renderMarkdownInto(box, text);
}

// separates <think>…</think> blocks (used by some servers) from the answer. an unclosed tag counts as reasoning while streaming.
function splitThink(text: string): { think: string; answer: string } {
  let think = "",
    answer = "",
    rest = text;
  for (;;) {
    const o = rest.indexOf("<think>");
    if (o < 0) {
      answer += rest;
      break;
    }
    answer += rest.slice(0, o);
    const c = rest.indexOf("</think>", o + 7);
    if (c < 0) {
      think += rest.slice(o + 7);
      break;
    }
    think += rest.slice(o + 7, c) + "\n";
    rest = rest.slice(c + 8);
  }
  return { think: think.trim(), answer: answer.replace(/^\s+/, "") };
}

// An answer bubble: a collapsible "Reasoning" block on top (if there is any), then the answer.
function renderAi(box: HTMLElement, content: string, thinking = "", live = false) {
  const wasOpen = (box.querySelector("details.think") as HTMLDetailsElement | null)?.open ?? false;
  const s = splitThink(content);
  const think = [thinking.trim(), s.think].filter(Boolean).join("\n");
  box.textContent = "";
  if (think) {
    const d = document.createElement("details");
    d.className = "think";
    d.open = wasOpen;
    d.appendChild(h("summary", "", live && !s.answer ? "Thinking…" : "Reasoning"));
    d.appendChild(h("div", "thinkbody", think));
    box.appendChild(d);
  }
  const body = h("div", "ansbody");
  renderRich(body, s.answer);
  box.appendChild(body);
}

// your own message: the text, then a footer with Copy and the time.
function fillUser(b: HTMLElement, text: string, ts?: number) {
  b.appendChild(h("div", "mebody", text));
  const f = h("div", "bfoot mefoot");
  const copy = h("button", "mini", "Copy");
  copy.title = "Copy your message";
  copy.onclick = () => {
    vs.postMessage({ type: "copyText", text });
    copy.textContent = "Copied";
    setTimeout(() => (copy.textContent = "Copy"), 1200);
  };
  f.appendChild(copy);
  const t = timeEl(ts);
  if (t) f.appendChild(t);
  b.appendChild(f);
}

// user bubbles carry their time inside; assistant bubbles show it in the footer (see addFoot).
function addBubble(kind: string, text: string, ts?: number, thinking = "") {
  const b = h("div", "bub " + kind);
  if (kind === "ai") renderAi(b, text, thinking);
  else if (kind === "me") fillUser(b, text, ts);
  else b.textContent = text;
  $("chatLog").appendChild(b);
  toBottom();
  updateEmpty();
  return b;
}
function addFoot(b: HTMLElement, text: string, retry: boolean, ts?: number) {
  const f = h("div", "bfoot");
  if (retry) {
    const r = h("button", "mini", "Retry");
    r.onclick = () => {
      b.remove();
      updateEmpty();
      startReply(lastUser);
    };
    f.appendChild(r);
  } else {
    const c = h("button", "mini", "Copy reply");
    c.onclick = () => {
      vs.postMessage({ type: "copyText", text });
      c.textContent = "Copied";
      setTimeout(() => (c.textContent = "Copy reply"), 1200);
    };
    f.appendChild(c);
    const t = timeEl(ts);
    if (t) f.appendChild(t);
  }
  b.appendChild(f);
}
// only the newest answer gets a Regenerate button.
function markLast() {
  document.querySelectorAll(".regen").forEach(e => e.remove());
  const all = $("chatLog").querySelectorAll(".bub.ai:not(.wait)");
  const last = all[all.length - 1] as HTMLElement | undefined;
  const foot = last?.querySelector(".bfoot");
  if (!last || !foot || chatBusy) return;
  const r = h("button", "mini regen", "Regenerate");
  r.onclick = () => {
    if (chatBusy) return;
    last.remove();
    updateEmpty();
    setChatBusy(true);
    curEl = h("div", "bub ai wait", "Thinking…");
    $("chatLog").appendChild(curEl);
    curText = "";
    curThink = "";
    stopped = false;
    toBottom();
    vs.postMessage({ type: "chatRegen", project: projectOn, web: webOn, file: fileOn });
  };
  foot.insertBefore(r, foot.querySelector(".time"));
}
function renderMessages(list: any[]) {
  $("chatLog").textContent = "";
  curEl = null;
  curText = "";
  lastUser = "";
  curThink = "";
  stopped = false;
  (list || []).forEach(m => {
    if (m.role === "user") {
      lastUser = m.content;
      addBubble("me", m.content, m.ts);
    } else {
      const b = addBubble("ai", m.content, undefined, m.thinking || "");
      addFoot(b, splitThink(m.content).answer, false, m.ts);
    }
  });
  markLast();
  updateEmpty();
  toBottom();
}

let paintQueued = false;
let lastPaint = 0;
function paintNow() {
  paintQueued = false;
  lastPaint = performance.now();
  if (!curEl) return;
  const stick = nearBottom();
  renderAi(curEl, curText, curThink, true);
  if (stick) toBottom();
}
function paintReply() {
  if (paintQueued) return;
  paintQueued = true;
  const wait = Math.max(0, 120 - (performance.now() - lastPaint));
  setTimeout(() => requestAnimationFrame(paintNow), wait);
}
function chatDirty() {
  const a = form(),
    b = cur;
  return (
    stable(a.chat) !== stable(b.chat) ||
    a.url !== b.url ||
    a.port !== b.port ||
    a.model !== b.model ||
    a.resource !== b.resource ||
    a.gpu !== b.gpu
  );
}
// "edit" is set when you edited an earlier message: the extension then drops that message and everything after it.
function startReply(text: string, edit?: { turn: number; old: string }) {
  document.querySelectorAll(".regen").forEach(e => e.remove());
  curEl = h("div", "bub ai wait", "Thinking…");
  $("chatLog").appendChild(curEl);
  curText = "";
  curThink = "";
  stopped = false;
  setChatBusy(true);
  updateEmpty();
  toBottom();
  vs.postMessage(
    edit
      ? {
          type: "chatEdit",
          text,
          turn: edit.turn,
          old: edit.old,
          project: projectOn,
          web: webOn,
          file: fileOn,
        }
      : { type: "chatSend", text, project: projectOn, web: webOn, file: fileOn },
  );
}
function sendChat(override?: string) {
  if (chatBusy) return;
  const input = $("chatInput");
  const t = (override || input.value).trim();
  if (!t) return;
  if (chatDirty()) {
    notice(
      "You changed chat settings. Go to Setup and press Save first, because chat uses your saved settings.",
      "warn",
    );
    return;
  }
  notice("");
  lastUser = t;
  addBubble("me", t, Date.now());
  if (!override) {
    input.value = "";
    input.style.height = "";
  }
  startReply(t);
}

// ================= history popover
function closeHistory() {
  $("histBox").hidden = true;
  $("btnHist").setAttribute("aria-expanded", "false");
}
function renderSessions() {
  const list = $("histList");
  list.textContent = "";
  $("histFoot").hidden = sessions.length === 0;
  if (!sessions.length) {
    list.appendChild(
      h("div", "hint pad", "No saved conversations yet. They appear here after your first reply."),
    );
    return;
  }
  sessions.forEach(s => {
    const row = h("div", "hitem" + (s.id === sessionId ? " cur" : ""));
    const open = h("button", "hopen");
    const title = h("span", "ht", s.title || "Untitled chat");
    title.title = s.title || "";
    open.appendChild(title);
    open.appendChild(
      h(
        "span",
        "hm",
        when(s.updatedAt) + " · " + s.count + (s.count === 1 ? " message" : " messages"),
      ),
    );
    open.onclick = () => {
      closeHistory();
      if (s.id !== sessionId) vs.postMessage({ type: "chatOpen", id: s.id });
    };

    const del = h("button", "hdel", "×");
    del.title = "Delete this conversation";
    del.onclick = () => {
      row.className = "hitem confirm";
      row.textContent = "";
      const yes = h("button", "btn small danger", "Delete");
      yes.onclick = () => vs.postMessage({ type: "chatDelete", id: s.id });
      const no = h("button", "btn small", "Cancel");
      no.onclick = renderSessions;
      row.appendChild(h("span", "", "Delete this chat?"));
      row.appendChild(yes);
      row.appendChild(no);
    };
    row.appendChild(open);
    row.appendChild(del);
    list.appendChild(row);
  });
}
$("btnHist").onclick = () => {
  const willOpen = $("histBox").hidden;
  $("histBox").hidden = !willOpen;
  $("btnHist").setAttribute("aria-expanded", String(willOpen));
  if (willOpen) renderSessions();
};
// composedPath still lists the clicked button after a re-render removed it from the page.
document.addEventListener("click", e => {
  if ($("histBox").hidden) return;
  const wrap = document.querySelector(".histwrap");
  if (wrap && !e.composedPath().includes(wrap)) closeHistory();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") closeHistory();
});

// "delete all" asks twice: the first click arms the button for four seconds.
let clearTimer: any;
$("histClear").onclick = () => {
  const b = $("histClear");
  if (b.dataset.armed) {
    clearTimeout(clearTimer);
    delete b.dataset.armed;
    b.textContent = "Delete all";
    closeHistory();
    vs.postMessage({ type: "chatClearAll" });
    return;
  }
  b.dataset.armed = "1";
  b.textContent = "Click again to confirm";
  clearTimer = setTimeout(() => {
    delete b.dataset.armed;
    b.textContent = "Delete all";
  }, 4000);
};

STARTERS.forEach(([label, prompt]) => {
  const b = h("button", "", label);
  b.onclick = () => sendChat(prompt);
  $("starters").appendChild(b);
});
$("chatSend").onclick = () => sendChat();
$("chatStop").onclick = () => {
  stopped = true;
  vs.postMessage({ type: "chatStop" });
};
$("btnNew").onclick = () => {
  closeHistory();
  vs.postMessage({ type: "chatNew" });
  $("chatInput").focus();
};
$("chatInput").addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendChat();
  } else if (e.key === "Escape" && chatBusy) {
    stopped = true;
    vs.postMessage({ type: "chatStop" });
  }
});
$("chatInput").addEventListener("input", () => {
  const t = $("chatInput");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight + 2, 200) + "px";
});

// ================= form events
document.querySelectorAll("#seg button").forEach((b: any) =>
  b.addEventListener("click", () => {
    setResource(b.dataset.v);
    updateDirty();
  }),
);
function onFormEvent(e: Event) {
  if ((e.target as HTMLElement).closest("#jsonFold")) return; // the JSON editor does not change the form
  $("tempOut").textContent = Number(el.temp.value).toFixed(2);
  syncChatUi();
  updateGpuHelp();
  updateDirty();
  refresh();
}
$("paneSetup").addEventListener("input", onFormEvent);
$("paneSetup").addEventListener("change", onFormEvent);
el.quant.addEventListener("change", () => mainCombo.refreshOpen());
ce.quant.addEventListener("change", () => chatCombo.refreshOpen());
$("pReset").onclick = () => {
  $("pText").value = DEFAULT_PROMPT;
  updateDirty();
};
$("langHint").textContent =
  "Built in: # → " +
  DEFAULT_RULES.hash.join(", ") +
  " · -- → " +
  DEFAULT_RULES.dash.join(", ") +
  " · no comments → " +
  DEFAULT_RULES.noComment.join(", ") +
  " · ; → " +
  DEFAULT_RULES.semi.join(", ");

$("toggle").onclick = () => vs.postMessage({ type: status === "disabled" ? "start" : "disable" });
$("restart").onclick = () => vs.postMessage({ type: "restart" });
$("log").onclick = () => vs.postMessage({ type: "showLog" });
$("reset").onclick = () => {
  fill(DEFAULT_SETTINGS);
  updateDirty();
  notice("Defaults restored in the form. Press Save to keep them.", "info");
};
$("fetch").onclick = () => {
  setBusy("fetch");
  arm(15000);
  notice("Looking for models on your server…", "info");
  vs.postMessage({ type: "fetch", target: "main", settings: form() });
};
$("cFetch").onclick = () => {
  setBusy("cfetch");
  arm(15000);
  notice("Looking for models on the chat server…", "info");
  vs.postMessage({ type: "fetch", target: "chat", settings: form() });
};
$("test").onclick = () => {
  setBusy("test");
  arm(130000);
  notice(
    "Testing the connection. The first request can take a while if the model has to load.",
    "info",
  );
  vs.postMessage({ type: "test", settings: form() });
};
$("save").onclick = () => {
  if (jsonEdited) {
    notice(
      "You have JSON edits that are not applied yet. Open JSON config and press Apply to form first.",
      "warn",
    );
    return;
  }
  const f = form();
  saved = stable(f);
  cur = f;
  updateDirty();
  refresh();
  updateLock();
  paintSees();
  vs.postMessage({ type: "save", settings: f });
};

// ================= users
// confirm() is blocked in VS Code webviews, so unsaved changes are discarded with a notice instead.
$("user").onchange = () => {
  if (isDirty()) notice("Unsaved changes in the previous user were discarded.", "warn");
  vs.postMessage({ type: "userSwitch", id: $("user").value });
};
$("uNew").onclick = () => vs.postMessage({ type: "userNew" });
$("uRen").onclick = () => vs.postMessage({ type: "userRename" });
$("uDel").onclick = () => vs.postMessage({ type: "userDelete" });

// ================= tabs and JSON
function showTab(name: string) {
  if (name === "chat" && !chatEnabledSaved()) {
    notice("Chat is off. Switch on Enable chat here, press Save, then open the Chat tab.", "warn");
    name = "setup";
  }
  tab = name;
  $("paneSetup").hidden = name !== "setup";
  $("paneChat").hidden = name !== "chat";
  $("tabSetup").classList.toggle("on", name === "setup");
  $("tabChat").classList.toggle("on", name === "chat");
  const foot = name === "chat";
  $("bar").hidden = foot;
  document.body.classList.toggle("nofoot", foot);
  closeHistory();
  if (name === "chat") {
    vs.postMessage({ type: "chatCheck" });
    paintSees();
    toBottom();
    $("chatInput").focus();
  }
  syncUsage();
}
$("tabSetup").onclick = () => showTab("setup");
$("tabChat").onclick = () => showTab("chat");

function validateJson() {
  const s = $("jstate");
  try {
    const o = JSON.parse($("json").value);
    if (o && typeof o === "object" && !Array.isArray(o)) {
      s.textContent = "Valid JSON";
      s.className = "jstate good";
    } else {
      s.textContent = "The JSON must be an object.";
      s.className = "jstate bad";
    }
  } catch (e: any) {
    s.textContent = "Not valid yet: " + e.message;
    s.className = "jstate bad";
  }
}
$("jsonFold").addEventListener("toggle", () => {
  if ($("jsonFold").open && !jsonEdited) {
    $("json").value = JSON.stringify(form(), null, 2);
    validateJson();
  }
});
$("json").addEventListener("input", () => {
  jsonEdited = true;
  validateJson();
});
$("jApply").onclick = () => vs.postMessage({ type: "applyJson", text: $("json").value });
$("jCopy").onclick = () => vs.postMessage({ type: "copyJson", text: $("json").value });
$("jPaste").onclick = () => vs.postMessage({ type: "pasteJson" });
$("jImport").onclick = () => vs.postMessage({ type: "importFile" });
$("jExport").onclick = () => vs.postMessage({ type: "exportFile", text: $("json").value });
$("jReload").onclick = () => {
  jsonEdited = false;
  $("json").value = JSON.stringify(form(), null, 2);
  validateJson();
  notice("Reloaded the JSON from the form.", "info");
};

// ================= messages from the extension
window.addEventListener("message", (e: MessageEvent) => {
  const m = e.data;
  if (!m || typeof m.type !== "string") return;
  // only real replies stop the watchdog. status pushes must not cancel it.
  if (m.type === "models" || m.type === "result") clearTimeout(watchdog);

  if (m.type === "init") {
    usageOn = false;
    jsonEdited = false;
    cur = m.settings;
    gpus = m.gpus || [];
    platform = m.platform || "win32";
    users = m.users.list;
    activeUser = m.users.active;
    renderUsers();
    fill(m.settings);
    saved = stable(form());
    status = m.status;
    statusError = m.error || "";
    statusModel = m.model || "";
    chatState = m.chatState;
    chatText = m.chatText;
    sessions = m.sessions || [];
    sessionId = m.sessionId;
    editor = m.editor || { file: "" };
    setChatBusy(false);
    renderMessages(m.chatMessages);
    renderSessions();
    setProject(!!vs.getState()?.project);
    setFile(vs.getState()?.file ?? !!cur.chat.includeFile);
    setWeb(!!vs.getState()?.web);
    setWeb(!!vs.getState()?.web);
    paintChat();
    updateDirty();
    updateLock();
    paintSees();
    syncUsage();
    if ($("jsonFold").open) {
      $("json").value = JSON.stringify(form(), null, 2);
      validateJson();
    }
  } else if (m.type === "status") {
    status = m.status;
    statusError = m.error || "";
    statusModel = m.model || "";
    paintTop();
  } else if (m.type === "users") {
    users = m.list;
    activeUser = m.active;
    renderUsers();
  } else if (m.type === "models") {
    setBusy(null);
    if (m.target === "chat") chatCombo.set(m.infos);
    else mainCombo.set(m.infos);
    notice(m.error || m.message, m.error ? "err" : "ok");
  } else if (m.type === "result") {
    setBusy(null);
    if (m.settings) {
      cur = m.settings;
      fill(m.settings);
      saved = stable(form());
      updateDirty();
      updateLock();
      paintSees();
    }
    notice(m.message, m.ok ? "ok" : "err");
  } else if (m.type === "jsonParsed") {
    $("json").value = m.text;
    jsonEdited = !m.ok;
    validateJson();
    if (m.ok) {
      fill(m.settings);
      updateDirty();
      const w = m.warnings && m.warnings.length ? " Notes: " + m.warnings.join(" ") : "";
      notice("Loaded into the form. Press Save to use it." + w, w ? "warn" : "ok");
    } else notice(m.error, "err");
  } else if (m.type === "usageSample") {
    if (usageOn) renderUsage(m.sample);
  } else if (m.type === "chatStatus") {
    chatState = m.state;
    chatText = m.text;
    paintChat();
  } else if (m.type === "editorInfo") {
    editor = m.info || { file: "" };
    paintSees();
  } else if (m.type === "chatPhase") {
    if (curEl && curEl.classList.contains("wait")) curEl.textContent = m.text;
  } else if (m.type === "searchResult") {
    finishSearchTest(!!m.ok, m.message);
  } else if (m.type === "chatWebNote") {
    // show the note above the reply that is being written, so it doesn't land below "Thinking…".
    const b = h("div", "subnote", m.text);
    if (curEl) $("chatLog").insertBefore(b, curEl);
    else $("chatLog").appendChild(b);
  } else if (m.type === "chatToken") {
    if (curEl) {
      curEl.classList.remove("wait");
      if (m.think) curThink += m.text;
      else curText += m.text;
      paintReply();
    }
  } else if (m.type === "chatDone") {
    setChatBusy(false);
    if (curEl && (curText || curThink)) paintNow();
    const answer = splitThink(curText).answer;
    if (curEl && !answer.trim()) {
      curEl.remove();
      if (!m.error && !stopped && (curThink || curText)) {
        const nb = addBubble(
          "note",
          'The model used its whole reply limit on reasoning and wrote no answer. Raise "Max reply length" in Chat settings (try 4096), then press Retry.',
        );
        if (lastUser) addFoot(nb, "", true);
      }
    } else if (curEl) addFoot(curEl, answer, false, m.ts || Date.now());
    curEl = null;
    curThink = "";
    if (m.error) {
      const b = addBubble("err", m.error + ". Open the log for details.");
      if (lastUser) addFoot(b, "", true);
    }
    markLast();
    updateEmpty();
  } else if (m.type === "chatLoaded") {
    sessionId = m.id;
    sessions = m.sessions || sessions;
    setChatBusy(false);
    renderMessages(m.messages);
    renderSessions();
  } else if (m.type === "chatSessions") {
    sessions = m.sessions || [];
    renderSessions();
  } else if (m.type === "chatNote") {
    addBubble("note", m.text);
  } else if (m.type === "resetUi") {
    vs.setState({}); // the next 'init' then falls back to the defaults
    projectOn = false;
    webOn = false;
    fileOn = true;
  }
  refresh();
});

// ================= start
// fill the form with the defaults first, so it is never empty, then ask the extension for the saved settings.
fill(DEFAULT_SETTINGS);
saved = stable(form());
updateDirty();
paintChat();
refresh();
vs.postMessage({ type: "ready" });
