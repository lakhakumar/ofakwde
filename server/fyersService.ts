import crypto from 'node:crypto';

const FYERS_API_BASE = 'https://api-t1.fyers.in/api/v3';

export interface FyersSession {
  sessionToken: string;
  appId: string;
  accessToken: string;
  profileName: string;
  fyId: string;
  createdAt: number;
}

interface PendingOAuthState {
  state: string;
  appId: string;
  secretKey: string;
  redirectUri: string;
  createdAt: number;
}

const sessions = new Map<string, FyersSession>();
const pendingStates = new Map<string, PendingOAuthState>();
let activeRecorderSession: FyersSession | null = null;

const STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 20 * 60 * 60 * 1000;

export function computeAppIdHash(appId: string, secretKey: string): string {
  return crypto
    .createHash('sha256')
    .update(`${appId.trim()}:${secretKey.trim()}`)
    .digest('hex');
}

export function maskAppId(appId: string): string {
  const clean = appId.trim();
  if (clean.length <= 6) return '***';
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

export function getEnvFyersConfig() {
  const appId = (process.env.FYERS_APP_ID ?? '').trim();
  const secretKey = (process.env.FYERS_SECRET_KEY ?? '').trim();
  const appUrl = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  const redirectUri =
    (process.env.FYERS_REDIRECT_URI ?? '').trim() ||
    (appUrl && appUrl !== 'MY_APP_URL'
      ? `${appUrl}/auth/fyers/callback`
      : 'http://localhost:3000/auth/fyers/callback');

  return {
    appId,
    secretKey,
    redirectUri,
    hasEnvCredentials: Boolean(appId && secretKey),
  };
}

export function pruneExpiredEntries() {
  const now = Date.now();
  for (const [key, value] of pendingStates.entries()) {
    if (now - value.createdAt > STATE_TTL_MS) {
      pendingStates.delete(key);
    }
  }
  for (const [key, value] of sessions.entries()) {
    if (now - value.createdAt > SESSION_TTL_MS) {
      sessions.delete(key);
      if (activeRecorderSession?.sessionToken === key) {
        activeRecorderSession = null;
      }
    }
  }
}

export function createOAuthAuthorizationUrl(params: {
  appId?: string;
  secretKey?: string;
  redirectUri?: string;
}): { url: string; state: string; redirectUri: string } {
  pruneExpiredEntries();
  const envCfg = getEnvFyersConfig();
  const appId = (params.appId ?? '').trim() || envCfg.appId;
  const secretKey = (params.secretKey ?? '').trim() || envCfg.secretKey;
  const redirectUri = (params.redirectUri ?? '').trim() || envCfg.redirectUri;

  if (!appId || !secretKey) {
    throw new Error('FYERS App ID and Secret Key are required to initiate OAuth login.');
  }

  let parsedRedirect: URL;
  try {
    parsedRedirect = new URL(redirectUri);
  } catch {
    throw new Error('Invalid Redirect URI format.');
  }
  if (parsedRedirect.protocol !== 'https:' && parsedRedirect.protocol !== 'http:') {
    throw new Error('Redirect URI must use http or https.');
  }

  const state = crypto.randomBytes(24).toString('hex');
  pendingStates.set(state, {
    state,
    appId,
    secretKey,
    redirectUri: parsedRedirect.toString(),
    createdAt: Date.now(),
  });

  const search = new URLSearchParams({
    client_id: appId,
    redirect_uri: parsedRedirect.toString(),
    response_type: 'code',
    state,
  });

  return {
    url: `${FYERS_API_BASE}/generate-authcode?${search.toString()}`,
    state,
    redirectUri: parsedRedirect.toString(),
  };
}

export function consumePendingOAuthState(state: string): PendingOAuthState | null {
  pruneExpiredEntries();
  const found = pendingStates.get(state);
  if (!found) return null;
  pendingStates.delete(state);
  return found;
}

async function fetchFyersProfile(
  appId: string,
  accessToken: string
): Promise<{ name: string; fyId: string }> {
  const response = await fetch(`${FYERS_API_BASE}/profile`, {
    method: 'GET',
    headers: {
      Authorization: `${appId}:${accessToken}`,
      Accept: 'application/json',
    },
  });

  const payload = (await response.json().catch(() => null)) as {
    s?: string;
    message?: string;
    data?: { name?: string; fy_id?: string };
  } | null;

  if (!response.ok || !payload || payload.s !== 'ok') {
    throw new Error(payload?.message || 'FYERS rejected the access token during profile check.');
  }

  return {
    name: payload.data?.name || 'FYERS Trader',
    fyId: payload.data?.fy_id || 'FYERS',
  };
}

export async function exchangeAuthCodeForSession(params: {
  authCode: string;
  appId?: string;
  secretKey?: string;
}): Promise<FyersSession> {
  const envCfg = getEnvFyersConfig();
  const appId = (params.appId ?? '').trim() || envCfg.appId;
  const secretKey = (params.secretKey ?? '').trim() || envCfg.secretKey;
  const authCode = params.authCode.trim();

  if (!appId || !secretKey || !authCode) {
    throw new Error('App ID, Secret Key, and Authorization Code are required.');
  }

  const appIdHash = computeAppIdHash(appId, secretKey);

  const response = await fetch(`${FYERS_API_BASE}/validate-authcode`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      appIdHash,
      code: authCode,
    }),
  });

  const payload = (await response.json().catch(() => null)) as {
    s?: string;
    message?: string;
    access_token?: string;
  } | null;

  if (!response.ok || !payload || payload.s !== 'ok' || !payload.access_token) {
    throw new Error(
      payload?.message || 'FYERS token exchange failed. Check App ID, Secret Key, and Auth Code.'
    );
  }

  return createVerifiedSession(appId, payload.access_token);
}

export async function createVerifiedSession(
  appIdInput: string,
  accessTokenInput: string
): Promise<FyersSession> {
  const envCfg = getEnvFyersConfig();
  const appId = appIdInput.trim() || envCfg.appId;
  const accessToken = accessTokenInput.trim();

  if (!appId || !accessToken) {
    throw new Error('Both FYERS App ID and Access Token are required.');
  }

  const profile = await fetchFyersProfile(appId, accessToken);
  const sessionToken = crypto.randomBytes(32).toString('hex');

  const session: FyersSession = {
    sessionToken,
    appId,
    accessToken,
    profileName: profile.name,
    fyId: profile.fyId,
    createdAt: Date.now(),
  };

  sessions.set(sessionToken, session);
  activeRecorderSession = session;
  return session;
}

export function getSession(sessionToken: string | null | undefined): FyersSession | null {
  pruneExpiredEntries();
  if (sessionToken) {
    return sessions.get(sessionToken) ?? null;
  }
  return null;
}

/**
 * Returns the active server-level FYERS session so the background recorder
 * keeps running smoothly even if the user closes and reopens the browser tab.
 */
export function getActiveServerFyersSession(): FyersSession | null {
  pruneExpiredEntries();
  return activeRecorderSession;
}

export function revokeSession(sessionToken: string | null | undefined): void {
  if (sessionToken) {
    sessions.delete(sessionToken);
    if (activeRecorderSession?.sessionToken === sessionToken) {
      activeRecorderSession = null;
    }
  } else {
    activeRecorderSession = null;
    sessions.clear();
  }
}
