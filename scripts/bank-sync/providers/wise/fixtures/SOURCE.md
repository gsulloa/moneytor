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
