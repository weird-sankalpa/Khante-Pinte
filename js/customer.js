/* ==========================================================================
   KHANTE PINTE — Production Customer Storefront (index.html + Supabase)
   Real Google Auth & Email OTP, Real Leaflet/OSM GPS Maps, Rs. 150 Delivery,
   Live Supabase Order Tracking & Realtime Updates
   ========================================================================== */

const MENU_CACHE_KEY = 'kp_cached_menu_v2';
const SETTINGS_CACHE_KEY = 'kp_cached_settings_v1';

let menuItems = loadLocalJson(MENU_CACHE_KEY, []);
let storeSettings = loadLocalJson(SETTINGS_CACHE_KEY, {
  hours_override: 'auto',
  delivery_fee: 150,
  short_delivery_fee: 50,
  long_delivery_fee: 150,
  short_ride_km: 3,
  kitchen_lat: 26.5294,
  kitchen_lng: 87.2799
});
let publicGateways = [];
let currentUser = null;
let currentProfile = null;
let userOrders = [];
let savedAddresses = [];
let selectedCheckoutAddressId = null;
let accountTab = 'orders'; // 'orders' | 'addresses'
let pendingAvatarDataUrl = undefined;
let editingAddressId = null;
let addressModalFromCheckout = false;

let cart = loadLocalJson(LOCAL_KEYS.CART, []);
let recentOrderCodes = loadLocalJson(LOCAL_KEYS.RECENT_ORDERS, []);

let currentView = 'menu';
let activeCategory = 'all';
let activeDiet = 'all';
let appliedVoucher = null;
let selectedTip = 0;
let selectedPayment = 'esewa';
let authFromCheckout = false;
let authTabMode = 'signin';
let pendingOtpEmail = '';

// High-accuracy Leaflet checkout map state (auto-locks to user's own GPS first — never random)
let coMap = null;
let coMarker = null;
let coKitchenMarker = null;
let coRouteLine = null;
let coAccuracyCircle = null;
let coStreetLayer = null;
let coSatLayer = null;
let coMapIsSat = false;
let coSelectedLat = null;
let coSelectedLng = null;
let coSelectedAccuracy = null;
let coGpsWatchId = null;
let coGpsTimeoutId = null;
const LAST_GPS_KEY = 'kp_last_confirmed_gps_v1';

// Real Leaflet track-order map state
let trackMap = null;
let trackMarker = null;
let trackedOrder = null;
let trackedRider = null;
let trackPollTimer = null;
let trackEditMap = null;
let trackEditMarker = null;
let trackEditLat = null;
let trackEditLng = null;

// Saved Address modal Leaflet map state
let accMap = null;
let accMarker = null;
let accAccuracyCircle = null;
let accStreetLayer = null;
let accSatLayer = null;
let accMapIsSat = false;
let accSelectedLat = null;
let accSelectedLng = null;
let accGpsWatchId = null;
let accGpsTimeoutId = null;

/* ==========================================================================
   1. INITIAL DATA LOAD & REALTIME SUBSCRIPTIONS
   ========================================================================== */
async function loadMenuAndSettings() {
  // Render cached menu & hours IMMEDIATELY (<10ms) before network completes
  updateClockUI();
  if (menuItems.length > 0) {
    renderMenu();
    updateCartBadges();
  }

  try {
    const [menuRes, cfgRes, gwRes] = await Promise.all([
      sb.from('menu_items').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: false }),
      sb.from('store_settings').select('*').eq('id', 1).maybeSingle(),
      callKhanteApi({ action: 'get_public_payment_methods' }).catch(() => ({ gateways: [] }))
    ]);

    if (menuRes.data) {
      menuItems = menuRes.data;
      saveLocalJson(MENU_CACHE_KEY, menuItems);
    }
    if (cfgRes.data) {
      storeSettings = cfgRes.data;
      saveLocalJson(SETTINGS_CACHE_KEY, storeSettings);
    }
    if (gwRes && Array.isArray(gwRes.gateways)) {
      publicGateways = gwRes.gateways;
    }
  } catch (err) {
    if (menuItems.length === 0) showToast('Could not load menu from server.', 'error');
  }
  updateClockUI();
  renderMenu();
  updateCartBadges();
}

async function loadCurrentUserOrders() {
  if (!currentUser) {
    userOrders = [];
    return;
  }
  const { data } = await sb
    .from('orders')
    .select('*')
    .eq('user_id', currentUser.id)
    .order('created_at', { ascending: false })
    .limit(20);
  userOrders = data || [];
}

function setupRealtime() {
  sb.channel('kp_customer_realtime')
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'store_settings' }, (payload) => {
      if (payload.new) {
        storeSettings = payload.new;
        saveLocalJson(SETTINGS_CACHE_KEY, storeSettings);
        updateClockUI();
        if (document.getElementById('cartModal')?.classList.contains('open')) updateCartSummaryOnly();
      }
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'menu_items' }, async () => {
      const { data } = await sb.from('menu_items').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: false });
      if (data) {
        menuItems = data;
        saveLocalJson(MENU_CACHE_KEY, menuItems);
        renderMenu();
        updateCartBadges();
      }
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, async () => {
      if (currentUser) await loadCurrentUserOrders();
      if (currentView === 'track' && trackedOrder) {
        await fetchTrackedOrder(trackedOrder.order_code, true);
      }
      if (currentView === 'account') renderAccountView();
    })
    .subscribe();
}

function updateClockUI() {
  const npt = getNepalTimeParts(storeSettings.hours_override || 'auto');
  const badge = document.getElementById('heroStatusBadge');
  const dot = document.getElementById('heroStatusDot');
  const text = document.getElementById('heroStatusText');
  const countdown = document.getElementById('heroCountdown');
  const closedNotice = document.getElementById('cartClosedNotice');

  if (npt.effectiveOpen) {
    if (badge) badge.classList.add('is-open');
    if (dot) dot.className = 'status-dot open';
    if (text) text.textContent = `OPEN NOW${npt.overrideNote} • Until 3:00 AM NPT`;
    if (countdown) countdown.textContent = npt.isScheduleOpen ? `Closes in ${npt.countdownStr}` : 'Open by store schedule';
    if (closedNotice) closedNotice.classList.add('hidden');
  } else {
    if (badge) badge.classList.remove('is-open');
    if (dot) dot.className = 'status-dot';
    if (text) text.textContent = `CLOSED${npt.overrideNote} • Opens 9:00 PM NPT`;
    if (countdown) countdown.textContent = `Opens in ${npt.countdownStr}`;
    if (closedNotice) closedNotice.classList.remove('hidden');
  }
}

/* ==========================================================================
   2. REAL SUPABASE AUTH (Google OAuth + Real Email OTP, Zero Fake Accounts)
   ========================================================================== */
async function handleAuthSessionChange(session) {
  currentUser = session?.user || null;
  syncThemeForSession(currentUser);
  if (currentUser) {
    const { data } = await sb.from('profiles').select('*').eq('id', currentUser.id).maybeSingle();
    currentProfile = data || null;
    loadSavedAddressesForUser();
    await loadCurrentUserOrders();
  } else {
    currentProfile = null;
    userOrders = [];
    savedAddresses = [];
    selectedCheckoutAddressId = null;
    pendingAvatarDataUrl = undefined;
    editingAddressId = null;
    addressModalFromCheckout = false;
  }

  updateAuthUI();
  if (currentView === 'account') renderAccountView();
  if (currentView === 'track') renderRecentTrackChips();
  if (document.getElementById('cartModal').classList.contains('open')) renderCartModal();
}

function getSavedAddressesStorageKey(userId) {
  return `kp_saved_addresses_v1_${userId}`;
}

function normalizeSavedAddresses(list) {
  if (!Array.isArray(list)) return [];
  const kLat = Number(storeSettings.kitchen_lat ?? 26.5294);
  const kLng = Number(storeSettings.kitchen_lng ?? 87.2799);
  const seen = new Set();
  const cleaned = [];
  for (const raw of list) {
    if (!raw || !raw.address) continue;
    const id = String(raw.id || `addr_${cleaned.length}_${Date.now()}`);
    if (seen.has(id)) continue;
    seen.add(id);
    const lat = Number(raw.lat);
    const lng = Number(raw.lng);
    cleaned.push({
      id,
      label: String(raw.label || 'Saved').trim() || 'Saved',
      address: String(raw.address).trim(),
      lat: Number.isFinite(lat) ? Number(lat.toFixed(6)) : kLat,
      lng: Number.isFinite(lng) ? Number(lng.toFixed(6)) : kLng,
      landmark: String(raw.landmark || '').trim(),
      location_note: String(raw.location_note || '').trim(),
      is_default: !!raw.is_default
    });
  }
  if (cleaned.length > 0 && !cleaned.some(a => a.is_default)) {
    cleaned[0].is_default = true;
  }
  return cleaned;
}

function loadSavedAddressesForUser() {
  if (!currentUser) {
    savedAddresses = [];
    return;
  }
  const fromProfile = currentProfile?.saved_addresses;
  const fromMeta = currentUser.user_metadata?.saved_addresses;
  const fromLocal = loadLocalJson(getSavedAddressesStorageKey(currentUser.id), []);

  const source = (Array.isArray(fromProfile) && fromProfile.length > 0)
    ? fromProfile
    : (Array.isArray(fromMeta) && fromMeta.length > 0)
      ? fromMeta
      : fromLocal;

  savedAddresses = normalizeSavedAddresses(source);
  saveLocalJson(getSavedAddressesStorageKey(currentUser.id), savedAddresses);
}

async function persistCustomerProfileAndAddresses({ full_name, phone, avatar_url, saved_addresses }) {
  if (!currentUser) throw new Error('Sign in required.');

  const nextName = full_name !== undefined
    ? full_name
    : (currentProfile?.full_name || currentUser.user_metadata?.full_name || '');
  const nextPhone = phone !== undefined
    ? phone
    : (currentProfile?.phone || currentUser.user_metadata?.phone || '');
  const nextAvatar = avatar_url !== undefined
    ? avatar_url
    : getUserAvatarUrl();
  const nextAddresses = saved_addresses !== undefined
    ? normalizeSavedAddresses(saved_addresses)
    : savedAddresses;

  saveLocalJson(getSavedAddressesStorageKey(currentUser.id), nextAddresses);

  // Persist in Supabase Auth metadata so it syncs across devices immediately
  const { data: authData, error: authErr } = await sb.auth.updateUser({
    data: {
      full_name: nextName,
      phone: nextPhone,
      avatar_url: nextAvatar,
      saved_addresses: nextAddresses
    }
  });
  if (authErr) throw authErr;
  if (authData?.user) currentUser = authData.user;

  // Also sync to public.profiles (gracefully handle if optional columns aren't migrated yet)
  const fullPayload = {
    id: currentUser.id,
    full_name: nextName,
    phone: nextPhone,
    avatar_url: nextAvatar,
    saved_addresses: nextAddresses,
    updated_at: new Date().toISOString()
  };
  let { data: profData, error: profErr } = await sb
    .from('profiles')
    .upsert(fullPayload, { onConflict: 'id' })
    .select()
    .maybeSingle();

  if (profErr && (profErr.message?.includes('saved_addresses') || profErr.message?.includes('avatar_url') || profErr.message?.includes('updated_at'))) {
    const basicRes = await sb
      .from('profiles')
      .upsert({ id: currentUser.id, full_name: nextName, phone: nextPhone }, { onConflict: 'id' })
      .select()
      .maybeSingle();
    profData = basicRes.data;
    profErr = basicRes.error;
  }

  currentProfile = profData || {
    ...(currentProfile || {}),
    id: currentUser.id,
    full_name: nextName,
    phone: nextPhone,
    avatar_url: nextAvatar,
    saved_addresses: nextAddresses
  };
  savedAddresses = nextAddresses;
}

function getUserAvatarUrl() {
  if (!currentUser) return '';
  if (currentProfile && currentProfile.avatar_url !== undefined) {
    return currentProfile.avatar_url || '';
  }
  return currentUser.user_metadata?.avatar_url || currentUser.user_metadata?.picture || '';
}

function renderAvatarContent(avatarUrl, displayName) {
  if (avatarUrl) {
    return `<img src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(displayName || 'Profile')}" />`;
  }
  return escapeHtml(getInitials(displayName));
}

function addressIconClass(label) {
  const l = String(label || '').toLowerCase();
  if (l.includes('work') || l.includes('office')) return 'fa-briefcase';
  if (l.includes('hostel') || l.includes('room')) return 'fa-bed';
  if (l.includes('home')) return 'fa-house';
  return 'fa-location-dot';
}

function updateAuthUI() {
  const heroAuthBtn = document.getElementById('heroAuthBtn');
  const hThemeBtn = document.getElementById('headerThemeBtn');
  const dIcon = document.getElementById('desktopAuthIcon');
  const dText = document.getElementById('desktopAuthText');
  const hIcon = document.getElementById('headerUserIcon');
  const hAvatar = document.getElementById('headerUserAvatar');
  const hLabel = document.getElementById('headerUserLabel');
  const mIcon = document.getElementById('mobileAuthIcon');
  const mLabel = document.getElementById('mobileAuthLabel');
  const fIcon = document.getElementById('footerAuthIcon');
  const fText = document.getElementById('footerAuthText');

  if (currentUser) {
    const displayName =
      currentProfile?.full_name ||
      currentUser.user_metadata?.full_name ||
      currentUser.user_metadata?.name ||
      (currentUser.email ? currentUser.email.split('@')[0] : 'Account');
    const first = displayName.split(' ')[0];
    const avatarUrl = getUserAvatarUrl();

    // Hide Login/Sign Up button in middle hero card near Track Order once logged in!
    if (heroAuthBtn) heroAuthBtn.classList.add('hidden');

    if (dIcon) dIcon.className = 'fa-regular fa-user';
    if (dText) dText.textContent = first;
    if (hAvatar && hIcon) {
      if (avatarUrl) {
        hAvatar.src = avatarUrl;
        hAvatar.classList.remove('hidden');
        hIcon.classList.add('hidden');
      } else {
        hAvatar.classList.add('hidden');
        hIcon.classList.remove('hidden');
        hIcon.className = 'fa-solid fa-user-check';
      }
    }
    if (hLabel) hLabel.textContent = first;
    if (mIcon) mIcon.className = 'fa-regular fa-user';
    if (mLabel) mLabel.textContent = 'Account';
    if (fIcon) fIcon.className = 'fa-regular fa-user';
    if (fText) fText.textContent = 'My Account';
    if (hThemeBtn) hThemeBtn.classList.remove('hidden');
    updateThemeSwitcherButtons(currentThemePref);
  } else {
    if (heroAuthBtn) heroAuthBtn.classList.remove('hidden');
    if (hThemeBtn) hThemeBtn.classList.add('hidden');

    if (dIcon) dIcon.className = 'fa-solid fa-right-to-bracket';
    if (dText) dText.textContent = 'Login / Sign Up';
    if (hAvatar) hAvatar.classList.add('hidden');
    if (hIcon) {
      hIcon.classList.remove('hidden');
      hIcon.className = 'fa-regular fa-user';
    }
    if (hLabel) hLabel.textContent = 'Login';
    if (mIcon) mIcon.className = 'fa-solid fa-right-to-bracket';
    if (mLabel) mLabel.textContent = 'Login';
    if (fIcon) fIcon.className = 'fa-solid fa-right-to-bracket';
    if (fText) fText.textContent = 'Login / Sign Up';
  }
}

