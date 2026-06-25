# Provisioner de workspaces InsForge (control-plane sobre Dokploy)

Crea un workspace InsForge **aislado** (stack + Postgres propio + subdominio + secretos) con un comando. Replica el alta de proyecto de InsForge Cloud, pero el subdominio lo provisiona este script llamando a la **API de Dokploy** — el OSS no crea subdominios por sí mismo.

## Qué hace cada `provision`

```
proyecto Dokploy
   └── servicio Compose (isolatedDeployment = BD/volúmenes propios)
        ├── env + secretos generados (JWT, ENCRYPTION_KEY, POSTGRES_PASSWORD, admin)
        ├── dominio  <slug>.<BASE_DOMAIN>  → insforge:7130  (https, Let's Encrypt)
        └── deploy
```

`<slug>.<BASE_DOMAIN>` sirve dashboard + API same-origin → URL auto-detectada, sin rebuild.

## Requisitos (una sola vez)

1. **DNS wildcard**: `*.<BASE_DOMAIN>` (registro A/CNAME) apuntando al servidor Dokploy.
   - Ej: `*.apps.tudominio.com → <IP del servidor>`.
2. **API key de Dokploy**: panel → Settings → API / Tokens.
3. **Node 18+** (usa `fetch` y `crypto` nativos, sin dependencias).

## Uso

```bash
DOKPLOY_URL=https://panel.tudominio.com \
DOKPLOY_API_KEY=tu_api_key \
BASE_DOMAIN=apps.tudominio.com \
node provision-workspace.mjs cliente-acme --admin-email admin@acme.com
```

Crea `https://cliente-acme.apps.tudominio.com` e imprime las credenciales admin **una sola vez**.

### Flags

| Flag | Default | Descripción |
|---|---|---|
| `<slug>` | — (requerido) | minúsculas/números/guiones. Es el subdominio. |
| `--admin-email` | `admin@<BASE_DOMAIN>` | usuario admin root del workspace. |
| `--server <id>` | servidor por defecto | despliega en un servidor Dokploy concreto. |

### Variables de entorno

| Var | Descripción |
|---|---|
| `DOKPLOY_URL` | URL del panel Dokploy (sin `/` final). |
| `DOKPLOY_API_KEY` | API key (header `x-api-key`). |
| `BASE_DOMAIN` | dominio base del wildcard. |

## Crear varios workspaces

```bash
for ws in acme globex initech; do
  node provision-workspace.mjs "$ws" --admin-email "admin@$ws.com"
done
```

Cada uno: subdominio propio + secretos propios + Postgres aislado. No comparten datos.

## Notas

- Secretos: generados con `crypto.randomBytes` (hex, seguros para `.env`). El script los muestra al final; **guárdalos**, no se reimprimen.
- Aislamiento: usa `isolatedDeployment` + `isolatedDeploymentsVolume` de Dokploy → red y volúmenes separados por workspace.
- El compose se lee de `../docker-compose.yml` (misma carpeta `deploy/dokploy`). Edítalo ahí para cambiar la plantilla base.
- Borrar un workspace: elimínalo desde el panel de Dokploy (o añade un `delete` con `compose.delete` / `project.remove`).
- El script no valida el wildcard DNS; si el cert Let's Encrypt no emite, revisa que `*.<BASE_DOMAIN>` resuelva al servidor.
