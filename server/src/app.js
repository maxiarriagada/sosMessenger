import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { HttpError } from './security.js';

function corsOrigin(origin, allowed) {
  if (!origin) {
    return true;
  }
  if (allowed.includes(origin)) {
    return true;
  }
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

export async function buildServer({
  store,
  allowedOrigins = ['https://maxiarriagada.github.io'],
  rateLimitEnabled = true,
  logger = true,
} = {}) {
  if (!store) {
    throw new Error('store is required');
  }

  const app = Fastify({
    logger,
    bodyLimit: 256 * 1024,
    trustProxy: true,
  });

  await app.register(cors, {
    origin: (origin, callback) =>
      callback(null, corsOrigin(origin, allowedOrigins)),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86400,
  });

  if (rateLimitEnabled) {
    await app.register(rateLimit, {
      max: 180,
      timeWindow: '1 minute',
    });
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError || Number.isInteger(error.statusCode)) {
      return reply.code(error.statusCode || 400).send({
        error: error.message || 'Error de solicitud.',
      });
    }
    if (error.validation) {
      return reply.code(400).send({ error: 'Solicitud inválida.' });
    }
    request.log.error(error);
    return reply.code(500).send({ error: 'Error interno del servidor.' });
  });

  app.get('/health', async () => ({
    ok: true,
    revision: store.fleetRevision(),
  }));

  app.post('/v1/enroll', async (request) => {
    const body = request.body || {};
    return store.enroll({
      fleetCode: body.fleetCode,
      nodeId: body.nodeId,
      enrollSecret: body.enrollSecret,
      clientId: body.clientId,
      platform: body.platform,
    });
  });

  app.post('/v1/sync', async (request) => {
    const ctx = store.authenticate(request);
    return store.sync(ctx, request.body || {});
  });

  app.post('/v1/telemetry', async (request) => {
    const ctx = store.authenticate(request);
    return store.ingestTelemetry(ctx, request.body || {});
  });

  app.get('/v1/admin/positions', async (request) => {
    const ctx = store.authenticate(request);
    return { positions: store.listPositions(ctx) };
  });

  app.get('/v1/admin/messages', async (request) => {
    const ctx = store.authenticate(request);
    return { messages: store.listMessages(ctx) };
  });

  app.get('/v1/admin/nodes', async (request) => {
    const ctx = store.authenticate(request);
    return { nodes: store.listNodes(ctx) };
  });

  app.post('/v1/admin/nodes/:nodeId/approve', async (request) => {
    const ctx = store.authenticate(request);
    return {
      node: store.approveNode(ctx, request.params.nodeId),
    };
  });

  app.post('/v1/admin/nodes/:nodeId/reject', async (request) => {
    const ctx = store.authenticate(request);
    return {
      node: store.rejectNode(ctx, request.params.nodeId),
    };
  });

  app.post('/v1/admin/nodes/:nodeId/role', async (request) => {
    const ctx = store.authenticate(request);
    return {
      node: store.setNodeRole(
        ctx,
        request.params.nodeId,
        request.body?.role,
      ),
    };
  });

  return app;
}
