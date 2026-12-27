export type ResourceMode = "auto" | "gpu" | "cpu";
export type Provider = "ollama" | "openai";
export type Status = "disabled" | "starting" | "ready" | "reconnecting" | "error";
export type ChatState = "off" | "checking" | "ready" | "working" | "error";

// extra language ids the user adds on top of the built-in lists
export interface LanguageRules {
  hash: string[]; // comments start with #
  dash: string[]; // comments start with --
  noComment: string[]; // no comment syntax (json, markdown...)
  semi: string[]; // statements end with ;
}

export interface ChatSettings {
  enabled: boolean;
  sameServer: boolean;
  url: string;
  port: string;
  model: string; // empty = reuse the autocomplete model
  gpu: number; // -1 = server decides
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
  contextSize: number;
  historyLimit: number;
  includeFile: boolean;
  includeSelection: boolean;
  saveHistory: boolean;
  quantization: string;
  searchEngine: SearchEngine;
  searchUrl: string; // SearXNG address
  searchKey: string; // API key for Brave or Tavily
  searchResults: number; // how many results to use (1-10)
  searchTimeout: number; // seconds
  searchProxy: string; // HTTP proxy for web search. empty means: VS Code's http.proxy, then HTTPS_PROXY
}

export interface Settings {
  url: string;
  port: string;
  model: string;
  resource: ResourceMode;
  gpu: number; // -1 = server decides
  quantization: string;
  contextSize: number;
  maxTokens: number;
  keepAlive: string;
  cpuThreads: number;
  temperature: number;
  debounceMs: number;
  useRecentFiles: boolean;
  learnStyle: boolean;
  promptOn: boolean; // send the instructions with every suggestion
  prompt: string; // empty = DEFAULT_PROMPT
  languages: LanguageRules;
  chat: ChatSettings;
}

export const DEFAULT_PROMPT =
  "Complete the code at the cursor.\n" +
  "Write only code, or comments that belong in the code. No explanations, no markdown, no chat text.\n" +
  "Match the surrounding style, indentation and naming.\n" +
  "Finish the current statement or block, then stop. Do not repeat code that follows the cursor.";

export const DEFAULT_LANGUAGES: LanguageRules = { hash: [], dash: [], noComment: [], semi: [] };

export const DEFAULT_CHAT: ChatSettings = {
  enabled: false,
  sameServer: true,
  url: "",
  port: "",
  model: "",
  gpu: -1,
  systemPrompt:
    "You are a precise, concise coding assistant. Answer in the language the user writes in. " +
    "Prefer short explanations and correct, runnable code. When you change code, show only what changed unless asked for the whole file.",
  temperature: 0.3,
  maxTokens: 1024,
  contextSize: 8192,
  historyLimit: 20,
  includeFile: true,
  includeSelection: true,
  saveHistory: true,
  quantization: "any",
  searchEngine: "bing",
  searchUrl: "",
  searchKey: "",
  searchResults: 5,
  searchTimeout: 15,
  searchProxy: "",
};

export const DEFAULT_SETTINGS: Settings = {
  url: "http://127.0.0.1",
  port: "11434",
  model: "qwen2.5-coder:7b",
  resource: "auto",
  gpu: -1,
  quantization: "any",
  contextSize: 4096,
  maxTokens: 96,
  keepAlive: "30m",
  cpuThreads: 0,
  temperature: 0.1,
  debounceMs: 120,
  useRecentFiles: true,
  learnStyle: true,
  promptOn: true,
  prompt: DEFAULT_PROMPT,
  languages: DEFAULT_LANGUAGES,
  chat: DEFAULT_CHAT,
};

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  ts?: number;
  thinking?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface ModelInfo {
  name: string;
  parameterSize?: string;
  quantization?: string;
  family?: string;
  sizeBytes?: number;
}

export type ErrorKind = "config" | "network" | "http" | "model" | "aborted";

export class ConnectionError extends Error {
  constructor(
    message: string,
    public kind: ErrorKind,
    public httpStatus?: number,
  ) {
    super(message);
    this.name = "ConnectionError";
  }
}

export type SearchEngine =
  | "duckduckgo"
  | "bing"
  | "google"
  | "searxng"
  | "brave"
  | "tavily"
  | "deepseek"
  | "bocha";
