# Fixtures de Wise

- Se armaron a mano con la forma de campos de la documentación legacy de Wise
  (`https://docs.wise.com/api-reference/legacy/profile/profilelist.md`,
  `.../balance/balancelist.md` y `.../balance-statement/balancestatementget.md`). La doc no trae
  un JSON completo de ejemplo. Todos los valores y nombres son ficticios; no hay datos reales.
- Para reemplazarlas por capturas reales, corre `pnpm bank-sync wise ... --capture .bank-sync/captures`,
  revisa los archivos y quita cualquier dato personal que quede.
- Para la corrida manual contra un servidor local de fixtures:
  `WISE_MOCK_SCA=1 WISE_MOCK_PUBLIC_KEY=/ruta/public.pem pnpm exec tsx scripts/bank-sync/providers/wise/mock-server.ts`
  y luego `WISE_API_BASE_URL=http://127.0.0.1:4010 WISE_API_TOKEN=test-token-123456 pnpm bank-sync wise ...`.

## Modo navegador (`fixtures/web/`)

- `activities-2026-10.json` y `balances.json` se armaron a mano con la forma observada en la
  inspección real de wise.com del 2026-11-07 (`POST /gateway/v1/profiles/{id}/activities/list/` y
  `GET /gateway/v4/profiles/{id}/balances`). Todos los valores, ids y nombres son ficticios.
- Para regenerarlos con datos reales: `pnpm bank-sync wise --email … --headful --capture .bank-sync/captures`,
  revisa y anonimiza los archivos de `.bank-sync/captures/` antes de copiarlos aquí.
- `activities-bs7.json`, `balances-bs7.json` y `detail-bridge.json` son **sintéticos**: reproducen las
  dos escenarios con valores inventados (envío puente de 1.000 EUR / 1.200.000 CLP y carga cancelada) y agregan tres casos supuestos (carga completada al jar, pago con tarjeta con
  conversión y movimiento EUR → EUR Bote).
- La forma de los JSON de detalle (`activities/{id}/details`, `v3 transfers`, `v3 quotes`,
  `v2 accounts`) **no está verificada**: los nombres de campo supuestos están todos en
  `web-details.ts`.
- Para regenerarlos, corre con `--capture` y revisa `detail-NN.json` y `gateway-paths.json`.
- `ownedByCustomer` (en `accounts[]` de `detail-bridge.json`) es un campo **oficial** del recipient v2
  de Wise (`docs.wise.com/api-reference/recipient/recipient.md`). La forma de las respuestas de perfil
  (`/gateway/vN/profiles[/id]`), de donde se lee el nombre del titular, **no está verificada**.
- `web/detail-combined-bs11.json` y `web/activities-bs11.json` reproducen, con valores ficticios, la forma real
  observada en la corrida con `--connect` del 2026-11-08: la respuesta combinada de `activities/{id}/details`
  (`{activityDetails, transfer, quotes, accounts}`, con `invoiceAmount`, `feeAmount`, `funding`,
  `accountSummary`, `ownedByCustomer` y `targetAccountDetailsOwnedByProfile`) quedó **verificada**.
  `detail-bridge.json` queda como forma supuesta antigua.
