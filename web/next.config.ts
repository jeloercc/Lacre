import type { NextConfig } from "next";

const config: NextConfig = {
  // Static files only (decision 7): no server, no API routes. The output goes to web/out.
  output: "export",
  // The shared workspace packages ship TypeScript source.
  transpilePackages: ["@aevum-kit/aevum", "@lacre/crypto"],
};

export default config;
