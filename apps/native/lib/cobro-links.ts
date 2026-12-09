// Inlined by Expo at build time; must stay a static `process.env.EXPO_PUBLIC_*` read.
const rawWebUrl: unknown = process.env.EXPO_PUBLIC_WEB_URL;

const WEB_URL =
  typeof rawWebUrl === "string" && rawWebUrl.trim().length > 0
    ? rawWebUrl.trim()
    : "https://cozi.yoggan.dev";

export function cobroUrl(publicId: string) {
  return `${WEB_URL.replace(/\/+$/, "")}/cobro/${encodeURIComponent(publicId)}`;
}

export function paymentLink(handle: string) {
  return `${WEB_URL.replace(/\/+$/, "")}/send?handle=${encodeURIComponent(handle)}`;
}
