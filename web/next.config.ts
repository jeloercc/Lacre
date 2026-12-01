import type { NextConfig } from "next";

const config: NextConfig = {
  // Static files only (decision 7): no server, no API routes. The output goes to web/out.
  output: "export",
  // Deterministic builds: the random build id is the only thing that changed the inline scripts between
  // two builds of the same source, and the CSP in vercel.json pins those scripts by hash.
  // JS and CSS file names are already content-hashed, so a fixed id doesn't serve stale code.
  generateBuildId: async () => "lacre",
  // The shared workspace packages ship TypeScript source.
  transpilePackages: ["@aevum-kit/aevum", "@lacre/crypto"],
};

export default config;
