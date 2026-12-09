import { expect, test } from "e2e";

/**
 * Alta de cuenta y edición del perfil. No usa modelo: todo se localiza por
 * `testID`, así que el resultado es el mismo en cada corrida.
 *
 * Corre contra el APK de release instalado en el emulador, que trae el bundle
 * embebido y apunta al deployment de desarrollo.
 *
 * La foto de perfil queda fuera a propósito: elegir una imagen pasa por el
 * selector del sistema, que no forma parte de la app.
 */
test("elige un @handle permanente y cambia el nombre del perfil", async ({ app, screen }) => {
  const handle = `e2e_${Date.now().toString(36)}`;
  const email = `${handle}@cozi.test`;

  await app.clearState();

  await screen.getByTestId("auth-mode-signup").tap();
  await screen.getByTestId("auth-name").fill("Prueba E2E");
  await screen.getByTestId("auth-email").fill(email);
  await screen.getByTestId("auth-password").fill("CoziTest123");
  await screen.getByTestId("auth-submit").tap();

  // El aviso "Cuenta creada" se dibuja en una franja de ancho completo en la
  // parte de arriba, encima del botón Saltar, y se queda unos segundos: hay
  // que esperar a que aparezca y se vaya antes de tocar el onboarding.
  const toast = screen.getByText("Cuenta creada");

  await toast.waitFor({ state: "visible", timeout: 15_000 });
  await toast.waitFor({ state: "hidden", timeout: 15_000 });
  await screen.getByTestId("onboarding-handle").fill(handle);
  await screen.getByTestId("onboarding-handle-save").tap();
  await screen.getByTestId("onboarding-skip").tap();

  // Saltar lleva al último paso, que exige vincular una CLABE. Credenciales de
  // prueba de Pey: la CLABE y el titular van juntos.
  await screen.getByTestId("bank-account-number").fill("012180015826225713");
  await screen.getByTestId("bank-account-holder").fill("Ramón Orraca Lascurain");
  await screen.getByTestId("bank-account-submit").tap();

  await screen.getByTestId("home-account").tap();
  await expect(screen.getByTestId("profile-name")).toHaveText("Prueba E2E");

  await screen.getByTestId("profile-edit").tap();
  await screen.getByTestId("edit-profile-name").fill("Prueba Renombrada");
  await screen.getByTestId("edit-profile-save").tap();

  await expect(screen.getByTestId("profile-name")).toHaveText("Prueba Renombrada");
  await expect(screen.getByTestId("profile-handle")).toHaveText(`@${handle}`);
});
