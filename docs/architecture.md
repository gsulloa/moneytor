# Arquitectura de moneytor

## Stack

- **Base:** Next.js 16 (App Router, `src/`, TypeScript, Turbopack), React 19, Node 24.x, pnpm 10.
- **UI:** Tailwind CSS 4 y shadcn/ui (`button`, `card`, `input`, `label`, `sonner`).
- **Base de datos:** Neon Postgres (Marketplace de Vercel), Drizzle ORM, drizzle-kit y `@neondatabase/serverless` con el driver HTTP. Validaciones con `zod`.
- **Auth:** Neon Auth (Better Auth gestionado) con Google vía `@neon/auth` (0.8.x). Los usuarios quedan en el schema `neon_auth` de la misma base (`neon_auth.user`); la app no crea tablas de auth.
- **Deploy:** Vercel Hobby (el repo personal se puede conectar; Hobby no permite repos de organizaciones).

El cliente Drizzle (`src/db/index.ts`) es perezoso: `getDb()` falla con un mensaje claro solo si se usa sin `DATABASE_URL`, así `next build` pasa sin la base provisionada.

## Región de Vercel y Neon

`vercel.json` fija `regions` para las funciones. **Debe coincidir con la región de Neon**:

El usuario usa la app desde Europa: el proyecto de Neon debe crearse en `aws-eu-central-1` (Frankfurt) y las funciones de Vercel corren en `fra1`.

| Neon | Vercel (`regions`) |
|---|---|
| `aws-eu-central-1` (Frankfurt) | `fra1` (valor actual) |
| `aws-sa-east-1` | `gru1` |
| `aws-us-east-1` | `iad1` |

Neon Auth solo funciona en regiones AWS y con front y back en el mismo dominio (sin dominios cruzados).

## Autenticación

Archivos: `src/server/neon-auth.ts` (instancia perezosa), `src/server/auth.ts` (`requireUser()`, `getCurrentUser()`), `src/proxy.ts`, `src/app/api/auth/[...path]/route.ts`, `src/app/auth/sign-in`, `src/app/actions/auth.ts`.

- **Variables:** `NEON_AUTH_BASE_URL` (Auth URL de la consola de Neon) y `NEON_AUTH_COOKIE_SECRET` (mínimo 32 caracteres, `openssl rand -base64 32`).
- **Flujo OAuth:** el botón "Continuar con Google" (client) crea el `authClient` al hacer clic y llama `signIn.social({ provider: "google", callbackURL })` -> POST `/api/auth/sign-in/social` (nuestro route handler) -> Google -> Neon Auth -> vuelve a `/dashboard?neon_auth_session_verifier=...` -> el proxy intercambia el verifier por la cookie de sesión y redirige a la URL limpia. Por eso `callbackURL` debe estar cubierta por el matcher del proxy.
- **Rutas públicas:** login (`/auth/sign-in`), vistas `/auth/*` de Neon y `/api/auth/*`. Todo lo demás lo protege el proxy (sin cookie de sesión redirige al login sin llamada de red).
- **`requireUser()`** es la única fuente de `userId` para `src/server/*`; no recibe argumentos y redirige al login sin sesión.
- **Build sin env:** `getAuth()` es perezoso (no lee `process.env` al importar), así `pnpm build` pasa sin variables. Route handler y proxy lo evalúan por request.
- **Cookie de sesión en caché:** el proxy la valida localmente (JWT, TTL 5 min, sin red); solo cada ~5 min hay una llamada a Neon Auth para re-emitirla. El proxy reenvía las cookies refrescadas en los headers del request para que el Server Component no vaya upstream ni intente setear cookies durante el render.
- **Google:** en desarrollo usa las credenciales compartidas de Neon; las propias van en MT-10, y el dominio de producción debe agregarse a los *trusted domains* de Neon Auth.

## cacheComponents y datos por usuario

