# Arquitectura de moneytor

## Stack

- **Base:** Next.js 16 (App Router, `src/`, TypeScript, Turbopack), React 19, Node 24.x, pnpm 10.
- **UI:** Tailwind CSS 4 y shadcn/ui (`button`, `card`, `input`, `label`, `sonner`).
- **Base de datos:** Neon Postgres (Marketplace de Vercel), Drizzle ORM, drizzle-kit y `@neondatabase/serverless` con el driver HTTP. Validaciones con `zod`.
- **Auth (unidad 2):** Neon Auth (Better Auth gestionado) con Google. Los usuarios quedan en el schema `neon_auth` de la misma base.
- **Deploy:** Vercel Hobby (el repo personal se puede conectar; Hobby no permite repos de organizaciones).

El cliente Drizzle (`src/db/index.ts`) es perezoso: `getDb()` falla con un mensaje claro solo si se usa sin `DATABASE_URL`, así `next build` pasa sin la base provisionada.

## Región de Vercel y Neon

`vercel.json` fija `regions` para las funciones. **Debe coincidir con la región de Neon**:

| Neon | Vercel (`regions`) |
|---|---|
| `aws-sa-east-1` | `gru1` (valor actual) |
| `aws-us-east-1` | `iad1` |

Neon Auth solo funciona en regiones AWS y con front y back en el mismo dominio (sin dominios cruzados).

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
- Enums Postgres: `account_type`, `category_kind`, `transaction_type`, `budget_period`.

### `accounts`
`id`, `user_id`, `name`, `type` (`bank` | `credit_card` | `cash` | `wallet` | `other`), `currency` (ISO-4217, check `^[A-Z]{3}$`), `initial_balance_minor` (bigint, default 0, puede ser negativo), `archived_at`, `created_at`, `updated_at`.

### `categories`
`id`, `user_id`, `name`, `kind` (`income` | `expense`), `color`, `icon`, `archived_at`, `created_at`, `updated_at`.

### `transactions`
`id`, `user_id`, `account_id` (`on delete no action`), `category_id` (nullable, `on delete no action`), `type` (`income` | `expense` | `transfer`), `amount_minor` (bigint, check > 0), `occurred_at` (date), `note`, `transfer_group_id` (nullable), `created_at`, `updated_at`.

Check `transactions_transfer_consistency`: una `transfer` debe tener `transfer_group_id` y no tener `category_id`; un `income`/`expense` no puede tener `transfer_group_id`.

Una transferencia son dos filas enlazadas por `transfer_group_id`, cada una con el monto en la moneda de su cuenta, lo que permite transferencias entre monedas.

### `budgets`
`id`, `user_id`, `category_id` (`on delete no action`), `period` (`weekly` | `monthly`), `amount_minor` (bigint, check > 0), `currency` (check `^[A-Z]{3}$`), `starts_on`, `created_at`, `updated_at`. El progreso se calcula al leer.

### Reglas
- El saldo se calcula, no se guarda: `initial_balance_minor + Σ movimientos`.
- Toda tabla lleva `user_id` y toda consulta filtra por el `userId` de la sesión.
- Cuentas y categorías se archivan con `archived_at`, no se borran.
- Índices (todos en `transactions`): `(user_id, occurred_at)`, `(user_id, account_id)` y `(transfer_group_id)`.
- La tabla `neon_auth.user` se declara en `src/db/neon-auth.ts`, fuera del schema que lee drizzle-kit, para que las migraciones no la creen. `db:migrate` requiere Neon Auth habilitado en la rama.
