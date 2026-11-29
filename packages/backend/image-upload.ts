import { ConvexError } from "convex/values";

import type { Id } from "./convex/_generated/dataModel";

export const PRODUCT_PHOTO_MAX_BYTES = 1024 * 1024;
export const AVATAR_MAX_BYTES = 1024 * 1024;
const PRODUCT_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

export const PRODUCT_PHOTO_ACCEPT = PRODUCT_PHOTO_TYPES.join(",");

/** Lado largo máximo al reducir fotos antes de subirlas. */
export const PRODUCT_PHOTO_MAX_SIDE = 800;
export const AVATAR_MAX_SIDE = 400;
export const RESIZED_PHOTO_TYPE = "image/jpeg";
export const RESIZED_ALPHA_TYPE = "image/webp";
export const RESIZED_PHOTO_QUALITY = 0.8;

/** Medidas que caben en `maxSide` sin deformar la foto ni agrandarla. */
export function fitWithin(width: number, height: number, maxSide: number) {
  const scale = Math.min(1, maxSide / Math.max(width, height));

  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function getProductPhotoValidationError(
  size: number,
  contentType: string | undefined,
): string | null {
  if (!contentType || !PRODUCT_PHOTO_TYPES.includes(contentType) || size === 0) {
    return "Elige una foto en formato JPG, PNG o WebP";
  }

  if (size > PRODUCT_PHOTO_MAX_BYTES) {
    return "La foto no puede pasar de 1 MB";
  }

  return null;
}

export function validateProductPhoto(size: number, contentType: string | undefined) {
  const message = getProductPhotoValidationError(size, contentType);

  if (message) {
    throw new ConvexError(message);
  }
}

function isUploadResponse(value: unknown): value is { storageId: Id<"_storage"> } {
  return (
    typeof value === "object" &&
    value !== null &&
    "storageId" in value &&
    typeof value.storageId === "string"
  );
}

export async function uploadImage(
  blob: Blob,
  contentType: string,
  generateUploadUrl: () => Promise<string>,
): Promise<Id<"_storage">> {
  const uploadUrl = await generateUploadUrl();

  const response = await fetch(uploadUrl, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: blob,
  });

  if (!response.ok) {
    throw new ConvexError("No pudimos subir la foto");
  }

  const body: unknown = await response.json();

  if (!isUploadResponse(body)) {
    throw new ConvexError("No pudimos subir la foto");
  }

  return body.storageId;
}
