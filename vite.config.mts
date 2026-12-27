import { readFileSync } from "fs";
import { defineConfig, type Plugin } from "vite";

const htmlTemplate = (): Plugin => ({
  name: "html-template",
  buildStart() {
    this.addWatchFile("src/webview/index.html");
  },
  generateBundle() {
    this.emitFile({
      type: "asset",
      fileName: "index.html",
      source: readFileSync("src/webview/index.html", "utf8"),
    });
  },
});

// Builds the webview page script and styles into media/.
export default defineConfig(({ mode }) => ({
  plugins: [htmlTemplate()],
  publicDir: false,
  build: {
    outDir: "media",
    emptyOutDir: false, // media/ may also hold icons
    target: "es2022",
    minify: mode !== "development", // minified in production, readable in watch mode
    cssMinify: mode !== "development",
    sourcemap: mode === "development",
    reportCompressedSize: false,
    lib: {
      entry: "src/webview/main.ts",
      formats: ["iife"],
      name: "AiAssistantView",
      fileName: () => "webview.js",
      cssFileName: "webview",
    },
  },
}));
