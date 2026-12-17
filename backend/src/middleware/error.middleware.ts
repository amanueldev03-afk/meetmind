import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

interface JsonSyntaxError extends SyntaxError {
  status?: number;
  body?: unknown;
}

function isMalformedJsonError(error: unknown): error is JsonSyntaxError {
  return (
    error instanceof SyntaxError &&
    'body' in error &&
    (error as JsonSyntaxError).status === 400
  );
}

export const globalErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'Invalid request data.',
      details: err.issues,
    });
    return;
  }

  if (isMalformedJsonError(err)) {
    res.status(400).json({
      error: 'Malformed JSON request body.',
    });
    return;
  }

  console.error('Unhandled API error:', err);
  res.status(500).json({
    error: 'Internal server error.',
  });
};

