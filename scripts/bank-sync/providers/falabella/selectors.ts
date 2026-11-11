// Todo lo que depende del DOM de Banco Falabella vive aquí; si el sitio cambia, se ajusta este
// archivo (y `dom-scripts.ts`). Los textos de `cc.currentMonthLabel` y `cmr.*` se comparan
// siempre contra `normalizeDescription(texto)`.
export const FALABELLA = {
  urls: {
    home: "https://www.bancofalabella.cl/",
    loggedInPath: "/web-clientes/techbank-client",
    // Solo con --connect, para reutilizar una sesión abierta. URL no verificada aún con el sitio real.
    loggedInUrl: "https://www.bancofalabella.cl/web-clientes/techbank-client",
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
    selectCss: "select.select-movements",
    pendingHeaderPrefix: "PENDIENTES",
    postedHeaderPrefix: "FECHA DE COMPRA",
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
    afterResponse: 1_500,
    optionalClick: 5_000,
    existingSession: 10_000,
    sessionCheckNavigation: 15_000,
    networkIdle: 8_000,
    productsSettle: 15_000,
    productsStableMs: 2_000,
    loginEntry: 15_000, // espera real a «Mi Cuenta» tras cargar el home
    cookiesBanner: 3_000, // espera real al banner de cookies (opcional)
    moreProducts: 2_000, // espera real a «Mostrar otros productos» (opcional)
    sessionRetryMinMs: 3_000,
    sessionRetryMaxMs: 6_000, // pausa antes del único reintento de navegación de la verificación de sesión
  },
} as const;
