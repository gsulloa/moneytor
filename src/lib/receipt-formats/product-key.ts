// Clave de agrupación de productos de un ticket (evolución de precios).
import { normalizeDescription } from "../sync-engine/text.ts";

export const PRODUCT_KEY_MAX = 120;

/**
 * `Ñ` llega como `N` (normalizeDescription quita diacríticos): `PIÑA` y `PINA` comparten clave
 * a propósito. No quita tamaños: `LECHE ENTERA 1L` y `LECHE ENTERA 1,5L` son distintos.
 */
export function productKey(description: string): string {
  return normalizeDescription(description)
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PRODUCT_KEY_MAX)
    .trim();
}
