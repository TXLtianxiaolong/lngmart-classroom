export async function tradeRequest(
  path,
  options = {},
  { method = 'GET', body, headers = {}, binary = false } = {},
) {
  const request = new AbortController();
  const signal = options.signal;
  signal?.throwIfAborted();
  const cancel = () => request.abort(signal.reason);
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => request.abort(), 15000);
  try {
    const response = await fetch(path, {
      method,
      mode: 'same-origin',
      redirect: 'error',
      signal: request.signal,
      headers: {
        ...options.headers,
        ...(body !== undefined && !binary ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: binary ? body : JSON.stringify(body) }),
    });
    if (binary && method === 'GET' && response.ok) return response.blob();
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(payload?.error?.message || '操作未成功，请重新读取资料后重试。');
      error.checkedAt = payload?.error?.checkedAt;
      error.code = payload?.error?.code;
      error.shortfallFen = payload?.error?.shortfallFen ?? payload?.shortfallFen;
      error.status = response.status;
      throw error;
    }
    if (!payload || typeof payload !== 'object')
      throw new Error('课堂服务返回的数据不完整，请重试。');
    return payload;
  } catch (error) {
    signal?.throwIfAborted();
    if (request.signal.aborted)
      throw new Error('请求超时，结果可能已保存。请使用原请求重试或刷新核对，勿重复新建。');
    if (error instanceof TypeError) throw new Error('无法连接课堂服务，请恢复连接后重试。');
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
