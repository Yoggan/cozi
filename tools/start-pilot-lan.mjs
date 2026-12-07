// #59 no-money pass: serves the PEY_MODE=mock checkout on this PC's LAN and prints a fresh /cobro link.
// Run from the repo root: node tools/start-pilot-lan.mjs [lan-ip]   Ctrl+C stops both servers. Data stays in ./pilot.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";

const repo = dirname(import.meta.dirname);
const pilot = join(repo, "pilot");
const backendDir = join(repo, "packages", "backend");
const cli = join(backendDir, "node_modules", "convex", "bin", "main.js");
const instance = "cozi-pilot-mock";

const ip =
  process.argv[2] ??
  Object.values(networkInterfaces())
    .flat()
    .find(
      (a) =>
        a.family === "IPv4" &&
        !a.internal &&
        /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address),
    )?.address;

if (!ip) {
  throw new Error("No LAN IPv4 found. Pass it: node tools/start-pilot-lan.mjs 192.168.x.x");
}

const exe = process.platform === "win32" ? ".exe" : "";

const bin =
  process.env.CONVEX_LOCAL_BACKEND ??
  (() => {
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
        `Convex local backend not found under ${dir}. Run \`pnpm dev:server\` once, or set CONVEX_LOCAL_BACKEND.`,
      );
    }

    return join(dir, versions.at(-1), `convex-local-backend${exe}`);
  })();

const cloud = `http://${ip}:3210`;
const site = `http://${ip}:3211`;
const web = `http://${ip}:3001`;

const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

// First run bootstraps ./pilot; delete it to start from an empty database.
mkdirSync(pilot, { recursive: true });

const secretFile = join(pilot, "secret");

if (!existsSync(secretFile)) {
  writeFileSync(secretFile, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
  console.error(`Created ${secretFile}`);
}

const secret = readFileSync(secretFile, "utf8").trim();

const adminKey = execFileSync(
  bin,
  ["keygen", "admin-key", "--instance-name", instance, "--instance-secret", secret],
  { encoding: "utf8" },
).trim();

writeFileSync(
  join(pilot, "convex.env"),
  `CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210\nCONVEX_SELF_HOSTED_ADMIN_KEY=${adminKey}\n`,
);

writeFileSync(
  join(pilot, "lan.env"),
  `CONVEX_SELF_HOSTED_URL=${cloud}\nCONVEX_SELF_HOSTED_ADMIN_KEY=${adminKey}\n`,
);

// Bound to the LAN address only (not 0.0.0.0), so Tailscale and other interfaces stay closed.
const backend = spawn(
  bin,
  [
    "--interface",
    ip,
    "--port",
    "3210",
    "--site-proxy-port",
    "3211",
    "--convex-origin",
    cloud,
    "--convex-site",
    site,
    "--instance-name",
    instance,
    "--instance-secret",
    secret,
    "--local-storage",
    join(pilot, "storage"),
    "--disable-beacon",
    join(pilot, "backend.sqlite3"),
  ],
  { stdio: "ignore" },
);

const children = [backend];
const stop = () => process.exit(0);

process.on("exit", () => {
  children.forEach((child) => child.kill());
}); // also on a thrown error

process.on("SIGINT", stop);

backend.on("exit", (code) => {
  console.error(`Backend exited (${code}).`);
  stop();
});

for (let i = 0; ; i++) {
  try {
    if ((await (await fetch(`${cloud}/instance_name`)).text()) === instance) {
      break;
    }
  } catch {
    // Backend not up yet.
  }

  if (i > 60) {
    throw new Error(`Backend did not start on ${cloud}`);
  }

  await sleep(1000);
}

const convex = (command, ...rest) =>
  execFileSync(process.execPath, [cli, ...command, "--env-file", join(pilot, "lan.env"), ...rest], {
    cwd: backendDir,
    encoding: "utf8",
  });

convex(["env", "set", "PEY_MODE", "mock"]);

if (convex(["env", "get", "PEY_MODE"]).trim() !== "mock") {
  throw new Error("Refusing to start: could not force PEY_MODE=mock");
}

convex(["env", "set", "SITE_URL", web]);

console.error("Pushing backend functions (this can take a minute)...");

execFileSync(
  process.execPath,
  [
    cli,
    "deploy",
    "--typecheck",
    "disable",
    "--codegen",
    "disable",
    "--env-file",
    join(pilot, "lan.env"),
  ],
  {
    cwd: backendDir,
    stdio: "inherit",
  },
);

const identity = JSON.stringify({
  subject: "pilot_mock_requester",
  issuer: site,
  name: "Ana Prueba",
  email: "ana.prueba@example.com",
});

// Link the fictitious requester on the first run; later runs reuse it.
convex(["run", "--identity", identity], "users:ensureProfile", "{}");

// A fresh Request per run: empty payment history and a full 24-hour expiry.
const { orderId, publicId } = JSON.parse(
  convex(
    ["run", "--identity", identity],
    "p2p:createRequest",
    JSON.stringify({ amountCents: 25_000, note: "Cena de prueba" }),
  ),
);

convex(["run", "--identity", identity], "p2p:enablePublicCheckout", JSON.stringify({ orderId }));

const vite = spawn(
  process.execPath,
  [
    join(repo, "apps", "web", "node_modules", "vite", "bin", "vite.js"),
    "dev",
    "--host",
    ip,
    "--port",
    "3001",
    "--strictPort",
  ],
  {
    cwd: join(repo, "apps", "web"),
    env: { ...process.env, VITE_CONVEX_URL: cloud, VITE_CONVEX_SITE_URL: site },
    stdio: ["ignore", openSync(join(pilot, "web.log"), "w"), openSync(join(pilot, "web.log"), "a")],
  },
);

children.push(vite);

vite.on("exit", (code) => {
  console.error(`Web server exited (${code}).`);
  stop();
});

const link = `${web}/cobro/${publicId}`;

for (let i = 0; ; i++) {
  try {
    if ((await fetch(link, { signal: AbortSignal.timeout(120_000) })).ok) {
      break;
    }
  } catch {
    // Web server still warming up.
  }

  if (i > 60) {
    throw new Error(`Web server did not answer on ${link}; see ${join(pilot, "web.log")}`);
  }

  await sleep(5000);
}

console.log(
  `\nMock checkout ready (PEY_MODE=mock, no bank can pay it):\n\n  ${link}\n\nRequest ${orderId}. Leave this window open; Ctrl+C stops it.`,
);
