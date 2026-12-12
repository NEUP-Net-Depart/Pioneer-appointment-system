import type { RequestContext, Route } from './route.ts';
import { json, readBody } from '../lib/http.ts';

const staff = (context: RequestContext) =>
  context
    .role('technician')
    .then((actor) => context.services.surveys.staff(actor, context.requestId));
async function write(context: RequestContext) {
  const service = await staff(context);
  await context.limit('write');
  return { service, body: await readBody(context.request, 256 * 1024) };
}
export const surveyRoutes: Route[] = [
  [
    'GET',
    /^\/api\/surveys\/([0-9]{6})\/public\/preview$/,
    async (ctx, [, code]) =>
      json(await ctx.services.surveys.loadPreview(code, ctx.query.preview || ''))
  ],
  [
    'GET',
    /^\/api\/surveys\/([0-9]{6})\/public$/,
    async (ctx, [, code]) => {
      await ctx.limit('surveyRead');
      return json(await ctx.services.surveys.load(code, ctx.query.id || ''));
    }
  ],
  [
    'POST',
    /^\/api\/surveys\/([0-9]{6})\/public\/responses$/,
    async (ctx, [, code]) => {
      await ctx.limit('surveySubmit');
      return json(
        await ctx.services.surveys.submit(
          code,
          ctx.query.id || '',
          ctx.request.headers.get('Idempotency-Key') || '',
          await readBody(ctx.request, 256 * 1024)
        ),
        200
      );
    }
  ],
  ['GET', /^\/api\/surveys$/, async (ctx) => json(await (await staff(ctx)).list())],
  [
    'GET',
    /^\/api\/surveys\/([0-9]{6})\/preview-link$/,
    async (ctx, [, code]) => json(await (await staff(ctx)).previewLink(code))
  ],
  [
    'POST',
    /^\/api\/surveys$/,
    async (ctx) => {
      const { service, body } = await write(ctx);
      return json(await service.create(body), 201);
    }
  ],
  [
    'PATCH',
    /^\/api\/surveys\/([0-9]{6})$/,
    async (ctx, [, code]) => {
      const { service, body } = await write(ctx);
      return json(await service.edit(code, body));
    }
  ],
  [
    'DELETE',
    /^\/api\/surveys\/([0-9]{6})$/,
    async (ctx, [, code]) => {
      const { service, body } = await write(ctx);
      return json(await service.remove(code, body));
    }
  ],
  [
    'PATCH',
    /^\/api\/surveys\/([0-9]{6})\/settings$/,
    async (ctx, [, code]) => {
      const { service, body } = await write(ctx);
      return json(await service.configureCollection(code, body));
    }
  ],
  [
    'PATCH',
    /^\/api\/surveys\/([0-9]{6})\/status$/,
    async (ctx, [, code]) => {
      const { service, body } = await write(ctx);
      return json(await service.collectionStatus(code, body));
    }
  ],
  [
    'GET',
    /^\/api\/survey-appointments$/,
    async (ctx) => json(await (await staff(ctx)).appointments(ctx.query))
  ],
  [
    'GET',
    /^\/api\/survey-assignments$/,
    async (ctx) => json(await (await staff(ctx)).assignments(ctx.query))
  ],
  [
    'POST',
    /^\/api\/survey-assignments\/preview$/,
    async (ctx) => {
      const { service, body } = await write(ctx);
      return json(await service.preview(body));
    }
  ],
  [
    'POST',
    /^\/api\/survey-assignments$/,
    async (ctx) => {
      const { service, body } = await write(ctx);
      return json(await service.generate(body), 201);
    }
  ],
  [
    'POST',
    /^\/api\/survey-assignments\/export$/,
    async (ctx) => {
      const { service, body } = await write(ctx);
      return service.export(body, ctx.url.origin);
    }
  ],
  [
    'POST',
    /^\/api\/survey-assignments\/revoke$/,
    async (ctx) => {
      const { service, body } = await write(ctx);
      return json(await service.revoke(body));
    }
  ],
  [
    'POST',
    /^\/api\/survey-assignments\/([a-f0-9-]{36})\/revoke$/,
    async (ctx, [, id]) => {
      const { service, body } = await write(ctx);
      return json(await service.revoke(body, id));
    }
  ],
  [
    'POST',
    /^\/api\/survey-assignments\/([a-f0-9-]{36})\/regenerate$/,
    async (ctx, [, id]) => {
      const { service, body } = await write(ctx);
      return json(await service.regenerate(id, body));
    }
  ],
  [
    'GET',
    /^\/api\/survey-responses$/,
    async (ctx) => json(await (await staff(ctx)).statistics(ctx.query, ctx.query.analytics === '1'))
  ],
  [
    'GET',
    /^\/api\/survey-responses\/comments$/,
    async (ctx) => json(await (await staff(ctx)).comments(ctx.query))
  ],
  [
    'GET',
    /^\/api\/survey-responses\/([a-f0-9-]{36})$/,
    async (ctx, [, id]) => json(await (await staff(ctx)).detail(id))
  ]
];
