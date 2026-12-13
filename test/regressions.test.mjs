// Regression tests for bugs fixed on claude/sync-fixes-2026-12. Each one fails on main
// (8899053) and passes with the fix. Same harness as sync.test.mjs: the real script, fetch stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync, ghlConfig, nuxtPage, squarespacePage, words } from './helpers/harness.mjs';

const article = (slug, extra = {}) => ({
  _id: `id-${slug}`, urlSlug: slug, title: `Title of ${slug}`,
  rawHTML: `<p>${words(120, slug.replace(/-/g, '') + 'w')}</p>`, ...extra,
});

// Bug 1: listPublishedPosts() only stops on a short page. An API that ignores `offset` (or any
// proxy/cache that serves page 1 again) returns 50 posts forever: the loop never ends and the
// job sits until GitHub's 6-hour cap, every hour. Main: killed by the test timeout.
test('listing: a page that repeats instead of advancing fails fast instead of looping forever', async () => {
  const fifty = Array.from({ length: 50 }, (_, i) => ({ _id: `id-${i}`, urlSlug: `post-${i}` }));
  const r = await runSync({
    config: { listPages: [fifty], listRepeat: true },
    existing: { 'live.json': { slug: 'live', source: 'ghl', ghlId: 'id-live' } },
    timeoutMs: 8_000,
  });
  assert.equal(r.timedOut, false, 'sync looped on a repeating listing page');
  assert.equal(r.code, 1);
  assert.match(r.stderr, /listing repeated/i);
  // Failing before any write: nothing published from a listing we can't trust, nothing pruned.
  assert.deepEqual(Object.keys(r.files), ['live.json']);
});

test('listing: normal pagination still works (50 + 50 + 7)', async () => {
  const mk = (n, from) => Array.from({ length: n }, (_, i) => article(`p-${from + i}`));
  const pages = [mk(50, 0), mk(50, 50), mk(7, 100)];
  const all = pages.flat();
  const cfg = ghlConfig(all);
  cfg.listPages = pages.map((pg) => pg.map((p) => ({ _id: p._id, urlSlug: p.urlSlug })));
  const r = await runSync({ config: cfg, timeoutMs: 30_000 });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(Object.keys(r.files).length, 107);
});

// Bug 2: parseRenderedPost() takes the FIRST object in __NUXT_DATA__ that has rawHTML + urlSlug.
// If the page payload carries any other post-shaped object first (related/recent posts, a
// prefetched neighbour), that post's body/title/image is written under this slug.
test('rendered page: the post matching the requested slug is used, not the first post-shaped object', async () => {
  const wanted = article('wanted-post', { title: 'Wanted', imageUrl: 'https://cdn.example.org/wanted.jpg' });
  const other = article('other-post', { title: 'Other', imageUrl: 'https://cdn.example.org/other.jpg' });
  const cfg = {
    listPages: [[{ _id: wanted._id, urlSlug: 'wanted-post' }]],
    posts: { 'wanted-post': { html: nuxtPage(wanted, { extra: [other] }) } },
  };
  const r = await runSync({ config: cfg });
  assert.equal(r.code, 0, r.stderr);
  const doc = r.json('wanted-post.json');
  assert.equal(doc.title, 'Wanted');
  assert.equal(doc.image, 'https://cdn.example.org/wanted.jpg');
  assert.match(doc.body, /wantedpostw0/);
  assert.doesNotMatch(doc.body, /otherpostw0/);
});

test('rendered page: a single post-shaped object is still used when its slug differs (old behaviour kept)', async () => {
  const p = article('renamed-post', { title: 'Renamed' });
  const cfg = {
    listPages: [[{ _id: 'id-x', urlSlug: 'listed-slug' }]],
    posts: { 'listed-slug': { html: nuxtPage(p) } },
  };
  const r = await runSync({ config: cfg });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json('listed-slug.json').title, 'Renamed');
});

// Bug 3: the Squarespace fallback builds <figure> HTML by string concatenation from DECODED text.
// An alt with a double quote is cut short; caption text that contains "<...>" (entity-encoded on
// the source page) turns into real markup — e.g. a literal "&lt;img ...&gt;" in a caption becomes
// an <img> on bactrans.com, and "<Ctrl>" silently disappears.
const healed = async (imgBlock) => {
  const cfg = ghlConfig([article('stub-post', { rawHTML: '<p>teaser</p>' })], {
    sqsp: { 'stub-post': { html: squarespacePage({ title: 'T', blocks: [{ html: `<p>${words(80)}</p>` }, imgBlock] }) } },
  });
  const r = await runSync({ config: cfg });
  assert.equal(r.code, 0, r.stderr);
  return r.json('stub-post.json').body;
};

test('squarespace fallback: an alt containing a double quote is kept whole', async () => {
  const body = await healed({ img: '<img data-src="https://images.squarespace-cdn.com/a.jpg" alt="The 12&quot; sign, &quot;Welcome&quot;">' });
  assert.match(body, /<img src="https:\/\/images\.squarespace-cdn\.com\/a\.jpg" alt="The 12&quot; sign, &quot;Welcome&quot;" loading="lazy">/);
});

test('squarespace fallback: caption text is published as text, never as markup', async () => {
  const body = await healed({
    img: '<img data-src="https://images.squarespace-cdn.com/a.jpg" alt="a">',
    caption: '<p>Press &lt;Ctrl&gt; &amp; wave &lt;img src=https://evil.example/x.png&gt;</p>',
  });
  assert.match(body, /<figcaption>Press &lt;Ctrl&gt; &amp; wave &lt;img src=https:\/\/evil\.example\/x\.png&gt;<\/figcaption>/);
  assert.doesNotMatch(body, /<img src="https:\/\/evil/);
});
