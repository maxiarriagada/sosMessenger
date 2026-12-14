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

function printFleet(fleet) {
  console.log(`${fleet.id.padEnd(20)} ${fleet.name}`);
}

function printUser(user) {
  const fleets = (user.fleets || []).join(', ') || '-';
  console.log(
    `${String(user.id || '').padEnd(12)} ${user.username.padEnd(20)} role=${user.role.padEnd(12)} fleets=${fleets}`,
  );
}

function resolveUserId(value) {
  const raw = String(value ?? '').trim();
  if (!raw) {
    return '';
  }
  const byId = db.get('SELECT id FROM admin_users WHERE id = ?', [raw]);
  if (byId) {
    return byId.id;
  }
  const byName = db.get('SELECT id FROM admin_users WHERE username = ?', [raw]);
  return byName ? byName.id : '';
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
  node scripts/lm-admin.js create-fleet <id> "<nombre>" <código>
  node scripts/lm-admin.js list-fleets
  node scripts/lm-admin.js create-user <usuario> <clave> [platform|fleet_admin] [flota1,flota2]
  node scripts/lm-admin.js list-users
  node scripts/lm-admin.js assign-fleet <usuario|userId> <fleet-id>
  node scripts/lm-admin.js remove-fleet <usuario|userId> <fleet-id>
  node scripts/lm-admin.js reset-password <usuario|userId> <clave>
  node scripts/lm-admin.js disable-user <usuario|userId>
  node scripts/lm-admin.js enable-user <usuario|userId>
  node scripts/lm-admin.js revoke-sessions <usuario|userId>

Variables: FLEET_CODE (obligatoria), FLEET_ID, DB_FILE,
PLATFORM_ADMIN_USERNAME, PLATFORM_ADMIN_PASSWORD`);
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
  defaultFleetId: process.env.FLEET_ID || 'default',
  fleetName: process.env.FLEET_NAME || 'LoRa Messenger',
  fleetCode: required('FLEET_CODE'),
  superAdminNodeId: process.env.SUPER_ADMIN_NODE_ID || '',
  platformAdminUsername: process.env.PLATFORM_ADMIN_USERNAME || '',
  platformAdminPassword: process.env.PLATFORM_ADMIN_PASSWORD || '',
});

const cliCtx = {
  fleetId: store.fleetId,
  nodeId: 'CLI',
  status: 'approved',
  role: 'super_admin',
  isApprover: true,
  isSuperAdmin: true,
};

const adminCtx = { userId: 'CLI', username: 'CLI', role: 'platform' };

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
  } else if (command === 'create-fleet') {
    const id = args[1];
    const name = args[2];
    const code = args[3];
    if (!id || !code) {
      throw new Error('Uso: create-fleet <id> "<nombre>" <código>.');
    }
    printFleet(store.adminCreateFleet(adminCtx, { id, name: name || id, code }));
  } else if (command === 'list-fleets') {
    const fleets = store.adminListFleets(adminCtx);
    if (fleets.length === 0) {
      console.log('Sin flotas.');
    }
    fleets.forEach(printFleet);
  } else if (command === 'create-user') {
    const username = args[1];
    const password = args[2];
    if (!username || !password) {
      throw new Error(
        'Uso: create-user <usuario> <clave> [platform|fleet_admin] [flota1,flota2].',
      );
    }
    const role = args[3] || 'fleet_admin';
    const fleetIds = String(args[4] || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    printUser(
      store.adminCreateUser(adminCtx, {
        username,
        password,
        role,
        fleetIds,
      }),
    );
  } else if (command === 'list-users') {
    const users = store.adminListUsers(adminCtx);
    if (users.length === 0) {
      console.log('Sin usuarios.');
    }
    users.forEach(printUser);
  } else if (command === 'assign-fleet' || command === 'remove-fleet') {
    const userId = resolveUserId(args[1]);
    const fleetId = String(args[2] ?? '').trim();
    if (!userId || !fleetId) {
      throw new Error(`Uso: ${command} <usuario|userId> <fleet-id>.`);
    }
    const user =
      command === 'assign-fleet'
        ? store.adminAssignUserFleet(adminCtx, userId, fleetId)
        : store.adminRemoveUserFleet(adminCtx, userId, fleetId);
    printUser(user);
  } else if (command === 'reset-password') {
    const userId = resolveUserId(args[1]);
    const password = String(args[2] ?? '');
    if (!userId || !password) {
      throw new Error('Uso: reset-password <usuario|userId> <clave>.');
    }
    printUser(store.adminResetUserPassword(adminCtx, userId, password));
  } else if (command === 'disable-user' || command === 'enable-user') {
    const userId = resolveUserId(args[1]);
    if (!userId) {
      throw new Error(`Uso: ${command} <usuario|userId>.`);
    }
    printUser(
      store.adminSetUserDisabled(adminCtx, userId, command === 'disable-user'),
    );
  } else if (command === 'revoke-sessions') {
    const userId = resolveUserId(args[1]);
    if (!userId) {
      throw new Error('Uso: revoke-sessions <usuario|userId>.');
    }
    console.log(store.adminRevokeUserSessions(adminCtx, userId));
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
