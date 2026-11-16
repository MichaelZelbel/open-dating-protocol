# Profile media design

## Images now

The profile's `images` array is an ordered gallery. The first item is the lead image. Each item points to a PNG, JPEG, or WebP blob stored by the account's PDS. The draft allows up to twelve images of at most 1 MiB each. An app may choose to display fewer, but must preserve all gallery items when editing a record. `picture` and `pictureKind` remain optional legacy fields for older readers; if present beside `images`, they mirror its first item.

The intended private access path is `com.atproto.space.getBlob` with a Space credential. The [Spaces proposal](https://github.com/bluesky-social/proposals/blob/main/0016-permissioned-data/README.md) stores referenced blobs on the author's repo host. The current alpha is only for synthetic data. [An upstream report](https://github.com/bluesky-social/atproto/issues/5435) describes a Space-only blob reachable through the public `com.atproto.sync.getBlob` endpoint; private image behavior must be rechecked before real users.

## Short videos later

Video is not yet a profile field or a working feature. The pilot PDS currently advertises a 5 MiB upload limit, too small for a reliable short-video product. A portable video record would need a user-owned source file or another exportable original, a poster image, duration, media type, and enough metadata for clients to choose supported playback. The final record shape and size limits wait for the Spaces beta and a tested media pipeline.

For playback, an authorized processor could make smaller streaming copies and serve them through a CDN or video service. Those copies must enforce the same access decision as the Space and be removed when authorization or the source is withdrawn. A hosted video URL alone is not the portable original. Cloudflare Stream is one possible processor, not part of the current installation; [its documentation](https://developers.cloudflare.com/stream/faq/) says the exact uploaded file cannot be downloaded again. No client should claim that deletion erases copies already saved outside the network.