function openAuthModal(fromCheckout = false) {
  authFromCheckout = fromCheckout;
  setAuthTabMode('signin');
  toggleCustomerOtpMode(false);
  openModal('authModal');
}

function setAuthTabMode(mode) {
  authTabMode = mode;
  const isSignUp = mode === 'signup';
  document.getElementById('tabAuthSignIn')?.classList.toggle('active', !isSignUp);
  document.getElementById('tabAuthSignUp')?.classList.toggle('active', isSignUp);
  document.getElementById('authNameFieldGroup')?.classList.toggle('hidden', !isSignUp);
  document.getElementById('authPhoneFieldGroup')?.classList.toggle('hidden', !isSignUp);
  const titleEl = document.getElementById('authModalTitle');
  if (titleEl) {
    titleEl.innerHTML = isSignUp
      ? '<i class="fa-solid fa-user-plus"></i> CREATE ACCOUNT'
      : '<i class="fa-solid fa-user-circle"></i> SIGN IN';
  }
  const gText = document.getElementById('googleAuthBtnText');
  if (gText) gText.textContent = isSignUp ? 'Sign up with Google' : 'Sign in with Google';
  const btn = document.getElementById('authPassSubmitBtn');
  if (btn && !btn.disabled) {
    btn.innerHTML = isSignUp
      ? '<i class="fa-solid fa-user-plus"></i> Create Account'
      : '<i class="fa-solid fa-right-to-bracket"></i> Sign In';
  }
}

function toggleCustomerOtpMode(useOtp) {
  pendingOtpEmail = '';
  document.getElementById('emailPasswordForm')?.classList.toggle('hidden', useOtp);
  document.getElementById('emailOtpRequestForm')?.classList.toggle('hidden', !useOtp);
  document.getElementById('emailOtpVerifyForm')?.classList.add('hidden');
}

function resetOtpForm() {
  pendingOtpEmail = '';
  document.getElementById('emailOtpRequestForm')?.classList.remove('hidden');
  document.getElementById('emailOtpVerifyForm')?.classList.add('hidden');
}

async function signInWithRealGoogle() {
  await startGoogleOAuth('authEmailInput');
}

async function submitEmailPasswordAuth(e) {
  e.preventDefault();
  const fullName = (document.getElementById('authFullName')?.value || '').trim();
  const phone = (document.getElementById('authPhoneSignup')?.value || '').trim();
  const email = document.getElementById('authEmailInput').value.trim().toLowerCase();
  const password = document.getElementById('authPasswordInput').value;

  if (!isValidRealEmail(email)) return showToast('Please enter a valid email address.', 'error');
  if (password.length < 6) return showToast('Password must be at least 6 characters.', 'error');
  if (authTabMode === 'signup' && !fullName) return showToast('Please enter your full name.', 'error');

  const btn = document.getElementById('authPassSubmitBtn');
  btn.disabled = true;
  btn.innerHTML = authTabMode === 'signup'
    ? '<span class="spinner-inline"></span> Creating Account...'
    : '<span class="spinner-inline"></span> Signing In...';

  try {
    if (authTabMode === 'signup') {
      await callKhanteApi({
        action: 'register_customer',
        full_name: fullName,
        email,
        phone,
        password
      });
    }

    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;

    closeModal('authModal');
    showToast(authTabMode === 'signup' ? 'Account created & signed in.' : 'Signed in successfully.', 'success');
    if (authFromCheckout && cart.length > 0) openCartModal();
  } catch (err) {
    showToast(err.message || 'Authentication failed.', 'error');
  } finally {
    btn.disabled = false;
    setAuthTabMode(authTabMode);
  }
}

