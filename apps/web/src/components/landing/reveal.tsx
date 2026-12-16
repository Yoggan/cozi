import { m, useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

export const EASE: [number, number, number, number] = [0.22, 0.61, 0.36, 1];

export function useRevealMotion<T extends HTMLElement>(ref: RefObject<T | null>, delay = 0) {
  const reduced = useReducedMotion();
  const inView = useInView(ref, { once: true, amount: 0.15 });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (reduced) {
      return;
    }

    const element = ref.current;

    // Only hide what starts below the fold, after hydration, so SSR and no-JS stay visible.
    if (element && element.getBoundingClientRect().top > window.innerHeight * 0.92) {
      setReady(true);
    }
  }, [reduced, ref]);

  return {
    initial: false as const,
    animate: ready && !inView ? { opacity: 0, y: 24 } : { opacity: 1, y: 0 },
    transition: { duration: 0.85, ease: EASE, delay: inView ? delay : 0 },
  };
}

export function Reveal({
  children,
  className,
  delay = 0,
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const motionProps = useRevealMotion(ref, delay);

  return (
    <m.div
      ref={ref}
      className={className}
      initial={motionProps.initial}
      animate={motionProps.animate}
      transition={motionProps.transition}
    >
      {children}
    </m.div>
  );
}

export function RevealItem({
  children,
  className,
  delay = 0,
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const motionProps = useRevealMotion(ref, delay);

  return (
    <m.li
      ref={ref}
      className={className}
      initial={motionProps.initial}
      animate={motionProps.animate}
      transition={motionProps.transition}
    >
      {children}
    </m.li>
  );
}
