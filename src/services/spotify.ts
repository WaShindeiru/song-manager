import type { ProviderConfig } from "../config.ts";
import { requestJson } from "../http.ts";
import { createOAuthClient } from "../oauth.ts";
import type { MusicService } from "./types.ts";

const API = "https://api.spotify.com/v1";

interface Paging<T> {
  items: T[];
  next: string | null;
}

interface SpotifyPlaylist {
  id: string;
  name: string;
  public: boolean | null;
  collaborative: boolean;
  owner: { id: string; display_name: string | null };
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

export function createSpotifyService(cfg: ProviderConfig): MusicService {
  const auth = createOAuthClient({
    ...cfg,
    serviceName: "Spotify",
    authorizeUrl: "https://accounts.spotify.com/authorize",
    tokenUrl: "https://accounts.spotify.com/api/token",
    scopes: ["playlist-read-private", "playlist-read-collaborative", "playlist-modify-private", "playlist-modify-public"],
  });

  async function api<T>(pathOrUrl: string, method = "GET", body?: unknown): Promise<T> {
    const url = pathOrUrl.startsWith("https://") ? pathOrUrl : API + pathOrUrl;
    return requestJson<T>("Spotify", url, {
      method,
      headers: { Authorization: `Bearer ${await auth.getAccessToken()}`, "Content-Type": "application/json" },
      body,
    });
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

  const getMe = async () => {
    const me = await api<{ id: string; display_name: string | null }>("/me");
    return { id: me.id, displayName: me.display_name };
  };

  return {
    name: "spotify",
    auth,
    getMe,

    async listPlaylists() {
      const [me, playlists] = await Promise.all([getMe(), getAllPages<SpotifyPlaylist>("/me/playlists?limit=50")]);
      return playlists.map((p) => {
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
      });
    },

    async getPlaylistItems(playlistId) {
      const entries = await getAllPages<PlaylistEntry>(
        `/playlists/${encodeURIComponent(playlistId)}/items?limit=50&additional_types=track,episode`,
      );
      const keys: string[] = [];
      let skipped = 0;
      for (const entry of entries) {
        const uri = (entry.item ?? entry.track)?.uri;
        // Local files can't be added to another playlist through the API.
        if (entry.is_local || !uri || uri.startsWith("spotify:local:")) {
          skipped++;
          continue;
        }
        keys.push(uri);
      }
      return { keys, skipped };
    },

    async createPlaylist({ name, description, public: isPublic }) {
      const p = await api<SpotifyPlaylist>("/me/playlists", "POST", { name, description, public: isPublic });
      return { id: p.id, name: p.name, url: p.external_urls.spotify };
    },

    async addItems(playlistId, uris) {
      // At most 100 items per request; sequential to preserve order.
      for (let i = 0; i < uris.length; i += 100) {
        await api(`/playlists/${encodeURIComponent(playlistId)}/items`, "POST", { uris: uris.slice(i, i + 100) });
      }
    },
  };
}
