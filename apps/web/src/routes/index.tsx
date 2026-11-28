import { createFileRoute } from "@tanstack/react-router";

import { Audiences } from "@/components/landing/audiences";
import { Faq, LandingFooter } from "@/components/landing/faq";
import { Features } from "@/components/landing/features";
import { Hero } from "@/components/landing/hero";
import { Steps } from "@/components/landing/steps";

export const Route = createFileRoute("/")({ component: HomePage });

function HomePage() {
  return (
    <>
      <main id="contenido">
        <Hero />
        <Steps />
        <Features />
        <Audiences />
        <Faq />
      </main>
      <LandingFooter />
    </>
  );
}
