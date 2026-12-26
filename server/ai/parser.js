const MAX_FEN = 100_000_000;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const MIN_TONS = 0.1;
const MAX_TONS = 500;

const EXPLICIT_DATETIME_RE = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2}))/;
const RELATIVE_DAY_RE =
  /(今天|今日|明天|明日|后天)\s*(上午|早上|中午|下午|晚上|晚)?\s*(?:(\d{1,2})[:：](\d{2})|(\d{1,2})点(?:(半)|(\d{1,2})(?:分|(?!\d)))?)?/;
const HOURS_LATER_RE = /(\d{1,2})\s*(?:个)?小时后/;

const SELLER_ORDER_RE = /订单|履约|接单|配送进度|交割/;
const SELLER_FULFILLMENT_RE =
  /装卸凭证|装货凭证|卸货凭证|装车凭证|卸车凭证|装货单|卸货单|装车单|卸车单|装车磅单|卸车磅单|过磅单|磅单|装货净重|卸货净重|装车净重|卸车净重|修改凭证|更正凭证|改一下凭证|改凭证|提交凭证|填写凭证|录入凭证|补录凭证|上传凭证|铅封/;
const SELLER_FULFILLMENT_VERB_RE =
  /填|提交|录入|补录|起草|生成|修改|更正|改|更新|上传|识别|草稿|核算|重算/;
const SELLER_QUERY_ONLY_RE = /查询|查看|看一下|看下|看看|有哪些|有几笔|多少笔|列表|状态|进度|情况/;
const ORDER_REF_RE = /\b(ORD-[A-Z0-9-]+)\b/i;
const VEHICLE_PLATE_LABELED_RE =
  /(?:车牌号?|槽车号?|配送车牌)\s*(?:改为|改成|更正为|修改为|为|是|[:：])?\s*([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-HJ-NP-Z][·•\-\s]?[A-HJ-NP-Z0-9]{4,6}[挂学警港澳]?)/i;
const VEHICLE_PLATE_PLAIN_RE =
  /([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-HJ-NP-Z][·•-]?(?:[A-HJ-NP-Z0-9]{5,6}[挂学警港澳]?|[A-HJ-NP-Z0-9]{4}[挂学警港澳]))/;
const SEAL_NO_RE =
  /(?:铅封号?|封签号?)\s*(?:改为|改成|更正为|修改为|为|是|[:：#])?\s*([A-Za-z0-9][A-Za-z0-9_-]{1,63})/i;
const SELLER_ROUTE_RE = /线路|运费|配送区域|\broute\b|RTE-/i;
const SELLER_SOURCE_RE = /货源地|站点档案|有哪些货源|停用货源|启用货源|货源列表|货源档案|SRC-/i;
const SELLER_QUOTE_QUERY_RE =
  /查|看|有哪些|当前|现在|历史|已替代|替代|已作废|作废|过期|不可配送|列表|有效/;
const SELLER_PUBLISH_VERB_RE =
  /发布报价|新增报价|修改报价|发个价|报个价|调价|改价|出厂价\s*\d|发|报/;

const BUYER_WRITE_RE =
  /发布报价|发个价|帮我发价|新增报价|修改报价|发报价|报个价|调价|改价|创建报价|新建报价/;
const BUYER_ORDER_RE = /订单|下单|履约|交割/;
const BUYER_ADDRESS_RE = /收货地|收货站列表|有哪些站|有哪些收货站|地址|收货点|DST-/i;
const BUYER_PROFILE_RE = /资料|合同|结算方式|结算口径|余额|冻结|资质|审核状态|账户/;
const BUYER_PRICE_OR_QUOTE_RE =
  /报价|到站价|出厂价|单价|比价|比对|最便宜|最低价|便宜|备款|备多少钱|多少钱|价格|查价|运费|买\s*\d|采购/;

function buildBeijingIso(year, month, day, hour, minute) {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute)
  ) {
    return null;
  }
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0) - BEIJING_OFFSET_MS;
  return new Date(utcMs).toISOString();
}

