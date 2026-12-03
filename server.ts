import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import { getDb } from './server/db/schema.ts';
import { seedInitialData } from './server/db/seed.ts';
import { createApiRouter } from './server/routes/api.ts';
import { processOutboxEvents, RealtimeBroadcaster } from './server/engine/notificationEngine.ts';
import { runBackgroundTick } from './server/engine/scheduler.ts';
import { runAllAcceptanceTests } from './server/tests/acceptanceSuite.ts';

const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  const db = getDb();
  seedInitialData(db);
  processOutboxEvents(db);

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const pathname = new URL(
      request.url || '/',
      `http://${request.headers.host || 'localhost'}`
    ).pathname;
    if (pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  // Track active WebSocket clients per userId
  const userSockets = new Map<string, Set<WebSocket>>();

  wss.on('connection', (ws) => {
    const bound = db
      .prepare('SELECT user_id FROM app_profile_binding WHERE id = 1')
      .get() as { user_id: string } | undefined;

    if (!bound) {
      ws.close(1008, 'Profile setup required');
      return;
    }

    const boundUserId = bound.user_id;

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
    for (const uid of userIds) {
      const sockets = userSockets.get(uid);
      if (!sockets) continue;
      for (const sock of sockets) {
        if (sock.readyState === WebSocket.OPEN) {
          sock.send(message);
        }
      }
    }
  };

  // Mount API routes
  const apiRouter = createApiRouter(db, broadcaster);
  apiRouter.post('/tests/run', (_req, res) => {
    const results = runAllAcceptanceTests();
    res.json({
      total: results.length,
      passed: results.filter((r) => r.passed).length,
      results,
    });
  });
  app.use('/api', apiRouter);

  // Background worker tick (every 3s: reminders, auto-returns, escalations, retries)
  let workerBusy = false;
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
  }, 3000);
  workerInterval.unref();

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        maxAge: '7d',
        setHeaders: (res, filePath) => {
          if (
            filePath.endsWith('sw.js') ||
            filePath.endsWith('registerSW.js') ||
            filePath.endsWith('manifest.webmanifest')
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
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
