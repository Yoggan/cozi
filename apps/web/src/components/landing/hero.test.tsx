import assert from "node:assert/strict";
import { it } from "node:test";

import { ConvexProvider, ConvexReactClient } from "convex/react";

import { Hero } from "./hero.tsx";
import { RAW_HEX, renderSection } from "./test-utils.tsx";

const client = new ConvexReactClient("https://example.convex.cloud");

const renderHero = (signupAvailable: boolean | undefined) =>
  renderSection(
    <ConvexProvider client={client}>
      <Hero signupAvailable={signupAvailable} />
    </ConvexProvider>,
  );

const text = (fragment: string) =>
  fragment
    .replaceAll(/<[^>]+>/g, "")
    .replaceAll(/\s+/g, " ")
    .trim();

void it("introduces the app with its Bosque phone and links to the steps", async () => {
  const html = await renderHero(true);
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? "";

  assert.equal(text(h1), "Paga y cobra con tu @handle.");
  assert.match(html, /role="img"[^>]*aria-label="[^"]*Bosque[^"]*\$1,250\.00[^"]*@ana\.lu/);
  assert.match(html, /src="\/landing-forest\.jpg"/);
  assert.doesNotMatch(html, /cozi-app-home\.webp/);
  assert.match(html, /href="#como-funciona"/);
  assert.match(html, /id="lista"/);
  assert.match(html, /Listo, ya le llegó a @ana\.lu\./);
  assert.doesNotMatch(html, RAW_HEX);
});

void it("enables signup only when the waitlist opens", async () => {
  const open = await renderHero(true);
  assert.match(open, /<form\b[^>]*method="post"/);
  assert.match(open, /name="handle"/);
  assert.match(open, /type="email"/);
  assert.doesNotMatch(open, /<fieldset[^>]+disabled/);
  assert.match(await renderHero(undefined), /<fieldset[^>]+disabled/);
  const closed = await renderHero(false);
  assert.match(closed, /La lista de espera abrirá pronto/);
  assert.doesNotMatch(closed, /<form/);
});
