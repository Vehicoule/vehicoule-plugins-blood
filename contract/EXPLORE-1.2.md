# Vehicoule Plugin Contract — Wave 3P4 Addendum (draft wire `1.2`)

> **Status:** Draft v1.2 — additive over wire `1.1` (CONTRACT.md). This document does not
> replace CONTRACT.md; it extends it. Where this document and CONTRACT.md disagree,
> CONTRACT.md wins for wire behavior it already defines; this document only adds new
> methods, capabilities, fields, and error codes.
>
> **Scope:** YouTube Music Explore (`FEmusic_explore`), Moods & Genres
> (`FEmusic_moods_and_genres`), Category pages (`FEmusic_moods_and_genres_category`),
> and multi-kind Search. All wire structs mirror `plugins/ytm/common.blood` exactly.
>
> **Proposed vs tested.** Items marked **[x] Done** or **tested** are implemented in
> `sdk/` and `plugins/ytm/` and verified by `blood test` (Wave 3B: 319 passed).
> Items marked **[ ]** or **proposed** are design intent only — not yet implemented
> in the SDK, plugins, host adapter, or Flutter app. The wire-`1.2` SDK version gate
> (§1.4) and YTM dispatcher gates are **tested**; the Flutter/host integration
> checklist (§8) is **proposed**.

---

## 1. Version Negotiation

### 1.1 Wire version `"1.2"`

Wire `1.2` is **additive** over `1.1` and `1.0`. It adds:

- New capability flag: `"catalog-explore"` (see §2)
- New methods: `catalogExplore`, `catalogMoodsGenres`, `catalogCategory` (see §3–§5)
- Extended `search` input: multi-kind `kind` values (see §6)
- Extended `CatalogShelf` output: `buttons: CatalogNavButton[]` (already present in
  `common.blood`; formalized here for wire `1.2`)
- New error `providerCode` values: `BROWSE_TOO_LARGE`, `SEARCH_MALFORMED` (see §7)

### 1.2 Negotiation rule (extends CONTRACT.md §1)

The host sends `contractVersion = "1.<min(hostMinor, pluginMinor)>"`. For wire `1.2`:

| Host minor | Plugin minor | Negotiated | Outcome |
|---|---|---|---|
| 0 | any | `"1.0"` | Plugin answers `1.0`; new methods return `unsupported_format` |
| 1 | 0 | `"1.0"` | Plugin answers `1.0`; new methods return `unsupported_format` |
| 1 | 1 | `"1.1"` | Plugin answers `1.1`; new methods return `unsupported_format` |
| 1 | 2 | `"1.1"` | Plugin answers `1.1`; new methods return `unsupported_format` |
| 2 | 0 | `"1.0"` | Plugin answers `1.0`; new methods return `unsupported_format` |
| 2 | 1 | `"1.1"` | Plugin answers `1.1`; new methods return `unsupported_format` |
| 2 | 2 | `"1.2"` | Plugin answers `1.2`; all methods available |

The negotiated version is always `"1.<min(hostMinor, pluginMinor)>"` (CONTRACT.md §1).
The table above makes the min rule explicit for every combination.

**LRCLIB reconciliation.** The published LRCLIB guest (`org.vehicoule.lrclib`
v0.3.0/v0.3.1) implements wire `1.0` only (`MAX_MINOR = 0` in
`plugins/lrclib/lrclib.blood`). Against a wire-`1.2` host, LRCLIB therefore
negotiates to `"1.0"` — never `"1.1"` — and answers `unsupported_format` for
`catalogHome` and all wire-`1.1`/`1.2` methods. This is correct per the min
rule: `min(hostMinor=2, pluginMinor=0) = 0`. Hosts MUST NOT assume that a
`catalog` capability implies wire `1.1+`; they must check the negotiated
version per plugin.

A plugin implementing wire `1.2` MUST accept `"1.0"`, `"1.1"`, and `"1.2"` and answer
with the version it was asked for. A plugin asked for `"1.2"` when it only implements
`1.1` answers `unsupported_format` in a `"1.0"` envelope (per CONTRACT.md §1).

### 1.3 Backwards compatibility with older hosts

- An older host (minor 0 or 1) negotiates down to `"1.0"` or `"1.1"`. The plugin
  MUST NOT emit `buttons` on `CatalogShelf`, MUST NOT accept `catalogExplore` /
  `catalogMoodsGenres` / `catalogCategory` methods, and MUST NOT emit multi-kind
  `search` results at those versions.
- At negotiated `"1.0"` or `"1.1"`, calling `catalogExplore`, `catalogMoodsGenres`,
  or `catalogCategory` returns `unsupported_format` (unknown method at that version).
- At negotiated `"1.0"` or `"1.1"`, `search` with `kind` values outside the
  `1.1` set (`"track"` only, per the Rust reference) returns `unsupported_format`
  before any network call.
- Consumers ignore unknown fields (CONTRACT.md §1). A `1.1` host receiving a
  `1.2` plugin's `CatalogShelf` with `buttons` present MUST ignore the `buttons`
  field. (In practice the plugin omits `buttons` at `1.1` per the rule above.)

### 1.4 SDK version gate (implemented and tested)

