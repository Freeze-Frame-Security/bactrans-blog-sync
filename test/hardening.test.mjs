// Tests for the URL/markup sanitizer (PR #2) and the ownership-safe prune (PR #3), plus the review
// follow-ups of 2026-12-14. Same harness as the other suites: the real script, fetch stubbed, temp dir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync, ghlConfig, nuxtPage, words } from './helpers/harness.mjs';

const article = (slug, html, extra = {}) => ({
  _id: `id-${slug}`, urlSlug: slug, title: `Title of ${slug}`,
  rawHTML: `<p>${words(120, 'w')}</p>${html}`, ...extra,
});

/** Sync one post whose body contains `html`, and return the sanitized body. */
async function bodyOf(html) {
  const r = await runSync({ config: ghlConfig([article('p', html)]) });
  assert.equal(r.code, 0, r.stderr);
  return r.json('p.json').body;
}

// --- Sanitizer (PR #2) -----------------------------------------------------------------------

test('links: script-capable and off-site-by-trick hrefs are removed, the link text stays', async () => {
  const bad = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'jav&#x09;ascript:alert(1)',
    '&#106;avascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    '//evil.example/x',
    '/\\evil.example',
    // Review finding 3: setAttribute() drops backslashes on write-back, so these used to pass the
    // check and come out as "/&#47;evil.example" (a browser reads that as "//evil.example").
    '/&\\#47;evil.example',
    '/&\\sol;evil.example',
  ];
  for (const href of bad) {
    const body = await bodyOf(`<p><a href="${href}">keep me</a></p>`);
    assert.doesNotMatch(body, /href=/i, `href kept for ${href}: ${body}`);
    assert.match(body, /keep me/, `link text lost for ${href}`);
  }
});

test('links: same-site, https, mailto and tel hrefs are kept; off-site https gets rel/target', async () => {
  const body = await bodyOf('<p><a href="/charters">a</a> <a href="https://www.bactrans.com/x">b</a> '
    + '<a href="https://example.org/y">c</a> <a href="mailto:info@example.org">d</a> <a href="tel:+19075550100">e</a></p>');
  assert.match(body, /<a href="\/charters">a<\/a>/);
  assert.match(body, /<a href="https:\/\/www\.bactrans\.com\/x">b<\/a>/);
  assert.match(body, /<a href="https:\/\/example\.org\/y" rel="noopener" target="_blank">c<\/a>/);
  assert.match(body, /href="mailto:info@example\.org"/);
  assert.match(body, /href="tel:\+19075550100"/);
});

test('images: unsafe src drops the image; a safe one keeps src, alt and lazy loading only', async () => {
  const body = await bodyOf('<img src="javascript:alert(1)" alt="x"><img src="data:image/svg+xml,<svg onload=alert(1)>" alt="y">'
    + '<img src="https://images.example.org/a.jpg" alt="Bus" onerror="alert(1)" style="x">');
  assert.doesNotMatch(body, /javascript:|data:|onerror|style=/i, body);
  assert.match(body, /<img src="https:\/\/images\.example\.org\/a\.jpg" alt="Bus" loading="lazy">/);
});

