import { fitWithin, RESIZED_PHOTO_QUALITY, RESIZED_PHOTO_TYPE } from "@cozi/backend/image-upload";

/**
 * Reduce una foto del navegador antes de subirla; las fotos son lo que más pesa
 * en el egress de Convex.
 *
 * JPEG no tiene transparencia y el navegador la rellena de negro, así que una
 * foto con píxeles transparentes se queda en PNG mientras quepa en `maxBytes`.
 */
export async function resizeImageFile(
  file: File,
  maxSide: number,
  maxBytes: number,
): Promise<File> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });

  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height, maxSide);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext("2d");

    if (!context) {
      throw new Error("No pudimos reducir la foto.");
    }

    context.drawImage(bitmap, 0, 0, width, height);

    if (hasTransparency(context, width, height)) {
      const png = await encode(canvas, "image/png");
      const type = pickOutputType(true, png.size, maxBytes);

      if (type === "image/png") {
        return new File([png], file.name, { type });
      }
    }

    // Un PNG transparente que no cabe se aplana sobre blanco: es mejor una foto
    // opaca que una foto negra o un error de tamaño.
    context.clearRect(0, 0, width, height);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);

    const jpeg = await encode(canvas, RESIZED_PHOTO_TYPE);

    return new File([jpeg], file.name, { type: RESIZED_PHOTO_TYPE });
  } finally {
    bitmap.close();
  }
}

export function pickOutputType(hasAlpha: boolean, pngBytes: number, maxBytes: number) {
  return hasAlpha && pngBytes <= maxBytes ? "image/png" : RESIZED_PHOTO_TYPE;
}

async function encode(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, type, RESIZED_PHOTO_QUALITY);
  });

  if (!blob) {
    throw new Error("No pudimos reducir la foto.");
  }

  return blob;
}

function hasTransparency(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  const { data } = context.getImageData(0, 0, width, height);

  for (let index = 3; index < data.length; index += 4) {
    if (data[index] !== undefined && data[index] < 255) {
      return true;
    }
  }

  return false;
}
