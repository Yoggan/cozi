#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readSlot, slotPorts } from "../../../tools/worktree-ports.ts";

const mode = process.argv[2];

assert(["doctor", "drive"].includes(mode), "Choose doctor or drive");

const ports = slotPorts(readSlot(".dev-slot"));
const baseURL = `http://localhost:${ports.web}`;
const site = `http://127.0.0.1:${ports.site}`;
const env = readFileSync(".dev-wt/backend.env", "utf8").split(/\r?\n/);

assert(env.includes("PEY_MODE=mock") && env.includes("SITE_URL=" + baseURL), "Wrong mock slot");

const { users } = JSON.parse(readFileSync(".dev-wt/seeded.json", "utf8"));

for (const handle of ["ana_prueba", "beto_prueba", "luz_prueba"]) {
  assert(
    users.some((user) => user.handle === handle),
    "Missing seed " + handle,
  );
}

const session = await fetch(site + "/api/auth/get-session", { redirect: "error" });

assert(session.ok && (await session.json()) === null, "Expected local anonymous session");

const source = await fetch(baseURL + "/src/components/transfer-form.tsx", { redirect: "error" });

assert(source.ok && (await source.text()).includes("TransferAmountField"), "Wrong web build");

process.stdout.write(
  "Mock slot, seed, signed-in form module and auth endpoint ready " + baseURL + "\n",
);

if (mode === "drive") {
  const { chromium } = createRequire(resolve(".dev-wt/verify.cjs"))("playwright");
  const out = ".dev-wt/verify-cozi/" + Date.now();
  mkdirSync(out, { recursive: true });
  process.stdout.write("Evidence " + out + "\n");
  const browser = await chromium.launch({ executablePath: process.env.COZI_CHROMIUM });

  try {
    const page = await browser.newPage({
      baseURL,
      viewport: { width: 390, height: 844 },
      locale: "es-MX",
      reducedMotion: "reduce",
      colorScheme: "dark",
    });

    page.setDefaultTimeout(20_000);
    const writes = [];
    let queries = 0;
    page.on("websocket", (socket) => {
      socket.on("framesent", ({ payload }) => {
        const frame = String(payload);

        if (frame.includes("ModifyQuerySet")) {
          queries++;
        }

        if (/p2p:create(Request|Transfer)/.test(frame)) {
          writes.push("payment mutation");
        }
      });
    });

    const shot = (name) =>
      page.screenshot({ path: out + "/" + name + ".png", animations: "disabled" });

    await page.goto("/dashboard", { waitUntil: "networkidle" });
    await page.getByLabel("Correo electrónico").fill("ana@cozi.test");
    await page.getByLabel("Contraseña", { exact: true }).fill("cozi-dev-1234");
    await page.getByRole("button", { name: "Inicia sesión", exact: true }).click();
    const home = page.getByRole("heading", { name: /Hola, Ana/ });
    await home.waitFor({ state: "attached" });
    await shot("dashboard");

    for (const [action, noun] of [
      ["Enviar", "Envío"],
      ["Cobrar", "Cobro"],
    ]) {
      await page.getByRole("main").getByRole("link", { name: action, exact: true }).click();

      if (action === "Enviar") {
        await page.getByLabel("@handle de quien recibe").fill("beto_prueba");
        await page.getByText("Para Beto Prueba", { exact: true }).waitFor();
      }

      const amount = page.getByLabel("Monto en MXN");

      for (const value of ["5", "100"]) {
        await amount.fill(value);
        await amount.press("Tab");

        const hint =
          value === "5" ? "Escribe al menos $10.00 MXN." : noun + " mínimo de $10.00 MXN.";

        await page.getByText(hint, { exact: true }).waitFor();
        assert.equal(await amount.getAttribute("aria-invalid"), String(value === "5"));
        assert.equal(await amount.ariaSnapshot().then((s) => s.includes("Monto en MXN")), true);
        await shot(action + "-" + value);
        process.stdout.write([action, value, hint].join(" ") + "\n");
      }

      await page.goBack();
      await home.waitFor({ state: "attached" });
    }

    assert(queries > 0, "No Convex query traffic observed");
    assert.deepEqual(writes, []);
    writeFileSync(out + "/result.json", JSON.stringify({ baseURL, queries, writes }, null, 2));
  } finally {
    await browser.close();
  }
}
