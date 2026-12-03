const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const script = readFileSync(path.join(__dirname, "..", "x-post.js"), "utf8");
const postId = "1987654321098765432";
const otherId = "1987654321098765433";
const quoteId = "1987654321098765434";
const postUrl = `https://x.com/northwind/status/${postId}`;
const date = "2025-11-05T01:20:00.000Z";

function browser(t, html = "", url = postUrl) {
  const dom = new JSDOM(`<!doctype html>${html}`, { url, runScripts: "outside-only" });
  t.after(() => dom.window.close());
  dom.window.eval(script);
  return dom.window;
}

function timestamp(id, user) {
  return `<a href="/${user}/status/${id}"><time datetime="${date}">Nov 5</time></a>`;
}

function legacyPost(id, user, text, others = "") {
  return `<article data-testid="tweet"><div data-testid="User-Name"><a href="/${user}">${user}</a></div>
    ${timestamp(id, user)}<div data-testid="tweetText">${text}</div>${others}</article>`;
}

const json = (value) => JSON.parse(JSON.stringify(value));

test("derives the same exact string ID from X and legacy Twitter post links", (t) => {
  const x = browser(t).LeafMoorX;
  for (const url of [
    postUrl,
    `https://twitter.com/northwind/status/${postId}?s=20&ref_src=twsrc%5Etfw`,
    `https://www.x.com/i/status/${postId}/video/1`,
    `https://mobile.twitter.com/i/web/status/${postId}/photo/2#detail`
  ]) assert.equal(x.id(url), postId);
  for (const bad of [
    `https://x.com.evil.test/northwind/status/${postId}`,
    `https://not-x.com/northwind/status/${postId}`,
    `https://@x.com/northwind/status/${postId}`,
    `http://twitter.com:8080/northwind/status/${postId}`,
    `https://x.com/northwind/status/${postId}/quotes`,
    `https://x.com/i/communities/${postId}`,
    "https://x.com/search?q=status"
  ]) assert.equal(x.id(bad), "");
});

test("reads an exact legacy post, keeps the quote separate and excludes unrelated or hidden text", (t) => {
  const root = `<section aria-hidden="true">${legacyPost(postId, "northwind", "HIDDEN POST")}</section>
    ${legacyPost(otherId, "reply_user", `body that links to <a href="${postUrl}">target</a>`)}
    ${legacyPost(postId, "northwind", `出发吧<br>Onward <img alt="🚴"><span style="display:none">HIDDEN</span>
      <span style="content-visibility: hidden">HIDDEN</span><span class="sr-only">HIDDEN</span>
      <button>HIDDEN</button><a data-testid="tweet-text-show-more-link">HIDDEN</a>`,
    `<div role="link" tabindex="0"><div data-testid="User-Name"><a href="/quote_user">quote_user</a></div>
    ${timestamp(quoteId, "quote_user")}<div data-testid="tweetText">Riverside path is open.</div></div>`)}
    ${legacyPost("42", "unrelated", "Reply text")}`;
  const window = browser(t, `<main>${root}</main>`);
  const before = window.document.documentElement.outerHTML;
  const x = window.LeafMoorX;
  const snapshot = x.extract(window.document, postUrl);
  assert.deepEqual(json(snapshot), {
    id: postId,
    text: "出发吧\nOnward 🚴",
    author: "@northwind",
    publishedAt: date,
    quote: { text: "Riverside path is open.", author: "@quote_user" },
    source: "local"
  });
  assert.equal(x.text(snapshot), "出发吧\nOnward 🚴\n\nQuoted post (@quote_user):\nRiverside path is open.");
  assert.equal(window.document.documentElement.outerHTML, before);
});

test("reads the new X post markup with whitespace-preserving text and a nested quote article", (t) => {
  const window = browser(t, `<main><article>
      <div class="x-middot-group"><a href="/northwind">North Wind</a></div>
      <div class="whitespace-pre-wrap" dir="auto">冰化了。可以出发。</div>
      <div role="link" data-href="/quote_user/status/${quoteId}" data-slot="embedded-tweet-frame">
        <a aria-hidden="true" href="/quote_user/status/${quoteId}"></a>
        <article><div class="whitespace-pre-wrap" dir="auto">河边的步道开放了。</div></article>
      </div>
      <a href="/northwind/status/${postId}" aria-hidden="true"></a>
      <a href="/northwind/status/${postId}" aria-current="page">下午3:47 · 2025年11月5日</a>
      <a href="/northwind/status/${postId}" aria-current="page">100 Views</a>
    </article><div role="link" data-href="/reply_user/status/${otherId}">
      <article><div class="whitespace-pre-wrap" dir="auto">A distinct reply.</div></article>
    </div></main>`);
  const x = window.LeafMoorX;
  assert.deepEqual(json(x.extract(window.document, postUrl)), {
    id: postId,
    text: "冰化了。可以出发。",
    author: "@northwind",
    publishedAt: "2025-11-05",
    quote: { text: "河边的步道开放了。", author: "@quote_user" },
    source: "local"
  });
});

