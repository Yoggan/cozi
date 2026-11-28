# Cozi landing page: plan and design

Replaces the bare `/` route in `apps/web` with a marketing landing page. Style source: the
`cozi-style` skill (`.claude/skills/cozi-style/SKILL.md`). References (Fudge collection "Cozi
landing page"): Link (deep green, pill rows), Grey (phone hero, numbered feature cards), Mercury
(two-audience cards).

## Goal

A signed-out visitor understands in five seconds what Cozi is ("paga y cobra con tu @handle, sin
comisiones, con CoDi"), sees the app's calm look, and takes one action: **Crea tu cuenta**
(`/dashboard`, which already routes to sign in / sign up). Businesses can still look up a store by
`@handle` (existing feature, kept).

## Design direction

"Calma premium, cerca de ti." Dark by default (black canvas), deep green brand bands, one primary
button per view, generous space, nothing shouts. Light mode must also work (tokens only).

- Container: `mx-auto w-full max-w-5xl px-4 sm:px-8` (same edge as `Header`).
- Section rhythm: `py-16 sm:py-24`; inside, spacing only from 4 8 12 16 20 24 32 48 64.
- Type: Plus Jakarta Sans (already loaded). Display `text-4xl sm:text-6xl font-extrabold
  tracking-tight`, section titles `text-3xl sm:text-4xl font-bold tracking-tight`, body
  `text-base sm:text-lg text-muted-foreground`. Eyebrows: `text-xs font-semibold uppercase
  tracking-[0.15em] text-muted-foreground`. Amounts always `tabular-nums` (use the `.amount` class).
- Colour: only Tailwind tokens from `packages/ui/src/styles/globals.css` (`bg-background`,
  `bg-card`, `bg-brand text-brand-foreground`, `text-muted-foreground`, `border`, `text-success`,
  `bg-highlight text-highlight-foreground`). No raw hex. Received money green, sent neutral, never
  red except errors.
- Radius: cards `rounded-3xl` (24), section bands `rounded-[2rem]` (32), buttons/chips pill
  (`rounded-full`).
- Buttons: `buttonVariants` from `@cozi/ui/components/button` with `<Link>`; primary only for
  "Crea tu cuenta". Others `variant: "secondary"` or `"ghost"`.
- Icons: `lucide-react` (already the web app's icon set), `aria-hidden="true"`, size-5/size-6.
- No images, no new dependencies, no animation libraries. Motion, if any, is CSS only and
  disabled under `motion-reduce:`.
- Copy: Spanish (MX), "tú", short, no jargon. `$1,250.00`, meta with `·`.

## Page structure (top to bottom)

| #   | Section              | File                                            | id              |
| --- | -------------------- | ----------------------------------------------- | --------------- |
| 1   | Hero                 | `apps/web/src/components/landing/hero.tsx`      | `inicio`        |
| 2   | Cómo funciona        | `apps/web/src/components/landing/steps.tsx`     | `como-funciona` |
| 3   | Lo que puedes hacer  | `apps/web/src/components/landing/features.tsx`  | `funciones`     |
| 4   | Para ti y tu negocio | `apps/web/src/components/landing/audiences.tsx` | `negocios`      |
| 5   | Preguntas + cierre   | `apps/web/src/components/landing/faq.tsx`       | `preguntas`     |

`apps/web/src/routes/index.tsx` only assembles them inside `<main id="contenido">` (the root
layout's skip link targets `#contenido`). The orchestrator owns `index.tsx`.

### 1. Hero

Two columns on `lg`, stacked on mobile. Left: eyebrow "Pagos entre personas · México", `<h1>`
"Paga y cobra con tu @handle.", subtitle "Manda dinero a tu gente en segundos. Sin comisiones,
con CoDi.", primary CTA "Crea tu cuenta" -> `/dashboard`, ghost link "Cómo funciona" ->
`#como-funciona`, trust line "Sin comisiones · CoDi · Directo a tu CLABE" with a ShieldCheck icon. Right: a
CSS phone mock (rounded-[2rem] border, bg-card) showing an AmountDisplay ("Recibiste de @ana.lu",
`$1,250.00` green, "MXN · CoDi · Sin comisión") and three ActivityRows (one received green, two
sent neutral). Phone mock is decorative: `aria-hidden="true"`; the h1 carries the meaning.

### 2. Cómo funciona

Eyebrow "Cómo funciona", h2 "Tres pasos y listo." Ordered list (`<ol>`) of three cards numbered
"01 —", "02 —", "03 —": "Elige tu @" (Tu @handle es tu cuenta. Compártelo y te pagan.),
"Agrega tu CLABE una sola vez." (Vinculas tu banco y ya no la vuelves a escribir.), "Manda y cobra."
(Con un toque, a tu gente, sin comisión con CoDi.).

### 3. Lo que puedes hacer

h2 "Todo lo que pasa con tu dinero, claro." Bento grid (`sm:grid-cols-2 lg:grid-cols-3`) of
feature cards: Cobra con CoDi (QrCode), Divide la cuenta (SplitSquareHorizontal/Users), Tu gente a
un toque (AtSign), Avisos para tu negocio (Bell), Cierre del día para tu negocio (ReceiptText),
Sin comisiones (BadgePercent). Each: icon in a `bg-highlight/15` circle, title, one sentence.

### 4. Para ti y tu negocio

Full-bleed-inside-container band `rounded-[2rem] bg-brand text-brand-foreground`. h2 "Para ti y
para tu negocio." Two cards (Mercury pattern): "Cozi personal" (manda, cobra, divide) with
secondary link "Crea tu cuenta" -> `/dashboard`; "Cozi negocios" (catálogo, pedidos, cierre del
día) with the existing business lookup form moved here verbatim from the old `index.tsx`
(`Form` + `Field` from `@/components/cozi`, `normalizeHandle`/`HANDLE_PATTERN`, navigate to
`/b/$handle`, error "Escribe un @handle válido.").

### 5. Preguntas + cierre + pie

h2 "Preguntas frecuentes." Native `<details>`/`<summary>` (no JS) for: ¿Cobra comisión? / ¿Qué es
CoDi? / ¿Mi dinero está seguro? / ¿Puedo usarlo para mi negocio? / ¿Necesito tarjeta?. Then a
closing band: "Manda tu primer pago." + primary "Crea tu cuenta". Then `<footer>` with the `cozi`
wordmark, "Hecho en México", and the year (`new Date().getFullYear()`).

## Build: five parallel threads

Each thread owns exactly one section file and its test, and touches nothing else. The
orchestrator wires `index.tsx`, runs the gates and the browser pass.

## Testing ("thermonuclear")

Per thread (must pass before reporting done):

1. Unit render test `apps/web/src/components/landing/<name>.test.tsx` with `node:test` +
   `node:assert/strict` + `renderToStaticMarkup` from `react-dom/server`. Wrap in a TanStack memory
   router if the section uses `<Link>` (helper: `apps/web/src/components/landing/test-utils.tsx`,
   created by the orchestrator). Assert: exactly the expected heading level and text, section
   `id`, every CTA `href`, every amount uses `tabular-nums`, no raw hex (`#[0-9a-f]{3,8}`) in the
   markup, decorative blocks `aria-hidden`, no `text-red`/`destructive` class on money, copy uses
   "tú" forms (no "usted"/"su cuenta").
   Run from `apps/web`: `node --import tsx --test src/components/landing/<name>.test.tsx` (all web tests: `pnpm --filter @cozi/web test`).
2. `pnpm --filter @cozi/web exec tsc --noEmit -p .` clean for the thread's files.
3. `pnpm exec oxlint apps/web/src/components/landing` and `pnpm exec oxfmt --check` on its files.

Orchestrator gates after merge:

4. All landing tests together, plus the existing `storefront-cart.test.ts`.
5. `pnpm check-types` (web build + tsc), `pnpm exec oxlint`, `pnpm exec oxfmt --check`.
6. Live browser pass on `pnpm dev:web`: 390px and 1280px, dark and light; no console errors, no
   horizontal scroll, skip link lands on `#contenido`, keyboard tab order reaches every CTA with a
   visible focus ring, the business lookup navigates to `/b/<handle>` and shows the error for an
   invalid handle.
7. Independent review delegate against the `cozi-style` checklist.
