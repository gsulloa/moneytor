# Tickets de compra (Mercadona desde Gmail)

> **Estado:** diseño cerrado. Implementado: R1 schema (#77), R2 parser (#78), R3 CLI en dry-run
> (#80), R4 emparejamiento y `--commit` (#74) y #83 (catalán, cuota de Gmail, remitente
> verificado y enlace por tipo de cambio) y #125 (enlace manual desde `/tickets/[id]`). Pendiente: R5–R6. Origen: issue #68. Lo marcado **POR VERIFICAR** depende de pasos del
> usuario ([sección 10](#10-por-verificar-requiere-al-usuario)).

## 1. Objetivo y flujo

El usuario paga en Mercadona con su cuenta EUR de Santander España. El gasto ya entra a moneytor
como **un solo movimiento** (`type = 'expense'`) con la glosa del banco en `transactions.note`
(p. ej. `TRANSACCION CONTACTLESS EN MERCADONA …`), cargado por la importación web de la
exportación de Santander (`source = import:santander-es`) o por bank-sync
(`source = bank-sync:santander-es`), y la regla `MERCADONA|… → Comida` de
`src/lib/sync-engine/default-rules.ts` lo categoriza.

Los tickets añaden el **detalle**: qué productos y a qué precio. Un ticket **enriquece** el gasto
existente; **nunca** crea otro movimiento ni cambia su monto o categoría.

Flujo:

1. El usuario le pide a Claude «revisa mi correo e importa los tickets nuevos de Mercadona».
2. Claude ejecuta `pnpm receipts-sync mercadona --email <email de moneytor>` (dry-run) y muestra
   el plan; si el usuario lo aprueba, repite con `--commit`.
3. La CLI lee Gmail (solo lectura), baja los PDF **en memoria**, los parsea, valida los totales,
   guarda los tickets y los enlaza con el movimiento del banco.
4. En la app, el movimiento enlazado muestra el ticket y las pantallas de `/tickets` permiten
   analizarlo.

Nada de esto corre en Vercel ni despierta la DB fuera de la corrida manual.

## 2. Formato del ticket

Verificado con **una** muestra real (3 líneas). Todos los valores de abajo son **inventados**; la
muestra no está en el repo.

### Archivo

- **PDF adjunto** de 1 página. Metadatos: `Title = Mercadona Ticket Digital`,
  `Author = Mercadona, S.A.`, `Producer = openhtmltopdf.com`.
- **Texto extraíble** (no es imagen; sin OCR). Las imágenes del PDF son decorativas.
- Nombre del adjunto: `YYYYMMDD Mercadona <total> €.pdf`, p. ej. `20260102 Mercadona 45,67 €.pdf`.
  Es un **prefiltro**, no la fuente de verdad. Regex del prefiltro (tras normalizar NFC):
  `^\d{8} Mercadona \d{1,4}(?:\.\d{3})*,\d{2} ?€\.pdf$` (sin distinguir mayúsculas).
- Remitente: `ticket_digital@mail.mercadona.com` (verificado en #83). Los pedidos online
  (`no-reply-online@mercadona.es`, adjunto `ticket-NNNNNN.pdf`) son otro formato y quedan fuera.
- Si el cuerpo del correo trae también el ticket en HTML: **POR VERIFICAR**. v1 usa solo el PDF.

### Estructura (filas en orden de lectura)

```text
MERCADONA, S.A.   A-00000000                  ← razón social + NIF (no se guarda)
CALLE FALSA, 1                                ← dirección de la tienda (no se guarda)
46000 VALÈNCIA                                ← CP + ciudad (no se guarda)
TELÉFONO: 900000000                           ← teléfono (no se guarda; a veces en 2 filas)
02/01/2026 18:30   OP: 000000                 ← fecha y hora local Europe/Madrid + OP (OP no se guarda)
FACTURA SIMPLIFICADA: 0000-000-000000         ← tienda-caja-secuencia (clave del ticket)
Cnt. Descripción                 P. Unit   Importe
1    LECHE ENTERA 1L                           0,95
1    PAN DE MOLDE 500 GR                       1,45
1    PATATAS 2 KG.                             2,99
TOTAL (€)          5,39
TARJETA BANCARIA   5,39
IVA   BASE IMP. (€)   CUOTA (€)   TOTAL (€)
4%    2,36            0,09        2,45
10%   2,67            0,27        2,94
TOTAL 5,03            0,36        5,39
TARJ. BANCARIA: **** **** **** 0000           ← últimos 4 reales (no se guardan)
AUT: 000000 ARC: 00 AID: A0000000000000       ← datos EMV (no se guardan)
Importe: 5,39 €   MASTERCARD                  ← marca (no se guarda)
SE ADMITEN DEVOLUCIONES CON TICKET
```

- Con `Cnt. = 1` la columna `P. Unit` va vacía.
- Hay una variante de la plantilla sin `Cnt.` en la cabecera (`Descripción P. Unit Importe`); la cantidad
  sigue en la primera columna de cada línea (#85).
- En esa misma variante la tabla de IVA no trae la columna `TOTAL (€)`: cabecera
  `IVA BASE IMPONIBLE (€) CUOTA (€)`, filas `4% 8,45 0,34` y `TOTAL 14,52 1,17`. El total por tipo es
  `base + cuota`. El comprobante puede decir `TARJ BANCARIA:` sin punto, y el AID puede quedar en la fila
  siguiente (#87).
- Estacionamiento gratuito (#125): fila de producto `1 PARKING 0,00` seguida de una fila
  informativa `ENTRADA 15:33 SALIDA 15:44`. Ninguna se guarda (ver «Decisiones provisionales»).
- **POR VERIFICAR** (faltan muestras): varias unidades (se espera `P. Unit` relleno), productos a
  granel (se espera una sublínea `0,532 kg   2,99 €/kg   1,59`), descuentos, devoluciones, bolsas,
  envases, otros medios de pago (`EFECTIVO`, vales).

### Plantilla en catalán / valenciano

Los tickets de Cataluña usan otros rótulos. `FACTURA SIMPLIFICADA`, `TOTAL (€)`, `OP:` y la fila de
fecha no cambian. El parser acepta ambas plantillas:

| Fila | Castellano | Catalán |
|---|---|---|
| Teléfono | `TELÉFONO:` | `TELÈFON:` |
| Cabecera de productos | `[Cnt.] Descripción P. Unit Importe` | `[Cnt.] Descripció P. Unit Import` (`Cnt.` opcional) |
| Pago con tarjeta | `TARJETA BANCARIA 9,99` | `TARGETA BANCÀRIA 9,99` |
| Pago en efectivo | `EFECTIVO` | `EFECTIU` |
| Cabecera de IVA | `IVA BASE IMP. (€) CUOTA (€) TOTAL (€)` o `IVA BASE IMPONIBLE (€) CUOTA (€)` (sin `TOTAL`) | `IVA BASE IMP. (€) QUOTA (€) TOTAL (€)` |
| Tarjeta | `TARJ. BANCARIA: ****` / `TARJ BANCARIA: ****` | `TARG BANCÀRIA: ****` |
| Importe | `Importe: 9,99 € MASTERCARD` | `Import: 9,99 € MASTERCARD` |
| Horas del estacionamiento | `ENTRADA hh:mm SALIDA hh:mm` | `ENTRADA hh:mm SORTIDA hh:mm` (supuesto, sin muestra) |

El producto de estacionamiento se acepta como `PARKING` o `APARCAMENT` (supuesto, sin muestra).

Las filas de teléfono, tarjeta e `Import:` quedan fuera de las secciones que se parsean. Se asume que
el valenciano usa los mismos rótulos (`Descripció`, `Import`, `TARGETA BANCÀRIA`, `QUOTA`,
`TELÈFON`, `EFECTIU`); no hay muestra valenciana para confirmarlo.

### Extracción del texto

- Librería **`unpdf`**: `extractTextItems(bytes)` devuelve, por página, ítems con `str`, `x`, `y`
  (origen abajo a la izquierda). El `Uint8Array` se pasa en memoria; el PDF nunca se escribe en
  disco.
- Las filas se arman **por coordenadas**, no por el texto plano: se agrupan los ítems con `|Δy| ≤ 2`
  (misma fila), las filas se ordenan por `y` descendente y las celdas de cada fila por `x`
  ascendente. Una fila es `{ y, cells: { x, text }[], text }` donde `text` es la unión de las celdas
  con un espacio, normalizada NFC y con espacios colapsados.
- Las columnas de productos se asignan por `x` usando las posiciones de las celdas de la fila de
  cabecera (`Cnt.`, `Descripción`/`Descripció`, `P. Unit`, `Importe`/`Import`): `Cnt.` = primera celda si está a la
  izquierda de `Descripción` o, sin `Cnt.`, si su `x` es la mínima de las primeras celdas enteras de las filas de
  producto (±2); `P. Unit` e `Importe` = celdas numéricas alineadas a la derecha
  (la de mayor `x` es `Importe`).

### Regex por tipo de fila (sobre `row.text`)

| Fila | Regex | Captura |
|---|---|---|
| Fecha y OP | `^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})\s+OP:\s*(\d+)$` | día, mes, año, hora, minuto (OP se descarta) |
| Factura | `^FACTURA SIMPLIFICADA:\s*(\d{4})-(\d{3})-(\d+)$` | tienda, caja, secuencia |
| Inicio de productos | `^(?:Cnt\.\s+)?Descripci(?:ón\|ó)(?:\s\|$)` | abre la sección |
| Fin de productos | `^TOTAL \(€\)` | cierra la sección |
| Producto (por columnas) | `Cnt.` = `^\d+$`; `P. Unit` e `Importe` = `^\d{1,3}(?:\.\d{3})*,\d{2}$` | cantidad, descripción, precio unitario opcional, importe |
| Producto (respaldo por texto) | `^(\d+)\s+(.+?)(?:\s+(\d+,\d{2}))?\s+(\d+,\d{2})$` | ídem; solo si las columnas no se pudieron asignar |
| Sublínea de peso (POR VERIFICAR) | `^(\d+,\d{3})\s*kg\s+(\d+,\d{2})\s*€\/kg\s+(\d+,\d{2})$` | kg, €/kg, importe |
| Horas del estacionamiento | `^ENTRADA\s+(\d{1,2}):(\d{2})\s+(?:SALIDA\|SORTIDA)\s+(\d{1,2}):(\d{2})$` | horas (validadas ≤ 23:59); solo justo después de una fila de estacionamiento omitida |
| Total | `^TOTAL \(€\)\s+(\d{1,3}(?:\.\d{3})*,\d{2})$` | total |
| Pago | `^(\p{Lu}[\p{Lu}.· ]*?)\s+<importe>$` | medio, importe. `TARJETA/TARGETA BANCARIA` ⇒ `card`, `EFECTIVO/EFECTIU` ⇒ `cash` (otros ⇒ `other`) |
| Fila de IVA | `^(\d{1,2})%\s+(\S+)\s+(\S+)\s+(\S+)$` (cada importe con la regex de importe) | tipo, base, cuota, total |
| Total de IVA | `^TOTAL\s+(\S+)\s+(\S+)\s+(\S+)$` dentro de la tabla de IVA | base, cuota, total |
| Fila de IVA (sin columna TOTAL) | `^(\d{1,2})%\s+(\S+)\s+(\S+)$` | tipo, base, cuota |
| Total de IVA (sin columna TOTAL) | `^TOTAL\s+(\S+)\s+(\S+)$` | base, cuota (total = base + cuota) |

La variante de la tabla de IVA se elige según si su cabecera contiene `TOTAL`; no se mezclan (cabecera con
`TOTAL` y filas de 3 valores, o al revés, da «Tabla de IVA no reconocida.»).

Importes: `parseMoneyInput(texto, "EUR")` de `src/lib/money.ts` (acepta `1.234,56`, sin float). El
`€` pegado o separado se quita antes. Pesos: `0,532` → `532` g por cadena (`entero * 1000 +
decimales`, sin float).

### Validaciones (si una falla, el ticket queda en `review` y **no se guarda**)

1. Existen la fila de fecha, la de factura, la cabecera de productos, `TOTAL (€)` y la tabla de IVA.
2. Al menos 1 línea de producto; toda fila dentro de la sección de productos se reconoce (producto
   sublínea de peso o fila de horas del estacionamiento). Una fila desconocida ⇒ `review` (la plantilla cambió).
3. Cada línea: `quantity ≥ 1` e importe `> 0`, salvo el estacionamiento gratuito (`PARKING` /
   `APARCAMENT`, cantidad 1, importe `0,00`), que se omite. Si hay `P. Unit` y no es granel:
   `quantity × unit_price = importe` exacto. Granel: `|round(peso_g × €/kg / 1000) − importe| ≤ 1`
   céntimo (POR VERIFICAR el redondeo de Mercadona).
4. `Σ importes de líneas = TOTAL (€) = TOTAL de la tabla de IVA = importe pagado` (sin columna `TOTAL`, el total de la tabla de IVA es
   `base + cuota` de su fila `TOTAL`).
5. Fecha válida (`isValidIsoDate`) y no futura respecto de hoy en `Europe/Madrid`.

### Decisiones provisionales del parser (R2)

Se revisan con las muestras de [§10.3](#10-por-verificar-requiere-al-usuario).

- Columnas o texto se decide **por fila**: si la cabecera trae celdas separadas y la fila se lee por
  columnas, se usan; si no, regex de respaldo sobre `row.text`.
- Granel: fila `<cnt> <descripción>` sin importe seguida de la sublínea `0,532 kg 2,99 €/kg 1,59`;
  `Cnt.` debe ser 1.
- `Cnt.` > 1 exige `P. Unit`; sin él el ticket queda en `review`.
- Importes negativos (descuentos, devoluciones) ⇒ `review`; cualquier otra fila desconocida también.
- Bloque de pago estricto: exactamente una fila `<MEDIO> <importe>` entre `TOTAL (€)` y la tabla de IVA
  (`TARJETA BANCARIA` → `card`, `EFECTIVO` → `cash`, otro → `other`); pago dividido o cambio ⇒ `review`.
- Un importe negativo solo cuenta como token propio: `PACK 2-0,50` es descripción, no descuento.
- En el respaldo por texto con `Cnt. = 1`, un número distinto del importe es parte de la descripción
  (`1 FANTA 0,33 1,20`).
- Estacionamiento gratuito (#125): una fila cuya clave de producto es exactamente `PARKING` o
  `APARCAMENT`, con cantidad 1, importe `0,00` y sin `P. Unit` (o `0,00`), se omite: no se guarda
  porque `receipt_items.total_minor` exige `> 0` y no aporta a precios. La fila
  `ENTRADA hh:mm SALIDA|SORTIDA hh:mm` se omite solo justo después de esa fila y una sola vez. Un
  `0,00` en cualquier otro producto sigue dando «importe inválido»; un `PARKING` con importe `> 0`
  es un producto normal.

### Trampas

- **El IVA no viene por línea**: si la tabla tiene un solo tipo, todas las líneas reciben ese
  `vat_rate_bp` (4 % → 400, 10 % → 1000, 21 % → 2100); con varios tipos, `null`. No se infiere por
  subset-sum.
- **Descripciones que empiezan con número** (`24 HUEVOS …`): la cantidad sale de la primera columna
  por `x` (de `Cnt.` o, sin esa celda, de la x de la cantidad en las filas); con el respaldo por texto, solo el **primer** entero es la cantidad.
- **Texto plano engañoso**: según la herramienta, `TELÉFONO:` y su número, o `P. Unit` e `Importe`,
  salen en filas distintas. Por eso se agrupa por coordenadas.
- **Coma decimal** y puntos de miles; `€` pegado o con espacio.
- **Unicode**: normalizar NFC antes de comparar (`Descripción`, `VALÈNCIA`).
- **Hora local** sin zona: se guarda `purchased_on` (`date`) + `purchased_time` (`time`, hora local
  Europe/Madrid). No se convierte a UTC.
- **Plantilla cambiante**: el parser falla ruidosamente (`review`) ante cualquier bloque ausente o
  fila no reconocida; nunca importa a medias.
- **Mensajes de error sin datos sensibles**: los errores nombran el bloque («falta FACTURA
  SIMPLIFICADA», «fila 7 de productos no reconocida»); solo incluyen texto de filas de la sección de
  productos (máximo 60 caracteres, sin enmascarar).

### Clave de idempotencia

- **`FACTURA SIMPLIFICADA`** completa (`0000-000-000000`): número legal de la factura, único por
  tienda + caja + secuencia. Se guarda en `receipts.external_id`; único
  `(user_id, merchant, external_id)`.
- No se usa el `message-id` de Gmail (un reenvío trae otro id) ni el `OP` (no es único globalmente).

## 3. Registro de formatos por comercio

Como `src/lib/bank-formats/`: `src/lib/receipt-formats/` es puro (lo corren la CLI y `node --test`),
con imports relativos con extensión `.ts`.

| Archivo | Contenido |
|---|---|
| `types.ts` | Tipos de abajo. |
| `rows.ts` | `groupTextItems(items: { str: string; x: number; y: number }[]): ReceiptRow[]` (pura). |
| `product-key.ts` | `productKey(description: string): string`. |
| `mercadona.ts` | `mercadona: ReceiptFormat`. |
| `mercadona.fixture.ts` | Filas escritas a mano (valores inventados). |
| `match.ts` | `planReceiptLinks(...)` (sección 6). |
| `index.ts` | `RECEIPT_FORMATS: Record<ReceiptMerchantId, ReceiptFormat>`, `getReceiptFormat(id)`. |

```ts
export type ReceiptMerchantId = "mercadona";
export type ReceiptRow = { y: number; cells: { x: number; text: string }[]; text: string };
export type ReceiptPaymentMethod = "card" | "cash" | "other";
export type ParsedReceiptItem = {
  lineNo: number;            // 1-based, orden del ticket
  description: string;       // como viene, NFC, espacios colapsados
  productKey: string;
  quantity: number;          // entero ≥ 1 (granel: 1)
  weightG: number | null;    // granel
  unitPriceMinor: number | null; // por unidad o por kg; null si el ticket no lo trae
  totalMinor: number;        // > 0
  vatRateBp: number | null;
};
export type ParsedReceipt = {
  merchant: ReceiptMerchantId;
  externalId: string;        // FACTURA SIMPLIFICADA
  storeCode: string;         // primer bloque de la factura
  purchasedOn: string;       // YYYY-MM-DD
  purchasedTime: string | null; // HH:MM
  currency: "EUR";
  totalMinor: number;
  paymentMethod: ReceiptPaymentMethod;
  items: ParsedReceiptItem[];
};
export type ReceiptParseResult =
  | { ok: true; receipt: ParsedReceipt }
  | { ok: false; errors: string[] }; // máx. 5, en español, sin datos sensibles
export type ReceiptFormat = {
  id: ReceiptMerchantId;
  label: string;                         // "Mercadona"
  currency: "EUR";
  attachmentNameRe: RegExp;              // prefiltro del nombre del adjunto
  bankNoteRe: RegExp;                    // /MERCADONA/ sobre transactions.note normalizada
  parse(rows: ReceiptRow[], today: string): ReceiptParseResult;
};
```

`ParsedReceipt` **no tiene campos** para NIF, dirección, teléfono, OP, tarjeta, AUT, ARC, AID ni
marca: el parser los lee solo para ubicarse y los descarta.

`productKey`: `normalizeDescription` (`src/lib/sync-engine/text.ts`, que quita diacríticos: `Ñ`
llega como `N`) → reemplaza todo carácter que no sea `A-Z`, `0-9` o espacio por espacio → colapsa
espacios → recorta a 120 caracteres. `PIÑA` y `PINA` comparten clave (aceptado). **No**
quita tamaños: `LECHE ENTERA 1L` y `LECHE ENTERA 1,5L` son productos distintos.

## 4. Acceso al correo (CLI `receipts-sync`)

### Por qué una CLI local (opción A)

| Opción | Decisión |
|---|---|
| **A. CLI local con Gmail API** | **Elegida.** Determinista y testeable, el buzón nunca pasa por Vercel ni por la DB, reutiliza las convenciones de bank-sync, Claude solo ejecuta el comando. |
| B. Conector/MCP de Gmail para Claude | Descartada: no es determinista, no está claro que exponga adjuntos binarios y los PDF pasarían por el contexto del modelo. Puede sumarse después como otra fuente. |
| C. Gmail desde Vercel vía Neon Auth | Descartada: `gmail.readonly` es scope restringido (verificación + evaluación CASA para uso real), Neon Auth no expone tokens de Google con scopes extra, gasta CPU de Vercel y despierta Neon. |

### Comandos

```bash
pnpm receipts-sync auth                                              # autoriza Gmail una vez
pnpm receipts-sync mercadona --email <email de moneytor>             # dry-run (por defecto)
pnpm receipts-sync mercadona --email <email de moneytor> --commit    # escribe
pnpm receipts-sync mercadona --email <email> --since 2025-01-01 --until 2025-06-30   # histórico
```

| Flag | Qué hace |
|---|---|
| `--email` | Obligatorio. Usuario de moneytor (`neon_auth.user`, sin distinguir mayúsculas). De ahí sale el `userId`; nunca de Gmail ni del ticket. |
| `--commit` | Escribe en una transacción (todo o nada). Sin él, solo muestra el plan. |
| `--since YYYY-MM-DD` | Inicio de la búsqueda (inclusive). Por defecto: `max(purchased_on)` de los tickets del usuario para ese comercio − 7 días; si no hay, hoy − 30 (hoy en `Europe/Madrid`). |
| `--until YYYY-MM-DD` | Fin (inclusive). Por defecto: hoy. Rango máximo 366 días. |
| `--help` | Ayuda. |

Tope: **500 mensajes por corrida**; si la búsqueda trae más, la corrida termina con error `usage`
pidiendo un rango más corto (no procesa a medias).

### Interfaz de fuente

```ts
export type ReceiptAttachment = {
  sourceId: string;        // "gmail:<messageId>:<attachmentId>" (solo para logs y dedupe en memoria)
  filename: string;
  receivedAt: string;      // ISO, fecha del correo
  bytes: Uint8Array;       // en memoria; nunca a disco
};
export interface ReceiptSource {
  listReceipts(
    q: { merchant: ReceiptMerchantId; since: string; until: string },
    onAttachment: (a: ReceiptAttachment) => Promise<void>,
  ): Promise<{ messages: number; skipped: number }>;
}
```

Los adjuntos se procesan de a uno: la fuente no acumula PDFs en memoria.

v1 implementa `createGmailSource(token)`. Fuentes futuras (carpeta local, conector de Claude) se
agregan sin tocar el parser.

### Gmail API (REST con `fetch`, sin el paquete `googleapis`)

1. `GET https://gmail.googleapis.com/gmail/v1/users/me/messages?q=<q>&maxResults=100&pageToken=…`
   con `q = from:(ticket_digital@mail.mercadona.com) has:attachment filename:pdf after:<epoch> before:<epoch>`
   (sin la palabra `mercadona`: el remitente ya acota).
   `after`/`before` en **segundos epoch** (inicio de `since` y día siguiente a `until` en
   Europe/Madrid) para evitar la ambigüedad de zona horaria de `after:YYYY/MM/DD`.
   El remitente se fija en `GMAIL_SEARCH` de `scripts/receipts-sync/core/gmail.ts`. El filtro
   además usa el nombre del adjunto y el parser; los pedidos online
   (`no-reply-online@mercadona.es`, `ticket-NNNNNN.pdf`) quedan fuera.
2. Por cada mensaje: `GET …/messages/<id>?format=full` y se recorren las `parts` buscando
   `filename` que cumpla `attachmentNameRe` y `mimeType = application/pdf`.
3. `GET …/messages/<id>/attachments/<attachmentId>` → `data` en base64url → `Uint8Array`.
4. Se descartan adjuntos > 2 MB (un ticket pesa decenas de KB).

Errores:

- **Cuota:** un `403` con motivo `rateLimitExceeded`/`userRateLimitExceeded` (o `RATE_LIMIT_EXCEEDED`)
  o un `429` se reintenta con backoff exponencial de 2, 4, 8, 16 y 32 s, con un tope de 60 s de
  espera acumulada por llamada (la última espera se recorta al resto). Con `Retry-After` (segundos o
  fecha HTTP) se espera eso, con un mínimo de 1 s; si excede lo que queda del tope, corta. Al
  agotarse: `Gmail limitó las consultas por cuota (HTTP <status>). Espera un minuto y vuelve a
  correr.` con salida `network` (16), no `auth`.
- **Ritmo:** mínimo 250 ms entre el inicio de dos llamadas (≈ 4 por segundo).
- `5xx` y errores de red ⇒ `network` con un único reintento tras 2 s (es la API de Gmail, no un
  login de banco). `401`/`403` sin motivo de cuota ⇒ `auth`; otros ⇒ `provider`.

Códigos de salida: los de `BankSyncError` (`scripts/bank-sync/core/errors.ts`).

### OAuth (app de escritorio)

- Cliente OAuth de tipo **Desktop app** en un proyecto propio de Google Cloud, pantalla de
  consentimiento **External**, estado **In production sin verificar** (decisión aceptada: aparece la
  pantalla «Google no ha verificado esta app»; el usuario entra por *Configuración avanzada → Ir a
  …*). Con estado **Testing** el refresh token caduca a los 7 días; **Internal** solo existe en
  organizaciones de Workspace.
- Scope único: `https://www.googleapis.com/auth/gmail.readonly` (no hay uno más acotado que lea
  adjuntos).
- `pnpm receipts-sync auth`: levanta un servidor HTTP en `127.0.0.1` con puerto aleatorio, genera
  `state` y PKCE (`code_verifier` de 64 caracteres, `code_challenge` S256), abre el navegador
  (`open <url>` en macOS; además imprime la URL) con
  `https://accounts.google.com/o/oauth2/v2/auth?client_id=…&redirect_uri=http://127.0.0.1:<puerto>&response_type=code&scope=…&code_challenge=…&code_challenge_method=S256&state=…&access_type=offline&prompt=consent`,
  recibe el `code` (valida `state`; timeout 5 min), lo canjea en
  `POST https://oauth2.googleapis.com/token` y guarda el **refresh token** en el Llavero.
- Credenciales del cliente: `GMAIL_OAUTH_CLIENT_ID` y `GMAIL_OAUTH_CLIENT_SECRET` en `.env.local`
  (ignorado por git). El secreto de un cliente de escritorio no es confidencial según Google, pero
  igual se registra como secreto (`addSecret`) y nunca se loguea.
- Llavero: servicio `moneytor.receipts-sync.gmail`, cuenta `refresh_token`. Se escribe con
  `/usr/bin/security -i` enviando por **stdin** `add-generic-password -U -s moneytor.receipts-sync.gmail -a refresh_token -l "moneytor receipts-sync · Gmail" -w "<token>"`
  (el token nunca va en argv ni aparece en `ps`). Se lee con
  `security find-generic-password -s moneytor.receipts-sync.gmail -a refresh_token -w`.
- Cada corrida canjea el refresh token por un access token (`grant_type=refresh_token`), que vive
  solo en memoria. Ambos se registran con `scrubber.addSecret`.
- **`invalid_grant`** al refrescar (contraseña de Google cambiada, acceso revocado, 6 meses sin uso,
  más de 50 tokens por cliente): la corrida termina con código `auth` (10) y el mensaje
  «La autorización de Gmail caducó o fue revocada. Ejecuta `pnpm receipts-sync auth`.». Sin
  reintentos automáticos.

### Convenciones heredadas de bank-sync

- Código en `scripts/receipts-sync/` (`cli.ts`, `core/args.ts`, `core/gmail.ts`, `core/oauth.ts`,
  `core/keychain.ts`, `core/pdf.ts`, `core/repo.ts`, `core/commit.ts`, `core/render.ts`).
- DB: `connectScriptDb` de `scripts/bank-sync/core/db.ts` (postgres.js, transacción real).
- Usuario: `findUserIdByEmail` de `scripts/bank-sync/core/repo.ts`.
- Los secretos se ocultan en logs y tablas con `createSecretScrubber()`
  (`scripts/bank-sync/core/secrets.ts`); el resto se muestra tal cual (#102).
- Lock: `acquireLock` de `scripts/bank-sync/core/lock.ts` con ruta `.bank-sync/receipts-sync.lock`.
- La regla de ESLint de `scripts/**/*.ts` ya impide importar `src/server/*`, `server-only`, `@/*` y
  `getDb()`.

### Salida

Una tabla por ticket: fecha, tienda (`storeCode`), total, nº de líneas, acción y enlace.

| Acción | Cuándo |
|---|---|
| `create` | Ticket válido y nuevo. |
| `skip:existing` | Ya existe `(user_id, merchant, external_id)`. |
| `review: <motivo>` | No cuadra o la plantilla no se reconoce; **no** se guarda. |

| Enlace | Cuándo |
|---|---|
| `link → <cuenta> <fecha>[ · 1 € = 1.120 CLP]` | Un único candidato; en otra moneda se agrega el tipo de cambio implícito. |
| `pendiente` | Cero candidatos (se reintenta en la próxima corrida). |
| `review: N candidatos` | Varios; queda sin enlace. |
| `efectivo` | Pagado en efectivo: no se busca movimiento. |

Los totales se muestran como `12,34 €`. Los tickets anteriores (últimos 60 días) que siguen sin enlace
y no aparecen entre los correos de la corrida van en una segunda tabla, «Tickets anteriores sin
enlace». El resumen final suma una línea `Enlaces: N enlazados, N pendientes, N en revisión, N en
efectivo.`

## 5. Modelo de datos

Convenciones de [`architecture.md`](architecture.md#convenciones-comunes). Migración nueva
`drizzle/0007_receipts.sql` generada con `pnpm db:generate`; `0008_receipt_fx_rate.sql` agrega `fx_rate_micro`.

### Enum `receipt_payment_method`
`card`, `cash`, `other`.

### `receipts`

| Columna | Drizzle | Notas |
|---|---|---|
| `id` | `uuid("id").primaryKey().defaultRandom()` | |
| `user_id` | `userId()` | → `neon_auth.user(id)` `on delete cascade` |
| `merchant` | `text("merchant").notNull()` | id del registro (`mercadona`); check `merchant ~ '^[a-z0-9-]{2,30}$'` |
| `external_id` | `text("external_id").notNull()` | FACTURA SIMPLIFICADA |
| `store_code` | `text("store_code").notNull()` | primer bloque de la factura; nunca la dirección |
| `purchased_on` | `date("purchased_on", { mode: "string" }).notNull()` | fecha local |
| `purchased_time` | `time("purchased_time")` | nullable, hora local Europe/Madrid |
| `total_minor` | `bigint("total_minor", { mode: "number" }).notNull()` | check `> 0` |
| `currency` | `char("currency", { length: 3 }).notNull()` | check `^[A-Z]{3}$` |
| `payment_method` | `receiptPaymentMethod("payment_method").notNull()` | sin dígitos de tarjeta |
| `transaction_id` | `uuid("transaction_id").references(() => transactions.id, { onDelete: "set null" })` | nullable |
| `fx_rate_micro` | `bigint("fx_rate_micro", { mode: "number" })` | nullable. Tasa implícita del enlace en otra moneda: unidades mayores de la moneda de la cuenta por 1 unidad mayor de la del ticket, × 10^6 (p. ej. `1120004752` = 1.120,004752 CLP/€). `null` = enlace exacto o sin enlace. Check `receipts_fx_rate_micro_positive` (`is null or > 0`; migración `0008_receipt_fx_rate.sql`). No se ata a `transaction_id` con otro check: el `on delete set null` lo violaría y bloquearía el borrado; la tasa huérfana no se muestra y se sobrescribe al re-enlazar. También alimenta las tasas mensuales con que los presupuestos convierten gastos en otra moneda (docs/architecture.md, Presupuestos) |
| `import_id` | `uuid("import_id").references(() => imports.id, { onDelete: "cascade" })` | nullable (futuras fuentes sin corrida) |
| `created_at`, `updated_at` | `...timestamps` | `updated_at` cambia al enlazar |

Índices y restricciones:

- `receipts_user_merchant_external_id_uq` único `(user_id, merchant, external_id)` — idempotencia.
- `receipts_transaction_id_uq` único parcial `(transaction_id) where transaction_id is not null` —
  un movimiento tiene a lo sumo un ticket; sirve también al join desde `/movimientos`.
- `receipts_user_purchased_on_idx` `(user_id, purchased_on)` — listados y agregados por mes.
- `receipts_import_id_idx` parcial `(import_id) where import_id is not null` — cascada barata al
  deshacer (mismo patrón que `transactions_import_id_idx`).
- Checks `receipts_total_minor_positive`, `receipts_currency_iso4217`, `receipts_merchant_format`, `receipts_fx_rate_micro_positive`.

### `receipt_items`

| Columna | Drizzle | Notas |
|---|---|---|
| `id` | `uuid("id").primaryKey().defaultRandom()` | |
| `user_id` | `userId()` | redundante con el ticket a propósito: toda query filtra por `user_id` |
| `receipt_id` | `uuid("receipt_id").notNull().references(() => receipts.id, { onDelete: "cascade" })` | |
| `line_no` | `integer("line_no").notNull()` | 1-based; check `> 0` |
| `description` | `text("description").notNull()` | como viene en el ticket |
| `product_key` | `text("product_key").notNull()` | `productKey(description)` |
| `quantity` | `integer("quantity").notNull()` | check `> 0` |
| `weight_g` | `integer("weight_g")` | nullable; granel; check `is null or > 0` |
| `unit_price_minor` | `bigint("unit_price_minor", { mode: "number" })` | nullable; por unidad o por kg |
| `total_minor` | `bigint("total_minor", { mode: "number" }).notNull()` | check `> 0` (v1; ver devoluciones). Las líneas a 0 € (estacionamiento gratuito) no se guardan |
| `vat_rate_bp` | `integer("vat_rate_bp")` | nullable; puntos básicos (10 % = 1000) |

Índices:

- `receipt_items_receipt_line_uq` único `(receipt_id, line_no)` — también sirve para leer el detalle.
- `receipt_items_user_product_key_idx` `(user_id, product_key)` — evolución de precio por producto.

Sin `category_id` por línea en v1. Sin tabla de IVA (solo valida). Sin PDFs ni HTML en la DB.

**Almacenamiento estimado:** ~200 B por ticket y ~150 B por línea con índices ⇒ ~6 KB por ticket de
40 líneas; 10 tickets al mes ≈ 0,7 MB al año, frente a 1 GB.

### Deshacer y borrados

- Cada corrida con `--commit` que crea tickets inserta una fila en `imports`
  (`file_name = receipts-sync:mercadona <since>..<until>`, `row_count` = tickets creados; si no crea
  ninguno no hay fila, por el check `row_count > 0`). «Deshacer importación» en
  `/movimientos/importar` borra la fila y la cascada borra sus tickets y líneas. Los enlaces hechos
  a tickets de corridas anteriores no se deshacen.
- Borrar el movimiento (o deshacer la importación del banco que lo creó) deja el ticket sin enlace
  (`set null`); la próxima corrida intenta enlazarlo de nuevo.
- Borrar el usuario borra todo en cascada.

## 6. Emparejamiento con el movimiento del banco

Función pura `planReceiptLinks(receipts, candidates)` en `src/lib/receipt-formats/match.ts`
(testeable con `node --test`), sobre:

- **Tickets a enlazar:** los nuevos de la corrida + los del usuario con `transaction_id is null` y
  `purchased_on >= hoy − 60 días`.
- **Ventana de movimientos:** una consulta para `[min(purchased_on) − 2, max(purchased_on) + 2]`.

Un movimiento es **candidato** de un ticket si:

1. `t.user_id = userId` y la cuenta es del usuario;
2. `t.type = 'expense'`;
3. misma moneda que el ticket ⇒ monto exacto (regla 5); otra moneda ⇒ tipo de cambio implícito (ver más abajo);
4. `accounts.type in ('bank', 'credit_card')` (pago con tarjeta);
5. `t.amount_minor = receipts.total_minor` (exacto; solo en la misma moneda);
6. `daysApart(t.occurred_at, receipts.purchased_on) <= 2` (`RECEIPT_MATCH_WINDOW_DAYS = 2`; el motor
   de bank-sync usa `MATCH_WINDOW_DAYS = 3`, aquí es menor a propósito para reducir ambigüedad
   entre compras del mismo importe);
7. `format.bankNoteRe` (`/MERCADONA/`) calza con `normalizeDescription(t.note ?? "")`;
8. ningún otro ticket del usuario está enlazado a ese movimiento.

Decisión por ticket (misma idea que `planSync`: 1 ⇒ enlaza, varios ⇒ `review`):

| Candidatos | Resultado |
|---|---|
| `payment_method = 'cash'` | `efectivo`: no se busca. |
| 1, y ese movimiento no es el único candidato de otro ticket de la misma corrida | `link`. |
| 1, pero compartido con otro ticket | `review` en ambos. |
| 0 | `pendiente`. |
| > 1 | `review: N candidatos`. |

### Enlace en otra moneda (tipo de cambio implícito)

Cuando la cuenta del movimiento no está en la moneda del ticket (p. ej. tarjeta en CLP y ticket en
EUR), se enlaza por la tasa implícita. Solo se buscan candidatos en otra moneda si el ticket tiene
**cero** candidatos exactos: el exacto siempre gana.

- **Tasa:** `micro = floor((2·num + den) / (2·den))` (half-up, `BigInt`) con
  `num = txMinor × 10^(eR+6)` y `den = receiptMinor × 10^eT` (`eT`/`eR` = exponentes de la moneda de la
  cuenta y del ticket). Ejemplo: 47.141 CLP / 42,09 € ⇒ `1120004752`. Se guarda en
  `receipts.fx_rate_micro`.
- **Candidato:** gasto, otra moneda, cuenta `bank`/`credit_card`, ventana de ±2 días, glosa que calza
  con `bankNoteRe`, sin ticket enlazado y tasa calculable.
- **Referencia por par** (`"EUR>CLP"`): mediana inferior (`sorted[(n-1) >> 1]`) de las tasas de los
  tickets de la corrida con **exactamente un** candidato FX de ese par, si hay al menos 3
  (`RECEIPT_FX_MIN_UNIQUE`). Si no, fallback `RECEIPT_FX_FALLBACK_RATE_MICRO["EUR>CLP"] = 1_120_000_000`
  (1.120 CLP/€, observado 1.118–1.121 en sep.–oct. 2026). Sin referencia ⇒ `review`.
- **Banda:** ±15 % de la referencia (`RECEIPT_FX_BAND_BP = 1500`; con el fallback, 952 a 1.288 CLP/€).
  Hay candidatos pero ninguno dentro ⇒ `pendiente`.
- **Desempate:** con 2 o más dentro de la banda se ordenan por distancia relativa; gana el primero
  solo si la diferencia con el segundo es ≥ 2 pp (`RECEIPT_FX_CLEAR_GAP_BP = 200`). Si no,
  `review: N candidatos`.
- **Compartido:** si dos o más tickets eligen el mismo movimiento, todos quedan en
  `review: candidato compartido`.

Si el usuario editó la glosa del movimiento y ya no dice MERCADONA, el ticket queda `pendiente`
(aceptado en v1; el enlace manual desde la web exige la glosa; ampliarlo es seguimiento).

### Enlace manual desde la web (#125)

En `/tickets/[id]`, un ticket sin enlace (y no pagado en efectivo) ofrece los movimientos
candidatos y el usuario elige uno. Reglas (las mismas que el CLI, para no enlazar nada que el CLI no
consideraría candidato):

- Gasto de una cuenta `bank`/`credit_card` del mismo usuario, sin otro ticket enlazado, a ±2 días de
  la compra y con glosa que calza con el formato del comercio (MERCADONA). La glosa es obligatoria.
- Misma moneda: monto exacto. Otra moneda: tasa implícita dentro de ±15 % de la tasa de respaldo
  (`RECEIPT_FX_FALLBACK_RATE_MICRO`; en la web no hay corrida para la mediana). Sin respaldo para el
  par, no hay candidatos FX.
- Los exactos ganan: si hay alguno, solo se listan los exactos; si no, los FX en banda por cercanía
  a la referencia. Se listan **todos**, sin exigir unicidad ni brecha de 2 pp.
- Los tickets en efectivo no tienen enlace manual (el CLI tampoco los enlaza).
- Al enlazar se valida de nuevo en el servidor (`checkManualLink`): acepta un FX en banda aunque
  existan exactos (es un monto que calza). El `update` es una sola sentencia con el mismo guard que
  `receipts-sync` (`transaction_id is null`, usuario, tipo, cuenta, monto); el índice único
  `receipts_transaction_id_uq` es la garantía final.
- El enlace manual persiste: el CLI solo reintenta tickets con `transaction_id is null` y excluye
  de los candidatos los movimientos que ya tienen ticket.
- **Desenlazar** pone `transaction_id` y `fx_rate_micro` en `null`. No hay marca «no reenlazar»
  (exigiría migración): si el ticket tiene ≤ 60 días y un único candidato, la próxima corrida de
  `receipts-sync` puede volver a enlazarlo. Para corregir un enlace equivocado, desenlaza y elige
  otro candidato en la misma pantalla.

Consulta de la ventana (scripts, postgres.js, parametrizada):

```sql
select t.id, t.occurred_at::text as occurred_at, t.amount_minor::text as amount_minor, t.note,
       a.id as account_id, a.name as account_name
from transactions t
join accounts a on a.id = t.account_id and a.user_id = $1
where t.user_id = $1
  and t.type = 'expense'
  and a.type in ('bank', 'credit_card')
  and t.occurred_at between $3::date and $4::date
  and not exists (select 1 from receipts r where r.user_id = $1 and r.transaction_id = t.id)
```

### Decisiones de implementación (R4)

- `payment_method = 'other'` se busca igual que `card`; solo `cash` no busca.
- Un ticket con un único candidato es `review` solo si ese movimiento es además el **único**
  candidato de otro ticket; si es uno de varios candidatos de otro, el primero se enlaza.
- Los reintentos (tickets del comercio sin enlace con `purchased_on` de los últimos 60 días) se
  emparejan junto con los nuevos, en la misma llamada a `planReceiptLinks`.
- `planReceiptLinks` revalida los filtros del SQL (moneda, tipo de cuenta, tipo, glosa, ventana,
  monto, ya enlazado); la consulta ya excluye los enlazados.
- El `update` de enlace exige además `a.type in ('bank', 'credit_card')` y `merchant`.

### Escritura (`--commit`, una transacción)

1. `insert into imports (user_id, file_name, row_count)` solo si hay tickets `create`.
2. `insert into receipts (...) values (...) on conflict (user_id, merchant, external_id) do nothing
   returning id, external_id` — si devuelve menos filas de las esperadas (otra corrida en paralelo),
   se aborta con `conflict`.
3. `insert into receipt_items (...)` con el `user_id` y el `receipt_id` devueltos.
4. Por cada `link`:
   ```sql
   update receipts r set transaction_id = $tx, fx_rate_micro = $fx, updated_at = now()
   where r.id = $receiptId and r.user_id = $1 and r.transaction_id is null
     and exists (select 1 from transactions t join accounts a on a.id = t.account_id and a.user_id = $1
                 where t.id = $tx and t.user_id = $1 and t.type = 'expense'
                   and <monto>)
   -- exacto ($fx null):  t.amount_minor = r.total_minor and a.currency = r.currency
   -- otra moneda:        t.amount_minor = $txAmount     and a.currency <> r.currency
   ```
   0 filas ⇒ abortar con `conflict`. El índice único de `transaction_id` es la garantía final contra
   dos tickets en un movimiento.
5. Cualquier error ⇒ rollback completo.

## 7. Pantallas en la app

Todas son Server Components dentro de `<Suspense>`, reciben `userId` de `requireUser()` y leen con
funciones nuevas en `src/server/receipts.ts` (SQL con parámetros, todo filtrado por `user_id`,
agregado en SQL, `sum()` casteado a `bigint` y mapeado con `Number`). Formato es-CL con
`formatMoney`. Gráficos en **SVG propio**, sin librería (como la dona del dashboard). Sin
`"use client"` salvo controles de filtro si hicieran falta. Entrada: botón «Tickets» en el encabezado
de `/movimientos` (sin ítem nuevo en la navegación en v1).

### 7.1 Icono en `/movimientos`

`listTransactionsQuery` suma un `left join receipts r on r.transaction_id = transactions.id and
r.user_id = $userId` y devuelve `receiptId` (a lo sumo uno por el índice único). Sin consulta extra.
Las filas con ticket muestran un icono `ReceiptText` (lucide) que enlaza a `/tickets/<id>`.

### 7.2 `/tickets` — listado y resumen mensual (3 consultas en paralelo; 1 al paginar)

Listado por cursor `(purchased_on, id)` de 50 (+1), `?cursor=YYYY-MM-DD_<uuid>` validado con zod:

```sql
select r.id, r.merchant, r.purchased_on::text, r.purchased_time::text, r.total_minor, r.currency,
       r.store_code, r.transaction_id,
       count(i.id)::int as line_count, coalesce(sum(i.quantity), 0)::int as units
from receipts r
left join receipt_items i on i.receipt_id = r.id and i.user_id = $1
where r.user_id = $1
  and ($2::date is null or (r.purchased_on, r.id) < ($2::date, $3::uuid))
group by r.id
order by r.purchased_on desc, r.id desc
limit 51
```

Resumen de los últimos 12 meses (tamaño de la cesta y gasto por mes):

```sql
select to_char(r.purchased_on, 'YYYY-MM') as month, r.currency,
       sum(r.total_minor)::bigint as spent_minor, count(*)::int as visits,
       (sum(r.total_minor) / count(*))::bigint as avg_ticket_minor
from receipts r
where r.user_id = $1 and r.purchased_on >= $2::date   -- $2 = día 1 del mes actual − 11 meses
group by 1, 2
order by 1 desc, 2
```

Comparación con el presupuesto: `listBudgetsWithProgress(userId, …)` (usa `listBudgetsSql`) y se
muestra el presupuesto mensual de la categoría «Comida» (prefiere EUR; si no, cualquier moneda), con gasto
convertido según docs/architecture.md (filtrar una fila ya agregada no es agregar en JS). El presupuesto cuenta todo el gasto de «Comida», no solo Mercadona:
se rotula así. Barras horizontales en SVG por mes.

### 7.3 `/tickets/[id]` — detalle (1 consulta)

`id` validado con `z.uuid()`; inexistente o ajeno ⇒ `notFound()`.

Una sola consulta (`receiptDetailSql` en `src/server/receipts.ts`, sin `group by`): la fila del
ticket con el movimiento enlazado y la cuenta, las líneas en una subconsulta correlacionada
(`json_agg` por `line_no`) y, si no hay enlace ni es efectivo, una subconsulta `candidates` con los
gastos de la ventana de ±2 días (tipo, cuenta, usuario, sin ticket, monto exacto si es la misma
moneda; máx. 100 filas). El filtro final (glosa y banda FX) lo hace `manualLinkOptions`, la misma
regla pura del CLI.

Muestra cabecera (fecha, hora, tienda, total, medio de pago), estado del enlace («Enlazado a
<cuenta> el <fecha>» con link a `/movimientos?from=<fecha>&to=<fecha>`, o «Sin movimiento
enlazado»; en otra moneda, la fila «Tipo de cambio: 1 € = 1.120 CLP el DD-MM-YYYY»), el botón
«Desenlazar» cuando hay enlace, la card «Elegir movimiento» cuando no lo hay (ver
[enlace manual](#enlace-manual-desde-la-web-125)), y la tabla de líneas; cada descripción enlaza a `/tickets/productos/<productKey
codificado>`.

### 7.4 `/tickets/productos` — top de productos (1 consulta)

`?orden=gasto|frecuencia` (defecto `gasto`), `?desde=&hasta=` (defecto últimos 12 meses; máx. 366
días, como el dashboard). Ranking acotado a 50 filas (no es un listado completo: sin cursor).

```sql
select i.product_key, max(i.description) as description, r.currency,
       sum(i.total_minor)::bigint as spent_minor,
       count(distinct i.receipt_id)::int as visits,
       sum(i.quantity)::int as units,
       sum(i.weight_g)::bigint as weight_g
from receipt_items i
join receipts r on r.id = i.receipt_id and r.user_id = $1
where i.user_id = $1 and r.purchased_on between $2::date and $3::date
group by i.product_key, r.currency
order by (case when $4 = 'frecuencia' then count(distinct i.receipt_id) else 0 end) desc,
         sum(i.total_minor) desc, i.product_key
limit 50
```

### 7.5 `/tickets/productos/[key]` — evolución del precio (2 consultas en paralelo)

`key` decodificado y validado con zod (`string`, 1–120, `^[A-Z0-9 ]+$`); sin filas ⇒ `notFound()`.

Puntos de precio (últimos 100):

```sql
select r.purchased_on::text, r.id as receipt_id, r.currency, i.quantity, i.weight_g,
       coalesce(i.unit_price_minor, i.total_minor) as price_minor,
       (i.weight_g is not null) as per_kg, i.total_minor
from receipt_items i
join receipts r on r.id = i.receipt_id and r.user_id = $1
where i.user_id = $1 and i.product_key = $2
order by r.purchased_on desc, r.id desc
limit 100
```

(`coalesce` es correcto porque con `quantity = 1` el ticket no trae `P. Unit` y el importe es el
precio unitario.)

Gasto mensual en ese producto (últimos 12 meses):

```sql
select to_char(r.purchased_on, 'YYYY-MM') as month, r.currency,
       sum(i.total_minor)::bigint as spent_minor, sum(i.quantity)::int as units
from receipt_items i
join receipts r on r.id = i.receipt_id and r.user_id = $1
where i.user_id = $1 and i.product_key = $2 and r.purchased_on >= $3::date
group by 1, 2
order by 1 desc
```

Gráfico de línea en SVG (`<polyline>`) del precio por fecha; si mezcla precio por unidad y por kg,
se dibujan solo los del tipo más frecuente y se avisa.

### Consultas por pantalla

| Pantalla | Viajes a la DB |
|---|---|
| `/movimientos` | sin cambio (3; el join va en la consulta existente) |
| `/tickets` | 3 en paralelo (listado, resumen mensual, presupuestos); 1 al paginar con `?cursor` |
| `/tickets/[id]` | 1 (+3 por enlace manual: 2 lecturas en paralelo y 1 `update`; 1 por desenlace) |
| `/tickets/productos` | 1 |
| `/tickets/productos/[key]` | 2 en paralelo |
| `pnpm receipts-sync` (local) | ~5 por corrida (+1 transacción con `--commit`) |

Sin polling, sin cron, sin `next/image` remoto, sin fetch del cliente.

## 8. Privacidad

- **Nunca se guardan**: NIF de la empresa, dirección y teléfono de la tienda, `OP`, últimos 4 de la
  tarjeta, `AUT`, `ARC`, `AID`, marca de la tarjeta, remitente, asunto, `message-id`, el PDF y el
  HTML. El tipo `ParsedReceipt` no tiene campos para ellos.
- **Se ocultan en logs**: el refresh token, el access token y el `client_secret`
  (`addSecret`). El resto de la salida (email, tablas, motivos de `review`) se muestra sin
  enmascarar (herramienta personal, #102).
- Los PDF se bajan **en memoria** y no se escriben en disco.
- **Nunca se commitean muestras reales** (PDF, texto extraído, capturas). Los fixtures de tests se
  escriben a mano con valores inventados. Los hallazgos en issues van enmascarados.
- Refresh token solo en el **Llavero** de macOS; credenciales del cliente OAuth en `.env.local`.
  Nada por argv.
- Scope mínimo `gmail.readonly`.
- La CLI recibe el usuario por `--email`; en la web todo pasa por `src/server/*` con el `userId` de
  `requireUser()`, y toda consulta filtra por `user_id`.

## 9. Fuera de v1

- Subida del PDF desde la web (solo CLI en v1).
- Categoría por línea (Lácteos, Carne, Limpieza…) y si reutiliza `categories`.
- Desglose de IVA guardado (`receipt_vat`).
- Otros comercios (Consum, Lidl, Carrefour, Jumbo/Lider): se agregan como formatos del registro.
- Fuente de correo alternativa (carpeta local, conector de Claude).
- Lectura del HTML del cuerpo del correo.
- Ítem «Tickets» en la navegación principal.

## 10. POR VERIFICAR (requiere al usuario)

Bloquean partes concretas del plan de implementación (indicado en cada punto). Los resultados se
anotan **enmascarados** en la issue #68 o en la issue hija correspondiente.

1. **Remitente y asunto** — **verificado** en #83: `ticket_digital@mail.mercadona.com`; el filtro excluye los pedidos online (`no-reply-online@mercadona.es`).
   1. En Gmail, abre un correo con un ticket de Mercadona.
   2. Anota el remitente exacto (solo la dirección) y el asunto, reemplazando números variables por
      `N`.
   3. Prueba en la barra de búsqueda: `from:(<remitente>) has:attachment filename:pdf after:2026/01/01`
      y anota cuántos resultados salen y si todos son tickets.
2. **¿El cuerpo trae HTML del ticket?** (informativo; v1 usa el PDF).
   1. En el correo, menú ⋮ → «Mostrar original».
   2. Busca `Content-Type: text/html` y si contiene las líneas del ticket (`FACTURA SIMPLIFICADA`).
   3. Anota sí/no. No copies el HTML.
3. **Más muestras** (bloquea cerrar las regex de granel, varias unidades, descuentos y devoluciones
   en R2; sin ellas R2 entrega Mercadona con esos casos en `review`).
   1. Reúne ≥ 5 tickets, incluyendo: un producto a granel (fruta o carne al peso), un producto con
      varias unidades, y si existe, un descuento, una devolución o una bolsa.
   2. Para cada caso, copia en la issue **solo las filas de la sección de productos** con los
      números reemplazados por dígitos inventados de la misma longitud y la misma disposición de
      columnas (p. ej. `2  YOGUR NATURAL X6  1,23  2,46`; `PLATANO` / `0,532 kg  2,99 €/kg  1,59`).
   3. Indica el medio de pago de cada ticket (tarjeta, efectivo, otro) sin dígitos de tarjeta.
4. **Cliente OAuth y prueba de 7 días** (bloquea la entrega de R3).
   1. En <https://console.cloud.google.com/> crea un proyecto (p. ej. `moneytor-receipts`).
   2. «APIs y servicios» → «Biblioteca» → habilita **Gmail API**.
   3. «Pantalla de consentimiento de OAuth» (Google Auth Platform): tipo **External**; completa
      nombre de la app y email de soporte; agrega el scope `.../auth/gmail.readonly`.
   4. «Clientes» → «Crear cliente» → tipo **App de escritorio**. Copia el ID y el secreto a
      `.env.local` como `GMAIL_OAUTH_CLIENT_ID` y `GMAIL_OAUTH_CLIENT_SECRET` (nunca en el repo ni
      en la issue).
   5. «Público» → **Publicar app** (estado **In production**). No pidas verificación.
   6. Cuando exista R3: `pnpm receipts-sync auth`, acepta la pantalla «Google no ha verificado esta
      app» (*Configuración avanzada → Ir a …*), y comprueba que se guardó:
      `security find-generic-password -s moneytor.receipts-sync.gmail -a refresh_token` (sin `-w`).
   7. Corre `pnpm receipts-sync mercadona --email <email> ` (dry-run) ese día y **de nuevo pasados 8
      días**; anota si la segunda corrida funcionó sin volver a autorizar.
   8. Anota si la consola exigió algo más para publicar (dominio, política de privacidad).
   - **Resuelto (#125):** la fila era el estacionamiento gratuito (`1 PARKING 0,00` +
     `ENTRADA hh:mm SALIDA hh:mm`); el parser ahora las omite. Pendiente confirmar con una muestra
     catalana si usa `SORTIDA`/`APARCAMENT`.
5. **Primera corrida real**: dry-run y luego `--commit` con `--email <email de moneytor>`, solo el
   usuario o con su pedido explícito; nunca contra la DB de producción para pruebas. Anota cuántos
   tickets enlazaron solos, cuántos quedaron pendientes y cuántos en `review`.

## 11. Plan de implementación

PRs en orden; cada una es una issue hija lista para el pipeline (título y descripción en español).
Todas cumplen `pnpm check` en verde y las reglas de Seguridad y Bancos de `CLAUDE.md`.

### R1 — Schema y migración de tickets (`receipts`, `receipt_items`)

- **Alcance:** enum `receipt_payment_method`, tablas `receipts` y `receipt_items` exactamente como
  en la [sección 5](#5-modelo-de-datos), tipos `Receipt`, `NewReceipt`, `ReceiptItem`,
  `NewReceiptItem`; migración `drizzle/0007_receipts.sql` con `pnpm db:generate`; actualizar el
  modelo de datos y la lista de índices en `docs/architecture.md`.
- **Archivos:** `src/db/schema.ts`, `drizzle/0007_receipts.sql`, `drizzle/meta/*`,
  `docs/architecture.md`.
- **Depende de:** nada.
- **Criterios de aceptación:**
  - `pnpm db:generate` no genera cambios adicionales tras la migración commiteada.
  - `pnpm db:migrate` sobre una rama de Neon de desarrollo crea las tablas; en Drizzle Studio se ven
    `receipts` y `receipt_items` con sus índices y checks.
  - Insertar a mano dos `receipts` con el mismo `(user_id, merchant, external_id)` falla por
    `receipts_user_merchant_external_id_uq`; dos tickets con el mismo `transaction_id` fallan por
    `receipts_transaction_id_uq`.
  - Borrar un `imports` borra sus `receipts` y `receipt_items`; borrar el movimiento deja
    `transaction_id = null`.

### R2 — Parser puro de tickets de Mercadona con tests

- **Alcance:** `src/lib/receipt-formats/` (`types.ts`, `rows.ts`, `product-key.ts`, `mercadona.ts`,
  `mercadona.fixture.ts`, `index.ts`) según las secciones 2 y 3, sin dependencias nuevas (no usa
  `unpdf`). Casos verificados (Cnt. = 1) completos; varias unidades y granel con las regex
  provisionales; descuentos y devoluciones ⇒ `review`.
- **Archivos:** los de arriba + `rows.test.ts`, `product-key.test.ts`, `mercadona.test.ts`.
- **Depende de:** nada (puede ir en paralelo con R1). Se refina cuando el usuario aporte las
  muestras de la sección 10.3.
- **Criterios de aceptación:**
  - `pnpm test` cubre: ticket de 3 líneas válido (fecha, hora, factura, tienda, total, líneas,
    `vatRateBp = null` con dos tipos de IVA y `1000` con uno solo); descripción que empieza con
    número (`24 HUEVOS …`); `P. Unit` relleno con `quantity × unit = importe`; sublínea de granel;
    totales que no cuadran ⇒ `ok: false`; falta FACTURA SIMPLIFICADA ⇒ `ok: false`; fila
    desconocida en productos ⇒ `ok: false`; `TELÉFONO` partido en dos filas no rompe el parseo;
    `groupTextItems` agrupa por `y` con tolerancia y ordena por `x`.
  - `ParsedReceipt` no contiene NIF, dirección, teléfono, OP, tarjeta, AUT ni AID (test que
    serializa el resultado y busca los valores del fixture).
  - Los fixtures usan solo valores inventados (`A-00000000`, `0000-000-000000`, `**** 0000`).

### R3 — CLI `receipts-sync`: autorización de Gmail, lectura de tickets y dry-run

- **Alcance:** `pnpm receipts-sync auth` y `pnpm receipts-sync mercadona --email … [--since]
  [--until]` en dry-run (sin escritura): OAuth de escritorio con PKCE y loopback, refresh token en
  el Llavero vía `security -i` por stdin, fuente Gmail por REST, extracción con `unpdf`
  (`extractTextItems`) → `groupTextItems` → parser, detección de `skip:existing` contra la DB y tabla
  enmascarada. Manejo de `invalid_grant`, tope de 500 mensajes, lock. Agrega la dependencia
  `unpdf`, el script `receipts-sync` en `package.json`, la fila del comando en la tabla de
  `CLAUDE.md` y una sección en `docs/receipts.md` («Uso»). Generaliza el mensaje de la regla de
  ESLint de `scripts/` para que mencione también receipts-sync.
- **Archivos:** `scripts/receipts-sync/cli.ts`, `scripts/receipts-sync/core/{args,oauth,keychain,gmail,pdf,repo,render}.ts`
  con tests de lo puro (`args`, construcción de la URL de OAuth y de la query de Gmail, parseo de
  `parts`, decodificación base64url, mapeo de errores HTTP → códigos), `package.json`,
  `pnpm-lock.yaml`, `eslint.config.mjs`, `CLAUDE.md`, `docs/receipts.md`.
- **Depende de:** R1 (lee `receipts` para `skip:existing`) y R2. La prueba real requiere 10.1 y 10.4.
- **Criterios de aceptación:**
  - `pnpm receipts-sync --help` muestra comandos y flags; `--email` faltante ⇒ código 2.
  - Sin refresh token en el Llavero ⇒ mensaje «Ejecuta `pnpm receipts-sync auth`» y código 10.
  - (Requiere al usuario y su cuenta de Google) `pnpm receipts-sync auth` abre el navegador, guarda
    el token y `security find-generic-password -s moneytor.receipts-sync.gmail -a refresh_token`
    lo encuentra; el token no aparece en la salida ni en `ps`.
  - (Requiere al usuario) dry-run lista sus tickets con acción `create`/`skip:existing`/`review` y
    no escribe nada (conteo de `receipts` igual antes y después).
  - Ningún PDF queda en disco (`git status` limpio, sin archivos nuevos en `/tmp` del proceso).
  - Los tests no usan red, Llavero ni DB.

### R4 — Emparejamiento con el movimiento y escritura con `--commit`

- **Alcance:** `planReceiptLinks` puro en `src/lib/receipt-formats/match.ts` (sección 6) con tests;
  consulta de ventana y escritura transaccional en `scripts/receipts-sync/core/{repo,commit}.ts`;
  reintento de enlace para tickets sin enlace de los últimos 60 días; fila de `imports`
  `receipts-sync:mercadona <since>..<until>`; en `src/components/imports/recent-imports.tsx` y
  `undo-import-button.tsx`, si `fileName` empieza con `receipts-sync:`, decir «N tickets» en vez
  de «N movimientos»; documentar en `docs/receipts.md`.
- **Archivos:** `src/lib/receipt-formats/match.ts`, `match.test.ts`,
  `scripts/receipts-sync/core/{repo,commit,render}.ts`, `scripts/receipts-sync/cli.ts`,
  `src/components/imports/recent-imports.tsx`, `src/components/imports/undo-import-button.tsx`,
  `docs/receipts.md`.
- **Depende de:** R3.
- **Criterios de aceptación:**
  - Tests de `planReceiptLinks`: 1 candidato ⇒ link; 0 ⇒ pendiente; 2 ⇒ review; fuera de ±2 días,
    otra moneda, cuenta `cash`, `income`, glosa sin MERCADONA o movimiento ya enlazado ⇒ no es
    candidato; dos tickets con el mismo único candidato ⇒ ambos review; efectivo ⇒ no busca.
  - (Requiere al usuario) `--commit` crea los tickets y los enlaza; una segunda corrida igual
    termina con todo `skip:existing` y 0 escrituras.
  - (Requiere sesión de Google) en `/movimientos/importar` aparece «receipts-sync:mercadona …» con
    «N tickets»; «Deshacer» borra los tickets y sus líneas y no toca ningún movimiento.
  - Toda consulta del script recibe `userId` y filtra por `user_id`; el `update` de enlace valida
    usuario, tipo, monto y moneda en el `WHERE`.

### R5 — Detalle del ticket y acceso desde `/movimientos`

- **Alcance:** `src/server/receipts.ts` con `listReceipts(userId, cursor)` y
  `getReceiptDetail(userId, id)` (secciones 7.2 listado y 7.3); `receiptId` en
  `listTransactionsQuery` y `TransactionListItem`; icono `ReceiptText` en la fila del movimiento;
  páginas `/tickets` (solo listado) y `/tickets/[id]`; botón «Tickets» en el encabezado de
  `/movimientos`; actualizar «Consumo estimado» en `docs/architecture.md`.
- **Archivos:** `src/server/receipts.ts`, `src/server/transactions.ts`, `src/lib/transactions.ts`,
  `src/lib/receipts.ts` (tipos y cursor), `src/components/transactions/transaction-row-summary.tsx`,
  `src/components/receipts/*`, `src/app/(app)/tickets/page.tsx`,
  `src/app/(app)/tickets/[id]/page.tsx`, `src/app/(app)/movimientos/page.tsx`,
  `docs/architecture.md`.
- **Depende de:** R1 (datos reales tras R4).
- **Criterios de aceptación (requieren sesión de Google):**
  - En `/movimientos`, un gasto de Mercadona con ticket enlazado muestra el icono; al pulsarlo abre
    `/tickets/<id>` con fecha, hora, tienda, total en `€`, medio de pago, «Enlazado a <cuenta>» y
    las líneas con importes en formato es-CL.
  - `/tickets` lista los tickets del más nuevo al más antiguo, 50 por página con «Ver más» por
    cursor.
  - `/tickets/<uuid de otro usuario>` y `/tickets/no-es-uuid` ⇒ 404.
  - `/movimientos` sigue haciendo 3 consultas por carga.

### R6 — Pantallas de análisis de tickets

- **Alcance:** resumen mensual con presupuesto «Comida» en `/tickets` (7.2), `/tickets/productos`
  (7.4) y `/tickets/productos/[key]` (7.5) con gráficos en SVG propio; funciones en
  `src/server/receipts.ts`; validación zod de search params y del `key`.
- **Archivos:** `src/server/receipts.ts`, `src/lib/receipts.ts`, `src/components/receipts/*`,
  `src/app/(app)/tickets/page.tsx`, `src/app/(app)/tickets/productos/page.tsx`,
  `src/app/(app)/tickets/productos/[key]/page.tsx`, `docs/architecture.md`.
- **Depende de:** R5.
- **Criterios de aceptación (requieren sesión de Google):**
  - `/tickets` muestra barras de los últimos 12 meses con gasto, visitas y ticket medio por mes, y
    el presupuesto mensual de «Comida» en EUR si existe (rotulado como de toda la categoría).
  - `/tickets/productos` ordena por gasto; `?orden=frecuencia` ordena por visitas; máximo 50 filas;
    `?desde`/`?hasta` inválidos caen al defecto.
  - `/tickets/productos/<key>` muestra la línea de precio y el gasto mensual del producto; un `key`
    inexistente ⇒ 404.
  - Ninguna agregación en JS (solo formato); sin librerías de gráficos nuevas en `package.json`.

## 12. Uso

**Requisitos:** macOS (Llavero), Node 24 y un `.env.local` en la raíz del repo (ignorado por git) con
`DATABASE_URL`, `GMAIL_OAUTH_CLIENT_ID` y `GMAIL_OAUTH_CLIENT_SECRET`. Nunca pongas estos valores en
issues ni en el repo.

**Cliente OAuth (una vez):** en <https://console.cloud.google.com/> crea el proyecto
`moneytor-receipts`; habilita **Gmail API**; en la pantalla de consentimiento (Google Auth Platform)
elige **External**, nombre y email de soporte, y el scope `.../auth/gmail.readonly`; crea un cliente
tipo **App de escritorio**; en «Público» publica la app (In production, sin pedir verificación).

**Comandos**

```bash
pnpm receipts-sync auth                                   # una vez: abre el navegador y guarda el refresh token en el Llavero
pnpm receipts-sync mercadona --email <email>              # dry-run con el rango por defecto
pnpm receipts-sync mercadona --email <email> --commit     # guarda los tickets nuevos y los enlaza
pnpm receipts-sync mercadona --email <email> --since 2026-01-01 --until 2026-03-31
```

`auth` acepta «Google no ha verificado esta app» (*Configuración avanzada → Ir a …*) y el permiso de
solo lectura. El token se guarda con `security -i` por stdin (nunca en argv) bajo el servicio
`moneytor.receipts-sync.gmail`. Sin `--since`, el rango parte 7 días antes del último ticket guardado
(o 30 días atrás si no hay ninguno). Máximo 500 correos por corrida.

**Salida:** una tabla `Fecha | Tienda | Total | Líneas | Acción | Enlace` y un resumen. Acciones:

- `create`: ticket nuevo que `--commit` guardaría.
- `skip:existing`: ya está en la base (mismo comercio y número de factura).
- `skip:duplicado`: el mismo ticket llegó en dos correos.
- `review: …`: el PDF no se pudo leer o el parser lo rechazó (la tabla trunca el motivo a 80
  caracteres; tras la tabla se imprime «Detalle de tickets en revisión» con el motivo completo).

Columna `Enlace`: `link → <cuenta> <fecha>` (en otra moneda, con ` · 1 € = 1.120 CLP`), `pendiente`, `review: N candidatos`,
`review: candidato compartido` o `efectivo`.

`--commit` escribe todo en una transacción y, si crea tickets, agrega una fila
`receipts-sync:mercadona <since>..<until>` en «Últimas importaciones» de `/movimientos/importar`.
«Deshacer importación» borra esos tickets y sus líneas sin tocar movimientos. Una segunda corrida
igual no escribe nada.

**Códigos de salida:** 2 uso, 3 configuración, 4 usuario no encontrado, 10 autorización (ejecuta
`pnpm receipts-sync auth`), 16 red (incluye «cuota de Gmail agotada: espera un minuto y vuelve a correr»), 21 conflicto (otra corrida o una edición cambió los datos; vuelve a correr), 22 base de datos,
23 otra corrida en curso (lock `.bank-sync/receipts-sync.lock`).

**Revocar:** `security delete-generic-password -s moneytor.receipts-sync.gmail -a refresh_token` y
quitar el acceso en <https://myaccount.google.com/permissions>.

**Ritmo:** una corrida larga va a ~4 llamadas por segundo y puede pausar por cuota de Gmail (se reintenta sola; si se agota, sale con el código 16).