The SDK already supports wire `1.2`. `sdk/contract.blood` exports
`CONTRACT_MINOR_1_2 = 2` and `CONTRACT_VERSION_1_2 = "1.2"`;
`negotiate_version` accepts `"1.2"` when `max_minor >= 2` and rejects `"1.3"`.
`sdk/contract_tests.blood` covers all three minors (`negotiate max_minor 0/1/2`
tests). The YTM plugin sets `MAX_MINOR = CONTRACT_MINOR_1_2`
(`plugins/ytm/ytm.blood:85`) and gates new methods behind
`dispatch_minor(version) >= CONTRACT_MINOR_1_2`. These are **tested** (Wave 3B,
`blood test` workspace: 319 passed). The Flutter/host integration items in §8
remain **proposed** (not yet implemented).

---

## 2. New Capability: `"catalog-explore"` (wire `1.2`+)

### 2.1 Definition

```
"catalog-explore" *(wire 1.2+)* — Browse YouTube Music Explore, Moods & Genres,
  and Category pages (methods: "catalogExplore", "catalogMoodsGenres",
  "catalogCategory"). Requires the "catalog" capability as a prerequisite.
```

### 2.2 Rationale for a separate capability

The existing `"catalog"` capability (wire `1.1`+) covers `catalogHome`,
`catalogAlbum`, `catalogArtist`, `catalogPlaylist`. The explore/moods/category
surfaces are a distinct product area (discovery navigation vs. entity detail).
A separate capability flag lets:

- Older hosts filter plugins by `capabilities.contains("catalog")` and never
  see explore-specific methods (matching `CatalogBridge.kt` `catalogHome`).
- Hosts that want explore UI (e.g. a "Moods & Genres" tab) explicitly opt in
  by checking `capabilities.contains("catalog-explore")`.
- The signed catalog entry binds the capability set; adding `"catalog-explore"`
  is a catalog-signing event, not a silent wire change.

### 2.3 Manifest changes

A plugin implementing wire `1.2` declares in its `Manifest`:

```json
{
  "contractVersion": "1.2",
  "capabilities": ["search", "candidates", "resolve-stream", "lyrics", "lyrics-search", "catalog", "catalog-explore"]
}
```

The signed catalog entry (`catalog-index.schema.json`) MUST list `"catalog-explore"`
in `capabilities` for any plugin version implementing these methods.

---

## 3. Method: `catalogExplore` (wire `1.2`+)

Browse the YouTube Music Explore page (`FEmusic_explore`).

### 3.1 Input

```json
{
  "hl": "en",
  "gl": "US"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `hl` | `string` | no | Host language (BCP 47). Default `"en"`. Max `MAX_LOCALE_BYTES` (32). |
| `gl` | `string` | no | Geo region (ISO 3166-1 alpha-2). Default `"US"`. Max `MAX_LOCALE_BYTES` (32). |

### 3.2 Output

```json
{
  "shelves": [
    {
      "title": "Moods & genres",
      "shelfId": "FEmusic_explore",
      "items": [],
      "buttons": [
        {
          "label": "Moods & genres",
          "colorArgb": 4278190286,
          "browseId": "FEmusic_moods_and_genres",
          "params": "agIQBA"
        }
      ]
    },
    {
      "title": "New releases",
      "shelfId": "...",
      "items": [
        {
          "kind": "album",
          "id": "MPREb_...",
          "title": "...",
          "subtitle": "Album",
          "artworkUrl": "https://lh3...",
          "browseId": "MPREb_..."
        }
      ],
      "buttons": []
    }
  ]
}
```

| Field | Type | Notes |
|---|---|---|
| `shelves` | `CatalogShelf[]` | See `common.blood` `CatalogShelf`. Each shelf has `title`, `shelfId?`, `items: CatalogItemRef[]`, `buttons: CatalogNavButton[]`. |

**`CatalogShelf`** (mirrors `common.blood` exactly):

| Field | Wire name | Type | Required | Notes |
|---|---|---|---|---|
| `title` | `title` | `string` | yes | Shelf heading text. |
| `shelf_id` | `shelfId` | `string?` | no | Omitted when absent (null-omission policy). |
| `items` | `items` | `CatalogItemRef[]` | yes | May be empty when the shelf is button-only. |
| `buttons` | `buttons` | `CatalogNavButton[]` | yes | May be empty when the shelf is item-only. New in wire `1.2`. |

**`CatalogItemRef`** (mirrors `common.blood` exactly):

| Field | Wire name | Type | Required | Notes |
|---|---|---|---|---|
| `kind` | `kind` | `string` | yes | `"track"`, `"album"`, `"artist"`, `"playlist"`. |
| `id` | `id` | `string` | yes | Stable provider ID (e.g. YTM `videoId` or browse ID). |
| `title` | `title` | `string` | yes | Display title. |
| `subtitle` | `subtitle` | `string?` | no | e.g. `"Album"`, `"Artist"`, `"E · 2024"`. |
| `artwork_url` | `artworkUrl` | `string?` | no | HTTPS artwork URL. |
| `browse_id` | `browseId` | `string?` | no | Innertube browse ID for detail navigation. |
| `params` | `params` | `string?` | no | Innertube browse params (base64 protobuf). |

**`CatalogNavButton`** (mirrors `common.blood` exactly):

| Field | Wire name | Type | Required | Notes |
|---|---|---|---|---|
| `label` | `label` | `string` | yes | Button text (e.g. `"Moods & genres"`, `"Pop"`). |
| `color_argb` | `colorArgb` | `u64?` | no | ARGB color from `solid.leftStripeColor` (e.g. `4278190286`). |
| `browse_id` | `browseId` | `string` | yes | Target browse ID (e.g. `"FEmusic_moods_and_genres_category"`). |
| `params` | `params` | `string?` | no | Innertube browse params for the target page. |

### 3.3 Innertube mapping

- **Endpoint:** `BROWSE_URL` (`https://music.youtube.com/youtubei/v1/browse?prettyPrint=false`)
- **Body:** `{context: web_remix_context(visitorData, hl, gl), browseId: "FEmusic_explore"}`
- **Parser:** Extracts `musicCarouselShelfRenderer` / `musicNavigationButtonRenderer`
  from `singleColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer.contents[]`.
