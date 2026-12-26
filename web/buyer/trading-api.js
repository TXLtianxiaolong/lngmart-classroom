// 买家交易接口封装：同源请求 + 课堂买家身份 + 超时与错误规范化。
// 错误保留服务端 code 与附加字段（如 INSUFFICIENT_BALANCE 的缺口与补款指引），
// 页面按操作者文案展示；金额一律整数分、重量一律整数 kg，由展示层换算。

export class TradingRequestError extends Error {
  constructor(message, { code = null, status = 0, details = {} } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export async function tradingRequest(path, { method = 'GET', body, signal } = {}) {
  const request = new AbortController();
  const cancel = () => request.abort(signal.reason);
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => request.abort(), 8000);
  let response;
  let payload;
  try {
    response = await fetch(path, {
      method,
      mode: 'same-origin',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer classroom-buyer',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: request.signal,
    });
    payload = await response.json();
    request.signal.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    if (request.signal.aborted) throw new TradingRequestError('请求超时，请检查网络后重试。');
    if (error instanceof SyntaxError)
      throw new TradingRequestError('课堂服务返回的数据异常，请稍后重试。');
    throw new TradingRequestError('无法连接课堂服务，请确认服务已启动后重试。');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
  if (!response.ok) {
    const { code, message, ...details } = payload?.error ?? {};
    throw new TradingRequestError(
      typeof message === 'string' && message.trim()
        ? message
        : '课堂服务暂时无法处理该请求，请重试。',
      { code, status: response.status, details },
    );
  }
  return payload;
}
