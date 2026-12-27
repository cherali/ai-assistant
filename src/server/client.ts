import * as http from "http";
import * as https from "https";
import { parseChatLine } from "../chat/chatCore";
import {
  BROWSE_HINT,
  BROWSE_TOOLS,
  MAX_TOOL_STEPS,
  describeCall,
  parseArgs,
  runBrowseTool,
} from "../chat/browseTool";
import { chatTarget } from "../shared/config";
import { ChatMessage, ConnectionError, ModelInfo, Provider, Settings } from "../shared/types";
import { OPENAI_STOP, STOP_TOKENS } from "../completion/cleanup";
import { authHeaders } from "./credentials";

const MAX_RESPONSE = 16_000_000;

// step 0: optional logger hook, so every request shows up in the output channel.
let logger: (msg: string) => void = () => {};
export function setLogger(fn: (msg: string) => void) {
  logger = fn;
}

// remember which API flavour each server speaks, so completions skip detection.
const providerCache = new Map<string, Provider>();

// models whose server refused "suffix". they get a hand-built fill-in-the-middle prompt instead.
// the key is "server|model", so the same model name on another server is tested again.
const rawFim = new Set<string>();

export function resetProviderCache() {
  providerCache.clear();
  rawFim.clear();
}

export interface TestResult {
  ok: boolean;
  message: string;
  provider?: Provider;
  models?: string[];
  latencyMs?: number;
}

export interface CompleteRequest {
  prompt: string;
  suffix: string;
  maxTokens?: number;
  timeoutMs?: number;
  quiet?: boolean;
}

// step 1: build a normalised base URL. The port is optional (hosted models may not need it).
export function buildBaseUrl(url: string, port: string): string {
  let raw = (url ?? "").trim();
  if (!raw) throw new ConnectionError("URL is empty", "config");
  if (!/^https?:\/\//i.test(raw)) raw = "http://" + raw;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ConnectionError(`Invalid URL: ${url}`, "config");
  }

  u.username = "";
  u.password = "";

  // "localhost" can resolve to IPv6 (::1) while Ollama listens on IPv4 only.
  if (u.hostname === "localhost") u.hostname = "127.0.0.1";
  const p = (port ?? "").trim();
  if (p) {
    if (!/^\d{1,5}$/.test(p) || Number(p) < 1 || Number(p) > 65535) {
      throw new ConnectionError(`Invalid port: ${port}`, "config");
    }
    u.port = p;
  }
  return u.toString().replace(/\/+$/, "");
}

// step 2: one JSON request helper built on node:http(s).
// a hard timer settles the promise no matter what the socket does, so nothing can hang forever. "quiet" skips logging, which keeps frequent polling out of the output channel.
export function request(
  method: "GET" | "POST",
  url: string,
  body: unknown,
  timeoutMs: number,
  signal?: AbortSignal,
  opts: { quiet?: boolean } = {},
): Promise<any> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let done = false;
    let req: http.ClientRequest | undefined;
    const log = (m: string) => {
      if (!opts.quiet) logger(m);
    };

    const finish = (err?: ConnectionError, value?: any) => {
      if (done) return;
      done = true;
      clearTimeout(hard);
      signal?.removeEventListener("abort", onAbort);
      log(
        `${method} ${url} -> ${err ? "FAILED " + err.message : "ok"} (${Date.now() - startedAt} ms)`,
      );
      if (err) {
        req?.destroy();
        reject(err);
      } else {
        resolve(value);
      }
    };

    const hard = setTimeout(
      () => finish(new ConnectionError(`Timed out after ${timeoutMs} ms: ${url}`, "network")),
      timeoutMs,
    );
    const onAbort = () => finish(new ConnectionError("Request cancelled", "aborted"));

    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort);

    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return finish(new ConnectionError(`Invalid URL: ${url}`, "config"));
    }
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const lib = u.protocol === "https:" ? https : http;
    log(`${method} ${url} ...`);

    try {
      req = lib.request(
        {
          protocol: u.protocol,
          hostname: u.hostname.replace(/^\[|\]$/g, ""),
          port: u.port || undefined,
          path: u.pathname + u.search,
          method,
          agent: false, // no shared keep-alive agent, no proxy surprises
          headers: {
            Accept: "application/json",
            ...(payload !== undefined
              ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
              : {}),
            ...authHeaders(url),
          },
        },
        res => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > MAX_RESPONSE)
              return finish(new ConnectionError(`Response from ${url} is too large`, "http"));
            chunks.push(c);
          });
          res.on("error", e =>
            finish(new ConnectionError(`Response error from ${url}: ${e.message}`, "network")),
          );
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            const status = res.statusCode ?? 0;
            if (status < 200 || status >= 300) {
              return finish(
                new ConnectionError(
                  `HTTP ${status} from ${url}${text ? ": " + text.slice(0, 300) : ""}`,
                  "http",
                  status,
                ),
              );
            }
            try {
              finish(undefined, text ? JSON.parse(text) : {});
            } catch {
              finish(new ConnectionError(`Server at ${url} did not return JSON`, "http", status));
            }
          });
        },
      );
    } catch (e: any) {
      return finish(
        new ConnectionError(`Cannot start request to ${url}: ${e?.message ?? e}`, "network"),
      );
    }

    req.on("error", (e: any) =>
      finish(
        new ConnectionError(
          `Cannot reach ${url} ${e?.code ? `(${e.code})` : ""} ${e?.message ?? ""}`.trim(),
          "network",
        ),
      ),
    );
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

