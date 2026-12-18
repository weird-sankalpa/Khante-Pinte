/* ==========================================================================
   KHANTE PINTE — Professional Owner POS & Admin Portal (owner.html)
   - Loud New-Order Audio Alarm + Live Realtime Alerts
   - Thermal 80mm / A4 KOT & Customer Bill Printing
   - Analytics (Today, 7d, 1m, 3m, All, Custom + CSV Export)
   - Menu Offers, Price Editor, Delete Items & Short/Long Delivery Settings
   - Voucher Code Manager
   - Rider Creation, Salary / Commission Payroll (3 Lakh = 2% Bonus) & Tips
   - Payment Gateway API & Secret Key Vault (eSewa, Khalti, Fonepay)
   ========================================================================== */

let currentUser = null;
let ownerStatus = { isOwner: false, hasAnyOwner: true, email: '' };
let orders = [];
let riders = [];
let menuItems = [];
let vouchers = [];
let vendors = [];
let vendorPurchases = [];
let deliveryZones = [];
let riderPayouts = [];
let paymentGateways = [];
let storeSettings = {
  hours_override: 'auto',
  customer_ui_mode: 'v1',
  delivery_fee: 150,
  short_delivery_fee: 100,
  long_delivery_fee: 150,
  short_ride_km: 3,
  kitchen_lat: 26.5294,
  kitchen_lng: 87.2799
};

let ownerTab = 'orders';
let ownerOrderFilter = 'all';
let ownerMenuSearch = '';
let ownerZoneFilter = 'all';
let ownerZoneGpsLat = null;
let ownerZoneGpsLng = null;
let ownerInvSubTab = 'stock';
let ownerInvCatFilter = 'core';
let ownerInvSearch = '';
let ownerSelfCart = {};
let ownerAuthMode = 'password';
let pendingOwnerOtpEmail = '';
let lastRiderOtpNote = '';

// Analytics state
let analyticsRange = '7d';
let customStartDate = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
let customEndDate = new Date().toISOString().slice(0, 10);

// Loud Order Alarm state
let audioCtx = null;
let alarmEnabled = true;
let alarmLoopId = null;
let ringingOrder = null;
let knownOrderIds = new Set();
let ordersInitialized = false;
let ownerPollId = null;

/* ==========================================================================
   LOUD NEW-ORDER NOTIFICATION SOUND ENGINE (Web Audio API — Zero Dependencies)
   ========================================================================== */
function ensureAudioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}

function playSingleLoudChime() {
  const ctx = ensureAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime;

  // Loud urgent kitchen order bell sequence (3 strong resonant chimes + alert beep)
  const notes = [
    { freq: 880, start: 0.00, dur: 0.22 },
    { freq: 1174.66, start: 0.20, dur: 0.22 },
    { freq: 1567.98, start: 0.40, dur: 0.38 },
    { freq: 1174.66, start: 0.85, dur: 0.20 },
    { freq: 1567.98, start: 1.05, dur: 0.45 }
  ];

  notes.forEach(n => {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc1.type = 'triangle';
    osc2.type = 'sawtooth';
    osc1.frequency.setValueAtTime(n.freq, now + n.start);
    osc2.frequency.setValueAtTime(n.freq * 1.5, now + n.start);

    gain.gain.setValueAtTime(0.001, now + n.start);
    gain.gain.linearRampToValueAtTime(0.95, now + n.start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.01, now + n.start + n.dur);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(ctx.destination);

    osc1.start(now + n.start);
    osc2.start(now + n.start);
    osc1.stop(now + n.start + n.dur + 0.03);
    osc2.stop(now + n.start + n.dur + 0.03);
  });
}

function triggerNewOrderAlarm(order) {
  ringingOrder = order;
  renderAlarmBanner();

  if (alarmEnabled) {
    playSingleLoudChime();
    if (alarmLoopId) clearInterval(alarmLoopId);
    let rings = 0;
    alarmLoopId = setInterval(() => {
      rings += 1;
      if (!ringingOrder || rings >= 12) {
        clearInterval(alarmLoopId);
        alarmLoopId = null;
        return;
      }
      playSingleLoudChime();
    }, 2200);
  }

  if ('Notification' in window && Notification.permission === 'granted') {
    new Notification(`NEW ORDER: ${order.order_code}`, {
      body: `${order.customer_name} • ${formatRs(order.total)} • ${order.location_address}`,
      icon: 'assets/icons/owner-192.png'
    });
  }
}

function stopOrderAlarm() {
  ringingOrder = null;
  if (alarmLoopId) {
    clearInterval(alarmLoopId);
    alarmLoopId = null;
  }
  renderAlarmBanner();
}

function testLoudAlarmSound() {
  ensureAudioContext();
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
  playSingleLoudChime();
  showToast('Order alarm sound enabled & tested!', 'success');
}

function renderAlarmBanner() {
  const host = document.getElementById('ownerAlarmHost');
  if (!host) return;
  if (!ringingOrder) {
    host.innerHTML = '';
    return;
  }
  const o = ringingOrder;
  host.innerHTML = `
    <div class="new-order-alarm-banner">
      <div>
        <div style="font-weight:800; font-size:1rem;">
          <i class="fa-solid fa-bell fa-shake"></i> NEW ORDER RECEIVED — ${escapeHtml(o.order_code)} (${formatRs(o.total)})
        </div>
        <div style="font-size:0.82rem; opacity:0.95;">
          ${escapeHtml(o.customer_name)} • ${escapeHtml(o.customer_phone)} • ${escapeHtml(o.location_address)}
        </div>
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        <button class="btn btn-sm" style="background:#ffffff; color:#991b1b;" onclick="acceptRingingOrder('${o.id}')">
          <i class="fa-solid fa-check"></i> Accept &amp; Stop Alarm
        </button>
        <button class="btn btn-sm" style="background:#ffffff; color:#1a1513;" onclick="printOrderKOT('${o.id}')">
          <i class="fa-solid fa-receipt"></i> Print KOT
        </button>
        <button class="btn btn-sm" style="background:rgba(255,255,255,0.2); color:#ffffff; border:1px solid #ffffff;" onclick="stopOrderAlarm()">
          Mute
        </button>
      </div>
    </div>
  `;
}

async function acceptRingingOrder(orderId) {
  stopOrderAlarm();
  await ownerUpdateOrderStatus(orderId, 'confirmed');
}

/* ==========================================================================
   AUTH & DATA SYNC
   ========================================================================== */
async function initOwnerAuth(session) {
  currentUser = session?.user || null;
  if (!currentUser) {
    ownerStatus = { isOwner: false, hasAnyOwner: true, email: '' };
    renderOwnerPortal();
    return;
  }

  try {
    ownerStatus = await callKhanteApi({ action: 'check_owner_status' });
    if (ownerStatus.isOwner) {
      await loadAllOwnerData();
      setupOwnerRealtime();
    }
  } catch (err) {
    showToast(err.message || 'Could not verify owner access.', 'error');
  }
  renderOwnerPortal();
}

async function loadAllOwnerData(detectNew = false) {
  const [ordRes, ridRes, menuRes, cfgRes, vRes, vendRes, purRes, zoneRes, payRes, gwRes] = await Promise.all([
    sb.from('orders').select('*').order('created_at', { ascending: false }).limit(500),
    sb.from('riders').select('*').order('created_at', { ascending: false }),
    sb.from('menu_items').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: false }),
    sb.from('store_settings').select('*').eq('id', 1).maybeSingle(),
    sb.from('vouchers').select('*').order('created_at', { ascending: false }),
    sb.from('vendors').select('*').order('created_at', { ascending: false }),
    sb.from('vendor_purchases').select('*').order('purchased_at', { ascending: false }).limit(200),
    sb.from('delivery_zones').select('*').order('charge', { ascending: true }).order('name', { ascending: true }),
    sb.from('rider_payouts').select('*').order('paid_at', { ascending: false }).limit(200),
    callKhanteApi({ action: 'owner_get_payment_gateways' }).catch(() => ({ gateways: [] }))
  ]);

  if (ordRes.data) {
    if (ordersInitialized && detectNew) {
      const brandNew = ordRes.data.find(o => !knownOrderIds.has(o.id) && o.status === 'placed');
      if (brandNew) triggerNewOrderAlarm(brandNew);
    }
    orders = ordRes.data;
    knownOrderIds = new Set(orders.map(o => o.id));
    ordersInitialized = true;
  }
  if (ridRes.data) riders = ridRes.data;
  if (menuRes.data) menuItems = menuRes.data;
  if (cfgRes.data) storeSettings = cfgRes.data;
  if (vRes.data) vouchers = vRes.data;
  if (vendRes.data) vendors = vendRes.data;
  if (purRes.data) vendorPurchases = purRes.data;
  if (zoneRes.data) deliveryZones = zoneRes.data;
  if (payRes.data) riderPayouts = payRes.data;
  if (gwRes && Array.isArray(gwRes.gateways)) paymentGateways = gwRes.gateways;
}

let ownerRealtimeSubscribed = false;
function setupOwnerRealtime() {
  if (ownerRealtimeSubscribed) return;
  ownerRealtimeSubscribed = true;
  sb.channel('kp_owner_realtime')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orders' }, async (payload) => {
      await loadAllOwnerData(false);
      if (payload.new && payload.new.status === 'placed') {
        triggerNewOrderAlarm(payload.new);
      }
      renderOwnerPortal();
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'orders' }, async () => {
      await loadAllOwnerData(false);
      renderOwnerPortal();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'riders' }, async () => {
      await loadAllOwnerData(false);
      renderOwnerPortal();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'rider_payouts' }, async () => {
      await loadAllOwnerData(false);
      if (ownerTab === 'riders') renderOwnerTabBody();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'delivery_zones' }, async () => {
      await loadAllOwnerData(false);
      if (ownerTab === 'menu') renderOwnerTabBody();
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'store_settings' }, (payload) => {
      if (payload?.new) {
        storeSettings = payload.new;
        renderOwnerPortal();
      }
    })
    .subscribe();

  // Safety 10-second polling backup so a new order alarm is NEVER missed
  if (!ownerPollId) {
    ownerPollId = setInterval(async () => {
      if (!ownerStatus.isOwner) return;
      const prevCount = orders.length;
      await loadAllOwnerData(true);
      if (orders.length !== prevCount && ownerTab === 'orders') renderOwnerTabBody();
    }, 10000);
  }
}

async function ownerGoogleSignIn() { await startGoogleOAuth('ownerPassEmail'); }