- **Nav buttons:** From `musicNavigationButtonRenderer` with `clickCommand.browseEndpoint`
  and `solid.leftStripeColor` (matches `common.blood` `CatalogNavButton` doc comment).
- **Response cap:** `CAT_MAX_BROWSE_BYTES` (3 MiB). Exceeding returns `transient`
  with `providerCode: "BROWSE_TOO_LARGE"` (see §7).

### 3.4 Errors

| Condition | `error.code` | `providerCode` |
|---|---|---|
| HTTP 429 | `rate_limited` | `HTTP_429` (+ `retryAfterMs`) |
| HTTP 5xx | `transient` | `HTTP_<status>` |
| Response > 3 MiB (≤ effective cap) | `transient` | `BROWSE_TOO_LARGE` |
| Response exceeds the configured host limit | `plugin_failure` | — |
| Malformed upstream JSON | `transient` | `BROWSE_MALFORMED` |
| Transport failure | `transient` | `HTTP_TRANSPORT` |

---

## 4. Method: `catalogMoodsGenres` (wire `1.2`+)

Browse the YouTube Music Moods & Genres page (`FEmusic_moods_and_genres`).

### 4.1 Input

```json
{
  "hl": "en",
  "gl": "US"
}
```

Same fields as `catalogExplore` input (§3.1).

### 4.2 Output — shape decision

**Decision: `{shelves: CatalogShelf[]}`** (not `{moods: ..., genres: ...}`).

**Justification:**

1. **`CatalogShelf` already has `buttons: Vec<CatalogNavButton>`** — `common.blood`
   designed `CatalogShelf` with a `buttons` field specifically for
   "live-verified `FEmusic_explore` & `FEmusic_moods_and_genres` entries"
   (see the `CatalogShelf` doc comment in `common.blood`). Using `shelves` reuses
   this existing shape with zero new wire types.
2. **Consistency with `catalogExplore` and `catalogHome`.** All three methods
   return `{shelves: CatalogShelf[]}`. The host's existing shelf-rendering code
   (`CatalogBridge.kt` `mapCatalogShelf`, `provider_client.dart`
   `ProviderCatalogShelf`) works unchanged.
3. **Moods and genres become two shelves.** The YTM page has two distinct
   sections ("Moods" and "Genres"), each mapping naturally to a `CatalogShelf`
   with `title` and `buttons`:

```json
{
  "shelves": [
    {
      "title": "Moods",
      "items": [],
      "buttons": [
        {"label": "Chill", "colorArgb": 4278190286, "browseId": "FEmusic_moods_and_genres_category", "params": "agIQBA..."},
        {"label": "Focus", "colorArgb": 4294967295, "browseId": "FEmusic_moods_and_genres_category", "params": "agIQBA..."}
      ]
    },
    {
      "title": "Genres",
      "items": [],
      "buttons": [
        {"label": "Pop", "colorArgb": 4278190286, "browseId": "FEmusic_moods_and_genres_category", "params": "agIQBA..."},
        {"label": "Rock", "colorArgb": 4294967295, "browseId": "FEmusic_moods_and_genres_category", "params": "agIQBA..."}
      ]
    }
  ]
}
```

4. **Extensibility.** YTM may add new sections (e.g. "Decades", "Moods & moments")
   without a wire change — they become additional shelves. A fixed
   `{moods, genres}` shape would require a wire bump for each new section.

### 4.3 Output schema

| Field | Type | Notes |
|---|---|---|
| `shelves` | `CatalogShelf[]` | Typically 2 shelves: "Moods" and "Genres". Each has empty `items` and populated `buttons`. |

Each `CatalogNavButton` in `buttons` carries:
- `label`: the mood/genre name (e.g. `"Chill"`, `"Pop"`)
- `colorArgb?`: from `solid.leftStripeColor` when present
- `browseId`: always `"FEmusic_moods_and_genres_category"`
- `params`: the Innertube browse params token for that specific category

### 4.4 Innertube mapping

- **Endpoint:** `BROWSE_URL`
- **Body:** `{context: web_remix_context(visitorData, hl, gl), browseId: "FEmusic_moods_and_genres"}`
- **Parser:** Extracts `musicNavigationButtonRenderer` entries grouped by section
  header. Each button's `clickCommand.browseEndpoint.params` becomes the
  `CatalogNavButton.params` used by `catalogCategory` (§5).
