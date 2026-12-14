# Signed-in Cozi UX

[Issue #117](https://github.com/Yoggan/cozi/issues/117) covers signed-in personal and Business screens. These captures use local fixtures with mock Pey. The baseline is master at 352429b. Amount parsing, bank validation, routes and submission paths stay as they were. The backend exposes its existing order minimum as a shared constant.

## Verification

These comparisons and Android timings predate the merge of master at 68097a0. The card selector screenshots are historical. New account links now require a CLABE and holder name, with SMS and ownership checks from master. Existing cards remain supported. The Android profile test now checks the new fields.

- Chromium at 320, 390 and 1280 CSS pixels includes narrow screens, long names and dark and light themes. The keyboard check covered 208 in-page focus stops on 19 pages. It found no covered controls, missing rings or undersized stops under the test criteria. This is not a screen reader audit.
- The [reusable verification skill](../../.cursor/skills/verify-cozi/SKILL.md) drives Enviar and Cobrar from the dashboard. Entering 5 and then 100 changes the minimum guidance. The browser observed Convex query traffic and no transfer or request creation calls.
- **Android verification.** On the isolated Android emulator, the full run passed Enviar/Cobrar (165 s), Actividad/Mensajes (169 s) and Pedidos (153 s), including the add/remove quantity checks. Perfil returned to Inicio before the edit field appeared. After adding explicit screen checks, the isolated Perfil rerun passed (117 s), including the name, selected account, appearance and bank controls. These are separate runs. A single uninterrupted four-test pass remains unconfirmed.
- The pending-account home and profile were captured on the reviewed build with the same mock user and viewport as master. Other Android captures are from the implementation pass and can show earlier wording, colors and outgoing signs. No physical iPhone or screen reader run is represented here.
- Reproduce with the [worktree instructions](../worktree-dev.md#signed-in-android-tests) and the disposable UX package reset option. The full run used the reset before each journey. The successful profile rerun started with Ana already signed in. The runner used a 25-second action timeout, 18-second assertion timeout and disabled trace and video.
- The same fixture identities and viewport sizes were used for comparison. Timestamps, countdowns, dynamic identifiers, emulator overlays and keyboard state may vary.

## Standards

Incoming settled amounts use green. Outgoing amounts stay neutral. A typed comma can have different meanings across platforms, so the hint shows the interpreted amount without changing either parser. The web split form keeps its constraints visible because the amounts are uncontrolled. Native also gives participant-specific feedback. The two bank forms retain separate reset behavior.

## Spec

The first review found ambiguous payment and bank statuses, overbroad header styling and gaps in rendered field checks. The follow-up changes distinguish a pending bank account from a missing one, scope customer styles, test hint associations and keep the payment status neutral while settlement remains possible.

## Quality review

1. Consolidated shared minimums, stock and order labels. Removed duplicate hint rules and preserved each platform's validation and form behavior.
2. Checked sold-out inventory, pending seller statuses, amount direction, expired attempts and processing instructions. Web QR and push tests now require a wait message during processing. The QR, deep link and refresh actions remain available. The same Convex function names are referenced as on master (92 native, 113 web). No changed source file crossed 1,000 lines.

## Before / After

### Chromium

| Screen                   | Before                                              | After                                             |
| ------------------------ | --------------------------------------------------- | ------------------------------------------------- |
| accounts                 | [Before](./web-accounts-before.png)                 | [After](./web-accounts-after.png)                 |
| accounts narrow          | [Before](./web-accounts-narrow-before.png)          | [After](./web-accounts-narrow-after.png)          |
| accounts pending         | [Before](./web-accounts-pending-before.png)         | [After](./web-accounts-pending-after.png)         |
| activity                 | [Before](./web-activity-before.png)                 | [After](./web-activity-after.png)                 |
| activity desktop         | [Before](./web-activity-desktop-before.png)         | [After](./web-activity-desktop-after.png)         |
| activity light           | [Before](./web-activity-light-before.png)           | [After](./web-activity-light-after.png)           |
| activity long            | [Before](./web-activity-long-before.png)            | [After](./web-activity-long-after.png)            |
| activity narrow          | [Before](./web-activity-narrow-before.png)          | [After](./web-activity-narrow-after.png)          |
| activity paid            | [Before](./web-activity-paid-before.png)            | [After](./web-activity-paid-after.png)            |
| add account              | [Before](./web-add-account-before.png)              | [After](./web-add-account-after.png)              |
| bank card                | [Before](./web-bank-card-before.png)                | [After](./web-bank-card-after.png)                |
| billing                  | [Before](./web-billing-before.png)                  | [After](./web-billing-after.png)                  |
| billing narrow           | [Before](./web-billing-narrow-before.png)           | [After](./web-billing-narrow-after.png)           |
| business                 | [Before](./web-business-before.png)                 | [After](./web-business-after.png)                 |
| business desktop         | [Before](./web-business-desktop-before.png)         | [After](./web-business-desktop-after.png)         |
| business narrow          | [Before](./web-business-narrow-before.png)          | [After](./web-business-narrow-after.png)          |
| business order           | [Before](./web-business-order-before.png)           | [After](./web-business-order-after.png)           |
| business order narrow    | [Before](./web-business-order-narrow-before.png)    | [After](./web-business-order-narrow-after.png)    |
| business settings        | [Before](./web-business-settings-before.png)        | [After](./web-business-settings-after.png)        |
| business settings narrow | [Before](./web-business-settings-narrow-before.png) | [After](./web-business-settings-narrow-after.png) |
| buyer order              | [Before](./web-buyer-order-before.png)              | [After](./web-buyer-order-after.png)              |
| catalog                  | [Before](./web-catalog-before.png)                  | [After](./web-catalog-after.png)                  |
| catalog desktop          | [Before](./web-catalog-desktop-before.png)          | [After](./web-catalog-desktop-after.png)          |
| catalog narrow           | [Before](./web-catalog-narrow-before.png)           | [After](./web-catalog-narrow-after.png)           |
| closeout                 | [Before](./web-closeout-before.png)                 | [After](./web-closeout-after.png)                 |
| closeout desktop         | [Before](./web-closeout-desktop-before.png)         | [After](./web-closeout-desktop-after.png)         |
| closeout narrow          | [Before](./web-closeout-narrow-before.png)          | [After](./web-closeout-narrow-after.png)          |
| composer                 | [Before](./web-composer-before.png)                 | [After](./web-composer-after.png)                 |
| contacts                 | [Before](./web-contacts-before.png)                 | [After](./web-contacts-after.png)                 |
| contacts long            | [Before](./web-contacts-long-before.png)            | [After](./web-contacts-long-after.png)            |
| contacts narrow          | [Before](./web-contacts-narrow-before.png)          | [After](./web-contacts-narrow-after.png)          |
| date focus               | [Before](./web-date-focus-before.png)               | [After](./web-date-focus-after.png)               |
| edit product             | [Before](./web-edit-product-before.png)             | [After](./web-edit-product-after.png)             |
| home                     | [Before](./web-home-before.png)                     | [After](./web-home-after.png)                     |
| home desktop             | [Before](./web-home-desktop-before.png)             | [After](./web-home-desktop-after.png)             |
| home narrow              | [Before](./web-home-narrow-before.png)              | [After](./web-home-narrow-after.png)              |
| home pending             | [Before](./web-home-pending-before.png)             | [After](./web-home-pending-after.png)             |
| messages                 | [Before](./web-messages-before.png)                 | [After](./web-messages-after.png)                 |
| messages narrow          | [Before](./web-messages-narrow-before.png)          | [After](./web-messages-narrow-after.png)          |
| new order                | [Before](./web-new-order-before.png)                | [After](./web-new-order-after.png)                |
| new order narrow         | [Before](./web-new-order-narrow-before.png)         | [After](./web-new-order-narrow-after.png)         |
| order                    | [Before](./web-order-before.png)                    | [After](./web-order-after.png)                    |
| order narrow             | [Before](./web-order-narrow-before.png)             | [After](./web-order-narrow-after.png)             |
| orders                   | [Before](./web-orders-before.png)                   | [After](./web-orders-after.png)                   |
| orders desktop           | [Before](./web-orders-desktop-before.png)           | [After](./web-orders-desktop-after.png)           |
| orders empty             | [Before](./web-orders-empty-before.png)             | [After](./web-orders-empty-after.png)             |
| orders narrow            | [Before](./web-orders-narrow-before.png)            | [After](./web-orders-narrow-after.png)            |
| profile                  | [Before](./web-profile-before.png)                  | [After](./web-profile-after.png)                  |
| profile desktop          | [Before](./web-profile-desktop-before.png)          | [After](./web-profile-desktop-after.png)          |
| profile long             | [Before](./web-profile-long-before.png)             | [After](./web-profile-long-after.png)             |
| profile narrow           | [Before](./web-profile-narrow-before.png)           | [After](./web-profile-narrow-after.png)           |
| profile pending          | [Before](./web-profile-pending-before.png)          | [After](./web-profile-pending-after.png)          |
| refund                   | [Before](./web-refund-before.png)                   | [After](./web-refund-after.png)                   |
| refund narrow            | [Before](./web-refund-narrow-before.png)            | [After](./web-refund-narrow-after.png)            |
| refund status            | [Before](./web-refund-status-before.png)            | [After](./web-refund-status-after.png)            |
| request                  | [Before](./web-request-before.png)                  | [After](./web-request-after.png)                  |
| request comma            | [Before](./web-request-comma-before.png)            | [After](./web-request-comma-after.png)            |
| request minimum          | [Before](./web-request-minimum-before.png)          | [After](./web-request-minimum-after.png)          |
| request narrow           | [Before](./web-request-narrow-before.png)           | [After](./web-request-narrow-after.png)           |
| request pending          | [Before](./web-request-pending-before.png)          | [After](./web-request-pending-after.png)          |
| request small            | [Before](./web-request-small-before.png)            | [After](./web-request-small-after.png)            |
| security                 | [Before](./web-security-before.png)                 | [After](./web-security-after.png)                 |
| send                     | [Before](./web-send-before.png)                     | [After](./web-send-after.png)                     |
| send desktop             | [Before](./web-send-desktop-before.png)             | [After](./web-send-desktop-after.png)             |
| send minimum             | [Before](./web-send-minimum-before.png)             | [After](./web-send-minimum-after.png)             |
| send narrow              | [Before](./web-send-narrow-before.png)              | [After](./web-send-narrow-after.png)              |
| settings                 | [Before](./web-settings-before.png)                 | [After](./web-settings-after.png)                 |
| setup bank               | [Before](./web-setup-bank-before.png)               | [After](./web-setup-bank-after.png)               |
| setup                    | [Before](./web-setup-before.png)                    | [After](./web-setup-after.png)                    |
| setup business           | [Before](./web-setup-business-before.png)           | [After](./web-setup-business-after.png)           |
| setup narrow             | [Before](./web-setup-narrow-before.png)             | [After](./web-setup-narrow-after.png)             |
| setup short              | [Before](./web-setup-short-before.png)              | [After](./web-setup-short-after.png)              |
| split                    | [Before](./web-split-before.png)                    | [After](./web-split-after.png)                    |
| split contacts           | [Before](./web-split-contacts-before.png)           | [After](./web-split-contacts-after.png)           |
| split custom             | [Before](./web-split-custom-before.png)             | [After](./web-split-custom-after.png)             |
| thread                   | [Before](./web-thread-before.png)                   | [After](./web-thread-after.png)                   |
| thread desktop           | [Before](./web-thread-desktop-before.png)           | [After](./web-thread-desktop-after.png)           |
| thread narrow            | [Before](./web-thread-narrow-before.png)            | [After](./web-thread-narrow-after.png)            |

### Android emulator

| Screen               | Before                                              | After                                             |
| -------------------- | --------------------------------------------------- | ------------------------------------------------- |
| accounts             | [Before](./android-accounts-before.png)             | [After](./android-accounts-after.png)             |
| accounts pending     | [Before](./android-accounts-pending-before.png)     | [After](./android-accounts-pending-after.png)     |
| activity             | [Before](./android-activity-before.png)             | [After](./android-activity-after.png)             |
| activity light       | [Before](./android-activity-light-before.png)       | [After](./android-activity-light-after.png)       |
| activity long        | [Before](./android-activity-long-before.png)        | [After](./android-activity-long-after.png)        |
| activity paid        | [Before](./android-activity-paid-before.png)        | [After](./android-activity-paid-after.png)        |
| activity plain light | [Before](./android-activity-plain-light-before.png) | [After](./android-activity-plain-light-after.png) |
| activity search      | [Before](./android-activity-search-before.png)      | [After](./android-activity-search-after.png)      |
| add account          | [Before](./android-add-account-before.png)          | [After](./android-add-account-after.png)          |
| add bank             | [Before](./android-add-bank-before.png)             | [After](./android-add-bank-after.png)             |
| bank                 | [Before](./android-bank-before.png)                 | [After](./android-bank-after.png)                 |
| bank pending         | [Before](./android-bank-pending-before.png)         | [After](./android-bank-pending-after.png)         |
| bank status          | [Before](./android-bank-status-before.png)          | [After](./android-bank-status-after.png)          |
| billing              | [Before](./android-billing-before.png)              | [After](./android-billing-after.png)              |
| business             | [Before](./android-business-before.png)             | [After](./android-business-after.png)             |
| business order       | [Before](./android-business-order-before.png)       | [After](./android-business-order-after.png)       |
| business profile     | [Before](./android-business-profile-before.png)     | [After](./android-business-profile-after.png)     |
| business settings    | [Before](./android-business-settings-before.png)    | [After](./android-business-settings-after.png)    |
| buyer order          | [Before](./android-buyer-order-before.png)          | [After](./android-buyer-order-after.png)          |
| catalog              | [Before](./android-catalog-before.png)              | [After](./android-catalog-after.png)              |
| closeout             | [Before](./android-closeout-before.png)             | [After](./android-closeout-after.png)             |
| contacts             | [Before](./android-contacts-before.png)             | [After](./android-contacts-after.png)             |
| contacts long        | [Before](./android-contacts-long-before.png)        | [After](./android-contacts-long-after.png)        |
| edit product         | [Before](./android-edit-product-before.png)         | [After](./android-edit-product-after.png)         |
| edit profile         | [Before](./android-edit-profile-before.png)         | [After](./android-edit-profile-after.png)         |
| home                 | [Before](./android-home-before.png)                 | [After](./android-home-after.png)                 |
| home light           | [Before](./android-home-light-before.png)           | [After](./android-home-light-after.png)           |
| home long            | [Before](./android-home-long-before.png)            | [After](./android-home-long-after.png)            |
| home pending         | [Before](./android-home-pending-before.png)         | [After](./android-home-pending-after.png)         |
| home plain light     | [Before](./android-home-plain-light-before.png)     | [After](./android-home-plain-light-after.png)     |
| messages             | [Before](./android-messages-before.png)             | [After](./android-messages-after.png)             |
| new order            | [Before](./android-new-order-before.png)            | [After](./android-new-order-after.png)            |
| order                | [Before](./android-order-before.png)                | [After](./android-order-after.png)                |
| orders               | [Before](./android-orders-before.png)               | [After](./android-orders-after.png)               |
| profile              | [Before](./android-profile-before.png)              | [After](./android-profile-after.png)              |
| profile light        | [Before](./android-profile-light-before.png)        | [After](./android-profile-light-after.png)        |
| profile long         | [Before](./android-profile-long-before.png)         | [After](./android-profile-long-after.png)         |
| profile pending      | [Before](./android-profile-pending-before.png)      | [After](./android-profile-pending-after.png)      |
| profile plain light  | [Before](./android-profile-plain-light-before.png)  | [After](./android-profile-plain-light-after.png)  |
| refund               | [Before](./android-refund-before.png)               | [After](./android-refund-after.png)               |
| refund status        | [Before](./android-refund-status-before.png)        | [After](./android-refund-status-after.png)        |
| request              | [Before](./android-request-before.png)              | [After](./android-request-after.png)              |
| request comma        | [Before](./android-request-comma-before.png)        | [After](./android-request-comma-after.png)        |
| request minimum      | [Before](./android-request-minimum-before.png)      | [After](./android-request-minimum-after.png)      |
| request pending      | [Before](./android-request-pending-before.png)      | [After](./android-request-pending-after.png)      |
| security             | [Before](./android-security-before.png)             | [After](./android-security-after.png)             |
| security phone       | [Before](./android-security-phone-before.png)       | [After](./android-security-phone-after.png)       |
| send                 | [Before](./android-send-before.png)                 | [After](./android-send-after.png)                 |
| send minimum         | [Before](./android-send-minimum-before.png)         | [After](./android-send-minimum-after.png)         |
| settings             | [Before](./android-settings-before.png)             | [After](./android-settings-after.png)             |
| setup bank           | [Before](./android-setup-bank-before.png)           | [After](./android-setup-bank-after.png)           |
| setup                | [Before](./android-setup-before.png)                | [After](./android-setup-after.png)                |
| setup business       | [Before](./android-setup-business-before.png)       | [After](./android-setup-business-after.png)       |
| setup short          | [Before](./android-setup-short-before.png)          | [After](./android-setup-short-after.png)          |
| split                | [Before](./android-split-before.png)                | [After](./android-split-after.png)                |
| split contacts       | [Before](./android-split-contacts-before.png)       | [After](./android-split-contacts-after.png)       |
| split custom         | [Before](./android-split-custom-before.png)         | [After](./android-split-custom-after.png)         |
| store                | [Before](./android-store-before.png)                | [After](./android-store-after.png)                |
| store quantity       | [Before](./android-store-quantity-before.png)       | [After](./android-store-quantity-after.png)       |
| theme backdrop       | [Before](./android-theme-backdrop-before.png)       | [After](./android-theme-backdrop-after.png)       |
| theme                | [Before](./android-theme-before.png)                | [After](./android-theme-after.png)                |
| theme colors         | [Before](./android-theme-colors-before.png)         | [After](./android-theme-colors-after.png)         |
| thread               | [Before](./android-thread-before.png)               | [After](./android-thread-after.png)               |
| welcome              | [Before](./android-welcome-before.png)              | [After](./android-welcome-after.png)              |