async function ownerPasswordSignIn(e) {
  e.preventDefault();
  ensureAudioContext();
  const email = document.getElementById('ownerPassEmail').value.trim().toLowerCase();
  const password = document.getElementById('ownerPassWord').value;
  if (!isValidRealEmail(email) || !password) return showToast('Enter your Owner email and password.', 'error');

  const idleHtml = '<i class="fa-solid fa-right-to-bracket"></i> Sign In';
  const btn = document.getElementById('ownerPassSubmitBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-inline"></span> Signing In...';
  let isLockedHold = false;
  try {
    await kpSecurePasswordLogin('owner', email, password, 'ownerHoldNotice', 'ownerPassSubmitBtn', idleHtml);
    showToast('Signed in to Owner Dashboard.', 'success');
  } catch (err) {
    isLockedHold = Boolean(err?.locked);
    showToast(err.message || 'Incorrect email or password.', 'error', isLockedHold ? 'Login Temporarily Paused' : 'Incorrect Password');
    if (!isLockedHold) {
      btn.disabled = false;
      btn.innerHTML = idleHtml;
    }
  }
}

async function ownerSendEmailOtp(e) {
  e.preventDefault();
  const email = document.getElementById('ownerEmailIn').value.trim().toLowerCase();
  if (!isValidRealEmail(email)) return showToast('Enter a valid email address.', 'error');
  const btn = document.getElementById('ownerSendOtpBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-inline"></span> Sending OTP...';
  try {
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    if (error) throw error;
    pendingOwnerOtpEmail = email;
    renderOwnerPortal();
    showToast(`OTP sent to ${email}.`, 'success');
  } catch (err) {
    showToast(err.message || 'Could not send OTP.', 'error');
    btn.disabled = false;
    btn.textContent = 'Send OTP';
  }
}

async function ownerVerifyEmailOtp(e) {
  e.preventDefault();
  const token = document.getElementById('ownerOtpIn').value.trim();
  if (!pendingOwnerOtpEmail || token.length < 6) return showToast('Enter the 6-digit code.', 'error');
  try {
    let { error } = await sb.auth.verifyOtp({ email: pendingOwnerOtpEmail, token, type: 'email' });
    if (error) error = (await sb.auth.verifyOtp({ email: pendingOwnerOtpEmail, token, type: 'signup' })).error;
    if (error) throw error;
    pendingOwnerOtpEmail = '';
    showToast('Signed in.', 'success');
  } catch (err) {
    showToast(err.message || 'Invalid or expired OTP.', 'error');
  }
}

async function claimInitialOwnerAccount() {
  try {
    await callKhanteApi({ action: 'claim_initial_owner' });
    showToast('Owner account activated.', 'success');
    const { data: { session } } = await sb.auth.getSession();
    await initOwnerAuth(session);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function logoutOwner() {
  stopOrderAlarm();
  await sb.auth.signOut();
  pendingOwnerOtpEmail = '';
  showToast('Signed out.', 'info');
}

/* ==========================================================================
   PROFESSIONAL KOT & BILL PRINT ENGINE (80mm Thermal & A4 Clean Format)
   ========================================================================== */
function printOrderKOT(orderId) {
  const o = orders.find(x => x.id === orderId);
  if (!o) return;
  const rider = riders.find(r => r.id === o.rider_id);
  const w = window.open('', '_blank', 'width=380,height=640');
  if (!w) return showToast('Allow popups to print KOT.', 'error');

  w.document.write(`<!DOCTYPE html><html><head><title>KOT - ${escapeHtml(o.order_code)}</title>
  <style>
    @page { size: 80mm auto; margin: 4mm; }
    body { font-family: 'Courier New', monospace; width: 72mm; margin: 0 auto; color: #000; font-size: 12px; }
    .center { text-align: center; }
    .bold { font-weight: 700; }
    .big { font-size: 20px; font-weight: 800; letter-spacing: 1px; }
    .line { border-top: 1px dashed #000; margin: 7px 0; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 4px 0; vertical-align: top; }
    .qty { width: 34px; font-size: 15px; font-weight: 800; }
    .note { border: 1px solid #000; padding: 6px; margin-top: 8px; font-weight: 700; }
  </style></head><body>
    <div class="center bold" style="font-size:16px;">KHANTE PINTE</div>
    <div class="center bold">*** KITCHEN ORDER TICKET (KOT) ***</div>
    <div class="line"></div>
    <div class="center big">${escapeHtml(o.order_code)}</div>
    <div class="center">${new Date(o.created_at).toLocaleString()}</div>
    <div class="line"></div>
    <div><strong>Type:</strong> ${escapeHtml(o.placed_by_label || 'Delivery')} (${o.delivery_ride_type === 'short' ? 'Short Ride' : 'Long Ride'})</div>
    <div><strong>Customer:</strong> ${escapeHtml(o.customer_name)}</div>
    ${rider ? `<div><strong>Rider:</strong> ${escapeHtml(rider.full_name)}</div>` : ''}
    <div class="line"></div>
    <table>
      <thead><tr><th class="qty">QTY</th><th>ITEM</th></tr></thead>
      <tbody>
        ${(o.items || []).map(it => `
          <tr>
            <td class="qty">${it.qty}x</td>
            <td class="bold" style="font-size:14px;">${escapeHtml(it.name)}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
    ${(o.landmark || o.location_note) ? `<div class="note">NOTE: ${escapeHtml(o.landmark || '')} ${escapeHtml(o.location_note || '')}</div>` : ''}
    <div class="line"></div>
    <div class="center">PREPARE FRESH &amp; PACK HOT</div>
    <script>window.onload = function(){ window.print(); };</script>
  </body></html>`);
  w.document.close();
}

function printOrderBill(orderId) {
  const o = orders.find(x => x.id === orderId);
  if (!o) return;
  const rider = riders.find(r => r.id === o.rider_id);
  const w = window.open('', '_blank', 'width=420,height=720');
  if (!w) return showToast('Allow popups to print Bill.', 'error');

  const logoAbs = new URL('assets/logo.jpg', window.location.href).href;

  w.document.write(`<!DOCTYPE html><html><head><title>Bill - ${escapeHtml(o.order_code)}</title>
  <style>
    @page { size: 80mm auto; margin: 4mm; }
    body { font-family: Arial, Helvetica, sans-serif; width: 74mm; margin: 0 auto; color: #111; font-size: 12px; }
    .center { text-align: center; }
    .logo { width: 54px; height: 54px; border-radius: 50%; object-fit: contain; border: 1.5px solid #772728; margin: 0 auto 4px; display: block; }
    .brand { font-size: 17px; font-weight: 800; color: #772728; letter-spacing: 0.8px; }
    .sub { font-size: 10px; color: #444; }
    .line { border-top: 1px dashed #333; margin: 8px 0; }
    table { width: 100%; border-collapse: collapse; }
    th { border-bottom: 1px solid #333; padding: 4px 0; font-size: 11px; text-align: left; }
    td { padding: 4px 0; font-size: 11.5px; vertical-align: top; }
    .num { text-align: right; white-space: nowrap; }
    .tot-row { display: flex; justify-content: space-between; margin: 3px 0; font-size: 12px; }
    .grand { font-size: 15px; font-weight: 800; border-top: 1.5px solid #111; border-bottom: 1.5px solid #111; padding: 5px 0; margin: 6px 0; }
    .badge { display: inline-block; padding: 2px 7px; border: 1px solid #111; font-weight: 700; font-size: 11px; margin-top: 4px; }
  </style></head><body>
    <img src="${logoAbs}" class="logo" alt="Khante Pinte" />
    <div class="center brand">KHANTE PINTE</div>
    <div class="center sub">Biratnagar, Morang • 9:00 PM – 4:00 AM NPT</div>
    <div class="center sub">Tel: 9822551213 / 9849073408</div>
    <div class="line"></div>
    <div class="tot-row"><span><strong>Bill No:</strong> ${escapeHtml(o.order_code)}</span><span>${new Date(o.created_at).toLocaleDateString()}</span></div>
    <div class="tot-row"><span><strong>Customer:</strong> ${escapeHtml(o.customer_name)}</span><span>${new Date(o.created_at).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' })}</span></div>
    <div><strong>Phone:</strong> ${escapeHtml(o.customer_phone)}</div>
    <div><strong>Address:</strong> ${escapeHtml(o.location_address)}</div>
    ${o.landmark ? `<div><strong>Landmark:</strong> ${escapeHtml(o.landmark)}</div>` : ''}
    ${rider ? `<div><strong>Rider:</strong> ${escapeHtml(rider.full_name)} (${escapeHtml(rider.phone)})</div>` : ''}
    <div class="line"></div>
    <table>
      <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amt</th></tr></thead>
      <tbody>
        ${(o.items || []).map(it => `
          <tr>
            <td>${escapeHtml(it.name)}</td>
            <td class="num">${it.qty}</td>
            <td class="num">${it.price}</td>
            <td class="num">${it.price * it.qty}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
    <div class="line"></div>
    <div class="tot-row"><span>Subtotal</span><span>Rs. ${o.subtotal}</span></div>
    ${o.discount > 0 ? `<div class="tot-row"><span>Voucher ${o.voucher_code ? '(' + escapeHtml(o.voucher_code) + ')' : ''}</span><span>- Rs. ${o.discount}</span></div>` : ''}
    <div class="tot-row"><span>Delivery (${o.delivery_ride_type === 'short' ? 'Short Ride' : 'Long Ride'}${o.distance_km ? ' • ' + o.distance_km + 'km' : ''})</span><span>Rs. ${o.delivery_fee}</span></div>
    ${o.rider_tip > 0 ? `<div class="tot-row"><span>Rider Tip</span><span>Rs. ${o.rider_tip}</span></div>` : ''}
    <div class="tot-row grand"><span>GRAND TOTAL</span><span>Rs. ${o.total}</span></div>
    <div class="center">
      <div><strong>Payment:</strong> ${escapeHtml(o.payment_detail)}</div>
      <div class="badge">${o.payment_paid ? 'PAID' : 'COLLECT CASH ON DELIVERY'}</div>
    </div>
    <div class="line"></div>
    <div class="center sub">Thank you for ordering from Khante Pinte!</div>
    <script>window.onload = function(){ window.print(); };</script>
  </body></html>`);
  w.document.close();
}

/* ==========================================================================
   RENDER OWNER PORTAL
   ========================================================================== */
function renderOwnerPortal() {
  const wrap = document.getElementById('ownerPortalContainer');
  const bnav = document.getElementById('ownerBottomNav');
  if (!wrap) return;

  if (!currentUser) {
    if (bnav) bnav.classList.add('hidden');
    wrap.innerHTML = `
      <div class="panel gate-card">
        <i class="fa-solid fa-crown" style="font-size:2.2rem; color:var(--crimson); margin-bottom:10px;"></i>
        <h2 class="panel-title" style="justify-content:center; margin-bottom:6px;">OWNER SIGN IN</h2>
        <p class="panel-sub" style="margin-bottom:16px;">Sign in to access the Khante Pinte Admin &amp; POS Dashboard.</p>

        <div class="seg-tabs">
          <button type="button" class="seg-tab ${ownerAuthMode === 'password' ? 'active' : ''}" onclick="ownerAuthMode='password'; renderOwnerPortal()">Email &amp; Password</button>
          <button type="button" class="seg-tab ${ownerAuthMode === 'otp' ? 'active' : ''}" onclick="ownerAuthMode='otp'; renderOwnerPortal()">Email OTP</button>
        </div>

        ${ownerAuthMode === 'password' ? `
          <form onsubmit="ownerPasswordSignIn(event)" class="form-grid" style="text-align:left;">
            <div class="form-group">
              <label class="form-label">Admin Email <span class="req">*</span></label>
              <input type="email" id="ownerPassEmail" class="form-input" placeholder="admin@gmail.com" required />
            </div>
            <div class="form-group">
              <label class="form-label">Password <span class="req">*</span></label>
              <div class="pw-input-wrap">
                <input type="password" id="ownerPassWord" class="form-input" placeholder="Enter password" required />
                <button type="button" class="pw-eye-btn" onmousedown="event.preventDefault()" onclick="kpTogglePasswordVisibility('ownerPassWord', this)" title="Show password" aria-label="Show password" aria-pressed="false">${KP_EYE_SHOW_SVG}</button>
              </div>
            </div>
            <div id="ownerHoldNotice" class="auth-hold-notice hidden" role="alert"></div>
            <button type="submit" id="ownerPassSubmitBtn" class="btn btn-primary btn-block">
              <i class="fa-solid fa-right-to-bracket"></i> Sign In
            </button>
            <button type="button" class="toggle-link" style="justify-content:center;" onclick="openForgotPasswordModal(document.getElementById('ownerPassEmail').value)">
              <i class="fa-solid fa-circle-question"></i> Forgot password?
            </button>
          </form>
        ` : (pendingOwnerOtpEmail ? `
          <form onsubmit="ownerVerifyEmailOtp(event)" class="form-grid" style="text-align:left;">
            <div class="note-box">Enter the 6-digit OTP sent to <strong>${escapeHtml(pendingOwnerOtpEmail)}</strong>.</div>
            <input type="text" id="ownerOtpIn" class="form-input" placeholder="6-digit OTP" inputmode="numeric" required />
            <button type="submit" class="btn btn-primary btn-block">Verify &amp; Sign In</button>
            <button type="button" class="btn btn-ghost btn-sm btn-block" onclick="pendingOwnerOtpEmail=''; renderOwnerPortal()">Change Email</button>
          </form>
        ` : `
          <form onsubmit="ownerSendEmailOtp(event)" class="form-grid" style="text-align:left;">
            <input type="email" id="ownerEmailIn" class="form-input" placeholder="admin@gmail.com" required />
            <button type="submit" id="ownerSendOtpBtn" class="btn btn-primary btn-block">Send OTP</button>
          </form>
        `)}

        <div class="auth-divider">or</div>
        <button type="button" class="btn-google" onclick="ownerGoogleSignIn()">
          <i class="fa-brands fa-google" style="color:#ea4335;"></i> Sign in with Google
        </button>
      </div>
    `;
    if (ownerAuthMode === 'password') {
      kpRestorePortalHold('owner', '', 'ownerHoldNotice', 'ownerPassSubmitBtn', '<i class="fa-solid fa-right-to-bracket"></i> Sign In');
    }
    return;
  }

  if (!ownerStatus.isOwner) {
    if (bnav) bnav.classList.add('hidden');
    wrap.innerHTML = `
      <div class="panel gate-card">
        <i class="fa-solid fa-user-lock" style="font-size:2.2rem; color:var(--crimson); margin-bottom:10px;"></i>
        <h2 class="panel-title" style="justify-content:center; margin-bottom:6px;">
          ${ownerStatus.hasAnyOwner ? 'ACCESS DENIED' : 'INITIAL OWNER SETUP'}
        </h2>
        <p class="panel-sub" style="margin-bottom:16px;">
          Signed in as <strong>${escapeHtml(currentUser.email || '')}</strong>.
        </p>
        <div style="display:flex; flex-direction:column; gap:8px;">
          ${!ownerStatus.hasAnyOwner ? `<button class="btn btn-primary btn-block" onclick="claimInitialOwnerAccount()"><i class="fa-solid fa-crown"></i> Claim Owner Admin Account</button>` : ''}
          <button class="btn btn-ghost btn-block" onclick="logoutOwner()">Sign Out</button>
        </div>
      </div>
    `;
    return;
  }

  if (bnav) {
    bnav.classList.remove('hidden');
    bnav.querySelectorAll('.bnav-btn').forEach(b => b.classList.toggle('active', b.dataset.otab === ownerTab));
  }

  const totalRevenue = orders.filter(o => o.status !== 'cancelled').reduce((s, o) => s + o.total, 0);
  const activeCount = orders.filter(o => !['delivered', 'cancelled'].includes(o.status)).length;
  const onlineRiders = riders.filter(r => r.is_online).length;

  wrap.innerHTML = `
    <div id="ownerAlarmHost"></div>

    <div class="panel">
      <div class="panel-head">
        <div>
          <h2 class="panel-title"><i class="fa-solid fa-gauge-high"></i> OWNER POS &amp; DASHBOARD</h2>
          <p class="panel-sub">Biratnagar • Short Ride: ${formatRs(storeSettings.short_delivery_fee ?? 100)} (≤ ${storeSettings.short_ride_km ?? 3} km) • Long Ride: ${formatRs(storeSettings.long_delivery_fee ?? 150)}</p>
        </div>
        <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
          <button class="btn btn-outline btn-sm" onclick="testLoudAlarmSound()" title="Enable & Test Loud Order Alarm">
            <i class="fa-solid fa-volume-high" style="color:var(--crimson);"></i> Order Alarm
          </button>
          <select class="form-select" style="width:auto; padding:8px 10px; font-size:0.82rem;" onchange="changeCustomerUiMode(this.value)" aria-label="Customer UI View">
            <option value="v1" ${(storeSettings.customer_ui_mode || 'v1') === 'v1' ? 'selected' : ''}>Customer UI: 1st View (Classic)</option>
            <option value="v2" ${storeSettings.customer_ui_mode === 'v2' ? 'selected' : ''}>Customer UI: 2nd View (Modern App)</option>
          </select>
          <select class="form-select" style="width:auto; padding:8px 10px; font-size:0.82rem;" onchange="changeStoreOverride(this.value)" aria-label="Store Hours">
            <option value="auto" ${storeSettings.hours_override === 'auto' ? 'selected' : ''}>Auto (9 PM – 4 AM NPT)</option>
            <option value="open" ${storeSettings.hours_override === 'open' ? 'selected' : ''}>Force Open</option>
            <option value="closed" ${storeSettings.hours_override === 'closed' ? 'selected' : ''}>Force Closed</option>
          </select>
          <button class="btn btn-ghost btn-sm" onclick="logoutOwner()"><i class="fa-solid fa-right-from-bracket"></i> Sign Out</button>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-box"><div class="kpi-label">Total Orders</div><div class="kpi-val">${orders.length}</div></div>
        <div class="kpi-box"><div class="kpi-label">Active Parcels</div><div class="kpi-val">${activeCount}</div></div>
        <div class="kpi-box"><div class="kpi-label">Total Revenue</div><div class="kpi-val">${formatRs(totalRevenue)}</div></div>
        <div class="kpi-box"><div class="kpi-label">Riders Online</div><div class="kpi-val">${onlineRiders}/${riders.length}</div></div>
      </div>

      <div class="tabs-bar">
        <button class="tab-btn ${ownerTab === 'orders' ? 'active' : ''}" onclick="setOwnerTab('orders')"><i class="fa-solid fa-box"></i> Orders &amp; KOT (${orders.length})</button>
        <button class="tab-btn ${ownerTab === 'inventory' ? 'active' : ''}" onclick="setOwnerTab('inventory')"><i class="fa-solid fa-boxes-stacked"></i> Inventory &amp; Vendors</button>
        <button class="tab-btn ${ownerTab === 'analytics' ? 'active' : ''}" onclick="setOwnerTab('analytics')"><i class="fa-solid fa-chart-line"></i> Analytics</button>
        <button class="tab-btn ${ownerTab === 'riders' ? 'active' : ''}" onclick="setOwnerTab('riders')"><i class="fa-solid fa-motorcycle"></i> Riders &amp; Payroll (${riders.length})</button>
        <button class="tab-btn ${ownerTab === 'menu' ? 'active' : ''}" onclick="setOwnerTab('menu')"><i class="fa-solid fa-utensils"></i> Menu &amp; Delivery</button>
        <button class="tab-btn ${ownerTab === 'vouchers' ? 'active' : ''}" onclick="setOwnerTab('vouchers')"><i class="fa-solid fa-award"></i> Vouchers &amp; Rewards</button>
        <button class="tab-btn ${ownerTab === 'self_order' ? 'active' : ''}" onclick="setOwnerTab('self_order')"><i class="fa-solid fa-plus-circle"></i> Self Order</button>
        <button class="tab-btn ${ownerTab === 'payments' ? 'active' : ''}" onclick="setOwnerTab('payments')"><i class="fa-solid fa-key"></i> Payment API</button>
      </div>

      <div id="ownerTabBody"></div>
    </div>
  `;

  renderAlarmBanner();
  renderOwnerTabBody();
}

function setOwnerTab(tab) {
  ownerTab = tab;
  renderOwnerPortal();
}

/* ==========================================================================
   ANALYTICS HELPERS
   ========================================================================== */
function getFilteredAnalyticsOrders() {
  const now = new Date();
  let startMs = 0;
  let endMs = now.getTime() + 86400000;
  if (analyticsRange === 'today') startMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  else if (analyticsRange === '7d') startMs = now.getTime() - 7 * 86400000;
  else if (analyticsRange === '1m') startMs = now.getTime() - 30 * 86400000;
  else if (analyticsRange === '3m') startMs = now.getTime() - 90 * 86400000;
  else if (analyticsRange === 'custom') {
    startMs = customStartDate ? new Date(`${customStartDate}T00:00:00`).getTime() : 0;
    endMs = customEndDate ? new Date(`${customEndDate}T23:59:59`).getTime() : endMs;
  }
  return orders.filter(o => {
    const ms = new Date(o.created_at).getTime();
    return ms >= startMs && ms <= endMs;
  });
}

function setAnalyticsRange(r) { analyticsRange = r; renderOwnerTabBody(); }

function applyCustomAnalyticsDates() {
  const s = document.getElementById('anStartDate')?.value;
  const e = document.getElementById('anEndDate')?.value;
  if (s) customStartDate = s;
  if (e) customEndDate = e;
  analyticsRange = 'custom';
  renderOwnerTabBody();
}

function exportAnalyticsCsv() {
  const list = getFilteredAnalyticsOrders();
  if (list.length === 0) return showToast('No orders in selected date range.', 'error');
  const headers = ['Order Code', 'Date', 'Customer', 'Phone', 'Ride', 'Status', 'Payment', 'Subtotal', 'Voucher', 'Discount', 'Delivery Fee', 'Rider Tip', 'Total'];
  const rows = list.map(o => [
    o.order_code, new Date(o.created_at).toLocaleString(), `"${String(o.customer_name || '').replace(/"/g, '""')}"`,
    o.customer_phone, o.delivery_ride_type || 'long', o.status, `"${String(o.payment_detail || '').replace(/"/g, '""')}"`,
    o.subtotal, o.voucher_code || '', o.discount, o.delivery_fee, o.rider_tip || 0, o.total
  ].join(','));
  const blob = new Blob([[headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `khante-pinte-sales-${analyticsRange}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Sales report exported.', 'success');
}

/* ==========================================================================
   OWNER TABS RENDERER
   ========================================================================== */
function renderOwnerTabBody() {
  const body = document.getElementById('ownerTabBody');
  if (!body) return;

  // 1. ORDERS + KOT & BILL PRINT
  if (ownerTab === 'orders') {
    const filtered = orders.filter(o => {
      if (ownerOrderFilter === 'all') return true;
      if (ownerOrderFilter === 'active') return !['delivered', 'cancelled'].includes(o.status);
      return o.status === ownerOrderFilter;
    });

    body.innerHTML = `
      <div class="chip-row" style="margin-bottom:12px;">
        <button class="chip ${ownerOrderFilter === 'all' ? 'active' : ''}" onclick="ownerOrderFilter='all'; renderOwnerTabBody()">All (${orders.length})</button>
        <button class="chip ${ownerOrderFilter === 'active' ? 'active' : ''}" onclick="ownerOrderFilter='active'; renderOwnerTabBody()">Active</button>
        <button class="chip ${ownerOrderFilter === 'placed' ? 'active' : ''}" onclick="ownerOrderFilter='placed'; renderOwnerTabBody()">New</button>
        <button class="chip ${ownerOrderFilter === 'delivered' ? 'active' : ''}" onclick="ownerOrderFilter='delivered'; renderOwnerTabBody()">Delivered</button>
      </div>
      ${filtered.length === 0
        ? `<div class="empty-state"><i class="fa-solid fa-box-open"></i>No orders yet. New customer orders trigger a loud sound alarm and appear here live.</div>`
        : filtered.map(o => `
            <div class="order-card">
              <div class="order-head">
                <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">
                  <strong style="color:var(--crimson); font-size:1rem;">${escapeHtml(o.order_code)}</strong>
                  <span class="status-pill status-${o.status}">${o.status.replace(/_/g, ' ')}</span>
                  <span class="origin-tag"><i class="fa-solid fa-motorcycle"></i> ${o.delivery_zone_name ? `${escapeHtml(o.delivery_zone_name)} (${formatRs(o.delivery_fee)})` : (o.delivery_ride_type === 'short' ? `Short Ride (${formatRs(o.delivery_fee)})` : `Long Ride (${formatRs(o.delivery_fee)})`)}</span>
                  ${o.payment_paid
                    ? `<span class="pay-verify-pill verified"><i class="fa-solid fa-circle-check"></i> Confirmed Paid${o.payment_ref_id ? ` • #${escapeHtml(o.payment_ref_id)}` : ''}</span>`
                    : o.payment_method === 'cod'
                      ? `<span class="pay-verify-pill pending"><i class="fa-solid fa-money-bill-wave"></i> COD (${formatRs(o.total)})</span>`
                      : o.payment_status === 'pending_verification'
                        ? `<span class="pay-verify-pill pending"><i class="fa-solid fa-hourglass-half"></i> Verify QR Payment</span>`
                        : `<span class="pay-verify-pill unpaid"><i class="fa-solid fa-circle-exclamation"></i> Unpaid Online</span>`
                  }
                  ${o.rider_tip > 0 ? `<span class="verify-badge ok"><i class="fa-solid fa-hand-holding-heart"></i> Tip ${formatRs(o.rider_tip)}</span>` : ''}
                </div>
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                  <strong style="font-size:0.92rem; margin-right:4px;">${formatRs(o.total)}</strong>
                  ${!o.payment_paid ? `<button class="btn-confirm-paid" onclick="ownerConfirmOrderPaid('${o.id}', '${escapeHtml(o.order_code)}')"><i class="fa-solid fa-circle-check"></i> Confirm Paid</button>` : ''}
                  <button class="btn btn-outline btn-sm" onclick="printOrderKOT('${o.id}')"><i class="fa-solid fa-receipt"></i> Print KOT</button>
                  <button class="btn btn-primary btn-sm" onclick="printOrderBill('${o.id}')"><i class="fa-solid fa-print"></i> Print Bill</button>
                </div>
              </div>

              <div class="meta-grid">
                <div>
                  <i class="fa-regular fa-user" style="color:var(--crimson);"></i> <strong>${escapeHtml(o.customer_name)}</strong> •
                  <a href="tel:${escapeHtml(o.customer_phone)}" style="color:var(--crimson);">${escapeHtml(o.customer_phone)}</a><br/>
                  <i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> ${escapeHtml(o.location_address)}
                  <a href="https://www.google.com/maps?q=${o.lat},${o.lng}" target="_blank" rel="noopener" style="margin-left:6px; color:var(--bank-text); font-weight:600;">[Map Pin]</a>
                  ${o.landmark ? `<br/><strong>Landmark:</strong> ${escapeHtml(o.landmark)}` : ''}
                  ${o.location_note ? `<br/><strong>Note:</strong> ${escapeHtml(o.location_note)}` : ''}
                </div>
                <div>
                  ${(o.items || []).map(i => `${i.qty}× ${escapeHtml(i.name)}`).join(', ')}<br/>
                  <span style="font-size:0.74rem; color:var(--text-muted);">
                    ${formatOrderTime(o.created_at)} • ${escapeHtml(o.payment_detail)}
                    ${o.voucher_code ? ` • Voucher: ${escapeHtml(o.voucher_code)} (-${formatRs(o.discount)})` : ''}
                  </span>
                </div>
              </div>

              ${o.status === 'cancelled' && o.cancel_reason ? `
                <div class="order-inline-cancel"><i class="fa-solid fa-ban"></i> <strong>Cancel Note:</strong> ${escapeHtml(o.cancel_reason)}</div>
              ` : ''}

              ${o.review_rating ? `
                <div class="order-review-summary">
                  <div class="order-review-summary-top">
                    ${renderReviewStarsHtml(o.review_rating)}
                    <span class="review-score-text">${o.review_rating}/5 • Customer Review</span>
                  </div>
                  ${Array.isArray(o.review_tags) && o.review_tags.length ? `<div class="review-tags-row">${o.review_tags.map(t => `<span class="review-tag-pill">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
                  ${o.review_note ? `<div class="review-note-quote">"${escapeHtml(o.review_note)}"</div>` : ''}
                </div>
              ` : ''}

              <div style="display:flex; flex-wrap:wrap; gap:8px; padding-top:8px; border-top:1px solid var(--border);">
                <select class="form-select" style="flex:1; min-width:165px; padding:8px 10px; font-size:0.84rem;" onchange="ownerAssignRider('${o.id}', this.value)">
                  <option value="">-- Assign Rider to Parcel --</option>
                  ${riders.map(r => `<option value="${r.id}" ${o.rider_id === r.id ? 'selected' : ''}>${escapeHtml(r.full_name)} (${r.is_online ? 'Online' : 'Offline'})</option>`).join('')}
                </select>

                <select id="ordStatusSel_${o.id}" class="form-select" style="flex:1; min-width:150px; padding:8px 10px; font-size:0.84rem;" onchange="ownerHandleStatusSelect('${o.id}', this.value)">
                  ${ORDER_STATUSES.map(st => `<option value="${st.key}" ${o.status === st.key ? 'selected' : ''}>${st.label}</option>`).join('')}
                  <option value="cancelled" ${o.status === 'cancelled' ? 'selected' : ''}>Cancelled</option>
                </select>
              </div>
            </div>
          `).join('')
      }
    `;
  }

  // 2. INVENTORY & VENDORS (Liquors, Beverages, Cakes, Party, Cigarettes + Vendor Purchase Costs)
  else if (ownerTab === 'inventory') {
    const coreCats = new Set(['liquors', 'beverages', 'sweets', 'party', 'cigarettes']);
    const q = ownerInvSearch.trim().toLowerCase();
    const invItems = menuItems.filter(m => {
      const catOk = ownerInvCatFilter === 'all'
        ? true
        : ownerInvCatFilter === 'core'
          ? coreCats.has(m.category)
          : m.category === ownerInvCatFilter;
      const qOk = !q || m.name.toLowerCase().includes(q) || (m.category || '').toLowerCase().includes(q);
      return catOk && qOk;
    });
    const coreItems = menuItems.filter(m => coreCats.has(m.category));
    const lowStockCount = invItems.filter(m => Number(m.stock_qty || 0) <= 5).length;
    const totalCostValue = invItems.reduce((s, m) => s + (Number(m.cost_price || 0) * Number(m.stock_qty || 0)), 0);
    const activeOffersInv = invItems.filter(m => getOfferPercent(m) > 0).length;

    body.innerHTML = `
      <div class="seg-tabs" style="max-width:540px;">
        <button type="button" class="seg-tab ${ownerInvSubTab === 'stock' ? 'active' : ''}" onclick="ownerInvSubTab='stock'; renderOwnerTabBody()"><i class="fa-solid fa-boxes-stacked"></i> Stock &amp; Pricing</button>
        <button type="button" class="seg-tab ${ownerInvSubTab === 'vendors' ? 'active' : ''}" onclick="ownerInvSubTab='vendors'; renderOwnerTabBody()"><i class="fa-solid fa-truck-field"></i> Vendors (${vendors.length})</button>
        <button type="button" class="seg-tab ${ownerInvSubTab === 'purchases' ? 'active' : ''}" onclick="ownerInvSubTab='purchases'; renderOwnerTabBody()"><i class="fa-solid fa-file-invoice-dollar"></i> Vendor Purchases (${vendorPurchases.length})</button>
      </div>

      ${ownerInvSubTab === 'stock' ? `
        <div class="kpi-grid">
          <div class="kpi-box"><div class="kpi-label">Inventory SKUs</div><div class="kpi-val">${invItems.length}</div></div>
          <div class="kpi-box"><div class="kpi-label">Low / Zero Stock (≤5)</div><div class="kpi-val" style="color:${lowStockCount > 0 ? 'var(--amber)' : 'var(--open-text)'};">${lowStockCount}</div></div>
          <div class="kpi-box"><div class="kpi-label">Stock Cost Value</div><div class="kpi-val">${formatRs(totalCostValue)}</div></div>
          <div class="kpi-box"><div class="kpi-label">Active Offers</div><div class="kpi-val">${activeOffersInv}</div></div>
        </div>

        <div class="order-card" style="margin-bottom:14px;">
          <h3 style="font-size:0.95rem; color:var(--crimson);"><i class="fa-solid fa-plus-circle"></i> Add Product to Inventory &amp; Store</h3>
          <form onsubmit="ownerAddInventoryItem(event)" class="form-grid two-col">
            <input type="text" id="invAddName" class="form-input" placeholder="Product Name (e.g. Signature Red Full)" required />
            <select id="invAddCat" class="form-select">
              <option value="liquors">Liquors</option>
              <option value="beverages">Beverages</option>
              <option value="sweets">Cakes &amp; Sweets</option>
              <option value="party">Party Supplies</option>
              <option value="cigarettes">Cigarettes</option>
              <option value="momo">Momo</option><option value="khaja">Khaja</option><option value="starter">Starter</option>
              <option value="shitan">Shitan</option><option value="bhojan">Bhojan</option><option value="curry">Curry &amp; Gravy</option>
              <option value="pizza">Pizza</option><option value="burger">Burger</option><option value="salad">Salad</option>
            </select>
            <input type="number" id="invAddCost" class="form-input" placeholder="Vendor Purchase Cost (Rs.)" min="0" step="1" />
            <input type="number" id="invAddPrice" class="form-input" placeholder="Selling Price (Rs.)" min="1" required oninput="syncInvAddFromPct()" />
            <input type="number" id="invAddPct" class="form-input" placeholder="Discount % (e.g. 10)" min="0" max="90" oninput="syncInvAddFromPct()" />
            <input type="number" id="invAddOffer" class="form-input" placeholder="Offer Price (Rs., optional)" min="1" />
            <input type="number" id="invAddStock" class="form-input" placeholder="Opening Stock Qty" min="0" value="10" />
            <select id="invAddVendor" class="form-select">
              <option value="">-- Select Vendor (Optional) --</option>
              ${vendors.map(v => `<option value="${v.id}">${escapeHtml(v.name)}</option>`).join('')}
            </select>
            <input type="text" id="invAddImg" class="form-input" placeholder="Product Image URL (optional)" />
            <input type="text" id="invAddDesc" class="form-input" placeholder="Short description (e.g. 750ml Bottle • Biratnagar)" />
            <button type="submit" class="btn btn-primary" style="grid-column:1/-1;"><i class="fa-solid fa-plus"></i> Save to Inventory &amp; Publish to Store</button>
          </form>
        </div>

        <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center; justify-content:space-between; margin-bottom:12px;">
          <div class="chip-row">
            <button class="chip ${ownerInvCatFilter === 'core' ? 'active' : ''}" onclick="ownerInvCatFilter='core'; renderOwnerTabBody()">Inventory Core (${coreItems.length})</button>
            <button class="chip ${ownerInvCatFilter === 'liquors' ? 'active' : ''}" onclick="ownerInvCatFilter='liquors'; renderOwnerTabBody()"><i class="fa-solid fa-wine-bottle"></i> Liquors</button>
            <button class="chip ${ownerInvCatFilter === 'beverages' ? 'active' : ''}" onclick="ownerInvCatFilter='beverages'; renderOwnerTabBody()"><i class="fa-solid fa-bottle-droplet"></i> Beverages</button>
            <button class="chip ${ownerInvCatFilter === 'sweets' ? 'active' : ''}" onclick="ownerInvCatFilter='sweets'; renderOwnerTabBody()"><i class="fa-solid fa-cake-candles"></i> Cakes &amp; Sweets</button>
            <button class="chip ${ownerInvCatFilter === 'party' ? 'active' : ''}" onclick="ownerInvCatFilter='party'; renderOwnerTabBody()"><i class="fa-solid fa-champagne-glasses"></i> Party</button>
            <button class="chip ${ownerInvCatFilter === 'cigarettes' ? 'active' : ''}" onclick="ownerInvCatFilter='cigarettes'; renderOwnerTabBody()"><i class="fa-solid fa-smoking"></i> Cigarettes</button>
            <button class="chip ${ownerInvCatFilter === 'all' ? 'active' : ''}" onclick="ownerInvCatFilter='all'; renderOwnerTabBody()">All (${menuItems.length})</button>
          </div>
          <div class="search-wrap" style="min-width:220px; max-width:340px;">
            <i class="fa-solid fa-magnifying-glass"></i>
            <input type="text" value="${escapeHtml(ownerInvSearch)}" placeholder="Search liquor, cigarette, cake..." oninput="ownerInvSearch=this.value; renderOwnerTabBody()" />
          </div>
        </div>

        <div style="display:flex; flex-direction:column; gap:10px; max-height:580px; overflow-y:auto;">
          ${invItems.length === 0
            ? `<div class="empty-state"><i class="fa-solid fa-boxes-stacked"></i>No items in this inventory category yet.</div>`
            : invItems.map(m => {
                const pct = getOfferPercent(m);
                const eff = getEffectivePrice(m);
                const cost = Number(m.cost_price || 0);
                const stk = Number(m.stock_qty || 0);
                const vend = vendors.find(v => v.id === m.vendor_id);
                const profit = cost > 0 ? (eff - cost) : null;
                const stkCls = stk <= 0 ? 'zero' : (stk <= 5 ? 'low' : '');
                return `
                  <div class="owner-menu-item ${pct > 0 ? 'has-offer' : ''}">
                    <div class="owner-menu-top">
                      <div style="display:flex; align-items:center; gap:10px; min-width:210px; flex:1;">
                        <img src="${escapeHtml(resolveMenuImage(m))}" alt="" style="width:46px; height:46px; border-radius:8px; object-fit:cover; border:1px solid var(--border);" />
                        <div>
                          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                            <strong>${escapeHtml(m.name)}</strong>
                            ${pct > 0 ? `<span class="offer-pill">-${pct}% OFF</span>` : ''}
                            <span class="stock-pill ${stkCls}"><i class="fa-solid fa-cubes"></i> Stock: ${stk}</span>
                            ${profit !== null ? `<span class="margin-pill"><i class="fa-solid fa-arrow-trend-up"></i> Margin: ${formatRs(profit)}</span>` : ''}
                          </div>
                          <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">
                            ${escapeHtml(m.category)} • Selling: <strong style="color:var(--crimson);">${formatRs(eff)}</strong>
                            ${cost > 0 ? ` • Vendor Cost: <strong>${formatRs(cost)}</strong>` : ''}
                            ${vend ? ` • Vendor: ${escapeHtml(vend.name)}` : ''}
                          </div>
                        </div>
                      </div>
                      <div style="display:flex; gap:6px; align-items:center;">
                        <button class="btn btn-sm ${m.available ? 'btn-success' : 'btn-outline'}" onclick="toggleDishAvailability('${m.id}', ${!m.available})">${m.available ? 'In Stock' : 'Sold Out'}</button>
                        <button class="btn btn-danger btn-sm" onclick="ownerDeleteMenuItem('${m.id}', '${escapeHtml(m.name).replace(/'/g, '')}')" title="Delete Item"><i class="fa-solid fa-trash"></i></button>
                      </div>
                    </div>

                    <div class="owner-offer-controls">
                      <div class="owner-field-mini">
                        <label>Cost (Rs.)</label>
                        <input type="number" id="invCost_${m.id}" class="form-input" style="width:86px; padding:6px 8px; font-size:0.82rem;" value="${cost}" min="0" />
                      </div>
                      <div class="owner-field-mini">
                        <label>Stock Qty</label>
                        <input type="number" id="invStk_${m.id}" class="form-input" style="width:74px; padding:6px 8px; font-size:0.82rem;" value="${stk}" min="0" />
                      </div>
                      <div class="owner-field-mini">
                        <label>Sell (Rs.)</label>
                        <input type="number" id="invPrice_${m.id}" class="form-input" style="width:88px; padding:6px 8px; font-size:0.82rem;" value="${m.price}" min="1" oninput="syncInvRowFromPct('${m.id}')" />
                      </div>
                      <div class="owner-field-mini">
                        <label>Offer (%)</label>
                        <input type="number" id="invPct_${m.id}" class="form-input" style="width:70px; padding:6px 8px; font-size:0.82rem;" value="${pct > 0 ? pct : ''}" min="0" max="90" placeholder="-10%" oninput="syncInvRowFromPct('${m.id}')" />
                      </div>
                      <div class="owner-field-mini">
                        <label>Offer (Rs.)</label>
                        <input type="number" id="invOffer_${m.id}" class="form-input" style="width:88px; padding:6px 8px; font-size:0.82rem;" value="${m.offer_price || ''}" min="1" placeholder="None" />
                      </div>
                      <button class="btn btn-primary btn-sm" style="min-height:36px;" onclick="ownerSaveInventoryRow('${m.id}')">
                        <i class="fa-solid fa-floppy-disk"></i> Save
                      </button>

                      <div class="offer-quick-row" style="margin-left:auto;">
                        ${[5, 10, 15, 20].map(p => `
                          <button type="button" class="offer-quick-btn ${pct === p ? 'active' : ''}" onclick="ownerQuickSetItemPct('${m.id}', ${p})">-${p}%</button>
                        `).join('')}
                        ${pct > 0 ? `<button type="button" class="offer-quick-btn clear-btn" onclick="ownerQuickSetItemPct('${m.id}', 0)">Clear</button>` : ''}
                      </div>
                    </div>
                  </div>
                `;
              }).join('')
          }
        </div>
      ` : ownerInvSubTab === 'vendors' ? `
        <div class="form-grid two-col">
          <div class="order-card" style="margin:0;">
            <h3 style="font-size:0.95rem; color:var(--crimson);"><i class="fa-solid fa-truck-field"></i> Add New Vendor</h3>
            <form onsubmit="ownerCreateVendor(event)" class="form-grid">
              <div class="form-group">
                <label class="form-label">Vendor / Supplier Name <span class="req">*</span></label>
                <input type="text" id="vendName" class="form-input" placeholder="e.g. Biratnagar Liquor & Beverage Supply" required />
              </div>
              <div class="form-grid two-col">
                <div class="form-group">
                  <label class="form-label">Phone Number</label>
                  <input type="tel" id="vendPhone" class="form-input" placeholder="98XXXXXXXX" />
                </div>
                <div class="form-group">
                  <label class="form-label">Supply Category</label>
                  <select id="vendCat" class="form-select">
                    <option value="liquors">Liquors</option>
                    <option value="beverages">Beverages</option>
                    <option value="sweets">Cakes &amp; Bakery</option>
                    <option value="party">Party Supplies</option>
                    <option value="cigarettes">Cigarettes</option>
                    <option value="general">General / Kitchen</option>
                  </select>
                </div>
              </div>
              <div class="form-group">
                <label class="form-label">Address / Area</label>
                <input type="text" id="vendAddress" class="form-input" placeholder="e.g. Main Road, Biratnagar" />
              </div>
              <div class="form-group">
                <label class="form-label">Notes</label>
                <input type="text" id="vendNotes" class="form-input" placeholder="Credit days, contact person, etc." />
              </div>
              <button type="submit" class="btn btn-primary btn-block"><i class="fa-solid fa-plus"></i> Save Vendor</button>
            </form>
          </div>

          <div>
            <h3 style="font-size:0.95rem; color:var(--crimson); margin-bottom:10px;"><i class="fa-solid fa-address-book"></i> Registered Vendors (${vendors.length})</h3>
            ${vendors.length === 0
              ? `<div class="empty-state"><i class="fa-solid fa-truck-field"></i>No vendors added yet. Add your Liquor, Beverage, Cake, Party &amp; Cigarette suppliers on the left.</div>`
              : vendors.map(v => {
                  const vp = vendorPurchases.filter(p => p.vendor_id === v.id);
                  const totalSpent = vp.reduce((s, p) => s + Number(p.total_cost || 0), 0);
                  return `
                    <div class="rider-row" style="margin-bottom:8px;">
                      <div>
                        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                          <strong>${escapeHtml(v.name)}</strong>
                          <span class="pay-type-pill">${escapeHtml(v.category || 'general')}</span>
                        </div>
                        <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">
                          ${v.phone ? `<i class="fa-solid fa-phone"></i> <a href="tel:${escapeHtml(v.phone)}">${escapeHtml(v.phone)}</a> • ` : ''}
                          ${escapeHtml(v.address || 'Biratnagar')}
                          ${v.notes ? ` • ${escapeHtml(v.notes)}` : ''}
                        </div>
                        <div style="font-size:0.74rem; color:var(--crimson); font-weight:700; margin-top:2px;">
                          Purchases: ${vp.length} entries • Total Purchased: ${formatRs(totalSpent)}
                        </div>
                      </div>
                      <button class="btn btn-danger btn-sm" onclick="ownerDeleteVendor('${v.id}', '${escapeHtml(v.name).replace(/'/g, '')}')"><i class="fa-solid fa-trash"></i></button>
                    </div>
                  `;
                }).join('')
            }
          </div>
        </div>
      ` : `
        <div class="form-grid two-col">
          <div class="order-card" style="margin:0;">
            <h3 style="font-size:0.95rem; color:var(--crimson);"><i class="fa-solid fa-file-invoice-dollar"></i> Record Vendor Purchase &amp; Cost Price</h3>
            <form onsubmit="ownerRecordVendorPurchase(event)" class="form-grid">
              <div class="form-group">
                <label class="form-label">Select Vendor <span class="req">*</span></label>
                <select id="purVendorId" class="form-select" required>
                  <option value="">-- Choose Vendor --</option>
                  ${vendors.map(v => `<option value="${v.id}">${escapeHtml(v.name)} (${escapeHtml(v.category)})</option>`).join('')}
                </select>
              </div>
              <div class="form-group">
                <label class="form-label">Link Inventory Product</label>
                <select id="purMenuItemId" class="form-select" onchange="onPurchaseItemSelect(this.value)">
                  <option value="">-- Select Product (or enter custom below) --</option>
                  ${menuItems.map(m => `<option value="${m.id}">[${escapeHtml(m.category)}] ${escapeHtml(m.name)} (Sell: Rs. ${m.price})</option>`).join('')}
                </select>
              </div>
              <div class="form-grid two-col">
                <div class="form-group">
                  <label class="form-label">Item Name <span class="req">*</span></label>
                  <input type="text" id="purItemName" class="form-input" placeholder="e.g. Signature Red Full" required />
                </div>
                <div class="form-group">
                  <label class="form-label">Category</label>
                  <select id="purCategory" class="form-select">
                    <option value="liquors">Liquors</option>
                    <option value="beverages">Beverages</option>
                    <option value="sweets">Cakes &amp; Sweets</option>
                    <option value="party">Party Supplies</option>
                    <option value="cigarettes">Cigarettes</option>
                    <option value="general">General</option>
                  </select>
                </div>
              </div>
              <div class="form-grid two-col">
                <div class="form-group">
                  <label class="form-label">Unit Purchase Price (Rs.) <span class="req">*</span></label>
                  <input type="number" id="purUnitCost" class="form-input" placeholder="e.g. 2850" min="1" step="0.5" required oninput="updatePurTotalPreview()" />
                </div>
                <div class="form-group">
                  <label class="form-label">Quantity Bought <span class="req">*</span></label>
                  <input type="number" id="purQty" class="form-input" value="1" min="1" required oninput="updatePurTotalPreview()" />
                </div>
              </div>
              <div class="form-grid two-col">
                <div class="form-group">
                  <label class="form-label">Bill / Invoice No.</label>
                  <input type="text" id="purInvoice" class="form-input" placeholder="Optional" />
                </div>
                <div class="form-group">
                  <label class="form-label">Notes</label>
                  <input type="text" id="purNotes" class="form-input" placeholder="Cash / Credit / Batch note" />
                </div>
              </div>
              <div class="note-box">
                <strong>Total Purchase Amount:</strong> <span id="purTotalPreview" style="color:var(--crimson); font-weight:800;">Rs. 0</span>
                <div style="font-size:0.72rem; color:var(--text-muted);">Saving updates this product's purchase cost &amp; adds quantity to your stock automatically.</div>
              </div>
              <button type="submit" class="btn btn-primary btn-block"><i class="fa-solid fa-check"></i> Save Purchase Entry</button>
            </form>
          </div>

          <div>
            <h3 style="font-size:0.95rem; color:var(--crimson); margin-bottom:10px;"><i class="fa-solid fa-clock-rotate-left"></i> Purchase History (${vendorPurchases.length})</h3>
            ${vendorPurchases.length === 0
              ? `<div class="empty-state"><i class="fa-solid fa-file-invoice-dollar"></i>No vendor purchases recorded yet.</div>`
              : `<div style="display:flex; flex-direction:column; gap:8px; max-height:540px; overflow-y:auto;">
                  ${vendorPurchases.map(p => {
                    const vend = vendors.find(v => v.id === p.vendor_id);
                    return `
                      <div class="rider-row" style="margin:0;">
                        <div>
                          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                            <strong>${escapeHtml(p.item_name)}</strong>
                            <span class="pay-type-pill">${escapeHtml(p.category || 'stock')}</span>
                          </div>
                          <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">
                            Vendor: <strong>${escapeHtml(vend?.name || 'Unknown')}</strong> • ${formatOrderTime(p.purchased_at)}
                            ${p.invoice_no ? ` • Inv #${escapeHtml(p.invoice_no)}` : ''}
                          </div>
                          <div style="font-size:0.78rem; margin-top:3px;">
                            ${p.quantity} × ${formatRs(p.unit_cost)} = <strong style="color:var(--crimson);">${formatRs(p.total_cost)}</strong>
                            ${p.notes ? `<span style="color:var(--text-muted);"> (${escapeHtml(p.notes)})</span>` : ''}
                          </div>
                        </div>
                        <button class="btn btn-danger btn-sm" onclick="ownerDeletePurchase('${p.id}')"><i class="fa-solid fa-trash"></i></button>
                      </div>
                    `;
                  }).join('')}
                </div>`
            }
          </div>
        </div>
      `}
    `;
  }

  // 3. ANALYTICS
  else if (ownerTab === 'analytics') {
    const periodOrders = getFilteredAnalyticsOrders();
    const validOrders = periodOrders.filter(o => o.status !== 'cancelled');
    const deliveredOrders = validOrders.filter(o => o.status === 'delivered');
    const periodRevenue = validOrders.reduce((s, o) => s + Number(o.total || 0), 0);
    const deliveryRevenue = validOrders.reduce((s, o) => s + Number(o.delivery_fee || 0), 0);
    const tipsTotal = validOrders.reduce((s, o) => s + Number(o.rider_tip || 0), 0);
    const avgOrder = validOrders.length ? Math.round(periodRevenue / validOrders.length) : 0;
    const completionRate = validOrders.length ? Math.round((deliveredOrders.length / validOrders.length) * 100) : 0;

    const itemMap = {};
    validOrders.forEach(o => (o.items || []).forEach(it => {
      const k = it.name || 'Item';
      if (!itemMap[k]) itemMap[k] = { name: k, qty: 0, sales: 0 };
      itemMap[k].qty += Number(it.qty || 1);
      itemMap[k].sales += Number(it.price || 0) * Number(it.qty || 1);
    }));
    const topItems = Object.values(itemMap).sort((a, b) => b.sales - a.sales).slice(0, 8);
    const maxItemSales = topItems[0]?.sales || 1;

    const riderStats = riders.map(r => {
      const del = validOrders.filter(o => o.rider_id === r.id && o.status === 'delivered');
      return {
        name: r.full_name, online: r.is_online,
        deliveries: del.length,
        revenue: del.reduce((s, o) => s + Number(o.total || 0), 0),
        tips: del.reduce((s, o) => s + Number(o.rider_tip || 0), 0)
      };
    }).sort((a, b) => (b.revenue - a.revenue) || (b.deliveries - a.deliveries));
    const maxRiderDel = Math.max(1, riderStats[0]?.deliveries || 1);

    const dayMap = {};
    validOrders.forEach(o => {
      const dk = new Date(o.created_at).toISOString().slice(0, 10);
      dayMap[dk] = (dayMap[dk] || 0) + Number(o.total || 0);
    });
    const dayKeys = Object.keys(dayMap).sort().slice(-10);
    const maxDayVal = Math.max(1, ...dayKeys.map(k => dayMap[k]));

    const rangeMap = { today: 'Today', '7d': 'Last 7 Days', '1m': 'Last 1 Month', '3m': 'Last 3 Months', all: 'All Time', custom: `${customStartDate} to ${customEndDate}` };

    body.innerHTML = `
      <div class="analytics-filter-bar">
        <div class="chip-row">
          <button class="chip ${analyticsRange === 'today' ? 'active' : ''}" onclick="setAnalyticsRange('today')">Today</button>
          <button class="chip ${analyticsRange === '7d' ? 'active' : ''}" onclick="setAnalyticsRange('7d')">7 Days</button>
          <button class="chip ${analyticsRange === '1m' ? 'active' : ''}" onclick="setAnalyticsRange('1m')">1 Month</button>
          <button class="chip ${analyticsRange === '3m' ? 'active' : ''}" onclick="setAnalyticsRange('3m')">3 Months</button>
          <button class="chip ${analyticsRange === 'all' ? 'active' : ''}" onclick="setAnalyticsRange('all')">All Time</button>
          <button class="chip ${analyticsRange === 'custom' ? 'active' : ''}" onclick="setAnalyticsRange('custom')">Custom</button>
        </div>
        <div class="custom-date-row">
          ${analyticsRange === 'custom' ? `
            <input type="date" id="anStartDate" class="form-input" value="${customStartDate}" />
            <span style="font-size:0.78rem;">to</span>
            <input type="date" id="anEndDate" class="form-input" value="${customEndDate}" />
            <button type="button" class="btn btn-primary btn-sm" onclick="applyCustomAnalyticsDates()">Apply</button>
          ` : ''}
          <button type="button" class="btn btn-outline btn-sm" onclick="exportAnalyticsCsv()"><i class="fa-solid fa-file-csv"></i> Export CSV</button>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-box"><div class="kpi-label">Sales (${escapeHtml(rangeMap[analyticsRange])})</div><div class="kpi-val">${formatRs(periodRevenue)}</div></div>
        <div class="kpi-box"><div class="kpi-label">Orders (${completionRate}% Done)</div><div class="kpi-val">${validOrders.length}</div></div>
        <div class="kpi-box"><div class="kpi-label">Avg Order / Delivery</div><div class="kpi-val">${formatRs(avgOrder)}</div></div>
        <div class="kpi-box"><div class="kpi-label">Delivery + Rider Tips</div><div class="kpi-val">${formatRs(deliveryRevenue + tipsTotal)}</div></div>
      </div>

      <div class="analytics-card">
        <div class="analytics-card-title"><span><i class="fa-solid fa-chart-column"></i> Daily Sales Trend</span></div>
        ${dayKeys.length === 0 ? `<div class="empty-state" style="padding:18px;">No sales in this range yet.</div>` : `
          <div class="daily-chart">
            ${dayKeys.map(k => {
              const v = dayMap[k];
              return `<div class="daily-col"><span class="daily-val">${v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v}</span><div class="daily-bar" style="height:${Math.max(8, Math.round((v / maxDayVal) * 100))}%;"></div><span class="daily-lbl">${k.slice(5)}</span></div>`;
            }).join('')}
          </div>
        `}
      </div>

      <div class="analytics-grid">
        <div class="analytics-card">
          <div class="analytics-card-title"><span><i class="fa-solid fa-trophy"></i> Top Selling Items</span></div>
          ${topItems.length === 0 ? `<div class="empty-state" style="padding:18px;">No item sales yet.</div>` : topItems.map((it, idx) => `
            <div class="rank-row">
              <div class="rank-row-top">
                <div><span class="rank-num">#${idx + 1}</span><strong>${escapeHtml(it.name)}</strong></div>
                <span style="font-weight:700; color:var(--crimson);">${formatRs(it.sales)} <small style="color:var(--text-muted);">(${it.qty})</small></span>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.max(6, Math.round((it.sales / maxItemSales) * 100))}%;"></div></div>
            </div>
          `).join('')}
        </div>

        <div class="analytics-card">
          <div class="analytics-card-title"><span><i class="fa-solid fa-motorcycle"></i> Top Riders</span></div>
          ${riderStats.length === 0 ? `<div class="empty-state" style="padding:18px;">No riders yet.</div>` : riderStats.map((r, idx) => `
            <div class="rank-row">
              <div class="rank-row-top">
                <div><span class="rank-num">#${idx + 1}</span><strong>${escapeHtml(r.name)}</strong></div>
                <span style="font-weight:700; color:var(--crimson);">${r.deliveries} drops • ${formatRs(r.revenue)}</span>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${r.deliveries > 0 ? Math.max(8, Math.round((r.deliveries / maxRiderDel) * 100)) : 0}%;"></div></div>
            </div>
          `).join('')}
        </div>
      </div>

      ${(() => {
        const reviewed = orders.filter(o => o.review_rating).slice(0, 8);
        const avgRev = reviewed.length ? (reviewed.reduce((s, o) => s + Number(o.review_rating || 0), 0) / reviewed.length).toFixed(1) : null;
        return `
          <div class="analytics-card" style="margin-top:14px;">
            <div class="analytics-card-title">
              <span><i class="fa-solid fa-star" style="color:#d97706;"></i> Customer Delivery Reviews (${reviewed.length})</span>
              ${avgRev ? `<span class="verify-badge ok"><i class="fa-solid fa-star"></i> ${avgRev} / 5 Avg</span>` : ''}
            </div>
            ${reviewed.length === 0
              ? `<div class="empty-state" style="padding:16px;">No customer reviews submitted yet. Customers can review orders after delivery.</div>`
              : `<div style="display:flex; flex-direction:column; gap:8px;">
                  ${reviewed.map(o => `
                    <div class="order-review-summary">
                      <div class="order-review-summary-top" style="justify-content:space-between;">
                        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                          <strong>${escapeHtml(o.order_code)}</strong>
                          <span style="font-size:0.76rem; color:var(--text-muted);">${escapeHtml(o.customer_name)}</span>
                        </div>
                        <div style="display:flex; align-items:center; gap:5px;">
                          ${renderReviewStarsHtml(o.review_rating)}
                          <strong style="font-size:0.78rem;">${o.review_rating}/5</strong>
                        </div>
                      </div>
                      ${Array.isArray(o.review_tags) && o.review_tags.length ? `<div class="review-tags-row">${o.review_tags.map(t => `<span class="review-tag-pill">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
                      ${o.review_note ? `<div class="review-note-quote">"${escapeHtml(o.review_note)}"</div>` : ''}
                    </div>
                  `).join('')}
                </div>`
            }
          </div>
        `;
      })()}
    `;
  }

  // 3. RIDERS & PAYROLL (Salary, Commission, 3 Lakh = 2% Commission + Tips)
  else if (ownerTab === 'riders') {
    body.innerHTML = `
      <div class="form-grid two-col">
        <div class="order-card" style="margin:0;">
          <h3 style="font-size:0.95rem; color:var(--crimson);"><i class="fa-solid fa-user-plus"></i> Create Rider Profile &amp; Payroll</h3>
          <form onsubmit="ownerCreateRider(event)" class="form-grid">
            <div class="form-group">
              <label class="form-label">Rider Full Name <span class="req">*</span></label>
              <input type="text" id="newRiderName" class="form-input" placeholder="e.g. Dipesh Gurung" required />
            </div>
            <div class="form-grid two-col">
              <div class="form-group">
                <label class="form-label">Email <span class="req">*</span></label>
                <input type="email" id="newRiderEmail" class="form-input" placeholder="rider@gmail.com" required />
              </div>
              <div class="form-group">
                <label class="form-label">Phone <span class="req">*</span></label>
                <input type="tel" id="newRiderPhone" class="form-input" placeholder="98XXXXXXXX" required />
              </div>
            </div>
            <div class="form-grid two-col">
              <div class="form-group">
                <label class="form-label">Login Password <span class="req">*</span></label>
                <div class="pw-input-wrap">
                  <input type="password" id="newRiderPassword" class="form-input" placeholder="Min 6 chars" minlength="6" required />
                  <button type="button" class="pw-eye-btn" onmousedown="event.preventDefault()" onclick="kpTogglePasswordVisibility('newRiderPassword', this)" title="Show password" aria-label="Show password" aria-pressed="false">${KP_EYE_SHOW_SVG}</button>
                </div>
              </div>
              <div class="form-group">
                <label class="form-label">Vehicle &amp; Plate <span class="req">*</span></label>
                <input type="text" id="newRiderVehicle" class="form-input" placeholder="Pulsar 150 • Ba 92 Pa 4412" required />
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">Pay Model</label>
              <select id="newRiderPayType" class="form-select">
                <option value="salary_commission">Salary + 2% Monthly Target Commission (3 Lakh)</option>
                <option value="salary">Salary Based Only</option>
                <option value="commission">Commission Based (Per Delivery + 2% Bonus)</option>
              </select>
            </div>
            <div class="form-grid two-col">
              <div class="form-group">
                <label class="form-label">Monthly Salary (Rs.)</label>
                <input type="number" id="newRiderSalary" class="form-input" value="15000" min="0" />
              </div>
              <div class="form-group">
                <label class="form-label">Per-Drop Rate (Commission Mode)</label>
                <input type="number" id="newRiderDropRate" class="form-input" value="50" min="0" />
              </div>
            </div>
            <div class="form-grid two-col">
              <div class="form-group">
                <label class="form-label">Monthly Sales Target (Rs.)</label>
                <input type="number" id="newRiderTarget" class="form-input" value="300000" min="0" />
              </div>
              <div class="form-group">
                <label class="form-label">Target Commission (%)</label>
                <input type="number" id="newRiderCommPct" class="form-input" value="2" step="0.5" min="0" />
              </div>
            </div>
            <input type="hidden" id="newRiderZone" value="Local Delivery Zone" />
            <button type="submit" id="createRiderBtn" class="btn btn-primary btn-block">
              <i class="fa-solid fa-user-plus"></i> Create Rider Profile
            </button>
          </form>
          ${lastRiderOtpNote ? `<div class="note-box">${escapeHtml(lastRiderOtpNote)}</div>` : ''}
        </div>

        <div>
          <h3 style="font-size:0.95rem; color:var(--crimson); margin-bottom:10px;"><i class="fa-solid fa-motorcycle"></i> Fleet, Salary &amp; Commission Payroll (${riders.length})</h3>
          ${riders.length === 0
            ? `<div class="empty-state"><i class="fa-solid fa-motorcycle"></i>No riders created yet.</div>`
            : riders.map(r => {
                const pay = computeRiderMonthlyPayroll(r, orders);
                const payLabels = { salary: 'Salary Based', commission: 'Commission Based', salary_commission: 'Salary + Commission' };
                const rHistory = riderPayouts.filter(p => p.rider_id === r.id);
                return `
                  <div class="order-card" style="margin-bottom:12px;">
                    <div class="order-head">
                      <div>
                        <strong>${escapeHtml(r.full_name)}</strong>
                        ${r.rating ? `<span class="rider-rating-badge"><i class="fa-solid fa-star"></i> ${Number(r.rating).toFixed(1)}</span>` : ''}
                        <span class="pay-type-pill" style="margin-left:5px;">${payLabels[pay.payType] || pay.payType}</span>
                        <span class="verify-badge ${r.is_online ? 'ok' : 'pending'}" style="margin-left:4px;">${r.is_online ? 'Online' : 'Offline'}</span>
                      </div>
                      <div style="display:flex; gap:6px; flex-wrap:wrap;">
                        <button type="button" class="btn btn-success btn-sm" onclick="openMarkRiderPaidModal('${r.id}')">
                          <i class="fa-solid fa-money-check-dollar"></i> Mark Paid
                        </button>
                        <button class="btn btn-ghost btn-sm" onclick="ownerToggleRiderOnline('${r.id}', ${!r.is_online})">${r.is_online ? 'Set Offline' : 'Set Online'}</button>
                        <button class="btn btn-danger btn-sm" onclick="ownerDeleteRider('${r.id}')"><i class="fa-solid fa-trash"></i></button>
                      </div>
                    </div>
                    <div style="font-size:0.78rem; color:var(--text-muted);">
                      ${escapeHtml(r.email)} • ${escapeHtml(r.phone)} • ${escapeHtml(r.vehicle)}
                    </div>

                    <!-- Unpaid Running Payroll Cycle (Continues counting until marked Paid) -->
                    <div class="payroll-cycle-box">
                      <div class="payroll-cycle-head">
                        <span class="payroll-cycle-tag">
                          <i class="fa-regular fa-clock"></i> Current Unpaid Cycle: Since <strong>${formatShortDate(pay.cycleStartIso)}</strong> (${pay.cycleDays}d)
                        </span>
                        <span class="payroll-last-paid">
                          ${pay.lastPaidAt ? `Last Paid: ${formatShortDate(pay.lastPaidAt)} (${formatRs(pay.lastPaidAmount)})` : 'Not paid yet — counting all deliveries'}
                        </span>
                      </div>

                      <div style="display:flex; justify-content:space-between; font-size:0.78rem; margin:8px 0 4px; gap:8px; flex-wrap:wrap;">
                        <span><strong>Unpaid Sales (${pay.deliveriesCount} drops):</strong> ${formatRs(pay.cycleSales)} / ${formatRs(pay.target)}</span>
                        <span style="font-weight:700; color:${pay.unlockedBonus ? 'var(--open-text)' : 'var(--crimson)'};">
                          ${pay.unlockedBonus ? `${pay.commRate}% Bonus Unlocked (+${formatRs(pay.commissionBonus)})` : `${pay.progressPct}% of Target`}
                        </span>
                      </div>
                      <div class="bar-track" style="margin-bottom:10px;"><div class="bar-fill" style="width:${pay.progressPct}%; background:${pay.unlockedBonus ? 'var(--open)' : 'var(--crimson)'};"></div></div>

                      <div class="payroll-breakdown-grid">
                        ${pay.baseSalary > 0 ? `<div class="payroll-metric"><span>Monthly Salary</span><strong>${formatRs(pay.baseSalary)}</strong></div>` : ''}
                        ${pay.payType === 'commission' ? `<div class="payroll-metric"><span>Drop Pay (${pay.deliveriesCount}×${pay.perDeliveryRate})</span><strong>${formatRs(pay.perDropPay)}</strong></div>` : ''}
                        <div class="payroll-metric"><span>Target Bonus (${pay.commRate}%)</span><strong>${formatRs(pay.commissionBonus)}</strong></div>
                        <div class="payroll-metric"><span>Customer Tips</span><strong style="color:var(--open-text);">${formatRs(pay.monthlyTips)}</strong></div>
                        <div class="payroll-metric highlight"><span>Total Payable Now</span><strong>${formatRs(pay.totalPayout)}</strong></div>
                      </div>
                    </div>

                    <!-- Quick Payroll Settings Update -->
                    <div class="payroll-edit-row">
                      <div class="owner-field-mini" style="flex:1; min-width:130px;">
                        <label>Pay Model</label>
                        <select id="rpType_${r.id}" class="form-select" style="padding:6px 8px; font-size:0.78rem;">
                          <option value="salary_commission" ${r.pay_type === 'salary_commission' ? 'selected' : ''}>Salary + Commission</option>
                          <option value="salary" ${r.pay_type === 'salary' ? 'selected' : ''}>Salary Only</option>
                          <option value="commission" ${r.pay_type === 'commission' ? 'selected' : ''}>Commission Only</option>
                        </select>
                      </div>
                      <div class="owner-field-mini" style="width:98px;">
                        <label>Salary (Rs.)</label>
                        <input type="number" id="rpSal_${r.id}" class="form-input" style="padding:6px 8px; font-size:0.78rem;" value="${r.monthly_salary ?? 15000}" min="0" />
                      </div>
                      <div class="owner-field-mini" style="width:84px;">
                        <label>Per-Drop</label>
                        <input type="number" id="rpDrop_${r.id}" class="form-input" style="padding:6px 8px; font-size:0.78rem;" value="${r.per_delivery_rate ?? 50}" min="0" />
                      </div>
                      <div class="owner-field-mini" style="width:74px;">
                        <label>Bonus %</label>
                        <input type="number" id="rpRate_${r.id}" class="form-input" style="padding:6px 8px; font-size:0.78rem;" value="${r.commission_rate ?? 2}" step="0.5" min="0" />
                      </div>
                      <button class="btn btn-outline btn-sm" style="min-height:34px;" onclick="ownerSaveRiderPayroll('${r.id}')">Save Pay</button>
                    </div>

                    <!-- Rider Settlement History -->
                    ${rHistory.length > 0 ? `
                      <div class="payout-history-box">
                        <div class="payout-history-title"><i class="fa-solid fa-clock-rotate-left"></i> Paid Settlement History (${rHistory.length})</div>
                        ${rHistory.slice(0, 4).map(p => `
                          <div class="payout-history-row">
                            <div>
                              <span class="pay-verify-pill verified" style="padding:2px 7px; font-size:0.66rem;"><i class="fa-solid fa-check"></i> PAID</span>
                              <strong style="margin-left:5px;">${formatRs(p.total_paid)}</strong>
                              <span style="font-size:0.72rem; color:var(--text-muted); margin-left:4px;">(${p.deliveries_count} drops • ${formatShortDate(p.period_start)} – ${formatShortDate(p.period_end)})</span>
                              ${p.note ? `<div style="font-size:0.72rem; color:var(--text-secondary); margin-top:2px;">Note: ${escapeHtml(p.note)}</div>` : ''}
                            </div>
                            <span style="font-size:0.71rem; color:var(--text-muted); white-space:nowrap;">${formatShortDate(p.paid_at)}</span>
                          </div>
                        `).join('')}
                      </div>
                    ` : ''}
                  </div>
                `;
              }).join('')
          }
        </div>
      </div>
    `;
  }

  // 4. MENU MANAGER (Offers %, Price Edit, Delete Items + Short/Long Delivery Fees)
  else if (ownerTab === 'menu') {
    const q = ownerMenuSearch.trim().toLowerCase();
    const offerOnly = window.ownerMenuOfferFilter === 'offers';
    const activeOffersCount = menuItems.filter(m => getOfferPercent(m) > 0).length;
    const list = menuItems.filter(m => {
      const okQ = !q || m.name.toLowerCase().includes(q) || (m.category || '').toLowerCase().includes(q);
      const okOff = !offerOnly || getOfferPercent(m) > 0;
      return okQ && okOff;
    });

    const z100Count = deliveryZones.filter(z => Number(z.charge) === 100).length;
    const z150Count = deliveryZones.filter(z => Number(z.charge) === 150).length;
    const zCustomCount = deliveryZones.filter(z => Number(z.charge) !== 100 && Number(z.charge) !== 150).length;
    const filteredZones = deliveryZones.filter(z => {
      if (ownerZoneFilter === '100') return Number(z.charge) === 100;
      if (ownerZoneFilter === '150') return Number(z.charge) === 150;
      if (ownerZoneFilter === 'custom') return Number(z.charge) !== 100 && Number(z.charge) !== 150;
      return true;
    });

    const activeUiMode = storeSettings.customer_ui_mode === 'v2' ? 'v2' : 'v1';

    body.innerHTML = `
      <div class="order-card" style="margin-bottom:14px;">
        <div class="order-head">
          <div>
            <h3 style="font-size:0.95rem; color:var(--crimson);"><i class="fa-solid fa-mobile-screen-button"></i> Customer Storefront Layout (1st View vs 2nd View)</h3>
            <p class="panel-sub">Switch live between the Classic storefront and the Modern App view with banner slideshow.</p>
          </div>
          <span class="pay-verify-pill verified"><i class="fa-solid fa-circle-check"></i> ${activeUiMode === 'v2' ? '2nd View Active' : '1st View Active'}</span>
        </div>
        <div class="ui-mode-grid">
          <button type="button" class="ui-mode-card ${activeUiMode === 'v1' ? 'active' : ''}" onclick="changeCustomerUiMode('v1')">
            <div class="ui-mode-top">
              <strong><i class="fa-solid fa-store"></i> 1st View — Classic Storefront</strong>
              <span class="ui-mode-badge">${activeUiMode === 'v1' ? 'Active' : 'Select'}</span>
            </div>
            <p>Original Khante Pinte view with hero status card, delivery info strip, and category tabs.</p>
          </button>
          <button type="button" class="ui-mode-card ${activeUiMode === 'v2' ? 'active' : ''}" onclick="changeCustomerUiMode('v2')">
            <div class="ui-mode-top">
              <strong><i class="fa-solid fa-wand-magic-sparkles"></i> 2nd View — Modern App UI</strong>
              <span class="ui-mode-badge">${activeUiMode === 'v2' ? 'Active' : 'Select'}</span>
            </div>
            <p>App greeting header, search bar, Offer / Top Menu / Liquors banner slideshow &amp; "What's on your mind?" visual grid.</p>
          </button>
        </div>
      </div>

      <div class="delivery-mgr-grid">
        <!-- PART 1: SHORT RIDE & LONG RIDE BASE CHARGES -->
        <div class="order-card delivery-mgr-card" style="margin:0;">
          <div class="order-head">
            <div>
              <h3 style="font-size:0.95rem; color:var(--crimson);"><i class="fa-solid fa-motorcycle"></i> Short Ride &amp; Long Ride Charges</h3>
              <p class="panel-sub">Automatic distance-based delivery charge from your kitchen.</p>
            </div>
            <button type="button" class="btn btn-outline btn-sm" onclick="ownerSetKitchenGps()"><i class="fa-solid fa-location-crosshairs"></i> Set Kitchen GPS</button>
          </div>

          <div class="delivery-rate-summary">
            <div class="delivery-rate-pill short">
              <span>Short Ride (≤ ${storeSettings.short_ride_km ?? 3} km)</span>
              <strong>${formatRs(storeSettings.short_delivery_fee ?? 100)}</strong>
            </div>
            <div class="delivery-rate-pill long">
              <span>Long Ride (&gt; ${storeSettings.short_ride_km ?? 3} km)</span>
              <strong>${formatRs(storeSettings.long_delivery_fee ?? 150)}</strong>
            </div>
          </div>

          <form onsubmit="updateDeliverySettings(event)" class="form-grid">
            <div class="form-grid two-col">
              <div class="form-group">
                <label class="form-label">Short Ride Charge (Rs.)</label>
                <input type="number" id="setShortFee" class="form-input" value="${storeSettings.short_delivery_fee ?? 100}" min="0" required />
                <div class="preset-btn-row">
                  ${[80, 100, 120].map(v => `<button type="button" class="offer-quick-btn ${Number(storeSettings.short_delivery_fee ?? 100) === v ? 'active' : ''}" onclick="ownerSetRidePreset('setShortFee', ${v})">Rs. ${v}</button>`).join('')}
                </div>
              </div>
              <div class="form-group">
                <label class="form-label">Long Ride Charge (Rs.)</label>
                <input type="number" id="setLongFee" class="form-input" value="${storeSettings.long_delivery_fee ?? 150}" min="0" required />
                <div class="preset-btn-row">
                  ${[150, 180, 200].map(v => `<button type="button" class="offer-quick-btn ${Number(storeSettings.long_delivery_fee ?? 150) === v ? 'active' : ''}" onclick="ownerSetRidePreset('setLongFee', ${v})">Rs. ${v}</button>`).join('')}
                </div>
              </div>
            </div>
            <div class="form-grid two-col">
              <div class="form-group">
                <label class="form-label">Short Ride Max Distance (km)</label>
                <input type="number" id="setShortKm" class="form-input" value="${storeSettings.short_ride_km ?? 3}" step="0.5" min="0.5" required />
              </div>
              <div class="form-group" style="justify-content:flex-end;">
                <button type="submit" class="btn btn-primary btn-block"><i class="fa-solid fa-floppy-disk"></i> Save Ride Charges</button>
              </div>
            </div>
          </form>
        </div>

        <!-- PART 2: SPECIFIC LOCATION CHARGES (Rs. 100 / Rs. 150 ZONES) -->
        <div class="order-card delivery-mgr-card" style="margin:0;">
          <div class="order-head">
            <div>
              <h3 style="font-size:0.95rem; color:var(--crimson);"><i class="fa-solid fa-map-location-dot"></i> Specific Location Delivery Charges</h3>
              <p class="panel-sub">Assign fixed Rs. 100, Rs. 150, or custom charges to specific areas/chowks.</p>
            </div>
            <span class="origin-tag">${deliveryZones.length} Location${deliveryZones.length === 1 ? '' : 's'}</span>
          </div>

          <form onsubmit="ownerAddDeliveryZone(event)" class="form-grid">
            <div class="form-grid two-col">
              <div class="form-group">
                <label class="form-label">Location / Area Name <span class="req">*</span></label>
                <input type="text" id="zoneAddName" class="form-input" placeholder="e.g. Main Road, Tankisinuwari, Duhabi" required />
              </div>
              <div class="form-group">
                <label class="form-label">Delivery Charge (Rs.) <span class="req">*</span></label>
                <div style="display:flex; gap:6px; align-items:center;">
                  <button type="button" id="zonePreset100" class="zone-preset-btn active" onclick="ownerSetZoneChargePreset(100)">Rs. 100</button>
                  <button type="button" id="zonePreset150" class="zone-preset-btn" onclick="ownerSetZoneChargePreset(150)">Rs. 150</button>
                  <input type="number" id="zoneAddCharge" class="form-input" value="100" min="0" style="padding:8px 10px;" required oninput="syncZonePresetButtons()" />
                </div>
              </div>
            </div>

            <div class="form-grid two-col">
              <div class="form-group">
                <label class="form-label">Keywords / Nearby Chowks (Optional)</label>
                <input type="text" id="zoneAddKeywords" class="form-input" placeholder="e.g. buspark, hospital chowk, ward 4" />
              </div>
              <div class="form-group">
                <label class="form-label">
                  <span>GPS Radius (Optional)</span>
                  <button type="button" class="toggle-link" style="font-size:0.72rem; padding:0;" onclick="ownerCaptureZoneGps()">
                    <i class="fa-solid fa-location-crosshairs"></i> Use Current GPS
                  </button>
                </label>
                <div style="display:flex; gap:6px; align-items:center;">
                  <input type="number" id="zoneAddRadius" class="form-input" placeholder="Radius km (e.g. 1.5)" step="0.5" min="0.5" />
                  <button type="submit" class="btn btn-primary btn-sm" style="min-height:42px; white-space:nowrap;">
                    <i class="fa-solid fa-plus"></i> Add Location
                  </button>
                </div>
                <div id="zoneGpsReadout" style="font-size:0.72rem; color:var(--open-text); display:${ownerZoneGpsLat ? 'block' : 'none'};">
                  ${ownerZoneGpsLat ? `GPS pinned: ${ownerZoneGpsLat}, ${ownerZoneGpsLng}` : ''}
                </div>
              </div>
            </div>
          </form>

          <div class="chip-row" style="padding-top:4px; border-top:1px solid var(--border);">
            <button type="button" class="chip ${ownerZoneFilter === 'all' ? 'active' : ''}" onclick="ownerZoneFilter='all'; renderOwnerTabBody()">All (${deliveryZones.length})</button>
            <button type="button" class="chip ${ownerZoneFilter === '100' ? 'active' : ''}" onclick="ownerZoneFilter='100'; renderOwnerTabBody()">Rs. 100 Locations (${z100Count})</button>
            <button type="button" class="chip ${ownerZoneFilter === '150' ? 'active' : ''}" onclick="ownerZoneFilter='150'; renderOwnerTabBody()">Rs. 150 Locations (${z150Count})</button>
            ${zCustomCount > 0 ? `<button type="button" class="chip ${ownerZoneFilter === 'custom' ? 'active' : ''}" onclick="ownerZoneFilter='custom'; renderOwnerTabBody()">Custom (${zCustomCount})</button>` : ''}
          </div>

          <div class="zone-list-scroll">
            ${filteredZones.length === 0
              ? `<div class="empty-state" style="padding:18px 10px;"><i class="fa-solid fa-map-pin"></i>No specific locations added yet. Add Biratnagar areas above for Rs. 100 or Rs. 150 delivery.</div>`
              : filteredZones.map(z => `
                  <div class="zone-row-card ${z.is_active ? '' : 'is-paused'}">
                    <div style="min-width:0; flex:1;">
                      <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <strong>${escapeHtml(z.name)}</strong>
                        <span class="zone-charge-pill ${Number(z.charge) <= 100 ? 'short' : 'long'}">${formatRs(z.charge)}</span>
                        ${!z.is_active ? `<span class="verify-badge pending">Paused</span>` : ''}
                      </div>
                      <div style="font-size:0.73rem; color:var(--text-muted); margin-top:2px;">
                        ${z.keywords ? `Keywords: ${escapeHtml(z.keywords)}` : 'Matches location name automatically'}
                        ${z.center_lat && z.radius_km ? ` • GPS ${z.radius_km} km` : ''}
                      </div>
                    </div>
                    <div class="zone-row-actions">
                      <button type="button" class="offer-quick-btn ${Number(z.charge) === 100 ? 'active' : ''}" onclick="ownerQuickSetZoneCharge('${z.id}', 100)">Rs. 100</button>
                      <button type="button" class="offer-quick-btn ${Number(z.charge) === 150 ? 'active' : ''}" onclick="ownerQuickSetZoneCharge('${z.id}', 150)">Rs. 150</button>
                      <input type="number" id="zoneFee_${z.id}" class="form-input" value="${z.charge}" min="0" style="width:74px; padding:4px 7px; font-size:0.78rem;" title="Custom Charge Rs." />
                      <button type="button" class="btn btn-outline btn-sm" style="min-height:30px; padding:3px 9px;" onclick="ownerSaveZoneCharge('${z.id}')" title="Save Custom Amount"><i class="fa-solid fa-check"></i></button>
                      <button type="button" class="btn btn-ghost btn-sm" style="min-height:30px; padding:3px 9px;" onclick="ownerToggleZoneActive('${z.id}', ${!z.is_active})">${z.is_active ? 'Pause' : 'Enable'}</button>
                      <button type="button" class="btn btn-danger btn-sm" style="min-height:30px; padding:3px 9px;" onclick="ownerDeleteDeliveryZone('${z.id}', '${escapeHtml(z.name).replace(/'/g, '')}')" title="Delete Location"><i class="fa-solid fa-trash"></i></button>
                    </div>
                  </div>
                `).join('')
            }
          </div>
        </div>
      </div>

      <div class="order-card" style="margin-bottom:14px;">
        <h3 style="font-size:0.95rem; color:var(--crimson);"><i class="fa-solid fa-percent"></i> Quick Bulk Category Offer</h3>
        <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:flex-end;">
          <div class="form-group" style="flex:1; min-width:150px;">
            <label class="form-label">Category</label>
            <select id="bulkOfferCat" class="form-select">
              <option value="all">All Menu Items</option>
              <option value="liquors">Liquors</option><option value="beverages">Beverages</option>
              <option value="sweets">Cakes &amp; Sweets</option><option value="party">Party</option><option value="cigarettes">Cigarettes</option>
              <option value="momo">Momo</option><option value="khaja">Khaja</option><option value="starter">Starter</option>
              <option value="shitan">Shitan</option><option value="bhojan">Bhojan</option><option value="curry">Curry &amp; Gravy</option>
              <option value="pizza">Pizza</option><option value="burger">Burger</option><option value="salad">Salad</option>
            </select>
          </div>
          <div class="form-group" style="width:130px;">
            <label class="form-label">Discount (%)</label>
            <input type="number" id="bulkOfferPct" class="form-input" placeholder="e.g. 10" min="1" max="80" value="10" />
          </div>
          <button type="button" class="btn btn-primary btn-sm" style="min-height:42px;" onclick="ownerApplyBulkOffer()">
            <i class="fa-solid fa-tag"></i> Apply -% Offer
          </button>
          <button type="button" class="btn btn-ghost btn-sm" style="min-height:42px;" onclick="ownerClearBulkOffer()">
            <i class="fa-solid fa-xmark"></i> Clear Offers
          </button>
        </div>
      </div>

      <div class="order-card" style="margin-bottom:14px;">
        <h3 style="font-size:0.95rem; color:var(--crimson);"><i class="fa-solid fa-plus"></i> Add New Menu Item</h3>
        <form onsubmit="ownerAddMenuItem(event)" class="form-grid two-col">
          <input type="text" id="addDishName" class="form-input" placeholder="Item Name" required />
          <input type="number" id="addDishPrice" class="form-input" placeholder="Regular Price (Rs.)" min="10" required oninput="syncAddDishOfferFromPct()" />
          <input type="number" id="addDishOfferPct" class="form-input" placeholder="Offer % (e.g. 10 for -10%)" min="0" max="90" oninput="syncAddDishOfferFromPct()" />
          <input type="number" id="addDishOffer" class="form-input" placeholder="Offer Price (Rs., auto or custom)" min="1" oninput="syncAddDishPctFromOffer()" />
          <select id="addDishCat" class="form-select">
            <option value="liquors">Liquors</option><option value="beverages">Beverages</option>
            <option value="sweets">Cakes &amp; Sweets</option><option value="party">Party</option><option value="cigarettes">Cigarettes</option>
            <option value="momo">Momo</option><option value="khaja">Khaja</option><option value="starter">Starter</option>
            <option value="shitan">Shitan</option><option value="bhojan">Bhojan</option><option value="curry">Curry &amp; Gravy</option>
            <option value="pizza">Pizza</option><option value="burger">Burger</option><option value="salad">Salad</option>
          </select>
          <select id="addDishVeg" class="form-select">
            <option value="false">Non-Veg</option><option value="true">Veg</option>
          </select>
          <input type="text" id="addDishImg" class="form-input" style="grid-column:1/-1;" placeholder="Image URL (optional)" />
          <input type="text" id="addDishDesc" class="form-input" style="grid-column:1/-1;" placeholder="Short description" required />
          <button type="submit" class="btn btn-primary" style="grid-column:1/-1;">Add Item to Menu</button>
        </form>
      </div>

      <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center; justify-content:space-between; margin-bottom:12px;">
        <div class="search-wrap" style="flex:1; min-width:220px; max-width:380px;">
          <i class="fa-solid fa-magnifying-glass"></i>
          <input type="text" value="${escapeHtml(ownerMenuSearch)}" placeholder="Search item to edit price, set -% offer, or delete..." oninput="ownerMenuSearch=this.value; renderOwnerTabBody()" />
        </div>
        <div class="chip-row">
          <button class="chip ${!offerOnly ? 'active' : ''}" onclick="window.ownerMenuOfferFilter='all'; renderOwnerTabBody()">All (${menuItems.length})</button>
          <button class="chip ${offerOnly ? 'active' : ''}" onclick="window.ownerMenuOfferFilter='offers'; renderOwnerTabBody()"><i class="fa-solid fa-tag"></i> Active Offers (${activeOffersCount})</button>
        </div>
      </div>

      <div style="display:flex; flex-direction:column; gap:10px; max-height:560px; overflow-y:auto;">
        ${list.length === 0
          ? `<div class="empty-state"><i class="fa-solid fa-tag"></i>No items match this filter.</div>`
          : list.map(m => {
              const pct = getOfferPercent(m);
              const eff = getEffectivePrice(m);
              return `
                <div class="owner-menu-item ${pct > 0 ? 'has-offer' : ''}">
                  <div class="owner-menu-top">
                    <div style="display:flex; align-items:center; gap:10px; min-width:200px; flex:1;">
                      <img src="${escapeHtml(resolveMenuImage(m))}" alt="" style="width:44px; height:44px; border-radius:8px; object-fit:cover; border:1px solid var(--border);" />
                      <div>
                        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                          <strong>${escapeHtml(m.name)}</strong>
                          ${pct > 0 ? `<span class="offer-pill">-${pct}% OFF</span>` : ''}
                        </div>
                        <div style="font-size:0.75rem; color:var(--text-muted);">
                          ${escapeHtml(m.category)} • ${m.is_veg ? 'Veg' : 'Non-Veg'} • Live Price:
                          <strong style="color:var(--crimson);">${formatRs(eff)}</strong>
                          ${pct > 0 ? `<span class="price-old">${formatRs(m.price)}</span>` : ''}
                        </div>
                      </div>
                    </div>
                    <div style="display:flex; gap:6px; align-items:center;">
                      <button class="btn btn-sm ${m.available ? 'btn-success' : 'btn-outline'}" onclick="toggleDishAvailability('${m.id}', ${!m.available})">${m.available ? 'In Stock' : 'Sold Out'}</button>
                      <button class="btn btn-danger btn-sm" onclick="ownerDeleteMenuItem('${m.id}', '${escapeHtml(m.name).replace(/'/g, '')}')" title="Delete Item"><i class="fa-solid fa-trash"></i></button>
                    </div>
                  </div>

                  <div class="owner-offer-controls">
                    <div class="owner-field-mini">
                      <label>Regular (Rs.)</label>
                      <input type="number" id="mpPrice_${m.id}" class="form-input" style="width:92px; padding:6px 8px; font-size:0.82rem;" value="${m.price}" min="1" oninput="ownerSyncItemOfferFromPct('${m.id}')" />
                    </div>
                    <div class="owner-field-mini">
                      <label>Offer (%)</label>
                      <input type="number" id="mpPct_${m.id}" class="form-input" style="width:78px; padding:6px 8px; font-size:0.82rem;" value="${pct > 0 ? pct : ''}" min="0" max="90" placeholder="-10%" oninput="ownerSyncItemOfferFromPct('${m.id}')" />
                    </div>
                    <div class="owner-field-mini">
                      <label>Offer Price (Rs.)</label>
                      <input type="number" id="mpOffer_${m.id}" class="form-input" style="width:98px; padding:6px 8px; font-size:0.82rem;" value="${m.offer_price || ''}" min="1" placeholder="No offer" oninput="ownerSyncItemPctFromOffer('${m.id}')" />
                    </div>
                    <button class="btn btn-primary btn-sm" style="min-height:36px;" onclick="ownerUpdateItemPriceOffer('${m.id}')">
                      <i class="fa-solid fa-check"></i> Save
                    </button>

                    <div class="offer-quick-row" style="margin-left:auto;">
                      ${[5, 10, 15, 20, 25].map(p => `
                        <button type="button" class="offer-quick-btn ${pct === p ? 'active' : ''}" onclick="ownerQuickSetItemPct('${m.id}', ${p})">-${p}%</button>
                      `).join('')}
                      ${pct > 0 ? `<button type="button" class="offer-quick-btn clear-btn" onclick="ownerQuickSetItemPct('${m.id}', 0)">Clear</button>` : ''}
                    </div>
                  </div>
                </div>
              `;
            }).join('')
        }
      </div>
    `;
  }

  // 5. VOUCHERS & REWARD POINTS / LOYALTY TIERS MANAGER
  else if (ownerTab === 'vouchers') {
    const rCfg = getRewardConfig(storeSettings);
    const editTiers = Array.isArray(window._ownerDraftTiers) ? window._ownerDraftTiers : rCfg.tiers;
    window._ownerDraftTiers = editTiers.map(t => ({ ...t }));

    body.innerHTML = `
      <div class="order-card" style="margin-bottom:16px;">
        <div class="order-head">
          <h3 style="font-size:0.95rem; color:var(--crimson);"><i class="fa-solid fa-award"></i> Customer Reward Points &amp; Loyalty Tiers Manager</h3>
          <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.82rem; font-weight:700;">
            <input type="checkbox" id="rwEnabled" ${rCfg.enabled ? 'checked' : ''} /> Program Active
          </label>
        </div>

        <form onsubmit="ownerSaveRewardSystem(event)" class="form-grid">
          <div class="form-grid two-col">
            <div class="form-group">
              <label class="form-label">Spend Amount (Rs.) for Base Points</label>
              <input type="number" id="rwSpendPerPt" class="form-input" value="${rCfg.spendPerPoint}" min="1" step="1" required />
            </div>
            <div class="form-group">
              <label class="form-label">Points Earned per ${formatRs(rCfg.spendPerPoint)}</label>
              <input type="number" id="rwPtsPerSpend" class="form-input" value="${rCfg.pointsPerSpend}" min="0.1" step="0.1" required />
            </div>
          </div>
          <div class="form-grid two-col">
            <div class="form-group">
              <label class="form-label">1 Point Redeem Discount Value (Rs.)</label>
              <input type="number" id="rwPtValue" class="form-input" value="${rCfg.pointValue}" min="0" step="1" required />
            </div>
            <div class="form-group" style="justify-content:flex-end;">
              <div class="note-box" style="margin:0; font-size:0.75rem;">
                Proportional across all amounts: e.g. Rs. 100 = <strong>${formatPoints(calculateRewardPoints(100, rCfg))} pts</strong> • Rs. 700 = <strong>${formatPoints(calculateRewardPoints(700, rCfg))} pts</strong> (credited after order is delivered).
              </div>
            </div>
          </div>

          <div>
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px; flex-wrap:wrap;">
              <strong style="font-size:0.84rem;"><i class="fa-solid fa-layer-group" style="color:var(--crimson);"></i> Loyalty Tiers (Min – Max Points, Discount % &amp; Perks)</strong>
              <div style="display:flex; gap:6px;">
                <button type="button" class="btn btn-outline btn-sm" onclick="ownerAddRewardTierRow()"><i class="fa-solid fa-plus"></i> Add Level</button>
                <button type="button" class="btn btn-ghost btn-sm" onclick="ownerResetRewardTiers()">Reset Defaults</button>
              </div>
            </div>

            <div style="display:flex; flex-direction:column; gap:6px;" id="ownerTiersList">
              ${window._ownerDraftTiers.map((t, idx) => `
                <div class="owner-tier-row">
                  <div class="owner-field-mini">
                    <label>Level Name</label>
                    <div style="display:flex; align-items:center; gap:6px;">
                      ${renderRewardTierBadge(t, 'sm')}
                      <input type="text" class="form-input" style="padding:6px 8px; font-size:0.8rem;" value="${escapeHtml(t.name)}" oninput="window._ownerDraftTiers[${idx}].name=this.value" required />
                    </div>
                  </div>
                  <div class="owner-field-mini">
                    <label>Min Pts</label>
                    <input type="number" class="form-input" style="padding:6px 8px; font-size:0.8rem;" value="${t.min}" min="0" oninput="window._ownerDraftTiers[${idx}].min=Number(this.value)" required />
                  </div>
                  <div class="owner-field-mini">
                    <label>Max Pts</label>
                    <input type="number" class="form-input" style="padding:6px 8px; font-size:0.8rem;" value="${t.max}" min="1" oninput="window._ownerDraftTiers[${idx}].max=Number(this.value)" required />
                  </div>
                  <div class="owner-field-mini">
                    <label>Discount %</label>
                    <input type="number" class="form-input" style="padding:6px 8px; font-size:0.8rem;" value="${t.discount_pct}" min="0" max="80" oninput="window._ownerDraftTiers[${idx}].discount_pct=Number(this.value)" />
                  </div>
                  <div class="owner-field-mini">
                    <label>Offer / Perk Text</label>
                    <input type="text" class="form-input" style="padding:6px 8px; font-size:0.8rem;" value="${escapeHtml(t.perk)}" oninput="window._ownerDraftTiers[${idx}].perk=this.value" />
                  </div>
                  <div style="display:flex; align-items:center; gap:6px;">
                    <label style="font-size:0.72rem; font-weight:700; white-space:nowrap;" title="Free Delivery">
                      <input type="checkbox" ${t.free_delivery ? 'checked' : ''} onchange="window._ownerDraftTiers[${idx}].free_delivery=this.checked" /> Free Del
                    </label>
                    <button type="button" class="btn btn-danger btn-sm" onclick="ownerRemoveRewardTierRow(${idx})"><i class="fa-solid fa-trash"></i></button>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>

          <button type="submit" class="btn btn-primary"><i class="fa-solid fa-floppy-disk"></i> Save Reward System &amp; Tiers</button>
        </form>
      </div>

      <div class="form-grid two-col">
        <div class="order-card" style="margin:0;">
          <h3 style="font-size:0.95rem; color:var(--crimson);"><i class="fa-solid fa-ticket"></i> Create Voucher / Promo Code</h3>
          <form onsubmit="ownerCreateVoucher(event)" class="form-grid">
            <div class="form-group">
              <label class="form-label">Voucher Code <span class="req">*</span></label>
              <input type="text" id="vCode" class="form-input" placeholder="e.g. KHANTE20 or SAVE100" style="text-transform:uppercase;" required />
            </div>
            <div class="form-grid two-col">
              <div class="form-group">
                <label class="form-label">Discount Type</label>
                <select id="vType" class="form-select">
                  <option value="percent">Percentage (%)</option>
                  <option value="flat">Flat Amount (Rs.)</option>
                </select>
              </div>
              <div class="form-group">
                <label class="form-label">Discount Value <span class="req">*</span></label>
                <input type="number" id="vValue" class="form-input" placeholder="e.g. 15 or 100" min="1" required />
              </div>
            </div>
            <div class="form-grid two-col">
              <div class="form-group">
                <label class="form-label">Min Order (Rs.)</label>
                <input type="number" id="vMinOrder" class="form-input" value="0" min="0" />
              </div>
              <div class="form-group">
                <label class="form-label">Max Discount Cap (Rs.)</label>
                <input type="number" id="vMaxDisc" class="form-input" placeholder="Optional" min="1" />
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">Expiry Date (Optional)</label>
              <input type="date" id="vExpiry" class="form-input" />
            </div>
            <button type="submit" class="btn btn-primary btn-block"><i class="fa-solid fa-plus"></i> Create Voucher Code</button>
          </form>
        </div>

        <div>
          <h3 style="font-size:0.95rem; color:var(--crimson); margin-bottom:10px;"><i class="fa-solid fa-tags"></i> Active &amp; Saved Vouchers (${vouchers.length})</h3>
          ${vouchers.length === 0
            ? `<div class="empty-state">No voucher codes created yet.</div>`
            : vouchers.map(v => `
                <div class="rider-row">
                  <div>
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                      <strong style="color:var(--crimson); font-size:0.95rem;">${escapeHtml(v.code)}</strong>
                      <span class="offer-pill">${v.discount_type === 'percent' ? `${v.discount_value}% OFF` : `${formatRs(v.discount_value)} OFF`}</span>
                      <span class="verify-badge ${v.is_active ? 'ok' : 'pending'}">${v.is_active ? 'Active' : 'Paused'}</span>
                    </div>
                    <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">
                      Min Order: ${formatRs(v.min_order)}${v.max_discount ? ` • Max Off: ${formatRs(v.max_discount)}` : ''} • Used: <strong>${v.used_count || 0}×</strong>
                      ${v.expires_at ? ` • Expires: ${new Date(v.expires_at).toLocaleDateString()}` : ''}
                    </div>
                  </div>
                  <div style="display:flex; gap:6px;">
                    <button class="btn btn-ghost btn-sm" onclick="ownerToggleVoucher('${v.id}', ${!v.is_active})">${v.is_active ? 'Pause' : 'Enable'}</button>
                    <button class="btn btn-danger btn-sm" onclick="ownerDeleteVoucher('${v.id}')"><i class="fa-solid fa-trash"></i></button>
                  </div>
                </div>
              `).join('')
          }
        </div>
      </div>
    `;
  }

  // 6. OWNER SELF ORDER
  else if (ownerTab === 'self_order') {
    const subtotal = calcOwnerSelfTotal();
    body.innerHTML = `
      <form onsubmit="submitOwnerSelfOrder(event)" class="form-grid">
        <div class="note-box"><strong>Owner Self Order / Walk-in / Phone Dispatch:</strong> Create an order and print KOT/Bill right away.</div>
        <div>
          <label class="form-label" style="margin-bottom:8px;">Select Items (Total: <strong id="ownerSelfTotalLabel" style="color:var(--crimson);">${formatRs(subtotal)}</strong>)</label>
          <div class="mini-menu-grid">
            ${menuItems.map(m => {
              const q = ownerSelfCart[m.id] || 0;
              const eff = getEffectivePrice(m);
              return `
                <div class="mini-item">
                  <div style="font-size:0.82rem;"><strong>${escapeHtml(m.name)}</strong><div style="font-size:0.74rem; color:var(--crimson);">${formatRs(eff)}</div></div>
                  <div class="qty-control">
                    <button type="button" class="qty-btn" onclick="updateOwnerSelfCart('${m.id}', -1)"><i class="fa-solid fa-minus"></i></button>
                    <span class="qty-val" id="ownerSelfQty_${m.id}">${q}</span>
                    <button type="button" class="qty-btn" onclick="updateOwnerSelfCart('${m.id}', 1)"><i class="fa-solid fa-plus"></i></button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
        <div class="form-grid two-col">
          <input type="text" id="ownerSelfName" class="form-input" value="Owner Self Order" required />
          <input type="tel" id="ownerSelfPhone" class="form-input" placeholder="98XXXXXXXX" required />
          <input type="text" id="ownerSelfAddress" class="form-input" placeholder="Delivery address" required />
          <input type="text" id="ownerSelfNote" class="form-input" placeholder="Landmark / Note" />
          <select id="ownerSelfPay" class="form-select">
            <option value="owner_comp">Owner Self Account</option>
            <option value="esewa">eSewa</option><option value="khalti">Khalti</option>
            <option value="mobile_bank">Fonepay (Any Mobile Banking)</option><option value="cod">Cash on Delivery</option>
          </select>
          <select id="ownerSelfRider" class="form-select">
            <option value="">-- Assign Later --</option>
            ${riders.map(r => `<option value="${r.id}">${escapeHtml(r.full_name)}</option>`).join('')}
          </select>
        </div>
        <button type="submit" id="ownerSelfSubmitBtn" class="btn btn-primary btn-block">Place Owner Self Order (${formatRs(subtotal)})</button>
      </form>
    `;
  }

  // 7. PAYMENT API KEYS & MERCHANT QR CODES
  else if (ownerTab === 'payments') {
    const orderList = ['esewa', 'khalti', 'fonepay'];
    const meta = {
      esewa: { title: 'eSewa ePay v2', logo: 'assets/payments/esewa.webp', merchantLabel: 'Merchant / Product Code', merchantPh: 'EPAYTEST or live code', publicLabel: 'Merchant Label (Optional)', publicPh: 'Khante Pinte', secretLabel: 'eSewa Secret Key (HMAC-SHA256)' },
      khalti: { title: 'Khalti ePayment v2', logo: 'assets/payments/khalti.webp', merchantLabel: 'Merchant Name (Optional)', merchantPh: 'Khante Pinte', publicLabel: 'Khalti Public Key', publicPh: 'live_public_key_...', secretLabel: 'Khalti Secret Key' },
      fonepay: { title: 'Fonepay (Any Mobile Banking)', logo: 'assets/payments/fonepay.png', merchantLabel: 'Fonepay Merchant Code (PID)', merchantPh: 'Your Fonepay PID', publicLabel: 'Sub-ID (Optional)', publicPh: 'Optional', secretLabel: 'Fonepay Secret Key (HMAC-SHA512)' }
    };
    body.innerHTML = `
      <div class="note-box" style="margin-bottom:14px;">
        <i class="fa-solid fa-shield-halved" style="color:var(--crimson);"></i>
        <strong>2 Ways to Accept Payments (100% Real Verification):</strong><br/>
        • <strong>Mode 1 — Official API Secret Key:</strong> Customer is redirected to official eSewa / Khalti / Fonepay (which shows live QR &amp; wallet login). When paid, our server verifies the gateway API automatically and marks the order <strong>VERIFIED PAID</strong> with Transaction Ref ID.<br/>
        • <strong>Mode 2 — Merchant QR Upload (No API Key Needed):</strong> Upload your Merchant QR image below. Customers scan &amp; pay right in checkout and enter their reference. Order arrives as <strong>VERIFY QR PAYMENT</strong> until you check your phone SMS/app and tap <strong>Confirm Paid</strong>.
      </div>
      <div class="form-grid" style="gap:14px;">
        ${orderList.map(prov => {
          const gw = paymentGateways.find(g => g.provider === prov) || { provider: prov, is_enabled: true, environment: 'sandbox', merchant_id: '', public_key: '', qr_image_url: '', has_secret_key: false, secret_key_masked: '' };
          const m = meta[prov];
          const modeBadge = gw.has_secret_key
            ? `<span class="verify-badge ok"><i class="fa-solid fa-bolt"></i> Auto API Verification Active</span>`
            : (gw.qr_image_url
              ? `<span class="verify-badge ok"><i class="fa-solid fa-qrcode"></i> Static Merchant QR Active</span>`
              : `<span class="verify-badge pending">Not Configured</span>`);
          return `
            <div class="order-card" style="margin:0;">
              <div class="order-head">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                  <img src="${m.logo}" alt="${m.title}" class="pay-logo" />
                  <strong>${m.title}</strong>
                  ${modeBadge}
                </div>
                <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.8rem; font-weight:700;"><input type="checkbox" id="gwEnabled_${prov}" ${gw.is_enabled ? 'checked' : ''} /> Enabled</label>
              </div>
              <form onsubmit="ownerSaveGateway(event, '${prov}')" class="form-grid two-col">
                <select id="gwEnv_${prov}" class="form-select"><option value="sandbox" ${gw.environment !== 'live' ? 'selected' : ''}>Sandbox (Test)</option><option value="live" ${gw.environment === 'live' ? 'selected' : ''}>Live (Production)</option></select>
                <input type="text" id="gwMerchant_${prov}" class="form-input" value="${escapeHtml(gw.merchant_id || '')}" placeholder="${m.merchantPh}" />
                <input type="text" id="gwPublic_${prov}" class="form-input" value="${escapeHtml(gw.public_key || '')}" placeholder="${m.publicPh}" />
                <div class="pw-input-wrap">
                  <input type="password" id="gwSecret_${prov}" class="form-input" autocomplete="new-password" placeholder="${gw.has_secret_key ? 'Saved: ' + gw.secret_key_masked : m.secretLabel}" />
                  <button type="button" class="pw-eye-btn" onmousedown="event.preventDefault()" onclick="kpTogglePasswordVisibility('gwSecret_${prov}', this)" title="Show secret" aria-label="Show secret" aria-pressed="false">${KP_EYE_SHOW_SVG}</button>
                </div>

                <!-- Merchant QR Upload -->
                <div style="grid-column:1/-1; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-sm); padding:10px; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
                  <div style="display:flex; align-items:center; gap:10px;">
                    ${gw.qr_image_url ? `<img src="${escapeHtml(gw.qr_image_url)}" alt="QR" class="qr-owner-preview" />` : `<div class="qr-owner-preview" style="display:flex; align-items:center; justify-content:center; color:var(--text-muted); font-size:1.5rem;"><i class="fa-solid fa-qrcode"></i></div>`}
                    <div>
                      <strong style="font-size:0.82rem;">Merchant QR Code Image (Optional)</strong>
                      <div style="font-size:0.73rem; color:var(--text-muted);">Shown to customers in checkout if API Secret Key is not set.</div>
                      <input type="file" id="gwQrFile_${prov}" accept="image/*" style="margin-top:6px; font-size:0.76rem;" onchange="ownerUploadGatewayQr('${prov}', this)" />
                    </div>
                  </div>
                  ${gw.qr_image_url ? `<button type="button" class="btn btn-ghost btn-sm" onclick="ownerClearGatewayQr('${prov}')"><i class="fa-solid fa-trash"></i> Remove QR</button>` : ''}
                </div>

                <div style="grid-column:1/-1; display:flex; gap:8px; justify-content:flex-end;">
                  ${gw.has_secret_key ? `<button type="button" class="btn btn-danger btn-sm" onclick="ownerClearGatewaySecret('${prov}')">Clear Secret</button>` : ''}
                  <button type="submit" id="gwSaveBtn_${prov}" class="btn btn-primary btn-sm"><i class="fa-solid fa-floppy-disk"></i> Save ${prov.toUpperCase()}</button>
                </div>
              </form>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }
}

/* ==========================================================================
   OWNER DATABASE MUTATIONS
   ========================================================================== */
async function changeStoreOverride(val) {
  const allowed = ['auto', 'open', 'closed'];
  const next = allowed.includes(val) ? val : 'auto';
  try {
    const res = await callKhanteApi({ action: 'owner_update_store_settings', hours_override: next });
    if (!res?.settings) throw new Error('Could not save store hours.');
    storeSettings = res.settings;
    broadcastStoreSettingsUpdate(storeSettings);
    renderOwnerPortal();
    const labelMap = {
      auto: 'Auto Schedule (9:00 PM – 4:00 AM NPT)',
      open: 'Force Open (Accepting Orders Now)',
      closed: 'Force Closed (Ordering Paused)'
    };
    showToast(`Store hours updated to ${labelMap[next]}.`, 'success', 'Store Hours Updated');
  } catch (err) {
    showToast(err?.message || 'Could not update store hours. Please sign in to Owner Portal.', 'error');
    renderOwnerPortal();
  }
}

async function changeCustomerUiMode(mode) {
  const next = mode === 'v2' ? 'v2' : 'v1';
  try {
    const res = await callKhanteApi({ action: 'owner_update_store_settings', customer_ui_mode: next });
    if (!res?.settings) throw new Error('Could not switch storefront view.');
    storeSettings = res.settings;
    broadcastStoreSettingsUpdate(storeSettings);
    renderOwnerPortal();
    showToast(
      next === 'v2'
        ? 'Customer Storefront switched to 2nd View (Modern App UI)!'
        : 'Customer Storefront switched to 1st View (Classic UI).',
      'success',
      'Storefront View Updated'
    );
  } catch (err) {
    showToast(err?.message || 'Could not switch storefront view. Please sign in to Owner Portal.', 'error');
    renderOwnerPortal();
  }
}

async function updateDeliverySettings(e) {
  e.preventDefault();
  const shortFee = Math.max(0, Number(document.getElementById('setShortFee').value));
  const longFee = Math.max(0, Number(document.getElementById('setLongFee').value));
  const shortKm = Math.max(0.5, Number(document.getElementById('setShortKm').value));
  const { error } = await sb.from('store_settings').update({
    short_delivery_fee: shortFee, long_delivery_fee: longFee, delivery_fee: longFee, short_ride_km: shortKm, updated_at: new Date().toISOString()
  }).eq('id', 1);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerPortal();
  showToast(`Delivery fees saved: Short Rs.${shortFee} (≤${shortKm}km), Long Rs.${longFee}.`, 'success');
}

function ownerSetRidePreset(inputId, val) {
  const el = document.getElementById(inputId);
  if (el) el.value = val;
}

function ownerSetZoneChargePreset(val) {
  const el = document.getElementById('zoneAddCharge');
  if (el) el.value = val;
  syncZonePresetButtons();
}

function syncZonePresetButtons() {
  const val = Number(document.getElementById('zoneAddCharge')?.value || 0);
  document.getElementById('zonePreset100')?.classList.toggle('active', val === 100);
  document.getElementById('zonePreset150')?.classList.toggle('active', val === 150);
}

function ownerCaptureZoneGps() {
  if (!isGpsSecureOrigin()) return showToast('GPS requires HTTPS on a live domain (or localhost).', 'info');
  if (!navigator.geolocation) return showToast('GPS unavailable on this browser.', 'error');
  navigator.geolocation.getCurrentPosition(pos => {
    ownerZoneGpsLat = Number(pos.coords.latitude.toFixed(6));
    ownerZoneGpsLng = Number(pos.coords.longitude.toFixed(6));
    const el = document.getElementById('zoneGpsReadout');
    if (el) {
      el.style.display = 'block';
      el.textContent = `GPS pinned: ${ownerZoneGpsLat}, ${ownerZoneGpsLng}`;
    }
    const radEl = document.getElementById('zoneAddRadius');
    if (radEl && !radEl.value) radEl.value = '1.5';
    showToast('Location GPS captured for this delivery area!', 'success');
  }, () => showToast('Location permission denied.', 'error'), { enableHighAccuracy: true });
}

async function ownerAddDeliveryZone(e) {
  e.preventDefault();
  const name = (document.getElementById('zoneAddName')?.value || '').trim();
  const charge = Math.max(0, Math.round(Number(document.getElementById('zoneAddCharge')?.value || 0)));
  const keywords = (document.getElementById('zoneAddKeywords')?.value || '').trim();
  const rawRad = (document.getElementById('zoneAddRadius')?.value || '').trim();
  const radius_km = rawRad && Number(rawRad) > 0 ? Number(rawRad) : null;

  if (!name) return showToast('Enter a location / area name.', 'error');
  const { error } = await sb.from('delivery_zones').insert({
    name,
    charge,
    keywords,
    center_lat: ownerZoneGpsLat,
    center_lng: ownerZoneGpsLng,
    radius_km: ownerZoneGpsLat ? (radius_km || 1.5) : null,
    is_active: true
  });
  if (error) return showToast(error.message, 'error');
  ownerZoneGpsLat = null;
  ownerZoneGpsLng = null;
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`Added "${name}" delivery charge (${formatRs(charge)}).`, 'success');
}

async function ownerQuickSetZoneCharge(id, charge) {
  const { error } = await sb.from('delivery_zones').update({ charge: Math.max(0, Math.round(Number(charge))) }).eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`Location charge updated to ${formatRs(charge)}.`, 'success');
}

async function ownerSaveZoneCharge(id) {
  const charge = Math.max(0, Math.round(Number(document.getElementById(`zoneFee_${id}`)?.value || 0)));
  const { error } = await sb.from('delivery_zones').update({ charge }).eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`Location charge saved (${formatRs(charge)}).`, 'success');
}

async function ownerToggleZoneActive(id, isActive) {
  const { error } = await sb.from('delivery_zones').update({ is_active: isActive }).eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(isActive ? 'Delivery location enabled.' : 'Delivery location paused.', 'info');
}

async function ownerDeleteDeliveryZone(id, name) {
  if (!confirm(`Delete delivery location "${name}"?`)) return;
  const { error } = await sb.from('delivery_zones').delete().eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`Removed "${name}".`, 'info');
}

function ownerSetKitchenGps() {
  if (!isGpsSecureOrigin()) return showToast('GPS requires HTTPS on a live public domain (or localhost).', 'info');
  if (!navigator.geolocation) return showToast('GPS unavailable on this browser.', 'error');
  navigator.geolocation.getCurrentPosition(async pos => {
    const lat = Number(pos.coords.latitude.toFixed(6));
    const lng = Number(pos.coords.longitude.toFixed(6));
    const { error } = await sb.from('store_settings').update({ kitchen_lat: lat, kitchen_lng: lng, updated_at: new Date().toISOString() }).eq('id', 1);
    if (error) return showToast(error.message, 'error');
    storeSettings.kitchen_lat = lat;
    storeSettings.kitchen_lng = lng;
    showToast(`Kitchen GPS saved (${lat}, ${lng}) for Short/Long ride distance calculation!`, 'success');
  }, () => showToast('Location permission denied.', 'error'), { enableHighAccuracy: true });
}

async function ownerAssignRider(orderId, riderId) {
  const order = orders.find(o => o.id === orderId);
  const nextStatus = riderId && order && ['placed', 'confirmed', 'preparing'].includes(order.status) ? 'assigned' : order?.status;
  const { error } = await sb.from('orders').update({ rider_id: riderId || null, status: nextStatus, updated_at: new Date().toISOString() }).eq('id', orderId);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerPortal();
  showToast(riderId ? 'Rider assigned!' : 'Rider unassigned.', 'success');
}

function ownerHandleStatusSelect(orderId, newStatus) {
  if (newStatus === 'cancelled') {
    openOwnerCancelModal(orderId);
    return;
  }
  ownerUpdateOrderStatus(orderId, newStatus);
}

const OWNER_CANCEL_PRESETS = [
  'Item out of stock',
  'Customer requested cancellation',
  'Unreachable phone number',
  'Outside delivery area',
  'Kitchen busy / closed'
];
let pendingCancelOrderId = '';

function ensureOwnerCancelModal() {
  let m = document.getElementById('ownerCancelModal');
  if (m) return m;
  m = document.createElement('div');
  m.id = 'ownerCancelModal';
  m.className = 'modal-backdrop';
  m.style.zIndex = '115';
  m.setAttribute('onclick', "if(event.target===this) closeOwnerCancelModal()");
  m.innerHTML = `
    <div class="modal-sheet" style="max-width:440px;">
      <div class="sheet-handle"></div>
      <div class="modal-head">
        <h3 class="modal-title"><i class="fa-solid fa-ban" style="color:var(--closed);"></i> CANCEL ORDER</h3>
        <button type="button" class="close-btn" onclick="closeOwnerCancelModal()" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div id="ownerCancelModalBody"></div>
    </div>
  `;
  document.body.appendChild(m);
  return m;
}

function openOwnerCancelModal(orderId) {
  const o = orders.find(x => x.id === orderId);
  if (!o) return;
  pendingCancelOrderId = orderId;
  ensureOwnerCancelModal();
  const body = document.getElementById('ownerCancelModalBody');
  if (!body) return;
  body.innerHTML = `
    <div class="form-grid">
      <div class="note-box" style="border-left-color:var(--closed);">
        Cancelling order <strong>${escapeHtml(o.order_code)}</strong> for <strong>${escapeHtml(o.customer_name)}</strong> (${formatRs(o.total)}).
      </div>
      <div>
        <label class="form-label" style="margin-bottom:6px;">Quick Reason (Optional)</label>
        <div class="chip-row">
          ${OWNER_CANCEL_PRESETS.map(txt => `
            <button type="button" class="chip" onclick="document.getElementById('ownerCancelNoteIn').value='${escapeHtml(txt)}'">${escapeHtml(txt)}</button>
          `).join('')}
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">Optional Cancellation Note (visible to customer)</label>
        <textarea id="ownerCancelNoteIn" class="form-textarea" rows="3" maxlength="300" placeholder="Add an optional note explaining why this order was cancelled (or leave blank)...">${escapeHtml(o.cancel_reason || '')}</textarea>
      </div>
      <div style="display:flex; gap:8px;">
        <button type="button" class="btn btn-ghost btn-block" onclick="closeOwnerCancelModal()">Back</button>
        <button type="button" id="ownerConfirmCancelBtn" class="btn btn-danger btn-block" onclick="confirmOwnerCancelOrder()">
          <i class="fa-solid fa-ban"></i> Confirm Cancel
        </button>
      </div>
    </div>
  `;
  openModal('ownerCancelModal');
}

function closeOwnerCancelModal() {
  if (pendingCancelOrderId) {
    const o = orders.find(x => x.id === pendingCancelOrderId);
    const sel = document.getElementById(`ordStatusSel_${pendingCancelOrderId}`);
    if (sel && o) sel.value = o.status;
  }
  pendingCancelOrderId = '';
  closeModal('ownerCancelModal');
}

async function confirmOwnerCancelOrder() {
  const orderId = pendingCancelOrderId;
  if (!orderId) return;
  const existing = orders.find(o => o.id === orderId);
  const wasAwardedPts = existing?.reward_points_awarded ? Number(existing.reward_points_earned || 0) : 0;
  const reason = (document.getElementById('ownerCancelNoteIn')?.value || '').trim().slice(0, 300);
  const btn = document.getElementById('ownerConfirmCancelBtn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-inline"></span> Cancelling...';
  }
  const nowIso = new Date().toISOString();
  const patch = {
    status: 'cancelled',
    eta: 'Cancelled',
    cancel_reason: reason,
    cancelled_at: nowIso,
    updated_at: nowIso
  };
  if (existing?.payment_method === 'cod') {
    patch.payment_paid = false;
    patch.payment_status = 'cancelled';
  }
  const { error } = await sb.from('orders').update(patch).eq('id', orderId);
  if (error) {
    showToast(error.message, 'error');
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-ban"></i> Confirm Cancel'; }
    return;
  }
  pendingCancelOrderId = '';
  closeModal('ownerCancelModal');
  await loadAllOwnerData();
  renderOwnerPortal();
  const ptsNote = wasAwardedPts > 0 ? ` • ${formatPoints(wasAwardedPts)} reward pts reversed` : '';
  showToast(reason ? `Order cancelled ("${reason}")${ptsNote}.` : `Order cancelled${ptsNote}.`, 'info', 'Order Cancelled');
}

async function ownerUpdateOrderStatus(orderId, newStatus) {
  const existing = orders.find(o => o.id === orderId);
  const wasAwardedPts = (existing?.reward_points_awarded && newStatus !== 'delivered')
    ? Number(existing.reward_points_earned || 0)
    : 0;
  const patch = { status: newStatus, updated_at: new Date().toISOString() };
  if (newStatus === 'out_for_delivery') patch.eta = '10–15 mins';
  if (newStatus === 'delivered') {
    patch.eta = 'Delivered';
    patch.payment_paid = true;
    patch.payment_status = 'verified';
  } else if (existing?.status === 'delivered') {
    patch.eta = newStatus === 'out_for_delivery' ? '10–15 mins' : '25–35 mins';
    if (existing.payment_method === 'cod') {
      patch.payment_paid = false;
      patch.payment_status = 'unpaid';
    }
  }
  const { error } = await sb.from('orders').update(patch).eq('id', orderId);
  if (error) return showToast(error.message, 'error');
  if (newStatus === 'delivered') {
    await callKhanteApi({ action: 'award_order_reward_points', order_id: orderId }).catch(() => {});
  }
  await loadAllOwnerData();
  renderOwnerPortal();
  showToast(
    wasAwardedPts > 0
      ? `Order status updated (${formatPoints(wasAwardedPts)} reward pts reversed).`
      : 'Order status updated.',
    'success'
  );
}

function ownerAddRewardTierRow() {
  if (!Array.isArray(window._ownerDraftTiers)) window._ownerDraftTiers = [...DEFAULT_REWARD_TIERS];
  const last = window._ownerDraftTiers[window._ownerDraftTiers.length - 1];
  const nextMin = last ? Number(last.max || 150) : 0;
  window._ownerDraftTiers.push({
    name: `VIP ${window._ownerDraftTiers.length + 1}`,
    min: nextMin,
    max: nextMin + 25,
    discount_pct: 10,
    free_delivery: false,
    icon: 'fa-crown',
    color: '#772728',
    perk: 'Special VIP Discount'
  });
  renderOwnerTabBody();
}

function ownerRemoveRewardTierRow(idx) {
  if (!Array.isArray(window._ownerDraftTiers) || window._ownerDraftTiers.length <= 1) {
    return showToast('At least 1 reward tier must remain.', 'error');
  }
  window._ownerDraftTiers.splice(idx, 1);
  renderOwnerTabBody();
}

function ownerResetRewardTiers() {
  window._ownerDraftTiers = DEFAULT_REWARD_TIERS.map(t => ({ ...t }));
  renderOwnerTabBody();
  showToast('Reset to default 7 tiers. Click Save to apply.', 'info');
}

async function ownerSaveRewardSystem(e) {
  e.preventDefault();
  const rewards_enabled = Boolean(document.getElementById('rwEnabled')?.checked);
  const reward_spend_per_point = Math.max(1, Number(document.getElementById('rwSpendPerPt').value || 500));
  const reward_points_per_spend = Math.max(0.01, Number(document.getElementById('rwPtsPerSpend').value || 1));
  const reward_point_value = Math.max(0, Number(document.getElementById('rwPtValue').value || 10));
  const reward_tiers = (window._ownerDraftTiers || DEFAULT_REWARD_TIERS).map(t => ({ ...t }));

  const { error } = await sb.from('store_settings').update({
    rewards_enabled,
    reward_spend_per_point,
    reward_points_per_spend,
    reward_point_value,
    reward_tiers,
    updated_at: new Date().toISOString()
  }).eq('id', 1);
  if (error) return showToast(error.message, 'error');
  window._ownerDraftTiers = null;
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast('Reward Points & Loyalty Tiers saved!', 'success');
}

async function ownerCreateRider(e) {
  e.preventDefault();
  const btn = document.getElementById('createRiderBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-inline"></span> Creating...';
  try {
    const res = await callKhanteApi({
      action: 'create_rider',
      full_name: document.getElementById('newRiderName').value.trim(),
      email: document.getElementById('newRiderEmail').value.trim().toLowerCase(),
      phone: document.getElementById('newRiderPhone').value.trim(),
      password: document.getElementById('newRiderPassword').value,
      vehicle: document.getElementById('newRiderVehicle').value.trim(),
      zone: document.getElementById('newRiderZone').value.trim(),
      pay_type: document.getElementById('newRiderPayType').value,
      monthly_salary: Number(document.getElementById('newRiderSalary').value || 0),
      per_delivery_rate: Number(document.getElementById('newRiderDropRate').value || 50),
      monthly_sales_target: Number(document.getElementById('newRiderTarget').value || 300000),
      commission_rate: Number(document.getElementById('newRiderCommPct').value || 2),
      send_otp: false
    });
    lastRiderOtpNote = `Rider ${res.rider.full_name} created and ready to sign in on Rider App.`;
    await loadAllOwnerData();
    renderOwnerPortal();
    showToast(`Rider ${res.rider.full_name} created.`, 'success');
  } catch (err) {
    showToast(err.message || 'Could not create rider.', 'error');
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-user-plus"></i> Create Rider Profile';
  }
}

async function ownerSaveRiderPayroll(riderId) {
  const pay_type = document.getElementById(`rpType_${riderId}`).value;
  const monthly_salary = Math.max(0, Number(document.getElementById(`rpSal_${riderId}`).value || 0));
  const per_delivery_rate = Math.max(0, Number(document.getElementById(`rpDrop_${riderId}`)?.value || 50));
  const commission_rate = Math.max(0, Number(document.getElementById(`rpRate_${riderId}`).value || 2));
  const { error } = await sb.from('riders').update({
    pay_type,
    monthly_salary,
    per_delivery_rate,
    commission_rate,
    updated_at: new Date().toISOString()
  }).eq('id', riderId);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast('Rider payroll model saved.', 'success');
}

function ensureRiderPayModal() {
  let m = document.getElementById('ownerRiderPayModal');
  if (m) return m;
  m = document.createElement('div');
  m.id = 'ownerRiderPayModal';
  m.className = 'modal-backdrop';
  m.style.zIndex = '115';
  m.setAttribute('onclick', "if(event.target===this) closeModal('ownerRiderPayModal')");
  m.innerHTML = `
    <div class="modal-sheet" style="max-width:460px;">
      <div class="sheet-handle"></div>
      <div class="modal-head">
        <h3 class="modal-title"><i class="fa-solid fa-money-check-dollar" style="color:var(--open);"></i> MARK RIDER PAID</h3>
        <button type="button" class="close-btn" onclick="closeModal('ownerRiderPayModal')" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div id="ownerRiderPayModalBody"></div>
    </div>
  `;
  document.body.appendChild(m);
  return m;
}

function openMarkRiderPaidModal(riderId) {
  const r = riders.find(x => x.id === riderId);
  if (!r) return;
  ensureRiderPayModal();
  const pay = computeRiderMonthlyPayroll(r, orders);
  const payLabels = { salary: 'Salary Based', commission: 'Commission Based', salary_commission: 'Salary + Commission' };
  const body = document.getElementById('ownerRiderPayModalBody');
  if (!body) return;

  body.innerHTML = `
    <form onsubmit="submitMarkRiderPaid(event, '${r.id}')" class="form-grid">
      <div class="payroll-cycle-box" style="margin:0;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
          <strong>${escapeHtml(r.full_name)}</strong>
          <span class="pay-type-pill">${payLabels[pay.payType] || pay.payType}</span>
        </div>
        <div style="font-size:0.76rem; color:var(--text-muted); margin-bottom:8px;">
          Cycle: <strong>${formatShortDate(pay.cycleStartIso)}</strong> → <strong>Today</strong> (${pay.cycleDays} days • ${pay.deliveriesCount} unpaid deliveries)
        </div>
        <div class="sum-row"><span>Unpaid Order Sales</span><span>${formatRs(pay.cycleSales)}</span></div>
        ${pay.baseSalary > 0 ? `<div class="sum-row"><span>Base Monthly Salary</span><span>${formatRs(pay.baseSalary)}</span></div>` : ''}
        ${pay.payType === 'commission' ? `<div class="sum-row"><span>Per-Drop Pay (${pay.deliveriesCount} × Rs. ${pay.perDeliveryRate})</span><span>${formatRs(pay.perDropPay)}</span></div>` : ''}
        <div class="sum-row"><span>Target Commission Bonus (${pay.commRate}%)</span><span>${formatRs(pay.commissionBonus)}</span></div>
        <div class="sum-row"><span>Customer Tips (100% to Rider)</span><span>${formatRs(pay.monthlyTips)}</span></div>
        <div class="sum-row total"><span>Calculated Payable</span><span>${formatRs(pay.totalPayout)}</span></div>
      </div>

      <div class="form-group">
        <label class="form-label">Final Amount Paid (Rs.) <span class="req">*</span></label>
        <input type="number" id="riderPayAmountIn" class="form-input" value="${pay.totalPayout}" min="0" required />
      </div>

      <div class="form-group">
        <label class="form-label">Optional Payout Note</label>
        <input type="text" id="riderPayNoteIn" class="form-input" maxlength="250" placeholder="e.g. Paid via eSewa / Cash handed over / Full settlement" />
      </div>

      <div class="note-box" style="border-left-color:var(--open); font-size:0.76rem;">
        <i class="fa-solid fa-rotate"></i> Confirming marks this cycle <strong>PAID</strong>, saves a receipt in history, and starts a <strong>new 0-delivery salary/commission journey</strong> for ${escapeHtml(r.full_name)}.
      </div>

      <div style="display:flex; gap:8px;">
        <button type="button" class="btn btn-ghost btn-block" onclick="closeModal('ownerRiderPayModal')">Cancel</button>
        <button type="submit" id="confirmRiderPaidBtn" class="btn btn-success btn-block">
          <i class="fa-solid fa-circle-check"></i> Confirm Paid &amp; Reset Cycle
        </button>
      </div>
    </form>
  `;
  openModal('ownerRiderPayModal');
}

async function submitMarkRiderPaid(e, riderId) {
  e.preventDefault();
  const amt = Number(document.getElementById('riderPayAmountIn')?.value || 0);
  const note = (document.getElementById('riderPayNoteIn')?.value || '').trim();
  const btn = document.getElementById('confirmRiderPaidBtn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-inline"></span> Settling...';
  }
  try {
    const res = await callKhanteApi({
      action: 'owner_mark_rider_paid',
      rider_id: riderId,
      custom_total_paid: amt,
      note
    });
    closeModal('ownerRiderPayModal');
    await loadAllOwnerData();
    renderOwnerPortal();
    showToast(`Marked PAID (${formatRs(res.payout?.total_paid || amt)}). New salary/commission cycle started!`, 'success', 'Rider Paid');
  } catch (err) {
    showToast(err.message || 'Could not settle rider payout.', 'error');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-circle-check"></i> Confirm Paid &amp; Reset Cycle';
    }
  }
}

async function ownerToggleRiderOnline(id, online) {
  const { error } = await sb.from('riders').update({ is_online: online }).eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerPortal();
}

async function ownerDeleteRider(id) {
  if (!confirm('Delete this rider profile?')) return;
  const { error } = await sb.from('riders').delete().eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerPortal();
  showToast('Rider removed.', 'info');
}

async function ownerAddMenuItem(e) {
  e.preventDefault();
  const cat = document.getElementById('addDishCat').value;
  const price = Number(document.getElementById('addDishPrice').value);
  const rawOffer = document.getElementById('addDishOffer').value.trim();
  const offer_price = rawOffer ? Number(rawOffer) : null;
  if (offer_price && offer_price >= price) return showToast('Offer price must be lower than regular price.', 'error');

  const { error } = await sb.from('menu_items').insert({
    name: document.getElementById('addDishName').value.trim(),
    price,
    offer_price,
    category: cat,
    icon: CATEGORY_ICONS[cat] || 'fa-utensils',
    image_url: document.getElementById('addDishImg').value.trim() || CATEGORY_DEFAULT_IMAGES[cat] || 'assets/menu/momo-steam.jpg',
    badge: offer_price ? 'Offer' : 'New',
    is_veg: document.getElementById('addDishVeg').value === 'true',
    available: true,
    description: document.getElementById('addDishDesc').value.trim(),
    sort_order: cat === 'liquors' ? 250 : (cat === 'party' ? 300 : (cat === 'cigarettes' ? 350 : (cat === 'momo' ? 10 : 50)))
  });
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast('Item added to menu.', 'success');
}

function syncAddDishOfferFromPct() {
  const price = Number(document.getElementById('addDishPrice')?.value || 0);
  const pctRaw = (document.getElementById('addDishOfferPct')?.value || '').trim();
  const offerEl = document.getElementById('addDishOffer');
  if (!offerEl) return;
  if (!pctRaw || Number(pctRaw) <= 0 || price <= 0) {
    if (!pctRaw) offerEl.value = '';
    return;
  }
  const pct = Math.min(90, Math.max(1, Number(pctRaw)));
  offerEl.value = Math.max(1, Math.round(price * (1 - pct / 100)));
}

function syncAddDishPctFromOffer() {
  const price = Number(document.getElementById('addDishPrice')?.value || 0);
  const offer = Number(document.getElementById('addDishOffer')?.value || 0);
  const pctEl = document.getElementById('addDishOfferPct');
  if (!pctEl) return;
  if (price > 0 && offer > 0 && offer < price) {
    pctEl.value = Math.round(((price - offer) / price) * 100);
  } else {
    pctEl.value = '';
  }
}

function ownerSyncItemOfferFromPct(id) {
  const price = Number(document.getElementById(`mpPrice_${id}`)?.value || 0);
  const pctRaw = (document.getElementById(`mpPct_${id}`)?.value || '').trim();
  const offerEl = document.getElementById(`mpOffer_${id}`);
  if (!offerEl) return;
  if (!pctRaw || Number(pctRaw) <= 0) {
    offerEl.value = '';
    return;
  }
  if (price <= 0) return;
  const pct = Math.min(90, Math.max(1, Number(pctRaw)));
  offerEl.value = Math.max(1, Math.round(price * (1 - pct / 100)));
}

function ownerSyncItemPctFromOffer(id) {
  const price = Number(document.getElementById(`mpPrice_${id}`)?.value || 0);
  const offer = Number(document.getElementById(`mpOffer_${id}`)?.value || 0);
  const pctEl = document.getElementById(`mpPct_${id}`);
  if (!pctEl) return;
  if (price > 0 && offer > 0 && offer < price) {
    pctEl.value = Math.round(((price - offer) / price) * 100);
  } else {
    pctEl.value = '';
  }
}

async function ownerQuickSetItemPct(id, pct) {
  const item = menuItems.find(m => m.id === id);
  if (!item) return;
  const price = Number(document.getElementById(`mpPrice_${id}`)?.value || item.price);
  if (!price || price <= 0) return showToast('Enter a valid regular price first.', 'error');

  const offer_price = pct > 0 ? Math.max(1, Math.round(price * (1 - pct / 100))) : null;
  const { error } = await sb.from('menu_items').update({ price, offer_price }).eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(
    offer_price
      ? `${item.name}: -${pct}% offer set (${formatRs(offer_price)}, was ${formatRs(price)})`
      : `${item.name}: offer cleared (${formatRs(price)})`,
    'success'
  );
}

async function ownerApplyBulkOffer() {
  const cat = document.getElementById('bulkOfferCat')?.value || 'all';
  const pct = Number(document.getElementById('bulkOfferPct')?.value || 0);
  if (!pct || pct <= 0 || pct > 80) return showToast('Enter a valid percentage between 1% and 80%.', 'error');

  const targets = menuItems.filter(m => cat === 'all' || m.category === cat);
  if (targets.length === 0) return showToast('No items in selected category.', 'error');
  const label = cat === 'all' ? 'ALL menu items' : `all ${cat.toUpperCase()} items`;
  if (!confirm(`Apply -${pct}% discount to ${targets.length} items (${label})?`)) return;

  await Promise.all(targets.map(m => {
    const offer_price = Math.max(1, Math.round(Number(m.price) * (1 - pct / 100)));
    return sb.from('menu_items').update({ offer_price }).eq('id', m.id);
  }));
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`-${pct}% offer applied to ${targets.length} items!`, 'success');
}

async function ownerClearBulkOffer() {
  const cat = document.getElementById('bulkOfferCat')?.value || 'all';
  const targets = menuItems.filter(m => (cat === 'all' || m.category === cat) && m.offer_price !== null);
  if (targets.length === 0) return showToast('No active offers to clear in this category.', 'info');
  if (!confirm(`Remove offers from ${targets.length} items?`)) return;

  let q = sb.from('menu_items').update({ offer_price: null });
  q = cat === 'all' ? q.not('offer_price', 'is', null) : q.eq('category', cat);
  const { error } = await q;
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`Cleared offers from ${targets.length} items.`, 'info');
}

async function ownerUpdateItemPriceOffer(id) {
  const price = Number(document.getElementById(`mpPrice_${id}`).value);
  const rawPct = (document.getElementById(`mpPct_${id}`)?.value || '').trim();
  const rawOffer = document.getElementById(`mpOffer_${id}`).value.trim();
  let offer_price = rawOffer ? Number(rawOffer) : null;
  if (!offer_price && rawPct && Number(rawPct) > 0 && Number(rawPct) < 100) {
    offer_price = Math.max(1, Math.round(price * (1 - Number(rawPct) / 100)));
  }
  if (!price || price <= 0) return showToast('Enter a valid regular price.', 'error');
  if (offer_price !== null && (offer_price <= 0 || offer_price >= price)) {
    return showToast('Offer price must be less than the regular price (or leave blank to remove offer).', 'error');
  }
  const { error } = await sb.from('menu_items').update({ price, offer_price }).eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  const pct = offer_price ? Math.round(((price - offer_price) / price) * 100) : 0;
  showToast(offer_price ? `-${pct}% offer saved: ${formatRs(offer_price)} (was ${formatRs(price)})` : `Price updated to ${formatRs(price)}`, 'success');
}

async function toggleDishAvailability(id, available) {
  const { error } = await sb.from('menu_items').update({ available }).eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
}

async function ownerDeleteMenuItem(id, name) {
  if (!confirm(`Delete "${name}" from the menu permanently?`)) return;
  const { error } = await sb.from('menu_items').delete().eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`Deleted "${name}" from menu.`, 'info');
}

async function ownerCreateVoucher(e) {
  e.preventDefault();
  const code = document.getElementById('vCode').value.trim().toUpperCase().replace(/\s+/g, '');
  const discount_type = document.getElementById('vType').value;
  const discount_value = Number(document.getElementById('vValue').value);
  const min_order = Math.max(0, Number(document.getElementById('vMinOrder').value || 0));
  const rawMax = document.getElementById('vMaxDisc').value.trim();
  const max_discount = rawMax ? Number(rawMax) : null;
  const rawExp = document.getElementById('vExpiry').value;
  const expires_at = rawExp ? new Date(`${rawExp}T23:59:59`).toISOString() : null;

  if (!code || discount_value <= 0) return showToast('Enter a valid voucher code and discount.', 'error');
  const { error } = await sb.from('vouchers').insert({ code, discount_type, discount_value, min_order, max_discount, expires_at, is_active: true });
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`Voucher ${code} created!`, 'success');
}

async function ownerToggleVoucher(id, active) {
  const { error } = await sb.from('vouchers').update({ is_active: active }).eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
}

async function ownerDeleteVoucher(id) {
  if (!confirm('Delete this voucher code?')) return;
  const { error } = await sb.from('vouchers').delete().eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast('Voucher deleted.', 'info');
}

function calcOwnerSelfTotal() {
  return Object.entries(ownerSelfCart).reduce((s, [id, qty]) => {
    const m = menuItems.find(x => x.id === id);
    return s + (m ? getEffectivePrice(m) * qty : 0);
  }, 0);
}

function updateOwnerSelfCart(itemId, delta) {
  const next = Math.max(0, (ownerSelfCart[itemId] || 0) + delta);
  if (next <= 0) delete ownerSelfCart[itemId];
  else ownerSelfCart[itemId] = next;
  const qEl = document.getElementById(`ownerSelfQty_${itemId}`);
  if (qEl) qEl.textContent = next;
  const total = calcOwnerSelfTotal();
  const lEl = document.getElementById('ownerSelfTotalLabel');
  if (lEl) lEl.textContent = formatRs(total);
  const bEl = document.getElementById('ownerSelfSubmitBtn');
  if (bEl) bEl.textContent = `Place Owner Self Order (${formatRs(total)})`;
}

async function submitOwnerSelfOrder(e) {
  e.preventDefault();
  const entries = Object.entries(ownerSelfCart);
  if (entries.length === 0) return showToast('Select at least 1 item.', 'error');
  const items = entries.map(([id, qty]) => {
    const m = menuItems.find(x => x.id === id);
    return { id: m.id, name: m.name, price: getEffectivePrice(m), qty };
  });
  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  const payMethod = document.getElementById('ownerSelfPay').value;
  const riderId = document.getElementById('ownerSelfRider').value || null;
  const orderCode = await kpGenerateOrderCode();

  const { error } = await sb.from('orders').insert({
    order_code: orderCode,
    user_id: currentUser.id,
    source: 'owner_self',
    placed_by_label: 'Owner Self Order',
    customer_name: document.getElementById('ownerSelfName').value.trim(),
    customer_phone: normalizeNepalPhoneClient(document.getElementById('ownerSelfPhone').value.trim()) || document.getElementById('ownerSelfPhone').value.trim(),
    is_guest: false,
    location_address: document.getElementById('ownerSelfAddress').value.trim(),
    lat: storeSettings.kitchen_lat ?? 26.5294,
    lng: storeSettings.kitchen_lng ?? 87.2799,
    landmark: '',
    location_note: document.getElementById('ownerSelfNote').value.trim(),
    payment_method: payMethod,
    payment_detail: paymentLabel(payMethod),
    payment_paid: payMethod !== 'cod',
    items, subtotal, delivery_fee: 0, delivery_ride_type: 'short', discount: 0, rider_tip: 0, total: subtotal,
    status: riderId ? 'assigned' : 'confirmed',
    rider_id: riderId, eta: '20 mins', is_preorder: false
  });
  if (error) return showToast(error.message, 'error');
  ownerSelfCart = {};
  ownerTab = 'orders';
  await loadAllOwnerData();
  renderOwnerPortal();
  showToast(`Owner Self Order ${orderCode} placed.`, 'success');
}

function toggleSecretVisibility(inputId, btn) {
  kpTogglePasswordVisibility(inputId, btn);
}

async function ownerSaveGateway(e, provider) {
  e.preventDefault();
  const btn = document.getElementById(`gwSaveBtn_${provider}`);
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-inline"></span> Saving...'; }
  try {
    const res = await callKhanteApi({
      action: 'owner_save_payment_gateway',
      provider,
      is_enabled: document.getElementById(`gwEnabled_${provider}`)?.checked ?? true,
      environment: document.getElementById(`gwEnv_${provider}`)?.value || 'sandbox',
      merchant_id: document.getElementById(`gwMerchant_${provider}`)?.value.trim() || '',
      public_key: document.getElementById(`gwPublic_${provider}`)?.value.trim() || '',
      secret_key: document.getElementById(`gwSecret_${provider}`)?.value.trim() || ''
    });
    const idx = paymentGateways.findIndex(g => g.provider === provider);
    if (idx >= 0) paymentGateways[idx] = res.gateway;
    else paymentGateways.push(res.gateway);
    renderOwnerTabBody();
    showToast(`${res.gateway.display_name} keys saved.`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
    if (btn) { btn.disabled = false; btn.innerHTML = `<i class="fa-solid fa-floppy-disk"></i> Save ${provider.toUpperCase()}`; }
  }
}

async function ownerConfirmOrderPaid(orderId, orderCode) {
  if (!confirm(`Confirm that you received payment for ${orderCode}?`)) return;
  const { error } = await sb.from('orders').update({
    payment_paid: true,
    payment_status: 'verified',
    payment_verified_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  }).eq('id', orderId);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`Payment confirmed as PAID for ${orderCode}.`, 'success');
}

function ownerUploadGatewayQr(provider, input) {
  const file = input?.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = async () => {
      const maxDim = 420;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      try {
        const gw = paymentGateways.find(g => g.provider === provider);
        const res = await callKhanteApi({
          action: 'owner_save_payment_gateway',
          provider,
          is_enabled: gw?.is_enabled ?? true,
          environment: gw?.environment || 'sandbox',
          merchant_id: gw?.merchant_id || '',
          public_key: gw?.public_key || '',
          qr_image_url: dataUrl
        });
        const idx = paymentGateways.findIndex(g => g.provider === provider);
        if (idx >= 0) paymentGateways[idx] = res.gateway;
        else paymentGateways.push(res.gateway);
        renderOwnerTabBody();
        showToast(`${res.gateway.display_name} QR code uploaded & active!`, 'success');
      } catch (err) {
        showToast(err.message || 'Could not upload QR image.', 'error');
      }
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

async function ownerClearGatewayQr(provider) {
  try {
    const gw = paymentGateways.find(g => g.provider === provider);
    const res = await callKhanteApi({
      action: 'owner_save_payment_gateway',
      provider,
      is_enabled: gw?.is_enabled ?? true,
      environment: gw?.environment || 'sandbox',
      merchant_id: gw?.merchant_id || '',
      public_key: gw?.public_key || '',
      clear_qr: true
    });
    const idx = paymentGateways.findIndex(g => g.provider === provider);
    if (idx >= 0) paymentGateways[idx] = res.gateway;
    renderOwnerTabBody();
    showToast(`${provider.toUpperCase()} QR removed.`, 'info');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function ownerClearGatewaySecret(provider) {
  try {
    const gw = paymentGateways.find(g => g.provider === provider);
    const res = await callKhanteApi({
      action: 'owner_save_payment_gateway', provider, is_enabled: gw?.is_enabled ?? true,
      environment: gw?.environment || 'sandbox', merchant_id: gw?.merchant_id || '', public_key: gw?.public_key || '', clear_secret: true
    });
    const idx = paymentGateways.findIndex(g => g.provider === provider);
    if (idx >= 0) paymentGateways[idx] = res.gateway;
    renderOwnerTabBody();
    showToast(`${provider.toUpperCase()} secret cleared.`, 'info');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/* ==========================================================================
   INVENTORY & VENDORS MUTATIONS
   ========================================================================== */
function syncInvAddFromPct() {
  const price = Number(document.getElementById('invAddPrice')?.value || 0);
  const pctRaw = (document.getElementById('invAddPct')?.value || '').trim();
  const offerEl = document.getElementById('invAddOffer');
  if (!offerEl) return;
  if (!pctRaw || Number(pctRaw) <= 0 || price <= 0) {
    if (!pctRaw) offerEl.value = '';
    return;
  }
  const pct = Math.min(90, Math.max(1, Number(pctRaw)));
  offerEl.value = Math.max(1, Math.round(price * (1 - pct / 100)));
}

function syncInvRowFromPct(id) {
  const price = Number(document.getElementById(`invPrice_${id}`)?.value || 0);
  const pctRaw = (document.getElementById(`invPct_${id}`)?.value || '').trim();
  const offerEl = document.getElementById(`invOffer_${id}`);
  if (!offerEl) return;
  if (!pctRaw || Number(pctRaw) <= 0) {
    offerEl.value = '';
    return;
  }
  if (price <= 0) return;
  const pct = Math.min(90, Math.max(1, Number(pctRaw)));
  offerEl.value = Math.max(1, Math.round(price * (1 - pct / 100)));
}

async function ownerAddInventoryItem(e) {
  e.preventDefault();
  const cat = document.getElementById('invAddCat').value;
  const price = Number(document.getElementById('invAddPrice').value);
  const rawOffer = (document.getElementById('invAddOffer').value || '').trim();
  const offer_price = rawOffer ? Number(rawOffer) : null;
  if (offer_price && offer_price >= price) return showToast('Offer price must be lower than selling price.', 'error');

  const cost_price = Math.max(0, Number(document.getElementById('invAddCost').value || 0));
  const stock_qty = Math.max(0, Math.floor(Number(document.getElementById('invAddStock').value || 0)));
  const vendor_id = document.getElementById('invAddVendor').value || null;
  const name = document.getElementById('invAddName').value.trim();

  const { error } = await sb.from('menu_items').insert({
    name,
    price,
    offer_price,
    cost_price,
    stock_qty,
    vendor_id,
    category: cat,
    icon: CATEGORY_ICONS[cat] || 'fa-boxes-stacked',
    image_url: document.getElementById('invAddImg').value.trim() || CATEGORY_DEFAULT_IMAGES[cat] || 'assets/menu/liquor-default.jpg',
    badge: offer_price ? 'Offer' : cat.toUpperCase(),
    is_veg: !['liquors', 'momo', 'shitan', 'bhojan', 'curry', 'burger', 'pizza'].includes(cat),
    available: stock_qty > 0,
    description: document.getElementById('invAddDesc').value.trim() || `${cat.toUpperCase()} • Biratnagar Night Delivery`,
    sort_order: cat === 'liquors' ? 250 : (cat === 'party' ? 300 : (cat === 'cigarettes' ? 350 : (cat === 'momo' ? 10 : 50)))
  });
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`Added "${name}" to Inventory & Menu.`, 'success');
}

async function ownerSaveInventoryRow(id) {
  const cost_price = Math.max(0, Number(document.getElementById(`invCost_${id}`)?.value || 0));
  const stock_qty = Math.max(0, Math.floor(Number(document.getElementById(`invStk_${id}`)?.value || 0)));
  const price = Number(document.getElementById(`invPrice_${id}`)?.value || 0);
  const rawPct = (document.getElementById(`invPct_${id}`)?.value || '').trim();
  const rawOffer = (document.getElementById(`invOffer_${id}`)?.value || '').trim();
  let offer_price = rawOffer ? Number(rawOffer) : null;
  if (!offer_price && rawPct && Number(rawPct) > 0 && Number(rawPct) < 100) {
    offer_price = Math.max(1, Math.round(price * (1 - Number(rawPct) / 100)));
  }
  if (!price || price <= 0) return showToast('Enter a valid selling price.', 'error');
  if (offer_price !== null && (offer_price <= 0 || offer_price >= price)) {
    return showToast('Offer price must be lower than selling price.', 'error');
  }

  const { error } = await sb.from('menu_items').update({
    cost_price,
    stock_qty,
    price,
    offer_price
  }).eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast('Inventory pricing & stock saved!', 'success');
}

async function ownerCreateVendor(e) {
  e.preventDefault();
  const name = document.getElementById('vendName').value.trim();
  const phone = document.getElementById('vendPhone').value.trim();
  const category = document.getElementById('vendCat').value;
  const address = document.getElementById('vendAddress').value.trim() || 'Biratnagar';
  const notes = document.getElementById('vendNotes').value.trim();

  const { error } = await sb.from('vendors').insert({ name, phone, category, address, notes });
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`Vendor "${name}" added!`, 'success');
}

async function ownerDeleteVendor(id, name) {
  if (!confirm(`Delete vendor "${name}"?`)) return;
  const { error } = await sb.from('vendors').delete().eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast('Vendor removed.', 'info');
}

function onPurchaseItemSelect(itemId) {
  const m = menuItems.find(x => x.id === itemId);
  if (!m) return;
  const nEl = document.getElementById('purItemName');
  const cEl = document.getElementById('purCategory');
  const uEl = document.getElementById('purUnitCost');
  if (nEl) nEl.value = m.name;
  if (cEl && [...cEl.options].some(o => o.value === m.category)) cEl.value = m.category;
  if (uEl && Number(m.cost_price) > 0) uEl.value = m.cost_price;
  updatePurTotalPreview();
}

function updatePurTotalPreview() {
  const unit = Number(document.getElementById('purUnitCost')?.value || 0);
  const qty = Number(document.getElementById('purQty')?.value || 0);
  const el = document.getElementById('purTotalPreview');
  if (el) el.textContent = formatRs(Math.round(unit * qty));
}

async function ownerRecordVendorPurchase(e) {
  e.preventDefault();
  const vendor_id = document.getElementById('purVendorId').value;
  const menu_item_id = document.getElementById('purMenuItemId').value || null;
  const item_name = document.getElementById('purItemName').value.trim();
  const category = document.getElementById('purCategory').value;
  const unit_cost = Number(document.getElementById('purUnitCost').value);
  const quantity = Math.max(1, Math.floor(Number(document.getElementById('purQty').value)));
  const total_cost = Math.round(unit_cost * quantity * 100) / 100;
  const invoice_no = document.getElementById('purInvoice').value.trim();
  const notes = document.getElementById('purNotes').value.trim();

  if (!vendor_id || !item_name || unit_cost <= 0) return showToast('Select a vendor and enter valid purchase details.', 'error');

  const { error: purErr } = await sb.from('vendor_purchases').insert({
    vendor_id,
    menu_item_id,
    item_name,
    category,
    quantity,
    unit_cost,
    total_cost,
    invoice_no,
    notes,
    created_by: currentUser.id
  });
  if (purErr) return showToast(purErr.message, 'error');

  // Auto-update linked item's purchase cost, vendor, and add stock quantity
  if (menu_item_id) {
    const existing = menuItems.find(m => m.id === menu_item_id);
    const nextStock = (Number(existing?.stock_qty) || 0) + quantity;
    await sb.from('menu_items').update({
      cost_price: unit_cost,
      stock_qty: nextStock,
      vendor_id,
      available: true
    }).eq('id', menu_item_id);
  }

  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast(`Saved vendor purchase: ${quantity}× ${item_name} @ ${formatRs(unit_cost)}`, 'success');
}

async function ownerDeletePurchase(id) {
  if (!confirm('Delete this purchase log entry?')) return;
  const { error } = await sb.from('vendor_purchases').delete().eq('id', id);
  if (error) return showToast(error.message, 'error');
  await loadAllOwnerData();
  renderOwnerTabBody();
  showToast('Purchase record deleted.', 'info');
}

document.addEventListener('DOMContentLoaded', async () => {
  // Unlock Web Audio on first click anywhere in Owner Portal so loud order alarm always plays
  document.addEventListener('click', () => ensureAudioContext(), { once: true });
  const { data: { session } } = await sb.auth.getSession();
  await initOwnerAuth(session);
  sb.auth.onAuthStateChange((_ev, sess) => initOwnerAuth(sess));
});
