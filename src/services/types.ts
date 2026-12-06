import type { OAuthClient } from "../oauth.ts";

export interface PlaylistSummary {
  id: string;
  name: string;
  owner: string | null;
  ownedByMe: boolean;
  collaborative: boolean;
  public: boolean | null;
  itemCount: number | null;
  /** Whether the playlist's items can be read, i.e. used as a merge source. */
  mergeable: boolean;
  url: string | null;
}

export interface NewPlaylist {
  name: string;
  description: string;
  public: boolean;
}

/**
 * What the server and merge logic need from a music service.
 * Items are identified by opaque, provider-specific keys (Spotify URI, "tracks:123" on TIDAL),
 * so two items are duplicates exactly when their keys are equal.
 */
export interface MusicService {
  name: string;
  auth: OAuthClient;
  getMe(): Promise<{ id: string; displayName: string | null }>;
  listPlaylists(): Promise<PlaylistSummary[]>;
  /** Item keys in playlist order; `skipped` counts items that can't be re-added (e.g. local files). */
  getPlaylistItems(playlistId: string): Promise<{ keys: string[]; skipped: number }>;
  createPlaylist(playlist: NewPlaylist): Promise<{ id: string; name: string; url: string | null }>;
  /** Appends items in the given order. */
  addItems(playlistId: string, keys: string[]): Promise<void>;
}
