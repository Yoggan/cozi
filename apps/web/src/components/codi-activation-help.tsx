/**
 * Plain-Spanish CoDi activation help for a guest who saved the QR and got stuck.
 * Presentation only: it never starts, renews or replaces a payment attempt, so the
 * existing QR stays the one payable attempt for this Request.
 */
export function CodiActivationHelp({
  requesterName,
  returnTo,
}: {
  requesterName: string;
  /** Anchor of the same Request's QR section, so "volver" never leaves the page. */
  returnTo: string;
}) {
  return (
    <details>
      <summary className="cursor-pointer text-sm font-semibold">
        ¿No encuentras CoDi o tu banco no te deja pagar?
      </summary>
      <div className="mt-2 space-y-3 text-sm text-muted-foreground">
        <p>
          CoDi es una función de la app de tu banco. Cozi no la activa por ti: la activas tú en tu
          banco y después pagas con el QR que ya guardaste.
        </p>
        <ol className="list-decimal space-y-1 pl-5">
          <li>
            Abre la app de tu banco y busca <strong>CoDi</strong> en pagos, transferencias o el menú
            principal.
          </li>
          <li>
            Si te pide activarlo, sigue los pasos del banco. Normalmente necesitas el número de
            celular que tienes registrado con ellos.
          </li>
          <li>
            Ya activo, elige pagar con QR y abre la imagen que guardaste desde tu galería. Verifica
            el beneficiario y el monto antes de confirmar.
          </li>
        </ol>
        <p>
          <strong>Si tu banco no ofrece CoDi</strong> no podrás pagar este cobro desde esa app. Usa
          otra cuenta o banco que sí lo tenga, o avísale a {requesterName} para acordar cómo pagar.
        </p>
        <p>
          No necesitas generar otro código ni pagar dos veces: es el mismo cobro y el mismo QR.
          Cuando termines, vuelve a este enlace y revisa el estado.
        </p>
        <a href={returnTo} className="inline-block font-semibold underline">
          Volver a mi cobro
        </a>
      </div>
    </details>
  );
}
