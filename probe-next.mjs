import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
const root = process.cwd();
const url = pathToFileURL(path.join(root, "node_modules", "next", "server.js")).href;
registerHooks({ resolve(s, c, n) { if (s === "next/server") { console.log("resolve ->", url); return { url, shortCircuit: true }; } return n(s, c); } });
const m = await import("next/server");
console.log("keys", Object.keys(m));
console.log("NextRequest", typeof m.NextRequest, "default", typeof m.default, m.default && typeof m.default.NextRequest);
