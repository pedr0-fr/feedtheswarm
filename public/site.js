const $ = (id) => document.getElementById(id);
const num = (n) => n.toLocaleString('en-US');

async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { link: data.link });
  return data;
}
const explain = (err) => err instanceof TypeError ? 'Could not reach the server. Try again.' : err.message;

// Amounts keep their thousands separators while you type, with the cursor staying by the same digit.
const amount = (input) => Number(input.value.replace(/\D/g, ''));
for (const input of document.querySelectorAll('.sats')) {
  input.addEventListener('input', () => {
    let digits = input.value.slice(0, input.selectionStart).replace(/\D/g, '').length;
    const value = input.value.replace(/\D/g, '').slice(0, 15);
    input.value = value && num(Number(value));
    let caret = 0;
    while (digits > 0 && caret < input.value.length) if (/\d/.test(input.value[caret++])) digits--;
    input.setSelectionRange(caret, caret);
  });
}

const form = $('donate');
if (form) {
  const checkout = $('checkout');
  let current, method;

  const audience = () => `${$('audience-kind').value}:${$('audience').value}`;
  const gift = () => ({ sats: amount($('sats')), days: $('days').valueAsNumber, audience: audience(), coordinator: $('coordinator').value });

  function estimate() {
    const { sats, days } = gift(), n = $('audience').valueAsNumber || 0;
    const { size, max } = $('coordinator').selectedOptions[0].dataset, { cut, minRunners, minPercent, maxPercent } = form.dataset;
    const percent = $('audience-kind').value === 'pct';
    $('audience').min = percent ? minPercent : minRunners;
    $('audience').max = percent ? maxPercent : max;
    const people = percent ? Math.ceil((size * n) / 100) : n;
    $('audience-hint').textContent = percent ? `From ${minPercent}% to ${maxPercent}% of ${num(Number(size))} runners.` : Number(size) ? `From ${minRunners} to ${num(Number(max))} runners.` : `At least ${minRunners} runners.`;
    const perDay = Math.floor((sats * (1 - cut / 100)) / days);
    $('estimate').textContent = perDay > 0 && $('audience').checkValidity() ? `About ${num(perDay)} sats ${days === 1 ? 'in one payout' : 'a day'}, shared by ${people ? `${num(people)} ${people === 1 ? 'runner' : 'runners'}` : `the top ${n}%`}.` : '';
  }
  form.addEventListener('input', estimate);
  estimate();

  // Errors from the server may come with a link to get in touch.
  function fail(err) {
    $('status').textContent = explain(err);
    if (!err.link) return;
    const a = Object.assign(document.createElement('a'), { href: err.link.href, textContent: err.link.text, rel: 'noopener', target: '_blank' });
    $('status').append(' ', a, '.');
  }

  $('preview-close').addEventListener('click', () => $('preview').close());
  $('preview-open').addEventListener('click', async (e) => {
    if (!form.reportValidity()) return;
    const button = e.currentTarget;
    button.disabled = true;
    $('status').textContent = '';
    try {
      const p = await post('/api/preview', gift());
      $('preview-summary').textContent = `${num(p.pot)} sats over ${p.days} ${p.days === 1 ? 'day' : 'days'}, shared by ${num(p.people)} ${p.people === 1 ? 'runner' : 'runners'}${form.dataset.cut > 0 ? `, after the site’s ${form.dataset.cut}%` : ''}.`;
      const row = (cells) => {
        const tr = document.createElement('tr');
        cells.forEach((text, i) => { const td = document.createElement('td'); td.textContent = text; td.className = i === 1 ? 'name' : i > 1 ? 'n' : ''; tr.append(td); });
        return tr;
      };
      const person = (r) => { const share = (100 * r.sats) / p.pot; 
        const tr = row([num(r.rank), r.handle, share && share < 0.01 ? '<0.01%' : `${share.toFixed(2)}%`, num(r.sats)]);
        if (r.waived) tr.children[1].append(' ', Object.assign(document.createElement('small'), { className: 'tag', textContent: 'waived' }));
        return tr;
      };
      const gap = document.createElement('tr');
      gap.append(Object.assign(document.createElement('td'), { colSpan: 4, className: 'muted gap', textContent: `${num(p.skipped)} more in between${p.skippedWaived ? `, ${num(p.skippedWaived)} waived` : ''}` }));
      $('preview-rows').replaceChildren(...p.top.map(person), ...(p.skipped ? [gap] : []), ...p.bottom.map(person));
      $('preview-warning').textContent = p.unpaid ? `${num(p.unpaid)} of them would get nothing, because their daily part is less than 1 sat. Choose fewer runners or days, or give more.` : '';
      $('preview').showModal();
    } catch (err) { fail(err); }
    finally { button.disabled = false; }
  });

  function show(next) {
    method = next;
    const chain = method === 'onchain', way = current[method];
    for (const tab of $('methods').children) tab.setAttribute('aria-pressed', String(tab.dataset.method === method));
    $('qr').src = way.qr;
    $('pay').href = way.uri;
    $('pay-text').value = way.text;
    $('pay-label').textContent = chain ? 'Bitcoin address' : 'Lightning invoice';
    $('pay-note').textContent = chain ? `Send exactly ${current.btc} BTC, in one payment, within 24 hours. It counts once the network confirms it.` : '';
    $('pay-status').textContent = 'Waiting for payment…';
  }
  $('methods').addEventListener('click', (e) => { if (e.target.dataset.method) show(e.target.dataset.method); });
  $('pay-text').addEventListener('focus', (e) => e.target.select());
  $('copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('pay-text').value); $('pay-status').textContent = 'Copied. Waiting for payment…'; }
    catch { $('pay-text').focus(); $('pay-status').textContent = 'Copying is blocked here. The text is selected, so copy it by hand.'; }
  });
  $('close').addEventListener('click', () => checkout.close());
  checkout.addEventListener('close', () => {
    $('status').textContent = current && !current.paid ? 'If you already paid, your donation still counts. It shows on the ledger once it arrives.' : '';
    current = undefined;
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('.primary');
    button.disabled = true;
    $('status').textContent = 'Creating invoice…';
    try {
      current = await post('/api/donations', {
        ...gift(), name: $('donor-name').value, url: $('donor-url').value,
      });
      $('status').textContent = '';
      $('due').textContent = `${num(current.sats)} sats`;
      $('paying').hidden = false;
      $('methods').hidden = !current.onchain;
      show('lightning');
      checkout.showModal();
      watch(current.id);
    } catch (err) { fail(err); }
    finally { button.disabled = false; }
  });

  async function watch(id) {
    while (current?.id === id) {
      await new Promise((done) => setTimeout(done, 2500));
      if (current?.id !== id) return;
      let state;
      try { state = await (await fetch(`/api/donations/${id}`)).json(); } catch { continue; }
      if (current?.id !== id) return;
      if (state.paid) {
        current.paid = true;
        $('paying').hidden = true;
        $('pay-status').textContent = `Received ${num(current.sats)} sats. Thank you for feeding the swarm.`;
        return;
      }
      if (state.confirming) {
        $('paying').hidden = true;
        $('pay-status').textContent = 'Payment seen. It counts once the Bitcoin network confirms it. You can close this window.';
      } else if (Date.now() > current[method].expiresAt) {
        $('pay-status').textContent = `This ${method === 'onchain' ? 'address' : 'invoice'} has expired. Close this window and donate again for a new one.`;
      }
    }
  }
}

$('nostr')?.addEventListener('click', async () => {
  const status = $('sign-in-status');
  if (!window.nostr) { status.textContent = 'No Nostr extension found. Install one, such as Alby or nos2x, and reload this page.'; return; }
  status.textContent = 'Waiting for your Nostr extension…';
  try {
    const draft = await (await fetch('/auth/nostr/challenge')).json();
    const event = await window.nostr.signEvent({ ...draft, created_at: Math.floor(Date.now() / 1000) });
    location.href = (await post('/auth/nostr', { event })).next;
  } catch (err) { status.textContent = explain(err) || 'Sign-in was cancelled.'; }
});

for (const risky of document.querySelectorAll('form[data-confirm]')) {
  risky.addEventListener('submit', (e) => { if (!confirm(risky.dataset.confirm)) e.preventDefault(); });
}
