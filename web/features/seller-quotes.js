import { element } from '../ui.js';
import {
  errorMessage,
  fenToYuanInput,
  formatDateTime,
  formatTons,
  formatYuan,
  kgToTonsInput,
  parseMoneyInput,
  parseTonsInput,
  toBeijingDateTimeInput,
  toIsoFromInput,
  tradeApi,
} from '../trading-common.js';
import {
  actionButton,
  card,
  confirmDialog,
  emptyBlock,
  errorBlock,
  field,
  input,
  loadingBlock,
  notice,
  priceBreakdown,
  quoteBadge,
  select,
  setNotice,
  stat,
  withBusy,
} from './trading-ui.js';

// Shown once after a successful action re-reads the page through loadPage().
let flash = null;

function defaultValidUntil() {
  return toBeijingDateTimeInput(new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString());
}

function safeKg(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function remainingKg(quote) {
  if (Number.isSafeInteger(quote?.remainingKg)) return quote.remainingKg;
  return Math.max(
    0,
    safeKg(quote?.availableKg) - safeKg(quote?.occupiedKg) - safeKg(quote?.soldKg),
  );
}

function progressBar(ratio) {
  const wrapped = element('div', undefined, 'trade-progress');
  wrapped.setAttribute('role', 'progressbar');
  wrapped.setAttribute('aria-valuemin', '0');
  wrapped.setAttribute('aria-valuemax', '100');
  wrapped.setAttribute('aria-valuenow', String(Math.round(ratio)));
  const bar = element('span');
  bar.style.width = Math.max(0, Math.min(100, ratio)) + '%';
  wrapped.append(bar);
  return wrapped;
}

function moneyText(value) {
  try {
    return formatYuan(parseMoneyInput(value));
  } catch {
    return String(value);
  }
}

function tonsText(value) {
  try {
    return formatTons(parseTonsInput(value));
  } catch {
    return String(value);
  }
}

function asObject(value) {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' ? value : {};
}

function revisionSide(raw) {
  const side = asObject(raw);
  const priceYuan = side.exFactoryYuanPerTon ?? side.exFactoryYuan ?? side.priceYuanPerTon;
  const priceFen = side.exFactoryFenPerTon ?? side.exFactoryFen ?? side.priceFenPerTon;
  const tons = side.availableTons ?? side.availTons;
  const kg = side.availableKg ?? side.availKg;
  let priceText = null;
  if (priceYuan != null && priceYuan !== '') priceText = moneyText(priceYuan);
  else if (Number.isSafeInteger(priceFen)) priceText = formatYuan(priceFen);
  let tonsValue = null;
  if (tons != null && tons !== '') tonsValue = tonsText(tons);
  else if (Number.isSafeInteger(kg)) tonsValue = formatTons(kg);
  let validValue = null;
  const valid = side.validUntil ?? side.validUntilIso ?? side.validUntilAt ?? null;
  if (valid) {
    const formatted = formatDateTime(valid);
    validValue = formatted === '—' ? String(valid) : formatted;
  }
  return { priceText, tonsValue, validValue };
}

function revisionItem(raw) {
  const rev = asObject(raw);
  const time = rev.changedAt ?? rev.changed_at ?? rev.createdAt ?? rev.revisedAt ?? null;
  const operator =
    rev.changedBy ?? rev.changed_by ?? rev.operatorName ?? rev.operator ?? rev.changedByName ?? '';
  const before = revisionSide(rev.before ?? rev.beforeJson ?? rev.before_json ?? rev.previous);
  const after = revisionSide(rev.after ?? rev.afterJson ?? rev.after_json ?? rev.next);
  const item = element('li');
  item.append(element('strong', time ? formatDateTime(time) : '修改时间待核对'));
  if (operator) item.append(element('span', '操作人：' + operator));
  const lines = [
    ['出厂价', before.priceText, after.priceText, ' 元/吨'],
    ['可供吨数', before.tonsValue, after.tonsValue, ' 吨'],
    ['有效期至', before.validValue, after.validValue, ''],
  ];
  for (const [label, previous, next, unit] of lines) {
    if (previous == null && next == null) continue;
    item.append(element('span', `${label}：${previous ?? '—'} → ${next ?? '—'}${unit}`));
  }
  return item;
}

function paintRevisions(host, revisions, { emptyText = '该报价暂无修改记录。' } = {}) {
  if (!Array.isArray(revisions) || !revisions.length) {
    host.replaceChildren(element('p', emptyText, 'trade-small'));
    return;
  }
  host.replaceChildren(element('p', `修改记录（${revisions.length} 条）`, 'trade-subheading'));
  const list = element('ul', undefined, 'trade-history');
  for (const revision of revisions) list.append(revisionItem(revision));
  host.append(list);
}

// Validates the three editable quote fields and returns the wire payload pieces.
function validateQuoteFields({ price, tons, validUntil, minKg = 0, occupiedKg = 0, soldKg = 0 }) {
  let priceFen;
  try {
    priceFen = parseMoneyInput(price, '出厂价');
  } catch (error) {
    throw new Error(error.message);
  }
  if (priceFen <= 0) throw new Error('出厂价应大于 0 元/吨。');
  let tonsKg;
  try {
    tonsKg = parseTonsInput(tons, '可供吨数');
  } catch (error) {
    throw new Error(error.message);
  }
  if (tonsKg <= 0) throw new Error('可供吨数应大于 0 吨。');
  if (minKg > 0 && tonsKg < minKg) {
    throw new Error(
      `可供吨数不能小于占用中与已成交之和（${formatTons(minKg)} 吨，其中占用中 ${formatTons(occupiedKg)} 吨、已成交 ${formatTons(soldKg)} 吨）。`,
    );
  }
  let iso;
  try {
    iso = toIsoFromInput(validUntil);
  } catch {
    throw new Error('请填写有效的有效期截止时间。');
  }
  if (Date.parse(iso) <= Date.now()) throw new Error('有效期截止时间应晚于当前时间。');
  return {
    priceFen,
    tonsKg,
    iso,
    priceText: String(price).trim(),
    tonsText: String(tons).trim(),
  };
}

function buildPublishCard({ sites, signal, reload }) {
  const c = card({
    title: '发布报价',
    subtitle:
      '为已启用的货源地发布新报价，发布后立即生效。同一货源地发布新报价会自动覆盖原有效报价（旧报价状态变为「已失效」，旧报价上已有订单不受影响）。',
    icon: 'edit',
  });
  const form = element('form', undefined, 'trade-stack-sm');
  form.noValidate = true;
  if (!sites.length) {
    c.body.append(
      notice(
        'warn',
        '当前没有已启用的货源地，无法发布报价。请先在「货源地」中启用货源地后再发布。',
      ),
    );
  }
  const grid = element('div', undefined, 'trade-inline-fields');
  const siteSelect = select({
    name: 'sourceSiteId',
    options: sites.map((site) => ({
      label: site.address ? `${site.name} · ${site.address}` : String(site.name ?? site.id),
      value: site.id,
    })),
    placeholder: sites.length ? '请选择货源地' : '暂无可用货源地',
    disabled: !sites.length,
  });
  const priceInput = input({
    name: 'exFactoryYuanPerTon',
    type: 'text',
    placeholder: '如 3800.00',
    maxlength: 14,
  });
  priceInput.inputMode = 'decimal';
  priceInput.autocomplete = 'off';
  const tonsInput = input({
    name: 'availableTons',
    type: 'text',
    placeholder: '如 50',
    maxlength: 14,
  });
  tonsInput.inputMode = 'decimal';
  tonsInput.autocomplete = 'off';
  const untilInput = input({
    name: 'validUntil',
    type: 'datetime-local',
    value: defaultValidUntil(),
  });
  grid.append(
    field('货源地', siteSelect, { hint: '仅展示本人名下已启用的货源地' }),
    field('出厂价（元/吨）', priceInput, { hint: '大于 0，最多 2 位小数' }),
    field('可供吨数（吨）', tonsInput, { hint: '大于 0，最多 3 位小数' }),
    field('有效期截止（北京时间）', untilInput, { hint: '须晚于当前时间，默认当前 +24 小时' }),
  );
  const submit = actionButton('发布报价', {
    kind: 'primary',
    type: 'submit',
    disabled: !sites.length,
  });
  const feedback = notice('info', '');
  feedback.hidden = true;
  const actions = element('div', undefined, 'trade-actions');
  actions.append(submit);
  form.append(grid, actions, feedback);
  c.body.append(form);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setNotice(feedback, 'info', '');
    let values;
    try {
      if (!siteSelect.value) throw new Error('请选择要报价的货源地。');
      const parsed = validateQuoteFields({
        price: priceInput.value,
        tons: tonsInput.value,
        validUntil: untilInput.value,
      });
      values = {
        sourceSiteId: siteSelect.value,
        exFactoryYuanPerTon: parsed.priceText,
        availableTons: parsed.tonsText,
        validUntil: parsed.iso,
      };
    } catch (error) {
      setNotice(feedback, 'error', error.message);
      return;
    }
    await withBusy(
      submit,
      async () => {
        try {
          const result = await tradeApi('seller', '/api/quotes', {
            method: 'POST',
            body: values,
            signal,
          });
          const created = result?.quote ?? result ?? {};
          const quoteNo = created.quoteNo ?? result?.quoteNo ?? '';
          const superseded = result?.superseded ?? result?.supersededQuote ?? null;
          const supersededNo =
            superseded && typeof superseded === 'object' ? superseded.quoteNo : superseded;
          flash = {
            kind: 'success',
            message:
              `报价${quoteNo ? ' ' + quoteNo : ''} 已发布并生效。` +
              (supersededNo ? `同货源地原有效报价 ${supersededNo} 已自动失效（被覆盖）。` : ''),
          };
          reload();
        } catch (error) {
          if (error?.name === 'AbortError') return;
          setNotice(feedback, 'error', errorMessage(error));
        }
      },
      '正在发布…',
    );
  });
  return c.node;
}

