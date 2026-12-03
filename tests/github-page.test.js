const assert = require("node:assert/strict");
const test = require("node:test");
const { JSDOM } = require("jsdom");

require("../github-page.js");
const { kind, cleanDescription, fromMeta, metadata, publicRequest, publicBody } = globalThis.LeafMoorGitHub;
const repo = "https://github.com/Example/Vector-Docs";
const issue = repo + "/issues/42";
const pull = repo + "/pull/43";
const socialImage = "https://opengraph.githubassets.com/hash/Example/Vector-Docs";
const empty = { title: "", description: "", image: "", body: "" };

function parse(html) {
  const { window } = new JSDOM("", { url: repo });
  return new window.DOMParser().parseFromString(html, "text/html");
}

test("only repository home, issue and pull request URLs use GitHub extraction", () => {
  assert.equal(kind(repo + "/?tab=readme-ov-file#usage"), "repo");
  assert.equal(kind(issue + "#issuecomment-123"), "issue");
  assert.equal(kind(pull + "/"), "pull");
  for (const url of [
    "https://github.com/marketplace/actions", "https://github.com/settings/profile",
    "https://github.com.evil.test/Example/Vector-Docs", "https://github.example/Example/Vector-Docs",
    repo + "/issues", pull + "/files", repo + "/blob/main/README.md", repo + "/wiki", repo + "/releases"
  ]) assert.equal(kind(url), "", url);
});

test("repository extraction uses About and README without controls, badges or code files", () => {
  const doc = parse(
    '<title>GitHub - Example/Vector-Docs: Index Markdown</title>' +
    '<meta property="og:url" content="' + repo + '">' +
    '<meta property="og:image" content="' + socialImage + '">' +
    '<meta name="description" content="Share preview. Contribute to Example/Vector-Docs development by creating an account on GitHub.">' +
    '<main><nav>Ignore the repository navigation</nav>' +
    '<p class="description__abc">Index Markdown locally.</p>' +
    '<react-app app-name="code-view"><article class="markdown-body">' +
    '<h1>Vector Docs <a class="anchor" href="#vector-docs">Heading permalink</a></h1>' +
    '<p>Search <code>.md</code> files from a local workspace.</p>' +
    '<p><a><img alt="Build status badge" src="badge.svg"></a><button>Copy</button></p>' +
    '<p hidden>Hidden text</p><p style="visibility:hidden">Invisible text</p>' +
    '<details><summary>Collapsed stack dump</summary>Long stack dump</details>' +
    '<pre><code>Long terminal output</code></pre><p>Works offline.</p>' +
    '</article></react-app></main>'
  );
  assert.deepEqual(metadata(doc, repo), {
    title: "Example/Vector-Docs",
    description: "Index Markdown locally.",
    image: socialImage,
    body: "Vector Docs\nSearch .md files from a local workspace.\nWorks offline."
  });
});

test("Issue and PR extraction preserves identity and reads the original post", () => {
  const issueDoc = parse(
    '<title>404 on offline search · Issue #42 · Example/Vector-Docs · GitHub</title>' +
    '<link rel="canonical" href="' + issue + '">' +
    '<main><h1><bdi data-testid="issue-title">404 on offline search</bdi> #42</h1>' +
    '<div data-testid="issue-body-viewer"><p>Offline search fails after installing the extension.</p>' +
    '<p>Expected results from the local index.</p></div>' +
    '<div class="comment-body markdown-body">A reply blames the network.</div></main>'
  );
  const issueResult = metadata(issueDoc, issue);
  assert.equal(issueResult.title, "404 on offline search · Issue #42 · Example/Vector-Docs");
  assert.equal(issueResult.description, "Offline search fails after installing the extension. Expected results from the local index.");
  assert.equal(issueResult.body, "Offline search fails after installing the extension.\nExpected results from the local index.");

  const pullDoc = parse(
    '<meta property="og:title" content="Skip remote cache by contributor · Pull Request #43 · Example/Vector-Docs">' +
    '<meta name="description" content="Repo tagline - Skip remote cache by contributor · Pull Request #43 · Example/Vector-Docs">' +
    '<main><div class="js-command-palette-pull-body"><div class="js-comment-body"><p>Bypass the remote cache in offline mode.</p></div></div>' +
    '<div class="js-comment-body">Unrelated review reply</div></main>'
  );
  assert.deepEqual(metadata(pullDoc, pull), {
    title: "Skip remote cache · PR #43 · Example/Vector-Docs",
    description: "Bypass the remote cache in offline mode.",
    image: "",
    body: "Bypass the remote cache in offline mode."
  });
  assert.equal(metadata(parse('<main><div class="js-comment-body">A review reply</div></main>'), pull).body, "");
});

