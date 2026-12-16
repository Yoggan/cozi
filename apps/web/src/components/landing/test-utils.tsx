import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { LazyMotion, MotionConfig, domAnimation } from "motion/react";
import React from "react";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";

// shortcut: tsx compiles packages/ui with the classic JSX runtime (it only reads apps/web's
// tsconfig), so shared UI components need a global React. Drop if tsx gains per-package tsconfig.
Object.assign(globalThis, { React });

// Renders a landing section inside a memory router so <Link> resolves hrefs.
export async function renderSection(node: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => node }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });

  await router.load();

  return renderToString(
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domAnimation}>
        <RouterProvider router={router} />
      </LazyMotion>
    </MotionConfig>,
  );
}

export const RAW_HEX = /#[0-9a-f]{3,8}\b/i;
