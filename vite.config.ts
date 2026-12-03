import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const vrmRoot = resolve(import.meta.dirname, "assets/vrm");

const vrmTypes: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".vrm": "model/gltf-binary",
  ".glb": "model/gltf-binary",
  ".md": "text/markdown; charset=utf-8",
};

function serveVrmAssets(): Plugin {
  return {
    name: "serve-vrm-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith("/vrm/")) return next();
        const rel = decodeURIComponent(req.url.slice("/vrm/".length).split("?")[0] || "");
        if (!rel || rel.includes("\0")) {
          res.statusCode = 400;
          res.end("Bad path");
          return;
        }
        const file = normalize(join(vrmRoot, rel));
        if (!file.startsWith(vrmRoot + sep) && file !== vrmRoot) {
          res.statusCode = 400;
          res.end("Bad path");
          return;
        }
        if (!existsSync(file) || !statSync(file).isFile()) {
          res.statusCode = 404;
          res.end("Not found");
          return;
        }
        res.statusCode = 200;
        res.setHeader("content-type", vrmTypes[extname(file).toLowerCase()] || "application/octet-stream");
        res.setHeader("cache-control", "no-store");
        createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  root: resolve(import.meta.dirname, "apps/web"),
  plugins: [react(), serveVrmAssets()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "../../dist/web",
    emptyOutDir: true,
  },
});
