import {
  fitWithin,
  RESIZED_ALPHA_TYPE,
  RESIZED_PHOTO_QUALITY,
  RESIZED_PHOTO_TYPE,
} from "@cozi/backend/image-upload";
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
 * JPEG no tiene transparencia, así que un PNG o WebP se guarda como WebP, que la
 * conserva y pesa casi como un JPEG. Si aun así no cabe en `maxBytes` se achica
 * otra vez antes de rendirse, porque aplanarlo lo dejaría con fondo negro.
 */
export async function resizeForUpload(
  photo: LocalPhoto,
  maxSide: number,
  maxBytes: number,
): Promise<ResizedPhoto> {
  const type = mayHaveAlpha(photo) ? RESIZED_ALPHA_TYPE : RESIZED_PHOTO_TYPE;

  if (photo.width <= 0 || photo.height <= 0) {
    return { uri: photo.uri, mimeType: photo.mimeType ?? RESIZED_PHOTO_TYPE };
  }

  const saved = await shrink(photo, maxSide, type);

  if ((await sizeOf(saved.uri)) <= maxBytes) {
    return saved;
  }

  return await shrink(photo, Math.max(1, Math.round(maxSide / 2)), type);
}

function mayHaveAlpha(photo: LocalPhoto): boolean {
  if (photo.mimeType) {
    return photo.mimeType === "image/png" || photo.mimeType === "image/webp";
  }

  return /\.(png|webp)$/i.test(photo.uri);
}

async function shrink(photo: LocalPhoto, maxSide: number, mimeType: string): Promise<ResizedPhoto> {
  const rendered = await ImageManipulator.manipulate(photo.uri)
    .resize(fitWithin(photo.width, photo.height, maxSide))
    .renderAsync();

  const saved = await rendered.saveAsync({
    compress: RESIZED_PHOTO_QUALITY,
    format:
      mimeType === "image/jpeg"
        ? SaveFormat.JPEG
        : mimeType === "image/webp"
          ? SaveFormat.WEBP
          : SaveFormat.PNG,
  });

  return { uri: saved.uri, mimeType };
}

async function sizeOf(uri: string): Promise<number> {
  const local = await fetch(uri);
  const blob = await local.blob();

  return blob.size;
}
