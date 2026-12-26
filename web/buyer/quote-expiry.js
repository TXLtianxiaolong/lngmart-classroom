// Expires at the exact cutoff; the server independently rechecks availability on submit.
export function quoteLive(quote, at = Date.now()) {
  return Boolean(quote) && Date.parse(quote.expiresAt) > at;
}

export function restoreChoice(quotes, previousId) {
  if (!previousId) return quotes[0] ?? null;
  return quotes.find((quote) => quote.id === previousId) ?? null;
}

export function syncChoices(choices, selected, at, busy = false) {
  let available = 0;
  for (const { quote, radio } of choices) {
    const live = quoteLive(quote, at);
    radio.disabled = busy || !live;
    if (live) available++;
    else {
      radio.checked = false;
      if (quote === selected) selected = null;
    }
  }
  return { selected, available };
}

export function watchExpiry(quotes, update, clock = {}) {
  const now = clock.now ?? Date.now;
  const schedule = clock.schedule ?? setTimeout;
  const cancel = clock.cancel ?? clearTimeout;
  const deadlines = quotes.map((quote) => Date.parse(quote.expiresAt)).filter(Number.isFinite);
  let timer;
  function tick() {
    const at = now();
    update(at);
    let next = Infinity;
    for (const deadline of deadlines) {
      if (deadline > at && deadline < next) next = deadline;
    }
    if (next !== Infinity) timer = schedule(tick, Math.min(next - at, 2147483647));
  }
  tick();
  return () => cancel(timer);
}