async function sendRealEmailOtp(e) {
  e.preventDefault();
  const email = document.getElementById('authOtpEmailInput').value.trim().toLowerCase();
  if (!isValidRealEmail(email)) return showToast('Please enter a valid email address.', 'error');

  const btn = document.getElementById('sendOtpBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-inline"></span> Sending OTP...';

  try {
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    if (error) throw error;

    pendingOtpEmail = email;
    document.getElementById('otpTargetEmail').textContent = email;
    document.getElementById('emailOtpRequestForm').classList.add('hidden');
    document.getElementById('emailOtpVerifyForm').classList.remove('hidden');
    showToast(`OTP sent to ${email}. Check your inbox.`, 'success');
  } catch (err) {
    const msg = String(err.message || '');
    if (msg.toLowerCase().includes('rate limit')) {
      showToast('Email OTP limit reached for this hour. Use Email & Password to Sign In or Sign Up instantly.', 'info');
      toggleCustomerOtpMode(false);
    } else {
      showToast(msg || 'Could not send OTP.', 'error');
    }
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Send OTP';
  }
}

async function verifyRealEmailOtp(e) {
  e.preventDefault();
  const token = document.getElementById('authOtpToken').value.trim();
  if (!pendingOtpEmail || token.length < 6) {
    return showToast('Enter the 6-digit OTP code from your email.', 'error');
  }

  const btn = document.getElementById('verifyOtpBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-inline"></span> Verifying...';

  try {
    let { data, error } = await sb.auth.verifyOtp({ email: pendingOtpEmail, token, type: 'email' });
    if (error) {
      const retry = await sb.auth.verifyOtp({ email: pendingOtpEmail, token, type: 'signup' });
      data = retry.data;
      error = retry.error;
    }
    if (error || !data?.user) throw error || new Error('Invalid or expired OTP.');

    closeModal('authModal');
    showToast('Signed in successfully.', 'success');
    if (authFromCheckout && cart.length > 0) openCartModal();
  } catch (err) {
    showToast(err.message || 'Invalid or expired OTP.', 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-check"></i> Verify &amp; Continue';
  }
}

function continueAsGuest() {
  closeModal('authModal');
  showToast('Continuing as Guest.', 'info');
  if (cart.length > 0 && !document.getElementById('cartModal').classList.contains('open')) {
    openCartModal();
  }
}

async function logoutCustomer() {
  await sb.auth.signOut();
  showToast('Signed out.', 'info');
  switchCustomerView('menu');
}

/* ==========================================================================
   3. NAVIGATION
   ========================================================================== */
function switchCustomerView(view) {
  currentView = view;
  document.querySelectorAll('.view-section').forEach(s => s.classList.remove('active'));
  const el = document.getElementById(`view-${view}`);
  if (el) el.classList.add('active');

  document.querySelectorAll('.nav-link, .bnav-btn').forEach(btn => {
    if (btn.dataset.view) btn.classList.toggle('active', btn.dataset.view === view);
  });

  if (trackPollTimer) {
    clearInterval(trackPollTimer);
    trackPollTimer = null;
  }

  if (view === 'track') {
    renderTrackView();
    trackPollTimer = setInterval(() => {
      if (trackedOrder && !['delivered', 'cancelled'].includes(trackedOrder.status)) {
        fetchTrackedOrder(trackedOrder.order_code, true);
      }
    }, 8000);
  }
  if (view === 'account') renderAccountView();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function handleAccountNav() {
  if (currentUser) switchCustomerView('account');
  else openAuthModal(false);
}

/* ==========================================================================
   4. MENU & CART (Flat Rs. 150 Delivery Fee)
   ========================================================================== */
function setCategory(cat, btn) {
  activeCategory = cat;
  document.querySelectorAll('.cat-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderMenu();
}

function setDietFilter(diet, btn) {
  activeDiet = diet;
  document.querySelectorAll('#dietFilterTabs .chip').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderMenu();
}

function renderMenu() {
  const grid = document.getElementById('menuGrid');
  if (!grid) return;
  const q = (document.getElementById('menuSearchInput')?.value || '').trim().toLowerCase();

  const totalOffers = menuItems.filter(m => getOfferPercent(m) > 0 && m.available).length;
  const offersChip = document.getElementById('offersFilterChip');
  const offersCountBadge = document.getElementById('offersCountBadge');
  if (offersChip && offersCountBadge) {
    offersCountBadge.textContent = totalOffers;
    offersChip.classList.toggle('hidden', totalOffers === 0 && activeDiet !== 'offers');
  }

  const items = menuItems.filter(m => {
    const okCat = activeCategory === 'all' || m.category === activeCategory;
    const okDiet = activeDiet === 'all'
      ? true
      : activeDiet === 'offers'
        ? getOfferPercent(m) > 0
        : (activeDiet === 'veg' ? !!m.is_veg : !m.is_veg);
    const desc = m.description || '';
    const okQ = !q || m.name.toLowerCase().includes(q) || desc.toLowerCase().includes(q) || (m.category || '').toLowerCase().includes(q);
    return okCat && okDiet && okQ;
  });

  if (items.length === 0) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><i class="fa-solid fa-utensils"></i>${activeDiet === 'offers' ? 'No discounted offer items in this category right now.' : 'No menu items found.'}</div>`;
    return;
  }

  grid.innerHTML = items.map(item => {
    const inCart = cart.find(c => c.id === item.id);
    const qty = inCart ? inCart.qty : 0;
    const imgUrl = resolveMenuImage(item);
    const effPrice = getEffectivePrice(item);
    const offPct = getOfferPercent(item);
    const savedRs = offPct > 0 ? Math.max(0, Number(item.price) - effPrice) : 0;
    return `
      <article class="menu-card ${item.available ? '' : 'sold-out'} ${offPct > 0 ? 'has-offer' : ''}">
        <div class="menu-thumb">
          <img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(item.name)}" width="94" height="94" loading="lazy" decoding="async" onerror="this.style.display='none'; this.parentElement.innerHTML='<i class=\\'fa-solid ${CATEGORY_ICONS[item.category] || 'fa-utensils'}\\'></i>';" />
          ${offPct > 0 ? `<span class="menu-thumb-offer">-${offPct}%</span>` : ''}
        </div>
        <div class="menu-info">
          <div class="menu-top-line">
            <span class="veg-dot ${item.is_veg ? '' : 'nonveg'}" title="${item.is_veg ? 'Veg' : 'Non-Veg'}"></span>
            <span class="menu-tag">${escapeHtml(item.badge || item.category)}</span>
            ${offPct > 0 ? `<span class="offer-pill">-${offPct}% OFF</span>` : ''}
          </div>
          <h3 class="menu-name">${escapeHtml(item.name)}</h3>
          <p class="menu-desc">${escapeHtml(item.description || '')}</p>
          <div class="menu-bottom-line">
            <div class="menu-price-wrap">
              <span class="menu-price">${formatRs(effPrice)}</span>
              ${offPct > 0 ? `<span class="price-old">${formatRs(item.price)}</span><span class="menu-save-tag">Save ${formatRs(savedRs)}</span>` : ''}
            </div>
            ${!item.available
              ? `<span class="status-pill status-cancelled">Sold Out</span>`
              : qty > 0
                ? `<div class="qty-control">
                     <button class="qty-btn" onclick="updateCartQty('${item.id}', -1)" aria-label="Decrease"><i class="fa-solid fa-minus"></i></button>
                     <span class="qty-val">${qty}</span>
                     <button class="qty-btn" onclick="updateCartQty('${item.id}', 1)" aria-label="Increase"><i class="fa-solid fa-plus"></i></button>
                   </div>`
                : `<button class="btn btn-primary btn-sm" onclick="updateCartQty('${item.id}', 1)"><i class="fa-solid fa-plus"></i> Add</button>`
            }
          </div>
        </div>
      </article>
    `;
  }).join('');
}

function updateCartQty(itemId, delta) {
  const item = menuItems.find(m => m.id === itemId);
  if (!item || !item.available) return;
  const effPrice = getEffectivePrice(item);

  const existing = cart.find(c => c.id === itemId);
  if (existing) {
    existing.qty += delta;
    existing.price = effPrice;
    if (existing.qty <= 0) cart = cart.filter(c => c.id !== itemId);
  } else if (delta > 0) {
    cart.push({ id: item.id, name: item.name, price: effPrice, qty: 1 });
    showToast(`Added ${item.name}`, 'success');
  }

  saveLocalJson(LOCAL_KEYS.CART, cart);
  renderMenu();
  updateCartBadges();
  if (document.getElementById('cartModal').classList.contains('open')) renderCartModal();
}

function getCartTotals() {
  // Keep cart prices synced with live menu offer prices
  let subtotal = 0;
  let count = 0;
  cart.forEach(c => {
    const live = menuItems.find(m => m.id === c.id);
    const unitPrice = live ? getEffectivePrice(live) : c.price;
    c.price = unitPrice;
    subtotal += unitPrice * c.qty;
    count += c.qty;
  });

  const shortKm = Number(storeSettings.short_ride_km ?? 3);
  const shortFee = Number(storeSettings.short_delivery_fee ?? 50);
  const longFee = Number(storeSettings.long_delivery_fee ?? storeSettings.delivery_fee ?? 150);
  const kLat = Number(storeSettings.kitchen_lat ?? 26.5294);
  const kLng = Number(storeSettings.kitchen_lng ?? 87.2799);

  let distKm = null;
  let rideType = 'long';
  let deliveryFee = 0;

  if (subtotal > 0) {
    if (coSelectedLat !== null && coSelectedLng !== null) {
      distKm = haversineKmClient(kLat, kLng, coSelectedLat, coSelectedLng);
      rideType = (distKm !== null && distKm <= shortKm) ? 'short' : 'long';
      deliveryFee = rideType === 'short' ? shortFee : longFee;
    } else {
      rideType = 'long';
      deliveryFee = longFee;
    }
  }

  let discount = 0;
  let voucherValid = false;
  if (appliedVoucher && subtotal > 0) {
    const minOrd = Number(appliedVoucher.min_order || 0);
    if (subtotal >= minOrd) {
      voucherValid = true;
      if (appliedVoucher.discount_type === 'percent') {
        discount = Math.round(subtotal * (Number(appliedVoucher.discount_value) / 100));
        if (appliedVoucher.max_discount && Number(appliedVoucher.max_discount) > 0) {
          discount = Math.min(discount, Number(appliedVoucher.max_discount));
        }
      } else {
        discount = Math.min(subtotal, Math.round(Number(appliedVoucher.discount_value) || 0));
      }
    }
  }

  const riderTip = subtotal === 0 ? 0 : Math.max(0, Math.round(Number(selectedTip) || 0));
  const total = Math.max(0, subtotal - discount + deliveryFee + riderTip);
  return { subtotal, count, deliveryFee, rideType, distKm, shortKm, discount, voucherValid, riderTip, total };
}

function updateCartBadges() {
  const { count, total } = getCartTotals();
  const hBadge = document.getElementById('headerCartBadge');
  const mBadge = document.getElementById('mobileCartBadge');
  const floatBar = document.getElementById('floatingCartBar');

  if (count > 0) {
    if (hBadge) { hBadge.textContent = count; hBadge.classList.remove('hidden'); }
    if (mBadge) { mBadge.textContent = count; mBadge.classList.remove('hidden'); }
    if (floatBar) {
      floatBar.classList.remove('hidden');
      document.getElementById('floatCartCount').textContent = count;
      document.getElementById('floatCartTotal').textContent = formatRs(total);
    }
  } else {
    if (hBadge) hBadge.classList.add('hidden');
    if (mBadge) mBadge.classList.add('hidden');
    if (floatBar) floatBar.classList.add('hidden');
  }
}

function openCartModal() {
  renderCartModal();
  openModal('cartModal');
  if (cart.length > 0) {
    // Initialize map & apply saved default address or trigger GPS synchronously inside tap gesture
    initCheckoutLeafletMap();
    if (coSelectedLat === null || coSelectedLng === null) {
      const defAddr = currentUser && savedAddresses.length > 0
        ? (savedAddresses.find(a => a.is_default) || savedAddresses[0])
        : null;
      if (defAddr) {
        applySavedAddressToCheckout(defAddr, false);
      } else {
        autoDetectGpsCheckout(false);
      }
    }
    setTimeout(() => {
      if (coMap) coMap.invalidateSize();
    }, 260);
  }
}

async function applyPromoCode() {
  const code = (document.getElementById('promoCodeInput').value || '').trim().toUpperCase();
  if (!code) return showToast('Enter a voucher code.', 'error');
  const { subtotal } = getCartTotals();

  const btn = document.getElementById('applyVoucherBtn');
  if (btn) { btn.disabled = true; btn.textContent = '...'; }
  try {
    const res = await callKhanteApi({ action: 'validate_voucher', code, subtotal });
    appliedVoucher = res.voucher;
    showToast(`Voucher ${appliedVoucher.code} applied (-${formatRs(res.discount)})!`, 'success');
    updateCartSummaryOnly();
  } catch (err) {
    appliedVoucher = null;
    showToast(err.message || 'Invalid or expired voucher code.', 'error');
    updateCartSummaryOnly();
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Apply'; }
  }
}

function removeAppliedVoucher() {
  appliedVoucher = null;
  const inp = document.getElementById('promoCodeInput');
  if (inp) inp.value = '';
  updateCartSummaryOnly();
  showToast('Voucher removed.', 'info');
}

function selectRiderTip(amount, btn) {
  selectedTip = Math.max(0, Math.round(Number(amount) || 0));
  document.querySelectorAll('#coTipRow .tip-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  const customIn = document.getElementById('coCustomTip');
  if (customIn) customIn.value = '';
  updateCartSummaryOnly();
  updateCartBadges();
}

function onCustomTipChange(val) {
  const num = Math.max(0, Math.min(10000, Math.round(Number(val) || 0)));
  selectedTip = num;
  document.querySelectorAll('#coTipRow .tip-btn').forEach(b => b.classList.toggle('active', num === 0 && b.dataset.tip === '0'));
  updateCartSummaryOnly();
  updateCartBadges();
}

function updateCartSummaryOnly() {
  const sumEl = document.getElementById('cartSummaryBox');
  const vRow = document.getElementById('appliedVoucherRow');
  const vText = document.getElementById('appliedVoucherText');
  if (!sumEl) return;

  const { subtotal, deliveryFee, rideType, distKm, shortKm, discount, voucherValid, riderTip, total } = getCartTotals();

  if (vRow && vText) {
    if (appliedVoucher && voucherValid) {
      vRow.classList.remove('hidden');
      const vDesc = appliedVoucher.discount_type === 'percent' ? `${appliedVoucher.discount_value}% OFF` : `Rs. ${appliedVoucher.discount_value} OFF`;
      vText.innerHTML = `<i class="fa-solid fa-ticket"></i> <strong>${escapeHtml(appliedVoucher.code)}</strong> (${vDesc}) applied`;
    } else {
      vRow.classList.add('hidden');
    }
  }

  const rideLabel = 'Delivery Charge';

  sumEl.innerHTML = `
    <div class="sum-row"><span>Subtotal</span><span>${formatRs(subtotal)}</span></div>
    ${discount > 0 ? `<div class="sum-row" style="color:var(--open-text);"><span>Voucher (${escapeHtml(appliedVoucher.code)})</span><span>- ${formatRs(discount)}</span></div>` : ''}
    <div class="sum-row"><span>${rideLabel}</span><span>${formatRs(deliveryFee)}</span></div>
    ${riderTip > 0 ? `<div class="sum-row" style="color:var(--crimson);"><span><i class="fa-solid fa-heart"></i> Rider Tip (100% to Rider)</span><span>+ ${formatRs(riderTip)}</span></div>` : ''}
    <div class="sum-row total"><span>Total Payable</span><span>${formatRs(total)}</span></div>
  `;
}

function renderCartModal() {
  const listEl = document.getElementById('cartItemsList');
  const bodyEl = document.getElementById('cartCheckoutBody');

  if (cart.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <i class="fa-solid fa-bag-shopping"></i>
        Your cart is empty.<br/>
        <button class="btn btn-primary btn-sm" style="margin-top:12px;" onclick="closeModal('cartModal')">Browse Menu</button>
      </div>
    `;
    bodyEl.classList.add('hidden');
    return;
  }

  bodyEl.classList.remove('hidden');
  listEl.innerHTML = cart.map(c => {
    const live = menuItems.find(m => m.id === c.id);
    const offPct = live ? getOfferPercent(live) : 0;
    const unitPrice = live ? getEffectivePrice(live) : c.price;
    return `
      <div class="cart-row">
        <div>
          <div style="font-weight:700; font-size:0.88rem;">
            ${escapeHtml(c.name)}
            ${offPct > 0 ? `<span class="offer-pill" style="margin-left:5px;">-${offPct}%</span>` : ''}
          </div>
          <div style="font-size:0.75rem; color:var(--text-muted);">
            ${formatRs(unitPrice)} each
            ${offPct > 0 ? `<span class="price-old">${formatRs(live.price)}</span>` : ''}
          </div>
        </div>
        <div class="qty-control">
          <button type="button" class="qty-btn" onclick="updateCartQty('${c.id}', -1)"><i class="fa-solid fa-minus"></i></button>
          <span class="qty-val">${c.qty}</span>
          <button type="button" class="qty-btn" onclick="updateCartQty('${c.id}', 1)"><i class="fa-solid fa-plus"></i></button>
        </div>
      </div>
    `;
  }).join('');

  updateCartSummaryOnly();

  const modeLabel = document.getElementById('checkoutModeLabel');
  const modeSub = document.getElementById('checkoutModeSub');
  const switchBtn = document.getElementById('checkoutSwitchAuthBtn');
  const saveAddrBtn = document.getElementById('coSaveAddrBtn');

  if (currentUser) {
    const fullName = currentProfile?.full_name || currentUser.user_metadata?.full_name || currentUser.email;
    const savedPhone = currentProfile?.phone || currentUser.user_metadata?.phone || '';
    modeLabel.textContent = `Signed in as ${fullName}`;
    modeSub.textContent = currentUser.email || 'Verified account';
    switchBtn.classList.add('hidden');
    if (saveAddrBtn) saveAddrBtn.classList.remove('hidden');
    const nameIn = document.getElementById('coName');
    const phoneIn = document.getElementById('coPhone');
    if (nameIn && !nameIn.value) nameIn.value = fullName || '';
    if (phoneIn && !phoneIn.value && savedPhone) phoneIn.value = savedPhone;
  } else {
    modeLabel.textContent = 'Ordering as Guest';
    modeSub.textContent = 'No account required — or sign in with Google / Email.';
    switchBtn.classList.remove('hidden');
    if (saveAddrBtn) saveAddrBtn.classList.add('hidden');
  }

  renderCheckoutSavedAddresses();
  renderPaymentExtra();
}

function renderCheckoutSavedAddresses() {
  const wrap = document.getElementById('coSavedAddressesWrap');
  if (!wrap) return;

  if (!currentUser) {
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }

  wrap.classList.remove('hidden');
  if (savedAddresses.length === 0) {
    wrap.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:0.76rem; color:var(--text-muted); padding:2px 0;">
        <span><i class="fa-regular fa-bookmark"></i> Save your Home or Work address for 1-tap ordering</span>
        <button type="button" class="btn btn-outline btn-sm" style="min-height:28px; padding:3px 10px; font-size:0.72rem;" onclick="openAddressModalFromCheckout()">
          <i class="fa-solid fa-plus"></i> Add
        </button>
      </div>
    `;
    return;
  }

  wrap.innerHTML = `
    <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
      <span style="font-size:0.74rem; font-weight:700; color:var(--text-secondary); text-transform:uppercase; letter-spacing:0.4px;">
        <i class="fa-solid fa-bookmark" style="color:var(--crimson);"></i> Saved Addresses
      </span>
      <button type="button" class="toggle-link" style="font-size:0.72rem;" onclick="openAddressModal(null, true)">
        <i class="fa-solid fa-plus"></i> Add New
      </button>
    </div>
    <div class="saved-addr-scroll">
      ${savedAddresses.map(a => {
        const active = selectedCheckoutAddressId === a.id;
        return `
          <button type="button" class="saved-addr-card ${active ? 'active' : ''}" onclick="selectSavedAddressInCheckout('${escapeHtml(a.id)}')">
            <div class="saved-addr-card-top">
              <span><i class="fa-solid ${addressIconClass(a.label)}" style="color:var(--crimson);"></i> ${escapeHtml(a.label)}${a.is_default ? ' ★' : ''}</span>
              ${active ? `<i class="fa-solid fa-circle-check" style="color:var(--crimson);"></i>` : ''}
            </div>
            <div class="saved-addr-card-sub">${escapeHtml(a.address)}</div>
          </button>
        `;
      }).join('')}
    </div>
  `;
}

async function applySavedAddressToCheckout(addr, showNotice = true) {
  if (!addr) return;
  selectedCheckoutAddressId = addr.id;
  stopGpsWatch();
  initCheckoutLeafletMap();
  await setCheckoutPin(addr.lat, addr.lng, false, null, true);
  setCheckoutGpsPill('locked', `Saved: ${addr.label}`);

  const addrEl = document.getElementById('coAddress');
  const landmarkEl = document.getElementById('coLandmark');
  const noteEl = document.getElementById('coLocationNote');
  if (addrEl) addrEl.value = addr.address;
  if (landmarkEl) landmarkEl.value = addr.landmark || '';
  if (noteEl) noteEl.value = addr.location_note || '';

  const readout = document.getElementById('coCoordReadout');
  if (readout) {
    readout.innerHTML = `<i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> <strong>${escapeHtml(addr.address)}</strong> — drag pin or tap map to adjust doorstep`;
  }

  if (addr.landmark || addr.location_note) {
    const box = document.getElementById('coAddLocBox');
    const icon = document.getElementById('coAddLocIcon');
    if (box) box.classList.remove('hidden');
    if (icon) icon.className = 'fa-solid fa-minus-circle';
  }

  renderCheckoutSavedAddresses();
  if (showNotice) showToast(`Using saved address "${addr.label}".`, 'success');
}

async function selectSavedAddressInCheckout(addressId) {
  const addr = savedAddresses.find(a => a.id === addressId);
  if (addr) await applySavedAddressToCheckout(addr, true);
}

function openAddressModalFromCheckout() {
  if (!currentUser) return openAuthModal(true);
  const currentAddr = (document.getElementById('coAddress')?.value || '').trim();
  const currentLandmark = (document.getElementById('coLandmark')?.value || '').trim();
  const currentNote = (document.getElementById('coLocationNote')?.value || '').trim();
  const kLat = Number(storeSettings.kitchen_lat ?? 26.5294);
  const kLng = Number(storeSettings.kitchen_lng ?? 87.2799);
  openAddressModal(null, true, {
    label: savedAddresses.length === 0 ? 'Home' : 'Other',
    address: currentAddr,
    lat: coSelectedLat ?? kLat,
    lng: coSelectedLng ?? kLng,
    landmark: currentLandmark,
    location_note: currentNote
  });
}

/* ==========================================================================
   5. HIGH-ACCURACY AUTO-GPS & MODERN MAP PICKER (Checkout)
   ========================================================================== */
function createKpPinIcon() {
  return L.divIcon({
    className: '',
    html: '<div class="kp-pin-wrap"><span class="kp-pin-pulse"></span><div class="kp-pin-marker"><i class="fa-solid fa-house"></i></div></div>',
    iconSize: [38, 38],
    iconAnchor: [19, 36],
    popupAnchor: [0, -36]
  });
}

function createKitchenPinIcon() {
  return L.divIcon({
    className: '',
    html: '<div class="kp-kitchen-pin" title="Khante Pinte Kitchen"><i class="fa-solid fa-utensils"></i></div>',
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    popupAnchor: [0, -16]
  });
}

function createModernTileLayers() {
  // High-definition Google Road Map + Hybrid Satellite tiles (detailed Nepali roads, chowks, landmarks, zero API key watermark)
  const street = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
    subdomains: ['0', '1', '2', '3'],
    maxZoom: 20,
    attribution: '&copy; Google Maps'
  });
  const sat = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
    subdomains: ['0', '1', '2', '3'],
    maxZoom: 20,
    attribution: '&copy; Google Satellite'
  });
  return { street, sat };
}

async function detectApproximateLocationViaIp() {
  try {
    const r = await fetch('https://ipwho.is/', { cache: 'no-store' });
    if (r.ok) {
      const d = await r.json();
      if (d && d.success && Number.isFinite(Number(d.latitude)) && Number.isFinite(Number(d.longitude))) {
        return {
          lat: Number(d.latitude),
          lng: Number(d.longitude),
          label: [d.city, d.region, d.country].filter(Boolean).join(', ')
        };
      }
    }
  } catch {}
  try {
    const r2 = await fetch('https://ipapi.co/json/', { cache: 'no-store' });
    if (r2.ok) {
      const d2 = await r2.json();
      if (d2 && Number.isFinite(Number(d2.latitude)) && Number.isFinite(Number(d2.longitude))) {
        return {
          lat: Number(d2.latitude),
          lng: Number(d2.longitude),
          label: [d2.city, d2.region, d2.country_name].filter(Boolean).join(', ')
        };
      }
    }
  } catch {}
  return null;
}

function setCheckoutMapStyle(mode) {
  if (!coMap || !coStreetLayer || !coSatLayer) return;
  const isSat = mode === 'sat';
  if (isSat && !coMapIsSat) {
    coMap.removeLayer(coStreetLayer);
    coSatLayer.addTo(coMap);
    coMapIsSat = true;
  } else if (!isSat && coMapIsSat) {
    coMap.removeLayer(coSatLayer);
    coStreetLayer.addTo(coMap);
    coMapIsSat = false;
  }
  document.getElementById('coStyleStreetBtn')?.classList.toggle('active', !coMapIsSat);
  document.getElementById('coStyleSatBtn')?.classList.toggle('active', coMapIsSat);
}

function setCheckoutOverlay(visible, title = '', sub = '', showRetry = false) {
  const ov = document.getElementById('coMapOverlay');
  if (!ov) return;
  ov.classList.toggle('hidden', !visible);
  if (title) document.getElementById('coMapOverlayTitle').textContent = title;
  if (sub) document.getElementById('coMapOverlaySub').textContent = sub;
  const retryBtn = document.getElementById('coRetryGpsBtn');
  if (retryBtn) retryBtn.classList.toggle('hidden', !showRetry);
  const manualBtn = document.getElementById('coManualPinBtn');
  if (manualBtn) manualBtn.classList.toggle('hidden', !showRetry);
}

function setCheckoutGpsPill(state, text) {
  const pill = document.getElementById('coGpsStatusPill');
  if (!pill) return;
  pill.className = `map-gps-pill ${state}`;
  if (state === 'searching') {
    pill.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>${escapeHtml(text)}</span>`;
  } else if (state === 'locked') {
    pill.innerHTML = `<i class="fa-solid fa-circle-check"></i><span>${escapeHtml(text)}</span>`;
  } else {
    pill.innerHTML = `<i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i><span>${escapeHtml(text)}</span>`;
  }
}

function initCheckoutLeafletMap() {
  const mapEl = document.getElementById('coLeafletMap');
  if (!mapEl || typeof L === 'undefined') return;

  if (!coMap) {
    // Start at last confirmed GPS or Khante Pinte delivery zone at crisp street level (never whole-country zoom 7)
    const saved = loadLocalJson(LAST_GPS_KEY, null);
    const kLat = Number(storeSettings.kitchen_lat ?? 26.5294);
    const kLng = Number(storeSettings.kitchen_lng ?? 87.2799);
    const initLat = coSelectedLat ?? (saved ? saved.lat : kLat);
    const initLng = coSelectedLng ?? (saved ? saved.lng : kLng);
    const initZoom = (coSelectedLat !== null || saved) ? 16 : 15;

    coMap = L.map(mapEl, { zoomControl: true, attributionControl: false }).setView([initLat, initLng], initZoom);
    const layers = createModernTileLayers();
    coStreetLayer = layers.street;
    coSatLayer = layers.sat;
    coStreetLayer.addTo(coMap);
    coMapIsSat = false;
    setCheckoutOverlay(false);

    coMap.on('click', async (e) => {
      stopGpsWatch();
      setCheckoutOverlay(false);
      await setCheckoutPin(e.latlng.lat, e.latlng.lng, true, null);
      setCheckoutGpsPill('manual', 'Custom Pin Set (Drag to adjust)');
    });
  } else {
    coMap.invalidateSize();
  }
}

function toggleCheckoutMapStyle() {
  setCheckoutMapStyle(coMapIsSat ? 'street' : 'sat');
}

function stopGpsWatch() {
  if (coGpsWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(coGpsWatchId);
    coGpsWatchId = null;
  }
  if (coGpsTimeoutId !== null) {
    clearTimeout(coGpsTimeoutId);
    coGpsTimeoutId = null;
  }
}

async function setCheckoutPin(lat, lng, autoReverseGeocode = true, accuracyMeters = null, keepSavedSelection = false) {
  if (!keepSavedSelection && selectedCheckoutAddressId) {
    selectedCheckoutAddressId = null;
    renderCheckoutSavedAddresses();
  }
  coSelectedLat = Number(lat.toFixed(6));
  coSelectedLng = Number(lng.toFixed(6));
  coSelectedAccuracy = accuracyMeters ? Math.round(accuracyMeters) : null;

  saveLocalJson(LAST_GPS_KEY, { lat: coSelectedLat, lng: coSelectedLng });
  setCheckoutOverlay(false);

  if (coMap) {
    coMap.setView([coSelectedLat, coSelectedLng], 17, { animate: true });
    if (!coMarker) {
      coMarker = L.marker([coSelectedLat, coSelectedLng], {
        draggable: true,
        icon: createKpPinIcon()
      }).addTo(coMap);
      coMarker.on('dragend', async () => {
        stopGpsWatch();
        const pos = coMarker.getLatLng();
        await setCheckoutPin(pos.lat, pos.lng, true, null);
        setCheckoutGpsPill('manual', 'Pin Adjusted');
      });
    } else {
      coMarker.setLatLng([coSelectedLat, coSelectedLng]);
    }

    if (coAccuracyCircle) {
      coMap.removeLayer(coAccuracyCircle);
      coAccuracyCircle = null;
    }
    if (accuracyMeters && accuracyMeters <= 250) {
      coAccuracyCircle = L.circle([coSelectedLat, coSelectedLng], {
        radius: accuracyMeters,
        color: '#772728',
        fillColor: '#772728',
        fillOpacity: 0.10,
        weight: 1.5
      }).addTo(coMap);
    }
  }

  updateCartSummaryOnly();
  updateCartBadges();

  if (autoReverseGeocode) {
    const addrEl = document.getElementById('coAddress');
    const resolved = await reverseGeocodeNepal(coSelectedLat, coSelectedLng);
    if (addrEl) addrEl.value = resolved;
    const readout = document.getElementById('coCoordReadout');
    if (readout) {
      readout.innerHTML = `<i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> <strong>${escapeHtml(resolved)}</strong> — drag pin or tap map to adjust doorstep`;
    }
    if (coSelectedAccuracy !== null) {
      setCheckoutGpsPill('locked', resolved);
    }
  }
}

function autoDetectGpsCheckout(forceRefresh = false) {
  initCheckoutLeafletMap();
  setCheckoutOverlay(false);

  const fab = document.getElementById('coLocateFab');
  if (fab) fab.classList.add('locating');

  if (!isGpsSecureOrigin()) {
    if (fab) fab.classList.remove('locating');
    setCheckoutGpsPill('manual', 'Open over HTTPS for GPS — or tap map');
    if (forceRefresh) showToast('Phone GPS requires an HTTPS link. Tap the map or search your area above.', 'info');
    return;
  }
  if (!navigator.geolocation) {
    if (fab) fab.classList.remove('locating');
    setCheckoutGpsPill('manual', 'Tap map or search area above');
    if (forceRefresh) showToast('GPS is not supported by this browser. Search your area or tap the map.', 'info');
    return;
  }

  stopGpsWatch();
  setCheckoutGpsPill('searching', 'Detecting exact GPS...');

  let bestFix = null;

  const finalizeFix = async (fix, isFinal) => {
    const acc = fix.coords.accuracy;
    setCheckoutGpsPill('locked', 'Exact GPS detected');
    await setCheckoutPin(fix.coords.latitude, fix.coords.longitude, true, acc);
    if (isFinal) {
      stopGpsWatch();
      if (fab) fab.classList.remove('locating');
      if (forceRefresh) showToast('Exact GPS location detected!', 'success');
    }
  };

  const showPermissionHelp = () => {
    stopGpsWatch();
    if (fab) fab.classList.remove('locating');
    const isIOS = /iPad|iPhone|iPod/i.test(navigator.userAgent);
    setCheckoutGpsPill('manual', 'GPS permission blocked — tap map or allow GPS');
    const readout = document.getElementById('coCoordReadout');
    if (readout) {
      readout.innerHTML = isIOS
        ? `<i class="fa-solid fa-triangle-exclamation" style="color:var(--crimson);"></i> <strong>Phone GPS is blocked in Safari.</strong> To enable exact GPS: tap the <strong>address bar icon → Website Settings → Location → Allow</strong> (and iPhone <em>Settings → Privacy → Location Services → Safari Websites → While Using + Precise Location ON</em>), or search your area / tap the map.`
        : `<i class="fa-solid fa-triangle-exclamation" style="color:var(--crimson);"></i> <strong>Phone GPS is blocked in browser.</strong> Tap the <strong>lock/tune icon</strong> in the address bar → <strong>Permissions → Location → Allow</strong>, or search your area / tap the map.`;
    }
    if (forceRefresh) {
      showToast(
        isIOS
          ? 'Safari blocked GPS. Tap address bar icon → Website Settings → Location → Allow.'
          : 'Browser blocked GPS. Tap address bar icon → Permissions → Location → Allow.',
        'error'
      );
    }
  };

  const startRefinementWatch = () => {
    coGpsWatchId = navigator.geolocation.watchPosition(
      async (p2) => {
        const acc2 = p2.coords.accuracy || 999;
        if (!bestFix || acc2 < (bestFix.coords.accuracy || 999)) {
          bestFix = p2;
          await finalizeFix(p2, acc2 <= 25);
        }
      },
      () => { stopGpsWatch(); if (fab) fab.classList.remove('locating'); },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
    );
    coGpsTimeoutId = setTimeout(() => {
      if (bestFix) finalizeFix(bestFix, true);
      else { stopGpsWatch(); if (fab) fab.classList.remove('locating'); }
    }, 6500);
  };

  // Stage 1: Request exact satellite + Wi-Fi GPS synchronously inside tap gesture
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      bestFix = pos;
      const acc = pos.coords.accuracy || 999;
      await finalizeFix(pos, acc <= 25);
      if (acc > 25) startRefinementWatch();
    },
    (err) => {
      if (err && err.code === 1) {
        // User or OS denied geolocation permission — do NOT pin a wrong ISP IP city
        showPermissionHelp();
        return;
      }
      // Stage 2: Indoors / weak satellite signal -> retry with Wi-Fi + Cell triangulation (accurate to ~35m indoors!)
      setCheckoutGpsPill('searching', 'Refining indoor location...');
      navigator.geolocation.getCurrentPosition(
        async (pos2) => {
          bestFix = pos2;
          await finalizeFix(pos2, true);
        },
        (err2) => {
          if (err2 && err2.code === 1) {
            showPermissionHelp();
          } else {
            stopGpsWatch();
            if (fab) fab.classList.remove('locating');
            setCheckoutGpsPill('manual', 'Weak GPS signal — tap map or search area');
            if (forceRefresh) showToast('Weak GPS signal indoors. Tap your location on the map or search above.', 'info');
          }
        },
        { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 }
      );
    },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 9000 }
  );
}

