# Wise fixtures

All names, identifiers, dates, account suffixes, amounts and references in these fixtures are invented test data. They are not anonymized personal statements. The bridge example pays 1,200,000 CLP (1,188,000 net plus a 12,000 fee) to receive 1,000 EUR.

API fixtures were hand-authored using the field shapes in Wise legacy documentation:
- https://docs.wise.com/api-reference/legacy/profile/profilelist.md
- https://docs.wise.com/api-reference/legacy/balance/balancelist.md
- https://docs.wise.com/api-reference/legacy/balance-statement/balancestatementget.md

Browser activity and balance response structures are modeled on browser observations; every sample value is synthetic. `web/activities-jar-19.json` models the observed shape of `INTERBALANCE` (`BALANCE_TRANSACTION`) and `BALANCE_ASSET_FEE` (`ACCRUAL_CHARGE`) activities; every value is synthetic. `web/activities-jar-24.json` holds two activity lists (`main`: global list; `jar`: the list a jar page returns, with the same send, internal move and top-ups plus a cancelled top-up and an out-of-range send); every value is synthetic. `web/detail-bridge.json` is a legacy assumed response shape. `web/detail-combined-bs11.json` models an observed combined response shape (`activityDetails`, `transfer`, `quotes`, `accounts`); unsupported gateway/profile field shapes remain assumptions documented in `web-details.ts`. `ownedByCustomer` is documented in https://docs.wise.com/api-reference/recipient/recipient.md.

For local mocked API tests, use `WISE_MOCK_SCA=1 WISE_MOCK_PUBLIC_KEY=/path/public.pem` with `mock-server.ts`, and `WISE_API_BASE_URL=http://127.0.0.1:4010 WISE_API_TOKEN=test-token-123456`. Never commit raw personal captures. When adding a fixture, preserve only the field structure and author all sample values from scratch.
