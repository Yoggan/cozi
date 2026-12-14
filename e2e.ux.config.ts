import { readFileSync } from "node:fs";
import { env } from "node:process";
import { mobile } from "@e2e-dev/mobile";
import type { E2EConfig } from "e2e";

import { readSlot, slotPorts } from "./tools/worktree-ports";

const device = env.COZI_UX_DEVICE;
const ports = slotPorts(readSlot(".dev-slot"));
const backend = readFileSync(".dev-wt/backend.env", "utf8").split(/\r?\n/);

if (
  !backend.includes("PEY_MODE=mock") ||
  !backend.includes(`EXPO_WEB_ORIGINS=http://localhost:${ports.metro}`)
) {
  throw new Error("Start pnpm dev:wt --seed-ux first.");
}

if (device !== `emulator-${ports.emulator}`) {
  throw new Error("Set COZI_UX_DEVICE to the isolated dev:wt emulator serial.");
}

export default {
  tests: ["tests/signed-in.android.ts"],
  targets: [
    {
      name: "android-ux",
      engine: mobile({ platform: "android", device }),
      app: { bundleId: env.COZI_UX_PACKAGE ?? "com.anonymous.cozi" },
    },
  ],
  // Includes Expo startup and account switching on the emulator.
  timeout: 240_000,
  workers: 1,
} satisfies E2EConfig;
