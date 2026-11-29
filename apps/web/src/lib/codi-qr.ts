import qrcode from "qrcode-generator";

export function codiQrImage(qrString: string): string {
  const utf8ByteString = encodeURIComponent(qrString).replaceAll(
    /%([0-9A-F]{2})/g,
    (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)),
  );

  const qr = qrcode(0, "M");
  qr.addData(utf8ByteString);
  qr.make();

  return qr.createDataURL(4);
}
