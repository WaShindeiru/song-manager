import { randomUUID } from "node:crypto";
import type { ProviderConfig } from "../config.ts";
import { HTTPException } from "hono/http-exception";
import { requestJson } from "../http.ts";
import { createOAuthClient } from "../oauth.ts";
import type { MusicService, PlaylistSummary } from "./types.ts";

// TIDAL API v2 follows the JSON:API format: https://jsonapi.org
// Reference: https://developer.tidal.com/apiref
const API = "https://openapi.tidal.com/v2";
const JSON_API = "application/vnd.api+json";

interface ResourceId {
  type: string;
  id: string;
}

interface Page<T> {
  data: T[];
  links?: { meta?: { nextCursor?: string } };
}

interface TidalPlaylist {
  id: string;
  type: "playlists";
  attributes: {
    name: string;
    accessType: "PUBLIC" | "UNLISTED" | "PRIVATE";
    numberOfItems?: number;
    externalLinks?: { href: string; meta: { type: string } }[];
  };
}

// Item types that can be added to a playlist.
const ADDABLE_TYPES = new Set(["tracks", "videos"]);

export function createTidalService(cfg: ProviderConfig): MusicService {
  const auth = createOAuthClient({
    ...cfg,
    serviceName: "TIDAL",
    authorizeUrl: "https://login.tidal.com/authorize",
    tokenUrl: "https://auth.tidal.com/v1/oauth2/token",
    // Only scopes enabled for the app in the TIDAL dashboard may be requested,
    // otherwise login fails with error 1002. user.read is deliberately not used.
    scopes: ["playlists.read", "playlists.write"],
  });

  async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${await auth.getAccessToken()}`,
      Accept: JSON_API,
    };
    if (body !== undefined) {
      headers["Content-Type"] = JSON_API;
      // Lets TIDAL de-duplicate the request if it is retried (e.g. after a 429).
      headers["Idempotency-Key"] = randomUUID();
    }
    return requestJson<T>("TIDAL", API + path, { method, headers, body });
  }

  /** Follows `links.meta.nextCursor` until every page has been fetched. */
  async function getAllPages<T>(path: string): Promise<T[]> {
    const all: T[] = [];
    let cursor: string | undefined;
    do {
      const sep = path.includes("?") ? "&" : "?";
      const page = await api<Page<T>>(cursor ? `${path}${sep}page[cursor]=${encodeURIComponent(cursor)}` : path);
      all.push(...page.data);
      cursor = page.links?.meta?.nextCursor;
    } while (cursor);
    return all;
  }

  // GET /users/me would need the user.read scope; the token response already carries the user id.
  const getMe = async () => {
    await auth.getAccessToken(); // throws 401 if not logged in
    const id = auth.getUserId();
    if (!id) {
      throw new HTTPException(401, { message: `TIDAL did not return a user id. Log in again at ${cfg.loginUrl}` });
    }
    return { id, displayName: null };
  };

  const playlistUrl = (p: TidalPlaylist) =>
    p.attributes.externalLinks?.find((l) => l.meta.type === "TIDAL_SHARING")?.href ??
    `https://tidal.com/playlist/${p.id}`;

  return {
    name: "tidal",
    auth,
    getMe,

    async listPlaylists() {
      const [me, owned, collaborating] = await Promise.all([
        getMe(),
        getAllPages<TidalPlaylist>("/playlists?filter[owners.id]=me"),
        getAllPages<TidalPlaylist>("/playlists?filter[collaborators.id]=me"),
      ]);

      const result = new Map<string, PlaylistSummary>();
      for (const [list, ownedByMe] of [[owned, true], [collaborating, false]] as const) {
        for (const p of list) {
          if (result.has(p.id)) continue;
          result.set(p.id, {
            id: p.id,
            name: p.attributes.name,
            owner: ownedByMe ? me.id : null,
            ownedByMe,
            collaborative: !ownedByMe,
            public: p.attributes.accessType === "PUBLIC",
            itemCount: p.attributes.numberOfItems ?? null,
            mergeable: true,
            url: playlistUrl(p),
          });
        }
      }
      return [...result.values()];
    },

    async getPlaylistItems(playlistId) {
      const items = await getAllPages<ResourceId>(`/playlists/${encodeURIComponent(playlistId)}/relationships/items`);
      const keys: string[] = [];
      let skipped = 0;
      for (const item of items) {
        if (ADDABLE_TYPES.has(item.type)) keys.push(`${item.type}:${item.id}`);
        else skipped++;
      }
      return { keys, skipped };
    },

    async createPlaylist({ name, description, public: isPublic }) {
      const res = await api<{ data: TidalPlaylist }>("/playlists", "POST", {
        data: {
          type: "playlists",
          attributes: {
            name,
            description: description.slice(0, 500), // API maximum
            // New playlists can be PUBLIC or UNLISTED (only reachable via link).
            accessType: isPublic ? "PUBLIC" : "UNLISTED",
          },
        },
      });
      return { id: res.data.id, name: res.data.attributes.name, url: playlistUrl(res.data) };
    },

    async addItems(playlistId, keys) {
      // At most 50 items per request; sequential to preserve order.
      for (let i = 0; i < keys.length; i += 50) {
        const data = keys.slice(i, i + 50).map((key) => {
          const [type, id] = key.split(":");
          return { type, id };
        });
        await api(`/playlists/${encodeURIComponent(playlistId)}/relationships/items`, "POST", { data });
      }
    },
  };
}
