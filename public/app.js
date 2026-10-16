const $ = id => document.getElementById(id);
let ownerToken = sessionStorage.getItem('agentic-pay-owner') || '';
let state;
let messageTimer;
const grantDialog = $('grant-dialog');
const settingsDialog = $('settings-dialog');
function message(text, error = false) {
  if (grantDialog.open) { $('grant-message').className = error ? 'form-error' : 'form-success'; $('grant-message').textContent = text; return; }
  $('message').textContent = text; $('message').className = error ? 'error' : ''; $('message').hidden = false;
  clearTimeout(messageTimer); messageTimer = setTimeout(() => $('message').hidden = true, 6500);
}
async function api(path, body) {
  const response = await fetch('/api/owner' + path, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + ownerToken, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
  const data = await response.json();
  if (!response.ok) { const error = new Error(data.message || data.error); error.status = response.status; throw error; }
  return data;
}
function amount(atomic) {
  const n = BigInt(atomic || '0'), decimals = state?.decimals || 6, scale = 10n ** BigInt(decimals);
  const fraction = String(n % scale).padStart(decimals, '0').replace(/0+$/, '');
  return String(n / scale) + (fraction ? '.' + fraction : '');
}
function toAtomic(value) {
  const decimals = state?.decimals || 6, parts = String(value).split('.');
  if (parts.length > 2 || !parts.every(p => /^\d+$/.test(p)) || (parts[1]?.length || 0) > decimals) throw new Error('Use a valid ' + state.currency + ' amount with at most ' + decimals + ' decimal places.');
  return String(BigInt(parts[0]) * 10n ** BigInt(decimals) + BigInt((parts[1] || '').padEnd(decimals, '0')));
}
function shortAddress(value) { return value.slice(0, 5) + '…' + value.slice(-5); }
function el(tag, text, className) { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; }
function icon(name) { const node = el('span', undefined, 'icon icon-' + name); node.setAttribute('aria-hidden', 'true'); return node; }
function date(value, withYear = true) { return new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'Asia/Kolkata' }); }
async function copyAddress(value) {
  await navigator.clipboard.writeText(value); message('Wallet address copied.');
}
async function loadBalance(manual = false) {
  $('wallet-funds').setAttribute('aria-busy', 'true');
  try {
    const balance = await api('/wallet/balance');
    $('wallet-funds').textContent = balance.simulation ? '—' : amount(state.currency === 'SOL' ? balance.solLamports : balance.usdcAtomic);
    $('wallet-funds').title = balance.simulation ? 'Simulation has no on-chain balance' : 'Actual wallet funds on Solana ' + state.chain;
    $('balance').textContent = manual ? (balance.simulation ? 'Simulation has no on-chain balance.' : 'Balance updated just now.') : '';
  } catch {
    $('wallet-funds').textContent = '—';
    $('balance').textContent = 'Balance unavailable. Try Check balance again.';
  } finally { $('wallet-funds').removeAttribute('aria-busy'); }
}
function renderGrants() {
  $('grants').replaceChildren();
  if (!state.grants.length) { $('grants').append(el('p', 'No agents yet. Create a grant to connect your first agent.', 'empty')); return; }
  const header = el('div', undefined, 'grants-header');
  for (const text of ['Agent', 'Remaining', 'Per payment', 'Daily limit', 'Expires', '']) header.append(el('span', text));
  header.setAttribute('aria-hidden', 'true'); $('grants').append(header);
  for (const grant of state.grants) {
    const row = el('article', undefined, 'grant'); row.setAttribute('aria-label', 'Grant for ' + grant.name);
    const name = el('div', undefined, 'grant-name');
    name.append(el('span', grant.name.slice(0, 2).toUpperCase(), 'avatar'), el('h3', grant.name)); row.append(name);
    const remaining = el('div', undefined, 'grant-remaining');
    remaining.append(el('span', 'Remaining', 'grant-mobile-label'), el('div', amount(grant.budget.availableAtomic) + ' ' + state.currency, 'amount'), el('div', 'of ' + amount(grant.total) + ' ' + state.currency, 'sub')); row.append(remaining);
    for (const [label, value, className] of [['Per payment', grant.per_payment, 'grant-per-payment'], ['Daily limit', grant.daily, 'grant-daily']]) {
      const cell = el('div', undefined, className); cell.append(el('span', label, 'grant-mobile-label'), el('span', amount(value) + ' ' + state.currency)); row.append(cell);
    }
    const expiry = el('div', undefined, 'grant-expires'); expiry.append(el('span', 'Expires', 'grant-mobile-label'), el('span', date(grant.expires))); row.append(expiry);
    const action = el('div', undefined, 'grant-action');
    const active = !grant.revoked && new Date(grant.expires) > new Date();
    if (active) {
      const button = el('button', 'Revoke', 'danger'); button.setAttribute('aria-label', 'Revoke grant for ' + grant.name);
      button.addEventListener('click', () => run(button, async () => { await api('/grants/' + grant.id + '/revoke', {}); await refresh(); message('Grant revoked. New payments are blocked.'); })); action.append(button);
    } else action.append(el('span', grant.revoked ? 'Revoked' : 'Expired', 'inactive'));
    row.append(action); $('grants').append(row);
  }
}
function renderPayments() {
  $('payments').replaceChildren(); $('no-payments').hidden = state.payments.length > 0;
  for (const payment of state.payments) {
    const row = el('tr'), created = el('td');
    created.append(el('span', date(payment.created) + ',', 'date-line'), el('span', new Date(payment.created).toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toUpperCase() + ' IST', 'date-line'));
    row.append(created, el('td', state.grants.find(g => g.id === payment.grant_id)?.name || 'Agent'), el('td', amount(payment.amount) + ' ' + state.currency, 'payment-amount'));
    const recipient = payment.result?.recipient || state.merchantAddress;
    const recipientCell = el('td', undefined, 'recipient');
    const copy = el('button', shortAddress(recipient), 'recipient-copy'); copy.title = recipient; copy.setAttribute('aria-label', 'Copy recipient ' + recipient); copy.append(icon('copy'));
    copy.addEventListener('click', () => run(copy, () => copyAddress(recipient))); recipientCell.append(copy); row.append(recipientCell);
    const status = el('td'), labels = { settled: 'Confirmed', unknown: 'Unconfirmed', failed: 'Failed', reserved: 'Reserved', signing: 'Signing', signed: 'Signed', submitting: 'Pending' };
    status.append(el('span', labels[payment.state] || payment.state, 'status ' + payment.state)); row.append(status);
    const receipt = el('td');
    if (payment.receipt && !payment.receipt.simulation) {
      const link = el('a', 'View receipt', 'receipt-link'); link.href = 'https://explorer.solana.com/tx/' + encodeURIComponent(payment.receipt.transaction) + (state.chain === 'devnet' ? '?cluster=devnet' : ''); link.target = '_blank'; link.rel = 'noopener noreferrer'; link.append(icon('arrow-square-out')); receipt.append(link);
    } else if (payment.receipt) receipt.append(el('span', 'Simulation', 'muted'));
    if (payment.result) {
      const details = el('details', undefined, 'result-details');
      details.append(el('summary', payment.result.purpose ? 'Transfer details' : 'Delivered JSON'));
      if (payment.result.purpose) {
        const info = el('dl', undefined, 'transfer-details');
        for (const [label, value] of [['Recipient', payment.result.recipient], ['Amount', amount(payment.result.amountAtomic) + ' ' + state.currency]]) { info.append(el('dt', label), el('dd', value)); }
        details.append(info);
      } else details.append(el('pre', JSON.stringify(payment.result, null, 2)));
      receipt.append(details);
    }
    if (payment.error) receipt.append(el('p', payment.error, 'payment-error'));
    if (payment.state === 'unknown' || (payment.state === 'settled' && !payment.result)) {
      const button = el('button', 'Recover receipt', 'secondary recover-button'); button.addEventListener('click', () => run(button, async () => { await api('/payments/' + payment.id + '/reconcile', {}); await refresh(); message('Receipt checked. Unconfirmed payments keep their reservation.'); })); receipt.append(button);
    }
    row.append(receipt); $('payments').append(row);
  }
}
async function refresh() {
  state = await api('/state');
  $('login').hidden = true; $('console').hidden = false;
  $('mode').textContent = state.mode === 'simulation' ? 'Simulation' : 'Solana ' + (state.chain === 'devnet' ? 'Devnet' : 'Mainnet');
  for (const node of document.querySelectorAll('[data-currency]')) node.textContent = state.currency;
  for (const id of ['total', 'per-payment', 'daily']) { $(id).step = '0.' + '0'.repeat(state.decimals - 1) + '1'; $(id).min = $(id).step; }
  $('available').textContent = amount(state.ownerBudget.availableAtomic); $('spent').textContent = amount(state.ownerBudget.spentAtomic); $('reserved').textContent = amount(state.ownerBudget.reservedAtomic); $('budget-total').textContent = amount(state.ownerBudget.totalAtomic);
  const total = BigInt(state.ownerBudget.totalAtomic), spent = BigInt(state.ownerBudget.spentAtomic), reserved = BigInt(state.ownerBudget.reservedAtomic), available = BigInt(state.ownerBudget.availableAtomic);
  const usedPct = Number(total ? (spent + reserved) * 10000n / total : 0n) / 100, availablePct = Number(total ? available * 10000n / total : 0n) / 100;
  $('budget-progress').value = Math.min(100, usedPct);
  $('budget-used-label').textContent = (Number(total ? spent * 10000n / total : 0n) / 100) + '% spent' + (reserved ? ' · ' + amount(reserved) + ' ' + state.currency + ' reserved' : '');
  $('budget-available-label').textContent = availablePct + '% available';
  $('wallet-address').textContent = shortAddress(state.walletAddress); $('wallet-copy').title = state.walletAddress; $('wallet-copy').setAttribute('aria-label', 'Copy wallet address ' + state.walletAddress);
  $('wallet-description').textContent = 'Agent spending wallet on Solana ' + state.chain + '.';
  $('notice').textContent = state.mode === 'simulation' ? 'Simulation uses no on-chain funds. Budgets are spending limits, not wallet funds.' : state.chain === 'devnet' ? 'Devnet uses test tokens with no monetary value. Only fund this wallet with the amount you want agents to spend.' : 'Mainnet payments move real funds. Only fund this wallet with the amount you want agents to spend.';
  $('chain').textContent = 'Solana ' + state.chain; $('service-price').textContent = amount(state.priceAtomic); $('example').textContent = 'Convert this CSV to JSON. Spend at most ' + amount(state.priceAtomic) + ' ' + state.currency + '.';
  $('settings-network').textContent = 'Solana ' + state.chain; $('settings-mode').textContent = state.mode === 'simulation' ? 'Simulation' : 'On-chain'; $('settings-currency').textContent = state.currency;
  renderGrants(); renderPayments(); await loadBalance();
}
async function run(button, fn) {
  button.disabled = true;
  try { await fn(); }
  catch (error) {
    if (error.status === 401) { lock(); message('Your session is unavailable. Connect with your owner token again.', true); }
    else if (grantDialog.open) { $('grant-message').className = 'form-error'; $('grant-message').textContent = error.message; }
    else message(error.message, true);
  } finally { button.disabled = false; }
}
function clearCredential() { $('credential-config').value = ''; $('credential').hidden = true; $('grant-form').hidden = false; $('grant-message').textContent = ''; }
function lock() {
  ownerToken = ''; state = undefined; sessionStorage.removeItem('agentic-pay-owner');
  grantDialog.close(); settingsDialog.close(); clearCredential(); $('console').hidden = true; $('login').hidden = false; $('mode').textContent = 'Local console'; $('owner-token').value = ''; window.scrollTo(0, 0); $('owner-token').focus();
}
$('login-form').addEventListener('submit', event => { event.preventDefault(); run(event.submitter, async () => { ownerToken = $('owner-token').value.trim(); await refresh(); sessionStorage.setItem('agentic-pay-owner', ownerToken); $('owner-token').value = ''; }); });
$('create-agent').addEventListener('click', () => { $('grant-message').textContent = ''; grantDialog.showModal(); });
$('close-grant').addEventListener('click', () => grantDialog.close());
grantDialog.addEventListener('close', clearCredential);
$('grant-form').addEventListener('submit', event => {
  event.preventDefault(); run(event.submitter, async () => {
    $('grant-message').textContent = '';
    const form = new FormData(event.target), totalAtomic = toAtomic(form.get('total')), perPaymentAtomic = toAtomic(form.get('perPayment')), dailyAtomic = toAtomic(form.get('daily'));
    if (BigInt(perPaymentAtomic) > BigInt(totalAtomic) || BigInt(dailyAtomic) > BigInt(totalAtomic)) throw new Error('Per-payment and daily limits must not exceed the total budget.');
    const grant = await api('/grants', { name: form.get('name').trim(), totalAtomic, perPaymentAtomic, dailyAtomic, expiresAt: new Date(Date.now() + Number(form.get('days')) * 86400000).toISOString() });
    $('credential-config').value = JSON.stringify({ mcpServers: { 'agentic-pay': { command: 'node', args: ['REPLACE_WITH_ABSOLUTE_PROJECT_PATH/src/mcp.js'], env: { AGENT_PAY_URL: location.origin, AGENT_PAY_TOKEN: grant.token } } } }, null, 2);
    $('credential').hidden = false; $('grant-form').hidden = true;
    // Keep the one-time credential visible even if a later refresh fails.
    try { await refresh(); } catch { $('grant-message').textContent = 'Agent created. Save its credential now; refresh the console afterward.'; }
    $('credential-config').focus();
  });
});
$('copy-credential').addEventListener('click', event => run(event.currentTarget, async () => { await navigator.clipboard.writeText($('credential-config').value); message('Configuration copied. Replace the project path before using it.'); }));
$('refresh').addEventListener('click', event => run(event.currentTarget, refresh));
$('balance-button').addEventListener('click', event => run(event.currentTarget, () => loadBalance(true)));
for (const id of ['copy-address', 'wallet-copy']) $(id).addEventListener('click', event => run(event.currentTarget, () => copyAddress(state.walletAddress)));
$('logout').addEventListener('click', lock); $('settings-lock').addEventListener('click', lock);
$('settings-button').addEventListener('click', () => { if (state) settingsDialog.showModal(); else { $('owner-token').focus(); message('Connect to your console to view settings.'); } });
$('close-settings').addEventListener('click', () => settingsDialog.close());
function updateNavigation() {
  const hash = location.hash || '#overview';
  for (const link of document.querySelectorAll('.rail nav a')) { const active = link.getAttribute('href') === hash; link.classList.toggle('active', active); if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); }
}
window.addEventListener('hashchange', updateNavigation); updateNavigation();
if (ownerToken) refresh().catch(error => { if (error.status === 401) lock(); message(error.message, true); });
