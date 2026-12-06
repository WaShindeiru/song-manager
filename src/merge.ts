import type { MusicService } from "./services/types.ts";

export interface MergeRequest {
  name: string;
  playlistIds: string[];
  description?: string;
  public?: boolean;
}

export async function mergePlaylists(service: MusicService, req: MergeRequest) {
  const sourceIds = [...new Set(req.playlistIds)];

  // Read every source first, so nothing is created if one of them fails (e.g. 403).
  const seen = new Set<string>();
  const uniqueKeys: string[] = [];
  const sources: { id: string; itemCount: number }[] = [];
  let totalItems = 0;
  let itemsSkipped = 0;

  for (const id of sourceIds) {
    const result = await service.getPlaylistItems(id);
    sources.push({ id, itemCount: result.keys.length });
    totalItems += result.keys.length;
    itemsSkipped += result.skipped;

    for (const key of result.keys) {
      if (!seen.has(key)) {
        seen.add(key);
        uniqueKeys.push(key); // keeps first-seen order
      }
    }
  }

  const playlist = await service.createPlaylist({
    name: req.name,
    description: req.description ?? `Merged from ${sourceIds.length} playlists`,
    public: req.public ?? false,
  });
  await service.addItems(playlist.id, uniqueKeys);

  return {
    playlist,
    sources,
    totalItems,
    added: uniqueKeys.length,
    duplicatesSkipped: totalItems - uniqueKeys.length,
    itemsSkipped,
  };
}