Se mantiene `cacheComponents: true` (con `partialPrefetching`): el shell (layout, navegación, placeholders, login) se prerenderiza como estático y sale de la CDN sin gastar CPU de Vercel ni despertar Neon; lo dinámico por usuario se lee en request time dentro de `<Suspense>`. Reglas:

- Toda lectura de sesión (`requireUser()`, `getCurrentUser()`) y de datos por usuario ocurre en componentes dentro de un `<Suspense>`, o en Server Actions / Route Handlers. Nunca en el nivel superior de un layout ni fuera de `<Suspense>`. `readCurrentUser` llama `await connection()` para diferir al request time.
- **Prohibido** `"use cache"` / `"use cache: remote"` en funciones que devuelvan datos de usuario o lean la sesión. React `cache()` (memo por request) sí está permitido.
- **Prohibido** `export const dynamic`, `revalidate`, `fetchCache` y `runtime` en segmentos (incompatibles con `cacheComponents`).
- Nada de `new Date()`/`Date.now()`/`Math.random()` en código prerenderizado; si hace falta, dentro de `<Suspense>` tras `await connection()`.

## Límites de la capa gratuita

| Límite | Regla de diseño |
|---|---|
| Neon: 100 CU-h/mes, scale-to-zero a los 5 min | Nada de polling, keep-alive ni crons que despierten la DB. Datos con Server Components y Server Actions, una sola consulta agregada por pantalla. |
| Neon: 1 GB de almacenamiento | Montos como `bigint` en unidades menores, sin adjuntos ni blobs en la DB, solo índices necesarios (`(user_id, occurred_at)`). |
| Neon Auth: solo regiones AWS, front y back en el mismo dominio | Funciones de Vercel en la región más cercana a Neon (`vercel.json` → `regions`). Sin dominios cruzados. |
| Vercel: 4 h de CPU activa y 1M invocaciones al mes | Sin fetch del cliente en bucle. Agregaciones en SQL, no en JS. Listados paginados (limit/cursor). |
| Vercel: cron como máximo 1 vez al día | Los periodos de presupuesto se calculan al leer (semana/mes a partir de la fecha), sin cron de "cierre". |
| Vercel: 5K optimizaciones de imagen al mes | No usar `next/image` con imágenes remotas. Iconos SVG (lucide). |
| Vercel: logs de runtime de 1 h, 100 deploys al día | Errores con mensajes claros en la UI. No empujar commits en bucle. |
| Hobby: uso no comercial | App personal, sin pagos ni anuncios. |

## Modelo de datos propuesto

Referencia para las unidades de la orquestación (el schema real se implementa en la unidad 3, en `src/db/schema.ts`). Cada cuenta tiene su propia moneda; no hay conversión automática y los totales se agrupan por moneda.

### `accounts`
`id`, `user_id` → `neon_auth.user`, `name`, `type` (`bank` | `credit_card` | `cash` | `wallet` | `other`), `currency` (ISO-4217), `initial_balance_minor` (bigint), `archived_at`.

### `categories`
`id`, `user_id`, `name`, `kind` (`income` | `expense`), `color`, `icon`, `archived_at`.

### `transactions`
`id`, `user_id`, `account_id`, `category_id` (nullable), `type` (`income` | `expense` | `transfer`), `amount_minor` (bigint, > 0), `occurred_at` (date), `note`, `transfer_group_id` (nullable).

Una transferencia son dos filas enlazadas por `transfer_group_id`, cada una con el monto en la moneda de su cuenta, lo que permite transferencias entre monedas.

### `budgets`
`id`, `user_id`, `category_id`, `period` (`weekly` | `monthly`), `amount_minor`, `currency`, `starts_on`. El progreso se calcula al leer.

### Reglas
- El saldo se calcula, no se guarda: `initial_balance_minor + Σ movimientos`.
- Toda tabla lleva `user_id` y toda consulta filtra por el `userId` de la sesión.
- Índice principal: `(user_id, occurred_at)` en `transactions`.
