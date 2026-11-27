import React, { useEffect, useState } from 'react';
import { Check, Copy, RefreshCw, Server } from 'lucide-react';

interface HealthResult {
  ok: boolean;
  service: string;
  timezone: string;
  todayIst: string;
  uptimeSec: number;
  contracts: number;
  persistedTicks: {
    NIFTY_FUT: number;
    BANKNIFTY_FUT: number;
  };
  fyersRecorderRunning: boolean;
  deltaIndiaConnected: boolean;
}

const SNIPPETS = {
  env: `# .env on your Mumbai / Bengaluru VPS (IST mode)
NODE_ENV=production
PORT=3000
TZ=Asia/Kolkata
APP_URL=https://flow.yourdomain.in

# FYERS API v3 (NFO SQLite Recorder + MCX Live)
FYERS_APP_ID=YOUR_APP_ID-100
FYERS_SECRET_KEY=YOUR_FYERS_SECRET_KEY
FYERS_REDIRECT_URI=https://flow.yourdomain.in/auth/fyers/callback

# Delta Exchange India (BTCUSD & ETHUSD 24/7 Live)
DELTA_INDIA_API_KEY=YOUR_DELTA_INDIA_API_KEY
DELTA_INDIA_API_SECRET=YOUR_DELTA_INDIA_API_SECRET

# Persistent SQLite DB path + Optional Arkenwell Dashboard URL
SQLITE_DB_PATH=./data/orderflow.sqlite
ARKENWELL_URL=https://arkenwell.yourdomain.in`,

  docker: `# Deploy with Docker Compose (persists SQLite ticks in ./data)
cp .env.example .env && nano .env
mkdir -p data
docker compose up -d --build
docker compose logs -f atas-flow`,

  pm2: `# Deploy directly on Ubuntu 24.04 LTS with Node 22 + PM2
npm ci
npm run build
pm2 start ecosystem.config.cjs
pm2 save && pm2 startup`,

  nginx: `# /etc/nginx/sites-available/atas-flow (Dual-app proxy: ATAS Flow + Arkenwell)
server {
    listen 80;
    server_name flow.yourdomain.in;

    # ATAS Flow + /ws/orderflow WebSocket
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 86400;
    }

    # Optional: Co-host your Arkenwell Dashboard on port 3001
    location /arkenwell/ {
        proxy_pass http://127.0.0.1:3001/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}`,
};

