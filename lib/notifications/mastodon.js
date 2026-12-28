/**
 * Mastodon notification fetcher
 * Direct polling of Mastodon notifications for interaction tracking
 * @module notifications/mastodon
 */

const PAGE_SIZE = 40;
const MAX_PAGES = 5; // Leaves room for looking up threads within rate limits

/**
 * Make a request to a Mastodon server
 * @param {object} account - Mastodon account
 * @param {string} path - Path and query
 * @returns {Promise<object>} Response body
 */
async function request({ url, accessToken }, path) {
  const response = await fetch(`${url}/api/v1/${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const error = new Error(
      `Mastodon API ${response.status}: ${response.statusText}`,
    );
    error.status = response.status;
    throw error;
  }

  return response.json();
}

/**
 * Fetch Mastodon notifications, newest first
 *
 * Those after `sinceId` are asked for oldest first (`min_id`), so if there are
 * too many for one go, the next continues where this one stopped. Without it,
 * fetches the most recent.
 * @param {object} options - Mastodon account
 * @param {string} options.url - Server URL
 * @param {string} options.accessToken - Access token
 * @param {string} [options.sinceId] - Only fetch notifications newer than this ID
 * @returns {Promise<Array>} Normalized notification items
 */
export async function fetchMastodonNotifications({ sinceId, ...account }) {
  const notifications = [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const parameters = new URLSearchParams([
      ["limit", String(PAGE_SIZE)],
      ["types[]", "mention"],
      ["types[]", "favourite"],
      ["types[]", "reblog"],
    ]);
    if (sinceId) {
      parameters.set("min_id", notifications[0]?.id ?? sinceId);
    } else if (notifications.length > 0) {
      parameters.set("max_id", notifications.at(-1).id);
    }

    const items = await request(account, `notifications?${parameters}`);
    if (sinceId) notifications.unshift(...items);
    else notifications.push(...items);

    if (items.length < PAGE_SIZE) break;
  }

  return notifications.map((item) => normalizeNotification(item));
}

/**
 * Fetch addresses of the posts a post replies to, nearest first
 * @param {object} account - Mastodon account
 * @param {string} statusId - ID of the post
 * @returns {Promise<string[]>} Addresses
 */
export async function fetchMastodonAncestors(account, statusId) {
  try {
    const { ancestors } = await request(account, `statuses/${statusId}/context`);
    return ancestors.map(({ url }) => url).reverse();
  } catch (error) {
    // Deleted, or no longer visible. Any other failure can be put right
    if ([404, 410].includes(error.status)) return [];
    throw error;
  }
}

/**
 * Normalize a Mastodon notification into our internal format
 */
function normalizeNotification(notification) {
  const type = mapNotificationType(notification.type);

  return {
    platform: "mastodon",
    platform_id: `mastodon:${notification.id}`,
    type,
    author: {
      name: notification.account.display_name || notification.account.username,
      url: notification.account.url,
      photo: notification.account.avatar,
    },
    content: notification.status?.content || null,
    url: notification.status?.url || notification.account.url,
    // YOUR post if it was favourited or reblogged, THEIRS if it is a mention
    status_id: notification.status?.id || null,
    in_reply_to_id: notification.status?.in_reply_to_id || null,
    created_at: notification.created_at,
    raw_id: notification.id,
    raw_type: notification.type,
    isPrivate: ["private", "direct"].includes(notification.status?.visibility),
  };
}

function mapNotificationType(type) {
  const map = {
    mention: "reply",
    favourite: "like",
    reblog: "repost",
  };
  return map[type] || "mention";
}
