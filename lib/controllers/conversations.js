/**
 * Conversations controller
 * Admin dashboard + JF2 API + ingest endpoint
 * @module controllers/conversations
 */

import {
  classifyWebmention,
  generatePlatformId,
} from "../ingestion/webmention-classifier.js";
import { resolveCanonicalUrl } from "../matching/syndication-map.js";
import {
  blockAuthor,
  getBlockedAuthors,
  getModeration,
  unblockAuthor,
} from "../responses/moderation.js";
import { getIsHidden, getResponses } from "../responses/responses.js";
import {
  countBy,
  getConversationItems,
  getConversationCount,
  setHidden,
  upsertConversationItem,
} from "../storage/conversation-items.js";
import { getState } from "../storage/state.js";
import {
  conversationItemToJf2,
  wmPropertyToType,
} from "../transforms/jf2.js";

/**
 * Get what the plug-in knows at this time
 *
 * Syndicators, and the ActivityPub endpoint, may be added after it.
 * @param {object} application - Indiekit application
 * @returns {object} Options, accounts, and which sources are enabled
 */
function getConfig(application) {
  const { getAccounts, ...options } = application.conversations || {};
  const { mastodon, bluesky } = getAccounts?.() ?? {};

  return {
    ...options,
    mastodon,
    bluesky,
    mastodonEnabled: !!mastodon,
    blueskyEnabled: !!bluesky,
    activitypubEnabled: !!application.collections?.get("ap_activities"),
  };
}

/**
 * Get the site’s address, without a trailing slash
 * @param {object} request - Request
 * @returns {string} URL
 */
const getSiteUrl = ({ app: { locals } }) =>
  (locals.publication?.me || locals.application.url || "").replace(/\/$/, "");

/**
 * Get the addresses of the owner’s profiles
 *
 * What the owner posts can come back from each place it was copied to, with a
 * different author.
 * @param {object} config - Configuration
 * @param {string} siteUrl - Address of the site
 * @returns {string[]} Addresses
 */
function getOwnerUrls({ mastodon, bluesky }, siteUrl) {
  const apHandle = process.env.ACTIVITYPUB_HANDLE;
  return [
    siteUrl,
    siteUrl && apHandle && `${siteUrl}/activitypub/users/${apHandle}`,
    bluesky && `https://bsky.app/profile/${bluesky.handle}`,
    mastodon?.user && `${mastodon.url}/@${mastodon.user}`,
  ].filter(Boolean);
}

/**
 * Get the owner’s card
 * @param {string} siteUrl - Address of the site
 * @returns {object} JF2 card
 */
const getOwner = (siteUrl) => ({
  type: "card",
  name:
    process.env.AUTHOR_NAME || (siteUrl ? new URL(siteUrl).hostname : "Owner"),
  url: siteUrl,
  photo: process.env.AUTHOR_AVATAR || "",
});

/**
 * Get which part of a list was asked for
 * @param {object} query - Query parameters
 * @returns {{start: number, end: number}} First and last, for `slice()`
 */
const getRange = (query) => {
  const perPage = Math.min(Math.max(Number(query["per-page"]) || 50, 1), 10_000);
  const start = Math.max(Number(query.page) || 0, 0) * perPage;
  return { start, end: start + perPage };
};

const PER_PAGE = 20;

/**
 * Admin dashboard — connection status + stats
 * GET /conversations
 */
