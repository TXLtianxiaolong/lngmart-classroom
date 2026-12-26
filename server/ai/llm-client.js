import { beijingDay } from '../bootstrap.js';
import { parseYuanToFen } from './parser.js';

const MAX_TOOL_ROUNDS = 5;
const DEFAULT_TIMEOUT_MS = 45_000;

function formatBeijingNow(nowMs) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).format(nowMs);
}

export function readLlmConfig(override = {}) {
  const baseUrl = (override.baseUrl ?? process.env.CLASSROOM_AI_BASE_URL ?? '')
    .trim()
    .replace(/\/+$/, '');
  const apiKey = (override.apiKey ?? process.env.CLASSROOM_AI_API_KEY ?? '').trim();
  const model = (override.model ?? process.env.CLASSROOM_AI_MODEL ?? '').trim();
  if (!baseUrl || !apiKey || !model) return null;
  const reasoningEffort = (
    override.reasoningEffort ??
    process.env.CLASSROOM_AI_REASONING_EFFORT ??
    'low'
  ).trim();
  const userAgent = (
    override.userAgent ??
    process.env.CLASSROOM_AI_USER_AGENT ??
    (baseUrl.includes('api.kimi.com/coding') ? 'claude-code/1.0' : 'lngmart-classroom/1.0')
  ).trim();
  const timeoutMs = Number(
    override.timeoutMs ?? process.env.CLASSROOM_AI_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS,
  );
  return {
    baseUrl,
    apiKey,
    model,
    reasoningEffort: reasoningEffort || null,
    userAgent,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
  };
}

