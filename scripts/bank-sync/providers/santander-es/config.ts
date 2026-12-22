// Constantes del proveedor Santander España (URLs, endpoints capturados, textos). Sin lógica de red.
import type { SanStop } from "./parse.ts";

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

/** Link/botón de paginación (getByRole link y, si no hay, button). Tolerante a «Ver más» y acentos. */
export const SAN_MORE_LINK = /^\s*(?:ver|cargar|mostrar)\s+m[aá]s(?:\s+movimientos)?\s*$/i;

/** Formulario de login (shadow DOM): nombres accesibles tolerantes. */
export const SAN_LOGIN = {
  docType: /documento seleccionado|tipo\s+(?:y\s+n[uú]mero\s+)?de\s+documento/i, // combobox («Documento seleccionado NIF») / select / getByLabel
  /** Tipos de documento conocidos: la capa por texto visible busca estos textos bajo el combobox. */
  docOptions: ["NIF", "CIF", "NIE", "Pasaporte", "Usuario"],
  /** Zona del popup respecto del combobox: desde 4 px por encima de su borde inferior hasta 400 px por debajo. */
  popupZone: { above: 4, below: 400 },
  /** Prefijo del nombre accesible del combobox; lo que sigue es el tipo elegido. */
  docTypeSelectedPrefix: /^\s*documento\s+seleccionado\s*:?\s*/i,
  document: /(?:n[uú]mero\s+de\s+)?(?:documento|usuario|nif|nie|dni)/i, // getByRole("textbox")
  password: /clave(?:\s+de\s+acceso)?|contrase[ñn]a/i, // getByLabel; respaldo input[type="password"]
  submit: /^\s*(?:acceso|acceder|accede|entrar|iniciar\s+sesi[oó]n)\s*$/i, // getByRole("button")
  /** Texto de error de credenciales/bloqueo (getByText, atraviesa el shadow DOM). */
  errorText: /incorrect|no (?:es )?v[aá]lid|err[oó]neo|revisa (?:los|tus) datos|bloquead/i,
  /** Textos fijos de ayuda del formulario (no son errores). Se aplica a texto normalizado (minúsculas, sin tildes), por oración. */
  helpText:
    /olvid|recuper|como (?:obtener|acceder|consigo)|primer acceso|ayuda|registrate|alta en|llama|telefono/,
} as const;
/** Barra superior y «Tus productos». Nombres accesibles (getByRole). */
export const SAN_NAV = {
  /** Nombre accesible de la barra superior (navigation, exacto). */
  mainNav: "mainMenuContainer",
  /** Disparador del desplegable «Cuentas ▾» (button; exacto). */
  topTrigger: "Cuentas",
  /** Opción del desplegable / item que lleva a la lista o detalle de cuentas. */
  accountsOption:
    /^(?:mis |ver (?:mis |todas (?:las|mis) )?|todas (?:las|mis) )?cuentas?(?: corrientes?)?(?:, enlace de navegación)?$/i,
  /** Botón del grupo de cuentas en «Tus productos» («1 Cuenta», «2 Cuentas»). */
  productsGroup: /^\s*\d+\s+cuentas?\s*$/i,
} as const;

/** Modal de publicidad: solo se cierra con su botón «X», nunca se acepta la oferta. */
export const SAN_PROMO = {
  dialogCss:
    '[role="dialog"]:not([aria-label^="men" i]), [role="alertdialog"]:not([aria-label^="men" i]), [aria-modal="true"]:not([aria-label^="men" i])',
  /** Contenedores de navegación: nunca son un aviso. */
  navExclude: 'nav, [role="navigation"], [role="menu"], [role="menubar"]',
  /** Etiqueta del panel lateral «Menú» (no es un aviso). */
  menuLabel: /^\s*men[uú](?!\p{L})/iu,
  /** Atributos (class/id/data-testid) que delatan un botón de cerrar sin nombre accesible. */
  closeAttr: /(?:^|[\s_-])(?:close|cerrar|dismiss)(?:$|[\s_-])|ico(?:n)?-?close|close-?ico(?:n)?/i,
  geometry: { minRootW: 240, minRootH: 160, maxCloseSide: 64, maxCandidates: 60 },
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
  promoHuman: 90_000,
  promoPoll: 500,
  /** Ventana de reintentos del cierre del aviso (entra con animación). */
  promoRetry: 6_000,
  loginForm: 20_000,
  loginField: 10_000,
  santanderKey: 180_000,
} as const;
export const SAN_MAX_PAGES = 40;