export const VpsDeployView: React.FC = () => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthResult | null>(null);
  const [checking, setChecking] = useState(false);

  const copySnippet = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      setCopiedKey(null);
    }
  };

  const checkHealth = async () => {
    setChecking(true);
    try {
      const res = await fetch('/api/health');
      if (res.ok) {
        setHealth((await res.json()) as HealthResult);
      }
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    void checkHealth();
  }, []);

  return (
    <div
      className="h-full overflow-y-auto bg-[#0B0E14] px-6 py-6"
      data-testid="vps-deploy-view"
    >
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-4 border-b border-[#1F2633]">
          <div className="min-w-0">
            <h1
              className="text-xl font-semibold text-[#E6EDF3] tracking-tight"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              VPS Deployment &amp; SQLite Persistence
            </h1>
            <p className="text-sm text-[#8B95A7] mt-1">
              Production configs included (
              <code className="text-xs font-mono text-[#C5D0DF]">Dockerfile</code>,{' '}
              <code className="text-xs font-mono text-[#C5D0DF]">docker-compose.yml</code>,{' '}
              <code className="text-xs font-mono text-[#C5D0DF]">ecosystem.config.cjs</code>) with
              Node 22 native SQLite WAL storage for multi-day NIFTY &amp; BANKNIFTY futures history.
            </p>
          </div>
          <button
            type="button"
            onClick={checkHealth}
            disabled={checking}
            data-testid="check-health-btn"
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-[#E6EDF3] bg-[#161C27] hover:bg-[#1E2738] border border-[#253045] rounded transition-colors whitespace-nowrap shrink-0 self-start md:self-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
            Refresh Health
          </button>
        </div>

        {/* Live Health Diagnostics */}
        {health && (
          <div
            className="grid grid-cols-2 md:grid-cols-5 gap-3 p-4 bg-[#11151E] border border-[#1F2633] rounded text-xs font-mono tabular-nums"
            data-testid="vps-health-strip"
          >
            <div>
              <div className="text-[10px] font-sans text-[#8B95A7] mb-0.5">Server Status</div>
              <div className="inline-flex items-center gap-1.5 text-[#34D399] font-semibold">
                <Server className="w-3.5 h-3.5" />
                Healthy ({health.uptimeSec}s)
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#8B95A7] mb-0.5">IST Trading Date</div>
              <div className="text-[#E6EDF3]">{health.todayIst} (IST)</div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#8B95A7] mb-0.5">FYERS Recorder</div>
              <div className={health.fyersRecorderRunning ? 'text-[#34D399]' : 'text-[#8B95A7]'}>
                {health.fyersRecorderRunning ? 'Running' : 'Idle / Awaiting Auth'}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#8B95A7] mb-0.5">Delta India WS</div>
              <div className={health.deltaIndiaConnected ? 'text-[#34D399]' : 'text-[#F59E0B]'}>
                {health.deltaIndiaConnected ? 'Connected (24/7)' : 'Reconnecting'}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#8B95A7] mb-0.5">SQLite Persisted</div>
              <div className="text-[#E6EDF3]">
                NF {health.persistedTicks.NIFTY_FUT} · BNF {health.persistedTicks.BANKNIFTY_FUT}
              </div>
            </div>
          </div>
        )}

        {/* 2-Column Deployment Blueprint */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {(
            [
              {
                key: 'env',
                title: '1. Configure FYERS, Delta India & Arkenwell (.env)',
                desc: 'Keep FYERS_SECRET_KEY and DELTA_INDIA_API_SECRET strictly on your VPS server. SQLite stores NIFTY & BANKNIFTY ticks in ./data/orderflow.sqlite.',
                code: SNIPPETS.env,
              },
              {
                key: 'docker',
                title: '2. Docker Compose with SQLite Volume',
                desc: 'Node 22 Alpine container mounts ./data:/app/data so multi-day NIFTY & BANKNIFTY futures recordings survive container restarts.',
                code: SNIPPETS.docker,
              },
              {
                key: 'pm2',
                title: '3. Bare-Metal Ubuntu 24.04 + PM2',
                desc: 'Alternative non-Docker VPS deployment with TZ=Asia/Kolkata and auto-restart via ecosystem.config.cjs.',
                code: SNIPPETS.pm2,
              },
              {
                key: 'nginx',
                title: '4. Nginx Reverse Proxy (ATAS Flow + Arkenwell)',
                desc: 'Supports /ws/orderflow WebSocket upgrades and optional sibling /arkenwell/ routing on the same domain.',
                code: SNIPPETS.nginx,
              },
            ] as const
          ).map((block) => (
            <div
              key={block.key}
              className="flex flex-col bg-[#11151E] border border-[#1F2633] rounded-md overflow-hidden"
            >
              <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-[#1F2633]">
                <div>
                  <h2 className="text-sm font-semibold text-[#E6EDF3]">{block.title}</h2>
                  <p className="text-xs text-[#8B95A7] mt-0.5 leading-relaxed">{block.desc}</p>
                </div>
                <button
                  type="button"
                  onClick={() => copySnippet(block.key, block.code)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#C5D0DF] hover:text-white bg-[#181E2A] hover:bg-[#232C3D] rounded transition-colors whitespace-nowrap shrink-0"
                  aria-label={`Copy ${block.title} config`}
                >
                  {copiedKey === block.key ? (
                    <>
                      <Check className="w-3 h-3 text-[#34D399]" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
              <pre className="p-4 text-[11px] leading-relaxed font-mono text-[#C5D0DF] overflow-x-auto bg-[#0B0E14] flex-1">
                <code>{block.code}</code>
              </pre>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