const SELLER_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'list_source_sites',
      description:
        '查询当前卖家的货源地档案列表（含 id、编码、名称、区域与启用/停用状态）。在起草报价前，如不确定货源地 ID 请先调用此工具获取真实 sourceSiteId。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '可选：按名称、编码或区域筛选' },
          status: {
            type: 'string',
            enum: ['ENABLED', 'DISABLED'],
            description: '可选：按启用状态筛选',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'draft_quotes',
      description:
        '为卖家生成待人工审核的报价草稿并执行风控预检（停用货源拦截、替代旧有效价提醒、异常低价预警、不可配送提醒、合同到期校验）。本工具只生成草稿，不会直接写入数据库。',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            description: '待起草的报价条目列表',
            items: {
              type: 'object',
              properties: {
                sourceSiteId: {
                  type: 'string',
                  description: '货源地 ID，如 source-01（可先调用 list_source_sites 获取）',
                },
                exFactoryYuanPerTon: {
                  type: 'number',
                  description: '出厂价，单位：元/吨，例如 4800 或 4800.5',
                },
                validUntil: {
                  type: 'string',
                  description:
                    '报价有效期截止时间，必须为包含时区的 ISO 8601 时间戳，如 2026-12-27T18:00:00+08:00；若用户未指定则默认 24 小时后',
                },
              },
              required: ['sourceSiteId', 'exFactoryYuanPerTon', 'validUntil'],
            },
          },
          unresolved: {
            type: 'array',
            items: { type: 'string' },
            description: '无法识别或缺少必要信息的片段说明',
          },
        },
        required: ['items'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_quotes',
      description:
        '查询当前卖家已发布的历史与有效报价列表（含报价编码、货源、出厂价、状态、启用线路数）。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '可选：按货源名称、编码或报价编码筛选' },
          status: {
            type: 'string',
            enum: ['ACTIVE', 'UNROUTABLE', 'SUPERSEDED', 'REVOKED', 'EXPIRED', 'SOURCE_DISABLED'],
            description: '可选：按报价状态筛选',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_routes',
      description: '查询当前卖家的配送线路、配送区域和每吨运费（不含买家收货站隐私明细）。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '可选：按货源名、线路编码或配送省市区筛选' },
          status: {
            type: 'string',
            enum: ['ENABLED', 'DISABLED', 'SOURCE_DISABLED'],
            description: '可选：按线路状态筛选',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_orders',
      description:
        '查询归属当前卖家的采购订单列表（含订单号、状态、买家企业、货源地、收货站、采购吨数、到站价、预计货款与已填装卸凭证）。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'draft_fulfillment',
      description:
        '为卖家订单起草首次提交（IN_FULFILLMENT）或买家确认前修改（PENDING_BUYER_CONFIRM，自动合并保留原凭证字段）的装卸凭证草稿，并执行只读状态核验与按合同口径的精确结算试算。本工具不写入数据库，若不确定订单号请先调用 list_orders。',
      parameters: {
        type: 'object',
        properties: {
          orderRef: {
            type: 'string',
            description:
              '目标订单号（如 ORD-001）或订单 ID；可选，不传时若本方仅有唯一可履约/待确认订单将自动匹配',
          },
          loadedTons: {
            type: 'number',
            description: '实际装货净重，单位：吨，范围 0.1 至 500，最多两位小数，例如 20.15',
          },
          unloadedTons: {
            type: 'number',
            description: '实际卸货净重，单位：吨，范围 0.1 至 500，最多两位小数，例如 19.95',
          },
          loadingVoucherNo: {
            type: 'string',
            description: '装货凭证号 / 装车磅单号（1 至 64 个字符）',
          },
          unloadingVoucherNo: {
            type: 'string',
            description: '卸货凭证号 / 卸车磅单号（1 至 64 个字符）',
          },
          vehiclePlate: {
            type: 'string',
            description: '可选：配送车牌号，如 沪A88201',
          },
          sealNo: {
            type: 'string',
            description: '可选：铅封号',
          },
          fulfillmentNote: {
            type: 'string',
            description: '可选：履约备注（不超过 200 字符）',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'prepare_order_action',
      description:
        '为卖家订单生成「确认接单（accept，要求 PENDING_ACCEPTANCE）」或「确认开始配送（start，要求 ACCEPTED）」的人工确认动作卡片。本工具严格只读、不写入数据库，且不可跳过状态机或触发资金终审。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['accept', 'start'],
            description: '操作类型：accept 表示接单，start 表示开始配送',
          },
          orderRef: {
            type: 'string',
            description: '目标订单号（如 ORD-001）或订单 ID；可选，不传时若唯一则自动匹配',
          },
          vehiclePlate: {
            type: 'string',
            description: '可选：开始配送时可填写的配送车牌号，如 沪A88201',
          },
          sealNo: {
            type: 'string',
            description: '可选：开始配送时可填写的铅封号',
          },
        },
        required: ['action'],
      },
    },
  },
];

