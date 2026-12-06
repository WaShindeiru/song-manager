const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 8888);
const baseUrl = `http://${host}:${port}`;

export interface ProviderConfig {
  clientId: string;
  /** Must be registered exactly like this in the provider's developer dashboard. */
  redirectUri: string;
  loginUrl: string;
  tokenFile: string;
}

/** A provider is enabled only when its client id is set. */
function provider(name: string, clientIdEnv: string): ProviderConfig | null {
  const clientId = process.env[clientIdEnv];
  if (!clientId) return null;
  return {
    clientId,
    redirectUri: `${baseUrl}/${name}/callback`,
    loginUrl: `${baseUrl}/${name}/login`,
    tokenFile: `secrets/${name}-tokens.json`,
  };
}

export const config = {
  host,
  port,
  baseUrl,
  spotify: provider("spotify", "SPOTIFY_CLIENT_ID"),
  tidal: provider("tidal", "TIDAL_CLIENT_ID"),
};

if (!config.spotify && !config.tidal) {
  throw new Error(
    "Set SPOTIFY_CLIENT_ID and/or TIDAL_CLIENT_ID. Copy .env.example to secrets/.env and fill it in.",
  );
}
