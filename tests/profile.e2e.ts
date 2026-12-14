import { expect, test } from "e2e";

/**
 * Alta de cuenta y edición del perfil en el backend local de pnpm dev:wt.
 * Confirma que el APK apunta a ese backend antes de usar COZI_E2E_MOCK=1.
 *
 * La foto de perfil queda fuera a propósito: elegir una imagen pasa por el
 * selector del sistema, que no forma parte de la app.
 */
test("elige un @handle permanente y cambia el nombre del perfil", async ({ app, screen }) => {
  if (process.env.COZI_E2E_MOCK !== "1") {
    throw new Error("Usa un APK conectado a Convex local con PEY_MODE=mock y COZI_E2E_MOCK=1.");
  }

  const runId = Date.now();
  const handle = `e2e_${runId.toString(36)}`;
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

  // Una CLABE distinta por ejecución para no quitarla de otro perfil de prueba.
  await screen.getByTestId("bank-account-number").fill(`01218${runId}`);
  await screen.getByTestId("bank-account-holder").fill("Prueba E2E");
  await screen.getByTestId("bank-account-submit").tap();
  await screen.getByTestId("security-phone-input").fill("5533333333");
  await screen.getByTestId("security-code-submit").tap();
  await screen.getByTestId("security-code-input").fill("000000");
  await screen.getByTestId("security-code-submit").tap();

  await screen.getByText("Comprueba tu cuenta").waitFor({ state: "visible", timeout: 15_000 });
  await app.back();

  await screen.getByTestId("home-account").tap();
  await expect(screen.getByTestId("profile-name")).toHaveText("Prueba E2E");

  await screen.getByTestId("profile-edit").tap();
  await screen.getByTestId("edit-profile-name").fill("Prueba Renombrada");
  await screen.getByTestId("edit-profile-save").tap();

  await expect(screen.getByTestId("profile-name")).toHaveText("Prueba Renombrada");
  await expect(screen.getByTestId("profile-handle")).toHaveText(`@${handle}`);
});
