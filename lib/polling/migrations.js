/**
 * Bring items stored by earlier versions up to date
 *
 * Each of these is done once.
 * @module polling/migrations
 */

import { batchResolve } from "../nodeinfo/resolver.js";
import { getState, setState } from "../storage/state.js";

/** @returns {object} Filter for an item: not every database has `_id` */
const only = ({ canonical_url, platform_id }) => ({
  canonical_url,
  platform_id,
});

/**
 * Strip trailing slashes from canonical URLs, and remove the duplicates they
 * had caused
 */
async function normalizeCanonicalUrls({ items, stored }) {
  for (const item of stored) {
    if (!item.canonical_url?.endsWith("/")) continue;
    const canonical_url = item.canonical_url.replace(/\/$/, "");

    if (await items.findOne(only({ ...item, canonical_url }))) {
      await items.deleteOne(only(item));
    } else {
      await items.updateOne(only(item), { $set: { canonical_url } });
    }
  }
}

/**
 * Add missing avatars, from what the ActivityPub endpoint knows or else the
 * author’s profile
 */
async function backfillMissingAvatars({ indiekit, items, stored }) {
  const actorUrls = new Set(
    stored
      .filter(({ author }) => author?.url && !author.photo)
      .map(({ author }) => author.url),
  );

  const find = async (name, filter) => {
    try {
      return await indiekit.collections.get(name)?.findOne(filter);
    } catch {
      /* Only a nicety */
    }
  };

  for (const actorUrl of actorUrls) {
    let photo =
      (await find("ap_notifications", { actorUrl, actorPhoto: { $gt: "" } }))
        ?.actorPhoto ||
      (await find("ap_activities", { actorUrl, actorAvatar: { $gt: "" } }))
        ?.actorAvatar ||
      (await find("ap_followers", { actorUrl }))?.avatar;

    // Signed request, for servers that need one
    const { resolveActorAvatar } = indiekit.config?.application ?? {};
    if (!photo && resolveActorAvatar) {
      try {
        photo = await resolveActorAvatar(actorUrl);
      } catch {
        /* Only a nicety */
      }
    }

    if (!photo) {
      try {
        const response = await fetch(actorUrl, {
          headers: {
            Accept: "application/activity+json, application/ld+json",
          },
          signal: AbortSignal.timeout(5000),
        });
        const { icon } = response.ok ? await response.json() : {};
        photo = typeof icon === "string" ? icon : icon?.url;
      } catch {
        /* Only a nicety */
      }
    }

    if (photo) {
      await items.updateMany(
        {
          "author.url": actorUrl,
          $or: [{ "author.photo": "" }, { "author.photo": null }],
        },
        { $set: { "author.photo": photo } },
      );
    }
  }
}

/**
 * Name the software used by authors of items stored as “activitypub”
 */
async function backfillPlatformNames({ indiekit, items, stored }) {
  const actorUrls = new Set(
    stored
      .filter(({ author, source }) => source === "activitypub" && author?.url)
      .map(({ author }) => author.url),
  );
  const software = await batchResolve(
    [...actorUrls],
    indiekit.collections.get("nodeinfo_cache"),
  );

  for (const actorUrl of actorUrls) {
    if (!URL.canParse(actorUrl)) continue;
    const source = software.get(new URL(actorUrl).hostname);
    if (!source || source === "activitypub") continue;
    await items.updateMany(
      { source: "activitypub", "author.url": actorUrl },
      { $set: { source } },
    );
  }
}

/**
 * Say how items were collected
 */
async function backfillChannelField({ items, stored }) {
  for (const item of stored) {
    if (item.channel) continue;

    const platformId = item.platform_id || "";
    let channel = "webhook";
    if (platformId.startsWith("activitypub:")) {
      channel = "activitypub_inbox";
    } else if (!item.bridgy_url && platformId.startsWith("mastodon:")) {
      channel = "mastodon_api";
    } else if (!item.bridgy_url && platformId.startsWith("bluesky:")) {
      channel = "bluesky_api";
    }

    await items.updateOne(only(item), { $set: { channel } });
  }
}

const migrations = {
  canonical_url_normalized: normalizeCanonicalUrls,
  avatar_backfill_complete: backfillMissingAvatars,
  platform_backfill_complete: backfillPlatformNames,
  channel_backfill_complete: backfillChannelField,
};

/**
 * Bring stored items up to date
 * @param {object} indiekit - Indiekit instance
 */
export async function migrate(indiekit) {
  const state = await getState(indiekit);
  const items = indiekit.collections.get("conversation_items");

  for (const [name, migration] of Object.entries(migrations)) {
    if (state[name]) continue;

    try {
      const stored = await items.find({}).toArray();
      await migration({ indiekit, items, stored });
      await setState(indiekit, { [name]: true });
    } catch (error) {
      console.warn(`[Conversations] ${name} error:`, error.message);
    }
  }
}
