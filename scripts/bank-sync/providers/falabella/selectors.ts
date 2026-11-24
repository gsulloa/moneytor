// Todo lo que depende del DOM de Banco Falabella vive aquí; si el sitio cambia, se ajusta este
// archivo (y `dom-scripts.ts`). Los textos de `cc.currentMonthLabel` y `cmr.*` se comparan
// siempre contra `normalizeDescription(texto)`.
export const FALABELLA = {
  urls: {
    home: "https://www.bancofalabella.cl/",
    loggedInPath: "/web-clientes/techbank-client",
    // Host observado tras el login; www. no redirige al área de clientes (#117).
    loggedInUrl: "https://web2.bancofalabella.cl/web-clientes/techbank-client",
    // dominio propio: una URL fuera de él tras un error de red no es "sesión vencida"
    bankDomain: "bancofalabella.cl",
  },
  // Solo para ESPERAR a que lleguen las peticiones; el cuerpo viene cifrado y nunca se lee.
  responses: {
    login: /bff\.bancofalabella\.cl\/login\/v2\/authentication-web/,
    ccPeriod: /\/viewIntegration\/getViewContent\/index/,
    cmrMovements: /\/movement-cc\/v2\.0\/credit-card\/movements/,
    cmrAny: /\/movement-cc\//,
  },
  login: {
    cookiesButton: { role: "button", name: "Entendido" },
    openDrawerButton: { role: "button", name: "Mi Cuenta" },
    rutTextbox: { role: "textbox", name: "RUT" },
    rutCss: 'input[placeholder="Ingresa tu RUT"]',
    passwordLabel: "Clave internet",
    submitButton: { role: "button", name: "Ingresar" },
    captchaFrameCss: 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"]',
  },
  home: {
    inicioCss: "a#Inicio",
    moreProductsName: /Mostrar otros productos/i,
    /** Largo máximo (normalizado) del body para que un aviso de mantención domine la página. */
    maintenanceMaxText: 600,
  },
  // Marcadores del texto visible del área de clientes (se comparan contra normalizeDescription(texto), #139).
  session: {
    clientAreaMarkers: {
      "ultima-conexion": /ULTIMA CONEXION EN LA WEB/,
      saludo: /(^| )HOLA/,
      "mis-productos": /MIS PRODUCTOS/,
      transferir: /(^| )TRANSFERIR( |$)/,
    },
  },
  // Popups de marketing/encuestas que tapan los clics después del login (app-marketing).
  overlay: {
    backdropCss: "#background-shadow.backdrop.visible",
    // Contenedores de popups conocidos: app-marketing (marketing), iteratehq (encuestas).
    hostCss: ["app-marketing", '[id^="iterate"], [class*="iterate"]', '[role="dialog"]'],
    closeName: /^(cerrar|close|×|x)$/i, // nombre accesible del botón de cierre
    closeCss: ['[aria-label*="cerrar" i]', '[aria-label*="close" i]', '[class*="close"]'],
    stepMs: 1_500, // espera tras cerrar con botón o backdrop
    timeoutMs: 5_000, // espera máxima tras Escape
    pollMs: 250,
    clickTimeoutMs: 2_000,
    /** Fracción del viewport que debe cubrir un elemento `position:fixed` para considerarlo bloqueante. */
    minCoverRatio: 0.25,
  },
  cc: {
    periodSelectCss: "select#selectField_movimientos",
    tableCss: "table#ctbListMovbfch",
    currentMonthLabel: "MES EN CURSO",
  },
  cmr: {
    hostTag: "credit-card-movements",
    lastMovementsLabelCss: 'credit-card-movements label[for="last-movements"]',
    invoicedLabelCss: 'credit-card-movements label[for="invoicedMovements"]',
    // Dentro del shadow root (document.querySelector no lo atraviesa).
    lastMovementsInnerCss: 'label[for="last-movements"]',
    invoicedInnerCss: 'label[for="invoicedMovements"]',
    loadErrorText:
      /(OOPS|TUVIMOS UN PROBLEMA|NO PUDIMOS|INTENTA(LO)? (DE NUEVO|NUEVAMENTE|MAS TARDE)|NO DISPONIBLE|CARGANDO|\bERROR\b)/,
    // Señal de estado vacío (#141): solo cuenta si la cabecera no muestra un monto facturado > 0 para esa fecha.
    emptyText:
      /(NO (TIENES|HAY|REGISTRAS?|EXISTEN|SE ENCONTRARON) (MOVIMIENTOS|COMPRAS|TRANSACCIONES)|SIN MOVIMIENTOS)/,
    selectCss: "select.select-movements",
    // Atributo del select de fechas de facturación (Angular); se prefiere sobre los demás `select.select-movements` (#139).
    billingFormControl: "dateOnChange",
    pendingHeaderPrefix: "PENDIENTES",
    postedHeaderPrefix: "FECHA DE COMPRA",
    // Paginador de «Movimientos facturados» (#137), dentro del shadow root de credit-card-movements.
    pagerButtonCss: "button.btn-pagination",
    pagerNextImgCss: 'img[alt="boton avanzar"]',
    pagerPrevImgCss: 'img[alt="boton atras"]',
    pagerPageCss: "span.m-2", // se busca solo dentro del contenedor de los botones
    pageSize: 20, // filas por página según el texto de ayuda del sitio
    maxPages: 30, // tope de seguridad por estado de cuenta
    invoicedSectionCss: "app-invoiced-movements", // sección de «Movimientos facturados» dentro del shadow root (#141)
    modalCss: "app-modal-message", // modal de avisos/errores del componente (vacío en estado normal) (#141)
    // Cabecera de la sección (texto normalizado con normalizeDescription): «Fecha de facturación 19/10/2026»,
    // «Monto facturado $2.305.873». No está verificado que siga al select (#141): solo se usa como señal.
    summaryBillingDate: /FECHA DE FACTURACION:? ?(\d{2}\/\d{2}\/\d{4})/,
    summaryBilledAmount: /MONTO FACTURADO:? ?(-)? ?\$ ?(-)? ?(\d{1,3}(?:\.\d{3})*|\d+)/,
    invoicedTextMax: 4_000, // caracteres del innerText de la sección que se leen en cada sondeo (#141)
    diagHtmlMax: 30_000, // HTML de la sección que se guarda en el diagnóstico (#141)
    columns: {
      description: "DESCRIPCION",
      person: "PERSONA",
      total: "MONTO TOTAL",
      installments: "CUOTAS",
    },
  },
  products: {
    cc: /^Cuenta\s*(Corriente|Vista)\s*([\d ]+)$/i,
    cmr: /^CMR\s*(.*?)\s*(\d{4})$/i,
  },
  forbiddenClick: [
    /cerrar\s+sesi[oó]n/i,
    /^transferir$/i,
    /^pagar$/i,
    /pagar\s+o\s+recargar/i,
    /avances\s+y\s+cr[eé]ditos/i,
    /pre[\s-]?aprobad/i, // tarjetas de ofertas de crédito en app-marketing (#117)
  ],
  loginErrors: {
    blocked: /bloquead/i,
    auth: /(rut|clave|datos)[^.]{0,40}(incorrect|inv[aá]lid|err[oó]ne)/i,
    captcha: /(captcha|no soy un robot)/i,
    secondFactor:
      /(segundo factor|c[oó]digo de (verificaci[oó]n|seguridad)|clave din[aá]mica|mi\s?pass|te enviamos un c[oó]digo)/i,
    antibot: /(oops,?\s+tuvimos un problema|no pudimos conectarnos a nuestro sitio)/i,
    maintenance: /(mantenci[oó]n|fuera de servicio|no disponible temporalmente)/i,
    // Solo detección de páginas genéricas de WAF; nunca se intenta evadir.
    waf: /(access denied|acceso denegado|request (was )?blocked|request unsuccessful|incapsula|incident id|reference #\s?[0-9a-f.]+|attention required|just a moment|verif(y|ying) you are (a )?human|checking your browser|pardon our interruption|unusual traffic|tr[aá]fico inusual)/i,
  },
  // D-F3: "12345678-9" (dash) vs "123456789" (compact). Ajustar aquí si el input exige otro formato.
  rutTypingFormat: "dash" as "dash" | "compact",
  timeouts: {
    navigation: 30_000,
    element: 20_000,
    loginOutcome: 30_000,
    secondFactor: 180_000,
    manualFallback: 120_000,
    cmrTables: 30_000,
    cmrPageChange: 30_000, // espera máxima (por ventana) a la página nueva tras «avanzar» (#141)
    cmrPageStableMs: 1_500, // la página nueva debe quedar igual este tiempo antes de leerla
    cmrStatementLoad: 30_000, // espera a que el estado de cuenta elegido cargue (página 1 con filas o vacío probado) (#141)
    cmrPollMs: 250, // intervalo de sondeo del paginador
    afterResponse: 1_500,
    optionalClick: 5_000,
    existingSession: 20_000, // la SPA de clientes carga por partes (#117)
    sessionCheckNavigation: 15_000,
    networkIdle: 8_000,
    productsSettle: 15_000,
    productsStableMs: 2_000,
    loginEntry: 15_000, // espera real a «Mi Cuenta» tras cargar el home
    cookiesBanner: 3_000, // espera real al banner de cookies (opcional)
    moreProducts: 2_000, // espera real a «Mostrar otros productos» (opcional)
    cmrBillingSettle: 15_000, // tope de espera a que el select de facturación de la CMR termine de llenarse (#139)
    cmrBillingStableMs: 1_500, // la lista de fechas debe quedar igual este tiempo
    miCuentaEntry: 5_000, // espera real a «Mi Cuenta» en la home pública al verificar la sesión con --connect
    sessionRetryMinMs: 3_000,
    sessionRetryMaxMs: 6_000, // pausa antes del único reintento de navegación de la verificación de sesión
  },
} as const;
