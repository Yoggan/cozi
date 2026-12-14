<div align="center">

<img src="docs/assets/cozi-logo.svg" alt="Cozi logo" width="96" height="96" />

# Cozi

**Tu dinero, a un @handle de distancia.**

[![CI](https://github.com/Yoggan/cozi/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/Yoggan/cozi/actions/workflows/ci.yml)
[![Deploy web](https://github.com/Yoggan/cozi/actions/workflows/deploy-web.yml/badge.svg?branch=master)](https://github.com/Yoggan/cozi/actions/workflows/deploy-web.yml)
[![Nightly](https://github.com/Yoggan/cozi/actions/workflows/nightly-mobile-release.yml/badge.svg?branch=master)](https://github.com/Yoggan/cozi/actions/workflows/nightly-mobile-release.yml)
[![Android nightly APK](https://img.shields.io/badge/Android-nightly%20APK-0F3D2E?logo=android&logoColor=white)](https://github.com/Yoggan/cozi/releases/download/nightly/cozi-nightly.apk)
[![Web](https://img.shields.io/badge/web-cozi.yoggan.dev-0F3D2E?logo=cloudflare&logoColor=white)](https://cozi.yoggan.dev)

[![Expo](https://img.shields.io/badge/Expo-000020?logo=expo&logoColor=white)](https://expo.dev)
[![React Native](https://img.shields.io/badge/React%20Native-20232A?logo=react&logoColor=61DAFB)](https://reactnative.dev)
[![TanStack Start](https://img.shields.io/badge/TanStack%20Start-FF4154?logo=reactquery&logoColor=white)](https://tanstack.com/start)
[![Convex](https://img.shields.io/badge/Convex-EE342F)](https://convex.dev)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflareworkers&logoColor=white)](https://workers.cloudflare.com)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![pnpm](https://img.shields.io/badge/pnpm-F69220?logo=pnpm&logoColor=white)](https://pnpm.io)

</div>

Cozi is a Mexican payments and lightweight commerce app for people and small businesses. People pay
and charge each other by `@handle`, split bills, and keep a private contact list. Businesses get a
catalog, a point of sale, order tracking, a daily closeout, and refunds. Money moves over CoDi
through [Pey](docs/pey/README.md).

- What exists and what's left: [docs/requirements.md](docs/requirements.md)
- Domain language: [GLOSSARY.md](GLOSSARY.md)
- Architecture decisions: [docs/adr/](docs/adr/)

## Stack

| Layer   | Tech                                                  |
| ------- | ----------------------------------------------------- |
| Mobile  | React Native + Expo (`apps/native`), the main product |
| Web     | TanStack Start on Cloudflare Workers (`apps/web`)     |
| Backend | Convex + Better Auth (`packages/backend`)             |
| UI      | shadcn/ui + Tailwind, shared in `packages/ui`         |
| Tooling | pnpm, Turborepo, Varlock, Oxlint, Oxfmt, Lefthook     |

```
apps/
  native/     Expo app
  web/        Landing, business pages, Cobrar requests, waitlist, auth, legal
  shared/     Code shared by both apps
packages/
  backend/    Convex schema, functions, tests
  ui/         Shared shadcn/ui components and styles
  config/     Shared TypeScript config
docs/         Product, provider and deploy docs
```

## Getting started

```bash
pnpm install
pnpm run dev:setup   # create or link a Convex deployment
```

Copy the values from `packages/backend/.env.local` into `apps/web/.env` and `apps/native/.env`.
For a device talking to a local Convex backend, use your machine's LAN IP, not `localhost`.

```bash
pnpm run dev         # everything
pnpm run dev:web     # web only, http://localhost:3001
pnpm run dev:native  # Expo dev server
```

To build and run the native app, run `pnpm ios` or `pnpm android` from `apps/native`. See
[Expo development builds](https://docs.expo.dev/develop/development-builds/introduction/) for
device setup.

Install the git hooks once with `pnpm lefthook install`. They lint and format staged files.

## Environment

Each app declares its env in `.env.schema`. Varlock generates `src/env.ts` on install; run
`pnpm run env:generate` after editing a schema. Import the generated `ENV` accessor in app code.
Commit schemas; keep secrets in ignored env files or the deployment platform.

Run standalone Node/Bun tools that use Varlock from the owning app directory so they pick up that
app's schema. Bun's automatic env loading is off (`bunfig.toml`). See
[Varlock's monorepo guide](https://varlock.dev/guides/monorepos/).

### Convex deployment variables

| Variable                                                                      | Purpose                                                                             |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `SITE_URL`                                                                    | Verified HTTPS web origin. Password reset and waitlist links land here.             |
| `ADDITIONAL_SITE_URLS`                                                        | Extra origins Better Auth trusts, comma-separated (e.g. `https://cozi.yoggan.dev`). |
| `PASSWORD_RESET_EMAIL_ENABLED`, `RESEND_API_KEY`, `PASSWORD_RESET_EMAIL_FROM` | Password reset email. Off by default; needs a verified Resend sender domain.        |
| `WAITLIST_EMAIL_FROM`                                                         | Verified Resend sender for waitlist confirmation (uses the same `RESEND_API_KEY`).  |
| `WAITLIST_SITE_URL`                                                           | Override for waitlist links when a dev preview runs on another origin.              |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID`        | SMS codes for the security phone (Twilio Verify). Required unless `PEY_MODE=mock`.  |
| `EXPO_PUSH_ACCESS_TOKEN`                                                      | Only if Expo push security is enabled.                                              |

Backend tests mock email delivery and need no provider credentials.

### Push notifications

Build a native development client with `COZI_EXPO_PROJECT_ID` set to the Expo project UUID.

- **Android:** set `COZI_GOOGLE_SERVICES_FILE` to the Firebase config for the build's application
  ID, and configure FCM v1 credentials in the Expo project.
- **iOS:** configure APNs credentials and a provisioning profile with push enabled for the bundle ID.

Rebuild after changing native config. See
[Expo push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/).

To try it by hand: in **Perfil**, turn on **Mensajes de negocio** (or **Pedidos pagados por
preparar** on a business profile). Background the app, then send a business message from another
account or settle a business order in Pey mock mode. Tap the alert and check where it lands. Switch
accounts, mute the conversation, and replay the payment event to exercise the delivery rules.

## Scripts

| Command                 | What it does                                        |
| ----------------------- | --------------------------------------------------- |
| `pnpm run dev`          | Run all apps and the Convex dev server              |
| `pnpm run build`        | Build everything                                    |
| `pnpm run check`        | Oxlint + Oxfmt                                      |
| `pnpm run check-types`  | Type-check all workspaces                           |
| `pnpm test`             | Backend (Vitest) and web (node:test) tests          |
| `pnpm run deploy`       | Build and deploy the web worker to Cloudflare       |
| `pnpm run deploy:check` | Build and dry-run the deploy, no credentials needed |

Run one backend test file: `pnpm --filter @cozi/backend test convex/mobileNotifications.e2e.test.ts`.

Mobile end-to-end tests live in `tests/` and run against an Android device; see `e2e.config.ts`.

## Shared UI

`packages/ui` holds the shadcn/ui primitives the web app uses. Design tokens and global styles are in
`packages/ui/src/styles/globals.css`. Brand rules are in the `cozi-style` skill.

```bash
npx shadcn@latest add dialog sheet -c packages/ui   # add shared primitives
```

```tsx
import { Button } from "@cozi/ui/components/button";
```

Run the shadcn CLI from `apps/web` instead for web-only blocks.

## Deployment

- **Web:** `apps/web` builds to a Cloudflare Worker and deploys from `master` through
  `.github/workflows/deploy-web.yml`, served at `cozi.yoggan.dev`. Setup, DNS, secrets and limits:
  [docs/cloudflare-web.md](docs/cloudflare-web.md).
- **Mobile:** a rolling Android nightly APK is built from `master`:
  [docs/nightly-releases.md](docs/nightly-releases.md).
- **Backend:** Convex.

## More docs

- [docs/pey/](docs/pey/README.md): Pey API, webhooks, manual testing, WhatsApp QR pilot
- [docs/billing.md](docs/billing.md): monthly business plan billing (Spanish)
- [docs/landing/plan.md](docs/landing/plan.md): landing page plan
- [docs/codebase-architecture-overview.html](docs/codebase-architecture-overview.html): architecture overview
- [docs/agents/](docs/agents/): conventions for coding agents
