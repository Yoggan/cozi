import { api } from "@cozi/backend/convex/_generated/api";
import { createFileRoute } from "@tanstack/react-router";
import { useAction, useQuery } from "convex/react";
import { useEffect } from "react";

import { Empty, Loading, Page } from "@/components/cozi";
import { GuestCheckout } from "@/components/guest-checkout";

// Public on purpose: a guest opens this from WhatsApp with no account. Reading it never
// creates an attempt; only the guest's explicit button does.
export const Route = createFileRoute("/cobro/$publicId")({
  head: () => ({ meta: [{ title: "Cobro en Cozi" }, { name: "robots", content: "noindex" }] }),
  component: GuestCheckoutPage,
});

function GuestCheckoutPage() {
  const { publicId } = Route.useParams();
  const checkout = useQuery(api.guestCheckout.getCheckout, { publicId });
  const start = useAction(api.pey.actions.createGuestCodiCharge);
  const refresh = useAction(api.pey.actions.refreshGuestPayment);

  // Late settlement can arrive after the page opened: keep asking Pey while an attempt is out.
  const watching = Boolean(
    checkout && checkout.state !== "paid" && (checkout.unresolved || checkout.attempt),
  );

  useEffect(() => {
    if (!watching) {
      return;
    }

    const timer = window.setInterval(
      () => void refresh({ publicId }).catch(() => undefined),
      15_000,
    );

    return () => window.clearInterval(timer);
  }, [watching, refresh, publicId]);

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
        await start({ publicId, supportsQrString: true });
      }}
      onRefresh={async () => {
        await refresh({ publicId });
      }}
    />
  );
}
