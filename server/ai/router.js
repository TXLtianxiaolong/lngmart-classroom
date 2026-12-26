import { findIdentity } from '../bootstrap.js';
import { readLlmConfig, runLlmAssistant } from './llm-client.js';
import { detectBuyerIntent, detectSellerIntent, extractQuoteDraftItems } from './parser.js';

const MAX_TEXT_BODY_BYTES = 65_536;
const MAX_IMAGE_BODY_BYTES = 8_388_608;
const MAX_DATA_URL_LENGTH = 7_200_000;
const MAX_PROMPT_LENGTH = 600;
const MAX_HISTORY_TURNS = 12;
const MAX_ATTACHMENT_NAME_LENGTH = 160;
const MAX_ATTACHMENT_SIZE = 5_242_880;
const ALLOWED_BODY_FIELDS = ['prompt', 'currentPage', 'deliveryAddressId', 'attachment', 'history'];
const ALLOWED_ATTACHMENT_FIELDS = ['name', 'mimeType', 'size', 'dataUrl'];
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const VALID_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const DEFAULT_NOTICE = '本地预设助手 · 模拟 Function Calling（未接入外部 API）';

export class AiAssistantError extends Error {
  constructor(status, code, message, headers) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

function invalid(message) {
  throw new AiAssistantError(400, 'INVALID_INPUT', message);
}

async function readJsonBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new AiAssistantError(415, 'UNSUPPORTED_MEDIA_TYPE', '请提交 JSON 格式的助手请求。');
  }
  let size = 0;
  const chunks = [];
  for await (const part of request) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += chunk.length;
    if (size > MAX_IMAGE_BODY_BYTES) {
      throw new AiAssistantError(413, 'TOO_LARGE', '提交的请求内容超过 8MB 上限。');
    }
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    invalid('无法读取提交的 JSON。');
  }
  if (!data?.attachment?.dataUrl && size > MAX_TEXT_BODY_BYTES) {
    throw new AiAssistantError(413, 'TOO_LARGE', '纯文本请求内容超过 64KB 上限。');
  }
  return data;
}

function checkAllowedFields(data, allowed, message) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((key) => !allowed.includes(key))
  ) {
    invalid(message);
  }
}

function validateAttachment(raw) {
  if (raw === undefined || raw === null) return null;
  checkAllowedFields(raw, ALLOWED_ATTACHMENT_FIELDS, '附件字段不正确。');

  if (typeof raw.name !== 'string') invalid('附件文件名必须是字符串。');
  const name = raw.name.trim();
  if (!name || name.length > MAX_ATTACHMENT_NAME_LENGTH) {
    invalid('附件文件名长度需在 1 至 160 个字符之间。');
  }

  if (typeof raw.mimeType !== 'string' || !ALLOWED_MIME_TYPES.has(raw.mimeType)) {
    invalid('仅支持 PNG、JPEG、WebP 格式的截图。');
  }

  if (!Number.isSafeInteger(raw.size) || raw.size < 1 || raw.size > MAX_ATTACHMENT_SIZE) {
    invalid('截图文件大小需在 1 字节至 5MB 之间。');
  }

  let dataUrl = null;
  if (raw.dataUrl !== undefined && raw.dataUrl !== null) {
    if (
      typeof raw.dataUrl !== 'string' ||
      raw.dataUrl.length > MAX_DATA_URL_LENGTH ||
      !VALID_IMAGE_DATA_URL.test(raw.dataUrl)
    ) {
      invalid('截图图片编码格式不正确。');
    }
    dataUrl = raw.dataUrl;
  }

  return { name, mimeType: raw.mimeType, size: raw.size, ...(dataUrl ? { dataUrl } : {}) };
}

function validateHistory(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) invalid('历史对话格式不正确。');
  const turns = [];
  for (const item of raw.slice(-MAX_HISTORY_TURNS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (!['user', 'assistant'].includes(item.role)) continue;
    if (typeof item.content !== 'string') continue;
    const content = item.content.trim();
    if (!content) continue;
    turns.push({ role: item.role, content: content.slice(0, 1200) });
  }
  return turns;
}

