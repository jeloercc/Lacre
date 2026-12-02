// Runs Argon2id exactly as Lacre's vault does (@noble/hashes 2.4.0, argon2idAsync, dkLen 32, p = 1) over a
// small grid, then sends the timings to the server that served this page (same origin, nothing else).
// The password and salt are fixed dummy bytes: nothing secret is used or sent.
import { argon2idAsync } from "@noble/hashes/argon2.js";

const GRID = [
  [19456, 2], [19456, 3], [32768, 2], [32768, 3], [47104, 2], [47104, 3], [65536, 2], [65536, 3],
];
const RUNS = 5;
const PASSWORD = new TextEncoder().encode("lacre-benchmark-not-a-secret");
const SALT = new Uint8Array(16).fill(7);
const $ = (id) => document.getElementById(id);
let stopped = false;
// A run that went to the background (another tab or app, screen off) is flagged: its times are not usable.
let backgrounded = false;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) backgrounded = true;
});

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};

async function once(m, t) {
  const start = performance.now();
  await argon2idAsync(PASSWORD, SALT, { m, t, p: 1, dkLen: 32, maxmem: 2 ** 30, asyncTick: 10 });
  return Math.round(performance.now() - start);
}

function addRow(m, t) {
  const row = document.createElement("tr");
  for (const text of [`${Math.round(m / 1024)} MiB`, String(t), "…", "…", "running"]) {
    const cell = document.createElement("td");
    cell.textContent = text;
    row.append(cell);
  }
  $("rows").append(row);
  return row.children;
}

async function run() {
  stopped = false;
  backgrounded = document.hidden;
  $("start").disabled = true;
  $("stop").disabled = false;
  $("rows").textContent = "";
  const results = [];
  $("status").textContent = "Warming up…";
  try {
    await once(19456, 2);
  } catch {
    /* the warm-up result is not recorded */
  }
  for (const [m, t] of GRID) {
    if (stopped) break;
    const cells = addRow(m, t);
    const ms = [];
    let error;
    for (let i = 0; i < RUNS && !stopped; i++) {
      $("status").textContent = `Running ${Math.round(m / 1024)} MiB, ${t} passes: run ${i + 1} of ${RUNS}…`;
      try {
        ms.push(await once(m, t));
      } catch (e) {
        error = String((e && e.name) || "Error").slice(0, 60);
        break;
      }
    }
    cells[2].textContent = ms.length ? String(median(ms)) : "-";
    cells[3].textContent = ms.length ? String(Math.max(...ms)) : "-";
    cells[4].textContent = error ? `failed (${error})` : `${ms.length} runs`;
    results.push(error ? { m, t, p: 1, ms, ok: false, error } : { m, t, p: 1, ms, ok: true });
  }
  $("stop").disabled = true;
  await send(results);
  $("start").disabled = false;
}

async function send(runs) {
  if (runs.length === 0) {
    $("status").textContent = "Nothing to send.";
    return;
  }
  $("status").textContent = "Sending the timings to this computer…";
  const body = {
    label: $("label").value,
    userAgent: navigator.userAgent.slice(0, 300),
    hardwareConcurrency: Number.isInteger(navigator.hardwareConcurrency) ? navigator.hardwareConcurrency : null,
    deviceMemory: typeof navigator.deviceMemory === "number" ? navigator.deviceMemory : null,
    stopped,
    backgrounded,
    runs,
  };
  try {
    const response = await fetch("/results", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const note = [stopped ? "stopped early" : "complete", backgrounded ? "went to the background, so not usable" : ""].filter(Boolean).join(", ");
    $("status").textContent = response.ok ? `Sent (${note}). You can close this page.` : `Not sent: the computer answered ${response.status}.`;
  } catch {
    $("status").textContent = "Not sent: the computer did not answer.";
  }
}

$("start").addEventListener("click", () => void run());
$("stop").addEventListener("click", () => {
  stopped = true;
  $("status").textContent = "Stopping after the current run…";
});
