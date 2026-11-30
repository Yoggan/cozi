# cozi

This project was created with [Better-T-Stack](https://github.com/AmanVarshney01/create-better-t-stack), a modern TypeScript stack that combines React, TanStack Start, Convex, and more.

## Features

- **TypeScript** - For type safety and improved developer experience
- **TanStack Start** - SSR framework with TanStack Router
- **React Native** - Build mobile apps using React
- **Expo** - Tools for React Native development
- **TailwindCSS** - Utility-first CSS for rapid UI development
- **Shared UI package** - shadcn/ui primitives live in `packages/ui`
- **Convex** - Reactive backend-as-a-service platform
- **Authentication** - Better-Auth
- **Oxlint** - Oxlint + Oxfmt (linting & formatting)
- **Turborepo** - Optimized monorepo build system

## Getting Started

First, install the dependencies:

```bash
pnpm install
```

## Convex Setup

This project uses Convex as a backend. You'll need to set up Convex before running the app:

```bash
pnpm run dev:setup
```

Follow the prompts to create a new Convex project and connect it to your application.

Copy environment variables from `packages/backend/.env.local` to `apps/*/.env`.

Password recovery completes on the verified HTTPS web route configured in Convex
as `SITE_URL`. Outbound email delivery is opt-in and disabled by default: set
`PASSWORD_RESET_EMAIL_ENABLED=true`, `RESEND_API_KEY`, and
`PASSWORD_RESET_EMAIL_FROM` on the Convex deployment once a verified Resend
sender domain is provisioned. The backend password recovery tests mock delivery
and run without provider credentials.

Waitlist confirmation uses the same `RESEND_API_KEY`. Set `WAITLIST_EMAIL_FROM`
to a verified Resend sender. Confirmation links use `SITE_URL` by default. If a
development preview runs on a different origin, set `WAITLIST_SITE_URL` to that
origin on the development deployment.

Then, run the development server:

```bash
pnpm run dev
```

Open [http://localhost:3001](http://localhost:3001) in your browser to see the web application.
From `apps/native`, run the `ios` script for iOS or the `android` script for Android to build and launch the app. See [Expo development builds](https://docs.expo.dev/develop/development-builds/introduction/) for device setup.
Your app will connect to the Convex cloud backend automatically.

### Mobile notification development

Build a native development client with `COZI_EXPO_PROJECT_ID` set to the Expo project UUID.
For Android, set `COZI_GOOGLE_SERVICES_FILE` to the Firebase configuration file for the build's
application ID and configure FCM v1 credentials in the Expo project. For iOS, configure APNs
credentials and a provisioning profile with push notifications for the bundle ID. Rebuild after
changing the native configuration. If Expo push security is enabled, set `EXPO_PUSH_ACCESS_TOKEN`
in the Convex development deployment. [Expo push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/)

From **Perfil**, enable **Mensajes de negocio** or, on a business profile, **Pedidos pagados por preparar**.
Background the app and send a business message from another account or settle a business order in
Pey mock mode. Tap the alert to check the destination on the receiving account. Switch accounts,
mute the conversation, and replay the payment event to exercise the delivery rules.

Run the Convex integration tests with a mock Expo gateway using
`pnpm --filter @cozi/backend test convex/mobileNotifications.e2e.test.ts`.

## UI Customization

React web apps in this stack share shadcn/ui primitives through `packages/ui`.

- Change design tokens and global styles in `packages/ui/src/styles/globals.css`
- Update shared primitives in `packages/ui/src/components/*`
- Adjust shadcn aliases or style config in `packages/ui/components.json` and `apps/web/components.json`

### Add more shared components

Run this from the project root to add more primitives to the shared UI package:

```bash
npx shadcn@latest add accordion dialog popover sheet table -c packages/ui
```

Import shared components like this:

```tsx
import { Button } from "@cozi/ui/components/button";
```

### Add app-specific blocks

If you want to add app-specific blocks instead of shared primitives, run the shadcn CLI from `apps/web`.

## Environment Configuration

Each app owns its environment schema in `.env.schema`. Varlock generates `src/env.ts` during installation; run `pnpm run env:generate` after changing a schema. Commit schemas, and keep secrets in ignored env files or your deployment platform.

Import the generated `ENV` accessor in application code. Shared database and auth packages receive configuration or initialized clients from the application. See [Varlock's monorepo guide](https://varlock.dev/guides/monorepos/).

Bun's automatic env loading is disabled in `bunfig.toml`; the framework integration or server bootstrap loads Varlock. Node deployments must include Varlock and its dependencies alongside the app schema.

Run standalone Node/Bun tools that use Varlock from the owning app directory so they load that app's schema and env files. `env:generate` only generates TypeScript files; it does not initialize environment values in a subsequent command.

## Deployment

### Cloudflare Workers

- Target: `apps/web` built by Nitro's `cloudflare_module` preset
- Config: `apps/web/wrangler.json` (merged into the generated `.output/server/wrangler.json`)
- Build: `pnpm --filter @cozi/web build`
- Local worker preview: `pnpm --filter @cozi/web preview`
- Deploy from a workstation: `pnpm run deploy`
- Dry-run check: `pnpm run deploy:check`
- CI deploy: `.github/workflows/deploy-web.yml`, on push to `master` and manual dispatch

Deploys go through `varlock-wrangler`, which uploads the values resolved from
`apps/web/.env.schema` as Worker vars and secrets. The account setup, DNS,
Convex `SITE_URL`, secrets list, and free-tier headroom are in
[docs/cloudflare-web.md](docs/cloudflare-web.md).

### Custom domain and extra origins

`apps/web/wrangler.json` routes the worker to the custom domain `cozi.yoggan.dev` on the Cloudflare account that holds the yoggan.dev zone. To make Better Auth trust that origin next to `SITE_URL`, set `ADDITIONAL_SITE_URLS` (comma-separated exact origins) on the Convex deployment.

## Git Hooks and Formatting

- Run checks: `pnpm run check`

## Project Structure

```
cozi/
├── apps/
│   ├── web/         # Frontend application (React + TanStack Start)
│   ├── native/      # Mobile application (React Native, Expo)
├── packages/
│   ├── ui/          # Shared shadcn/ui components and styles
│   ├── backend/     # Convex backend functions and schema
```

## Available Scripts

- `pnpm run dev`: Start all applications in development mode
- `pnpm run build`: Build all applications
- `pnpm run dev:web`: Start only the web application
- `pnpm run dev:setup`: Setup and configure your Convex project
- `pnpm run check-types`: Check TypeScript types across all apps
- `pnpm run dev:native`: Start the React Native/Expo development server
- `pnpm run check`: Run Oxlint and Oxfmt
- `pnpm run deploy`: Build the web worker and deploy it to Cloudflare
- `pnpm run deploy:check`: Build the web worker and dry-run the deploy without credentials
