import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { contractResolver } from './server/contractResolver.ts';
import { getOrderFlowDb, isSlotPersisted } from './server/db.ts';
import { deltaIndiaFeed } from './server/deltaIndiaFeed.ts';
import { fyersRecorder } from './server/fyersRecorder.ts';
import {
  consumePendingOAuthState,
  createOAuthAuthorizationUrl,
  createVerifiedSession,
  exchangeAuthCodeForSession,
  getActiveServerFyersSession,
  getEnvFyersConfig,
  getSession,
  maskAppId,
  revokeSession,
} from './server/fyersService.ts';
import { isValidIsoDate, toIstDateString } from './src/quant/istTime.ts';
import { buildFootprintBars, computeVolumeProfile } from './src/quant/orderflow.ts';
import { isValidSlotKey, type InstrumentSlotKey } from './src/quant/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function extractBearerToken(req: express.Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

function resolveFyersAuth(req: express.Request) {
  const bearer = extractBearerToken(req);
  return getSession(bearer) ?? getActiveServerFyersSession();
}

function escapeJsonForScript(obj: unknown): string {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

async function startServer() {
  // 1. Initialize SQLite database, start 24/7 Delta India feed, and sync FYERS symbol masters
  const db = getOrderFlowDb();
  deltaIndiaFeed.start();
  void contractResolver.refreshFromFyersMaster();

  // Refresh rolling FYERS contracts automatically every 6 hours
  const contractTimer = setInterval(() => {
    void contractResolver.refreshFromFyersMaster();
  }, 6 * 60 * 60 * 1000);
  if (typeof contractTimer.unref === 'function') contractTimer.unref();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));

  // ── Health & Diagnostics ───────────────────────────────────────────────
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'atas-flow-india',
      timezone: 'Asia/Kolkata (IST)',
      todayIst: toIstDateString(Date.now()),
      uptimeSec: Math.round(process.uptime()),
      contracts: contractResolver.getSlots().length,
      persistedTicks: db.getPersistedTotals(),
      fyersRecorderRunning: fyersRecorder.getStatus().running,
      deltaIndiaConnected: deltaIndiaFeed.getStatus().wsConnected,
    });
  });

  // ── Rolling Contract Resolution ────────────────────────────────────────
  app.get('/api/contracts', (_req, res) => {
    res.json(contractResolver.getSnapshot());
  });

  app.post('/api/contracts/refresh', async (_req, res) => {
    const snapshot = await contractResolver.refreshFromFyersMaster();
    res.json(snapshot);
  });

  // ── FYERS API v3 Authentication & Background Recorder Lifecycle ────────
  app.get('/api/fyers/status', (req, res) => {
    const envCfg = getEnvFyersConfig();
    const session = resolveFyersAuth(req);

    if (session) {
      res.json({
        authenticated: true,
        profileName: session.profileName,
        fyId: session.fyId,
        appIdMasked: maskAppId(session.appId),
        hasEnvCredentials: envCfg.hasEnvCredentials,
        redirectUri: envCfg.redirectUri,
        expiresNote: 'FYERS daily tokens expire at 06:30 IST. Recorder runs in background until manually stopped.',
      });
      return;
    }

    res.json({
      authenticated: false,
      hasEnvCredentials: envCfg.hasEnvCredentials,
      redirectUri: envCfg.redirectUri,
      expiresNote: 'Authenticate once daily to start live FYERS NFO recording and MCX feeds.',
    });
  });

  app.post('/api/fyers/auth-url', (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        appId?: string;
        secretKey?: string;
        redirectUri?: string;
      };
      const result = createOAuthAuthorizationUrl({
        appId: typeof body.appId === 'string' ? body.appId : undefined,
        secretKey: typeof body.secretKey === 'string' ? body.secretKey : undefined,
        redirectUri: typeof body.redirectUri === 'string' ? body.redirectUri : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to construct FYERS OAuth URL.',
      });
    }
  });

  const fyersCallbackHandler = async (req: express.Request, res: express.Response) => {
    const authCode = String(req.query.auth_code ?? req.query.code ?? '').trim();
    const state = String(req.query.state ?? '').trim();

    if (!authCode || !state) {
      res.status(400).setHeader('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html>
<html><body style="font-family:system-ui;background:#0B0E14;color:#E6EDF3;padding:24px;">
<h3>FYERS Authorization Incomplete</h3>
<p>Missing auth_code or state parameter from FYERS callback.</p>
</body></html>`);
      return;
    }

    const pending = consumePendingOAuthState(state);
    if (!pending) {
      res.status(400).setHeader('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html>
<html><body style="font-family:system-ui;background:#0B0E14;color:#E6EDF3;padding:24px;">
<h3>Expired or Invalid OAuth State</h3>
<p>Please close this window and restart FYERS login from ATAS Flow.</p>
</body></html>`);
      return;
    }

    try {
      const session = await exchangeAuthCodeForSession({
        authCode,
        appId: pending.appId,
        secretKey: pending.secretKey,
      });

      // Automatically start persistent NIFTY & BANKNIFTY background recorder
      fyersRecorder.startWithSession(session);

      const payload = {
        type: 'FYERS_OAUTH_SUCCESS',
        sessionToken: session.sessionToken,
        profileName: session.profileName,
        fyId: session.fyId,
        appIdMasked: maskAppId(session.appId),
      };

      res.setHeader('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html>
<html>
<body style="font-family:system-ui;background:#0B0E14;color:#E6EDF3;padding:24px;">
  <script>
    (function () {
      var data = ${escapeJsonForScript(payload)};
      if (window.opener) {
        window.opener.postMessage(data, '*');
        window.close();
      } else {
        window.location.href = '/';
      }
    })();
  </script>
  <p>FYERS authentication verified and background recorder started. Returning to ATAS Flow...</p>
</body>
</html>`);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'FYERS token validation failed.';
      const payload = { type: 'FYERS_OAUTH_ERROR', error: errMsg };
      res.status(400).setHeader('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html>
<html>
<body style="font-family:system-ui;background:#0B0E14;color:#E6EDF3;padding:24px;">
  <script>
    (function () {
      var data = ${escapeJsonForScript(payload)};
      if (window.opener) {
        window.opener.postMessage(data, '*');
      }
    })();
  </script>
  <h3>FYERS Authentication Failed</h3>
  <p>${errMsg.replace(/[<>&"]/g, '')}</p>
</body>
</html>`);
    }
  };

  app.get(['/auth/fyers/callback', '/auth/fyers/callback/'], fyersCallbackHandler);

  app.post('/api/fyers/exchange', async (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        appId?: string;
        secretKey?: string;
        authCode?: string;
      };
      const session = await exchangeAuthCodeForSession({
        appId: typeof body.appId === 'string' ? body.appId : undefined,
        secretKey: typeof body.secretKey === 'string' ? body.secretKey : undefined,
        authCode: typeof body.authCode === 'string' ? body.authCode : '',
      });
      fyersRecorder.startWithSession(session);
      res.json({
        authenticated: true,
        sessionToken: session.sessionToken,
        profileName: session.profileName,
        fyId: session.fyId,
        appIdMasked: maskAppId(session.appId),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Auth code exchange failed.',
      });
    }
  });

  app.post('/api/fyers/token', async (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        appId?: string;
        accessToken?: string;
      };
      const session = await createVerifiedSession(
        typeof body.appId === 'string' ? body.appId : '',
        typeof body.accessToken === 'string' ? body.accessToken : ''
      );
      fyersRecorder.startWithSession(session);
      res.json({
        authenticated: true,
        sessionToken: session.sessionToken,
        profileName: session.profileName,
        fyId: session.fyId,
        appIdMasked: maskAppId(session.appId),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Access token verification failed.',
      });
    }
  });

  app.post('/api/fyers/disconnect', (req, res) => {
    revokeSession(extractBearerToken(req));
    fyersRecorder.disconnectSession();
    res.json({ ok: true });
  });

  // ── Background Recorder Controls ───────────────────────────────────────
  app.get('/api/recorder/status', (_req, res) => {
    res.json(fyersRecorder.getStatus());
  });

  app.post('/api/recorder/start', (req, res) => {
    const session = resolveFyersAuth(req);
    if (!session) {
      res.status(401).json({ error: 'Authenticate with FYERS API v3 first to start background recording.' });
      return;
    }
    try {
      fyersRecorder.startWithSession(session);
      res.json(fyersRecorder.getStatus());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to start background recorder.',
      });
    }
  });

  app.post('/api/recorder/stop', (req, res) => {
    const session = resolveFyersAuth(req);
    if (!session && !fyersRecorder.getStatus().running) {
      res.status(400).json({ error: 'Recorder is not currently running.' });
      return;
    }
    fyersRecorder.stopManual();
    res.json(fyersRecorder.getStatus());
  });

  // ── Delta Exchange India Auth & Status ─────────────────────────────────
  app.get('/api/delta/status', (_req, res) => {
    res.json(deltaIndiaFeed.getStatus());
  });

  app.post('/api/delta/connect', async (req, res) => {
    try {
      const body = (req.body ?? {}) as { apiKey?: string; apiSecret?: string };
      const verified = await deltaIndiaFeed.verifyCredentials(
        typeof body.apiKey === 'string' ? body.apiKey : '',
        typeof body.apiSecret === 'string' ? body.apiSecret : ''
      );
      res.json({
        ok: true,
        accountEmail: verified.email,
        status: deltaIndiaFeed.getStatus(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Delta Exchange India authentication failed.',
      });
    }
  });

  app.post('/api/delta/disconnect', (_req, res) => {
    deltaIndiaFeed.disconnectAuth();
    res.json({ ok: true, status: deltaIndiaFeed.getStatus() });
  });

  // ── Strict Real-Only Market Data Endpoints (SQLite + Live Buffers) ─────
  app.get('/api/market/dates', (req, res) => {
    const slotParam = String(req.query.slot ?? 'NIFTY_FUT').trim();
    if (!isValidSlotKey(slotParam)) {
      res.status(400).json({ error: 'Invalid instrument slot.' });
      return;
    }
    if (!isSlotPersisted(slotParam)) {
      res.json({ slotKey: slotParam, persistHistory: false, dates: [] });
      return;
    }
    const dates = db.getAvailableDates(slotParam);
    res.json({
      slotKey: slotParam,
      persistHistory: true,
      todayIst: toIstDateString(Date.now()),
      dates,
    });
  });

  app.get('/api/market/ticks', (req, res) => {
    const slotParam = String(req.query.slot ?? 'NIFTY_FUT').trim();
    if (!isValidSlotKey(slotParam)) {
      res.status(400).json({ error: 'Invalid instrument slot.' });
      return;
    }

    const slot = contractResolver.getSlot(slotParam);
    const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const beforeTsParam = req.query.beforeTs ? Number(req.query.beforeTs) : NaN;
    const limitParam = Math.max(200, Math.min(15000, Number(req.query.limit) || 6000));

    // 1. Delta Exchange India (24/7 live-only in-memory buffer)
    if (slot.provider === 'delta-india') {
      res.json({
        slotKey: slot.slotKey,
        symbol: slot.symbol,
        persistHistory: false,
        ticks: deltaIndiaFeed.getLiveTicks(slot.slotKey),
        dom: deltaIndiaFeed.getLiveDom(slot.slotKey),
        hasMore: false,
      });
      return;
    }

    // 2. FYERS MCX (live-only in-memory buffer, never saved to SQLite)
    if (slot.provider === 'fyers-mcx') {
      fyersRecorder.requestMcxLiveSlot(slot.slotKey);
      res.json({
        slotKey: slot.slotKey,
        symbol: slot.symbol,
        persistHistory: false,
        ticks: fyersRecorder.getEphemeralTicks(slot.slotKey),
        dom: fyersRecorder.getLiveDom(slot.slotKey),
        hasMore: false,
      });
      return;
    }

    // 3. FYERS NFO (NIFTY_FUT / BANKNIFTY_FUT — persisted in SQLite)
    if (isSlotPersisted(slot.slotKey)) {
      const liveDom = fyersRecorder.getLiveDom(slot.slotKey);

      // Left-scroll cursor pagination across earlier recorded sessions
      if (Number.isFinite(beforeTsParam) && beforeTsParam > 0) {
        const page = db.queryTicksBefore(slot.slotKey, beforeTsParam, limitParam);
        res.json({
          slotKey: slot.slotKey,
          symbol: slot.symbol,
          persistHistory: true,
          ticks: page.ticks,
          dom: liveDom,
          hasMore: page.hasMore,
        });
        return;
      }

      // Specific IST trading date filter
      if (dateParam && dateParam !== 'continuous') {
        if (!isValidIsoDate(dateParam)) {
          res.status(400).json({ error: 'Date must be formatted as YYYY-MM-DD (IST).' });
          return;
        }
        const dayTicks = db.queryTicksByDate(slot.slotKey, dateParam, limitParam);
        res.json({
          slotKey: slot.slotKey,
          symbol: slot.symbol,
          persistHistory: true,
          dateIst: dateParam,
          ticks: dayTicks,
          dom: liveDom,
          hasMore: false,
        });
        return;
      }

      // Continuous latest multi-day window
      const latest = db.queryLatestTicks(slot.slotKey, limitParam);
      res.json({
        slotKey: slot.slotKey,
        symbol: slot.symbol,
        persistHistory: true,
        ticks: latest.ticks,
        dom: liveDom,
        hasMore: latest.hasMore,
      });
      return;
    }

    res.json({
      slotKey: slot.slotKey,
      symbol: slot.symbol,
      persistHistory: false,
      ticks: [],
      dom: null,
      hasMore: false,
    });
  });

  // ── Arkenwell Dashboard Integration Settings & Open Order-Flow Bridge ──
  app.get('/api/settings/arkenwell', (_req, res) => {
    res.json(db.getArkenwellSettings());
  });

  app.post('/api/settings/arkenwell', (req, res) => {
    try {
      const body = (req.body ?? {}) as { url?: string; layout?: 'full' | 'split' };
      const saved = db.saveArkenwellSettings({
        url: typeof body.url === 'string' ? body.url : undefined,
        layout: body.layout === 'full' || body.layout === 'split' ? body.layout : undefined,
      });
      res.json(saved);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid Arkenwell settings.',
      });
    }
  });

  // Open bridge endpoint for Arkenwell dashboard to pull live/stored order-flow metrics in IST
  app.get('/api/bridge/orderflow', (req, res) => {
    const slotParam = String(req.query.slot ?? 'NIFTY_FUT').trim();
    if (!isValidSlotKey(slotParam)) {
      res.status(400).json({ error: 'Invalid slot parameter.' });
      return;
    }
    const slot = contractResolver.getSlot(slotParam);
    const ticks =
      slot.provider === 'delta-india'
        ? deltaIndiaFeed.getLiveTicks(slot.slotKey)
        : slot.provider === 'fyers-mcx'
        ? fyersRecorder.getEphemeralTicks(slot.slotKey)
        : isSlotPersisted(slot.slotKey)
        ? db.queryLatestTicks(slot.slotKey, 3000).ticks
        : [];

    const bars = buildFootprintBars(ticks, 300, slot.defaultStep, 3.0, Math.max(10, slot.lotSize));
    const vp = computeVolumeProfile(bars, 0.7);
    const lastBar = bars[bars.length - 1] ?? null;

    res.json({
      timezone: 'Asia/Kolkata',
      todayIst: toIstDateString(Date.now()),
      slotKey: slot.slotKey,
      symbol: slot.symbol,
      provider: slot.provider,
      persistHistory: slot.persistHistory,
      hasData: ticks.length > 0,
      tickCount: ticks.length,
      ltp: lastBar?.close ?? null,
      poc: vp.pocPrice || null,
      vah: vp.vahPrice || null,
      val: vp.valPrice || null,
      sessionDelta: vp.totalDelta,
      sessionVolume: vp.totalVolume,
      latestBarTs: lastBar?.ts ?? null,
      recorderRunning: fyersRecorder.getStatus().running,
    });
  });

  // ── HTTP + WebSocket Server (/ws/orderflow) ────────────────────────────
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const pathname = new URL(
      request.url ?? '/',
      `http://${request.headers.host || 'localhost'}`
    ).pathname;
    if (pathname === '/ws/orderflow') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  const clientSubs = new Map<WebSocket, InstrumentSlotKey>();

  const broadcastLive = (event: {
    slotKey: InstrumentSlotKey;
    tick?: unknown;
    dom?: unknown;
  }) => {
    const payload = JSON.stringify({
      type: 'live_update',
      slotKey: event.slotKey,
      ticks: event.tick ? [event.tick] : [],
      dom: event.dom ?? null,
    });

    for (const [ws, subscribedSlot] of clientSubs.entries()) {
      if (ws.readyState === WebSocket.OPEN && subscribedSlot === event.slotKey) {
        ws.send(payload);
      }
    }
  };

  fyersRecorder.onLive(broadcastLive);
  deltaIndiaFeed.onLive(broadcastLive);

  fyersRecorder.onStatus((status) => {
    const payload = JSON.stringify({ type: 'recorder_status', status });
    for (const ws of clientSubs.keys()) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      }
    }
  });

  wss.on('connection', (ws) => {
    clientSubs.set(ws, 'NIFTY_FUT');
    ws.send(JSON.stringify({ type: 'recorder_status', status: fyersRecorder.getStatus() }));

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as { type?: string; slotKey?: string };
        if (msg.type === 'subscribe' && msg.slotKey && isValidSlotKey(msg.slotKey)) {
          clientSubs.set(ws, msg.slotKey);
          const slot = contractResolver.getSlot(msg.slotKey);
          if (slot.provider === 'fyers-mcx') {
            fyersRecorder.requestMcxLiveSlot(msg.slotKey);
          }
        }
      } catch {
        // Ignore malformed client message
      }
    });

    ws.on('close', () => {
      clientSubs.delete(ws);
    });
  });

  // ── Vite Dev Middleware or Production Static Bundle ────────────────────
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Flush SQLite cleanly on shutdown
  const shutdown = () => {
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[ATAS Flow] Server listening on http://0.0.0.0:${PORT} (${IS_PROD ? 'production' : 'development'}) — IST Mode`
    );
  });
}

startServer().catch((err) => {
  console.error('[ATAS Flow] Fatal startup error:', err);
  process.exit(1);
});
