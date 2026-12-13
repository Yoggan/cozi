# Deploying the web app to Cloudflare Workers

`apps/web` builds to a Cloudflare Worker through Nitro's `cloudflare_module`
preset. `apps/web/wrangler.json` is the source of truth contributors edit; the
build merges it into the generated `.output/server/wrangler.json` (which owns
`main`, `assets`, and `no_bundle`).

## Local commands

```bash
# Build the worker (needs the schema values, see Environment below)
pnpm --filter @cozi/web build

# Serve the built worker locally in workerd
pnpm --filter @cozi/web preview

# Full deploy from a workstation
pnpm run deploy
```

`varlock-wrangler` wraps `wrangler`: the values resolved from `apps/web/.env.schema`
are uploaded as Worker vars (public) or secrets (marked `@sensitive`) on every
deploy, and injected into the local workerd preview. That is why the worker must
keep `nodejs_compat` enabled in `wrangler.json`.

## Deploying from GitHub Actions

`.github/workflows/deploy-web.yml` runs on every push to `master` and on manual
dispatch from `master`. It runs both CI checks, deploys Convex for that commit,
then builds and publishes the worker with `varlock-wrangler deploy`. A failed
backend deploy blocks both the worker and nightly publication. Retry **Deploy web**
on the current `master` after resolving the error. Run data migrations separately.

Create a GitHub environment named `convex-production` restricted to the `master`
branch. Store a production deployment key as the environment secret
`CONVEX_DEPLOY_KEY`. Only the backend deploy step receives it. Both apps' public
Convex URLs must match that key's deployment.

Repository configuration it needs:

| Name                    | Kind     | Where it comes from                                                                                                                                                                                                    |
| ----------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | secret   | Cloudflare dashboard → My Profile → API Tokens → Create Token → "Edit Cloudflare Workers" template (or a custom token with _Workers Scripts: Edit_, _Account Settings: Read_, and _Zone: Read_ for the deploy account) |
| `CLOUDFLARE_ACCOUNT_ID` | secret   | Cloudflare dashboard → Workers & Pages → Account ID (right sidebar)                                                                                                                                                    |
| `VITE_CONVEX_URL`       | variable | Convex dashboard → the production deployment's URL, `https://<deployment>.convex.cloud`                                                                                                                                |
| `VITE_CONVEX_SITE_URL`  | variable | Same deployment's HTTP actions URL, `https://<deployment>.convex.site`                                                                                                                                                 |

The two Convex URLs are `@public` in `apps/web/.env.schema`, so they are already
in the client bundle as `VITE_*` values. Set them as repository variables so
the deployment check can compare them with the mobile URLs.

Any future key marked `@sensitive` in the schema is uploaded as a Worker secret
automatically on the next deploy; no dashboard step is needed.

## Owner runbook (one-time)

1. **Create the Cloudflare account.** Free plan, no card. Cloudflare's free
   Workers plan may be used commercially.
2. **Adopt the DNS zone.** Add `cozi.app` as a zone in the same Cloudflare
   account as the Worker and point the registrar's nameservers at Cloudflare.
   A Worker custom domain requires the zone to live in that account.
3. **Create the deploy token and account id**, both listed in the table above,
   and add them to the repo: Settings → Secrets and variables → Actions.
4. **First deploy.** Push to `master` (or Actions → _Deploy web_ → Run
   workflow). The first run creates the Worker named `cozi-web`.
5. **Attach the custom domain.** Workers & Pages → `cozi-web` → Settings →
   Domains & Routes → Add → Custom domain → `cozi.app` (and `www` if used). If
   the zone is on Cloudflare, the required DNS record is created for you.
   The Worker's `https://cozi-web.<account>.workers.dev` hostname is the
   staging/preview URL and needs no DNS work.
6. **Update Convex** (dashboard → the production deployment → Settings →
   Environment Variables):
   - `SITE_URL` → `https://cozi.app` (the new origin). This drives Better-Auth's
     `baseURL.allowedHosts`, `trustedOrigins`, the origin of password-reset
     links, and Pey's return URL. A stale value breaks sign-in redirects, reset
     links, and CoDi returns.
   - `WAITLIST_SITE_URL` → only if set today; point it at the new origin so
     waitlist confirmation links do not land on the old host.
   - Nothing else changes: `CONVEX_SITE_URL` is managed by Convex.
7. **Verify on the new domain**: landing page renders, sign-in round-trips
   (`/api/auth/*` is proxied through the Worker), a password-reset email links
   to the new domain, and the Convex dashboard shows the browser origin as
   trusted rather than rejected.
8. **Retire Vercel** once the above is green: delete the Vercel project (or
   downgrade the team to Hobby) and remove the checkout's old `.vercel/`
   directory. `vercel.json` is already gone from the repo.

## Rollback

Redeploy from Cloudflare's build history (Workers & Pages → `cozi-web` →
Deployments → Rollback), or re-run the workflow on an earlier commit. Convex
`SITE_URL` must match whichever host serves the app, so revert it together.

## Free tier: what it means at 100 / 1k / 10k users

Sources: Cloudflare [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
and [Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
read 2026-11-29.

|               | Workers Free                                 | Workers Paid                                                     |
| ------------- | -------------------------------------------- | ---------------------------------------------------------------- |
| Requests      | 100,000 per day                              | 10M/month included, then $0.30/M                                 |
| CPU time      | 10 ms per invocation                         | 30M CPU-ms/month included, then $0.02/M ms; 30 s default ceiling |
| Static assets | Free and unlimited, do not count as requests | same                                                             |

Assumption (marked as an assumption): one signed-in page view costs roughly one
Worker invocation (SSR) plus its static assets, which are free. Then:

- **100 monthly actives**, ~50 page views each: ~5,000 Worker requests/month,
  ~0.2k/day. Nowhere near any limit. US$0.
- **1,000 monthly actives**: ~50,000 requests/month, ~1.7k/day. Still US$0.
- **10,000 monthly actives**: ~500,000 requests/month, ~17k/day at a flat rate.
  Peak days would have to be 6x the average to reach 100k/day. Still US$0.

The request quota is not the first wall. At ~100k Worker requests/day
(≈3M/month) cozi crosses into Workers Paid at US$5/month, which at the 50
page-views-per-user assumption is roughly **60,000 monthly active users** (or
about 30,000 at 100 page views each). The real first wall is the **10 ms CPU
budget**: Cloudflare's own guidance says authentication and server-side
rendering workloads typically need 10–20 ms of CPU per invocation. If cozi's SSR
routes consistently exceed 10 ms, requests fail with Error 1102 on the Free plan
regardless of traffic, and the answer is Workers Paid at US$5/month. Watch
**Metrics → Errors → Exceeded CPU Time Limits** on the Worker after launch; the
first occurrence is the signal to upgrade.

So the first dollar Cloudflare earns from cozi is US$5/month, triggered by
either of two things, whichever comes first: sustained CPU above 10 ms per SSR
invocation, or more than 100,000 Worker (non-asset) requests in a day.
