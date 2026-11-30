import { PeyHttpError } from "../pey/client";

/**
 * Un rechazo definitivo de Pey al crear el cobro: el cobro no existe del lado del
 * proveedor y el intento se puede liberar de inmediato. Timeouts, 429 y 5xx son
 * ambiguos: Pey pudo haber enviado el push, así que el intento no se libera.
 */
export function isDefinitiveProvisioningFailure(error: unknown): boolean {
  return (
    error instanceof PeyHttpError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  );
}
