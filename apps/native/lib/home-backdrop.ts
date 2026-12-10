export const HOME_BACKDROP_HEIGHT = 470;
const PARALLAX_FACTOR = 0.65;
const OVERSCROLL_SCALE_DIVISOR = 1200;
const MAX_OVERSCROLL_SCALE_DELTA = 0.1;
const HEADER_SCRIM_SCROLL_DISTANCE = 120;
const HEADER_SCRIM_MAX_OPACITY = 0.85;

export type BackdropTransform = {
  translateY: number;
  scale: number;
};

/**
 * Parallax and overscroll transform for the immersive home backdrop, mounted
 * outside the ScrollView at top: 0 with default center transformOrigin.
 *
 * Scrolling down (scrollY > 0) shifts the backdrop upward at 0.65x content
 * speed and clamps once fully off-screen. Pulling down (scrollY < 0 on iOS)
 * zooms gently while offsetting translateY so the top edge stays anchored at 0.
 */
export function computeBackdropTransform(
  scrollY: number,
  height: number = HOME_BACKDROP_HEIGHT,
): BackdropTransform {
  "worklet";

  if (!Number.isFinite(scrollY) || !Number.isFinite(height) || height <= 0) {
    return { translateY: 0, scale: 1 };
  }

  if (scrollY > 0) {
    return {
      translateY: Math.max(-scrollY * PARALLAX_FACTOR, -height),
      scale: 1,
    };
  }

  if (scrollY < 0) {
    const scale = 1 + Math.min(-scrollY / OVERSCROLL_SCALE_DIVISOR, MAX_OVERSCROLL_SCALE_DELTA);

    return {
      translateY: ((scale - 1) * height) / 2,
      scale,
    };
  }

  return { translateY: 0, scale: 1 };
}

/**
 * Opacity for the pinned header's baseColor scrim while content scrolls beneath.
 * Stays transparent at rest so the photo backdrop bleeds edge-to-edge.
 */
export function computeHeaderScrimOpacity(scrollY: number): number {
  "worklet";

  if (!Number.isFinite(scrollY) || scrollY <= 0) {
    return 0;
  }

  const progress = Math.min(scrollY / HEADER_SCRIM_SCROLL_DISTANCE, 1);

  return progress * HEADER_SCRIM_MAX_OPACITY;
}