async function modifyQuote(quote, button, feedback, { signal, reload }) {
  const occupiedKg = safeKg(quote.occupiedKg);
  const soldKg = safeKg(quote.soldKg);
  const lockedKg = occupiedKg + soldKg;
  const values = await confirmDialog({
    title: '修改报价 ' + (quote.quoteNo ?? ''),
    description: `货源地：${quote.sourceSiteName ?? '—'}。修改立即对新的查价与下单生效；可供吨数不得小于占用中与已成交之和（${formatTons(lockedKg)} 吨），修改前与修改后的三项值会写入修改记录。`,
    confirmLabel: '保存修改',
    fields: [
      {
        name: 'exFactoryYuanPerTon',
        label: '出厂价（元/吨）',
        value: fenToYuanInput(quote.exFactoryFenPerTon),
        placeholder: '如 3800.00',
      },
      {
        name: 'availableTons',
        label: '可供吨数（吨）',
        value: kgToTonsInput(quote.availableKg),
        placeholder: '如 50',
      },
      {
        name: 'validUntil',
        label: '有效期截止（北京时间）',
        type: 'datetime-local',
        value: toBeijingDateTimeInput(quote.validUntil),
      },
    ],
    validate: (inputValues) => {
      try {
        validateQuoteFields({
          price: inputValues.exFactoryYuanPerTon,
          tons: inputValues.availableTons,
          validUntil: inputValues.validUntil,
          minKg: lockedKg,
          occupiedKg,
          soldKg,
        });
        return null;
      } catch (error) {
        return error.message;
      }
    },
  });
  if (!values) return;
  setNotice(feedback, 'info', '');
  await withBusy(
    button,
    async () => {
      try {
        const parsed = validateQuoteFields({
          price: values.exFactoryYuanPerTon,
          tons: values.availableTons,
          validUntil: values.validUntil,
          minKg: lockedKg,
          occupiedKg,
          soldKg,
        });
        await tradeApi('seller', '/api/quotes/' + encodeURIComponent(quote.id), {
          method: 'PATCH',
          body: {
            exFactoryYuanPerTon: parsed.priceText,
            validUntil: parsed.iso,
            availableTons: parsed.tonsText,
          },
          signal,
        });
        flash = {
          kind: 'success',
          message: `报价 ${quote.quoteNo ?? ''} 已修改并生效，修改记录已留存。`,
        };
        reload();
      } catch (error) {
        if (error?.name === 'AbortError') return;
        setNotice(feedback, 'error', errorMessage(error));
      }
    },
    '正在保存…',
  );
}

