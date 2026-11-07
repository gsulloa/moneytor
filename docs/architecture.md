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

## Modelo de datos

El schema real está en `src/db/schema.ts` (migraciones en `drizzle/`). Cada cuenta tiene su propia moneda; no hay conversión automática y los totales se agrupan por moneda.

### Convenciones comunes
- `id uuid` (`gen_random_uuid()`).
- `user_id uuid not null` → `neon_auth.user(id)` `on delete cascade`.
- `created_at` / `updated_at` `timestamptz`.
- Montos `bigint` en unidades menores (`number` en TS, por lo tanto `sum()` debe castearse).
- Fechas `date` como `"YYYY-MM-DD"`.
- `currency char(3)` con check `^[A-Z]{3}$`.
- Enums Postgres: `account_type`, `category_kind`, `transaction_type`, `transfer_direction`, `budget_period`.

### `accounts`
`id`, `user_id`, `name`, `type` (`bank` | `credit_card` | `cash` | `wallet` | `other`), `currency` (ISO-4217, check `^[A-Z]{3}$`), `initial_balance_minor` (bigint, default 0, puede ser negativo), `archived_at`, `created_at`, `updated_at`.

### `categories`
`id`, `user_id`, `name`, `kind` (`income` | `expense`), `color`, `icon`, `archived_at`, `created_at`, `updated_at`.

Índice único `categories_user_kind_name_uq` sobre `(user_id, kind, lower(name))`: sin distinguir mayúsculas e incluyendo archivadas (desarchivar nunca choca). `color` es una clave de la paleta fija e `icon` un nombre lucide de la allowlist (`src/lib/categories.ts`).

Set por defecto: `listCategories(userId)` (`src/server/categories.ts`) lo siembra con `insert ... on conflict do nothing` solo cuando el usuario no tiene ninguna categoría (contando archivadas). Coste: 1 consulta por visita, 3 la primera vez; sin hook por request ni cron. Si el usuario elimina todas sus categorías, el set vuelve a aparecer.

Eliminar solo borra categorías sin movimientos ni presupuestos; si tienen uso se archivan. El `kind` no se puede cambiar si la categoría tiene uso.

### `transactions`
`id`, `user_id`, `account_id` (`on delete no action`), `category_id` (nullable, `on delete no action`), `type` (`income` | `expense` | `transfer`), `amount_minor` (bigint, check > 0), `occurred_at` (date), `note`, `transfer_group_id` (nullable), `transfer_direction` (nullable, enum `transfer_direction`: `out` | `in`), `created_at`, `updated_at`.

Check `transactions_transfer_consistency`: una `transfer` debe tener `transfer_group_id` y `transfer_direction` y no tener `category_id`; un `income`/`expense` no puede tener `transfer_group_id` ni `transfer_direction`.

Una transferencia son dos filas `transfer` con el mismo `transfer_group_id`: la de la cuenta origen con `transfer_direction = 'out'` y la de destino con `'in'`, cada una con `amount_minor > 0` en la moneda de su cuenta (misma moneda ⇒ montos iguales, exigido al escribir; monedas distintas ⇒ pueden diferir). Se eligió una columna explícita en vez de montos con signo (el check `> 0` y MT-6/MT-8 asumen montos positivos) o de una convención implícita (no validable por la DB).

### `budgets`
`id`, `user_id`, `category_id` (`on delete no action`), `period` (`weekly` | `monthly`), `amount_minor` (bigint, check > 0), `currency` (check `^[A-Z]{3}$`), `starts_on`, `created_at`, `updated_at`. El progreso se calcula al leer. Índice único `budgets_user_category_period_currency_uq` sobre `(user_id, category_id, period, currency)` (migración `0002`): se permite semanal y mensual para la misma categoría, o la misma categoría en dos monedas. Los presupuestos se **borran** (sin archivado; nada los referencia). `starts_on` es el día de creación en `APP_TIME_ZONE`: el presupuesto aparece en todo periodo cuyo fin sea `>= starts_on` y el primer periodo cuenta completo.

### Reglas
- El saldo se calcula, no se guarda: `initial_balance_minor + Σ movimientos`.
- Los totales de ingresos/gastos (resúmenes, presupuestos, dashboard) filtran `type in ('income','expense')`; las transferencias solo afectan saldos.
- Toda tabla lleva `user_id` y toda consulta filtra por el `userId` de la sesión.
- Cuentas y categorías se archivan con `archived_at`; una categoría sin uso se puede eliminar.
- Índices: en `transactions` `(user_id, occurred_at)`, `(user_id, account_id)` y el único `(transfer_group_id, transfer_direction)` (a lo sumo una salida y una entrada por grupo; la columna líder sirve para buscar el par); en `categories` el único `(user_id, kind, lower(name))`; en `budgets` el único `(user_id, category_id, period, currency)`.
- La tabla `neon_auth.user` se declara en `src/db/neon-auth.ts`, fuera del schema que lee drizzle-kit, para que las migraciones no la creen. `db:migrate` requiere Neon Auth habilitado en la rama.

## Montos y monedas

