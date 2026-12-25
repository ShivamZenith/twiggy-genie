const $ = (selector) => document.querySelector(selector);
const state = { token: sessionStorage.getItem('twiggy_token') || '', profile: null, history: [], cart: null, pendingPreview: null, busy: false, userEmail: sessionStorage.getItem('twiggy_email') || '', isGuest: sessionStorage.getItem('twiggy_guest') === 'true' };
const rupees = (value) => `₹${Number(value || 0).toLocaleString('en-IN')}`;
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}), ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || `Request failed (${response.status})`);
  return data;
}
function toast(message) {
  const el = $('#toast'); el.textContent = message; el.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 2500);
}
function appendMessage(role, text = '') {
  $('#welcome-block').style.display = 'none';
  const row = document.createElement('div'); row.className = `message ${role}`;
  const avatar = document.createElement('div'); avatar.className = 'message-avatar'; avatar.textContent = role === 'user' ? 'Y' : '✳';
  const bubble = document.createElement('div'); bubble.className = 'message-content'; bubble.textContent = text;
  row.append(avatar, bubble); $('#messages').append(row); scrollChat();
  return bubble;
}
function scrollChat() { const area = $('#chat-scroll'); area.scrollTop = area.scrollHeight; }
function addToolActivity(name, args, result = null, isError = false) {
  const el = document.createElement('details'); el.className = 'tool-activity';
  const summary = document.createElement('summary'); summary.textContent = `${name} · ${result ? (isError ? 'needs attention' : 'completed') : 'running'}`;
  const pre = document.createElement('pre'); pre.textContent = `Arguments\n${JSON.stringify(args || {}, null, 2)}${result ? `\n\nResult\n${JSON.stringify(result, null, 2)}` : ''}`;
  el.append(summary, pre); $('#messages').append(el); scrollChat();
  return { el, summary, pre };
}
function renderRecommendations(items = []) {
  const root = $('#recommendations'); root.innerHTML = '';
  for (const item of items) {
    const card = document.createElement('article'); card.className = 'dish-card';
    const vegLabel = item.veg_type === 'veg' ? 'VEG' : item.veg_type === 'egg' ? 'CONTAINS EGG' : 'NON-VEG';
    card.innerHTML = `<div class="dish-topline"><span class="dish-type">${esc(vegLabel)}</span><span class="dish-price">${rupees(item.price)}</span></div><h3>${esc(item.name)}</h3><div class="dish-meta"><span>${esc(item.restaurant_name || item.restaurant_id || '')}</span><span>★ ${Number(item.rating || 0).toFixed(1)}</span><span>◷ ${Number(item.eta_minutes || 0)} min</span></div><div class="dish-meta"><span>${esc(item.cuisine || '')}</span><span>Spice ${Number(item.spice_level || 1)}/5</span></div><button type="button">＋ Add to cart</button>`;
    card.querySelector('button').addEventListener('click', () => addDish(item.id));
    root.append(card);
  }
  scrollChat();
}
function renderCart(cart) {
  state.cart = cart;
  const count = cart?.item_count || 0;
  $('#cart-count').textContent = count;
  const itemsRoot = $('#cart-items'); itemsRoot.innerHTML = '';
  if (!cart || !cart.items?.length) {
    $('#cart-restaurant').innerHTML = '<span class="restaurant-icon">⌂</span><span><strong>Ready when you are</strong><small>Your picks will show up here</small></span>';
    itemsRoot.innerHTML = '<div class="empty-cart"><div class="empty-cart-icon">＋</div><strong>Your cart is empty</strong><p>Ask Genie to find a dish, or add one from the recommendations.</p></div>';
    $('#cart-summary').hidden = true;
    return;
  }
  $('#cart-restaurant').innerHTML = `<span class="restaurant-icon">⌂</span><span><strong>${esc(cart.restaurant?.name || 'Selected restaurant')}</strong><small>${esc(cart.restaurant?.city || '')} · ${cart.restaurant?.is_open ? 'Open' : 'Closed'}</small></span>`;
  for (const item of cart.items) {
    const el = document.createElement('div'); el.className = 'cart-item';
    el.innerHTML = `<div class="cart-item-head"><span class="cart-item-name">${esc(item.name)}</span><span class="cart-item-price">${rupees(item.line_total)}</span></div><div class="cart-item-sub">${rupees(item.unit_price)} each · ${Number(item.eta_minutes || 0)} min</div><div class="qty-control"><button data-action="minus" aria-label="Decrease quantity">−</button><span>${item.quantity}</span><button data-action="plus" aria-label="Increase quantity">＋</button><span style="margin-left:auto;color:${item.safe_for_you ? '#709277' : '#b84e43'}">${item.safe_for_you ? '✓ Safe' : '⚠ Blocked'}</span></div>`;
    el.querySelector('[data-action="minus"]').addEventListener('click', () => setQuantity(item.dish_id, Math.max(0, item.quantity - 1)));
    el.querySelector('[data-action="plus"]').addEventListener('click', () => setQuantity(item.dish_id, item.quantity + 1));
    itemsRoot.append(el);
  }
  $('#cart-summary').hidden = false;
  $('#cart-subtotal').textContent = rupees(cart.subtotal);
  $('#cart-total').textContent = rupees(cart.total);
  $('#cart-eta').textContent = cart.eta_minutes ? `${cart.eta_minutes} min` : '—';
  $('#cart-warnings').textContent = cart.warnings?.length ? `⚠ ${cart.warnings.join(' · ')}` : '';
  scrollChat();
}
function renderProfile(profile) {
  state.profile = profile;
  $('#city').value = profile.city;
  $('#diet').value = profile.diet;
  $('#allergens').value = (profile.allergens || []).join(', ');
  $('#budget').value = profile.budget ?? '';
  $('#profile-name').textContent = state.isGuest ? 'Guest diner' : (state.userEmail || 'Twiggy member');
  $('#profile-summary').textContent = `${profile.city} · ${profile.diet}`;
}
async function createGuest() {
  const response = await fetch('/api/eval/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500, address: 'Indiranagar, Bengaluru' }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || 'Could not start a demo session.');
  state.token = data.token; state.userEmail = ''; state.isGuest = true;
  sessionStorage.setItem('twiggy_token', state.token); sessionStorage.removeItem('twiggy_email'); sessionStorage.setItem('twiggy_guest', 'true');
  return data.user.profile;
}
function showAuth(mode = 'login', error = '') {
  $('#auth-screen').hidden = false; $('#app-shell').hidden = true;
  setAuthMode(mode); setAuthError(error);
}
function setAuthError(message = '') {
  const el = $('#auth-error'); el.textContent = message; el.hidden = !message;
}
function setAuthMode(mode) {
  const register = mode === 'register';
  $('#login-form').hidden = register; $('#register-form').hidden = !register;
  $('#show-login').classList.toggle('active', !register); $('#show-register').classList.toggle('active', register);
  $('#show-login').setAttribute('aria-selected', String(!register)); $('#show-register').setAttribute('aria-selected', String(register));
  $('#auth-heading').textContent = register ? 'Make it yours.' : 'Welcome back.';
  $('#auth-subheading').textContent = register ? 'Create your account and tell Genie what you love.' : 'Sign in to pick up where your cravings left off.';
  setAuthError('');
}
async function enterApp(profile) {
  $('#auth-screen').hidden = true; $('#app-shell').hidden = false;
  renderProfile(profile); renderCart(await api('/api/cart'));
  const health = await fetch('/health').then((r) => r.json());
  if (health.features?.llm_enabled) $('.status-pill').innerHTML = '<i></i> Genie AI is connected';
  addWelcomeMessage();
}
async function boot() {
  if (!state.token) { showAuth('login'); return; }
  try {
    const me = await api('/api/me');
    await enterApp(me.profile);
  } catch (error) {
    state.token = ''; state.profile = null; state.userEmail = ''; state.isGuest = false;
    sessionStorage.removeItem('twiggy_token'); sessionStorage.removeItem('twiggy_email'); sessionStorage.removeItem('twiggy_guest');
    showAuth('login', 'Your session has expired. Please sign in again.');
  }
}
async function login(event) {
  event.preventDefault(); setAuthError('');
  const button = $('#login-form button[type="submit"]'); button.disabled = true; button.textContent = 'Signing in…';
  try {
    const result = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: $('#login-email').value.trim(), password: $('#login-password').value }) }).then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error?.message || 'Unable to sign in.'); return d; });
    state.token = result.token; state.userEmail = result.user?.email || $('#login-email').value.trim(); state.isGuest = false;
    sessionStorage.setItem('twiggy_token', state.token); sessionStorage.setItem('twiggy_email', state.userEmail); sessionStorage.removeItem('twiggy_guest');
    await enterApp(result.user?.profile || (await api('/api/me')).profile); toast('Welcome back.');
  } catch (error) { setAuthError(error.message); }
  finally { button.disabled = false; button.innerHTML = 'Log in <span>→</span>'; }
}
async function register(event) {
  event.preventDefault(); setAuthError('');
  const button = $('#register-form button[type="submit"]'); button.disabled = true; button.textContent = 'Creating account…';
  try {
    const payload = { email: $('#register-email').value.trim(), password: $('#register-password').value, city: $('#register-city').value, diet: $('#register-diet').value, allergens: $('#register-allergens').value.split(',').map((x) => x.trim()).filter(Boolean), budget: Number($('#register-budget').value) || 500 };
    const result = await fetch('/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }).then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error?.message || 'Unable to create account.'); return d; });
    state.token = result.token; state.userEmail = result.user?.email || payload.email; state.isGuest = false;
    sessionStorage.setItem('twiggy_token', state.token); sessionStorage.setItem('twiggy_email', state.userEmail); sessionStorage.removeItem('twiggy_guest');
    await enterApp(result.user?.profile || (await api('/api/me')).profile); toast('Your Twiggy account is ready.');
  } catch (error) { setAuthError(error.message); }
  finally { button.disabled = false; button.innerHTML = 'Create my account <span>→</span>'; }
}
async function enterAsGuest() {
  const button = $('#guest-access'); button.disabled = true; button.textContent = 'Preparing your table…'; setAuthError('');
  try { const profile = await createGuest(); await enterApp(profile); toast('You are browsing as a guest.'); }
  catch (error) { setAuthError(error.message); }
  finally { button.disabled = false; button.innerHTML = 'Continue as guest <span>↗</span>'; }
}
function logout() {
  state.token = ''; state.profile = null; state.cart = null; state.history = []; state.pendingPreview = null; state.userEmail = ''; state.isGuest = false;
  sessionStorage.removeItem('twiggy_token'); sessionStorage.removeItem('twiggy_email'); sessionStorage.removeItem('twiggy_guest');
  $('#messages').innerHTML = ''; $('#recommendations').innerHTML = ''; $('#order-feedback').innerHTML = '';
  $('#welcome-block').style.display = ''; showAuth('login'); toast('You have been logged out.');
}

function addWelcomeMessage() {
  // Keep the landing panel uncluttered until the user starts a conversation.
}
async function saveProfile() {
  try {
    const allergens = $('#allergens').value.split(',').map((x) => x.trim()).filter(Boolean);
    const result = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ city: $('#city').value, diet: $('#diet').value, allergens, budget: Number($('#budget').value) || null }) });
    renderProfile(result.profile); renderCart(await api('/api/cart')); state.pendingPreview = null;
    toast('Preferences saved. Existing order previews have been cleared.');
  } catch (error) { toast(error.message); }
}
async function addDish(dishId, quantity = 1) {
  try {
    const cart = await api('/api/cart/items', { method: 'POST', body: JSON.stringify({ dish_id: dishId, quantity }) });
    renderCart(cart); toast('Added to your cart.');
  } catch (error) { toast(error.message); }
}
async function setQuantity(dishId, quantity) {
  try { renderCart(await api(`/api/cart/items/${dishId}`, { method: 'PATCH', body: JSON.stringify({ quantity }) })); }
  catch (error) { toast(error.message); }
}
async function clearCart() {
  try { renderCart(await api('/api/cart', { method: 'DELETE' })); state.pendingPreview = null; toast('Cart cleared.'); }
  catch (error) { toast(error.message); }
}
function appendOrderCard(preview) {
  const root = $('#order-feedback'); root.innerHTML = '';
  const card = document.createElement('div'); card.className = 'order-preview';
  card.innerHTML = `<h3>Review your order</h3><p>${esc(preview.restaurant_name || preview.restaurant || 'Restaurant')} · ${esc(preview.city || '')}</p><p><strong>Delivery address:</strong> ${esc(preview.address || 'Address not provided')}</p><p>${(preview.items || []).map((i) => `${i.quantity} × ${esc(state.cart?.items?.find((x) => x.dish_id === i.dish_id)?.name || i.dish_id)}`).join('<br>')}</p><p>Delivery estimate: ${Number(preview.eta_minutes || 0)} minutes</p><div class="preview-total">${rupees(preview.total)}</div><p>${esc(preview.message || 'Nothing has been placed yet.')}</p><button class="button button-primary button-full" id="confirm-preview">Confirm and place order</button>`;
  root.append(card); $('#confirm-preview').addEventListener('click', () => confirmOrder(false));
  state.pendingPreview = preview; scrollChat();
}
async function previewOrder() {
  try {
    const preview = await api('/api/orders/preview', { method: 'POST', body: '{}' });
    appendOrderCard(preview); toast('Review your order before confirming.');
  } catch (error) { toast(error.message); }
}
async function confirmOrder(isSecond = false) {
  if (!state.pendingPreview) return;
  const body = { confirmation_id: state.pendingPreview.confirmation_id };
  if (isSecond) { body.second_confirmation_id = state.pendingPreview.second_confirmation_id; body.big_order_ack = true; }
  try {
    const result = await api('/api/orders', { method: 'POST', body: JSON.stringify(body) });
    if (result.requires_second_confirmation) {
      state.pendingPreview = { ...state.pendingPreview, second_confirmation_id: result.second_confirmation_id };
      $('#order-feedback').innerHTML = `<div class="order-preview"><h3>One more confirmation</h3><p>This is a large order above ₹2,000. Check the total carefully. The order has <strong>not</strong> been placed.</p><div class="preview-total">${rupees(result.total)}</div><button class="button button-primary button-full" id="confirm-large">Confirm large order</button></div>`;
      $('#confirm-large').addEventListener('click', () => confirmOrder(true));
      toast('A separate large-order confirmation is required.');
      return;
    }
    if (result.placed) {
      state.pendingPreview = null; $('#order-feedback').innerHTML = `<div class="order-status"><strong>✓ Order placed · ${esc(result.order_id)}</strong><p>${esc(result.restaurant)} · ${rupees(result.total)} · ETA ${result.eta_minutes} min</p><p>Current status: ${esc(result.status)}. You can track it from the cart panel.</p></div>`;
      renderCart(await api('/api/cart')); toast('Order placed successfully.');
      state.history.push({ role: 'assistant', content: `Order placed: ${result.order_id}` });
    }
  } catch (error) { toast(error.message); }
}
async function trackLatest() {
  try {
    const response = await api('/api/orders'); const order = response.orders?.[0];
    if (!order) return toast('There are no orders on this account yet.');
    const status = await api(`/api/orders/${order.order_id}`);
    const target = $('#order-feedback');
    target.innerHTML = `<div class="order-status"><strong>Order ${esc(status.order_id)} · ${esc(status.status)}</strong><p>${esc(status.restaurant)} · ${rupees(status.total)} · ${Number(status.eta_minutes)} min estimated delivery</p><p>Delivery address: ${esc(status.address?.address || status.address?.city || '')}</p></div>`;
    scrollChat();
  } catch (error) { toast(error.message); }
}

