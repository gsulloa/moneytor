# Bank-sync

## Qué es

Scripts **locales** (`pnpm bank-sync <proveedor> --email <email>`) que bajan los movimientos de tu banco y los agregan a moneytor solo cuando corresponde. Nada corre en Vercel: el script se conecta directo a Neon con `DATABASE_URL` y escribe con una transacción (todo o nada). Sin `--commit` es un ensayo (dry-run) que solo muestra el plan.

## Instalación

```bash
pnpm install
```

- Solo para bancos que usan navegador: `PLAYWRIGHT_BROWSERS_PATH=~/.bank-sync/ms-playwright pnpm exec playwright install chromium` (o `pnpm bank-sync:schedule install`, que lo instala si falta). bank-sync busca Chromium en `~/.bank-sync/ms-playwright` (no en `~/Library/Caches`, que macOS puede purgar); si ya tienes `PLAYWRIGHT_BROWSERS_PATH` definida, se respeta. Nunca se instala en `postinstall`.
- `.env.local` con `DATABASE_URL` / `DATABASE_URL_UNPOOLED` (por ejemplo con `vercel env pull .env.local`). Se usa `DATABASE_URL_UNPOOLED` si existe. El script muestra `host:puerto/base` al iniciar para que confirmes a qué base apunta.

## Uso

```bash
pnpm bank-sync <proveedor> --email tu@email.com [opciones]
pnpm bank-sync --help
pnpm bank-sync <proveedor> --help   # incluye los parámetros del proveedor
```

| Opción | Qué hace |
|---|---|
| `--email <email>` | Obligatorio. Email de tu usuario de moneytor (debes haber entrado una vez a la app). |
| `--from` / `--to` `<AAAA-MM-DD>` | Rango. Por defecto, los últimos 30 días (con hoy). Máximo 365 días, `--to` no puede ser futuro. |
| `--commit` | Escribe en la base. Sin esto, solo muestra el plan. |
| `--link` | Pregunta a qué cuenta de moneytor corresponde cada cuenta del banco sin enlace. Solo **sugiere** cuentas del mismo tipo y moneda, **advierte** si eliges otro tipo o una cuenta ya enlazada, y ofrece **crear una cuenta nueva** (`c`). Los enlaces y las cuentas creadas se guardan **aunque no uses `--commit`** (es configuración, no movimientos), pero **solo tras confirmar con `s`** cuando hay advertencias o se crea una cuenta. |
| `--relink` | Vuelve a preguntar por **todas** las cuentas del banco (enlazadas o no), mostrando el enlace actual. Enter o `0` mantiene el enlace; no se borran enlaces. Sirve para corregir enlaces equivocados. |
| `--include-pending` | Incluye pendientes o no facturados. |
| `--headful` | Navegador visible (segundo factor, captcha). |
| `--save-session` | Guarda la sesión del navegador en `.bank-sync/sessions/<proveedor>.json` (permisos 0600). |
| `--connect [url]` | Usa tu propio Chrome abierto con `pnpm bank-sync chrome` (por defecto `http://127.0.0.1:9222`; acepta un puerto o una URL local). Abre una pestaña propia y la cierra al terminar. No se combina con `--headful` ni `--save-session`. Ver «Conectarse a tu Chrome». |
| `--launch-chrome` | Solo `santander-es` y `wise`. El script abre tu Google Chrome instalado (macOS) con ventana y el perfil dedicado `~/.bank-sync/chrome-launch/<proveedor>`; inicias sesión a mano en esa ventana. No se combina con `--connect`, `--headful` ni `--save-session`. Ver «Santander España → Modo `--launch-chrome`» y «Wise → Con `--launch-chrome` (agendable)». |
| `--capture <carpeta>` | Guarda respuestas crudas, sin secretos. Contienen datos personales: no las compartas tal cual. |
| `--json-events` | Emite líneas `BANK_SYNC_EVENT {json}` por **stderr** (`waiting_human`, `result`, `error`; sin glosas ni mensajes libres). Lo usa `pnpm bank-sync:schedule`; la salida normal por stdout no cambia. |

**Credenciales:** cada proveedor declara sus parámetros (por ejemplo `--rut`, `--password`). El orden de resolución es argumento → variable de entorno → prompt (oculto si es secreto, solo con terminal). **No pases contraseñas como argumento**: quedan en el historial del shell. Usa la variable de entorno o deja que el script la pida. Las credenciales no se guardan en archivos del repo (la excepción es el Llavero de macOS si usas corridas programadas; ver más abajo).

### Códigos de salida

| Código | Tipo | Significado |
|---|---|---|
| 0 | ok | Terminó bien (también un dry-run). |
| 1 | unexpected | Error inesperado. |
| 2 | `usage` | Opciones inválidas o no estás en la raíz del repo. |
| 3 | `config` | Falta configuración (credenciales sin terminal, `rules.json` inválido, etc.). |
| 4 | `user_not_found` | No existe un usuario con ese `--email`. |
| 10 | `auth` | Clave o RUT rechazados. En Wise significa sesión vencida; la agenda no pausa a Wise. |
| 11 | `blocked` | Clave bloqueada en el banco. |
| 12 | `second_factor` | No se completó el segundo factor a tiempo (o falta `--headful`). |
| 13 | `captcha` | El banco pidió captcha. |
| 14 | `maintenance` | Sitio del banco en mantención (aviso principal o HTTP 5xx). |
| 15 | `antibot` | El sitio bloqueó el navegador (anti-bot, p. ej. Banco Falabella con 403 sin ventana, o Incapsula en Banco de Chile). No es un bloqueo de clave: la agenda no pausa. También Santander España con `--launch-chrome` cuando tras el login no llegan los datos de cuentas (pasos `gp`, `accounts`, `transactions`; no se reintenta). |
| 16 | `network` | No se pudo cargar el sitio del banco (falla de red, `net::ERR_ABORTED`, timeouts, HTTP 5xx) ni tras 1 reintento, o, en Banco de Chile, una consulta de datos con 502/503/504 tras 2 reintentos. La agenda notifica pero no pausa. |
| 20 | `provider` | Error del proveedor (la página cambió, datos inválidos). También Santander España cuando no se llega a «Cuentas» (pasos `modal`, `menu`). |
| 21 | `conflict` | Conflicto al escribir. |
| 22 | `db` | Error de base de datos. |
| 23 | `locked` | Hay otra corrida de bank-sync en curso (`.bank-sync/run.lock`). |
| 24 | `partial` | La corrida terminó, pero una cuenta **enlazada** no apareció en el banco (p. ej. una tarjeta que no cargó): sus movimientos no se sincronizaron. Lo encontrado sí se escribe. La agenda notifica pero no pausa. El evento `result` (`--json-events`) trae `summary.missingLinked` con los nombres. |
| 130 | interrupted | Ctrl-C en un prompt. |

## Flujo recomendado

1. `--link`: enlaza las cuentas del banco con tus cuentas de moneytor (una sola vez por cuenta).
2. Dry-run: revisa la tabla y el resumen.
3. `--commit`: escribe.

Ejemplo con el proveedor de prueba:

```bash
pnpm bank-sync fake --email tu@email.com --file fixtures/fake.json --link
pnpm bank-sync fake --email tu@email.com --file fixtures/fake.json
pnpm bank-sync fake --email tu@email.com --file fixtures/fake.json --commit
```

### Enlazar cuentas

Con `--link` (o `--relink`), por cada cuenta del banco se muestra algo así:

```text
Cuenta del banco: «Banco de Chile Visa Infinite ****4749 (nacional)» (credit_card, CLP, ref tc:4749)
  1) Visa (sugerida)
  2) Banco Chile (otro tipo: Banco)
  3) Efectivo (ya enlazada a bancochile cc:1234; otro tipo: Efectivo)
  c) Crear cuenta nueva en moneytor («Banco de Chile Visa Infinite ****4749 (nacional)», Tarjeta de crédito, CLP)
  0) Omitir
¿A qué cuenta de moneytor corresponde? [número, c o 0]:
```

- **(sugerida):** cuenta activa de la misma moneda y del tipo que corresponde (cuenta corriente o de ahorro → Banco, tarjeta → Tarjeta de crédito, billetera → Billetera) que no esté ya enlazada a otra cuenta del banco. Si no hay ninguna, no hay sugerida.
- **otro tipo / ya enlazada:** se listan igual, pero elegirlas pide confirmación explícita (`s`; cualquier otra respuesta, incluido Enter, es no). Si dos cuentas del banco comparten la misma cuenta de moneytor, **las transferencias entre ellas no se detectan** (por ejemplo, el pago de la tarjeta desde la cuenta corriente).
- **`c` (crear cuenta nueva):** nombre y tipo vienen prellenados y son editables (Enter = mantener); la moneda es fija (la de la cuenta del banco); el saldo inicial parte en `0` y es editable. Se crea la cuenta y el enlace en una transacción, solo tras confirmar con `s`, y también en dry-run.
- **`--relink`** corrige un enlace equivocado, por ejemplo: `pnpm bank-sync bancochile --email tu@email.com --headful --relink`.

Las cuentas del banco sin enlace **no se consultan**: se listan con una sugerencia y la instrucción de correr con `--link`. Un enlace a una cuenta archivada, de otra moneda o que no es tuya se trata como sin enlace (`--relink` permite corregirlo).

## Qué decide el motor

Para cada movimiento decide la primera regla que aplica:

| # | Condición | Acción |
|---|---|---|
| 0 | Monto no positivo o mayor a `MAX_SAFE_INTEGER`, fecha fuera de `--from..--to`, sin id | `review` |
| 1 | Pendiente y sin `--include-pending` | `skip:pending` |
| 2 | Cuota `n > 1` | `skip:installment` |
| 3 | `(cuenta, external_id)` ya existe | `skip:existing` (un id repetido en el mismo lote va a `review`) |
| 3b | El proveedor marcó el movimiento para revisión (`reviewReason`, p. ej. Wise sin detalle). Se evalúa después de `skip:existing`, así que lo ya importado no reaparece | `review` |
| 3s | Solo proveedores con ids inestables entre sesiones (hoy Santander España; `sameSource`): ya guardado por el mismo proveedor con otro id, en la misma cuenta, misma fecha, mismo monto, tipo compatible y glosa normalizada igual (o pata de transferencia). Multiconjunto: N entrantes iguales contra M guardados sin reclamar → se crean N − M | `skip:existing` (no escribe) |
| 3c | Ya importado por otra vía del mismo banco (`siblingSources`; hoy solo `bank-sync:santander-es` ↔ `import:santander-es`): misma cuenta de moneytor, monto exacto, tipo compatible y ±3 días; glosa normalizada igual, o glosa distinta si el movimiento del archivo está dentro del rango. Asignación 1 a 1 (primero glosa, luego menor diferencia de días) | `skip:existing` (no escribe). El resumen dice cuántos se omitieron por fuente y por criterio |
| 4 | Un movimiento **sin enlazar** de la misma cuenta, mismo monto, mismo tipo y ±3 días | `link:existing` (si hay varios candidatos, o varios movimientos reclaman el mismo, `review`) |
| 4b | Entrada que coincide, en la misma cuenta de moneytor, con monto exacto y ±3 días, con un movimiento ya guardado por otro proveedor en el caso del envío puente de Wise (Santander contra la pata `:target` de Wise, o Wise en un destinatario contra lo guardado por **cualquier otro origen**: bank-sync de otro banco, import de archivo como `import:santander-es`, o manual con `external_id`) | `link:existing` **adoptado**: no se escribe nada y se cuenta como «adoptados». En Wise, si la llegada ya es la pata `in` de una transferencia: `skip:existing`. Si hay varios candidatos, `review` |
| 5 | Otra pata de transferencia dentro del lote (ver abajo): explícita, monto exacto (misma moneda, o monto exacto entre monedas informado por el proveedor: `counterAmount`) o entre monedas con tasa en banda (la salida puede ser hasta 7 días antes o 1 día después de la llegada; si recibe una tarjeta de crédito, ±3; desempate por fecha y por tasa cercana a la mediana del historial) | `transfer` |
| 6 | Glosa de transferencia y la contraparte ya existe suelta (ingreso o gasto) en otra cuenta, ±3 días: misma moneda y mismo monto, o `counterAmount` exacto contra la pata guardada (`amount_minor` en la moneda de su cuenta), o, si no hay ningún candidato con monto exacto, monedas distintas con glosa también en la nota existente y tasa dentro de la banda `fx` (misma ventana direccional y desempate que en 5) | `convert:transfer` si la creó bank-sync; `review` si es manual, de Excel o ambigua |
| 7 | Nada de lo anterior | `create` (`out` → gasto, `in` → ingreso). Si el proveedor marcó el movimiento como traspaso propio (`ownTransfer`) y no apareció la otra pata: `review` (`own_transfer_unmatched`) |

**Adopción (4b) y por qué no se guarda otro id.** Un movimiento de moneytor tiene un solo `external_id`. Reemplazar el de Wise por el del banco rompería la siguiente corrida de Wise (no encontraría `<id>:target` y duplicaría), y guardar ambos exigiría una columna nueva. Por eso la adopción no escribe: se recalcula igual en cada corrida (determinista) y la transferencia Banco de Chile → Santander sigue siendo una sola. Costo aceptado: si hay dos envíos del mismo monto a ±3 días, el par queda en `review` en cada corrida (seguro: nunca duplica). También se adopta la llegada importada desde el `.xls` de Santander. Si esa llegada ya está pareada como transferencia (p. ej. Banco de Chile → Santander), Wise da `skip:existing`. Re-correr Wise dentro de la ventana de 30 días no recrea el ingreso. Costo aceptado: un abono no relacionado del mismo monto a ±3 días se toma como la llegada; es seguro, porque no duplica.

**Mismo tipo** en el enlace: una salida calza con un gasto o con una pata `out` de transferencia; una entrada, con un ingreso o una pata `in`. Así también se enlazan transferencias registradas a mano.

**Transferencias dentro del lote** (una salida `a` y una entrada `b` en cuentas distintas, a ±3 días; entre monedas por banda, ver la ventana direccional abajo). Se empareja solo si la pareja es única en ambos sentidos:

