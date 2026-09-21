import { join } from "node:path";

// Serve only this page's public assets, never the surrounding project.
const assets = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/styles.css", "styles.css"],
  ["/script.js", "script.js"],
  ["/icon.png", "icon.png"],
]);
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT || 4173),
  async fetch(request) {
    const asset = assets.get(new URL(request.url).pathname);
    if (!asset) return new Response("Not found", { status: 404 });
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD" },
      });
    }
    const file = Bun.file(join(import.meta.dir, asset));
    return new Response(request.method === "HEAD" ? null : file, {
      headers: {
        "Content-Type": file.type,
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
});
console.log(`Landing page: ${server.url}`);
