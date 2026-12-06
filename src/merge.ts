import { addItemsToPlaylist, createPlaylist, getPlaylistItemUris } from "./spotify.ts";

export interface MergeRequest {
  name: string;
  playlistIds: string[];
  description?: string;
  public?: boolean;
}

export async function mergePlaylists(req: MergeRequest) {
  const sourceIds = [...new Set(req.playlistIds)];

  // Read every source first, so nothing is created if one of them fails (e.g. 403).
  const seen = new Set<string>();
  const uniqueUris: string[] = [];
  const sources: { id: string; itemCount: number }[] = [];
  let totalItems = 0;
  let skippedLocal = 0;

  for (const id of sourceIds) {
    const result = await getPlaylistItemUris(id);
    sources.push({ id, itemCount: result.uris.length });
    totalItems += result.uris.length;
    skippedLocal += result.skippedLocal;

    for (const uri of result.uris) {
      if (!seen.has(uri)) {
        seen.add(uri);
        uniqueUris.push(uri); // keeps first-seen order
      }
    }
  }

  const playlist = await createPlaylist({
    name: req.name,
    description: req.description ?? `Merged from ${sourceIds.length} playlists`,
    public: req.public ?? false,
  });
  await addItemsToPlaylist(playlist.id, uniqueUris);

  return {
    playlist: { id: playlist.id, name: playlist.name, url: playlist.external_urls.spotify },
    sources,
    totalItems,
    added: uniqueUris.length,
    duplicatesSkipped: totalItems - uniqueUris.length,
    localFilesSkipped: skippedLocal,
  };
}
