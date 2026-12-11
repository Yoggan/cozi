import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { smsVerifier } from "./sms";

const SECRET = "auth-token-must-not-leak";

beforeEach(() => {
  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC123");
  vi.stubEnv("TWILIO_AUTH_TOKEN", SECRET);
  vi.stubEnv("TWILIO_VERIFY_SERVICE_SID", "VA123");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubFetch(response: () => Promise<Response>) {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => await response());

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
}

function loggedText() {
  return JSON.stringify(vi.mocked(console.error).mock.calls);
}

test("live mode never accepts the test code", async () => {
  stubFetch(async () => new Response("{}", { status: 404 }));

  await expect(smsVerifier().check("+525512345678", "000000")).resolves.toBe(false);
});

test("fails closed when Twilio is not configured", () => {
  vi.stubEnv("TWILIO_AUTH_TOKEN", "");

  expect(() => smsVerifier()).toThrow("No pudimos mandar el código");
});

test("sends to Verify with basic auth and checks for approved", async () => {
  const fetchMock = stubFetch(
    async () => new Response(JSON.stringify({ status: "approved" }), { status: 200 }),
  );

  await smsVerifier().send("+525512345678");
  await expect(smsVerifier().check("+525512345678", "123456")).resolves.toBe(true);

  const [url, init] = fetchMock.mock.calls[0] ?? [];

  expect(url).toBe("https://verify.twilio.com/v2/Services/VA123/Verifications");
  expect(new Headers(init?.headers).get("Authorization")).toBe(`Basic ${btoa(`AC123:${SECRET}`)}`);
});

test("a pending or missing verification is a wrong code", async () => {
  stubFetch(async () => new Response(JSON.stringify({ status: "pending" }), { status: 200 }));
  await expect(smsVerifier().check("+525512345678", "123456")).resolves.toBe(false);

  stubFetch(async () => new Response("{}", { status: 404 }));
  await expect(smsVerifier().check("+525512345678", "123456")).resolves.toBe(false);
});

test("provider and network failures throw without logging secrets", async () => {
  stubFetch(async () => new Response(`bad ${SECRET}`, { status: 500 }));
  await expect(smsVerifier().send("+525512345678")).rejects.toThrow("No pudimos mandar");
  await expect(smsVerifier().check("+525512345678", "123456")).rejects.toThrow("No pudimos mandar");

  stubFetch(async () => {
    throw new Error(`socket ${SECRET}`);
  });
  await expect(smsVerifier().send("+525512345678")).rejects.toThrow("No pudimos mandar");

  expect(loggedText()).not.toContain(SECRET);
  expect(loggedText()).not.toContain("5512345678");
});
