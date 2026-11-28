import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { AVATAR_MAX_SIDE, RESIZED_PHOTO_TYPE, uploadImage } from "@cozi/backend/image-upload";

import type { LocalPhoto } from "@/lib/image-resize";
import { resizeForUpload } from "@/lib/image-resize";

/**
 * Sube una imagen local a Convex Storage y devuelve el id del archivo.
 * La reduce a un JPEG pequeño antes de subirla; el `uploadUrl` lo emite
 * `api.users.generateAvatarUploadUrl`.
 */
export async function uploadAvatar(
  photo: LocalPhoto,
  generateUploadUrl: () => Promise<string>,
): Promise<Id<"_storage">> {
  const resized = await resizeForUpload(photo, AVATAR_MAX_SIDE);
  const local = await fetch(resized.uri);
  const blob = await local.blob();

  return await uploadImage(blob, RESIZED_PHOTO_TYPE, generateUploadUrl);
}
