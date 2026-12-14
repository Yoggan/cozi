import assert from "node:assert/strict";
import { it } from "node:test";

import { ConvexProvider, ConvexReactClient } from "convex/react";

import { Hero } from "./hero.tsx";
import { renderSection } from "./test-utils.tsx";

const client = new ConvexReactClient("https://example.convex.cloud");

const renderHero = (signupAvailable: boolean | undefined) =>
  renderSection(
    <ConvexProvider client={client}>
      <Hero signupAvailable={signupAvailable} />
    </ConvexProvider>,
  );

void it("introduces the app with its Negro screen and links to the steps", async () => {
  const html = await renderHero(true);
  assert.match(html, /<h1[^>]*>Paga y cobra con tu @handle\.<\/h1>/);
  assert.match(html, /<img[^>]+src="\/cozi-app-home.webp"[^>]+alt="[^"]+Negro/);
  assert.match(html, /href="#como-funciona"/);
  assert.match(html, /id="lista"/);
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
