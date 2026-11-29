import { fitWithin, RESIZED_PHOTO_QUALITY, RESIZED_PHOTO_TYPE } from "@cozi/backend/image-upload";

/**
 * Reduce una foto del navegador antes de subirla; las fotos son lo que más pesa
 * en el egress de Convex.
 *
 * JPEG no tiene transparencia y el navegador la rellena de negro, así que una
 * foto con píxeles transparentes se queda en PNG.
 */
export async function resizeImageFile(file: File, maxSide: number): Promise<File> {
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

    const keepsAlpha = hasTransparency(context, width, height);
    const type = keepsAlpha ? "image/png" : RESIZED_PHOTO_TYPE;

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, type, RESIZED_PHOTO_QUALITY);
    });

    if (!blob) {
      throw new Error("No pudimos reducir la foto.");
    }

    return new File([blob], file.name, { type });
  } finally {
    bitmap.close();
  }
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
