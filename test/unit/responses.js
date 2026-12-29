import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { conversationsController } from "../../lib/controllers/conversations.js";
import { accountKey, postKey } from "../../lib/responses/identity.js";
import { upsertConversationItem } from "../../lib/storage/conversation-items.js";
import { getIndiekit, openDatabase } from "../helpers/indiekit.js";

const site = "https://website.example";
const note = `${site}/notes/1`;

let database;
let close;
let Indiekit;

const call = async (controller, { query = {}, body = {}, publicOptions = {} } = {}) => {
  const response = {
    code: 200,
    set() {},
    status(code) {
      this.code = code;
      return this;
    },
    json(value) {
      this.body = value;
    },
    redirect(url) {
      this.location = url;
    },
    render(view, value) {
      this.body = value;
    },
  };
  const application = {
    collections: Indiekit.collections,
    conversations: {
      mountPath: "/conversations",
      getAccounts: () => ({
        mastodon: { url: "https://mastodon.example", user: "me" },
        bluesky: { handle: "me.example" },
      }),
      ...publicOptions,
    },
  };
  await controller(
    { query, body, app: { locals: { application, publication: Indiekit.publication } } },
    response,
  );
  return response;
};
const responses = async (query, publicOptions) =>
  (await call(conversationsController.apiResponses, { query, publicOptions })).body.children;
const mentions = async (query) =>
  (await call(conversationsController.apiMentions, { query })).body.children;
const add = (name, ...documents) => Indiekit.collections.get(name).insertMany(documents);

let id = 0;
/** Something endpoint-conversations collected */
const item = (type, author, extra = {}) => ({
  canonical_url: note,
  platform_id: `mastodon:${++id}`,
  source: "mastodon",
  channel: "mastodon_api",
  type,
  author: { name: author.split("/").at(-1), url: author, photo: null },
  // Mastodon’s notification of a like has the address of the liked post
  url: type === "reply" ? `${author}/${id}` : "https://mastodon.example/@me/1",
  content: type === "reply" ? `<p>Reply ${id}</p>` : null,
  created_at: "2026-02-01T00:00:00.000Z",
  received_at: "2026-02-01T00:00:00.000Z",
  ...extra,
});
/** Something endpoint-webmention-io stored */
const webmention = (property, author, extra = {}) => ({
  wmId: ++id,
  wmReceived: "2026-02-02T00:00:00.000Z",
  published: "2026-02-02T00:00:00.000Z",
  wmProperty: property,
  wmTarget: `${note}/`,
  authorName: "From webmention.io",
  authorUrl: author,
  authorPhoto: "https://photos.example/1.jpg",
  sourceUrl: `${author}/${id}`,
  contentHtml: "<p>Hello</p>",
  contentText: "Hello",
  hidden: false,
  ...extra,
});
const jane = "https://mastodon.example/@jane";
const spam = "https://spam.example/@bot";

before(async () => {
  ({ database, close } = await openDatabase());
});
after(() => close());
beforeEach(async () => {
  Indiekit = await getIndiekit(database);
  for (const name of ["webmentions", "webmentionBlocklist", "webmentionBlockedAuthors"]) {
    Indiekit.collections.set(name, database.collection(name));
    await database.collection(name).deleteMany({});
  }
});

describe("Identity", () => {
  it("Knows an account by any of its addresses", () => {
    for (const [a, b] of [
      ["https://mastodon.example/@Jane", "https://mastodon.example/users/jane/"],
      ["https://mastodon.example/@jane", "https://other.example/@jane@mastodon.example"],
      ["https://bsky.app/profile/Jane.example", "https://bsky.app/profile/jane.example/"],
    ]) assert.equal(accountKey(a), accountKey(b), `${a} ${b}`);

    for (const [a, b] of [
      ["https://mastodon.example/@jane", "https://other.example/@jane"],
      ["https://jane.example/", "https://jane.example/blog"],
    ]) assert.notEqual(accountKey(a), accountKey(b), `${a} ${b}`);
    assert.equal(accountKey(undefined), "");
  });

  it("Knows a post by any of its addresses", () => {
    for (const [a, b] of [
      ["https://bsky.app/profile/jane.example/post/3kabc", "https://bsky.app/profile/did:plc:x/post/3kabc"],
      ["https://mastodon.example/@jane/123", "https://mastodon.example/users/jane/statuses/123"],
      ["https://jane.example/1/", "https://jane.example/1"],
    ]) assert.equal(postKey(a), postKey(b), `${a} ${b}`);

    // The same number on another server is another post
    assert.notEqual(postKey("https://a.example/@jane/123"), postKey("https://b.example/@jane/123"));
  });
});

