import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";

import { fetchMastodonNotifications } from "../../lib/notifications/mastodon.js";

describe("Mastodon", () => {
  afterEach(() => mock.restoreAll());

  it("Leaves out replies that aren’t public", async () => {
    const notification = (id, type, visibility) => ({
      id,
      type,
      created_at: "2026-12-28T00:00:00.000Z",
      account: { username: "jane", url: "https://mastodon.example/@jane" },
      status: { url: `https://mastodon.example/@jane/${id}`, visibility },
    });
    mock.method(globalThis, "fetch", async () =>
      Response.json([
        notification("5", "mention", "public"),
        notification("4", "mention", "unlisted"),
        notification("3", "mention", "private"),
        notification("2", "mention", "direct"),
        notification("1", "favourite", "public"),
        { ...notification("0", "favourite"), status: null },
      ]),
    );

    const items = await fetchMastodonNotifications({
      url: "https://mastodon.example",
      accessToken: "token",
    });

    // The newest is kept whatever it is, as the next request starts from it
    assert.deepEqual(
      items.map(({ raw_id, isPrivate }) => [raw_id, isPrivate]),
      [["5", false], ["4", false], ["3", true], ["2", true], ["1", false], ["0", false]],
    );
  });
});