async function handleChat() {
  if (state.busy) return;
  const input = $('#chat-input'); const text = input.value.trim();
  if (!text) return;
  input.value = ''; input.style.height = 'auto'; state.busy = true; $('#send-button').disabled = true;
  const history = state.history.slice(-10);
  appendMessage('user', text); state.history.push({ role: 'user', content: text });
  const bubble = appendMessage('assistant', '');
  let assistantText = ''; let doneData = null; let eventName = 'message'; let dataBuffer = '';
  try {
    const response = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` }, body: JSON.stringify({ text, history }) });
    if (!response.ok) { const error = await response.json().catch(() => ({})); throw new Error(error.error?.message || 'Chat request failed.'); }
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
    const dispatch = (event, raw) => {
      let payload; try { payload = JSON.parse(raw); } catch { payload = { text: raw }; }
      if (event === 'token') { assistantText += payload.text || ''; bubble.textContent = assistantText; scrollChat(); }
      else if (event === 'tool_call') addToolActivity(payload.name, payload.arguments);
      else if (event === 'tool_result') addToolActivity(`${payload.name} result`, {}, payload.result, payload.isError);
      else if (event === 'warning') toast(payload.message || 'Using safe fallback mode.');
      else if (event === 'profile_updated') renderProfile(payload.profile);
      else if (event === 'done') doneData = payload;
      else if (event === 'error') throw new Error(payload.message || 'Genie could not answer.');
    };
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n'); buffer = blocks.pop() || '';
      for (const block of blocks) {
        let event = 'message'; let raw = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          if (line.startsWith('data:')) raw += line.slice(5).trim();
        }
        if (raw) dispatch(event, raw);
      }
    }
    if (assistantText) { bubble.textContent = assistantText; state.history.push({ role: 'assistant', content: assistantText }); }
    if (doneData) {
      renderCart(doneData.cart); renderProfile(doneData.profile);
      if (doneData.recommendations?.length) renderRecommendations(doneData.recommendations);
      if (doneData.confirmation) appendOrderCard(doneData.confirmation);
      if (doneData.order) $('#order-feedback').innerHTML = `<div class="order-status"><strong>✓ Order placed · ${esc(doneData.order.order_id)}</strong><p>${esc(doneData.order.status)} · ETA ${doneData.order.eta_minutes} min</p></div>`;
    }
    if (!assistantText && doneData?.order) bubble.textContent = `Order placed. ID: ${doneData.order.order_id}`;
    if (!assistantText && !doneData?.order) bubble.textContent = 'I completed the request. Please check your cart for the latest state.';
  } catch (error) {
    bubble.textContent = `Sorry, I couldn't complete that: ${error.message}`; toast(error.message);
  } finally { state.busy = false; $('#send-button').disabled = false; input.focus(); scrollChat(); }
}

