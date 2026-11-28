import { fitWithin, RESIZED_PHOTO_QUALITY, RESIZED_PHOTO_TYPE } from "@cozi/backend/image-upload";

/**
 * Reduce una foto del navegador a un JPEG cuyo lado largo quepa en `maxSide`.
 * Las fotos son lo que más pesa en el egress de Convex, así que se reducen
 * aquí antes de subirlas.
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

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, RESIZED_PHOTO_TYPE, RESIZED_PHOTO_QUALITY);
    });

    if (!blob) {
      throw new Error("No pudimos reducir la foto.");
    }

    return new File([blob], file.name, { type: RESIZED_PHOTO_TYPE });
  } finally {
    bitmap.close();
  }
}
