import { MongoClient } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server";

/**
 * Open databases to test with: MongoDB, and any adapter for Indiekit’s
 * Collection API given in `TEST_ADAPTER` (a path to a module that exports
 * `open()`), as `@indiekit/adapter-sqlite` isn’t published yet
 * @returns {Promise<{database: object, close: Function}>} Database
 */
export const openDatabase = async () => {
  if (process.env.TEST_ADAPTER) {
    const { open } = await import(process.env.TEST_ADAPTER);
    return open();
  }

  const server = await MongoMemoryServer.create();
  const client = await MongoClient.connect(server.getUri());
  return {
    database: client.db("test"),
    async close() {
      await client.close();
      await server.stop();
    },
  };
};

const names = [
  "ap_activities",
  "ap_followers",
  "conversation_items",
  "conversation_state",
  "nodeinfo_cache",
  "posts",
];

/**
 * Get an Indiekit instance, with nothing stored
 * @param {object} database - Database
 * @param {object[]} [syndicationTargets] - Syndicators
 * @returns {Promise<object>} Indiekit instance
 */
export const getIndiekit = async (database, syndicationTargets = []) => {
  const collections = new Map(
    names.map((name) => [name, database.collection(name)]),
  );
  for (const collection of collections.values()) await collection.deleteMany({});

  return {
    database,
    collections,
    config: { application: {} },
    publication: { me: "https://website.example/", syndicationTargets },
  };
};

/**
 * Answer requests with given responses
 * @param {import("node:test").TestContext} t - Test
 * @param {Function} answer - Get a response body or status, given a URL
 * @returns {URL[]} Addresses requested
 */
export const mockFetch = (t, answer) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    requests.push(url);
    const body = answer(url, options);
    return typeof body === "number"
      ? new Response("", { status: body })
      : Response.json(body);
  });
  return requests;
};
