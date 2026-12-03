import type { api } from "@cozi/backend/convex/_generated/api";
import { codiQrImage } from "@cozi/backend/convex/lib/codiQr";
import { Button, buttonVariants } from "@cozi/ui/components/button";
import type { FunctionReturnType } from "convex/server";
import qrcode from "qrcode-generator";
import { useMemo } from "react";
import { toast } from "sonner";

import { Amount, Avatar, Form } from "@/components/cozi";

export type GuestCheckoutData = NonNullable<
  FunctionReturnType<typeof api.guestCheckout.getCheckout>
>;

/** Variant C (Resumen y opciones): who asks, how much, what is confirmed, then how to pay. */
export function GuestCheckout({
  checkout,
  onStart,
  onRefresh,
}: {
  checkout: GuestCheckoutData;
  onStart: () => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const { requester, totalCents, confirmedCents, outstandingCents, state, attempt, unresolved } =
    checkout;

  const qrString = attempt?.qrString;
  const qrImage = useMemo(() => (qrString ? codiQrImage(qrString, qrcode) : null), [qrString]);

  return (
    <main id="contenido" className="page-narrow">
      <section className="panel stack" aria-labelledby="cobro-title">
        <div className="flex items-center gap-3">
          <Avatar name={requester.name} />
          <div className="min-w-0">
            <h1 id="cobro-title" className="break-words font-bold">
              {requester.name}
            </h1>
            <p className="text-sm text-muted-foreground">@{requester.handle} te cobra por Cozi</p>
          </div>
        </div>
        {checkout.note && <p className="break-words">{checkout.note}</p>}
        <dl className="grid gap-1 border-t border-dashed pt-3">
          <Row label="Total del cobro" cents={totalCents} />
          <Row label="Pagado" cents={confirmedCents} />
          <Row label="Falta por pagar" cents={outstandingCents} strong />
        </dl>
        <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full bg-success"
            style={{ width: `${Math.round((confirmedCents / totalCents) * 100)}%` }}
          />
        </div>
      </section>

      {checkout.mock && state !== "paid" && (
        <p role="status" className="text-sm text-muted-foreground">
          Modo de pruebas: este cobro es de práctica y ningún banco puede pagarlo.
        </p>
      )}

      {state === "paid" && (
        <section className="panel stack" role="status">
          <h2 className="section-title">Cobro pagado</h2>
          <p className="text-muted-foreground">
            El pago de <Amount cents={totalCents} /> MXN quedó confirmado.
          </p>
          <a href="/#lista" className={buttonVariants({ variant: "secondary" })}>
            Haz tu primer cobro con Cozi
          </a>
        </section>
      )}

      {state === "closed" && !unresolved && <Notice title="Cobro cerrado" />}
      {state === "expired" && !unresolved && (
        <Notice
          title="Este cobro venció"
          text={`Pídele a ${requester.name} un enlace nuevo para pagar.`}
        />
      )}
      {state === "unavailable" && !unresolved && (
        <Notice
          title="Este cobro aún no puede recibir pagos"
          text={`Avísale a ${requester.name} que no pudiste pagar.`}
        />
      )}

      {state !== "paid" && unresolved && (
        <section className="panel stack" role="status">
          <h2 className="section-title">Estamos verificando un pago anterior</h2>
          <p className="text-muted-foreground">
            Un intento de pago anterior todavía podría confirmarse, así que no generamos otro código
            ni debes pagar de nuevo. Si ya pagaste, aquí aparecerá la confirmación en cuanto el
            banco la reporte; esta página se actualiza sola.
          </p>
          <p className="text-sm text-muted-foreground">
            Si pasa mucho tiempo sin confirmación, avísale a {requester.name} y conserva el
            comprobante de tu banco con la referencia {checkout.reference}.
          </p>
          <Form
            className="stack"
            submit="Revisar estado"
            variant="secondary"
            fallback="No pudimos revisar el pago. Intenta de nuevo."
            onSubmit={onRefresh}
          />
        </section>
      )}

      {state === "open" && !attempt && !unresolved && (
        <section className="panel stack">
          <h2 className="section-title">Elige cómo pagar</h2>
          <p className="text-muted-foreground">
            Pagas desde la app de tu banco con CoDi. No necesitas cuenta de Cozi ni dar tu teléfono.
          </p>
          {checkout.live ? (
            <Form
              className="stack"
              submit="Usar un código QR"
              fallback="No pudimos generar el QR. Intenta de nuevo."
              onSubmit={onStart}
            />
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              Los pagos desde este enlace aún no están disponibles. Intenta más tarde.
            </p>
          )}
        </section>
      )}

      {state === "open" && attempt && (
        <section className="panel stack">
          <h2 className="section-title">Paga con CoDi</h2>
          {qrImage && (
            <figure className="space-y-2">
              <img
                src={qrImage}
                alt="Código QR de CoDi para este cobro"
                className="aspect-square w-full max-w-64 rounded-md bg-white p-3"
              />
              <Button
                onClick={() =>
                  void savePng(qrImage, `cozi-cobro-${checkout.publicId.slice(0, 8)}.png`)
                }
              >
                Guardar QR para pagar
              </Button>
            </figure>
          )}
          <dl className="grid gap-1">
            <Row label="Monto exacto" cents={outstandingCents} strong />
            <div className="flex justify-between gap-3 text-sm">
              <dt>Referencia en tu banco</dt>
              <dd className="break-all font-semibold">{checkout.reference}</dd>
            </div>
          </dl>
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            <li>Guarda la imagen del código QR.</li>
            <li>
              En la app de tu banco, busca <strong>CoDi</strong> y abre la imagen desde tu galería.
            </li>
            <li>Verifica el beneficiario y el monto en tu app bancaria. Confirma en tu banco.</li>
          </ol>
          <p className="text-sm text-muted-foreground">
            Si el nombre del beneficiario no te suena, confirma directamente con {requester.name}{" "}
            antes de pagar.
          </p>
          {attempt.confirming ? (
            <p role="status" className="font-semibold">
              Estamos confirmando tu pago
            </p>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              Esperando tu pago. Cuando lo confirmes en tu banco, aquí aparecerá el resultado.
            </p>
          )}
          <Form
            className="stack"
            submit="Ya pagué, revisar estado"
            variant="secondary"
            fallback="No pudimos revisar el pago. Intenta de nuevo."
            onSubmit={onRefresh}
          />
          <details>
            <summary className="cursor-pointer text-sm font-semibold">
              ¿No encuentras CoDi en tu app?
            </summary>
            <p className="mt-2 text-sm text-muted-foreground">
              Busca «CoDi» en la sección de pagos o transferencias. Si tu banco lo ofrece, sigue sus
              pasos de activación y vuelve a abrir este mismo enlace.
            </p>
          </details>
        </section>
      )}
    </main>
  );
}

/** Banks import PNG from the gallery; re-draw the small GIF QR large, crisp and with a quiet zone. */
async function savePng(source: string, filename: string) {
  try {
    const image = new Image();

    image.src = source;
    await image.decode();

    const size = 640;
    const margin = 64;
    const canvas = document.createElement("canvas");

    canvas.width = size;
    canvas.height = size;

    const context = canvas.getContext("2d");

    if (!context) {
      throw new Error("canvas unavailable");
    }

    context.fillStyle = "#fff";
    context.fillRect(0, 0, size, size);
    context.imageSmoothingEnabled = false;
    context.drawImage(image, margin, margin, size - margin * 2, size - margin * 2);

    const link = document.createElement("a");

    link.download = filename;
    link.href = canvas.toDataURL("image/png");
    link.click();
  } catch {
    toast.error("No pudimos guardar el QR. Mantén presionada la imagen para guardarla.");
  }
}

function Row({ label, cents, strong = false }: { label: string; cents: number; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 text-sm ${strong ? "font-bold" : ""}`}>
      <dt>{label}</dt>
      <dd>
        <Amount cents={cents} />
      </dd>
    </div>
  );
}

function Notice({ title, text }: { title: string; text?: string }) {
  return (
    <section className="panel stack" role="status">
      <h2 className="section-title">{title}</h2>
      {text && <p className="text-muted-foreground">{text}</p>}
    </section>
  );
}
