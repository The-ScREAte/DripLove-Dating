// DripLove smart store link: https://www.driplove.love/get
//
// Runs on Cloudflare's edge, in front of the Render static site. A phone that
// taps the link gets the store redirect as the HTTP response itself, with no
// page in between: iPhone/iPad -> App Store, Android -> Google Play. That is
// what makes Instagram's in-app browser treat it like a native store link.
//
// Anyone else (desktop, link-preview crawlers, iPads in desktop mode) falls
// through to the site, where public/get/index.html shows both store buttons
// and keeps the OG tags for link previews.
//
// Deploy: Cloudflare dashboard -> Workers & Pages -> Create -> Worker, paste
// this file, Deploy. Then Settings -> Domains & Routes -> add TWO routes on
// the driplove.love zone:
//     driplove.love/get*
//     www.driplove.love/get*
// Remove: delete the routes (the page fallback keeps /get working).

const APP_STORE = "https://apps.apple.com/app/id6751401155";
const GOOGLE_PLAY =
  "https://play.google.com/store/apps/details?id=com.driplove.dating" +
  "&referrer=utm_source%3Dget_link%26utm_medium%3Dbio";

// Link-preview and search crawlers must see the page, not be bounced to a store.
const CRAWLER =
  /bot|crawl|spider|slurp|facebookexternalhit|facebot|meta-externalagent|whatsapp|telegram|discord|linkedin|preview|embedly|pinterest/i;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const isGetLink = url.pathname === "/get" || url.pathname === "/get/";
    if (!isGetLink || (request.method !== "GET" && request.method !== "HEAD")) {
      return fetch(request);
    }

    const ua = request.headers.get("user-agent") || "";
    let target = null;
    if (!CRAWLER.test(ua)) {
      if (/android/i.test(ua)) target = GOOGLE_PLAY;
      else if (/iphone|ipad|ipod/i.test(ua)) target = APP_STORE;
    }
    if (!target) return fetch(request);

    return new Response(null, {
      status: 302,
      headers: {
        Location: target,
        // The answer depends on the device, so no cache may reuse it for another.
        "Cache-Control": "private, no-store",
        Vary: "User-Agent",
        "X-Robots-Tag": "noindex",
      },
    });
  },
};
