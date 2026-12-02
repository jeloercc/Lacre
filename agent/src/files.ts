// The agent's private files (decisions A and B, docs/plans/step-7-agent.md). Node checks the EVM keystore
// and its password file but never opens them: cast reads them. Only the X-Wing secret key is read here,
// for one use at a time, and zeroed right after. Errors name a file's role, never its path or contents.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, statSync, type Stats } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import type { SecretKey } from "@lacre/crypto";

export type AgentSetupErrorCode =
  | "NOT_ABSOLUTE"
  | "MISSING"
  | "SYMLINK"
  | "NOT_A_FILE"
  | "NOT_OWNER"
  | "TOO_OPEN"
  | "FOLDER_TOO_OPEN"
  | "KEY_LENGTH"
  | "CONFIG_INVALID"
  | "NOT_DEPLOYED";

const MESSAGES: Record<AgentSetupErrorCode, string> = {
  NOT_ABSOLUTE: "must be an absolute path",
  MISSING: "does not exist",
  SYMLINK: "must not be a symbolic link",
  NOT_A_FILE: "must be a regular file",
  NOT_OWNER: "must be owned by the user running the agent",
  TOO_OPEN: "must be readable only by its owner (chmod 600)",
  FOLDER_TOO_OPEN: "must be in a folder only its owner can open (chmod 700)",
  KEY_LENGTH: "must hold exactly the 32 raw bytes of an X-Wing secret key",
  CONFIG_INVALID: "is not a valid agent config",
  NOT_DEPLOYED: "names a network where Lacre is not deployed yet",
};

/** A setup problem that stops the server from starting. The message names the file's role only. */
export class AgentSetupError extends Error {
  readonly code: AgentSetupErrorCode;
  constructor(code: AgentSetupErrorCode, role: string, detail?: string) {
    super(`${role} ${MESSAGES[code]}${detail ? ` (${detail})` : ""}`);
    this.name = "AgentSetupError";
    this.code = code;
  }
}

/** X-Wing secret keys are 32 bytes (the seed), as @pqc-sdk/core 0.12.0 generates them. */
export const XWING_SECRET_KEY_BYTES = 32;
const GROUP_AND_OTHERS = 0o077;

const currentUid = (): number | undefined => (typeof process.getuid === "function" ? process.getuid() : undefined);

function checkOwnerAndMode(stats: Stats, role: string, tooOpen: AgentSetupErrorCode): void {
  const uid = currentUid();
  if (uid !== undefined && stats.uid !== uid) throw new AgentSetupError("NOT_OWNER", role);
  if ((stats.mode & GROUP_AND_OTHERS) !== 0) throw new AgentSetupError(tooOpen, role);
}

/** Refuses unless `path` is an absolute regular file, owned by this user, 0600 or tighter, in a 0700 folder. */
export function checkPrivateFile(path: string, role: string): void {
  if (!isAbsolute(path)) throw new AgentSetupError("NOT_ABSOLUTE", role);
  let stats: Stats;
  try {
    stats = lstatSync(path);
  } catch {
    throw new AgentSetupError("MISSING", role);
  }
  if (stats.isSymbolicLink()) throw new AgentSetupError("SYMLINK", role);
  if (!stats.isFile()) throw new AgentSetupError("NOT_A_FILE", role);
  checkOwnerAndMode(stats, role, "TOO_OPEN");
  checkOwnerAndMode(statSync(dirname(path)), `${role}'s folder`, "FOLDER_TOO_OPEN");
}

/**
 * Reads the X-Wing secret key for one use and zeroes it after, whether `use` succeeds or throws.
 * The file is opened without following links and checked again after opening.
 */
export async function withXwingSecret<T>(path: string, use: (key: SecretKey<"x-wing">) => Promise<T>): Promise<T> {
  const role = "X-Wing secret key file";
  checkPrivateFile(path, role);
  const bytes = Buffer.alloc(XWING_SECRET_KEY_BYTES + 1);
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    let length: number;
    try {
      const stats = fstatSync(fd);
      if (!stats.isFile()) throw new AgentSetupError("NOT_A_FILE", role);
      checkOwnerAndMode(stats, role, "TOO_OPEN");
      if (stats.size !== XWING_SECRET_KEY_BYTES) throw new AgentSetupError("KEY_LENGTH", role);
      length = readSync(fd, bytes, 0, bytes.length, 0);
    } finally {
      closeSync(fd);
    }
    if (length !== XWING_SECRET_KEY_BYTES) throw new AgentSetupError("KEY_LENGTH", role);
    const key = { algorithm: "x-wing", use: "secret", bytes: bytes.subarray(0, XWING_SECRET_KEY_BYTES) } as SecretKey<"x-wing">;
    return await use(key);
  } finally {
    bytes.fill(0);
  }
}