// step 3: a streaming POST. It calls onLine for every complete line (NDJSON or SSE). firstMs covers model loading before the first byte. idleMs covers stalls between chunks.
export function requestStream(
  url: string,
  body: unknown,
  timeouts: { firstMs: number; idleMs: number },
  signal: AbortSignal | undefined,
  onLine: (line: string) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let done = false;
    let req: http.ClientRequest | undefined;
    let timer: NodeJS.Timeout | undefined;

    const finish = (err?: ConnectionError) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      logger(
        `POST ${url} (stream) -> ${err ? "FAILED " + err.message : "done"} (${Date.now() - startedAt} ms)`,
      );
      if (err) {
        req?.destroy();
        reject(err);
      } else {
        resolve();
      }
    };
    const arm = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(
        () =>
          finish(
            new ConnectionError(`No answer from ${url} for ${Math.round(ms / 1000)} s`, "network"),
          ),
        ms,
      );
    };
    const onAbort = () => finish(new ConnectionError("Request cancelled", "aborted"));
    const safeLine = (line: string): boolean => {
      try {
        onLine(line);
        return true;
      } catch (e: any) {
        finish(
          e instanceof ConnectionError ? e : new ConnectionError(String(e?.message ?? e), "http"),
        );
        return false;
      }
    };

    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort);

    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return finish(new ConnectionError(`Invalid URL: ${url}`, "config"));
    }
    const payload = JSON.stringify(body);
    const lib = u.protocol === "https:" ? https : http;
    logger(`POST ${url} (stream) ...`);
    arm(timeouts.firstMs);

    try {
      req = lib.request(
        {
          protocol: u.protocol,
          hostname: u.hostname.replace(/^\[|\]$/g, ""),
          port: u.port || undefined,
          path: u.pathname + u.search,
          method: "POST",
          agent: false,
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
            ...authHeaders(url),
          },
        },
        res => {
          const status = res.statusCode ?? 0;
          res.setEncoding("utf8");

          if (status < 200 || status >= 300) {
            let text = "";
            res.on("data", (c: string) => {
              if (text.length < 2000) text += c;
            });
            res.on("end", () =>
              finish(
                new ConnectionError(
                  `HTTP ${status} from ${url}${text ? ": " + text.slice(0, 300) : ""}`,
                  "http",
                  status,
                ),
              ),
            );
            res.on("error", e =>
              finish(new ConnectionError(`Response error from ${url}: ${e.message}`, "network")),
            );
            return;
          }
          let buf = "";
          res.on("data", (chunk: string) => {
            if (done) return;
            arm(timeouts.idleMs);
            buf += chunk;
            if (buf.length > 8_000_000)
              return void finish(
                new ConnectionError("The server sent a line that is too long.", "http"),
              );
            let idx: number;
            while ((idx = buf.indexOf("\n")) >= 0) {
              const line = buf.slice(0, idx).trim();
              buf = buf.slice(idx + 1);
              if (line && !safeLine(line)) return;
            }
          });
          res.on("end", () => {
            const rest = buf.trim();
            if (rest && !safeLine(rest)) return;
            finish();
          });
          res.on("error", e =>
            finish(
              new ConnectionError(`Connection broke while streaming: ${e.message}`, "network"),
            ),
          );
          res.on("close", () =>
            finish(new ConnectionError("The server closed the connection early.", "network")),
          );
        },
      );
    } catch (e: any) {
      return finish(
        new ConnectionError(`Cannot start request to ${url}: ${e?.message ?? e}`, "network"),
      );
    }

    req.on("error", (e: any) =>
      finish(
        new ConnectionError(
          `Cannot reach ${url} ${e?.code ? `(${e.code})` : ""} ${e?.message ?? ""}`.trim(),
          "network",
        ),
      ),
    );
    req.write(payload);
    req.end();
  });
}

