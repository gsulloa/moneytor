// Constantes del proveedor Santander España (URLs, endpoints capturados, textos). Sin lógica de red.

export const SAN_HOST = "particulares.bancosantander.es";
export const SAN_ORIGIN = `https://${SAN_HOST}`;
export const SAN_HOME_URL = `${SAN_ORIGIN}/oneweb/`;
export const SAN_ACCOUNTS_URL = `${SAN_ORIGIN}/oneweb/accounts`;
export const SAN_LOGGED_IN_PATHS = ["/oneweb/global-position", "/oneweb/accounts"] as const;

/** Patrones sobre `new URL(url).pathname` (sin query). */
export const SAN_API = {
  gp: /^\/oneweb\/api\/v1\/gp$/,
  account: /^\/oneweb\/api\/v1\/retail_accounts\/([A-Z]{2}\d{2}[A-Z0-9]{10,30})$/,
  transactions: /^\/oneweb\/api\/v1\/retail_accounts\/([A-Z]{2}\d{2}[A-Z0-9]{10,30})\/transactions$/,
} as const;

/** Nombre accesible exacto del link de paginación (getByRole("link", { name, exact: true })). */
export const SAN_MORE_LINK_NAME = "Ver más movimientos";
export const SAN_TIMEOUTS = {
  nav: 60_000,
  urlCheck: 20_000,
  firstData: 45_000,
  page: 30_000,
  settle: 8_000,
} as const;
export const SAN_MAX_PAGES = 40;
/** Pausa entre clics («ritmo humano»). */
export const SAN_PAUSE = { min: 1500, max: 3500 } as const;
/** Nunca se hace clic en estos (documentación + test: el único selector usado es SAN_MORE_LINK_NAME). */
export const SAN_NEVER_CLICK = [
  "Transferir",
  "Bizum",
  "Pagar",
  "Financia tu recibo",
  "Apagar",
  "Bloquear",
  "Cancelar",
  "Modificar límites",
  "Cerrar sesión",
  "Salir",
] as const;

export const SAN_MSG = {
  needsConnect:
    "Santander España requiere --connect: abre tu Chrome con `pnpm bank-sync chrome`, inicia sesión en Santander (y confirma la SCA) y corre `pnpm bank-sync santander-es --email … --connect`.",
  login: "Inicia sesión en Santander (y confirma la SCA) en tu Chrome y vuelve a correr.",
  sca: "Santander pide una confirmación adicional (SCA). Confírmala en tu Chrome (app Santander o SMS) y vuelve a correr.",
  noData:
    "Santander no devolvió las cuentas a tiempo. Abre «Cuentas» en tu Chrome para comprobar que carga y vuelve a correr.",
  unknownFormat: "Santander devolvió las cuentas en un formato desconocido; corre con --capture y revisa.",
} as const;
