const MAX_FEN = 100_000_000;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const MIN_TONS = 0.1;
const MAX_TONS = 500;

const EXPLICIT_DATETIME_RE = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2}))/;
const RELATIVE_DAY_RE =
  /(今天|今日|明天|明日|后天)\s*(上午|早上|中午|下午|晚上|晚)?\s*(?:(\d{1,2})[:：](\d{2})|(\d{1,2})点(?:(半)|(\d{1,2})(?:分|(?!\d)))?)?/;
const HOURS_LATER_RE = /(\d{1,2})\s*(?:个)?小时后/;

const SELLER_ORDER_RE = /订单|履约|接单|配送进度|交割/;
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

export function detectSellerIntent(prompt, hasAttachment = false) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text && hasAttachment) {
    return { tool: 'draft_quotes', filters: {} };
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
