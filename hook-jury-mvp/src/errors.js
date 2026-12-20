export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.expose = true;
    this.extra = extra;
  }
}

// Safe error handler: users get a friendly message, never stack traces or
// internals. Unexpected errors are logged without request bodies.
export function errorHandler(log) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    let status = err.status || err.statusCode || 500;
    let message = err.expose ? err.message : 'Something went wrong. Please try again.';
    if (err.code === 'LIMIT_FILE_SIZE') { status = 413; message = 'That file is too large.'; }
    else if (err.name === 'MulterError') { status = 400; message = 'That upload was not accepted.'; }
    else if (err.type === 'entity.too.large') { status = 413; message = 'Request too large.'; }
    else if (err.type === 'entity.parse.failed') { status = 400; message = 'Invalid request.'; }
    if (status >= 500 && !err.expose) log.error(`[error] ${req.method} ${req.path}: ${err.stack || err.message}`);
    if (res.headersSent) return;
    res.status(status).json({ error: message, ...(err.extra || {}) });
  };
}