function useRealGpsCheckout() {
  selectedCheckoutAddressId = null;
  renderCheckoutSavedAddresses();
  autoDetectGpsCheckout(true);
}

async function searchCheckoutAddress() {
  const q = (document.getElementById('coGeoSearch')?.value || '').trim();
  const box = document.getElementById('coGeoResults');
  if (!q || !box) return;

  box.classList.remove('hidden');
  box.innerHTML = `<div style="font-size:0.76rem; color:var(--text-muted); padding:6px;">Searching Nepal locations...</div>`;
  const results = await searchAddressNepal(q);
  if (!results.length) {
    box.innerHTML = `<div style="font-size:0.76rem; color:var(--text-muted); padding:6px;">No matching places found. Try a nearby chowk or main road.</div>`;
    return;
  }

  box.innerHTML = results.map((r, idx) => `
    <button type="button" class="geo-result-btn" onclick="pickSearchResult(${Number(r.lat)}, ${Number(r.lon)}, ${idx})">
      <i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> ${escapeHtml(r.display_name)}
    </button>
  `).join('');
  window._lastGeoResults = results;
}

async function pickSearchResult(lat, lng, idx) {
  const r = (window._lastGeoResults || [])[idx];
  const box = document.getElementById('coGeoResults');
  if (box) box.classList.add('hidden');
  selectedCheckoutAddressId = null;
  renderCheckoutSavedAddresses();
  stopGpsWatch();
  initCheckoutLeafletMap();
  const shortLabel = (r && r.display_name)
    ? r.display_name.split(',').slice(0, 3).join(', ').trim()
    : 'Selected Location';
  await setCheckoutPin(lat, lng, false, null, true);
  setCheckoutGpsPill('locked', shortLabel);
  document.getElementById('coAddress').value = shortLabel;
  const readout = document.getElementById('coCoordReadout');
  if (readout) {
    readout.innerHTML = `<i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> <strong>${escapeHtml(shortLabel)}</strong> — drag pin or tap map to adjust doorstep`;
  }
}

function toggleAdditionalLocation() {
  const box = document.getElementById('coAddLocBox');
  const icon = document.getElementById('coAddLocIcon');
  const isHidden = box.classList.contains('hidden');
  box.classList.toggle('hidden', !isHidden);
  icon.className = isHidden ? 'fa-solid fa-minus-circle' : 'fa-solid fa-plus-circle';
}

function selectPaymentMethod(method) {
  selectedPayment = method;
  document.querySelectorAll('#coPaymentGrid .pay-card').forEach(el => {
    el.classList.toggle('selected', el.dataset.method === method);
  });
  renderPaymentExtra();
}

function getPublicGateway(methodKey) {
  const map = { esewa: 'esewa', khalti: 'khalti', mobile_bank: 'fonepay' };
  const prov = map[methodKey];
  return publicGateways.find(g => g.provider === prov) || null;
}

