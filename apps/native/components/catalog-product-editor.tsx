import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import {
  PRODUCT_PHOTO_MAX_BYTES,
  PRODUCT_PHOTO_MAX_SIDE,
  uploadImage,
  validateProductPhoto,
} from "@cozi/backend/image-upload";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { Image } from "expo-image";
import { launchImageLibraryAsync } from "expo-image-picker";
import type { ImagePickerAsset } from "expo-image-picker";
import { Button, cn, Input, Label, Spinner, Text, TextField, useToast } from "heroui-native";
import { useEffect, useRef, useState } from "react";
import { Modal, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated, { FadeInDown } from "react-native-reanimated";

import { Container } from "@/components/container";
import { useAppTheme } from "@/contexts/app-theme-context";
import { resizeForUpload } from "@/lib/image-resize";
import { parseAmountToCents } from "@/lib/money";

export type CatalogProduct = FunctionReturnType<typeof api.products.listByBusiness>[number];

const PENDING_UPLOAD_SAFETY_MS = 60 * 1000;

export function CatalogProductEditor({
  businessId,
  product,
  onClose,
}: {
  businessId: Id<"businesses">;
  product: CatalogProduct | null;
  onClose: () => void;
}) {
  const createProduct = useMutation(api.products.create);
  const updateProduct = useMutation(api.products.update);
  const generatePhotoUploadUrl = useMutation(api.products.generatePhotoUploadUrl);
  const stagePhotoUpload = useMutation(api.products.stagePhotoUpload);
  const discardPendingPhoto = useMutation(api.products.discardPendingPhoto);
  const { toast } = useToast();
  const { isImmersive, cardColor, cardBorder } = useAppTheme();

  const editingId = product?._id;
  const [name, setName] = useState(product?.name ?? "");
  const [price, setPrice] = useState(product ? (product.priceCents / 100).toFixed(2) : "");
  const [category, setCategory] = useState(product?.category ?? "");
  const [description, setDescription] = useState(product?.description ?? "");
  const [stock, setStock] = useState(String(product?.stock ?? ""));
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isPickingPhoto, setIsPickingPhoto] = useState(false);
  const [photoDraft, setPhotoDraft] = useState<ImagePickerAsset | null>();

  const pendingUploadRef = useRef<{
    uri: string;
    storageId: Id<"_storage">;
    expiresAt: number;
  } | null>(null);

  const formBusy = isSaving || isPickingPhoto;
  const currentPhotoUrl = product?.imageUrl;
  const photoUri = photoDraft === undefined ? currentPhotoUrl : photoDraft?.uri;

  function discardPendingUpload() {
    const pending = pendingUploadRef.current;
    pendingUploadRef.current = null;

    if (pending) {
      void discardPendingPhoto({ businessId, storageId: pending.storageId }).catch(() => {});
    }
  }

  useEffect(
    () => () => {
      const pending = pendingUploadRef.current;
      pendingUploadRef.current = null;

      if (pending) {
        void discardPendingPhoto({ businessId, storageId: pending.storageId }).catch(() => {});
      }
    },
    [businessId, discardPendingPhoto],
  );

  const glass = isImmersive
    ? { backgroundColor: cardColor, borderColor: cardBorder, borderWidth: 1 }
    : undefined;

  const textPrimary = isImmersive ? { color: "#FFFFFF" } : undefined;
  const textSecondary = isImmersive ? { color: "rgba(255,255,255,0.70)" } : undefined;

  async function handlePickPhoto() {
    if (formBusy) {
      return;
    }

    setFormError(null);
    setIsPickingPhoto(true);

    try {
      const result = await launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.7,
      });

      if (!result.canceled) {
        const asset = result.assets[0];

        if (pendingUploadRef.current && pendingUploadRef.current.uri !== asset?.uri) {
          discardPendingUpload();
        }

        setPhotoDraft(asset);
      }
    } catch {
      setFormError("No pudimos abrir tus fotos");
    } finally {
      setIsPickingPhoto(false);
    }
  }

  async function handleSave() {
    if (formBusy) {
      return;
    }

    const priceCents = parseAmountToCents(price);

    if (!name.trim()) {
      setFormError("Escribe el nombre del producto");

      return;
    }

    if (priceCents === null || priceCents < 100) {
      setFormError("Escribe un precio válido (mínimo $1 MXN)");

      return;
    }

    let stockValue: number | null = null;

    if (stock.trim()) {
      const parsed = Number(stock.trim());

      if (!Number.isInteger(parsed) || parsed < 0) {
        setFormError("El inventario debe ser un entero mayor o igual a 0");

        return;
      }

      stockValue = parsed;
    }

    setFormError(null);
    setIsSaving(true);

    try {
      let imageStorageId: Id<"_storage"> | null | undefined =
        photoDraft === null ? null : undefined;

      if (photoDraft) {
        const reusablePending =
          pendingUploadRef.current?.uri === photoDraft.uri &&
          pendingUploadRef.current.expiresAt - PENDING_UPLOAD_SAFETY_MS > Date.now()
            ? pendingUploadRef.current
            : null;

        if (reusablePending) {
          imageStorageId = reusablePending.storageId;
        } else {
          discardPendingUpload();

          const resized = await resizeForUpload(
            photoDraft,
            PRODUCT_PHOTO_MAX_SIDE,
            PRODUCT_PHOTO_MAX_BYTES,
          );

          const local = await fetch(resized.uri);
          const blob = await local.blob();

          validateProductPhoto(blob.size, resized.mimeType);

          const uploadedId = await uploadImage(blob, resized.mimeType, () =>
            generatePhotoUploadUrl({ businessId }),
          );

          const staged = await stagePhotoUpload({
            businessId,
            storageId: uploadedId,
          });

          if (staged.status === "rejected") {
            throw new ConvexError(staged.message);
          }

          pendingUploadRef.current = {
            uri: photoDraft.uri,
            storageId: staged.storageId,
            expiresAt: staged.expiresAt,
          };
          imageStorageId = staged.storageId;
        }
      }

      if (editingId) {
        await updateProduct({
          productId: editingId,
          name: name.trim(),
          description: description.trim(),
          priceCents,
          category: category.trim(),
          imageStorageId,
          stock: stockValue,
        });
        toast.show({ variant: "success", label: "Producto actualizado" });
      } else {
        await createProduct({
          businessId,
          name: name.trim(),
          description: description.trim(),
          priceCents,
          category: category.trim(),
          imageStorageId: imageStorageId ?? undefined,
          stock: stockValue ?? undefined,
        });
        toast.show({ variant: "success", label: "Producto agregado" });
      }

      pendingUploadRef.current = null;
      onClose();
    } catch (error) {
      if (error instanceof ConvexError && error.data === "No encontramos la foto") {
        pendingUploadRef.current = null;
      }

      setFormError(
        error instanceof ConvexError && typeof error.data === "string"
          ? error.data
          : "No pudimos guardar el producto",
      );
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => {
        if (!formBusy) {
          onClose();
        }
      }}
    >
      <Container isScrollable={false} showBackdrop={false}>
        <KeyboardAwareScrollView
          contentContainerStyle={{ padding: 16, paddingTop: 52 }}
          keyboardShouldPersistTaps="handled"
        >
          <View className="flex-row items-center justify-between gap-3">
            <Text
              accessibilityRole="header"
              className="flex-1 text-xl font-semibold"
              style={textPrimary}
            >
              {editingId ? "Editar producto" : "Nuevo producto"}
            </Text>
            <Button size="sm" variant="secondary" isDisabled={formBusy} onPress={() => onClose()}>
              <Button.Label>Cerrar</Button.Label>
            </Button>
          </View>
          <Animated.View
            entering={FadeInDown.duration(220)}
            className={cn("mt-4 gap-3 rounded-2xl p-4", !isImmersive && "bg-surface")}
            style={glass}
          >
            <TextField>
              <Label>Nombre del producto</Label>
              <Input
                accessibilityLabel="Nombre del producto"
                value={name}
                onChangeText={setName}
                placeholder="Ej. Café americano"
                autoCapitalize="sentences"
              />
            </TextField>

            <TextField>
              <Label>Precio (MXN)</Label>
              <Input
                accessibilityLabel="Precio (MXN)"
                value={price}
                onChangeText={setPrice}
                placeholder="45.00"
                keyboardType="decimal-pad"
              />
            </TextField>

            <TextField>
              <Label>Categoría</Label>
              <Input
                accessibilityLabel="Categoría"
                value={category}
                onChangeText={setCategory}
                placeholder="Ej. Bebidas"
              />
            </TextField>

            <TextField>
              <Label>Descripción</Label>
              <Input
                accessibilityLabel="Descripción"
                value={description}
                onChangeText={setDescription}
                placeholder="Opcional"
                autoCapitalize="sentences"
              />
            </TextField>

            <TextField>
              <Label>Inventario</Label>
              <Input
                accessibilityLabel="Inventario"
                value={stock}
                onChangeText={setStock}
                placeholder="Sin límite"
                accessibilityHint="Déjalo vacío para vender sin límite de inventario."
                keyboardType="number-pad"
              />
            </TextField>

            <View className="gap-2">
              <Text className="text-sm font-medium" style={textPrimary}>
                Foto (opcional)
              </Text>
              {photoUri ? (
                <Image source={photoUri} style={{ width: 80, height: 80, borderRadius: 8 }} />
              ) : null}
              <Text className="text-xs text-muted" style={textSecondary}>
                {photoDraft === null
                  ? "La foto se quitará al guardar."
                  : "JPG, PNG o WebP. La reducimos antes de subirla."}
              </Text>
              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={formBusy}
                  onPress={handlePickPhoto}
                >
                  <Button.Label>{photoUri ? "Reemplazar foto" : "Elegir foto"}</Button.Label>
                </Button>
                {currentPhotoUrl && photoDraft !== null ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={formBusy}
                    onPress={() => {
                      discardPendingUpload();
                      setPhotoDraft(null);
                    }}
                  >
                    <Button.Label>Quitar foto</Button.Label>
                  </Button>
                ) : null}
                {photoDraft !== undefined ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={formBusy}
                    onPress={() => {
                      discardPendingUpload();
                      setPhotoDraft(undefined);
                    }}
                  >
                    <Button.Label>Deshacer cambio de foto</Button.Label>
                  </Button>
                ) : null}
              </View>
            </View>
          </Animated.View>
        </KeyboardAwareScrollView>
        <View className="gap-2 px-4 pb-3 pt-2">
          {formError ? (
            <Text accessibilityRole="alert" className="text-sm font-medium text-danger">
              {formError}
            </Text>
          ) : null}
          <Button
            accessibilityLabel={
              isSaving ? "Guardando producto" : editingId ? "Guardar producto" : "Agregar producto"
            }
            accessibilityState={{ busy: isSaving }}
            isDisabled={formBusy}
            onPress={handleSave}
          >
            {isSaving ? (
              <Spinner size="sm" color="default" />
            ) : (
              <Button.Label>{editingId ? "Guardar producto" : "Agregar producto"}</Button.Label>
            )}
          </Button>
        </View>
      </Container>
    </Modal>
  );
}
