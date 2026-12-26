export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function invalid(message, details) {
  return new HttpError(400, 'INVALID_INPUT', message, details);
}

export function unauthorized(message = '请选择有效的课堂身份。') {
  return new HttpError(401, 'UNAUTHORIZED', message);
}

export function forbidden(message = '当前身份无权执行该操作。') {
  return new HttpError(403, 'FORBIDDEN', message);
}

export function readOnly(message = '当前实例仅供查看，不能写入交易数据。') {
  return new HttpError(403, 'READ_ONLY', message);
}

export function notFound(message = '没有找到这个资源。') {
  return new HttpError(404, 'NOT_FOUND', message);
}

export function conflict(code, message, details) {
  const resolved = ['CONFLICT', 'STATE_CONFLICT', 'STALE_VERSION', 'PRICE_CHANGED'].includes(code)
    ? code
    : 'CONFLICT';
  return new HttpError(409, resolved, message, details);
}

export function stateConflict(message, details) {
  return new HttpError(409, 'STATE_CONFLICT', message, details);
}

export function payloadTooLarge(message = '提交的内容过大。') {
  return new HttpError(413, 'PAYLOAD_TOO_LARGE', message);
}

export function unsupportedMediaType(message, details) {
  return new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', message, details);
}
