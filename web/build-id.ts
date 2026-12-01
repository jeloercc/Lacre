// The web app's build id: a hash of the build inputs, so the same source always gives the same static
// files (the CSP in vercel.json pins their inline scripts by hash) and every change gives a new id
// (Next.js uses the id to notice a new deployment and reload instead of mixing versions).
// No git: Vercel and CI builds don't need a repository to compute it.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Every input that changes the static output, relative to the repo root. Explicit on purpose. */
export const BUILD_INPUTS: readonly string[] = [
  ".node-version",
  "package.json",
  "packages/aevum/package.json",
  "packages/aevum/src",
  "packages/lacre-crypto/package.json",
  "packages/lacre-crypto/src",
  "pnpm-lock.yaml",
  "web/build-env.ts",
  "web/build-id.ts",
  "web/next.config.ts",
  "web/package.json",
  "web/src",
  "web/tsconfig.json",
];

const SKIPPED_DIRS = new Set(["node_modules", ".next", "out"]);
const SKIPPED_FILES = new Set(["vercel.json"]);
// Never open environment files, even if one is placed under an input folder.
const isEnvFile = (name: string): boolean => name.startsWith(".env");

function inputFiles(root: string, relative: string): string[] {
  const name = relative.slice(relative.lastIndexOf("/") + 1);
  if (isEnvFile(name) || SKIPPED_FILES.has(name)) return [];
  const absolute = join(root, relative);
  if (!statSync(absolute).isDirectory()) return [relative];
  if (SKIPPED_DIRS.has(name)) return [];
  return readdirSync(absolute)
    .sort()
    .flatMap((child) => inputFiles(root, `${relative}/${child}`));
}

/** `lacre-` plus 20 hex characters of SHA-256 over each input's path and bytes, in sorted path order. */
export function computeBuildId(repoRoot: string, inputs: readonly string[] = BUILD_INPUTS): string {
  const hash = createHash("sha256");
  const files = [...inputs].sort().flatMap((input) => inputFiles(repoRoot, input));
  for (const file of files) {
    const bytes = readFileSync(join(repoRoot, file));
    hash.update(`${file}\0${bytes.length}\0`);
    hash.update(bytes);
  }
  return `lacre-${hash.digest("hex").slice(0, 20)}`;
}
