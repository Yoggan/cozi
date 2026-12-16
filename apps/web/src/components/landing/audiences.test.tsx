import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ConvexError } from "convex/values";

import { Audiences, businessHandle } from "./audiences.tsx";
import { RAW_HEX, renderSection } from "./test-utils.tsx";

const count = (html: string, re: RegExp) => html.match(re)?.length ?? 0;

await describe("Audiences", async () => {
  const html = await renderSection(<Audiences waitlistOpen />);

  await it("is the #negocios section labelled by its h2", () => {
    assert.match(html, /<section id="negocios" aria-labelledby="negocios-title"/);
    assert.match(html, /<h2 id="negocios-title"[^>]*>Para ti y para tu negocio\.<\/h2>/);
  });

  await it("has one h2, no h1 and two h3 cards", () => {
    assert.equal(count(html, /<h1\b/g), 0);
    assert.equal(count(html, /<h2\b/g), 1);
    assert.equal(count(html, /<h3\b/g), 2);
    assert.match(html, /<h3[^>]*>Cozi personal<\/h3>/);
    assert.match(html, /<h3[^>]*>Cozi negocios<\/h3>/);
  });

  await it("links the personal CTA back to the waitlist", () => {
    assert.match(html, /<a[^>]*href="#lista"[^>]*>Unirme a la lista<\/a>/);
    assert.equal(count(html, /href=/g), 1);
  });

  await it("keeps the catalog available when the waitlist is closed", async () => {
    const closed = await renderSection(<Audiences waitlistOpen={false} />);
    assert.doesNotMatch(closed, /href="#lista"/);
    assert.match(closed, /Ver catálogo/);
  });

  await it("renders the business lookup form with a labelled handle input", () => {
    assert.equal(count(html, /<form\b/g), 1);
    const id = html.match(/<label[^>]*for="([^"]+)"[^>]*>@handle del negocio<\/label>/)?.[1];
    assert.ok(id);
    const input = html.match(/<input[^>]*name="handle"[^>]*>/)?.[0] ?? "";
    assert.ok(input.includes(`id="${id}"`));
    assert.match(input, /maxLength="21"/i);
    assert.match(input, /required=""/);
    assert.match(input, /autoCapitalize="none"/i);
    assert.match(html, /<button[^>]*type="submit"[^>]*>Ver catálogo<\/button>/);
  });

  await it("uses tokens only, hides decorative icons and speaks with tú", () => {
    assert.doesNotMatch(html, RAW_HEX);
    assert.equal(count(html, /<svg\b/g), count(html, /<span aria-hidden="true"[^>]*><svg/g));
    assert.match(html, /class="[^"]*\baud\b/);
    assert.doesNotMatch(html, /\busted\b|su cuenta/i);
    // aria-invalid:*-destructive on the shared input/button is the error state, not idle red.
    assert.doesNotMatch(html, /text-red|[\s"]text-destructive/);
  });
});

await describe("businessHandle", async () => {
  await it("normalises a typed @handle", () => {
    assert.equal(businessHandle("@Tacos_Don"), "tacos_don");
    assert.equal(businessHandle("  @Café_Ñu  "), "cafe_nu");
    assert.equal(businessHandle("@@abc"), "abc");
  });

  await it("truncates over-long input to 20 characters, as normalizeHandle does", () => {
    assert.equal(businessHandle(`@${"a".repeat(25)}`), "a".repeat(20));
  });

  for (const input of ["", "@", "a b", "@@x", "ab", "!!!"]) {
    await it(`rejects ${JSON.stringify(input)}`, () => {
      assert.throws(
        () => businessHandle(input),
        (error: unknown) =>
          error instanceof ConvexError &&
          error.data === "Usa de 3 a 20 letras, números o guiones bajos en el @handle.",
      );
    });
  }
});
