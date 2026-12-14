// Offline tests for scripts/sync-ghl-blog.mjs. Each test runs the real script in a child process
// with fetch stubbed (test/helpers/stub-fetch.mjs) and a throwaway output dir.
//
// These pin the CURRENT behaviour of main. Fixtures stay away from the parts open PRs change on
// purpose (URL-scheme checks, prune ownership, the empty-listing guard), so the suite stays valid
// whichever of them merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync, ghlConfig, nuxtPage, squarespacePage, words, FAKE_PIT } from './helpers/harness.mjs';

const article = (slug, extra = {}) => ({
  _id: `id-${slug}`,
  urlSlug: slug,
  title: `Title of ${slug}`,
  rawHTML: `<h2>Heading</h2><p>${words(120)}</p>`,
  imageUrl: 'https://assets.example-cdn.com/hero.jpg',
  imageAltText: 'Hero alt',
  description: 'A description.',
  publishedAt: '2026-05-01T10:00:00.000Z',
  updatedAt: '2026-05-02T11:00:00.000Z',
  author: { name: 'Jane Writer' },
  categories: ['Tours', 'Alaska'],
  ...extra,
});

test('exits 1 without GHL_PIT and makes no network call', async () => {
  const r = await runSync({ env: { GHL_PIT: undefined } });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /GHL_PIT env var is required/);
  assert.equal(r.calls.length, 0);
});

test('lists PUBLISHED posts with the PIT as a Bearer token and a browser-ish User-Agent', async () => {
  const r = await runSync({ config: ghlConfig([article('first-post')]) });
  assert.equal(r.code, 0, r.stderr);
  const list = r.calls.filter((c) => c.url.includes('/blogs/posts/all'));
  assert.ok(list.length >= 1);
  const u = new URL(list[0].url);
  assert.equal(u.searchParams.get('status'), 'PUBLISHED');
  assert.equal(u.searchParams.get('limit'), '50');
  assert.equal(u.searchParams.get('offset'), '0');
  assert.equal(u.searchParams.get('locationId'), '5vl1i6L9tX4pQoZOAD0j');
  assert.equal(u.searchParams.get('blogId'), 'UGWHOqzMETf25JAuLJRU');
  assert.equal(list[0].headers.Authorization, `Bearer ${FAKE_PIT}`);
  assert.equal(list[0].headers.Version, '2021-07-28');
  assert.match(list[0].headers['User-Agent'], /^Mozilla\/5\.0/);
  // The token goes in a header only: never in a URL (URLs end up in public Actions logs).
  for (const c of r.calls) assert.ok(!c.url.includes(FAKE_PIT), `token leaked into ${c.url}`);
});

test('GHL_LOCATION_ID / GHL_BLOG_ID overrides are honoured; empty values fall back', async () => {
  const cfg = ghlConfig([article('first-post')]);
  const r = await runSync({ config: cfg, env: { GHL_LOCATION_ID: 'loc-x', GHL_BLOG_ID: '' } });
  assert.equal(r.code, 0, r.stderr);
  const u = new URL(r.calls[0].url);
  assert.equal(u.searchParams.get('locationId'), 'loc-x');
  assert.equal(u.searchParams.get('blogId'), 'UGWHOqzMETf25JAuLJRU');
});

test('writes one JSON doc per post with the documented shape', async () => {
  const r = await runSync({ config: ghlConfig([article('first-post', { description: 'd'.repeat(400) })]) });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(Object.keys(r.files), ['first-post.json']);
  assert.ok(r.files['first-post.json'].endsWith('}\n'));
  const doc = r.json('first-post.json');
  assert.deepEqual(Object.keys(doc), ['title', 'slug', 'description', 'publishedAt', 'updatedAt', 'author',
    'image', 'imageAlt', 'categories', 'readTime', 'body', 'source', 'ghlId']);
  assert.equal(doc.title, 'Title of first-post');
  assert.equal(doc.slug, 'first-post');
  assert.equal(doc.description.length, 300);
  assert.equal(doc.publishedAt, '2026-05-01T10:00:00.000Z');
  assert.equal(doc.updatedAt, '2026-05-02T11:00:00.000Z');
  assert.equal(doc.author, 'Jane Writer');
  assert.equal(doc.image, 'https://assets.example-cdn.com/hero.jpg');
  assert.equal(doc.imageAlt, 'Hero alt');
  assert.deepEqual(doc.categories, ['Tours', 'Alaska']);
  assert.equal(doc.readTime, 1); // 121 words / 200, minimum 1
  assert.equal(doc.source, 'ghl');
  assert.equal(doc.ghlId, 'id-first-post');
  assert.match(doc.body, /^<h2>Heading<\/h2><p>word0 /);
});

