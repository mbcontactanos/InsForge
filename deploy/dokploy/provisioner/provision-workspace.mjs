#!/usr/bin/env node
// =============================================================================
// InsForge workspace provisioner para Dokploy
// =============================================================================
// Crea un workspace InsForge completo y aislado en Dokploy con UNA llamada:
//   proyecto -> compose (stack aislado) -> env+secretos -> subdominio -> deploy
//
// Cada workspace = stack propio (Postgres/volumenes propios = BD aislada) +
// subdominio propio <slug>.<BASE_DOMAIN>. Equivalente self-host al multi-
// proyecto de InsForge Cloud, pero el subdominio lo provisiona ESTE script
// llamando a la API de Dokploy (el OSS no crea subdominios por si mismo).
//
// Requisitos:
//   - Node 18+ (usa fetch y crypto nativos)
//   - DNS wildcard *.<BASE_DOMAIN> apuntando al servidor Dokploy
//   - Una API key de Dokploy (panel -> Settings -> API/Tokens)
//
// Uso:
//   DOKPLOY_URL=https://panel.tudominio.com \
//   DOKPLOY_API_KEY=xxxxxxxx \
//   BASE_DOMAIN=apps.tudominio.com \
//   node provision-workspace.mjs <slug> [--admin-email a@b.com] [--server <serverId>]
//
// Ejemplo:
//   node provision-workspace.mjs cliente-acme --admin-email admin@acme.com
//   => crea https://cliente-acme.apps.tudominio.com
// =============================================================================

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---- Config desde entorno ---------------------------------------------------
const DOKPLOY_URL = (process.env.DOKPLOY_URL || '').replace(/\/$/, '');
const DOKPLOY_API_KEY = process.env.DOKPLOY_API_KEY || '';
const BASE_DOMAIN = process.env.BASE_DOMAIN || '';

// ---- Args -------------------------------------------------------------------
const args = process.argv.slice(2);
const slug = args.find((a) => !a.startsWith('--'));
const getFlag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 ? args[i + 1] : undefined;
};
const adminEmail = getFlag('admin-email') || `admin@${BASE_DOMAIN || 'example.com'}`;
const serverId = getFlag('server') || null; // null = servidor por defecto de Dokploy

// ---- Validacion -------------------------------------------------------------
function die(msg) {
  console.error(`\n  ERROR: ${msg}\n`);
  process.exit(1);
}
if (!DOKPLOY_URL) die('Falta DOKPLOY_URL');
if (!DOKPLOY_API_KEY) die('Falta DOKPLOY_API_KEY');
if (!BASE_DOMAIN) die('Falta BASE_DOMAIN');
if (!slug) die('Falta <slug> del workspace. Uso: node provision-workspace.mjs <slug>');
if (!/^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/.test(slug)) {
  die('slug invalido. Usa minusculas, numeros y guiones (ej: cliente-acme)');
}

const host = `${slug}.${BASE_DOMAIN}`;
const apiBaseUrl = `https://${host}`;

// ---- Secretos generados localmente -----------------------------------------
// Hex => seguro para .env (sin caracteres que rompan la substitucion).
const secret = (bytes) => randomBytes(bytes).toString('hex');
const POSTGRES_PASSWORD = secret(24); // 48 hex chars
const JWT_SECRET = secret(48); // 96 hex chars (>32 requerido)
const ENCRYPTION_KEY = secret(24); // 48 hex chars (>32 requerido)
const ADMIN_PASSWORD = secret(12); // 24 hex chars

// ---- Cliente API Dokploy ----------------------------------------------------
async function api(path, body) {
  const res = await fetch(`${DOKPLOY_URL}/api/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': DOKPLOY_API_KEY,
    },
    body: JSON.stringify(body ?? {}),
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = text;
  }
  if (!res.ok) {
    throw new Error(`${path} -> ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`);
  }
  return data;
}

// ---- Compose + env ----------------------------------------------------------
const composeFile = readFileSync(join(__dirname, '..', 'docker-compose.yml'), 'utf8');

const envBlock = [
  `API_BASE_URL=${apiBaseUrl}`,
  `VITE_API_BASE_URL=${apiBaseUrl}`,
  `POSTGRES_USER=postgres`,
  `POSTGRES_DB=insforge`,
  `POSTGRES_PASSWORD=${POSTGRES_PASSWORD}`,
  `JWT_SECRET=${JWT_SECRET}`,
  `ENCRYPTION_KEY=${ENCRYPTION_KEY}`,
  `ROOT_ADMIN_USERNAME=${adminEmail}`,
  `ROOT_ADMIN_PASSWORD=${ADMIN_PASSWORD}`,
  `WORKER_TIMEOUT_MS=60000`,
].join('\n');

// ---- Flujo ------------------------------------------------------------------
async function main() {
  console.log(`\n  Provisionando workspace "${slug}" -> ${apiBaseUrl}\n`);

  // 1) Proyecto
  console.log('  [1/5] Creando proyecto...');
  const project = await api('project.create', {
    name: `insforge-${slug}`,
    description: `InsForge workspace ${slug}`,
  });
  const projectId = project.projectId || project.id;
  // El proyecto trae un environment por defecto.
  const environmentId =
    project.environments?.[0]?.environmentId ||
    (await api('environment.byProjectId', { projectId }))?.[0]?.environmentId;
  if (!environmentId) die('No se pudo resolver environmentId del proyecto');

  // 2) Servicio Compose
  console.log('  [2/5] Creando servicio Compose...');
  const compose = await api('compose.create', {
    name: `insforge-${slug}`,
    appName: `insforge-${slug}`,
    environmentId,
    composeType: 'docker-compose',
    serverId,
  });
  const composeId = compose.composeId || compose.id;

  // 3) Inyectar compose raw + env + aislamiento
  console.log('  [3/5] Cargando compose, env y aislamiento...');
  await api('compose.update', {
    composeId,
    sourceType: 'raw',
    composeFile,
    env: envBlock,
    isolatedDeployment: true,
    isolatedDeploymentsVolume: true,
  });

  // 4) Subdominio -> insforge:7130 (same-origin, https letsencrypt)
  console.log(`  [4/5] Creando subdominio ${host}...`);
  await api('domain.create', {
    composeId,
    domainType: 'compose',
    serviceName: 'insforge',
    host,
    port: 7130,
    path: '/',
    https: true,
    certificateType: 'letsencrypt',
  });

  // 5) Deploy
  console.log('  [5/5] Desplegando...');
  await api('compose.deploy', { composeId });

  console.log(`
  ============================================================
   Workspace listo (el deploy corre en segundo plano)
  ============================================================
   URL:        ${apiBaseUrl}
   Admin user: ${adminEmail}
   Admin pass: ${ADMIN_PASSWORD}
   composeId:  ${composeId}
   projectId:  ${projectId}

   GUARDA estas credenciales; no se vuelven a mostrar.
   Verifica el progreso en el panel de Dokploy.
  ============================================================
`);
}

main().catch((err) => die(err.message));
