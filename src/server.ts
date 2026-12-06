import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { buildAuthorizeUrl, handleCallback, isLoggedIn, loadTokens } from "./auth.ts";
import { config } from "./config.ts";
import { mergePlaylists } from "./merge.ts";
import { getMe, listMyPlaylists } from "./spotify.ts";

await loadTokens();

const app = new Hono();

app.get("/", (c) =>
  c.json({
    loggedIn: isLoggedIn(),
    endpoints: {
      "GET /login": "Log in with Spotify (open in a browser)",
      "GET /me": "Current user",
      "GET /playlists": "List your playlists",
      "POST /playlists/merge": '{ "name": string, "playlistIds": string[], "description"?: string, "public"?: boolean }',
    },
    docs: "See openapi.yaml in the repository",
  }),
);

app.get("/login", (c) => c.redirect(buildAuthorizeUrl()));

app.get("/callback", async (c) => {
  const error = c.req.query("error");
  const code = c.req.query("code");
  const state = c.req.query("state");
  if (error) return c.text(`Spotify login failed: ${error}`, 400);
  if (!code || !state) return c.text("Missing code or state", 400);

  await handleCallback(code, state);
  return c.text("Logged in! You can close this tab and use the API.");
});

app.get("/me", async (c) => {
  const me = await getMe();
  return c.json({ id: me.id, display_name: me.display_name });
});

app.get("/playlists", async (c) => {
  const [me, playlists] = await Promise.all([getMe(), listMyPlaylists()]);
  return c.json(
    playlists.map((p) => {
      const ownedByMe = p.owner.id === me.id;
      return {
        id: p.id,
        name: p.name,
        owner: p.owner.display_name ?? p.owner.id,
        ownedByMe,
        collaborative: p.collaborative,
        public: p.public,
        itemCount: (p.items ?? p.tracks)?.total ?? null,
        // Spotify only exposes items of playlists you own or collaborate on.
        mergeable: ownedByMe || p.collaborative,
        url: p.external_urls.spotify,
      };
    }),
  );
});

app.post("/playlists/merge", async (c) => {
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

  const result = await mergePlaylists({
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

serve({ fetch: app.fetch, hostname: config.hostname, port: config.port }, (info) => {
  console.log(`Listening on http://${config.hostname}:${info.port}`);
  if (!isLoggedIn()) console.log(`Not logged in yet: open http://${config.hostname}:${info.port}/login`);
});
