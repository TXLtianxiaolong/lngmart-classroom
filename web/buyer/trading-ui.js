// Buyer H5 product UI helpers; reuses the console building blocks with buyer role defaults.
import { element } from '../ui.js';
import { formatYuan } from '../trading-common.js';
import {
  authorizedImage,
  badge,
  card,
  confirmDialog,
  emptyBlock,
  errorBlock,
  field,
  input,
  kv,
  loadingBlock,
  notice,
  orderBadge,
  pickupBadge,
  priceBreakdown,
  reportBadge,
  select,
  setNotice,
  stat,
  stepper,
  textarea,
  timeline,
  withBusy,
} from '../features/trading-ui.js';

export {
  badge,
  card,
  confirmDialog,
  emptyBlock,
  errorBlock,
  field,
  input,
  kv,
  loadingBlock,
  notice,
  orderBadge,
  pickupBadge,
  priceBreakdown,
  reportBadge,
  select,
  setNotice,
  stat,
  stepper,
  textarea,
  timeline,
  withBusy,
};

export function buyerImage(attachment, options = {}) {
  return authorizedImage('buyer', attachment, options);
}

export function balanceHero({ title, account, subtitle }) {
  const hero = element('section', undefined, 'trade-buyer-hero');
  const head = element('div');
  head.append(element('h2', title));
  if (subtitle) head.append(element('p', subtitle, 'trade-small'));
  hero.append(head);
  if (!account) {
    hero.append(element('p', '暂无资金账户', 'trade-small'));
    return hero;
  }
  const balances = element('dl', undefined, 'trade-balances');
  for (const [label, value] of [
    ['可用余额（元）', formatYuan(account.availableFen)],
    ['总余额（元）', formatYuan(account.totalFen)],
    ['冻结金额（元）', formatYuan(account.reservedFen)],
  ]) {
    const item = element('div');
    item.append(element('span', label), element('b', value));
    balances.append(item);
  }
  hero.append(balances);
  return hero;
}
