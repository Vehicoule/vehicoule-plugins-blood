# YTM Explore / Moods & Genres / Multi-kind Search Fixtures

Wave 3P3 — sanitized, trimmed, offline-reproducible JSON fixtures for the
live-verified YouTube Music Innertube endpoints.

## Provenance

All three fixtures are derived from live Innertube responses captured during
the earlier YTM probe session. Raw responses were stored in `/tmp/ytm_results/`
on the recording machine; the sanitized fixtures below are the only artifacts
committed to this repository.

| Fixture | Source file (raw, not committed) | Endpoint | Browse/Query |
|---------|----------------------------------|----------|--------------|
| `explore.json` | `browse_explore_en.json` (608 KB) | `POST /youtubei/v1/browse` | `FEmusic_explore` (hl=en) |
| `moods-genres.json` | `browse_moods_en.json` (15 KB) | `POST /youtubei/v1/browse` | `FEmusic_moods_and_genres` (hl=en) |
| `search-multikind.json` | `search_unfiltered.json` (263 KB) | `POST /youtubei/v1/search` | query="Daft Punk", unfiltered |

## Sanitization

Every fixture has been scrubbed of all sensitive and tracking fields. Verified
zero occurrences of:

- `responseContext` (incl. `visitorData`, `serviceTrackingParams`, `responseId`)
- `trackingParams` / `clickTrackingParams` (at every nesting level)
- `maxAgeStoreSeconds` / `maxAgeSeconds`
- IP addresses (regex-verified)
- Auth tokens, cookies, session identifiers (keyword-verified)

Validation: `python3 -m json.tool` and `jq empty` both pass on all three files.

## Trimming strategy

Field-level trimming mirrors the existing `videos-tahia.json` pattern: only
the fields the plugin parser actually reads are preserved. Specifically:

- **Stripped per-renderer**: `menu`, `overlay`, `trackingParams`,
  `clickTrackingParams`, `itemHeight`, `flexColumnDisplayStyle`,
  `thumbnailOverlay`, `accessibilityData`, `loggingContext`
- **Preserved per-renderer**: `playlistItemData.videoId`, `flexColumns`
  (title + subtitle runs with `navigationEndpoint`), `thumbnail`
  (url/width/height only), `badges`, `browseEndpoint` (browseId + params +
  pageType), `watchEndpoint` (videoId + musicVideoType), `solid.leftStripeColor`,
  `clickCommand.browseEndpoint`, `iconStyle.icon.iconType`
- **Array trimming**: 3–5 representative items per shelf/grid (down from
  13–38 in the raw responses)

## Fixture details

### `explore.json` — 14,114 bytes

Root path: `contents.singleColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer.contents[]`

| Idx | Renderer | Title | Items | Item renderer |
|-----|----------|-------|-------|---------------|
| 0 | `gridRenderer` | — (shortcuts) | 3 | `musicNavigationButtonRenderer` (New releases, Charts, Moods & genres) |
| 1 | `musicCarouselShelfRenderer` | "New albums & singles" | 3 | `musicTwoRowItemRenderer` |
| 2 | `musicCarouselShelfRenderer` | "Moods & genres" | 4 | `musicNavigationButtonRenderer` with `solid.leftStripeColor` |
| 3 | `musicCarouselShelfRenderer` | "Trending" | 3 | `musicResponsiveListItemRenderer` |
| 4 | `musicCarouselShelfRenderer` | "New music videos" | 3 | `musicTwoRowItemRenderer` |

Key paths verified:
- `.../contents[0]/gridRenderer/items[0]/musicNavigationButtonRenderer/clickCommand/browseEndpoint/browseId` = `"FEmusic_new_releases"`
- `.../contents[2]/musicCarouselShelfRenderer/contents[0]/musicNavigationButtonRenderer/solid/leftStripeColor` = `4288988671`
- `.../contents[3]/musicCarouselShelfRenderer/contents[0]/musicResponsiveListItemRenderer/playlistItemData/videoId` = `"fjJhADM3y18"`

