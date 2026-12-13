'use strict';

const workspaces = {
  ops: {
    title: '运营后台',
    summary: '核对买家准入状态和账户余额。',
    token: 'classroom-ops',
    exercise: '登记到账，核对订单的冻结、扣款和对应流水。',
    cards: buildOpsCards,
  },
  seller: {
    title: '卖家后台',
    summary: '查看可用货源地、配送线路和固定运费。',
    token: 'classroom-seller',
    exercise: '发布报价，处理接单、履约和卖家最终确认。',
    cards: buildSellerCards,
  },
};

const pageTitle = document.getElementById('page-title');
const pageSummary = document.getElementById('page-summary');
const session = document.getElementById('session');
const statusPanel = document.getElementById('status-panel');
const statusMessage = document.getElementById('status');
const retry = document.getElementById('retry');
const dataPanels = document.getElementById('data-panels');
const roleButtons = [...document.querySelectorAll('[data-role]')];
const wholeYuan = new Intl.NumberFormat('zh-CN');

let selectedRole = 'ops';
let currentRequest;

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function formatYuan(fen) {
  if (!Number.isSafeInteger(fen)) throw new Error('课堂金额应为整数分');
  const cents = BigInt(fen);
  const absolute = cents < 0n ? -cents : cents;
  const fraction = String(absolute % 100n).padStart(2, '0');
  return (cents < 0n ? '−' : '') + wholeYuan.format(absolute / 100n) + '.' + fraction;
}

function badge(label, positive) {
  return element('span', label, positive ? 'badge positive' : 'badge');
}

function stateBadge(state, successState, successLabel) {
  if (state === successState) return badge(successLabel, true);
  const alternatives = {
    DISABLED: '已停用',
    EXPIRED: '已到期',
    PENDING: '待审核',
    REJECTED: '已退回',
    SUSPENDED: '已暂停',
  };
  return badge(alternatives[state] ?? '待核对', false);
}

function tableCard(title, columns, rows, emptyMessage, details = '') {
  const card = element('section', undefined, 'card');
  const heading = element('div', undefined, 'card-heading');
  const titleNode = element('h2', title);
  titleNode.id = 'section-' + columns[0].key;
  card.setAttribute('aria-labelledby', titleNode.id);
  heading.append(titleNode, element('p', rows.length + ' 条' + details));
  card.append(heading);
  if (rows.length === 0) {
    card.append(element('p', emptyMessage, 'empty'));
    return card;
  }

  const scroll = element('div', undefined, 'table-scroll');
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-labelledby', titleNode.id);
  const table = element('table');
  const thead = table.createTHead();
  const headerRow = thead.insertRow();
  for (const column of columns) {
    const header = element('th', column.label, column.amount ? 'amount' : undefined);
    header.scope = 'col';
    headerRow.append(header);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tableRow = body.insertRow();
    for (const column of columns) {
      const cell = tableRow.insertCell();
      const value = row[column.key];
      if (column.amount) cell.className = 'amount';
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value ?? '—';
    }
  }
  scroll.append(table);
  card.append(scroll);
  return card;
}

function buildSellerCards({ sourceSites, routes }) {
  return [
    tableCard(
      '货源地',
      [
        { key: 'name', label: '货源地名称' },
        { key: 'address', label: '地址' },
        { key: 'siteState', label: '状态' },
      ],
      sourceSites.map((site) => ({
        name: site.name,
        address: site.address,
        siteState: stateBadge(site.status, 'ENABLED', '已启用'),
      })),
      '当前卖家暂无货源地。',
    ),
    tableCard(
      '配送线路',
      [
        { key: 'origin', label: '货源地' },
        { key: 'destination', label: '收货地' },
        { key: 'freight', label: '运费（元/吨）', amount: true },
      ],
      routes.map((route) => ({
        origin: route.sourceSiteName,
        destination: route.deliveryAddressName,
        freight: formatYuan(route.freightFenPerTon),
      })),
      '当前卖家暂无已配置的配送线路。',
    ),
  ];
}

function buildOpsCards({ buyers, accounts }) {
  return [
    tableCard(
      '买家企业',
      [
        { key: 'name', label: '企业名称' },
        { key: 'buyerState', label: '企业审核' },
        { key: 'contractState', label: '购销合同' },
      ],
      buyers.map((buyer) => ({
        name: buyer.name,
        buyerState: stateBadge(buyer.status, 'APPROVED', '已审核'),
        contractState: stateBadge(buyer.contractStatus, 'ACTIVE', '生效中'),
      })),
      '当前暂无买家企业。',
    ),
    tableCard(
      '企业账户',
      [
        { key: 'buyerName', label: '买家企业' },
        { key: 'accountState', label: '账户状态' },
        { key: 'total', label: '总余额', amount: true },
        { key: 'reserved', label: '冻结金额', amount: true },
        { key: 'available', label: '可用余额', amount: true },
      ],
      accounts.map((account) => ({
        buyerName: account.buyerName,
        accountState: stateBadge(account.status, 'ACTIVE', '正常'),
        total: formatYuan(account.totalFen),
        reserved: formatYuan(account.reservedFen),
        available: formatYuan(account.availableFen),
      })),
      '当前暂无企业账户。',
      ' · 金额单位为元',
    ),
  ];
}

function showStatus(kind, message) {
  statusPanel.hidden = false;
  statusPanel.dataset.kind = kind;
  statusMessage.textContent = message;
  retry.hidden = kind !== 'error';
}

async function loadWorkspace(role) {
  selectedRole = role;
  const workspace = workspaces[role];
  currentRequest?.abort();
  const request = new AbortController();
  currentRequest = request;

  for (const button of roleButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.role === role));
  }
  pageTitle.textContent = workspace.title;
  pageSummary.textContent = workspace.summary;
  document.title = workspace.title + ' · LNGMart 课堂工作台';
  session.hidden = true;
  dataPanels.hidden = true;
  dataPanels.replaceChildren();
  dataPanels.setAttribute('aria-busy', 'true');
  showStatus('loading', '正在读取课堂资料…');

  try {
    const response = await fetch('/api/bootstrap', {
      headers: { Authorization: 'Bearer ' + workspace.token },
      signal: request.signal,
    });
    const data = await response.json().catch(() => null);
    if (request.signal.aborted) return;
    if (!response.ok) {
      throw new Error(data?.error?.message || '读取数据失败，请重试。');
    }
    if (data?.identity?.role !== role) throw new Error('课堂服务返回的身份与当前工作台不一致。');

    const cards = workspace.cards(data);
    const exercise = element('details', undefined, 'exercise');
    exercise.append(
      element('summary', '本工作台的课堂任务'),
      element('p', workspace.exercise + '这些操作将在课堂上实现。'),
    );
    document.getElementById('session-name').textContent = data.identity.displayName;
    document.getElementById('session-subject').textContent = data.identity.subjectName;
    dataPanels.append(...cards, exercise);
    dataPanels.hidden = false;
    session.hidden = false;
    statusPanel.hidden = true;
  } catch (error) {
    if (request.signal.aborted) return;
    const message =
      error instanceof TypeError
        ? '无法读取课堂资料。请确认课堂服务正在运行后重试。'
        : error.message;
    showStatus('error', message);
  } finally {
    if (currentRequest === request) dataPanels.setAttribute('aria-busy', 'false');
  }
}

for (const button of roleButtons) {
  button.addEventListener('click', () => {
    const role = button.dataset.role;
    if (role !== selectedRole) loadWorkspace(role);
  });
}

retry.addEventListener('click', () => loadWorkspace(selectedRole));
loadWorkspace(selectedRole);