// step 4: list models with details. try Ollama first (/api/tags), then OpenAI-style (/v1/models).
export async function listModelInfos(
  s: Pick<Settings, "url" | "port">,
  signal?: AbortSignal,
  opts: { quiet?: boolean } = {},
): Promise<{ provider: Provider; models: ModelInfo[] }> {
  const base = buildBaseUrl(s.url, s.port);
  try {
    const j = await request("GET", base + "/api/tags", undefined, 5000, signal, opts);
    if (Array.isArray(j?.models)) {
      providerCache.set(base, "ollama");
      const models: ModelInfo[] = j.models
        .map((m: any) => ({
          name: m.name ?? m.model,
          parameterSize: m.details?.parameter_size,
          quantization: m.details?.quantization_level,
          family: m.details?.family,
          sizeBytes: typeof m.size === "number" ? m.size : undefined,
        }))
        .filter((m: ModelInfo) => m.name);
      return { provider: "ollama", models };
    }
  } catch (e) {
    // network problems and cancellations will not be fixed by trying another path.
    if (e instanceof ConnectionError && (e.kind === "network" || e.kind === "aborted")) throw e;
  }
  const j = await request("GET", base + "/v1/models", undefined, 5000, signal, opts);
  const data: any[] = Array.isArray(j?.data) ? j.data : [];
  providerCache.set(base, "openai");
  return { provider: "openai", models: data.map(m => ({ name: m.id })).filter(m => m.name) };
}

// names only, for callers that don't need details.
export async function listModels(
  s: Pick<Settings, "url" | "port">,
  signal?: AbortSignal,
  opts: { quiet?: boolean } = {},
): Promise<{ provider: Provider; models: string[] }> {
  const r = await listModelInfos(s, signal, opts);
  return { provider: r.provider, models: r.models.map(m => m.name) };
}

export function modelMatches(models: string[], model: string): boolean {
  return models.includes(model) || models.includes(model + ":latest");
}

// step 5: Ollama wants -1 as a number, and durations as strings.
export function keepAliveValue(v: string): string | number {
  return v === "-1" ? -1 : v;
}

// step 6: the options sent to Ollama. Resource mode controls layer offload. chat overrides the context size and temperature, and drops the "\n\n\n" stop sequence (it would cut code answers).
export function ollamaOptions(
  s: Settings,
  maxTokens: number,
  over: { contextSize?: number; temperature?: number; stop?: string[] | false; gpu?: number } = {},
): Record<string, unknown> {
  const options: Record<string, unknown> = {
    temperature: over.temperature ?? s.temperature, // low temperature gives stable, precise code
    top_p: 0.9,
    num_predict: maxTokens,
    num_ctx: over.contextSize ?? s.contextSize,
  };
  if (over.stop !== false) options.stop = over.stop ?? STOP_TOKENS;

  const gpu = over.gpu ?? s.gpu;
  if (gpu >= 0 && s.resource !== "cpu") options.main_gpu = gpu; // some Ollama versions ignore this
  if (s.resource === "cpu") options.num_gpu = 0;
  if (s.resource === "gpu") options.num_gpu = 999;
  if (s.cpuThreads > 0) options.num_thread = s.cpuThreads;
  return options;
}