function renderPaymentExtra() {
  const box = document.getElementById('coPaymentExtra');
  if (!box) return;

  // Hide disabled gateways cleanly if Owner disabled any
  ['esewa', 'khalti', 'mobile_bank'].forEach(m => {
    const gw = getPublicGateway(m);
    const card = document.querySelector(`#coPaymentGrid .pay-card[data-method="${m}"]`);
    if (card && gw) card.classList.toggle('hidden', !gw.is_enabled);
  });

  const activeGw = getPublicGateway(selectedPayment);
  const { total } = getCartTotals();

  const renderManualQrBlock = (title, logoSrc, colorVar, placeholder) => `
    <div style="display:flex; align-items:center; gap:7px; font-weight:700; color:${colorVar}; margin-bottom:6px;">
      <img src="${logoSrc}" alt="" class="pay-logo-sm" style="margin:0;" />
      <span>${title}${activeGw?.merchant_id ? ` • ID: ${escapeHtml(activeGw.merchant_id)}` : ''}</span>
    </div>
    ${activeGw?.qr_image_url ? `
      <div class="qr-checkout-box">
        <div style="font-size:0.78rem; font-weight:700;">Scan Merchant QR &amp; Pay <span style="color:var(--crimson);">${formatRs(total)}</span></div>
        <img src="${escapeHtml(activeGw.qr_image_url)}" alt="${title} QR" />
        <div style="font-size:0.7rem; color:#555;">After scanning &amp; paying, enter your Transaction Reference below so the Owner can verify instantly.</div>
      </div>
    ` : ''}
    <input type="text" id="coPayRef" class="form-input" placeholder="${placeholder}" />
  `;

  if (selectedPayment === 'esewa') {
    if (activeGw?.api_ready) {
      box.innerHTML = `
        <div style="display:flex; align-items:center; gap:7px; font-weight:700; color:var(--esewa-text);">
          <img src="assets/payments/esewa.webp" alt="eSewa" class="pay-logo-sm" style="margin:0;" />
          <span>eSewa Official Secure Checkout (${activeGw.environment.toUpperCase()})</span>
        </div>
        <div style="color:var(--text-secondary); margin-top:3px; font-size:0.78rem;">You will be redirected to official eSewa to pay ${formatRs(total)}. Payment is verified automatically upon return.</div>
      `;
    } else {
      box.innerHTML = renderManualQrBlock('eSewa Wallet / QR', 'assets/payments/esewa.webp', 'var(--esewa-text)', 'eSewa Transaction Reference / Remarks');
    }
  } else if (selectedPayment === 'khalti') {
    if (activeGw?.api_ready) {
      box.innerHTML = `
        <div style="display:flex; align-items:center; gap:7px; font-weight:700; color:var(--khalti-text);">
          <img src="assets/payments/khalti.svg" alt="Khalti" class="pay-logo-sm" style="margin:0;" />
          <span>Khalti Official Checkout — Auto QR &amp; Wallet (${activeGw.environment.toUpperCase()})</span>
        </div>
        <div style="color:var(--text-secondary); margin-top:3px; font-size:0.78rem;">Redirects to Khalti hosted page with auto-generated QR &amp; instant payment verification.</div>
      `;
    } else {
      box.innerHTML = renderManualQrBlock('Khalti Wallet / QR', 'assets/payments/khalti.svg', 'var(--khalti-text)', 'Khalti Transaction Reference / Remarks');
    }
  } else if (selectedPayment === 'mobile_bank') {
    if (activeGw?.api_ready) {
      box.innerHTML = `
        <div style="display:flex; align-items:center; gap:7px; font-weight:700; color:var(--bank-text);">
          <img src="assets/payments/fonepay.webp" alt="Fonepay" class="pay-logo-sm" style="margin:0;" />
          <span>Fonepay Official Checkout — Dynamic QR &amp; Any Mobile Banking (${activeGw.environment.toUpperCase()})</span>
        </div>
        <div style="color:var(--text-secondary); margin-top:3px; font-size:0.78rem;">Redirects to Fonepay with dynamic QR &amp; automatic payment verification for any Nepali bank.</div>
      `;
    } else {
      box.innerHTML = renderManualQrBlock('Fonepay — Any Mobile Banking QR', 'assets/payments/fonepay.webp', 'var(--bank-text)', 'Fonepay / Mobile Banking Reference ID');
    }
  } else {
    box.innerHTML = `
      <div style="font-weight:700; color:var(--crimson);"><i class="fa-solid fa-money-bill-wave"></i> Cash on Delivery</div>
      <div style="color:var(--text-secondary); margin-top:2px;">Pay cash or scan our rider's Fonepay QR when your order arrives.</div>
    `;
  }
}

function submitSignedGatewayForm(endpoint, fields) {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = endpoint;
  Object.entries(fields || {}).forEach(([k, v]) => {
    const inp = document.createElement('input');
    inp.type = 'hidden';
    inp.name = k;
    inp.value = String(v);
    form.appendChild(inp);
  });
  document.body.appendChild(form);
  form.submit();
}

