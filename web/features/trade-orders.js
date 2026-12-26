import { button, dataTable, element, formatYuan, settlementBasisLabel } from '../ui.js';
import { tradeRequest } from './trade-client.js';
import { tonsText, timeText, decimalUnits } from './trade-values.js';
import {
  actionButton,
  checkedTime,
  refreshWhileVisible,
  facts,
  field,
  message,
  orderLink,
  resultLine,
  runAction,
  section,
  stateLabel,
} from './trade-ui.js';

export async function showOrders(data, options, buyer = false) {
  const root = element('div', undefined, 'trade-stack');
  const id = new URLSearchParams(location.search).get('id');
  if (!id) {
    const { orders } = await tradeRequest('/api/orders', options);
    const makeRows = (orders) =>
      orders.map((order) => ({
        number: orderLink(order, buyer),
        status: stateLabel(order.status),
        quantity: tonsText(order.quantityKg) + ' 吨',
        expected: formatYuan(order.expectedFen) + ' 元',
        actual: order.status === 'COMPLETED' ? formatYuan(order.settlementFen) + ' 元' : '未扣款',
        arrival: timeText(order.requestedArrivalAt),
      }));
    const table = dataTable({
      label: buyer ? '我的订单' : '本方配送订单',
      columns: [
        { key: 'number', label: '订单号' },
        { key: 'status', label: '状态' },
        { key: 'quantity', label: '采购数量', amount: true },
        { key: 'expected', label: '预计货款', amount: true },
        { key: 'actual', label: '实际扣款', amount: true },
        { key: 'arrival', label: '要求到站时间' },
      ],
      rows: makeRows(orders),
      emptyMessage: buyer
        ? '暂无订单。请先按收货站查价并提交采购要求。'
        : '暂无待处理订单。买家下单后可在此接单与配送。',
    });
    const updated = element('p', '更新于 ' + checkedTime() + '，每 10 秒自动刷新', 'list-count');
    table.panel.append(updated);
    let last = JSON.stringify(orders);
    refreshWhileVisible(
      options.signal,
      async () => {
        const fresh = await tradeRequest('/api/orders', options);
        const next = JSON.stringify(fresh.orders);
        if (last !== next) {
          table.update(makeRows(fresh.orders));
          last = next;
        }
        updated.textContent = '更新于 ' + checkedTime() + '，每 10 秒自动刷新';
      },
      () => {
        updated.textContent = '刷新失败，保留上次结果。可手动刷新或等待自动重试。';
      },
    );
    if (buyer) {
      const bar = element('div', undefined, 'trade-order-start');
      const start = element('a', '新增订单', 'button primary');
      start.href = '/buyer/?page=quotes';
      bar.append(element('span', '按收货站比价，选择报价后下单。'), start);
      return [bar, table.panel];
    }
    return [table.panel];
  }
  let order, settlementCheck, updateCheck;
  let epoch = 0;
  async function load() {
    const stamp = ++epoch;
    const payload = await tradeRequest('/api/orders/' + encodeURIComponent(id), options);
    if (options.signal?.aborted || stamp !== epoch) return;
    order = payload.order;
    settlementCheck = payload.settlementCheck;
    updateCheck = null;
    render();
  }
  function render() {
    root.replaceChildren();
    const back = element('a', '返回订单列表', 'text-link');
    back.href = buyer ? '/buyer/?page=orders' : '/?page=seller-orders';
    const panel = section(order.orderNumber, stateLabel(order.status));
    panel.append(
      facts([
        ['货源地', order.sourceSiteName],
        [
          '配送区域',
          order.destinationRegion
            ? [
                order.destinationRegion.province,
                order.destinationRegion.city,
                order.destinationRegion.district,
              ]
                .filter(Boolean)
                .join(' ')
            : typeof order.deliveryRegion === 'object' && order.deliveryRegion
              ? [
                  order.deliveryRegion.province,
                  order.deliveryRegion.city,
                  order.deliveryRegion.district,
                ]
                  .filter(Boolean)
                  .join(' ')
              : (order.deliveryRegion ?? '见订单约定'),
        ],
        ...(buyer ? [['收货站', order.deliveryAddressName ?? '本企业收货站']] : []),
        ['采购数量', tonsText(order.quantityKg) + ' 吨'],
        ['出厂价', formatYuan(order.factoryFenPerTon) + ' 元/吨'],
        ['每吨运费', formatYuan(order.freightFenPerTon) + ' 元/吨'],
        ['订单到站价', formatYuan(order.deliveredFenPerTon) + ' 元/吨'],
        ['预计货款 / 本单初始冻结', formatYuan(order.expectedFen) + ' 元'],
        ['要求到站时间', timeText(order.requestedArrivalAt)],
        ['合同计量依据', settlementBasisLabel(order.settlementBasis)],
      ]),
    );
    root.append(back, panel);
    const result = resultLine();
    const actions = element('div', undefined, 'form-actions');
    async function act(action) {
      await tradeRequest(`/api/orders/${encodeURIComponent(id)}/${action}`, options, {
        method: 'POST',
        body: {},
      });
      await load();
    }
    if (!buyer && order.status === 'PENDING_ACCEPTANCE')
      actions.append(actionButton('接受订单', result, () => act('accept'), true));
    if (!buyer && order.status === 'ACCEPTED')
      actions.append(actionButton('开始配送', result, () => act('start-delivery'), true));
    if (actions.children.length) panel.append(actions, result);
    if (!buyer && order.status === 'FULFILLING')
      root.append(fulfillmentEditor(order, options, load));
    else if (order.status !== 'PENDING_ACCEPTANCE' && order.status !== 'ACCEPTED')
      root.append(fulfillmentView(order, options));
    if (buyer && order.status === 'AWAITING_BUYER_CONFIRMATION') {
      const confirm = section(
        '核对交货资料',
        '请查看上方装卸重量与凭证。确认后进入待卖家确认，货款仍冻结。',
      );
      const check = field('confirmed', '我已核对本单装卸记录、凭证和结算量', {
        type: 'checkbox',
        required: false,
      });
      const result = resultLine();
      const control = actionButton(
        '确认本单收货记录',
        result,
        async () => {
          if (!check.input.checked) throw new Error('请先核对并勾选确认交货资料。');
          await act('buyer-confirm');
        },
        true,
      );
      confirm.append(check.node, control, result);
      root.append(confirm);
    }
    if (!buyer && order.status === 'AWAITING_SELLER_CONFIRMATION') {
      const confirm = section(
        '最终确认并结算',
        '按锁定结算量与订单到站价结算，解除本单冻结并扣实际货款。资金不足时全部保持原状，运营登记到账后需主动重试。',
      );
      confirm.append(
        facts([
          ['锁定结算量', tonsText(order.settlementKg) + ' 吨'],
          ['实际结算金额', formatYuan(order.settlementFen) + ' 元'],
        ]),
      );
      let failedCheck;
      const check = field('confirmed', '我已核对交付结果和实际应收货款', {
        type: 'checkbox',
        required: false,
      });
      const result = resultLine();
      confirm.append(
        check.node,
        actionButton(
          '最终确认并扣款',
          result,
          async () => {
            if (!check.input.checked) throw new Error('请先核对应收货款并勾选确认。');
            try {
              await act('seller-confirm');
            } catch (error) {
              if (error.checkedAt) {
                updateCheck?.(error);
                failedCheck = error;
                error.message += ' 本次核对时间 ' + checkedTime(error.checkedAt) + '。';
              }
              throw error;
            }
          },
          true,
        ),
        result,
      );
      const hint = element('p', undefined, 'trade-note');
      updateCheck = (snapshot) => {
        if (
          snapshot &&
          failedCheck &&
          snapshot.checkedAt > failedCheck.checkedAt &&
          snapshot.shortfallFen !== failedCheck.shortfallFen
        ) {
          failedCheck = null;
          check.input.checked = false;
          message(result, '资金情况已更新，请重新核对后确认。');
        }
        hint.textContent = snapshot
          ? '本单资金缺口 ' +
            formatYuan(snapshot.shortfallFen) +
            ' 元 · ' +
            checkedTime(snapshot.checkedAt) +
            '。补款前请重新核对。'
          : '缺口更新失败，请重新读取后核对。';
      };
      updateCheck(settlementCheck);
      confirm.append(hint);
      const reload = actionButton('到账后重新读取并核对', result, load);
      confirm.append(reload);
      root.append(confirm);
    }
    if (order.status === 'COMPLETED') {
      const done = section('本单已完成', '本单冻结已解除，实际货款只扣一次。交货资料保持锁定。');
      done.append(facts([['实际扣款', formatYuan(order.settlementFen) + ' 元']]));
      root.append(done);
    }
  }
  await load();
  if (!buyer)
    refreshWhileVisible(
      options.signal,
      async () => {
        if (!updateCheck) return;
        const stamp = epoch;
        const payload = await tradeRequest('/api/orders/' + encodeURIComponent(id), options);
        if (stamp !== epoch || options.signal.aborted) return;
        if (payload.order.status !== order.status) {
          order = payload.order;
          updateCheck = null;
          render();
          return;
        }
        updateCheck(payload.settlementCheck);
      },
      () => updateCheck?.(null),
    );
  return [root];
}