- **Response cap:** `CAT_MAX_BROWSE_BYTES` (3 MiB).

### 4.5 Errors

Same table as `catalogExplore` (§3.4).

---

## 5. Method: `catalogCategory` (wire `1.2`+)

Browse a single Moods & Genres category page
(`FEmusic_moods_and_genres_category`). This is the drill-down target when the
user taps a `CatalogNavButton` from `catalogMoodsGenres`.

### 5.1 Input

```json
{
  "params": "agIQBA...",
  "hl": "en",
  "gl": "US",
  "continuation": "..."
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `params` | `string` | **yes** | Innertube browse params from the originating `CatalogNavButton.params`. Max `MAX_CONTINUATION_BYTES` (2048). |
| `hl` | `string` | no | Host language. Default `"en"`. |
| `gl` | `string` | no | Geo region. Default `"US"`. |
| `continuation` | `string?` | no | Continuation token for pagination. Max `MAX_CONTINUATION_BYTES` (2048). |

### 5.2 Output

```json
{
  "title": "Chill",
  "shelves": [
    {
      "title": "Chill playlists",
      "items": [
        {
          "kind": "playlist",
          "id": "VLRDCLAK5uy_...",
          "title": "Perfect Chill",
          "subtitle": "Playlist · YouTube Music",
          "artworkUrl": "https://lh3...",
          "browseId": "VLRDCLAK5uy_..."
        }
      ],
      "buttons": []
    }
  ]
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `title` | `string` | yes | Category display name (e.g. `"Chill"`, `"Pop"`). |
| `shelves` | `CatalogShelf[]` | yes | Content shelves for this category. |
| `continuation` | `string?` | no | Present when more pages are available. |

### 5.3 Required `params` — error on missing

`params` is **required**. Omitting it or sending an empty string returns:

```json
{
  "contractVersion": "1.2",
  "ok": false,
  "error": {
    "code": "unsupported_format",
    "message": "catalogCategory requires params"
  }
}
```

This is a **plugin-emitted** `unsupported_format` (not `plugin_failure`). The
plugin MUST validate `params` before any network call. Rationale: `params` is
the only way to identify which category page to browse; without it the request
is meaningless. This matches CONTRACT.md §4: `unsupported_format` covers
"missing required input."

### 5.3a `providerId` vs `params` — two different identifier kinds

The wire uses two distinct identifier kinds that must not be conflated:

| Identifier | Wire field | Stability | Used by |
|---|---|---|---|
| **`providerId`** | `providerId` | Stable across sessions; the canonical cross-session entity key | `resolve`, `catalogAlbum`, `catalogArtist`, `catalogPlaylist` (wire 1.1+), `candidates` output, `lyrics` output |
| **`params`** | `params` | Ephemeral Innertube browse token; may change between sessions | `catalogCategory` (wire 1.2+), `CatalogNavButton.params`, `CatalogItemRef.params` |

**`providerId` is required** for entity-detail methods (`catalogAlbum`,
`catalogArtist`, `catalogPlaylist` per CONTRACT.md §5) because it is the only
stable way to identify a specific album, artist, or playlist across sessions.
The host persists `providerId` in its catalog and uses it for resolve,
favorites, and history.

**`params` is required** for `catalogCategory` because Innertube category
pages are identified by an opaque browse-params protobuf token, not by a
stable entity ID. The token originates from a `CatalogNavButton.params`
returned by `catalogMoodsGenres` and is meaningful only in that context.

The wire-`1.2` explore methods (`catalogExplore`, `catalogMoodsGenres`) take
**neither** `providerId` **nor** `params` — they browse fixed Innertube browse
IDs (`FEmusic_explore`, `FEmusic_moods_and_genres`) that need no identifier.
Only `catalogCategory` requires `params`, and no wire-`1.2` method requires
`providerId`.

### 5.4 Catalog response limits

The host checks incoming bytes before the guest can inspect them. The pinned
host allows 2 MiB. The opt-in Blood build raises this limit to 4 MiB to
accommodate category pages observed near 2.7 MB. A host refusal is a
host-owned `plugin_failure` / `policy_denied` and has no guest provider code.

The SDK ceiling is 4 MiB. Inside it, `decode_browse_response` in
`plugins/ytm/catalog.blood` checks `CAT_MAX_BROWSE_BYTES` (3 MiB) before parsing.
A larger body delivered to the guest returns `transient` with provider code
`BROWSE_TOO_LARGE`. A host with a limit above 4 MiB can also trigger the SDK
too-large sentinel, which the catalog adapter maps to the same code.

### 5.5 Further work

Measure the effect of a narrower field mask on category pages before changing
memory or execution limits. A successful response must retain the navigation
tokens and provider IDs needed to open the next page.

### 5.6 Innertube mapping

- **Endpoint:** `BROWSE_URL`
- **Body:** `{context: web_remix_context(visitorData, hl, gl), browseId: "FEmusic_moods_and_genres_category", params: <input.params>}`
- **Continuation:** When `input.continuation` is present, sent as
  `{context: ..., continuation: <token>}` instead of `browseId` + `params`.
- **Parser:** Same shelf parser as `catalogExplore` (§3.3).

### 5.7 Errors

| Condition | `error.code` | `providerCode` |
|---|---|---|
| Missing/empty `params` | `unsupported_format` | — (no provider code) |
| HTTP 429 | `rate_limited` | `HTTP_429` (+ `retryAfterMs`) |
| HTTP 5xx | `transient` | `HTTP_<status>` |
| Response > 3 MiB (≤ effective cap) | `transient` | `BROWSE_TOO_LARGE` |
| Response exceeds the configured host limit | `plugin_failure` | — |
| Malformed upstream JSON | `transient` | `BROWSE_MALFORMED` |
| Transport failure | `transient` | `HTTP_TRANSPORT` |

---

## 6. Multi-kind `search` (wire `1.2`+)

Extends the existing `search` method (CONTRACT.md §5) with multi-kind support.

### 6.1 Input

```json
{
  "query": "daft punk",
  "universe": "music",
  "kind": "all",
  "limit": 20,
  "locale": "en-US"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `query` | `string` | yes | Max `MAX_QUERY_BYTES` (512). |
| `universe` | `string?` | no | `"music"` only for YTM. Other values → `unsupported_format`. |
| `kind` | `string?` | no | See §6.2. Default `"all"` at wire `1.2`. |
| `limit` | `u64?` | no | 1–50. Default 20. |
| `locale` | `string?` | no | BCP 47 locale. Maps to `hl`/`gl` for the Innertube context. |

**Universe vs kind — orthogonal axes.** CONTRACT.md §3 defines three
**universes**: `"music"`, `"video"`, `"books"`. The **`kind`** field (§6.2) is
a schema-level result-type selector *within* a universe — it filters what kind
of item comes back (`track`, `album`, `artist`, `playlist`, `video`), not
which universe is searched. The two axes are independent:

- `universe: "music"` + `kind: "track"` → search music for tracks
- `universe: "music"` + `kind: "album"` → search music for albums
- `universe: "books"` + any `kind` → rejected by a music-only guest

**Existing book universe, no book guest.** The `"books"` universe is defined in
CONTRACT.md §3 but **no published guest implements it**. Both signed guests —
YTM 0.4.1 (`universes: ["music"]`) and LRCLIB 0.3.0 (`universes: ["music"]`)
— are music-only. A music-only guest MUST reject `universe: "books"` (or
`"video"`) with `unsupported_format` before any network call, matching
CONTRACT.md §5: "a plugin rejects a universe/kind it does not cover." The
contract currently has **no method for retrieving a book's edition structure
or content** (CONTRACT.md §5 lists no book-content method); remote book
discovery and resolution remain open until a compatible signed guest exists
and the book content contract is defined (vehicoule-blood `docs/STATUS.md` M5).

### 6.2 `kind` values (wire `1.2`+)

| `kind` | Meaning | Innertube `params` | Issues |
|---|---|---|---|
| `"all"` | All result types (default) | *(none — no `params` field)* | 1 request |
| `"track"` | Songs/tracks only | `EgWKAQIIAWoMEAMQBBAJEAoQBRAV` | 1 request |
| `"video"` | Videos only | `EgWKAQIQAWoKEAMQBBAJEAoQBRAV` | 1 request |
| `"album"` | Albums only | `EgWKAQIYAWoMEAMQBBAJEAoQBRAV` | 1 request |
| `"artist"` | Artists only | `EgWKAQIgAWoMEAMQBBAJEAoQBRAV` | 1 request |
| `"playlist"` | Playlists only | `Eg-KAQwIABAAGAAgACgBMABqChAEEAMQCRAFEAo=` | 1 request |

**Kind value canonicalization:** The wire format uses **singular** kind names
(`"track"`, `"video"`, `"album"`, `"artist"`, `"playlist"`). The host SDK
(`sdk_ffi.rs` `normalize_search_kind`) already maps plural aliases
(`"tracks"`→`"track"`, `"albums"`→`"album"`, etc.) before sending. Plugins
MUST accept both singular and plural forms at wire `1.2` for backward
compatibility with hosts that send plural.

**`"all"` behavior:** Issues **one search per supported kind** (track, video,
album, artist, playlist — 5 requests) and merges the results into a single
`items` array, interleaved by relevance. This fixes the single-kind limitation
of the wire `1.1` Rust reference (noted in CONTRACT.md blood-rewrite notice).
The plugin MUST respect `MAX_CANDIDATE_SEARCH_CALLS` (4) as a circuit breaker:
if `"all"` would exceed 4 sub-requests, it falls back to track+video only
(2 requests) and notes the truncation in plugin logs (never in the wire
response).

**Unknown `kind`:** Returns `unsupported_format` before any network call
(matches CONTRACT.md §5: "a plugin rejects a universe/kind it does not cover").

### 6.3 Innertube `params` tokens — verified reference

The tokens above are derived from two sources:

1. **Existing verified constants** (in `common.blood`, verbatim from the Rust
   reference, live-verified):
   - `SONG_SEARCH_PARAMS = "EgWKAQIIAWoMEAMQBBAJEAoQBRAV"`
   - `VIDEO_SEARCH_PARAMS = "EgWKAQIQAWoKEAMQBBAJEAoQBRAV"`

2. **Extended via protobuf pattern.** Decoding the existing tokens reveals the
   structure: `12 05 8a 01 02 <filter_tag> 01 <tail>`. The filter tag encodes
   the kind as a protobuf field number:
   - `08 01` = field 1 = songs
   - `10 01` = field 2 = videos
   - `18 01` = field 3 = albums (derived)
   - `20 01` = field 4 = artists (derived)

   The playlist token uses a different protobuf structure (community-verified
   via ytmusicapi `get_search_params`).

**Cross-reference (ytmusicapi community tokens):**

| Kind | This spec (Rust-pattern) | ytmusicapi equivalent |
|---|---|---|
| track | `EgWKAQIIAWoMEAMQBBAJEAoQBRAV` | `EgWKAQIIAWoMEA4QChADEAQQCRAF` |
| video | `EgWKAQIQAWoKEAMQBBAJEAoQBRAV` | `EgWKAQIQAWoMEA4QChADEAQQCRAF` |
| album | `EgWKAQIYAWoMEAMQBBAJEAoQBRAV` | `EgWKAQIYAWoMEA4QChADEAQQCRAF` |
| artist | `EgWKAQIgAWoMEAMQBBAJEAoQBRAV` | `EgWKAQIgAWoMEA4QChADEAQQCRAF` |
| playlist | `Eg-KAQwIABAAGAAgACgBMABqChAEEAMQCRAFEAo=` | (same) |

Both encodings are valid protobuf serializations of the same logical filter
(different field orderings in the tail). The Rust-pattern tokens are specified
here because they match the already-live-verified constants in `common.blood`.
**Implementation MUST verify all five tokens against live YTM before shipping.**

### 6.4 `SearchItem` wire JSON shape

Mirrors `common.blood` `SearchItem` exactly (camelCase, null-omitted):

```json
{
  "kind": "track",
  "id": "ZrOKjDZOtkA",
  "title": "Wonderwall",
  "subtitle": "Oasis",
  "artists": ["Oasis"],
  "album": "(What's The Story) Morning Glory?",
  "durationMs": 259000,
  "year": "1995",
  "itemCount": 12,
  "artworkUrl": "https://lh3...",
  "browseId": "MPREb_..."
}
```

| Field | Wire name | Type | Required | Present for kinds |
|---|---|---|---|---|
| `kind` | `kind` | `string` | yes | all | `"track"`, `"video"`, `"album"`, `"artist"`, `"playlist"` |
| `id` | `id` | `string` | yes | all | Stable provider ID |
| `title` | `title` | `string` | yes | all | Display title |
| `subtitle` | `subtitle` | `string?` | no | all | Secondary text |
| `artists` | `artists` | `string[]` | yes | all | Empty array for non-track kinds |
| `album` | `album` | `string?` | no | `track`, `video` | Album name |
| `duration_ms` | `durationMs` | `u64?` | no | `track`, `video` | Duration in ms |
| `year` | `year` | `string?` | no | `album` | Release year |
| `item_count` | `itemCount` | `u64?` | no | `playlist`, `album` | Track count |
| `artwork_url` | `artworkUrl` | `string?` | no | all | HTTPS artwork URL |
| `browse_id` | `browseId` | `string?` | no | `album`, `artist`, `playlist` | Detail navigation ID |

### 6.5 Null omission policy

All optional fields use `@std.Json(omit_empty: true)` (see `common.blood`).
Optional fields are **omitted** from the wire JSON when absent — never emitted
as explicit `null`. This matches the canonical JSON profile (CONTRACT.md
blood-rewrite notice). Consumers MUST treat absent and `null` identically.

Example: a `playlist` item with no `durationMs` omits the field entirely:

```json
{"kind":"playlist","id":"VL...","title":"...","artists":[],"artworkUrl":"https://..."}
```

Not:

```json
{"kind":"playlist","id":"VL...","title":"...","artists":[],"durationMs":null,"artworkUrl":"https://..."}
```

### 6.6 Output

```json
{
  "query": "daft punk",
  "items": [ <SearchItem[]>, ... ]
}
```

Same shape as wire `1.1` (`{query, items: SearchItem[]}`), but `items` now
contains mixed-kind results when `kind: "all"` was requested.

### 6.7 C1 error table for `search`

| Condition | `error.code` | `providerCode` | `retryAfterMs` | Notes |
|---|---|---|---|---|
| HTTP 429 | `rate_limited` | `HTTP_429` | From `Retry-After` header (capped at 3 600 000 ms) | Arms host cooldown |
| HTTP 503 | `transient` | `HTTP_503` | From `Retry-After` when present | Upstream overload |
| Other HTTP 5xx | `transient` | `HTTP_<status>` | From `Retry-After` when present | |
| Malformed upstream JSON | `transient` | `SEARCH_MALFORMED` | — | Changed upstream payload; never reported as empty result |
| Response > 512 KiB | `transient` | `SEARCH_TOO_LARGE` | — | `MAX_SEARCH_RESPONSE_BYTES` |
| Response > 4 MiB (SDK cap, host limit above 4 MiB) | `transient` | `UPSTREAM_TOO_LARGE` | — | SDK `MAX_HTTP_RESPONSE_BYTES` |
| Response exceeds the configured host limit | `plugin_failure` | — | — | Host `max_http_response_bytes` |
| Unknown `kind` | `unsupported_format` | — | — | Before any network call |
| Unknown `universe` | `unsupported_format` | — | — | Before any network call |
| Transport failure | `transient` | `HTTP_TRANSPORT` | — | |
| Offline | `offline` | — | — | Host-owned (CONTRACT.md §2) |

**`SEARCH_MALFORMED`** is new in wire `1.2`. It signals that the upstream
returned HTTP 200 but the JSON payload does not match the expected schema
(e.g. missing `contents.tabbedSearchResultsRenderer`). Per CONTRACT.md §4,
malformed upstream payloads are `transient` and "never reported as an empty
result." The plugin MUST distinguish "zero results" (valid empty `items: []`)
from "malformed payload" (`SEARCH_MALFORMED`).

---

## 7. Error Model Additions (wire `1.2`+)

### 7.1 New `providerCode` values

| `providerCode` | `error.code` | Introduced by | Meaning |
|---|---|---|---|
| `BROWSE_TOO_LARGE` | `transient` | `catalogExplore`, `catalogMoodsGenres`, `catalogCategory` | Browse response exceeded `CAT_MAX_BROWSE_BYTES` (3 MiB) |
| `BROWSE_MALFORMED` | `transient` | `catalogExplore`, `catalogMoodsGenres`, `catalogCategory` | Browse response JSON does not match expected schema |
| `SEARCH_MALFORMED` | `transient` | `search` (multi-kind) | Search response JSON does not match expected schema |

All other error codes and `providerCode` values are unchanged from CONTRACT.md §4
and `common.blood` `map_ytm_http_error`.

### 7.2 `plugin_failure` discipline, denial semantics, and dev trust

Plugins NEVER emit `plugin_failure` (CONTRACT.md §2). All errors in this
document are plugin-emitted domain/upstream errors with Extism code `0`.
`plugin_failure` remains host-owned (trap, timeout, bad_signature,
policy_denied, malformed_output, internal).

**Denial semantics.** When the host refuses a request — allowlist mismatch,
non-public address, disallowed header, cross-origin redirect, or size cap —
the outcome is `plugin_failure` / `policy_denied` (CONTRACT.md §2). The guest
call is aborted and the instance discarded; the plugin never sees the refusal
and cannot retry around it. This is fundamentally different from
plugin-emitted errors:

- `unsupported_format` — the plugin rejected the input (unknown method, kind,
  universe, missing required field). The host can fix the request and retry.
- `transient` / `rate_limited` — the upstream or transport failed. The host
  can back off and retry.
- `plugin_failure` / `policy_denied` — the **host's own policy** refused the
  request. Retrying with the same request is pointless; the host must change
  its policy or the plugin's signed allowlist.

**Dev trust.** `catalog/stage.mjs dev-sign` generates ephemeral Ed25519
keypairs in `/tmp` (mode 0700) purely for local dev verification — never for
production. The host's `PluginRuntime::with_trust_dir` persists verified trust
state (`.trust.json` + installed slot metadata) crash-safely across restarts,
enabling offline reactivation via `reactivate_persisted`. Tampered installed
SHA-256 digests or missing/corrupt trust state fail closed (`-9` eviction,
`-10` digest refusal). Dev-sign keys and production signing keys are strictly
separate; no key material lives in any repository.

---

## 8. Flutter / Host Integration Checklist

### 8.1 `vehicoule-blood` — SDK and host adapter

#### `probes/providers/host/src/sdk_ffi.rs`

- [ ] Add `CatalogExploreInput`, `CatalogExploreOutput`, `CatalogMoodsGenresInput`,
  `CatalogMoodsGenresOutput`, `CatalogCategoryInput`, `CatalogCategoryOutput`
  to `vehicoule_contract` imports.
- [ ] Add `SdkCatalogNavButton` struct (`label`, `color_argb?`, `browse_id`, `params?`).
- [ ] Extend `SdkCatalogShelf` with `buttons: Vec<SdkCatalogNavButton>` field.
- [ ] Extend `sanitize_catalog_shelf` to map `buttons` (register artwork URLs
  through `register_artwork` for any `artworkUrl` in button-adjacent items).
- [ ] Add `catalog_explore_impl`, `catalog_moods_genres_impl`,
  `catalog_category_impl` functions following the existing
  `catalog_home_impl` pattern.
- [ ] Add `vcp_catalog_explore`, `vcp_catalog_moods_genres`,
  `vcp_catalog_category` `#[no_mangle]` extern "C" functions.
- [ ] Extend `normalize_search_kind` to handle `"all"`, `"video"` (currently
  only maps `"tracks"`/`"albums"`/`"artists"`/`"playlists"`).
- [ ] Add `BROWSE_TOO_LARGE`, `BROWSE_MALFORMED`, `SEARCH_MALFORMED` to
  `error_code_str` / `SdkErrorDetail` handling.
- [ ] Update `SdkPluginStatus` capability reporting to include
  `"catalog-explore"` when present.

#### `sdk/provider_client.dart`

- [ ] Add `ProviderCatalogNavButton` class (`label`, `colorArgb?`, `browseId`, `params?`).
- [ ] Extend `ProviderCatalogShelf` with `buttons: List<ProviderCatalogNavButton>`.
- [ ] Add `ProviderCatalogExploreResult`, `ProviderCatalogMoodsGenresResult`,
  `ProviderCatalogCategoryResult` classes.
- [ ] Add `catalogExplore()`, `catalogMoodsGenres()`, `catalogCategory()`
  methods to `ProviderHost` using `_lookupOptionalInvoke` (so older host
  dylibs keep working — same pattern as `_vcpLyricsSearch`).
- [ ] Extend `ProviderHost.search()` `kind` parameter to accept
  `'all'`, `'track'`, `'video'`, `'album'`, `'artist'`, `'playlist'`.
- [ ] Add `ProviderSearchItem` fields: `subtitle?`, `year?`, `itemCount?`,
  `browseId?` (currently only has `album?`, `durationMs?`, `artworkAsset?`).

#### `probes/providers/android.sh`

- [ ] Add `vcp_catalog_explore`, `vcp_catalog_moods_genres`,
  `vcp_catalog_category` to the symbol export verification loop.

#### `sdk/contract.blood` + `sdk/contract_tests.blood`

- [x] Bump `negotiate_version` max minor from `1` to `2`. **Done** —
  `CONTRACT_MINOR_1_2 = 2` exported; `negotiate_version` accepts `"1.2"`.
- [x] Update tests: accept `"1.2"`, reject `"1.3"`. **Done** —
  `negotiate max_minor 2` test covers both.
- [ ] Add `CatalogNavButton`, `CatalogShelf.buttons` wire format tests.
  **Proposed** — not yet implemented.

### 8.2 `vehicoule` — Flutter app

#### `apps/flutter/android/app/src/main/kotlin/org/vehicoule/flutter/CatalogBridge.kt`

- [ ] Add `catalogExplore(locale)`, `catalogMoodsGenres(locale)`,
  `catalogCategory(pluginId, params, locale, continuation)` methods to the
  Pigeon `CatalogApi` interface.
- [ ] Extend `mapCatalogShelf` to map `FfiCatalogShelf.buttons` into
  `HostHomeShelf` (or a new `HostNavButton` Pigeon type).
- [ ] Add `HostCatalogKind.CATEGORY` for category page navigation.
- [ ] Filter plugins by `capabilities.contains("catalog-explore")` for
  explore-specific methods (matching the existing `"catalog"` filter in
  `catalogHome`).

#### New: `HostExploreGateway` (Dart)

- [ ] Create `apps/flutter/lib/blood/host_explore_gateway.dart` — abstract
  interface defining `explore()`, `moodsGenres()`, `category(params)` methods.
- [ ] Implement via `ProviderHost.catalogExplore()` etc. from
  `blood_provider_client.dart`.

#### New: `HostExploreCatalogSource` (Dart)

- [ ] Create `apps/flutter/lib/search/host_explore_catalog_source.dart` —
  bridges `HostExploreGateway` to the explore UI, handling artwork token
  resolution and error mapping to `SearchProblem`.

#### `apps/flutter/lib/search/search_models.dart` — `SearchKind`

- [ ] Extend `SearchKind` enum: add `videos` (currently
  `{all, tracks, albums, artists, playlists, lyrics}`).
- [ ] Update `HostSearchKind` Pigeon enum identically
  (`apps/flutter/pigeons/playback.dart:608`).
- [ ] Map `SearchKind.videos` → wire `"video"` in the search backend.

#### `apps/flutter/lib/blood/blood_provider_client.dart`

- [ ] Mirror all `provider_client.dart` changes (this is the app-side copy).

---

## 9. Summary of Wire Changes (wire `1.1` → `1.2`)

| Change | Type | Detail |
|---|---|---|
| `"catalog-explore"` capability | New capability flag | Gates `catalogExplore`, `catalogMoodsGenres`, `catalogCategory` |
| `catalogExplore` method | New method | Browse `FEmusic_explore` |
| `catalogMoodsGenres` method | New method | Browse `FEmusic_moods_and_genres` |
| `catalogCategory` method | New method | Browse `FEmusic_moods_and_genres_category` (requires `params`) |
| `CatalogShelf.buttons` | New field | `CatalogNavButton[]` on every shelf |
| `CatalogNavButton` type | New wire type | `{label, colorArgb?, browseId, params?}` |
| `search` multi-kind | Extended method | `kind` accepts `"all"`, `"track"`, `"video"`, `"album"`, `"artist"`, `"playlist"` |
| `SearchItem` extended fields | Extended type | Adds `subtitle?`, `year?`, `itemCount?`, `browseId?` to wire output |
| `BROWSE_TOO_LARGE` | New `providerCode` | Browse response > 3 MiB plugin cap |
| `BROWSE_MALFORMED` | New `providerCode` | Browse response JSON schema mismatch |
| `SEARCH_MALFORMED` | New `providerCode` | Search response JSON schema mismatch |

All changes are additive. No existing field, method, capability, or error code
is modified or removed.
