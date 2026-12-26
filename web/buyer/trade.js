import { button, element, formField } from '../ui.js';
import {
  api,
  showTradeError,
  facts,
  link,
  notice,
  priceFields,
  tons,
  total,
  units,
  yuan,
} from '../features/trade.js';

const orderUrl = (id) => '/buyer/?page=orders&id=' + encodeURIComponent(id);
const key = (view) => 'pending-order:' + view.buyerId;
const prices = ({ factoryFenPerTon, freightFenPerTon, deliveredFenPerTon }) => ({
  factoryFenPerTon,
  freightFenPerTon,
  deliveredFenPerTon,
});

function recover(panel, view, options, body) {
  const feedback = notice();
  const retry = button('重试原采购'),
    lookup = button('回查订单');
  panel.replaceChildren(
    element('h2', '采购结果待核对'),
    facts([
      ['采购量', tons(body.quantityKg)],
      ['预计货款', yuan(total(body.quantityKg, body.deliveredFenPerTon))],
    ]),
    element('p', '连接中断或提交未完成，请先回查。重试只提交这一次采购。'),
    lookup,
    retry,
    feedback,
  );
  async function run(resend) {
    lookup.disabled = retry.disabled = true;
    feedback.textContent = '正在核对…';
    try {
      const order = resend
        ? (await api('orders', options, body)).order
        : (await api('orders', options)).orders.find((o) => o.requestId === body.requestId);
      if (!order) {
        feedback.textContent = '暂未查到该笔采购，可重试原采购。';
        return;
      }
      sessionStorage.removeItem(key(view));
      location.assign(orderUrl(order.id));
    } catch (error) {
      if (options.signal.aborted) return;
      showTradeError(error.message, options.signal);
      if (resend && error.status < 500) {
        sessionStorage.removeItem(key(view));
        panel.replaceChildren(element('p', error.message), link('重新查价', location.href));
      } else feedback.textContent = error.message;
    } finally {
      lookup.disabled = retry.disabled = false;
    }
  }
  retry.onclick = () => run(true);
  lookup.onclick = () => run(false);
}

export function pendingPurchase(content, view, options) {
  const pending = sessionStorage.getItem(key(view));
  if (!pending) return false;
  const panel = element('section', undefined, 'panel trade-block');
  recover(panel, view, options, JSON.parse(pending));
  content.replaceChildren(panel);
  return true;
}

export function purchaseButton(content, view, options, quote, station, reload) {
  const choose = button('选择报价', 'button', 'button primary');
  choose.onclick = () => {
    if (quote.expiresAt <= Date.now()) return reload();
    const section = element('section', undefined, 'panel trade-block');
    const back = button('返回查价');
    back.onclick = reload;
    const form = element('form', undefined, 'quote-form');
    const qty = element('input'),
      arrival = element('input');
    const submit = button('确认下单', 'submit', 'button primary');
    const estimate = element('strong', undefined, 'trade-price');
    const feedback = notice();
    const details = element('div');
    let selected = prices(quote);
    function preview() {
      try {
        const kg = units(qty.value);
        estimate.textContent =
          tons(kg) + ' · 预计货款 ' + yuan(total(kg, selected.deliveredFenPerTon));
      } catch (error) {
        estimate.textContent = error.message;
      }
    }
    form.append(
      formField('采购量（吨）', qty, {
        name: 'quantity',
        required: true,
        inputMode: 'decimal',
        placeholder: '例如 20.000',
      }),
      formField('要求到站时间（北京时间）', arrival, {
        name: 'arrivalAt',
        required: true,
        type: 'datetime-local',
      }),
    );
    section.append(
      back,
      element('h2', quote.sourceName + ' → ' + station.selectedOptions[0].text),
      element('small', quote.sellerName + ' · 到站时间须由卖家接单前核实。'),
      details,
      form,
      estimate,
      element('p', '可用余额 ' + view.account.available + ' 元'),
      feedback,
    );
    details.append(facts(priceFields(selected)));
    qty.oninput = preview;
    qty.value = String(view.plannedTons);
    preview();
    form.id = 'purchase';
    submit.setAttribute('form', form.id);
    section.append(submit);
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      let body;
      try {
        const quantityKg = units(qty.value);
        total(quantityKg, selected.deliveredFenPerTon);
        const arrivalAt = Date.parse(arrival.value + '+08:00');
        if (!Number.isSafeInteger(arrivalAt) || arrivalAt <= Date.now())
          throw new Error('要求到站时间应晚于当前时间。');
        body = {
          requestId:
            crypto.randomUUID?.() ??
            Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
              byte.toString(16).padStart(2, '0'),
            ).join(''),
          quoteId: quote.id,
          deliveryAddressId: station.value,
          quantityKg,
          arrivalAt,
          ...selected,
        };
        sessionStorage.setItem(key(view), JSON.stringify(body));
      } catch (error) {
        feedback.textContent = error.message;
        showTradeError(error.message, options.signal);
        return;
      }
      const controls = [submit, back, qty, arrival];
      controls.forEach((c) => (c.disabled = true));
      feedback.textContent = '正在提交采购…';
      try {
        const { order } = await api('orders', options, body);
        sessionStorage.removeItem(key(view));
        location.assign(orderUrl(order.id));
      } catch (error) {
        if (options.signal.aborted) return;
        if (!error.status || error.status >= 500) {
          recover(section, view, options, body);
          showTradeError('请先回查订单，避免重复采购。', options.signal, '采购结果待核对');
          return;
        }
        sessionStorage.removeItem(key(view));
        controls.forEach((c) => (c.disabled = false));
        feedback.textContent = error.message;
        if (error.code === 'PRICE_CHANGED' && error.latest) {
          const old = total(body.quantityKg, selected.deliveredFenPerTon);
          const latest = error.latest;
          details.replaceChildren(
            element('h3', '原报价'),
            facts([...priceFields(selected), ['预计货款', yuan(old)]]),
            element('h3', '最新报价'),
            facts([...priceFields(latest), ['预计货款', yuan(latest.estimatedFen)]]),
          );
          selected = prices(latest);
          preview();
          const delta = latest.estimatedFen - old;
          feedback.textContent =
            '价格已变动，按 ' +
            tons(body.quantityKg) +
            ' 计算，货款' +
            (delta >= 0 ? '增加' : '减少') +
            yuan(Math.abs(delta)) +
            '。请重新核对后确认。';
          submit.textContent = '按新价格确认下单';
          details.scrollIntoView({ block: 'center' });
        }
        showTradeError(
          feedback.textContent,
          options.signal,
          error.code === 'PRICE_CHANGED' ? '请核对最新价格' : undefined,
        );
      }
    };
    content.replaceChildren(section);
    qty.focus();
  };
  return choose;
}