function fulfillmentView(order, options) {
  const panel = section(
    '交货记录',
    order.status === 'FULFILLING'
      ? '卖家正在配送并准备交货资料。'
      : '已提交的重量、结算量和凭证已锁定。',
  );
  panel.append(
    facts([
      ['实际装货净重', tonsText(order.loadedKg) + ' 吨'],
      ['实际卸货净重', tonsText(order.unloadedKg) + ' 吨'],
      ['本单结算量', tonsText(order.settlementKg) + ' 吨'],
      [
        '实际结算金额',
        order.settlementFen == null ? '待提交' : formatYuan(order.settlementFen) + ' 元',
      ],
    ]),
  );
  for (const kind of ['loading', 'unloading']) {
    const group = section(kind === 'loading' ? '装货凭证' : '卸货凭证');
    for (const attachment of (order.attachments ?? []).filter((row) => row.kind === kind))
      group.append(fileButton(order.id, attachment, options));
    if (!group.querySelector('button')) group.append(element('p', '尚未提交凭证', 'trade-note'));
    panel.append(group);
  }
  return panel;
}

function fileButton(orderId, attachment, options) {
  const wrapper = element('div', undefined, 'trade-file');
  const result = resultLine();
  const control = actionButton('查看 ' + attachment.originalName, result, async () => {
    const blob = await tradeRequest(
      `/api/orders/${encodeURIComponent(orderId)}/attachments/${encodeURIComponent(attachment.id)}`,
      options,
      { binary: true },
    );
    const url = URL.createObjectURL(blob);
    const link = element('a', '文件已读取，点击打开或下载', 'text-link');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.download = attachment.originalName;
    result.replaceChildren(link);
    setTimeout(() => {
      URL.revokeObjectURL(url);
      link.removeAttribute('href');
      link.textContent = '文件链接已过期，可重新查看。';
    }, 60000);
  });
  wrapper.append(control, result);
  return wrapper;
}

