/**
 * Accounts to collect interactions from
 *
 * Each is taken whole from the first place that has it, so that a token is
 * never sent to a server it isn’t for: this plug-in’s options, environment
 * variables, then the syndicator that posts to the same account.
 * @module accounts
 */

import process from "node:process";

const trimUrl = (url) => url.replace(/\/+$/, "");
const trimHandle = (handle) => handle.replace(/^@+/, "");

/**
 * Get options given to a syndicator
 * @param {object} Indiekit - Indiekit instance
 * @param {string} name - Syndicator name
 * @returns {object|undefined} Options
 */
const getSyndicatorOptions = ({ publication }, name) =>
  publication?.syndicationTargets?.find((target) => target.name === name)
    ?.options;

/**
 * Get Mastodon account
 * @param {object} Indiekit - Indiekit instance
 * @param {object} [options] - Plug-in options
 * @returns {{url: string, accessToken: string, user: string}|undefined} Account
 */
export const getMastodon = (Indiekit, options = {}) => {
  const { env } = process;
  const account = [
    options.mastodon,
    {
      url: env.MASTODON_URL || env.MASTODON_INSTANCE,
      accessToken: env.MASTODON_ACCESS_TOKEN,
      user: env.MASTODON_USER,
    },
    getSyndicatorOptions(Indiekit, "Mastodon syndicator"),
  ].find((from) => from?.url && from.accessToken);

  return (
    account && {
      url: trimUrl(account.url),
      accessToken: account.accessToken,
      user: trimHandle(account.user || ""),
    }
  );
};

/**
 * Get Bluesky account
 * @param {object} Indiekit - Indiekit instance
 * @param {object} [options] - Plug-in options
 * @returns {{handle: string, password: string, serviceUrl: string}|undefined} Account
 */
export const getBluesky = (Indiekit, options = {}) => {
  const { env } = process;
  const account = [
    options.bluesky,
    {
      handle: env.BLUESKY_IDENTIFIER || env.BLUESKY_HANDLE,
      password: env.BLUESKY_PASSWORD,
    },
    getSyndicatorOptions(Indiekit, "Bluesky syndicator"),
  ].find((from) => from?.handle && from.password);

  return (
    account && {
      handle: trimHandle(account.handle).toLowerCase(),
      password: account.password,
      serviceUrl: trimUrl(account.serviceUrl || "https://bsky.social"),
    }
  );
};
