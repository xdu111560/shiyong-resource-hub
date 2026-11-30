'use strict';

class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function httpError(status, code, message, details) {
  return new HttpError(status, code, message, details);
}

function errorBody(err) {
  if (err && err.type === 'entity.too.large') {
    return {
      status: 413,
      body: { error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体超过大小限制' } },
    };
  }
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
    return {
      status: 400,
      body: { error: { code: 'INVALID_JSON', message: '请求体不是合法 JSON' } },
    };
  }
  const status = err instanceof HttpError ? err.status : 500;
  const body = {
    error: {
      code: err instanceof HttpError ? err.code : status === 500 ? 'INTERNAL_ERROR' : 'ERROR',
      message: status === 500 ? '服务器内部错误' : err.message,
    },
  };
  if (err instanceof HttpError && err.details !== undefined) body.error.details = err.details;
  return { status, body };
}

function notFound(message = '未找到') {
  return httpError(404, 'NOT_FOUND', message);
}

module.exports = { HttpError, httpError, errorBody, notFound };
