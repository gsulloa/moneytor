# Deploy y configuración de producción

Guía para dejar moneytor usable en producción: credenciales de Google propias, Neon Auth, migraciones, cabeceras, smoke test y monitoreo de consumo.

## 1. Resumen

- Producción: `https://moneytor-indol.vercel.app` (Vercel Hobby, funciones en `fra1`) + proyecto de Neon en `aws-eu-central-1` con Neon Auth.
- Variables en Vercel (Production): `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `NEON_AUTH_BASE_URL`, `NEON_AUTH_COOKIE_SECRET`.

## 2. Región

`vercel.json` → `"regions": ["fra1"]` debe corresponder a Neon `aws-eu-central-1` (Frankfurt).

- **Neon:** Console → proyecto → Settings → General → Region.
- **Vercel:** Project → Settings → Functions → Function Region debe mostrar `fra1`. También sirve el header `x-vercel-id` de una respuesta de función: contiene `fra1::` después del POP de borde.
- Si alguna difiere, la tabla de equivalencias está en [`architecture.md`](architecture.md#región-de-vercel-y-neon).

## 3. Credenciales Google OAuth propias

Hasta ahora se usan las credenciales compartidas de desarrollo de Neon. Para producción:

1. Entra a [Google Cloud Console](https://console.cloud.google.com) y crea un proyecto `moneytor`.
2. **Google Auth Platform → Branding:** nombre de la app `moneytor`, correo de asistencia y correo de contacto del desarrollador. No subas logo (obliga a verificar la marca). Si la consola pide dominios autorizados: `moneytor-indol.vercel.app` y `neon.tech`.
3. **Audience:** tipo **External**. Déjala en **Testing** y agrega como *test users* las cuentas Google que usarán la app (incluidas las dos del smoke test). Alternativa: **Publish app**; con solo scopes básicos no requiere verificación, pero muestra un aviso hasta que se revise la marca. Recomendado para uso personal: Testing + test users.
4. **Data access → Add or remove scopes:** `openid`, `.../auth/userinfo.email` y `.../auth/userinfo.profile` (no sensibles).
5. **Clients → Create client** → tipo **Web application**, nombre `moneytor-neon-auth`:
   - **Authorized JavaScript origins:** `https://moneytor-indol.vercel.app` y `http://localhost:3000` (esta última solo si el desarrollo local usa la misma rama de Neon).
   - **Authorized redirect URIs:** `<NEON_AUTH_BASE_URL>/callback/google`, por ejemplo `https://ep-xxxx.neonauth.eu-central-1.aws.neon.tech/neondb/auth/callback/google`. Cópiala del diálogo de Neon (paso 4.3), sin barra antes de `/callback`. **No** es la URL de la app.
   - Crea el cliente y copia Client ID y Client Secret. Guarda el secreto en un gestor de contraseñas; nunca en el repo.

## 4. Configurar Neon Auth

1. Neon Console → proyecto → rama de producción → **Settings → Auth**.
2. **OAuth providers** → Google → ⋮ → **Configure** (o **Add OAuth provider** → Google).
3. Copia la *authorization callback URL* que muestra el diálogo y verifica que coincide con la redirect URI configurada en Google.
4. Pega Client ID y Secret → **Update**. Debe desaparecer el badge **Shared credentials**.
5. Alternativa por CLI: `neon neon-auth oauth-provider add --provider-id google --oauth-client-id <id> --oauth-client-secret <secret>`.
6. **Trusted domains:** **Auth → Configuration → Domains** → `https://moneytor-indol.vercel.app` (con `https://`, sin barra final) → **Add domain**. `localhost` ya viene aprobado. Si en el futuro se usan previews, agrega el comodín del proyecto (p. ej. `https://moneytor-*-<scope>.vercel.app`), nunca `*.vercel.app`. Un origen faltante produce `INVALID_ORIGIN` o un redirect fallido.
7. No cambia ninguna variable de entorno de la app: las credenciales de Google viven en Neon.
8. Fuentes: <https://neon.com/docs/auth/guides/setup-oauth> y <https://neon.com/docs/auth/guides/configure-domains>.

