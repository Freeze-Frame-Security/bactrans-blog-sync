// Test harness: runs the real scripts/sync-ghl-blog.mjs in a child process with fetch stubbed
// (see stub-fetch.mjs), against a throwaway BLOG_OUT_DIR. No network, no real credentials.
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readdir, readFile, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCRIPT = path.resolve(here, '..', '..', 'scripts', 'sync-ghl-blog.mjs');
const STUB = pathToFileURL(path.join(here, 'stub-fetch.mjs')).href;

/** A fake token. The stub never checks it; the tests only check it is sent as a Bearer header. */
export const FAKE_PIT = 'test-pit-not-a-real-token';

/**
 * Build a rendered GHL post page whose <script id="__NUXT_DATA__"> holds a Nuxt "devalue" array:
 * objects reference their values by index into the same array. `extra` objects are appended
 * BEFORE the post, to model other post-shaped data on the page.
 */
export function nuxtPage(post, { extra = [] } = {}) {
  const arr = [];
  const push = (v) => { arr.push(v); return arr.length - 1; };
  const root = push(null);
  const encode = (p) => {
    const o = {};
    for (const [k, v] of Object.entries(p)) {
      if (k === 'author' && v && typeof v === 'object') {
        o.author = push({ name: push(v.name) });
      } else if (k === 'categories' && Array.isArray(v)) {
        o.categories = push(v.map((label) => push({ label: push(label) })));
      } else {
        o[k] = push(v);
      }
    }
    return push(o);
  };
  for (const e of extra) encode(e);
  const postIdx = encode(post);
  arr[root] = { data: postIdx };
  const json = JSON.stringify(arr).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><title>${post.title || ''}</title></head><body><div id="__nuxt"></div>`
    + `<script type="application/json" id="__NUXT_DATA__" data-ssr="true">${json}</script></body></html>`;
}

/** A Squarespace /bacblog/<slug> article page with html and image blocks. */
export function squarespacePage({ title, blocks, ogImage = '', ogDescription = '' }) {
  const body = blocks.map((b) => (b.html !== undefined
    ? `<div class="sqs-block html-block sqs-block-html"><div class="sqs-block-content"><div class="sqs-html-content">${b.html}</div></div></div>`
    : `<div class="sqs-block image-block sqs-block-image"><div class="sqs-block-content">${b.img}`
      + `${b.caption !== undefined ? `<div class="image-caption">${b.caption}</div>` : ''}</div></div>`)).join('\n');
  return `<!doctype html><html><head>
<meta property="og:image" content="${ogImage}">
<meta property="og:description" content="${ogDescription}">
</head><body><article><div data-content-field="main-content"><h1>${title}</h1>${body}</div></article></body></html>`;
}

/** Filler paragraph with `n` words, so a body clears the script's 60-word stub threshold. */
export const words = (n, w = 'word') => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');

/**
 * Run the sync once.
 *   config    stub config (see stub-fetch.mjs)
 *   existing  { "<file>.json": object|string } pre-seeded into the output dir
 *   args      extra CLI args (e.g. ['--dry-run'])
 *   env       env overrides; set GHL_PIT: undefined to drop it
 *   timeoutMs kill the child after this long (result.timedOut = true)
 */
export async function runSync({ config = {}, existing = {}, args = [], env = {}, timeoutMs = 15_000 } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'blog-sync-test-'));
  const outDir = path.join(dir, 'out');
  await mkdir(outDir, { recursive: true });
  for (const [f, v] of Object.entries(existing)) {
    await writeFile(path.join(outDir, f), typeof v === 'string' ? v : JSON.stringify(v, null, 2) + '\n');
  }
  const cfgFile = path.join(dir, 'stub.json');
  const logFile = path.join(dir, 'calls.jsonl');
  await writeFile(cfgFile, JSON.stringify(config));

  // Start from a clean env: never inherit a real GHL_PIT or site overrides from the caller.
  const childEnv = {
    PATH: process.env.PATH,
    GHL_PIT: FAKE_PIT,
    BLOG_OUT_DIR: outDir,
    STUB_CONFIG: cfgFile,
    STUB_LOG: logFile,
    ...env,
  };
  for (const [k, v] of Object.entries(childEnv)) if (v === undefined) delete childEnv[k];

  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', STUB, SCRIPT, ...args], { cwd: dir, env: childEnv });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
  });

  const files = {};
  if (existsSync(outDir)) {
    for (const f of (await readdir(outDir)).sort()) files[f] = await readFile(path.join(outDir, f), 'utf-8');
  }
  const calls = existsSync(logFile)
    ? readFileSync(logFile, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
  await rm(dir, { recursive: true, force: true });
  return { ...result, files, calls, json: (f) => JSON.parse(files[f]) };
}

/** Shorthand: a listing + rendered pages for a set of GHL posts. */
export function ghlConfig(posts, more = {}) {
  return {
    listPages: [posts.map((p) => ({ _id: p._id, urlSlug: p.urlSlug, title: p.title, description: p.listDescription }))],
    posts: Object.fromEntries(posts.map((p) => [p.urlSlug, { html: nuxtPage(p) }])),
    ...more,
  };
}