describe("Responses", () => {
  it("Counts a link to a heading as a link to the post, once", async () => {
    const url = "https://jane.example/links";
    await add("webmentions",
      webmention("mention-of", "https://jane.example", { sourceUrl: url, wmTarget: `${note}/#one` }),
      webmention("mention-of", "https://jane.example", { sourceUrl: url, wmTarget: `${note}/#two` }));
    for (const target of [note, `${note}/`, undefined]) {
      const children = await responses({ target });
      assert.deepEqual(children.map((child) => child["wm-target"]), [note]);
    }
  });

  it("Has what either plug-in has, newest first", async () => {
    await add("conversation_items", item("reply", jane));
    await add("webmentions", webmention("in-reply-to", "https://blog.example"));

    const children = await responses();
    assert.deepEqual(children.map(({ author }) => author.url), ["https://blog.example", jane]);
    assert.equal((await responses({ target: note })).length, 2, "with or without a slash");
    assert.equal((await responses({ target: `${site}/notes/2` })).length, 0);
    assert.equal((await responses({ "per-page": "1", page: "1" }))[0].author.url, jane);
  });

  it("Works without endpoint-webmention-io", async () => {
    for (const name of ["webmentions", "webmentionBlocklist", "webmentionBlockedAuthors"]) Indiekit.collections.delete(name);
    await add("conversation_items", item("like", jane));
    assert.equal((await responses()).length, 1);
  });

  it("Shows a like once, whichever way it arrived, and links to the person", async () => {
    await add("conversation_items", item("like", "https://mastodon.example/users/jane"), item("like", "https://mastodon.example/@joe"));
    await add("webmentions", webmention("like-of", jane), webmention("repost-of", jane));

    const children = await responses();
    assert.deepEqual(children.map((child) => `${child["wm-property"]} ${child.url}`).sort(), [
      "like-of https://mastodon.example/@joe",
      "like-of https://mastodon.example/users/jane",
      `repost-of ${jane}/${id}`,
    ]);
    const like = children.find(({ url }) => url.endsWith("/users/jane"));
    assert.equal(like.platform, "mastodon");
    assert.equal(like.author.photo, "https://photos.example/1.jpg", "filled in from the other");
  });

  it("Keeps every reply of a person, and shows each once", async () => {
    await add("conversation_items",
      item("reply", jane, { url: `${jane}/501`, platform_id: "mastodon:n1" }),
      item("reply", jane, { url: `${jane}/502`, platform_id: "mastodon:n2" }),
      // The same post, received by the ActivityPub endpoint as well
      item("reply", "https://mastodon.example/users/jane", { url: "https://mastodon.example/users/jane/statuses/502", platform_id: "activitypub:x" }));
    await add("webmentions",
      webmention("mention-of", jane, { sourceUrl: `${jane}/501` }),
      webmention("in-reply-to", jane, { sourceUrl: `${jane}/503` }));

    assert.deepEqual((await responses()).map(({ url }) => postKey(url).split("/").at(-1)).sort(), ["501", "502", "503"]);
  });

  it("Gives text without HTML codes, and HTML that is safe", async () => {
    await add("conversation_items",
      item("reply", jane, { content: "<p>Fish &amp; chips</p><p>Yes &lt;3</p><script>x</script>" }),
      item("reply", "https://bsky.app/profile/joe.example", { source: "bluesky", content: "I <3 this & that", url: "https://bsky.app/profile/joe.example/post/1" }));

    const texts = (await responses()).map(({ content }) => content.text).sort();
    assert.deepEqual(texts, ["Fish & chips Yes <3", "I <3 this & that"]);
    assert.ok(!JSON.stringify(await responses()).includes("<script"));
  });

  it("Matches old addresses of a post with the option for it", async () => {
    await add("conversation_items", item("like", jane));
    await add("webmentions", webmention("like-of", jane, { wmTarget: `${site}/old/notes-1/` }));
    const canonicalUrl = (url) => url.replace("/old/notes-1", "/notes/1");

    assert.equal((await responses()).length, 2);
    const children = await responses({ target: note }, { canonicalUrl });
    assert.equal(children.length, 1);
    assert.equal(children[0]["wm-target"], note);
  });

  it("Puts the owner’s replies with what they answer, and leaves out their copies", async () => {
    await add("conversation_items", item("reply", jane, { url: `${jane}/601` }));
    await add("webmentions",
      webmention("in-reply-to", "https://blog.example", { sourceUrl: "https://blog.example/a" }),
      // Bridgy sends back the copy of the owner’s reply
      webmention("in-reply-to", "https://bsky.app/profile/me.example", { sourceUrl: "https://bsky.app/profile/did:plc:me/post/copy" }),
      // Written there, not with Indiekit: part of the conversation
      webmention("in-reply-to", "https://bsky.app/profile/me.example", { sourceUrl: "https://bsky.app/profile/me.example/post/native" }),
      webmention("like-of", "https://bsky.app/profile/me.example"));
    const reply = (slug, inReplyTo, extra) => ({ properties: { url: `${site}/replies/${slug}`, "in-reply-to": inReplyTo, published: "2026-02-03T00:00:00.000Z", content: { html: "<p>Thanks</p>", text: "Thanks" }, ...extra } });
    await add("posts",
      reply("to-jane", "https://mastodon.example/users/jane/statuses/601", { syndication: ["https://bsky.app/profile/me.example/post/copy"] }),
      reply("to-blog", "https://blog.example/a/"),
      reply("draft", "https://blog.example/a", { "post-status": "draft" }),
      reply("deleted", "https://blog.example/a", { deleted: "2026-02-04T00:00:00.000Z" }),
      reply("elsewhere", "https://unknown.example/1"));

    const children = await responses({ target: note });
    const own = children.filter((child) => child.is_owner);
    assert.deepEqual(own.map(({ url }) => url.split("/").at(-1)).sort(), ["native", "to-blog", "to-jane"]);
    const toJane = own.find(({ url }) => url.endsWith("to-jane"));
    assert.equal(toJane.parent_url, `${jane}/601`, "the address its parent has in the answer");
    assert.equal(toJane["wm-target"], note);
    assert.ok(!children.some((child) => child["wm-property"] === "like-of"), "the owner’s own like");
  });
});