export function parseYuanToFen(text) {
  if (typeof text !== 'string' && typeof text !== 'number') return null;
  const trimmed = String(text).trim();
  if (!trimmed) return null;
  if (trimmed.includes(',') && !/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(trimmed)) {
    return null;
  }
  const normalized = trimmed.replace(/,/g, '');
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;

  const yuanPart = Number(match[1]);
  const fenPart = Number((match[2] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(yuanPart) || yuanPart > Math.floor(MAX_FEN / 100)) return null;

  const fen = yuanPart * 100 + fenPart;
  if (!Number.isSafeInteger(fen) || fen < 1 || fen > MAX_FEN) return null;
  return fen;
}

export function parseChineseDeadline(text, nowMs = Date.now()) {
  if (typeof text !== 'string' || !text.trim()) return null;

  const explicit = EXPLICIT_DATETIME_RE.exec(text);
  if (explicit) {
    return buildBeijingIso(
      Number(explicit[1]),
      Number(explicit[2]),
      Number(explicit[3]),
      Number(explicit[4]),
      Number(explicit[5]),
    );
  }

  const relative = RELATIVE_DAY_RE.exec(text);
  if (relative) {
    const [, dayWord, period, colonHour, colonMinute, clockHour, half, minuteStr] = relative;
    let dayOffset = 0;
    if (dayWord === '明天' || dayWord === '明日') dayOffset = 1;
    else if (dayWord === '后天') dayOffset = 2;

    let hour = 18;
    let minute = 0;
    const hasExplicitClock = colonHour !== undefined || clockHour !== undefined;
    if (hasExplicitClock) {
      hour = Number(colonHour ?? clockHour);
      if (colonMinute !== undefined) minute = Number(colonMinute);
      else if (half) minute = 30;
      else if (minuteStr !== undefined) minute = Number(minuteStr);

      if ((period === '下午' || period === '晚上' || period === '晚') && hour >= 1 && hour <= 11) {
        hour += 12;
      } else if (period === '中午') {
        if (hour >= 1 && hour <= 3) hour += 12;
      }
    } else if (period === '中午' || period === '上午' || period === '早上') {
      hour = 12;
    }

    const beijingNow = new Date(nowMs + BEIJING_OFFSET_MS);
    const targetDay = new Date(
      Date.UTC(
        beijingNow.getUTCFullYear(),
        beijingNow.getUTCMonth(),
        beijingNow.getUTCDate() + dayOffset,
      ),
    );
    return buildBeijingIso(
      targetDay.getUTCFullYear(),
      targetDay.getUTCMonth() + 1,
      targetDay.getUTCDate(),
      hour,
      minute,
    );
  }

  const hoursLater = HOURS_LATER_RE.exec(text);
  if (hoursLater) {
    const hours = Number(hoursLater[1]);
    if (!Number.isInteger(hours) || hours < 1) return null;
    return new Date(nowMs + hours * 3_600_000).toISOString();
  }

  return null;
}

export function parseTons(text, defaultTons = 20) {
  if (typeof text !== 'string') return defaultTons;
  const match = /(?<![-\d.])(\d+(?:\.\d{1,2})?)\s*吨/.exec(text);
  if (!match) return defaultTons;
  const tons = Number(match[1]);
  if (!Number.isFinite(tons) || tons < MIN_TONS || tons > MAX_TONS) return defaultTons;
  return tons;
}

function stripDateTimePhrases(text) {
  return text
    .replace(/\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[T\s]+\d{1,2}:\d{2})?前?/g, ' ')
    .replace(
      /(?:今天|今日|明天|明日|后天)\s*(?:上午|早上|中午|下午|晚上|晚)?\s*(?:\d{1,2}[:：]\d{2}|\d{1,2}点(?:半|\d{1,2}(?:分|(?!\d)))?)?前?/g,
      ' ',
    )
    .replace(
      /(?:上午|早上|中午|下午|晚上|晚)\s*(?:\d{1,2}[:：]\d{2}|\d{1,2}点(?:半|\d{1,2}(?:分|(?!\d)))?)前?/g,
      ' ',
    )
    .replace(/\d{1,2}[:：]\d{2}前?/g, ' ')
    .replace(/\d{1,2}点(?:半|\d{1,2}(?:分|(?!\d)))?前?/g, ' ')
    .replace(/\d{1,2}\s*(?:个)?小时(?:后|内|以内)/g, ' ');
}

