# Arquitectura de moneytor

## Stack

- **Base:** Next.js 16 (App Router, `src/`, TypeScript, Turbopack), React 19, Node 24.x, pnpm 10.
- **UI:** Tailwind CSS 4 y shadcn/ui (`button`, `card`, `input`, `label`, `sonner`, `dialog`, `alert-dialog`, `progress`).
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
- **Rutas públicas:** login (`/auth/sign-in`), vistas `/auth/*` de Neon y `/api/auth/*`. Todo lo demás lo protege el proxy (sin cookie de sesión redirige al login sin llamada de red). Los assets de la PWA (`/manifest.webmanifest`, `/icons/*`, `/apple-icon*`) están excluidos del matcher del proxy, así que no lo invocan.
- **`requireUser()`** es la única fuente de `userId` para `src/server/*`; no recibe argumentos y redirige al login sin sesión.
- **Build sin env:** `getAuth()` es perezoso (no lee `process.env` al importar), así `pnpm build` pasa sin variables. Route handler y proxy lo evalúan por request.
- **Cookie de sesión en caché:** el proxy la valida localmente (JWT, TTL 5 min, sin red); solo cada ~5 min hay una llamada a Neon Auth para re-emitirla. El proxy reenvía las cookies refrescadas en los headers del request para que el Server Component no vaya upstream ni intente setear cookies durante el render.
- **Google:** producción usa credenciales OAuth propias (guía en [`docs/deploy.md`](deploy.md)).

## Aislamiento por usuario y RLS

