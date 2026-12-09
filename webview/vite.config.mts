import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

// Builds the webview into media/ with fixed names (main.js, main.css) that PlanPanel references.
export default defineConfig({
  root,
  base: "./",
  publicDir: false,
  esbuild: { jsx: "automatic" },
  build: {
    outDir: fileURLToPath(new URL("../media", import.meta.url)),
    emptyOutDir: true,
    modulePreload: false,
    cssCodeSplit: false,
    sourcemap: false,
    rollupOptions: {
      input: fileURLToPath(new URL("./index.html", import.meta.url)),
      output: {
        entryFileNames: "main.js",
        chunkFileNames: "[name].js",
        assetFileNames: (info) => (info.names?.some((n) => n.endsWith(".css")) ? "main.css" : "[name][extname]"),
      },
    },
  },
});
