# @rmdes/indiekit-endpoint-conversations

Conversation aggregation endpoint for [Indiekit](https://getindiekit.com/). Polls Mastodon, Bluesky, and ActivityPub notifications, stores interactions in Indiekit’s database, and serves them as a JF2-compatible API — including threaded owner replies.

## Features

- **Multi-platform polling** — Mastodon, Bluesky, and native ActivityPub (via Fedify)
- **One address for every response** — merged with the webmentions of [`@rmdes/indiekit-endpoint-webmention-io`](https://github.com/rmdes/indiekit-endpoint-webmention-io), each shown once, without what you moderated
- **JF2 API** — serves likes, reposts, and replies in webmention-compatible format
- **Owner reply threading** — enriches API responses with the site owner's replies from the `posts` collection, with threading metadata
- **Ingestion** — accepts interactions from your own scripts and tools, with an access token
- **Admin dashboard** — connection status, polling stats, platform health, and moderation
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

## Moderation

On the ‘Conversations’ page you can hide a single interaction, or block a person. Both can be undone.

With [`@rmdes/indiekit-endpoint-webmention-io`](https://github.com/rmdes/indiekit-endpoint-webmention-io), moderation is shared:

- People and domains blocked there are hidden here, and people blocked here are hidden there.
- Hiding a webmention also hides its copy in conversations, and the other way round.
- A domain in quarantine keeps what it sent before; what it sends later is hidden until you decide.
- What came from a domain removed for privacy is deleted, and nothing from it is stored again.

A person is recognised by each address of their account, such as `mastodon.example/@jane` and `mastodon.example/users/jane`. To block a domain, use the blocklist of that plugin.

## API

### GET /conversations/api/responses

Every response to your site, for a theme that wants to read one address. It has what this plugin collects and, if it is installed, what `@rmdes/indiekit-endpoint-webmention-io` stores:

- Each response once, however many ways it arrived. A like or repost is the same if the person and the post are. A reply is the same only if it is the same reply: someone can write several.
- Nothing that was moderated.
- Your own replies, with the response they answer in `parent_url`. Copies of them that come back from elsewhere are left out.

Parameters and format are those of `/conversations/api/mentions` below, with these differences: `total` counts all responses found, the `url` of a like or repost is that of the person, and `platform` is given for each.

```js
const response = await fetch("https://indiekit.example/conversations/api/responses?per-page=10000");
const { children } = await response.json();
```

If posts had other addresses before, give a function that turns an old address into the current one, so that responses to both are found together:

```js
new ConversationsEndpoint({
  canonicalUrl: (url) => url.replace("/blog/", "/articles/"),
});
```

### GET /conversations/api/mentions

Returns what this plugin collects for a target URL, without what was moderated, in JF2 feed format. Compatible with the webmention.io API shape used by `@chrisburnell/eleventy-cache-webmentions`.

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

A theme can use `parent_url` to thread the owner's reply under the correct parent interaction. See [`indiekit-eleventy-theme`](https://github.com/rmdes/indiekit-eleventy-theme) for the client-side threading implementation.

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
