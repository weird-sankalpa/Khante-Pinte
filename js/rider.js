/* ==========================================================================
   KHANTE PINTE — Production Rider Delivery Portal (rider.html + Supabase)
   Real Rider Google/Email OTP Auth, Live Assigned Parcels, GPS Navigation,
   Delivery Status Updates & Rider Self Order
   ========================================================================== */

let currentUser = null;
let riderProfile = null;
let riderErrorMsg = '';
let assignedOrders = [];
let riderPayouts = [];
let menuItems = [];
let riderTab = 'parcels';
let riderSelfCart = {};
let riderAuthMode = 'password'; // 'password' | 'otp'
let pendingRiderOtpEmail = '';

async function initRiderAuth(session) {
  currentUser = session?.user || null;
  riderProfile = null;
  riderErrorMsg = '';

  if (!currentUser) {
    renderRiderPortal();
    return;
  }

  try {
    const res = await callKhanteApi({ action: 'check_rider_profile' });
    if (res.isRider && res.rider) {
      riderProfile = res.rider;
      await loadRiderData();
      setupRiderRealtime();
    } else {
      riderErrorMsg = res.error || 'No rider profile found for this email.';
    }
  } catch (err) {
    riderErrorMsg = err.message || 'Could not load rider profile.';
  }
  renderRiderPortal();
}

async function loadRiderData() {
  if (!riderProfile) return;
  const [ordRes, menuRes, rRes, payRes] = await Promise.all([
    sb.from('orders').select('*').eq('rider_id', riderProfile.id).order('created_at', { ascending: false }).limit(200),
    sb.from('menu_items').select('*').eq('available', true).order('sort_order', { ascending: true }),
    sb.from('riders').select('*').eq('id', riderProfile.id).maybeSingle(),
    sb.from('rider_payouts').select('*').eq('rider_id', riderProfile.id).order('paid_at', { ascending: false }).limit(30)
  ]);

  if (ordRes.data) assignedOrders = ordRes.data;
  if (menuRes.data) menuItems = menuRes.data;
  if (rRes.data) riderProfile = rRes.data;
  if (payRes.data) riderPayouts = payRes.data;
}

let riderRealtimeSubscribed = false;
function setupRiderRealtime() {
  if (riderRealtimeSubscribed || !riderProfile) return;
  riderRealtimeSubscribed = true;
  sb.channel('kp_rider_realtime')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, async () => {
      await loadRiderData();
      renderRiderPortal();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'riders' }, async () => {
      await loadRiderData();
      renderRiderPortal();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'rider_payouts' }, async (payload) => {
      await loadRiderData();
      renderRiderPortal();
      if (payload?.eventType === 'INSERT' && payload?.new?.rider_id === riderProfile?.id) {
        showToast(`Payout of ${formatRs(payload.new.total_paid)} settled! New salary cycle started.`, 'success', 'Marked Paid');
      }
    })
    .subscribe();
}

/* ==========================================================================
   RIDER REAL AUTH (Google OAuth + Real Email OTP)
   ========================================================================== */
async function riderGoogleSignIn() {
  await startGoogleOAuth('riderPassEmail');
}