function quoteCard(quote, env) {
  const { signal, revisionCache } = env;
  const node = element('article', undefined, 'trade-row-card');
  const availableKg = safeKg(quote.availableKg);
  const occupiedKg = safeKg(quote.occupiedKg);
  const soldKg = safeKg(quote.soldKg);
  const remaining = remainingKg(quote);
  // The list API embeds the full revision list; fall back to a lazy detail fetch when absent.
  const hasRevisionData = Array.isArray(quote.revisions);
  const revisions = hasRevisionData ? quote.revisions : [];
  const canModify = quote.status === 'ACTIVE';

  const head = element('header', undefined, 'trade-row-head');
  const title = element('div', undefined, 'trade-row-title');
  title.append(element('strong', quote.sourceSiteName || '货源地待核对'), quoteBadge(quote.status));
  if (quote.quoteNo) title.append(element('code', quote.quoteNo, 'trade-code'));
  head.append(title);

  const actions = element('div', undefined, 'trade-card-actions');
  let modifyButton = null;
  if (canModify) {
    modifyButton = actionButton('修改', { iconName: 'edit' });
    actions.append(modifyButton);
  }
  const revisionsHost = element('div');
  let revisionsButton = null;
  if (!hasRevisionData) {
    revisionsButton = actionButton('查看修改记录');
    revisionsButton.className = 'trade-link-button';
    actions.append(revisionsButton);
  }
  head.append(actions);
  node.append(head);

  if (quote.sourceSiteAddress) {
    node.append(element('p', quote.sourceSiteAddress, 'trade-small'));
  }

  node.append(
    priceBreakdown([
      { label: '出厂价（元/吨）', value: formatYuan(quote.exFactoryFenPerTon), highlight: true },
      { label: '有效期至', value: formatDateTime(quote.validUntil) },
      { label: '剩余可供（吨）', value: formatTons(remaining) },
    ]),
  );

  const progressLabel = element('div', undefined, 'trade-row-head');
  progressLabel.append(
    element(
      'span',
      `剩余可供进度：${formatTons(remaining)} / ${formatTons(availableKg)} 吨`,
      'trade-small',
    ),
  );
  node.append(progressLabel, progressBar(availableKg > 0 ? (remaining / availableKg) * 100 : 0));

  const grid = element('div', undefined, 'trade-row-grid');
  const cells = [
    ['可供吨数', formatTons(availableKg) + ' 吨'],
    ['占用中', formatTons(occupiedKg) + ' 吨'],
    ['已成交', formatTons(soldKg) + ' 吨'],
    ['剩余可供', formatTons(remaining) + ' 吨'],
    ['创建时间', formatDateTime(quote.createdAt)],
    ['最近更新', formatDateTime(quote.updatedAt)],
  ];
  for (const [label, value] of cells) {
    const cell = element('div');
    cell.append(element('span', label), element('b', value));
    grid.append(cell);
  }
  node.append(grid);

  const feedback = notice('info', '');
  feedback.hidden = true;
  node.append(feedback);

  if (revisions.length || revisionsButton) {
    if (revisions.length) paintRevisions(revisionsHost, revisions);
    node.append(revisionsHost);
  }

  if (modifyButton) {
    modifyButton.addEventListener('click', () => {
      modifyQuote(quote, modifyButton, feedback, env);
    });
  }
  if (revisionsButton) {
    revisionsButton.addEventListener('click', async () => {
      setNotice(feedback, 'info', '');
      if (revisionCache.has(quote.id)) {
        paintRevisions(revisionsHost, revisionCache.get(quote.id));
        revisionsButton.hidden = true;
        return;
      }
      await withBusy(
        revisionsButton,
        async () => {
          try {
            revisionsHost.replaceChildren(loadingBlock('正在读取修改记录…'));
            const payload = await tradeApi(
              'seller',
              '/api/quotes/' + encodeURIComponent(quote.id),
              {
                signal,
              },
            );
            const detail = payload?.quote ?? payload ?? {};
            const loaded = Array.isArray(payload?.revisions)
              ? payload.revisions
              : Array.isArray(detail.revisions)
                ? detail.revisions
                : [];
            revisionCache.set(quote.id, loaded);
            paintRevisions(revisionsHost, loaded);
            revisionsButton.hidden = true;
          } catch (error) {
            if (error?.name === 'AbortError') return;
            revisionsHost.replaceChildren();
            setNotice(feedback, 'error', '无法读取修改记录：' + errorMessage(error));
          }
        },
        '正在读取…',
      );
    });
  }
  return node;
}

