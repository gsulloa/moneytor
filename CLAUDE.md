# moneytor

## Proyecto

Aplicación web personal para controlar gastos. Funcionalidades:

- Ingresos y gastos.
- Cuentas múltiples (banco, tarjeta de crédito, efectivo, billetera, otras).
- Transferencias entre cuentas.
- Categorías de ingreso y de gasto.
- Presupuestos semanales o mensuales por categoría, con progreso calculado al leer.
- Multimoneda por cuenta, **sin conversión automática**: los totales se agrupan por moneda.
- Login con Google (Neon Auth).
- Datos aislados por usuario: cada usuario ve solo lo suyo.

Uso personal y no comercial (Vercel Hobby). Modelo de datos y decisiones de
arquitectura en `docs/architecture.md`.

## Stack

Next.js 16 (App Router, `src/`, Turbopack), React 19, TypeScript, Node 24, pnpm 10,
Tailwind CSS 4, shadcn/ui, Neon Postgres (driver HTTP `@neondatabase/serverless`),
Drizzle ORM + drizzle-kit, zod, Neon Auth (Google). Deploy en Vercel Hobby.

## Comandos

| Comando | Qué hace |
|---|---|
| `pnpm dev` | Servidor de desarrollo (localhost:3000) |
| `pnpm build` | Build de producción |
| `pnpm lint` | ESLint |
| `pnpm typecheck` | `next typegen` + `tsc --noEmit` (funciona sin `.next`) |
| `pnpm test` | Tests unitarios de lógica pura (`node --test`, `src/lib/*.test.ts` y `scripts/**/*.test.ts`) |
| `pnpm check` | lint + typecheck + test + build (debe estar verde antes de cada PR) |
| `pnpm db:generate` | Genera migraciones SQL desde el schema |
| `pnpm db:migrate` | Aplica migraciones |
| `pnpm db:studio` | Drizzle Studio |
| `pnpm bank-sync` | Sincronización local de bancos (dry-run por defecto; `--commit` escribe). Ver `docs/bank-sync.md` |

## Pipeline de agentes

Antes de **cualquier tarea de desarrollo** (feature, fix, chore sobre una issue),
lee `.claude/pipeline/PIPELINE.md` completo y síguelo. El hilo principal orquesta;
no implementa.

| Etapa | Agente | Modelo |
|---|---|---|
| 1. Plan | `planner` | opus |
| 2. Implementación | `coder` | sonnet |
| 3. PR draft | orquestador (push + `gh pr create --draft`) | — |
| 4. Verificación y review | `reviewer` | sonnet |
| 5. Fix (máx. 1 ronda) | `coder` en modo fix, luego `reviewer` re-verifica una vez | sonnet |

Los gates (plan, PR, hallazgos, cierre) son **automáticos**: solo hay pausa si el
planner devuelve `BLOCKED — QUESTIONS:`. Con `VERDICT: WORKS` la PR pasa a ready.
**Nunca se mergea**: el merge lo hace el humano. Una rama por issue
(`feat/<issue>-<slug>`) desde `main`; nunca commitear en `main`.

## Convenciones de código

- **Server Components por defecto.** `"use client"` solo para interactividad real.
- **Server Actions** para mutaciones, con la entrada validada con **zod**.
- **Montos** como `bigint` en unidades menores (centavos/pesos según la moneda) más
  `currency` ISO-4217 **por cuenta**. Nunca `float` para dinero.
- **El saldo se calcula, no se almacena**: `initial_balance_minor + Σ movimientos`.
- **Fechas** de movimientos como `date` (sin hora). Los periodos de presupuesto se
  derivan de la fecha al leer.
- **Formato** es-CL con `Intl.NumberFormat` / `Intl.DateTimeFormat`.
- Componentes de **shadcn/ui** en `src/components/ui`; no reinventar los base.
- **Acceso a datos** solo en `src/server/*`; la UI y las actions no importan `db`
  directamente.
- **Sesión y datos por usuario dentro de `<Suspense>`** (`cacheComponents` activo): nunca
  leer `requireUser()` en el nivel superior de un layout ni fuera de `<Suspense>`. Sin
  `export const dynamic`/`revalidate`/`runtime`.
- **Nunca `"use cache"`** en funciones que lean la sesión o devuelvan datos de usuario.
- Tests unitarios opcionales: solo para lógica pura de dinero o periodos.

## Seguridad

- Todo acceso a datos pasa por funciones en `src/server/*` que **reciben el `userId`
  obtenido de `requireUser()`**, nunca del cliente (params, body, formData, cookies
  propias).
- **Toda query filtra por `user_id`.** Las referencias (cuenta, categoría) se validan
  como pertenecientes al mismo usuario.
- **Ownership check** en updates y deletes (`where id = ? and user_id = ?`).
- **Sin SQL crudo con interpolación**: Drizzle o `sql` con parámetros.
- Secretos solo en variables de entorno; nada sensible en código ni en el cliente.

## Límites de capa gratuita

| Límite | Regla de diseño |
|---|---|
| Neon: 100 CU-h/mes, scale-to-zero a los 5 min | Nada de polling, keep-alive ni crons que despierten la DB. Datos con Server Components y Server Actions, una sola consulta agregada por pantalla. |
| Neon: 1 GB de almacenamiento | Montos `bigint` en unidades menores, sin adjuntos ni blobs en la DB, solo índices necesarios (`(user_id, occurred_at)`). |
| Neon Auth: solo regiones AWS, front y back en el mismo dominio | Funciones de Vercel en la región más cercana a Neon (`vercel.json` → `regions`). Sin dominios cruzados. |
| Vercel: 4 h de CPU activa y 1M invocaciones al mes | Sin fetch del cliente en bucle. Agregaciones en SQL, no en JS. Listados paginados (limit/cursor). |
| Vercel: cron como máximo 1 vez al día | Los periodos de presupuesto se calculan al leer, sin cron de "cierre". |
| Vercel: 5K optimizaciones de imagen al mes | No usar `next/image` con imágenes remotas. Iconos SVG (lucide). |
| Vercel: logs de runtime de 1 h, 100 deploys al día | Errores con mensajes claros en la UI. No empujar commits en bucle. |
| Hobby: uso no comercial | App personal, sin pagos ni anuncios. |

## Idioma

- Commits y títulos de PR: **inglés** (Conventional Commits).
- Descripciones de PR, issues y comentarios: **español**.
- UI de la app: **español** (es-CL).
