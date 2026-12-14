# Activity and messages

Follow a request from its activity entry to the conversation with the payer.

## Sub-features

Order detail, unread filter, conversation and message draft.

## How to get to it (user POV)

Open Actividad in the personal navigation or Ver todo under Actividad reciente. Compare Ver mensajes in the payment detail with Mensajes in the navigation.

## Driving it with Playwright and the Android suite

Run the Android suite’s `Actividad y Mensajes` journey. Open Tu cobro for `beto_prueba` at $250.00 and require Esperando pago. Return and open Mensajes, No leídas, then Todas and Beto’s conversation. Match the amount and status. Enviar mensaje must enable when the draft is filled. In Chromium the helper follows both Actividad and Ver todo to the same order, compares both conversation URLs and checks the payment bubble links back to that order. It fills and clears Escribe un mensaje. The unread filters and disabled-empty check apply to Android.

## Gotchas

Opening a conversation can mark it read. Require a current $250 request and a conversation that permits composing messages. Android also requires an empty unread list. Do not send a draft.
