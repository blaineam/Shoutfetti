// A network that will not take http://localhost as a sign-in return address (TikTok, and Facebook or Instagram once the app is live)
// takes an https address of yours instead. This page lives on your Cloudflare Worker and does one thing: it hands the visitor on to
// the Shoutfetti app on their own computer. It never sees anything it can keep, and it can only ever send people to localhost.
//
//   https://<worker>/oauth-relay/47821/api/social/tiktok/callback?code=…&state=…
//     →  http://localhost:47821/api/social/tiktok/callback?code=…&state=…
const PATH = /^\/oauth-relay\/(\d{4,5})\/api\/social\/([a-z]{3,12})\/callback$/;

export function relay(request: Request): Response | null {
  const url = new URL(request.url);
  const match = url.pathname.match(PATH);
  if (!match) return null;
  const port = Number(match[1]);
  if (request.method !== 'GET' || port < 1024 || port > 65535) return new Response('Not allowed', { status: 400 });
  const target = `http://localhost:${port}/api/social/${match[2]}/callback${url.search}`;
  return new Response(null, { status: 302, headers: { location: target, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}
