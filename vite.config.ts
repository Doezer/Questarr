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
 * fallbacks), and maps legacy CJK font encodings through CMap files. It loads both from base URLs.
 * Serve them at /pdfjs-wasm/ and /pdfjs-cmaps/ in dev and ship them in the build, so scanned
 * manuals render their images and manuals with predefined CMaps keep their text.
 */
const pdfjsAssetDirs = [
  { route: "pdfjs-wasm", dir: "wasm", pattern: /\.(wasm|js)$/ },
  { route: "pdfjs-cmaps", dir: "cmaps", pattern: /\.bcmap$/ },
].map((entry) => ({
  ...entry,
  dir: path.resolve(import.meta.dirname, "node_modules", "pdfjs-dist", entry.dir),
}));
function pdfjsAssetContentType(name: string): string {
  if (name.endsWith(".wasm")) return "application/wasm";
  if (name.endsWith(".js")) return "text/javascript";
  return "application/octet-stream";
}
function pdfjsAssets(): Plugin {
  const listFiles = (entry: (typeof pdfjsAssetDirs)[number]) =>
    readdirSync(entry.dir).filter((f) => entry.pattern.test(f));
  return {
    name: "questarr-pdfjs-assets",
    generateBundle() {
      for (const entry of pdfjsAssetDirs) {
        for (const file of listFiles(entry)) {
          this.emitFile({
            type: "asset",
            fileName: `${entry.route}/${file}`,
            source: readFileSync(path.join(entry.dir, file)),
          });
        }
      }
    },
    configureServer(server) {
      for (const entry of pdfjsAssetDirs) {
        const files = new Set(listFiles(entry));
        server.middlewares.use(`/${entry.route}/`, (req, res, next) => {
          const name = decodeURIComponent((req.url ?? "").split("?")[0]?.replace(/^\//, "") ?? "");
          if (!files.has(name)) return next();
          res.setHeader("Content-Type", pdfjsAssetContentType(name));
          res.end(readFileSync(path.join(entry.dir, name)));
        });
      }
    },
  };
}

export default defineConfig({
  base,
  plugins: [react(), tailwindcss(), pdfjsAssets()],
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