async function dashboard(request, response) {
  const { application } = request.app.locals;

  try {
    const config = getConfig(application);

    // Passed on to templates, so without credentials
    delete config.mastodon;
    delete config.bluesky;

    const pollState = await getState(application);
    const totalItems = await getConversationCount(application);
    const page = Math.max(Number(request.query.page) || 0, 0);
    const found = await getConversationItems(application, {
      limit: PER_PAGE + 1,
      skip: page * PER_PAGE,
    });
    const moderation = await getModeration(application);
    const recentItems = found.slice(0, PER_PAGE).map((item) => ({
      ...item,
      text: conversationItemToJf2(item).content?.text,
      moderated: item.hidden
        ? "hidden"
        : moderation.getReason({ ...item, received: item.received_at }),
    }));
    const blockedAuthors = await getBlockedAuthors(application);
    const typeCounts = await countBy(application, "type", [
      "reply",
      "like",
      "repost",
    ]);
    const channelCounts = await countBy(application, "channel", [
      "mastodon_api",
      "bluesky_api",
      "activitypub_inbox",
      "webhook",
    ]);

    response.render("conversations", {
      title: response.__
        ? response.__("conversations.title")
        : "Conversations",
      config,
      pollState,
      totalItems,
      recentItems,
      blockedAuthors,
      newer: page > 0 ? page - 1 : undefined,
      older: found.length > PER_PAGE ? page + 1 : undefined,
      channelCounts,
      typeCounts,
      baseUrl: config.mountPath || "/conversations",
    });
  } catch (error) {
    console.error("[Conversations] Dashboard error:", error.message);
    response.status(500).render("conversations", {
      title: "Conversations",
      error: error.message,
      config: {},
      totalItems: 0,
      recentItems: [],
      channelCounts: {},
      typeCounts: {},
    });
  }
}

/**
 * Every response, once, without what was moderated: also those that
 * `@rmdes/indiekit-endpoint-webmention-io` has
 * GET /conversations/api/responses
 * Same query parameters and format as `/api/mentions`
 */
async function apiResponses(request, response) {
  const { application } = request.app.locals;

  if (!application.collections?.get("conversation_items")) {
    return response.status(503).json({ error: "Database unavailable" });
  }

  try {
    const config = getConfig(application);
    const siteUrl = getSiteUrl(request);
    const { start, end } = getRange(request.query);
    const ownerUrls = getOwnerUrls(config, siteUrl);
    const { children, getOwnerReplies } = await getResponses(application, {
      siteUrl,
      ownerUrls,
      owner: getOwner(siteUrl),
      canonicalUrl: config.canonicalUrl,
      target: request.query.target,
      property: request.query["wm-property"],
    });
    const page = children.slice(start, end);

    response.set("Cache-Control", "public, max-age=60");
    response.json({
      type: "feed",
      name: "Responses",
      total: children.length,
      children: [...page, ...getOwnerReplies(page)],
      owner_urls: ownerUrls,
    });
  } catch (error) {
    console.error("[Conversations] API error:", error.message);
    response.status(500).json({ error: "Failed to fetch responses" });
  }
}

/**
 * JF2-compatible mentions API: only what this plug-in collects
 * GET /conversations/api/mentions
 * Supports same query params as webmention-io: target, wm-property, per-page, page
 */
