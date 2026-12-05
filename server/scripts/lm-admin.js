import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db.js';
import { createStore } from '../src/store.js';
import { normalizeNodeId } from '../src/security.js';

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

function printNode(node) {
  const approved = node.approvedAt ? ` aprobado=${node.approvedAt}` : '';
  console.log(
    `${node.id.padEnd(16)} status=${node.status.padEnd(8)} role=${node.role}${approved}`,
  );
}

function printUsage() {
  console.log(`Uso:
  node scripts/lm-admin.js list
  node scripts/lm-admin.js pending
  node scripts/lm-admin.js approve <node-id>
  node scripts/lm-admin.js reject <node-id>
  node scripts/lm-admin.js role <node-id> <member|approver|super_admin>
  node scripts/lm-admin.js transfer-super <node-id>
  node scripts/lm-admin.js bootstrap <node-id> [--force]

Variables: FLEET_CODE (obligatoria), FLEET_ID, DB_FILE`);
}

const args = process.argv.slice(2);
const command = String(args[0] || '').trim();
if (!command || command === 'help' || command === '--help') {
  printUsage();
  process.exit(0);
}

const dbFile =
  process.env.DB_FILE || path.join(root, 'data', 'lora-messenger.sqlite');
const db = await openDatabase({ filename: dbFile });
const store = createStore({
  db,
  fleetId: process.env.FLEET_ID || 'default',
  fleetName: process.env.FLEET_NAME || 'LoRa Messenger',
  fleetCode: required('FLEET_CODE'),
  superAdminNodeId: process.env.SUPER_ADMIN_NODE_ID || '',
});

const cliCtx = {
  nodeId: 'CLI',
  status: 'approved',
  role: 'super_admin',
  isApprover: true,
  isSuperAdmin: true,
};

try {
  if (command === 'list' || command === 'pending') {
    const rows = db.all(
      `SELECT * FROM nodes WHERE fleet_id = ?
       ORDER BY status ASC, created_at ASC, node_id ASC`,
      [store.fleetId],
    );
    const selected =
      command === 'pending' ? rows.filter((row) => row.status === 'pending') : rows;
    if (selected.length === 0) {
      console.log('Sin nodos.');
    }
    for (const row of selected) {
      printNode({
        id: row.node_id,
        status: row.status,
        role: row.role,
        approvedAt: row.approved_at,
      });
    }
  } else if (command === 'approve' || command === 'reject') {
    const nodeId = normalizeNodeId(args[1]);
    if (!nodeId) {
      throw new Error('Falta node-id.');
    }
    const node =
      command === 'approve'
        ? store.approveNode(cliCtx, nodeId)
        : store.rejectNode(cliCtx, nodeId);
    printNode(node);
  } else if (command === 'role') {
    const nodeId = normalizeNodeId(args[1]);
    const role = String(args[2] || '').trim();
    if (!nodeId || !role) {
      throw new Error('Uso: role <node-id> <member|approver|super_admin>.');
    }
    printNode(store.setNodeRole(cliCtx, nodeId, role));
  } else if (command === 'transfer-super') {
    const nodeId = normalizeNodeId(args[1]);
    if (!nodeId) {
      throw new Error('Falta node-id.');
    }
    printNode(store.setNodeRole(cliCtx, nodeId, 'super_admin'));
  } else if (command === 'bootstrap') {
    const nodeId = normalizeNodeId(args[1]);
    if (!nodeId) {
      throw new Error('Falta node-id.');
    }
    printNode(store.bootstrapSuperAdmin(nodeId, { force: args.includes('--force') }));
  } else {
    printUsage();
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
} finally {
  store.close();
}
