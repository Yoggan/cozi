# Business orders

Review a counter order and adjust a new cart without creating another order.

## Sub-features

Order list, detail, quantity and creation eligibility.

## How to get to it (user POV)

Sign in as `negocio@cozi.test`. From Inicio select Pedidos or Ver pedidos under Pedidos recientes on web. Start a new draft via Nuevo pedido on Inicio or Negocio on Android.

## Driving it with Playwright and the Android suite

Run the Android suite’s `Pedidos del negocio` journey. Select the two-item Pedido de mostrador for $90.00 and verify Total del pedido and Por cobrar. Go back, open Nuevo pedido, choose Agregar uno de Café de olla and then Quitar uno de Café de olla. Crear pedido must be disabled, enabled, then disabled. In Chromium verify both order links open `/business/orders`, open the matching detail and repeat the quantity check at `/business/new-order`.

## Gotchas

Require the `--seed-ux` shop, available stock and matching draft. Stop if the draft is paid or missing. Do not create a replacement through a hidden mutation.
