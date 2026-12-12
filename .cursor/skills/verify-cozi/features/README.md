# Cozi verification map

Use the [launch and doctor instructions](../SKILL.md) first. Start each journey at Inicio with an isolated mock account. Run `node .cursor/skills/verify-cozi/verify.mjs drive` for all four Chromium journeys. The Android suite covers the same features with platform-specific controls.

| Journey                                 | Account | Proof                                           |
| --------------------------------------- | ------- | ----------------------------------------------- |
| [Enviar and Cobrar](money.md)           | Ana     | Minimum, recovery and no submission             |
| [Activity and messages](activity.md)    | Ana     | Same unpaid request across views                |
| [Profile and bank settings](profile.md) | Ana     | Identity, active account and bank fields        |
| [Business orders](orders.md)            | Negocio | Draft order, quantities and empty-cart guidance |

Only the worktree fixtures are assumed. A paid order with a pending refund is not in the default seed. Report that gap when testing refunds. Never infer settlement from a draft.
