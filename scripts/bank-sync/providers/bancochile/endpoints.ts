// Endpoints y bodies del portal de personas de Banco de Chile (hallazgos reales 2026-11-07). Puro.

export const BCH_PORTAL_URL = "https://portalpersonas.bancochile.cl/persona/";
export const BCH_REST_BASE = "https://portalpersonas.bancochile.cl/mibancochile/rest/persona/";
export const BCH_HOME_URL_RE =
  /^https:\/\/portalpersonas\.bancochile\.cl\/mibancochile-web\/front\/persona\/index\.html/;
export const BCH_LOGIN_HOST = "login.portales.bancochile.cl";

export type BchMethod = "GET" | "POST";
/** `op` es un nombre legible para logs y errores. */
export type BchEndpoint = { method: BchMethod; path: string; op: string };

export const BCH_ENDPOINTS = {
  dataInicial: {
    method: "GET",
    path: "movimientos/get-data-inicial",
    op: "datos del cliente",
  },
  productos: {
    method: "GET",
    path: "selectorproductos/selectorProductos/obtenerProductos",
    op: "productos",
  },
  configMovimientos: {
    method: "POST",
    path: "movimientos/getConfigConsultaMovimientos",
    op: "configuración de cartola",
  },
  cartola: {
    method: "POST",
    path: "bff-pper-prd-cta-movimientos/movimientos/getCartola",
    op: "cartola",
  },
  noFacturados: {
    method: "POST",
    path: "tarjeta-credito-digital/movimientos-no-facturados",
    op: "no facturados",
  },
  fechasFacturacion: {
    method: "POST",
    path: "tarjetas/estadocuenta/fechas-facturacion",
    op: "fechas de facturación",
  },
  facturadoNacional: {
    method: "POST",
    path: "tarjetas/estadocuenta/nacional/resumen-por-fecha",
    op: "estado de cuenta nacional",
  },
  facturadoInternacional: {
    method: "POST",
    path: "tarjetas/estadocuenta/internacional/resumen-por-fecha",
    op: "estado de cuenta internacional",
  },
} as const satisfies Record<string, BchEndpoint>;

export function bchUrl(e: BchEndpoint): string {
  return BCH_REST_BASE + e.path;
}

export type BchHolder = { nombreCompleto: string; rut: string };
export type BchCheckingMeta = { ref: string; numero: string; mascara: string; claseCuenta: string };
export type BchCardMeta = {
  refClp: string;
  refUsd: string;
  last4: string;
  idTarjeta: string; // producto.id
  tipoTarjeta: string; // con espacios finales tal cual (D-10)
  mascara: string; // "****1111"
  nombreTarjeta: string; // nombre del label (D-10)
  tipoCliente: string; // "T" | "A" | …
  displayName: string; // "Visa Infinite" (trim) para el nombre de cuenta
};

export function cuentaSeleccionada(acc: BchCheckingMeta, h: BchHolder) {
  return {
    nombreCliente: h.nombreCompleto,
    rutCliente: h.rut,
    numero: acc.numero,
    mascara: acc.mascara,
    selected: true,
    codigoProducto: "CTD",
    claseCuenta: acc.claseCuenta,
    moneda: "CLP",
  };
}

export function configMovimientosBody(acc: BchCheckingMeta, h: BchHolder) {
  return { cuentasSeleccionadas: [cuentaSeleccionada(acc, h)] };
}

export function cartolaBody(
  acc: BchCheckingMeta,
  h: BchHolder,
  q: { fechaInicio: string; fechaFin: string; paginacionDesde: number },
) {
  return {
    cuentaSeleccionada: cuentaSeleccionada(acc, h),
    cabecera: {
      statusGenerico: true,
      paginacionDesde: q.paginacionDesde,
      fechaInicio: q.fechaInicio,
      fechaFin: q.fechaFin,
    },
  };
}

export function noFacturadosBody(card: BchCardMeta) {
  return {
    idTarjeta: card.idTarjeta,
    codigoProducto: "TNM",
    tipoTarjeta: card.tipoTarjeta,
    mascara: card.mascara,
    nombreTitular: card.nombreTarjeta,
    tipoCliente: card.tipoCliente,
  };
}

export function fechasFacturacionBody(card: BchCardMeta, h: BchHolder) {
  return {
    idTarjeta: card.idTarjeta,
    codigoProducto: "TNM",
    tipoTarjeta: card.tipoTarjeta,
    mascara: card.mascara,
    nombreTitular: h.nombreCompleto,
  };
}

/** `numeroCuenta` es opaco: se reenvía tal cual, sin decodificar. */
export function resumenPorFechaBody(
  card: BchCardMeta,
  h: BchHolder,
  fechaFacturacion: string,
  numeroCuenta: string,
) {
  return { ...fechasFacturacionBody(card, h), fechaFacturacion, numeroCuenta };
}
