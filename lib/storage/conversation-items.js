/**
 * Conversation items storage
 * Storage of conversation items with deduplication
 * @module storage/conversation-items
 */

import { isRemoved } from "../responses/moderation.js";

/**
 * Get the conversation_items collection
 * @param {object} application - Indiekit application
 * @returns {object} MongoDB collection
 */
function getCollection(application) {
  return application.collections.get("conversation_items");
}

/**
 * Upsert a conversation item (insert or update, dedup by platform_id)
 * @param {object} application - Indiekit application
 * @param {object} item - Conversation item data
 * @returns {Promise<object|undefined>} Upserted item, unless its domain was removed for privacy
 */
export async function upsertConversationItem(application, item) {
  const collection = getCollection(application);

  if (await isRemoved(application, item)) return;

  // Normalize canonical_url — strip trailing slash for consistent deduplication
  if (item.canonical_url) {
    item.canonical_url = item.canonical_url.replace(/\/$/, "");
  }

  const { canonical_url, platform_id } = item;
  const now = new Date().toISOString();
  const stored = await collection.findOneAndUpdate(
    { canonical_url, platform_id },
    { $set: { ...item, updated_at: now } },
    { returnDocument: "after" },
  );
  if (stored) return stored;

  const document = { ...item, updated_at: now, received_at: now };
  await collection.insertOne(document);
  return document;
}

/**
 * Hide a conversation item, or show it again
 * @param {object} application - Indiekit application
 * @param {object} item - Its `canonical_url` and `platform_id`
 * @param {boolean} hidden - Whether to hide it
 */
export async function setHidden(application, { canonical_url, platform_id }, hidden) {
  await getCollection(application).updateOne(
    { canonical_url, platform_id },
    { $set: { hidden } },
  );
}

/**
 * Find a conversation item by its address
 * @param {object} application - Indiekit application
 * @param {string} url - Address of the interaction
 * @returns {Promise<object|null>} Conversation item
 */
export async function findItemByUrl(application, url) {
  return getCollection(application).findOne({ url });
}

/**
 * Get conversation items, most recent first
 * @param {object} application - Indiekit application
 * @param {object} [options] - Query options
 * @param {string} [options.canonicalUrl] - Filter by canonical post URL
 * @param {string} [options.type] - Filter by interaction type
 * @param {number} [options.limit] - Max items to return
 * @param {number} [options.skip] - Number of items to skip
 * @returns {Promise<Array>} Array of conversation items
 */
export async function getConversationItems(application, options = {}) {
  const { canonicalUrl, type, limit = 100, skip = 0 } = options;
  const query = {};

  if (canonicalUrl) {
    // Match with and without trailing slash (same as webmention-io)
    const url = canonicalUrl.replace(/\/$/, "");
    query.canonical_url = { $in: [url, `${url}/`] };
  }
  if (type) query.type = type;

  // Indiekit’s Collection API can’t skip
  const items = await getCollection(application)
    .find(query)
    .sort({ received_at: -1 })
    .limit(skip + limit)
    .toArray();

  return items.slice(skip);
}

/**
 * Count conversation items for each value of a field
 * @param {object} application - Indiekit application
 * @param {string} field - Field name
 * @param {string[]} values - Values to count
 * @returns {Promise<Record<string, number>>} Counts, by value
 */
export async function countBy(application, field, values) {
  const collection = getCollection(application);
  const counts = {};
  for (const value of values) {
    counts[value] = await collection.countDocuments({ [field]: value });
  }

  return counts;
}

/**
 * Get total count of conversation items
 * @param {object} application - Indiekit application
 * @returns {Promise<number>} Total count
 */
export async function getConversationCount(application) {
  const collection = getCollection(application);
  return collection.countDocuments({});
}
