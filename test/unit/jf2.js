import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { conversationItemToJf2 } from "../../lib/transforms/jf2.js";

const jf2 = (item) => conversationItemToJf2({ type: "reply", ...item });

describe("JF2", () => {
  it("Removes unsafe HTML, and keeps the rest", () => {
    const content =
      '<p>Hello <a href="https://a.example">you</a></p><img src=x onerror=alert(1)><script>alert(2)</script><a href="javascript:alert(3)">x</a>';

    for (const value of [content, { html: content }]) {
      const { html } = jf2({ content: value }).content;
      assert.match(html, /<p>Hello <a href="https:\/\/a\.example">you<\/a><\/p>/);
      assert.doesNotMatch(html, /onerror|script|alert\([12]\)/);
    }
  });

  it("Keeps plain text as it is", () => {
    assert.deepEqual(jf2({ content: "Fish & chips" }).content, {
      text: "Fish & chips",
    });
  });

  it("Only links to web addresses", () => {
    const { url, author } = jf2({
      url: "javascript:alert(1)",
      author: {
        name: "Jane",
        url: "javascript:alert(2)",
        photo: "data:text/html,x",
      },
    });
    assert.deepEqual([url, author.url, author.photo], ["", "", ""]);

    const safe = jf2({
      url: "https://a.example/1",
      author: { url: "https://a.example", photo: "http://a.example/p.jpg" },
    });
    assert.equal(safe.url, "https://a.example/1");
    assert.equal(safe.author.url, "https://a.example");
    assert.equal(safe.author.photo, "http://a.example/p.jpg");
  });
});
