import { fitWithin, RESIZED_PHOTO_QUALITY, RESIZED_PHOTO_TYPE } from "@cozi/backend/image-upload";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";

export type LocalPhoto = {
  uri: string;
  width: number;
  height: number;
  mimeType?: string;
};

export type ResizedPhoto = { uri: string; mimeType: string };

/**
 * Reduce una foto local antes de subirla. Son las fotos las que pesan más en el
 * egress de Convex, así que se reducen en el teléfono.
 *
 * PNG y WebP pueden traer transparencia y JPEG la convierte en negro, así que
 * esas se guardan como PNG; el resto va como JPEG.
 */
export async function resizeForUpload(photo: LocalPhoto, maxSide: number): Promise<ResizedPhoto> {
  const keepsAlpha = photo.mimeType === "image/png" || photo.mimeType === "image/webp";

  if (photo.width <= 0 || photo.height <= 0) {
    return { uri: photo.uri, mimeType: photo.mimeType ?? RESIZED_PHOTO_TYPE };
  }

  const rendered = await ImageManipulator.manipulate(photo.uri)
    .resize(fitWithin(photo.width, photo.height, maxSide))
    .renderAsync();

  const saved = await rendered.saveAsync({
    compress: RESIZED_PHOTO_QUALITY,
    format: keepsAlpha ? SaveFormat.PNG : SaveFormat.JPEG,
  });

  return { uri: saved.uri, mimeType: keepsAlpha ? "image/png" : RESIZED_PHOTO_TYPE };
}
