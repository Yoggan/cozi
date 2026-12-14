import { mobile } from "@e2e-dev/mobile";
import type { E2EConfig } from "e2e";

/**
 * Usa un APK de pruebas con los EXPO_PUBLIC_CONVEX_* del backend local
 * de pnpm dev:wt (PEY_MODE=mock). El deployment compartido usa SMS reales.
 *
 * El paquete de Android es el mismo que declara `apps/native/app.config.ts`.
 */
const app = { bundleId: "com.anonymous.cozi" };

export default {
  targets: [{ name: "android", engine: mobile({ platform: "android" }), app }],
  workers: 1,
} satisfies E2EConfig;
