import {
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

export const MAX_NODE_ID = 16;
export const MAX_GROUP_NAME = 40;
export const MAX_GROUP_MEMBERS = 8;
export const MAX_GROUP_ID = 64;

export class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function normalizeNodeId(value) {
  const raw = String(value ?? '').trim().toUpperCase();
  if (!raw) {
    return '';
  }
  const withoutPrefix = raw.startsWith('LM-') ? raw.slice(3) : raw;
  return withoutPrefix.replace(/\s+/g, '').slice(0, MAX_NODE_ID);
}

export function normalizeGroupId(value) {
  return String(value ?? '').trim().slice(0, MAX_GROUP_ID);
}

export function normalizeGroupName(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, MAX_GROUP_NAME);
}

export function validNodeId(value) {
  return /^[A-Z0-9_-]{1,16}$/.test(value);
}

export function validGroupId(value) {
  return /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

export function hashSecret(value) {
  const secret = String(value ?? '');
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(secret, salt, 32).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifySecret(value, stored) {
  const text = String(stored ?? '');
  const parts = text.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const expected = Buffer.from(parts[2], 'hex');
  const actual = scryptSync(String(value ?? ''), parts[1], expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function createToken() {
  return randomBytes(32).toString('base64url');
}

export function hashToken(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

export function bearerToken(request) {
  const header = String(request.headers.authorization || '');
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : '';
}

export function publicNode(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.node_id,
    status: row.status,
    role: row.role,
    createdAt: row.created_at,
    approvedAt: row.approved_at || null,
    approvedBy: row.approved_by || null,
    lastSeenAt: row.last_seen_at || null,
  };
}

export function requireText(value, field, min = 1, max = 256) {
  const text = String(value ?? '').trim();
  if (text.length < min || text.length > max) {
    throw new HttpError(400, `${field} inválido.`);
  }
  return text;
}
