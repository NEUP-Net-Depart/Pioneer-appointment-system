import type { Fetcher, PagesFunction } from '@cloudflare/workers-types';

export const onRequest: PagesFunction<{ ASSETS: Fetcher }> = async ({ request, env, params }) => {
  if (!['GET', 'HEAD'].includes(request.method))
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  if (typeof params.code !== 'string' || !/^[0-9]{6}$/.test(params.code))
    return new Response('页面不存在', { status: 404 });
  const asset = await env.ASSETS.fetch(new URL('/survey/', request.url).href, {
    method: request.method
  });
  return new Response(asset.body, {
    status: asset.status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-Robots-Tag': 'noindex, nofollow',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
    }
  });
};
