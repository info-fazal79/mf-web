/**
 * Cloudflare Worker in front of the static site.
 * Only /s/<slug> runs here (see run_worker_first in wrangler.toml); everything
 * else is served from the built site (./dist) as before.
 *
 * /s/<slug> is a campaign share link (Nusuk Manager → Campaign):
 *   • Facebook's own server reads it to build the post preview. That means the
 *     link was put on Facebook, so the share is counted (once per day).
 *   • People who click it are sent to the Facebook post (or /nusuk).
 * The secret that lets the worker count shares is a Cloudflare secret
 * (NUSUK_CAMP_SECRET), never stored in this public repo.
 */
const FACEBOOK_ASN = 32934; // Meta's network
const FB_CRAWLER = /facebookexternalhit|facebookcatalog|meta-externalagent/i;
const OTHER_PREVIEW = /bot|crawl|spider|preview|whatsapp|telegram|twitter|slack|discord|skype|linkedin/i;

const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function previewPage(info, selfUrl, dest) {
  const title = info?.title || 'নুসুক উমরাহ কোড শেয়ার';
  const body = info?.body || 'এক ক্লিকে নুসুক রেফারেল কোড কপি করুন, উমরাহ জেতার সুযোগ বাড়ান।';
  const image = info?.image || '';
  return `<!doctype html><html lang="bn"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta property="og:type" content="website">
<meta property="og:url" content="${esc(selfUrl)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(body)}">
${image ? `<meta property="og:image" content="${esc(image)}">` : ''}
<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">
<meta http-equiv="refresh" content="0;url=${esc(dest)}">
</head><body><a href="${esc(dest)}">${esc(title)}</a></body></html>`;
}

/**
 * /api/blood-point/version: the newest published Blood Point app version for muhammadfazal.com/blood-point.
 * The app's server sends no CORS header, so the page cannot ask it from the browser; this asks it at most
 * once in 5 minutes (Cloudflare cache) and returns only { version }. The same rule as ribatulummah.com:
 * update.latest, used only when update.apk is there.
 */
const BLOOD_CONFIG = 'https://app.ribatulummah.com/api/blood/config';
async function bloodPointVersion(request, ctx) {
  const cache = caches.default;
  const key = new Request(new URL('/api/blood-point/version', request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  let version = null;
  try {
    const r = await fetch(BLOOD_CONFIG, { signal: AbortSignal.timeout(2500) });
    if (r.ok) {
      const update = (await r.json())?.update;
      const latest = update?.apk ? update.latest : null;
      if (typeof latest === 'string' && /^\d+(\.\d+){1,3}$/.test(latest)) version = latest;
    }
  } catch {
    /* the page keeps the version it was built with */
  }
  const res = new Response(JSON.stringify({ version }), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': version ? 'public, max-age=300' : 'no-store' },
  });
  if (version) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/blood-point/version') return bloodPointVersion(request, ctx);
    const m = url.pathname.match(/^\/s\/([A-Za-z0-9]{6,20})\/?$/);
    if (!m) return env.ASSETS.fetch(request);

    const ua = request.headers.get('user-agent') || '';
    // Counted only when it really is Facebook's server (its network + crawler name);
    // a fake "facebookexternalhit" from anywhere else just gets the preview page.
    const fromFacebook = request.cf?.asn === FACEBOOK_ASN && FB_CRAWLER.test(ua);
    const isPreviewBot = FB_CRAWLER.test(ua) || OTHER_PREVIEW.test(ua);

    let info = null;
    if (env.NUSUK_CAMP_SECRET && env.SUPABASE_URL && env.SUPABASE_ANON_KEY) {
      try {
        const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/nusuk_camp_hit`, {
          method: 'POST',
          headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
          // Other preview bots (WhatsApp, Telegram…) are not clicks and not Facebook shares: just read the info
          body: JSON.stringify({ p_secret: env.NUSUK_CAMP_SECRET, p_slug: m[1], p_fb: fromFacebook, p_peek: isPreviewBot && !fromFacebook }),
        });
        if (r.ok) info = await r.json();
      } catch {
        /* still send people on */
      }
    }
    const dest = info?.ok && info.dest ? info.dest : `${url.origin}/nusuk/`;
    if (isPreviewBot) {
      return new Response(previewPage(info, url.href, dest), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    return Response.redirect(dest, 302);
  },
};
