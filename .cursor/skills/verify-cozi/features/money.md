# Enviar and Cobrar

Check the amount before sending money or sharing a request.

## Sub-features

Look up a recipient, check the minimum, correct a small amount and exit.

## How to get to it (user POV)

As Ana on Inicio choose Enviar. Return to Inicio and choose Cobrar.

## Driving it with Playwright and the Android suite

Run `node .cursor/skills/verify-cozi/verify.mjs drive`. In Enviar the helper enters `beto_prueba` and requires Para Beto Prueba. In Cobrar it leaves the optional payer empty. Both fields show Escribe al menos $10.00 MXN. at 5 and restore the normal minimum at 100 with `aria-invalid=false`. Check the screenshots and empty `writes` list. The Android test `Enviar y Cobrar` checks disabled Continuar and Crear cobro, enables them via 100 pesos and 200 pesos respectively, then closes both forms.

## Gotchas

Wait for recipient lookup. Minimums can differ by recipient. Web shows guidance and retains submit-time checks. Do not press submit.
