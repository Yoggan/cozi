import { api } from "@cozi/backend/convex/_generated/api";
import { Navigate, createFileRoute, redirect } from "@tanstack/react-router";
import { useConvexAuth, useQuery } from "convex/react";
import { LazyMotion, MotionConfig, domAnimation } from "motion/react";

import { Audiences } from "@/components/landing/audiences";
import { Demo } from "@/components/landing/demo";
import { Faq } from "@/components/landing/faq";
import { Features } from "@/components/landing/features";
import { Hero } from "@/components/landing/hero";
import { Marquee } from "@/components/landing/marquee";
import { Steps } from "@/components/landing/steps";
import { PublicFooter } from "@/components/public-footer";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Cozi · Paga y cobra con tu @handle" },
      {
        name: "description",
        content:
          "Manda y recibe dinero por CoDi directo a tu banco con tu @handle. Sin comisiones y sin compartir tu CLABE.",
      },
    ],
  }),
  beforeLoad: ({ context }) => {
    if (context.isAuthenticated) {
      redirect({ to: "/dashboard", replace: true, throw: true });
    }
  },
  component: HomePage,
});

function HomePage() {
  const { isAuthenticated } = useConvexAuth();
  const signupAvailable = useQuery(api.waitlist.isSignupAvailable, isAuthenticated ? "skip" : {});

  if (isAuthenticated) {
    return <Navigate to="/dashboard" replace />;
  }

  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domAnimation}>
        <div className="landing bg-background text-foreground">
          <main id="contenido">
            <Hero signupAvailable={signupAvailable} />
            <div className="descent">
              <Marquee />
              <Steps />
              <Demo />
              <Features />
              <Audiences waitlistOpen={signupAvailable !== false} />
              <Faq waitlistOpen={signupAvailable !== false} />
            </div>
          </main>
          <PublicFooter />
        </div>
      </LazyMotion>
    </MotionConfig>
  );
}