// step 7: fill-in-the-middle helpers. Qwen2.5-Coder and Qwen3-Coder share these tokens. models that Ollama accepts with "suffix" never need them.
const FIM_STOPS = [
  "<|endoftext|>",
  "<|im_end|>",
  "<|fim_pad|>",
  "<|fim_prefix|>",
  "<|fim_suffix|>",
  "<|fim_middle|>",
  "<|file_sep|>",
  "<|repo_name|>",
];

function fimPrompt(prefix: string, suffix: string): string {
  return `<|fim_prefix|>${prefix}<|fim_suffix|>${suffix}<|fim_middle|>`;
}

// Ollama says this when the model template has no slot for a suffix.
function ollamaRefusedSuffix(e: unknown): boolean {
  return (
    e instanceof ConnectionError && e.kind === "http" && /does not support insert/i.test(e.message)
  );
}

// OpenAI-style servers word it differently. only a 400/422 that mentions the suffix counts.
function openaiRefusedSuffix(e: unknown): boolean {
  return (
    e instanceof ConnectionError &&
    e.kind === "http" &&
    /HTTP (400|422)/.test(e.message) &&
    /suffix|insert|fim|unsupported|unknown field|extra/i.test(e.message)
  );
}

// step 8: completion. it also reports whether the server stopped on the length limit.
export async function completeDetailed(
  s: Settings,
  req: CompleteRequest,
  signal?: AbortSignal,
): Promise<{ text: string; truncated: boolean }> {
  const base = buildBaseUrl(s.url, s.port);
  if (!s.model.trim()) throw new ConnectionError("Model is empty", "config");
  const provider = providerCache.get(base) ?? (await listModels(s, signal)).provider;
  const maxTokens = req.maxTokens ?? s.maxTokens;
  const timeout = req.timeoutMs ?? 15000;
  const key = `${base}|${s.model}`;

  if (provider === "ollama") {
    const callOllama = async (raw: boolean) => {
      const options = ollamaOptions(s, maxTokens);
      if (raw)
        options.stop = [
          ...new Set([...((options.stop as string[] | undefined) ?? []), ...FIM_STOPS]),
        ];
      const body: Record<string, unknown> = raw
        ? { model: s.model, raw: true, prompt: fimPrompt(req.prompt, req.suffix) }
        : { model: s.model, prompt: req.prompt, suffix: req.suffix };
      const j = await request(
        "POST",
        base + "/api/generate",
        { ...body, stream: false, keep_alive: keepAliveValue(s.keepAlive), options },
        timeout,
        signal,
      );
      return { text: String(j?.response ?? ""), truncated: j?.done_reason === "length" };
    };

    if (rawFim.has(key)) return callOllama(true);
    try {
      return await callOllama(false);
    } catch (e) {
      if (!ollamaRefusedSuffix(e)) throw e;
      logger(
        `${s.model} does not accept "suffix". Switching to a raw fill-in-the-middle prompt for this model.`,
      );
      rawFim.add(key);
      return callOllama(true);
    }
  }

  const callOpenAI = async (raw: boolean) => {
    const j = await request(
      "POST",
      base + "/v1/completions",
      {
        model: s.model,
        ...(raw
          ? { prompt: fimPrompt(req.prompt, req.suffix) }
          : { prompt: req.prompt, suffix: req.suffix }),
        max_tokens: maxTokens,
        temperature: s.temperature,
        top_p: 0.9,
        stop: raw ? [...new Set([...OPENAI_STOP, ...FIM_STOPS])].slice(0, 4) : OPENAI_STOP,
      },
      timeout,
      signal,
    );
    return {
      text: String(j?.choices?.[0]?.text ?? ""),
      truncated: j?.choices?.[0]?.finish_reason === "length",
    };
  };

  if (rawFim.has(key)) return callOpenAI(true);
  try {
    return await callOpenAI(false);
  } catch (e) {
    if (!openaiRefusedSuffix(e)) throw e;
    logger(
      `${s.model} does not accept "suffix". Switching to a plain fill-in-the-middle prompt for this model.`,
    );
    rawFim.add(key);
    return callOpenAI(true);
  }
}

export async function complete(
  s: Settings,
  req: CompleteRequest,
  signal?: AbortSignal,
): Promise<string> {
  return (await completeDetailed(s, req, signal)).text;
}