test('defaults: hero image, author, imageAlt, epoch publishedAt', async () => {
  const p = article('bare-post', { imageUrl: '', imageAltText: '', author: undefined, publishedAt: undefined, updatedAt: undefined, categories: undefined });
  const r = await runSync({ config: ghlConfig([p]) });
  assert.equal(r.code, 0, r.stderr);
  const doc = r.json('bare-post.json');
  assert.equal(doc.image, '/images/scenery/chugach-dawn.webp');
  assert.equal(doc.author, 'BAC Transportation');
  assert.equal(doc.imageAlt, 'Title of bare-post');
  assert.equal(doc.publishedAt, '1970-01-01T00:00:00.000Z');
  assert.equal(doc.updatedAt, null);
  assert.deepEqual(doc.categories, []);
});

test('image URLs are normalised: protocol-relative and http become https, Squarespace format bumped', async () => {
  const r1 = await runSync({ config: ghlConfig([article('p1', { imageUrl: '//images.squarespace-cdn.com/a.jpg?format=500w' })]) });
  assert.equal(r1.json('p1.json').image, 'https://images.squarespace-cdn.com/a.jpg?format=1500w');
  const r2 = await runSync({ config: ghlConfig([article('p2', { imageUrl: 'http://example.org/b.png' })]) });
  assert.equal(r2.json('p2.json').image, 'https://example.org/b.png');
});

test('readTime is words/200 rounded', async () => {
  const r = await runSync({ config: ghlConfig([article('long-post', { rawHTML: `<p>${words(1000)}</p>` })]) });
  assert.equal(r.json('long-post.json').readTime, 5);
});

test('paginates the listing 50 at a time', async () => {
  const mk = (i) => article(`post-${i}`);
  const all = Array.from({ length: 53 }, (_, i) => mk(i));
  const cfg = ghlConfig(all);
  cfg.listPages = [all.slice(0, 50), all.slice(50)].map((pg) => pg.map((p) => ({ _id: p._id, urlSlug: p.urlSlug })));
  const r = await runSync({ config: cfg });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(Object.keys(r.files).length, 53);
  const offsets = r.calls.filter((c) => c.url.includes('/blogs/posts/all'))
    .map((c) => new URL(c.url).searchParams.get('offset'));
  assert.ok(offsets.includes('0') && offsets.includes('50'), `offsets: ${offsets}`);
});

test('a non-200 listing fails the run and writes nothing', async () => {
  const r = await runSync({ config: { listStatus: 401 }, existing: { 'keep.json': { source: 'ghl', ghlId: 'x' } } });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Sync failed/);
  assert.deepEqual(Object.keys(r.files), ['keep.json']); // nothing pruned either
  assert.ok(!r.stderr.includes(FAKE_PIT) && !r.stdout.includes(FAKE_PIT), 'token printed in logs');
});

test('a post with no urlSlug is skipped', async () => {
  const cfg = ghlConfig([article('good-post')]);
  cfg.listPages[0].push({ _id: 'no-slug' });
  const r = await runSync({ config: cfg });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(Object.keys(r.files), ['good-post.json']);
  assert.match(r.stdout + r.stderr, /skip post no-slug: no urlSlug/);
});

test('--dry-run writes and deletes nothing', async () => {
  const existing = { 'old-post.json': { slug: 'old-post', source: 'ghl', ghlId: 'id-old' } };
  const r = await runSync({ config: ghlConfig([article('new-post')]), existing, args: ['--dry-run'] });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(Object.keys(r.files), ['old-post.json']);
  assert.match(r.stdout, /\[dry-run\] new-post:/);
  assert.match(r.stdout, /\[dry-run\] would prune old-post\.json/);
});

