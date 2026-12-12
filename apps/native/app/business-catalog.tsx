import { stockLabel } from "../../shared/business-orders";
import { api } from "@cozi/backend/convex/_generated/api";
import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import { Button, Chip, cn, Switch, Text, useThemeColor, useToast } from "heroui-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";

import { CatalogProductEditor } from "@/components/catalog-product-editor";
import type { CatalogProduct } from "@/components/catalog-product-editor";
import { Container } from "@/components/container";
import { Icon } from "@/components/icon";
import { useAppTheme } from "@/contexts/app-theme-context";
import { useProfile } from "@/contexts/profile-context";
import { formatMxn } from "@/lib/money";

export default function BusinessCatalogScreen() {
  const profile = useProfile();
  const business = profile.business;

  const products = useQuery(
    api.products.listByBusiness,
    business ? { businessId: business._id, includeInactive: true, limit: 100 } : "skip",
  );

  const updateProduct = useMutation(api.products.update);
  const { toast } = useToast();
  const { isImmersive, cardColor, cardBorder } = useAppTheme();
  const muted = useThemeColor("muted");

  // undefined: closed, null: create, product: edit.
  const [selectedProduct, setSelectedProduct] = useState<CatalogProduct | null>();
  const [togglingId, setTogglingId] = useState<Id<"products"> | null>(null);

  const glass = isImmersive
    ? { backgroundColor: cardColor, borderColor: cardBorder, borderWidth: 1 }
    : undefined;

  const textPrimary = isImmersive ? { color: "#FFFFFF" } : undefined;
  const textSecondary = isImmersive ? { color: "rgba(255,255,255,0.70)" } : undefined;
  const iconMuted = isImmersive ? "rgba(255,255,255,0.70)" : muted;

  async function handleToggle(product: CatalogProduct) {
    setTogglingId(product._id);

    try {
      await updateProduct({ productId: product._id, active: !product.active });
    } catch (error) {
      toast.show({
        variant: "danger",
        label: error instanceof Error ? error.message : "No pudimos cambiar la disponibilidad",
      });
    } finally {
      setTogglingId(null);
    }
  }

  if (!business) {
    return (
      <Container className="px-4 pt-6">
        <Text className="text-sm text-muted">Todavía no tienes un negocio.</Text>
      </Container>
    );
  }

  return (
    <Container className="px-4 pt-4">
      <Animated.View
        entering={FadeInDown.duration(220)}
        className="flex-row items-center justify-between gap-3"
      >
        <View className="flex-1">
          <Text
            accessibilityRole="header"
            className="text-2xl font-semibold tracking-tight text-foreground"
            style={textPrimary}
          >
            Catálogo
          </Text>
          <Text className="mt-0.5 text-sm text-muted" style={textSecondary}>
            Lo que tus clientes pueden pedir.
          </Text>
        </View>
        <Button
          className="min-h-12"
          accessibilityLabel="Agregar producto"
          size="sm"
          variant="secondary"
          onPress={() => setSelectedProduct(null)}
        >
          <Button.Label>Agregar</Button.Label>
        </Button>
      </Animated.View>

      {selectedProduct !== undefined ? (
        <CatalogProductEditor
          businessId={business._id}
          product={selectedProduct}
          onClose={() => setSelectedProduct(undefined)}
        />
      ) : null}

      <Animated.View
        entering={FadeInDown.duration(220).delay(80)}
        className={cn("mt-4 rounded-2xl px-4", !isImmersive && "bg-surface")}
        style={glass}
      >
        {products === undefined ? (
          <View
            className="py-6"
            accessible
            accessibilityRole="progressbar"
            accessibilityState={{ busy: true }}
            accessibilityLabel="Cargando productos"
          >
            <Text className="text-center text-sm text-muted" style={textSecondary}>
              Cargando productos…
            </Text>
          </View>
        ) : products.length === 0 ? (
          <View className="items-center py-8">
            <Icon name="pricetags-outline" size={24} color={iconMuted} />
            <Text className="mt-2 text-sm font-medium text-foreground" style={textPrimary}>
              Sin productos todavía
            </Text>
            <Text className="mt-1 text-center text-xs text-muted" style={textSecondary}>
              Agrega tu primer producto para empezar a vender.
            </Text>
          </View>
        ) : (
          products.map((product, index) => (
            <View
              key={product._id}
              className={cn(
                "flex-row items-center gap-3 py-3",
                index > 0 && "border-t border-border",
              )}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Editar ${product.name}, ${formatMxn(product.priceCents)}, ${product.category ?? "Sin categoría"}, ${stockLabel(product.stock)}, ${product.active ? "visible" : "oculto"}`}
                onPress={() => setSelectedProduct(product)}
                className="min-h-12 flex-1 justify-center"
              >
                <View className="flex-row items-center gap-2">
                  <Text
                    className="flex-shrink text-sm font-medium text-foreground"
                    style={textPrimary}
                  >
                    {product.name}
                  </Text>
                  {!product.active ? (
                    <Chip size="sm" variant="soft" color="default">
                      <Chip.Label>Inactivo</Chip.Label>
                    </Chip>
                  ) : null}
                </View>
                <Text className="mt-0.5 text-[13px] tabular-nums text-muted" style={textSecondary}>
                  {formatMxn(product.priceCents)} · {product.category ?? "Sin categoría"}
                </Text>
                <Text className="mt-0.5 text-[13px] tabular-nums text-muted" style={textSecondary}>
                  {stockLabel(product.stock)}
                </Text>
              </Pressable>
              <Switch
                accessibilityLabel={`Disponibilidad de ${product.name}`}
                accessibilityState={{ busy: togglingId === product._id }}
                isSelected={product.active}
                isDisabled={togglingId === product._id}
                onSelectedChange={() => handleToggle(product)}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Editar ${product.name}`}
                onPress={() => setSelectedProduct(product)}
                className="size-12 items-center justify-center"
              >
                <Icon name="create-outline" size={18} color={iconMuted} />
              </Pressable>
            </View>
          ))
        )}
      </Animated.View>

      <View
        className={cn(
          "mt-4 flex-row items-start gap-2 rounded-2xl px-4 py-3",
          !isImmersive && "bg-surface",
        )}
        style={glass}
      >
        <Icon name="information-circle-outline" size={16} color={muted} />
        <Text className="flex-1 text-xs leading-5 text-muted" style={textSecondary}>
          Los productos inactivos no aparecen en tu perfil público. El inventario se descuenta al
          pagar. Si dejas el campo vacío, puedes vender sin límite de inventario.
        </Text>
      </View>

      {/* Lets the last card scroll above the floating tab bar. */}
      <View className="h-28" />
    </Container>
  );
}