- `src/lib/money.ts` es la única vía para parsear y formatear montos (unidades menores, enteros).
- El exponente sale de una tabla fija ISO-4217, no de `Intl`: define lo almacenado, y ICU del runtime puede discrepar (COP=0 en ICU, 2 en ISO).
- Entrada es-CL: coma decimal, puntos de miles bien agrupados, punto decimal solo con 1-2 dígitos; `-` solo donde se permita (p. ej. saldo inicial).
- `formatMoney` formatea con `es-CL`; sin aritmética float (strings + `BigInt`).
- Saldo de cuenta = inicial + ingresos − gastos − transferencias `out` + transferencias `in`, en una sola consulta SQL (`listAccountsQuery` en `src/server/accounts.ts`).

## Movimientos

- **Listado**: paginación por cursor `(occurred_at, id)` de 50 filas (se piden 51 para saber si hay más), orden `occurred_at desc, id desc`, sin `COUNT`. El cursor viaja en la URL como `cursor=YYYY-MM-DD_<uuid>` y se valida con zod al leer (inválido ⇒ primera página). Filtros por search params (`account`, `category`, `from`, `to`, inclusivos). Usa el índice `(user_id, occurred_at)` más un `Incremental Sort` para el desempate por `id`; no hace falta migración.
- **Escrituras de una sola sentencia** (el driver neon-http no tiene transacciones interactivas): crear es `INSERT ... SELECT ... FOR SHARE OF accounts, categories` y editar es `WITH refs AS (... FOR SHARE) UPDATE ... FROM refs`. Las validaciones (cuenta y categoría del usuario, moneda de la cuenta, `kind` de la categoría igual al tipo, no archivadas) van en el `WHERE`; si devuelve 0 filas se hace una lectura de diagnóstico solo para dar un mensaje específico. En edición se permite mantener la cuenta/categoría archivada actual, pero no cambiar a una archivada.
- **Carreras con cuentas y categorías** (READ COMMITTED): borrar en paralelo es seguro (`FOR SHARE` choca con el `DELETE`); un cambio de `kind`, archivado o moneda que llega primero también (el `FOR SHARE` espera y re-evalúa el `WHERE` ⇒ 0 filas). Queda una ventana residual aceptada: si el `INSERT` toma el lock primero y el `UPDATE` de la categoría/cuenta arranca durante esa sentencia, su `NOT EXISTS` no ve el movimiento sin confirmar y puede cambiar `kind` o moneda igual. Cerrarla requiere `SERIALIZABLE` o una transacción interactiva.
- **Transferencias**: escrituras de una sola sentencia (`WITH refs AS (… accounts src, accounts dst … FOR SHARE OF src, dst) INSERT … SELECT … CROSS JOIN (VALUES ('out'), ('in'))`; `UPDATE … FROM refs` sobre ambas patas; `DELETE … WHERE transfer_group_id AND user_id`). No se usa `db.batch`: un segundo `INSERT … SELECT` sin filas no falla y dejaría una pata huérfana, mientras que con una sentencia las validaciones condicionan ambas patas y cualquier fallo revierte todo. El par se localiza por `transfer_group_id` + `user_id`; el `transfer_group_id` lo genera el servidor. Listado: una fila por transferencia (la pata `out` sin filtro de cuenta; con filtro de cuenta, la pata de esa cuenta), con el cursor sin cambios.
- Ingresos/gastos se editan con el form de movimiento; transferencias con su propio form.

## Presupuestos

- **Periodos**: semana ISO (lunes a domingo) y mes calendario (1 al último día), derivados al leer con `periodFor` (`src/lib/periods.ts`); sin cron.
- **"Hoy"** se decide con `APP_TIME_ZONE = "Europe/Madrid"` (constante en `src/lib/periods.ts`; cambiar ahí).
- **Progreso**: una sola consulta agregada para todos los presupuestos (`listBudgetsQuery` en `src/server/budgets.ts`). Suma solo `type = 'expense'` de la misma categoría, en cuentas del usuario con la moneda del presupuesto y dentro del rango del periodo. Las transferencias quedan fuera por tipo y porque el check de consistencia les prohíbe tener categoría.
- **Umbrales**: aviso desde 80 %, excedido desde 100 % (comparación con `BigInt`, sin float).
- **Otros periodos**: `?fecha=YYYY-MM-DD` muestra, para cada presupuesto, el periodo de su tipo que contiene esa fecha.
- **Escrituras**: crear solo con categorías de gasto activas del usuario, validado en un `INSERT ... SELECT ... FOR SHARE`; editar monto, periodo y moneda (la categoría no se cambia).

## Dashboard

- **Periodo**: mes calendario de `?fecha=YYYY-MM-DD` (mismo parser y semántica que `/presupuestos`; inválida ⇒ hoy en `APP_TIME_ZONE`). Los presupuestos muestran el periodo de su tipo que contiene esa fecha. Los últimos movimientos no dependen de la fecha.
- **4 consultas por carga, en paralelo** (`getDashboardData` en `src/server/dashboard.ts`): saldos (`listAccountsQuery`), resumen del mes (`periodSummaryQuery`: un agregado por moneda/tipo/categoría + `sum() over` para los totales), presupuestos (`listBudgetsQuery`) y últimos 5 movimientos (`listTransactionsQuery` con `limit 5`). Sin migración: usan los índices `(user_id, occurred_at)` y `(user_id, account_id)`.
- Ingresos/gastos filtran `type in ('income','expense')`; los movimientos en cuentas archivadas cuentan en el resumen; los saldos y su total por moneda solo incluyen cuentas activas (total sumado en JS con BigInt sobre filas ya agregadas en SQL).
- Barras CSS, sin librería de gráficos; todos los componentes son Server Components.
