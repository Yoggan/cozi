import { codiQrImage } from "@cozi/backend/convex/lib/codiQr";
import { Button } from "@cozi/ui/components/button";
import qrcode from "qrcode-generator";
import { useMemo } from "react";
import { toast } from "sonner";

import { Amount, Field, Form, field } from "@/components/cozi";

/** The saved-QR payment steps. Shared by the full checkout and a claimed share. */
export function QrPayment({
  attempt,
  amountCents,
  reference,
  requesterName,
  fileName,
  onRefresh,
}: {
  attempt: { confirming: boolean; qrString: string };
  amountCents: number;
  reference: string;
  requesterName: string;
  fileName: string;
  onRefresh: () => Promise<void>;
}) {
  const qrImage = useMemo(() => codiQrImage(attempt.qrString, qrcode), [attempt.qrString]);

  return (
    <section className="panel stack">
      <h2 className="section-title">Paga con CoDi</h2>
      {qrImage && (
        <figure className="space-y-2">
          <img
            src={qrImage}
            alt="Código QR de CoDi para este cobro"
            className="aspect-square w-full max-w-64 rounded-md bg-white p-3"
          />
          <Button onClick={() => void savePng(qrImage, fileName)}>Guardar QR para pagar</Button>
        </figure>
      )}
      <dl className="grid gap-1">
        <Row label="Monto exacto" cents={amountCents} strong />
        <div className="flex justify-between gap-3 text-sm">
          <dt>Referencia en tu banco</dt>
          <dd className="break-all font-semibold">{reference}</dd>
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
        Si el nombre del beneficiario no te suena, confirma directamente con {requesterName} antes
        de pagar.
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
        <p className="mt-2 text-sm text-muted-foreground">
          Ya generamos este código, así que no podemos cambiar a una notificación de tu banco: no
          sabemos si aún puede pagarse y podrías pagar dos veces. Usa este QR o espera su
          confirmación.
        </p>
      </details>
    </section>
  );
}

/**
 * Explicit opt-in to a CoDi notification when the QR cannot be imported. The number is typed
 * here, used once for this notification and not kept.
 */
export function NotificationOptIn({
  onSend,
  hint,
}: {
  onSend: (phone: string) => Promise<void>;
  hint?: string;
}) {
  return (
    <details>
      <summary className="cursor-pointer text-sm font-semibold">
        ¿No puedes importar el QR? Pide una notificación a tu banco
      </summary>
      <Form
        className="stack mt-2"
        submit="Enviar notificación a mi banco"
        fallback="No pudimos enviar la notificación. Intenta de nuevo."
        onSubmit={async (data) => {
          if (data.get("optIn") !== "on") {
            throw new Error("Acepta recibir la notificación para continuar.");
          }

          await onSend(field(data, "phone"));
        }}
      >
        <p className="text-sm text-muted-foreground">
          Tu banco te avisa en este mismo celular y apruebas el pago desde su app. Solo funciona si
          tu banco ya tiene CoDi activo en ese número. Elegir una notificación reemplaza al QR: no
          podrás cambiar después.
        </p>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="optIn" required className="mt-1" />
          <span>Quiero que mi banco me envíe una notificación de CoDi para este cobro.</span>
        </label>
        <Field
          name="phone"
          label="Celular activo en CoDi"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          required
          hint={hint ?? "Lo usamos solo para enviar esta notificación y no lo guardamos."}
        />
      </Form>
    </details>
  );
}

/** What the guest does next after asking for a bank notification. */
export function NotificationStatus({
  push,
  amountCents,
  reference,
  requesterName,
  onRefresh,
}: {
  push: { confirming: boolean };
  amountCents: number;
  reference: string;
  requesterName: string;
  onRefresh: () => Promise<void>;
}) {
  return (
    <section className="panel stack">
      <h2 className="section-title">Aprueba el pago en tu banco</h2>
      <dl className="grid gap-1">
        <Row label="Monto exacto" cents={amountCents} strong />
        <div className="flex justify-between gap-3 text-sm">
          <dt>Referencia en tu banco</dt>
          <dd className="break-all font-semibold">{reference}</dd>
        </div>
      </dl>
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>Abre la notificación de CoDi en tu celular, o la app de tu banco.</li>
        <li>
          Verifica el beneficiario y el monto. Si el nombre no te suena, confirma con{" "}
          {requesterName}.
        </li>
        <li>Aprueba el pago en tu banco y vuelve a esta página.</li>
      </ol>
      {push.confirming ? (
        <p role="status" className="font-semibold">
          Estamos confirmando tu pago
        </p>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          Notificación enviada. Esperando tu aprobación; aquí aparecerá el resultado.
        </p>
      )}
      <Form
        className="stack"
        submit="Ya aprobé, revisar estado"
        variant="secondary"
        fallback="No pudimos revisar el pago. Intenta de nuevo."
        onSubmit={onRefresh}
      />
      <p className="text-sm text-muted-foreground">
        Si no te llega, no generamos un QR ni otra notificación para no cobrarte dos veces. Avísale
        a {requesterName} y conserva la referencia {reference}.
      </p>
    </section>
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

export function Row({
  label,
  cents,
  strong = false,
}: {
  label: string;
  cents: number;
  strong?: boolean;
}) {
  return (
    <div className={`flex justify-between gap-3 text-sm ${strong ? "font-bold" : ""}`}>
      <dt>{label}</dt>
      <dd>
        <Amount cents={cents} />
      </dd>
    </div>
  );
}

export function Notice({ title, text }: { title: string; text?: string }) {
  return (
    <section className="panel stack" role="status">
      <h2 className="section-title">{title}</h2>
      {text && <p className="text-muted-foreground">{text}</p>}
    </section>
  );
}
