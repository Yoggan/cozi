import assert from "node:assert/strict";
import { before, it } from "node:test";

import { PublicFooter } from "../public-footer.tsx";
import { Faq } from "./faq.tsx";
import { RAW_HEX, renderSection } from "./test-utils.tsx";

let faq = "";
let footer = "";

before(async () => {
  faq = await renderSection(<Faq waitlistOpen />);
  footer = await renderSection(<PublicFooter />);
});

const text = (fragment: string) =>
  fragment
    .replaceAll(/<[^>]+>/g, "")
    .replaceAll("&#x27;", "'")
    .trim();

void it("renders the preguntas section labelled by its h2", () => {
  assert.match(faq, /^<section id="preguntas" aria-labelledby="preguntas-title"/);
  assert.equal(faq.split('id="preguntas-title"').length - 1, 1);
});

void it("has the FAQ and closing h2s and no h1", () => {
  assert.doesNotMatch(faq + footer, /<h1[\s>]/);
  const h2s = [...faq.matchAll(/<h2([^>]*)>([\s\S]*?)<\/h2>/g)];
  assert.deepEqual(
    h2s.map((m) => text(m[2])),
    ["Preguntas frecuentes.", "Únete a la lista de espera."],
  );
  assert.match(h2s[0][1], /id="preguntas-title"/);
  const closingId = h2s[1][1].match(/id="([^"]+)"/)?.[1];
  assert.ok(closingId);
  assert.match(faq, new RegExp(`<div aria-labelledby="${closingId}" role="region"`));
});

void it("lists exactly five native details, each with one question summary and an answer", () => {
  assert.doesNotMatch(faq, /<details[^>]*\sopen/);
  const items = [...faq.matchAll(/<details[\s>][\s\S]*?<\/details>/g)].map((m) => m[0]);
  assert.equal(items.length, 5);

  const questions = items.map((item) => {
    const summaries = [...item.matchAll(/<summary[^>]*>([\s\S]*?)<\/summary>/g)];
    assert.equal(summaries.length, 1);
    const question = text(summaries[0][1]);
    assert.match(question, /^¿.+\?$/);
    assert.ok(text(item.replace(/<summary[\s\S]*?<\/summary>/, "")).length > 20);

    return question;
  });

  assert.deepEqual(questions, [
    "¿Cobra comisión?",
    "¿Qué es CoDi?",
    "¿Mi dinero está seguro?",
    "¿Puedo usarlo para mi negocio?",
    "¿Necesito tarjeta?",
  ]);
});

void it("links the closing invitation to the waitlist", () => {
  const links = [...faq.matchAll(/<a([^>]*)>([\s\S]*?)<\/a>/g)];
  assert.equal(links.length, 1);
  assert.match(links[0][1], /href="#lista"/);
  assert.equal(text(links[0][2]), "Unirme a la lista");
});

void it("renders the public legal and sign-in links", () => {
  assert.match(footer, /^<footer[\s>]/);
  const copy = text(footer);
  assert.match(copy, /cozi/);

  for (const href of ["/privacidad", "/terminos", "/dashboard"]) {
    assert.ok(footer.includes(`href="${href}"`));
  }
});

void it("uses tokens only and tú copy without error codes", () => {
  const html = faq + footer;
  assert.doesNotMatch(html, RAW_HEX);
  // buttonVariants carries aria-invalid:*destructive for invalid form controls; never applies to a link.
  const classes = html.replaceAll(/\S*aria-invalid:\S*/g, "");
  assert.doesNotMatch(classes, /text-red|destructive/);
  const copy = text(html);
  assert.doesNotMatch(copy, /\busted\b|\bsu cuenta\b/i);
  assert.doesNotMatch(copy, /\berror\b|\b[45]\d\d\b/i);
});
