import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { runPollCycle } from "../../lib/polling/scheduler.js";
import { getIndiekit, mockFetch, openDatabase } from "../helpers/indiekit.js";

for (const name of Object.keys(process.env)) {
  if (/^(MASTODON|BLUESKY)_/.test(name)) delete process.env[name];
}

const targets = {
  mastodon: {
    name: "Mastodon syndicator",
    options: { url: "https://mastodon.example", accessToken: "t", user: "me" },
  },
  bluesky: {
    name: "Bluesky syndicator",
    options: { handle: "me.example", password: "p" },
  },
};

const post = {
  properties: {
    url: "https://website.example/notes/1",
    syndication: [
      "https://mastodon.example/@me/100",
      "https://bsky.app/profile/did:plc:me/post/1",
    ],
  },
};

const notification = (id, type = "favourite", status = {}) => ({
  id: String(id),
  type,
  created_at: "2026-12-28T00:00:00.000Z",
  account: {
    username: "jane",
    url: "https://mastodon.example/@jane",
    avatar: "https://mastodon.example/jane.jpg",
  },
  status: {
    id: `s${id}`,
    url: "https://mastodon.example/@me/100",
    visibility: "public",
    ...status,
  },
});

let database;
let close;
let Indiekit;

const items = () => Indiekit.collections.get("conversation_items");
const state = () =>
  Indiekit.collections.get("conversation_state").findOne({ _id: "poll_cursors" });
const setUp = async (...syndicators) => {
  Indiekit = await getIndiekit(database, syndicators);
  await Indiekit.collections.get("posts").insertOne(structuredClone(post));
};

before(async () => {
  ({ database, close } = await openDatabase());
});
after(() => close());

describe("Poll Mastodon", () => {
  beforeEach(() => setUp(targets.mastodon));

  it("Collects reactions, using the syndicator’s account", async (t) => {
    const requests = mockFetch(t, () => [
      notification(2),
      notification(1, "favourite", { url: "https://mastodon.example/@me/9" }),
    ]);

    await runPollCycle(Indiekit, {});
    await runPollCycle(Indiekit, {});

    const [item, ...others] = await items().find({}).toArray();
    assert.equal(others.length, 0);
    assert.equal(item.canonical_url, "https://website.example/notes/1");
    assert.equal(item.type, "like");
    assert.ok(item.received_at);
    assert.equal((await state()).mastodon_since_id, "2");
    assert.equal(requests[0].host, "mastodon.example");
    assert.equal(requests[1].searchParams.get("min_id"), "2");
  });

  it("Misses nothing after a long pause", async (t) => {
    await Indiekit.collections
      .get("conversation_state")
      .insertOne({ _id: "poll_cursors", mastodon_since_id: "1000" });
    // 450 have arrived since. As Mastodon does, give the newest after
    // `since_id`, and the next after `min_id`
    const all = Array.from({ length: 450 }, (_, index) => 1450 - index);
    mockFetch(t, ({ searchParams }) => {
      const minId = Number(searchParams.get("min_id"));
      const sinceId = Number(searchParams.get("since_id"));
      const maxId = Number(searchParams.get("max_id")) || Infinity;
      const ids = all.filter((id) => id > (minId || sinceId) && id < maxId);
      return (minId ? ids.slice(-40) : ids.slice(0, 40)).map((id) =>
        notification(id),
      );
    });

    for (let index = 0; index < 3; index++) await runPollCycle(Indiekit, {});

    assert.equal(await items().countDocuments({}), 450);
    assert.equal((await state()).mastodon_since_id, "1450");
  });

  it("Finds the post replied to, however far up the thread", async (t) => {
    mockFetch(t, ({ pathname }) =>
      pathname.endsWith("/context")
        ? {
            ancestors: [
              { url: "https://mastodon.example/@me/100" },
              { url: "https://other.example/@joe/1" },
            ],
          }
        : [
            notification(3, "mention", {
              url: "https://mastodon.example/@jane/3",
              in_reply_to_id: "9",
              content: "<p>Yes</p>",
            }),
          ],
    );

    await runPollCycle(Indiekit, {});

    const item = await items().findOne({});
    assert.equal(item.type, "reply");
    assert.equal(item.canonical_url, "https://website.example/notes/1");
  });

  it("Keeps its place if a thread can’t be read for now", async (t) => {
    let status = 503;
    const mention = notification(3, "mention", { in_reply_to_id: "9" });
    mockFetch(t, ({ pathname }) =>
      pathname.endsWith("/context") ? status : [mention],
    );

    await runPollCycle(Indiekit, {});
    assert.equal((await state()).mastodon_since_id, undefined);
    assert.match((await state()).mastodon_last_error, /503/);

    // Token that can’t read posts
    status = 403;
    await runPollCycle(Indiekit, {});
    assert.equal((await state()).mastodon_since_id, undefined);

    // Deleted since
    status = 404;
    await runPollCycle(Indiekit, {});
    assert.equal((await state()).mastodon_since_id, "3");
    assert.equal((await state()).mastodon_last_error, null);
  });

  it("Leaves out replies that aren’t public", async (t) => {
    mockFetch(t, ({ pathname }) =>
      pathname.endsWith("/context")
        ? { ancestors: [{ url: "https://mastodon.example/@me/100" }] }
        : [
            notification(3, "mention", {
              in_reply_to_id: "9",
              visibility: "private",
            }),
          ],
    );

    await runPollCycle(Indiekit, {});

    assert.equal(await items().countDocuments({}), 0);
  });

  it("Says when it is rate limited", async (t) => {
    mockFetch(t, () => 429);
    assert.equal(await runPollCycle(Indiekit, {}), true);
  });
});

