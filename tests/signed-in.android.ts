import type { MobileFixtures } from "@e2e-dev/mobile";
import { beforeEach, test } from "@e2e-dev/mobile";
import { expect } from "e2e";
import type { TestFixtures } from "e2e";

import { devClientUrl, readSlot, slotPorts } from "../tools/worktree-ports";

// The worktree dev client is dedicated to these local, seeded identities.
type AndroidSession = Pick<TestFixtures & MobileFixtures, "screen" | "device">;

async function openClient({ device, screen }: AndroidSession) {
  const { metro } = slotPorts(readSlot(".dev-slot"));
  await device.openLink(devClientUrl(metro));
  // Expo can show its developer tools on the first open of a debug client.
  await screen
    .getByText(/^(Close|Entrar|Perfil y cuentas)$/)
    .first()
    .waitFor({ timeout: 75_000 });
  const close = screen.getByText("Close", { exact: true });

  if (await close.isVisible()) {
    await close.tap();
  }

  await screen
    .getByRole("button", /^(Entrar|Perfil y cuentas)$/)
    .first()
    .waitFor({ timeout: 75_000 });
}

beforeEach(async ({ app, screen, device }) => {
  // Never clear the normal Cozi package or a non-test build.
  if (
    process.env.COZI_UX_PACKAGE === "com.anonymous.cozi.ux" &&
    process.env.COZI_UX_RESET === "1"
  ) {
    await app.clearState();
  }

  await openClient({ screen, device });
});

async function signIn({ screen, device }: AndroidSession, account: "ana" | "negocio") {
  const profile = screen.getByTestId("home-account");

  const identity = screen.getByText(account === "ana" ? "@ana_prueba" : "@cafe_plaza", {
    exact: true,
  });

  if (await profile.isVisible()) {
    if (await identity.isVisible()) {
      return;
    }

    await profile.tap();
    await screen.getByTestId("profile-handle").waitFor();
    const signOut = screen.getByRole("button", "Cerrar sesión", { exact: true });
    // Scroll past the button so the entire target is on screen when the list settles.
    await screen.scrollUntilVisible(screen.getByText(/MXN .* Hecho en/));
    await expect(signOut).toBeVisible();
    await signOut.tap();
    await screen.getByRole("button", "Entrar").waitFor();

    await openClient({ device, screen });
  }

  await screen.getByRole("button", "Entrar").waitFor();
  // Remember me restores the last address asynchronously on mount.
  const email = screen.getByRole("textbox").first();
  const address = account + "@cozi.test";

  await screen.getByRole("button", "Mostrar contraseña").tap();
  const hide = screen.getByRole("button", "Ocultar contraseña");

  await hide.waitFor();
  await email.fill(address);
  await expect(email).toHaveValue(address);
  await screen.getByRole("textbox").last().fill("cozi-dev-1234");
  await device.dismissKeyboard();
  await hide.tap();
  await expect(email).toHaveValue(address);
  await screen.getByRole("button", "Entrar").tap();
  await identity.waitFor({ timeout: 60_000 });
}

test("Enviar y Cobrar explican el mínimo antes de continuar", async ({ screen, device }) => {
  await signIn({ screen, device }, "ana");
  await screen.getByRole("button", "Enviar", { exact: true }).tap();
  const send = screen.getByRole("button", "Continuar");
  const amount = screen.getByTestId("transfer-amount");
  await expect(send).toBeDisabled();
  await screen.getByRole("textbox").first().fill("beto_prueba");
  await expect(screen.getByText("Para Beto Prueba")).toBeVisible();
  await amount.fill("5");
  await device.dismissKeyboard();
  await expect(screen.getByText("Escribe al menos $10.00 MXN.")).toBeVisible();
  await expect(send).toBeDisabled();
  await screen.getByRole("button", "100 pesos", { exact: true }).tap();
  await expect(send).toBeEnabled();
  await screen.getByRole("button", "Cerrar").tap();

  await screen.getByRole("button", "Cobrar", { exact: true }).tap();
  const request = screen.getByRole("button", "Crear cobro");
  await expect(screen.getByText("Cobro mínimo de $10.00 MXN.")).toBeVisible();
  await amount.fill("5");
  await device.dismissKeyboard();
  await expect(screen.getByText("Escribe al menos $10.00 MXN.")).toBeVisible();
  await expect(request).toBeDisabled();
  await screen.getByRole("button", "200 pesos").tap();
  await expect(request).toBeEnabled();
  await screen.getByRole("button", "Cerrar").tap();
  await expect(screen.getByRole("button", "Inicio")).toBeSelected();
});

