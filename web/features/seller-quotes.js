import { dataTable, element, formatYuan, stateBadge } from '../ui.js';
import { dateLabel, moneyLabel, namedRecord } from './location-display.js';
import { quoteEditorButton } from './quote-modal.js';

function quoteStatusBadge(status) {
  if (status === 'ACTIVE') return stateBadge('ACTIVE', 'ACTIVE', '有效中');
  const labels = {
    UNROUTABLE: '不可配送',
    SUPERSEDED: '已替代',
    REVOKED: '已作废',
    EXPIRED: '已过期',
    SOURCE_DISABLED: '货源已停用',
  };
  return element('span', labels[status] ?? '待核对', 'badge');
}

function quoteRows(quotes) {
  return quotes.map((quote) => ({
    code: quote.code,
    source: namedRecord(quote.sourceSiteName, quote.sourceSiteCode),
    price: moneyLabel(quote.exFactoryFenPerTon),
    validUntil: dateLabel(quote.validUntil),
    routes: quote.activeRouteCount + ' 条',
    status: quoteStatusBadge(quote.status),
    createdAt: dateLabel(quote.createdAt),
  }));
}

async function fetchSellerQuotes(requestOptions) {
  const response = await fetch('/api/quotes', requestOptions);
  const payload = await response.json().catch(() => null);
  if (requestOptions.signal?.aborted) return null;
  if (!response.ok) {
    throw new Error(payload?.error?.message || '读取已发布报价失败，请重试。');
  }
  return Array.isArray(payload?.quotes) ? payload.quotes : [];
}

export async function showSellerQuotes(data, requestOptions) {
  const quotes = await fetchSellerQuotes(requestOptions);
  if (!quotes) return [];

  let currentQuotes = quotes;
  const writable = data.catalogWritable === true;
  const enabledSites = Array.isArray(data.sourceSites) ? data.sourceSites : [];

  const { panel: listPanel, update } = dataTable({
    label: '已发布报价列表',
    className: 'quote-list-panel',
    columns: [
      { key: 'code', label: '报价编码', className: 'code-column' },
      { key: 'source', label: '货源地', className: 'site-column' },
      { key: 'price', label: '出厂价（元/吨）', amount: true },
      { key: 'validUntil', label: '有效期至', className: 'date-column' },
      { key: 'routes', label: '可用启用线路', amount: true },
      { key: 'status', label: '状态' },
      { key: 'createdAt', label: '发布时间', className: 'date-column' },
    ],
    rows: quoteRows(currentQuotes),
    emptyMessage: '暂未发布报价。可点击右上角「+ 发布报价」或使用底部 AI 助手快速起草发布。',
  });

  const statusBanner = element('p', undefined, 'form-result');
  statusBanner.setAttribute('role', 'status');
  statusBanner.style.margin = '0 0 14px';

  async function onPublished(payload) {
    const suffix =
      payload.status === 'UNROUTABLE' ? '；该货源当前暂无可用启用线路，暂不对买家展示。' : '。';
    statusBanner.dataset.kind = 'success';
    statusBanner.textContent =
      '已发布报价 ' +
      payload.code +
      '（出厂价 ' +
      formatYuan(payload.exFactoryFenPerTon) +
      ' 元/吨）' +
      suffix;

    try {
      const refreshed = await fetchSellerQuotes(requestOptions);
      if (refreshed) {
        currentQuotes = refreshed;
        update(quoteRows(currentQuotes));
      }
    } catch {
      currentQuotes = [payload, ...currentQuotes];
      update(quoteRows(currentQuotes));
    }
  }

  const toolbar = element('div', undefined, 'list-toolbar');
  const toolbarMain = element('div', undefined, 'page-heading-main');
  const hint = element(
    'span',
    writable ? '仅展示本方货源与可用线路数' : '当前实例为只读模式，仅供查看',
    'list-hint',
  );
  toolbarMain.append(element('h2', '已发布报价'), hint);
  toolbar.append(toolbarMain);
  if (writable) {
    toolbar.append(quoteEditorButton(enabledSites, requestOptions, { onPublished }));
  }

  listPanel.prepend(toolbar, statusBanner);
  return [listPanel];
}
