# Fixtures de Banco de Chile

Estas fixtures son **sintéticas**: reproducen solo la forma (campos y tipos) de las respuestas del portal
de personas observadas el 2026-11-07. Titular, RUT, correo, números de cuenta, ids y glosas son inventados;
no hay ningún dato real.

Para regenerarlas a partir de una corrida real, usa `--capture .bank-sync/captures`, revisa a mano los
archivos: las capturas contienen datos reales, así que reemplaza cualquier dato personal por valores
inventados antes de versionarlos. Nunca copies capturas sin revisar.

- `productos.json`: incluye una cuenta corriente duplicada, línea de crédito, seguro y dos tarjetas.
- `cartola-p1.json` / `cartola-p2.json`: cartola paginada (hay un movimiento fuera del rango de octubre).
- `tc1111-*.json`: movimientos no facturados, fechas de facturación y estados de cuenta nacional e internacional.
