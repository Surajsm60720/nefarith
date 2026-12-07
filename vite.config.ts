import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// The Live2D runtime and built models (gitignored), served at /live2d/ as the hub does.
const live2dRoot = resolve(import.meta.dirname, process.env.NEF_LIVE2D_DIR?.trim() || "assets/live2d");

const live2dTypes: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".moc3": "application/octet-stream",
};

function serveLive2DAssets(): Plugin {
  return {
    name: "serve-live2d-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith("/live2d/")) return next();
        const rel = decodeURIComponent(req.url.slice("/live2d/".length).split("?")[0] || "");
        if (!rel || rel.includes("\0")) {
          res.statusCode = 400;
          res.end("Bad path");
          return;
        }
        const file = normalize(join(live2dRoot, rel));
        if (!file.startsWith(live2dRoot + sep)) {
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
        res.setHeader("content-type", live2dTypes[extname(file).toLowerCase()] || "application/octet-stream");
        res.setHeader("cache-control", "no-store");
        createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  root: resolve(import.meta.dirname, "apps/web"),
  plugins: [react(), serveLive2DAssets()],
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
    rolldownOptions: {
      // The app, and the stage on its own for the iPhone app's web view.
      input: {
        main: resolve(import.meta.dirname, "apps/web/index.html"),
        stage: resolve(import.meta.dirname, "apps/web/stage.html"),
      },
    },
  },
});