// step 9: warm-up loads the model into memory and verifies it can complete code.
export async function warmup(s: Settings, signal?: AbortSignal): Promise<void> {
  await complete(
    s,
    { prompt: "def add(a, b):\n    return", suffix: "\n", maxTokens: 4, timeoutMs: 120000 },
    signal,
  );
}

// step 10: streamed chat with an optional browsing loop.
export interface StreamChatOptions {
  // offer the web_search and fetch_page tools. The model decides when to use them.
  browse?: boolean;
  // short progress lines such as "Searching: react latest version".
  onStatus?: (text: string) => void;
}

interface PendingCall {
  id: string;
  name: string;
  args: unknown; // an object (Ollama) or a growing JSON string (OpenAI style)
}

// reads one streamed line and records any tool calls in it. Ollama sends each call whole. OpenAI-style servers send the arguments in pieces, keyed by index.
function collectToolCalls(provider: Provider, line: string, acc: Map<number, PendingCall>): void {
  const raw = line.startsWith("data:") ? line.slice(5).trim() : line;
  if (!raw || raw === "[DONE]") return;
  let j: any;
  try {
    j = JSON.parse(raw);
  } catch {
    return;
  }
  if (provider === "ollama") {
    const calls = j?.message?.tool_calls;
    if (!Array.isArray(calls)) return;
    for (const c of calls) {
      if (c?.function?.name)
        acc.set(acc.size, {
          id: "",
          name: String(c.function.name),
          args: c.function.arguments ?? {},
        });
    }
    return;
  }
  const calls = j?.choices?.[0]?.delta?.tool_calls;
  if (!Array.isArray(calls)) return;
  for (const c of calls) {
    const idx = typeof c?.index === "number" ? c.index : 0;
    const cur = acc.get(idx) ?? { id: "", name: "", args: "" };
    if (c?.id) cur.id = String(c.id);
    if (c?.function?.name) cur.name = String(c.function.name);
    const a = c?.function?.arguments;
    if (typeof a === "string") {
      const prev = typeof cur.args === "string" ? cur.args : "";
      if (prev.length < 100_000) cur.args = prev + a;
    } else if (a && typeof a === "object") cur.args = a;
    acc.set(idx, cur);
  }
}

// some servers reject the "tools" field for models that cannot use it.
const toolsRefused = (e: unknown): boolean =>
  e instanceof ConnectionError &&
  e.kind === "http" &&
  /HTTP (400|422)/.test(e.message) &&
  /tool|function/i.test(e.message);

