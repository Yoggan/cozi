# Business orders

Review a counter order and adjust a new cart without creating another order.

## Sub-features

Order list, detail, quantity and creation eligibility.

## How to get to it (user POV)

Sign in as `negocio@cozi.test`. From Inicio select Pedidos or Ver pedidos under Pedidos recientes on web. On web, Negocio also links to Pedidos. Nuevo pedido is available from Inicio, Negocio and the order list. On Android start it from Negocio.

## Driving it with Playwright and the Android suite

Run the Android suite’s `Pedidos del negocio` journey. Select the two-item Pedido de mostrador for $90.00 and verify Total del pedido and Por cobrar. Go back, open Nuevo pedido, choose Agregar uno de Café de olla and then Quitar uno de Café de olla. Crear pedido must be disabled, enabled, then disabled. The button sequence applies to Android. In Chromium check Pedidos and Ver pedidos on Inicio, plus Pedidos in Negocio, lead to `/business/orders`. Open the matching detail and check Por cobrar and $90.00. Open Nuevo pedido from each entry. In the web cart, Crear pedido stays enabled while the empty hint is shown. Fill Cantidad de Café de olla with 1, require a $45.00 total and no empty hint, then clear it and require the hint again. Never submit.

## Gotchas

Require the `--seed-ux` shop, available stock and matching draft. Stop if the draft is paid or missing. Do not create a replacement through a hidden mutation.
