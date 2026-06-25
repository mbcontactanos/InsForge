# InsForge en Dokploy — plantilla self-host

Plantilla para correr **InsForge OSS** en Dokploy con:

- **1 stack por workspace** → cada workspace tiene su propio Postgres + volúmenes = **base de datos aislada** y dominio propio (equivalente self-host al multi-proyecto de InsForge Cloud).
- **Auto-secretos**: `JWT_SECRET`, `ENCRYPTION_KEY`, `POSTGRES_PASSWORD`, password admin generados por Dokploy en cada despliegue.
- **Auto-URL**: el dashboard usa `window.location.origin` en runtime. Cambias el dominio en el panel de Dokploy → funciona al instante, **sin rebuild**.

## Arquitectura

```
                 Traefik (Dokploy)
                       │  https://<tu-dominio>
                       ▼
        ┌──────────────────────────┐
        │  insforge:7130           │  ← API + dashboard (same-origin)
        └──────────────────────────┘
           │            │          │
           ▼            ▼          ▼
      postgres     postgrest     deno         (solo red interna, sin puertos host)
      (volumen)                  (functions)
```

Solo **un** dominio expuesto por workspace. Postgres, PostgREST y Deno nunca salen a internet.

## Por qué la URL se auto-detecta

- El dashboard resuelve el backend con `window.location.origin` → `packages/dashboard/src/lib/config/runtime.ts:16`. No depende de ninguna URL horneada.
- `VITE_API_BASE_URL` es un `ARG` de build (`Dockerfile:60`) horneado por Vite en la imagen prebuilt. **Se ignora en runtime.** Por eso no hace falta reconstruir al cambiar de dominio.
- La única URL que el backend lee en runtime es `API_BASE_URL` (OAuth callbacks + OpenAPI). La plantilla la fija a `https://${main_domain}` automáticamente.

> Como dashboard y API se sirven en el **mismo puerto/origen**, no hay CORS cross-domain ni URLs que sincronizar a mano.

## Desplegar un workspace

1. En Dokploy: **Create Service → Compose**.
2. Pega/sube `docker-compose.yml` de esta carpeta.
3. Aplica `template.toml` (sección *Template* / variables) → genera secretos + dominio.
4. Ajusta en el panel si quieres:
   - `ROOT_ADMIN_USERNAME` (email del admin).
   - Dominio propio (en vez del `*.traefik.me` de prueba).
   - Llaves opcionales: OpenRouter, Stripe, OAuth, S3.
5. **Deploy**.
6. Entra a `https://<tu-dominio>` con `ROOT_ADMIN_USERNAME` / el `ROOT_ADMIN_PASSWORD` generado.

## Añadir otro workspace (multi-workspace)

Repite el despliegue en un **proyecto nuevo** de Dokploy con la misma plantilla. Al aplicar `template.toml` otra vez:

- `${domain}` → dominio distinto.
- `${password:N}` → secretos distintos.
- Volúmenes distintos → **BD totalmente separada**.

Resultado: N workspaces aislados, cada uno su URL y su Postgres. No comparten datos.

> No uses *Duplicate* de Dokploy si quieres secretos frescos: duplicar **copia** el env tal cual. Para aislamiento real, **despliega la plantilla de nuevo** por workspace.

## Cambiar el dominio de un workspace

1. Edita el dominio en el panel de Dokploy (sección Domains del servicio `insforge`).
2. Actualiza `API_BASE_URL=https://<nuevo-dominio>` en el env del servicio.
3. Redeploy (solo reinicia el contenedor; **no** rebuild).
4. El dashboard ya sirve bajo el nuevo origen automáticamente.

Si usas OAuth, actualiza también las *redirect URIs* en cada proveedor al nuevo dominio.

## Notas

- **Backups**: respalda el volumen `postgres-data` (y `storage-data` si usas almacenamiento local) por workspace.
- **Storage**: por defecto es local (volumen `storage-data`). Para S3/MinIO/R2 rellena las vars `AWS_*` / `S3_*`.
- **Functions (Deno)**: se invocan vía el dominio principal (`/functions/...`), proxied al runtime interno. No requiere dominio extra.
