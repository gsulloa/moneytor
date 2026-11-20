# Fixtures de Banco Falabella

Fixtures sintéticas que reproducen la estructura observada el 2026-11-07 (ver comentario de hallazgos en #30). No contienen datos reales. Para regenerarlas: correr con `--capture .bank-sync/captures`, tener en cuenta que las capturas contienen datos reales (nombres, RUT, cuentas): no las copies; copia solo la estructura con valores inventados.
- `cmr-facturado-paginado.html`: estructura del paginador de facturados observada el 2026-11-20 (#137): 3 páginas inventadas; la real usa 20 filas por página.