test('images: alt text keeps its escaping (review finding 4)', async () => {
  // The author's alt reads, literally, "&lt;b&gt; & co". It must come out displaying the same.
  const body = await bodyOf('<img src="https://images.example.org/a.jpg" alt="&amp;lt;b&amp;gt; &amp; co">');
  assert.match(body, /alt="&amp;lt;b&amp;gt; &amp; co"/, body);
  assert.doesNotMatch(body, /alt="&lt;b/, body);
});

test('script-like content is dropped, and a stray "<" in text goes out escaped', async () => {
  const body = await bodyOf('<script>alert(1)</script><style>p{}</style><noscript><img src=x></noscript>'
    + '<svg><script>alert(2)</script></svg><iframe src="https://evil.example"></iframe>'
    + '<p>a &lt;img/src/onerror=alert(3)&gt; b</p><p>c <img/src/onerror=alert(4)> d</p>');
  assert.doesNotMatch(body, /<script|<style|<noscript|<svg|<iframe|alert\(1\)|alert\(2\)|p\{\}/i, body);
  // No live tag carries the handler: both come out as escaped text, which a browser shows as text.
  assert.doesNotMatch(body, /<img\/|<img[^>]*onerror/i, body);
  assert.match(body, /c &lt;img\/src\/onerror=alert\(4\)> d/, body);
});

// --- Prune (PR #3) ---------------------------------------------------------------------------

const live = article('live', '');

test('prune: only files the sync wrote are deleted; site posts and unreadable files stay', async () => {
  const r = await runSync({
    config: ghlConfig([live]),
    existing: {
      'site-post.json': { slug: 'site-post', source: 'site' },
      'gone-ghl.json': { source: 'ghl', ghlId: 'x' },
      'gone-fallback.json': { source: 'squarespace-fallback', ghlId: 'y' },
      'legacy-ghl.json': { ghlId: 'z' },
      'no-owner.json': { title: 'hand-written, no source, no ghlId' },
      'broken.json': '{nope',
    },
  });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(Object.keys(r.files).sort(), ['broken.json', 'live.json', 'no-owner.json', 'site-post.json']);
});

test('prune: an empty listing deletes nothing and fails the run', async () => {
  const existing = { 'a.json': { source: 'ghl', ghlId: 'a' }, 'site-post.json': { source: 'site' } };
  for (const config of [{ listPages: [[]] }, { listPages: [] }]) {
    const r = await runSync({ config, existing });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /REFUSING TO PRUNE/);
    assert.deepEqual(Object.keys(r.files).sort(), ['a.json', 'site-post.json']);
  }
});

test('prune: one post that fails to sync holds back every deletion, and the run stays green', async () => {
  const cfg = ghlConfig([live]);
  cfg.listPages = [[{ _id: 'id-live', urlSlug: 'live' }, { _id: 'id-broken', urlSlug: 'broken' }]];
  const r = await runSync({
    config: cfg,
    existing: { 'broken.json': { source: 'ghl', ghlId: 'id-broken', title: 'previous' }, 'gone.json': { source: 'ghl', ghlId: 'g' } },
  });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout + r.stderr, /Skipped the prune/);
  assert.deepEqual(Object.keys(r.files).sort(), ['broken.json', 'gone.json', 'live.json']);
  assert.equal(r.json('broken.json').title, 'previous');
});

// --- Review follow-ups -----------------------------------------------------------------------

test('a GHL post replacing a site-authored post with the same slug is announced (review finding 2)', async () => {
  const r = await runSync({ config: ghlConfig([article('shared', '')]), existing: { 'shared.json': { slug: 'shared', source: 'site' } } });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json('shared.json').source, 'ghl');
  assert.match(r.stdout, /::notice::shared: GHL publishes this slug, so its copy replaces an existing file the sync did not write \(source is "site"\)/);
  // Once it is the sync's, later runs say nothing.
  const again = await runSync({ config: ghlConfig([article('shared', '')]), existing: { 'shared.json': r.json('shared.json') } });
  assert.doesNotMatch(again.stdout, /::notice::/);
});

test('rendered page: several post objects and none matching the slug publishes nothing (review finding 7)', async () => {
  const wanted = article('wanted', '');
  const a = { ...article('other-a', '<p>NOT THIS ONE</p>') };
  const b = { ...article('other-b', '<p>NOR THIS</p>') };
  const page = nuxtPage({ ...b, urlSlug: 'renamed' }, { extra: [a] });
  const r = await runSync({ config: { listPages: [[{ _id: wanted._id, urlSlug: 'wanted' }]], posts: { wanted: { html: page } } } });
  assert.equal(r.code, 0, r.stderr); // skipped, like any post that fails to render; the run stays green
  assert.equal(r.files['wanted.json'], undefined, 'published another post\'s body');
});

test('rendered page: a single post object is still used when its urlSlug differs', async () => {
  const p = article('asked-for', '<p>the body</p>');
  const page = nuxtPage({ ...p, urlSlug: 'Asked-For' });
  const r = await runSync({ config: { listPages: [[{ _id: p._id, urlSlug: 'asked-for' }]], posts: { 'asked-for': { html: page } } } });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.json('asked-for.json').body, /the body/);
});
