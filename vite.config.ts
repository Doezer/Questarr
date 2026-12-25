import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { readFileSync, readdirSync } from "node:fs";

const { version } = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "package.json"), "utf-8")
) as { version: string };

const configuredBase = process.env.QUESTARR_BASE_PATH;
function resolveBase(value: string | undefined): string {
  if (!value || value.length === 0) return "./";
  return value.endsWith("/") ? value : `${value}/`;
}
const base = resolveBase(configuredBase);

/**
 * pdf.js decodes JPEG 2000, JBIG2 and colour-managed images with small wasm modules (and JS
 * fallbacks) that it loads from a base URL. Serve them at /pdfjs-wasm/ in dev and ship them in the
 * build, so scanned manuals render their images.
 */
const PDFJS_WASM_ROUTE = "pdfjs-wasm";
const pdfjsWasmDir = path.resolve(import.meta.dirname, "node_modules", "pdfjs-dist", "wasm");
function pdfjsWasmFiles(): string[] {
  return readdirSync(pdfjsWasmDir).filter((f) => /\.(wasm|js)$/.test(f));
}
function pdfjsWasmAssets(): Plugin {
  return {
    name: "questarr-pdfjs-wasm",
    generateBundle() {
      for (const file of pdfjsWasmFiles()) {
        this.emitFile({
          type: "asset",
          fileName: `${PDFJS_WASM_ROUTE}/${file}`,
          source: readFileSync(path.join(pdfjsWasmDir, file)),
        });
      }
    },
    configureServer(server) {
      const files = new Set(pdfjsWasmFiles());
      server.middlewares.use(`/${PDFJS_WASM_ROUTE}/`, (req, res, next) => {
        const name = decodeURIComponent((req.url ?? "").split("?")[0]?.replace(/^\//, "") ?? "");
        if (!files.has(name)) return next();
        res.setHeader(
          "Content-Type",
          name.endsWith(".wasm") ? "application/wasm" : "text/javascript"
        );
        res.end(readFileSync(path.join(pdfjsWasmDir, name)));
      });
    },
  };
}

export default defineConfig({
  base,
  plugins: [react(), tailwindcss(), pdfjsWasmAssets()],
  define: {
    "globalThis.__APP_VERSION__": JSON.stringify(version),
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
  },
  root: path.resolve(import.meta.dirname, "client"),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          const p = id.replaceAll("\\", "/");
          if (!p.includes("/node_modules/")) return;
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(p)) return "react";
          if (p.includes("/node_modules/@tanstack/")) return "react-query";
          if (p.includes("/node_modules/wouter/")) return "router";
          if (p.includes("/node_modules/@radix-ui/")) return "radix";
          // three is only used by the /play easter egg; keep it out of the app chunks.
          if (p.includes("/node_modules/three/")) return "three";
          return;
        },
      },
    },
  },
  server: {
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
});
