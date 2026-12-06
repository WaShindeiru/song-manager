function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing env var ${name}. Copy .env.example to secrets/.env and fill it in.`);
  }
  return value;
}

const redirectUri = process.env.SPOTIFY_REDIRECT_URI ?? "http://127.0.0.1:8888/callback";
const redirect = new URL(redirectUri);

export const config = {
  clientId: required("SPOTIFY_CLIENT_ID"),
  redirectUri,
  // The server listens on the same host/port as the redirect URI, so they can't drift apart.
  hostname: redirect.hostname,
  port: Number(redirect.port || 80),
  tokenFile: process.env.TOKEN_FILE ?? "secrets/tokens.json",
};

export const SCOPES = [
  "playlist-read-private",
  "playlist-read-collaborative",
  "playlist-modify-private",
  "playlist-modify-public",
];
