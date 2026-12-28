import path from "node:path";
import { fileURLToPath } from "node:url";

import express from "express";

import { getBluesky, getMastodon } from "./lib/accounts.js";
import { conversationsController } from "./lib/controllers/conversations.js";
import { runPollCycle, startPolling } from "./lib/polling/scheduler.js";

const defaults = {
  mountPath: "/conversations",
  useGranary: false,
  granaryUrl: "https://granary.io",
};

const router = express.Router();

export default class ConversationsEndpoint {
  name = "Conversations endpoint";

  /**
   * @param {object} options - Plugin options
   * @param {string} [options.mountPath] - Path to mount endpoint
   * @param {object} [options.mastodon] - Mastodon account (`url`, `accessToken`, `user`)
   * @param {object} [options.bluesky] - Bluesky account (`handle`, `password`, `serviceUrl`)
   * @param {number} [options.pollInterval] - Polling interval in ms (default 300000)
   * @param {boolean} [options.useGranary] - Use Granary REST API for format conversion
   * @param {string} [options.granaryUrl] - Custom Granary instance URL
   */
  constructor(options = {}) {
    this.options = { ...defaults, ...options };
    this.mountPath = this.options.mountPath;
  }

  get localesDirectory() {
    return path.join(path.dirname(fileURLToPath(import.meta.url)), "locales");
  }

  get navigationItems() {
    return {
      href: this.options.mountPath,
      text: "conversations.title",
      requiresDatabase: true,
    };
  }

  /**
   * Protected routes (require authentication)
   * Admin dashboard and ingestion
   */
  get routes() {
    router.get("/", conversationsController.dashboard);

    // Manual poll trigger (admin only)
    router.post("/poll", conversationsController.triggerPoll);

    // Add an interaction, with a session or an access token. What is
    // sent is published, so this can't be public
    router.post("/ingest", conversationsController.ingest);

    return router;
  }

  /**
   * Public routes (no authentication required)
   * JF2 API + status
   */
  get routesPublic() {
    const publicRouter = express.Router();

    // JF2-compatible mentions API (matches webmention-io format)
    publicRouter.get("/api/mentions", conversationsController.apiMentions);

    // Connection status (for health checks)
    publicRouter.get("/api/status", conversationsController.apiStatus);

    return publicRouter;
  }

  /**
   * Initialize plugin
   * @param {object} Indiekit - Indiekit instance
   */
  init(Indiekit) {
    Indiekit.addCollection("conversation_items", [
      {
        key: { canonical_url: 1, platform_id: 1 },
        unique: true,
        // MongoDB refuses an index it already has under another name
        name: "dedup_index",
      },
    ]);
    Indiekit.addCollection("conversation_state");
    Indiekit.addCollection("nodeinfo_cache");

    Indiekit.addEndpoint(this);

    // Indiekit sets this at each request, but background work can start before
    // the first one
    Indiekit.config.application.collections = Indiekit.collections;

    // For access by controllers. Syndicators may be added after this plug-in,
    // so look for accounts when they are needed
    Indiekit.config.application.conversations = {
      ...this.options,
      getAccounts: () => ({
        mastodon: getMastodon(Indiekit, this.options),
        bluesky: getBluesky(Indiekit, this.options),
      }),
      poll: () => runPollCycle(Indiekit, this.options),
    };

    this._stopPolling = startPolling(Indiekit, this.options);
  }

  destroy() {
    this._stopPolling?.();
  }
}
