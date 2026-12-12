# Cozi verification map

Use the [launch and doctor instructions](../SKILL.md) first. Start each journey at Inicio with an isolated mock account. The browser helper covers the two dashboard money actions. Run the Android suite for the four journeys and exercise the other listed web paths with the same Playwright login and selectors. Record each entry point separately.

| Journey                                 | Account | Proof                                       |
| --------------------------------------- | ------- | ------------------------------------------- |
| [Enviar and Cobrar](money.md)           | Ana     | Minimum, recovery and no submission         |
| [Activity and messages](activity.md)    | Ana     | Same unpaid request across views            |
| [Profile and bank settings](profile.md) | Ana     | Identity, active account and bank fields    |
| [Business orders](orders.md)            | Negocio | Draft order, quantities and disabled states |

Only the worktree fixtures are assumed. A paid order with a pending refund is not in the default seed. Report that gap when testing refunds. Never infer settlement from a draft.
