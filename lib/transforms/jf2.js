/**
 * JF2 format transformer
 * Converts conversation_items into JF2 format matching webmention-io response
 * @module transforms/jf2
 */

import sanitizeHtml from "sanitize-html";

/**
 * Only let through web addresses, as `javascript:` ones run when followed
 * @param {string} url - Address given by a stranger
 * @returns {string} The address, or an empty string
 */
const safeUrl = (url) => (/^https?:\/\//i.test(url) ? url : "");

const entities = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"' };

/**
 * Get the content of an entry from HTML
 * @param {string} html - HTML given by a stranger
 * @returns {{html: string, text: string}} HTML that is safe, and its text
 */
export const htmlToContent = (html) => ({
  html: sanitizeHtml(html),
  text: sanitizeHtml(html.replaceAll(/<\/(p|li|h\d|blockquote|div)>|<br\s*\/?>/gi, "$& "), { allowedTags: [] })
    // The sanitiser answers in HTML, so undo its escaping
    .replaceAll(/&(amp|lt|gt|quot);/g, (entity) => entities[entity])
    .replaceAll(/\s+/g, " ")
    .trim(),
});

/**
 * Map internal interaction types to webmention.io wm-property values
 */
const typeToWmProperty = {
  reply: "in-reply-to",
  like: "like-of",
  repost: "repost-of",
  bookmark: "bookmark-of",
  mention: "mention-of",
};

/**
 * Convert a conversation item document to JF2 entry format
 * Compatible with webmention-io's documentToJf2 output
 * @param {object} item - Conversation item from MongoDB
 * @returns {object} JF2 entry
 */
export function conversationItemToJf2(item) {
  const jf2 = {
    type: "entry",
    "wm-id": `conv-${item.platform_id || item._id}`,
    "wm-property": typeToWmProperty[item.type] || "mention-of",
    "wm-target": item.canonical_url,
    "wm-received": item.received_at || item.updated_at,
    author: {
      type: "card",
      name: item.author?.name || "",
      url: safeUrl(item.author?.url),
      photo: safeUrl(item.author?.photo),
    },
    url: safeUrl(item.url),
    published: item.created_at || item.received_at,
    // Extra fields for platform provenance (not in webmention-io format)
    platform: item.source,
    "platform-id": item.platform_id,
  };

  if (item.content) {
    jf2.content = {};
    // Bluesky only has plain text, which can have a “<” in it
    if (
      typeof item.content === "string" &&
      item.source !== "bluesky" &&
      item.content.includes("<")
    ) {
      jf2.content = htmlToContent(item.content);
    } else if (typeof item.content === "object") {
      if (item.content.html) jf2.content.html = sanitizeHtml(item.content.html);
      if (item.content.text) jf2.content.text = item.content.text;
    } else {
      jf2.content.text = item.content;
    }
  }

  return jf2;
}

/**
 * Map a wm-property query value to internal type
 * @param {string} wmProperty - wm-property value (e.g., "in-reply-to")
 * @returns {string|null} Internal type or null
 */
export function wmPropertyToType(wmProperty) {
  const map = {
    "in-reply-to": "reply",
    "like-of": "like",
    "repost-of": "repost",
    "bookmark-of": "bookmark",
    "mention-of": "mention",
  };
  return map[wmProperty] || null;
}
