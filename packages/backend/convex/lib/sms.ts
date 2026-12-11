import { ConvexError } from "convex/values";

import { env } from "../_generated/server";
import { guestCheckoutMock } from "./guestCheckout";
import { TEST_VERIFICATION_CODE } from "./requestSplit";

const UNAVAILABLE_MESSAGE = "No pudimos mandar el código. Intenta más tarde.";
const TWILIO_VERIFY_URL = "https://verify.twilio.com/v2/Services";

export type SmsVerifier = {
  send(phone: string): Promise<void>;
  check(phone: string, code: string): Promise<boolean>;
};

/**
 * SMS boundary for the security phone. The test stub only exists under `PEY_MODE=mock`;
 * anywhere else this talks to Twilio Verify and fails closed when it is not configured.
 */
export function smsVerifier(): SmsVerifier {
  if (guestCheckoutMock()) {
    return {
      send: async () => {},
      check: async (_phone, code) => code === TEST_VERIFICATION_CODE,
    };
  }

  const accountSid = env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = env.TWILIO_AUTH_TOKEN?.trim();
  const serviceSid = env.TWILIO_VERIFY_SERVICE_SID?.trim();

  if (!accountSid || !authToken || !serviceSid) {
    console.error("Twilio Verify is not configured");
    throw new ConvexError(UNAVAILABLE_MESSAGE);
  }

  const serviceUrl = `${TWILIO_VERIFY_URL}/${serviceSid}`;

  async function post(path: string, form: Record<string, string>): Promise<Response> {
    try {
      return await fetch(`${serviceUrl}/${path}`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(`${accountSid}:${authToken}`)}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(form),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      console.error("Twilio Verify request failed (network)");
      throw new ConvexError(UNAVAILABLE_MESSAGE);
    }
  }

  return {
    send: async (phone) => {
      const response = await post("Verifications", { To: phone, Channel: "sms", Locale: "es" });

      if (!response.ok) {
        console.error(`Twilio Verify send failed (HTTP ${response.status})`);
        throw new ConvexError(UNAVAILABLE_MESSAGE);
      }
    },
    check: async (phone, code) => {
      const response = await post("VerificationCheck", { To: phone, Code: code });

      if (response.status === 404) {
        return false;
      }

      if (!response.ok) {
        console.error(`Twilio Verify check failed (HTTP ${response.status})`);
        throw new ConvexError(UNAVAILABLE_MESSAGE);
      }

      const result: unknown = await response.json();

      return (
        typeof result === "object" &&
        result !== null &&
        "status" in result &&
        result.status === "approved"
      );
    },
  };
}
