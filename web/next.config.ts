import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";
import { computeBuildId } from "./build-id";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const config: NextConfig = {
  // Static files only (decision 7): no server, no API routes. The output goes to web/out.
  output: "export",
  // Deterministic builds: the random build id was the only thing that changed the inline scripts between
  // two builds of the same source, and the CSP in vercel.json pins those scripts by hash. The id is a
  // hash of the build inputs (build-id.ts), so it also changes with every source change.
  generateBuildId: async () => computeBuildId(repoRoot),
  // The shared workspace packages ship TypeScript source.
  transpilePackages: ["@aevum-kit/aevum", "@lacre/crypto"],
};

export default config;
