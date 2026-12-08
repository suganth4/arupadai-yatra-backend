import type { Express } from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import type { Env } from './env.ts';
import { apiDocument } from './openapi.ts';

export function mountSwagger(app: Express, env: Env) {
  if (env.NODE_ENV === 'production' || !(env.SWAGGER_ENABLED ?? env.NODE_ENV === 'development')) return;
  app.get('/openapi.json', (_req, res) => res.json(apiDocument));
  app.use(
    '/api-docs',
    helmet.contentSecurityPolicy({
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        upgradeInsecureRequests: null,
      },
    }),
    swaggerUi.serve,
    swaggerUi.setup(apiDocument, {
      swaggerOptions: { persistAuthorization: false },
      customSiteTitle: 'Arupadai Yatra API',
    }),
  );
}
