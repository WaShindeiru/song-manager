import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { config } from "./config.ts";
import { mergePlaylists } from "./merge.ts";
import { createSpotifyService } from "./services/spotify.ts";
import { createTidalService } from "./services/tidal.ts";
import type { MusicService } from "./services/types.ts";

// Only services with a client id configured are enabled.
const services = new Map<string, MusicService>();
if (config.spotify) services.set("spotify", createSpotifyService(config.spotify));
if (config.tidal) services.set("tidal", createTidalService(config.tidal));

await Promise.all([...services.values()].map((s) => s.auth.loadTokens()));

function getService(name: string): MusicService {
  const service = services.get(name);
  if (!service) {
    throw new HTTPException(404, {
      message: `Unknown or disabled service "${name}". Enabled: ${[...services.keys()].join(", ")}`,
    });
  }
  return service;
}

const app = new Hono();

app.get("/", (c) =>
  c.json({
    services: Object.fromEntries(
      [...services.values()].map((s) => [s.name, { loggedIn: s.auth.isLoggedIn(), login: `/${s.name}/login` }]),
    ),
    endpoints: {
      "GET /{service}/login": "Log in (open in a browser)",
      "GET /{service}/me": "Current user",
      "GET /{service}/playlists": "List your playlists",
      "POST /{service}/playlists/merge":
        '{ "name": string, "playlistIds": string[], "description"?: string, "public"?: boolean }',
    },
    docs: "See openapi.yaml in the repository",
  }),
);

app.get("/:service/login", (c) => c.redirect(getService(c.req.param("service")).auth.buildAuthorizeUrl()));

app.get("/:service/callback", async (c) => {
  const service = getService(c.req.param("service"));
  const error = c.req.query("error");
  const code = c.req.query("code");
  const state = c.req.query("state");
  if (error) return c.text(`Login failed: ${error}`, 400);
  if (!code || !state) return c.text("Missing code or state", 400);

  await service.auth.handleCallback(code, state);
  return c.text(`Logged in to ${service.name}! You can close this tab and use the API.`);
});

app.get("/:service/me", async (c) => c.json(await getService(c.req.param("service")).getMe()));

app.get("/:service/playlists", async (c) => c.json(await getService(c.req.param("service")).listPlaylists()));

app.post("/:service/playlists/merge", async (c) => {
  const service = getService(c.req.param("service"));
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const name = body?.name;
  const playlistIds = body?.playlistIds;
  const description = body?.description;
  const isPublic = body?.public;

  if (typeof name !== "string" || name.trim() === "") {
    return c.json({ error: '"name" must be a non-empty string' }, 400);
  }
  if (!Array.isArray(playlistIds) || playlistIds.length === 0 || !playlistIds.every((id) => typeof id === "string" && id)) {
    return c.json({ error: '"playlistIds" must be a non-empty array of playlist ids' }, 400);
  }
  if (description !== undefined && typeof description !== "string") {
    return c.json({ error: '"description" must be a string' }, 400);
  }
  if (isPublic !== undefined && typeof isPublic !== "boolean") {
    return c.json({ error: '"public" must be a boolean' }, 400);
  }

  const result = await mergePlaylists(service, {
    name: name.trim(),
    playlistIds: playlistIds as string[],
    description,
    public: isPublic,
  });
  return c.json(result, 201);
});

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: err.message }, err.status);
  }
  console.error(err);
  return c.json({ error: "Internal server error" }, 500);
});

serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => {
  console.log(`Listening on ${config.baseUrl}`);
  for (const s of services.values()) {
    const status = s.auth.isLoggedIn() ? "logged in" : `not logged in, open ${config.baseUrl}/${s.name}/login`;
    console.log(`  ${s.name}: ${status}`);
  }
});