- Niveles, de mayor a menor: **explícita** (mismo `external_id` o `counterparty.accountRef`; sin banda), **monto exacto** (misma moneda, mismo monto, glosa en alguno) y **entre monedas** (glosa en ambos y tasa implícita dentro de la banda `fx`; un par no listado nunca se empareja solo).
- **Monto exacto entre monedas (`counterAmount`):** si el proveedor informa el monto exacto de la otra pata (Wise lo hace en envíos puente, cargas desde CLP y envíos con saldo a cuentas propias) y coincide sin tolerancia con el monto y la moneda del otro movimiento (que debe tener glosa de transferencia), es del mismo nivel que `monto exacto`: gana sobre la banda y respeta el 1 a 1. Detalle: `monto exacto entre monedas (informado por Wise)`. No se guarda en la base. Por eso, entre corridas solo sirve cuando la pata nueva trae el monto (p. ej. Santander nuevo contra un Banco de Chile ya guardado). En el caso inverso se usa la banda.
- Se procesa nivel por nivel, 1 a 1 en todo el lote: un par se registra si es único en ambos sentidos. Un movimiento con candidatos de un nivel superior no se considera en los inferiores, así que un monto exacto único gana aunque existan candidatos entre monedas.
- `review` solo si quedan dos o más candidatos del mismo nivel. Sin candidatos válidos → `create`.
- **Ventana entre monedas por banda (#10):** la salida puede estar hasta 7 días antes de la llegada (envíos internacionales) o 1 día después (fecha contable). Si la cuenta que recibe es una tarjeta de crédito se mantiene ±3 simétrico. Los demás niveles (explícita, monto exacto, `counterAmount`) y la misma moneda siguen en ±3. Por eso `windowTxs` se pide en ±7 días alrededor del rango.
- **Desempate entre monedas por banda (#10):** entre varios candidatos gana el par que es el mejor para ambos extremos: primero por fecha (mismo día; a igual distancia, la salida anterior) y luego por la tasa más cercana a la mediana del historial. El perdedor sigue su curso (`create`, o `review` si es traspaso propio). Solo un empate real va a `review`. Los niveles exactos no se desempatan.
- El detalle dice el motivo: `monto exacto`, `entre monedas, tasa 1.000 CLP/USD` o `referencia del banco`.
- Regresión sintética: nueve movimientos cubren tres transferencias y tres altas; ver `engine.test.ts`.
- Pares sintéticos de regresión, verificados por test (`engine.test.ts`): `CARGO POR PAGO TC` (cuenta corriente) con `PAGO PESOS TEF PAGO NORMAL` (tarjeta) y `PAGO TARJETA DE CREDITO` con `PAGO TARJETA CMR` se emparejan como `transfer` (mismo lote) o `convert:transfer` (corrida anterior), siempre que estén en cuentas de moneytor distintas.
- Glosa de transferencia (`TRANSFER_HINT_RE` en `scripts/bank-sync/core/text.ts`): pago de tarjeta, pago recibido, traspaso, transferencia, TEF, Wise, carga de saldo, abono de pago.

Una transferencia se escribe como las dos patas con la **fecha de la pata de salida**, la glosa de la salida como nota y el `external_id` de cada pata.

### Banda de tipo de cambio (`fx`)

Entre monedas distintas solo se empareja si la tasa implícita cae dentro de una banda. La clave `"A/B"` significa unidades de A por 1 B (p. ej. `CLP/USD` ≈ 1.000) y los límites son inclusivos.

| Par | Mínimo | Máximo |
|---|---|---|
| `CLP/USD` | 700 | 1300 |
| `CLP/EUR` | 750 | 1450 |
| `EUR/USD` | 0,80 | 1,30 |

**Banda del historial (#10):** si el usuario tiene al menos 3 transferencias entre monedas confirmadas del par en los 180 días anteriores al fin del rango, la banda se acota a ±5 % de la mediana de sus tasas (intersectada con la fija o la de `rules.json`). Con menos observaciones, o si la intersección queda vacía, se usa la banda fija. La mediana se calcula en SQL (`percentile_cont`), en la misma ronda de lecturas que el resto.

`fx` es opcional en `scripts/bank-sync/rules.json` y se mezcla por par con los defaults: una clave tuya reemplaza el default del mismo par sin importar la orientación (`USD/CLP` reemplaza a `CLP/USD`). Se valida que `min < max`, que no haya `A/A` ni `A/B` junto a `B/A`. No se puede desactivar un par default.

```json
{
  "rules": [],
  "fx": { "CLP/GBP": { "min": 900, "max": 1500 } }
}
```

## Categorización

1. **Historial:** la categoría más usada (luego la más reciente) para el mismo comercio y tipo. El comercio sale de `merchantName` (`src/lib/sync-engine/text.ts`): quita prefijos de medio de pago y de procesador (`COMPRA`, `TRANSACCION CONTACTLESS EN`, `MERPAGO*`, `SUMUP *`), tokens con dígitos (tarjetas, ids, cuotas), dominios y ciudades/país/forma jurídica al final. Ej.: `COMPRA NACIONAL JUMBO LAS CONDES 0012345` → `JUMBO`; `UBER *TRIP 4471` → `UBER TRIP` (distinto de `UBER EATS`).
2. **`scripts/bank-sync/rules.json`** (ignorado por git; copia `rules.example.json`): reglas en orden, la primera que calza gana.

   ```json
   { "rules": [
     { "pattern": "UBER|CABIFY", "category": "Transporte" },
     { "pattern": "REMUNERACION", "category": "Sueldo", "kind": "income" }
   ] }
   ```

   `pattern` es una expresión regular sin distinguir mayúsculas, aplicada a la glosa normalizada (mayúsculas, sin tildes). Usa `\\b` en palabras cortas (`\\bTAG\\b`, para que no calce con `INSTAGRAM`) y escapa el punto (`APPLE\\.COM`). La categoría debe existir y estar activa, si no se ignora con un aviso. `rules.example.json` trae un punto de partida (Comida, Transporte, Ocio, Salud, Sueldo) con las categorías por defecto de moneytor.

   Al final de cada corrida se avisa cuántos movimientos quedan (o quedaron) en «Por categorizar» y cómo categorizarlos solos.
3. **«Por categorizar»:** se crea (por tipo) dentro de la transacción si falta. Si existe archivada, la corrida falla antes de escribir: restáurala en `/categorias`.

**Medir la categorización.** `pnpm exec tsx scripts/categorize-measure/cli.ts --fixture scripts/categorize-measure/fixtures/sample.json` (datos inventados) o `--email <email de moneytor>` (tu historial). Calcula, con leave-one-out sobre el historial, la cobertura y la precisión con `merchantKey` (antes) y `merchantName` (después). Es solo lectura: no escribe nada.

## Propuestas de categoría con Codex

Lo que el historial y las reglas no categorizan cae en «Por categorizar». Para esos movimientos, bank-sync (y el comando `categorize-suggest`) pide a **Codex CLI local** una propuesta (categoría o ninguna, confianza, motivo y bandera de traspaso propio) y la guarda en `transactions`. Es un híbrido: primero historial y reglas, Codex solo para el resto, con **una llamada por corrida**. La propuesta **nunca se aplica sola**: se acepta en `/movimientos/por-categorizar`.

- **Instalación:** `codex` CLI instalado y `codex login` hecho.
- **Variables:**
  - `MONEYTOR_CODEX_BIN`: ruta del binario (por defecto `codex` del PATH).
  - `MONEYTOR_CODEX_MODEL`: modelo a usar.
  - `MONEYTOR_CODEX_USER_CONFIG=1`: no pasa `--ignore-user-config`/`--ignore-rules` (úsalo si Codex no encuentra el modelo o la autenticación con ellos).
  - `MONEYTOR_SUGGEST=0`: desactiva las propuestas.
- **bank-sync:** con `--commit` pide las propuestas después de escribir; en dry-run solo las imprime. `--no-suggest` las omite. Un fallo de Codex deja un `AVISO:` y **no** cambia la importación ni el código de salida.
- **Backfill:** `pnpm categorize-suggest --email <email> [--commit] [--limit N] [--redo]` (dry-run por defecto). Cubre también las importaciones web de Santander España. Los movimientos sin glosa no se envían.
- **launchd:** `pnpm bank-sync:schedule install` guarda la ruta absoluta de `codex` como `MONEYTOR_CODEX_BIN`. Si `codex` es un script de Node, necesita el `node` del PATH del plist (el de la instalación). Reinstala si cambia la ruta.
- **Deshacer:** al categorizar se borra la propuesta; deshacer no la restaura (usa `--redo`).

### Qué se envía

Solo estas tres listas, nada más (datos inventados):

```json
{
  "categories": [{ "ref": "c1", "name": "Transporte", "kind": "expense" }],
  "examples": [{ "note": "UBER TRIP", "kind": "expense", "category": "c1" }],
  "items": [{ "ref": "t1", "kind": "expense", "note": "UBER TRIP 98765" }]
}
```

- `categories`: activas, sin «Por categorizar».
- `examples`: hasta 150 glosas del historial.
- `items`: hasta 200 pendientes.

**Las glosas se envían completas, sin enmascarar**, en el modo local de la herramienta: pueden incluir nombres, RUT u otros datos que la glosa traiga. Los logs, avisos, errores y la tabla del dry-run también las muestran completas. El `reason` que devuelve Codex se sanea antes de guardarse (una línea, sin caracteres de control, máx. 120).

**No se envía:** email, `userId`, UUIDs, `external_id`, `source`, nombres de cuenta, tipo de cuenta, saldos, montos, monedas ni fechas. Esto es más restrictivo que la propuesta original de implementación previa (que enviaba monto, moneda, fecha y tipo de cuenta).

Protecciones del proceso: `--ephemeral`, `--sandbox read-only`, directorio de trabajo temporal vacío, prompt por stdin (no por argv) y entorno por lista blanca (sin `DATABASE_URL*`, claves de bancos ni tokens de Gmail).

## Cuotas

La compra se registra **completa** en la fecha de compra (cuota 1, con el monto total y la nota `(N cuotas)`). Las cuotas `n > 1` se omiten (`skip:installment`). Más adelante podrá ser configurable. Los proveedores deben entregar el monto total en la cuota 1.

## Pendientes

Se omiten por defecto. `--include-pending` puede duplicar si el banco cambia el id al contabilizar el movimiento.

## Transferencias entre corridas (D9)

Si la otra pata ya existe como gasto o ingreso suelto **creado por bank-sync** (por ejemplo, en una corrida anterior de otro banco), el motor la convierte en transferencia de forma atómica y la tabla muestra la acción `convert:transfer`; el resumen cuenta "por convertir en transferencia" (dry-run) o "convertidos en transferencia" (`--commit`).

- **Creado por bank-sync** significa `source = 'bank-sync:<proveedor>'` **y** que la fila cuelgue de una importación de bank-sync. Un movimiento cargado a mano o por Excel que se enlazó con `link:existing` tiene `source` de bank-sync pero no importación de bank-sync: queda en `review` aunque esté enlazado.
- La pata existente conserva cuenta, monto, fecha, nota, `external_id` e importación; pasa a `transfer` con la dirección opuesta a la del movimiento del banco y con la categoría vacía.
- La pata nueva toma la fecha y la nota de la existente (las dos patas de una transferencia comparten ambas), su propio monto y `external_id`, y cuelga de la importación de la corrida actual.
- Entre monedas, solo si no hay candidato con monto exacto: glosa de transferencia en la nota existente y tasa dentro de la banda `fx`, con la ventana direccional (salida hasta 7 días antes o 1 después de la llegada; tarjeta de crédito ±3) y el desempate por fecha y tasa descritos arriba (#10).
- Varias contrapartes posibles, o varios movimientos del banco que reclaman la misma, van a `review`.
- Una pata manual, de Excel o enlazada sigue en `review`: se resuelve en la app con **«Convertir en transferencia»** o desde la bandeja «Por revisar» (emparejar con ese movimiento o crear la otra pata). Si creas la otra pata y luego llega el movimiento del banco, el motor la enlaza (`link:existing`: misma cuenta, monto exacto, ±3 días y pata `in`/`out` compatible) y en la corrida siguiente da `skip:existing`. Por eso conviene poner la fecha real de esa cuenta. A más de 3 días no enlaza y la carga se crea como movimiento nuevo.

Ejemplo con las fixtures de prueba:

```bash
pnpm bank-sync fake --email tu@email.com --file fixtures/fake-d9-run1.json --from 2026-10-01 --to 2026-11-05 --commit  # cuenta A: gasto suelto
pnpm bank-sync fake --email tu@email.com --file fixtures/fake-d9-run2.json --from 2026-10-01 --to 2026-11-05          # cuenta B: convert:transfer
```

## Bandeja «Por revisar» (app)

Con `--commit` (también en las corridas programadas), los movimientos que el motor deja en `review` se guardan en la tabla `sync_reviews` y se resuelven en `/movimientos/por-revisar`. Con dry-run no se escribe nada.

- **Qué se guarda:** los `review` que el usuario puede resolver (`link_*`, `adopt_*`, `transfer_ambiguous`, `counterpart_*`, `provider_flag`). Los de validación (monto inválido, fuera del rango, sin identificador, dirección o estado inválidos, repetido en el lote) son errores del proveedor y quedan solo en la salida.
- **Upsert idempotente** por `(cuenta, external_id)`: cada corrida refresca el motivo y los candidatos y conserva «en revisión desde».
- **Descartados no vuelven; resueltos se reabren:** una revisión descartada sigue descartada. Si una resuelta (creada o convertida desde la app) vuelve a quedar en `review`, se reabre para que el problema no quede silencioso.
- **Autoresolución:** si el movimiento se escribe (`create`, `transfer`, `convert:transfer`) la revisión queda `created`; si se enlaza o ya existe (`link:existing`, `skip:existing`), queda `linked`.
- **Por qué la pata se crea sin `external_id`:** al resolver desde la app, la pata del banco se crea con la fecha y el monto exactos del banco y sin `external_id`. La corrida siguiente la enlaza con el paso 4 (misma cuenta, monto exacto, ±3 días, pata compatible) y luego da `skip:existing`. Si el movimiento ya no entra en el rango de la corrida (más de 30 días), simplemente no vuelve a aparecer.
- Un fallo al guardar deja `AVISO:` en la salida y en `summary.warnings`, y no cambia el código de salida; la corrida siguiente lo reintenta.

## Deshacer

`/movimientos/importar` → **Deshacer importación** en la fila `bank-sync:<proveedor> <desde>..<hasta>`. Revierte los movimientos creados. Los movimientos enlazados (`link:existing`) **conservan** su `external_id` y `source` (no llevan `import_id`, para no borrar algo cargado a mano), así que una nueva corrida los ve como existentes y no duplica. Una corrida que solo enlaza no crea fila de importación. Las categorías creadas se mantienen.

**Garantía con conversiones (D9).** Deshacer la corrida que convirtió restaura la pata original exactamente (tipo, categoría, grupo y dirección nulos, `external_id` e importación originales) gracias a `converted_by_import_id` y `pre_conversion_category_id`, todo en una sola sentencia. En cambio, deshacer una corrida cuyas filas fueron convertidas por una corrida **posterior** se bloquea con un mensaje: hay que deshacer en orden inverso (la última primero).

Si la importación tiene filas que la app convirtió en transferencia («Convertir en transferencia»), deshacerla se bloquea hasta usar **«Volver a ingreso/gasto»** en esas transferencias.

## Saldos y conciliación

Cada proveedor puede informar el saldo real que **ya ve** en la corrida (método opcional `balances?()` de
`BankProvider`; no navega de más). El core lo trata con una sola función de signos
(`snapshotBalanceMinor`, `src/lib/balance-reconciliation.ts`):

- **Cuenta corriente, vista o billetera**: el saldo tal cual (puede ser negativo).
- **Tarjeta**: `−utilizado` (p. ej. utilizado `$150.000` → `−$150.000`). Si el banco informa cupo y disponible y el
  disponible supera el cupo, es saldo a favor: `+(disponible − cupo)` (p. ej. cupo 1.000,00 USD y disponible
  1.050,00 USD → `+50,00 USD`).

Qué informa cada proveedor:

| Proveedor | Saldo |
|---|---|
| Banco de Chile | Cuenta corriente: `saldoDisponible` de la cartola (primera página de la ventana que termina en `--to`). Tarjetas: pendiente (la página de saldos no se visita). |
| Banco Falabella | Texto del home leído en la misma visita: «Saldo contable» (cuenta) y «Cupo utilizado» (CMR). Si el texto no calza, no hay saldo; si un producto muestra dos valores distintos, se descarta con un aviso. |
| Wise (navegador) | `amount` de cada balance (y jar) de `v4/balances` o, si no, el monto del texto de `/home` cuando su formato es inequívoco. Con el aviso de balances no leídos no hay saldo; el modo API y los destinatarios no informan saldo. |
| Santander España | CLI (`--connect`/`--launch-chrome`): `mainBalance` de la ficha de la cuenta (`retail_accounts/{IBAN}`) como saldo de hoy o, si no llega, el saldo tras el movimiento más reciente de la primera página (con su fecha); solo la cuenta activa. No se usa el disponible de la posición global. Import web `.xls`: el saldo de la fila más reciente del archivo (con la fecha máxima; el orden del archivo sale de la primera y la última fila, o de la cadena de saldos si todas son del mismo día). |
| `fake` | `balance` opcional por cuenta en el JSON (`{ "kind": "balance", "amount": "12000" }` o `{ "kind": "card", "used": "1000", "limit": "5000" }`). |

Cómo se guarda y compara:

- Solo se acepta un saldo sin fecha si `--to` es **hoy** (el saldo del banco es el de hoy; con `--to` en el pasado la
  comparación a fecha mentiría). Un saldo con fecha propia se acepta si no es futura.
- **Dry-run** imprime «Saldos informados por el banco» y no escribe. **`--commit`** guarda un snapshot por
  (cuenta, día, fuente `bank-sync:<proveedor>`) después de escribir los movimientos, y lo compara con el saldo de la
  app a esa fecha (`initial + Σ movimientos hasta la fecha`); las diferencias salen con `AVISO`.
- Si guardar los saldos falla, la corrida sigue con éxito (los movimientos ya se escribieron) y solo avisa.
- La app muestra la conciliación en **Cuentas** y en el **Dashboard**. Diferencias esperadas: pendientes de la CMR sin
  `--include-pending`, movimientos fuera del rango sincronizado y retenciones en el disponible de Banco de Chile.
- Para corregir una diferencia: **Cuentas → Ajustar saldo** (recalcula el saldo inicial; los movimientos no cambian).

## Billetera intermedia (A → billetera → B)

Cuando la billetera (Global66, Wise) tiene saldo previo, el dinero no va de A a B: son **dos** transferencias independientes.

1. A → billetera: misma moneda y monto exacto del cargo en A.
2. Billetera → B: entre monedas, con el monto que realmente salió de la billetera.

Nunca empareses el monto de A directo con B: la tasa implícita sale mal aunque caiga dentro de la banda `fx`. Ejemplo con montos inventados: sales de «Banco EUR» con 600,00 EUR hacia «Billetera EUR» (que ya tenía 100,00 EUR) y luego envías 700,00 EUR a «Cuenta CLP», que recibe 840.000 CLP. Las transferencias son Banco EUR → Billetera EUR por 600,00 EUR y Billetera EUR → Cuenta CLP por 700,00 EUR / 840.000 CLP (1.200 CLP/EUR). Emparejar los 600,00 EUR con los 840.000 CLP daría 1.400 CLP/EUR: parece válido dentro de la banda, pero es falso.

## Sesión y capturas

- `--save-session` guarda el estado del navegador en `.bank-sync/sessions/` (carpeta 0700, archivo 0600). `.bank-sync/` está en `.gitignore`. La sesión se guarda **apenas termina el login** y otra vez al terminar bien: si la corrida falla después, no hay que volver a iniciar sesión. Si el error ocurre con el navegador abierto, el mensaje aparece **antes** de «Cerrando el navegador…» (un cierre por error no es un deslogueo).
- `--capture <carpeta>` debe estar **dentro de `.bank-sync/`** (por ejemplo `.bank-sync/captures`) o **fuera del repo**; cualquier otra ruta dentro del repo es un error de uso. Cada archivo queda 0600.
- Logs, tablas, avisos, errores, capturas y diagnósticos se muestran **sin enmascarar** (herramienta personal): glosas, nombres, RUT, números de cuenta y tarjeta, emails y montos aparecen completos. Solo se ocultan los secretos (`***`), mediante el scrubber `createSecretScrubber()` de `scripts/bank-sync/core/secrets.ts`:
  - las claves de `params` con `secret: true` (se registran solas);
  - los secretos que el proveedor registre con `ctx.secret(...)` (tokens, firmas SCA);
  - en JSON, cualquier clave tipo `password`, `clave`, `token`, `secret`, `authorization`, `cookie`, `session` o `storage`.

  Las capturas pasan además por el scrub estructural de cada proveedor, pero contienen datos personales: no se commitean ni se comparten tal cual. Los fixtures se escriben con valores inventados.
- La base guarda la glosa completa, igual que los logs y la tabla.

## Conectarse a tu Chrome (recomendado para Wise)

**Por qué.** Algunos sitios (el Turnstile de Cloudflare en Wise) no validan el Chromium de
Playwright. El script **no** intenta engañar al captcha: tú inicias sesión en tu propio Chrome y
resuelves los desafíos (D8), y el script solo se conecta para leer.

**Pasos.**

1. `pnpm bank-sync chrome` (o `pnpm bank-sync chrome --port 9333`). Es equivalente a este comando
   (macOS; en Linux, `google-chrome …`):

   ```bash
   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --user-data-dir="$HOME/.bank-sync/chrome-profile"
   ```

2. En esa ventana, inicia sesión en Wise (o en el banco).
3. `pnpm bank-sync wise --email tu@email.com --connect` (dry-run); después, con `--commit`.
   Con otro puerto: `--connect 9333`.
4. Cierra ese Chrome al terminar.

**Qué hace el script.** Se conecta por CDP, usa el contexto existente, abre una pestaña nueva y
cierra solo esa. Nunca cierra tu Chrome ni otras pestañas. `--headful` y `--save-session` no
aplican (error de uso si se combinan).

**Por proveedor.**

- Wise: no espera el login. Si no hay sesión, falla con «Inicia sesión en Wise en ese Chrome y
  vuelve a correr».
- Banco de Chile: si la sesión está abierta, salta la clave; si no, hace el login automático en la
  pestaña.
- Banco Falabella: si la sesión está abierta, salta la clave. Cuenta como abierta con productos visibles
  (también dentro de shadow DOM) o, tras esperar 20 s, con el área de clientes reconocible («Última conexión en
  la web» y otro marcador: «Hola», «MIS PRODUCTOS», «Transferir»). Si la verificación termina en la home
  pública, se hace **un** clic en «Mi Cuenta» (sin tipear nada) y se vuelve a esperar; si aparece el
  formulario de login, se hace el login normal (1 intento).
- Santander España: obligatorio (o `--launch-chrome`). Abre el inicio y llega a Cuentas por la barra superior (o «Tus productos»); con `--connect` no espera el login: si no hay sesión, falla con «Inicia sesión en Santander (y confirma la SCA)…».
- Captcha o segundo factor: el script espera a que los completes en esa pestaña.
- RUT y clave se piden igual, por si la sesión no está abierta.

**Seguridad.**

- Mientras ese Chrome está abierto con depuración remota, **cualquier proceso local** podría
  controlarlo (y usar tus sesiones): ciérralo al terminar.
- Solo escucha en `127.0.0.1`, y `--connect` rechaza direcciones no locales.
- El perfil vive en `~/.bank-sync/chrome-profile` (en tu HOME, fuera del repo, permisos 0700),
  separado de tu Chrome diario. Chrome exige un perfil no predeterminado para la depuración remota.
- No se usan técnicas de evasión.

**Errores frecuentes.**

- «No hay un Chrome escuchando en …»: corre `pnpm bank-sync chrome`.
- «Chrome se abrió pero no responde»: cierra el Chrome que use ese perfil y repite.

**Test opcional.** `pnpm test:connect` (requiere el Chromium de Playwright en `~/.bank-sync/ms-playwright`; sin red).

## Seguridad y advertencias

- Automatizar el acceso a un banco puede infringir sus términos de uso. Úsalo bajo tu responsabilidad y solo con tus propias cuentas.
- Un login fallido repetido puede **bloquear tu clave**: el script hace como máximo **1 intento de login por corrida** y no reintenta.
- Sin bypass de segundo factor ni de captcha: si el banco lo pide, completa el paso a mano con `--headful` o en tu Chrome con `--connect` (`ctx.waitForHuman`).
- Ritmo humano: pausas aleatorias entre cuentas.
- Las credenciales no se persisten, salvo en el Llavero de macOS si usas corridas programadas (ver abajo). Corre siempre un dry-run antes de `--commit`.
- Los scripts corren como administrador local: el `userId` sale solo de `--email`, y toda consulta filtra por él.

## Corridas programadas (macOS)

### Qué hace

`pnpm bank-sync:schedule install` instala un LaunchAgent de usuario (`cl.moneytor.bank-sync`) que,
a ciertas horas, corre **Banco de Chile, Banco Falabella y Santander España** con
`--commit --save-session --json-events` (Santander España, con `--commit --json-events --launch-chrome`), sin terminal. Ambos bancos corren **con ventana visible** (`--headful`): Falabella porque su sitio bloquea (403) a Chromium sin ventana, y Banco de Chile porque puede pedir un captcha que solo tú puedes resolver. En cada horario aparece una ventana de Chromium un par de minutos y se cierra sola al terminar: tu sesión de macOS debe estar activa (con sesión iniciada y pantalla desbloqueada). Si el banco pide captcha, llega una notificación con sonido y tienes 3 minutos para resolverlo en esa ventana. Si uno falla, el otro sigue. No hay cron ni
polling en Vercel o Neon: todo corre en tu Mac.

**Wise** se agenda con `--launch-chrome` (Google Chrome, perfil `~/.bank-sync/chrome-launch/wise`, ventana visible) y siempre en modo navegador. No guarda credenciales ni inicia sesión solo: si no hay sesión o aparece la verificación de Cloudflare, llega una notificación con sonido y tienes 3 minutos para resolverlo tú en esa ventana. Si no llegas a tiempo (`second_factor`) o la sesión vence a mitad de la corrida (`auth`), no se pausa: se reintenta en la próxima corrida. Es opt-in: `pnpm bank-sync:schedule install --providers bancochile,falabella,santander-es,wise --email tu@email.com`. Corre una vez al día por defecto. Primer paso obligatorio: `pnpm bank-sync wise --email tu@email.com --launch-chrome --link` (dry-run). Riesgo: si Turnstile bloquea en bucle a ese Chrome, Wise vuelve a ser manual con `--connect`.

**Santander España** se agenda con `--launch-chrome` y siempre con ventana (Google Chrome con su perfil dedicado; no admite `--headless`). Si la sesión expiró, el script escribe documento y clave **una sola vez** (credenciales del Llavero) y te llega una notificación con sonido para aprobar Santander Key en el teléfono (3 min). Si nadie aprueba, termina con `second_factor`: no pausa ni reintenta hasta la próxima corrida. Clave rechazada (`auth`) o acceso bloqueado (`blocked`) sí pausan la agenda de ese banco. Antes de instalar, haz una corrida manual con `--launch-chrome --link` para enlazar la cuenta. Ejemplo: `pnpm bank-sync:schedule install --providers bancochile,falabella,santander-es --email tu@email.com`. `install` guarda en el Llavero tres campos para Santander: tipo de documento (p. ej. `NIF`), documento y clave.

### Decisiones

| Tema | Decisión |
|---|---|
| Modo | `--commit` directo. Es idempotente (índice único por `external_id`) y cada importación se puede deshacer. |
| Horarios | Por defecto **09:30 y 21:00** (hora local del Mac). `install --at 09:30,21:00`, máximo 4 al día (cada corrida inicia sesión en el banco). |
| Mac dormido | launchd corre al despertar los horarios perdidos (los junta en una sola corrida). Si el Mac estaba **apagado**, no corre. |
| Mi Pass | Al empezar a esperar la aprobación llega una notificación con sonido, antes de que corran los 180 s. |
| Modo del navegador | Por banco, guardado en `schedule.json` (`modes`): `bancochile: headful` y `falabella: headful` por defecto; `schedule.json` guarda solo los cambios respecto del default (`modesVersion: 2`). Un `schedule.json` de una instalación anterior se migra solo: lo que tenía el default de entonces (`bancochile: headless`) pasa al nuevo default sin reinstalar; para seguir sin ventana, `install --headless bancochile`. Se cambia con `install --headful <lista>` / `--headless <lista>` (ids separados por coma); `install --dry-run` y `status` muestran el modo efectivo. |
| Una vez al día | `install --once-daily <lista\|none>` (por defecto `wise`). Un proveedor de la lista se salta si su última corrida terminó `ok` el mismo día calendario en America/Santiago; si falló, el siguiente horario reintenta. Al saltar no se escribe estado (se conserva el `ok` del día) y `run-now` también lo respeta (`run-now --dry-run` lo muestra). |
| Pausa | `auth` de Wise no pausa (no hay clave que bloquear). `auth` y `blocked` pausan ese banco: las corridas siguientes lo saltan sin reintentar (no se bloquea la clave). `second_factor`, `captcha`, `maintenance`, `antibot`, `network` y `partial` no pausan. |
| Ítems en revisión | Se guardan en la base (`sync_reviews`) con `--commit` y se resuelven en la app (`/movimientos/por-revisar`). La notificación sigue disparándose solo con huellas no vistas (`sha256(proveedor\|cuenta\|id)` truncada; no se guardan glosas). |
| Diferencias de saldo | Igual que los ítems en revisión: huella `sha256(proveedor\|cuenta\|diferencia)` truncada, sin fecha (una diferencia que se mantiene no se re-notifica); se guarda en `seenBalanceDiffs` de `state.json`. |
| Timeout | 15 min por banco; al vencer se corta el proceso y se notifica. |
| Navegador | Chromium de Playwright en `~/.bank-sync/ms-playwright` (0700), fijado con `PLAYWRIGHT_BROWSERS_PATH` en el plist. Si falta, cada corrida lo reinstala una vez antes de los bancos (timeout 5 min). |
| Desinstalar | Quita el agente, `schedule.json`, `state.json` y el lock. Conserva logs, sesiones y, salvo `--forget-credentials`, el Llavero. |

### Antes de instalar

1. `.env.local` con `DATABASE_URL` (las corridas leen el mismo archivo que la CLI).
2. Nada: `install` instala Chromium en `~/.bank-sync/ms-playwright` si falta.
3. Las cuentas del banco enlazadas (`--link`) y **una corrida manual por banco** para dejar la sesión guardada:
   `pnpm bank-sync bancochile --email tu@email.com --headful --save-session` (y lo mismo con `falabella`).
4. Instala desde tu checkout principal, no desde un worktree ni desde carpetas protegidas por macOS
   (Escritorio, Documentos, iCloud): launchd puede no tener permiso para leerlas.

### Instalar

```bash
pnpm bank-sync:schedule install --email tu@email.com [--at 09:30,21:00] [--providers bancochile,falabella] [--once-daily wise] [--headful bancochile,falabella] [--headless <lista>] [--keep-days 14] [--dry-run]
```

`--dry-run` imprime el plist y los comandos de `launchctl` sin escribir nada. Para guardar las
credenciales, `install` llama a `security add-generic-password` con `-w` **al final y sin valor**:
`security` pide el valor con su propio prompt oculto («password data for new item», dos veces). Así el
RUT y la clave **no pasan por argv**, no salen en `ps` ni en el historial. El trade-off es que
escribes cada valor dos veces. El plist no usa pnpm: ejecuta `node` (ruta absoluta de la versión con
que instalaste) más `node_modules/tsx/dist/cli.mjs`, con `PATH`, `HOME` y `PLAYWRIGHT_BROWSERS_PATH` explícitos.

### Navegador (Chromium)

Chromium vive en `~/.bank-sync/ms-playwright` y no en `~/Library/Caches/ms-playwright` (la ruta por
defecto de Playwright), porque macOS purga esa carpeta por presión de disco (episodios de noviembre
2026) y la agenda fallaba con «Falta Chromium para Playwright». Si ya definiste
`PLAYWRIGHT_BROWSERS_PATH`, se respeta.

- **Autoreparación.** Antes de lanzar los bancos (y tras tomar el lock), cada corrida verifica que
  Chromium exista. Si falta, lo reinstala **una vez** (`playwright install chromium`, timeout 5 min) y
  lo deja en el log: «Falta Chromium en …» y «Chromium reinstalado (vNNNN)». Si falla, notifica, no
  lanza los bancos y sale con código `config` (3), sin reintentos hasta la próxima corrida.
- Se omite si todos los bancos están pausados.
- **Tras actualizar a esta versión**, corre `pnpm bank-sync:schedule install --email …`: agrega la
  variable al plist e instala Chromium en la ruta nueva. La carpeta vieja
  `~/Library/Caches/ms-playwright` se puede borrar a mano si ningún otro proyecto la usa
  (`pnpm pwa:icons` aún la usa).

### Credenciales en el Llavero

Wise no guarda credenciales: inicias sesión en la ventana de Chrome.

Servicios `moneytor.bank-sync.bancochile` y `moneytor.bank-sync.falabella`, cuentas `rut` y
`password` (el RUT también es dato personal, por eso no queda en archivos). Se leen justo antes de
cada banco y se inyectan solo al entorno de ese proceso. Revisar (sin `-w`, no imprime el valor):

```bash
security find-generic-password -s moneytor.bank-sync.bancochile -a rut
```

Borrar: `security delete-generic-password -s moneytor.bank-sync.bancochile -a password` (o
`pnpm bank-sync:schedule uninstall --forget-credentials`). La primera vez macOS puede pedir permiso
para leer el Llavero sin terminal: elige «Permitir siempre».

### Notificaciones

La primera vez, permite las notificaciones de «Editor de Scripts» en Ajustes → Notificaciones.
Título: `moneytor · <banco>`.

| Situación | Mensaje | Sonido |
|---|---|---|
| Mi Pass (segundo factor) | Aprueba el ingreso en Mi Pass en tu celular (tienes 3 min). | sí |
| Paso manual | El banco pide un paso manual (tienes N min). | sí |
| Se escribió algo | Sincronizado: N nuevos · N transferencias · … Deshacer en Movimientos → Importar. | no |
| Ítems nuevos en revisión | N movimientos por revisar en la app (M nuevos). Ábrelos en /movimientos/por-revisar. Si no se pudo guardar en la base, queda «N movimientos nuevos en revisión. Detalle en `.bank-sync/logs/…`». | no |
| Diferencia de saldo nueva | Saldo distinto al del banco en N cuenta(s). Revisa Cuentas en moneytor. | no |
| Clave rechazada (`auth`) | Agenda pausada para este banco. | sí |
| Clave bloqueada (`blocked`) | Agenda pausada: desbloquéala y corre a mano. | sí |
| Segundo factor sin completar | Se reintenta en la próxima corrida. | no |
| Wise sin sesión (paso manual) | Inicia sesión en Wise en la ventana de Chrome (y resuelve la verificación si aparece). Tienes 3 min. | sí |
| Sesión de Wise vencida (`auth`) | La sesión de Wise expiró. No se pausa: en la próxima corrida inicia sesión en la ventana de Chrome. | no |
| Captcha (con ventana) | Resuelve el captcha en la ventana del navegador (tienes 3 min). | sí |
| Captcha (sin ventana) | Pásalo a con ventana (`install --headful <banco>`) o corre a mano con `--headful --save-session`. | no |
| Anti-bot (`antibot`, p. ej. Incapsula en Banco de Chile o 403 en Falabella) | El sitio bloqueó el acceso o entregó una página incompleta (posible anti-bot); se reintenta en la próxima corrida (sin pausa). | no |
| Mantención | Se reintenta en la próxima corrida. | no |
| Falla de red (`network`) | No se pudo cargar el sitio; se reintenta en la próxima corrida (sin pausa). | no |
| Corrida parcial (`partial`) | Sincronización parcial: no se encontró una cuenta enlazada (nombre). Sus movimientos no se sincronizaron. | sí |
| Timeout | La corrida superó 15 min y se cortó. | no |
| Otro error | Falló (código). Revisa el log. | no |
| Sin credenciales / Llavero bloqueado | Corre `install` / se reintenta en la próxima corrida. | no |
| Falta Chromium y la reinstalación falló (título `moneytor · bank-sync`) | Falta Chromium y no se pudo reinstalar solo. Corre pnpm bank-sync:schedule install en una terminal. | no |

Una corrida sin cambios no notifica.

### Mi Pass

Llega la notificación con sonido y tienes 3 minutos. Si no apruebas, la corrida termina con
`second_factor` y se reintenta en la próxima (sin pausa: no hubo clave rechazada).

### Pausa y reanudación

`auth` o `blocked` pausan el banco (en `.bank-sync/state.json`). Se reanuda con
`pnpm bank-sync:schedule resume <proveedor>`, con una corrida manual exitosa
(`pnpm bank-sync bancochile --email …` con salida 0, también en dry-run) o con `install` al guardar
credenciales nuevas de ese banco. `run-now` respeta la pausa. Nota: `auth` también cubre «No se pudo
confirmar el ingreso», así que la pausa es conservadora a propósito.

### Estado y logs

- `pnpm bank-sync:schedule status`: si está cargado en launchd, próxima corrida, si Chromium está presente y dónde, modo del navegador y última corrida por banco, pausas y si hay credenciales en el Llavero.
- `.bank-sync/logs/AAAA-MM-DD.log` (fecha `America/Santiago`, permisos 0600, 14 días; `--keep-days`). Cada línea pasa por el scrubber de secretos: la clave registrada se oculta; el RUT, los nombres y las glosas se ven completos.
- `.bank-sync/diagnostics/` se rota con el mismo `--keep-days` al inicio de cada corrida programada (solo carpetas `<proveedor>-AAAAMMDD-HHMMSS-<caso>`). Las corridas manuales no rotan.
- `launchd.out.log` y `launchd.err.log` se truncan si pasan de 1 MB.

### Probar

- `pnpm bank-sync:schedule run-now [--no-notify]`: corre el mismo wrapper que launchd, mostrando el log en la terminal.
- `pnpm bank-sync:schedule run-now --dry-run`: no lanza nada; muestra qué correría.
- `launchctl kickstart -k gui/$(id -u)/cl.moneytor.bank-sync`: corre exactamente como launchd, sin terminal.

### Lock

`.bank-sync/run.lock` (creado de forma atómica) lo toman el wrapper y también `pnpm bank-sync …`
manual, así que no se solapan. Un lock abandonado (PID muerto, más de 2 h o archivo corrupto) se
libera solo. Una corrida manual con el lock tomado sale con código 23.

### Mac dormido o apagado

Dormido: launchd corre al despertar. Apagado: no corre. Opcional, para que el Mac despierte antes
(paso manual, pide sudo; `pmset` admite **un solo** evento repetido de encendido):

```bash
sudo pmset repeat wakeorpoweron MTWRFSU 09:25:00   # activar
sudo pmset repeat cancel                           # quitar
```

### Cambio de versión de Node

El plist guarda la ruta absoluta de `node`. Si cambias de versión (nvm, fnm, volta), `status` avisa
con «ATENCIÓN: node no existe…» y hay que volver a correr `install`.

### Desinstalar

`pnpm bank-sync:schedule uninstall [--forget-credentials]`. Quita el agente, el plist,
`.bank-sync/schedule.json`, `state.json` y el lock. Se conservan `.bank-sync/logs/` y
`.bank-sync/sessions/` (también las usan las corridas manuales) y, sin `--forget-credentials`, el
Llavero. Al terminar imprime qué quedó.

### Errores frecuentes

- «Faltan credenciales en el Llavero»: corre `pnpm bank-sync:schedule install` en una terminal.
- «No se pudo leer el Llavero (¿está bloqueado?)»: el Mac tenía el Llavero cerrado (sesión bloqueada); se reintenta en la próxima corrida.
- «Hay otra corrida de bank-sync en curso»: espera a que termine; si no hay ninguna, borra `.bank-sync/run.lock`.
- «Falta Chromium para Playwright»: la agenda lo reinstala sola; en corridas manuales usa `PLAYWRIGHT_BROWSERS_PATH=~/.bank-sync/ms-playwright pnpm exec playwright install chromium` o `pnpm bank-sync:schedule install`. Si la reinstalación automática falla (sin red, sin disco), revisa el log del día y corre `install` en una terminal.
- «launchctl bootstrap falló»: revisa que el repo no esté en una carpeta protegida y que `status` no muestre un servicio ya cargado.

## Agregar un proveedor

El contrato está en `scripts/bank-sync/core/provider.ts`. El motor (`planSync`, categorización, fx y texto) vive en `src/lib/sync-engine/` (lo comparten la CLI y el importador web); `scripts/bank-sync/core/{engine,categorize,fx,text}.ts` son re-exports.

1. Crea `scripts/bank-sync/providers/<id>/index.ts` que exporte `create<X>Provider(): BankProvider` (una instancia nueva por corrida; puede guardar estado de sesión en su closure). Implementa `login`, `listAccounts` y `fetchMovements`, y declara `params` (flag, env, secreto, obligatorio, prompt). El core los resuelve y los agrega a `--help`.
2. Pon los normalizadores **puros** en `providers/<id>/parse.ts`, con tests (`*.test.ts`, que `pnpm test` ejecuta solo) y fixtures **con valores inventados** en `providers/<id>/fixtures/`.
3. En `core/registry.ts`, reemplaza el `null` de tu proveedor (cada entrada está separada por un comentario para evitar conflictos de merge entre PR paralelos).
4. Reglas: `externalId` estable entre corridas (id del banco o hash de fecha|monto|glosa|índice del día); `amountMinor` `bigint` positivo en unidades menores; la compra en cuotas con el monto total en la cuota 1; nunca el número de cuenta completo en `ExternalAccount.ref`.
5. Helpers del core: `ctx.browser()` (Playwright perezoso, locale es-CL), `ctx.waitForHuman()` (2FA con timeout), `ctx.humanPause()`, `ctx.capture.save()` (oculta secretos antes de escribir), `ctx.secret()` y `BankSyncError` con código (`auth`, `blocked`, `second_factor`, `captcha`, `maintenance`, `provider`, …).
6. Para probar el motor con tu capa de navegación simulada, `runSync(options, provider)` se exporta desde `core/run.ts`.
7. Opcional: implementa `balances?()` para informar el saldo real que el proveedor ya vio (ver [Saldos y conciliación](#saldos-y-conciliación)); no navegues de más para obtenerlo.
8. Reglas de código en `scripts/`: imports relativos con extensión `.ts`, `import type` para tipos, sin `enum`, sin `@/…`, sin `server-only` ni `src/server/*`, sin `0n` (usa `BigInt(0)`), sin `import.meta` ni top-level await.

## Banco Falabella

<!-- sección de BS-2 -->
Cubre la **cuenta corriente o vista (CLP)** y las **tarjetas CMR (CLP)**. El sitio cifra sus APIs,
así que el proveedor abre el navegador (Playwright) y lee lo que muestra la pantalla. No cubre la
porción internacional en USD, inversiones, créditos ni seguros. Es de solo lectura: nunca transfiere
ni paga (no hace clic en "Transferir", "Pagar", "Avances y Créditos" ni "Cerrar sesión").

```bash
pnpm bank-sync falabella --email tu@email.com [--rut 12345678-9] [--password …]
```

| Parámetro | Variable | Descripción |
|---|---|---|
| `--rut` | `FALABELLA_RUT` | RUT del titular, con o sin puntos y guion. Se valida el dígito verificador antes de abrir el navegador. |
| `--password` | `FALABELLA_PASSWORD` | Clave internet (secreto; se pide oculta si falta). |

Requisito: Chromium en `~/.bank-sync/ms-playwright` (`pnpm bank-sync:schedule install` lo instala si falta; ver «Navegador (Chromium)»).

### Primera corrida real (dry-run)

Un solo login, con `--link` incluido:

```bash
PLAYWRIGHT_BROWSERS_PATH=~/.bank-sync/ms-playwright pnpm exec playwright install chromium    # una vez
export FALABELLA_RUT=12345678-9           # o pásalo con --rut
pnpm bank-sync falabella --email tu@email.com --headful --link --capture .bank-sync/captures --from 2026-10-01
```

La clave se pide oculta. `--link` guarda los enlaces de cuentas aunque no haya `--commit`. Revisa la
tabla; si algo se ve mal, revisa las capturas en `.bank-sync/captures/falabella-<fecha>/`;
si hay que compartir algo, comparte solo la estructura con valores enmascarados. Recién después corre con `--commit`.

### Mantención, anti-bot y página degradada

Tras cargar el home, el proveedor espera hasta 15 s a que aparezca «Mi Cuenta». Si no aparece:

- 403/429 o una página de bloqueo/WAF (p. ej. «¡Oops, tuvimos un problema», «Access Denied») → `antibot` (15).
- HTTP 5xx, o un aviso de mantención como contenido principal (título, encabezado visible o página
  corta) → `maintenance` (14).
- Cualquier otra cosa es una página degradada → `antibot` (15). Falabella a veces entrega, tras varias
  visitas seguidas, una página sin el formulario de login; también se reporta así si «Mi Cuenta», el
  campo RUT, «Clave internet» o «Ingresar» no aparecen (timeout) **antes** de enviar la clave.

En todos los casos **no se envió la clave**. Un texto suelto con «mantención» en una página normal ya
no se reporta como mantención. `antibot` no pausa la agenda y se reintenta en la próxima corrida
(`blocked` queda reservado a «clave bloqueada»). No se reintenta el envío de la clave (máximo un login
por corrida); los timeouts posteriores al envío conservan su clasificación.

**Diagnósticos.** En esos fallos previos al envío se guarda siempre (sin `--capture`) una carpeta
`.bank-sync/diagnostics/falabella-<fecha>-<caso>/` con `meta.json`, `page.txt` (texto visible, sin enmascarar)
y `screenshot.png` del home antes de tipear nada (solo cuando falla la clasificación del home; permisos
0600/0700). Nunca HTML, cookies, storage, headers, tokens ni la query de la URL. Revísalos antes de
compartir (contienen datos personales) y nunca adjuntes la captura en issues o PRs.

### Popups después del login

Banco Falabella muestra popups de marketing (`<app-marketing>` con `#background-shadow`) que tapan los clics.
`<app-marketing>` también es la sección inline «MIS OFERTAS» del home, que no tapa nada: solo se intenta cerrar un
aviso que **bloquea** (backdrop visible, un elemento `position:fixed` que cubre ≥25 % de la pantalla o `aria-modal`).
Si un clic en un producto falla, se reintenta cerrando cualquier aviso visible. El script nunca clica tarjetas de
ofertas («pre aprobado»).
El proveedor los cierra solo antes de cada paso: botón de cerrar, clic afuera (en el fondo) y Escape, esperando hasta
~5 s. Si el popup sigue ahí, avisa (una sola vez por corrida) y continúa; si algo falla, corre con `--headful` y ciérralo a mano.
«Mostrar otros productos» es opcional: si no se puede abrir, se avisa y se sigue con los productos visibles.
Los selectores y tiempos están en `providers/falabella/selectors.ts` (`overlay`). Prueba opcional con navegador
(no la corre `pnpm test`): `pnpm exec tsx scripts/bank-sync/providers/falabella/overlay.playwright.ts`.

### Segundo factor, captcha y errores de acceso

- Sin `--headful`, si el banco pide segundo factor o captcha, termina con un mensaje que pide
  `--headful`. Con `--headful` espera hasta 3 minutos a que lo completes en el navegador.
- RUT o clave inválidos, o clave bloqueada: mensaje claro y **sin reintentos** (máximo 1 intento de
  login por corrida, para no bloquear la clave).
- **Anti-bot:** el sitio responde 403 («¡Oops, tuvimos un problema! No pudimos conectarnos a nuestro
  sitio») a Chromium sin ventana, así que el botón «Mi Cuenta» nunca aparece. El proveedor lo detecta
  y termina con `antibot` (salida 15) y un mensaje claro en vez de un timeout. **Corre con
  `--headful`**; la agenda ya lo hace por defecto (ver «Corridas programadas»). No se usa ninguna
  técnica de evasión. `antibot` no pausa la agenda (no es un problema de la clave).
- Con `--save-session`, Falabella intenta reutilizar la sesión guardada también en headless
  (por confirmar con el sitio real): navega a `https://web2.bancofalabella.cl/web-clientes/techbank-client`
  (host observado tras el login) y, si el banco la reconoce, no ingresa la clave; si no, hace el login normal
  (1 intento). Solo cuenta como sesión vigente con la ruta del área de clientes, sin el formulario de login y con al
  menos un producto visible (o, al agotar los 20 s de espera, con el área de clientes reconocible por sus
  marcadores). El clic en «Mi Cuenta» solo se hace con `--connect`, no con sesiones guardadas. Si no la reconoce, el log dice el motivo y se guarda el
  diagnóstico `sesion-no-reconocida` (texto, sin captura; su meta incluye `clientAreaMarkers` y `viaMiCuenta`).
  Si la verificación termina en una página de error de Chrome (`chromewebdata/`) o en un error
  de red, se reintenta **solo la navegación** una vez (pausa de 3–6 s). Si sigue fallando, termina con
  `network` (16) sin ingresar la clave.
  Con la agenda (09:30 y 21:00) la sesión guardada tiene ~12 h y lo esperable es que el banco ya la
  haya caducado y no sirva; el log indica la antigüedad del archivo y la ruta donde quedó la
  verificación. La reutilización sigue por confirmar.

### Saldo

Texto del home leído en la misma visita que los productos: «Saldo contable» de la cuenta corriente y «Cupo utilizado» de la CMR (ver [Saldos y conciliación](#saldos-y-conciliación)).

### Cómo se leen los movimientos

- **Cuenta corriente:** mes a mes (`MM/YYYY` y "Mes en curso"; el sitio solo muestra 12 meses atrás).
- **CMR:** "Últimos movimientos" más las facturaciones que cubren el rango.
- **CMR, fechas de facturación:** antes de elegir los estados de cuenta se espera a que el select de fechas
  termine de llenarse (lista igual durante 1,5 s, tope 15 s; una sola fecha no cuenta como lista completa y se
  avisa si queda así). El log muestra cuántas fechas hay y cuáles se leen.
- **CMR, estados de cuenta facturados:** se recorren **todas las páginas** (20 filas cada una) con «avanzar» hasta
  que se deshabilita; antes de leer un estado de cuenta se espera a que cargue (página 1 con filas, o vacío probado
  por la cabecera «Monto facturado $0» o un aviso «sin movimientos»; tope 30 s). Si hay que cambiar de fecha y el
  paginador no está en la 1, se vuelve a abrir la CMR (sin volver a ingresar la clave).
  El log muestra `CMR <fecha> (<tarjeta>): N página(s), M fila(s)`.
- Los pagos a la tarjeta (montos negativos) entran como ingreso en la CMR; el motor los empareja
  como transferencia con "Transf para Pago Tarjeta CMR" de la cuenta corriente.
- Las compras en cuotas se registran completas en la fecha de compra (D6); las cuotas siguientes se omiten.
- Las compras del adicional llevan "(ADICIONAL)" en la glosa.
- Los pendientes de confirmación solo entran con `--include-pending` (con la fecha de hoy; pueden
  duplicarse cuando el banco los confirme).

#### Paginación de la CMR

- Solo **clics de UI** sobre «avanzar»; el estado (número de página, botones habilitados), las tablas y la cabecera
  se leen del DOM renderizado en una sola lectura. No se usan APIs internas, cookies ni storage.
- Condición de avance tras cada clic: el número de página sube exactamente 1, la tabla es distinta de la anterior y
  trae al menos 1 fila, y la lectura atómica queda estable 1,5 s y 3 lecturas (ventana de 30 s). El tope es de 30
  páginas por estado de cuenta.
- Un **reintento de clic** por página, solo si la lectura posterior muestra que el clic no tuvo efecto (misma página y
  misma tabla). Si se ve un cambio a medias se espera otra ventana sin clicar.
- Una **recuperación** por estado de cuenta: ante fallas recuperables se reabre la CMR (sin volver a ingresar la
  clave) y se relee el estado de cuenta desde cero.
- Si algo no cuadra (la página no avanza, el banco repite una página ya leída, se llega al tope, la lectura no
  empieza en la página 1, hay más de un paginador, el número no es legible o el estado de cuenta no terminó de
  cargar) se aborta con `provider` (20) y se guarda el diagnóstico `cmr-paginacion` o `cmr-estado-sin-cargar`. Un
  aborto **no importa nada** de Falabella en esa corrida, para no dejar un estado de cuenta a medias.
- **0 filas:** un estado de cuenta leído sin filas es error `provider` (20) salvo que la cabecera de esa fecha
  muestre monto facturado ≤ 0 o el banco muestre un aviso de estado vacío; se guarda `cmr-estado-sin-cargar`.
- Diagnóstico: `page.txt` con texto visible del paginador, del aviso del banco, de las tablas y de la sección, más
  las respuestas `/movement-cc/` (solo status y ruta); `section.html` con el HTML saneado (sin estilos, truncado a
  50.000 caracteres). El meta incluye `phase`, `attempts`, `observed*`, `summary*` y `retriedClick`.
- Si no se encuentra el paginador se asume una sola página; si esa página trae 20 filas o más se avisa
  («no se encontró el paginador… podrían faltar filas») sin fallar.

La CMR lee «Últimos movimientos» más todos los estados de cuenta facturados cuyo periodo se cruza con el rango y,
**siempre**, el más reciente (aunque su fecha de facturación quede fuera del rango: las compras recientes pueden
estar solo ahí). Los duplicados entre vistas se descartan por id dentro del proveedor.

**Hueco de la CMR:** a veces el ciclo ya cerró pero el estado de cuenta aún no se publica, así que ninguna vista
del banco muestra esos días. Si el estado de cuenta más reciente termina antes del primer día de «Últimos
movimientos» menos 1 y ese hueco se cruza con el rango, se avisa («el banco no muestra movimientos entre DD-MM y
DD-MM (estado de cuenta aún no publicado)…») y el aviso va en `summary.warnings` del evento `result`. **No** cambia
el código de salida ni marca `partial` (no es un error tuyo ni del script) y la agenda no notifica por él. Las
compras se leerán cuando Falabella publique el estado de cuenta; las ya sincronizadas siguen en moneytor.

**CMR vacía o con fallo de carga:** si el componente de la CMR cargó completo pero no hay tablas, se avisa sin
fallar (`summary.warnings`) y se guarda el diagnóstico `cmr-sin-movimientos`. Si no cargó (falta el componente o
las pestañas, o hay texto de error), se guarda `cmr-fallo-de-carga` y se reintenta **solo la navegación** una vez;
si sigue igual, termina con `provider` (20). Nunca se reintenta el login.

### Identificadores

El banco no entrega ids: se usa un hash estable. Cuenta: fecha y hora, monto, glosa y saldo. CMR:
fecha, glosa, monto total, número de cuotas, persona e índice entre iguales del día.

Las tablas o páginas **idénticas** (mismos encabezados y filas, en orden) dentro de una misma lectura se
descartan (`mergeCmrPages`) y se avisa en el log: releer una página daría índices de repetición nuevos y,
con ellos, `external_id` nuevos (duplicados). Nunca se descartan filas sueltas: dos compras iguales el mismo día
son reales. Las páginas de un estado de cuenta se concatenan en orden y el índice entre iguales se cuenta sobre el
estado de cuenta completo: dos compras idénticas en páginas distintas tienen ids distintos, iguales a los que daría
una sola tabla. Las filas de la página 1, que antes era lo único que se leía, conservan su id.

Las filas que la app marcó como duplicado (`duplicate_of`) cuentan como «ya existe» por `external_id` y no
son candidatas para enlazar ni convertir.

### Privacidad

La glosa, el RUT, el número de cuenta y los nombres se muestran completos en logs, tabla y capturas
(herramienta personal); la base guarda la glosa completa. Las capturas no se commitean.

### Si el banco cambia la página

Los selectores están en `scripts/bank-sync/providers/falabella/selectors.ts` (y los scripts de
página en `dom-scripts.ts`). Regenera las fixtures con `--capture` (ver `fixtures/SOURCE.md`).

### Navegación y detección de productos

- **Avisos emergentes:** si un aviso sigue visible después de intentar cerrarlo, se guarda una vez por corrida un
  diagnóstico en `.bank-sync/diagnostics/` con el texto del aviso y su estructura (selector, botones),
  sin captura de pantalla porque la página tiene la sesión iniciada. La corrida sigue igual. El meta incluye
  `fixedCover`, `ariaModal` y `closeCandidates` (`tag.clase` de posibles botones de cierre, sin texto).
- **Navegación:** las cargas del sitio (home y verificación de sesión) se reintentan **una vez** ante fallas
  transitorias (`net::ERR_ABORTED`, `ERR_CONNECTION_RESET`, `ERR_HTTP_RESPONSE_CODE_FAILURE`, timeouts, HTTP 5xx) con una pausa de 2–4 s. Si
  falla de nuevo se clasifica por el último estado HTTP del documento principal: 403/429 → `antibot` (15),
  5xx → `maintenance` (14), otro o desconocido → `network` (16); nunca «inesperado». Nunca se reintenta el envío de la clave
  (máximo 1 intento de login por corrida). Si la sesión guardada no sirvió, se vacían las cookies de ese contexto
  (no las de tu Chrome con `--connect`) antes del login, para que una redirección por cookies vencidas no aborte
  la navegación. La verificación de sesión espera como máximo 15 s.
- **Productos:** después del login el home carga por partes. `listAccounts` espera red quieta (acotado), cierra
  popups, abre «Mostrar otros productos» si está y sondea los links de producto hasta que la lista no cambie por
  ~2 s (tope ~15 s). Los tiempos están en `selectors.ts` (`timeouts.productsSettle`, `productsStableMs`).
- **Cuentas esperadas (todos los proveedores):** si una cuenta ya **enlazada** no aparece en el banco, la corrida
  avisa con «No se encontró «…», que está enlazada: sus movimientos no se sincronizaron en esta corrida», escribe
  igual lo encontrado y termina con `partial` (salida 24). Una cuenta no enlazada que falta no avisa.

### Errores frecuentes

- "El botón Ingresar no se habilitó": revisa el formato del RUT.
- "No se pudo confirmar el ingreso": corre con `--headful --capture .bank-sync/captures`.
- "Falta Chromium para Playwright": `pnpm exec playwright install chromium`.
- "La CMR no cargó sus movimientos ni tras reintentar la navegación una vez": revisa el diagnóstico
  `cmr-fallo-de-carga` en `.bank-sync/diagnostics/` y corre con `--headful --capture`.
- "No se pudo leer el estado de cuenta … de la CMR": revisa `cmr-paginacion` o `cmr-estado-sin-cargar` en
  `.bank-sync/diagnostics/` y corre con `--headful --capture`.
- "…se leyó con 0 filas y no hay señal de que esté vacío": revisa `cmr-estado-sin-cargar` en
  `.bank-sync/diagnostics/`.
- "Banco Falabella solo muestra 12 meses": el rango pedido es más antiguo que lo que expone el sitio.
- Si el modo sin ventana o `--headful` es bloqueado, usa `--connect` (ver «Conectarse a tu Chrome»).

## Banco de Chile

<!-- sección de BS-3 -->
Usa **Playwright solo para el login** (Auth0 con Incapsula) y, una vez dentro, llama la **API JSON
interna del portal** desde la misma sesión del navegador (sin leer pantallas).

```bash
pnpm bank-sync bancochile --email tu@email.com [--rut 12345678-9] [--headful] [--from …] [--to …] [--capture .bank-sync/captures] [--save-session] [--commit]
```

| Parámetro | Variable | Descripción |
|---|---|---|
| `--rut` | `BANCOCHILE_RUT` | RUT del titular, con o sin puntos y guion. Se normaliza y se valida el dígito verificador antes de abrir el navegador. |
| `--password` | `BANCOCHILE_PASSWORD` | Clave de internet (secreto; se pide oculta si falta). |

Requisito: `PLAYWRIGHT_BROWSERS_PATH=~/.bank-sync/ms-playwright pnpm exec playwright install chromium`.

### Qué se importa

- **Cuenta corriente** CLP: `bancochile:cc:<últimos 4>`. La cartola se baja en ventanas de 45 días, con paginación.
- **Tarjetas de crédito**: cada tarjeta son **dos cuentas**, nacional CLP (`bancochile:tc:<últimos 4>:CLP`) e
  internacional USD (`bancochile:tc:<últimos 4>:USD`). Se leen los movimientos no facturados más los estados de
  cuenta de los periodos de facturación que cruzan el rango.
- **No se importan** la línea de crédito (`LCD`) ni los seguros (D-1).
- **Saldo:** `saldoDisponible` de la cartola de la cuenta corriente; tarjetas pendientes (no se visita la página de saldos).

### Decisiones

- **No facturados = registrados (D-2).** El portal no distingue pendientes de autorización, así que se
  importan como `posted` y aparecen sin `--include-pending`.
- **Id de tarjeta sin glosa (D-3).** Las compras no traen un id estable (`idMovimiento` e `idComprobante` cambian en
  cada consulta). El id es un hash de origen (NAC/INT), fecha, sentido, monto absoluto y total de cuotas. Se excluye la
  glosa porque puede diferir entre no facturado y facturado, y el motor solo enlaza con movimientos sin `external_id`.
  Las compras idénticas del mismo día reciben un ordinal (`:2`, `:3`…).
- **Id de cuenta corriente (D-4).** Se usa el `id` del banco sin el número de cuenta (`cc:<fecha hora:monto:tipo:n>`).
- **Contraparte (D-5).** De `detalleGlosa` se toma `Nombre Origen/Destino` y se agrega a la glosa. Así `WISE CHILE SPA`
  queda visible para emparejar con Wise (BS-4) como transferencia.
- **Moneda de origen (D-6).** Si la compra fue en otra moneda que la de la cuenta, el monto original se agrega a la glosa.
- **Cuotas (D-7).** Las filas facturadas del grupo `cuotas` (cuota 2 o posterior de compras anteriores) se informan con
  `installments` y el motor las omite (`skip:installment`).
- **Zona horaria (D-9).** Las fechas del banco se interpretan en `America/Santiago`.

### Riesgos conocidos

- Se asume que el monto de la cuota 1 es el **monto total** de la compra; verifícalo con la primera captura real.
- Si el banco cambia monto o fecha al facturar, el id cambia y habría un duplicado: revisa el plan antes de `--commit`.
- Las compras idénticas el mismo día dependen del ordinal.
- La paginación de la cartola no está verificada con más de 100 movimientos.
- Los textos de error del login (clave bloqueada, Mi Pass, mantención) son heurísticos.
- `tipoTarjeta` y `nombreTitular` de los bodies de tarjeta se derivan del nombre del producto.

### Primera corrida real

```bash
PLAYWRIGHT_BROWSERS_PATH=~/.bank-sync/ms-playwright pnpm exec playwright install chromium   # una vez
export BANCOCHILE_RUT=12.345.678-9      # tu RUT; la clave la pide oculta
pnpm bank-sync bancochile --email tu@email.com --headful --link --capture .bank-sync/captures
```

Un solo login: enlaza las cuentas con `--link` y en la misma corrida baja los últimos 30 días en modo ensayo (sin
`--commit`). Revisa la tabla y las capturas en `.bank-sync/captures/bancochile-*` (contienen datos personales; si hay que
compartir algo, comparte solo la estructura con valores enmascarados) antes de usar `--commit`.

### Errores frecuentes

- **RUT inválido**: error de configuración; no se abre el navegador.
- **Credenciales rechazadas**: no se reintenta, para no bloquear la clave.
- **Clave bloqueada**: desbloquéala en el banco.
- **Mi Pass u otro segundo factor**: el script espera hasta 3 minutos a que lo apruebes.
- **Captcha**: con `--headful` (y en la agenda, que lo usa por defecto) esperas hasta 3 minutos a resolverlo en la ventana; sin ventana termina con `captcha` (salida 13). Si `--headful` es bloqueado, usa `--connect` (ver «Conectarse a tu Chrome»).
- **Bloqueo Incapsula** (`antibot`, salida 15): la página de «Request unsuccessful» o el iframe de Incapsula sin captcha. No se reintenta en la corrida ni se pausa la agenda; prueba más tarde o usa `--connect`. Sin técnicas de evasión.
- **Mantención**: intenta más tarde.
- **Sesión expirada**: borra `.bank-sync/sessions/bancochile.json`.
- **HTTP 429**: detente y vuelve a intentar más tarde.
- **HTTP 502/503/504 o falla de red en una consulta tras el login**: se reintenta hasta 2 veces (esperas de 3 s y
  8 s, registradas en el log). Solo se reintentan consultas de lectura con la sesión ya iniciada; el login nunca se
  reintenta. Si sigue fallando, termina con `network` (salida 16): «Banco de Chile tuvo un error temporal (HTTP 502)
  en datos del cliente; se reintentará en la próxima corrida». La agenda no se pausa. 401/403/429 no se reintentan.

## Wise

<!-- sección de BS-4 -->
Tiene dos modos. El **modo navegador** (`--mode browser`, por defecto) lee los movimientos desde
wise.com con una sesión que inicias tú. El **modo API** (`--mode api`) usa la API oficial con un
token personal.

El navegador es el modo por defecto porque la documentación de Wise indica que un token personal
no puede leer extractos en perfiles de la UE o el Reino Unido. El modo API queda para perfiles de
EE. UU., Canadá, Australia, Nueva Zelanda, Singapur y Malasia.

### Modo navegador (por defecto)

No hay credenciales por parámetro: el login es la sesión del navegador. Wise inicia sesión con
Google, passkey o contraseña más OTP, y el script no automatiza nada de eso: tú inicias sesión a
mano en la ventana de Chromium.

Recomendado: usa `--connect` (ver [Conectarse a tu Chrome](#conectarse-a-tu-chrome-recomendado-para-wise)),
porque el Turnstile de Cloudflare suele bloquear el Chromium de Playwright. El flujo con
`--headful --save-session` sigue disponible como alternativa.

**Primera corrida:**

```bash
PLAYWRIGHT_BROWSERS_PATH=~/.bank-sync/ms-playwright pnpm exec playwright install chromium   # una sola vez
pnpm bank-sync wise --email tu@email.com --headful --save-session --link --capture .bank-sync/captures
```

Se abre Chromium; inicias sesión en Wise y el script sigue solo al llegar a tu inicio (espera hasta
5 minutos). Con `--link` enlazas `Wise EUR`, `Wise CLP`, etc. a tus cuentas. Es un ensayo (dry-run):
revisa la tabla y las capturas.

**Siguientes corridas:**

```bash
pnpm bank-sync wise --email tu@email.com
```

Corre headless y reutiliza `.bank-sync/sessions/wise.json`. Si la sesión expiró, el script pide
repetir con `--connect` (tu Chrome con la sesión de Wise abierta) o con `--headful --save-session`.
Después de revisar la tabla, agrega `--commit`.

**Con `--launch-chrome` (agendable).** El script abre tu Google Chrome con el perfil dedicado `~/.bank-sync/chrome-launch/wise`, sin credenciales ni login automático. Primer login y enlace de cuentas (dry-run):

```bash
pnpm bank-sync wise --email tu@email.com --launch-chrome --link
```

Si no hay sesión, el script avisa y espera hasta 3 minutos a que inicies sesión (y resuelvas la verificación de Cloudflare si aparece) en esa ventana; si no llegas, sale con código 12 (`second_factor`). No se escribe nada en la página ni se interactúa con Turnstile. Si la sesión vence a mitad de la corrida, sale con `auth` y la agenda no pausa a Wise. Con `--mode api`, `--launch-chrome` se ignora.

**Cómo se leen los datos:**

- **Balances, en este orden:** (1) la respuesta de la API de balances (`v4/balances`) si la página la
  vuelve a pedir al abrir `wise.com/home` (hoy ya no lo hace; la llamada directa exige un bearer que
  la web no envía y no se intenta); (2) el JSON que `/home` trae renderizado en el servidor
  (`script#__NEXT_DATA__` → `props.pageProps.launchpadData`, componentes `MULTI_CURRENCY_ACCOUNT`):
  cuenta principal (`productType` `MAIN`) y jars (`SAVINGS`, nombre en `body.title`), con el id del
  balance en `urn:wise:balances:<id>` y la moneda en `trackingName` (`Currencies - EUR`). El saldo sale
  del texto del ítem solo si el formato es inequívoco (`1.234,56 EUR`, `€1,234.56`, `1 234,56 €`,
  negativos); si no, queda sin saldo. Es contenido de la página: no se leen cookies, storage ni
  tokens, y no se guarda nada del JSON salvo lo anterior. Los ids externos (`wise:<clave>:<moneda>` y
  `wise:<clave>:<moneda>:<jar>`) son los mismos que con la API. (3) Si ninguna fuente sirve, se
  deducen de las actividades (con aviso). Con `--capture`, si el JSON de `/home` no calza se guarda
  `launchpad-shape.json` con solo claves y tipos (sin valores) para ajustar el parser.
  Si no llegan, se usan las monedas de los movimientos (con aviso) y los **jars
  deducidos** de `shortTitle` de las actividades, incluidos los movimientos internos («A **EUR Bote**»), que se ofrecen en `--link`.
  Con `--capture`, `gateway-paths.json` agrupa por fase (`byPhase.home`, `activities`, `details`) todas
  las llamadas `xhr`/`fetch` a wise.com, para encontrar la ruta real de los balances.
- Los movimientos: el script hace `page.goto` a `wise.com/all-transactions?from=…&to=…` por ventana
  mensual (si una ventana llega a 50 actividades se parte en semanas y luego en días) y captura la
  respuesta que la propia página recibe de `activities/list`, sin leer ni guardar tokens.
- **Detalle:** se abre `wise.com/transactions/activities/by-resource/TRANSFER/<id>` solo para los
  envíos salientes y las cargas del rango que no estén canceladas. La lectura es secuencial, con
  pausas, un tope de 40 páginas, una sola vez por recurso en cada corrida y sin leer tokens (se
  capturan las respuestas `activities/{id}/details`, `v3 transfers`, `v3 quotes` y `v2 accounts`).
  Se espera la respuesta `activities/{id}/details` de cada envío (45 s, 1 reintento). Esa respuesta
  combinada trae `transfer`, `quotes` y `accounts`. Un detalle vacío no cuenta como leído.

**Qué se importa y decisiones:**

- **Cuentas:**
  - una por balance `STANDARD` (`wise:<clave>:<moneda>`, `Wise EUR`) y una por jar `SAVINGS`
    (`wise:<clave>:<moneda>:<jar>`, `Wise EUR Bote`);
  - la `<clave>` son 8 caracteres derivados del perfil (sha1). El id del perfil no aparece, y los dos
    modos comparten la referencia.
- La fecha se toma de `finishedOn` (o `visibleOn`) según `APP_TIME_ZONE`. Se pide un día de margen a
  cada lado y lo que cae fuera del rango se descarta.
- Estados: los cancelados no se importan; los pendientes solo con `--include-pending`.

#### Saldo

En modo navegador, `amount` de cada balance de `v4/balances`; con el aviso de balances no leídos no hay saldo. Los destinatarios no informan saldo (ver [Saldos y conciliación](#saldos-y-conciliación)).

#### Envío puente

Un envío pagado con transferencia desde tu banco (p. ej. Banco de Chile → Wise → Santander) no toca tu
saldo de Wise. Lo que se importa es:

- una cuenta **destinatario** `wise:recipient:<últimos4>:<moneda>` («BANCO SANTANDER S.A. ··4242»);
- un ingreso por el monto que llegó (`+1.000 EUR`).

Con el `TRASPASO A:WISE CHILE SPA −1.200.000` de Banco de Chile, el motor arma una transferencia
CLP→EUR. El emparejamiento es **exacto**: Wise informa `1.200.000 CLP` como `counterAmount` del
ingreso de `1.000 EUR`. El `counterAmount` es el **monto pagado** (`invoiceAmount`; si falta,
`sourceAmount + feeAmount`; si falta, el monto secundario de la lista) y la glosa queda
`TRANSFERENCIA WISE - 1.200.000 CLP - COMISION WISE 12.000 CLP` (la comisión no es un movimiento
aparte: ya está dentro de lo pagado en tu banco). La banda de tipo de cambio (1.200 CLP/EUR) queda como respaldo. Cómo se decide si fue puente o pago con saldo, en
orden:

1. el medio de pago del detalle (`payInMethod`; además `funding: "POST"` en el quote es puente);
2. si no hay balance en la moneda de origen, es puente;
3. el medio preferido del quote;
4. si nada de lo anterior decide, saldo.

#### Enlazar el destinatario a «Santander EUR»

Primero crea en moneytor la cuenta «Santander EUR» (banco, EUR). Corre
`pnpm bank-sync wise --email … --link` y, cuando pregunte por «BANCO SANTANDER S.A. ··4242», elige el
número de «Santander EUR» (o `c` para crearla ahí mismo). Se puede reenlazar con `--relink`.

Solo se ofrecen **destinatarios propios**. Se usa `ownedByCustomer` del destinatario (Wise); si
falta, se compara su nombre con el del titular (leído de la respuesta de perfil de wise.com). Si no se puede saber, se ofrece igual con un aviso. Los envíos a terceros no
crean cuenta destinatario: pagados con saldo son un gasto del balance; como puente no se importan
desde Wise (el gasto ya está en tu banco).

#### Envío a una cuenta propia que ya sincroniza su banco

El destinatario puede tener dos enlaces: `wise:recipient:…` y el del banco o import
(`santander-es:cc:…`). Antes de crear, la pata `:target` busca la llegada en esa cuenta (monto exacto
en la moneda destino, ±3 días, ingreso o pata `in`, con `external_id` y no creada por Wise):

- ingreso → adoptado (`link:existing`, sin escribir);
- pata `in` de una transferencia → `skip:existing`;
- nada → `create`, y si calza con el traspaso de tu banco, el paso 6 lo convierte en transferencia;
- varias → `review`.

Decisión: se mantiene el enlace `wise:recipient:…`, sin marca «solo emparejar», sin migración y sin
acción del usuario. Con la búsqueda previa el destinatario ya empareja primero y crea solo si no hay
llegada; quitar el enlace exigiría intervención manual y rompería el caso «Wise primero» (Wise deja la
llegada y convierte el traspaso antes de subir el `.xls`), y la marca exigiría una migración.

Limitación: si el banco descuenta comisión al recibir (montos distintos), no se empareja y se crea el
ingreso.

#### Otros casos

- **Envío sin detalle:** si no se pudo leer el detalle de un envío entre monedas y hay exactamente un
  destinatario propio conocido en esa moneda (leído de otro envío) y no hay balance Wise en la moneda
  pagada, se asigna a ese destinatario con el monto pagado como `counterAmount` (se avisa como
  deducido). Si no, queda en `review` con el motivo «Sin detalle de Wise…» en la cuenta Wise, o, si no
  hay cuenta, solo en la lista. Al final de la corrida aparece «Wise: actividades que no se importaron
  automáticamente…» con fecha, montos y motivo (se omiten cancelados y fuera de rango).
  Los envíos de la misma moneda sin detalle siguen siendo un egreso del balance.
- **Envío pagado con saldo:** egreso en el balance de origen. Si el destinatario está enlazado, se
  importa también su ingreso y queda como transferencia; con comisión en la misma moneda, la comisión
  va aparte como gasto (`COMISION WISE TRANSFERENCIA`).
- **Carga completada:** ingreso en el balance o jar de destino (`CARGA DE SALDO WISE A EUR BOTE -
  550.000 CLP`), que se empareja con el traspaso de tu banco chileno.
- **Conversiones entre balances:** transferencia con el mismo id en las dos patas.
- **Movimientos internos con jars** (`BALANCE_TRANSACTION`, `type INTERBALANCE`): transferencia con el
  mismo id (`BALANCE_TRANSACTION:<id>`) en las dos patas; la dirección sale del prefijo del título
  (`A`/`De`) y el jar de su nombre. Si el nombre no calza y hay un solo jar en la moneda, se asigna a
  ese jar con aviso; si no, queda en `review` en el saldo principal. Lo ya importado da `skip:existing`.
- **Lista por jar (#24):** la lista global no dice de qué balance salió cada actividad, y los jars pueden
  enviar dinero. Por cada jar con id de balance se abre `/all-transactions?balance=<id>` y se lee la
  respuesta que la página recibe (sin tocar requests, headers ni storage). Una actividad (no interbalance
  ni de saldo remunerado) que aparece en la lista de exactamente un jar se asigna a ese jar, antes que al
  saldo principal. La lista del jar trae solo las 50 más recientes (sin cursor): si no alcanza el inicio
  del rango, se avisa que lo anterior podría quedar en el saldo principal. La captura queda en
  `jar-activities-<id>.json`.
- **Ya guardado en otra cuenta (#24):** si un movimiento de Wise ya está guardado por bank-sync con el
  mismo id en otra cuenta Wise del lote (p. ej. un envío del jar guardado antes en el saldo principal), no
  se crea de nuevo: da `skip:existing` y se lista en «Ya guardados en otra cuenta». No se mueve nada:
  elimínalo o muévelo en la app y vuelve a correr.
- **Cargos del saldo remunerado** (`ACCRUAL_CHARGE`, `type BALANCE_ASSET_FEE`): gasto
  `COMISION SALDO REMUNERADO` (o ingreso `INTERESES SALDO REMUNERADO` con signo `+`) en el jar nombrado
  o en el saldo principal (ej. `0,07 EUR`); si no se sabe la cuenta o la dirección, queda en `review`
  con el motivo. La glosa no lleva «WISE» a propósito: así no se empareja como transferencia.
  Si el título nombra «Wise Assets» (el emisor del saldo remunerado, no un jar), va al jar único de esa
  moneda sin revisión y con una nota; con varios jars o ninguno queda en `review`.
- Lo que queda en `review` solo aparece en «En revisión»; la lista «actividades que no se importaron
  automáticamente» incluye únicamente lo que no generó movimiento (o se asignó con aviso).
- **Dirección no reconocible:** el listado final muestra tipo, recurso, icono, descripción, categoría,
  signo y título de cada actividad (salida local); el aviso agrupa por tipo.
- **Pagos con tarjeta:** egreso en el balance cobrado, con la moneda original en la glosa.
- **Cancelados:** no se importan. La devolución de una carga cancelada llega a tu banco como abono
  normal.
- **Ambigüedad conocida:** si el mismo día hay otro traspaso en CLP cuya tasa contra el monto en EUR
  también cae en la banda, ambos van a `review`. Se resuelve sola cuando la pata de Wise trae
  `counterAmount`. Acotar la banda en `rules.json`
  (`"fx": { "CLP/EUR": { "min": 1000, "max": 1300 } }`) sigue sirviendo si la pata de Wise ya estaba
  guardada.
- **`/home` lento:** si la página de inicio no carga a tiempo, la corrida no aborta: sigue con los
  balances que alcanzaron a llegar o, si no, con las monedas de los movimientos, y avisa. Solo una
  redirección a `/login` es error de sesión.
- Cambiar de modo después de haber importado con el otro puede **duplicar** movimientos, porque los
  ids externos son distintos.

**Privacidad:**

- las capturas enmascaran `title` y `shortTitle` (salvo los nombres de tus jars), nombres de
  destinatarios y titulares, emails, IBAN, números de cuenta y BIC;
- no guardan `note`, adjuntos ni direcciones;
- logs y tabla muestran nombres e IBAN sin enmascarar; el token y la firma SCA sí se ocultan;
- `gateway-paths.json` lista las rutas `/gateway/*` vistas y, por fase, las llamadas `xhr`/`fetch` a
  wise.com, con los ids reemplazados;
- la sesión queda en un archivo con permisos 0600 dentro de `.bank-sync/`.

**Primera corrida con el modo puente:**

```bash
pnpm bank-sync wise --email tu@email.com --headful --save-session --link --capture .bank-sync/captures
```

Revisa `balances.json`, `detail-NN.json` y `gateway-paths.json`. Si la forma real difiere, se ajusta
solo `providers/wise/web-details.ts`.

**Errores frecuentes:**

- **"Wise necesita una sesión iniciada"**: corre con `--connect` o con `--headful`.
- **Espera agotada** al iniciar sesión: vuelve a correr y completa el login antes de 5 minutos.
- **Sesión expirada (401)**: inicia sesión en tu Chrome y corre con `--connect` (o repite con
  `--headful --save-session`).
- **"no devolvió movimientos"**: puede haber cambiado la página; corre con `--headful --capture` y
  revisa la captura en `.bank-sync/captures/…`; si hay que compartir algo, comparte solo la estructura con valores enmascarados.
- **Aviso de tope de 50**: la ventana se parte sola; si un día solo ya llega a 50, pueden faltar
  movimientos de ese día.

### Modo API (`--mode api`)

Usa la **API oficial de Wise** con un token personal, sin navegador ni scraping. Baja los
balances multimoneda y sus extractos. El token se pide oculto solo en este modo.

```bash
pnpm bank-sync wise --mode api --email tu@email.com [--private-key ~/.wise/private.pem] [--profile personal|business]
```

| Parámetro | Variable | Descripción |
|---|---|---|
| `--mode` | `WISE_MODE` | `browser` (por defecto) o `api`. |
| `--token` | `WISE_API_TOKEN` | Solo `--mode api`. Token de API (secreto; se pide oculto si falta). |
| `--private-key` | `WISE_PRIVATE_KEY_PATH` | Solo `--mode api`. Clave privada RSA (PEM) para firmar la SCA. |
| `--profile` | `WISE_PROFILE` | Solo `--mode api`. `personal` (por defecto) o `business`. |

#### Crear el token

En Wise: "Tu cuenta → Conectar y administrar apps → Tokens de API" (ruta de la documentación
actual para cuentas business; en cuentas personales puede variar), con permiso de **solo lectura**
si Wise lo ofrece. Se muestra una sola vez. No lo pases como argumento: usa
`export WISE_API_TOKEN=…` o deja que el script lo pida.

**Advertencia:** la documentación actual de Wise dice que los tokens personales no pueden leer
extractos salvo en cuentas de EE. UU., Canadá, Australia, Nueva Zelanda, Singapur y Malasia. Si te
pasa (HTTP 403 sin SCA), el script lo explica y **no escribe nada**; la alternativa es exportar el
extracto desde Wise e importarlo en `/movimientos/importar`.

#### SCA (perfiles UE/UK y otros fuera de esa lista)

Para leer el extracto, Wise pide autenticación reforzada. Genera un par de claves **fuera del repo**
(el repo ignora `*.pem`):

```bash
mkdir -p ~/.wise && openssl genrsa -out ~/.wise/private.pem 2048 && chmod 600 ~/.wise/private.pem
openssl rsa -pubout -in ~/.wise/private.pem -out ~/.wise/public.pem
```

Sube `~/.wise/public.pem` en Wise ("Manage public keys", según la documentación antigua de Wise;
puede variar) y pasa `--private-key ~/.wise/private.pem`. Flujo: Wise responde 403 con un token de
un solo uso, el script lo firma (RSA PKCS#1 v1.5 + SHA-256, base64) y reintenta la misma petición.
Wise lo exige como máximo cada 90 días, así que a veces no aparece.

#### Saldo

El modo API no informa saldo (el modo navegador sí; ver arriba).

#### Qué se importa

- Un `ExternalAccount` por balance `STANDARD`: `wise:<clave>:<moneda>` (clave corta del perfil), tipo billetera. Los jars
  (`SAVINGS`) quedan fuera. Los ids de perfil con 9 o más dígitos los rechazaría el core.
- Movimientos registrados del extracto `COMPACT`, con la fecha local según `APP_TIME_ZONE` y montos
  exactos según los decimales de cada moneda. Los movimientos de monto 0 se omiten.

#### Decisiones

- **Comisiones** incluidas en el monto (lo que salió del balance) y detalladas en la glosa.
- **Conversiones** entre balances propios: una sola transferencia entre monedas (las dos patas
  comparten referencia; enlaza ambos balances con `--link`).
- **Cargas desde un banco**: ingreso con "CARGA DE SALDO DESDE …", que empareja con el cargo del
  banco si ambos se sincronizan en la misma corrida o lote (misma moneda y monto, ±3 días). Si el
  banco ya está cargado suelto, aplica la regla general ("Transferencias entre proveedores").
- **Tarjeta con conversión automática**: un solo gasto en el balance debitado, con el monto original
  y el tipo de cambio en la glosa.
- **Reembolsos** con id propio (`<ref>:REFUND:<fecha>`).

#### Primera corrida real

```bash
export WISE_API_TOKEN=…   # o deja que el script lo pida
pnpm bank-sync wise --mode api --email tu@email.com --link
pnpm bank-sync wise --mode api --email tu@email.com --private-key ~/.wise/private.pem --capture .bank-sync/captures
```

Revisa la tabla (dry-run). Si algo se ve mal, revisa las capturas en `.bank-sync/captures/…`; si hay que compartir algo, comparte solo la estructura con valores
enmascarados para ajustar el parser. Recién después usa `--commit`.

#### Errores frecuentes

- **401**: token vencido o copiado incompleto.
- **403 con SCA y sin clave**: el script imprime los comandos `openssl` y no escribe nada.
- **Firma rechazada**: la clave pública subida en Wise no corresponde a `--private-key`.
- **403 sin SCA**: limitación de Wise para tokens personales (ver advertencia).
- **429**: Wise limita las consultas; el script reintenta 3 veces con espera y luego se detiene.

Para pruebas locales existe `WISE_API_BASE_URL` (solo `http://127.0.0.1` o `http://localhost`) junto
con `providers/wise/mock-server.ts`; ver `providers/wise/fixtures/SOURCE.md`.

## Santander España

**Traspaso propio (#10, solo CLI).** Si la contraparte de la glosa (`A FAVOR DE …` o `TRANSFERENCIA INMEDIATA DE …`) coincide con el titular de la cuenta (respuesta `account`), el movimiento se marca como traspaso propio: cuenta como glosa de transferencia y, si no aparece la otra pata, va a `review` («Traspaso propio sin contraparte») en vez de crearse como ingreso o gasto. El `.xls` del import web no lo usa. Si la glosa nombra a Wise y no hay contraparte, el motivo sugiere correr `pnpm bank-sync wise` para el mismo rango antes y repetir (se empareja por el monto exacto).

> **Experimental, bloqueado por el antibots de Santander (D12).**
> El token de la API vive en el `sessionStorage` de la pestaña del login. Al controlar esa pestaña con
> CDP, el antibots (tipo Akamai) deja de servir los datos. No se intenta evadirlo. **La forma
> recomendada es exportar «Movimientos» (.xls) desde la web de Santander y subirla en
> `/movimientos/importar`** (BS-12; ver «Importar la exportación desde la web»). El proveedor CLI se
> conserva, pero no se recomienda.
>
> Primer intento con `--launch-chrome` (#5, resultado en #7): el login manual funcionó, la API respondió y no
> hubo señales de antibots. Falló al llegar a «Cuentas»: un modal de publicidad tapaba la página y «Cuentas»
> pasó a la barra superior. Corregido en #7. El banner sigue vigente hasta un intento con movimientos leídos.
>
> Segundo intento (#7): sesión abierta y posición global OK; el aviso publicitario no se cerró solo y el menú
> lateral no tiene «Cuentas». Ahora: si no puede cerrar el aviso, te pide cerrarlo en la ventana (hasta 90 s);
> llega a «Cuentas» por la barra superior o por «Tus productos».

Proveedor `santander-es` (BS-10) para la banca online de particulares
(`particulares.bancosantander.es/oneweb`). Funciona con `--connect` o `--launch-chrome`: el login está en web
components con shadow DOM y exige SCA (PSD2), así que lo haces tú en tu Chrome.

### Primera corrida

1. `pnpm bank-sync chrome`; en esa ventana inicia sesión en Santander y confirma la SCA.
2. `pnpm bank-sync santander-es --email tu@email.com --connect --link --capture .bank-sync/captures`.
   Enlaza `santander-es:cc:4242` a «Santander EUR» (la misma cuenta que enlazaste al destinatario de
   Wise).
3. Revisa el dry-run y repite con `--commit`.

Alternativa: `pnpm bank-sync santander-es --email tu@email.com --launch-chrome` (ver el modo más abajo).

### Modo `--launch-chrome` (prueba, un solo intento)

- **Qué hace.** Lanza el Google Chrome de `/Applications` con Playwright (`launchPersistentContext`,
  `headless: false`, `executablePath`) y el perfil `~/.bank-sync/chrome-launch/santander-es` (0700,
  distinto de `~/.bank-sync/chrome-profile` para no chocar con un Chrome abierto en el puerto 9222).
  Sin opciones que oculten la automatización (sin flags de Blink, init scripts ni cambio de UA,
  viewport o idioma). Solo macOS.
- **Cómo correrlo.** `pnpm bank-sync santander-es --email tu@email.com --launch-chrome` (dry-run; sin
  `--commit`). Si pide login, inicias sesión y confirmas Santander Key en esa ventana (hasta 3 min).
  Sin credenciales configuradas, el script no escribe tu clave (ver «Login automático»). Luego cierra el aviso publicitario (si hay; si no puede, te pide cerrarlo tú en la ventana, hasta 90 s), abre Cuentas por la barra superior (o «Tus productos») y lee las respuestas.
- **Resultado.** Si llegan los datos, verás el plan del dry-run. Si falla, el mensaje termina en
  `Paso: <modal|menu|gp|accounts|transactions>.`: `modal` (el aviso no se cerró a tiempo, sin intentar navegar) y `menu` (no se llegó a Cuentas) salen con
  `provider` (salida 20); `gp`, `accounts` y `transactions` (no llegaron los datos en 45 s) con
  `antibot` (salida 15). El diagnóstico queda en `.bank-sync/diagnostics/santander-es-…-launch-no-data/`
  (local, con datos personales: no lo compartas) con `meta.json` (`step`, `navTrace`, `promo`, `gpKeys`,
  `apiResponses`, `apiResponsesAfterNav` y `promoClose`), `page.txt`, `aria.yml` (volcado ARIA final),
  `aria-promo.yml` (con el aviso abierto), `aria-nav.yml` (con el desplegable abierto), `section.html`
  (HTML del aviso, saneado) y `screenshot.png`.
  **No reintenta.** Si vence la espera del login, `second_factor` (salida 12).
- **Reglas.** Un solo intento por corrida (login incluido); no relances contra el banco si bloquea. Se
  puede agendar (ver «Corridas programadas»): Santander Key la apruebas tú en el teléfono.
- **Siguiente paso si falla.** Opción B (a decidir por el usuario): permitir el flag de Blink de
  automatización solo para Santander España, en un intento. Si también falla, queda el import `.xls`.

### Login automático (`--launch-chrome`)

Solo con `--launch-chrome` y **solo si la sesión expiró** (con sesión viva nunca se pide ni se escribe nada;
con `--connect` el script nunca escribe y, sin sesión, falla con `auth`). Un intento por corrida:

- **Credenciales.** `--doc-type`, `--document` y `--password` (o `SANTANDER_ES_DOC_TYPE`,
  `SANTANDER_ES_DOCUMENT` y `SANTANDER_ES_PASSWORD`; la agenda las toma del Llavero). Si el tipo de documento
  falta, se deduce del formato (X/Y/Z + 7 dígitos + letra → NIE; 8 dígitos + letra → NIF); si no se puede
  deducir (p. ej. pasaporte) se pregunta por prompt en terminal, y sin terminal falla sin enviar nada. Si el
  tipo explícito contradice la deducción (NIE vs NIF), avisa pero respeta el explícito. Si faltan documento o clave y hay terminal,
  se piden en ese momento con prompt oculto; si los dejas vacíos o no hay terminal, inicias sesión a mano en
  la ventana como antes. El documento no es secreto (se ve en logs locales); la clave se registra en el
  scrubber y nunca se loguea ni se guarda en diagnósticos.
- **Cómo escribe.** Con `pressSequentially` en documento y clave y un clic en el botón de acceso (los campos
  se encuentran por rol y nombre accesible, atravesando el shadow DOM). Sin teclado, sin pegar valores y sin
  evasión de antibots. No reintenta nunca.
- **Tipo de documento verificado.** Tras elegirlo se lee la opción seleccionada; si no coincide con la
  pedida o no se puede leer, no se escribe ni se envía la clave (`provider`, diagnóstico `login-doc-type`).
  Si el formulario ya trae el tipo preseleccionado, no se abre el desplegable. La lectura usa primero el nombre
  accesible del combobox («Documento seleccionado NIE») y, de respaldo, solo el texto visible del valor (nunca
  el `textContent`, que incluye las opciones ocultas); una lectura que nombra varias opciones no se verifica. El
  diagnóstico `login-doc-type` incluye `want`, `got` y `source` (`aria-name`, `inner-text`, `select` o `input`).
- **Después de enviar** vigila en paralelo la posición global (éxito), un mensaje de error o bloqueo dentro
  del formulario y el tiempo de Santander Key (hasta 3 min; en la agenda llega una notificación con
  sonido). Sin aprobación: `second_factor` (diagnóstico `login-timeout`). Texto de clave o documento incorrectos: `auth`
  (termina de inmediato, diagnóstico `login-rejected`; la agenda pausa ese banco). Acceso bloqueado: `blocked` (también pausa).
- **Diagnósticos locales** (`.bank-sync/diagnostics/`): `login-form-missing` (no se encontró el formulario;
  ARIA y captura, sin haber escrito nada) y `login-doc-type` (no existe el tipo de documento pedido; revisa
  `SANTANDER_ES_DOC_TYPE` tal como aparece en el selector, p. ej. `NIF`). En ambos no se envió la clave. Los diagnósticos
  de login reemplazan el valor del documento y la clave en el ARIA.

### Ventana por defecto

Sin `--from`, la ventana va desde el último movimiento importado de la cuenta enlazada (por esta CLI o por el
`.xls`) menos 3 días, con tope de 365 días; sin movimientos, los últimos 30 días. `--from` explícito manda.
La CLI imprime `Ventana: dd-mm-aaaa a dd-mm-aaaa (motivo)`.

### Paginación

Para paginar se pulsa «Ver más movimientos» (link o botón; tolera «Ver más», «Cargar más» y acentos). Al terminar,
la CLI imprime una línea como `N página(s), M movimientos leídos (del … al …); detención: <motivo>. En el
rango: X; fuera del rango (se descartan): A anteriores al … y B posteriores al …`.

| Motivo de detención | Significado |
|---|---|
| se alcanzó la fecha desde | Se leyó más antiguo que `--from`: normal |
| el banco no tiene más páginas | La API no trae siguiente página: normal |
| tope de 40 páginas | Se cortó por el tope; hay movimientos más antiguos sin leer (aviso) |
| el banco indicó más páginas sin un `_offset` válido | Respuesta anómala (aviso) |
| no se encontró «Ver más movimientos» | La API dice que hay más pero no está el control; se guarda el diagnóstico `pagination-no-link` (aviso) |
| la página siguiente no llegó a tiempo | Timeout tras el clic (aviso) |

Si la detención es anómala y no se llegó a la fecha desde, sale un aviso (`AVISO:` en el resumen y en
`warnings` del evento `result` de la agenda).

### Aviso publicitario no cerrado solo

El aviso entra con animación: tras detectarlo, el cierre espera a que el botón «Cerrar» del diálogo esté visible
y estable y reintenta (rol, luego geometría) cada ~500 ms hasta 6 s antes de pedirte ayuda. Nunca se clica la
oferta ni «Cerrar sesión».

Si el aviso no se cierra solo y lo cierras tú, la corrida sigue, pero se guarda el diagnóstico local
`promo-not-closed` (ARIA y HTML saneado del aviso) para poder arreglar el cierre automático.

### SCA y sesión

La SCA la confirmas siempre tú (con el login automático, aprobando Santander Key en tu teléfono). Si la API pide una SCA adicional (`scaInfo` no nulo), el script se
detiene con un aviso y no escribe nada. La sesión expira: hay que iniciarla de nuevo.

### Qué se sincroniza

La cuenta corriente en EUR y los cargos de la tarjeta de débito (vienen dentro de la cuenta). No se
sincronizan tarjetas de crédito (solo un aviso), retenciones, inversiones, préstamos ni Bizum como
producto. Todo lo listado es `posted`.

### Saldo

El `.xls` guarda el saldo de la fila más reciente del archivo con la regla de [Saldos y conciliación](#saldos-y-conciliación); la CLI no informa saldo.

### Cómo se leen los datos

El token de la API vive en memoria y **no se lee**. El script abre el inicio, cierra el aviso
publicitario si aparece y navega a «Cuentas» (la URL directa redirige sin cargar datos): primero por la
barra superior («Cuentas ▾» y la opción del desplegable); si falla, por «Tus productos» (el botón
«N Cuenta(s)» y luego el nombre del producto, como lo haría una persona). Cada paso se intenta una sola vez. Captura las
respuestas `gp`, `retail_accounts/{IBAN}` y `…/transactions` con `page.on("response")`.

- **Aviso publicitario.** Se detecta aunque no sea un diálogo accesible o esté en un iframe (el elemento
  que cubre el centro de la pantalla). Se cierra una vez con su «X» (por nombre, clase o posición arriba a
  la derecha), nunca con el botón de la oferta; si no se puede, se te pide cerrarlo en la ventana (90 s).
  Un handler de Playwright cubre las reapariciones durante los clics. Nunca se pulsa «Lo quiero» ni se tocan diálogos de clave, código o SMS.
  Nunca se usa el teclado.
- **Rutas de `gp`.** `/oneweb/api/v1/gp` y `/oneweb/api/syst/v1/gp/`. Si `gp` no llega o cambia de
  formato, la cuenta se toma de la primera página de `transactions` (con un aviso).
- **Clics permitidos:** el disparador y la opción de «Cuentas», «Tus productos», la «X» del aviso y
  «Ver más movimientos»: para paginar se hace clic en este último (con ritmo humano) hasta pasar
  `--from`, hasta que no haya siguiente página o hasta 40 páginas.

No hay `fetch` desde la página, ni lectura de storage, cookies o headers. Nunca se hace clic en:
Transferir, Bizum, Pagar, «Financia tu recibo», Apagar, Bloquear, Cancelar, «Modificar límites»,
«Lo quiero», Contratar, «Me interesa», Solicitar ni cerrar sesión.

### Identificadores, fechas y montos

- `external_id` = `san2:` + hash de fecha, monto con signo, glosa normalizada e índice entre iguales del mismo
  día; el `transactionId` de la API cambia en cada sesión y solo se usa para descartar filas repetidas entre
  páginas de una misma corrida. Las filas guardadas antes con el id antiguo las cubre el paso 3s.
- Los `external_id` del scraper (`san2:…`) y los del `.xls` (`ses:…`, de la fecha de operación)
  **no coinciden**. Para no duplicar, el paso 3c del motor empareja cada movimiento del banco con lo ya
  importado por `import:santander-es` (misma cuenta, monto exacto, tipo compatible, ±3 días y glosa normalizada
  igual, o glosa distinta si el del `.xls` está dentro del rango) y lo omite sin escribir. El resumen dice
  «Omitidos por existir desde Santander España (archivo): N (…)». El camino inverso (importar un `.xls` después de
  que la CLI escribió esos movimientos) todavía puede duplicar.
- La fecha es `accountingDate` cortada a `YYYY-MM-DD` según la zona del propio string (sin pasar por
  UTC).
- Los montos vienen como `number` con signo; se convierten a unidades menores desde el string
  `toFixed(2)`, sin aritmética float. Negativo = gasto, positivo = ingreso.

### Wise y Santander

El abono de un envío puente de Wise (CLP desde Banco de Chile → EUR a esta cuenta) se adopta en
ambos órdenes (paso 4b):

- **Wise primero:** Wise ya dejó el ingreso `<id>:target` en «Santander EUR»; el abono de Santander
  (mismo monto, ±3 días) sale como `link:existing` adoptado y no se crea otro.
- **Santander primero** (CLI `bank-sync:santander-es` o import `.xls` `import:santander-es`):
  en la corrida de Wise, su pata `:target` en el destinatario `wise:recipient:4242:EUR` se adopta si
  la llegada es un ingreso, o da `skip:existing` si ya es pata `in` de una transferencia (p. ej.
  pareada con el traspaso de Banco de Chile al importar). La corrida de Wise ya no llega al paso 6 en
  ese caso; la conversión ocurre (o no) al importar la llegada.

### Privacidad

En `--capture` se guarda `****4242` y `[redactado]` en `holder`, `destName`, `sourceIBAN` y `destIBAN`
(scrub de la captura). Los logs y la tabla muestran IBAN y nombres completos.

### Importar la exportación desde la web (recomendado)

1. En la web de Santander, exporta «Movimientos» (archivo `.xls`).
2. En `/movimientos/importar`, sube el archivo. La app lo detecta sola (hoja «Movimientos», IBAN y
   encabezados `FECHA OPERACIÓN | FECHA VALOR | CONCEPTO | IMPORTE <MON> | SALDO`).
3. Revisa la cuenta de destino sugerida: primero el enlace guardado y, si no hay, un nombre parecido
   a «Santander <alias> ··<últimos 4>». El selector solo ofrece cuentas activas de la moneda del archivo.
4. Revisa la acción de cada fila (Nuevo, Ya existe, Enlaza con movimiento existente, Transferencia,
   Revisar), su motivo y la categoría sugerida (se puede cambiar en las filas nuevas).
5. Confirma. Todo se escribe de forma atómica y queda una fila en «Últimas importaciones», con
   «Deshacer importación».

Detalles:

- Es el **mismo motor** que la CLI (`planSync`): `skip:existing`, `link:existing`, `convert:transfer`,
  `create` y `review`. Un archivo es una cuenta, así que no hay transferencias dentro del lote.
- El enlace `santander-es:cc:<last4>` en `account_links` es el mismo que usa la CLI.
- Identificadores `ses:` = sha1 (32 hex) de fecha de operación, importe, concepto normalizado y saldo,
  más el índice entre filas idénticas. Dos exportaciones solapadas no duplican.
- Los movimientos escritos llevan `source = import:santander-es` (etiqueta «Santander España
  (archivo)»).
- Las reglas de categorización son las de `rules.example.json`, embebidas en
  `src/lib/sync-engine/default-rules.ts`. El `rules.json` local no aplica en la web.
- El abono puente de Wise ya guardado por Wise se adopta igual que en el paso 4b: sale como «Enlaza con
  movimiento existente» y no se escribe nada. Como no se escribe, aparece así en cada importación; si no
  hay nada más por escribir, el botón dice «Nada nuevo que importar».
- Deshacer: borra lo creado y restaura las conversiones a transferencia. Los movimientos que solo se
  enlazaron conservan su enlace (igual que en la CLI). Los movimientos de este importador **no** cuentan
  como «creados por bank-sync» para D9 (exige `source = bank-sync:%`): una corrida posterior de la CLI
  que encuentre su contraparte los manda a `review`, no los convierte.
- El navegador solo lee el archivo y detecta el formato; el servidor vuelve a parsear la matriz de la
  hoja y decide. La IBAN completa y el titular no se guardan ni se registran.

### Errores frecuentes

- «Santander España requiere --connect o --launch-chrome»: falta uno de los dos (no se abre ningún navegador).
- «Inicia sesión en Santander (y confirma la SCA)…»: no hay sesión en tu Chrome (`--connect`).
- «No se encontró el formulario de acceso de Santander…»: la página cambió; revisa el diagnóstico `login-form-missing` o inicia sesión a mano con `--launch-chrome` sin credenciales. No se envió la clave.
- «No se encontró el tipo de documento indicado…»: revisa `SANTANDER_ES_DOC_TYPE` tal como aparece en el selector (p. ej. `NIF`).
- «Santander rechazó el documento o la clave…» (`auth`): no se reintenta; corrige las credenciales (en la agenda, `resume santander-es`).
- «Santander indica que tu acceso está bloqueado» (`blocked`): desbloquéalo en el banco.
- «Santander: credenciales enviadas. Aprueba el acceso en Santander Key…»: aprueba en el teléfono; si vence, `second_factor`.
- «Santander pide una confirmación adicional (SCA)…»: confírmala en la app o por SMS y repite.
- «No se pudo llegar a «Cuentas» en Santander…»: la página cambió o un aviso la tapa; abre «Cuentas» en tu Chrome y repite (con `--launch-chrome`, revisa el diagnóstico local).
- «Un aviso publicitario de Santander sigue tapando la página y no se cerró a tiempo»: ciérralo con su «X» en Chrome (no pulses el botón de la oferta) y repite.
- «Santander devolvió la posición global en un formato desconocido…»: corre con `--capture` y revisa.
- «Santander no devolvió las cuentas a tiempo»: abre «Cuentas» en tu Chrome, comprueba que carga y repite.
- «Santander no entregó los datos de cuentas después del inicio de sesión…» (`--launch-chrome`): es el
  resultado del intento y no se reintenta; usa el import `.xls`.
- «El perfil ~/.bank-sync/chrome-launch/santander-es ya está abierto en otra ventana de Chrome»: cierra esa ventana y repite.
- «No se encontró Google Chrome en /Applications»: instálalo o usa `--connect`.
