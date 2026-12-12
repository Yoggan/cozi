# Activity and messages

Follow a request from its activity entry to the conversation with the payer.

## Sub-features

Order detail, unread filter, conversation and message draft.

## How to get to it (user POV)

Open Actividad in the personal navigation or Ver todo under Actividad reciente. Open Mensajes from the navigation to compare.

## Driving it with Playwright and the Android suite

Run the Android suite’s `Actividad y Mensajes` journey. Open Tu cobro for `beto_prueba` at $250.00 and require Esperando pago. Return and open Mensajes, No leídas, then Todas and Beto’s conversation. Match the amount and status. Enviar mensaje must enable when the draft is filled. In Chromium use the Actividad and Mensajes links and confirm `/activity` and `/messages` lead to the same request via the matching row and conversation.

## Gotchas

Opening a conversation can mark it read. A stale request or an unexpectedly nonempty unread list invalidates the seeded scenario. Do not send a draft.