async function apiMentions(request, response) {
  const { application } = request.app.locals;

  if (!application.collections?.get("conversation_items")) {
    return response.status(503).json({ error: "Database unavailable" });
  }

  try {
    const config = getConfig(application);
    const siteUrl = getSiteUrl(request);
    const target = request.query.target || null;
    const { start, end } = getRange(request.query);

    let items = await getConversationItems(application, {
      canonicalUrl: target,
      type: wmPropertyToType(request.query["wm-property"]),
      limit: Number.MAX_SAFE_INTEGER,
    });

    // Leave out self-interactions from the owner’s Bluesky account, and what was
    // moderated. Before taking a page: readers stop at the first short one
    const { bluesky } = config;
    const blueskyUrl = bluesky && `https://bsky.app/profile/${bluesky.handle}`;
    const [moderation, isHidden] = await Promise.all([
      getModeration(application),
      getIsHidden(application, config.canonicalUrl),
    ]);
    items = items.filter(
      (item) =>
        !(blueskyUrl && (item.author?.url || "").toLowerCase() === blueskyUrl) &&
        !isHidden(item) &&
        !moderation.getReason({ ...item, received: item.received_at }),
    );

    const children = items.slice(start, end).map(conversationItemToJf2);

    // Enrich with owner replies from the posts collection
    // Owner replies are Micropub posts with in-reply-to matching an interaction URL.
    // We collect reply URLs from conversations DB items, but also need to find
    // owner replies to interactions that only exist in webmention.io (e.g., Bluesky
    // replies via Bridgy). Strategy: query for reply URLs from conversations items,
    // plus find owner posts replying to any URL that the frontend might display
    // by checking the canonical post's syndication targets.
    const replyUrls = children
      .filter((c) => c["wm-property"] === "in-reply-to")
      .map((c) => c.url)
      .filter(Boolean);

    const postsCollection = application.collections?.get("posts");
    if (postsCollection) {
      // Find the canonical post to get its syndication URLs
      // Interactions on syndicated copies (e.g., Bluesky replies to the bsky.app
      // syndicated post) arrive via webmention.io but not conversations DB.
      // Owner replies to those interactions have in-reply-to pointing to external
      // URLs (bsky.app, mastodon, etc.) — we need to find them too.
      const syndicationOrigins = new Set();
      if (target) {
        const targetWithout = target.endsWith("/") ? target.slice(0, -1) : target;
        const canonicalPost = await postsCollection.findOne({
          $or: [
            { "properties.url": target },
            { "properties.url": targetWithout },
          ],
        });
        if (canonicalPost?.properties?.syndication) {
          const syns = Array.isArray(canonicalPost.properties.syndication)
            ? canonicalPost.properties.syndication
            : [canonicalPost.properties.syndication];
          for (const syn of syns) {
            try {
              const { hostname, origin } = new URL(syn);
              if (!hostname.includes(new URL(siteUrl).hostname)) {
                syndicationOrigins.add(origin);
              }
            } catch { /* skip invalid URLs */ }
          }
        }
      }

      // Build query: replies to known conversation URLs OR replies to URLs
      // on syndicated copies’ servers (for webmention.io items not in our DB)
      const orClauses = [];
      if (replyUrls.length > 0) {
        orClauses.push({ "properties.in-reply-to": { $in: replyUrls } });
      }
      for (const origin of syndicationOrigins) {
        // Starts with the origin and a slash, as “0” is what comes after “/”
        orClauses.push({
          "properties.in-reply-to": { $gte: `${origin}/`, $lt: `${origin}0` },
        });
      }

      let ownerPosts = [];
      if (orClauses.length > 0) {
        ownerPosts = await postsCollection
          .find({ $or: orClauses })
          .sort({ "properties.published": -1 })
          .limit(50)
          .toArray();
      }

      for (const post of ownerPosts) {
        const inReplyTo = post.properties?.["in-reply-to"];
        if (!inReplyTo || typeof inReplyTo !== "string") continue;

        // Include syndication URLs so the frontend can match the Bridgy
        // echo (webmention.io returns the syndicated URL as the item's url)
        const syndication = post.properties?.syndication;
        const synUrls = Array.isArray(syndication)
          ? syndication
          : syndication ? [syndication] : [];

        children.push({
          type: "entry",
          "wm-id": `owner-reply-${post._id ?? post.properties.url}`,
          "wm-property": "in-reply-to",
          "wm-target": target || "",
          "wm-received": post.properties?.published || "",
          author: getOwner(siteUrl),
          url: post.properties?.url || "",
          published: post.properties?.published || "",
          content: {
            text: post.properties?.content?.text || "",
            html: post.properties?.content?.html || "",
          },
          is_owner: true,
          parent_url: inReplyTo,
          syndication: synUrls,
        });
      }
    }

    const ownerUrls = getOwnerUrls(config, siteUrl);

    response.set("Cache-Control", "public, max-age=60");
    response.json({
      type: "feed",
      name: "Conversations",
      children,
      owner_urls: ownerUrls,
    });
  } catch (error) {
    console.error("[Conversations] API error:", error.message);
    response.status(500).json({ error: "Failed to fetch conversations" });
  }
}

/**
 * Connection status API (for health checks)
 * GET /conversations/api/status
 */