describe("Poll Bluesky", () => {
  beforeEach(() => setUp(targets.bluesky));

  const uri = (did, id) => `at://did:plc:${did}/app.bsky.feed.post/${id}`;
  const like = (minute, handle = "jane.example") => ({
    uri: `at://did:plc:jane/app.bsky.feed.like/${minute}`,
    reason: "like",
    author: { handle },
    record: { subject: { uri: uri("me", 1) } },
    indexedAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
  });
  const answer = (list) => (url) => {
    if (url.pathname.endsWith("createSession")) return { accessJwt: "a" };
    const start = Number(url.searchParams.get("cursor"));
    return {
      notifications: list.slice(start, start + 50),
      cursor: start + 50 < list.length ? String(start + 50) : undefined,
    };
  };

  it("Collects reactions, except its own", async (t) => {
    mockFetch(t, answer([like(2, "me.example"), like(1)]));

    await runPollCycle(Indiekit, {});

    assert.equal(await items().countDocuments({}), 1);
  });

  it("Finds the post replied to, however far up the thread", async (t) => {
    mockFetch(
      t,
      answer([
        {
          uri: uri("jane", 5),
          reason: "reply",
          author: { handle: "jane.example" },
          record: {
            text: "Yes",
            reply: {
              parent: { uri: uri("joe", 4) },
              root: { uri: uri("me", 1) },
            },
          },
          indexedAt: "2026-01-01T00:00:00.000Z",
        },
      ]),
    );

    await runPollCycle(Indiekit, {});

    const item = await items().findOne({});
    assert.equal(item.canonical_url, "https://website.example/notes/1");
    assert.equal(item.url, "https://bsky.app/profile/jane.example/post/5");
  });

  it("Misses nothing after a long pause", async (t) => {
    const list = [like(0)];
    const requests = mockFetch(t, (url) => answer(list)(url));
    await runPollCycle(Indiekit, {});

    for (let minute = 1; minute <= 170; minute++) list.unshift(like(minute));
    await runPollCycle(Indiekit, {});
    assert.equal(await items().countDocuments({}), 171);

    // Nothing new, so doesn’t look further than it needs to
    const { length } = requests;
    await runPollCycle(Indiekit, {});
    assert.equal(requests.length, length + 1);
  });
});

describe("Poll ActivityPub", () => {
  beforeEach(() => setUp());

  const reply = (id, targetUrl, properties) => ({
    direction: "inbound",
    type: "Reply",
    actorUrl: `https://social.example/users/${id}`,
    objectUrl: `https://social.example/notes/${id}`,
    targetUrl,
    content: "<p>Hello</p>",
    receivedAt: `2026-01-01T00:00:0${id}.000Z`,
    ...properties,
  });

  it("Collects replies to its posts, and replies to those", async (t) => {
    mockFetch(t, () => 404);
    await Indiekit.collections.get("ap_activities").insertMany([
      reply(1, "https://website.example/notes/1", { visibility: "public" }),
      reply(2, "https://social.example/notes/1"),
      reply(3, "https://social.example/notes/unknown"),
      reply(4, "https://website.example.evil.example/notes/1"),
      reply(5, "https://website.example/notes/1", { visibility: "private" }),
    ]);

    await runPollCycle(Indiekit, {});

    const stored = await items().find({}).sort({ created_at: 1 }).toArray();
    assert.deepEqual(
      stored.map(({ url, canonical_url }) => [url, canonical_url]),
      [
        ["https://social.example/notes/1", "https://website.example/notes/1"],
        ["https://social.example/notes/2", "https://website.example/notes/1"],
      ],
    );
  });

  it("Does nothing without a database", async () => {
    assert.equal(await runPollCycle({ database: false }, {}), false);
  });
});

describe("Items stored by earlier versions", () => {
  beforeEach(() => setUp());

  it("Are brought up to date, once", async (t) => {
    mockFetch(t, ({ pathname }) =>
      pathname === "/.well-known/nodeinfo"
        ? { links: [{ rel: "nodeinfo/2.0", href: "https://p.example/n" }] }
        : pathname === "/n"
          ? { software: { name: "Pleroma" } }
          : { icon: { url: "https://p.example/jane.jpg" } },
    );
    const item = (platform_id, slash = "", properties) => ({
      canonical_url: `https://website.example/notes/1${slash}`,
      platform_id,
      source: "mastodon",
      author: { url: "https://p.example/jane", photo: "x" },
      ...properties,
    });
    await items().insertMany([
      item("mastodon:1"),
      item("mastodon:1", "/"),
      item("bluesky:2", "/"),
      item("activitypub:3", "", {
        source: "activitypub",
        author: { url: "https://p.example/jane", photo: "" },
      }),
      item("webmention:4", "", { bridgy_url: "https://brid.gy/like/mastodon/1" }),
    ]);

    await runPollCycle(Indiekit, {});

    const stored = await items().find({}).sort({ platform_id: 1 }).toArray();
    assert.deepEqual(
      stored.map(({ platform_id, channel, source, author, canonical_url }) => [
        platform_id,
        channel,
        source,
        author.photo,
        canonical_url,
      ]),
      [
        ["activitypub:3", "activitypub_inbox", "pleroma", "https://p.example/jane.jpg"],
        ["bluesky:2", "bluesky_api", "mastodon", "x"],
        ["mastodon:1", "mastodon_api", "mastodon", "x"],
        ["webmention:4", "webhook", "mastodon", "x"],
      ].map((row) => [...row, "https://website.example/notes/1"]),
    );
    const {
      canonical_url_normalized: url,
      avatar_backfill_complete: avatar,
      platform_backfill_complete: platform,
      channel_backfill_complete: channel,
    } = await state();
    assert.deepEqual([url, avatar, platform, channel], [true, true, true, true]);
  });
});