function validatePayload(data) {
  checkAllowedFields(data, ALLOWED_BODY_FIELDS, '提交的请求字段不正确。');

  let prompt = '';
  if (data.prompt !== undefined && data.prompt !== null) {
    if (typeof data.prompt !== 'string') invalid('输入内容必须是文本。');
    prompt = data.prompt.trim();
    if (prompt.length > MAX_PROMPT_LENGTH) {
      invalid('输入内容不能超过 600 个字符。');
    }
  }

  let currentPage = '';
  if (data.currentPage !== undefined && data.currentPage !== null) {
    if (typeof data.currentPage !== 'string') invalid('当前页面标识格式不正确。');
    currentPage = data.currentPage.trim();
  }

  let deliveryAddressId = '';
  if (data.deliveryAddressId !== undefined && data.deliveryAddressId !== null) {
    if (typeof data.deliveryAddressId !== 'string') invalid('收货地标识格式不正确。');
    deliveryAddressId = data.deliveryAddressId.trim();
  }

  const attachment = validateAttachment(data.attachment);
  const history = validateHistory(data.history);

  if (!prompt && !attachment) {
    invalid('请输入文本指令或上传截图后再发送。');
  }

  return { prompt, currentPage, deliveryAddressId, attachment, history };
}

export function createAiAssistantHandler({
  runSellerTool,
  runBuyerTool,
  llmRunner = runLlmAssistant,
  llmConfig,
}) {
  return async function handleAiAssistant(db, request, { nowMs = Date.now() } = {}) {
    if (request.method !== 'POST') {
      throw new AiAssistantError(405, 'METHOD_NOT_ALLOWED', 'AI 助手接口仅支持 POST 请求。', {
        Allow: 'POST',
      });
    }

    const identity = findIdentity(db, request.headers.authorization);
    if (!identity) {
      throw new AiAssistantError(401, 'UNAUTHORIZED', '请选择有效的课堂身份。', {
        'WWW-Authenticate': 'Bearer',
      });
    }

    if (identity.role === 'ops') {
      throw new AiAssistantError(403, 'FORBIDDEN', '运营后台暂不提供 AI 助手服务。');
    }

    const body = await readJsonBody(request);
    const { prompt, currentPage, deliveryAddressId, attachment, history } = validatePayload(body);
    const hasAttachment = Boolean(attachment);

    let fallbackReason = '';
    if (llmRunner && readLlmConfig(llmConfig)) {
      try {
        const llmResult = await llmRunner({
          db,
          identity,
          prompt,
          history,
          attachment,
          currentPage,
          deliveryAddressId,
          nowMs,
          runSellerTool,
          runBuyerTool,
          llmConfig,
        });
        if (llmResult) return llmResult;
      } catch (error) {
        fallbackReason = error?.message || '模型服务暂不可用';
        console.error('[AI fallback]', fallbackReason);
      }
    }

    const noticePrefix = fallbackReason
      ? `真实 AI 暂不可用（${fallbackReason}），已降级为本地规则解析`
      : null;

    if (identity.role === 'seller') {
      const { tool, filters } = detectSellerIntent(prompt, hasAttachment, currentPage);
      let args;
      if (tool === 'draft_quotes') {
        const sites = db
          .prepare(
            'SELECT id, code, name, status FROM source_sites WHERE seller_id = ? ORDER BY id',
          )
          .all(identity.subjectId);
        const { items, unresolved } = extractQuoteDraftItems(prompt, sites, nowMs);
        args = { prompt, currentPage, items, unresolved, hasAttachment, attachment };
      } else {
        args = { prompt, currentPage, ...filters, hasAttachment, attachment };
      }

      const result = await runSellerTool(db, identity.subjectId, tool, args, { nowMs });
      return {
        ...result,
        fulfillmentDrafts: Array.isArray(result?.fulfillmentDrafts) ? result.fulfillmentDrafts : [],
        orderActions: Array.isArray(result?.orderActions) ? result.orderActions : [],
        mode: 'preset',
        role: 'seller',
        notice: noticePrefix ?? result?.notice ?? DEFAULT_NOTICE,
      };
    }

    if (identity.role === 'buyer') {
      const { tool, filters } = detectBuyerIntent(prompt, hasAttachment);
      if (tool === 'unsupported_write') {
        return {
          mode: 'preset',
          role: 'buyer',
          reply: '当前为买家身份，仅支持查询与比对报价、合同及账户余额，不能发布或修改报价。',
          notice: noticePrefix ?? DEFAULT_NOTICE,
          toolCalls: [],
          drafts: [],
          fulfillmentDrafts: [],
          orderActions: [],
          items: [],
          recommendations: [],
          actions: [{ type: 'navigate', label: '查看采购报价', href: '/buyer/?page=quotes' }],
        };
      }

      const result = await runBuyerTool(
        db,
        identity.subjectId,
        tool,
        { prompt, currentPage, ...filters, deliveryAddressId, hasAttachment, attachment },
        { nowMs },
      );
      return {
        ...result,
        fulfillmentDrafts: [],
        orderActions: [],
        mode: 'preset',
        role: 'buyer',
        notice: noticePrefix ?? result?.notice ?? DEFAULT_NOTICE,
      };
    }

    throw new AiAssistantError(403, 'FORBIDDEN', '当前身份不支持使用 AI 助手服务。');
  };
}
