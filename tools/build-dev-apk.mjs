// `pnpm dev:apk`: builds the debug dev-client APK every worktree shares, from a short-path checkout of
// HEAD with hoisted node_modules, because CMake fails on the deep .cxx paths under node_modules/.pnpm.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { apkKey } from "./dev-wt.mjs";

const repo = dirname(import.meta.dirname);
const win = process.platform === "win32";

const dir =
  process.env.COZI_APK_BUILD_DIR ?? (win ? String.raw`C:\czapk` : join(tmpdir(), "czapk"));

const out = join(process.env.LOCALAPPDATA ?? join(homedir(), ".cache"), "cozi");
const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

if (existsSync(dir)) {
  const worktrees = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], {
    cwd: repo,
    encoding: "utf8",
  }).split("\0\0");

  const buildPath = realpathSync(dir);

  const isDetachedWorktree = worktrees.some((record) => {
    const [path, ...attributes] = record.split("\0");

    return (
      path.startsWith("worktree ") &&
      attributes.includes("detached") &&
      existsSync(path.slice(9)) &&
      realpathSync(path.slice(9)) === buildPath
    );
  });

  if (!isDetachedWorktree) {
    throw new Error(`Choose a dedicated build checkout via COZI_APK_BUILD_DIR. Cannot use ${dir}.`);
  }

  run("git", ["checkout", "--detach", sha], dir);
} else {
  run("git", ["worktree", "add", "--detach", dir, sha], repo);
}

const installArgs = ["install", "--frozen-lockfile", "--config.node-linker=hoisted"];

if (win) {
  run("cmd.exe", ["/d", "/c", "pnpm", ...installArgs], dir);
} else {
  run("pnpm", installArgs, dir);
}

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

const android = join(native, "android");
const gradleArgs = ["app:assembleDebug", "-PreactNativeArchitectures=x86_64"];

if (win) {
  // CMake 3.22.1 bundles Ninja 1.10, which cannot create long Windows object paths.
  run(
    "cmd.exe",
    [
      "/d",
      "/c",
      String.raw`.\gradlew.bat`,
      ...gradleArgs,
      "-Pandroid.cmakeVersion=3.31.6",
      "--max-workers=2",
    ],
    android,
  );
} else {
  run(join(android, "gradlew"), gradleArgs, android);
}

mkdirSync(out, { recursive: true });

copyFileSync(
  join(native, "android", "app", "build", "outputs", "apk", "debug", "app-debug.apk"),
  join(out, "cozi-dev.apk"),
);

writeFileSync(join(out, "cozi-dev.apk.key"), `${apkKey(dir)}\n`);

console.log(`Built ${join(out, "cozi-dev.apk")} from ${sha.slice(0, 7)}.`);
