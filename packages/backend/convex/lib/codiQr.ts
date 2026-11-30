import type qrcode from "qrcode-generator";

export function codiQrImage(qrString: string, encode: typeof qrcode): string {
  const utf8ByteString = encodeURIComponent(qrString).replaceAll(
    /%([0-9A-F]{2})/g,
    (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)),
  );

  const qr = encode(0, "M");
  qr.addData(utf8ByteString);
  qr.make();

  return qr.createDataURL(4);
}
