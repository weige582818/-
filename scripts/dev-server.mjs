import { createServer } from "node:http";
import { readFile, readdir, mkdir } from "node:fs/promises";
import { resolve, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../server/app.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const local = resolve(root, ".local");
await mkdir(local, { recursive: true, mode: 0o700 });
let env;
try {
  env = JSON.parse(await readFile(resolve(local, "env.json"), "utf8"));
} catch {
  console.error("请先运行 node scripts/bootstrap.mjs");
  process.exit(1);
}
const db = new PGlite(resolve(local, "database"));
await db.exec(
  "CREATE TABLE IF NOT EXISTS local_migrations (name text PRIMARY KEY)",
);
for (const file of (await readdir(resolve(root, "netlify/database/migrations")))
  .filter((f) => f.endsWith(".sql"))
  .sort()) {
  const applied = await db.query(
    "SELECT name FROM local_migrations WHERE name=$1",
    [file],
  );
  if (!applied.rows.length)
    await db.transaction(async (tx) => {
      await tx.exec(
        await readFile(
          resolve(root, "netlify/database/migrations", file),
          "utf8",
        ),
      );
      await tx.query("INSERT INTO local_migrations(name) VALUES($1)", [file]);
    });
}
const app = createApp({ db, env });
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};
const port = Number(process.env.PORT || 4318);
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (url.pathname.startsWith("/api/")) {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) {
          res.writeHead(413, { "content-type": "application/json" });
          res.end('{"error":{"message":"请求内容过大"}}');
          return;
        }
        chunks.push(chunk);
      }
      const request = new Request(url, {
        method: req.method,
        headers: req.headers,
        ...(["GET", "HEAD"].includes(req.method)
          ? {}
          : { body: Buffer.concat(chunks) }),
      });
      const result = await app(request, { ip: req.socket.remoteAddress });
      res.writeHead(result.status, Object.fromEntries(result.headers));
      res.end(Buffer.from(await result.arrayBuffer()));
      return;
    }
    if (!["GET", "HEAD"].includes(req.method)) {
      res.writeHead(405);
      res.end();
      return;
    }
    const path = resolve(
      root,
      "public",
      "." +
        decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname),
    );
    if (!path.startsWith(resolve(root, "public") + "/")) {
      res.writeHead(403);
      res.end();
      return;
    }
    const content = await readFile(path);
    res.writeHead(200, {
      "content-type": types[extname(path)] || "application/octet-stream",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(req.method === "HEAD" ? undefined : content);
  } catch (e) {
    res.writeHead(e.code === "ENOENT" ? 404 : 500, {
      "content-type": "text/plain; charset=utf-8",
    });
    res.end("请求未完成");
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(`化龙真经本机预览 http://127.0.0.1:${port}`),
);
async function close() {
  server.close();
  await db.close();
  process.exit(0);
}
process.on("SIGTERM", close);
process.on("SIGINT", close);