async function riderPasswordSignIn(e) {
  e.preventDefault();
  const email = document.getElementById('riderPassEmail').value.trim().toLowerCase();
  const password = document.getElementById('riderPassWord').value;
  if (!isValidRealEmail(email) || !password) return showToast('Enter your rider email and password.', 'error');

  const idleHtml = '<i class="fa-solid fa-right-to-bracket"></i> Sign In';
  const btn = document.getElementById('riderPassSubmitBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-inline"></span> Signing In...';
  let isLockedHold = false;
  try {
    await kpSecurePasswordLogin('rider', email, password, 'riderHoldNotice', 'riderPassSubmitBtn', idleHtml);
    showToast('Signed in to Rider App.', 'success');
  } catch (err) {
    isLockedHold = Boolean(err?.locked);
    showToast(err.message || 'Incorrect email or password.', 'error', isLockedHold ? 'Login Temporarily Paused' : 'Incorrect Password');
    if (!isLockedHold) {
      btn.disabled = false;
      btn.innerHTML = idleHtml;
    }
  }
}

async function riderSendOtp(e) {
  e.preventDefault();
  const email = document.getElementById('riderEmailIn').value.trim().toLowerCase();
  if (!isValidRealEmail(email)) return showToast('Enter your registered rider email.', 'error');

  const btn = document.getElementById('riderSendOtpBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-inline"></span> Sending OTP...';
  try {
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
    if (error) throw error;
    pendingRiderOtpEmail = email;
    renderRiderPortal();
    showToast(`OTP sent to ${email}. Check your inbox.`, 'success');
  } catch (err) {
    showToast(err.message || 'Email not registered as a rider. Contact the Owner.', 'error');
    btn.disabled = false;
    btn.textContent = 'Send OTP';
  }
}

async function riderVerifyOtp(e) {
  e.preventDefault();
  const token = document.getElementById('riderOtpIn').value.trim();
  if (!pendingRiderOtpEmail || token.length < 6) return showToast('Enter the 6-digit OTP code.', 'error');

  try {
    let { error } = await sb.auth.verifyOtp({ email: pendingRiderOtpEmail, token, type: 'email' });
    if (error) {
      const retry = await sb.auth.verifyOtp({ email: pendingRiderOtpEmail, token, type: 'signup' });
      error = retry.error;
    }
    if (error) throw error;
    pendingRiderOtpEmail = '';
    showToast('Verified and signed in!', 'success');
  } catch (err) {
    showToast(err.message || 'Invalid or expired OTP.', 'error');
  }
}

async function logoutRider() {
  await sb.auth.signOut();
  pendingRiderOtpEmail = '';
  showToast('Signed out.', 'info');
}

/* ==========================================================================
   RENDER RIDER PORTAL
   ========================================================================== */
function renderRiderPortal() {
  const wrap = document.getElementById('riderPortalContainer');
  const bnav = document.getElementById('riderBottomNav');
  if (!wrap) return;

  if (!currentUser) {
    if (bnav) bnav.classList.add('hidden');
    wrap.innerHTML = `
      <div class="panel gate-card">
        <i class="fa-solid fa-motorcycle" style="font-size:2.2rem; color:var(--crimson); margin-bottom:10px;"></i>
        <h2 class="panel-title" style="justify-content:center; margin-bottom:6px;">RIDER SIGN IN</h2>
        <p class="panel-sub" style="margin-bottom:16px;">Sign in with your registered Rider account.</p>

        <div class="seg-tabs">
          <button type="button" class="seg-tab ${riderAuthMode === 'password' ? 'active' : ''}" onclick="riderAuthMode='password'; renderRiderPortal()">Email &amp; Password</button>
          <button type="button" class="seg-tab ${riderAuthMode === 'otp' ? 'active' : ''}" onclick="riderAuthMode='otp'; renderRiderPortal()">Email OTP</button>
        </div>

        ${riderAuthMode === 'password' ? `
          <form onsubmit="riderPasswordSignIn(event)" class="form-grid" style="text-align:left;">
            <div class="form-group">
              <label class="form-label">Rider Email <span class="req">*</span></label>
              <input type="email" id="riderPassEmail" class="form-input" placeholder="rider@gmail.com" required />
            </div>
            <div class="form-group">
              <label class="form-label">Password <span class="req">*</span></label>
              <div class="pw-input-wrap">
                <input type="password" id="riderPassWord" class="form-input" placeholder="Enter password" required />
                <button type="button" class="pw-eye-btn" onmousedown="event.preventDefault()" onclick="kpTogglePasswordVisibility('riderPassWord', this)" title="Show password" aria-label="Show password" aria-pressed="false">${KP_EYE_SHOW_SVG}</button>
              </div>
            </div>
            <div id="riderHoldNotice" class="auth-hold-notice hidden" role="alert"></div>
            <button type="submit" id="riderPassSubmitBtn" class="btn btn-primary btn-block">
              <i class="fa-solid fa-right-to-bracket"></i> Sign In
            </button>
          </form>
        ` : (pendingRiderOtpEmail ? `
          <form onsubmit="riderVerifyOtp(event)" class="form-grid" style="text-align:left;">
            <div class="note-box">Enter the 6-digit OTP sent to <strong>${escapeHtml(pendingRiderOtpEmail)}</strong>.</div>
            <input type="text" id="riderOtpIn" class="form-input" placeholder="6-digit OTP" inputmode="numeric" required />
            <button type="submit" class="btn btn-primary btn-block">Verify &amp; Sign In</button>
            <button type="button" class="btn btn-ghost btn-sm btn-block" onclick="pendingRiderOtpEmail=''; renderRiderPortal()">Change Email</button>
          </form>
        ` : `
          <form onsubmit="riderSendOtp(event)" class="form-grid" style="text-align:left;">
            <input type="email" id="riderEmailIn" class="form-input" placeholder="rider@gmail.com" required />
            <button type="submit" id="riderSendOtpBtn" class="btn btn-primary btn-block">Send OTP</button>
          </form>
        `)}

        <div class="auth-divider">or</div>

        <button type="button" class="btn-google" onclick="riderGoogleSignIn()">
          <i class="fa-brands fa-google" style="color:#ea4335;"></i> Sign in with Google
        </button>
      </div>
    `;
    if (riderAuthMode === 'password') {
      kpRestorePortalHold('rider', '', 'riderHoldNotice', 'riderPassSubmitBtn', '<i class="fa-solid fa-right-to-bracket"></i> Sign In');
    }
    return;
  }

  if (!riderProfile) {
    if (bnav) bnav.classList.add('hidden');
    wrap.innerHTML = `
      <div class="panel gate-card">
        <i class="fa-solid fa-user-xmark" style="font-size:2.2rem; color:var(--closed); margin-bottom:10px;"></i>
        <h2 class="panel-title" style="justify-content:center; margin-bottom:6px;">RIDER PROFILE NOT FOUND</h2>
        <p class="panel-sub" style="margin-bottom:16px;">${escapeHtml(riderErrorMsg)}</p>
        <button class="btn btn-ghost btn-block" onclick="logoutRider()">Sign Out</button>
      </div>
    `;
    return;
  }

  if (bnav) {
    bnav.classList.remove('hidden');
    bnav.querySelectorAll('.bnav-btn').forEach(b => b.classList.toggle('active', b.dataset.rtab === riderTab));
  }

  const assignedActive = assignedOrders.filter(o => !['delivered', 'cancelled'].includes(o.status));
  const assignedDone = assignedOrders.filter(o => o.status === 'delivered');
  const pay = computeRiderMonthlyPayroll(riderProfile, assignedOrders);
  const payLabelMap = {
    salary: 'Salary Based',
    commission: 'Commission Based',
    salary_commission: 'Salary + Commission'
  };
  const payLabel = payLabelMap[pay.payType] || 'Salary + Commission';
  const remainingSales = Math.max(0, pay.targetSales - pay.monthlySales);
  const riderRatingVal = Number(riderProfile.rating || 0);

  wrap.innerHTML = `
    <div class="panel">
      <div class="panel-head">
        <div style="display:flex; align-items:center; gap:10px;">
          <div class="avatar-circle" style="width:42px; height:42px;"><i class="fa-solid fa-motorcycle"></i></div>
          <div>
            <h2 class="panel-title">
              ${escapeHtml(riderProfile.full_name)}
              <span class="pay-type-pill">${payLabel}</span>
              ${riderRatingVal > 0 ? `<span class="rider-rating-badge"><i class="fa-solid fa-star"></i> ${riderRatingVal.toFixed(1)}</span>` : ''}
            </h2>
            <p class="panel-sub">${escapeHtml(riderProfile.vehicle)} • ${escapeHtml(riderProfile.phone)} • ${escapeHtml(riderProfile.zone)}</p>
          </div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn btn-sm ${riderProfile.is_online ? 'btn-success' : 'btn-danger'}" onclick="toggleMyOnline()">
            <i class="fa-solid fa-circle"></i> ${riderProfile.is_online ? 'Online' : 'Offline'}
          </button>
          <button class="btn btn-ghost btn-sm" onclick="logoutRider()"><i class="fa-solid fa-right-from-bracket"></i> Sign Out</button>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-box"><div class="kpi-label">Active Parcels</div><div class="kpi-val">${assignedActive.length}</div></div>
        <div class="kpi-box"><div class="kpi-label">Unpaid Cycle Drops</div><div class="kpi-val">${pay.monthlyDeliveries}</div></div>
        <div class="kpi-box"><div class="kpi-label">Cycle Tips (100%)</div><div class="kpi-val" style="color:var(--open-text);">${formatRs(pay.tipsTotal)}</div></div>
        <div class="kpi-box"><div class="kpi-label">Payable Now</div><div class="kpi-val" style="color:var(--crimson);">${formatRs(pay.totalPayout)}</div></div>
      </div>

      <!-- CURRENT UNPAID SALARY & COMMISSION JOURNEY -->
      <div class="payroll-cycle-box" style="margin-bottom:16px;">
        <div class="payroll-cycle-head">
          <span class="payroll-cycle-tag">
            <i class="fa-solid fa-calendar-check"></i> Current Unpaid Cycle • Since ${formatShortDate(pay.cycleStartIso)} (${pay.cycleDays}d)
          </span>
          <span class="payroll-last-paid">
            ${pay.lastPaidAt
              ? `Last Paid: ${formatShortDate(pay.lastPaidAt)} (${formatRs(pay.lastPaidAmount)})`
              : 'Not paid yet — counting all deliveries until settled'}
          </span>
        </div>

        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
          <strong style="font-size:0.84rem;"><i class="fa-solid fa-award" style="color:var(--crimson);"></i> Cycle Sales &amp; ${pay.commissionRate}% Target Bonus</strong>
          <span style="font-size:0.78rem; font-weight:700; color:${pay.targetMet ? 'var(--open-text)' : 'var(--text-secondary)'};">
            ${formatRs(pay.monthlySales)} / ${formatRs(pay.targetSales)} (${pay.progressPct}%)
          </span>
        </div>
        <div style="height:8px; background:var(--border); border-radius:99px; overflow:hidden; margin-bottom:10px;">
          <div style="height:100%; width:${pay.progressPct}%; background:${pay.targetMet ? 'var(--open)' : 'var(--crimson)'}; transition:width 0.3s ease;"></div>
        </div>

        <div class="payroll-breakdown-grid">
          ${pay.baseSalary > 0 ? `
            <div class="payroll-metric">
              <span>Base Salary</span>
              <strong>${formatRs(pay.baseSalary)}</strong>
            </div>
          ` : ''}
          ${(pay.payType === 'commission' || pay.dropPay > 0) ? `
            <div class="payroll-metric">
              <span>Drop Pay (${pay.monthlyDeliveries} × Rs. ${pay.perDeliveryRate})</span>
              <strong>${formatRs(pay.dropPay)}</strong>
            </div>
          ` : ''}
          <div class="payroll-metric">
            <span>${pay.commissionRate}% Bonus</span>
            <strong style="color:${pay.targetMet ? 'var(--open-text)' : 'var(--text-muted)'};">
              ${pay.targetMet ? `${formatRs(pay.commissionBonus)} Unlocked` : `${formatRs(remainingSales)} left`}
            </strong>
          </div>
          <div class="payroll-metric">
            <span>Tips (100%)</span>
            <strong style="color:var(--open-text);">${formatRs(pay.tipsTotal)}</strong>
          </div>
          <div class="payroll-metric highlight">
            <span>Total Payable</span>
            <strong>${formatRs(pay.totalPayout)}</strong>
          </div>
        </div>

        <div style="font-size:0.74rem; color:var(--text-muted); margin-top:8px;">
          <i class="fa-solid fa-circle-info"></i> Your deliveries and earnings keep counting continuously until the Owner marks you <strong>Paid</strong>, then a fresh cycle starts from 0.
        </div>
      </div>

      <div class="tabs-bar">
        <button class="tab-btn ${riderTab === 'parcels' ? 'active' : ''}" onclick="setRiderTab('parcels')"><i class="fa-solid fa-box-open"></i> Assigned (${assignedActive.length})</button>
        <button class="tab-btn ${riderTab === 'self_order' ? 'active' : ''}" onclick="setRiderTab('self_order')"><i class="fa-solid fa-utensils"></i> Self Order</button>
        <button class="tab-btn ${riderTab === 'completed' ? 'active' : ''}" onclick="setRiderTab('completed')"><i class="fa-solid fa-circle-check"></i> Completed (${assignedDone.length})</button>
        <button class="tab-btn ${riderTab === 'payouts' ? 'active' : ''}" onclick="setRiderTab('payouts')"><i class="fa-solid fa-wallet"></i> Payouts (${riderPayouts.length})</button>
      </div>

      <div id="riderTabBody"></div>
    </div>
  `;

  renderRiderTabBody(assignedActive, assignedDone);
}

function setRiderTab(tab) {
  riderTab = tab;
  renderRiderPortal();
}

function renderRiderTabBody(assignedActive, assignedDone) {
  const body = document.getElementById('riderTabBody');
  if (!body) return;

  if (riderTab === 'parcels') {
    if (assignedActive.length === 0) {
      body.innerHTML = `<div class="empty-state"><i class="fa-solid fa-motorcycle"></i>No active parcels assigned right now.</div>`;
      return;
    }

    body.innerHTML = assignedActive.map(o => `
      <div class="order-card">
        <div class="order-head">
          <div>
            <strong style="color:var(--crimson);">${escapeHtml(o.order_code)}</strong>
            <span class="status-pill status-${o.status}" style="margin-left:6px;">${o.status.replace(/_/g, ' ')}</span>
            ${o.delivery_ride_type ? `<span class="origin-tag" style="margin-left:6px;">${o.delivery_ride_type === 'short' ? 'Short Ride' : o.delivery_ride_type === 'pickup' ? 'Pickup' : 'Long Ride'}</span>` : ''}
            ${Number(o.rider_tip || 0) > 0 ? `<span class="offer-pill" style="margin-left:6px;"><i class="fa-solid fa-heart"></i> Tip ${formatRs(o.rider_tip)}</span>` : ''}
          </div>
          <strong style="font-size:0.84rem; color:${o.payment_paid ? 'var(--open-text)' : 'var(--amber)'};">
            ${o.payment_paid ? `PAID (${escapeHtml(o.payment_detail)})` : `COLLECT ${formatRs(o.total)} COD`}
          </strong>
        </div>

        <div class="meta-grid">
          <div>
            <i class="fa-regular fa-user" style="color:var(--crimson);"></i> <strong>${escapeHtml(o.customer_name)}</strong><br/>
            <i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> <strong>${escapeHtml(o.location_address)}</strong>
          </div>
          <div>${(o.items || []).map(i => `${i.qty}× ${escapeHtml(i.name)}`).join(', ')}</div>
        </div>

        ${(o.landmark || o.location_note) ? `
          <div class="note-box">
            <strong>Additional Location Details:</strong> ${escapeHtml(o.landmark || '')} ${o.location_note ? `— ${escapeHtml(o.location_note)}` : ''}
          </div>
        ` : ''}

        <div style="display:flex; flex-wrap:wrap; gap:8px; padding-top:8px; border-top:1px solid var(--border);">
          <a href="tel:${escapeHtml(o.customer_phone)}" class="btn btn-ghost btn-sm"><i class="fa-solid fa-phone"></i> Call Customer</a>
          <a href="https://www.google.com/maps?q=${o.lat},${o.lng}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">
            <i class="fa-solid fa-map-location-dot"></i> Navigate GPS
          </a>
          ${o.status !== 'out_for_delivery'
            ? `<button class="btn btn-primary btn-sm" onclick="riderUpdateStatus('${o.id}', 'out_for_delivery')"><i class="fa-solid fa-route"></i> Picked Up &amp; Start Delivery</button>`
            : `<button class="btn btn-success btn-sm" onclick="riderUpdateStatus('${o.id}', 'delivered')"><i class="fa-solid fa-circle-check"></i> Mark Delivered</button>`
          }
        </div>
      </div>
    `).join('');
  } else if (riderTab === 'self_order') {
    const subtotal = calcRiderSelfTotal();
    body.innerHTML = `
      <form onsubmit="submitRiderSelfOrder(event)" class="form-grid">
        <div class="note-box">
          <strong>Rider Self Order:</strong> Order food or drinks for yourself directly from the Rider Portal.
        </div>

        <div>
          <label class="form-label" style="margin-bottom:8px;">Select Items (Total: <strong id="riderSelfTotalLabel" style="color:var(--crimson);">${formatRs(subtotal)}</strong>)</label>
          <div class="mini-menu-grid">
            ${menuItems.map(m => {
              const q = riderSelfCart[m.id] || 0;
              const eff = getEffectivePrice(m);
              return `
                <div class="mini-item">
                  <div style="font-size:0.82rem;">
                    <strong>${escapeHtml(m.name)}</strong>
                    <div style="font-size:0.74rem; color:var(--amber);">${formatRs(eff)}${eff < m.price ? ` <span class="price-old">${formatRs(m.price)}</span>` : ''}</div>
                  </div>
                  <div class="qty-control">
                    <button type="button" class="qty-btn" onclick="updateRiderSelfCart('${m.id}', -1)"><i class="fa-solid fa-minus"></i></button>
                    <span class="qty-val" id="riderSelfQty_${m.id}">${q}</span>
                    <button type="button" class="qty-btn" onclick="updateRiderSelfCart('${m.id}', 1)"><i class="fa-solid fa-plus"></i></button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <div class="form-grid two-col">
          <div class="form-group">
            <label class="form-label">Name <span class="req">*</span></label>
            <input type="text" id="riderSelfName" class="form-input" value="${escapeHtml(riderProfile.full_name)} (Rider)" required />
          </div>
          <div class="form-group">
            <label class="form-label">Phone Number <span class="req">*</span></label>
            <input type="tel" id="riderSelfPhone" class="form-input" value="${escapeHtml(riderProfile.phone)}" required />
          </div>
        </div>

        <div class="form-grid two-col">
          <div class="form-group">
            <label class="form-label">Pickup / Delivery Location <span class="req">*</span></label>
            <input type="text" id="riderSelfAddress" class="form-input" value="Rider Counter • ${escapeHtml(riderProfile.zone)}" required />
          </div>
          <div class="form-group">
            <label class="form-label">Additional Details / Note</label>
            <input type="text" id="riderSelfNote" class="form-input" placeholder="Extra instructions" />
          </div>
        </div>

        <div class="form-group">
          <label class="form-label">Payment Method</label>
          <select id="riderSelfPay" class="form-select">
            <option value="rider_deduct">Rider Staff Account</option>
            <option value="esewa">eSewa</option>
            <option value="khalti">Khalti</option>
            <option value="mobile_bank">Fonepay (Any Mobile Banking)</option>
            <option value="cod">Cash</option>
          </select>
        </div>

        <button type="submit" id="riderSelfSubmitBtn" class="btn btn-primary btn-block">
          Place Rider Self Order (${formatRs(subtotal)})
        </button>
      </form>
    `;
  } else if (riderTab === 'completed') {
    if (assignedDone.length === 0) {
      body.innerHTML = `<div class="empty-state"><i class="fa-solid fa-circle-check"></i>No completed deliveries yet.</div>`;
      return;
    }
    body.innerHTML = assignedDone.map(o => {
      const tags = Array.isArray(o.review_tags) ? o.review_tags : [];
      return `
        <div class="order-card">
          <div class="order-head">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <strong>${escapeHtml(o.order_code)} • ${escapeHtml(o.customer_name)}</strong>
              ${o.settled_payout_id
                ? `<span class="origin-tag" style="background:var(--open-bg); color:var(--open-text); border-color:transparent;"><i class="fa-solid fa-check"></i> Paid</span>`
                : `<span class="origin-tag"><i class="fa-regular fa-clock"></i> Current Cycle</span>`
              }
            </div>
            <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
              ${Number(o.rider_tip || 0) > 0 ? `<span class="offer-pill">Tip ${formatRs(o.rider_tip)}</span>` : ''}
              <span class="status-pill status-delivered">Delivered • ${formatRs(o.total)}</span>
            </div>
          </div>
          <div style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(o.location_address)} • ${formatOrderTime(o.created_at)}</div>
          ${o.review_rating ? `
            <div class="order-review-summary">
              <div class="order-review-summary-top">
                ${renderReviewStarsHtml(o.review_rating)}
                <span class="review-score-text">${Number(o.review_rating)}/5 Customer Review</span>
              </div>
              ${tags.length ? `<div class="review-tags-row">${tags.map(t => `<span class="review-tag-pill">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
              ${o.review_note ? `<p class="review-note-quote">“${escapeHtml(o.review_note)}”</p>` : ''}
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
  } else if (riderTab === 'payouts') {
    if (riderPayouts.length === 0) {
      body.innerHTML = `<div class="empty-state"><i class="fa-solid fa-wallet"></i>No settled payouts yet. Your current cycle earnings will appear here once marked Paid by the Owner.</div>`;
      return;
    }
    body.innerHTML = riderPayouts.map(p => `
      <div class="order-card">
        <div class="order-head">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong style="font-size:0.96rem; color:var(--open-text);">${formatRs(p.total_paid)}</strong>
            <span class="status-pill status-delivered"><i class="fa-solid fa-circle-check"></i> PAID</span>
            <span class="origin-tag">${p.deliveries_count} drops</span>
          </div>
          <span style="font-size:0.76rem; color:var(--text-muted);">${formatOrderTime(p.paid_at)}</span>
        </div>
        <div style="font-size:0.78rem; color:var(--text-secondary); margin-top:4px;">
          Cycle: <strong>${formatShortDate(p.cycle_start)}</strong> – <strong>${formatShortDate(p.cycle_end)}</strong> • Sales: <strong>${formatRs(p.cycle_sales)}</strong>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:10px; font-size:0.75rem; color:var(--text-muted); margin-top:6px;">
          ${Number(p.base_salary || 0) > 0 ? `<span>Base: <strong>${formatRs(p.base_salary)}</strong></span>` : ''}
          ${Number(p.drop_pay || 0) > 0 ? `<span>Drop Pay: <strong>${formatRs(p.drop_pay)}</strong></span>` : ''}
          ${Number(p.commission_bonus || 0) > 0 ? `<span>Bonus: <strong>${formatRs(p.commission_bonus)}</strong></span>` : ''}
          ${Number(p.tips_total || 0) > 0 ? `<span>Tips: <strong>${formatRs(p.tips_total)}</strong></span>` : ''}
        </div>
        ${p.note ? `<div class="note-box" style="margin-top:8px;"><strong>Owner Note:</strong> ${escapeHtml(p.note)}</div>` : ''}
      </div>
    `).join('');
  }
}

async function toggleMyOnline() {
  if (!riderProfile) return;
  const next = !riderProfile.is_online;
  const { error } = await sb.from('riders').update({ is_online: next }).eq('id', riderProfile.id);
  if (error) return showToast(error.message, 'error');
  riderProfile.is_online = next;
  renderRiderPortal();
}

async function riderUpdateStatus(orderId, newStatus) {
  const patch = { status: newStatus, updated_at: new Date().toISOString() };
  if (newStatus === 'out_for_delivery') patch.eta = '10–15 mins';
  if (newStatus === 'delivered') { patch.eta = 'Delivered'; patch.payment_paid = true; patch.payment_status = 'verified'; }

  const { error } = await sb.from('orders').update(patch).eq('id', orderId);
  if (error) return showToast(error.message, 'error');

  if (newStatus === 'delivered') {
    await callKhanteApi({ action: 'award_order_reward_points', order_id: orderId }).catch(() => {});
  }
  await loadRiderData();
  renderRiderPortal();
  showToast(`Parcel updated to ${newStatus.replace(/_/g, ' ')}`, 'success');
}

function calcRiderSelfTotal() {
  return Object.entries(riderSelfCart).reduce((s, [id, qty]) => {
    const m = menuItems.find(x => x.id === id);
    return s + (m ? getEffectivePrice(m) * qty : 0);
  }, 0);
}

function updateRiderSelfCart(itemId, delta) {
  const next = Math.max(0, (riderSelfCart[itemId] || 0) + delta);
  if (next <= 0) delete riderSelfCart[itemId];
  else riderSelfCart[itemId] = next;

  const qEl = document.getElementById(`riderSelfQty_${itemId}`);
  if (qEl) qEl.textContent = next;
  const total = calcRiderSelfTotal();
  const lEl = document.getElementById('riderSelfTotalLabel');
  if (lEl) lEl.textContent = formatRs(total);
  const bEl = document.getElementById('riderSelfSubmitBtn');
  if (bEl) bEl.textContent = `Place Rider Self Order (${formatRs(total)})`;
}

async function submitRiderSelfOrder(e) {
  e.preventDefault();
  const entries = Object.entries(riderSelfCart);
  if (entries.length === 0) return showToast('Select at least 1 item.', 'error');

  const items = entries.map(([id, qty]) => {
    const m = menuItems.find(x => x.id === id);
    return { id: m.id, name: m.name, price: getEffectivePrice(m), qty };
  });
  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  const payMethod = document.getElementById('riderSelfPay').value;
  const orderCode = await kpGenerateOrderCode();

  const { error } = await sb.from('orders').insert({
    order_code: orderCode,
    user_id: currentUser.id,
    source: 'rider_self',
    placed_by_label: 'Rider Self Order',
    customer_name: document.getElementById('riderSelfName').value.trim(),
    customer_phone: riderProfile.phone,
    is_guest: false,
    location_address: document.getElementById('riderSelfAddress').value.trim(),
    lat: 27.7172,
    lng: 85.3240,
    landmark: '',
    location_note: document.getElementById('riderSelfNote').value.trim(),
    payment_method: payMethod,
    payment_detail: paymentLabel(payMethod),
    payment_paid: payMethod !== 'cod',
    items,
    subtotal,
    delivery_fee: 0,
    discount: 0,
    total: subtotal,
    status: 'assigned',
    rider_id: riderProfile.id,
    eta: '20 mins',
    is_preorder: false
  });

  if (error) return showToast(error.message, 'error');
  riderSelfCart = {};
  riderTab = 'parcels';
  await loadRiderData();
  renderRiderPortal();
  showToast(`Rider Self Order ${orderCode} placed!`, 'success');
}

document.addEventListener('DOMContentLoaded', async () => {
  const { data: { session } } = await sb.auth.getSession();
  await initRiderAuth(session);
  sb.auth.onAuthStateChange((_ev, sess) => {
    initRiderAuth(sess);
  });
});