### `moods-genres.json` — 2,894 bytes

Root path: `contents.singleColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer.contents[]`
Plus page header: `header.musicHeaderRenderer.title.runs[0].text` = `"Moods & genres"`

| Idx | Renderer | Header | Items | Item renderer |
|-----|----------|--------|-------|---------------|
| 0 | `gridRenderer` | "Moods & moments" | 5 | `musicNavigationButtonRenderer` (Chill, Christmas, Commute, Energize, Feel good) |
| 1 | `gridRenderer` | "Genres" | 5 | `musicNavigationButtonRenderer` (African, Arabic, Blues, Bollywood & Indian, Classical) |

Key paths verified:
- `.../contents[0]/gridRenderer/items[0]/musicNavigationButtonRenderer/solid/leftStripeColor` = `4288988671`
- `.../contents[0]/gridRenderer/items[0]/musicNavigationButtonRenderer/clickCommand/browseEndpoint/browseId` = `"FEmusic_moods_and_genres_category"`
- `.../contents[0]/gridRenderer/items[0]/musicNavigationButtonRenderer/clickCommand/browseEndpoint/params` = `"ggMPOg1uX1JOQWZFeDByc2Jm"`

### `search-multikind.json` — 15,125 bytes

Root path: `contents.tabbedSearchResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer`

Chip cloud header: `header.chipCloudRenderer.chips[]` — 5 chips (Artists, Albums, Songs, Featured playlists, Community playlists), each with `navigationEndpoint.searchEndpoint.query` = `"Daft Punk"`.

| Idx | Renderer | Kind | Representative |
|-----|----------|------|----------------|
| 0 | `musicCardShelfRenderer` | Top result (artist card) | "Daft Punk" — `MUSIC_PAGE_TYPE_ARTIST`, 2 nested songs |
| 1 | `itemSectionRenderer` | Album | "Random Access Memories" — `MUSIC_PAGE_TYPE_ALBUM` |
| 2 | `itemSectionRenderer` | Song | "One More Time (Radio Edit)" — `MUSIC_VIDEO_TYPE_ATV` |
| 3 | `musicShelfRenderer` | Shelf | "Collaborations" — 2 items |
| 4 | `itemSectionRenderer` | Artist | "The Weeknd" — `MUSIC_PAGE_TYPE_ARTIST` |
| 5 | `itemSectionRenderer` | Video | "I Feel It Coming (Official Video)" — `MUSIC_VIDEO_TYPE_OMV` |
| 6 | `itemSectionRenderer` | Playlist | "Daft Punk Greatest Hits" — `MUSIC_PAGE_TYPE_PLAYLIST` |

Key paths verified:
- `.../contents[0]/musicCardShelfRenderer/onTap/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType` = `"MUSIC_PAGE_TYPE_ARTIST"`
- `.../contents[2]/itemSectionRenderer/contents[0]/musicResponsiveListItemRenderer/playlistItemData/videoId` = `"wU26xVT_vBU"`
- `.../contents[5]/itemSectionRenderer/contents[0]/musicResponsiveListItemRenderer/flexColumns[0]/musicResponsiveListItemFlexColumnRenderer/text/runs[0]/navigationEndpoint/watchEndpoint/watchEndpointMusicSupportedConfigs/watchEndpointMusicConfig/musicVideoType` = `"MUSIC_VIDEO_TYPE_OMV"`

## Size summary

| File | Bytes | KB | vs 100 KB target | vs 2 MiB host cap |
|------|-------|-----|-----------------|-------------------|
| `explore.json` | 14,114 | 13.8 | 14% | 0.7% |
| `moods-genres.json` | 2,894 | 2.8 | 3% | 0.1% |
| `search-multikind.json` | 15,125 | 14.8 | 15% | 0.7% |
| **Total** | **32,133** | **31.4** | — | — |
