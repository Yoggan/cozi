import { readFileSync } from "node:fs";

export const devClientUrl = (port: number) =>
  `cozi://expo-development-client/?url=${encodeURIComponent(`http://127.0.0.1:${port}`)}`;

export const slotPorts = (slot: number) => ({
  web: 3001 + slot,
  metro: 8081 + slot,
  cloud: 3220 + 2 * slot,
  site: 3221 + 2 * slot,
  emulator: 5554 + 2 * slot,
});

export function readSlot(file: string) {
  const value = readFileSync(file, "utf8").trim();

  if (!/^(?:[0-9]|1[0-9])$/.test(value)) {
    throw new Error("Invalid slot in " + file + ". Delete it to pick a new slot.");
  }

  return Number(value);
}