describe("Moderation", () => {
  const authors = async (list) => (await list).map(({ author }) => author.url).sort();

  it("Hides blocked people and domains, whatever address they use, in both answers", async () => {
    await add("conversation_items", item("reply", jane), item("reply", "https://mastodon.example/users/troll"), item("repost", spam));
    await add("webmentions", webmention("in-reply-to", "https://mastodon.example/@troll"));
    await add("webmentionBlockedAuthors", { url: "https://mastodon.example/@troll", blockedAt: "2026-01-01T00:00:00.000Z" });
    await add("webmentionBlocklist", { domain: "spam.example", status: "blocked", reason: "spam", blockedAt: "2026-01-01T00:00:00.000Z" });

    assert.deepEqual(await authors(responses()), [jane]);
    assert.deepEqual(await authors(mentions()), [jane]);

    await Indiekit.collections.get("webmentionBlocklist").deleteMany({});
    assert.deepEqual(await authors(responses()), [jane, spam], "unblocking brings back what was hidden");
  });

  it("Hides the copy of a webmention that was hidden by itself", async () => {
    await add("conversation_items", item("reply", jane, { url: `${jane}/701` }), item("reply", jane, { url: `${jane}/702` }), item("like", jane));
    await add("webmentions", webmention("in-reply-to", jane, { sourceUrl: `${jane}/701`, hidden: true, hiddenReason: "manual" }));

    assert.deepEqual((await responses()).map(({ url }) => url).sort(), [jane, `${jane}/702`]);
    assert.equal((await mentions({ "wm-property": "in-reply-to" })).length, 1);
  });

  it("Holds what a quarantined domain sent since, and keeps what came before", async () => {
    await add("conversation_items",
      item("reply", spam, { url: `${spam}/1`, received_at: "2026-01-01T00:00:00.000Z" }),
      item("reply", spam, { url: `${spam}/2`, received_at: "2026-03-01T00:00:00.000Z" }));
    await add("webmentionBlocklist", { domain: "spam.example", status: "quarantined", reason: "unsure", blockedAt: "2026-02-01T00:00:00.000Z" });

    assert.deepEqual((await responses()).map(({ url }) => url), [`${spam}/1`]);
  });

  it("Deletes what a domain removed for privacy sent, and stores no more", async () => {
    await add("conversation_items", item("reply", spam), item("reply", jane));
    await add("webmentionBlocklist", { domain: "spam.example", reason: "privacy", status: "blocked", blockedAt: "2026-02-01T00:00:00.000Z" });
    const { deleteRemoved } = await import("../../lib/responses/moderation.js");

    assert.deepEqual(await authors(responses()), [jane], "hidden at once");
    await upsertConversationItem({ collections: Indiekit.collections }, item("reply", spam));
    await deleteRemoved({ collections: Indiekit.collections });
    const stored = await Indiekit.collections.get("conversation_items").find({}).toArray();
    assert.deepEqual(stored.map(({ author }) => author.url), [jane]);
  });

  it("Fills each page after moderation, so that a short page is the last one", async () => {
    await add("conversation_items",
      ...[1, 2, 3].map((day) => item("reply", spam, { received_at: `2026-03-0${day}T00:00:00.000Z` })),
      ...[1, 2, 3].map((day) => item("reply", jane, { received_at: `2026-02-0${day}T00:00:00.000Z` })));
    await add("webmentionBlocklist", { domain: "spam.example", status: "blocked", blockedAt: "2026-01-01T00:00:00.000Z" });

    assert.equal((await mentions({ "per-page": "2" })).length, 2);
    assert.equal((await mentions({ "per-page": "2", page: "1" })).length, 1);
  });

  it("Can be done from the plug-in’s own page", async () => {
    const one = item("reply", jane, { url: `${jane}/801` });
    await add("conversation_items", one, item("like", "https://mastodon.example/users/troll"));
    await add("webmentions",
      webmention("in-reply-to", jane, { sourceUrl: `${jane}/801` }),
      webmention("in-reply-to", "https://mastodon.example/@troll"));
    const { hide, block, unblock, dashboard } = conversationsController;
    const { canonical_url, platform_id } = one;

    await call(hide, { body: { canonical_url, platform_id, hidden: "true" } });
    assert.equal((await responses({ "wm-property": "in-reply-to" })).length, 1, "with its copy in webmention-io");
    await call(hide, { body: { canonical_url, platform_id, hidden: "" } });
    assert.equal((await responses({ "wm-property": "in-reply-to" })).length, 2);

    await call(block, { body: { url: "https://mastodon.example/users/troll" } });
    assert.deepEqual(await authors(responses()), [jane]);
    const { body } = await call(dashboard);
    assert.deepEqual(body.blockedAuthors.map(({ url }) => url), ["https://mastodon.example/users/troll"]);
    assert.deepEqual(Object.fromEntries(body.recentItems.map(({ type, moderated }) => [type, moderated])), { reply: undefined, like: "blocked" });

    await call(unblock, { body: { url: "https://mastodon.example/users/troll" } });
    assert.equal((await responses()).length, 3);
    assert.equal((await call(block, { body: { url: "javascript:alert(1)" } })).code, 400);
  });
});