test("Actividad y Mensajes muestran el mismo cobro pendiente", async ({ screen, device }) => {
  await signIn({ screen, device }, "ana");
  const activity = screen.getByRole("button", "Actividad", { exact: true });
  await activity.tap();
  await expect(activity).toBeSelected();
  await screen
    .getByRole("button", /Tu cobro.*beto_prueba.*250\.00.*Esperando pago/)
    .first()
    .tap();
  await expect(screen.getByText("Esperando pago", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Volver").tap();

  await screen.getByRole("button", /^Mensajes/).tap();
  await screen.getByRole("button", /^No leídas/).tap();
  await expect(screen.getByText("No tienes conversaciones recientes sin leer.")).toBeVisible();
  await screen.getByRole("button", /^Todas/).tap();
  await screen.getByRole("button", /beto_prueba.*Ver pagos y mensajes/).tap();
  await expect(
    screen.getByRole("button", /Tu cobro de .*250\.00.*Esperando pago/).first(),
  ).toBeVisible();
  const send = screen.getByRole("button", "Enviar mensaje");
  await expect(send).toBeDisabled();
  await screen.getByRole("textbox").fill("¿Me confirmas el monto?");
  await expect(send).toBeEnabled();
});

test("Perfil muestra el nombre, la cuenta activa y el tipo de cuenta bancaria", async ({
  screen,
  device,
}) => {
  await signIn({ screen, device }, "ana");
  await screen.getByRole("button", "Perfil y cuentas").tap();
  await expect(screen.getByTestId("profile-handle")).toHaveText("@ana_prueba");
  await expect(screen.getByTestId("profile-name")).toHaveText("Ana Prueba");
  await screen.getByRole("button", "Editar perfil").tap();
  await expect(screen.getByTestId("edit-profile-name")).toHaveValue("Ana Prueba");
  await screen.getByRole("button", "Volver").tap();
  const accounts = screen.getByRole("button", /Cuentas, Cambiar de cuenta/);
  await screen.scrollUntilVisible(accounts);
  await accounts.tap();
  await expect(screen.getByRole("button", /Ana Prueba.*ana@cozi.test/)).toBeSelected();
  await screen.getByRole("button", "Volver").tap();
  const appearance = screen.getByRole("button", /Apariencia y temas/);
  await screen.scrollUntilVisible(appearance);
  await appearance.tap();
  await screen.getByRole("button", /^Color de acento/).tap();
  await expect(screen.getByRole("button", "Esmeralda")).toBeSelected();
  await screen.getByRole("button", "Volver").tap();
  await expect(appearance).toBeVisible();
  const add = screen.getByRole("button", "Agregar cuenta bancaria");
  await screen.scrollUntilVisible(add);
  await add.tap();
  const card = screen.getByRole("button", "Tarjeta");
  await screen.scrollUntilVisible(card);
  await expect(screen.getByRole("button", "CLABE", { exact: true })).toBeSelected();
  await card.tap();
  await expect(card).toBeSelected();
  const number = screen.getByRole("textbox", "Número de tarjeta de débito");
  await screen.scrollUntilVisible(number);
  await expect(number).toBeVisible();
});

test("Pedidos del negocio distingue los pedidos por cobrar y abre su detalle", async ({
  screen,
  device,
}) => {
  await signIn({ screen, device }, "negocio");
  const orders = screen.getByRole("button", "Pedidos", { exact: true });
  await orders.tap();
  await expect(orders).toBeSelected();
  await screen
    .getByRole("button", /Pedido de mostrador.*Por cobrar.*90\.00.*2 artículos/)
    .first()
    .tap();
  await expect(screen.getByText("Total del pedido", { exact: true })).toBeVisible();
  await expect(screen.getByText("Por cobrar", { exact: true }).first()).toBeVisible();
  await expect(screen.getByText("$90.00", { exact: true }).first()).toBeVisible();
  await screen.getByRole("button", "Volver").tap();
  await expect(orders).toBeSelected();

  await screen.getByRole("button", "Negocio", { exact: true }).tap();
  await screen.getByRole("button", "Nuevo pedido").tap();
  const create = screen.getByRole("button", "Crear pedido", { exact: true });
  const add = screen.getByRole("button", "Agregar uno de Café de olla");
  const remove = screen.getByRole("button", "Quitar uno de Café de olla");
  await expect(remove).toBeDisabled();
  await expect(create).toBeDisabled();
  await add.tap();
  await expect(remove).toBeEnabled();
  await expect(create).toBeEnabled();
  await remove.tap();
  await expect(create).toBeDisabled();
  await screen.getByRole("button", "Cerrar").tap();
});
