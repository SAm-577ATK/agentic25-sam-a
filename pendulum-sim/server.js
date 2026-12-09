import { serve } from "bun";
import { join } from "path";

const publicDir = join(import.meta.dir, "public");

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function getMime(pathname) {
  const ext = pathname.slice(pathname.lastIndexOf("."));
  return mimeTypes[ext] || "application/octet-stream";
}

const server = serve({
  port: Number(process.env.PORT) || 3001,
  async fetch(req) {
    const url = new URL(req.url);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";

    // Prevent path traversal
    const filePath = join(publicDir, pathname);
    if (!filePath.startsWith(publicDir)) {
      return new Response("Forbidden", { status: 403 });
    }

    const file = Bun.file(filePath);
    if (await file.exists()) {
      return new Response(file, {
        headers: { "Content-Type": getMime(pathname) },
      });
    }

    return new Response("Not found", { status: 404 });
  },
});

console.log(`Pendulum Simulation running at http://localhost:${server.port}`);
