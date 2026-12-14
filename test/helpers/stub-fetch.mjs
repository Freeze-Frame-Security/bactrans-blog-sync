// Preload (`node --import`) that replaces global fetch, so the real sync script runs fully offline.
//
//   STUB_CONFIG  path to a JSON file:
//     {
//       "listPages": [[{ _id, urlSlug, title?, ... }], ...],  // page N answers offset N*50
//       "listRepeat": false,   // true: every offset gets listPages[0] (an API that ignores offset)
//       "listStatus": 200,
//       "posts":  { "<slug>": { "status"?: 200, "html": "<page>" } },  // <GHL_BLOG_HOST>/post/<slug>
//       "sqsp":   { "<slug>": { "status"?: 200, "html": "<page>" } }   // <SQSP_BASE>/bacblog/<slug>
//     }
//     A post or sqsp slug that is not listed answers 404.
//   STUB_LOG     path; every call is appended as one JSON line { url, headers }.
//
// Any other host throws, so a test can never reach the network by accident.
import { readFileSync, appendFileSync } from 'node:fs';

const cfg = JSON.parse(readFileSync(process.env.STUB_CONFIG, 'utf-8'));
const logFile = process.env.STUB_LOG;

const respond = (status, body) =>
  new Response(body, { status, statusText: status === 200 ? 'OK' : `Status ${status}` });

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  if (logFile) {
    appendFileSync(logFile, JSON.stringify({ url: url.toString(), headers: init.headers || {} }) + '\n');
  }

  if (url.host === 'services.leadconnectorhq.com' && url.pathname === '/blogs/posts/all') {
    if (cfg.listStatus && cfg.listStatus !== 200) return respond(cfg.listStatus, '{"message":"stub error"}');
    const pages = cfg.listPages || [];
    const offset = Number(url.searchParams.get('offset') || 0);
    const page = cfg.listRepeat ? (pages[0] || []) : (pages[Math.floor(offset / 50)] || []);
    return respond(200, JSON.stringify({ blogs: page }));
  }

  if (url.host === 'seo.bactrans.com' && url.pathname.startsWith('/post/')) {
    const hit = (cfg.posts || {})[decodeURIComponent(url.pathname.slice('/post/'.length))];
    return hit ? respond(hit.status || 200, hit.html) : respond(404, 'not found');
  }

  if (url.host === 'www.bactrans.com' && url.pathname.startsWith('/bacblog/')) {
    const hit = (cfg.sqsp || {})[decodeURIComponent(url.pathname.slice('/bacblog/'.length))];
    return hit ? respond(hit.status || 200, hit.html) : respond(404, 'not found');
  }

  throw new Error(`stub-fetch: unexpected network call to ${url}`);
};
