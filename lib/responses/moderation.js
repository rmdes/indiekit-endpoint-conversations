/**
 * Moderation
 *
 * The lists are those of `@rmdes/indiekit-endpoint-webmention-io`, so what is
 * decided there counts here. Everything is worked out when responses are read:
 * undo a decision, and what it hid is back.
 * @module responses/moderation
 */

import { accountKey, hostname } from "./identity.js";

const DOMAINS = "webmentionBlocklist";
const AUTHORS = "webmentionBlockedAuthors";
const WEBMENTIONS = "webmentions";
const ITEMS = "conversation_items";

const all = async (application, name, filter = {}) =>
  (await application.collections?.get(name)?.find(filter).toArray()) ?? [];

/** The domain webmention-io goes by: that of the author, or else of the page */
const domainOf = ({ author, url }) => hostname(author?.url || url);

/**
 * Get what has been decided
 * @param {object} application - Indiekit application
 * @returns {Promise<{getReason: Function}>} Gets why something is hidden, if it is
 */
export async function getModeration(application) {
  const domains = new Map(
    (await all(application, DOMAINS)).map((entry) => [hostname(entry.domain), entry]),
  );
  const authors = new Set(
    (await all(application, AUTHORS)).map(({ url }) => accountKey(url)),
  );

  return {
    /**
     * @param {object} response - Has an `author`, a `url` and when it was `received`
     * @returns {string|undefined} `blocked` or `quarantined`
     */
    getReason(response) {
      const author = accountKey(response.author?.url);
      if (author && authors.has(author)) return "blocked";

      const entry = domains.get(domainOf(response));
      if (!entry) return;
      if (entry.status !== "quarantined") return "blocked";
      // What a domain sent before it was put in quarantine stays
      if ((response.received ?? "") > entry.blockedAt) return "quarantined";
    },
  };
}

/**
 * Whether a domain was removed for privacy: nothing of it may be stored
 * @param {object} application - Indiekit application
 * @param {object} item - Conversation item
 * @returns {Promise<boolean>} Domain was removed
 */
export async function isRemoved(application, item) {
  const removed = await all(application, DOMAINS, { reason: "privacy" });
  const domain = domainOf(item);
  return removed.some((entry) => hostname(entry.domain) === domain);
}

/**
 * Delete what came from domains removed for privacy
 * @param {object} application - Indiekit application
 */
export async function deleteRemoved(application) {
  const removed = new Set(
    (await all(application, DOMAINS, { reason: "privacy" })).map(({ domain }) =>
      hostname(domain),
    ),
  );
  if (removed.size === 0) return;

  const items = application.collections.get(ITEMS);
  for (const item of await items.find({}).toArray()) {
    if (!removed.has(domainOf(item))) continue;
    const { canonical_url, platform_id } = item;
    await items.deleteOne({ canonical_url, platform_id });
  }
}

/**
 * Block someone, here and in webmention-io
 * @param {object} application - Indiekit application
 * @param {string} url - Address of their profile
 */
export async function blockAuthor(application, url) {
  const now = new Date().toISOString();
  const hidden = await application.collections
    .get(WEBMENTIONS)
    ?.updateMany(
      { authorUrl: url, hidden: { $ne: true } },
      { $set: { hidden: true, hiddenAt: now, hiddenReason: "author" } },
    );

  const authors = application.collections.get(AUTHORS);
  if (await authors.findOne({ url })) return;
  await authors.insertOne({
    url,
    blockedAt: now,
    mentionsHidden: hidden?.modifiedCount ?? 0,
  });
}

/**
 * Unblock someone, whichever of their addresses was blocked
 * @param {object} application - Indiekit application
 * @param {string} url - Address of their profile
 */
export async function unblockAuthor(application, url) {
  const authors = application.collections.get(AUTHORS);
  for (const { url: blocked } of await all(application, AUTHORS)) {
    if (accountKey(blocked) !== accountKey(url)) continue;
    await authors.deleteMany({ url: blocked });
    await application.collections.get(WEBMENTIONS)?.updateMany(
      { authorUrl: blocked, hiddenReason: "author" },
      { $set: { hidden: false, hiddenAt: null, hiddenReason: null } },
    );
  }
}

/**
 * Get people who are blocked, latest first
 * @param {object} application - Indiekit application
 * @returns {Promise<object[]>} Blocked people
 */
export const getBlockedAuthors = async (application) =>
  (await all(application, AUTHORS)).toSorted((a, b) =>
    String(b.blockedAt).localeCompare(String(a.blockedAt)),
  );
