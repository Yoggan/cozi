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

const out = ".dev-wt/verify-cozi/" + Date.now();
const writes = [];
let queries = 0;

function link(page, name) {
  return page.getByRole("link", { name, exact: typeof name === "string" });
}

async function visit(page, name, path) {
  await link(page, name).click();
  await page.waitForURL((url) => url.pathname === path);
}

async function shot(page, name) {
  await page.screenshot({
    path: out + "/" + name + ".png",
    animations: "disabled",
    fullPage: true,
  });
  process.stdout.write(name + "\n");
}

async function login(browser, user, heading) {
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 844 },
    locale: "es-MX",
    reducedMotion: "reduce",
    colorScheme: "dark",
  });

  page.setDefaultTimeout(15_000);
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const frame = String(payload);

      if (frame.includes("ModifyQuerySet")) {
        queries++;
      }

      const mutation = frame.match(
        /p2p:create(?:Request|Transfer)|messages:sendMessage|orders:createBusinessOrder|pey\/actions:linkBankAccount|users:(?:setActiveBankAccount|updateProfile)/,
      );

      if (mutation) {
        writes.push(mutation[0]);
      }
    }),
  );

  const [auth] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/get-session", {
      timeout: 45_000,
    }),
    page.goto("/dashboard", { waitUntil: "networkidle", timeout: 45_000 }),
  ]);

  assert(auth.ok(), "Browser session check failed");
  await page.getByLabel("Correo electrónico").fill(user + "@cozi.test");
  await page.getByLabel("Contraseña", { exact: true }).fill("cozi-dev-1234");
  await page.getByRole("button", { name: "Inicia sesión", exact: true }).click();
  await page.getByRole("heading", { name: heading }).first().waitFor();
  await shot(page, user + "-dashboard");

  return page;
}

async function money(page) {
  for (const [action, noun] of [
    ["Enviar", "Envío"],
    ["Cobrar", "Cobro"],
  ]) {
    await link(page.getByRole("main"), action).click();

    if (action === "Enviar") {
      await page.getByLabel("@handle de quien recibe").fill("beto_prueba");
      await page.getByText("Para Beto Prueba", { exact: true }).waitFor();
    }

    const amount = page.getByLabel("Monto en MXN");

    for (const value of ["5", "100"]) {
      await amount.fill(value);
      await amount.press("Tab");
      const hint = value === "5" ? "Escribe al menos $10.00 MXN." : noun + " mínimo de $10.00 MXN.";
      await page.getByText(hint, { exact: true }).waitFor();
      assert.equal(await amount.getAttribute("aria-invalid"), String(value === "5"));
      assert.match(await amount.ariaSnapshot(), /Monto en MXN/);
      await shot(page, action + "-" + value);
    }

    await visit(page, "Inicio", "/dashboard");
  }

  await link(page, /Enviar a .*beto/i).click();
  assert.equal(await page.getByLabel("@handle de quien recibe").inputValue(), "beto_prueba");
  await page.getByText("Para Beto Prueba", { exact: true }).waitFor();
  await shot(page, "contact-prefill");
  await visit(page, "Inicio", "/dashboard");
}

async function activity(page) {
  let order;

  for (const entry of ["Ver todo", "Actividad"]) {
    await visit(page, entry, "/activity");
    await page.getByRole("heading", { name: "Actividad", exact: true }).waitFor();
    const row = link(page, /@beto_prueba.*Tu cobro.*250\.00.*Esperando pago/).first();
    await row.waitFor();
    await shot(page, entry);
    await row.click();
    await page.waitForURL("**/order/*");
    order ??= page.url();
    assert.equal(page.url(), order);
    await page.getByText("Esperando pago", { exact: true }).first().waitFor();

    if (entry === "Ver todo") {
      await visit(page, "Inicio", "/dashboard");
    }
  }

  await shot(page, "order");
  await link(page, "Ver mensajes").click();
  await page.waitForURL("**/messages/*");
  const thread = page.url();
  await visit(page, "Inicio", "/dashboard");
  await visit(page, /^Mensajes/, "/messages");
  await page.getByRole("heading", { name: "Mensajes", exact: true }).waitFor();
  await link(page, /@beto_prueba/).click();
  await page.waitForURL(thread);
  const bubble = link(page, /Tu cobro de .*250\.00.*Esperando pago/).first();
  assert.equal(new URL(await bubble.getAttribute("href"), baseURL).href, order);
  const draft = page.getByPlaceholder("Escribe un mensaje");
  await draft.fill("Solo borrador");
  assert.equal(await draft.inputValue(), "Solo borrador");
  await shot(page, "draft");
  await draft.clear();
  assert.equal(await draft.inputValue(), "");
  await bubble.click();
  await page.waitForURL(order);
  await visit(page, "Inicio", "/dashboard");
}

