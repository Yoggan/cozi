import { api } from "@cozi/backend/convex/_generated/api";
import { createFileRoute } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";

import { Empty, Loading, Page } from "@/components/cozi";
import { GuestCheckout } from "@/components/guest-checkout";
import { useDisplayTime, useLastQueryResult } from "@/lib/use-display-time";

// Public on purpose: a guest opens this from WhatsApp with no account. Reading it never
// creates an attempt; only the guest's explicit button does.
export const Route = createFileRoute("/cobro/$publicId")({
  head: () => ({ meta: [{ title: "Cobro en Cozi" }, { name: "robots", content: "noindex" }] }),
  component: GuestCheckoutPage,
});

function GuestCheckoutPage() {
  const { publicId } = Route.useParams();
  const displayNow = useDisplayTime();

  const checkout = useLastQueryResult(
    publicId,
    useQuery(api.guestCheckout.getCheckout, { publicId, displayNow }),
  );

  const start = useAction(api.pey.actions.createGuestCodiCharge);
  const refresh = useAction(api.pey.actions.refreshGuestPayment);
  const claim = useAction(api.requestSplit.verifyAndClaim);
  const payAnother = useMutation(api.requestSplit.claimAnotherShare);
  const startShare = useAction(api.pey.actions.createGuestShareCharge);
  const notify = useAction(api.pey.actions.createGuestPushCharge);
  const notifyShare = useAction(api.pey.actions.createGuestSharePushCharge);
  const refreshShare = useAction(api.pey.actions.refreshGuestSharePayment);

  // The device's session for the share it claimed. It only lives in this browser; another
  // device recovers the same share by verifying the same phone again.
  const tokenKey = `cozi:share:${publicId}`;

  const [token, setToken] = useState<string | null>(() => {
    try {
      return globalThis.localStorage?.getItem(tokenKey) ?? null;
    } catch {
      return null;
    }
  });

  const share = useLastQueryResult(
    token ? `${publicId}:${token}` : null,
    useQuery(
      api.requestSplit.getShare,
      token ? { publicId, sessionToken: token, displayNow } : "skip",
    ),
  );

  // Late settlement can arrive after the page opened: keep asking Pey while an attempt is out.
  const watching = Boolean(
    checkout &&
    checkout.state !== "paid" &&
    (checkout.unresolved ||
      checkout.attempt ||
      checkout.push ||
      share?.attempt ||
      share?.push ||
      share?.unresolved),
  );

  useEffect(() => {
    if (!watching) {
      return;
    }

    const timer = window.setInterval(() => {
      const check = token ? refreshShare({ publicId, sessionToken: token }) : refresh({ publicId });

      void check.catch(() => undefined);
    }, 15_000);

    return () => window.clearInterval(timer);
  }, [watching, refresh, refreshShare, publicId, token]);

  if (checkout === undefined) {
    return (
      <Page title="Cobro">
        <Loading />
      </Page>
    );
  }

  if (!checkout) {
    return (
      <Page title="Cobro no disponible">
        <Empty>Revisa el enlace o pídele a quien te cobra que te lo mande de nuevo.</Empty>
      </Page>
    );
  }

  return (
    <GuestCheckout
      key={publicId}
      checkout={checkout}
      onStart={async () => {
        await start({ publicId, expectedAmountCents: checkout.totalCents, supportsQrString: true });
      }}
      onNotify={async (phone) => {
        await notify({ publicId, expectedAmountCents: checkout.totalCents, phone, optIn: true });
      }}
      onRefresh={async () => {
        await refresh({ publicId });
      }}
      split={{
        share,
        onClaim: async (input) => {
          const result = await claim({ publicId, ...input });

          if (result.status === "unavailable") {
            return result.changed ? "changed" : "unavailable";
          }

          try {
            window.localStorage.setItem(tokenKey, result.sessionToken);
          } catch {
            // Private mode: the claim still exists and this page keeps the session in memory.
          }

          setToken(result.sessionToken);

          return result.status;
        },
        onPayAnother: async (input) => {
          if (!token) {
            return "unavailable";
          }

          // One key per confirmation: a retry or reload resumes it instead of taking another share.
          const keyName = `cozi:another:${publicId}`;
          let operationKey: string | null = null;

          try {
            operationKey = window.localStorage.getItem(keyName);
          } catch {
            // Without storage the server still resumes the unpaid claim of this phone.
          }

          operationKey ??= crypto.randomUUID();

          try {
            window.localStorage.setItem(keyName, operationKey);
          } catch {
            // Same as above.
          }

          const result = await payAnother({
            publicId,
            sessionToken: token,
            operationKey,
            ...input,
          });

          try {
            if (result.status !== "unavailable") {
              window.localStorage.setItem(tokenKey, result.sessionToken);
            }

            if (window.localStorage.getItem(keyName) === operationKey) {
              window.localStorage.removeItem(keyName);
            }
          } catch {
            // Private mode: this page keeps the session in memory.
          }

          if (result.status === "unavailable") {
            return "unavailable";
          }

          setToken(result.sessionToken);

          return result.status;
        },
        onPay: async () => {
          if (token) {
            await startShare({ publicId, sessionToken: token, supportsQrString: true });
          }
        },
        onNotify: async (phone) => {
          if (token) {
            await notifyShare({ publicId, sessionToken: token, phone, optIn: true });
          }
        },
        onRefresh: async () => {
          if (token) {
            await refreshShare({ publicId, sessionToken: token });
          }
        },
      }}
    />
  );
}