test('a synced post that left GHL is pruned; listed posts are rewritten', async () => {
  const existing = {
    'old-post.json': { slug: 'old-post', source: 'ghl', ghlId: 'id-old' },
    'kept-post.json': { slug: 'kept-post', title: 'stale', source: 'ghl', ghlId: 'id-kept-post' },
    'notes.txt': 'not json, not touched',
  };
  const r = await runSync({ config: ghlConfig([article('kept-post')]), existing });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(Object.keys(r.files), ['kept-post.json', 'notes.txt']);
  assert.equal(r.json('kept-post.json').title, 'Title of kept-post');
});

test('re-running on unchanged input is byte-identical (no churn commits)', async () => {
  const cfg = ghlConfig([article('stable-post')]);
  const a = await runSync({ config: cfg });
  const b = await runSync({ config: cfg, existing: { 'stable-post.json': a.files['stable-post.json'] } });
  assert.equal(b.files['stable-post.json'], a.files['stable-post.json']);
});

// ---------------------------------------------------------------- sanitize()

const bodyOf = async (rawHTML) => {
  const r = await runSync({ config: ghlConfig([article('s-post', { rawHTML: rawHTML + `<p>${words(70)}</p>` })]) });
  assert.equal(r.code, 0, r.stderr);
  return r.json('s-post.json').body.replace(/<p>word0 [^<]*<\/p>$/, '').trim();
};

test('sanitize keeps the semantic subset and strips attributes', async () => {
  const out = await bodyOf('<h2 class="x" style="color:red" id="h">Title</h2><p data-x="1"><strong>b</strong> <em>i</em></p>'
    + '<ul><li>one</li></ul><blockquote cite="x">q</blockquote>');
  assert.equal(out, '<h2>Title</h2><p><strong>b</strong> <em>i</em></p><ul><li>one</li></ul><blockquote>q</blockquote>');
});

test('sanitize unwraps unknown tags but keeps their text', async () => {
  const out = await bodyOf('<div class="wrap"><span style="x">Hello</span> <font>world</font></div>');
  assert.equal(out, 'Hello world');
});

test('sanitize drops comments and empty paragraphs', async () => {
  const out = await bodyOf('<!-- hidden --><p>kept</p><p> </p><p>&nbsp;</p><p><br></p>');
  assert.equal(out, '<p>kept</p>');
});

test('sanitize rebuilds <img>: data-src wins, only src/alt/loading survive, no src means dropped', async () => {
  const out = await bodyOf('<img class="c" data-src="//cdn.example.org/x.jpg?format=300w" src="placeholder.gif" alt="A" onload="x()">'
    + '<img alt="no source">');
  assert.equal(out, '<img src="https://cdn.example.org/x.jpg?format=1500w" alt="A" loading="lazy">');
});

test('sanitize: external links open in a new tab with rel=noopener, site links do not', async () => {
  const out = await bodyOf('<p><a href="https://example.org/x" class="btn" onclick="y()">ext</a> '
    + '<a href="https://www.bactrans.com/book">site</a> <a href="/contact">rel</a> <a href="mailto:a@example.org">m</a></p>');
  assert.equal(out, '<p><a href="https://example.org/x" rel="noopener" target="_blank">ext</a> '
    + '<a href="https://www.bactrans.com/book">site</a> <a href="/contact">rel</a> <a href="mailto:a@example.org">m</a></p>');
});

test('sanitize drops event-handler attributes everywhere', async () => {
  const out = await bodyOf('<p onclick="a()" onmouseover="b()">x</p><a href="/y" onfocus="c()">y</a>');
  assert.doesNotMatch(out, /on(click|mouseover|focus)/);
});

// ---------------------------------------------------- stub detection + Squarespace self-heal

const stubPost = (slug, stubHTML) => article(slug, { rawHTML: stubHTML, imageUrl: '', description: '' });