const BUYER_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'query_buyer_quotes',
      description:
        '查询买家可用收货站的有效报价，返回最低到站价（出厂价+运费）以及按采购吨数精确试算的预计货款、可用余额与还需备款额。',
      parameters: {
        type: 'object',
        properties: {
          stationKeyword: {
            type: 'string',
            description: '可选：收货站名称/区县/编码关键词，如 太仓、锡山、嘉善',
          },
          deliveryAddressId: { type: 'string', description: '可选：指定收货站 ID，如 address-01' },
          tons: { type: 'number', description: '采购吨数，默认 20，范围 0.1 至 500' },
          compareAll: {
            type: 'boolean',
            description: '为 true 时对比当前买家所有可用收货站的报价',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_buyer_profile',
      description:
        '查询当前买家企业的审核状态、购销合同状态/结算口径/到期日及资金账户总余额、冻结金额与可用余额。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_delivery_addresses',
      description: '查询当前买家所有可用的收货站列表。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_buyer_orders',
      description:
        '查询当前买家提交的采购订单列表（含订单号、状态、采购吨数、到站价、预计货款与冻结金额）。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
];

function buildSystemPrompt(role, { currentPage, deliveryAddressId, nowMs }) {
  const today = beijingDay();
  const beijingNow = formatBeijingNow(nowMs);
  if (role === 'seller') {
    return [
      '你是「易采气 LNG 配送工作台」的卖家业务 AI 助手，使用简洁清晰的简体中文回复。',
      `当前北京时间：${beijingNow}（日历日 ${today}，时区 +08:00）；卖家当前所在页面：${currentPage || '未知'}。`,
      '工作原则：',
      '1. 必须优先调用工具查询真实业务数据，绝不编造货源地、价格、线路或订单数据。',
      '2. 报价起草：当卖家通过文字、语音或报价单截图要求发布/起草报价时，先调用 list_source_sites 核对真实 sourceSiteId（如尚未查询），再调用 draft_quotes 生成待审核报价草稿卡片；停用货源、异常低价或未指明有效期（默认明天 18:00+08:00）也如实传入让服务端风控预检。',
      '3. 订单履约装卸凭证：当卖家通过文字、语音或磅单/过磅凭证截图要求填写、提交或修改装卸凭证（装货净重、卸货净重、装/卸货凭证号、车牌号、铅封号、备注）时，先调用 list_orders 确认本方目标订单号与状态，再调用 draft_fulfillment 生成装卸凭证草稿卡片（待买家确认订单仅传需要修改的字段即可自动保留原凭证其他字段）。',
      '4. 接单与开始配送：当卖家明确要求接单或开始配送时，先调用 list_orders 核对订单，再调用 prepare_order_action 生成「确认接单」或「确认开始配送」确认卡片；切勿替用户触发买家确认或最终结算扣款。',
      '5. 所有写操作（发布报价、接单、开始配送、提交/修改装卸凭证）均由用户核对下方卡片后手动点击确认按钮执行，绝不能声称已直接写入数据库。',
      '6. 严守隐私边界：卖家不能查看买家未下单前的收货站明细；回复简洁、重点突出（金额带单位 元/吨 或 元），不输出冗长 JSON。',
    ].join('\n');
  }
  return [
    '你是「易采气 LNG 配送工作台」的买家采购 AI 助手，使用简洁清晰的简体中文回复。',
    `当前北京时间：${beijingNow}（日历日 ${today}，时区 +08:00）；买家当前所在页面：${currentPage || '未知'}；当前选中收货站 ID：${deliveryAddressId || '未指定'}。`,
    '工作原则：',
    '1. 必须通过调用工具获取真实报价、收货站、合同、余额和订单数据，绝不编造价格或余额。',
    '2. 买家查价、比价、算备款或上传采购需求/报价截图时，调用 query_buyer_quotes 获取真实到站价与整数分试算结果，清晰说明出厂价、每吨运费、到站价、预计货款与还需备款额，并引导用户点击卡片中的「查看该站报价」或前往报价页下单。',
    '3. 买家无权发布或修改报价；若用户要求发价，礼貌说明权限边界。',
    '4. 回复简洁明了，金额标明单位（元/吨 或 元），避免输出冗长 JSON。',
  ].join('\n');
}

function normalizeIsoDeadline(raw, fallbackIso) {
  if (typeof raw !== 'string' || !raw.trim()) return fallbackIso;
  const trimmed = raw.trim();
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  // Try treating bare YYYY-MM-DD HH:mm as Beijing time
  const bare = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (bare) {
    const [, y, m, d, h, min, s = '00'] = bare;
    const ms = Date.parse(`${y}-${m}-${d}T${h}:${min}:${s}+08:00`);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return fallbackIso;
}

function normalizeSellerToolArgs(db, sellerId, toolName, rawArgs, nowMs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  if (toolName === 'draft_fulfillment') {
    const normalized = { hasAttachment: false };
    if (typeof args.orderRef === 'string' && args.orderRef.trim()) {
      normalized.orderRef = args.orderRef.trim();
    }
    if (args.loadedTons !== undefined && args.loadedTons !== null && args.loadedTons !== '') {
      normalized.loadedTons = args.loadedTons;
    }
    if (args.unloadedTons !== undefined && args.unloadedTons !== null && args.unloadedTons !== '') {
      normalized.unloadedTons = args.unloadedTons;
    }
    if (typeof args.loadingVoucherNo === 'string' && args.loadingVoucherNo.trim()) {
      normalized.loadingVoucherNo = args.loadingVoucherNo.trim();
    }
    if (typeof args.unloadingVoucherNo === 'string' && args.unloadingVoucherNo.trim()) {
      normalized.unloadingVoucherNo = args.unloadingVoucherNo.trim();
    }
    if (typeof args.vehiclePlate === 'string' && args.vehiclePlate.trim()) {
      normalized.vehiclePlate = args.vehiclePlate.trim();
    }
    if (typeof args.sealNo === 'string' && args.sealNo.trim()) {
      normalized.sealNo = args.sealNo.trim();
    }
    if (typeof args.fulfillmentNote === 'string' && args.fulfillmentNote.trim()) {
      normalized.fulfillmentNote = args.fulfillmentNote.trim();
    }
    return normalized;
  }
  if (toolName === 'prepare_order_action') {
    const normalized = {
      action: typeof args.action === 'string' ? args.action.trim().toLowerCase() : '',
    };
    if (typeof args.orderRef === 'string' && args.orderRef.trim()) {
      normalized.orderRef = args.orderRef.trim();
    }
    if (typeof args.vehiclePlate === 'string' && args.vehiclePlate.trim()) {
      normalized.vehiclePlate = args.vehiclePlate.trim();
    }
    if (typeof args.sealNo === 'string' && args.sealNo.trim()) {
      normalized.sealNo = args.sealNo.trim();
    }
    return normalized;
  }
  if (toolName !== 'draft_quotes') return args;

  const sites = db
    .prepare('SELECT id, code, name FROM source_sites WHERE seller_id = ? ORDER BY id')
    .all(sellerId);
  const byId = new Map(sites.map((site) => [site.id, site]));
  const byCode = new Map(sites.map((site) => [site.code.toUpperCase(), site]));
  const fallbackIso = new Date(nowMs + 24 * 60 * 60 * 1000).toISOString();

  const items = [];
  const unresolved = Array.isArray(args.unresolved)
    ? args.unresolved.filter((entry) => typeof entry === 'string' && entry.trim())
    : [];

  for (const entry of Array.isArray(args.items) ? args.items : []) {
    if (!entry || typeof entry !== 'object') continue;
    const rawSite = String(entry.sourceSiteId ?? '').trim();
    const matched =
      byId.get(rawSite) ??
      byCode.get(rawSite.toUpperCase()) ??
      sites.find(
        (site) =>
          rawSite &&
          (site.name.includes(rawSite) ||
            rawSite.includes(site.name.replace(/课堂|LNG|接收站|配送库|液化工厂|\s+/g, ''))),
      );
    const fen =
      Number.isSafeInteger(entry.exFactoryFenPerTon) && entry.exFactoryFenPerTon > 0
        ? entry.exFactoryFenPerTon
        : parseYuanToFen(String(entry.exFactoryYuanPerTon ?? ''));
    if (!matched || fen === null) {
      unresolved.push(rawSite || JSON.stringify(entry));
      continue;
    }
    items.push({
      sourceSiteId: matched.id,
      exFactoryFenPerTon: fen,
      validUntil: normalizeIsoDeadline(entry.validUntil, fallbackIso),
    });
  }
  return { items, unresolved, hasAttachment: false };
}

function normalizeBuyerToolArgs(toolName, rawArgs, defaultDeliveryAddressId) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  if (toolName !== 'query_buyer_quotes') return args;
  const keyword = typeof args.stationKeyword === 'string' ? args.stationKeyword.trim() : '';
  const compareAll = args.compareAll === true;
  const promptParts = [];
  if (compareAll) promptParts.push('对比全部收货站');
  if (keyword) promptParts.push(keyword);
  const tons =
    typeof args.tons === 'number' &&
    Number.isFinite(args.tons) &&
    args.tons >= 0.1 &&
    args.tons <= 500
      ? Math.round(args.tons * 100) / 100
      : 20;
  return {
    prompt: promptParts.join(' '),
    keyword,
    tons,
    deliveryAddressId:
      typeof args.deliveryAddressId === 'string' && args.deliveryAddressId.trim()
        ? args.deliveryAddressId.trim()
        : compareAll || keyword
          ? ''
          : defaultDeliveryAddressId || '',
    hasAttachment: false,
  };
}

function summarizeToolResultForLlm(toolName, result) {
  return {
    tool: toolName,
    reply: result.reply,
    drafts: result.drafts,
    fulfillmentDrafts: result.fulfillmentDrafts ?? [],
    orderActions: result.orderActions ?? [],
    items: result.items,
    recommendations: result.recommendations,
  };
}

async function callChatCompletions(config, payload, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const response = await fetchImpl(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
        'User-Agent': config.userAgent,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const msg = data?.error?.message || `HTTP ${response.status}`;
      throw new Error(`模型服务返回错误：${msg}`);
    }
    const message = data?.choices?.[0]?.message;
    if (!message || typeof message !== 'object') {
      throw new Error('模型服务返回了空响应。');
    }
    return message;
  } finally {
    clearTimeout(timer);
  }
}

export async function runLlmAssistant({
  db,
  identity,
  prompt,
  history = [],
  attachment = null,
  currentPage = '',
  deliveryAddressId = '',
  nowMs = Date.now(),
  runSellerTool,
  runBuyerTool,
  llmConfig,
  fetchImpl = fetch,
}) {
  const config = readLlmConfig(llmConfig);
  if (!config) return null;

  const tools = identity.role === 'seller' ? SELLER_TOOL_SCHEMAS : BUYER_TOOL_SCHEMAS;
  const messages = [
    {
      role: 'system',
      content: buildSystemPrompt(identity.role, { currentPage, deliveryAddressId, nowMs }),
    },
  ];

  for (const turn of Array.isArray(history) ? history.slice(-10) : []) {
    if (!turn || !['user', 'assistant'].includes(turn.role)) continue;
    const text = typeof turn.content === 'string' ? turn.content.trim() : '';
    if (!text) continue;
    messages.push({ role: turn.role, content: text.slice(0, 1200) });
  }

  const userText =
    prompt ||
    (identity.role === 'seller'
      ? '请识别这张图片中的业务信息：如果是 LNG 报价单，请匹配本方货源地并调用 draft_quotes 生成待审核报价草稿；如果是装卸磅单或过磅凭证，请先调用 list_orders 核对订单并调用 draft_fulfillment 提取装卸净重、凭证号、车牌号与铅封号生成装卸凭证草稿。'
      : '请识别这张图片中的采购或报价信息，结合系统真实有效报价与我的余额给出比价和备款建议。');

  if (attachment?.dataUrl) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: userText },
        { type: 'image_url', image_url: { url: attachment.dataUrl } },
      ],
    });
  } else {
    messages.push({ role: 'user', content: userText });
  }

  const allToolCalls = [];
  let latestDrafts = [];
  let latestFulfillmentDrafts = [];
  let latestOrderActions = [];
  let latestItems = [];
  let latestRecommendations = [];
  const actionsByKey = new Map();

  let finalReply = '';
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const requestPayload = {
      model: config.model,
      messages,
      tools,
      tool_choice: 'auto',
      ...(config.reasoningEffort ? { reasoning_effort: config.reasoningEffort } : {}),
    };
    const assistantMsg = await callChatCompletions(config, requestPayload, fetchImpl);
    const toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];

    if (!toolCalls.length) {
      finalReply = typeof assistantMsg.content === 'string' ? assistantMsg.content.trim() : '';
      break;
    }

    messages.push({
      role: 'assistant',
      content: assistantMsg.content ?? '',
      ...(assistantMsg.reasoning_content
        ? { reasoning_content: assistantMsg.reasoning_content }
        : {}),
      tool_calls: toolCalls,
    });

    for (const call of toolCalls) {
      const toolName = call?.function?.name ?? '';
      let parsedArgs = {};
      try {
        parsedArgs = call?.function?.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        parsedArgs = {};
      }

      let toolResult;
      if (identity.role === 'seller') {
        const allowed = new Set([
          'list_source_sites',
          'draft_quotes',
          'list_quotes',
          'list_routes',
          'list_orders',
          'draft_fulfillment',
          'prepare_order_action',
        ]);
        if (!allowed.has(toolName)) {
          toolResult = {
            reply: `不支持的工具：${toolName}`,
            toolCalls: [],
            drafts: [],
            fulfillmentDrafts: [],
            orderActions: [],
            items: [],
            recommendations: [],
            actions: [],
          };
        } else {
          const normalized = normalizeSellerToolArgs(
            db,
            identity.subjectId,
            toolName,
            parsedArgs,
            nowMs,
          );
          toolResult = runSellerTool(db, identity.subjectId, toolName, normalized, { nowMs });
        }
      } else {
        const allowed = new Set([
          'query_buyer_quotes',
          'get_buyer_profile',
          'list_delivery_addresses',
          'list_buyer_orders',
        ]);
        if (!allowed.has(toolName)) {
          toolResult = {
            reply: `买家身份无权调用工具：${toolName}`,
            toolCalls: [],
            drafts: [],
            fulfillmentDrafts: [],
            orderActions: [],
            items: [],
            recommendations: [],
            actions: [],
          };
        } else {
          const normalized = normalizeBuyerToolArgs(toolName, parsedArgs, deliveryAddressId);
          toolResult = runBuyerTool(db, identity.subjectId, toolName, normalized, { nowMs });
        }
      }

      if (Array.isArray(toolResult.toolCalls) && toolResult.toolCalls.length) {
        allToolCalls.push(...toolResult.toolCalls);
      } else if (toolName) {
        allToolCalls.push({ name: toolName, arguments: parsedArgs, summary: toolResult.reply });
      }
      if (Array.isArray(toolResult.drafts) && toolResult.drafts.length) {
        latestDrafts = toolResult.drafts;
      }
      if (Array.isArray(toolResult.fulfillmentDrafts) && toolResult.fulfillmentDrafts.length) {
        latestFulfillmentDrafts = toolResult.fulfillmentDrafts;
      }
      if (Array.isArray(toolResult.orderActions) && toolResult.orderActions.length) {
        latestOrderActions = toolResult.orderActions;
      }
      if (Array.isArray(toolResult.items) && toolResult.items.length) {
        latestItems = toolResult.items;
      }
      if (Array.isArray(toolResult.recommendations) && toolResult.recommendations.length) {
        latestRecommendations = toolResult.recommendations;
      }
      for (const action of Array.isArray(toolResult.actions) ? toolResult.actions : []) {
        const key = `${action.type}:${action.href ?? action.deliveryAddressId ?? action.label}`;
        actionsByKey.set(key, action);
      }

      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(summarizeToolResultForLlm(toolName, toolResult)),
      });
    }
  }

  return {
    mode: 'llm',
    model: config.model,
    role: identity.role,
    reply: finalReply || '已完成查询，请查看下方结构化结果。',
    notice: `真实 AI · ${config.model}（Function Calling）`,
    toolCalls: allToolCalls,
    drafts: latestDrafts,
    fulfillmentDrafts: latestFulfillmentDrafts,
    orderActions: latestOrderActions,
    items: latestItems,
    recommendations: latestRecommendations,
    actions: [...actionsByKey.values()],
  };
}
