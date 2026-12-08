// Shared by tools/start-pilot-lan.mjs and tools/dev-wt.mjs: finds the Convex local backend binary.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function localBackendBin() {
  if (process.env.CONVEX_LOCAL_BACKEND) {
    return process.env.CONVEX_LOCAL_BACKEND;
  }

  const exe = process.platform === "win32" ? ".exe" : "";

  const cache =
    process.platform === "win32"
      ? (process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"))
      : join(homedir(), ".cache");

  const dir = join(cache, "convex", "binaries");

  const versions = existsSync(dir)
    ? readdirSync(dir)
        .filter((v) => existsSync(join(dir, v, `convex-local-backend${exe}`)))
        .sort()
    : [];

  if (!versions.length) {
    throw new Error(
      `Convex local backend not found under ${dir}. Download it from the Convex backend releases and set CONVEX_LOCAL_BACKEND to the executable.`,
    );
  }

  return join(dir, versions.at(-1), `convex-local-backend${exe}`);
}
