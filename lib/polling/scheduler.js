/**
 * Background polling scheduler
 * Polls Mastodon/Bluesky notifications and stores matching interactions
 * @module polling/scheduler
 */

import { deleteRemoved } from "../responses/moderation.js";
import { getBluesky, getMastodon } from "../accounts.js";
import { findFirstCanonicalPost } from "../matching/syndication-map.js";
import { fetchActivityPubInteractions } from "../notifications/activitypub.js";
import { fetchBlueskyNotifications } from "../notifications/bluesky.js";
import {
  fetchMastodonAncestors,
  fetchMastodonNotifications,
} from "../notifications/mastodon.js";
import {
  findItemByUrl,
  upsertConversationItem,
} from "../storage/conversation-items.js";
import { getState, setState } from "../storage/state.js";
import { migrate } from "./migrations.js";

const FIRST_POLL_DELAY = 10 * 1000; // 10 seconds
const DEFAULT_POLL_INTERVAL = 5 * 60 * 1000; // 5 minutes
const MAX_POLL_INTERVAL = 30 * 60 * 1000; // 30 minutes

/**
 * Start polling in the background
 * @param {object} indiekit - Indiekit instance
 * @param {object} options - Plugin options
 * @returns {() => void} Stop polling
 */
export function startPolling(indiekit, options) {
  const usual = options.pollInterval || DEFAULT_POLL_INTERVAL;
  let interval = usual;
  let stopped = false;

  const poll = async () => {
    let refused = false;
    try {
      refused = await runPollCycle(indiekit, options);
    } catch (error) {
      console.error("[Conversations] Poll cycle error:", error.message);
    }

    // Wait longer each time a server refuses requests
    interval = refused
      ? Math.max(usual, Math.min(interval * 2, MAX_POLL_INTERVAL))
      : usual;
    if (!stopped) timer = setTimeout(poll, interval);
  };

  let timer = setTimeout(poll, FIRST_POLL_DELAY);

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

let running;

/**
 * Run a single poll cycle, or wait for the one that is running
 * @param {object} indiekit - Indiekit instance
 * @param {object} options - Plugin options
 * @returns {Promise<boolean>} Whether a server refused requests
 */
export function runPollCycle(indiekit, options) {
  running ??= pollAll(indiekit, options).finally(() => {
    running = undefined;
  });
  return running;
}

/**
 * Poll every source that is available
 */
async function pollAll(indiekit, options) {
  // Indiekit opens its database after it initiates plug-ins
  if (!indiekit.database) return false;

  const state = await getState(indiekit);
  const mastodon = getMastodon(indiekit, options);
  const bluesky = getBluesky(indiekit, options);
  const activities = indiekit.collections.get("ap_activities");
  let refused = false;

  if (mastodon) {
    refused =
      (await poll(indiekit, "Mastodon", () =>
        pollMastodon(indiekit, state, mastodon),
      )) || refused;
  }

  if (bluesky) {
    refused =
      (await poll(indiekit, "Bluesky", () =>
        pollBluesky(indiekit, state, bluesky),
      )) || refused;
  }

  if (activities) {
    await poll(indiekit, "ActivityPub", () =>
      pollActivityPub(indiekit, state, activities),
    );
  }

  await migrate(indiekit);
  await deleteRemoved(indiekit);

  return refused;
}

/**
 * Poll a source, and record how it went
 * @param {object} indiekit - Indiekit instance
 * @param {string} name - Name of the source
 * @param {() => Promise<object>} fetchAndStore - Returns state to save
 * @returns {Promise<boolean>} Whether the server refused the request
 */
async function poll(indiekit, name, fetchAndStore) {
  const key = name.toLowerCase();
  const result = { [`${key}_last_poll`]: new Date().toISOString() };

  try {
    const state = await fetchAndStore();
    await setState(indiekit, {
      ...result,
      ...state,
      [`${key}_last_error`]: null,
    });
    return false;
  } catch (error) {
    console.error(`[Conversations] ${name} poll error:`, error.message);
    await setState(indiekit, {
      ...result,
      [`${key}_last_error`]: error.message,
    });
    return error.status === 429 || error.status === 401;
  }
}

/**
 * Poll Mastodon notifications and store matching interactions
 */
async function pollMastodon(indiekit, state, account) {
  const notifications = await fetchMastodonNotifications({
    ...account,
    sinceId: state.mastodon_since_id,
  });
  let stored = 0;

  for (const notification of notifications) {
    // Meant for followers, or for the people mentioned: not to be published
    if (notification.isPrivate) continue;

    let lookupUrls = [notification.url];
    if (notification.raw_type === "mention") {
      lookupUrls = notification.in_reply_to_id
        ? await fetchMastodonAncestors(account, notification.status_id)
        : [];
    }

    const canonicalUrl = await findFirstCanonicalPost(indiekit, lookupUrls);
    if (!canonicalUrl) continue;

    await upsertConversationItem(indiekit, {
      canonical_url: canonicalUrl,
      source: "mastodon",
      channel: "mastodon_api",
      type: notification.type,
      author: notification.author,
      content: notification.content,
      url: notification.url,
      bridgy_url: null,
      platform_id: notification.platform_id,
      created_at: notification.created_at,
    });
    stored++;
  }

  if (stored > 0) {
    console.info(
      `[Conversations] Mastodon: stored ${stored}/${notifications.length} interactions`,
    );
  }

  return notifications.length > 0
    ? { mastodon_since_id: notifications[0].raw_id }
    : {};
}

/**
 * Poll Bluesky notifications and store matching interactions
 */
async function pollBluesky(indiekit, state, account) {
  const { items, newest } = await fetchBlueskyNotifications({
    ...account,
    since: state.bluesky_since,
  });
  const ownUrl = `https://bsky.app/profile/${account.handle}`;
  let stored = 0;

  for (const notification of items) {
    // Skip self-interactions (own account liking/reposting a syndicated post)
    if (notification.author.url.toLowerCase() === ownUrl) continue;

    const canonicalUrl = await findFirstCanonicalPost(
      indiekit,
      notification.lookup_urls,
    );
    if (!canonicalUrl) continue;

    await upsertConversationItem(indiekit, {
      canonical_url: canonicalUrl,
      source: "bluesky",
      channel: "bluesky_api",
      type: notification.type,
      author: notification.author,
      content: notification.content,
      url: notification.url,
      bridgy_url: null,
      platform_id: notification.platform_id,
      created_at: notification.created_at,
    });
    stored++;
  }

  if (items.length > 0) {
    console.info(
      `[Conversations] Bluesky: stored ${stored}/${items.length} interactions`,
    );
  }

  return newest ? { bluesky_since: newest } : {};
}

/**
 * Store interactions received by the ActivityPub endpoint
 */
async function pollActivityPub(indiekit, state, activities) {
  const siteUrl = (indiekit.publication?.me || "").replace(/\/$/, "");
  const isOwn = (url) => url === siteUrl || url.startsWith(`${siteUrl}/`);

  const result = await fetchActivityPubInteractions({
    ap_activities: activities,
    ap_followers: indiekit.collections.get("ap_followers"),
    nodeinfoCache: indiekit.collections.get("nodeinfo_cache"),
    since: state.activitypub_last_received_at,
  });
  let stored = 0;

  for (const interaction of result.items) {
    if (interaction.isPrivate) continue;

    // Only store interactions with our own content, or with replies to it:
    // servers also send activities about posts on other domains
    let canonicalUrl = interaction.canonical_url;
    if (!canonicalUrl) continue;
    if (!isOwn(canonicalUrl)) {
      if (interaction.type !== "reply") continue;
      const parent = await findItemByUrl(indiekit, canonicalUrl);
      if (parent?.type !== "reply") continue;
      canonicalUrl = parent.canonical_url;
    }

    await upsertConversationItem(indiekit, {
      canonical_url: canonicalUrl,
      source: interaction.platform,
      channel: "activitypub_inbox",
      type: interaction.type,
      author: interaction.author,
      content: interaction.content,
      url: interaction.url,
      bridgy_url: null,
      platform_id: interaction.platform_id,
      created_at: interaction.created_at,
    });
    stored++;
  }

  if (result.items.length > 0) {
    console.info(
      `[Conversations] ActivityPub: stored ${stored}/${result.items.length} interactions`,
    );
  }

  return result.cursor ? { activitypub_last_received_at: result.cursor } : {};
}
