export class AppError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

export function errorBody(err) {
  return {
    error: {
      code: err.code || 'INTERNAL',
      message: err.message || 'Something went wrong. Try again.',
      ...(err.extra || {}),
    },
  };
}