async function profile(page) {
  await visit(page, "Perfil", "/profile");
  assert.equal(await page.getByLabel("Tu nombre").inputValue(), "Ana Prueba");
  await shot(page, "profile");

  for (const [name, proof] of [
    [/^Cuenta para recibir/, "profile-bank"],
    ["Cuenta", "home-bank"],
  ]) {
    await visit(page, name, "/accounts");
    await page.getByRole("heading", { name: "Cuenta bancaria", exact: true }).waitFor();
    await page.getByLabel("CLABE de 18 dígitos").waitFor();
    await shot(page, proof);
    await page.getByRole("combobox", { name: /Tipo de cuenta/ }).selectOption("card");
    await page.getByLabel("Número de tarjeta de débito").waitFor();
    await shot(page, proof + "-card");
    await visit(page, "Inicio", "/dashboard");
  }
}

async function orders(page) {
  for (const entry of ["Pedidos", "Ver pedidos"]) {
    await visit(page, entry, "/business/orders");
    await page.getByRole("heading", { name: "Pedidos", exact: true }).waitFor();
    const row = link(page, /Pedido de mostrador.*2 artículos.*90\.00.*Por cobrar/).first();
    await row.waitFor();
    await shot(page, entry);

    if (entry === "Pedidos") {
      await row.click();
      await page.getByText("Total del pedido", { exact: true }).waitFor();
      await page.getByText("Por cobrar", { exact: true }).first().waitFor();
      await page.getByText("$90.00", { exact: true }).first().waitFor();
      await shot(page, "business-detail");
      await visit(page, "Inicio", "/dashboard");
    }
  }

  await visit(page, "Nuevo pedido", "/business/new-order");
  const quantity = page.getByRole("spinbutton", { name: "Cantidad de Café de olla" });
  const hint = page.getByText("Agrega al menos un producto para crear el pedido.");
  await hint.waitFor();
  assert(await page.getByRole("button", { name: "Crear pedido", exact: true }).isEnabled());
  await shot(page, "cart-empty");
  await quantity.fill("1");
  await hint.waitFor({ state: "hidden" });
  await page
    .getByText(/Total\s*\$45\.00/)
    .first()
    .waitFor();
  await shot(page, "cart-one");
  await quantity.clear();
  await hint.waitFor();
  await shot(page, "cart-cleared");
  await visit(page, "Inicio", "/dashboard");
  await visit(page, "Nuevo pedido", "/business/new-order");
  await hint.waitFor();
  await shot(page, "home-cart");
  await visit(page, "Negocio", "/business");
  await visit(page, /^Pedidos Por pagar/, "/business/orders");
  await link(page, /Pedido de mostrador.*2 artículos.*90\.00.*Por cobrar/)
    .first()
    .waitFor();
  await shot(page, "manage-orders");
  await visit(page, "Negocio", "/business");
  await visit(page, /^Nuevo pedido Cobra/, "/business/new-order");
  await hint.waitFor();
  await shot(page, "manage-cart");
}

if (mode === "drive") {
  const { chromium } = createRequire(resolve(".dev-wt/verify.cjs"))("playwright");
  mkdirSync(out, { recursive: true });
  process.stdout.write("Evidence " + out + "\n");
  const browser = await chromium.launch({ executablePath: process.env.COZI_CHROMIUM });

  try {
    const ana = await login(browser, "ana", /Hola, Ana/);
    await money(ana);
    await activity(ana);
    await profile(ana);
    assert(queries > 0, "No personal query traffic");
    const personalQueries = queries;
    await ana.context().close();
    const shop = await login(browser, "negocio", /Café de la Plaza/);
    await orders(shop);
    assert(queries > personalQueries, "No Business query traffic");
    assert.deepEqual(writes, []);
    writeFileSync(out + "/result.json", JSON.stringify({ baseURL, queries, writes }, null, 2));
  } finally {
    await browser.close();
  }
}
