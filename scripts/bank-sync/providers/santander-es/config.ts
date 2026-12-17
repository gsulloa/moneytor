// Constantes del proveedor Santander España (URLs, endpoints capturados, textos). Sin lógica de red.

export const SAN_HOST = "particulares.bancosantander.es";
export const SAN_ORIGIN = `https://${SAN_HOST}`;
export const SAN_HOME_URL = `${SAN_ORIGIN}/oneweb/`;
export const SAN_ACCOUNTS_PATH = "/oneweb/accounts";
export const SAN_GLOBAL_POSITION_PATH = "/oneweb/global-position";
export const SAN_LOGGED_IN_PATHS = ["/oneweb/global-position", "/oneweb/accounts"] as const;

/** Patrones sobre `new URL(url).pathname` (sin query). `syst/` y la barra final son opcionales. */
export const SAN_API = {
  gp: /^\/oneweb\/api\/(?:syst\/)?v1\/gp\/?$/,
  account: /^\/oneweb\/api\/(?:syst\/)?v1\/retail_accounts\/([A-Z]{2}\d{2}[A-Z0-9]{10,30})\/?$/,
  transactions:
    /^\/oneweb\/api\/(?:syst\/)?v1\/retail_accounts\/([A-Z]{2}\d{2}[A-Z0-9]{10,30})\/transactions\/?$/,
} as const;

/** Nombre accesible exacto del link de paginación (getByRole("link", { name, exact: true })). */
export const SAN_MORE_LINK_NAME = "Ver más movimientos";
/** Menú lateral: botón que expande «Cuentas» y menuitem que lleva a /oneweb/accounts (ir directo a la URL redirige sin cargar datos). */
export const SAN_MENU_ACCOUNTS_BUTTON = "Cuentas";
export const SAN_MENU_ACCOUNTS_ITEM = "Cuentas, enlace de navegación";

/** Barra superior y menú lateral. Nombres accesibles (getByRole). */
export const SAN_NAV = {
  /** Disparador del desplegable «Cuentas ▾» (button, link o menuitem; exacto). */
  topTrigger: "Cuentas",
  /** Opción del desplegable / item que lleva a la lista o detalle de cuentas. */
  accountsOption:
    /^(?:mis |ver (?:mis |todas (?:las|mis) )?)?cuentas?(?: corrientes?)?(?:, enlace de navegación)?$/i,
  /** Hamburguesa del menú lateral. */
  menuButton: /^(?:abrir )?men[uú](?: principal)?$/i,
} as const;

/** Modal de publicidad: solo se cierra con su botón «X», nunca se acepta la oferta. */
export const SAN_PROMO = {
  dialogCss: '[role="dialog"], [role="alertdialog"], [aria-modal="true"]',
  /** Diálogos que NO son publicidad (seguridad/SCA): nunca se cierran. */
  skipText: /clave|c[oó]digo|sms|santander key|firma|confirma/i,
  closeName:
    /^\s*(?:cerrar|close|cerrar (?:el |la )?(?:modal|ventana|di[aá]logo|aviso|anuncio|publicidad|pop-?up))\s*$/i,
  closeCss:
    'button[aria-label*="cerrar" i]:not([aria-label*="sesi" i]), button[aria-label*="close" i], button[title*="cerrar" i]:not([title*="sesi" i]), button[class*="close" i]',
  /** Texto que nunca puede tener el botón que se clica en un diálogo. */
  neverText: /lo quiero|contratar|me interesa|acepto|aceptar|sesi[oó]n|solicitar/i,
} as const;

export const SAN_TIMEOUTS = {
  login: 180_000,
  nav: 60_000,
  urlCheck: 20_000,
  firstData: 45_000,
  page: 30_000,
  settle: 8_000,
  navStep: 10_000,
  quickUrl: 3_000,
  accountsUrl: 20_000,
  promoAppear: 4_000,
  promoHide: 5_000,
  aria: 5_000,
} as const;
export const SAN_MAX_PAGES = 40;
/** Respuestas de la API para el diagnóstico: primeras 50 antes de navegar a Cuentas, últimas 150 después. */
export const SAN_API_LOG = { before: 50, after: 150 } as const;
/** Pausa entre clics («ritmo humano»). */
export const SAN_PAUSE = { min: 1500, max: 3500 } as const;
/** Nunca se hace clic en estos (documentación + test: los únicos clics permitidos son los targets de SAN_NAV/menú lateral, el cerrar del modal y SAN_MORE_LINK_NAME). */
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
  "Lo quiero",
  "Contratar",
  "Me interesa",
  "Solicitar",
] as const;

export const SAN_MSG = {
  needsConnect:
    "Santander España requiere --connect o --launch-chrome. Con --launch-chrome el script abre tu Google Chrome y tú inicias sesión ahí: `pnpm bank-sync santander-es --email … --launch-chrome`. Con --connect: abre tu Chrome con `pnpm bank-sync chrome`, inicia sesión (y confirma la SCA) y corre `pnpm bank-sync santander-es --email … --connect`.",
  loginLaunch:
    "Inicia sesión en Santander y confirma Santander Key (SCA) en la ventana de Chrome que abrió el script. El script no escribe tu clave.",
  antibotLaunch:
    "Santander no entregó los datos de cuentas después del inicio de sesión en el Chrome que abrió el script (probable antibots, o la página cambió). Este es el resultado del intento: no se reintenta. Usa el import del .xls en /movimientos/importar.",
  login: "Inicia sesión en Santander (y confirma la SCA) en tu Chrome y vuelve a correr.",
  sca: "Santander pide una confirmación adicional (SCA). Confírmala en tu Chrome (app Santander o SMS) y vuelve a correr.",
  noData:
    "Santander no devolvió las cuentas a tiempo. Abre «Cuentas» en tu Chrome para comprobar que carga y vuelve a correr.",
  unknownFormat: "Santander devolvió las cuentas en un formato desconocido; corre con --capture y revisa.",
  navFailed:
    "No se pudo llegar a «Cuentas» en Santander (la página cambió o un aviso la tapa). Abre «Cuentas» en tu Chrome para comprobar que carga y vuelve a correr.",
  navFailedLaunch:
    "No se pudo llegar a «Cuentas» en el Chrome que abrió el script: la página de Santander cambió o un aviso la tapa. Este es el resultado del intento: no se reintenta. Revisa el diagnóstico local y usa el import del .xls en /movimientos/importar.",
  gpUnknownFormat:
    "Santander devolvió la posición global en un formato desconocido y la página de Cuentas no trajo la cuenta; corre con --capture y revisa.",
  promoStillVisible:
    "Santander: un aviso publicitario sigue abierto después de intentar cerrarlo con su botón «X»; se sigue igual.",
} as const;
