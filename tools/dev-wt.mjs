// `pnpm dev:wt`: this worktree's own Convex backend, web, Metro and Android emulator, on a port slot
// no other worktree uses. See docs/worktree-dev.md. Flags: --no-emulator, --headless, --no-launch, --seed, --seed-ux.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

import { localBackendBin } from "./convex-local-backend.mjs";
import { devClientUrl, readSlot, slotPorts } from "./worktree-ports.ts";

const repo = dirname(import.meta.dirname);
const state = join(repo, ".dev-wt");
const backendDir = join(repo, "packages", "backend");
const convexProject = join(state, "convex-project");
const nativeDir = join(repo, "apps", "native");
const cli = join(backendDir, "node_modules", "convex", "bin", "main.js");
const args = new Set(process.argv.slice(2));
const instance = "cozi-wt";
const avd = process.env.COZI_AVD ?? "Android_17";
const appId = "com.anonymous.cozi";

const sdk =
  process.env.ANDROID_HOME ??
  process.env.ANDROID_SDK_ROOT ??
  join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk");

const exe = process.platform === "win32" ? ".exe" : "";
const adbBin = join(sdk, "platform-tools", "adb" + exe);
const apkDir = join(process.env.LOCALAPPDATA ?? join(homedir(), ".cache"), "cozi");
const apk = join(apkDir, "cozi-dev.apk");

// Native inputs of the shared dev APK; tools/build-dev-apk.mjs stamps the APK with the same key.
export function apkKey(root) {
  const { dependencies } = JSON.parse(readFileSync(join(root, "apps/native/package.json"), "utf8"));
  const config = readFileSync(join(root, "apps/native/app.config.ts"), "utf8").replaceAll("\r", "");

  return createHash("sha256").update(JSON.stringify(dependencies)).update(config).digest("hex");
}

const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const portBusy = (port) =>
  Promise.any(
    ["127.0.0.1", "::1"].map(
      (host) =>
        new Promise((resolve, reject) => {
          const socket = connect({ port, host, timeout: 500 }, () => {
            socket.destroy();
            resolve(true);
          });

          socket.on("error", reject);
          socket.on("timeout", () => {
            socket.destroy();
            reject(new Error("timeout"));
          });
        }),
    ),
  ).catch(() => false);

const git = (...gitArgs) => execFileSync("git", gitArgs, { cwd: repo, encoding: "utf8" });

async function withLock(lock, fn) {
  let lockFd;

  for (let attempt = 0; attempt < 30 && lockFd === undefined; attempt++) {
    try {
      lockFd = openSync(lock, "wx");
    } catch (error) {
      if (error.code !== "EEXIST") {
        throw error;
      }

      await sleep(200);
    }
  }

  if (lockFd === undefined) {
    throw new Error(`Could not acquire lock ${lock}. If nothing is starting, remove it.`);
  }

  try {
    return await fn();
  } finally {
    closeSync(lockFd);
    unlinkSync(lock);
  }
}

async function pickSlot() {
  const file = join(repo, ".dev-slot");
  const lock = resolve(repo, git("rev-parse", "--git-common-dir").trim(), "cozi-dev-slot.lock");

  return withLock(lock, () => reserveSlot(file));
}

async function reserveSlot(file) {
  if (existsSync(file)) {
    return readSlot(file);
  }

  // Slots other worktrees saved stay theirs even while those worktrees are stopped.
  const taken = new Set(
    git("worktree", "list", "--porcelain", "-z")
      .split("\0")
      .filter((line) => line.startsWith("worktree "))
      .map((line) => join(line.slice(9), ".dev-slot"))
      .filter(existsSync)
      .map(readSlot),
  );

  for (let slot = 0; slot < 20; slot++) {
    if (taken.has(slot)) {
      continue;
    }

    const ports = slotPorts(slot);
    const busy = await Promise.all([...Object.values(ports), ports.emulator + 1].map(portBusy));

    if (!busy.some(Boolean)) {
      writeFileSync(file, `${slot}\n`);

      return slot;
    }
  }

  throw new Error("No free dev slot in 0-19.");
}

