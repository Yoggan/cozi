import qrcode from "qrcode-generator";

import type { Doc } from "../_generated/dataModel";
import { codiQrImage } from "../lib/codiQr";

export function legacyQrImageUrl(
  payment: Pick<Doc<"payments">, "qrImageUrl" | "qrString" | "status">,
  supportsQrString: boolean | undefined,
): string | undefined {
  if (
    !supportsQrString &&
    !payment.qrImageUrl &&
    payment.qrString &&
    (payment.status === "pending" || payment.status === "processing")
  ) {
    return codiQrImage(payment.qrString, qrcode);
  }

  return payment.qrImageUrl;
}