function openConnect() {
  const origin = window.location.origin;
  $('#mcp-url').value = `${origin}/mcp`;
  $('#mcp-token').value = state.token;
  const config = { mcpServers: { twiggy: { url: `${origin}/mcp`, headers: { Authorization: `Bearer ${state.token}` } } } };
  $('#mcp-config').textContent = JSON.stringify(config, null, 2);
  $('#connect-modal').hidden = false;
}
function closeConnect() { $('#connect-modal').hidden = true; }
async function copyValue(id) {
  const value = $(id).value || $(id).textContent;
  try { await navigator.clipboard.writeText(value); toast('Copied to clipboard.'); }
  catch { $(id).select?.(); toast('Select and copy the value.'); }
}

$('#show-login').addEventListener('click', () => setAuthMode('login'));
$('#show-register').addEventListener('click', () => setAuthMode('register'));
$('#login-form').addEventListener('submit', login);
$('#register-form').addEventListener('submit', register);
$('#guest-access').addEventListener('click', enterAsGuest);
$('#logout-button').addEventListener('click', logout);

$('#save-profile').addEventListener('click', saveProfile);
$('#send-button').addEventListener('click', handleChat);
$('#chat-input').addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); handleChat(); } });
$('#chat-input').addEventListener('input', (event) => { event.target.style.height = 'auto'; event.target.style.height = `${Math.min(100, event.target.scrollHeight)}px`; });
$('.quick-section').querySelectorAll('[data-prompt]').forEach((button) => button.addEventListener('click', () => { $('#chat-input').value = button.dataset.prompt; handleChat(); }));
$('#clear-cart').addEventListener('click', clearCart);
$('#preview-order').addEventListener('click', previewOrder);
$('#track-latest').addEventListener('click', trackLatest);
$('#connect-open').addEventListener('click', openConnect);
$('#connect-top').addEventListener('click', openConnect);
$('#connect-close').addEventListener('click', closeConnect);
$('#connect-modal').addEventListener('click', (event) => { if (event.target.id === 'connect-modal') closeConnect(); });
document.querySelectorAll('[data-copy]').forEach((button) => button.addEventListener('click', () => copyValue(`#${button.dataset.copy}`)));
$('#copy-config').addEventListener('click', () => navigator.clipboard.writeText($('#mcp-config').textContent).then(() => toast('Configuration copied.')).catch(() => toast('Copy not available in this browser.')));

boot();
