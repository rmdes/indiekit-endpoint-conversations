/**
 * Bluesky notification fetcher
 * Direct polling of Bluesky notifications with session caching
 * @module notifications/bluesky
 */

// Cached session (module-level, survives across poll cycles)
let cachedSession = null;
let sessionExpiresAt = 0;

const PAGE_SIZE = 50;
const MAX_PAGES = 40;
const RELEVANT_REASONS = new Set(["reply", "like", "repost", "mention"]);

/**
 * Fetch Bluesky notifications, newest first
 *
 * Always fetches the most recent, as those may be about a post whose copy
 * wasn’t known yet, then goes back until it finds what it has already seen.
 * @param {object} options - Bluesky account
 * @param {string} options.handle - Handle or DID
 * @param {string} options.password - App password
 * @param {string} options.serviceUrl - PDS service URL
 * @param {string} [options.since] - When the last one seen was indexed
 * @returns {Promise<{items: Array, newest: string|undefined}>} Items, and when the newest was indexed
 */
export async function fetchBlueskyNotifications({ since, ...account }) {
  const notifications = [];
  let cursor;

  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await fetchPage(account, cursor);
    notifications.push(...data.notifications);
    cursor = data.cursor;

    const oldest = data.notifications.at(-1)?.indexedAt;
    if (!since || !cursor || !oldest || oldest <= since) break;
  }

  return {
    items: notifications
      .filter(({ reason }) => RELEVANT_REASONS.has(reason))
      .map((notification) => normalizeNotification(notification)),
    newest: notifications[0]?.indexedAt,
  };
}

/**
 * Fetch a page of notifications
 * @param {object} account - Bluesky account
 * @param {string} [cursor] - Where to continue from
 * @returns {Promise<{notifications: Array, cursor: string|undefined}>} Page
 */
async function fetchPage({ serviceUrl, handle, password }, cursor) {
  const parameters = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (cursor) parameters.set("cursor", cursor);

  const request = async () => {
    const { accessJwt } = await getSession(serviceUrl, handle, password);
    return fetch(
      `${serviceUrl}/xrpc/app.bsky.notification.listNotifications?${parameters}`,
      {
        headers: { Authorization: `Bearer ${accessJwt}` },
        signal: AbortSignal.timeout(15_000),
      },
    );
  };

  let response = await request();

  // On 401, force re-auth and retry once
  if (response.status === 401) {
    cachedSession = null;
    response = await request();
  }

  if (!response.ok) {
    const error = new Error(`Bluesky notifications failed: ${response.status}`);
    error.status = response.status;
    throw error;
  }

  return response.json();
}

/**
 * Get a valid session, using cache or refreshing as needed
 */
async function getSession(serviceUrl, identifier, password) {
  const now = Date.now();

  // Try to refresh if we have a cached session nearing expiry (< 2 min left)
  if (cachedSession && now < sessionExpiresAt - 120_000) {
    return cachedSession;
  }

  // Try refresh if we have a refresh token
  if (cachedSession?.refreshJwt) {
    try {
      const refreshResponse = await fetch(
        `${serviceUrl}/xrpc/com.atproto.server.refreshSession`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cachedSession.refreshJwt}`,
          },
          signal: AbortSignal.timeout(15_000),
        },
      );

      if (refreshResponse.ok) {
        cachedSession = await refreshResponse.json();
        // AT Protocol access tokens typically last ~2 hours
        sessionExpiresAt = now + 90 * 60 * 1000;
        return cachedSession;
      }
    } catch {
      // Refresh failed, fall through to fresh auth
    }
  }

  // Create fresh session
  const sessionResponse = await fetch(
    `${serviceUrl}/xrpc/com.atproto.server.createSession`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier, password }),
      signal: AbortSignal.timeout(15_000),
    },
  );

  if (!sessionResponse.ok) {
    const error = new Error(
      `Bluesky auth failed: ${sessionResponse.status}`,
    );
    error.status = sessionResponse.status;
    throw error;
  }

  cachedSession = await sessionResponse.json();
  sessionExpiresAt = now + 90 * 60 * 1000;
  return cachedSession;
}

/**
 * Normalize a Bluesky notification
 */
function normalizeNotification(notification) {
  const type = mapNotificationReason(notification.reason);

  // AT URIs of posts that may be YOURS, nearest first
  const { subject, reply } = notification.record ?? {};
  const uris =
    notification.reason === "reply"
      ? [reply?.parent?.uri, reply?.root?.uri]
      : [subject?.uri];

  // The notification author's post URL (for display/linking)
  const authorPostUrl = uriToPostUrl(
    notification.uri,
    notification.author.handle,
  );

  return {
    platform: "bluesky",
    platform_id: `bluesky:${notification.uri}`,
    type,
    author: {
      name: notification.author.displayName || notification.author.handle,
      url: `https://bsky.app/profile/${notification.author.handle}`,
      photo: notification.author.avatar || null,
    },
    content: notification.record?.text || null,
    // URL of the interaction itself (for display)
    url: authorPostUrl,
    // URLs to look for YOUR post with
    lookup_urls: uris.map((uri) => uriToPostUrl(uri)).filter(Boolean),
    created_at: notification.indexedAt,
    raw_uri: notification.uri,
    raw_reason: notification.reason,
  };
}

function mapNotificationReason(reason) {
  const map = {
    reply: "reply",
    like: "like",
    repost: "repost",
    mention: "mention",
  };
  return map[reason] || "mention";
}

/**
 * Convert AT URI to Bluesky web URL
 * @param {string} uri - AT Protocol URI (at://did/app.bsky.feed.post/rkey)
 * @param {string} [handleHint] - Handle to use if DID can't be resolved
 * @returns {string|null} Web URL or null
 */
export function uriToPostUrl(uri, handleHint) {
  if (!uri) return null;
  const match = uri.match(/at:\/\/([^/]+)\/app\.bsky\.feed\.post\/(.+)/);
  if (match) {
    const [, didOrHandle, rkey] = match;
    // If it looks like a handle already, use it; otherwise use hint or DID
    const profile =
      didOrHandle.startsWith("did:") ? (handleHint || didOrHandle) : didOrHandle;
    return `https://bsky.app/profile/${profile}/post/${rkey}`;
  }
  return null;
}
