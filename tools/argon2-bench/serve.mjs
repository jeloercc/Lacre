#!/usr/bin/env node
// Serves the Argon2id benchmark on this Mac's home-network address, only while measuring. It serves
// only the three built files and accepts one kind of POST: the page's results, a fixed JSON shape of at
// most 16 KB from the same origin, appended to results.jsonl (git-ignored). Stop it with Ctrl+C.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const PORT = 4520;
const MAX_BODY = 16 * 1024;
const MAX_RECORDS = 100;
const here = fileURLToPath(new URL(".", import.meta.url));
const RESULTS = join(here, "results.jsonl");
const FILES = {
  "/": ["out/index.html", "text/html; charset=utf-8"],
  "/bench.js": ["out/bench.js", "text/javascript; charset=utf-8"],
  "/bench.css": ["out/bench.css", "text/css; charset=utf-8"],
};
const HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};
const LABELS = new Set(["safari-mac", "phone-default", "metamask"]);
const GRID = new Set(["19456/2", "19456/3", "32768/2", "32768/3", "47104/2", "47104/3", "65536/2", "65536/3"]);

/** The Mac's private IPv4 address on the home network (en0 first). */
function homeAddress() {
  const isPrivate = (ip) => /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  const interfaces = networkInterfaces();
  const names = ["en0", ...Object.keys(interfaces).filter((n) => n !== "en0")];
  for (const name of names) {
    for (const info of interfaces[name] ?? []) {
      if (info.family === "IPv4" && !info.internal && isPrivate(info.address)) return info.address;
    }
  }
  return undefined;
}

const exactKeys = (value, required, optional = []) =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  required.every((k) => k in value) &&
  Object.keys(value).every((k) => required.includes(k) || optional.includes(k));
const numberIn = (value, min, max) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;

const MAX_MS = 30 * 60 * 1000;

/** The fixed shape the page sends. Returns why it is refused, or undefined if it is valid. */
function problem(body) {
  if (!exactKeys(body, ["label", "userAgent", "hardwareConcurrency", "deviceMemory", "stopped", "backgrounded", "runs"])) return "fields";
  if (!LABELS.has(body.label)) return "label";
  if (typeof body.userAgent !== "string" || body.userAgent.length > 300) return "userAgent";
  if (body.hardwareConcurrency !== null && !(Number.isInteger(body.hardwareConcurrency) && numberIn(body.hardwareConcurrency, 0, 1024))) return "hardwareConcurrency";
  if (body.deviceMemory !== null && !numberIn(body.deviceMemory, 0, 1024)) return "deviceMemory";
  if (typeof body.stopped !== "boolean" || typeof body.backgrounded !== "boolean") return "flags";
  if (!Array.isArray(body.runs) || body.runs.length < 1 || body.runs.length > GRID.size) return "runs";
  const bad = body.runs.find(
    (run) =>
      !(
        exactKeys(run, ["m", "t", "p", "ms", "ok"], ["error"]) &&
        GRID.has(`${run.m}/${run.t}`) &&
        run.p === 1 &&
        typeof run.ok === "boolean" &&
        Array.isArray(run.ms) &&
        run.ms.length <= 5 &&
        run.ms.every((ms) => numberIn(ms, 0, MAX_MS)) &&
        (run.error === undefined || (typeof run.error === "string" && run.error.length <= 80))
      ),
  );
  return bad ? "a run's shape or values" : undefined;
}

/** Logs a refused POST: status and reason only, never the body. */
function refuse(res, status, reason) {
  console.log(`Refused POST /results: ${status} (${reason})`);
  res.statusCode = status;
  res.end();
}

const recordCount = () => (existsSync(RESULTS) ? readFileSync(RESULTS, "utf8").split("\n").filter(Boolean).length : 0);

const address = homeAddress();
if (!address) {
  console.error("No home-network IPv4 address found (en0 or another private interface).");
  process.exit(1);
}
const origin = `http://${address}:${PORT}`;

createServer((req, res) => {
  for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value);
  const { pathname } = new URL(req.url ?? "/", origin);
  if (req.method === "GET" && FILES[pathname]) {
    const [file, type] = FILES[pathname];
    res.setHeader("Content-Type", type);
    res.end(readFileSync(join(here, file)));
    return;
  }
  if (req.method === "POST" && pathname === "/results") {
    const sameOrigin = req.headers.origin === origin;
    const json = (req.headers["content-type"] ?? "").startsWith("application/json");
    const reason = !sameOrigin ? `origin ${req.headers.origin ?? "missing"}` : !json ? "content type" : recordCount() >= MAX_RECORDS ? "record limit" : undefined;
    if (reason) {
      refuse(res, 403, reason);
      req.resume();
      return;
    }
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        refuse(res, 413, "body over 16 KB");
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (res.writableEnded) return;
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        refuse(res, 400, "not JSON");
        return;
      }
      const why = problem(body);
      if (why) {
        refuse(res, 400, why);
        return;
      }
      appendFileSync(RESULTS, `${JSON.stringify({ receivedAt: new Date().toISOString(), ...body })}\n`);
      console.log(`Results received: ${body.label} (${body.runs.length} settings${body.stopped ? ", stopped" : ""}${body.backgrounded ? ", backgrounded" : ""})`);
      res.statusCode = 204;
      res.end();
    });
    return;
  }
  res.statusCode = 404;
  res.end();
}).listen(PORT, address, () => console.log(`Argon2id benchmark: ${origin}/  (Ctrl+C to stop)`));
