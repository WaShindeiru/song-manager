import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { HTTPException } from "hono/http-exception";
import type { ProviderConfig } from "./config.ts";

/** OAuth 2.0 Authorization Code flow with PKCE, shared by all providers. */
export interface OAuthClient {
  isLoggedIn(): boolean;
  /** User id from the token response, if the provider sends one (TIDAL does). */
  getUserId(): string | null;
  buildAuthorizeUrl(): string;
  handleCallback(code: string, state: string): Promise<void>;
  getAccessToken(): Promise<string>;
  loadTokens(): Promise<void>;
}

export interface OAuthOptions extends ProviderConfig {
  serviceName: string;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // epoch ms
  userId?: string;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  user_id?: string | number;
}

export function createOAuthClient(opts: OAuthOptions): OAuthClient {
  let tokens: Tokens | null = null;
  let refreshing: Promise<void> | null = null;
  const pendingLogins = new Map<string, string>(); // state -> code_verifier

  async function requestToken(params: Record<string, string>): Promise<TokenResponse> {
    const res = await fetch(opts.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    });
    if (!res.ok) {
      throw new HTTPException(401, {
        message: `${opts.serviceName} token request failed (${res.status}): ${await res.text()}. Log in again at ${opts.loginUrl}`,
      });
    }
    return (await res.json()) as TokenResponse;
  }

  async function saveTokens(response: TokenResponse): Promise<void> {
    tokens = {
      accessToken: response.access_token,
      // The refresh token may or may not be rotated; keep the old one if not.
      refreshToken: response.refresh_token ?? tokens?.refreshToken ?? "",
      expiresAt: Date.now() + response.expires_in * 1000,
      userId: response.user_id != null ? String(response.user_id) : tokens?.userId,
    };
    await mkdir(dirname(opts.tokenFile), { recursive: true });
    await writeFile(opts.tokenFile, JSON.stringify(tokens, null, 2), { mode: 0o600 });
  }

  async function refresh(): Promise<void> {
    await saveTokens(
      await requestToken({
        grant_type: "refresh_token",
        refresh_token: tokens!.refreshToken,
        client_id: opts.clientId,
      }),
    );
  }

  return {
    isLoggedIn: () => tokens !== null,
    getUserId: () => tokens?.userId ?? null,

    /** Step 1 of PKCE: create a verifier, send only its hash. */
    buildAuthorizeUrl() {
      const verifier = randomBytes(64).toString("base64url"); // 86 chars (spec: 43-128)
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const state = randomBytes(16).toString("base64url");
      pendingLogins.set(state, verifier);

      const url = new URL(opts.authorizeUrl);
      url.search = new URLSearchParams({
        client_id: opts.clientId,
        response_type: "code",
        redirect_uri: opts.redirectUri,
        scope: opts.scopes.join(" "),
        code_challenge_method: "S256",
        code_challenge: challenge,
        state,
      }).toString();
      return url.toString();
    },

    /** Step 2 of PKCE: exchange the code + original verifier for tokens. */
    async handleCallback(code, state) {
      const verifier = pendingLogins.get(state);
      if (!verifier) {
        throw new HTTPException(400, { message: `Unknown or expired login state. Start again at ${opts.loginUrl}` });
      }
      pendingLogins.delete(state);
      await saveTokens(
        await requestToken({
          grant_type: "authorization_code",
          code,
          redirect_uri: opts.redirectUri,
          client_id: opts.clientId,
          code_verifier: verifier,
        }),
      );
    },

    /** Returns a valid access token, refreshing it first if it is about to expire. */
    async getAccessToken() {
      if (!tokens) {
        throw new HTTPException(401, {
          message: `Not logged in to ${opts.serviceName}. Open ${opts.loginUrl} in your browser.`,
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
    },

    async loadTokens() {
      try {
        tokens = JSON.parse(await readFile(opts.tokenFile, "utf8")) as Tokens;
      } catch {
        tokens = null;
      }
    },
  };
}