async function waitFor(what, check, seconds) {
  for (let i = 0; i < seconds; i++) {
    try {
      if (await check()) {
        return;
      }
    } catch {
      // Not up yet.
    }

    await sleep(1000);
  }

  throw new Error(`${what} did not come up in ${seconds}s; see logs in ${state}`);
}

function prepareConvexProject() {
  // `convex dev` writes its selected URLs to .env.local, even with --env-file.
  mkdirSync(convexProject, { recursive: true });
  copyFileSync(join(backendDir, "package.json"), join(convexProject, "package.json"));

  const functions = relative(convexProject, join(backendDir, "convex")).split(sep).join("/");

  writeFileSync(join(convexProject, "convex.json"), JSON.stringify({ functions: `${functions}/` }));

  const nodeModules = join(convexProject, "node_modules");

  if (!existsSync(nodeModules)) {
    symlinkSync(
      join(backendDir, "node_modules"),
      nodeModules,
      process.platform === "win32" ? "junction" : "dir",
    );
  }
}

function prepareEmulatorHome(slot) {
  // An existing writable emulator can lock the source AVD even for read-only launches.
  const source =
    process.env.ANDROID_AVD_HOME ??
    join(process.env.ANDROID_USER_HOME ?? join(homedir(), ".android"), "avd");

  const definition = readFileSync(join(source, `${avd}.ini`), "utf8");
  const sourcePath = /^path=(.+)$/m.exec(definition)?.[1].trim() ?? join(source, `${avd}.avd`);

  const definitionLines = definition
    .split(/\r?\n/)
    .filter((line) => !/^path(?:\.rel)?=/.test(line) && line);

  const avdName = `${avd}_wt${slot}`;
  const home = join(state, "avd");
  const data = join(home, `${avdName}.avd`);

  const config = readFileSync(join(sourcePath, "config.ini"), "utf8")
    .split(/\r?\n/)
    .filter((line) => !/^(?:disk\.(?:data|cache)Partition|sdcard)\.path=/.test(line));

  mkdirSync(data, { recursive: true });

  // A killed emulator leaves ram.img.dirty and a partial default_boot snapshot that can stall boot.
  const defaultSnapshot = join(data, "snapshots", "default_boot");

  if (existsSync(join(defaultSnapshot, "ram.img.dirty"))) {
    rmSync(defaultSnapshot, { recursive: true, force: true });
  }

  writeFileSync(join(data, "config.ini"), config.join("\n"));
  writeFileSync(join(home, `${avdName}.ini`), [...definitionLines, `path=${data}`, ""].join("\n"));

  return { home, avdName };
}

async function ensureNetsimd() {
  // Emulator 37 on Windows races its own bluetooth/uwb netsimd launches when none is running yet.
  const netsimdBin = join(sdk, "emulator", `netsimd${exe}`);

  if (process.platform !== "win32" || !existsSync(netsimdBin)) {
    return;
  }

  const ini = join(tmpdir(), "netsim.ini");

  const running = async () => {
    if (!existsSync(ini)) {
      return false;
    }

    const match = /^grpc\.port=(\d+)$/m.exec(readFileSync(ini, "utf8"));

    return match ? portBusy(Number(match[1])) : false;
  };

  await withLock(join(tmpdir(), "cozi-netsim.lock"), async () => {
    if (await running()) {
      return;
    }

    rmSync(ini, { force: true });

    const daemon = spawn(netsimdBin, ["--no-cli-ui", "--no-web-ui"], {
      detached: true,
      stdio: "ignore",
    });

    daemon.unref();
    await waitFor("netsimd", running, 15).catch(() => {});
  });
}

const children = [];
let ourEmulator;