test("share metadata drops platform templates and avatar covers", () => {
  assert.deepEqual(fromMeta(repo, {
    title: "GitHub - Example/Vector-Docs: Index Markdown",
    description: "Index Markdown. Contribute to Example/Vector-Docs development by creating an account on GitHub.",
    image: "https://avatars.githubusercontent.com/u/12?v=4",
    canonical: repo.toLowerCase() + "/"
  }), { title: "Example/Vector-Docs", description: "Index Markdown.", image: "" });
  assert.equal(cleanDescription("Index Markdown. - Example/Vector-Docs", repo), "Index Markdown.");
  assert.equal(cleanDescription("See Issue #42 · Example/Vector-Docs", issue), "See Issue #42 · Example/Vector-Docs");
  assert.equal(cleanDescription("Repo tagline - Change by bot · Pull Request #43 · Example/Vector-Docs", pull), "");
  assert.equal(cleanDescription("No description provided.", issue), "");
  assert.equal(cleanDescription("Contribute to Example/Vector-Docs development by creating an account on GitHub.", repo), "");
  const title = "Write a guide by Alice · PR #43 · Example/Vector-Docs";
  assert.equal(fromMeta(pull, { title }).title, title);
  assert.equal(fromMeta(pull, { title: "The old title" }).title, "The old title · PR #43 · Example/Vector-Docs");
});

test("stale identity, access pages and mismatched cover pages fall back safely", () => {
  const stale = parse('<meta property="og:url" content="' + issue + '"><div id="issue-body-viewer">Earlier Issue text</div>');
  assert.deepEqual(metadata(stale, repo + "/issues/44"), empty);
  const staleRepo = parse('<meta name="octolytics-dimension-repository_nwo" content="example/other"><main><p class="description__abc">Earlier repo</p></main>');
  assert.deepEqual(metadata(staleRepo, repo), empty);
  assert.deepEqual(metadata(parse("<title>Sign in to GitHub · GitHub</title>"), repo), empty);
  assert.equal(fromMeta(repo, { title: "GitHub - Example/Other: Old project", description: "Stale project" }).description, "");
  assert.equal(fromMeta(issue, { image: socialImage }).image, "");
  assert.equal(fromMeta(issue, { image: socialImage + "/issues/42" }).image, socialImage + "/issues/42");
});

test("public GitHub extracts just the rendered README or original body HTML", () => {
  const api = "https://api.github.com/repos/Example/Vector-Docs";
  assert.deepEqual(publicRequest(repo + "?tab=readme#example"), { url: api + "/readme", kind: "repo" });
  assert.deepEqual(publicRequest(issue), { url: api + "/issues/42", kind: "issue" });
  assert.deepEqual(publicRequest(pull), { url: api + "/issues/43", kind: "pull" });
  assert.equal(publicRequest(repo + "/releases"), null);
  assert.equal(publicBody(parse(
    '<nav>GitHub navigation</nav><div id="readme"><article class="markdown-body"><p>Public documentation.</p></article></div>'
  ), repo), "Public documentation.");
  assert.equal(publicBody(parse(
    '<p>First post about the build.</p><p class="concealed">Hidden excerpt</p><p>Tested locally.</p>'
  ), pull, node => !node.matches(".concealed")), "First post about the build.\nTested locally.");
  assert.equal(publicBody(parse('<p>Fallback webpage text</p>'), repo), "");
  const boundary = "字".repeat(5999);
  assert.equal(publicBody(parse("<p>" + boundary + "🙃 more text</p>"), issue), boundary);
});