test("reads long-form text and preserves blank-line boundaries and code-point length", (t) => {
  const window = browser(t, legacyPost(postId, "northwind", "Clipped first line…",
    `<div data-testid="longformRichTextComponent">
      <div>Paragraph one</div><div>Paragraph two</div><p>${"字".repeat(5970)}🐦</p>
      <div aria-hidden="true">HIDDEN</div>
    </div>`));
  const x = window.LeafMoorX;
  const snapshot = x.extract(window.document, postUrl);
  assert.ok(snapshot.text.startsWith("Paragraph one\n\nParagraph two\n\n"));
  assert.doesNotMatch(snapshot.text, /Clipped|HIDDEN|[\uD800-\uDBFF]$/);
  assert.ok(x.text(snapshot).length <= 6000);
  assert.equal(snapshot.publishedAt, date);
  assert.equal(x.text(snapshot), snapshot.text);
});

test("a target ID used by a reply text link or nested quote does not identify the surrounding post", (t) => {
  const window = browser(t, `<main>${legacyPost(otherId, "reply_user",
    `<a href="${postUrl}">main post link</a>`,
    `<div data-testid="quoteTweet">${legacyPost(postId, "northwind", "A quote is not the current document")}</div>`)}
    <article><div class="whitespace-pre-wrap" dir="auto">Unidentified.</div><a href="${postUrl}">Just a link</a></article></main>`);
  const x = window.LeafMoorX;
  assert.equal(x.extract(window.document, postUrl), null);
  const staleTab = browser(t, legacyPost(postId, "northwind", "previous post"), `https://x.com/reply_user/status/${otherId}`);
  assert.equal(staleTab.LeafMoorX.extract(staleTab.document, postUrl), null);
});

test("parses official embed HTML inertly, using only the direct post paragraph and exact permalink", (t) => {
  const window = browser(t, "");
  const x = window.LeafMoorX;
  const embed = {
    url: postUrl,
    author_url: "https://x.com/northwind",
    html: `<blockquote class="twitter-tweet"><p lang="zh" dir="ltr">验收通过。<br>今天可发布。
      <a href="http://t.co/example">pic.twitter.com/example</a>
      <span hidden>hidden marker</span><iframe src="https://other.test/">frame marker</iframe></p>
      &mdash; North Wind (@northwind) <a href="${postUrl}?ref_src=twsrc%5Etfw">November 5, 2025</a>
      </blockquote><script src="https://other.test/script">window.executed = true;</script>`
  };
  const before = window.document.documentElement.outerHTML;
  assert.deepEqual(json(x.fromEmbed(embed, postUrl)), {
    id: postId,
    text: "验收通过。\n今天可发布。",
    author: "@northwind",
    publishedAt: "2025-11-05",
    source: "public"
  });
  assert.equal(window.document.documentElement.outerHTML, before);
  assert.equal(window.executed, undefined);
  assert.equal(x.fromEmbed({ ...embed, url: embed.url.replace(postId, otherId) }, postUrl), null);
  assert.equal(x.fromEmbed({ ...embed, html: embed.html.replace(postId, otherId) }, postUrl), null);
  assert.equal(x.fromEmbed({ ...embed, html: embed.html.replace(/<p\b[^>]*>[\s\S]*?<\/p>/, '<p><a href="http://t.co/example">pic.twitter.com/example</a></p>') }, postUrl), null);
  assert.equal(x.fromEmbed({ ...embed, html: embed.html.repeat(2) }, postUrl), null);
});

test("normalizes stored snapshots against the bookmark, preserving quoted text for quote-only posts", (t) => {
  const x = browser(t).LeafMoorX;
  const snapshot = {
    id: postId, text: " \r\n\u202E 冬日\t  暖阳。 \u0000 ", author: "@northwind\nAuthor: @other",
    publishedAt: "2025-02-30", quote: { text: "河边的空气很清新。", author: "@quote_user", sensitive: "not a field" },
    source: "unrecognized", extras: "not a field"
  };
  assert.deepEqual(json(x.normalize(snapshot, postUrl)), {
    id: postId, text: "冬日 暖阳。", author: "@northwind", publishedAt: "",
    quote: { text: "河边的空气很清新。", author: "@quote_user" }, source: "local"
  });
  assert.equal(x.normalize({ ...snapshot, id: Number(postId) }, postUrl), null);
  assert.equal(x.normalize({ ...snapshot, id: otherId }, postUrl), null);
  assert.equal(x.normalize({ id: postId, text: "" }, postUrl), null);
  const quoteOnly = x.normalize({ id: postId, quote: snapshot.quote }, postUrl);
  assert.equal(quoteOnly.text, "");
  assert.ok(x.text(quoteOnly).includes("Quoted post (@quote_user):\n河边的空气很清新。"));
});