function start(name, command, commandArgs, options = {}) {
  const log = openSync(join(state, `${name}.log`), "w");
  let child;

  try {
    child = spawn(command, commandArgs, { stdio: ["ignore", log, log], ...options });
  } finally {
    closeSync(log);
  }

  children.push(child);
  child.on("error", (error) => {
    console.error(`Could not start ${name}: ${error.message}`);
    process.exit(1);
  });
  child.on("exit", (code) => {
    console.error(`${name} exited (${code}); see ${join(state, `${name}.log`)}`);
    process.exit(1);
  });

  return child;
}

const adb = (serial, ...rest) =>
  execFileSync(adbBin, ["-s", serial, ...rest], { encoding: "utf8", stdio: "pipe" });

async function main() {
  const slot = await pickSlot();
  const ports = slotPorts(slot);
  const cloud = `http://127.0.0.1:${ports.cloud}`;
  const site = `http://127.0.0.1:${ports.site}`;
  const web = `http://localhost:${ports.web}`;
  const serial = `emulator-${ports.emulator}`;
  const emulator = !args.has("--no-emulator");
  const emulatorBin = join(sdk, "emulator", `emulator${exe}`);

  if (emulator && (!existsSync(adbBin) || !existsSync(emulatorBin))) {
    throw new Error(
      `Android SDK emulator and platform-tools not found under ${sdk}. Set ANDROID_HOME.`,
    );
  }

  if (emulator && !existsSync(apk)) {
    throw new Error(`No dev APK at ${apk}. Build it once with: pnpm dev:apk`);
  }

  mkdirSync(state, { recursive: true });

  const busy = (
    await Promise.all(
      Object.entries({ ...ports, adb: ports.emulator + 1 })
        .filter(([name]) => emulator || (name !== "emulator" && name !== "adb"))
        .map(async ([name, port]) => ((await portBusy(port)) ? `${name} ${port}` : null)),
    )
  ).filter(Boolean);

  if (busy.length) {
    throw new Error(
      `Slot ${slot} ports in use (${busy.join(", ")}). ` +
        "Stop whatever holds them, or delete .dev-slot to pick a new slot.",
    );
  }

  const secretFile = join(state, "secret");

  if (!existsSync(secretFile)) {
    writeFileSync(secretFile, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
  }

  const secret = readFileSync(secretFile, "utf8").trim();
  const bin = localBackendBin();

  const adminKey = execFileSync(
    bin,
    ["keygen", "admin-key", "--instance-name", instance, "--instance-secret", secret],
    { encoding: "utf8" },
  ).trim();

  const envFile = join(state, "convex.env");
  prepareConvexProject();
  writeFileSync(
    envFile,
    `CONVEX_SELF_HOSTED_URL=${cloud}\nCONVEX_SELF_HOSTED_ADMIN_KEY=${adminKey}\n`,
  );

  // Mock Pey, and Better Auth trusting only this worktree's web and Metro origins.
  const backendEnv = join(state, "backend.env");
  writeFileSync(
    backendEnv,
    [
      `SITE_URL=${web}`,
      `EXPO_WEB_ORIGINS=http://localhost:${ports.metro}`,
      `AUTH_COOKIE_PREFIX=better-auth-cozi-wt-${slot}`,
      `BETTER_AUTH_SECRET=${createHash("sha256").update(`auth:${secret}`).digest("hex")}`,
      "PEY_MODE=mock",
      "",
    ].join("\n"),
  );

  start("backend", bin, [
    "--interface",
    "127.0.0.1",
    "--port",
    String(ports.cloud),
    "--site-proxy-port",
    String(ports.site),
    "--convex-origin",
    cloud,
    "--convex-site",
    site,
    "--instance-name",
    instance,
    "--instance-secret",
    secret,
    "--local-storage",
    join(state, "storage"),
    "--disable-beacon",
    join(state, "backend.sqlite3"),
  ]);

  await waitFor(
    "Convex backend",
    async () => (await (await fetch(`${cloud}/instance_name`)).text()) === instance,
    60,
  );

  const convex = (...rest) =>
    execFileSync(process.execPath, [cli, ...rest, "--env-file", envFile], {
      cwd: convexProject,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    });

  convex("env", "set", "--force", "--from-file", backendEnv);
  console.error(`Pushing functions to ${cloud} (the first push takes a minute)...`);
  execFileSync(
    process.execPath,
    [cli, "dev", "--once", "--typecheck", "disable", "--env-file", envFile],
    { cwd: convexProject, stdio: ["ignore", "inherit", "inherit"] },
  );

  const seededFile = join(state, "seeded.json");

  const addExamples = !existsSync(seededFile) || args.has("--seed");

  if (addExamples || args.has("--seed-ux")) {
    const accounts = await seed(convex, site, web, addExamples);
    // Save before seedShop so a shop failure does not re-seed duplicate example payments next run.
    writeFileSync(seededFile, JSON.stringify(accounts, null, 2));

    if (args.has("--seed-ux")) {
      accounts.users.push(await seedShop(convex, site, web, accounts.password));
      writeFileSync(seededFile, JSON.stringify(accounts, null, 2));
    }
  }

  const seeded = JSON.parse(readFileSync(seededFile, "utf8"));

  // Boot the emulator after the initial Convex bundle so esbuild and QEMU do not spike RAM together.
  let emulatorAvd = avd;

  if (emulator) {
    await ensureNetsimd();
    const { home: emulatorHome, avdName } = prepareEmulatorHome(slot);
    emulatorAvd = avdName;
    const memory = process.env.COZI_EMULATOR_RAM_MB;
    const headless = args.has("--headless") || process.env.COZI_EMULATOR_HEADLESS === "1";

    const child = start(
      "emulator",
      emulatorBin,
      [
        "-avd",
        avdName,
        "-port",
        String(ports.emulator),
        "-no-audio",
        "-no-boot-anim",
        "-no-metrics",
        ...(headless ? ["-no-window"] : []),
        ...(memory ? ["-memory", memory] : []),
      ],
      { env: { ...process.env, ANDROID_AVD_HOME: emulatorHome } },
    );

    if (child.pid) {
      ourEmulator = serial;
    }
  }

  start("convex", process.execPath, [cli, "dev", "--typecheck", "disable", "--env-file", envFile], {
    cwd: convexProject,
  });

  start(
    "web",
    process.execPath,
    [join(repo, "apps", "web", "node_modules", "vite", "bin", "vite.js"), "dev", "--strictPort"],
    {
      cwd: join(repo, "apps", "web"),
      env: {
        ...process.env,
        COZI_WEB_PORT: String(ports.web),
        VITE_CONVEX_URL: cloud,
        VITE_CONVEX_SITE_URL: site,
      },
    },
  );

  // Isolate Metro's temp/cache dir per worktree so inlined EXPO_PUBLIC_* URLs never bleed across slots.
  const metroTmp = join(state, "metro-tmp");
  mkdirSync(metroTmp, { recursive: true });

  // 127.0.0.1 works on the emulator too: adb reverse below maps these ports to this PC.
  start(
    "metro",
    process.execPath,
    [
      join(nativeDir, "node_modules", "expo", "bin", "cli"),
      "start",
      "--dev-client",
      "--port",
      String(ports.metro),
      "--max-workers",
      "2",
    ],
    {
      cwd: nativeDir,
      env: {
        ...process.env,
        TEMP: metroTmp,
        TMP: metroTmp,
        TMPDIR: metroTmp,
        EXPO_NO_TELEMETRY: "1",
        EXPO_PUBLIC_CONVEX_URL: cloud,
        EXPO_PUBLIC_CONVEX_SITE_URL: site,
      },
    },
  );

  await waitFor("Web server", async () => (await fetch(web)).status < 500, 180);
  await waitFor(
    "Metro",
    async () =>
      (await (await fetch(`http://127.0.0.1:${ports.metro}/status`)).text()).includes("running"),
    180,
  );

  if (emulator) {
    await openOnEmulator(serial, ports);
  }

  console.log(
    [
      "",
      `Worktree dev slot ${slot}:`,
      `  Web       ${web}`,
      `  Convex    ${cloud}  (dashboard admin key: ${envFile})`,
      `  Metro     http://localhost:${ports.metro}`,
      emulator ? `  Emulator  ${serial} (${emulatorAvd})` : "  Emulator  skipped",
      emulator && args.has("--no-launch") ? `  App link  ${devClientUrl(ports.metro)}` : null,
      `  Users     ${seeded.users.map((u) => `${u.email} @${u.handle}`).join(", ")}; password ${seeded.password}`,
      `  Logs      ${state}`,
      "",
      "Ctrl+C stops everything.",
    ]
      .filter((line) => line !== null)
      .join("\n"),
  );
}

async function seedIdentity(site, web, { email, name }, password) {
  const authenticate = (path, data) =>
    fetch(`${site}/api/auth/${path}/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: web },
      body: JSON.stringify({ email, password, ...data }),
    });

  let response = await authenticate("sign-up", { name });
  let body = await response.json();

  if (body.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") {
    response = await authenticate("sign-in");
    body = await response.json();
  }

  if (!response.ok) {
    throw new Error(`Could not seed ${email}: ${body.code ?? response.status}`);
  }

  return JSON.stringify({ subject: body.user.id, issuer: site, email });
}

function runAs(convex, identity, fn, fnArgs) {
  const output = convex("run", "--identity", identity, fn, JSON.stringify(fnArgs)).trim();

  return output ? JSON.parse(output) : null;
}

async function seedShop(convex, site, web, password) {
  const shop = { email: "negocio@cozi.test", name: "Luz Prueba", handle: "luz_prueba" };
  const identity = await seedIdentity(site, web, shop, password);
  const run = (fn, data) => runAs(convex, identity, fn, data);

  run("users:finishOnboarding", {
    accountType: "business",
    displayName: shop.name,
    handle: shop.handle,
    business: { name: "Café de la Plaza", handle: "cafe_plaza", category: "Cafetería" },
  });

  const businessId = run("users:getMe", {}).business._id;
  const drafts = run("orders:listBusinessOrders", { businessId, status: "draft" });

  const hasCounterOrder = drafts.some(
    (order) =>
      order.channel === "pos" &&
      !order.customerName &&
      !order.customerHandle &&
      order.totalCents === 9000 &&
      order.itemCount === 2,
  );

  if (!hasCounterOrder) {
    run("businesses:update", { businessId, acceptingOrders: true });
    const products = run("products:listByBusiness", { businessId });

    const product = products.find(
      (item) => item.name === "Café de olla" && item.priceCents === 4500,
    );

    const productId =
      product?._id ??
      run("products:create", {
        businessId,
        name: "Café de olla",
        priceCents: 4500,
        category: "Bebidas",
      }).productId;

    run("orders:createBusinessOrder", {
      businessId,
      items: [{ productId, quantity: 2 }],
      note: "Mesa de prueba",
    });
  }

  return { email: shop.email, handle: shop.handle };
}

async function seed(convex, site, web, addExamples) {
  const password = "cozi-dev-1234";

  const users = [
    {
      name: "Ana Prueba",
      handle: "ana_prueba",
      email: "ana@cozi.test",
      phone: "5511111111",
      clabe: "012180015826225713",
    },
    {
      name: "Beto Prueba",
      handle: "beto_prueba",
      email: "beto@cozi.test",
      phone: "5522222222",
      clabe: "012180015826225726",
    },
  ];

  const run = (user, fn, fnArgs) => runAs(convex, user.identity, fn, fnArgs);

  for (const user of users) {
    user.identity = await seedIdentity(site, web, user, password);

    if (!addExamples) {
      continue;
    }

    convex(
      "run",
      "--identity",
      user.identity,
      "users:finishOnboarding",
      JSON.stringify({ accountType: "personal", displayName: user.name, handle: user.handle }),
    );

    const profile = run(user, "users:getMe", {});

    if (!profile.onboardingCompleted) {
      if (!profile.hasReceivingAccount && !profile.hasPendingBankAccount) {
        // Linking needs a fresh SMS check; PEY_MODE=mock accepts the fixed test code.
        const { maskedPhone } = run(user, "securityPhone:status", {});
        const purpose = maskedPhone ? "bankAccount" : "enroll";

        run(user, "securityPhone:sendCode", { purpose, phone: user.phone });
        run(user, "securityPhone:verifyCode", { purpose, phone: user.phone, code: "000000" });
        run(user, "pey/actions:linkBankAccount", {
          accountType: "clabe",
          // Each user gets their own CLABE: linking one CLABE from two profiles removes it from the first.
          accountNumber: user.clabe,
          holderName: "Ramón Orraca Lascurain",
          setDefault: true,
        });
      }

      convex("run", "--identity", user.identity, "users:completeOnboarding", "{}");
    }
  }

  const [ana, beto] = users;

  // A pending request can expire between test runs. Reuse it while it is still open.
  const pending =
    !addExamples &&
    run(ana, "p2p:listActivity", {}).find(
      (order) =>
        order.kind === "request" &&
        order.direction === "in" &&
        order.counterpartHandle === beto.handle &&
        order.amountCents === 25_000 &&
        order.status === "draft",
    );

  const request =
    pending ||
    run(ana, "p2p:createRequest", {
      payerHandle: beto.handle,
      amountCents: 25_000,
      note: "Cena de prueba",
    });

  run(ana, "messages:getOrCreateOrderThread", { orderPublicId: request.publicId });

  if (addExamples) {
    const transfer = run(beto, "p2p:createTransfer", {
      recipientHandle: ana.handle,
      amountCents: 12_000,
      note: "Tacos",
    });

    run(beto, "messages:getOrCreateOrderThread", { orderPublicId: transfer.publicId });
  }

  return { password, users: users.map(({ email, handle }) => ({ email, handle })) };
}

async function openOnEmulator(serial, ports) {
  execFileSync(adbBin, ["-s", serial, "wait-for-device"], { stdio: "ignore", timeout: 300_000 });
  await waitFor(
    "Emulator boot",
    () => adb(serial, "shell", "getprop", "sys.boot_completed").trim() === "1",
    300,
  );

  if (!existsSync(apk)) {
    throw new Error(`No dev APK at ${apk}. Build it once with: pnpm dev:apk`);
  }

  if (!existsSync(`${apk}.key`) || readFileSync(`${apk}.key`, "utf8").trim() !== apkKey(repo)) {
    console.error(
      "Warning: native deps or app.config.ts changed since the dev APK was built. Run `pnpm dev:apk` if the app fails.",
    );
  }

  // Each worktree has its own .dev-wt/avd data dir, so replacing an older build here is isolated.
  try {
    adb(serial, "install", "-r", apk);
  } catch {
    adb(serial, "uninstall", appId);
    adb(serial, "install", apk);
  }

  for (const port of [ports.metro, ports.cloud, ports.site]) {
    adb(serial, "reverse", `tcp:${port}`, `tcp:${port}`);
  }

  if (!args.has("--no-launch")) {
    adb(
      serial,
      "shell",
      "am",
      "start",
      "-a",
      "android.intent.action.VIEW",
      "-d",
      `'${devClientUrl(ports.metro)}'`,
      appId,
    );
  }
}

if (import.meta.main) {
  process.on("exit", () => {
    children.forEach((child) => child.kill());

    // Killing emulator.exe leaves qemu running; this stops only our own port.
    if (ourEmulator) {
      try {
        execFileSync(adbBin, ["-s", ourEmulator, "emu", "kill"], {
          stdio: "ignore",
          timeout: 10_000,
        });
      } catch {
        // Already gone.
      }
    }
  });
  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));
  await main();
}
