// `pnpm dev:apk`: builds the debug dev-client APK every worktree shares, from a short-path checkout of
// HEAD with hoisted node_modules, because CMake fails on the deep .cxx paths under node_modules/.pnpm.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { apkKey } from "./dev-wt.mjs";

const repo = dirname(import.meta.dirname);
const win = process.platform === "win32";

const dir =
  process.env.COZI_APK_BUILD_DIR ?? (win ? String.raw`C:\czapk` : join(tmpdir(), "czapk"));

const out = join(process.env.LOCALAPPDATA ?? join(homedir(), ".cache"), "cozi");
const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

const run = (command, args, cwd) =>
  execFileSync(command, args, { cwd, stdio: "inherit", shell: win });

if (existsSync(dir)) {
  run("git", ["checkout", "--detach", "--force", sha], dir);
} else {
  run("git", ["worktree", "add", "--detach", dir, sha], repo);
}

run("pnpm", ["install", "--frozen-lockfile", "--config.node-linker=hoisted"], dir);

const native = join(dir, "apps", "native");

// `pnpm exec` hangs in a hoisted checkout; call the hoisted CLI directly. CI=1 skips prompts.
execFileSync(
  process.execPath,
  [
    join(dir, "node_modules", "expo", "bin", "cli"),
    "prebuild",
    "--platform",
    "android",
    "--clean",
    "--no-install",
  ],
  { cwd: native, stdio: "inherit", env: { ...process.env, CI: "1" } },
);

// x86_64 only: every dev emulator here is x86_64, and one ABI builds about 4x faster.
run(
  join(native, "android", win ? "gradlew.bat" : "gradlew"),
  ["app:assembleDebug", "-PreactNativeArchitectures=x86_64"],
  join(native, "android"),
);

mkdirSync(out, { recursive: true });

copyFileSync(
  join(native, "android", "app", "build", "outputs", "apk", "debug", "app-debug.apk"),
  join(out, "cozi-dev.apk"),
);

writeFileSync(join(out, "cozi-dev.apk.key"), `${apkKey(dir)}\n`);

console.log(`Built ${join(out, "cozi-dev.apk")} from ${sha.slice(0, 7)}.`);
