// The build id is a hash of the build inputs. Run after `next build` (the `test` script does that first).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { BUILD_INPUTS, computeBuildId } from "../build-id.ts";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const webDir = join(repoRoot, "web");
const outDir = join(webDir, "out");

/** SHA-256 of every file in web/out, by relative path. */
function snapshot(dir, prefix = "") {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return snapshot(path, `${prefix}${name}/`);
      return [`${prefix}${name} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`];
    });
}

test("two builds of the same tree produce identical web/out, whatever network values the environment holds", () => {
  const first = snapshot(outDir);
  // The second build gets the old .env variables and the dev-only fork ones: a production build must
  // ignore all of them, so its output is byte-for-byte the first build's.
  const fork = "0xb7Ba066121506659413584e81364BAE7644efFB7";
  execFileSync("pnpm", ["exec", "next", "build"], {
    cwd: webDir,
    stdio: "ignore",
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      LACRE_BUILD: "production",
      LACRE_FORK_LACRE: fork,
      LACRE_FORK_DEPLOY_BLOCK: "12",
      NEXT_PUBLIC_NETWORKS: "fork",
      NEXT_PUBLIC_LACRE_AEVUM: fork,
      NEXT_PUBLIC_LACRE_FORK: fork,
    },
  });
  assert.deepEqual(snapshot(outDir), first);
});

test("the build id is the content hash, and changing one source file changes it", () => {
  const id = computeBuildId(repoRoot);
  assert.match(id, /^lacre-[0-9a-f]{20}$/);
  assert.ok(readFileSync(join(outDir, "index.html"), "utf8").includes(id), "the build should use the computed id");

  // Work on a copy of the inputs, so the test never edits the repository.
  const copy = mkdtempSync(join(tmpdir(), "lacre-build-id-"));
  try {
    for (const input of BUILD_INPUTS) {
      cpSync(join(repoRoot, input), join(copy, input), {
        recursive: true,
        filter: (src) => !/(^|\/)(node_modules|\.next|out)(\/|$)/.test(src.slice(repoRoot.length)),
      });
    }
    assert.equal(computeBuildId(copy), id, "a copy of the same inputs gives the same id");

    const page = join(copy, "web/src/app/page.tsx");
    writeFileSync(page, `${readFileSync(page, "utf8")}\n// changed\n`);
    assert.notEqual(computeBuildId(copy), id);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

test("environment files and vercel.json never affect the id", () => {
  const copy = mkdtempSync(join(tmpdir(), "lacre-build-id-"));
  try {
    cpSync(join(repoRoot, "web/src"), join(copy, "web/src"), { recursive: true });
    const before = computeBuildId(copy, ["web/src"]);
    writeFileSync(join(copy, "web/src/.env.local"), "NOT_READ=1\n");
    writeFileSync(join(copy, "web/src/vercel.json"), "{}\n");
    assert.equal(computeBuildId(copy, ["web/src"]), before);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