test('an excerpt stub is healed from the Squarespace /bacblog page it links to', async () => {
  const stub = '<div class="excerpt-thumb"></div><p>Short teaser. <a href="https://www.bactrans.com/bacblog/old-sqsp-slug">Read more</a></p>';
  const cfg = ghlConfig([stubPost('healed-post', stub)], {
    sqsp: {
      'old-sqsp-slug': {
        html: squarespacePage({
          title: 'Full Squarespace Title',
          ogImage: '//images.squarespace-cdn.com/og.jpg?format=750w',
          ogDescription: 'OG description',
          blocks: [
            { html: `<p class="x">${words(80, 'sq')}</p>` },
            { img: '<img data-src="https://images.squarespace-cdn.com/in.jpg?format=500w" alt="Inline">', caption: '<p>Cap</p>' },
          ],
        }),
      },
    },
  });
  const r = await runSync({ config: cfg });
  assert.equal(r.code, 0, r.stderr);
  const doc = r.json('healed-post.json');
  assert.equal(doc.source, 'squarespace-fallback');
  assert.equal(doc.title, 'Full Squarespace Title');
  assert.equal(doc.image, 'https://images.squarespace-cdn.com/og.jpg?format=1500w');
  assert.equal(doc.description, 'OG description');
  assert.match(doc.body, /^<p>sq0 /);
  assert.match(doc.body, /<figure><img src="https:\/\/images\.squarespace-cdn\.com\/in\.jpg\?format=1500w" alt="Inline" loading="lazy"><figcaption>Cap<\/figcaption><\/figure>/);
  assert.match(r.stdout, /healed from Squarespace \/bacblog\/old-sqsp-slug/);
});

test('a short body (< 60 words) counts as a stub; with no /bacblog link the GHL slug is tried', async () => {
  const cfg = ghlConfig([stubPost('short-post', '<p>Only a few words here.</p>')], {
    sqsp: { 'short-post': { html: squarespacePage({ title: 'T', blocks: [{ html: `<p>${words(90)}</p>` }] }) } },
  });
  const r = await runSync({ config: cfg });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json('short-post.json').source, 'squarespace-fallback');
});

test('a stub with no Squarespace source is skipped, never published as a stub', async () => {
  const cfg = ghlConfig([article('good-post'), stubPost('stub-post', '<p>teaser</p>')]);
  const r = await runSync({ config: cfg });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(Object.keys(r.files), ['good-post.json']);
  assert.match(r.stdout + r.stderr, /stub-post: stub in GHL and Squarespace fallback failed .*404.*SKIPPING/);
});

test('a Squarespace page that is itself only an excerpt is not used', async () => {
  const cfg = ghlConfig([stubPost('stub-post', '<p>teaser</p>')], {
    sqsp: { 'stub-post': { html: squarespacePage({ title: 'T', blocks: [{ html: '<p>also short</p>' }] }) } },
  });
  const r = await runSync({ config: cfg });
  assert.deepEqual(Object.keys(r.files), []);
  assert.match(r.stdout + r.stderr, /no full Squarespace source; SKIPPING/);
});

test('a failed render fetch falls back to list metadata and the stub path', async () => {
  const p = article('render-fails');
  const cfg = ghlConfig([p], {
    posts: { 'render-fails': { status: 503, html: 'down' } },
    sqsp: { 'render-fails': { html: squarespacePage({ title: 'From SQSP', blocks: [{ html: `<p>${words(90)}</p>` }] }) } },
  });
  const r = await runSync({ config: cfg });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout + r.stderr, /render-fails: render fetch failed \(GET .* -> 503/);
  assert.equal(r.json('render-fails.json').source, 'squarespace-fallback');
});

test('a page without __NUXT_DATA__ is treated like a failed render', async () => {
  const cfg = ghlConfig([article('no-nuxt')], { posts: { 'no-nuxt': { html: '<html><body>nothing</body></html>' } } });
  const r = await runSync({ config: cfg });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(Object.keys(r.files), []);
});

test('nuxtPage fixture round-trips through the real parser (harness self-check)', async () => {
  const html = nuxtPage(article('self-check'));
  assert.match(html, /id="__NUXT_DATA__"/);
  const r = await runSync({ config: { listPages: [[{ _id: 'i', urlSlug: 'self-check' }]], posts: { 'self-check': { html } } } });
  assert.equal(r.json('self-check.json').author, 'Jane Writer');
});