function stripEntityCodes(text) {
  return text.replace(/\b(?:SRC|DST|RTE|QTE)-[A-Z0-9-]+\b/gi, ' ');
}

function hasPriceCandidate(text) {
  const cleaned = stripEntityCodes(stripDateTimePhrases(text)).replace(
    /(?<![-\d.])\d+(?:\.\d{1,2})?\s*吨/g,
    ' ',
  );
  return /(?:(?:\d+(?:\.\d{1,2})?)\s*元|(?:出厂价|报价|调价|改价|价格|价|改为|调到|调为|报)\s*[:：为到]?\s*\d+(?:\.\d{1,2})?|\b\d{3,6}(?:\.\d{1,2})?\b)/.test(
    cleaned,
  );
}

function extractCode(text, prefixPattern) {
  const match = prefixPattern.exec(text);
  return match ? match[0].toUpperCase() : '';
}

function extractSellerKeyword(text, extraStopWords = []) {
  const code = extractCode(text, /\b(?:SRC|RTE|QTE)-[A-Z0-9-]+\b/i);
  if (code) return code;

  const stopWords = [
    '请帮我',
    '帮我',
    '麻烦',
    '请问',
    '查一下',
    '看一下',
    '看下',
    '看看',
    '查询',
    '查看',
    '列出',
    '展示',
    '显示',
    '有没有',
    '有哪些',
    '哪些',
    '什么',
    '多少',
    '当前',
    '现在',
    '目前',
    '所有',
    '全部',
    '我的',
    '本方',
    '最新',
    '历史',
    '有效',
    '已替代',
    '替代',
    '已作废',
    '作废',
    '已过期',
    '过期',
    '不可配送',
    '已启用',
    '启用',
    '已停用',
    '停用',
    '禁用',
    '已发布',
    '发布',
    '报价列表',
    '报价单',
    '报价',
    '出厂价',
    '配送线路',
    '线路列表',
    '配送区域',
    '线路',
    '运费',
    '区域',
    '货源地档案',
    '货源地列表',
    '货源地',
    '货源列表',
    '货源档案',
    '货源',
    '站点档案',
    '站点',
    '列表',
    '档案',
    '信息',
    '情况',
    '状态',
    '一下',
    '查',
    '看',
    ...extraStopWords,
  ];

  let cleaned = stripDateTimePhrases(text);
  for (const word of stopWords) {
    cleaned = cleaned.split(word).join(' ');
  }
  cleaned = cleaned
    .replace(/[\s,，。;；:：?!？！、'"“”‘’()（）[\]【】]+/g, ' ')
    .replace(/(?:^|\s)[的是在吗呢呀吧啊了到去给和与]+(?=\s|$)/g, ' ')
    .trim();

  const tokens = cleaned
    .split(/\s+/)
    .map((token) => token.replace(/^[的是在]+|[的是吗呢呀吧啊了]+$/g, ''))
    .filter((token) => token.length >= 2);
  return tokens[0] ?? '';
}

function extractBuyerKeyword(text) {
  const code = extractCode(text, /\bDST-[A-Z0-9-]+\b/i);
  if (code) return code;

  const stopWords = [
    '请帮我',
    '帮我',
    '麻烦',
    '请问',
    '我想',
    '我要',
    '查一下',
    '看一下',
    '看下',
    '看看',
    '算一下',
    '查询',
    '查看',
    '试算',
    '计算',
    '比对',
    '对比',
    '比较',
    '推荐',
    '备多少钱',
    '要备多少',
    '还需备',
    '需要备',
    '备款',
    '多少钱',
    '多少',
    '最便宜',
    '最低价',
    '最低',
    '便宜',
    '划算',
    '哪个',
    '哪家',
    '哪些',
    '什么',
    '当前',
    '现在',
    '目前',
    '所有站',
    '各站',
    '各个',
    '所有',
    '全部',
    '有效',
    '最新',
    '到站价',
    '出厂价',
    '报价单',
    '报价',
    '价格',
    '查价',
    '运费',
    '费用',
    '货款',
    '资金',
    '余额',
    '够不够',
    '差额',
    '收货站',
    '收货地',
    '用气站',
    '站点',
    '气站',
    '采购',
    '订购',
    '需要',
    '一共',
    '总共',
    '大概',
    '大约',
    '能否',
    '能不能',
    '可以',
    '一下',
    '查',
    '看',
    '买',
    '要',
  ];

  let cleaned = stripDateTimePhrases(text).replace(/(?<![-\d.])\d+(?:\.\d{1,2})?\s*吨/g, ' ');
  for (const word of stopWords) {
    cleaned = cleaned.split(word).join(' ');
  }
  cleaned = cleaned.replace(/[\s,，。;；:：?!？！、'"“”‘’()（）[\]【】]+/g, ' ').trim();

  const tokens = cleaned
    .split(/\s+/)
    .map((token) => token.replace(/^[的是在到去给]+|[的是吗呢呀吧啊了站]+$/g, ''))
    .filter((token) => token.length >= 2);
  return tokens[0] ?? '';
}

function mapQuoteStatus(text) {
  if (/已替代|替代/.test(text)) return 'SUPERSEDED';
  if (/已作废|作废/.test(text)) return 'REVOKED';
  if (/过期/.test(text)) return 'EXPIRED';
  if (/不可配送/.test(text)) return 'UNROUTABLE';
  if (/有效/.test(text)) return 'ACTIVE';
  return undefined;
}

function mapSourceStatus(text) {
  const hasDisabled = /停用|禁用|DISABLED/i.test(text);
  const hasEnabled = /启用|ENABLED/i.test(text);
  if (hasDisabled && !hasEnabled) return 'DISABLED';
  if (hasEnabled && !hasDisabled) return 'ENABLED';
  return undefined;
}

function extractOrderRef(text) {
  const direct = ORDER_REF_RE.exec(text);
  if (direct) return direct[1].toUpperCase();
  const explicitId = /订单(?:号|编号|ID)?\s*[:：#]?\s*(order-[a-z0-9-]+)/i.exec(text);
  return explicitId ? explicitId[1] : '';
}

function extractVehiclePlate(text) {
  const labeled = VEHICLE_PLATE_LABELED_RE.exec(text);
  if (labeled) return labeled[1].replace(/\s+/g, '').toUpperCase();
  const plain = VEHICLE_PLATE_PLAIN_RE.exec(text);
  return plain ? plain[1].replace(/\s+/g, '').toUpperCase() : '';
}

function extractSealNo(text) {
  const match = SEAL_NO_RE.exec(text);
  return match ? match[1].trim() : '';
}

function extractLabeledTons(text, primaryRe, fallbackRe) {
  const match = primaryRe.exec(text) ?? fallbackRe.exec(text);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

export function extractFulfillmentDraftArgs(prompt) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text) return {};

  const args = {};
  const orderRef = extractOrderRef(text);
  if (orderRef) args.orderRef = orderRef;

  const loadedTons = extractLabeledTons(
    text,
    /(?:实际)?装(?:货|车)?(?:净重|重量|吨数|了)\s*(?:改为|改成|更正为|调整为|修改为|为|是|[:：])?\s*(\d+(?:\.\d{1,2})?)\s*吨?/,
    /(?:实际)?装(?:货|车)\s*[:：为是]?\s*(\d+(?:\.\d{1,2})?)\s*吨/,
  );
  if (loadedTons !== undefined) args.loadedTons = loadedTons;

  const unloadedTons = extractLabeledTons(
    text,
    /(?:实际)?卸(?:货|车)?(?:净重|重量|吨数|了)\s*(?:改为|改成|更正为|调整为|修改为|为|是|[:：])?\s*(\d+(?:\.\d{1,2})?)\s*吨?/,
    /(?:实际)?卸(?:货|车)\s*[:：为是]?\s*(\d+(?:\.\d{1,2})?)\s*吨/,
  );
  if (unloadedTons !== undefined) args.unloadedTons = unloadedTons;

  const loadingVoucherMatch =
    /(?:装货凭证(?:编号|号)?|装车凭证(?:编号|号)?|装货单(?:编号|号)?|装车单(?:编号|号)?|装车磅单(?:编号|号)?|装货磅单(?:编号|号)?|装磅单(?:编号|号)?)\s*(?:改为|改成|更正为|修改为|为|是|[:：#])?\s*([A-Za-z0-9][A-Za-z0-9_-]{1,63})/i.exec(
      text,
    );
  if (loadingVoucherMatch) args.loadingVoucherNo = loadingVoucherMatch[1].trim();

  const unloadingVoucherMatch =
    /(?:卸货凭证(?:编号|号)?|卸车凭证(?:编号|号)?|卸货单(?:编号|号)?|卸车单(?:编号|号)?|卸车磅单(?:编号|号)?|卸货磅单(?:编号|号)?|卸磅单(?:编号|号)?)\s*(?:改为|改成|更正为|修改为|为|是|[:：#])?\s*([A-Za-z0-9][A-Za-z0-9_-]{1,63})/i.exec(
      text,
    );
  if (unloadingVoucherMatch) args.unloadingVoucherNo = unloadingVoucherMatch[1].trim();

  const vehiclePlate = extractVehiclePlate(text);
  if (vehiclePlate) args.vehiclePlate = vehiclePlate;

  const sealNo = extractSealNo(text);
  if (sealNo) args.sealNo = sealNo;

  const noteMatch =
    /(?:履约备注|备注说明|备注)\s*(?:改为|改成|更正为|修改为|为|是|[:：])?\s*([^，,。;；\n]{1,200})/.exec(
      text,
    );
  if (noteMatch) {
    const note = noteMatch[1].trim();
    if (note) args.fulfillmentNote = note;
  }

  return args;
}

export function extractOrderActionArgs(prompt) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text) return null;

  const isStartVerb = /(?:开始配送|发车配送|安排发车|确认发车|发车|出车|起运)/.test(text);
  const isStrongStart =
    /(?:确认|帮我|请帮我|麻烦|立即|马上|安排)(?:开始配送|发车配送|发车|出车|起运)|开始配送\s*ORD-/i.test(
      text,
    );
  const looksLikeStartQuery =
    /待发车|未发车|已发车|发车状态|发车情况|配送状态|配送进度/.test(text) ||
    SELLER_QUERY_ONLY_RE.test(text);
  if (isStartVerb && (isStrongStart || !looksLikeStartQuery)) {
    const args = { action: 'start' };
    const orderRef = extractOrderRef(text);
    if (orderRef) args.orderRef = orderRef;
    const vehiclePlate = extractVehiclePlate(text);
    if (vehiclePlate) args.vehiclePlate = vehiclePlate;
    const sealNo = extractSealNo(text);
    if (sealNo) args.sealNo = sealNo;
    return args;
  }

  const isAcceptVerb = /(?:确认接单|帮我接单|请接单|立即接单|马上接单|执行接单|接一下|接单)/.test(
    text,
  );
  const isStrongAccept = /(?:确认接单|帮我接单|请帮我接单|麻烦接单|立即接单|马上接单|接一下)/.test(
    text,
  );
  const looksLikeAcceptQuery =
    /待接单|已接单|未接单|接单状态|接单情况|接单进度|接单记录|接单列表/.test(text) ||
    SELLER_QUERY_ONLY_RE.test(text);

  if (isAcceptVerb && (isStrongAccept || !looksLikeAcceptQuery)) {
    const args = { action: 'accept' };
    const orderRef = extractOrderRef(text);
    if (orderRef) args.orderRef = orderRef;
    return args;
  }

  return null;
}

function isFulfillmentDraftIntent(text, hasAttachment, currentPage, extracted) {
  const hasExtractedVoucherData =
    extracted.loadedTons !== undefined ||
    extracted.unloadedTons !== undefined ||
    Boolean(extracted.loadingVoucherNo) ||
    Boolean(extracted.unloadingVoucherNo);
  if (hasExtractedVoucherData) return true;

  if (hasAttachment && currentPage === 'seller-orders' && !/报价|出厂价/.test(text)) {
    return true;
  }

  const mentionsFulfillment = SELLER_FULFILLMENT_RE.test(text);
  const hasStartVerb = /(?:开始配送|发车配送|安排发车|确认发车|发车|出车|起运)/.test(text);
  if (mentionsFulfillment) {
    if (hasStartVerb && !/凭证|磅单|净重|装货单|卸货单/.test(text)) {
      return false;
    }
    const isPureQuery = SELLER_QUERY_ONLY_RE.test(text) && !SELLER_FULFILLMENT_VERB_RE.test(text);
    if (!isPureQuery || hasAttachment) return true;
  }

  if (
    extracted.orderRef &&
    SELLER_FULFILLMENT_VERB_RE.test(text) &&
    (Boolean(extracted.vehiclePlate) ||
      Boolean(extracted.sealNo) ||
      Boolean(extracted.fulfillmentNote))
  ) {
    if (!hasStartVerb) return true;
  }

  return false;
}

export function detectSellerIntent(prompt, hasAttachment = false, currentPage = '') {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text && hasAttachment) {
    if (currentPage === 'seller-orders') {
      return { tool: 'draft_fulfillment', filters: {} };
    }
    return { tool: 'draft_quotes', filters: {} };
  }

  const fulfillmentArgs = extractFulfillmentDraftArgs(text);
  if (isFulfillmentDraftIntent(text, hasAttachment, currentPage, fulfillmentArgs)) {
    return { tool: 'draft_fulfillment', filters: fulfillmentArgs };
  }

  const orderActionArgs = extractOrderActionArgs(text);
  if (orderActionArgs) {
    return { tool: 'prepare_order_action', filters: orderActionArgs };
  }

  if (SELLER_ORDER_RE.test(text)) {
    return { tool: 'list_orders', filters: {} };
  }

  const hasPrice = hasPriceCandidate(text);
  const looksLikePublish = hasPrice && SELLER_PUBLISH_VERB_RE.test(text);

  if (SELLER_ROUTE_RE.test(text) && !looksLikePublish && !/出厂价\s*\d/.test(text)) {
    return {
      tool: 'list_routes',
      filters: { keyword: extractSellerKeyword(text) },
    };
  }

  if (SELLER_SOURCE_RE.test(text) && !hasPrice) {
    return {
      tool: 'list_source_sites',
      filters: {
        keyword: extractSellerKeyword(text),
        status: mapSourceStatus(text),
      },
    };
  }

  if (
    SELLER_QUOTE_QUERY_RE.test(text) &&
    !looksLikePublish &&
    !(hasPrice && !/查|看|有哪些|列表|高于|低于|小于|大于/.test(text)) &&
    !(hasAttachment && !/已替代|已作废|过期|不可配送|历史|列表/.test(text))
  ) {
    return {
      tool: 'list_quotes',
      filters: {
        keyword: extractSellerKeyword(text),
        status: mapQuoteStatus(text),
      },
    };
  }

  return { tool: 'draft_quotes', filters: {} };
}

export function detectBuyerIntent(prompt, hasAttachment = false) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text && hasAttachment) {
    return {
      tool: 'query_buyer_quotes',
      filters: { keyword: '', tons: 20 },
    };
  }

  if (BUYER_WRITE_RE.test(text)) {
    return { tool: 'unsupported_write', filters: {} };
  }

  const asksPrice = BUYER_PRICE_OR_QUOTE_RE.test(text);

  if (BUYER_ORDER_RE.test(text) && !asksPrice) {
    return { tool: 'list_buyer_orders', filters: {} };
  }

  if (BUYER_ADDRESS_RE.test(text) && !asksPrice) {
    return { tool: 'list_delivery_addresses', filters: {} };
  }

  if (BUYER_PROFILE_RE.test(text) && !asksPrice) {
    return { tool: 'get_buyer_profile', filters: {} };
  }

  return {
    tool: 'query_buyer_quotes',
    filters: {
      keyword: extractBuyerKeyword(text),
      tons: parseTons(text, 20),
    },
  };
}

function coreSiteName(name) {
  return String(name ?? '')
    .replace(/课堂|LNG|接收站|配送库|液化工厂|\s+/gi, '')
    .trim();
}

function matchSourceSite(clause, sourceDirectory) {
  const upperClause = clause.toUpperCase();
  const compactClause = clause.replace(/\s+/g, '');

  // 1. Exact code match
  for (const site of sourceDirectory) {
    if (site.code && upperClause.includes(site.code.toUpperCase())) {
      return { site, matchedText: site.code };
    }
  }

  // 2. Full name match (longest first)
  const byNameLength = [...sourceDirectory].sort(
    (a, b) => String(b.name ?? '').length - String(a.name ?? '').length,
  );
  for (const site of byNameLength) {
    const compactName = String(site.name ?? '').replace(/\s+/g, '');
    if (compactName && compactClause.includes(compactName)) {
      return { site, matchedText: site.name };
    }
  }

  // 3. Core name match (2+ chars, longest first)
  const coreCandidates = sourceDirectory
    .map((site) => ({ site, core: coreSiteName(site.name) }))
    .filter((entry) => entry.core.length >= 2)
    .sort((a, b) => b.core.length - a.core.length);

  for (const { site, core } of coreCandidates) {
    if (compactClause.includes(core)) {
      return { site, matchedText: core };
    }
  }

  return null;
}

function extractClausePriceFen(clause, site) {
  let cleaned = stripDateTimePhrases(clause);
  if (site?.code) {
    cleaned = cleaned.replace(
      new RegExp(site.code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
      ' ',
    );
  }
  cleaned = cleaned.replace(/(?<![-\d.])\d+(?:\.\d{1,2})?\s*吨/g, ' ');

  const labeled =
    /(?:出厂价|报价|价格|单价|调价到|改价到|调为|改为|价|报)\s*[:：为到]?\s*(\d+(?:\.\d{1,2})?)\s*(?:元(?:\/吨)?)?/.exec(
      cleaned,
    );
  if (labeled) {
    return parseYuanToFen(labeled[1]);
  }

  const standalone = /(?<![-\d.])(\d+(?:\.\d{1,2})?)\s*(?:元(?:\/吨)?)?/.exec(cleaned);
  if (standalone) {
    return parseYuanToFen(standalone[1]);
  }

  return null;
}

function isPureLeadInClause(clause) {
  const stripped = stripDateTimePhrases(clause)
    .replace(
      /请帮我|帮我|麻烦|发布报价|新增报价|修改报价|发个价|报个价|发报价|出厂价|报价|如下|以下|给|为|是|：|:|\s+/g,
      '',
    )
    .trim();
  return stripped.length === 0;
}

function fallbackDeadlineIso(nowMs) {
  const fallback = new Date(nowMs + 24 * 60 * 60 * 1000);
  fallback.setUTCSeconds(0, 0);
  return fallback.toISOString();
}

export function extractQuoteDraftItems(prompt, sourceDirectory = [], nowMs = Date.now()) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text) return { items: [], unresolved: [] };

  const globalDeadline = parseChineseDeadline(text, nowMs) ?? fallbackDeadlineIso(nowMs);
  const clauses = text
    .split(/[,，。;；\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const items = [];
  const unresolved = [];

  for (const clause of clauses) {
    const matched = matchSourceSite(clause, sourceDirectory);
    const validUntil = parseChineseDeadline(clause, nowMs) ?? globalDeadline;
    if (!matched) {
      if (!isPureLeadInClause(clause)) {
        unresolved.push(clause);
      }
      continue;
    }

    const exFactoryFenPerTon = extractClausePriceFen(clause, matched.site);
    if (!exFactoryFenPerTon) {
      unresolved.push(clause);
      continue;
    }

    items.push({
      sourceSiteId: matched.site.id,
      exFactoryFenPerTon,
      validUntil,
    });
  }

  return { items, unresolved };
}
