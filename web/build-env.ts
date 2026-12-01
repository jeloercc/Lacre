// Which values from the environment reach the app, decided when next.config.ts loads.
// Production builds pass none: the network comes only from web/src/config/network.ts.
// `next dev` and test builds (`LACRE_BUILD=test`, the Playwright run on `make fork`) may point the app at
// the local fork with LACRE_FORK_LACRE and LACRE_FORK_DEPLOY_BLOCK.

export type BuildMode = "production" | "development" | "test";

/** The values next.config.ts inlines into the app as `process.env.LACRE_DEV_FORK_*`. */
export interface DevForkEnv {
  readonly LACRE_DEV_FORK_LACRE: string;
  readonly LACRE_DEV_FORK_DEPLOY_BLOCK: string;
  readonly LACRE_DEV_FORK_RPC: string;
}

/** `make fork` (aevumFork in packages/aevum). Passed in from here so production code never contains it. */
export const FORK_RPC = "http://127.0.0.1:8555";
const NONE: DevForkEnv = { LACRE_DEV_FORK_LACRE: "", LACRE_DEV_FORK_DEPLOY_BLOCK: "", LACRE_DEV_FORK_RPC: "" };

type Env = Readonly<Record<string, string | undefined>>;

export function buildMode(env: Env): BuildMode {
  if (env.NODE_ENV === "development") return "development";
  if (env.LACRE_BUILD === "test") return "test";
  return "production";
}

export function devForkEnv(env: Env): DevForkEnv {
  const lacre = env.LACRE_FORK_LACRE?.trim() ?? "";
  if (buildMode(env) === "production" || lacre === "") return NONE;
  return {
    LACRE_DEV_FORK_LACRE: lacre,
    LACRE_DEV_FORK_DEPLOY_BLOCK: env.LACRE_FORK_DEPLOY_BLOCK?.trim() ?? "",
    LACRE_DEV_FORK_RPC: FORK_RPC,
  };
}
