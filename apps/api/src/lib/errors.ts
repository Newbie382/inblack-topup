import { Request, Response, NextFunction } from 'express';

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly title: string,
    public readonly detail: string,
    public readonly extraHeaders?: Record<string, string>
  ) {
    super(detail);
  }
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof AppError) {
    if (err.extraHeaders) {
      for (const [k, v] of Object.entries(err.extraHeaders)) {
        res.setHeader(k, v);
      }
    }
    res.status(err.status).type('application/problem+json').json({
      type: `https://inblackm.local/errors/${err.code}`,
      title: err.title,
      status: err.status,
      detail: err.detail,
      code: err.code,
      instance: req.originalUrl,
    });
    return;
  }

  console.error(JSON.stringify({
    level: 'error',
    request_id: req.headers['x-request-id'],
    message: err instanceof Error ? err.message : 'Unknown error',
    timestamp: new Date().toISOString(),
  }));

  res.status(500).type('application/problem+json').json({
    type: 'https://inblackm.local/errors/INTERNAL_SERVER_ERROR',
    title: 'Internal Server Error',
    status: 500,
    detail: 'An unexpected error occurred',
    code: 'INTERNAL_SERVER_ERROR',
    instance: req.originalUrl,
  });
}