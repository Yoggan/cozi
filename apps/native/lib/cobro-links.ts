// Inlined by Expo at build time; must stay a static `process.env.EXPO_PUBLIC_*` read.
const WEB_URL = process.env.EXPO_PUBLIC_WEB_URL ?? "https://cozi.yoggan.dev";

export function cobroUrl(publicId: string) {
  return `${WEB_URL.replace(/\/+$/, "")}/cobro/${encodeURIComponent(publicId)}`;
}