async function apiStatus(request, response) {
  const { application } = request.app.locals;

  try {
    const config = getConfig(application);
    const pollState = await getState(application);
    const totalItems = await getConversationCount(application);

    response.json({
      status: "ok",
      mastodon: {
        enabled: !!config.mastodonEnabled,
        lastCursor: pollState.mastodon_since_id || null,
        lastError: pollState.mastodon_last_error || null,
        lastPoll: pollState.mastodon_last_poll || null,
      },
      bluesky: {
        enabled: !!config.blueskyEnabled,
        lastCursor: pollState.bluesky_since || null,
        lastError: pollState.bluesky_last_error || null,
        lastPoll: pollState.bluesky_last_poll || null,
      },
      activitypub: {
        enabled: !!config.activitypubEnabled,
        lastCursor: pollState.activitypub_last_received_at || null,
        lastError: pollState.activitypub_last_error || null,
        lastPoll: pollState.activitypub_last_poll || null,
      },
      totalItems,
    });
  } catch (error) {
    response.status(500).json({ status: "error", error: error.message });
  }
}

/**
 * Trigger manual poll cycle (admin only)
 * POST /conversations/poll
 */
async function triggerPoll(request, response) {
  const { mountPath = "/conversations", poll } =
    request.app.locals.application.conversations || {};

  try {
    await poll();

    // Redirect back to dashboard
    response.redirect(mountPath);
  } catch (error) {
    console.error("[Conversations] Manual poll error:", error.message);
    response.redirect(`${mountPath}?error=poll_failed`);
  }
}

/**
 * Hide an interaction, or show it again (admin only)
 * POST /conversations/hide
 */
async function hide(request, response) {
  const { application } = request.app.locals;
  const { canonical_url, platform_id, hidden } = request.body;

  await setHidden(
    application,
    { canonical_url: String(canonical_url), platform_id: String(platform_id) },
    Boolean(hidden),
  );
  response.redirect(application.conversations.mountPath);
}

/**
 * Block someone (admin only)
 * POST /conversations/block
 */
async function block(request, response) {
  const { application } = request.app.locals;
  const { url } = request.body;

  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
    return response.status(400).json({ error: "url must be a web address" });
  }

  await blockAuthor(application, url);
  response.redirect(application.conversations.mountPath);
}

/**
 * Unblock someone (admin only)
 * POST /conversations/unblock
 */
async function unblock(request, response) {
  const { application } = request.app.locals;

  await unblockAuthor(application, String(request.body.url));
  response.redirect(application.conversations.mountPath);
}

/**
 * Ingest a webmention (requires a session or token with `create` scope)
 * POST /conversations/ingest
 * Accepts webmention data (JSON or form-encoded), classifies and stores it
 */
async function ingest(request, response) {
  const { application } = request.app.locals;
  const siteUrl = getSiteUrl(request);

  if (!request.session?.scope?.split(" ").includes("create")) {
    return response.status(403).json({
      error: "insufficient_scope",
      scope: "create",
    });
  }

  try {
    const webmention = request.body;

    // Validate required fields
    if (!webmention?.source || !webmention?.target) {
      return response.status(400).json({
        error: "source and target are required",
      });
    }

    // Validate URLs
    try {
      new URL(webmention.source);
      new URL(webmention.target);
    } catch {
      return response.status(400).json({
        error: "source and target must be valid URLs",
      });
    }

    // source and target must differ
    if (webmention.source === webmention.target) {
      return response.status(400).json({
        error: "source and target must be different URLs",
      });
    }

    // Classify the webmention
    const classification = classifyWebmention(webmention);

    // Resolve canonical URL (target may be a syndication URL)
    const canonicalUrl = await resolveCanonicalUrl(
      application,
      webmention.target,
      siteUrl,
    );

    // Build conversation item
    const item = {
      canonical_url: canonicalUrl,
      source: classification.source,
      channel: "webhook",
      type: classification.type,
      author: webmention.author || {
        name: "Unknown",
        url: webmention.source,
      },
      content: webmention.content?.text || webmention.content?.html || null,
      url: webmention.source,
      bridgy_url: classification.bridgy_url,
      platform_id: generatePlatformId(webmention),
    };

    await upsertConversationItem(application, item);

    response.status(202).json({ status: "accepted", classification });
  } catch (error) {
    console.error("[Conversations] Ingest error:", error.message);
    response.status(500).json({ error: error.message });
  }
}

export const conversationsController = {
  dashboard,
  hide,
  block,
  unblock,
  apiResponses,
  apiMentions,
  apiStatus,
  triggerPoll,
  ingest,
};
