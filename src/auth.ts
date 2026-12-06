import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { HTTPException } from "hono/http-exception";
import { config, SCOPES } from "./config.ts";

interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // epoch ms
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

let tokens: Tokens | null = null;
let refreshing: Promise<void> | null = null;

// state -> code_verifier for logins that are in progress
const pendingLogins = new Map<string, string>();

export function isLoggedIn(): boolean {
  return tokens !== null;
}

/** Step 1 of PKCE: create a verifier, send only its hash to Spotify. */
export function buildAuthorizeUrl(): string {
  const verifier = randomBytes(64).toString("base64url"); // 86 chars (spec: 43-128)
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(16).toString("base64url");
  pendingLogins.set(state, verifier);

  const url = new URL("https://accounts.spotify.com/authorize");
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    redirect_uri: config.redirectUri,
    scope: SCOPES.join(" "),
    code_challenge_method: "S256",
    code_challenge: challenge,
    state,
  }).toString();
  return url.toString();
}

/** Step 2 of PKCE: exchange the code + original verifier for tokens. */
export async function handleCallback(code: string, state: string): Promise<void> {
  const verifier = pendingLogins.get(state);
  if (!verifier) {
    throw new HTTPException(400, { message: "Unknown or expired login state. Start again at /login." });
  }
  pendingLogins.delete(state);

  const response = await requestToken({
    grant_type: "authorization_code",
    code,
    redirect_uri: config.redirectUri,
    client_id: config.clientId,
    code_verifier: verifier,
  });
  await saveTokens(response);
}

/** Returns a valid access token, refreshing it first if it is about to expire. */
export async function getAccessToken(): Promise<string> {
  if (!tokens) {
    throw new HTTPException(401, {
      message: `Not logged in. Open http://${config.hostname}:${config.port}/login in your browser.`,
    });
  }
  if (Date.now() > tokens.expiresAt - 60_000) {
    // Share one refresh between concurrent requests.
    refreshing ??= refresh().finally(() => {
      refreshing = null;
    });
    await refreshing;
  }
  return tokens!.accessToken;
}

export async function loadTokens(): Promise<void> {
  try {
    tokens = JSON.parse(await readFile(config.tokenFile, "utf8")) as Tokens;
  } catch {
    tokens = null;
  }
}

async function refresh(): Promise<void> {
  const response = await requestToken({
    grant_type: "refresh_token",
    refresh_token: tokens!.refreshToken,
    client_id: config.clientId,
  });
  await saveTokens(response);
}

async function requestToken(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  if (!res.ok) {
    throw new HTTPException(401, {
      message: `Spotify token request failed (${res.status}): ${await res.text()}. Try /login again.`,
    });
  }
  return (await res.json()) as TokenResponse;
}

async function saveTokens(response: TokenResponse): Promise<void> {
  tokens = {
    accessToken: response.access_token,
    // Spotify may or may not rotate the refresh token; keep the old one if not.
    refreshToken: response.refresh_token ?? tokens?.refreshToken ?? "",
    expiresAt: Date.now() + response.expires_in * 1000,
  };
  await mkdir(dirname(config.tokenFile), { recursive: true });
  await writeFile(config.tokenFile, JSON.stringify(tokens, null, 2), { mode: 0o600 });
}
