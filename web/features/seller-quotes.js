// 任务 01 卖家发布报价（add-seller-console-trading 1.1–1.2）：
// UX 重做：entrance 级联、卡片悬浮、ambient 淡背景、toast 反馈、生效中脉搏点。
// 报价列表（状态/剩余可供量/有效期/deliverBy）+ 发布表单（字段校验提示）；
// 作废与作废并重发（二次确认、预填原参数、related 关联展示）。
// 金额元展示/分传输、重量吨展示（≤3 位小数）/kg 传输；发布后刷新读回以 SQLite 为准。
import { button, dataTable, element, formField } from '../ui.js';
import { dateLabel } from './location-display.js';
import { ambient, entrance, livingStyles, toast } from './living.js';
import {
  confirmAction,
  fenFromYuan,
  formResult,
  inputFromIso,
  isoFromInput,
  kgFromTons,
  notice,
  pickupModesLabel,
  quoteBadge,
  requestJson,
  sectionCard,
  sellerForm,
  sellerStyles,
  tonsInput,
  tonsLabel,
  yuanInput,
  yuanLabel,
} from './seller-shared.js';

function shortQuoteId(id) {
  return 'quote-…' + id.slice(-8);
}

function relatedCell(quote, quotes) {
  const parts = [];
  if (quote.relatedQuoteId) {
    const origin = element('span', '重发自 ' + shortQuoteId(quote.relatedQuoteId));
    origin.title = '原报价 ' + quote.relatedQuoteId;
    parts.push(origin);
  }
  const reissued = quotes.find((item) => item.relatedQuoteId === quote.id);
  if (reissued) {
    const next = element('span', '已重发为 ' + shortQuoteId(reissued.id));
    next.title = '新报价 ' + reissued.id;
    parts.push(next);
  }
  if (!parts.length) return '—';
  const wrap = element('span', undefined, 'seller-flags');
  wrap.append(...parts);
  return wrap;
}

function textField(name, label, placeholder, options = {}) {
  const control = element('input');
  return formField(label, control, {
    name,
    required: true,
    placeholder,
    inputMode: 'decimal',
    maxLength: 24,
    ...options,
  });
}

function timeField(name, label, required) {
  const control = element('input');
  return formField(label, control, { name, type: 'datetime-local', required });
}

function publishPanel(data, options, onPublished) {
  const panel = sectionCard('发布新报价', 'plus');
  panel.classList.add('edit-form');
  const relatedNote = notice('', 'info');
  relatedNote.hidden = true;
  const sites = data.sourceSites ?? [];
  const siteSelect = element('select');
  siteSelect.add(new Option('请选择货源地', ''));
  for (const site of sites) siteSelect.add(new Option(site.name + ' · ' + site.code, site.id));
  const pickupSelect = element('select');
  pickupSelect.add(new Option('请选择提货方式', ''));
  pickupSelect.add(new Option('配送（卖家派车）', 'DELIVERY'));
  pickupSelect.add(new Option('自提（买家找车）', 'SELF_PICKUP'));
  pickupSelect.add(new Option('配送 / 自提均可', 'BOTH'));
  let relatedQuoteId = null;

  const { form, grid } = sellerForm({
    submitLabel: '发布报价',
    busyLabel: '发布中…',
    onSubmit: async (values) => {
      const body = {
        requestId: crypto.randomUUID(),
        sourceSiteId: values.sourceSiteId,
        exWorksFenPerTon: fenFromYuan(values.exWorksYuanPerTon, 'exWorksYuanPerTon', '出厂价'),
        supplyKg: kgFromTons(values.supplyTons, 'supplyTons', '可供量'),
        pickupModes: values.pickupModes,
        expiresAt: isoFromInput(values.expiresAt, 'expiresAt', '有效期', { future: true }),
        deliverBy: isoFromInput(values.deliverBy, 'deliverBy', '最晚送达时间', { required: false }),
        relatedQuoteId,
      };
      const quote = await requestJson('/api/quotes', options, { method: 'POST', body });
      relatedQuoteId = null;
      relatedNote.hidden = true;
      form.reset();
      await onPublished(quote);
    },
  });
  grid.append(
    formField('货源地', siteSelect, { name: 'sourceSiteId', required: true }),
    formField('提货方式', pickupSelect, { name: 'pickupModes', required: true }),
    textField('exWorksYuanPerTon', '出厂价（元/吨）', '如 3800.00'),
    textField('supplyTons', '可供量（吨）', '如 20'),
    timeField('expiresAt', '有效期（晚于当前时间）', true),
    timeField('deliverBy', '最晚送达时间 deliverBy（选填）', false),
  );
  const hint = element(
    'p',
    '价格按元/吨填写（最多 2 位小数），重量按吨填写（最多 3 位小数）；提交时换算为分与千克。不可原地改价，调价请使用「作废并重发」。',
    'readonly-hint',
  );
  if (!sites.length) {
    panel.append(notice('当前卖家暂无启用的货源地，请先在「货源地」维护后再发布报价。', 'warning'));
    form.inert = true;
  }
  panel.append(relatedNote, form, hint);

  function prefill(reissue) {
    relatedQuoteId = reissue.relatedQuoteId;
    grid.querySelector('[name="sourceSiteId"]').value = reissue.sourceSiteId;
    grid.querySelector('[name="exWorksYuanPerTon"]').value = yuanInput(reissue.exWorksFenPerTon);
    grid.querySelector('[name="supplyTons"]').value = tonsInput(reissue.supplyKg);
    grid.querySelector('[name="pickupModes"]').value = reissue.pickupModes;
    grid.querySelector('[name="expiresAt"]').value = inputFromIso(reissue.expiresAt);
    grid.querySelector('[name="deliverBy"]').value = inputFromIso(reissue.deliverBy);
    relatedNote.textContent =
      '已作废原报价 ' +
      shortQuoteId(reissue.relatedQuoteId) +
      '，原参数已预填。请调整价格与有效期后发布新报价，新报价将保留关联。';
    relatedNote.hidden = false;
    panel.scrollIntoView({ block: 'start' });
    grid.querySelector('[name="exWorksYuanPerTon"]').focus();
  }
  return { panel, prefill };
}

