import assert from "node:assert/strict";
import { describe, it } from "node:test";

import ConversationsEndpoint from "../../index.js";
import { conversationsController } from "../../lib/controllers/conversations.js";

const paths = (router) =>
  router.stack.map(({ route }) => route?.path).filter(Boolean);

const ingest = async (scope) => {
  const stored = [];
  const collection = {
    findOneAndUpdate: async (filter, update) => stored.push(update.$set),
  };
  const response = {
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
    },
  };
  await conversationsController.ingest(
    {
      app: {
        locals: {
          application: {
            url: "https://website.example",
            collections: new Map([["conversation_items", collection]]),
          },
        },
      },
      session: { scope },
      body: {
        source: "https://jane.example/1",
        target: "https://website.example/notes/1",
      },
    },
    response,
  );
  return { code: response.code, stored: stored.length };
};

describe("Ingest", () => {
  it("Is only offered to authenticated requests", () => {
    const endpoint = new ConversationsEndpoint();

    assert.ok(paths(endpoint.routes).includes("/ingest"));
    assert.ok(!paths(endpoint.routesPublic).includes("/ingest"));
  });

  it("Stores an interaction if allowed to create", async () => {
    assert.deepEqual(await ingest("create update"), { code: 202, stored: 1 });
  });

  it("Refuses a token that can’t create", async () => {
    assert.deepEqual(await ingest("media"), { code: 403, stored: 0 });
    assert.deepEqual(await ingest("draft"), { code: 403, stored: 0 });
    assert.deepEqual(await ingest(), { code: 403, stored: 0 });
  });
});
