import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import ConversationsEndpoint from "../../index.js";
import { conversationsController } from "../../lib/controllers/conversations.js";
import { getIndiekit, openDatabase } from "../helpers/indiekit.js";

for (const name of Object.keys(process.env)) {
  if (/^(MASTODON|BLUESKY)_/.test(name)) delete process.env[name];
}

const target = "https://website.example/notes/1";
const syndicators = [
  {
    name: "Mastodon syndicator",
    options: { url: "https://mastodon.example", accessToken: "t", user: "me" },
  },
  {
    name: "Bluesky syndicator",
    options: { handle: "me.example", password: "p" },
  },
];

let database;
let close;
let Indiekit;
let endpoint;

const call = async (controller, query = {}) => {
  const response = {
    code: 200,
    set() {},
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
    },
    render(view, body) {
      this.body = body;
    },
  };
  const { application } = Indiekit.config;
  await controller(
    {
      query,
      app: {
        locals: {
          application: { ...application, collections: Indiekit.collections },
          publication: Indiekit.publication,
        },
      },
    },
    response,
  );
  return response;
};

before(async () => {
  ({ database, close } = await openDatabase());
});
after(() => close());

beforeEach(async () => {
  Indiekit = await getIndiekit(database, syndicators);
  Indiekit.declared = {};
  Indiekit.addCollection = (name, indexes) => {
    Indiekit.declared[name] = indexes;
  };
  Indiekit.addEndpoint = () => {};
  endpoint = new ConversationsEndpoint();
  endpoint.init(Indiekit);
  endpoint.destroy();

  await Indiekit.collections.get("conversation_items").insertMany(
    ["like", "reply", "repost"].map((type, index) => ({
      canonical_url: target,
      platform_id: `mastodon:${index}`,
      source: "mastodon",
      channel: "mastodon_api",
      type,
      url: `https://mastodon.example/@jane/${index}`,
      author: { name: "Jane", url: "https://mastodon.example/@jane" },
      received_at: `2026-01-0${index + 1}T00:00:00.000Z`,
    })),
  );
  await Indiekit.collections.get("conversation_items").insertOne({
    canonical_url: target,
    platform_id: "bluesky:self",
    source: "bluesky",
    channel: "bluesky_api",
    type: "like",
    author: { url: "https://bsky.app/profile/me.example" },
    received_at: "2025-01-01T00:00:00.000Z",
  });
});

describe("API", () => {
  it("Lists mentions of a post in pages, except its own", async () => {
    const ids = async (query) => {
      const { body } = await call(conversationsController.apiMentions, query);
      return body.children.map((child) => child["platform-id"]);
    };

    assert.deepEqual(await ids({ target: `${target}/` }), [
      "mastodon:2",
      "mastodon:1",
      "mastodon:0",
    ]);
    assert.deepEqual(await ids({ "per-page": "2", page: "1" }), ["mastodon:0"]);
    assert.deepEqual(await ids({ target, "wm-property": "like-of" }), [
      "mastodon:0",
    ]);
  });

  it("Adds the owner’s replies", async () => {
    const posts = Indiekit.collections.get("posts");
    const reply = (id, inReplyTo) => ({
      properties: {
        url: `https://website.example/replies/${id}`,
        "in-reply-to": inReplyTo,
        published: `2026-02-0${id}T00:00:00.000Z`,
      },
    });
    await posts.insertMany([
      { properties: { url: target, syndication: ["https://bsky.app/profile/x/post/1"] } },
      reply(1, "https://mastodon.example/@jane/1"),
      // Not known here, but a mention of its copy might come from elsewhere
      reply(2, "https://bsky.app/profile/joe/post/2"),
      reply(3, "https://bsky.app.other.example/1"),
      reply(4, "https://other.example/?u=https://bsky.app/"),
    ]);

    const { body } = await call(conversationsController.apiMentions, { target });
    const own = body.children.filter((child) => child.is_owner);

    assert.deepEqual(own.map(({ url }) => url.at(-1)).sort(), ["1", "2"]);
    assert.equal(own[0].author.url, "https://website.example");
    assert.equal(new Set(own.map((child) => child["wm-id"])).size, 2);
  });

  it("Says which accounts are the owner’s", async () => {
    const { body } = await call(conversationsController.apiMentions, { target });

    assert.deepEqual(body.owner_urls, [
      "https://website.example",
      "https://bsky.app/profile/me.example",
      "https://mastodon.example/@me",
    ]);
  });

  it("Gives its status, without secrets", async () => {
    const { body } = await call(conversationsController.apiStatus);

    assert.equal(body.mastodon.enabled, true);
    assert.equal(body.bluesky.enabled, true);
    assert.equal(body.activitypub.enabled, true);
    assert.equal(body.totalItems, 4);
    assert.doesNotMatch(JSON.stringify(body), /accessToken|password/);
  });

  it("Counts what it has for the dashboard", async () => {
    const { body } = await call(conversationsController.dashboard);

    assert.equal(body.totalItems, 4);
    assert.equal(body.typeCounts.like, 2);
    assert.equal(body.typeCounts.reply, 1);
    assert.equal(body.channelCounts.mastodon_api, 3);
    assert.equal(body.recentItems[0].type, "repost");
    assert.equal(body.config.mastodonEnabled, true);
  });

  it("Is unavailable without a database", async () => {
    Indiekit.collections = new Map();
    const { code } = await call(conversationsController.apiMentions);
    assert.equal(code, 503);
  });
});

describe("Endpoint", () => {
  it("Declares an index that MongoDB may already have", async () => {
    const [{ key, ...options }] = Indiekit.declared.conversation_items;
    const collection = Indiekit.collections.get("conversation_items");

    await collection.createIndex(
      { canonical_url: 1, platform_id: 1 },
      { unique: true, name: "dedup_index" },
    );
    await collection.createIndex(key, options);
  });
});