export async function showSellerQuotes(data, options) {
  livingStyles();
  ambient();
  sellerStyles();
  const siteNames = new Map((data.sourceDirectory ?? []).map((site) => [site.id, site.name]));
  let quotes = (await requestJson('/api/quotes', options)).quotes;

  const listNotice = formResult();
  listNotice.setAttribute('role', 'status');
  const table = dataTable({
    label: '卖家报价列表',
    className: 'directory-panel seller-quote-table',
    columns: [
      { key: 'site', label: '货源地' },
      { key: 'price', label: '出厂价（元/吨）', amount: true },
      { key: 'supply', label: '可供量（吨）', amount: true },
      { key: 'remaining', label: '剩余（吨）', amount: true },
      { key: 'pickup', label: '提货方式' },
      { key: 'expires', label: '有效期' },
      { key: 'deliverBy', label: '最晚送达' },
      { key: 'state', label: '状态' },
      { key: 'related', label: '关联' },
      { key: 'action', label: '操作', className: 'action-column' },
    ],
    rows: [],
    emptyMessage: '当前暂无报价。使用上方表单发布第一条报价，买家端即可查价下单。',
  });

  function rows() {
    return quotes.map((quote) => ({
      site: siteNames.get(quote.sourceSiteId) ?? quote.sourceSiteId,
      price: yuanLabel(quote.exWorksFenPerTon),
      supply: tonsLabel(quote.supplyKg),
      remaining: tonsLabel(quote.remainingKg),
      pickup: pickupModesLabel(quote.pickupModes),
      expires: dateLabel(quote.expiresAt),
      deliverBy: quote.deliverBy ? dateLabel(quote.deliverBy) : '未约定',
      state: quoteBadge(quote),
      related: relatedCell(quote, quotes),
      action: actionCell(quote),
    }));
  }

  function refreshList() {
    table.update(rows());
  }

  async function reload() {
    quotes = (await requestJson('/api/quotes', options)).quotes;
    refreshList();
  }

  function reportSuccess(message) {
    listNotice.textContent = message;
    listNotice.dataset.kind = 'success';
    toast(message);
  }

  function actionCell(quote) {
    if (quote.status !== 'ACTIVE') return '—';
    const wrap = element('span', undefined, 'seller-actions');
    const voidButton = button('作废', 'button', 'button compact');
    voidButton.addEventListener('click', () =>
      confirmAction({
        title: '作废报价',
        message:
          '确认作废「' +
          (siteNames.get(quote.sourceSiteId) ?? quote.sourceSiteId) +
          ' · ' +
          yuanLabel(quote.exWorksFenPerTon) +
          ' 元/吨」的报价？作废后买家端灰显不可选，已生成订单不受影响。',
        confirmLabel: '确认作废',
        busyLabel: '作废中…',
        danger: true,
        action: async () => {
          await requestJson('/api/quotes/' + quote.id + '/void', options, { method: 'POST' });
          await reload();
          reportSuccess('报价已作废，买家端灰显；在途订单不受影响。');
        },
      }),
    );
    const reissueButton = button('作废并重发', 'button', 'button compact');
    reissueButton.addEventListener('click', () =>
      confirmAction({
        title: '作废并重发',
        message:
          '确认作废该报价并复制原参数到发布表单？作废立即生效，新报价需在表单中调整价格后发布，并保留与原报价的关联。',
        confirmLabel: '作废并预填',
        busyLabel: '作废中…',
        danger: true,
        action: async () => {
          const result = await requestJson('/api/quotes/' + quote.id + '/void?reissue=1', options, {
            method: 'POST',
          });
          await reload();
          publish.prefill(result.reissue);
          reportSuccess('原报价已作废，请在发布表单中调整参数后发布新报价。');
        },
      }),
    );
    wrap.append(voidButton, reissueButton);
    return wrap;
  }

  const publish = publishPanel(data, options, async (quote) => {
    await reload();
    reportSuccess(
      '报价已发布：' +
        (siteNames.get(quote.sourceSiteId) ?? quote.sourceSiteId) +
        ' · ' +
        yuanLabel(quote.exWorksFenPerTon) +
        ' 元/吨，买家端可查，刷新后仍可读回。',
    );
  });
  refreshList();
  const refreshHint = element('p', undefined, 'readonly-hint');
  refreshHint.textContent = '列表以课堂数据库为准；点击右上角「刷新」可重新读取。';
  table.panel.classList.add('lv-lift');
  entrance([publish.panel, table.panel], { stagger: 120, delay: 60 });
  return [publish.panel, listNotice, table.panel, refreshHint];
}
