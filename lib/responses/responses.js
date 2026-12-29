/**
 * Every response, once, without what was moderated
 *
 * Merges what this plug-in collects with what
 * `@rmdes/indiekit-endpoint-webmention-io` stores, if that is installed.
 * @module responses/responses
 */

import { conversationItemToJf2, htmlToContent } from "../transforms/jf2.js";
import { accountKey, postKey, responseKey } from "./identity.js";
import { getModeration } from "./moderation.js";

const all = async (application, name, filter = {}) =>
  (await application.collections?.get(name)?.find(filter).toArray()) ?? [];

/** The current address of a post, also when a link was to a heading in it */
const getTarget = (url, canonicalUrl) =>
  canonicalUrl((url ?? "").replace(/#.*$/, "")).replace(/\/$/, "");
const list = (value) => [value ?? []].flat();
const webUrl = (url) => (/^https?:\/\//i.test(url ?? "") ? url : "");

/** Bridgy tells where something comes from in the address it sends */
const getPlatform = (source = "", author = "") =>
  source.match(/brid\.gy\/[^/]+\/(mastodon|bluesky)\//)?.[1] ??
  (author.startsWith("https://bsky.app/") ? "bluesky" : "webmention");

/**
 * Convert something endpoint-webmention-io stored
 * @param {object} document - Document in `webmentions`
 * @returns {object} JF2 entry
 */
const webmentionToJf2 = (document) => ({
  type: "entry",
  "wm-id": document.wmId,
  "wm-property": document.wmProperty,
  "wm-target": document.wmTarget,
  "wm-received": document.wmReceived,
  author: {
    type: "card",
    name: document.authorName || "",
    url: webUrl(document.authorUrl),
    photo: webUrl(document.authorPhoto),
  },
  url: webUrl(document.sourceUrl),
  published: document.published || document.wmReceived,
  platform: getPlatform(document.raw?.["wm-source"], document.authorUrl ?? ""),
  ...(document.name && { name: document.name }),
  ...(document.raw?.rsvp && { rsvp: document.raw.rsvp }),
  ...((document.contentHtml || document.contentText) && {
    content: document.contentHtml
      ? htmlToContent(document.contentHtml)
      : { text: document.contentText },
  }),
});

const LINKS_TO_PERSON = new Set(["like-of", "repost-of"]);

/**
 * Convert something this plug-in collected
 * @param {object} item - Conversation item
 * @returns {object} JF2 entry
 */
const itemToJf2 = (item) => {
  const child = conversationItemToJf2(item);
  // The address of a like, on Mastodon, is that of the post that was liked
  if (LINKS_TO_PERSON.has(child["wm-property"]) && child.author.url) {
    child.url = child.author.url;
  }
  return child;
};

/**
 * Fill in what a response lacks from a copy of it
 * @param {object} child - Response to keep
 * @param {object} copy - Its copy
 */
function fill(child, copy) {
  for (const key of ["name", "url", "photo"]) child.author[key] ||= copy.author[key];
  for (const key of ["url", "published", "content", "name", "rsvp"]) {
    if (!child[key] && copy[key]) child[key] = copy[key];
  }
}

/**
 * Get everything stored, with a key for each copy of the same response
 * @param {object} application - Indiekit application
 * @param {(url: string) => string} canonicalUrl - Gets the current address of a post
 * @returns {Promise<{entries: object[], hidden: Set<string>}>} Entries, and the
 *   keys of those hidden by themselves: hiding one copy hides the other
 */
async function getEntries(application, canonicalUrl) {
  const [items, webmentions] = await Promise.all([
    all(application, "conversation_items"),
    all(application, "webmentions"),
  ]);
  const entries = [
    // First, as these know their platform
    ...items.map((item) => ({ child: itemToJf2(item), hidden: item.hidden })),
    ...webmentions.map((item) => ({ child: webmentionToJf2(item), hidden: item.hidden })),
  ];

  const hidden = new Set();
  for (const entry of entries) {
    entry.child["wm-target"] = getTarget(entry.child["wm-target"], canonicalUrl);
    entry.key = responseKey(entry.child);
    if (entry.hidden) hidden.add(entry.key);
  }

  return { entries, hidden };
}

/**
 * Get a test for what this plug-in collected and was hidden by itself, here or
 * in endpoint-webmention-io
 * @param {object} application - Indiekit application
 * @param {(url: string) => string} [canonicalUrl] - Gets the current address of a post
 * @returns {Promise<(item: object) => boolean>} Whether a conversation item is hidden
 */
export async function getIsHidden(application, canonicalUrl = (url) => url) {
  const { hidden } = await getEntries(application, canonicalUrl);
  return (item) => {
    const child = itemToJf2(item);
    child["wm-target"] = getTarget(child["wm-target"], canonicalUrl);
    return hidden.has(responseKey(child));
  };
}

/**
 * Get responses to posts, newest first, and the owner’s replies to them
 * @param {object} application - Indiekit application
 * @param {object} options - Options
 * @param {string} options.siteUrl - Address of the site, without a trailing slash
 * @param {string[]} options.ownerUrls - Addresses of the owner’s profiles
 * @param {object} options.owner - JF2 card of the owner
 * @param {(url: string) => string} [options.canonicalUrl] - Gets the current
 *   address of a post, given one it had before
 * @param {string} [options.target] - Only those to this post
 * @param {string} [options.property] - Only this `wm-property`
 * @returns {Promise<{children: object[], getOwnerReplies: Function}>} JF2 entries
 */
export async function getResponses(application, options) {
  const { ownerUrls, owner, canonicalUrl = (url) => url, target, property } = options;

  // ponytail: reads everything at each request, for a few thousand responses.
  // Keep the merged list for a minute if a site has tens of thousands
  const [{ entries, hidden }, posts, moderation] = await Promise.all([
    getEntries(application, canonicalUrl),
    all(application, "posts", { "properties.in-reply-to": { $exists: true } }),
    getModeration(application),
  ]);

  const owners = new Set(ownerUrls.map((url) => accountKey(url)));
  const replies = posts
    .map(({ properties }) => properties)
    .filter((post) => !post.deleted && post["post-status"] !== "draft");
  const copies = new Set(
    replies.flatMap((post) => list(post.syndication)).map((url) => postKey(url)),
  );

  const merged = new Map();
  for (const { child, key } of entries) {
    if (hidden.has(key)) continue;
    const { author, url } = child;
    if (moderation.getReason({ author, url, received: child["wm-received"] })) continue;

    const isText = ["in-reply-to", "mention-of"].includes(child["wm-property"]);
    if (owners.has(accountKey(author.url)) && accountKey(author.url) !== accountKey(options.siteUrl)) {
      // Not what others did, nor the copies of replies that are added below
      if (!isText || copies.has(postKey(url))) continue;
      child.is_owner = true;
    }

    if (merged.has(key)) fill(merged.get(key), child);
    else merged.set(key, child);
  }

  const children = [...merged.values()]
    .filter((child) => !target || child["wm-target"] === getTarget(target, canonicalUrl))
    .filter((child) => !property || child["wm-property"] === property)
    .toSorted((a, b) =>
      String(b["wm-received"] || b.published).localeCompare(String(a["wm-received"] || a.published)),
    );

  return { children, getOwnerReplies: (page) => getOwnerReplies(page, replies, owner) };
}

/**
 * Get the owner’s replies to responses
 * @param {object[]} children - Responses
 * @param {object[]} replies - Properties of the owner’s posts that are replies
 * @param {object} owner - JF2 card of the owner
 * @returns {object[]} JF2 entries
 */
function getOwnerReplies(children, replies, owner) {
  const parents = new Map(
    children
      .filter((child) => child["wm-property"] === "in-reply-to" || child["wm-property"] === "mention-of")
      .map((child) => [postKey(child.url), child]),
  );

  return replies.flatMap((post) => {
    const parent = list(post["in-reply-to"])
      .map((url) => typeof url === "string" && parents.get(postKey(url)))
      .find(Boolean);
    if (!parent) return [];

    return {
      type: "entry",
      "wm-id": `owner-reply-${post.url}`,
      "wm-property": "in-reply-to",
      "wm-target": parent["wm-target"],
      "wm-received": post.published || "",
      author: owner,
      url: post.url,
      published: post.published || "",
      content: { text: post.content?.text || "", html: post.content?.html || "" },
      is_owner: true,
      parent_url: parent.url,
      syndication: list(post.syndication),
    };
  });
}
