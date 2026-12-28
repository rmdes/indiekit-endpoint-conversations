# @rmdes/indiekit-endpoint-conversations

Conversation aggregation endpoint for [Indiekit](https://getindiekit.com/). Polls Mastodon, Bluesky, and ActivityPub notifications, stores interactions in Indiekit’s database, and serves them as a JF2-compatible API — including threaded owner replies.

## Features

- **Multi-platform polling** — Mastodon, Bluesky, and native ActivityPub (via Fedify)
- **JF2 API** — serves likes, reposts, and replies in webmention-compatible format
- **Owner reply threading** — enriches API responses with the site owner's replies from the `posts` collection, with threading metadata
- **Ingestion** — accepts interactions from your own scripts and tools, with an access token
- **Admin dashboard** — connection status, polling stats, platform health
- **Syndication URL matching** — resolves canonical post URLs from syndicated copies

## Installation

```bash
npm install @rmdes/indiekit-endpoint-conversations
```

```javascript
// indiekit.config.js
import ConversationsEndpoint from "@rmdes/indiekit-endpoint-conversations";

export default {
  plugins: [
    new ConversationsEndpoint({
      mountPath: "/conversations",
    }),
  ],
};
```

## Accounts

If you use the [Mastodon](https://getindiekit.com/plugins/syndicators/mastodon) or [Bluesky](https://getindiekit.com/plugins/syndicators/bluesky) syndicator, there is nothing to set: interactions are collected from the account it posts to.

To use another account, or if your posts reach these networks some other way, give the account in the plugin’s options:

```javascript
new ConversationsEndpoint({
  mastodon: {
    url: "https://mastodon.example",
    accessToken: process.env.MASTODON_ACCESS_TOKEN,
    user: "jane",
  },
  bluesky: {
    handle: "jane.example",
    password: process.env.BLUESKY_PASSWORD,
  },
});
```

The Mastodon access token needs the `read:notifications` and `read:statuses` scopes.

Interactions are matched to a post by the addresses in its `syndication` property, so those with a copy Indiekit doesn’t know about are ignored. Replies further down a thread belong to the nearest post it knows.

Mastodon and ActivityPub replies that aren’t public (for followers only, or direct messages) are never published. For ActivityPub, this needs version 4.1.0-beta.10 or later of [`@rmdes/indiekit-endpoint-activitypub`](https://github.com/rmdes/indiekit-endpoint-activitypub). That plugin is optional: if you have it, what it receives is collected too, and needs no Mastodon account.

### Environment variables

These come after the plugin’s options, and before the syndicators:

| Variable | Description |
|----------|-------------|
| `MASTODON_URL` or `MASTODON_INSTANCE`, and `MASTODON_ACCESS_TOKEN` | Mastodon server and access token |
| `MASTODON_USER` | Mastodon username, to recognise your own replies |
| `BLUESKY_IDENTIFIER` or `BLUESKY_HANDLE`, and `BLUESKY_PASSWORD` | Bluesky handle and app password |
| `AUTHOR_NAME` | Owner display name (falls back to site hostname) |
| `AUTHOR_AVATAR` | Owner avatar URL |

## API

### GET /conversations/api/mentions

Returns interactions for a target URL in JF2 feed format. Compatible with the webmention.io API shape used by `@chrisburnell/eleventy-cache-webmentions`.

**Parameters:**

| Param | Type | Description |
|-------|------|-------------|
| `target` | string | Target URL to fetch interactions for |
| `wm-property` | string | Filter by type: `like-of`, `repost-of`, `in-reply-to` |
| `per-page` | number | Results per page (default: 50, max: 10000) |
| `page` | number | Page number (default: 0) |

**Response:**

```json
{
  "type": "feed",
  "name": "Conversations",
  "children": [
    {
      "type": "entry",
      "wm-id": "conv-mastodon:12345",
      "wm-property": "in-reply-to",
      "wm-target": "https://example.com/posts/hello",
      "author": {
        "type": "card",
        "name": "Jane Doe",
        "url": "https://mastodon.social/@jane",
        "photo": "https://..."
      },
      "url": "https://mastodon.social/@jane/67890",
      "published": "2026-03-11T16:19:52.652Z",
      "platform": "mastodon",
      "content": {
        "html": "<p>Great post!</p>",
        "text": "Great post!"
      }
    },
    {
      "type": "entry",
      "wm-id": "owner-reply-abc123",
      "wm-property": "in-reply-to",
      "wm-target": "https://example.com/posts/hello",
      "author": {
        "type": "card",
        "name": "Site Owner",
        "url": "https://example.com",
        "photo": "https://..."
      },
      "url": "https://example.com/replies/2026/03/11/65e12",
      "published": "2026-03-11T17:00:00.000Z",
      "content": {
        "html": "<p>Thanks!</p>",
        "text": "Thanks!"
      },
      "is_owner": true,
      "parent_url": "https://mastodon.social/@jane/67890"
    }
  ]
}
```

### Owner Reply Enrichment

When the API returns replies (`wm-property: "in-reply-to"`), it checks the Indiekit `posts` collection for owner posts whose `properties.in-reply-to` matches any reply's `url`. Matching owner posts are appended to the response with two extra fields:

| Field | Type | Description |
|-------|------|-------------|
| `is_owner` | boolean | Always `true` for owner replies |
| `parent_url` | string | The URL of the interaction this reply responds to |

The frontend uses `parent_url` to thread the owner's reply under the correct parent interaction. See [`indiekit-eleventy-theme`](https://github.com/rmdes/indiekit-eleventy-theme) for the client-side threading implementation.

### GET /conversations/api/status

Returns connection health and platform status.

### POST /conversations/ingest (authenticated)

Adds an interaction from your own scripts and tools. Needs an Indiekit access token with the `create` scope:

```sh
curl https://indiekit.example/conversations/ingest \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "source": "https://jane.example/1",
    "target": "https://website.example/notes/1",
    "wm-property": "in-reply-to",
    "author": { "name": "Jane Doe", "url": "https://jane.example" },
    "content": { "text": "Great post!" }
  }'
```

`source` and `target` are required. Services that send ordinary webmentions, such as Bridgy, can't send a token: receive those with [webmention.io](https://webmention.io).

### POST /conversations/poll (authenticated)

Triggers an immediate poll of all configured platforms.

## Architecture

```
Mastodon API ──┐
Bluesky API  ──┼──> Scheduler ──> conversation_items
ActivityPub  ──┘                         │
                                         v
               GET /api/mentions ──> JF2 response
                                    + owner reply enrichment
                                      (from posts collection)
```

### Collections

| Collection | Purpose |
|------------|---------|
| `conversation_items` | Stored interactions (likes, reposts, replies) |
| `conversation_state` | Polling state (last poll timestamps, cursors) |

### Dependencies

- **`@rmdes/indiekit-endpoint-activitypub`** — Optional. When installed, the scheduler also polls native ActivityPub interactions from the `ap_activities` collection.
- **`indiekit-eleventy-theme`** — The theme's `webmentions.js` consumes the `/api/mentions` endpoint and threads owner replies using the `is_owner` and `parent_url` fields.
- **`@rmdes/indiekit-endpoint-comments`** — Handles native comment replies (not platform interactions). Owner replies to native comments go through the comments API, not this plugin.

## License

MIT
