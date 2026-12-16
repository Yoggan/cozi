import assert from "node:assert/strict";
import { it } from "node:test";

import { Marquee } from "./marquee.tsx";
import { RAW_HEX, renderSection } from "./test-utils.tsx";

void it("renders the pausable payments marquee with a duplicated hidden list", async () => {
  const html = await renderSection(<Marquee />);

  assert.match(html, /role="region"/);
  assert.match(
    html,
    /aria-label="Pagos de ejemplo en Cozi\. Se pausa al pasar el cursor o al enfocar\."/,
  );
  assert.match(html, /tabindex="0"/i);
  assert.equal(html.match(/<ul\b/g)?.length ?? 0, 2);
  assert.equal(html.match(/<ul[^>]*aria-hidden="true"/g)?.length ?? 0, 1);
  assert.equal(html.match(/<li\b/g)?.length ?? 0, 16);
});

void it("formats amounts with the shared helper and marks received payments", async () => {
  const html = await renderSection(<Marquee />);

  assert.match(html, /@ana\.lu<\/span><span class="amt in">\+\$350\.00<\/span>/);
  assert.match(html, /@jorgezazueta<\/span><span class="amt">\$85\.50<\/span>/);
  assert.match(html, /@mar\.rz<\/span><span class="amt in">\+\$212\.50<\/span>/);
  assert.match(html, /@sofi\.rmz<\/span><span class="amt in">\+\$1,250\.00<\/span>/);
  assert.match(html, /@luisa\.cm<\/span><span class="amt in">\+\$95\.00<\/span>/);
  assert.doesNotMatch(html, RAW_HEX);
});
