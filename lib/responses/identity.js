/**
 * Who and what an address stands for
 *
 * The same person, or the same post, has a different address depending on how
 * it reached us: from Mastodon, over ActivityPub, or through Bridgy.
 * @module responses/identity
 */

/**
 * Normalize an address
 * @param {string} [url] - Address
 * @returns {string} Without its trailing slash, scheme and `www.`
 */
const normalize = (url) =>
  String(url ?? "")
    .trim()
    .replace(/^https?:\/\/(www\.)?/i, "")
    .replace(/\/+$/, "");

/**
 * Get a key for an account
 * @param {string} [url] - Address of a profile
 * @returns {string} The same for each address of an account
 */
export function accountKey(url) {
  const address = normalize(url).toLowerCase();

  // host/@user, host/@user@its-own-host, host/users/user
  const [, host, user, home] =
    address.match(/^([^/]+)\/(?:@|users\/|activitypub\/users\/)([^/@]+)(?:@([^/]+))?$/) ?? [];
  return user ? `${user}@${home ?? host}` : address;
}

/**
 * Get a key for a post
 * @param {string} [url] - Address of a post
 * @returns {string} The same for each address of a post
 */
export function postKey(url) {
  const address = normalize(url);

  // The profile can be a handle or a DID
  const [, record] =
    address.match(/^bsky\.app\/profile\/[^/]+\/post\/([^/?#]+)/i) ?? [];
  if (record) return `bsky.app/${record}`;

  // Mastodon: host/@user/1, host/users/user/statuses/1
  const [, host, id] =
    address.match(/^([^/]+)\/(?:@[^/@]+|users\/[^/]+\/statuses)\/(\d+)$/i) ?? [];
  return id ? `${host.toLowerCase()}/${id}` : address;
}

/**
 * Get the hostname of an address
 * @param {string} [url] - Address, or a hostname
 * @returns {string} Hostname
 */
export const hostname = (url) => normalize(url).toLowerCase().split(/[/:?#]/)[0];

const TEXT = new Set(["in-reply-to", "mention-of"]);

/**
 * Get a key for a response
 *
 * Someone likes a post once, but can reply to it many times: a reply is known
 * by its own address, never by who wrote it.
 * @param {object} child - JF2 entry
 * @returns {string} The same for each copy of a response
 */
export const responseKey = (child) => {
  const property = child["wm-property"];
  const target = normalize(child["wm-target"]);
  const author = accountKey(child.author?.url);

  if (TEXT.has(property)) {
    return child.url
      ? `text ${postKey(child.url)} ${target}`
      : `id ${child["wm-id"]}`;
  }

  return author
    ? `${property} ${author} ${target}`
    : `${property} ${postKey(child.url)} ${target}`;
};
