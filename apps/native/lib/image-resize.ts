import { fitWithin, RESIZED_PHOTO_QUALITY } from "@cozi/backend/image-upload";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";

export type LocalPhoto = { uri: string; width: number; height: number };

/**
 * Reduce una foto local a un JPEG cuyo lado largo quepa en `maxSide`.
 * Son las fotos las que pesan más en el egress de Convex, así que se reducen
 * en el teléfono antes de subirlas.
 */
export async function resizeForUpload(
  photo: LocalPhoto,
  maxSide: number,
): Promise<{ uri: string; width: number; height: number }> {
  const rendered = await ImageManipulator.manipulate(photo.uri)
    .resize(fitWithin(photo.width, photo.height, maxSide))
    .renderAsync();

  const saved = await rendered.saveAsync({
    compress: RESIZED_PHOTO_QUALITY,
    format: SaveFormat.JPEG,
  });

  return { uri: saved.uri, width: saved.width, height: saved.height };
}
