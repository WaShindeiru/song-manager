import { setTimeout as sleep } from "node:timers/promises";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { getAccessToken } from "./auth.ts";

const API = "https://api.spotify.com/v1";

interface Paging<T> {
  items: T[];
  next: string | null;
  total: number;
}

export interface SpotifyUser {
  id: string;
  display_name: string | null;
}

export interface SpotifyPlaylist {
  id: string;
  name: string;
  description: string | null;
  public: boolean | null;
  collaborative: boolean;
  owner: SpotifyUser;
  external_urls: { spotify: string };
  // Feb 2026 API rename: "tracks" -> "items". Read both to be safe.
  items?: { total: number } | null;
  tracks?: { total: number } | null;
}

interface PlaylistEntry {
  is_local: boolean;
  // Feb 2026 API rename: entry "track" -> "item". Read both to be safe.
  item?: { uri: string } | null;
  track?: { uri: string } | null;
}

async function api<T>(pathOrUrl: string, init: { method?: string; body?: unknown } = {}, attempt = 0): Promise<T> {
  const url = pathOrUrl.startsWith("https://") ? pathOrUrl : API + pathOrUrl;
  const res = await fetch(url, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${await getAccessToken()}`,
      "Content-Type": "application/json",
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

  // Rate limited: wait as instructed and retry a few times.
  if (res.status === 429 && attempt < 3) {
    await sleep(Number(res.headers.get("Retry-After") ?? "1") * 1000);
    return api<T>(pathOrUrl, init, attempt + 1);
  }

  if (!res.ok) {
    let detail = await res.text();
    try {
      detail = (JSON.parse(detail) as { error?: { message?: string } }).error?.message ?? detail;
    } catch {
      // not JSON, keep raw text
    }
    const status = [401, 403, 404, 429].includes(res.status) ? res.status : 502;
    throw new HTTPException(status as ContentfulStatusCode, {
      message: `Spotify ${init.method ?? "GET"} ${new URL(url).pathname} failed (${res.status}): ${detail}`,
    });
  }

  return (await res.json()) as T;
}

/** Follows `next` links until every page has been fetched. */
async function getAllPages<T>(path: string): Promise<T[]> {
  const all: T[] = [];
  let next: string | null = path;
  while (next) {
    const page: Paging<T> = await api<Paging<T>>(next);
    all.push(...page.items);
    next = page.next;
  }
  return all;
}

export function getMe(): Promise<SpotifyUser> {
  return api<SpotifyUser>("/me");
}

export function listMyPlaylists(): Promise<SpotifyPlaylist[]> {
  return getAllPages<SpotifyPlaylist>("/me/playlists?limit=50");
}

/**
 * Returns the URIs of all tracks/episodes in a playlist, in order.
 * Spotify only returns items for playlists you own or collaborate on (403 otherwise).
 */
export async function getPlaylistItemUris(playlistId: string): Promise<{ uris: string[]; skippedLocal: number }> {
  const entries = await getAllPages<PlaylistEntry>(
    `/playlists/${encodeURIComponent(playlistId)}/items?limit=50&additional_types=track,episode`,
  );
  const uris: string[] = [];
  let skippedLocal = 0;
  for (const entry of entries) {
    const uri = (entry.item ?? entry.track)?.uri;
    // Local files can't be added to another playlist through the API.
    if (entry.is_local || !uri || uri.startsWith("spotify:local:")) {
      skippedLocal++;
      continue;
    }
    uris.push(uri);
  }
  return { uris, skippedLocal };
}

export function createPlaylist(body: { name: string; description?: string; public?: boolean }): Promise<SpotifyPlaylist> {
  return api<SpotifyPlaylist>("/me/playlists", { method: "POST", body });
}

/** Adds items in batches of 100 (the API maximum), preserving order. */
export async function addItemsToPlaylist(playlistId: string, uris: string[]): Promise<void> {
  for (let i = 0; i < uris.length; i += 100) {
    await api(`/playlists/${encodeURIComponent(playlistId)}/items`, {
      method: "POST",
      body: { uris: uris.slice(i, i + 100) },
    });
  }
}