function renderQuotesPage({ quotes, sites, signal, reload }) {
  const active = quotes.filter((quote) => quote.status === 'ACTIVE');
  const expired = quotes.filter((quote) => quote.status === 'EXPIRED');
  const superseded = quotes.filter((quote) => quote.status === 'SUPERSEDED');
  const remainingTotal = active.reduce((sum, quote) => sum + remainingKg(quote), 0);

  const stats = element('div', undefined, 'trade-stats');
  stats.append(
    stat({
      label: '有效报价',
      value: String(active.length),
      hint: '当前可被买家查价与下单',
      accent: active.length > 0,
    }),
    stat({ label: '已过期', value: String(expired.length), hint: '有效期截止时间已到' }),
    stat({
      label: '已失效（被覆盖）',
      value: String(superseded.length),
      hint: '同货源地已发布新报价',
    }),
    stat({
      label: '有效报价剩余可供合计',
      value: formatTons(remainingTotal) + ' 吨',
      hint: '剩余可供 = 可供 − 占用中 − 已成交',
    }),
  );

  const revisionCache = new Map();
  const env = { signal, reload, revisionCache };
  const publishCard = buildPublishCard({ sites, signal, reload });

  const listCard = card({
    title: '我的报价',
    subtitle: `共 ${quotes.length} 条报价，按发布时间倒序；状态、剩余可供以服务端读回为准。仅「有效」报价可修改。`,
    icon: 'tag',
  });
  if (!quotes.length) {
    listCard.body.append(
      emptyBlock(
        '暂无报价',
        '请先在上方选择已启用的货源地并发布报价；发布后买家即可按配送或自提查价并下单。',
      ),
    );
  } else {
    const list = element('div', undefined, 'trade-list');
    for (const quote of quotes) list.append(quoteCard(quote, env));
    listCard.body.append(list);
  }

  return [stats, publishCard, listCard.node];
}

export function showSellerQuotes(data, options, _record, context = {}) {
  const reload = context?.reload ?? (() => location.reload());
  const signal = options?.signal;
  const flashMessage = flash;
  flash = null;
  const root = element('div', undefined, 'trade-stack');
  if (flashMessage) root.prepend(notice(flashMessage.kind, flashMessage.message));
  const body = element('div', undefined, 'trade-stack');
  root.append(body);
  const sites = (Array.isArray(data?.sourceSites) ? data.sourceSites : []).filter(
    (site) => site && site.status !== 'DISABLED',
  );
  let seq = 0;

  async function load() {
    const current = ++seq;
    body.replaceChildren(loadingBlock('正在读取报价…'));
    try {
      const payload = await tradeApi('seller', '/api/quotes', { signal });
      if (signal?.aborted || current !== seq) return;
      const quotes = Array.isArray(payload) ? payload : (payload?.quotes ?? []);
      body.replaceChildren(...renderQuotesPage({ quotes, sites, signal, reload }));
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted || current !== seq) return;
      body.replaceChildren(errorBlock(error, load));
    }
  }

  load();
  return [root];
}
