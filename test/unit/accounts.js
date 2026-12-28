import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { getBluesky, getMastodon } from "../../lib/accounts.js";

const variables = [
  "MASTODON_ACCESS_TOKEN",
  "MASTODON_INSTANCE",
  "MASTODON_URL",
  "MASTODON_USER",
  "BLUESKY_HANDLE",
  "BLUESKY_IDENTIFIER",
  "BLUESKY_PASSWORD",
];
for (const name of variables) delete process.env[name];

const indiekit = (...syndicationTargets) => ({
  publication: { syndicationTargets },
});
const mastodon = {
  name: "Mastodon syndicator",
  options: { url: "https://a.example/", accessToken: "a", user: "@jane" },
};
const bluesky = {
  name: "Bluesky syndicator",
  options: {
    handle: "@Jane.example",
    password: "b",
    serviceUrl: "https://pds.example/",
  },
};

describe("Accounts", () => {
  afterEach(() => {
    for (const name of variables) delete process.env[name];
  });

  it("Uses accounts set for syndicators", () => {
    const Indiekit = indiekit({ name: "Other" }, mastodon, bluesky);

    assert.deepEqual(getMastodon(Indiekit), {
      url: "https://a.example",
      accessToken: "a",
      user: "jane",
    });
    assert.deepEqual(getBluesky(Indiekit), {
      handle: "jane.example",
      password: "b",
      serviceUrl: "https://pds.example",
    });
  });

  it("Prefers environment variables, then its own options", () => {
    const Indiekit = indiekit(mastodon, bluesky);
    process.env.MASTODON_ACCESS_TOKEN = "env";
    process.env.MASTODON_INSTANCE = "https://env.example";
    process.env.BLUESKY_IDENTIFIER = "env.example";
    process.env.BLUESKY_PASSWORD = "env";

    assert.equal(getMastodon(Indiekit).url, "https://env.example");
    assert.equal(getMastodon(Indiekit).accessToken, "env");
    assert.equal(getBluesky(Indiekit).handle, "env.example");
    assert.equal(getBluesky(Indiekit).serviceUrl, "https://bsky.social");

    const options = {
      mastodon: { url: "https://o.example", accessToken: "o" },
      bluesky: { handle: "o.example", password: "o" },
    };
    assert.equal(getMastodon(Indiekit, options).accessToken, "o");
    assert.equal(getBluesky(Indiekit, options).password, "o");
  });

  it("Never sends a token to another server", () => {
    // Read by the syndicator too, whose server is the one it is for
    process.env.MASTODON_ACCESS_TOKEN = "env";

    assert.deepEqual(getMastodon(indiekit(mastodon)), {
      url: "https://a.example",
      accessToken: "a",
      user: "jane",
    });
  });

  it("Has no account if nothing is set", () => {
    const unset = { ...mastodon, options: { url: "https://a.example" } };

    assert.equal(getMastodon(indiekit(unset)), undefined);
    assert.equal(getMastodon({ publication: {} }), undefined);
    assert.equal(getBluesky(indiekit()), undefined);
  });
});
