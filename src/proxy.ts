import { NextResponse, type NextRequest } from "next/server";
import { getAuth } from "@/server/neon-auth";

type Middleware = (request: NextRequest) => Promise<NextResponse>;
let _middleware: Middleware | undefined;

export async function proxy(request: NextRequest) {
  _middleware ??= getAuth().middleware({ loginUrl: "/auth/sign-in" });
  const response = await _middleware(request);
  return forwardRefreshedCookies(request, response);
}

export const config = {
  // Assets de la PWA fuera del proxy: el navegador los pide sin cookies y no deben redirigir al login.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|icons/|apple-icon).*)"],
};

// El middleware de Neon pone las cookies re-emitidas solo en la respuesta
// (Set-Cookie); el render del mismo request seguiría viendo la cookie vieja,
// haciendo que getSession() vaya upstream (y falle al setear cookies en un
// Server Component). Reenviamos la cookie actualizada en los headers del request.
function forwardRefreshedCookies(request: NextRequest, response: NextResponse): NextResponse {
  if (response.headers.get("x-middleware-next") !== "1") return response;
  const setCookies = response.headers.getSetCookie();
  if (setCookies.length === 0) return response;

  const jar = new Map<string, string>();
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    jar.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }

  for (const setCookie of setCookies) {
    const [pair, ...attrs] = setCookie.split(";");
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const expired = attrs.some((a) => /^\s*max-age\s*=\s*0\s*$/i.test(a));
    if (expired || value === "") jar.delete(name);
    else jar.set(name, value);
  }

  const headers = new Headers(request.headers);
  headers.set(
    "cookie",
    [...jar].map(([n, v]) => `${n}=${v}`).join("; "),
  );
  headers.set("x-neon-auth-middleware", "true");

  const next = NextResponse.next({ request: { headers } });
  for (const value of setCookies) next.headers.append("Set-Cookie", value);
  return next;
}