## 5. Migraciones en producción

Manual, decisión del usuario. `drizzle.config.ts` carga `.env.local` (si existe) con `process.loadEnvFile` y usa `DATABASE_URL_UNPOOLED ?? DATABASE_URL`. Las variables ya exportadas en la shell **no** se sobrescriben (`loadEnvFile` no pisa las existentes).

1. `vercel env pull .env.local --environment=production` (sin el flag se trae `development`).
2. Comprueba que el host de `DATABASE_URL_UNPOOLED` es el endpoint de la rama de producción (Neon Console → Connect, sin pooler).
3. `pnpm db:migrate`.
4. Verifica en el SQL Editor de Neon: `select * from drizzle.__drizzle_migrations order by created_at;`.
5. Borra o restaura `.env.local` si apunta a producción.

Requiere Neon Auth habilitado en la rama (las FK apuntan a `neon_auth.user`). Estado al cerrar MT-10: `0000`–`0003` aplicadas; esa PR no agrega migraciones.

## 6. Cabeceras de seguridad

Qué se envía y por qué: ver [`architecture.md`](architecture.md#cabeceras-de-seguridad). Para comprobarlas:

```bash
curl -sI https://moneytor-indol.vercel.app/auth/sign-in
```

Deben aparecer `x-content-type-options: nosniff`, `referrer-policy: strict-origin-when-cross-origin`, `x-frame-options: DENY`, `content-security-policy: frame-ancestors 'none'` y `permissions-policy: camera=(), …`, además de `strict-transport-security` (la pone Vercel).

## 7. Smoke test en producción

Marca cada casilla. Los puntos 2 a 10 requieren iniciar sesión con Google.

- [ ] 1. Ventana privada → `/dashboard` redirige a `/auth/sign-in`.
- [ ] 2. "Continuar con Google": la pantalla de consentimiento muestra **moneytor** (no "Neon").
- [ ] 3. Vuelve a `/dashboard` con sesión.
- [ ] 4. `/cuentas`: crear "Banco" CLP con saldo inicial 10.000 y ver `$10.000`. Crear "Ahorro" CLP.
- [ ] 5. `/categorias`: crear la categoría de gasto "Prueba".
- [ ] 6. `/movimientos`: gasto de 2.500 en "Banco"/"Prueba" → saldo de Banco `$7.500`.
- [ ] 7. Transferencia de 1.000 de Banco a Ahorro → Banco `$6.500`, Ahorro `$1.000`.
- [ ] 8. `/presupuestos`: mensual de 5.000 para "Prueba" → 50 %. Con `?fecha=` de un mes anterior, crear un semanal y verificar que aparece en esa vista.
- [ ] 9. `/dashboard`: saldos, resumen del mes, gasto por categoría y presupuestos coherentes.
- [ ] 10. **Aislamiento:** cerrar sesión y entrar con la segunda cuenta Google (test user) → dashboard vacío (onboarding) y `/cuentas` sin cuentas. Abrir `/movimientos?account=<uuid de la cuenta de A>` (copiado de la URL de un filtro con la cuenta A) → lista vacía, sin errores.
- [ ] 11. `curl -sI` de cabeceras (sección 6).
- [ ] 12. Limpieza opcional de los datos de prueba.

## 8. Monitorear el consumo

- **Neon:** Console → proyecto → **Monitoring** (el compute debe volver a 0 / *Idle* tras ~5 min sin uso) y **Billing/Usage** (*Compute hours* del mes frente a 100 CU-h; *Storage* frente a 0,5–1 GB según el plan). En la rama → Computes, comprueba que el tamaño mínimo es 0,25 CU y que *Scale to zero* está activo (5 min).
- **Vercel:** Dashboard → **Usage** (ámbito Hobby): *Fluid Active CPU* frente a 4 h, *Function Invocations* frente a 1M, *Edge Requests* e *Image Optimization* (debe ser 0). En Observability → Functions se ve la duración por ruta.
- Revisa el consumo una vez al mes. Los valores esperados están en [`architecture.md`](architecture.md#consumo-estimado-de-capa-gratuita).
