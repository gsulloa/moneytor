// Wise con --connect: el Chrome del usuario ya tiene (o no) la sesión; aquí solo se verifica.
import type { Page } from "playwright";
import { BankSyncError } from "../../core/errors.ts";
import type { ProviderContext } from "../../core/provider.ts";
import { WISE_WEB_ORIGIN, isLoggedInUrl } from "./web-parse.ts";

export const WISE_CONNECT_LOGIN_REQUIRED =
  "No hay una sesión de Wise abierta en tu Chrome. Inicia sesión en Wise en ese Chrome y vuelve a correr.";

export function classifyWiseConnectUrl(url: string): "logged_in" | "login" | "other" {
  if (isLoggedInUrl(url)) return "logged_in";
  try {
    const u = new URL(url);
    if (u.hostname === "wise.com" && u.pathname.startsWith("/login")) return "login";
  } catch {
    // URL inválida
  }
  return "other";
}

export type WiseConnectPage = Pick<Page, "goto" | "waitForURL" | "url">;

export async function verifyWiseConnectedSession(
  ctx: ProviderContext,
  page?: WiseConnectPage,
): Promise<void> {
  const p = page ?? (await ctx.browser()).page;
  await p.goto(`${WISE_WEB_ORIGIN}/home`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await p
    .waitForURL((u) => classifyWiseConnectUrl(u.toString()) !== "other", { timeout: 20_000 })
    .catch(() => {});
  // No se registra la URL completa: puede traer query strings.
  switch (classifyWiseConnectUrl(p.url())) {
    case "logged_in":
      ctx.log.info("Wise: sesión abierta en tu Chrome.");
      return;
    case "login":
      throw new BankSyncError("auth", WISE_CONNECT_LOGIN_REQUIRED);
    default:
      throw new BankSyncError(
        "auth",
        `${WISE_CONNECT_LOGIN_REQUIRED} (Wise no mostró tu inicio ni el login; si aparece un desafío, resuélvelo en esa ventana.)`,
      );
  }
}
