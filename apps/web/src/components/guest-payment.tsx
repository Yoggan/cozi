import { codiQrImage } from "@cozi/backend/convex/lib/codiQr";
import { Button } from "@cozi/ui/components/button";
import qrcode from "qrcode-generator";
import { useMemo } from "react";
import { toast } from "sonner";

import { Amount, Form } from "@/components/cozi";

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
      </details>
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
