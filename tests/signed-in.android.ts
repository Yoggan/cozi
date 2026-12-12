import { beforeEach, test } from "@e2e-dev/mobile";
import { expect } from "e2e";
import type { TestFixtures } from "e2e";

import { devClientUrl, readSlot, slotPorts } from "../tools/worktree-ports";

// The worktree dev client is dedicated to these local, seeded identities.
beforeEach(async ({ device, screen }) => {
  const { metro } = slotPorts(readSlot(".dev-slot"));
  await device.openLink(devClientUrl(metro));
  // Expo can show its developer tools on the first open of a debug client.
  await screen
    .getByText(/^(Close|Entrar|Perfil y cuentas)$/)
    .first()
    .waitFor({ timeout: 45_000 });
  const close = screen.getByText("Close", { exact: true });

  if (await close.isVisible()) {
    await close.tap();
  }

  await screen
    .getByRole("button", /^(Entrar|Perfil y cuentas)$/)
    .first()
    .waitFor({ timeout: 45_000 });
  const profile = screen.getByRole("button", "Perfil y cuentas");

  if (await profile.isVisible()) {
    await profile.tap();
    const signOut = screen.getByText("Cerrar sesión", { exact: true }).first();
    await screen.scrollUntilVisible(signOut);
    await signOut.tap();
  }
});

async function signIn(screen: TestFixtures["screen"], email: string) {
  await screen.getByRole("button", "Entrar").waitFor();
  await screen.getByRole("textbox").first().fill(email);
  await screen.getByRole("textbox").last().fill("cozi-dev-1234");
  await screen.getByRole("button", "Entrar").tap();
  await screen.getByRole("button", "Perfil y cuentas").waitFor();
}

test("Enviar y Cobrar explican el mínimo antes de continuar", async ({ screen, device }) => {
  await signIn(screen, "ana@cozi.test");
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

test("Actividad y Mensajes muestran el mismo cobro pendiente", async ({ screen }) => {
  await signIn(screen, "ana@cozi.test");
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
}) => {
  await signIn(screen, "ana@cozi.test");
  await screen.getByRole("button", "Perfil y cuentas").tap();
  await expect(screen.getByTestId("profile-handle")).toHaveText("@ana_prueba");
  await screen.getByTestId("profile-edit").tap();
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
}) => {
  await signIn(screen, "negocio@cozi.test");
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
