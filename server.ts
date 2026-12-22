import 'dotenv/config';
import express from 'express';
import compression from 'compression';
import http from 'http';
import path from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import { getDb } from './server/db/schema.ts';
import { seedInitialData } from './server/db/seed.ts';
import { createApiRouter } from './server/routes/api.ts';
import { processOutboxEvents, RealtimeBroadcaster } from './server/engine/notificationEngine.ts';
import { runBackgroundTick } from './server/engine/scheduler.ts';
import { getWebPushConfig, processWebPushQueue } from './server/engine/webPush.ts';
import { precompressedAssets, sendPrecompressedAsset } from './server/staticAssets.ts';
import {
  findSession,
  isSessionHashValid,
  readSessionToken,
} from './server/auth/sessions.ts';

const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  getWebPushConfig();
  const db = getDb();
  seedInitialData(db);
  processOutboxEvents(db);

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const socketSessions = new WeakMap<WebSocket, { userId: string; tokenHash: string }>();

  server.on('upgrade', (request, socket, head) => {
    const pathname = new URL(
      request.url || '/',
      `http://${request.headers.host || 'localhost'}`
    ).pathname;
    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }

    const origin = request.headers.origin;
    if (origin) {
      try {
        const forwardedProtocolHeader = request.headers['x-forwarded-proto'];
        const forwardedProtocol = Array.isArray(forwardedProtocolHeader)
          ? forwardedProtocolHeader[0]?.split(',')[0].trim()
          : forwardedProtocolHeader?.split(',')[0].trim();
        const expectedOrigin = new URL(
          `${forwardedProtocol || 'http'}://${request.headers.host || 'localhost'}`
        ).origin;
        if (new URL(origin).origin !== expectedOrigin) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
      } catch {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    const session = findSession(db, readSessionToken(request.headers.cookie));
    if (!session) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      socketSessions.set(ws, session);
      wss.emit('connection', ws, request);
    });
  });

  // Track active WebSocket clients per userId
  const userSockets = new Map<string, Set<WebSocket>>();

  wss.on('connection', (ws) => {
    const session = socketSessions.get(ws);
    if (!session) {
      ws.close(1008, 'Profile setup required');
      return;
    }

    const boundUserId = session.userId;

    const attach = (uid: string) => {
      if (!userSockets.has(uid)) userSockets.set(uid, new Set());
      userSockets.get(uid)!.add(ws);
    };
    const detach = (uid: string) => {
      const set = userSockets.get(uid);
      if (!set) return;
      set.delete(ws);
      if (set.size === 0) {
        userSockets.delete(uid);
      }
    };

    attach(boundUserId);
    ws.send(JSON.stringify({ event: 'ws:connected', data: { userId: boundUserId } }));

    ws.on('close', () => {
      detach(boundUserId);
    });
  });

  const broadcaster: RealtimeBroadcaster = (userIds, eventName, payload) => {
    const message = JSON.stringify({ event: eventName, data: payload });
    const sessionValidity = new Map<string, boolean>();
    for (const uid of userIds) {
      const sockets = userSockets.get(uid);
      if (!sockets) continue;
      for (const sock of sockets) {
        const session = socketSessions.get(sock);
        if (session && !sessionValidity.has(session.tokenHash)) {
          sessionValidity.set(session.tokenHash, isSessionHashValid(db, session.tokenHash));
        }
        if (!session || !sessionValidity.get(session.tokenHash)) {
          sock.close(1008, 'Session expired');
        } else if (sock.readyState === WebSocket.OPEN) {
          sock.send(message);
        }
      }
    }
  };

  // Mount API routes
  const apiRouter = createApiRouter(db, broadcaster);
  if (process.env.NODE_ENV !== 'production') {
    apiRouter.post('/tests/run', async (_req, res, next) => {
      try {
        const { runAllAcceptanceTests } = await import('./server/tests/acceptanceSuite.ts');
        const results = runAllAcceptanceTests();
        res.json({
          total: results.length,
          passed: results.filter((r) => r.passed).length,
          results,
        });
      } catch (error) {
        next(error);
      }
    });
  }
  app.use('/api', compression(), apiRouter);

  // Background worker tick (every 3s: reminders, auto-returns, escalations, retries)
  let workerBusy = false;
  let pushWorkerBusy = false;
  const workerInterval = setInterval(() => {
    if (workerBusy) return;
    workerBusy = true;
    try {
      runBackgroundTick(db, broadcaster);
    } catch (err) {
      console.error('Background worker tick error:', err);
    } finally {
      workerBusy = false;
    }
    if (!pushWorkerBusy) {
      pushWorkerBusy = true;
      void processWebPushQueue(db)
        .catch((err) => console.error('Web Push worker error:', err))
        .finally(() => { pushWorkerBusy = false; });
    }
  }, 3000);
  workerInterval.unref();
  const sessionValidationInterval = setInterval(() => {
    const sessionValidity = new Map<string, boolean>();
    for (const socket of wss.clients) {
      const session = socketSessions.get(socket);
      if (session && !sessionValidity.has(session.tokenHash)) {
        sessionValidity.set(session.tokenHash, isSessionHashValid(db, session.tokenHash));
      }
      if (!session || !sessionValidity.get(session.tokenHash)) {
        socket.close(1008, 'Session expired');
      }
    }
  }, 60_000);
  sessionValidationInterval.unref();

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down GoForGrow.`);
    clearInterval(workerInterval);
    clearInterval(sessionValidationInterval);
    let databaseClosed = false;
    const closeDatabase = () => {
      if (databaseClosed) return;
      db.close();
      databaseClosed = true;
    };
    for (const socket of wss.clients) {
      socket.close(1001, 'Server shutting down');
    }

    const forceClose = setTimeout(() => {
      for (const socket of wss.clients) socket.terminate();
      server.closeAllConnections();
      closeDatabase();
    }, 10_000);
    forceClose.unref();

    server.close(() => {
      clearTimeout(forceClose);
      wss.close();
      closeDatabase();
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(precompressedAssets(distDir));
    app.use(
      express.static(distDir, {
        maxAge: '7d',
        setHeaders: (res, filePath) => {
          if (/\.(html|js|css|svg|json|webmanifest)$/.test(filePath)) res.vary('Accept-Encoding');
          if (
            filePath.endsWith('sw.js') ||
            filePath.endsWith('push-sw.js') ||
            filePath.endsWith('registerSW.js') ||
            filePath.endsWith('manifest.webmanifest') ||
            filePath === path.join(distDir, 'index.html')
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (
            path.dirname(filePath) === path.join(distDir, 'assets') &&
            /-[A-Za-z0-9_-]{8,}\.[^.]+$/.test(path.basename(filePath))
          ) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (req, res, next) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.vary('Accept-Encoding');
      if (sendPrecompressedAsset(distDir, req, res, next, 'index.html')) return;
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
        ws: {
          server,
          path: '/__vite_hmr',
        },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`GoForGrow server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start GoForGrow server:', err);
  process.exit(1);
});