async function submitCustomerOrder(e) {
  e.preventDefault();
  if (cart.length === 0) return;

  const name = document.getElementById('coName').value.trim();
  const phoneRaw = document.getElementById('coPhone').value.trim();
  const phone = normalizeNepalPhoneClient(phoneRaw);
  const address = document.getElementById('coAddress').value.trim();
  const landmark = (document.getElementById('coLandmark')?.value || '').trim();
  const locationNote = (document.getElementById('coLocationNote')?.value || '').trim();

  if (!name) return showToast('Enter your full name.', 'error');
  if (!phone) return showToast('Enter a valid 10-digit Nepal mobile number (98/97XXXXXXXX).', 'error');
  if (coSelectedLat === null || coSelectedLng === null) {
    return showToast('Please click "Auto Detect Location" or tap the map to pin your delivery location.', 'error');
  }
  if (!address) return showToast('Enter your delivery street/address.', 'error');

  const refInput = (document.getElementById('coPayRef')?.value || '').trim();
  let paymentDetail = paymentLabel(selectedPayment);
  if (refInput && selectedPayment !== 'cod') {
    paymentDetail = `${paymentLabel(selectedPayment)} (#${refInput})`;
  }

  const btn = document.getElementById('coSubmitBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-inline"></span> Placing Order...';

  const activeGwBefore = getPublicGateway(selectedPayment);
  const willRedirectApi = Boolean(selectedPayment !== 'cod' && activeGwBefore?.api_ready);

  try {
    const res = await callKhanteApi({
      action: 'place_order',
      customer_name: name,
      customer_phone: phone,
      location_address: address,
      lat: coSelectedLat,
      lng: coSelectedLng,
      landmark,
      location_note: locationNote,
      payment_method: selectedPayment,
      payment_detail: paymentDetail,
      awaiting_api_redirect: willRedirectApi,
      promo_code: appliedVoucher?.code || '',
      rider_tip: selectedTip || 0,
      items: cart.map(c => ({ id: c.id, qty: c.qty }))
    });

    const placed = res.order;
    recentOrderCodes = [placed.order_code, ...recentOrderCodes.filter(c => c !== placed.order_code)].slice(0, 8);
    saveLocalJson(LOCAL_KEYS.RECENT_ORDERS, recentOrderCodes);

    cart = [];
    appliedVoucher = null;
    selectedTip = 0;
    const customTipEl = document.getElementById('coCustomTip');
    if (customTipEl) customTipEl.value = '';
    document.querySelectorAll('#coTipRow .tip-btn').forEach(b => b.classList.toggle('active', b.dataset.tip === '0'));
    saveLocalJson(LOCAL_KEYS.CART, cart);
    renderMenu();
    updateCartBadges();
    closeModal('cartModal');

    if (currentUser) await loadCurrentUserOrders();

    // If Owner configured API Secret Key for eSewa / Khalti / Fonepay, initiate server-signed checkout
    const activeGw = getPublicGateway(selectedPayment);
    if (selectedPayment !== 'cod' && activeGw?.api_ready) {
      try {
        const payRes = await callKhanteApi({
          action: 'initiate_payment',
          order_code: placed.order_code,
          return_url: getOAuthRedirectUrl()
        });
        if (payRes.mode === 'form_post' && payRes.endpoint) {
          showToast(`Redirecting to ${paymentLabel(selectedPayment)}...`, 'info');
          submitSignedGatewayForm(payRes.endpoint, payRes.fields);
          return;
        }
        if (payRes.mode === 'redirect' && payRes.payment_url) {
          showToast(`Redirecting to ${paymentLabel(selectedPayment)}...`, 'info');
          window.location.href = payRes.payment_url;
          return;
        }
      } catch (payErr) {
        showToast(payErr.message || 'Gateway redirect skipped — order recorded.', 'info');
      }
    }

    trackedOrder = placed;
    trackedRider = null;
    showToast(`Order ${placed.order_code} placed.`, 'success');
    switchCustomerView('track');
    renderTrackedOrderResult();
  } catch (err) {
    showToast(err.message || 'Could not place order.', 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-check"></i> Place Order';
  }
}

/* ==========================================================================
   6. LIVE ORDER TRACKING (Real Map, Zero Fake Locations, Real Location Edit)
   ========================================================================== */
function getTrackStatusCopy(status) {
  const map = {
    placed: {
      title: 'Order Received',
      sub: 'Waiting for Khante Pinte kitchen to confirm your order.'
    },
    confirmed: {
      title: 'Order Confirmed',
      sub: 'Your order is confirmed and queued for fresh preparation.'
    },
    preparing: {
      title: 'Cooking Fresh Now',
      sub: 'Our kitchen is preparing your food hot & fresh.'
    },
    assigned: {
      title: 'Rider Assigned',
      sub: 'Your delivery rider is picking up your order from the kitchen.'
    },
    out_for_delivery: {
      title: 'Rider Is On The Way!',
      sub: 'Your order is zooming toward your delivery pin.'
    },
    delivered: {
      title: 'Order Delivered!',
      sub: 'Delivered to your doorstep. Enjoy your meal from Khante Pinte!'
    },
    cancelled: {
      title: 'Order Cancelled',
      sub: 'This order has been cancelled.'
    }
  };
  return map[status] || { title: 'Tracking Order', sub: 'Checking live order updates.' };
}

function renderTrackHeroAnimation(title, sub, isLoading = false) {
  return `
    <div class="track-empty-hero ${isLoading ? 'is-loading' : ''}">
      <div class="track-empty-scene" aria-hidden="true">
        <div class="track-empty-road"></div>
        <div class="track-cruise-rider">
          <div class="track-rider-sprite-wrap">
            <div class="track-rider-wind">
              <span></span><span></span><span></span>
            </div>
            <img src="assets/delivery-rider.png" alt="Khante Pinte delivery rider" class="track-rider-img" />
          </div>
          <div class="track-rider-shadow"></div>
        </div>
      </div>
      <div class="track-empty-title">${title}</div>
      <p class="track-empty-sub">${sub}</p>
    </div>
  `;
}

function renderRecentTrackChips() {
  const chipsEl = document.getElementById('recentTrackChips');
  if (!chipsEl) return;

  const codes = new Set();
  userOrders.forEach(o => codes.add(o.order_code));
  recentOrderCodes.forEach(c => codes.add(c));

  const list = Array.from(codes).slice(0, 8);
  if (list.length === 0) {
    chipsEl.innerHTML = '';
    return;
  }

  chipsEl.innerHTML = `<span class="track-chips-label">Recent</span>` + list.map(code => `
    <button class="chip ${trackedOrder?.order_code === code ? 'active' : ''}" onclick="fetchTrackedOrder('${escapeHtml(code)}')">
      ${escapeHtml(code)}
    </button>
  `).join('');
}

async function renderTrackView() {
  renderRecentTrackChips();
  if (trackedOrder) {
    renderTrackedOrderResult();
    return;
  }
  const firstCode = userOrders[0]?.order_code || recentOrderCodes[0];
  if (firstCode) {
    await fetchTrackedOrder(firstCode);
  } else {
    document.getElementById('trackerResultArea').innerHTML = renderTrackHeroAnimation(
      'Ready to Track Your Delivery',
      'Enter your Order ID (e.g. KP-4821) or phone number above to follow your food from kitchen to doorstep.'
    );
  }
}

async function searchOrderToTrack() {
  const q = (document.getElementById('trackSearchInput')?.value || '').trim();
  if (!q) return showToast('Enter an Order ID or phone number.', 'error');
  await fetchTrackedOrder(q);
}

async function fetchTrackedOrder(query, silent = false) {
  const area = document.getElementById('trackerResultArea');
  if (!silent && area) {
    area.innerHTML = renderTrackHeroAnimation(
      'Checking Live Order Status...',
      'Fetching the latest kitchen & delivery updates for your order.',
      true
    );
  }
  try {
    const res = await callKhanteApi({ action: 'track_order', query });
    trackedOrder = res.order;
    trackedRider = res.rider || null;
    const input = document.getElementById('trackSearchInput');
    if (input && !silent) input.value = trackedOrder.order_code;
    renderRecentTrackChips();
    renderTrackedOrderResult();
  } catch (err) {
    if (!silent) {
      trackedOrder = null;
      trackedRider = null;
      if (area) {
        area.innerHTML = renderTrackHeroAnimation(
          'Order Not Found',
          escapeHtml(err.message || 'We could not find an order matching that ID or phone number.')
        );
      }
    }
  }
}

function formatTrackPaymentPill(order) {
  const detail = String(order.payment_detail || '').trim();
  if (order.payment_paid) {
    const suffix = detail ? ` • ${escapeHtml(detail)}` : '';
    return `<span class="track-pay-pill" style="color:var(--open-text); border-color:var(--open-border); background-color:var(--open-bg);"><i class="fa-solid fa-circle-check"></i> Paid${suffix}</span>`;
  }
  if (order.payment_method === 'cod') {
    const cleanCod = (!detail || detail.toLowerCase() === 'cash on delivery')
      ? 'Cash on Delivery'
      : escapeHtml(detail);
    return `<span class="track-pay-pill" style="color:var(--crimson);"><i class="fa-solid fa-money-bill-wave"></i> ${cleanCod}</span>`;
  }
  if (order.payment_status === 'pending_verification') {
    const suffix = detail ? ` • ${escapeHtml(detail)}` : '';
    return `<span class="track-pay-pill" style="color:var(--amber);"><i class="fa-regular fa-clock"></i> Verifying${suffix}</span>`;
  }
  const suffix = detail ? ` • ${escapeHtml(detail)}` : '';
  return `<span class="track-pay-pill" style="color:var(--closed); border-color:var(--closed-border); background-color:var(--closed-bg);"><i class="fa-solid fa-circle-exclamation"></i> Unpaid${suffix}</span>`;
}

function renderTrackedOrderResult() {
  const area = document.getElementById('trackerResultArea');
  if (!area || !trackedOrder) return;

  const order = trackedOrder;
  const rider = trackedRider;
  const currentIdx = ORDER_STATUSES.findIndex(s => s.key === order.status);
  const safeIdx = currentIdx >= 0 ? currentIdx : 0;
  const pct = order.status === 'cancelled' ? 0 : (ORDER_STATUSES[safeIdx]?.pct || 15);
  const isDelivered = order.status === 'delivered';
  const isCancelled = order.status === 'cancelled';
  const isFast = order.status === 'out_for_delivery' || order.status === 'assigned';
  const isIdle = !isDelivered && !isCancelled && !isFast;
  const statusCopy = getTrackStatusCopy(order.status);
  const canEditLocation = ['placed', 'confirmed', 'preparing', 'assigned'].includes(order.status);
  const gmapsUrl = `https://www.google.com/maps?q=${order.lat},${order.lng}`;

  const kLat = Number(storeSettings.kitchen_lat ?? 26.5294);
  const kLng = Number(storeSettings.kitchen_lng ?? 87.2799);
  const distKm = (order.lat != null && order.lng != null) ? haversineKmClient(kLat, kLng, order.lat, order.lng) : null;
  const distText = (distKm !== null && distKm <= 25) ? `${distKm.toFixed(1)} km` : '';

  const stageClasses = [
    'track-stage',
    isIdle ? 'is-idle' : '',
    isFast ? 'is-fast' : '',
    isDelivered ? 'is-delivered' : ''
  ].filter(Boolean).join(' ');

  const heroCardClasses = [
    'track-hero-card',
    isDelivered ? 'is-delivered' : '',
    isCancelled ? 'is-cancelled' : ''
  ].filter(Boolean).join(' ');

  area.innerHTML = `
    <div class="track-stack">
      <!-- HERO LIVE ORDER CARD -->
      <div class="${heroCardClasses}">
        <div class="track-hero-top">
          <div>
            <div class="track-order-id-row">
              <strong class="track-order-code">${escapeHtml(order.order_code)}</strong>
              <span class="status-pill status-${order.status}">${order.status.replace(/_/g, ' ')}</span>
              ${order.is_preorder ? `<span class="origin-tag">Pre-Order 9 PM</span>` : ''}
            </div>
            <div class="track-order-time">
              <i class="fa-regular fa-clock"></i>
              <span>${formatOrderTime(order.created_at)}</span>
            </div>
          </div>
          <button type="button" class="track-refresh-btn" title="Refresh live status" aria-label="Refresh live status" onclick="fetchTrackedOrder('${escapeHtml(order.order_code)}')">
            <i class="fa-solid fa-rotate-right"></i>
          </button>
        </div>

        <div class="track-payment-strip">
          <div class="track-strip-total">
            <span class="track-strip-total-label">Total</span>
            <strong class="track-order-total">${formatRs(order.total)}</strong>
          </div>
          ${formatTrackPaymentPill(order)}
        </div>

        ${isCancelled
          ? `<div class="note-box" style="border-left-color:var(--closed);"><i class="fa-solid fa-ban" style="color:var(--closed); margin-right:6px;"></i>This order has been cancelled.</div>`
          : `
            <div class="${stageClasses}">
              <div class="track-stage-head">
                <div>
                  <div class="track-stage-headline">${statusCopy.title}</div>
                  <div class="track-stage-sub">${statusCopy.sub}</div>
                </div>
                <div class="track-eta-chip">
                  <span class="track-eta-label">${isDelivered ? 'Status' : 'Est. Time'}</span>
                  <span class="track-eta-value">${isDelivered ? 'Delivered' : escapeHtml(order.eta)}</span>
                </div>
              </div>

              <div class="track-road-diorama">
                <div class="track-diorama-top">
                  <span class="track-pct-pill">${pct}% Complete</span>
                  ${distText ? `<span class="track-dist-pill"><i class="fa-solid fa-route"></i> ${distText}</span>` : ''}
                </div>

                <div class="track-road-scene">
                  <div class="track-rider-actor" style="--rider-pos:${pct}%;">
                    <div class="track-rider-sprite-wrap">
                      <div class="track-rider-wind" aria-hidden="true">
                        <span></span><span></span><span></span>
                      </div>
                      <img src="assets/delivery-rider.png" alt="Delivery rider" class="track-rider-img" />
                    </div>
                    <div class="track-rider-shadow"></div>
                  </div>

                  <div class="track-road-track">
                    <div class="track-road-dashes"></div>
                    <div class="track-road-fill" style="--rider-pos:${pct}%;"></div>
                    <span class="track-endpoint-dot start" aria-hidden="true"></span>
                    <span class="track-endpoint-dot end" aria-hidden="true"></span>
                  </div>
                </div>

                <div class="track-road-labels">
                  <span class="track-road-end"><i class="fa-solid fa-store"></i> Khante Pinte</span>
                  <span class="track-road-end"><i class="fa-solid fa-house"></i> Your Pin</span>
                </div>
              </div>
            </div>
          `
        }
      </div>

      ${!isCancelled ? `
        <!-- CONNECTED ORDER TIMELINE -->
        <div class="track-timeline-card">
          <div class="track-section-head">
            <span class="track-section-title"><i class="fa-solid fa-list-check"></i> Order Progress</span>
            <span class="track-step-counter">Step ${safeIdx + 1} of ${ORDER_STATUSES.length}</span>
          </div>
          <div class="track-timeline">
            ${ORDER_STATUSES.map((st, i) => {
              const isDone = i < safeIdx;
              const isCurr = i === safeIdx;
              const cls = isDone ? 'done' : (isCurr ? 'current' : '');
              const stepHint = isCurr ? getTrackStatusCopy(st.key).sub : '';
              return `
                <div class="tl-step ${cls}">
                  <div class="tl-node"><i class="fa-solid ${isDone ? 'fa-check' : st.icon}"></i></div>
                  <div class="tl-body">
                    <div>
                      <div class="tl-label">${st.label}</div>
                      ${stepHint ? `<div class="tl-hint">${stepHint}</div>` : ''}
                    </div>
                    ${isDone ? `<span class="tl-badge done">Done</span>` : (isCurr ? `<span class="tl-badge current">Active</span>` : '')}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      <!-- ASSIGNED RIDER -->
      <div class="track-rider-card ${rider ? '' : 'waiting'}">
        ${rider
          ? `
            <div class="track-rider-info">
              <div class="track-rider-avatar">
                <img src="assets/delivery-rider.png" alt="Rider" />
              </div>
              <div>
                <div style="font-weight:700; font-size:0.9rem; color:var(--cream);">${escapeHtml(rider.full_name)}</div>
                <div style="font-size:0.75rem; color:var(--text-muted);">${escapeHtml(rider.vehicle)} • Verified Rider</div>
              </div>
            </div>
            <a href="tel:${escapeHtml(rider.phone)}" class="btn btn-outline btn-sm track-rider-call">
              <i class="fa-solid fa-phone"></i> Call ${escapeHtml(rider.phone)}
            </a>
          `
          : `<div style="font-size:0.8rem; color:var(--text-muted); display:flex; align-items:center; gap:9px;"><i class="fa-solid fa-motorcycle" style="color:var(--crimson);"></i> Waiting for Khante Pinte to assign a verified rider...</div>`
        }
      </div>

      <!-- REAL PINNED LOCATION MAP -->
      <div class="track-map-card">
        <div class="track-map-head">
          <div class="track-map-title">
            <i class="fa-solid fa-map-location-dot"></i>
            <span>${escapeHtml(order.location_address)}</span>
          </div>
          <div class="track-map-actions">
            <a href="${gmapsUrl}" target="_blank" rel="noopener" class="btn btn-ghost btn-sm">
              <i class="fa-solid fa-arrow-up-right-from-square"></i> Google Maps
            </a>
            ${canEditLocation ? `
              <button type="button" class="btn btn-outline btn-sm" onclick="toggleTrackLocationEditor()">
                <i class="fa-solid fa-location-crosshairs"></i> Update Pin
              </button>
            ` : ''}
          </div>
        </div>
        <div class="map-shell">
          <div id="trackLeafletMap" class="leaflet-map-container track-map"></div>
        </div>
      </div>

      <!-- LOCATION UPDATE DRAWER -->
      <div id="trackEditLocationBox" class="location-box hidden">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          <strong style="font-size:0.84rem;">Update Delivery Location</strong>
          <button type="button" class="btn btn-ghost btn-sm" onclick="useGpsForTrackUpdate()">
            <i class="fa-solid fa-location-crosshairs"></i> Use My GPS
          </button>
        </div>
        <div id="trackEditMapEl" class="leaflet-map-container"></div>
        <input type="text" id="teAddress" class="form-input" value="${escapeHtml(order.location_address)}" placeholder="Exact delivery address" />
        <input type="text" id="teLandmark" class="form-input" value="${escapeHtml(order.landmark || '')}" placeholder="Nearby landmark" />
        <input type="text" id="teNote" class="form-input" value="${escapeHtml(order.location_note || '')}" placeholder="Delivery instructions" />
        ${!currentUser ? `<input type="tel" id="teVerifyPhone" class="form-input" placeholder="Confirm order phone number to save change" />` : ''}
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn btn-primary btn-sm" onclick="saveUpdatedTrackLocation()"><i class="fa-solid fa-check"></i> Save Location</button>
          <button type="button" class="btn btn-ghost btn-sm" onclick="toggleTrackLocationEditor()">Cancel</button>
        </div>
      </div>

      <!-- ADDRESS & ITEMS -->
      <div class="track-meta-grid">
        <div class="track-detail-card">
          <div class="track-detail-heading"><i class="fa-solid fa-user"></i> Delivery Details</div>
          <div><strong style="color:var(--cream);">${escapeHtml(order.customer_name)}</strong> • ${escapeHtml(order.customer_phone)}</div>
          <div><i class="fa-solid fa-location-dot" style="color:var(--crimson); margin-right:4px;"></i>${escapeHtml(order.location_address)}</div>
          ${(order.landmark || order.location_note) ? `
            <div class="note-box" style="margin-top:2px;">
              ${order.landmark ? `<strong>Landmark:</strong> ${escapeHtml(order.landmark)}<br/>` : ''}
              ${order.location_note ? `<strong>Note:</strong> ${escapeHtml(order.location_note)}` : ''}
            </div>
          ` : ''}
        </div>
        <div class="track-detail-card">
          <div class="track-detail-heading"><i class="fa-solid fa-receipt"></i> Order Summary</div>
          <div class="track-items-list">
            ${(order.items || []).map(it => `<div class="track-item-row"><span><span class="track-qty-pill">${it.qty}×</span>${escapeHtml(it.name)}</span><span>${formatRs(it.price * it.qty)}</span></div>`).join('')}
            <div class="track-bill-divider"></div>
            <div class="track-item-row"><span>Delivery Charge</span><span>${formatRs(order.delivery_fee)}</span></div>
            ${Number(order.discount || 0) > 0 ? `<div class="track-item-row" style="color:var(--open-text);"><span>Voucher${order.voucher_code ? ` (${escapeHtml(order.voucher_code)})` : ''}</span><span>- ${formatRs(order.discount)}</span></div>` : ''}
            ${Number(order.rider_tip || 0) > 0 ? `<div class="track-item-row" style="color:var(--crimson);"><span><i class="fa-solid fa-heart"></i> Tip to Rider</span><span>+ ${formatRs(order.rider_tip)}</span></div>` : ''}
            <div class="track-bill-divider"></div>
            <div class="track-bill-total"><span>Total</span><span style="color:var(--crimson);">${formatRs(order.total)}</span></div>
          </div>
        </div>
      </div>
    </div>
  `;

  // Mount real Leaflet map showing the order's actual coordinates
  setTimeout(() => mountTrackedOrderMap(order.lat, order.lng, order.location_address), 60);
}

function mountTrackedOrderMap(lat, lng, label) {
  const el = document.getElementById('trackLeafletMap');
  if (!el || typeof L === 'undefined') return;
  if (trackMap) {
    trackMap.remove();
    trackMap = null;
  }
  trackMap = L.map(el, { zoomControl: true, attributionControl: false }).setView([lat, lng], 16);
  const { street } = createModernTileLayers();
  street.addTo(trackMap);

  const kLat = Number(storeSettings.kitchen_lat ?? 26.5294);
  const kLng = Number(storeSettings.kitchen_lng ?? 87.2799);
  L.marker([kLat, kLng], { icon: createKitchenPinIcon() }).addTo(trackMap).bindPopup('<strong>Khante Pinte Kitchen</strong>');
  const dKm = haversineKmClient(kLat, kLng, lat, lng);
  if (dKm !== null && dKm <= 25) {
    L.polyline([[kLat, kLng], [lat, lng]], { color: '#772728', weight: 3, opacity: 0.8, dashArray: '7, 7' }).addTo(trackMap);
    trackMap.fitBounds([[kLat, kLng], [lat, lng]], { padding: [36, 36], maxZoom: 16 });
  }

  trackMarker = L.marker([lat, lng], { icon: createKpPinIcon() })
    .addTo(trackMap)
    .bindPopup(`<strong>Delivery Pin</strong><br/>${escapeHtml(label || '')}`)
    .openPopup();

  setTimeout(() => {
    if (trackMap) trackMap.invalidateSize();
  }, 180);
}

function toggleTrackLocationEditor() {
  const box = document.getElementById('trackEditLocationBox');
  if (!box || !trackedOrder) return;
  const opening = box.classList.contains('hidden');
  box.classList.toggle('hidden', !opening);
  if (opening) {
    trackEditLat = trackedOrder.lat;
    trackEditLng = trackedOrder.lng;
    setTimeout(() => {
      const el = document.getElementById('trackEditMapEl');
      if (!el || typeof L === 'undefined') return;
      if (trackEditMap) { trackEditMap.remove(); trackEditMap = null; }
      trackEditMap = L.map(el, { zoomControl: true, attributionControl: false }).setView([trackEditLat, trackEditLng], 16);
      const { street } = createModernTileLayers();
      street.addTo(trackEditMap);
      trackEditMarker = L.marker([trackEditLat, trackEditLng], { draggable: true, icon: createKpPinIcon() }).addTo(trackEditMap);
      trackEditMarker.on('dragend', async () => {
        const p = trackEditMarker.getLatLng();
        trackEditLat = Number(p.lat.toFixed(6));
        trackEditLng = Number(p.lng.toFixed(6));
        document.getElementById('teAddress').value = await reverseGeocodeNepal(trackEditLat, trackEditLng);
      });
      trackEditMap.on('click', async (ev) => {
        trackEditLat = Number(ev.latlng.lat.toFixed(6));
        trackEditLng = Number(ev.latlng.lng.toFixed(6));
        trackEditMarker.setLatLng([trackEditLat, trackEditLng]);
        document.getElementById('teAddress').value = await reverseGeocodeNepal(trackEditLat, trackEditLng);
      });
    }, 120);
  }
}

function useGpsForTrackUpdate() {
  if (!isGpsSecureOrigin()) return showToast('Auto-GPS requires HTTPS. Drag the map pin to set your location.', 'info');
  if (!navigator.geolocation) return showToast('GPS unavailable on this browser.', 'error');
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      trackEditLat = Number(pos.coords.latitude.toFixed(6));
      trackEditLng = Number(pos.coords.longitude.toFixed(6));
      if (trackEditMap && trackEditMarker) {
        trackEditMap.setView([trackEditLat, trackEditLng], 16);
        trackEditMarker.setLatLng([trackEditLat, trackEditLng]);
      }
      document.getElementById('teAddress').value = await reverseGeocodeNepal(trackEditLat, trackEditLng);
      showToast('GPS coordinates captured!', 'success');
    },
    () => showToast('Could not read GPS location.', 'error'),
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

async function saveUpdatedTrackLocation() {
  if (!trackedOrder) return;
  const address = document.getElementById('teAddress').value.trim();
  const landmark = document.getElementById('teLandmark').value.trim();
  const note = document.getElementById('teNote').value.trim();
  const verifyPhone = document.getElementById('teVerifyPhone')?.value.trim() || trackedOrder.customer_phone;

  try {
    const res = await callKhanteApi({
      action: 'update_order_location',
      order_code: trackedOrder.order_code,
      verify_phone: verifyPhone,
      location_address: address,
      lat: trackEditLat,
      lng: trackEditLng,
      landmark,
      location_note: note
    });
    trackedOrder = res.order;
    showToast('Delivery location updated!', 'success');
    renderTrackedOrderResult();
  } catch (err) {
    showToast(err.message || 'Could not update location.', 'error');
  }
}

/* ==========================================================================
   7. CUSTOMER ACCOUNT VIEW (Profile Picture, Edit Profile, Saved Addresses & Orders)
   ========================================================================== */
function setAccountTab(tab) {
  accountTab = tab === 'addresses' ? 'addresses' : 'orders';
  renderAccountView();
}

function openProfileModal() {
  if (!currentUser) return openAuthModal(false);
  const displayName = currentProfile?.full_name || currentUser.user_metadata?.full_name || currentUser.email || '';
  const displayPhone = currentProfile?.phone || currentUser.user_metadata?.phone || '';
  const avatarUrl = getUserAvatarUrl();

  pendingAvatarDataUrl = undefined;
  const nameEl = document.getElementById('profEditName');
  const phoneEl = document.getElementById('profEditPhone');
  const emailEl = document.getElementById('profEditEmail');
  const fileEl = document.getElementById('profAvatarFile');
  if (nameEl) nameEl.value = displayName;
  if (phoneEl) phoneEl.value = displayPhone;
  if (emailEl) emailEl.value = currentUser.email || '';
  if (fileEl) fileEl.value = '';

  updateProfileModalAvatarPreview(avatarUrl, displayName);
  openModal('profileModal');
}

function updateProfileModalAvatarPreview(avatarUrl, displayName) {
  const preview = document.getElementById('profModalAvatarPreview');
  const rmBtn = document.getElementById('profRemoveAvatarBtn');
  if (preview) preview.innerHTML = renderAvatarContent(avatarUrl, displayName);
  if (rmBtn) rmBtn.classList.toggle('hidden', !avatarUrl);
}

function compressAvatarFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function handleAvatarFileSelect(event) {
  const file = event.target?.files?.[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    return showToast('Please choose an image file (JPG, PNG, WebP).', 'error');
  }
  try {
    const compressed = await compressAvatarFile(file);
    pendingAvatarDataUrl = compressed;
    const name = (document.getElementById('profEditName')?.value || currentProfile?.full_name || '').trim();
    updateProfileModalAvatarPreview(compressed, name);
    showToast('Photo ready — tap Save Changes to update.', 'info');
  } catch (err) {
    showToast(err.message || 'Could not process image.', 'error');
  }
}

function removeSelectedAvatar() {
  pendingAvatarDataUrl = '';
  const fileEl = document.getElementById('profAvatarFile');
  if (fileEl) fileEl.value = '';
  const name = (document.getElementById('profEditName')?.value || currentProfile?.full_name || '').trim();
  updateProfileModalAvatarPreview('', name);
}

async function saveCustomerProfile(e) {
  e.preventDefault();
  if (!currentUser) return;
  const fullName = (document.getElementById('profEditName')?.value || '').trim();
  const phoneRaw = (document.getElementById('profEditPhone')?.value || '').trim();
  const normalizedPhone = phoneRaw ? normalizeNepalPhoneClient(phoneRaw) : '';

  if (!fullName) return showToast('Enter your full name.', 'error');
  if (phoneRaw && !normalizedPhone) {
    return showToast('Enter a valid 10-digit Nepal mobile number (98/97XXXXXXXX).', 'error');
  }

  const btn = document.getElementById('saveProfileBtn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-inline"></span> Saving...';
  }

  try {
    const payload = {
      full_name: fullName,
      phone: normalizedPhone || ''
    };
    if (pendingAvatarDataUrl !== undefined) {
      payload.avatar_url = pendingAvatarDataUrl;
    }
    await persistCustomerProfileAndAddresses(payload);
    pendingAvatarDataUrl = undefined;

    const coNameIn = document.getElementById('coName');
    const coPhoneIn = document.getElementById('coPhone');
    if (coNameIn) coNameIn.value = fullName;
    if (coPhoneIn && normalizedPhone) coPhoneIn.value = normalizedPhone;

    closeModal('profileModal');
    updateAuthUI();
    renderAccountView();
    if (document.getElementById('cartModal')?.classList.contains('open')) renderCartModal();
    showToast('Profile updated!', 'success');
  } catch (err) {
    showToast(err.message || 'Could not update profile.', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-check"></i> Save Changes';
    }
  }
}

function setAddrModalLabel(lbl) {
  const inp = document.getElementById('accAddrLabel');
  if (inp) inp.value = lbl;
}

function setAddressModalMapStyle(mode) {
  if (!accMap || !accStreetLayer || !accSatLayer) return;
  const isSat = mode === 'sat';
  if (isSat && !accMapIsSat) {
    accMap.removeLayer(accStreetLayer);
    accSatLayer.addTo(accMap);
    accMapIsSat = true;
  } else if (!isSat && accMapIsSat) {
    accMap.removeLayer(accSatLayer);
    accStreetLayer.addTo(accMap);
    accMapIsSat = false;
  }
  document.getElementById('accStyleStreetBtn')?.classList.toggle('active', !accMapIsSat);
  document.getElementById('accStyleSatBtn')?.classList.toggle('active', accMapIsSat);
}

function setAddressModalGpsPill(state, text) {
  const pill = document.getElementById('accGpsStatusPill');
  if (!pill) return;
  pill.className = `map-gps-pill ${state}`;
  if (state === 'searching') {
    pill.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>${escapeHtml(text)}</span>`;
  } else if (state === 'locked') {
    pill.innerHTML = `<i class="fa-solid fa-circle-check"></i><span>${escapeHtml(text)}</span>`;
  } else {
    pill.innerHTML = `<i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i><span>${escapeHtml(text)}</span>`;
  }
}

function stopAddressGpsWatch() {
  if (accGpsWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(accGpsWatchId);
    accGpsWatchId = null;
  }
  if (accGpsTimeoutId !== null) {
    clearTimeout(accGpsTimeoutId);
    accGpsTimeoutId = null;
  }
}

function destroyAddressModalMap() {
  stopAddressGpsWatch();
  if (accMap) {
    accMap.remove();
    accMap = null;
    accMarker = null;
    accAccuracyCircle = null;
    accStreetLayer = null;
    accSatLayer = null;
    accMapIsSat = false;
  }
}

function openAddressModal(addressId = null, fromCheckout = false, prefill = null) {
  if (!currentUser) return openAuthModal(fromCheckout);
  editingAddressId = addressId;
  addressModalFromCheckout = !!fromCheckout;

  const existing = addressId ? savedAddresses.find(a => a.id === addressId) : null;
  const src = existing || prefill || {};
  const hasExplicitCoords = Number.isFinite(Number(src.lat)) && Number.isFinite(Number(src.lng));

  destroyAddressModalMap();
  accSelectedLat = hasExplicitCoords ? Number(src.lat) : null;
  accSelectedLng = hasExplicitCoords ? Number(src.lng) : null;

  const titleEl = document.getElementById('addressModalTitle');
  if (titleEl) {
    titleEl.innerHTML = existing
      ? `<i class="fa-solid fa-pen"></i> EDIT "${escapeHtml(existing.label.toUpperCase())}"`
      : '<i class="fa-solid fa-location-dot"></i> ADD SAVED ADDRESS';
  }

  document.getElementById('accAddrLabel').value = src.label || 'Home';
  document.getElementById('accAddrStreet').value = src.address || '';
  document.getElementById('accAddrLandmark').value = src.landmark || '';
  document.getElementById('accAddrNote').value = src.location_note || '';
  document.getElementById('accGeoSearch').value = '';
  document.getElementById('accGeoResults').classList.add('hidden');
  document.getElementById('accAddrDefault').checked = existing ? !!existing.is_default : savedAddresses.length === 0;

  openModal('addressModal');
  setTimeout(() => {
    initAddressModalLeafletMap();
    if (hasExplicitCoords) {
      setAddressModalPin(accSelectedLat, accSelectedLng, false, null);
      setAddressModalGpsPill('locked', existing ? `Saved: ${existing.label} (Drag to adjust)` : 'Pinned Location (Drag to adjust)');
    } else {
      autoDetectGpsAddressModal(false);
    }
    setTimeout(() => accMap?.invalidateSize(), 240);
  }, 180);
}

function closeAddressModal() {
  editingAddressId = null;
  addressModalFromCheckout = false;
  destroyAddressModalMap();
  closeModal('addressModal');
}

function initAddressModalLeafletMap() {
  const mapEl = document.getElementById('accAddressMap');
  if (!mapEl || typeof L === 'undefined') return;

  if (!accMap) {
    const saved = loadLocalJson(LAST_GPS_KEY, null);
    const kLat = Number(storeSettings.kitchen_lat ?? 26.5294);
    const kLng = Number(storeSettings.kitchen_lng ?? 87.2799);
    const initLat = accSelectedLat ?? (saved ? saved.lat : kLat);
    const initLng = accSelectedLng ?? (saved ? saved.lng : kLng);
    const initZoom = (accSelectedLat !== null || saved) ? 16 : 15;

    accMap = L.map(mapEl, { zoomControl: true, attributionControl: false }).setView([initLat, initLng], initZoom);
    const layers = createModernTileLayers();
    accStreetLayer = layers.street;
    accSatLayer = layers.sat;
    accStreetLayer.addTo(accMap);
    accMapIsSat = false;
    document.getElementById('accStyleStreetBtn')?.classList.add('active');
    document.getElementById('accStyleSatBtn')?.classList.remove('active');

    accMap.on('click', async (e) => {
      stopAddressGpsWatch();
      await setAddressModalPin(e.latlng.lat, e.latlng.lng, true, null);
      setAddressModalGpsPill('manual', 'Custom Pin Set (Drag to adjust)');
    });
  } else {
    accMap.invalidateSize();
  }
}

async function setAddressModalPin(lat, lng, autoReverseGeocode = true, accuracyMeters = null) {
  accSelectedLat = Number(Number(lat).toFixed(6));
  accSelectedLng = Number(Number(lng).toFixed(6));

  if (accMap) {
    accMap.setView([accSelectedLat, accSelectedLng], 17, { animate: true });
    if (!accMarker) {
      accMarker = L.marker([accSelectedLat, accSelectedLng], {
        draggable: true,
        icon: createKpPinIcon()
      }).addTo(accMap);
      accMarker.on('dragend', async () => {
        stopAddressGpsWatch();
        const pos = accMarker.getLatLng();
        await setAddressModalPin(pos.lat, pos.lng, true, null);
        setAddressModalGpsPill('manual', 'Pin Adjusted');
      });
    } else {
      accMarker.setLatLng([accSelectedLat, accSelectedLng]);
    }

    if (accAccuracyCircle) {
      accMap.removeLayer(accAccuracyCircle);
      accAccuracyCircle = null;
    }
    if (accuracyMeters && accuracyMeters <= 250) {
      accAccuracyCircle = L.circle([accSelectedLat, accSelectedLng], {
        radius: accuracyMeters,
        color: '#772728',
        fillColor: '#772728',
        fillOpacity: 0.10,
        weight: 1.5
      }).addTo(accMap);
    }
  }

  if (autoReverseGeocode) {
    const streetEl = document.getElementById('accAddrStreet');
    const resolved = await reverseGeocodeNepal(accSelectedLat, accSelectedLng);
    if (streetEl) streetEl.value = resolved;
    const readout = document.getElementById('accAddrCoordReadout');
    if (readout) {
      readout.innerHTML = `<i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> <strong>${escapeHtml(resolved)}</strong> — drag pin or tap map to adjust doorstep`;
    }
    if (accuracyMeters !== null) {
      setAddressModalGpsPill('locked', resolved);
    }
  }
}

function autoDetectGpsAddressModal(forceRefresh = false) {
  initAddressModalLeafletMap();
  const fab = document.getElementById('accLocateFab');
  if (fab) fab.classList.add('locating');

  if (!isGpsSecureOrigin()) {
    if (fab) fab.classList.remove('locating');
    setAddressModalGpsPill('manual', 'Open over HTTPS for GPS — or tap map');
    if (forceRefresh) showToast('Phone GPS requires an HTTPS link. Tap the map or search your area above.', 'info');
    return;
  }
  if (!navigator.geolocation) {
    if (fab) fab.classList.remove('locating');
    setAddressModalGpsPill('manual', 'Tap map or search area above');
    if (forceRefresh) showToast('GPS unavailable on this browser.', 'info');
    return;
  }

  stopAddressGpsWatch();
  setAddressModalGpsPill('searching', 'Detecting exact GPS...');
  let bestFix = null;

  const finalizeFix = async (fix, isFinal) => {
    const acc = fix.coords.accuracy;
    setAddressModalGpsPill('locked', 'Exact GPS detected');
    await setAddressModalPin(fix.coords.latitude, fix.coords.longitude, true, acc);
    if (isFinal) {
      stopAddressGpsWatch();
      if (fab) fab.classList.remove('locating');
      if (forceRefresh) showToast('Exact GPS location detected!', 'success');
    }
  };

  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      bestFix = pos;
      const acc = pos.coords.accuracy || 999;
      await finalizeFix(pos, acc <= 25);
      if (acc > 25) {
        accGpsWatchId = navigator.geolocation.watchPosition(
          async (p2) => {
            const acc2 = p2.coords.accuracy || 999;
            if (!bestFix || acc2 < (bestFix.coords.accuracy || 999)) {
              bestFix = p2;
              await finalizeFix(p2, acc2 <= 25);
            }
          },
          () => { stopAddressGpsWatch(); if (fab) fab.classList.remove('locating'); },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
        );
        accGpsTimeoutId = setTimeout(() => {
          if (bestFix) finalizeFix(bestFix, true);
          else { stopAddressGpsWatch(); if (fab) fab.classList.remove('locating'); }
        }, 6500);
      }
    },
    (err) => {
      stopAddressGpsWatch();
      if (fab) fab.classList.remove('locating');
      setAddressModalGpsPill('manual', err?.code === 1 ? 'GPS permission blocked — tap map' : 'Weak GPS — tap map or search');
      if (forceRefresh) showToast('Could not read GPS. Tap the map or search your area above.', 'info');
    },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 9000 }
  );
}

async function searchAccountAddress() {
  const q = (document.getElementById('accGeoSearch')?.value || '').trim();
  const box = document.getElementById('accGeoResults');
  if (!q || !box) return;
  box.classList.remove('hidden');
  box.innerHTML = `<div style="font-size:0.76rem; color:var(--text-muted); padding:6px;">Searching Nepal locations...</div>`;
  const results = await searchAddressNepal(q);
  if (!results.length) {
    box.innerHTML = `<div style="font-size:0.76rem; color:var(--text-muted); padding:6px;">No matching places found. Try a nearby chowk or main road.</div>`;
    return;
  }
  window._accGeoResults = results;
  box.innerHTML = results.map((r, idx) => `
    <button type="button" class="geo-result-btn" onclick="pickAccountAddressSearch(${Number(r.lat)}, ${Number(r.lon)}, ${idx})">
      <i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> ${escapeHtml(r.display_name)}
    </button>
  `).join('');
}

async function pickAccountAddressSearch(lat, lng, idx) {
  const r = (window._accGeoResults || [])[idx];
  const box = document.getElementById('accGeoResults');
  if (box) box.classList.add('hidden');
  stopAddressGpsWatch();
  initAddressModalLeafletMap();
  const shortLabel = r?.display_name
    ? r.display_name.split(',').slice(0, 3).join(', ').trim()
    : 'Selected Location';
  await setAddressModalPin(lat, lng, false, null);
  setAddressModalGpsPill('locked', shortLabel);
  const streetIn = document.getElementById('accAddrStreet');
  if (streetIn) streetIn.value = shortLabel;
}

async function saveAccountAddress(e) {
  e.preventDefault();
  if (!currentUser) return;
  const label = (document.getElementById('accAddrLabel')?.value || '').trim() || 'Home';
  const address = (document.getElementById('accAddrStreet')?.value || '').trim();
  const landmark = (document.getElementById('accAddrLandmark')?.value || '').trim();
  const location_note = (document.getElementById('accAddrNote')?.value || '').trim();
  const makeDefault = !!document.getElementById('accAddrDefault')?.checked;

  if (accSelectedLat === null || accSelectedLng === null) {
    return showToast('Tap the map or Auto Detect Location to pin the delivery location.', 'error');
  }
  if (!address) return showToast('Enter the street/delivery address.', 'error');

  const btn = document.getElementById('saveAddressBtn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-inline"></span> Saving...';
  }

  try {
    const id = editingAddressId || `addr_${Date.now()}`;
    const entry = {
      id,
      label,
      address,
      lat: accSelectedLat,
      lng: accSelectedLng,
      landmark,
      location_note,
      is_default: makeDefault || savedAddresses.length === 0
    };

    let next = editingAddressId
      ? savedAddresses.map(a => (a.id === editingAddressId ? entry : a))
      : [...savedAddresses, entry];

    if (entry.is_default) {
      next = next.map(a => ({ ...a, is_default: a.id === entry.id }));
    }

    const fromCheckout = addressModalFromCheckout;
    await persistCustomerProfileAndAddresses({ saved_addresses: next });
    closeAddressModal();

    if (fromCheckout && document.getElementById('cartModal')?.classList.contains('open')) {
      await applySavedAddressToCheckout(entry, false);
    } else if (document.getElementById('cartModal')?.classList.contains('open')) {
      renderCartModal();
    }
    if (currentView === 'account') renderAccountView();
    showToast(`Address "${label}" saved!`, 'success');
  } catch (err) {
    showToast(err.message || 'Could not save address.', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-check"></i> Save Address';
    }
  }
}

async function setDefaultSavedAddress(addressId) {
  if (!currentUser) return;
  const next = savedAddresses.map(a => ({ ...a, is_default: a.id === addressId }));
  try {
    await persistCustomerProfileAndAddresses({ saved_addresses: next });
    renderAccountView();
    if (document.getElementById('cartModal')?.classList.contains('open')) renderCartModal();
    showToast('Default delivery address updated!', 'success');
  } catch (err) {
    showToast(err.message || 'Could not update default address.', 'error');
  }
}

async function deleteSavedAddress(addressId) {
  if (!currentUser) return;
  const next = savedAddresses.filter(a => a.id !== addressId);
  if (selectedCheckoutAddressId === addressId) selectedCheckoutAddressId = null;
  try {
    await persistCustomerProfileAndAddresses({ saved_addresses: next });
    renderAccountView();
    if (document.getElementById('cartModal')?.classList.contains('open')) renderCartModal();
    showToast('Saved address removed.', 'info');
  } catch (err) {
    showToast(err.message || 'Could not delete address.', 'error');
  }
}

function renderAccountView() {
  const wrap = document.getElementById('accountContent');
  if (!wrap) return;

  if (!currentUser) {
    wrap.innerHTML = `
      <div class="panel gate-card">
        <i class="fa-regular fa-user" style="font-size:2.2rem; color:var(--amber); margin-bottom:10px;"></i>
        <h2 class="panel-title" style="justify-content:center; margin-bottom:6px;">CUSTOMER ACCOUNT</h2>
        <p class="panel-sub" style="margin-bottom:16px;">Sign in with Google or Email to manage your profile, saved addresses, and order history.</p>
        <div style="display:flex; flex-direction:column; gap:8px;">
          <button class="btn btn-primary btn-block" onclick="openAuthModal(false)">Login / Sign Up</button>
          <button class="btn btn-ghost btn-block" onclick="switchCustomerView('menu')">Browse Menu as Guest</button>
        </div>
      </div>
    `;
    return;
  }

  const displayName = currentProfile?.full_name || currentUser.user_metadata?.full_name || currentUser.email;
  const displayPhone = currentProfile?.phone || currentUser.user_metadata?.phone || '';
  const avatarUrl = getUserAvatarUrl();

  wrap.innerHTML = `
    <div class="panel">
      <div class="panel-head">
        <div style="display:flex; align-items:center; gap:14px;">
          <div class="profile-avatar-wrap">
            <div class="avatar-circle profile-avatar-lg">${renderAvatarContent(avatarUrl, displayName)}</div>
            <button type="button" class="profile-avatar-edit-btn" onclick="openProfileModal()" title="Change Profile Photo" aria-label="Change Profile Photo">
              <i class="fa-solid fa-camera"></i>
            </button>
          </div>
          <div>
            <h2 class="panel-title">${escapeHtml(displayName)}</h2>
            <p class="panel-sub">${escapeHtml(currentUser.email || '')}</p>
            <p class="panel-sub" style="margin-top:2px;">
              ${displayPhone
                ? `<i class="fa-solid fa-phone" style="color:var(--crimson);"></i> ${escapeHtml(displayPhone)}`
                : `<button type="button" class="toggle-link" style="font-size:0.76rem;" onclick="openProfileModal()"><i class="fa-solid fa-plus"></i> Add phone number</button>`
              }
            </p>
          </div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
          <button class="btn btn-outline btn-sm" onclick="openProfileModal()">
            <i class="fa-solid fa-user-pen"></i> Edit Profile
          </button>
          <button class="btn btn-danger btn-sm" onclick="logoutCustomer()"><i class="fa-solid fa-right-from-bracket"></i> Sign Out</button>
        </div>
      </div>

      <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:10px 12px; margin-bottom:14px; background-color:var(--bg); border:1px solid var(--border); border-radius:var(--radius-md);">
        <div style="font-size:0.82rem;">
          <strong><i class="fa-solid fa-circle-half-stroke" style="color:var(--amber);"></i> Appearance</strong>
          <span style="color:var(--text-muted); font-size:0.74rem; margin-left:6px;">Default follows your device theme</span>
        </div>
        ${renderThemeSwitcherHtml(false)}
      </div>

      <div class="tabs-bar">
        <button class="tab-btn ${accountTab === 'orders' ? 'active' : ''}" onclick="setAccountTab('orders')">
          <i class="fa-solid fa-receipt"></i> My Orders (${userOrders.length})
        </button>
        <button class="tab-btn ${accountTab === 'addresses' ? 'active' : ''}" onclick="setAccountTab('addresses')">
          <i class="fa-solid fa-bookmark"></i> Saved Addresses (${savedAddresses.length})
        </button>
      </div>

      ${accountTab === 'addresses' ? `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:12px; flex-wrap:wrap;">
          <span style="font-size:0.82rem; color:var(--text-muted);">Choose your default address for faster 1-tap checkout.</span>
          <button class="btn btn-primary btn-sm" onclick="openAddressModal(null, false)">
            <i class="fa-solid fa-plus"></i> Add Address
          </button>
        </div>
        ${savedAddresses.length === 0
          ? `<div class="empty-state"><i class="fa-solid fa-map-pin"></i>No saved addresses yet.<br/><button class="btn btn-primary btn-sm" style="margin-top:12px;" onclick="openAddressModal(null, false)">Add Your First Address</button></div>`
          : `<div class="account-address-grid">
              ${savedAddresses.map(a => `
                <div class="order-card" style="margin:0;">
                  <div class="order-head">
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                      <strong style="color:var(--crimson);"><i class="fa-solid ${addressIconClass(a.label)}"></i> ${escapeHtml(a.label)}</strong>
                      ${a.is_default ? `<span class="verify-badge ok"><i class="fa-solid fa-star"></i> Default</span>` : ''}
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                      ${!a.is_default ? `<button type="button" class="btn btn-ghost btn-sm" onclick="setDefaultSavedAddress('${escapeHtml(a.id)}')">Set Default</button>` : ''}
                      <button type="button" class="btn btn-outline btn-sm" onclick="openAddressModal('${escapeHtml(a.id)}', false)" aria-label="Edit address"><i class="fa-solid fa-pen"></i></button>
                      <button type="button" class="btn btn-danger btn-sm" onclick="deleteSavedAddress('${escapeHtml(a.id)}')" aria-label="Delete address"><i class="fa-solid fa-trash"></i></button>
                    </div>
                  </div>
                  <div style="font-size:0.86rem; font-weight:600;">${escapeHtml(a.address)}</div>
                  ${(a.landmark || a.location_note) ? `
                    <div style="font-size:0.76rem; color:var(--text-muted);">
                      ${a.landmark ? `Landmark: ${escapeHtml(a.landmark)}` : ''}${a.landmark && a.location_note ? ' • ' : ''}${a.location_note ? escapeHtml(a.location_note) : ''}
                    </div>
                  ` : ''}
                </div>
              `).join('')}
            </div>`
        }
      ` : `
        ${userOrders.length === 0
          ? `<div class="empty-state"><i class="fa-solid fa-receipt"></i>You haven't placed an order yet.</div>`
          : userOrders.map(o => `
              <div class="order-card">
                <div class="order-head">
                  <div>
                    <strong>${escapeHtml(o.order_code)}</strong> <span class="status-pill status-${o.status}" style="margin-left:6px;">${o.status.replace(/_/g, ' ')}</span>
                    <div style="font-size:0.75rem; color:var(--text-muted);">${formatOrderTime(o.created_at)} • ${escapeHtml(o.location_address)}</div>
                  </div>
                  <div style="display:flex; align-items:center; gap:8px;">
                    <strong style="color:var(--amber);">${formatRs(o.total)}</strong>
                    <button class="btn btn-outline btn-sm" onclick="fetchTrackedOrder('${escapeHtml(o.order_code)}'); switchCustomerView('track');">Track</button>
                  </div>
                </div>
                <div style="font-size:0.8rem; color:var(--text-secondary);">${(o.items || []).map(i => `${i.qty}× ${escapeHtml(i.name)}`).join(', ')}</div>
              </div>
            `).join('')
        }
      `}
    </div>
  `;
}

async function handlePaymentReturnCallback() {
  const params = new URLSearchParams(window.location.search);
  const payStatus = (params.get('pay_status') || '').toLowerCase();
  const orderCode = (params.get('order') || '').trim().toUpperCase();
  if (!payStatus || !orderCode) return;

  // Clean URL query params immediately so refresh won't re-trigger
  const cleanUrl = window.location.origin + window.location.pathname;
  window.history.replaceState({}, document.title, cleanUrl);

  if (payStatus === 'failed') {
    showToast(`Payment was cancelled or failed for ${orderCode}.`, 'error');
    switchCustomerView('track');
    await fetchTrackedOrder(orderCode);
    return;
  }

  if (['esewa', 'khalti', 'fonepay', 'success'].includes(payStatus)) {
    showToast(`Verifying payment for ${orderCode}...`, 'info');
    try {
      const payload = {
        action: 'verify_payment',
        provider: payStatus === 'success' ? 'esewa' : payStatus,
        order_code: orderCode,
        data: params.get('data') || '',
        pidx: params.get('pidx') || '',
        PRN: params.get('PRN') || '',
        BID: params.get('BID') || '',
        UID: params.get('UID') || '',
        PS: params.get('PS') || '',
        RC: params.get('RC') || '',
        BC: params.get('BC') || '',
        INI: params.get('INI') || '',
        P_AMT: params.get('P_AMT') || '',
        R_AMT: params.get('R_AMT') || '',
        DV: params.get('DV') || ''
      };
      const res = await callKhanteApi(payload);
      if (res.verified) {
        showToast(`Payment verified for ${orderCode} (Ref #${res.ref_id || 'OK'})!`, 'success');
      } else {
        showToast(`Could not verify payment for ${orderCode}.`, 'error');
      }
    } catch (err) {
      showToast(err.message || 'Payment verification failed.', 'error');
    }
    switchCustomerView('track');
    await fetchTrackedOrder(orderCode);
  }
}

/* ==========================================================================
   8. BOOTSTRAP
   ========================================================================== */
document.addEventListener('DOMContentLoaded', () => {
  // Run menu load & session check in parallel for instant startup
  loadMenuAndSettings();
  handlePaymentReturnCallback();
  sb.auth.getSession().then(({ data: { session } }) => handleAuthSessionChange(session));

  sb.auth.onAuthStateChange((event, sess) => {
    if ((event === 'USER_UPDATED' || event === 'TOKEN_REFRESHED') && currentUser && sess?.user?.id === currentUser.id) {
      currentUser = sess.user;
      syncThemeForSession(currentUser);
      updateAuthUI();
      return;
    }
    handleAuthSessionChange(sess);
  });

  setupRealtime();
  setInterval(updateClockUI, 1000);
});
