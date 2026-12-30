import { serve } from "bun";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const port = Number(process.env.PORT || 3000);

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".ipa": "application/octet-stream",
};

serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);
    let path = decodeURIComponent(url.pathname);
    if (path === "/") path = "/index.html";
    const file = join(root, path.replace(/^\/+/, ""));
    try {
      const data = await readFile(file);
      const type = types[extname(file).toLowerCase()] || "application/octet-stream";
      return new Response(data, { headers: { "Content-Type": type } });
    } catch {
      try {
        const data = await readFile(join(root, "404.html"));
        return new Response(data, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    }
  },
});

console.log(`dev server ready: http://localhost:${port}/`);