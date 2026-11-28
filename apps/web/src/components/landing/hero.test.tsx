import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Hero } from "./hero.tsx";
import { RAW_HEX, renderSection } from "./test-utils.tsx";

const html = await renderSection(<Hero />);

// Class lists of every element whose text is exactly `text`.
function classOf(text: string) {
  const escaped = text.replaceAll(/[$.]/g, String.raw`\$&`);

  return [...html.matchAll(new RegExp(`class="([^"]*)"[^>]*>${escaped}<`, "g"))].map((m) => m[1]);
}

await describe("Hero", async () => {
  await it("is the inicio section labelled by its only h1", () => {
    assert.match(html, /^<section id="inicio" aria-labelledby="inicio-title"/);
    const h1s = [...html.matchAll(/<h1[^>]*>(.*?)<\/h1>/g)];
    assert.equal(h1s.length, 1);
    assert.equal(h1s[0][1], "Paga y cobra con tu @handle.");
    assert.match(h1s[0][0], /id="inicio-title"/);
    assert.doesNotMatch(html, /<h[2-6]/);
  });

  await it("links the CTAs", () => {
    assert.match(html, /<a[^>]*href="\/dashboard"[^>]*>Crea tu cuenta<\/a>/);
    assert.match(html, /<a[^>]*href="#como-funciona"[^>]*>Cómo funciona<\/a>/);
    assert.equal(html.match(/bg-primary /g)?.length, 1, "exactly one primary button");
  });

  await it("shows the copy and trust line", () => {
    assert.match(html, /Pagos entre personas · México/);
    assert.match(html, /Manda dinero a tu gente en segundos\. Sin comisiones, con CoDi\./);
    assert.match(html, /Sin comisiones · CoDi · Directo a tu CLABE/);
    assert.match(html, /Recibiste de @ana\.lu/);
    assert.match(html, /MXN · CoDi · Sin comisión/);
  });

  await it("renders every amount with tabular numbers", () => {
    const amounts = [...html.matchAll(/>(\$[\d,]+\.\d{2})</g)].map((m) => m[1]);
    assert.deepEqual(amounts, ["$1,250.00", "$1,250.00", "$85.50", "$320.00"]);

    for (const amount of new Set(amounts)) {
      for (const cls of classOf(amount)) {
        assert.match(cls, /\bamount\b/);
      }
    }
  });

  await it("colours received money green and sent money neutral", () => {
    const received = classOf("$1,250.00");
    assert.equal(received.length, 2);

    for (const cls of received) {
      assert.match(cls, /\btext-success\b/);
    }

    for (const amount of ["$85.50", "$320.00"]) {
      const sent = classOf(amount);
      assert.equal(sent.length, 1);
      assert.doesNotMatch(sent[0], /success|green|red|destructive/);
    }
  });

  await it("hides the decorative phone mock from assistive tech", () => {
    assert.match(html, /<div aria-hidden="true" class="[^"]*rounded-\[2rem\]/);
    const phone = html.slice(html.indexOf('<div aria-hidden="true"'));
    assert.match(phone, /Recibiste de @ana\.lu/);
  });

  await it("uses tokens only and calm, tú copy", () => {
    assert.doesNotMatch(html, RAW_HEX);
    assert.doesNotMatch(html, /usted|su cuenta/i);

    // buttonVariants ships aria-invalid:*destructive error-state classes; anything else is red.
    const red = [...html.matchAll(/class="([^"]*)"/g)]
      .flatMap((m) => m[1].split(/\s+/))
      .filter((c) => /destructive|(^|[:-])red(-|$)/.test(c) && !c.includes("aria-invalid:"));

    assert.deepEqual(red, []);
  });
});
