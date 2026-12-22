# moneytor

## Proyecto

Aplicación web personal para controlar gastos. Funcionalidades:

- Ingresos y gastos.
- Cuentas múltiples (banco, tarjeta de crédito, efectivo, billetera, otras).
- Transferencias entre cuentas.
- Categorías de ingreso y de gasto.
- Presupuestos semanales o mensuales por categoría, con progreso calculado al leer.
- Multimoneda por cuenta, **sin conversión automática** en saldos y balances: los totales se
  agrupan por moneda. Excepción: los presupuestos y los gastos por categoría del dashboard
  convierten a la moneda elegida con el promedio mensual de tasas propias y, si no hay, una
  tabla de respaldo fija (ver `docs/architecture.md`).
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
| `pnpm categorize-suggest` | Propuestas de categoría con Codex local (`--email …`; dry-run por defecto, `--commit` escribe). Ver `docs/bank-sync.md` |
| `pnpm receipts-sync` | Tickets de compra desde Gmail (`auth` una vez; `mercadona --email …` en dry-run). Ver `docs/receipts.md` |

## Pipeline de agentes

Este archivo es la fuente única de reglas del proyecto para cualquier agente
(Codex lo lee directamente; Claude Code lo importa desde `CLAUDE.md`). Antes de
**cualquier tarea de desarrollo** (feature, fix, chore sobre una issue), lee
`.claude/pipeline/PIPELINE.md` completo y síguelo. El hilo principal orquesta;
no implementa.

| Etapa | Rol | Definición |
|---|---|---|
| 1. Plan | `planner` | `.claude/agents/planner.md` |
| 2. Implementación | `coder` | `.claude/agents/coder.md` |
| 3. PR draft | orquestador (push + `gh pr create --draft`) | `PIPELINE.md` |
| 4. Verificación y review | `reviewer` | `.claude/agents/reviewer.md` |
| 5. Fix (máx. 1 ronda) | `coder` en modo fix, luego `reviewer` re-verifica una vez | — |

Los gates (plan, PR, hallazgos, cierre) son **automáticos**: solo hay pausa si el
planner devuelve `BLOCKED — QUESTIONS:`. Con `VERDICT: WORKS` la PR pasa a ready;
el merge sigue la regla de abajo.
Una rama por issue (`<feat|fix|chore>/<issue>-<slug>`) desde `main`; nunca commitear en `main`.

### Regla de merge

- El orquestador (hilo principal) **puede mergear** una PR
  (`gh pr merge --squash --delete-branch`) solo si se cumplen **todas**:
  - el reviewer devolvió `VERDICT: WORKS`;
  - CI / `pnpm check` en verde;
  - la PR no es draft.
- Tras mergear: actualiza `main` en local y verifica que `pnpm check` siga verde. Si
  se rompe, abre una PR de fix de inmediato.
- Los subagentes (planner, coder, reviewer) **nunca** mergean.
- Nunca force-push a `main` ni merge con checks en rojo.

### Repositorio público

- `gsulloa/moneytor` es público: issues, PRs, comentarios, commits y archivos
  versionados no llevan datos personales, secretos ni rutas locales (lista en
  «Bancos → Datos personales»).
- `.claude/plans/` y `.claude/settings.local.json` son locales (gitignored) y nunca
  se commitean.

### Con Codex

- Codex carga este `AGENTS.md` automáticamente. Los roles del pipeline están en
  `.codex/agents/{planner,coder,reviewer}.toml`, que remiten a las mismas
  definiciones de `.claude/agents/`; no hay copia de las reglas.
- Codex solo carga `.codex/` si el proyecto está marcado como confiable.
- Cómo lanzar las etapas y el modo secuencial sin subagentes: `PIPELINE.md`,
  secciones «Invocación en Codex» y «Modo secuencial (sin subagentes)».
- Modelo, sandbox y aprobaciones son configuración personal de Codex (no hay
  `.codex/config.toml` de proyecto).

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

## Bancos (bank-sync e inspección)

Reglas para scrapers e inspección de bancos. Detalle en `docs/bank-sync.md`.

- **Inspección** de un banco nuevo o un sitio que cambió: usa el navegador real del
  usuario (Chrome de bank-sync con `--connect`, perfil `~/.bank-sync/chrome-profile`,
  puerto 9222), no iteración de prueba y error con scripts. Pide al usuario que inicie
  sesión él mismo ("avísame cuando inicies sesión"). Nunca tipees sus credenciales.
- **Sin** stealth, spoofing de fingerprint ni evasión de antibot o captcha. Si un
  sitio bloquea (antibot, Turnstile, 403, páginas degradadas): detente, documéntalo y
  busca una alternativa como exportar archivo o importar por web. Ej.: Santander España
  usa el import de `.xls`.
- **Nunca** leas, extraigas ni loguees tokens, cookies, localStorage/sessionStorage ni
  headers `Authorization`. Para obtener JSON, deja que la página haga la llamada y
  captura la respuesta con `page.on("response")`.
- Máximo **1 intento de login por ejecución**, sin reintentos automáticos del login
  (puede bloquear la clave). No relances ejecuciones contra un banco que bloquea;
  espera la siguiente programada.
- Nunca uses la DB de producción para pruebas. Las ejecuciones reales contra la DB del
  usuario las hace él (o con su pedido explícito) con `--email <email de moneytor del
  usuario>`, primero dry-run y luego `--commit`.
- Datos personales:
  - Los logs, tablas, avisos, errores, capturas y diagnósticos **locales** (consola y `.bank-sync/`)
    **no se enmascaran**: es una herramienta personal y muestran glosas, nombres, RUT y números
    completos.
  - Los secretos sí se ocultan siempre: nunca loguees ni escribas a disco credenciales, contraseñas,
    tokens, cookies, contenido de storage ni headers `Authorization`. Registra cada secreto nuevo en
    el scrubber (`ctx.secret(...)` o `addSecret`; los `params` con `secret: true` se registran solos).
  - Nunca commitees muestras reales (PDFs, xls, capturas, logs, diagnósticos). Los fixtures usan
    valores inventados.
  - Nunca pongas datos personales (credenciales, RUT, IBAN, números de cuenta/tarjeta, nombres,
    glosas reales) en issues ni PRs: los hallazgos van con valores enmascarados.
  - Capturas y diagnósticos van en `.bank-sync/` (gitignored).
- Las credenciales nunca van por argv: usa variables de entorno, prompt oculto o el
  Keychain de macOS (ejecuciones programadas).
- Programación (`pnpm bank-sync:schedule`, launchd 09:30 y 21:00): Banco de Chile y
  Falabella corren headful (Banco de Chile puede pedir captcha, que resuelve el usuario en la
  ventana). Santander España y Wise corren con `--launch-chrome` (Google Chrome con perfil
  dedicado): Santander inicia sesión con credenciales del Llavero y Santander Key; Wise no guarda
  credenciales y el usuario inicia sesión en la ventana si hace falta. Wise corre una vez al día.
  Sin evasión de Turnstile: si bloquea, Wise vuelve a `--connect`.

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

## Publicación e historial saneado

El destino es el repositorio existente `gsulloa/moneytor`. La historia de desarrollo se conserva reescrita: autores, fechas, mensajes y merges se mantienen, y se excluyen las versiones con datos financieros y los planes privados. Los fixtures usan ejemplos inventados. Antes de hacerlo público, verificar también la purga de refs de PR, commits cacheados, conversaciones y revisiones anteriores de texto en GitHub. Ver `docs/publication.md`.
