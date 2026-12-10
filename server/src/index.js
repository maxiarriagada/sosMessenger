import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildServer } from './app.js';
import { openDatabase } from './db.js';
import { createStore } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

try {
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(path.join(root, '.env'));
  }
} catch (_) {}

function required(name) {
  const value = String(process.env[name] ?? '').trim();
  if (!value) {
    throw new Error(`Falta la variable de entorno ${name}.`);
  }
  return value;
}

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';
const dbFile =
  process.env.DB_FILE || path.join(root, 'data', 'lora-messenger.sqlite');
const allowedOrigins = String(
  process.env.CORS_ORIGIN || 'https://maxiarriagada.github.io',
)
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

const db = await openDatabase({ filename: dbFile });
const store = createStore({
  db,
  defaultFleetId: process.env.FLEET_ID || 'default',
  fleetName: process.env.FLEET_NAME || 'LoRa Messenger',
  fleetCode: required('FLEET_CODE'),
  superAdminNodeId: process.env.SUPER_ADMIN_NODE_ID || '',
  platformAdminUsername: process.env.PLATFORM_ADMIN_USERNAME || '',
  platformAdminPassword: process.env.PLATFORM_ADMIN_PASSWORD || '',
});

const app = await buildServer({
  store,
  allowedOrigins,
  rateLimitEnabled: process.env.RATE_LIMIT !== 'false',
  logger: true,
});

app.addHook('onClose', async () => {
  store.close();
});

async function shutdown(signal) {
  app.log.info({ signal }, 'cerrando servidor');
  try {
    await app.close();
  } finally {
    process.exit(0);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

try {
  await app.listen({ port, host });
  app.log.info({ dbFile }, 'base de datos lista');
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
