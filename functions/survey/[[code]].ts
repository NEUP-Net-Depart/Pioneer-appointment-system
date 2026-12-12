import type { Fetcher, PagesFunction } from '@cloudflare/workers-types';
import type { PioneerEnvironment } from '../../src/platform/environment.ts';
import { surveyLinkShowsNotFound } from '../../shared/surveys.ts';
import { surveyRepository } from '../../src/db/surveys.ts';
import { findSurveyPreview, validSurveyLink } from '../../src/modules/surveys/public.ts';

type Environment = Pick<PioneerEnvironment, 'DB'> & { ASSETS: Fetcher };

export const onRequest: PagesFunction<Environment> = async ({ request, env }) => {
  if (!['GET', 'HEAD'].includes(request.method))
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });

  const url = new URL(request.url);
  const code = url.pathname.match(/^\/survey\/([^/]+)\/?$/)?.[1] ?? '';
  const ids = url.searchParams.getAll('id');
  const id = ids.length === 1 ? ids[0] : '';
  const previews = url.searchParams.getAll('preview');
  const repo = () => surveyRepository(env.DB.withSession('first-primary'));
  let found = false;
  if (previews.length === 1 && !ids.length) {
    found = !!(await findSurveyPreview(repo(), code, previews[0]));
  } else if (!previews.length && validSurveyLink(code, id)) {
    const status = await repo().publicStatus(new Date().toISOString(), code, id);
    found = status !== null && !surveyLinkShowsNotFound(status);
  }
  const asset = await env.ASSETS.fetch(new URL(found ? '/survey/' : '/404', url).href, {
    method: request.method
  });
  return new Response(asset.body, {
    status: !found && asset.ok ? 404 : asset.status,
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