/** Motivo de detención de la paginación, en español para el log. */
export const SAN_STOP_LABEL: Record<SanStop, string> = {
  reached_from: "se alcanzó la fecha desde",
  no_more_pages: "el banco no tiene más páginas",
  max_pages: `tope de ${SAN_MAX_PAGES} páginas`,
  no_offset: "el banco indicó más páginas sin un _offset válido",
  no_link: "no se encontró «Ver más movimientos»",
  page_timeout: "la página siguiente no llegó a tiempo",
};
/** Respuestas de la API para el diagnóstico: primeras 50 antes de navegar a Cuentas, últimas 150 después. */
export const SAN_API_LOG = { before: 50, after: 150 } as const;
/** Pausa entre clics («ritmo humano»). */
export const SAN_PAUSE = { min: 1500, max: 3500 } as const;
/** Nunca se hace clic en estos (documentación + test: los únicos clics permitidos son los targets de SAN_NAV/«Tus productos», el cerrar del modal, SAN_MORE_LINK y el formulario de login: tipo de documento, documento, clave y el botón de acceso). */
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
  noBalance: (last4: string) =>
    `Santander: no se pudo leer el saldo de la cuenta ··${last4}; la corrida sigue sin saldo del banco.`,
  needsConnect:
    "Santander España requiere --connect o --launch-chrome. Con --launch-chrome el script abre tu Google Chrome y tú inicias sesión ahí: `pnpm bank-sync santander-es --email … --launch-chrome`. Con --connect: abre tu Chrome con `pnpm bank-sync chrome`, inicia sesión (y confirma la SCA) y corre `pnpm bank-sync santander-es --email … --connect`.",
  loginLaunch:
    "Inicia sesión en Santander y confirma Santander Key en la ventana de Chrome que abrió el script (no hay credenciales configuradas: el script no escribe tu clave).",
  santanderKey:
    "Santander: credenciales enviadas. Aprueba el acceso en Santander Key en tu teléfono. No se reintenta.",
  loginFormMissing:
    "No se encontró el formulario de acceso de Santander (la página cambió). No se envió tu clave ni se reintenta. Revisa el diagnóstico local o inicia sesión a mano con --launch-chrome sin credenciales.",
  loginDocType:
    "No se encontró el tipo de documento indicado en el formulario de Santander. No se envió tu clave. Revisa SANTANDER_ES_DOC_TYPE (tal como aparece en el selector, p. ej. NIF).",
  loginDocTypeUnverified:
    "No se pudo comprobar que el tipo de documento elegido en el formulario de Santander sea el pedido. No se envió tu clave ni se reintenta. Revisa el diagnóstico local y SANTANDER_ES_DOC_TYPE.",
  loginDocTypeMissing:
    "Falta el tipo de documento de Santander y no se pudo deducir del documento. Indícalo con --doc-type o SANTANDER_ES_DOC_TYPE (NIF, NIE o Pasaporte). No se envió nada.",
  promptDocType: "Tipo de documento de Santander (NIF, NIE o Pasaporte)",
  loginTimeout:
    "Santander no confirmó el acceso a tiempo (Santander Key sin aprobar o el banco no avanzó). No se reintenta. Revisa el diagnóstico local.",
  loginSubmitFailed:
    "No se pudo pulsar el botón de acceso de Santander; no se envió el formulario ni se reintenta.",
  loginAuth:
    "Santander rechazó el documento o la clave. No se reintenta para no bloquear tu acceso: revisa las credenciales antes de volver a correr.",
  loginBlocked: "Santander indica que tu acceso está bloqueado. Desbloquéalo en el banco.",
  promptDocument: "Documento de Santander España (vacío = inicias sesión a mano en la ventana)",
  promptPassword: "Clave de acceso de Santander España",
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
  promoStillVisible: "Santander: el aviso publicitario sigue abierto; no se intenta llegar a «Cuentas».",
  promoWaitHuman:
    "Santander: hay un aviso publicitario que el script no pudo cerrar. Ciérralo con su «X» en la ventana de Chrome (no pulses el botón de la oferta).",
  promoBlocked:
    "Un aviso publicitario de Santander sigue tapando la página y no se cerró a tiempo. Ciérralo en Chrome y vuelve a correr.",
} as const;