function fulfillmentEditor(order, options, reload) {
  const panel = section(
    '记录实际交货',
    '装货和卸货各至少一份 JPG、PNG 或 PDF，每份不超过 5 MiB，每类最多 5 份。提交成功后无法修改重量、结算量或凭证。',
  );
  const form = element('form', undefined, 'trade-form');
  const loaded = field('loadedTons', '实际装货净重（吨）', {
    value: order.loadedKg == null ? '' : tonsText(order.loadedKg),
    inputMode: 'decimal',
    required: false,
  });
  const unloaded = field('unloadedTons', '实际卸货净重（吨）', {
    value: order.unloadedKg == null ? '' : tonsText(order.unloadedKg),
    inputMode: 'decimal',
    required: false,
  });
  const settlement = field('settlementTons', '本单结算量（吨）', {
    value: order.settlementKg == null ? '' : tonsText(order.settlementKg),
    inputMode: 'decimal',
    required: false,
  });
  const grid = element('div', undefined, 'form-grid');
  grid.append(loaded.node, unloaded.node, settlement.node);
  const hint = element(
    'p',
    '当前合同' + settlementBasisLabel(order.settlementBasis) + '，结算量必须与对应磅单净重一致。',
    'trade-note',
  );
  const fill = button('按合同填入结算量');
  fill.addEventListener('click', () => {
    settlement.input.value =
      order.settlementBasis === 'UNLOADED_WEIGHT' ? unloaded.input.value : loaded.input.value;
  });
  const result = resultLine();
  let attachments = [...(order.attachments ?? [])];
  const groups = element('div', undefined, 'trade-attachments');
  const uploadResults = { loading: resultLine(), unloading: resultLine() };
  let draftVersion = order.draftVersion;
  const reread = actionButton('重新读取最新资料并核对', result, reload);
  reread.hidden = true;
  let mutating = false;
  async function mutate(action) {
    if (mutating) throw new Error('正在保存履约资料，请等待当前操作完成。');
    mutating = true;
    const controls = [...form.querySelectorAll('button, input')].map((node) => [
      node,
      node.disabled,
    ]);
    for (const [node] of controls) node.disabled = true;
    try {
      return await action();
    } catch (error) {
      if (error.code === 'STALE_DRAFT') {
        locked.input.checked = false;
        reread.hidden = false;
        try {
          const { order: current } = await tradeRequest(
            '/api/orders/' + encodeURIComponent(order.id),
            options,
          );
          error.message +=
            ' 最新装货 / 卸货 / 结算量（吨）为 ' +
            [current.loadedKg, current.unloadedKg, current.settlementKg].map(tonsText).join(' / ') +
            '，已引用凭证 ' +
            current.attachmentIds.length +
            ' 份。重新读取会替换本页未保存的内容。';
        } catch {
          error.message += ' 最新资料暂时无法读取。';
        }
      }
      throw error;
    } finally {
      mutating = false;
      for (const [node, disabled] of controls) node.disabled = disabled;
    }
  }
  function renderAttachments(changed) {
    for (const kind of ['loading', 'unloading']) {
      if (changed && changed !== kind) continue;
      const group = section(kind === 'loading' ? '装货凭证' : '卸货凭证');
      for (const file of attachments.filter((row) => row.kind === kind)) {
        const row = element('div', undefined, 'trade-file-row');
        row.append(fileButton(order.id, file, options));
        const deleted = resultLine();
        row.append(
          actionButton('删除未提交凭证', deleted, () =>
            mutate(async () => {
              const removed = await tradeRequest(
                `/api/orders/${encodeURIComponent(order.id)}/attachments/${encodeURIComponent(file.id)}`,
                options,
                { method: 'DELETE', headers: { 'X-Draft-Version': draftVersion } },
              );
              draftVersion = removed.order.draftVersion;
              attachments = attachments.filter((row) => row.id !== file.id);
              renderAttachments(kind);
            }),
          ),
          deleted,
        );
        group.append(row);
      }
      const input = field(kind, kind === 'loading' ? '选择装货文件' : '选择卸货文件', {
        type: 'file',
        required: false,
        accept: '.jpg,.jpeg,.png,.pdf',
        multiple: true,
      });
      const uploadResult = uploadResults[kind];
      const upload = actionButton('上传所选文件', uploadResult, () =>
        mutate(async () => {
          const files = [...input.input.files];
          if (!files.length) throw new Error('请先选择文件。');
          if (attachments.filter((row) => row.kind === kind).length + files.length > 5)
            throw new Error('每类最多上传 5 份凭证。');
          const prepared = files.map((file) => {
            if (file.size === 0 || file.size > 5 * 1024 * 1024)
              throw new Error('每份文件必须非空且不超过 5 MiB。');
            const type = /[.]pdf$/i.test(file.name)
              ? 'application/pdf'
              : /[.]png$/i.test(file.name)
                ? 'image/png'
                : /[.]jpe?g$/i.test(file.name)
                  ? 'image/jpeg'
                  : null;
            if (!type) throw new Error('仅支持 JPG、PNG 或 PDF。');
            return { file, type };
          });
          try {
            for (const { file, type } of prepared) {
              const payload = await tradeRequest(
                `/api/orders/${encodeURIComponent(order.id)}/attachments?kind=${kind}`,
                options,
                {
                  method: 'POST',
                  binary: true,
                  body: file,
                  headers: { 'Content-Type': type, 'X-File-Name': encodeURIComponent(file.name) },
                },
              );
              attachments.push(payload.attachment);
            }
            message(uploadResult, '所选文件已上传，可继续核对重量并保存草稿。');
          } finally {
            renderAttachments(kind);
          }
        }),
      );
      group.append(input.node, upload, uploadResult);
      const previous = groups.querySelector('[data-kind="' + kind + '"]');
      group.dataset.kind = kind;
      if (previous) previous.replaceWith(group);
      else groups.append(group);
    }
  }
  renderAttachments();
  async function save() {
    for (const input of [loaded.input, unloaded.input, settlement.input])
      if (input.value) decimalUnits(input.value, 3, { positive: true });
    const body = {
      draftVersion,
      loadedTons: loaded.input.value || null,
      unloadedTons: unloaded.input.value || null,
      settlementTons: settlement.input.value || null,
      attachmentIds: attachments.map((row) => row.id),
    };
    const saved = await tradeRequest(
      `/api/orders/${encodeURIComponent(order.id)}/fulfillment`,
      options,
      {
        method: 'PUT',
        body,
      },
    );
    draftVersion = saved.order.draftVersion;
  }
  const actions = element('div', undefined, 'form-actions');
  const saveButton = button('保存履约草稿', 'submit');
  const locked = field('lockAcknowledged', '我已核对资料，理解成功提交后本期不支持修改', {
    type: 'checkbox',
    required: false,
  });
  const submit = actionButton(
    '提交并锁定交货资料',
    result,
    () =>
      mutate(async () => {
        if (!locked.input.checked) throw new Error('请先核对资料并确认提交后的锁定规则。');
        for (const input of [loaded.input, unloaded.input, settlement.input])
          decimalUnits(input.value, 3, { positive: true });
        for (const kind of ['loading', 'unloading'])
          if (!attachments.some((row) => row.kind === kind))
            throw new Error(
              kind === 'loading' ? '请上传至少一份装货凭证。' : '请上传至少一份卸货凭证。',
            );
        await save();
        await tradeRequest(
          `/api/orders/${encodeURIComponent(order.id)}/submit-fulfillment`,
          options,
          { method: 'POST', body: { draftVersion } },
        );
        await reload();
      }),
    true,
  );
  actions.append(saveButton, submit);
  form.append(grid, hint, fill, groups, locked.node, actions, result);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    runAction(saveButton, result, () =>
      mutate(async () => {
        await save();
        message(result, '草稿已保存。可继续补充，尚未提交锁定。');
      }),
    );
  });
  panel.append(form, reread);
  return panel;
}