- **Regla:** `userId` solo sale de `requireUser()` (nunca del cliente). Toda query de `src/server/*` filtra por `user_id`; los joins con `accounts`/`categories`/contraparte de transferencia también; updates y deletes llevan la propiedad en el `WHERE`; las referencias cruzadas (cuenta, categoría, contraparte) se validan en la misma sentencia contra el mismo usuario.
- **Auditoría MT-10 (#12):** sin fugas de aislamiento. Se endureció `categoryInUse` (`src/server/categories.ts`), cuyas subconsultas ahora también filtran por `user_id` (no era explotable, pero se repite por defensa en profundidad).
- **Revisión rápida:** `grep -n "user_id\|userId" src/server/*.ts`.
- **Decisión RLS: no se activa.** La app usa un único rol (dueño de las tablas) por el driver HTTP `neon-http`: el dueño se salta RLS salvo con `FORCE ROW LEVEL SECURITY`, y el driver no tiene transacciones interactivas para hacer `set_config('app.user_id', …)` por request. La alternativa de Neon (RLS con JWT: rol `authenticated` + JWT de Neon Auth en cada conexión) obliga a reescribir la capa de datos y, si falla, deja la app sin datos en producción. La defensa es la capa única `src/server/*` + `requireUser()` + ownership en SQL + la auditoría. Revisar si se migra a un driver con transacciones o al Data API de Neon.

## cacheComponents y datos por usuario

Se mantiene `cacheComponents: true` (con `partialPrefetching`): el shell (layout, navegación, placeholders, login) se prerenderiza como estático y sale de la CDN sin gastar CPU de Vercel ni despertar Neon; lo dinámico por usuario se lee en request time dentro de `<Suspense>`. Reglas:

- Toda lectura de sesión (`requireUser()`, `getCurrentUser()`) y de datos por usuario ocurre en componentes dentro de un `<Suspense>`, o en Server Actions / Route Handlers. Nunca en el nivel superior de un layout ni fuera de `<Suspense>`. `readCurrentUser` llama `await connection()` para diferir al request time.
- **Prohibido** `"use cache"` / `"use cache: remote"` en funciones que devuelvan datos de usuario o lean la sesión. React `cache()` (memo por request) sí está permitido.
- **Prohibido** `export const dynamic`, `revalidate`, `fetchCache` y `runtime` en segmentos (incompatibles con `cacheComponents`).
- Nada de `new Date()`/`Date.now()`/`Math.random()` en código prerenderizado; si hace falta, dentro de `<Suspense>` tras `await connection()`.

## Cabeceras de seguridad

`next.config.ts` → `headers()` las aplica a todas las rutas:

- `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.
- `X-Frame-Options: DENY` y `Content-Security-Policy: frame-ancestors 'none'`: anti-clickjacking.
- `Permissions-Policy` restrictiva (sin cámara, micrófono, geolocalización, pagos, USB ni topics).
- **HSTS** lo envía Vercel (`max-age=63072000; includeSubDomains; preload`); no se duplica.
- **Sin CSP completa:** Next usa scripts inline (payload RSC, hidratación) y haría falta un nonce por request vía proxy, lo que fuerza render dinámico y rompe el shell estático de `cacheComponents`. Queda como seguimiento. Si se implementa, incluir `manifest-src 'self'` (y `worker-src 'self'` si algún día hay service worker).
- **Neon Auth no se ve afectado:** usa una ventana emergente solo si la app corre dentro de un iframe; con `DENY` siempre redirige a página completa. Por eso no se pone `Cross-Origin-Opener-Policy`.
- Las Server Actions ya validan `Origin` (protección CSRF integrada de Next).

## PWA

- **Archivos**: `src/app/manifest.ts` (servido en `/manifest.webmanifest`), `public/icons/*`, `src/app/apple-icon.png`, y `viewport`/`appleWebApp` en `src/app/layout.tsx`.
- **Íconos**: PNG estáticos commiteados que se regeneran con `pnpm pwa:icons` (Chromium de Playwright; requiere `pnpm exec playwright install chromium`). El diseño vive en `scripts/pwa-icons/generate.ts`. El maskable deja el glifo dentro de la zona segura del 80 %.
- **Sin service worker** (decisión): no hace falta para instalar y evita cualquier riesgo de cachear datos financieros. No se guarda nada del usuario en Cache Storage, IndexedDB ni localStorage. No hay modo offline.
- **Proxy**: los assets de la PWA están fuera del matcher; un redirect al login haría fallar la instalación en silencio.
- **Theme color**: sigue `prefers-color-scheme` (claro `#F8FAFC`, oscuro `#0F172A`), no la elección manual del toggle.
- **Capa gratuita**: assets estáticos desde la CDN, sin invocaciones del proxy, sin polling ni sync. No despierta Neon.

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

## Consumo estimado de capa gratuita

Consultas por carga de pantalla (todas filtradas por `user_id`, agregadas en SQL y en paralelo con `Promise.all`):

| Pantalla | Viajes a la DB por carga | Detalle |
|---|---|---|
| Shell, login, navegación | 0 | Prerender estático (`cacheComponents`), sale de la CDN. |
| Sesión (`requireUser`) | 0 (≈1 llamada a Neon Auth cada ~5 min) | El proxy valida la cookie JWT localmente; la re-emisión periódica consulta `neon_auth` en la misma base, así que también cuenta como actividad de cómputo. |
| `/dashboard` | 5 | Saldos (con su conciliación), resumen del periodo, presupuestos y últimos 5 movimientos. Q2 = `db.batch` con 5 sentencias (resumen del periodo, categorías activas, conteo de pendientes, gasto por categoría con tasas y conteo de revisiones abiertas con el índice parcial `sync_reviews_user_open_idx`; una sola petición HTTP); +1 solo si falla la consulta de tasas (reintento sin tasas); +1 la primera vez si hay que sembrar categorías. Los últimos movimientos incluyen el `receiptId` en la misma consulta. + historial compacto para sugerir en el ingreso rápido, en paralelo, ≤ 2.000 filas de 365 días. |
| `/cuentas` | 1 | `listAccountsQuery` (saldo calculado en SQL; incluye la conciliación con el último snapshot, sin consulta extra). |
| `/movimientos` (incluye transferencias) | 4 + 1 | Cuentas, categorías y página de 50 por cursor + historial compacto para «Nuevo movimiento»; la página incluye `left join receipts` para el icono del ticket (sin consulta extra). +1: el badge «Duplicados» (#118), en su propio `<Suspense>`, solo sin `?cursor`: `db.batch` de 2 sentencias (candidatos y descartes). |
| `/movimientos/duplicados` | 1 | `db.batch`: candidatos (una sentencia con self-join) y descartes del usuario. |
| Resolver un grupo de duplicados | 1 + 1 | Una lectura del grupo y una sentencia todo-o-nada (borra y marca), más el re-render por `revalidatePath`. |
| `/movimientos/exportar` (descarga CSV) | 1 | Route handler GET; una consulta por rango (≤ 366 días, ≤ 10.000 filas), sin paginar. |
| `/movimientos/importar` | 3 | Cuentas, categorías y últimas 10 importaciones. La vista previa de plantilla (revisar duplicados) hace 4 consultas (cuentas, categorías e historial en paralelo + duplicados). Confirmar una importación: 4 (cuentas, categorías, duplicados, una sentencia de inserción en bloque). Exportación de banco: vista previa 5 (en paralelo: cuentas+enlace, categorías, historial agregado, `external_id` existentes, ventana ±3 días); confirmar 5 + 1 sentencia. |
| `/movimientos/por-categorizar` | 4 | En paralelo: categorías, página de 50 por cursor, agregado de pendientes (conteo y grupos por `(type, note)`) e historial agregado; la página incluye las columnas de propuesta en la misma consulta. |
| `/movimientos/por-revisar` | 1 | `db.batch` con 4 sentencias: página de 50 por cursor `(occurred_at, id)` con los candidatos en `json_agg`, cuentas activas, categorías activas y conteo de abiertas. |
| `/categorias` | 1 (3 la primera vez: select, seed y select) | `listCategories`. |
| `/presupuestos` | 2 | Categorías y presupuestos con progreso en una sola consulta. |
| `/tickets` | 3 (1 al paginar) | En paralelo: listado de 50 por cursor `(purchased_on, id)`, resumen de 12 meses agregado en SQL (gasto, visitas, ticket medio y máximo por ventana) y presupuestos con progreso (`listBudgetsSql`). Con `?cursor` solo el listado. |
| `/tickets/productos` | 1 | Top 50 productos por gasto o visitas en el rango (máx. 366 días), agregado en SQL. |
| `/tickets/productos/[key]` | 2 | En paralelo: últimos 100 precios (con conteos por tipo en ventana) y gasto mensual de 12 meses del producto. |
| `/tickets/[id]` | 1 | Cabecera, movimiento y cuenta enlazados y líneas en una consulta (`json_agg`). |
| «Convertir en transferencia» (#89) | 1 al abrir (+1 por búsqueda o «Ver más») | Diálogo: 1 consulta acotada. Convertir (a): 1 sentencia; (b): 2 lecturas en paralelo + 1 sentencia; volver: 1 sentencia; +2 lecturas de diagnóstico solo si falla. |
| Resolver una revisión (#115) | 1 lectura + 1 sentencia | Más 1–2 lecturas de diagnóstico solo si falla, y el re-render por `revalidatePath`. |
| «Ajustar saldo» (#116) | 1 sentencia (+1 lectura de moneda en modo manual; +1 de diagnóstico solo si falla) | Más las consultas de la página re-renderizada por `revalidatePath`. La vista previa se calcula en el cliente. |
| Mutación (Server Action) | 1–2 (+ diagnóstico solo si falla) + las consultas de la página re-renderizada por `revalidatePath` | Movimiento o transferencia: lectura de moneda + sentencia única. Categorizar o deshacer: 1 sentencia. |
| `pnpm bank-sync` (local) | ~8 por corrida (+1 transacción con `--commit`, +1 transacción de revisiones con `--commit`; +2 sentencias con `--commit` si el proveedor informa saldos) | Despierta Neon una vez; uso manual y esporádico, no pasa por Vercel. |

- **Sin polling:** el grep `setInterval|setTimeout|router.refresh|next/image|<img|remotePatterns` sobre `src`, y `crons` en `vercel.json`, no devuelven resultados (al momento de MT-10; la única coincidencia de `next/image` es el matcher de `src/proxy.ts`, que excluye `_next/image`).
- **Neon** (uso personal): compute de 0,25 CU con scale-to-zero a 5 min. Una sesión de ~5 min mantiene el compute despierto ~10 min (uso + cola de 5 min) ≈ 0,04 CU-h. Con 3–10 sesiones al día, **≈ 4–13 CU-h/mes** frente a 100. Almacenamiento: ~200 B por movimiento con índices; 10.000 movimientos ≈ 2–4 MB.
- **Vercel:** ~50–150 ms de CPU activa por render (la espera de I/O no cuenta). Con ~50 cargas al día, **< 10 min de CPU/mes** frente a 4 h. Invocaciones (proxy + renders + actions + prefetch): ~300–800 al día, **< 25K/mes** frente a 1M. Optimizaciones de imagen: 0.
- Cómo revisarlo cada mes: [`docs/deploy.md#monitorear-el-consumo`](deploy.md#monitorear-el-consumo).

## Modelo de datos

El schema real está en `src/db/schema.ts` (migraciones en `drizzle/`). Cada cuenta tiene su propia moneda; no hay conversión automática y los totales se agrupan por moneda. Excepción: los presupuestos y los gastos por categoría del dashboard (ver Presupuestos y Dashboard).

### Convenciones comunes
- `id uuid` (`gen_random_uuid()`).
- `user_id uuid not null` → `neon_auth.user(id)` `on delete cascade`.
- `created_at` / `updated_at` `timestamptz`.
- Montos `bigint` en unidades menores (`number` en TS, por lo tanto `sum()` debe castearse).
- Fechas `date` como `"YYYY-MM-DD"`.
- `currency char(3)` con check `^[A-Z]{3}$`.
- Enums Postgres: `account_type`, `category_kind`, `transaction_type`, `transfer_direction`, `budget_period`, `receipt_payment_method`.

### `accounts`
`id`, `user_id`, `name`, `type` (`bank` | `credit_card` | `cash` | `wallet` | `other`), `currency` (ISO-4217, check `^[A-Z]{3}$`), `initial_balance_minor` (bigint, default 0, puede ser negativo), `archived_at`, `created_at`, `updated_at`.

### `categories`
`id`, `user_id`, `name`, `kind` (`income` | `expense`), `color`, `icon`, `archived_at`, `created_at`, `updated_at`.

Índice único `categories_user_kind_name_uq` sobre `(user_id, kind, lower(name))`: sin distinguir mayúsculas e incluyendo archivadas (desarchivar nunca choca). `color` es una clave de la paleta fija e `icon` un nombre lucide de la allowlist (`src/lib/categories.ts`).

Set por defecto: `listCategories(userId)` (`src/server/categories.ts`) lo siembra con `insert ... on conflict do nothing` solo cuando el usuario no tiene ninguna categoría (contando archivadas). Coste: 1 consulta por visita, 3 la primera vez; sin hook por request ni cron. Si el usuario elimina todas sus categorías, el set vuelve a aparecer.

Eliminar solo borra categorías sin movimientos ni presupuestos; si tienen uso se archivan. El `kind` no se puede cambiar si la categoría tiene uso.

### `transactions`
`id`, `user_id`, `account_id` (`on delete no action`), `category_id` (nullable, `on delete no action`), `type` (`income` | `expense` | `transfer`), `amount_minor` (bigint, check > 0), `occurred_at` (date), `note`, `transfer_group_id` (nullable), `transfer_direction` (nullable, enum `transfer_direction`: `out` | `in`), `import_id` (nullable, FK a `imports`, `on delete cascade`; índice parcial `where import_id is not null`), `external_id` (nullable; id del banco en filas de bank-sync y `ses:<sha1>` en formatos de banco importados), `source` (nullable; `bank-sync:<proveedor>` o `import:<formato>`, null = manual), `converted_by_import_id` (nullable, FK a `imports`, `on delete set null`; índice parcial `where converted_by_import_id is not null`) y `pre_conversion_category_id` (nullable, FK a `categories`, `on delete no action`): el estado previo de una pata suelta que bank-sync convirtió en transferencia (D9), la propuesta de categoría de Codex (#94: `suggested_category_id` nullable, FK a `categories`, `on delete set null`; `suggestion_confidence` `high|medium|low`; `suggestion_reason` ≤ 160 caracteres; `suggestion_flag` solo `own_transfer`; `suggested_at`, que se conserva al categorizar para no reproponer; checks `transactions_suggestion_confidence_check`, `transactions_suggestion_reason_length` y `transactions_suggestion_flag_check`; migración `0009`), `created_at`, `updated_at`. Índice único parcial `transactions_user_account_external_id_uq` sobre `(user_id, account_id, external_id) where external_id is not null`: garantía final contra duplicados de bank-sync, incluso con dos corridas en paralelo.

#89: `app_converted_at` (timestamptz nullable; migración `0011`). Check `transactions_app_conversion_type_check` (solo `transfer` puede tenerla). Marca las filas convertidas en el lugar desde la app con «Convertir en transferencia»; la pata que crea el modo «crear la otra pata» queda en null, así que en un grupo con al menos una fila marcada la fila sin marca es la pata creada. Sin índice: se busca por `transfer_group_id`. Ver [Movimientos](#movimientos).

#118: `duplicate_of` (uuid nullable, **sin FK**; migración `0014`). Check `transactions_duplicate_check` (solo `income`/`expense`, sin `reversal_group_id` y distinto del propio `id`). Marca una fila de banco (con `external_id`) confirmada como duplicado de otra: queda fuera de totales, saldos y listados. Sin FK a propósito: con `on delete set null` borrar la fila conservada resucitaría el duplicado, con `cascade` se borraría y bank-sync lo recrearía, y con `no action` se rompería el borrado normal; un uuid colgante es inocuo. Sin índice nuevo. Ver [Duplicados](#duplicados-118).

#110: `reversal_group_id` (uuid nullable; migración `0010`). Check `transactions_reversal_type_check` (solo `income`/`expense` pueden tener grupo), índice único parcial `transactions_reversal_expense_uq` sobre `(reversal_group_id) where reversal_group_id is not null and type = 'expense'` (exactamente un gasto por grupo) e índice parcial `transactions_reversal_group_idx` sobre `(reversal_group_id) where reversal_group_id is not null`. Ver [Reversos y devoluciones](#reversos-y-devoluciones).

Check `transactions_transfer_consistency`: una `transfer` debe tener `transfer_group_id` y `transfer_direction` y no tener `category_id`; un `income`/`expense` no puede tener `transfer_group_id` ni `transfer_direction`.

Una transferencia son dos filas `transfer` con el mismo `transfer_group_id`: la de la cuenta origen con `transfer_direction = 'out'` y la de destino con `'in'`, cada una con `amount_minor > 0` en la moneda de su cuenta (misma moneda ⇒ montos iguales, exigido al escribir; monedas distintas ⇒ pueden diferir). Se eligió una columna explícita en vez de montos con signo (el check `> 0` y MT-6/MT-8 asumen montos positivos) o de una convención implícita (no validable por la DB).

### `imports`
`id`, `user_id`, `file_name`, `row_count` (check > 0), `created_at`; índice `(user_id, created_at)`. Una fila por importación desde Excel/CSV (no se guarda el archivo). Ver [Importación](#importación-excelcsv).

### `account_links`
`id`, `user_id`, `account_id` (FK a `accounts`, `on delete cascade`), `provider`, `external_ref`, `created_at`; único `(user_id, provider, external_ref)`. Enlaza una cuenta externa de un proveedor de bank-sync con una cuenta de moneytor. Solo la usan los scripts locales (ver [Bank-sync](#bank-sync-scripts-locales)).

### `account_balance_snapshots`
`id`, `user_id`, `account_id` (FK a `accounts`, `on delete cascade`), `as_of` (date), `balance_minor` (bigint, signo de moneytor: la deuda de una tarjeta es negativa), `source`, `created_at`; único `(account_id, as_of, source)` y check `source ~ '^(manual|bank-sync:[a-z0-9-]+|import:[a-z0-9-]+)$'` (migración `0012`). Saldo real que informó el banco (o el usuario) en una fecha: uno por cuenta, día y fuente; el último gana. Ver [Conciliación de saldos](#conciliación-de-saldos-116).

### `account_valuations`
`id`, `user_id`, `account_id` (FK a `accounts`, `on delete cascade`), `occurred_at` (date), `amount_minor` (bigint **con signo**: + ganancia, − pérdida; check `<> 0`), `created_at`; índice `(user_id, account_id, occurred_at)` (migración `0014`). Ajuste de valorización de una cuenta de inversión; filas inmutables. Ver [Inversiones y valorización](#inversiones-y-valorización-119).

### `budgets`
`id`, `user_id`, `category_id` (`on delete no action`), `period` (`weekly` | `monthly`), `amount_minor` (bigint, check > 0), `currency` (check `^[A-Z]{3}$`), `starts_on`, `created_at`, `updated_at`. El progreso se calcula al leer. Índice único `budgets_user_category_period_currency_uq` sobre `(user_id, category_id, period, currency)` (migración `0002`): se permite semanal y mensual para la misma categoría, o la misma categoría en dos monedas. Los presupuestos se **borran** (sin archivado; nada los referencia). `starts_on` es `min(hoy, inicio del periodo visto)` (`budgetStartsOn` en `src/lib/periods.ts`): al crear mirando un periodo pasado (`?fecha=`), el presupuesto empieza en ese periodo (lunes o día 1 según su tipo) y aparece en esa vista y en las siguientes; mirando hoy o el futuro, empieza hoy. Aparece en todo periodo cuyo fin sea `>= starts_on`, y el primer periodo cuenta completo.

### `receipts`
`id`, `user_id`, `merchant` (check `^[a-z0-9-]{2,30}$`), `external_id` (FACTURA SIMPLIFICADA), `store_code`, `purchased_on` (date), `purchased_time` (time, nullable, hora local), `total_minor` (bigint, check > 0), `currency` (check `^[A-Z]{3}$`), `payment_method` (enum `receipt_payment_method`: `card` | `cash` | `other`), `transaction_id` (nullable, FK a `transactions`, `on delete set null`), `fx_rate_micro` (bigint nullable, tasa implícita × 10^6 del enlace en otra moneda, check > 0), `import_id` (nullable, FK a `imports`, `on delete cascade`), `created_at`, `updated_at`. Índices: único `receipts_user_merchant_external_id_uq` `(user_id, merchant, external_id)` (idempotencia), único parcial `receipts_transaction_id_uq` `(transaction_id) where transaction_id is not null` (un ticket por movimiento), `(user_id, purchased_on)` y parcial `(import_id) where import_id is not null`. Migraciones `0007` y `0008`. Ver [`docs/receipts.md`](receipts.md#5-modelo-de-datos).

### `reversal_dismissals`
`id`, `user_id`, `expense_id` y `income_id` (FK a `transactions`, `on delete cascade`), `created_at`. Único `(user_id, expense_id, income_id)`. Guarda los pares de propuestas de reverso que el usuario descartó (#110); el descarte es por par para no ocultar para siempre un ingreso recurrente.

### `duplicate_dismissals`
`id`, `user_id`, `group_key` (sha1 hex de los ids del grupo ordenados y unidos por `,`; check `^[0-9a-f]{40}$`), `created_at`. Único `(user_id, group_key)`. Sin FK a `transactions`: si cambia la composición del grupo la clave cambia y el grupo vuelve a mostrarse (#118).

### `sync_reviews`
`id`, `user_id`, `account_id` (FK a `accounts`, `on delete cascade`), `provider`, `external_id`, `occurred_at` (date), `amount_minor` (bigint, check > 0), `currency` (check `^[A-Z]{3}$`), `description`, `entry_type` (`income` | `expense`), `direction` (`in` | `out`, consistente con `entry_type`), `reason_code`, `reason_text`, `candidate_ids` (jsonb, arreglo de hasta 10 ids de movimientos), `first_seen_at`, `last_seen_at`, `resolved_at`, `resolution` (`created` | `linked` | `converted` | `dismissed`; nulo si y solo si `resolved_at` es nulo), `resolution_note` (≤ 200), `created_at`, `updated_at`. Único `sync_reviews_user_account_external_id_uq` `(user_id, account_id, external_id)` (idempotencia del upsert) y parcial `sync_reviews_user_open_idx` `(user_id, occurred_at) where resolved_at is null`. Migración `0012`. La escribe bank-sync (upsert y autoresolución, solo con `--commit`) y la app (las resoluciones). Ver [Bandeja por revisar](#bandeja-por-revisar).

### `receipt_items`
`id`, `user_id` (redundante a propósito), `receipt_id` (FK a `receipts`, `on delete cascade`), `line_no` (check > 0), `description`, `product_key`, `quantity` (check > 0), `weight_g` (nullable, check > 0), `unit_price_minor` (bigint, nullable), `total_minor` (bigint, check > 0), `vat_rate_bp` (nullable, puntos básicos). Índices: único `(receipt_id, line_no)` y `(user_id, product_key)`. Borrar un `imports` borra sus tickets y líneas; borrar el movimiento deja `transaction_id = null`.

### Reglas
- El saldo se calcula, no se guarda: `initial_balance_minor + Σ movimientos`.
- Los totales de ingresos/gastos (resúmenes, presupuestos, dashboard) filtran `type in ('income','expense')` y suman el **monto que cuenta** (`countedMinorSql`, `src/db/reversal-sql.ts`): las devoluciones vinculadas no cuentan y los gastos con devolución cuentan por su neto. Las transferencias y las devoluciones solo afectan saldos.
- Las filas marcadas como duplicado (`duplicate_of`, #118) quedan fuera de totales **y** de saldos: `countedMinorSql` devuelve 0 y el `CASE` de saldo también. Bank-sync las ve solo en la dedupe por `external_id`.
- La conciliación compara `initial_balance_minor + Σ(occurred_at <= as_of)` contra el snapshot vigente de la cuenta (#116).
- `transactions_app_conversion_type_check`: solo una fila `transfer` puede llevar `app_converted_at` (#89).
- Toda tabla lleva `user_id` y toda consulta filtra por el `userId` de la sesión.
- Cuentas y categorías se archivan con `archived_at`; una categoría sin uso se puede eliminar.
- Índices: en `transactions` `(user_id, occurred_at)`, `(user_id, account_id)` y el único `(transfer_group_id, transfer_direction)` (a lo sumo una salida y una entrada por grupo; la columna líder sirve para buscar el par); en `categories` el único `(user_id, kind, lower(name))`; en `budgets` el único `(user_id, category_id, period, currency)`; en `transactions` también el único parcial `(user_id, account_id, external_id) where external_id is not null`; en `account_links` el único `(user_id, provider, external_ref)`; en `transactions` también el parcial `(converted_by_import_id) where converted_by_import_id is not null`, el único parcial `(reversal_group_id) where reversal_group_id is not null and type = 'expense'` y el parcial `(reversal_group_id) where reversal_group_id is not null`; en `reversal_dismissals` el único `(user_id, expense_id, income_id)`; en `receipts` el único `(user_id, merchant, external_id)`, el único parcial `(transaction_id) where transaction_id is not null`, `(user_id, purchased_on)` y el parcial `(import_id) where import_id is not null`; en `receipt_items` el único `(receipt_id, line_no)` y `(user_id, product_key)`; en `sync_reviews` el único `(user_id, account_id, external_id)` y el parcial `(user_id, occurred_at) where resolved_at is null`.
- La tabla `neon_auth.user` se declara en `src/db/neon-auth.ts`, fuera del schema que lee drizzle-kit, para que las migraciones no la creen. `db:migrate` requiere Neon Auth habilitado en la rama.

## Montos y monedas

- `src/lib/money.ts` es la única vía para parsear y formatear montos (unidades menores, enteros).
- El exponente sale de una tabla fija ISO-4217, no de `Intl`: define lo almacenado, y ICU del runtime puede discrepar (COP=0 en ICU, 2 en ISO).
- Entrada es-CL: coma decimal, puntos de miles bien agrupados, punto decimal solo con 1-2 dígitos; `-` solo donde se permita (p. ej. saldo inicial).
- `formatMoney` formatea con `es-CL`; sin aritmética float (strings + `BigInt`).
- **Lectura tolerante:** `formatMoney`/`formatMinorForInput` aceptan cualquier código (p. ej. una moneda insertada a mano); exponente de la tabla, si no el de `Intl`, si no 2; si `Intl` rechaza el código, número es-CL + código. Nunca lanzan por la moneda. Las cuentas con moneda fuera de la tabla se muestran (saldos, dashboard, presupuestos) pero no admiten movimientos nuevos.
- **Precisión:** los `sum()` se castean a `bigint` y se mapean con `Number` (`mapWith(Number)` en `listAccountsQuery`, `periodSummaryQuery`). Los presupuestos reciben las sumas como texto y convierten con `BigInt`. Es exacto hasta 2^53−1 unidades menores (≈ 9×10^15: 90 billones de USD con centavos), suficiente para uso personal; los totales por moneda en JS usan `BigInt`. Por encima, `formatMoney` lanzaría «Monto fuera de rango».
- Saldo de cuenta = inicial + ingresos − gastos − transferencias `out` + transferencias `in`, en una sola consulta SQL (`listAccountsQuery` en `src/server/accounts.ts`).

## Movimientos

- **Listado**: paginación por cursor `(occurred_at, id)` de 50 filas (se piden 51 para saber si hay más), orden `occurred_at desc, id desc`, sin `COUNT`. El cursor viaja en la URL como `cursor=YYYY-MM-DD_<uuid>` y se valida con zod al leer (inválido ⇒ primera página). Filtros por search params (`account`, `category`, `from`, `to`, inclusivos). Usa el índice `(user_id, occurred_at)` más un `Incremental Sort` para el desempate por `id`; no hace falta migración.
- **Escrituras de una sola sentencia** (el driver neon-http no tiene transacciones interactivas): crear es `INSERT ... SELECT ... FOR SHARE OF accounts, categories` y editar es `WITH refs AS (... FOR SHARE) UPDATE ... FROM refs`. Las validaciones (cuenta y categoría del usuario, moneda de la cuenta, `kind` de la categoría igual al tipo, no archivadas) van en el `WHERE`; si devuelve 0 filas se hace una lectura de diagnóstico solo para dar un mensaje específico. En edición se permite mantener la cuenta/categoría archivada actual, pero no cambiar a una archivada.
- **Carreras con cuentas y categorías** (READ COMMITTED): borrar en paralelo es seguro (`FOR SHARE` choca con el `DELETE`); un cambio de `kind`, archivado o moneda que llega primero también (el `FOR SHARE` espera y re-evalúa el `WHERE` ⇒ 0 filas). Queda una ventana residual aceptada: si el `INSERT` toma el lock primero y el `UPDATE` de la categoría/cuenta arranca durante esa sentencia, su `NOT EXISTS` no ve el movimiento sin confirmar y puede cambiar `kind` o moneda igual. Cerrarla requiere `SERIALIZABLE` o una transacción interactiva.
- **Transferencias**: escrituras de una sola sentencia (`WITH refs AS (… accounts src, accounts dst … FOR SHARE OF src, dst) INSERT … SELECT … CROSS JOIN (VALUES ('out'), ('in'))`; `UPDATE … FROM refs` sobre ambas patas; `DELETE … WHERE transfer_group_id AND user_id`). No se usa `db.batch`: un segundo `INSERT … SELECT` sin filas no falla y dejaría una pata huérfana, mientras que con una sentencia las validaciones condicionan ambas patas y cualquier fallo revierte todo. El par se localiza por `transfer_group_id` + `user_id`; el `transfer_group_id` lo genera el servidor. Listado: una fila por transferencia (la pata `out` sin filtro de cuenta; con filtro de cuenta, la pata de esa cuenta), con el cursor sin cambios.
- Ingresos/gastos se editan con el form de movimiento; transferencias con su propio form.
- **Sugerencia de categoría al escribir la nota** (#124): el ingreso rápido y «Nuevo movimiento» reciben con la página un historial compacto (≤ 300 comercios, `src/server/category-suggestions.ts`) y sugieren la categoría en el cliente al escribir la nota, sin fetch. Es un valor por defecto editable, solo al crear y mientras el usuario no haya elegido categoría.
- **Convertir en transferencia** (#89): acción sobre un ingreso o gasto suelto (`src/server/transfer-conversions.ts`), en dos modos. (a) **Emparejar** con otro ingreso/gasto suelto de otra cuenta y tipo opuesto (misma moneda: monto exacto; otra moneda: cualquier monto, con la tasa implícita como aviso). (b) **Crear la otra pata** en una cuenta activa elegida (monto y fecha editables; con misma moneda el monto es el del origen). La conversión es **en el lugar**: las filas conservan `id`, cuenta, monto, fecha, nota, `external_id`, `source` e `import_id`; cambian `type`, `transfer_group_id`, `transfer_direction`, `category_id` (queda null y la anterior pasa a `pre_conversion_category_id`) y `app_converted_at`. Cada operación es **una sola sentencia**: `convertPairSql` (`refs` con `FOR UPDATE`/`FOR SHARE` + `UPDATE … FROM refs`), `convertCreateSql` (CTE `upd` + `ins`; el insert depende del update) y `revertConversionSql`. Una fila con `reversal_group_id` no se convierte. Candidatos: al abrir el diálogo una consulta con sugeridos a ±3 días (≤ 30, ordenados en JS: exactos primero, luego tasa en banda y cercanía); la búsqueda es otra consulta paginada de 20 por cursor `(occurred_at, id)`, solo con un clic. **Volver a ingreso/gasto** restaura las patas marcadas (o enlazadas por bank-sync) con su categoría previa si sigue activa y es del mismo `kind`; si no, «Por categorizar» o `null`; la pata creada se borra salvo que bank-sync ya la haya enlazado (queda suelta con su `external_id`).
- **Exportar**: `GET /movimientos/exportar?desde&hasta` (route handler) devuelve CSV UTF-8 con BOM, coma, `\r\n`, encabezados en español; montos con signo y punto decimal en la moneda de la cuenta (sin conversión); las dos patas de cada transferencia como filas separadas sin categoría; orden cronológico; fórmulas neutralizadas en campos de texto. Topes: 366 días y 10.000 filas. Lógica pura en `src/lib/transactions-export.ts`.

## Reversos y devoluciones

- **Modelo (#110)**: un grupo de reverso es 1 gasto + 1..N devoluciones (ingresos) de la **misma cuenta**, con el mismo `transactions.reversal_group_id`. Σ devoluciones ≤ gasto; neto = gasto − Σ devoluciones; neto 0 es un reverso total. Ejemplos inventados: transferencia rechazada ($960.000 − $960.000 = neto 0, se muestra «Reverso»); fianza reintegrada ($300.000 − $250.000 = neto $50.000).
- **Por qué no se borran**: la dedupe de bank-sync por `external_id` los reimportaría. **Por qué no son una transferencia**: es la misma cuenta.
- **Cómputo**: las devoluciones no cuentan como ingreso y el gasto cuenta por su neto, imputado en la **fecha del gasto** (la Σ de devoluciones no se filtra por fecha), en el dashboard (balance, gastos, dona y conversión), los presupuestos (y `/tickets`), los pendientes y `categorize-suggest`. El saldo de la cuenta no cambia. Es una subconsulta correlacionada dentro de un `CASE` (`groupRefundedMinorSql` / `countedMinorSql`, `src/db/reversal-sql.ts`), que solo se evalúa en filas con grupo y usa el índice parcial. Espejo puro y testeado: `src/lib/reversals.ts`.
- **Ventana**: la devolución debe caer entre la fecha del gasto y 60 días después.
- **Escrituras** (`src/server/reversals.ts`): `db.batch` = una transacción con `pg_advisory_xact_lock` por cuenta y luego una sentencia con todas las validaciones en CTE (`FOR UPDATE`). Vincular agrega a un grupo existente o crea uno, con el `group_id` generado en el servidor; quitar suelta el gasto si no quedan devoluciones; deshacer limpia el grupo. Ventana residual aceptada: una edición concurrente de un movimiento no toma el lock.
- **Integridad**: con grupo no se elimina ni se cambia cuenta, tipo, monto ni fecha (`reversal_locked`); nota y categoría sí. D9 de bank-sync nunca convierte una fila con grupo y tampoco «Convertir en transferencia» de la app (#89). Huérfanos tras «Deshacer importación»: la devolución sin gasto no cuenta y se arregla con «Quitar devolución»; el gasto sin devoluciones cuenta completo. No hay limpieza automática.
- **Propuestas**: solo reverso total (montos iguales), devolución entre el gasto y +7 días, 1 a 1 voraz por cercanía (`matchReversalPairs`), en el mismo `db.batch` de la bandeja (tope de 500 aristas; se muestran 10). Los descartes van a `reversal_dismissals`. Nunca se aplican solas; las parciales son solo manuales.

## Duplicados (#118)

Pantalla `/movimientos/duplicados`, con botón y badge «Duplicados» en `/movimientos`.

- **Criterio**: misma cuenta, tipo y monto, fecha a ≤ 1 día y misma glosa normalizada (sin acentos, mayúsculas, espacios colapsados, sin sufijos finales `(n)`; `null` ≡ vacío; «(ADICIONAL)» se conserva), sin transferencias, reversos ni marcadas, en los últimos 13 meses. Igualdad exacta, sin «muy parecida».
- **Detección**: SQL (una sentencia con self-join, tope de 1.000 filas) devuelve los candidatos y la lógica pura de `src/lib/duplicates.ts` agrupa por ancla (el primero del bucket y los siguientes a ≤ 1 día; no hay cadenas). Se omiten los grupos de más de 20 filas. Se muestran como máximo 50 grupos.
- **Fila que se conserva** (calculada en el servidor): la con ticket enlazado, luego la categorizada, luego la creada primero, luego el menor `id`.
- **«Es duplicado»**: las sobrantes sin `external_id` se **borran**; las que tienen `external_id` se **marcan** con `duplicate_of` para que la próxima corrida de bank-sync no las recree. Es una sola sentencia todo-o-nada con guard sobre todas las filas del grupo (`FOR UPDATE`).
- **«No es duplicado»**: se guarda en `duplicate_dismissals` con la clave del grupo.
- **Dónde se excluyen las marcadas**: totales (`countedMinorSql`: dashboard, presupuestos, `/tickets`, pendientes, `categorize-suggest`), saldos y conciliación (`listAccountsQuery`, ajustar saldo, `appBalancesAt`), listado y exportación de `/movimientos`, y candidatos de enlace, conversión, reverso y ticket. No se excluyen de la dedupe por `external_id`.
- **Badge**: la navegación es estática; el contador va en el botón de `/movimientos`, no se calcula con `?cursor` y un error nunca rompe la página.
- **Limitación**: no hay «deshacer» en la app (quitar `duplicate_of` es SQL a mano).

## Importación Excel/CSV

`/movimientos/importar`: subir `.xlsx`/`.csv` → vista previa con estado por fila → confirmar. Plantilla descargable generada en el cliente.

- **Parseo en el navegador** (`read-excel-file/universal` y un parser CSV propio, ambos cargados solo con `import()` dinámico); el servidor recibe JSON con nombres de cuenta/categoría y montos ya normalizados (≤ 1.000 filas, < 900 KB) y **re-valida todo** con las mismas funciones puras (`src/lib/import.ts`). El schema zod es `strictObject`: ids enviados por el cliente hacen fallar el parseo. Los nombres se resuelven solo contra las cuentas/categorías del usuario.
- **Inserción atómica**: una sola sentencia SQL (`src/server/imports.ts`, `importSql`) con el lote como `jsonb`. Las CTE `legs`/`new_cat_input` alimentan a `guard`, que exige que todas las cuentas y categorías referenciadas sean del usuario, activas, de la moneda/tipo esperado (`FOR SHARE`); `imp` (fila de `imports`) solo inserta si el guard pasa y las categorías nuevas y los movimientos (ambas patas de cada transferencia, con el mismo `import_id`) cuelgan de `imp`. Si el guard falla no se escribe nada; cualquier error de constraint aborta toda la sentencia. Mismo motivo que las transferencias para no usar `db.batch`.
- **Duplicados**: clave fecha + cuenta (en transferencias, la de origen) + tipo + monto (en transferencias, el enviado) + nota (`null` ≡ `""`). Una consulta (`jsonb_to_recordset` + `EXISTS`, filtrada por `user_id`) contra la DB y comparación en memoria dentro del archivo (la primera aparición no es duplicada). Con "Omitir posibles duplicados" se excluyen; el servidor los recalcula al confirmar.
- **Categoría sugerida** (#124): las filas de ingreso/gasto sin categoría reciben en la vista previa una sugerencia (historial + reglas por defecto) calculada en el servidor junto con los duplicados; el usuario la ve como aviso y el servidor re-valida el nombre al confirmar; sin sugerencia la fila sigue en error.
- **Categorías**: coincidencia por `(tipo, lower(nombre))`; una archivada o de otro tipo es siempre error; "Crear categorías faltantes" crea las que no existen (color `slate`, icono `tag`).
- **Deshacer**: una sola sentencia (`undoImportSql`, CTE) con ownership que restaura las patas que esa importación convirtió en transferencia (D9 de bank-sync), se bloquea si filas de la importación fueron convertidas por otra posterior y borra la importación (se bloquea también si filas de la importación forman parte de una conversión hecha en la app, `app_converted_at`; hay que usar «Volver a ingreso/gasto» antes); la cascada de `transactions.import_id` borra los movimientos (las patas de una transferencia no se referencian entre sí, pero ambas llevan el `import_id`). Las categorías creadas se mantienen.

### Formatos de banco (BS-12)

Además de la plantilla, `/movimientos/importar` reconoce la exportación «Movimientos» (`.xls`) de Santander España (`src/lib/bank-formats/`, un registro de formatos listo para más bancos).

- **Detección en el navegador**: `detectBankFormat` busca el encabezado y la IBAN sin posiciones fijas. Si el archivo calza, el flujo pasa a una vista previa de banco; si no, sigue el importador de plantilla.
- **Lectura**: SheetJS 0.20.3, solo para `.xls`, instalado desde el tarball del CDN oficial (el `xlsx` de npm está congelado en 0.18.5 con CVE-2023-30533 y CVE-2024-22363) y cargado con `import()` dinámico desde un wrapper (`read` y `utils`); no entra en el bundle inicial. `read-excel-file` se mantiene para `.xlsx`.
- **El servidor vuelve a parsear** la matriz de la hoja (≤ 1.050 filas × 20 columnas) con las mismas funciones puras: nunca confía en montos, fechas ni `externalId` del cliente. La IBAN completa y el titular no se guardan ni se registran (solo los últimos 4).
- **Motor compartido**: `src/lib/sync-engine/` (`planSync`, categorización, fx, texto) es el mismo de la CLI de bank-sync. Las lecturas (`src/server/bank-imports.ts`, todas filtradas por `user_id`, en un solo `Promise.all`) y la escritura son propias de la web (neon-http).
- **Escritura**: una sola sentencia (`bankImportSql`) con `guard` (cuenta destino, categorías, enlaces y conversiones del usuario) y una aserción de integridad (conteos distintos de lo planeado provocan un error 22P02 que revierte todo). Crea la fila de `imports`, el enlace `account_links` (`santander-es:cc:<last4>`, el mismo de la CLI), las categorías «Por categorizar» faltantes, los movimientos nuevos (`source = import:santander-es`) y las conversiones D9.
- **Deshacer**: igual que en bank-sync: `undoImportSql` borra lo creado y restaura las conversiones; los movimientos solo enlazados conservan su enlace.

## Bandeja por categorizar

Pantalla `/movimientos/por-categorizar` (y filtro «Sin categoría» en `/movimientos`, `?category=none`).

- **Pendiente**: `type in ('income','expense') and countedMinorSql > 0 (sin devoluciones ni reversos totales; un gasto con devolución parcial sigue pendiente) and (category_id is null or lower(categories.name) = lower('Por categorizar'))`, con el join a `categories` filtrado por `user_id`. Mismo predicado (`uncategorizedSql`, `src/server/transactions.ts`) en la bandeja, el conteo del dashboard y el filtro.
- **Categorizar**: sentencia única `WITH cat AS (... FOR SHARE) UPDATE transactions t ... FROM cat, transactions prev ... RETURNING t.id, prev.category_id`. La categoría debe ser del usuario, activa, de un kind igual al del movimiento y distinta de «Por categorizar»; las transferencias y los ids ajenos simplemente no se actualizan. `prev` es un self-join que devuelve la categoría anterior (snapshot previo de la sentencia).
- **Deshacer**: otra sentencia única. Restaura solo si la fila sigue en la categoría asignada y el destino es `null` o una «Por categorizar» del usuario del mismo kind; no sirve como vía genérica para escribir categorías.
- **Grupos por comercio**: un `GROUP BY (type, note)` en SQL da el conteo y hasta 200 ids por fila; `buildMerchantGroups` (`src/lib/categorize-inbox.ts`) los fusiona por `type|merchantName(note)` (no se puede en SQL porque `merchantName` quita diacríticos, prefijos, ciudades y tokens con dígitos). Se muestran los 10 mayores con ≥ 2 movimientos.
- **Sugerencia**: solo desde el historial (`buildCategorizer` de `src/lib/sync-engine`, sin reglas), calculada en el servidor; al cliente solo viaja el `suggestionId`.
- **Propuesta IA** (#94): `categorize-suggest` y bank-sync guardan la propuesta de Codex en `transactions`. Al leer se valida en JS contra las categorías ya cargadas (activa, no «Por categorizar», mismo kind); si no pasa, no se muestra. Prioridad: historial > IA. Aceptarla usa el mismo `categorizeTransactionsSql`, que borra la propuesta.
- **Aceptar todas**: `acceptSuggestionsSql`, sentencia única. La categoría sale de la propia fila (nunca del cliente) y se revalida (del usuario, activa, mismo kind, no «Por categorizar», `FOR SHARE`); solo filas pendientes con `suggestion_confidence = 'high'` y sin `suggestion_flag`. Deshacer agrupa por categoría y reutiliza `undoCategorizeAction`.
- **Límite**: 200 ids por acción; un grupo mayor se categoriza en tandas.

## Bandeja por revisar

Pantalla `/movimientos/por-revisar` (#115). Guarda lo que bank-sync deja en `review` para resolverlo en la app.

- **Qué se persiste**: las acciones `review` del motor con código resoluble (`link_*`, `adopt_*`, `transfer_ambiguous`, `counterpart_*`, `provider_flag`), con monto, fecha y `external_id` válidos. Los códigos de validación (`invalid_amount`, `out_of_range`, `missing_id`, `invalid_direction`, `invalid_status`, `duplicate_in_batch`) son errores del proveedor y quedan solo en la CLI.
- **Upsert** (`scripts/bank-sync/core/reviews.ts`, solo con `--commit`, en su propia transacción tras `commitPlan`): idempotente por `(user_id, account_id, external_id)`; refresca datos, motivo y candidatos, y conserva `first_seen_at`. Una revisión descartada sigue descartada; una resuelta con otra resolución que vuelve a `review` se reabre. Si falla, deja un `AVISO:` y no cambia el código de salida.
- **Autoresolución**: las abiertas cuyo movimiento se escribió (`create`, patas de `transfer`, `convert:transfer`) pasan a `created`; las que se enlazaron o ya existen (`link:existing`, `skip:existing`) pasan a `linked`.
- **Acciones** (`src/server/sync-reviews.ts`): cada una es UNA sentencia que escribe y marca la revisión, con un guard que exige la revisión abierta del usuario; monto, fecha, cuenta y glosa salen de la fila, no del cliente. Transferencia con un candidato (`converted`): reutiliza `convertCreateSql` de #89 con el guard `reviewId`. Transferencia hacia otra cuenta, e ingreso o gasto con categoría (`created`). Descartar con motivo (`dismissed`).
- **Pata del banco sin `external_id`, con la fecha y el monto exactos**: la corrida siguiente la enlaza con el paso 4 del motor (misma cuenta, monto exacto, ±3 días, pata compatible).
- **Aviso para `link_*` y `adopt_*`**: crear otro movimiento puede duplicar; si ya está, hay que descartar y borrar el sobrante.
- **Paginación**: 50 por cursor `(occurred_at, id)`. El contador del dashboard sale del `db.batch` existente; la navegación no lleva contador (sin consultas en el shell).

## Presupuestos

- **Periodos**: semana ISO (lunes a domingo) y mes calendario (1 al último día), derivados al leer con `periodFor` (`src/lib/periods.ts`); sin cron.
- **"Hoy"** se decide con `APP_TIME_ZONE = "Europe/Madrid"` (constante en `src/lib/periods.ts`; cambiar ahí).
- **Progreso**: una sola sentencia para todos los presupuestos (`listBudgetsSql` en `src/server/budgets.ts`). Suma solo `type = 'expense'` de la misma categoría, en cuentas del usuario en **cualquier** moneda y dentro del rango del periodo, agregado por moneda y mes. Las transferencias quedan fuera por tipo y porque el check de consistencia les prohíbe tener categoría.
- **Conversión**: el gasto en otra moneda se convierte a la moneda del presupuesto, por par directo (sin tercera moneda con tasas propias).
  - Fuentes de tasas propias: transferencias entre monedas (pata `out` → pata `in`) y tickets con `fx_rate_micro` más el monto del movimiento enlazado; el mes es el `occurred_at` del movimiento. Cada observación cuenta en ambos sentidos y se descarta si cae fuera de `DEFAULT_FX_BANDS` cuando hay banda para el par.
  - Tasa = promedio ponderado `Σ destino / Σ origen` por par y mes. Cada gasto usa la de su mes; si no hay, la del último mes anterior con datos (nunca posterior).
  - Orden de preferencia: tasa del mes → último mes anterior con datos → **respaldo fijo** → sin tasa. La tabla de respaldo vive en `src/lib/fx-fallback.ts`, es **manual y debe actualizarse a mano** (hoy: USD/CLP 992,48 del Banco Central de Chile y EUR/CLP 1.099,25 de Infobae, obtenidas el 2026-11-13). Las inversas se derivan y EUR↔USD se cruza por CLP **solo** en el respaldo.
  - El gasto sin tasa queda fuera del total y se informa como «N gastos sin tasa»; solo aplica a pares fuera de la tabla de respaldo.
  - La conversión es en `BigInt` half-up por grupo (moneda, mes) en `src/lib/fx-rates.ts` (puro; `budget-fx.ts` lo re-exporta) y las CTE de tasas (`fxRateCtes`) en `src/server/fx-rates.ts`, compartidas con el dashboard. La UI muestra «≈» y la tasa o el mes usados.
  - Si la consulta de tasas falla, se reintenta sin tasas y se usa el respaldo, registrando el error sin datos sensibles (solo nombre y SQLSTATE). Es la única ruta con 2 sentencias.
  - Los saldos, los balances por cuenta y el balance del periodo siguen por moneda, sin mezclar.
- Los gastos suman su neto de devoluciones (#110).
- **Umbrales**: aviso desde 80 %, excedido desde 100 % (comparación con `BigInt`, sin float).
- **Otros periodos**: `?fecha=YYYY-MM-DD` muestra, para cada presupuesto, el periodo de su tipo que contiene esa fecha.
- **Escrituras**: crear solo con categorías de gasto activas del usuario, validado en un `INSERT ... SELECT ... FOR SHARE`; editar monto, periodo y moneda (la categoría no se cambia).

## Conciliación de saldos (#116)

- **Snapshot vigente:** el último por cuenta, `as_of desc, created_at desc`, de cualquier fuente. Un upsert por `(cuenta, día, fuente)` deja solo el último de cada día.
- **Quién lo escribe:** `pnpm bank-sync --commit` (`bank-sync:<proveedor>`), el import web `.xls` (`import:santander-es`, dentro de `bankImportSql`) y «Ajustar saldo» en modo manual (`manual`).
- **Signo:** `snapshotBalanceMinor` (`src/lib/balance-reconciliation.ts`): cuentas tal cual; tarjetas `−utilizado`, o `+(disponible − cupo)` si el disponible supera el cupo.
- **Lectura:** `listAccountsQuery` calcula en la misma consulta el saldo de la app a la fecha del snapshot (`initial + Σ movimientos + Σ ajustes (occurred_at <= as_of)`); la diferencia es `app − banco`. `/cuentas` y el dashboard la muestran; el dashboard no suma consultas.
- **«Ajustar saldo»:** modo banco, `initial = banco − Σ(occurred_at <= as_of)` con el snapshot leído en el servidor (el cliente no manda el monto); modo manual, el usuario escribe el saldo real de hoy y `initial = real − Σ(todos los movimientos)`, además de guardar un snapshot `manual` de hoy. Una sola sentencia con verificación de propiedad. Los movimientos no cambian. Caso borde: con movimientos de fecha futura, la línea de conciliación mostrará una diferencia igual a esos movimientos.
- **Antes/después:** la vista previa se calcula en el cliente con los datos ya cargados (`previewAdjustment`); el servidor recalcula siempre.
- **Aviso de la agenda:** `RunSummary.balanceDiffs` (huellas de diferencias ≠ 0) y `seenBalanceDiffs` en `state.json`.

## Inversiones y valorización (#119)

- **Tabla aparte:** el ajuste vive en `account_valuations`, no en `transactions`. Ninguna consulta de ingresos, gastos, presupuestos, dona, bandejas, listados, export ni dedupe la lee, así que queda excluido por construcción.
- **Solo cuentas `other`** (activas): «Actualizar valor» aparece solo ahí y el servidor lo exige (`updateAccountValue`, `src/server/valuations.ts`). La línea de rentabilidad se muestra en cualquier cuenta con ajustes.
- **Diferencia:** `valor informado − saldo_app(fecha)`, con `saldo_app(fecha) = initial + Σ movimientos(occurred_at <= fecha) + Σ ajustes(occurred_at <= fecha)`, en una sola sentencia SQL. Fecha por defecto hoy, nunca futura. Diferencia 0: no se inserta nada. Para corregir un error se repite la acción con el valor correcto.
- **Consultas de saldo que suman los ajustes:** `listAccountsQuery` (saldo y saldo a la fecha del snapshot), `adjustAccountBalance` (ambos modos) y `appBalancesAt` en `scripts/bank-sync/core/balances-repo.ts`.
- **Rentabilidad del mes y del año:** `listAccountsQuery` agrega en SQL (`valuationTotalsSubquery`) la Σ de ajustes del mes y del año de `todayInTimeZone()`; sigue siendo una consulta.
- **Diferencia con «Ajustar saldo»:** este cambia el saldo inicial sin fecha; «Actualizar valor» deja un registro con fecha que suma al saldo desde ese día y se puede agregar por periodo.
- **Migración manual del caso Fintual** (la hace el usuario):
  - Opción A: no migrar; desde hoy usar «Actualizar valor» con el valor que muestra Fintual. La rentabilidad anterior queda dentro del saldo inicial.
  - Opción B: anotar el valor total `V0` y la ganancia acumulada `R` al 2026-11-16; aplicar la migración (`pnpm db:migrate`); bajar el saldo inicial en `R` desde editar la cuenta; «Actualizar valor» con fecha 2026-11-16 y valor `V0` (registra +`R`); luego «Actualizar valor» con la fecha de hoy y el valor actual. Verificar que el saldo coincide con Fintual y que ingresos y gastos no cambiaron.

## Dashboard

- Ingresos, gastos y dona suman el neto de devoluciones (#110).

- **Estado en la URL** (parseado y validado en el servidor, `parseDashboardSearchParams` en `src/lib/dashboard-period.ts`): `?periodo=dia|semana|mes|anio|rango&fecha=YYYY-MM-DD` (`&desde=&hasta=` en rango, máx. 366 días) y `&moneda=CLP`. Por defecto: mes de hoy en `APP_TIME_ZONE`; los valores inválidos caen al defecto (un rango inválido cae al mes actual con un aviso). `?fecha=` solo (URL antigua) = mes de esa fecha. La moneda es la de visualización del gasto por categoría: la dona y la lista convierten todo el gasto del periodo con las reglas de Presupuestos («≈» y nota de tasas); el balance del periodo (ingresos, gastos y neto) también se convierte con las mismas reglas («≈» y nota de tasas; los movimientos sin tasa quedan fuera y se avisan); los saldos siguen sin convertir; la moneda nunca entra a una consulta. Precedencia: `?moneda=` > cookie `moneytor_dashboard_currency` (solo el código, escrita en el cliente al tocar un chip; se ignora si no es de una cuenta activa) > moneda con más gasto > primera cuenta activa. Los presupuestos muestran el periodo de su tipo que contiene la fecha de referencia (`fecha`, o `hasta` en rango). Los últimos movimientos no dependen del periodo.
- **4 peticiones por carga, en paralelo** (`getDashboardData` en `src/server/dashboard.ts`): saldos (`listAccountsQuery`), `db.batch` con 5 sentencias: el resumen del periodo (`periodSummaryQuery` sin cambios: un agregado por moneda/tipo/categoría + `sum() over` para los totales), las categorías activas (`activeCategoriesQuery`, para el teclado y los íconos), el conteo de pendientes, `categorySpendFxSql` (ingresos y gastos por tipo/categoría/moneda/mes y `fx_month` en una fila JSON; si falla, se reintenta el batch sin tasas con el respaldo y se registra nombre + SQLSTATE) y el conteo de revisiones abiertas (#115, banner «Por revisar (N)»), presupuestos (`listBudgetsSql`) y últimos 5 movimientos (`listTransactionsQuery` con `limit 5`). Si el usuario no tiene categorías activas, una vez se llama `listCategories` (siembra las por defecto). Sin migración: usan los índices `(user_id, occurred_at)` y `(user_id, account_id)`.
- Ingresos/gastos filtran `type in ('income','expense')`; los movimientos en cuentas archivadas cuentan en el resumen; los saldos y su total por moneda solo incluyen cuentas activas (total sumado en JS con BigInt sobre filas ya agregadas en SQL).
- Dona en SVG propio, sin librería de gráficos. Son Server Components salvo el sheet de ingreso rápido (`src/components/quick-entry/*`, teclado calculadora que llama a `saveTransactionAction`), el swipe de periodo y el selector de tema. Las acciones de movimientos y transferencias revalidan también `/dashboard`. La dona y la lista comparten el estado de resaltado (`CategoryHighlightProvider`, cliente): hover o foco en un segmento resalta su fila y viceversa; «Otras» resalta las filas fuera del top.

## Bank-sync (scripts locales)

- Scripts que corren **en la máquina del usuario** (`pnpm bank-sync <proveedor> --email <email>`, `scripts/bank-sync/`); nada de esto se despliega ni pasa por Vercel. Bajan movimientos de un banco, deciden una acción por cada uno (`skip:existing`, `link:existing`, `transfer`, `convert:transfer`, `skip:pending`, `skip:installment`, `create`, `review`) y, solo con `--commit`, los escriben.
- **Driver distinto al de la app:** usan `postgres` (postgres.js, TCP) con `drizzle-orm/postgres-js` para tener una **transacción interactiva real** (la app usa neon-http, que no las tiene). Una corrida es todo o nada. No importan `src/server/*` ni `getDb()` (una regla de ESLint lo impide).
- **Aislamiento:** los scripts corren como administrador local y no usan `requireUser()`. El `userId` sale únicamente de `--email` (consulta a `neon_auth.user`) y se pasa explícitamente a cada consulta de `scripts/bank-sync/core/repo.ts`, que filtra siempre por `user_id`; las escrituras validan que cuentas y categorías sean del mismo usuario dentro de la transacción.
- **Deshacer:** los movimientos nuevos cuelgan de una fila de `imports` (`bank-sync:<proveedor> <desde>..<hasta>`), así que "Deshacer importación" los revierte; las conversiones `convert:transfer` se restauran a su estado previo y deshacer una corrida ya convertida por otra posterior se bloquea (orden inverso). Los movimientos existentes que solo se enlazan conservan su `external_id`.
- **Revisiones:** con `--commit`, los `review` se guardan en `sync_reviews` (una transacción aparte de la de escritura) y se resuelven en la app; ver [Bandeja por revisar](#bandeja-por-revisar).
- Guía de uso y de cómo agregar proveedores: [`docs/bank-sync.md`](bank-sync.md).

## Tickets de compra (diseño)

Importación del detalle de los tickets digitales de Mercadona desde Gmail con una CLI local
(`receipts-sync`), tablas `receipts` y `receipt_items` y pantallas de análisis en `/tickets`.
**Implementado solo el schema** (`receipts`, `receipt_items`, migración `0007`); la CLI y las pantallas están pendientes. Diseño, decisiones y plan de PRs en [`docs/receipts.md`](receipts.md).
