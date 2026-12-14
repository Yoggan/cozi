import { afterEach, expect, test, vi } from "vitest";

import {
  clabeFingerprint,
  clabeMatches,
  isCompleteClabe,
  maskClabe,
  normalizeClabe,
  OWNERSHIP_CHECK_AMOUNT_CENTS,
} from "./clabeOwnership";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("el microcobro es de un centavo exacto", () => {
  expect(OWNERSHIP_CHECK_AMOUNT_CENTS).toBe(1);
});

test("compara la CLABE del pagador normalizando espacios y guiones", () => {
  const expected = "012180015826225713";

  expect(clabeMatches(expected, "0121 8001 5826 2257 13")).toBe(true);
  expect(clabeMatches(expected, "0121-8001-5826-2257-13")).toBe(true);
  expect(clabeMatches(expected, expected)).toBe(true);

  // Otra cuenta, una CLABE incompleta o basura nunca coinciden.
  expect(clabeMatches(expected, "012180015826225714")).toBe(false);
  expect(clabeMatches(expected, "0121800158262257")).toBe(false);
  expect(clabeMatches(expected, "")).toBe(false);
  expect(clabeMatches(expected, null)).toBe(false);
  expect(clabeMatches(undefined, expected)).toBe(false);
  expect(clabeMatches("", "")).toBe(false);
});

test("normaliza, valida y enmascara sin exponer más de los últimos 4 dígitos", () => {
  expect(normalizeClabe("0121 8001-5826 2257 13")).toBe("012180015826225713");
  expect(isCompleteClabe("012180015826225713")).toBe(true);
  expect(isCompleteClabe("01218001582622571")).toBe(false);
  expect(maskClabe("012180015826225713")).toBe("•••• 5713");
});

test("la huella HMAC es determinista por secreto y no revela la CLABE", async () => {
  const clabe = "012180015826225713";
  const first = await clabeFingerprint(clabe, "secreto-de-pruebas");
  const second = await clabeFingerprint("0121 8001 5826 2257 13", "secreto-de-pruebas");

  expect(first).toMatch(/^[0-9a-f]{64}$/);
  expect(second).toBe(first);
  expect(first).not.toContain(clabe);
  await expect(clabeFingerprint(clabe, "otro-secreto")).resolves.not.toBe(first);
  await expect(clabeFingerprint("123", "secreto-de-pruebas")).rejects.toThrow("18 dígitos");
});

test("en modo live, sin CLABE_FINGERPRINT_SECRET, la huella falla cerrada", async () => {
  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("PEY_API_KEY", "test_key");
  vi.stubEnv("CLABE_FINGERPRINT_SECRET", "");

  await expect(clabeFingerprint("012180015826225713")).rejects.toThrow("CLABE_FINGERPRINT_SECRET");
});

test("en mock la huella usa el secreto fijo de pruebas", async () => {
  vi.stubEnv("PEY_MODE", "mock");

  await expect(clabeFingerprint("012180015826225713")).resolves.toBe(
    await clabeFingerprint("012180015826225713", "cozi_dev_clabe_fingerprint_secret"),
  );
});