export async function streamChat(
  s: Settings,
  messages: ChatMessage[],
  onToken: (text: string, thinking?: boolean) => void,
  signal?: AbortSignal,
  opts: StreamChatOptions = {},
): Promise<void> {
  const t = chatTarget(s);
  const base = buildBaseUrl(t.url, t.port);
  if (!t.model.trim()) throw new ConnectionError("No chat model selected.", "config");
  const provider =
    providerCache.get(base) ?? (await listModels({ url: t.url, port: t.port }, signal)).provider;
  const c = s.chat;
  const timeouts = { firstMs: 180000, idleMs: 30000 }; // the first token may wait for the model to load

  // the conversation as the server sees it. Tool calls and their results are added during the loop, and they are not saved to the chat history.
  const wire: any[] = messages.map(m => ({ role: m.role, content: m.content }));
  let useTools = !!opts.browse;
  const addHint = () => {
    const sys = wire.find(m => m.role === "system");
    if (sys) sys.content = `${sys.content}\n\n${BROWSE_HINT}`;
    else wire.unshift({ role: "system", content: BROWSE_HINT });
  };
  if (useTools) addHint();

  for (let step = 0; ; step++) {
    const lastRound = step >= MAX_TOOL_STEPS;
    const allowTools = useTools && !lastRound;
    if (useTools && lastRound) {
      wire.push({
        role: "user",
        content:
          "You have used all your tool calls. Answer now with the information you have, and say what you could not confirm.",
      });
    }

    const pending = new Map<number, PendingCall>();
    let stepText = "";

    const onLine = (line: string) => {
      if (allowTools) collectToolCalls(provider, line, pending);
      const p = parseChatLine(provider, line);
      if (p.error) throw new ConnectionError(p.error, "http");
      if (p.thinking) onToken(p.thinking, true);
      if (p.text) {
        stepText += p.text;
        onToken(p.text);
      }
    };

    try {
      if (provider === "ollama") {
        await requestStream(
          base + "/api/chat",
          {
            model: t.model,
            messages: wire,
            ...(allowTools ? { tools: BROWSE_TOOLS } : {}),
            stream: true,
            keep_alive: keepAliveValue(s.keepAlive),
            options: ollamaOptions(s, c.maxTokens, {
              contextSize: c.contextSize,
              temperature: c.temperature,
              stop: false,
              gpu: c.gpu,
            }),
          },
          timeouts,
          signal,
          onLine,
        );
      } else {
        await requestStream(
          base + "/v1/chat/completions",
          {
            model: t.model,
            messages: wire,
            ...(allowTools ? { tools: BROWSE_TOOLS } : {}),
            stream: true,
            max_tokens: c.maxTokens,
            temperature: c.temperature,
          },
          timeouts,
          signal,
          onLine,
        );
      }
    } catch (e) {
      // the first request failed because this model cannot use tools: answer without them.
      if (allowTools && step === 0 && toolsRefused(e)) {
        useTools = false;
        const sys = wire.find(m => m.role === "system");
        if (sys)
          sys.content = String(sys.content)
            .replace(`\n\n${BROWSE_HINT}`, "")
            .replace(BROWSE_HINT, "")
            .trim();
        logger(`${t.model} does not accept tools. Answering without web browsing.`);
        opts.onStatus?.("This model does not support tools, so it answers without browsing.");
        continue;
      }
      throw e;
    }

    if (!pending.size) return; // a normal answer: done

    // run what the model asked for, then let it continue.
    const calls = [...pending.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v], i) => ({ ...v, id: v.id || `call_${step}_${i}` }));
    logger(`tool calls (step ${step + 1}): ${calls.map(x => x.name).join(", ")}`);

    if (provider === "ollama") {
      wire.push({
        role: "assistant",
        content: stepText,
        tool_calls: calls.map(x => ({ function: { name: x.name, arguments: parseArgs(x.args) } })),
      });
    } else {
      wire.push({
        role: "assistant",
        content: stepText,
        tool_calls: calls.map(x => ({
          id: x.id,
          type: "function",
          function: { name: x.name, arguments: JSON.stringify(parseArgs(x.args)) },
        })),
      });
    }

    for (const call of calls) {
      if (signal?.aborted) throw new ConnectionError("Request cancelled", "aborted");
      opts.onStatus?.(describeCall(call.name, call.args));
      const out = await runBrowseTool(c, call.name, call.args, signal);
      if (provider === "ollama") wire.push({ role: "tool", tool_name: call.name, content: out });
      else wire.push({ role: "tool", tool_call_id: call.id, content: out });
    }
    if (signal?.aborted) throw new ConnectionError("Request cancelled", "aborted");
    if (stepText.trim()) onToken("\n\n"); // keep text written before a tool call apart from the answer
  }
}

// step 11: test connection. it never throws and always returns a readable message.
export async function testConnection(s: Settings): Promise<TestResult> {
  const started = Date.now();
  try {
    const { provider, models } = await listModels(s);
    if (!s.model.trim()) {
      return {
        ok: false,
        provider,
        models,
        message:
          "The server is reachable, but the model field is empty. Pick or type a model name.",
      };
    }
    if (models.length && !modelMatches(models, s.model)) {
      const shown = models.slice(0, 8).join(", ");
      return {
        ok: false,
        provider,
        models,
        message: `Model "${s.model}" was not found on this server. Installed: ${shown}${models.length > 8 ? ", …" : ""}`,
      };
    }
    await warmup(s);
    const latencyMs = Date.now() - started;
    return {
      ok: true,
      provider,
      models,
      latencyMs,
      message: `All good. ${s.model} answered in ${(latencyMs / 1000).toFixed(1)} s (${provider}).`,
    };
  } catch (e: any) {
    return { ok: false, message: e?.message ?? String(e) };
  }
}
