/* ==========================================================================
   KHANTE PINTE — Production Customer Storefront (index.html + Supabase)
   Real Google Auth & Email OTP, Real Leaflet/OSM GPS Maps, Rs. 150 Delivery,
   Live Supabase Order Tracking & Realtime Updates
   ========================================================================== */

const MENU_CACHE_KEY = 'kp_cached_menu_v3';
const SETTINGS_CACHE_KEY = 'kp_cached_settings_v1';
const ZONES_CACHE_KEY = 'kp_cached_zones_v1';
const ACCOUNT_SUBTAB_KEY = 'kp_account_subtab_v1';
const CUSTOMER_VIEW_KEY = 'kp_customer_view_v1';
const VALID_ACCOUNT_SUBTABS = ['profile', 'edit', 'password', 'orders', 'addresses', 'rewards'];
const ALL_MENU_CATEGORY_PRIORITY = {
  momo: 1,
  khaja: 2,
  starter: 3,
  shitan: 4,
  bhojan: 5,
  curry: 6,
  pizza: 7,
  burger: 8,
  salad: 9,
  sweets: 10,
  beverages: 11,
  liquors: 12,
  party: 13,
  cigarettes: 14
};

let menuItems = loadLocalJson(MENU_CACHE_KEY, []);
let deliveryZones = loadLocalJson(ZONES_CACHE_KEY, []);
let storeSettings = loadLocalJson(SETTINGS_CACHE_KEY, {
  hours_override: 'auto',
  customer_ui_mode: 'v1',
  delivery_fee: 150,
  short_delivery_fee: 100,
  long_delivery_fee: 150,
  short_ride_km: 3,
  kitchen_lat: 26.5294,
  kitchen_lng: 87.2799
});
let lastKnownStoreOpen = null;
let v2BannerIndex = 0;
let v2BannerTimer = null;
let v2BannerTotal = 0;
let publicGateways = [];
let currentUser = null;
let currentProfile = null;
let userOrders = [];

let cart = loadLocalJson(LOCAL_KEYS.CART, []);
let recentOrderCodes = loadLocalJson(LOCAL_KEYS.RECENT_ORDERS, []);

let currentView = 'menu';
let activeCategory = 'all';
let activeDiet = 'all';
let appliedVoucher = null;
let selectedTip = 0;
let redeemPointsEnabled = false;
let accountSubTab = (() => {
  try {
    const saved = localStorage.getItem(ACCOUNT_SUBTAB_KEY);
    return VALID_ACCOUNT_SUBTABS.includes(saved) ? saved : 'profile';
  } catch { return 'profile'; }
})(); // 'profile' | 'edit' | 'password' | 'orders' | 'addresses' | 'rewards'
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
let trackedOrderPhone = '';
let trackPollTimer = null;
let trackEditMap = null;
let trackEditMarker = null;
let trackEditLat = null;
let trackEditLng = null;

/* ==========================================================================
   1. INITIAL DATA LOAD & REALTIME SUBSCRIPTIONS
   ========================================================================== */
async function loadMenuAndSettings() {
  // Apply cached UI mode, menu & hours IMMEDIATELY (<10ms) before network completes
  applyCustomerUiMode();
  updateClockUI();
  if (menuItems.length > 0) {
    renderV2HomeWidgets();
    renderMenu();
    updateCartBadges();
  }

  try {
    const [menuRes, cfgRes, zonesRes, gwRes] = await Promise.all([
      sb.from('menu_items').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: false }),
      sb.from('store_settings').select('*').eq('id', 1).maybeSingle(),
      sb.from('delivery_zones').select('*').eq('is_active', true).order('charge', { ascending: true }).order('name', { ascending: true }),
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
    if (zonesRes.data) {
      deliveryZones = zonesRes.data;
      saveLocalJson(ZONES_CACHE_KEY, deliveryZones);
    }
    if (gwRes && Array.isArray(gwRes.gateways)) {
      publicGateways = gwRes.gateways;
    }
  } catch (err) {
    // Keep silent on background load failure if cached menu exists
  }
  applyCustomerUiMode();
  updateClockUI();
  renderV2HomeWidgets();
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

let lastSettingsSyncAt = 0;
function applyFreshStoreSettings(fresh) {
  if (!fresh || typeof fresh !== 'object') return;
  const prevMode = storeSettings?.customer_ui_mode || 'v1';
  const prevHours = storeSettings?.hours_override || 'auto';
  const prevUpdated = storeSettings?.updated_at || '';
  const nextMode = fresh.customer_ui_mode === 'v2' ? 'v2' : 'v1';
  const nextHours = fresh.hours_override || 'auto';
  const changed = prevMode !== nextMode || prevHours !== nextHours || prevUpdated !== (fresh.updated_at || '');

  storeSettings = { ...storeSettings, ...fresh, customer_ui_mode: nextMode, hours_override: nextHours };
  saveLocalJson(SETTINGS_CACHE_KEY, storeSettings);

  applyCustomerUiMode();
  updateClockUI();
  updateHeaderMenuUI();
  if (changed) {
    renderV2HomeWidgets();
    renderMenu();
    updateCartBadges();
    if (document.getElementById('cartModal')?.classList.contains('open')) renderCartModal();
    if (currentView === 'account') renderAccountView();
  }
}

async function refreshStoreSettingsLive(force = false) {
  const now = Date.now();
  if (!force && now - lastSettingsSyncAt < 3000) return;
  lastSettingsSyncAt = now;
  try {
    const { data } = await sb.from('store_settings').select('*').eq('id', 1).maybeSingle();
    if (data) applyFreshStoreSettings(data);
  } catch {}
}

async function refreshCustomerProfileLive() {
  if (!currentUser) return;
  try {
    const [{ data: prof }] = await Promise.all([
      sb.from('profiles').select('*').eq('id', currentUser.id).maybeSingle(),
      loadCurrentUserOrders()
    ]);
    if (prof) {
      currentProfile = prof;
      updateAuthUI();
      checkAndCelebrateRewardTier();
    }
    if (currentView === 'account') renderAccountView();
    if (document.getElementById('cartModal')?.classList.contains('open')) updateCartSummaryOnly();
  } catch {}
}

function setupRealtime() {
  sb.channel('kp_customer_realtime')
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'store_settings' }, (payload) => {
      if (payload.new) {
        applyFreshStoreSettings(payload.new);
      }
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'menu_items' }, async () => {
      const { data } = await sb.from('menu_items').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: false });
      if (data) {
        menuItems = data;
        saveLocalJson(MENU_CACHE_KEY, menuItems);
        renderV2HomeWidgets();
        renderMenu();
        updateCartBadges();
      }
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'delivery_zones' }, async () => {
      const { data } = await sb.from('delivery_zones').select('*').eq('is_active', true).order('charge', { ascending: true }).order('name', { ascending: true });
      if (data) {
        deliveryZones = data;
        saveLocalJson(ZONES_CACHE_KEY, deliveryZones);
        if (document.getElementById('cartModal')?.classList.contains('open')) {
          renderCheckoutDeliveryZoneChips();
          updateCartSummaryOnly();
        }
      }
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, async () => {
      if (currentUser) {
        await refreshCustomerProfileLive();
      }
      if (currentView === 'track' && trackedOrder) {
        await fetchTrackedOrder(trackedOrder.order_code, true);
      }
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles' }, async (payload) => {
      if (currentUser && payload?.new?.id === currentUser.id) {
        currentProfile = payload.new;
        updateAuthUI();
        checkAndCelebrateRewardTier();
        if (currentView === 'account') renderAccountView();
        if (document.getElementById('cartModal')?.classList.contains('open')) updateCartSummaryOnly();
      }
    })
    .subscribe();

  // Instant cross-tab sync (when Owner changes settings in another tab on the same device)
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const syncCh = new BroadcastChannel(KP_SETTINGS_CHANNEL_NAME);
      syncCh.onmessage = (ev) => {
        if (ev?.data?.type === 'store_settings_updated' && ev.data.data) {
          applyFreshStoreSettings(ev.data.data);
        }
      };
    }
  } catch {}
  window.addEventListener('storage', (ev) => {
    if (ev.key === SETTINGS_CACHE_KEY || ev.key === 'kp_settings_sync_ping') {
      const fresh = loadLocalJson(SETTINGS_CACHE_KEY, null);
      if (fresh) applyFreshStoreSettings(fresh);
      refreshStoreSettingsLive(true);
    }
  });

  // Keep View 1/View 2, Force Open/Closed/Auto & Reward Points synced across all devices & mobile tab sleep
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refreshStoreSettingsLive(true);
      if (currentUser) refreshCustomerProfileLive();
    }
  });
  window.addEventListener('focus', () => refreshStoreSettingsLive(true));
  window.addEventListener('online', () => refreshStoreSettingsLive(true));
  setInterval(() => {
    if (!document.hidden) refreshStoreSettingsLive(false);
  }, 8000);
}

function isStoreCurrentlyOpen() {
  return getNepalTimeParts(storeSettings.hours_override || 'auto').effectiveOpen;
}

function updateClockUI() {
  const modeOverride = storeSettings.hours_override || 'auto';
  const npt = getNepalTimeParts(modeOverride);
  const badge = document.getElementById('heroStatusBadge');
  const dot = document.getElementById('heroStatusDot');
  const text = document.getElementById('heroStatusText');
  const countdown = document.getElementById('heroCountdown');
  const closedNotice = document.getElementById('cartClosedNotice');
  const menuClosedBanner = document.getElementById('menuClosedBanner');
  const menuClosedBannerSub = document.getElementById('menuClosedBannerSub');
  const v2ClosedBanner = document.getElementById('v2ClosedBanner');
  const v2ClosedBannerTitle = document.getElementById('v2ClosedBannerTitle');
  const v2ClosedBannerSub = document.getElementById('v2ClosedBannerSub');
  const coSubmitBtn = document.getElementById('coSubmitBtn');
  const heroDeliveryRate = document.getElementById('heroDeliveryRateText');
  const v2Dot = document.getElementById('v2StatusDot');
  const v2StatusLbl = document.getElementById('v2StatusLabel');
  const v2StatusChip = document.getElementById('v2StatusChip');
  const hmPill = document.getElementById('hmStoreStatusPill');
  const hmRates = document.getElementById('hmDeliveryRates');

  const sFee = Number(storeSettings.short_delivery_fee ?? 100);
  const lFee = Number(storeSettings.long_delivery_fee ?? storeSettings.delivery_fee ?? 150);
  if (heroDeliveryRate) {
    heroDeliveryRate.textContent = sFee === lFee
      ? `Delivery Rs. ${sFee}`
      : `Delivery Rs. ${Math.min(sFee, lFee)} – Rs. ${Math.max(sFee, lFee)}`;
  }
  if (hmRates) {
    hmRates.textContent = sFee === lFee
      ? `Flat Rs. ${sFee}`
      : `Short Rs. ${sFee} • Long Rs. ${lFee}`;
  }

  if (npt.effectiveOpen) {
    if (badge) badge.classList.add('is-open');
    if (dot) dot.className = 'status-dot open';
    if (v2Dot) v2Dot.className = 'status-dot open';
    if (v2StatusChip) v2StatusChip.classList.add('is-open');
    if (v2StatusLbl) v2StatusLbl.textContent = modeOverride === 'open' && !npt.isScheduleOpen ? 'Open Now' : 'Open';
    if (hmPill) {
      hmPill.className = 'hm-about-pill is-open';
      hmPill.textContent = modeOverride === 'open' && !npt.isScheduleOpen ? 'Open Now (Extended)' : 'Open Now';
    }
    if (text) text.textContent = `OPEN NOW${npt.overrideNote} • Until 4:00 AM NPT`;
    if (countdown) countdown.textContent = npt.isScheduleOpen ? `Closes in ${npt.countdownStr}` : 'Open by store override';
    if (closedNotice) closedNotice.classList.add('hidden');
    if (menuClosedBanner) menuClosedBanner.classList.add('hidden');
    if (v2ClosedBanner) v2ClosedBanner.classList.add('hidden');
    if (coSubmitBtn && !coSubmitBtn.dataset.submitting) {
      coSubmitBtn.disabled = false;
      coSubmitBtn.innerHTML = '<i class="fa-solid fa-check"></i> Place Order';
    }
  } else {
    if (badge) badge.classList.remove('is-open');
    if (dot) dot.className = 'status-dot';
    if (v2Dot) v2Dot.className = 'status-dot';
    if (v2StatusChip) v2StatusChip.classList.remove('is-open');
    if (v2StatusLbl) v2StatusLbl.textContent = modeOverride === 'closed' ? 'Closed' : 'Closed · 9 PM';
    if (hmPill) {
      hmPill.className = 'hm-about-pill is-closed';
      hmPill.textContent = modeOverride === 'closed' ? 'Temporarily Closed' : 'Closed • Opens 9 PM';
    }
    if (text) text.textContent = modeOverride === 'closed' ? 'CLOSED (Paused) • Ordering Disabled' : `CLOSED • Opens 9:00 PM NPT`;
    if (countdown) countdown.textContent = modeOverride === 'closed' ? 'Temporarily paused by store' : `Opens in ${npt.countdownStr}`;
    if (closedNotice) closedNotice.classList.remove('hidden');
    if (menuClosedBanner) menuClosedBanner.classList.remove('hidden');
    if (v2ClosedBanner) v2ClosedBanner.classList.remove('hidden');
    const closedSubText = modeOverride === 'closed'
      ? 'Ordering is temporarily paused by management. Please check back shortly.'
      : `Ordering is disabled while closed. Opens in ${npt.countdownStr} (9:00 PM – 4:00 AM NPT).`;
    if (menuClosedBannerSub) menuClosedBannerSub.textContent = closedSubText;
    if (v2ClosedBannerTitle) {
      v2ClosedBannerTitle.textContent = modeOverride === 'closed' ? 'Store Temporarily Closed' : 'Store is Currently Closed';
    }
    if (v2ClosedBannerSub) v2ClosedBannerSub.textContent = closedSubText;
    if (coSubmitBtn && !coSubmitBtn.dataset.submitting) {
      coSubmitBtn.disabled = true;
      coSubmitBtn.innerHTML = modeOverride === 'closed'
        ? '<i class="fa-solid fa-lock"></i> Store Temporarily Closed'
        : '<i class="fa-solid fa-lock"></i> Store Closed — Opens 9:00 PM NPT';
    }
  }

  if (lastKnownStoreOpen !== null && lastKnownStoreOpen !== npt.effectiveOpen) {
    renderMenu();
    renderV2OffersShowcase();
    if (document.getElementById('cartModal')?.classList.contains('open')) renderCartModal();
  }
  lastKnownStoreOpen = npt.effectiveOpen;
}

/* ==========================================================================
   2. REAL SUPABASE AUTH (Google OAuth + Real Email OTP, Zero Fake Accounts)
   ========================================================================== */
async function handleAuthSessionChange(session) {
  currentUser = session?.user || null;
  if (currentUser) {
    const { data } = await sb.from('profiles').select('*').eq('id', currentUser.id).maybeSingle();
    currentProfile = data || null;
    await loadCurrentUserOrders();
    checkAndCelebrateRewardTier();
  } else {
    currentProfile = null;
    userOrders = [];
  }

  updateAuthUI();
  updateTrackSecurityUI();
  if (currentView === 'account') renderAccountView();
  if (currentView === 'track') renderRecentTrackChips();
  if (document.getElementById('cartModal').classList.contains('open')) renderCartModal();
}

function updateAuthUI() {
  const heroAuthBtn = document.getElementById('heroAuthBtn');
  const dIcon = document.getElementById('desktopAuthIcon');
  const dText = document.getElementById('desktopAuthText');
  const hIcon = document.getElementById('headerUserIcon');
  const hLabel = document.getElementById('headerUserLabel');
  const mIcon = document.getElementById('mobileAuthIcon');
  const mLabel = document.getElementById('mobileAuthLabel');
  const fIcon = document.getElementById('footerAuthIcon');
  const fText = document.getElementById('footerAuthText');

  const hImg = document.getElementById('headerUserAvatar');
  const hBtn = document.getElementById('headerProfileBtn');
  const hTick = document.getElementById('headerVerifiedTick');
  const v2Hello = document.getElementById('v2HelloName');
  if (currentUser) {
    const displayName =
      currentProfile?.full_name ||
      currentUser.user_metadata?.full_name ||
      currentUser.user_metadata?.name ||
      (currentUser.email ? currentUser.email.split('@')[0] : 'Account');
    const first = displayName.split(' ')[0];
    const avatarUrl = getCustomerAvatarUrl();
    if (v2Hello) v2Hello.textContent = `Hello, ${first}!`;
    if (hBtn) {
      hBtn.classList.add('is-logged-in');
      hBtn.title = `${displayName} (Signed In)`;
    }
    if (hTick) hTick.classList.remove('hidden');

    // Hide Login/Sign Up button in middle hero card near Track Order once logged in!
    if (heroAuthBtn) heroAuthBtn.classList.add('hidden');

    if (dIcon) dIcon.className = 'fa-solid fa-circle-user';
    if (dText) dText.textContent = first;
    if (hIcon) hIcon.className = 'fa-solid fa-user';
    if (hLabel) hLabel.textContent = first;
    if (mIcon) mIcon.className = 'fa-solid fa-circle-user';
    if (mLabel) mLabel.textContent = 'Account';
    if (fIcon) fIcon.className = 'fa-solid fa-circle-user';
    if (fText) fText.textContent = 'My Account';

    if (hImg) {
      if (avatarUrl) {
        hImg.src = avatarUrl;
        hImg.classList.remove('hidden');
        if (hIcon) hIcon.classList.add('hidden');
        if (hBtn) hBtn.classList.add('has-avatar');
      } else {
        hImg.removeAttribute('src');
        hImg.classList.add('hidden');
        if (hIcon) hIcon.classList.remove('hidden');
        if (hBtn) hBtn.classList.remove('has-avatar');
      }
    }
  } else {
    if (v2Hello) v2Hello.textContent = 'Hello, Guest!';
    if (hBtn) {
      hBtn.classList.remove('is-logged-in', 'has-avatar');
      hBtn.title = 'Login / Sign Up';
    }
    if (hTick) hTick.classList.add('hidden');
    if (heroAuthBtn) heroAuthBtn.classList.remove('hidden');
    if (hImg) hImg.classList.add('hidden');
    if (hIcon) hIcon.classList.remove('hidden');

    if (dIcon) dIcon.className = 'fa-solid fa-right-to-bracket';
    if (dText) dText.textContent = 'Login / Sign Up';
    if (hIcon) hIcon.className = 'fa-regular fa-circle-user';
    if (hLabel) hLabel.textContent = 'Login';
    if (mIcon) mIcon.className = 'fa-solid fa-right-to-bracket';
    if (mLabel) mLabel.textContent = 'Login';
    if (fIcon) fIcon.className = 'fa-solid fa-right-to-bracket';
    if (fText) fText.textContent = 'Login / Sign Up';
  }
  updateHeaderMenuUI();
}

/* ==========================================================================
   HEADER 3-DOT MENU (Profile / Login, Orders, Menu, Track, Address, Rewards, Offers, Support, About)
   ========================================================================== */
function updateHeaderMenuUI() {
  const nameEl = document.getElementById('hmUserName');
  const subEl = document.getElementById('hmUserSub');
  const authIcon = document.getElementById('hmAuthIcon');
  const authText = document.getElementById('hmAuthText');
  const avatarWrap = document.querySelector('#hmUserBlock .hm-user-avatar');
  const tierWrap = document.getElementById('hmUserTierWrap');
  if (!nameEl || !subEl) return;

  if (currentUser) {
    const displayName =
      currentProfile?.full_name ||
      currentUser.user_metadata?.full_name ||
      currentUser.user_metadata?.name ||
      (currentUser.email ? currentUser.email.split('@')[0] : 'Member');
    const pts = Number(currentProfile?.reward_points || 0);
    const tierInfo = getCustomerRewardTier(pts, storeSettings);
    nameEl.textContent = displayName;
    subEl.textContent = `${formatPoints(pts)} pts • ${tierInfo.current.name} Level`;
    if (authIcon) authIcon.className = 'fa-regular fa-id-card';
    if (authText) authText.textContent = 'My Profile';
    const avatarUrl = getCustomerAvatarUrl();
    if (avatarWrap) {
      avatarWrap.innerHTML = avatarUrl
        ? `<img src="${escapeHtml(avatarUrl)}" alt="" />`
        : `<span>${escapeHtml(getInitials(displayName))}</span>`;
    }
    if (tierWrap) {
      tierWrap.innerHTML = renderRewardTierBadge(tierInfo.current, 'sm');
      tierWrap.classList.remove('hidden');
    }
  } else {
    nameEl.textContent = 'Welcome, Guest';
    subEl.textContent = 'Login to track orders & earn rewards';
    if (authIcon) authIcon.className = 'fa-solid fa-right-to-bracket';
    if (authText) authText.textContent = 'Login / Sign Up';
    if (avatarWrap) avatarWrap.innerHTML = '<i class="fa-regular fa-user"></i>';
    if (tierWrap) {
      tierWrap.innerHTML = '';
      tierWrap.classList.add('hidden');
    }
  }
}

function toggleHeaderMenu(e) {
  if (e) e.stopPropagation();
  const panel = document.getElementById('headerMenuPanel');
  const btn = document.getElementById('headerMenuBtn');
  if (!panel) return;
  const open = !panel.classList.contains('open');
  panel.classList.toggle('open', open);
  panel.setAttribute('aria-hidden', open ? 'false' : 'true');
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    updateHeaderMenuUI();
    updateClockUI();
    document.body.style.overflow = 'hidden';
  } else if (!document.querySelector('.modal-backdrop.open')) {
    document.body.style.overflow = '';
  }
}

function closeHeaderMenu() {
  const panel = document.getElementById('headerMenuPanel');
  const btn = document.getElementById('headerMenuBtn');
  if (panel) { panel.classList.remove('open'); panel.setAttribute('aria-hidden', 'true'); }
  if (btn) btn.setAttribute('aria-expanded', 'false');
  if (!document.querySelector('.modal-backdrop.open')) {
    document.body.style.overflow = '';
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeHeaderMenu();
});

function openAccountTab(tab) {
  if (!currentUser) {
    openAuthModal(false);
    return;
  }
  accountSubTab = tab;
  try { localStorage.setItem(ACCOUNT_SUBTAB_KEY, tab); } catch {}
  switchCustomerView('account');
}

function hmGo(target) {
  closeHeaderMenu();
  switch (target) {
    case 'auth':
      if (currentUser) openAccountTab('profile'); else openAuthModal(false);
      break;
    case 'orders': openAccountTab('orders'); break;
    case 'addresses': openAccountTab('addresses'); break;
    case 'rewards': openAccountTab('rewards'); break;
    case 'menu':
      switchCustomerView('menu', true);
      setTimeout(() => document.getElementById('menuCatalog')?.scrollIntoView({ behavior: 'smooth' }), 60);
      break;
    case 'track': switchCustomerView('track'); break;
    case 'offers': {
      switchCustomerView('menu', true);
      setCategory('all', document.querySelector('#categoryTabs .cat-btn'));
      setTimeout(() => {
        const chip = document.getElementById('offersFilterChip');
        if (chip && !chip.classList.contains('hidden')) {
          setDietFilter('offers', chip, true);
          document.getElementById('menuCatalog')?.scrollIntoView({ behavior: 'smooth' });
        } else {
          document.getElementById('menuCatalog')?.scrollIntoView({ behavior: 'smooth' });
        }
      }, 120);
      break;
    }
    case 'support': openModal('supportModal'); break;
    case 'cart': openCartModal(); break;
  }
}

function openAuthModal(fromCheckout = false) {
  authFromCheckout = fromCheckout;
  const notice = document.getElementById('authHoldNotice');
  if (notice && !notice.classList.contains('is-locked')) {
    notice.classList.add('hidden');
    notice.innerHTML = '';
  }
  setAuthTabMode('signin');
  toggleCustomerOtpMode(false);
  openModal('authModal');
  kpRestorePortalHold(
    'customer',
    document.getElementById('authEmailInput')?.value || '',
    'authHoldNotice',
    'authPassSubmitBtn',
    '<i class="fa-solid fa-right-to-bracket"></i> Sign In'
  );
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
  const notice = document.getElementById('authHoldNotice');
  if (isSignUp) {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-user-plus"></i> Create Account';
    }
    if (notice) notice.classList.add('hidden');
  } else {
    const activeHold = kpGetActivePortalHold('customer', document.getElementById('authEmailInput')?.value || '');
    if (activeHold > Date.now()) {
      kpStartHoldCountdown('customer', activeHold, 'authHoldNotice', 'authPassSubmitBtn', '<i class="fa-solid fa-right-to-bracket"></i> Sign In');
    } else if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-right-to-bracket"></i> Sign In';
    }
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

  const idleBtnHtml = authTabMode === 'signup'
    ? '<i class="fa-solid fa-user-plus"></i> Create Account'
    : '<i class="fa-solid fa-right-to-bracket"></i> Sign In';

  let isLockedHold = false;
  try {
    if (authTabMode === 'signup') {
      await callKhanteApi({
        action: 'register_customer',
        full_name: fullName,
        email,
        phone,
        password
      });
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
      kpClearPortalHold('customer', 'authHoldNotice', 'authPassSubmitBtn', idleBtnHtml);
    } else {
      await kpSecurePasswordLogin('customer', email, password, 'authHoldNotice', 'authPassSubmitBtn', idleBtnHtml);
    }

    closeModal('authModal');
    showToast(
      authTabMode === 'signup' ? 'Welcome to Khante Pinte! Your account is ready.' : 'Welcome back! You are signed in.',
      'success',
      authTabMode === 'signup' ? 'Account Created' : 'Signed In'
    );
    if (authFromCheckout && cart.length > 0) openCartModal();
  } catch (err) {
    isLockedHold = Boolean(err?.locked);
    showToast(err.message || 'Incorrect email or password.', 'error', isLockedHold ? 'Login Temporarily Paused' : 'Incorrect Password');
  } finally {
    if (!isLockedHold) {
      btn.disabled = false;
      setAuthTabMode(authTabMode);
    }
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
    showToast('Welcome back! You are signed in.', 'success', 'Signed In');
    if (authFromCheckout && cart.length > 0) openCartModal();
  } catch (err) {
    showToast(err.message || 'Invalid or expired OTP.', 'error', 'Verification Failed');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-check"></i> Verify &amp; Continue';
  }
}

function continueAsGuest() {
  closeModal('authModal');
  if (cart.length > 0 && !document.getElementById('cartModal').classList.contains('open')) {
    openCartModal();
  }
}

async function logoutCustomer() {
  try {
    localStorage.removeItem(ACCOUNT_SUBTAB_KEY);
    localStorage.setItem(CUSTOMER_VIEW_KEY, 'menu');
  } catch {}
  accountSubTab = 'profile';
  await sb.auth.signOut();
  switchCustomerView('menu');
}

/* ==========================================================================
   3. NAVIGATION
   ========================================================================== */
function switchCustomerView(view, skipScroll = false) {
  const wasMenu = currentView === 'menu';
  currentView = view;
  try { localStorage.setItem(CUSTOMER_VIEW_KEY, view); } catch {}
  document.querySelectorAll('.view-section').forEach(s => s.classList.remove('active'));
  const el = document.getElementById(`view-${view}`);
  if (el) el.classList.add('active');

  if (view === 'menu' && wasMenu && !skipScroll) {
    const hasSearch = Boolean((document.getElementById('menuSearchInput')?.value || '').trim());
    if (hasSearch || activeCategory !== 'all' || activeDiet !== 'all') {
      resetV2Filters();
    }
  }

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
  if (view === 'account') {
    renderAccountView();
    if (currentUser) refreshCustomerProfileLive();
  }
  if (!skipScroll) window.scrollTo({ top: 0, behavior: 'smooth' });
}

function handleAccountNav() {
  if (currentUser) switchCustomerView('account');
  else openAuthModal(false);
}

/* ==========================================================================
   4. MENU & CART (Flat Rs. 150 Delivery Fee)
   ========================================================================== */
function setCategory(cat, btn) {
  clearSearchInputsOnly();
  activeCategory = cat;
  document.querySelectorAll('.cat-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderMenu();
}

function setDietFilter(diet, btn, showOfferPopup = true) {
  clearSearchInputsOnly();
  const prevDiet = activeDiet;
  activeDiet = diet;
  document.querySelectorAll('#dietFilterTabs .chip').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderMenu();
  if (diet === 'offers' && showOfferPopup && prevDiet !== 'offers') {
    showOffersCelebrationModal();
  }
}

function renderMenu() {
  const grid = document.getElementById('menuGrid');
  if (!grid) return;
  const q = (document.getElementById('menuSearchInput')?.value || '').trim().toLowerCase();
  const storeOpen = isStoreCurrentlyOpen();

  const totalOffers = menuItems.filter(m => getOfferPercent(m) > 0 && m.available).length;
  const offersChip = document.getElementById('offersFilterChip');
  const offersCountBadge = document.getElementById('offersCountBadge');
  if (offersChip && offersCountBadge) {
    offersCountBadge.textContent = totalOffers;
    offersChip.classList.toggle('hidden', totalOffers === 0 && activeDiet !== 'offers');
  }
  const v2TabOff = document.getElementById('v2TabOffersCount');
  if (v2TabOff) {
    v2TabOff.textContent = totalOffers;
    v2TabOff.classList.toggle('hidden', totalOffers === 0);
  }
  updateV2SectionHeading();

  let items = menuItems.filter(m => {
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

  // In "All" menu view, always show Momo & food items at the top (never Liquors at top)
  if (activeCategory === 'all') {
    items = [...items].sort((a, b) => {
      const pa = ALL_MENU_CATEGORY_PRIORITY[a.category] || 99;
      const pb = ALL_MENU_CATEGORY_PRIORITY[b.category] || 99;
      if (pa !== pb) return pa - pb;
      return Number(a.sort_order ?? 100) - Number(b.sort_order ?? 100);
    });
  }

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
              : !storeOpen
                ? `<span class="closed-item-pill" title="Store is currently closed (Open 9:00 PM – 4:00 AM NPT)"><i class="fa-solid fa-lock"></i> Closed</span>`
                : qty > 0
                  ? `<div class="qty-control">
                       <button class="qty-btn" onclick="updateCartQty('${item.id}', -1)" aria-label="Decrease"><i class="fa-solid fa-minus"></i></button>
                       <span class="qty-val">${qty}</span>
                       <button class="qty-btn" onclick="updateCartQty('${item.id}', 1)" aria-label="Increase"><i class="fa-solid fa-plus"></i></button>
                     </div>`
                  : `<button class="btn btn-primary btn-sm menu-add-btn" onclick="updateCartQty('${item.id}', 1)"><i class="fa-solid fa-plus"></i> Add</button>`
            }
          </div>
        </div>
      </article>
    `;
  }).join('');
}

function updateCartQty(itemId, delta) {
  if (delta > 0 && !isStoreCurrentlyOpen()) return;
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
  }

  saveLocalJson(LOCAL_KEYS.CART, cart);
  renderMenu();
  renderV2OffersShowcase();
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
  const shortFee = Number(storeSettings.short_delivery_fee ?? 100);
  const longFee = Number(storeSettings.long_delivery_fee ?? storeSettings.delivery_fee ?? 150);
  const kLat = Number(storeSettings.kitchen_lat ?? 26.5294);
  const kLng = Number(storeSettings.kitchen_lng ?? 87.2799);

  const addrText = (document.getElementById('coAddress')?.value || '').trim();
  const landmarkText = (document.getElementById('coLandmark')?.value || '').trim();
  const matchedZone = matchDeliveryZoneClient(deliveryZones, addrText, landmarkText, coSelectedLat, coSelectedLng);

  let distKm = null;
  let rideType = 'long';
  let deliveryFee = 0;

  if (subtotal > 0) {
    if (coSelectedLat !== null && coSelectedLng !== null) {
      distKm = haversineKmClient(kLat, kLng, coSelectedLat, coSelectedLng);
    }
    if (matchedZone) {
      deliveryFee = Math.max(0, Math.round(Number(matchedZone.charge)));
      rideType = deliveryFee <= shortFee ? 'short' : 'long';
    } else if (distKm !== null) {
      rideType = distKm <= shortKm ? 'short' : 'long';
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

  const afterVoucher = Math.max(0, subtotal - discount);
  const rewardCfg = getRewardConfig(storeSettings);
  const tierInfo = currentUser ? getCustomerRewardTier(currentProfile?.reward_points || 0, storeSettings) : null;
  let tierDiscount = 0;
  let tierName = '';
  if (currentUser && rewardCfg.enabled && tierInfo?.current) {
    tierName = tierInfo.current.name;
    if (tierInfo.current.discount_pct > 0 && afterVoucher > 0) {
      tierDiscount = Math.round((afterVoucher * tierInfo.current.discount_pct) / 100);
    }
    if (tierInfo.current.free_delivery && subtotal > 0) {
      deliveryFee = 0;
    }
  }

  const afterTier = Math.max(0, afterVoucher - tierDiscount);
  let pointsRedeemed = 0;
  let pointsDiscount = 0;
  const availablePts = Number(currentProfile?.reward_points || 0);
  if (currentUser && rewardCfg.enabled && redeemPointsEnabled && availablePts >= 1 && rewardCfg.pointValue > 0 && afterTier > 0) {
    const usableWholePts = Math.floor(Math.min(availablePts, Math.floor(afterTier / rewardCfg.pointValue)));
    if (usableWholePts >= 1) {
      pointsRedeemed = usableWholePts;
      pointsDiscount = Math.min(afterTier, usableWholePts * rewardCfg.pointValue);
    }
  }

  const eligibleAmount = Math.max(0, afterTier - pointsDiscount);
  const earnedPoints = calculateRewardPoints(eligibleAmount, storeSettings);
  const riderTip = subtotal === 0 ? 0 : Math.max(0, Math.round(Number(selectedTip) || 0));
  const total = Math.max(0, eligibleAmount + deliveryFee + riderTip);
  return {
    subtotal, count, deliveryFee, rideType, distKm, shortKm, matchedZone,
    discount, tierDiscount, tierName, tierPct: tierInfo?.current?.discount_pct || 0,
    tierFreeDelivery: Boolean(tierInfo?.current?.free_delivery),
    pointsRedeemed, pointsDiscount, earnedPoints, rewardCfg,
    voucherValid, riderTip, total
  };
}

function updateCartBadges() {
  const { count, total } = getCartTotals();
  const hBadge = document.getElementById('headerCartBadge');
  const v2Badge = document.getElementById('v2HeaderCartBadge');
  const mBadge = document.getElementById('mobileCartBadge');
  const floatBar = document.getElementById('floatingCartBar');

  if (count > 0) {
    if (hBadge) { hBadge.textContent = count; hBadge.classList.remove('hidden'); }
    if (v2Badge) { v2Badge.textContent = count; v2Badge.classList.remove('hidden'); }
    if (mBadge) { mBadge.textContent = count; mBadge.classList.remove('hidden'); }
    if (floatBar) {
      floatBar.classList.remove('hidden');
      document.getElementById('floatCartCount').textContent = count;
      document.getElementById('floatCartTotal').textContent = formatRs(total);
    }
  } else {
    if (hBadge) hBadge.classList.add('hidden');
    if (v2Badge) v2Badge.classList.add('hidden');
    if (mBadge) mBadge.classList.add('hidden');
    if (floatBar) floatBar.classList.add('hidden');
  }
}

function openCartModal() {
  renderCartModal();
  openModal('cartModal');
  if (currentUser) refreshCustomerProfileLive();
  if (cart.length > 0) {
    // Initialize map & trigger GPS synchronously inside the tap gesture (required by iPhone Safari!)
    initCheckoutLeafletMap();
    if (coSelectedLat === null || coSelectedLng === null) {
      autoDetectGpsCheckout(false);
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
    showToast(`Voucher ${appliedVoucher.code} saved you ${formatRs(res.discount)}!`, 'offer', 'Great Offer Applied!');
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

function toggleRedeemPoints() {
  redeemPointsEnabled = !redeemPointsEnabled;
  updateCartSummaryOnly();
  updateCartBadges();
}

function updateCartSummaryOnly() {
  const sumEl = document.getElementById('cartSummaryBox');
  const vRow = document.getElementById('appliedVoucherRow');
  const vText = document.getElementById('appliedVoucherText');
  const rwEl = document.getElementById('checkoutRewardPreview');
  if (!sumEl) return;

  const {
    subtotal, deliveryFee, rideType, matchedZone, discount, tierDiscount, tierName, tierPct, tierFreeDelivery,
    pointsRedeemed, pointsDiscount, earnedPoints, rewardCfg, voucherValid, riderTip, total
  } = getCartTotals();

  if (vRow && vText) {
    if (appliedVoucher && voucherValid) {
      vRow.classList.remove('hidden');
      const vDesc = appliedVoucher.discount_type === 'percent' ? `${appliedVoucher.discount_value}% OFF` : `Rs. ${appliedVoucher.discount_value} OFF`;
      vText.innerHTML = `<i class="fa-solid fa-ticket"></i> <strong>${escapeHtml(appliedVoucher.code)}</strong> (${vDesc}) applied`;
    } else {
      vRow.classList.add('hidden');
    }
  }

  const rideLabel = tierFreeDelivery
    ? 'Delivery Charge (VIP Free)'
    : matchedZone
      ? `Delivery Charge (${escapeHtml(matchedZone.name)})`
      : `Delivery Charge (${rideType === 'short' ? 'Short Ride' : 'Long Ride'})`;

  sumEl.innerHTML = `
    <div class="sum-row"><span>Subtotal</span><span>${formatRs(subtotal)}</span></div>
    ${discount > 0 ? `<div class="sum-row" style="color:var(--open-text);"><span>Voucher (${escapeHtml(appliedVoucher.code)})</span><span>- ${formatRs(discount)}</span></div>` : ''}
    ${tierDiscount > 0 ? `<div class="sum-row" style="color:var(--open-text);"><span><i class="fa-solid fa-crown"></i> ${escapeHtml(tierName)} Tier (-${tierPct}%)</span><span>- ${formatRs(tierDiscount)}</span></div>` : ''}
    ${pointsDiscount > 0 ? `<div class="sum-row" style="color:var(--open-text);"><span><i class="fa-solid fa-award"></i> Reward Points Redeemed (${pointsRedeemed} pts)</span><span>- ${formatRs(pointsDiscount)}</span></div>` : ''}
    <div class="sum-row"><span>${rideLabel}</span><span>${deliveryFee === 0 && tierFreeDelivery ? 'FREE' : formatRs(deliveryFee)}</span></div>
    ${riderTip > 0 ? `<div class="sum-row" style="color:var(--crimson);"><span><i class="fa-solid fa-heart"></i> Rider Tip (100% to Rider)</span><span>+ ${formatRs(riderTip)}</span></div>` : ''}
    <div class="sum-row total"><span>Total Payable</span><span>${formatRs(total)}</span></div>
  `;

  if (rwEl) {
    if (subtotal <= 0 || !rewardCfg.enabled) {
      rwEl.innerHTML = '';
    } else if (currentUser) {
      const bal = Number(currentProfile?.reward_points || 0);
      const tInfo = getCustomerRewardTier(bal, storeSettings);
      const ptsPerSpendLabel = formatPoints(rewardCfg.pointsPerSpend);
      rwEl.innerHTML = `
        <div class="reward-checkout-box">
          <div style="display:flex; align-items:center; gap:9px; min-width:0;">
            ${renderRewardTierBadge(tInfo.current, 'sm')}
            <div style="min-width:0;">
              <strong>Earn +${formatPoints(earnedPoints)} pts after delivery</strong>
              <div style="font-size:0.72rem; opacity:0.9;">
                ${escapeHtml(tInfo.current.name)} Level • Balance: ${formatPoints(bal)} pts • Rs. ${rewardCfg.spendPerPoint} = ${ptsPerSpendLabel} pt
              </div>
            </div>
          </div>
          ${bal >= 1 && rewardCfg.pointValue > 0 ? `
            <button type="button" class="reward-redeem-toggle" onclick="toggleRedeemPoints()">
              <i class="fa-solid ${redeemPointsEnabled ? 'fa-circle-check' : 'fa-coins'}" style="color:var(--open-text);"></i>
              ${redeemPointsEnabled ? `Using ${pointsRedeemed} pts (-${formatRs(pointsDiscount)})` : `Redeem (${Math.floor(bal)} pts = -${formatRs(Math.floor(bal) * rewardCfg.pointValue)})`}
            </button>
          ` : ''}
        </div>
      `;
    } else {
      rwEl.innerHTML = `
        <div class="reward-checkout-box">
          <div>
            <strong><i class="fa-solid fa-award"></i> Sign in to earn +${formatPoints(earnedPoints)} Reward Points after delivery</strong>
            <div style="font-size:0.72rem; opacity:0.9;">Rs. ${rewardCfg.spendPerPoint} = ${formatPoints(rewardCfg.pointsPerSpend)} pt • Calculated on every order amount</div>
          </div>
          <button type="button" class="reward-redeem-toggle" onclick="openAuthModal(true)">
            <i class="fa-solid fa-right-to-bracket"></i> Sign In
          </button>
        </div>
      `;
    }
  }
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
    const lineTotal = unitPrice * c.qty;
    const thumb = live ? resolveMenuImage(live) : (c.image_url || 'assets/menu/momo-steam.jpg');
    return `
      <div class="cart-row">
        <img src="${escapeHtml(thumb)}" alt="" class="cart-row-thumb" loading="lazy" />
        <div class="cart-row-info">
          <div class="cart-row-title">
            <span>${escapeHtml(c.name)}</span>
            ${offPct > 0 ? `<span class="offer-pill">-${offPct}%</span>` : ''}
          </div>
          <div class="cart-row-meta">
            <span>${formatRs(unitPrice)} each</span>
            ${offPct > 0 ? `<span class="price-old">${formatRs(live.price)}</span>` : ''}
          </div>
        </div>
        <div class="cart-row-right">
          <div class="cart-row-sub">${formatRs(lineTotal)}</div>
          <div class="qty-control">
            <button type="button" class="qty-btn" onclick="updateCartQty('${c.id}', -1)" aria-label="Decrease quantity"><i class="fa-solid fa-minus"></i></button>
            <span class="qty-val">${c.qty}</span>
            <button type="button" class="qty-btn" onclick="updateCartQty('${c.id}', 1)" aria-label="Increase quantity"><i class="fa-solid fa-plus"></i></button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  updateCartSummaryOnly();

  const modeLabel = document.getElementById('checkoutModeLabel');
  const modeSub = document.getElementById('checkoutModeSub');
  const switchBtn = document.getElementById('checkoutSwitchAuthBtn');

  if (currentUser) {
    const fullName = currentProfile?.full_name || currentUser.user_metadata?.full_name || currentUser.email;
    modeLabel.textContent = `Signed in as ${fullName}`;
    modeSub.textContent = currentUser.email || 'Verified account';
    switchBtn.classList.add('hidden');
    const nameIn = document.getElementById('coName');
    const phoneIn = document.getElementById('coPhone');
    if (nameIn && !nameIn.value) nameIn.value = fullName || '';
    if (phoneIn && !phoneIn.value && currentProfile?.phone) phoneIn.value = currentProfile.phone;
  } else {
    modeLabel.textContent = 'Ordering as Guest';
    modeSub.textContent = 'No account required — or sign in with Google / Email.';
    switchBtn.classList.remove('hidden');
  }

  renderCheckoutSavedAddressChips();
  renderCheckoutDeliveryZoneChips();
  renderPaymentExtra();
  updateClockUI();
}

function onCheckoutAddressTyped() {
  updateCartSummaryOnly();
  updateCartBadges();
  renderCheckoutDeliveryZoneChips();
}

function renderCheckoutDeliveryZoneChips() {
  const wrap = document.getElementById('coDeliveryZoneChips');
  if (!wrap) return;
  const active = (deliveryZones || []).filter(z => z && z.is_active !== false);
  if (active.length === 0) {
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }
  const { matchedZone } = getCartTotals();
  wrap.classList.remove('hidden');
  wrap.innerHTML = `
    <div class="zone-chips-label"><i class="fa-solid fa-map-pin"></i> Delivery Areas (Tap to select)</div>
    <div class="chip-row">
      ${active.map(z => `
        <button type="button" class="chip ${matchedZone?.id === z.id ? 'active' : ''}" onclick="selectCheckoutDeliveryZone('${escapeHtml(z.id)}')">
          ${escapeHtml(z.name)} • <strong>${formatRs(z.charge)}</strong>
        </button>
      `).join('')}
    </div>
  `;
}

async function selectCheckoutDeliveryZone(zoneId) {
  const z = (deliveryZones || []).find(item => item.id === zoneId);
  if (!z) return;
  const addrEl = document.getElementById('coAddress');
  if (addrEl) {
    const cur = addrEl.value.trim();
    if (!cur || !cur.toLowerCase().includes(z.name.toLowerCase())) {
      addrEl.value = `${z.name}, Biratnagar`;
    }
  }
  if (z.center_lat !== null && z.center_lat !== undefined && z.center_lng !== null && z.center_lng !== undefined && Number.isFinite(Number(z.center_lat)) && Number.isFinite(Number(z.center_lng))) {
    initCheckoutLeafletMap();
    await setCheckoutPin(Number(z.center_lat), Number(z.center_lng), false, null);
    setCheckoutGpsPill('locked', `${z.name} (${formatRs(z.charge)})`);
  }
  updateCartSummaryOnly();
  updateCartBadges();
  renderCheckoutDeliveryZoneChips();
  showToast(`Delivery area set to ${z.name} (${formatRs(z.charge)}).`, 'success', 'Delivery Address Set');
}

function renderCheckoutSavedAddressChips() {
  const row = document.getElementById('coSavedAddrChips');
  if (!row) return;
  const list = getCustomerSavedAddresses();
  if (!currentUser || list.length === 0) {
    row.classList.add('hidden');
    row.innerHTML = '';
    return;
  }
  row.classList.remove('hidden');
  row.innerHTML = list.map((a, idx) => `
    <button type="button" class="chip" onclick="applySavedAddressToCheckout(${idx})">
      <i class="fa-solid ${a.label.toLowerCase().includes('work') || a.label.toLowerCase().includes('office') ? 'fa-briefcase' : 'fa-house'}"></i>
      ${escapeHtml(a.label)}
    </button>
  `).join('');
}

async function applySavedAddressToCheckout(idx) {
  const list = getCustomerSavedAddresses();
  const a = list[idx];
  if (!a) return;
  const addrEl = document.getElementById('coAddress');
  const lmEl = document.getElementById('coLandmark');
  const noteEl = document.getElementById('coLocationNote');
  if (addrEl) addrEl.value = a.address || '';
  if (lmEl && a.landmark) lmEl.value = a.landmark;
  if (noteEl && a.note) noteEl.value = a.note;
  if (Number.isFinite(Number(a.lat)) && Number.isFinite(Number(a.lng))) {
    initCheckoutLeafletMap();
    await setCheckoutPin(Number(a.lat), Number(a.lng), false, null);
    setCheckoutGpsPill('locked', `${a.label}: ${a.address}`);
  }
  updateCartSummaryOnly();
  updateCartBadges();
  renderCheckoutDeliveryZoneChips();
  showToast(`Delivery address set to "${a.label}".`, 'success', 'Delivery Address Set');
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
  const btn = document.getElementById('coMapStyleToggleBtn');
  const icon = document.getElementById('coMapStyleIcon');
  if (btn) {
    btn.classList.toggle('is-sat', coMapIsSat);
    const lbl = coMapIsSat ? 'Switch to Map View' : 'Switch to Satellite View';
    btn.title = lbl;
    btn.setAttribute('aria-label', lbl);
  }
  if (icon) {
    icon.className = coMapIsSat ? 'fa-solid fa-map' : 'fa-solid fa-earth-asia';
  }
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

    coMap = L.map(mapEl, {
      zoomControl: false,
      attributionControl: false,
      dragging: true,
      touchZoom: true,
      scrollWheelZoom: true,
      doubleClickZoom: true
    }).setView([initLat, initLng], initZoom);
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

async function setCheckoutPin(lat, lng, autoReverseGeocode = true, accuracyMeters = null) {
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
    updateCartSummaryOnly();
    updateCartBadges();
    renderCheckoutDeliveryZoneChips();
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
    const readout = document.getElementById('coCoordReadout');
    if (readout && forceRefresh) {
      readout.innerHTML = `<i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> Phone GPS requires HTTPS — tap the map or search your area above.`;
    }
    return;
  }
  if (!navigator.geolocation) {
    if (fab) fab.classList.remove('locating');
    setCheckoutGpsPill('manual', 'Tap map or search area above');
    const readout = document.getElementById('coCoordReadout');
    if (readout && forceRefresh) {
      readout.innerHTML = `<i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> GPS is not supported on this browser — tap the map or search your area above.`;
    }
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
            const readout = document.getElementById('coCoordReadout');
            if (readout && forceRefresh) {
              readout.innerHTML = `<i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> Weak GPS signal indoors — tap your location on the map or search above.`;
            }
          }
        },
        { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 }
      );
    },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 9000 }
  );
}

function useRealGpsCheckout() {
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
  stopGpsWatch();
  initCheckoutLeafletMap();
  const shortLabel = (r && r.display_name)
    ? r.display_name.split(',').slice(0, 3).join(', ').trim()
    : 'Selected Location';
  await setCheckoutPin(lat, lng, false, null);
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
  renderCheckoutSavedAddressChips();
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
          <img src="assets/payments/khalti.webp" alt="Khalti" class="pay-logo-sm" style="margin:0;" />
          <span>Khalti Official Checkout — Auto QR &amp; Wallet (${activeGw.environment.toUpperCase()})</span>
        </div>
        <div style="color:var(--text-secondary); margin-top:3px; font-size:0.78rem;">Redirects to Khalti hosted page with auto-generated QR &amp; instant payment verification.</div>
      `;
    } else {
      box.innerHTML = renderManualQrBlock('Khalti Wallet / QR', 'assets/payments/khalti.webp', 'var(--khalti-text)', 'Khalti Transaction Reference / Remarks');
    }
  } else if (selectedPayment === 'mobile_bank') {
    if (activeGw?.api_ready) {
      box.innerHTML = `
        <div style="display:flex; align-items:center; gap:7px; font-weight:700; color:var(--bank-text);">
          <img src="assets/payments/fonepay.png" alt="Fonepay" class="pay-logo-sm" style="margin:0;" />
          <span>Fonepay Official Checkout — Dynamic QR &amp; Any Mobile Banking (${activeGw.environment.toUpperCase()})</span>
        </div>
        <div style="color:var(--text-secondary); margin-top:3px; font-size:0.78rem;">Redirects to Fonepay with dynamic QR &amp; automatic payment verification for any Nepali bank.</div>
      `;
    } else {
      box.innerHTML = renderManualQrBlock('Fonepay — Any Mobile Banking QR', 'assets/payments/fonepay.png', 'var(--bank-text)', 'Fonepay / Mobile Banking Reference ID');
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

  if (!isStoreCurrentlyOpen()) {
    showToast('Orders cannot be placed while closed. We open 9:00 PM – 4:00 AM Nepal Time.', 'error', 'Store Currently Closed');
    return;
  }

  const name = document.getElementById('coName').value.trim();
  const phoneRaw = document.getElementById('coPhone').value.trim();
  const phone = normalizeNepalPhoneClient(phoneRaw);
  const address = document.getElementById('coAddress').value.trim();
  const landmark = (document.getElementById('coLandmark')?.value || '').trim();
  const locationNote = (document.getElementById('coLocationNote')?.value || '').trim();

  if (!name) return showToast('Enter your full name.', 'error', 'Missing Detail');
  if (!phone) return showToast('Enter a valid 10-digit Nepal mobile number (98/97XXXXXXXX).', 'error', 'Invalid Phone');
  if (coSelectedLat === null || coSelectedLng === null) {
    return showToast('Please tap Auto Detect Location or tap the map to pin your delivery address.', 'error', 'Set Delivery Location');
  }
  if (!address) return showToast('Enter your delivery street/address.', 'error', 'Set Delivery Address');

  const refInput = (document.getElementById('coPayRef')?.value || '').trim();
  let paymentDetail = paymentLabel(selectedPayment);
  if (refInput && selectedPayment !== 'cod') {
    paymentDetail = `${paymentLabel(selectedPayment)} (#${refInput})`;
  }

  const btn = document.getElementById('coSubmitBtn');
  btn.dataset.submitting = '1';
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
      redeem_points: Boolean(currentUser && redeemPointsEnabled),
      rider_tip: selectedTip || 0,
      items: cart.map(c => ({ id: c.id, qty: c.qty }))
    });

    const placed = res.order;
    saveRecentTrackedOrder(placed.order_code, placed.customer_phone || '');
    trackedOrderPhone = placed.customer_phone || '';

    cart = [];
    appliedVoucher = null;
    selectedTip = 0;
    redeemPointsEnabled = false;
    const customTipEl = document.getElementById('coCustomTip');
    if (customTipEl) customTipEl.value = '';
    document.querySelectorAll('#coTipRow .tip-btn').forEach(b => b.classList.toggle('active', b.dataset.tip === '0'));
    saveLocalJson(LOCAL_KEYS.CART, cart);
    renderMenu();
    updateCartBadges();
    closeModal('cartModal');

    if (currentUser) {
      const { data: prof } = await sb.from('profiles').select('*').eq('id', currentUser.id).maybeSingle();
      if (prof) currentProfile = prof;
      await loadCurrentUserOrders();
    }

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
    showToast(`Order ${placed.order_code} placed! Track your live delivery below.`, 'success', 'New Delivery Order');
    switchCustomerView('track');
    renderTrackedOrderResult();
  } catch (err) {
    showToast(err.message || 'Could not place order.', 'error', 'Order Failed');
  } finally {
    delete btn.dataset.submitting;
    updateClockUI();
  }
}

/* ==========================================================================
   6. LIVE ORDER TRACKING (Security: Guests verify Order ID + Order Phone)
   ========================================================================== */
function getRecentOrderEntries() {
  const list = Array.isArray(recentOrderCodes) ? recentOrderCodes : [];
  return list
    .map(item => {
      if (typeof item === 'string') return { code: item.trim().toUpperCase(), phone: '' };
      if (item && typeof item === 'object' && item.code) {
        return { code: String(item.code).trim().toUpperCase(), phone: String(item.phone || '').trim() };
      }
      return null;
    })
    .filter(Boolean);
}

function saveRecentTrackedOrder(code, phone = '') {
  const normCode = String(code || '').trim().toUpperCase();
  if (!normCode) return;
  const existing = getRecentOrderEntries();
  const prevMatch = existing.find(e => e.code === normCode);
  const savedPhone = String(phone || prevMatch?.phone || '').trim();
  const next = [{ code: normCode, phone: savedPhone }, ...existing.filter(e => e.code !== normCode)].slice(0, 8);
  recentOrderCodes = next;
  saveLocalJson(LOCAL_KEYS.RECENT_ORDERS, recentOrderCodes);
}

function getSavedPhoneForCode(code) {
  const normCode = String(code || '').trim().toUpperCase();
  if (!normCode) return '';
  const match = getRecentOrderEntries().find(e => e.code === normCode);
  return match?.phone || '';
}

function updateTrackSecurityUI() {
  const formEl = document.querySelector('#view-track .track-form');
  const phoneWrap = document.getElementById('trackPhoneWrap');
  const phoneLabel = document.getElementById('trackPhoneLabel');
  const phoneInput = document.getElementById('trackPhoneInput');
  const noteEl = document.getElementById('trackSecurityNote');
  const subEl = document.getElementById('trackSubtitle');

  if (currentUser) {
    if (formEl) formEl.classList.add('is-signed-in');
    if (phoneWrap) phoneWrap.classList.add('hidden');
    if (phoneInput) phoneInput.value = '';
    if (subEl) subEl.textContent = 'Enter your Order ID (e.g. KP-4821) to track your live delivery.';
    if (noteEl) {
      noteEl.innerHTML = `<i class="fa-solid fa-circle-check" style="color:var(--open-text);"></i><span>Signed in — enter your <strong>Order ID</strong> to track your order.</span>`;
    }
  } else {
    if (formEl) formEl.classList.remove('is-signed-in');
    if (phoneWrap) phoneWrap.classList.remove('hidden');
    if (phoneLabel) phoneLabel.innerHTML = 'Order Phone Number <span class="req">*</span>';
    if (phoneInput) phoneInput.placeholder = '98XXXXXXXX (same number used to order)';
    if (subEl) subEl.textContent = 'Enter your Order ID and the same phone number used when ordering.';
    if (noteEl) {
      noteEl.innerHTML = `<i class="fa-solid fa-shield-halved"></i><span>For your security, guests must enter both their <strong>Order ID</strong> and the <strong>same phone number</strong> used when ordering.</span>`;
    }
  }
}

function renderRecentTrackChips() {
  const chipsEl = document.getElementById('recentTrackChips');
  if (!chipsEl) return;

  const map = new Map();
  userOrders.forEach(o => {
    if (o?.order_code) map.set(o.order_code.toUpperCase(), { code: o.order_code.toUpperCase(), phone: o.customer_phone || '', own: true });
  });
  getRecentOrderEntries().forEach(e => {
    if (!map.has(e.code)) map.set(e.code, { code: e.code, phone: e.phone || '', own: false });
  });

  const list = Array.from(map.values()).slice(0, 8);
  if (list.length === 0) {
    chipsEl.innerHTML = '';
    return;
  }

  chipsEl.innerHTML = list.map(entry => `
    <button type="button" class="chip ${trackedOrder?.order_code === entry.code ? 'active' : ''}" onclick="selectRecentTrackChip('${escapeHtml(entry.code)}')">
      ${escapeHtml(entry.code)}
    </button>
  `).join('');
}

async function selectRecentTrackChip(code) {
  const normCode = String(code || '').trim().toUpperCase();
  const isOwn = userOrders.some(o => o.order_code?.toUpperCase() === normCode);
  const savedPhone = getSavedPhoneForCode(normCode);
  const codeIn = document.getElementById('trackSearchInput');
  const phoneIn = document.getElementById('trackPhoneInput');
  if (codeIn) codeIn.value = normCode;
  if (phoneIn && savedPhone) phoneIn.value = savedPhone.replace(/^\+977/, '');

  if (!currentUser && !savedPhone && !isOwn) {
    showToast(`Enter the phone number used for ${normCode} to track this order.`, 'info', 'Phone Verification Required');
    phoneIn?.focus();
    return;
  }
  await fetchTrackedOrder(normCode, false, savedPhone);
}

async function renderTrackView() {
  updateTrackSecurityUI();
  renderRecentTrackChips();
  if (trackedOrder) {
    renderTrackedOrderResult();
    return;
  }
  const ownFirst = userOrders[0]?.order_code || '';
  const recentFirst = getRecentOrderEntries().find(e => e.phone);
  if (ownFirst) {
    await fetchTrackedOrder(ownFirst);
  } else if (recentFirst) {
    const phoneIn = document.getElementById('trackPhoneInput');
    if (phoneIn && !phoneIn.value) phoneIn.value = recentFirst.phone.replace(/^\+977/, '');
    await fetchTrackedOrder(recentFirst.code, false, recentFirst.phone);
  } else {
    document.getElementById('trackerResultArea').innerHTML = `
      <div class="empty-state">
        <i class="fa-solid fa-shield-halved"></i>
        ${currentUser
          ? 'Enter your Order ID (e.g. KP-4821) above to track your delivery.'
          : 'Enter both your <strong>Order ID (e.g. KP-4821)</strong> and the <strong>phone number used to order</strong> above to track your delivery.'}
      </div>
    `;
  }
}

async function searchOrderToTrack() {
  const code = (document.getElementById('trackSearchInput')?.value || '').trim().toUpperCase();
  if (!code || !code.startsWith('KP-')) {
    document.getElementById('trackSearchInput')?.focus();
    return showToast('Enter a valid Order ID (e.g. KP-4821).', 'error', 'Order ID Required');
  }
  if (currentUser) {
    await fetchTrackedOrder(code, false, '');
    return;
  }
  const phone = (document.getElementById('trackPhoneInput')?.value || '').trim();
  const normPhone = normalizeNepalPhoneClient(phone);
  if (!normPhone) {
    document.getElementById('trackPhoneInput')?.focus();
    return showToast('For security, please enter the 10-digit phone number used to place this order.', 'error', 'Phone Verification Required');
  }
  await fetchTrackedOrder(code, false, phone);
}

async function fetchTrackedOrder(query, silent = false, phoneOverride = '') {
  const code = String(query || '').trim().toUpperCase();
  const area = document.getElementById('trackerResultArea');
  if (!silent && area) {
    area.innerHTML = `<div class="empty-state"><i class="fa-solid fa-spinner fa-spin"></i>Verifying &amp; fetching live order status...</div>`;
  }
  const phoneInputVal = currentUser ? '' : (document.getElementById('trackPhoneInput')?.value || '').trim();
  const savedForCode = currentUser ? '' : getSavedPhoneForCode(code);
  const phoneToSend = currentUser
    ? ''
    : String(
        phoneOverride ||
        (trackedOrder?.order_code === code ? trackedOrderPhone : '') ||
        phoneInputVal ||
        savedForCode ||
        ''
      ).trim();

  try {
    const res = await callKhanteApi({
      action: 'track_order',
      order_code: code,
      query: code,
      phone: phoneToSend
    });
    trackedOrder = res.order;
    trackedRider = res.rider || null;
    trackedOrderPhone = phoneToSend || trackedOrder.customer_phone || '';
    saveRecentTrackedOrder(trackedOrder.order_code, trackedOrderPhone);

    const input = document.getElementById('trackSearchInput');
    const phoneEl = document.getElementById('trackPhoneInput');
    if (input && !silent) input.value = trackedOrder.order_code;
    if (phoneEl && !silent && !currentUser && trackedOrderPhone) {
      phoneEl.value = trackedOrderPhone.replace(/^\+977/, '');
    }
    renderRecentTrackChips();
    renderTrackedOrderResult();
  } catch (err) {
    if (!silent) {
      trackedOrder = null;
      trackedRider = null;
      if (area) {
        area.innerHTML = `<div class="empty-state"><i class="fa-solid fa-shield-halved" style="color:var(--crimson);"></i>${escapeHtml(err.message)}</div>`;
      }
      if (!currentUser && String(err.message || '').toLowerCase().includes('phone')) {
        document.getElementById('trackPhoneInput')?.focus();
      }
    }
  }
}

function renderTrackedOrderResult() {
  const area = document.getElementById('trackerResultArea');
  if (!area || !trackedOrder) return;

  const order = trackedOrder;
  const rider = trackedRider;
  const currentIdx = ORDER_STATUSES.findIndex(s => s.key === order.status);
  const pct = order.status === 'cancelled' ? 0 : (ORDER_STATUSES[currentIdx]?.pct || 15);
  const canEditLocation = ['placed', 'confirmed', 'preparing', 'assigned'].includes(order.status);
  const gmapsUrl = `https://www.google.com/maps?q=${order.lat},${order.lng}`;

  area.innerHTML = `
    <div class="order-card">
      <div class="order-head">
        <div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong style="font-family:var(--font-display); font-size:1.35rem; color:var(--crimson);">${escapeHtml(order.order_code)}</strong>
            <span class="status-pill status-${order.status}">${order.status.replace(/_/g, ' ')}</span>
            ${order.is_preorder ? `<span class="origin-tag">Pre-Order 9 PM</span>` : ''}
          </div>
          <div style="font-size:0.76rem; color:var(--text-muted); margin-top:2px;">
            ${formatOrderTime(order.created_at)} • ETA: <strong style="color:var(--cream);">${escapeHtml(order.eta)}</strong>
          </div>
        </div>
        <div style="text-align:right;">
          <strong style="font-size:1.05rem; color:var(--amber);">${formatRs(order.total)}</strong>
          <div style="font-size:0.74rem; color:${order.payment_paid ? 'var(--open-text)' : (order.payment_status === 'failed' ? 'var(--closed)' : 'var(--amber)')}; font-weight:600;">
            ${order.payment_paid
              ? `<i class="fa-solid fa-circle-check"></i> Confirmed Paid • ${escapeHtml(order.payment_detail)}`
              : order.payment_method === 'cod'
                ? `<i class="fa-solid fa-money-bill-wave"></i> Cash on Delivery • ${escapeHtml(order.payment_detail)}`
                : order.payment_status === 'pending_verification'
                  ? `<i class="fa-solid fa-hourglass-half"></i> Pending Verification • ${escapeHtml(order.payment_detail)}`
                  : `<i class="fa-solid fa-circle-exclamation"></i> Unpaid • ${escapeHtml(order.payment_detail)}`
            }
          </div>
          ${Number(order.reward_points_earned || 0) > 0 ? `
            <div style="font-size:0.72rem; color:${order.status === 'delivered' ? 'var(--open-text)' : 'var(--amber)'}; font-weight:700; margin-top:2px;">
              <i class="fa-solid fa-award"></i> +${formatPoints(order.reward_points_earned)} Reward Pts ${order.status === 'delivered' ? '(Credited)' : '(Credited upon delivery)'}
            </div>
          ` : ''}
        </div>
      </div>

      ${order.status === 'cancelled'
        ? `<div class="note-box cancel-reason-box">
             <strong><i class="fa-solid fa-circle-xmark"></i> Order Cancelled</strong>
             ${order.cancel_reason ? `<div class="cancel-reason-text">Note from Restaurant: ${escapeHtml(order.cancel_reason)}</div>` : ''}
           </div>`
        : (() => {
            const isDelivered = order.status === 'delivered';
            const isMoving = ['assigned', 'out_for_delivery'].includes(order.status);
            const stageClass = isDelivered ? 'is-delivered' : (isMoving ? 'is-moving' : 'is-cruising');
            const clampedPct = Math.max(10, Math.min(96, pct));
            return `
              <div class="route-box">
                <div class="route-header">
                  <span class="route-endpoint"><i class="fa-solid fa-store"></i> Khante Pinte</span>
                  <span class="route-status-text ${isDelivered ? 'delivered' : ''}">${ORDER_STATUSES[currentIdx]?.label || 'Processing'}</span>
                  <span class="route-endpoint"><i class="fa-solid fa-house"></i> Your Doorstep</span>
                </div>
                <div class="route-stage ${stageClass}">
                  <div class="route-road">
                    <div class="route-road-dashes"></div>
                    <div class="route-fill" style="width:${pct}%;"></div>
                  </div>
                  <div class="route-rider" style="left:${isDelivered ? 94 : clampedPct}%;">
                    <img src="assets/rider-scooter.png?v=2" alt="Delivery Rider" class="route-scooter-img" />
                  </div>
                </div>
              </div>

              <div class="steps-grid">
                ${ORDER_STATUSES.map((st, i) => {
                  const cls = i < currentIdx ? 'done' : (i === currentIdx ? 'current' : '');
                  return `
                    <div class="step-card ${cls}">
                      <div class="step-icon"><i class="fa-solid ${i < currentIdx ? 'fa-check' : st.icon}"></i></div>
                      <div class="step-label">${st.label}</div>
                    </div>
                  `;
                }).join('')}
              </div>
            `;
          })()
      }

      ${order.status === 'delivered' ? renderInlineOrderReviewCard(order) : ''}

      <!-- REAL PINNED LOCATION MAP -->
      <div>
        <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px;">
          <strong style="font-size:0.78rem; text-transform:uppercase; color:var(--text-muted);">
            <i class="fa-solid fa-map-location-dot"></i> Delivery Location — ${escapeHtml(order.location_address)}
          </strong>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <a href="${gmapsUrl}" target="_blank" rel="noopener" class="btn btn-ghost btn-sm">
              <i class="fa-solid fa-arrow-up-right-from-square"></i> Google Maps
            </a>
            ${canEditLocation ? `
              <button type="button" class="btn btn-outline btn-sm" onclick="toggleTrackLocationEditor()">
                <i class="fa-solid fa-location-crosshairs"></i> Update Location
              </button>
            ` : ''}
          </div>
        </div>
        <div id="trackLeafletMap" class="leaflet-map-container track-map"></div>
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

      <!-- ASSIGNED RIDER -->
      <div class="rider-row" style="margin:0;">
        ${rider
          ? `
            <div style="display:flex; align-items:center; gap:10px;">
              <div class="avatar-circle"><i class="fa-solid fa-motorcycle"></i></div>
              <div>
                <div style="font-weight:700; font-size:0.88rem;">
                  ${escapeHtml(rider.full_name)}
                  ${rider.rating ? `<span class="rider-rating-badge"><i class="fa-solid fa-star"></i> ${Number(rider.rating).toFixed(1)}</span>` : ''}
                </div>
                <div style="font-size:0.76rem; color:var(--text-muted);">${escapeHtml(rider.vehicle)}</div>
              </div>
            </div>
            <a href="tel:${escapeHtml(rider.phone)}" class="btn btn-outline btn-sm">
              <i class="fa-solid fa-phone"></i> ${escapeHtml(rider.phone)}
            </a>
          `
          : `<div style="font-size:0.82rem; color:var(--text-muted);"><i class="fa-solid fa-motorcycle"></i> Waiting for Owner to assign a verified rider...</div>`
        }
      </div>

      <!-- ADDRESS & ITEMS -->
      <div class="meta-grid">
        <div>
          <strong style="font-size:0.74rem; color:var(--text-muted); text-transform:uppercase;">Delivery Details</strong>
          <div style="margin-top:4px;"><strong>${escapeHtml(order.customer_name)}</strong> (${escapeHtml(order.customer_phone)})</div>
          <div><i class="fa-solid fa-location-dot" style="color:var(--crimson);"></i> ${escapeHtml(order.location_address)}</div>
          ${(order.landmark || order.location_note) ? `
            <div class="note-box" style="margin-top:6px;">
              ${order.landmark ? `<strong>Landmark:</strong> ${escapeHtml(order.landmark)}<br/>` : ''}
              ${order.location_note ? `<strong>Note:</strong> ${escapeHtml(order.location_note)}` : ''}
            </div>
          ` : ''}
        </div>
        <div>
          <strong style="font-size:0.74rem; color:var(--text-muted); text-transform:uppercase;">
            Order Items • Delivery Charge: ${formatRs(order.delivery_fee)}
          </strong>
          <div style="margin-top:4px; display:flex; flex-direction:column; gap:3px;">
            ${(order.items || []).map(it => `<div style="display:flex; justify-content:space-between;"><span>${it.qty}× ${escapeHtml(it.name)}</span><span>${formatRs(it.price * it.qty)}</span></div>`).join('')}
            ${Number(order.discount || 0) > 0 ? `<div style="display:flex; justify-content:space-between; color:var(--open-text);"><span>Voucher${order.voucher_code ? ` (${escapeHtml(order.voucher_code)})` : ''}</span><span>- ${formatRs(order.discount)}</span></div>` : ''}
            ${Number(order.rider_tip || 0) > 0 ? `<div style="display:flex; justify-content:space-between; color:var(--crimson);"><span><i class="fa-solid fa-heart"></i> Tip to Rider</span><span>+ ${formatRs(order.rider_tip)}</span></div>` : ''}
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
  trackMap = L.map(el, {
    zoomControl: false,
    attributionControl: false,
    dragging: true,
    touchZoom: true,
    scrollWheelZoom: true,
    doubleClickZoom: true
  }).setView([lat, lng], 16);
  const { street } = createModernTileLayers();
  street.addTo(trackMap);

  const kLat = Number(storeSettings.kitchen_lat ?? 26.5294);
  const kLng = Number(storeSettings.kitchen_lng ?? 87.2799);
  L.marker([kLat, kLng], { icon: createKitchenPinIcon() }).addTo(trackMap);
  const dKm = haversineKmClient(kLat, kLng, lat, lng);
  if (dKm !== null && dKm <= 25) {
    L.polyline([[kLat, kLng], [lat, lng]], { color: '#772728', weight: 3, opacity: 0.8, dashArray: '7, 7' }).addTo(trackMap);
    if (trackedOrder && ['assigned', 'out_for_delivery'].includes(trackedOrder.status)) {
      const frac = trackedOrder.status === 'out_for_delivery' ? 0.62 : 0.22;
      const rLat = kLat + (lat - kLat) * frac;
      const rLng = kLng + (lng - kLng) * frac;
      const riderIcon = L.divIcon({
        className: '',
        html: '<div class="kp-rider-map-scooter"><img src="assets/rider-scooter.png?v=2" alt="Rider" /></div>',
        iconSize: [54, 54],
        iconAnchor: [27, 42]
      });
      L.marker([rLat, rLng], { icon: riderIcon }).addTo(trackMap);
    }
  }

  trackMarker = L.marker([lat, lng], { icon: createKpPinIcon() }).addTo(trackMap);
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
      trackEditMap = L.map(el, {
        zoomControl: false,
        attributionControl: false,
        dragging: true,
        touchZoom: true,
        scrollWheelZoom: true,
        doubleClickZoom: true
      }).setView([trackEditLat, trackEditLng], 16);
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
  if (!isGpsSecureOrigin() || !navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      trackEditLat = Number(pos.coords.latitude.toFixed(6));
      trackEditLng = Number(pos.coords.longitude.toFixed(6));
      if (trackEditMap && trackEditMarker) {
        trackEditMap.setView([trackEditLat, trackEditLng], 16);
        trackEditMarker.setLatLng([trackEditLat, trackEditLng]);
      }
      document.getElementById('teAddress').value = await reverseGeocodeNepal(trackEditLat, trackEditLng);
    },
    () => {},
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
    showToast('Your delivery location has been updated.', 'success', 'Delivery Address Updated');
    renderTrackedOrderResult();
  } catch (err) {
    showToast(err.message || 'Could not update location.', 'error', 'Address Update Failed');
  }
}

/* ==========================================================================
   7. CUSTOMER ACCOUNT VIEW
   ========================================================================== */
/* ==========================================================================
   7. CUSTOMER ACCOUNT, PROFILE SETTINGS, SAVED ADDRESSES & REWARD TIERS
   ========================================================================== */
function getUserPrefsLocal() {
  if (!currentUser) return {};
  return loadLocalJson(`kp_user_prefs_${currentUser.id}`, {});
}

function saveUserPrefsLocal(patch) {
  if (!currentUser) return;
  const cur = getUserPrefsLocal();
  saveLocalJson(`kp_user_prefs_${currentUser.id}`, { ...cur, ...patch });
}

function getCustomerAvatarUrl() {
  if (!currentUser) return '';
  const local = getUserPrefsLocal();
  if (local.avatar_removed) return '';
  return local.avatar_url || currentProfile?.avatar_url || currentUser.user_metadata?.avatar_url || currentUser.user_metadata?.picture || '';
}

function getCustomerSavedAddresses() {
  if (!currentUser) return [];
  const local = getUserPrefsLocal();
  if (Array.isArray(currentProfile?.saved_addresses) && currentProfile.saved_addresses.length > 0) {
    return currentProfile.saved_addresses;
  }
  return Array.isArray(local.saved_addresses) ? local.saved_addresses : [];
}

function setAccountSubTab(tab) {
  if (!VALID_ACCOUNT_SUBTABS.includes(tab)) return;
  accountSubTab = tab;
  try { localStorage.setItem(ACCOUNT_SUBTAB_KEY, tab); } catch {}
  renderAccountView();
  if (currentUser && (tab === 'rewards' || tab === 'orders' || tab === 'profile')) {
    refreshCustomerProfileLive();
  }
}

async function handleCustomerAvatarUpload(input) {
  const file = input?.files?.[0];
  if (!file || !currentUser) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = async () => {
      const size = 240;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      const minSide = Math.min(img.width, img.height);
      const sx = Math.floor((img.width - minSide) / 2);
      const sy = Math.floor((img.height - minSide) / 2);
      ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);

      saveUserPrefsLocal({ avatar_url: dataUrl, avatar_removed: false });
      currentProfile = { ...(currentProfile || {}), avatar_url: dataUrl };
      updateAuthUI();
      renderAccountView();

      const { error } = await sb
        .from('profiles')
        .update({ avatar_url: dataUrl, updated_at: new Date().toISOString() })
        .eq('id', currentUser.id);
      if (error) {
        console.warn('Could not save photo to server:', error.message);
      }
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
  if (input) input.value = '';
}

async function removeCustomerAvatar() {
  if (!currentUser) return;
  saveUserPrefsLocal({ avatar_url: '', avatar_removed: true });
  currentProfile = { ...(currentProfile || {}), avatar_url: '' };
  updateAuthUI();
  renderAccountView();
  await sb.from('profiles').update({ avatar_url: '', updated_at: new Date().toISOString() }).eq('id', currentUser.id).then(() => {});
}

async function submitCustomerProfileEdit(e) {
  e.preventDefault();
  if (!currentUser) return;
  const fullName = document.getElementById('epFullName').value.trim();
  const phoneRaw = document.getElementById('epPhone').value.trim();
  const newEmail = document.getElementById('epEmail').value.trim().toLowerCase();

  if (!fullName || fullName.length < 2) return showToast('Enter your full name.', 'error');
  if (!isValidRealEmail(newEmail)) return showToast('Enter a valid email address.', 'error');
  let normPhone = '';
  if (phoneRaw) {
    normPhone = normalizeNepalPhoneClient(phoneRaw);
    if (!normPhone) return showToast('Enter a valid 10-digit Nepal phone number (e.g. 98XXXXXXXX).', 'error');
  }

  const btn = document.getElementById('epSaveBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-inline"></span> Saving...'; }

  try {
    const res = await callKhanteApi({
      action: 'update_customer_profile',
      full_name: fullName,
      phone: normPhone,
      email: newEmail
    });

    if (res?.profile) {
      currentProfile = res.profile;
    } else {
      currentProfile = { ...(currentProfile || {}), full_name: fullName, phone: normPhone || null, email: newEmail };
    }
    if (res?.email) {
      currentUser = { ...currentUser, email: res.email };
    }

    // Refresh auth session so updated email/metadata stays synced immediately
    const { data: refreshed } = await sb.auth.refreshSession().catch(() => ({ data: null }));
    if (refreshed?.session?.user) {
      currentUser = refreshed.session.user;
    }

    updateAuthUI();
    renderAccountView();
    showToast(
      res?.email_changed
        ? `Profile & email (${newEmail}) updated successfully!`
        : 'Profile details updated successfully!',
      'success',
      'Profile Updated'
    );
  } catch (err) {
    showToast(err.message || 'Could not update profile.', 'error');
  } finally {
    const b = document.getElementById('epSaveBtn');
    if (b) { b.disabled = false; b.innerHTML = '<i class="fa-solid fa-check"></i> Save Changes'; }
  }
}

async function submitCustomerPasswordChange(e) {
  e.preventDefault();
  if (!currentUser) return;
  const oldPass = document.getElementById('cpOldPass')?.value || '';
  const p1 = document.getElementById('cpNewPass')?.value || '';
  const p2 = document.getElementById('cpConfirmPass')?.value || '';
  if (!oldPass) return showToast('Enter your current password first.', 'error');
  if (p1.length < 6) return showToast('New password must be at least 6 characters.', 'error');
  if (p1 !== p2) return showToast('New password and confirm password do not match.', 'error');
  if (p1 === oldPass) return showToast('New password must be different from your current password.', 'error');

  const idleHtml = '<i class="fa-solid fa-key"></i> Update Password';
  const normEmail = (currentUser.email || '').toLowerCase();
  const noticePre = document.getElementById('cpHoldNotice');
  if (noticePre && !noticePre.classList.contains('is-locked')) {
    noticePre.classList.add('hidden');
    noticePre.innerHTML = '';
  }

  const btn = document.getElementById('cpSaveBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-inline"></span> Updating...'; }
  let isLockedHold = false;
  try {
    const res = await callKhanteApi({
      action: 'change_customer_password',
      current_password: oldPass,
      new_password: p1
    });

    kpClearPortalHold('pwchange', 'cpHoldNotice', 'cpSaveBtn', idleHtml);
    if (res?.session?.access_token && res?.session?.refresh_token) {
      await sb.auth.setSession({
        access_token: res.session.access_token,
        refresh_token: res.session.refresh_token
      }).catch(() => {});
    }

    ['cpOldPass', 'cpNewPass', 'cpConfirmPass'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    showToast('Your password has been updated.', 'success', 'Password Updated');
  } catch (err) {
    if (err?.data?.locked && (err?.data?.remaining_seconds || err?.data?.locked_until)) {
      isLockedHold = true;
      const ms = kpComputeHoldMs(err.data.remaining_seconds, err.data.locked_until);
      if (ms > Date.now()) {
        kpSetPortalHold('pwchange', normEmail, ms);
        kpStartHoldCountdown('pwchange', ms, 'cpHoldNotice', 'cpSaveBtn', idleHtml);
      }
    } else if (err?.data?.attempts_left !== undefined) {
      const notice = document.getElementById('cpHoldNotice');
      if (notice) {
        const left = Number(err.data.attempts_left);
        notice.classList.remove('hidden', 'is-locked');
        notice.innerHTML = `<i class="fa-solid fa-circle-exclamation"></i><span>Incorrect current password. <strong>${left}</strong> attempt${left === 1 ? '' : 's'} remaining.</span>`;
      }
    }
    showToast(err.message || 'Could not update password.', 'error', isLockedHold ? 'Temporarily Paused' : 'Incorrect Password');
  } finally {
    const b = document.getElementById('cpSaveBtn');
    if (b && !isLockedHold) { b.disabled = false; b.innerHTML = idleHtml; }
  }
}

let tempAddrLat = null;
let tempAddrLng = null;

function captureGpsForNewSavedAddress() {
  if (!isGpsSecureOrigin() || !navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      tempAddrLat = Number(pos.coords.latitude.toFixed(6));
      tempAddrLng = Number(pos.coords.longitude.toFixed(6));
      const resolved = await reverseGeocodeNepal(tempAddrLat, tempAddrLng);
      const addrIn = document.getElementById('naAddress');
      if (addrIn) addrIn.value = resolved;
    },
    () => {},
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

async function persistSavedAddresses(list) {
  saveUserPrefsLocal({ saved_addresses: list });
  if (currentProfile) currentProfile.saved_addresses = list;
  await sb.from('profiles').update({ saved_addresses: list, updated_at: new Date().toISOString() }).eq('id', currentUser.id).then(() => {});
  renderAccountView();
}

async function submitAddNewSavedAddress(e) {
  e.preventDefault();
  if (!currentUser) return;
  const label = document.getElementById('naLabel').value.trim() || 'Home';
  const address = document.getElementById('naAddress').value.trim();
  const landmark = document.getElementById('naLandmark').value.trim();
  const note = document.getElementById('naNote').value.trim();
  if (!address) return showToast('Enter a delivery street address.', 'error');

  const existing = getCustomerSavedAddresses();
  const newItem = {
    id: `addr_${Date.now()}`,
    label,
    address,
    landmark,
    note,
    lat: tempAddrLat,
    lng: tempAddrLng,
    is_default: existing.length === 0
  };
  tempAddrLat = null;
  tempAddrLng = null;
  await persistSavedAddresses([newItem, ...existing]);
  showToast(`Saved "${label}" as a delivery address.`, 'success', 'Delivery Address Saved');
}

async function setDefaultSavedAddress(addrId) {
  const list = getCustomerSavedAddresses().map(a => ({ ...a, is_default: a.id === addrId }));
  await persistSavedAddresses(list);
  showToast('Your default delivery address has been set.', 'success', 'Default Address Set');
}

async function deleteSavedAddress(addrId) {
  const list = getCustomerSavedAddresses().filter(a => a.id !== addrId);
  await persistSavedAddresses(list);
}

/* ==========================================================================
   CELEBRATORY POPUPS (Reward Tier Milestone & Special Offers)
   ========================================================================== */
function checkAndCelebrateRewardTier() {
  if (!currentUser || !currentProfile) return;
  const pts = Number(currentProfile.reward_points || 0);
  const tierInfo = getCustomerRewardTier(pts, storeSettings);
  if (!tierInfo?.cfg?.enabled || !tierInfo?.current) return;
  // Celebrate when reaching Silver or any tier above the starter 0-pt tier
  if (Number(tierInfo.current.min || 0) <= 0) return;

  const storageKey = `kp_celebrated_tier_${currentUser.id}`;
  const prev = loadLocalJson(storageKey, { min: 0, name: '' });
  if (Number(prev?.min || 0) >= Number(tierInfo.current.min)) return;

  saveLocalJson(storageKey, { min: Number(tierInfo.current.min), name: tierInfo.current.name });
  showTierCelebrationModal(tierInfo, pts);
}

function showTierCelebrationModal(tierInfo, pts) {
  const body = document.getElementById('kpCelebrateBody');
  if (!body || !tierInfo?.current) return;
  const t = tierInfo.current;
  const next = tierInfo.next;
  body.innerHTML = `
    <div class="celebrate-card celebrate-tier">
      <button type="button" class="close-btn celebrate-close" onclick="closeModal('kpCelebrateModal')" aria-label="Close">
        <i class="fa-solid fa-xmark"></i>
      </button>
      <div class="celebrate-confetti" aria-hidden="true">
        <span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span>
      </div>
      <div class="celebrate-badge celebrate-badge-img">
        ${renderRewardTierBadge(t, 'xl')}
      </div>
      <div class="celebrate-kicker"><i class="fa-solid fa-star"></i> MILESTONE UNLOCKED</div>
      <h3 class="celebrate-title">CONGRATULATIONS!</h3>
      <p class="celebrate-sub">
        You have reached <strong style="color:${escapeHtml(t.color)};">${escapeHtml(t.name)} Level</strong> with <strong>${formatPoints(pts)} Reward Points</strong>!
      </p>
      <div class="celebrate-perk-box">
        <div class="celebrate-perk-title"><i class="fa-solid fa-gift"></i> Your Unlocked Benefit</div>
        <div class="celebrate-perk-val">${escapeHtml(t.perk)}</div>
        ${t.discount_pct > 0 ? `<div class="celebrate-perk-pill">${t.discount_pct}% Instant Discount${t.free_delivery ? ' + Free Delivery' : ''}</div>` : ''}
      </div>
      ${next ? `<div class="celebrate-next">Earn <strong>${formatPoints(tierInfo.ptsToNext)} more pts</strong> to unlock <strong>${escapeHtml(next.name)}</strong>!</div>` : `<div class="celebrate-next">You have reached our highest VIP Loyalty Tier!</div>`}
      <div class="celebrate-actions">
        <button type="button" class="btn btn-primary btn-block" onclick="closeModal('kpCelebrateModal')">
          <i class="fa-solid fa-champagne-glasses"></i> Awesome!
        </button>
        <button type="button" class="btn btn-outline btn-sm btn-block" onclick="closeModal('kpCelebrateModal'); openAccountTab('rewards');">
          <i class="fa-solid fa-award"></i> View My Rewards
        </button>
      </div>
    </div>
  `;
  openModal('kpCelebrateModal');
}

function showOffersCelebrationModal() {
  const body = document.getElementById('kpCelebrateBody');
  if (!body) return;
  const offerItems = menuItems
    .filter(m => m.available && getOfferPercent(m) > 0)
    .sort((a, b) => getOfferPercent(b) - getOfferPercent(a));
  if (offerItems.length === 0) return;

  const maxPct = getOfferPercent(offerItems[0]);
  const topDeals = offerItems.slice(0, 3);
  body.innerHTML = `
    <div class="celebrate-card celebrate-offer">
      <button type="button" class="close-btn celebrate-close" onclick="closeModal('kpCelebrateModal')" aria-label="Close">
        <i class="fa-solid fa-xmark"></i>
      </button>
      <div class="celebrate-confetti" aria-hidden="true">
        <span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span>
      </div>
      <div class="celebrate-badge" style="background-color:var(--crimson);">
        <i class="fa-solid fa-tags"></i>
      </div>
      <div class="celebrate-kicker"><i class="fa-solid fa-fire"></i> LIMITED TIME DEALS</div>
      <h3 class="celebrate-title">GREAT OFFERS LIVE!</h3>
      <p class="celebrate-sub">
        Save up to <strong>${maxPct}% OFF</strong> across <strong>${offerItems.length} item${offerItems.length > 1 ? 's' : ''}</strong> right now.
      </p>
      <div class="celebrate-deals-list">
        ${topDeals.map(item => {
          const eff = getEffectivePrice(item);
          const pct = getOfferPercent(item);
          return `
            <div class="celebrate-deal-row">
              <img src="${escapeHtml(resolveMenuImage(item))}" alt="" class="celebrate-deal-img" />
              <div class="celebrate-deal-info">
                <strong>${escapeHtml(item.name)}</strong>
                <div>
                  <span class="celebrate-deal-price">${formatRs(eff)}</span>
                  <span class="price-old">${formatRs(item.price)}</span>
                </div>
              </div>
              <span class="offer-pill">-${pct}%</span>
            </div>
          `;
        }).join('')}
      </div>
      <div class="celebrate-actions">
        <button type="button" class="btn btn-primary btn-block" onclick="closeModal('kpCelebrateModal'); document.getElementById('menuCatalog')?.scrollIntoView({behavior:'smooth'});">
          <i class="fa-solid fa-bag-shopping"></i> Explore All ${offerItems.length} Offer${offerItems.length > 1 ? 's' : ''}
        </button>
      </div>
    </div>
  `;
  openModal('kpCelebrateModal');
}

function renderAccountView() {
  const wrap = document.getElementById('accountContent');
  if (!wrap) return;

  if (!currentUser) {
    wrap.innerHTML = `
      <div class="panel gate-card">
        <i class="fa-regular fa-user" style="font-size:2.2rem; color:var(--crimson); margin-bottom:10px;"></i>
        <h2 class="panel-title" style="justify-content:center; margin-bottom:6px;">CUSTOMER ACCOUNT</h2>
        <p class="panel-sub" style="margin-bottom:16px;">Sign in with Google or Email to manage your profile, saved addresses, orders &amp; reward points.</p>
        <div style="display:flex; flex-direction:column; gap:8px;">
          <button class="btn btn-primary btn-block" onclick="openAuthModal(false)"><i class="fa-solid fa-right-to-bracket"></i> Login / Sign Up</button>
          <button class="btn btn-ghost btn-block" onclick="switchCustomerView('menu')">Browse Menu as Guest</button>
        </div>
      </div>
    `;
    return;
  }

  const displayName = currentProfile?.full_name || currentUser.user_metadata?.full_name || currentUser.email || 'Member';
  const avatarUrl = getCustomerAvatarUrl();
  const savedAddrs = getCustomerSavedAddresses();
  const ptsBalance = Number(currentProfile?.reward_points || 0);
  const tierInfo = getCustomerRewardTier(ptsBalance, storeSettings);
  const rCfg = tierInfo.cfg;
  const isDark = getEffectiveTheme() === 'dark';

  const navItems = [
    { id: 'profile',   icon: 'fa-id-card',         label: 'Profile' },
    { id: 'edit',      icon: 'fa-user-pen',        label: 'Edit Profile' },
    { id: 'password',  icon: 'fa-key',             label: 'Change Password' },
    { id: 'orders',    icon: 'fa-receipt',         label: `Orders (${userOrders.length})` },
    { id: 'addresses', icon: 'fa-map-location-dot',label: `My Addresses (${savedAddrs.length})` },
    { id: 'rewards',   icon: 'fa-award',           label: 'Reward Points' }
  ];

  wrap.innerHTML = `
    <div class="panel">
      <!-- Top Profile Banner -->
      <div class="acct-hero-card">
        <div class="acct-hero-left">
          <div class="account-avatar-wrap">
            ${avatarUrl
              ? `<img src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(displayName)}" class="account-avatar-img" />`
              : `<div class="avatar-circle" style="width:64px; height:64px; font-size:1.2rem; border:2.5px solid var(--crimson);">${getInitials(displayName)}</div>`
            }
            <label class="account-avatar-upload" title="Choose Profile Photo">
              <i class="fa-solid fa-camera"></i>
              <input type="file" accept="image/*" style="display:none;" onchange="handleCustomerAvatarUpload(this)" />
            </label>
          </div>
          <div style="min-width:0;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <h2 class="panel-title">${escapeHtml(displayName)}</h2>
              <span class="tier-badge-pill" style="color:${escapeHtml(tierInfo.current.color)};">
                ${renderRewardTierBadge(tierInfo.current, 'xs')} ${escapeHtml(tierInfo.current.name)}
              </span>
            </div>
            <p class="panel-sub" style="word-break:break-word;">
              ${escapeHtml(currentUser.email || '')}${currentProfile?.phone ? ` • ${escapeHtml(currentProfile.phone)}` : ''}
            </p>
            <div style="font-size:0.76rem; color:var(--open-text); font-weight:700; margin-top:3px;">
              <i class="fa-solid fa-award"></i> ${formatPoints(ptsBalance)} Points
              ${tierInfo.current.discount_pct > 0 ? ` • ${tierInfo.current.discount_pct}% Tier Discount Active` : ''}
            </div>
          </div>
        </div>
        <div class="acct-hero-actions">
          <button type="button" class="btn btn-outline btn-sm" onclick="toggleThemeMode(); renderAccountView();">
            <i class="fa-solid ${isDark ? 'fa-sun' : 'fa-moon'}"></i> ${isDark ? 'Light Mode' : 'Dark Mode'}
          </button>
          <button type="button" class="btn btn-danger btn-sm" onclick="logoutCustomer()">
            <i class="fa-solid fa-right-from-bracket"></i> Sign Out
          </button>
        </div>
      </div>

      <!-- Account Navigation Pills (Stays Locked on Active Selection) -->
      <div class="acct-sub-nav" role="tablist">
        ${navItems.map(n => `
          <button type="button" data-acct-tab="${n.id}" aria-selected="${accountSubTab === n.id ? 'true' : 'false'}" class="acct-nav-pill ${accountSubTab === n.id ? 'active' : ''}" onclick="setAccountSubTab('${n.id}')">
            <i class="fa-solid ${n.icon}"></i>
            <span>${n.label}</span>
          </button>
        `).join('')}
      </div>

      <!-- TAB 1: PROFILE OVERVIEW -->
      ${accountSubTab === 'profile' ? `
        <div class="kpi-grid">
          <div class="kpi-box"><div class="kpi-label">Loyalty Tier</div><div class="kpi-val kpi-tier-val" style="color:${escapeHtml(tierInfo.current.color)};">${renderRewardTierBadge(tierInfo.current, 'sm')} <span>${escapeHtml(tierInfo.current.name)}</span></div></div>
          <div class="kpi-box"><div class="kpi-label">Reward Points</div><div class="kpi-val" style="color:var(--open-text);">${formatPoints(ptsBalance)}</div></div>
          <div class="kpi-box"><div class="kpi-label">Total Orders</div><div class="kpi-val">${userOrders.length}</div></div>
          <div class="kpi-box"><div class="kpi-label">Saved Addresses</div><div class="kpi-val">${savedAddrs.length}</div></div>
        </div>

        <div class="acct-card">
          <div class="acct-card-title"><i class="fa-solid fa-user"></i> Account Details</div>
          <div class="form-grid two-col" style="font-size:0.86rem;">
            <div><span style="color:var(--text-muted);">Full Name:</span> <strong>${escapeHtml(displayName)}</strong></div>
            <div><span style="color:var(--text-muted);">Email:</span> <strong>${escapeHtml(currentUser.email || '')}</strong></div>
            <div><span style="color:var(--text-muted);">Phone:</span> <strong>${escapeHtml(currentProfile?.phone || 'Not set')}</strong></div>
            <div><span style="color:var(--text-muted);">Default Address:</span> <strong>${escapeHtml((savedAddrs.find(a => a.is_default) || savedAddrs[0])?.address || 'Not saved yet')}</strong></div>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:14px;">
            <button type="button" class="btn btn-primary btn-sm" onclick="setAccountSubTab('edit')"><i class="fa-solid fa-user-pen"></i> Edit Profile &amp; Photo</button>
            <button type="button" class="btn btn-outline btn-sm" onclick="setAccountSubTab('addresses')"><i class="fa-solid fa-map-location-dot"></i> Manage Addresses</button>
            <button type="button" class="btn btn-outline btn-sm" onclick="setAccountSubTab('rewards')"><i class="fa-solid fa-award"></i> View Reward Tiers</button>
          </div>
        </div>

      <!-- TAB 2: EDIT PROFILE (PHOTO UPLOAD / REMOVE, NAME, PHONE, EMAIL) -->
      ` : accountSubTab === 'edit' ? `
        <div class="acct-card">
          <div class="acct-card-title"><i class="fa-solid fa-camera"></i> Profile Photo</div>
          <div class="acct-photo-row">
            ${avatarUrl
              ? `<img src="${escapeHtml(avatarUrl)}" alt="" class="account-avatar-img" />`
              : `<div class="avatar-circle" style="width:64px; height:64px; font-size:1.2rem; border:2px solid var(--crimson);">${getInitials(displayName)}</div>`
            }
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <label class="btn btn-primary btn-sm" style="cursor:pointer;">
                <i class="fa-solid fa-upload"></i> ${avatarUrl ? 'Choose New Photo' : 'Add New Photo'}
                <input type="file" accept="image/*" style="display:none;" onchange="handleCustomerAvatarUpload(this)" />
              </label>
              ${avatarUrl ? `
                <button type="button" class="btn btn-danger btn-sm" onclick="removeCustomerAvatar()">
                  <i class="fa-solid fa-trash"></i> Remove Photo
                </button>
              ` : ''}
            </div>
          </div>
        </div>

        <div class="acct-card">
          <div class="acct-card-title"><i class="fa-solid fa-user-pen"></i> Edit Name, Phone &amp; Email</div>
          <form onsubmit="submitCustomerProfileEdit(event)" class="form-grid">
            <div class="form-grid two-col">
              <div class="form-group">
                <label class="form-label">Full Name <span class="req">*</span></label>
                <input type="text" id="epFullName" class="form-input" value="${escapeHtml(displayName)}" required />
              </div>
              <div class="form-group">
                <label class="form-label">Nepal Phone Number</label>
                <input type="tel" id="epPhone" class="form-input" value="${escapeHtml(currentProfile?.phone || '')}" placeholder="98XXXXXXXX" />
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">Email Address <span class="req">*</span></label>
              <input type="email" id="epEmail" class="form-input" value="${escapeHtml(currentUser.email || '')}" required />
            </div>
            <button type="submit" id="epSaveBtn" class="btn btn-primary"><i class="fa-solid fa-check"></i> Save Changes</button>
          </form>
        </div>

      <!-- TAB 3: CHANGE PASSWORD -->
      ` : accountSubTab === 'password' ? `
        <div class="acct-card">
          <div class="acct-card-title"><i class="fa-solid fa-key"></i> Change Account Password</div>
          <form onsubmit="submitCustomerPasswordChange(event)" class="form-grid" style="max-width:440px;">
            <div class="form-group">
              <label class="form-label">Current Password <span class="req">*</span></label>
              <div class="pw-input-wrap">
                <input type="password" id="cpOldPass" class="form-input" placeholder="Enter your current password" autocomplete="current-password" required />
                <button type="button" class="pw-eye-btn" onmousedown="event.preventDefault()" onclick="kpTogglePasswordVisibility('cpOldPass', this)" title="Show password" aria-label="Show password" aria-pressed="false">${KP_EYE_SHOW_SVG}</button>
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">New Password <span class="req">*</span></label>
              <div class="pw-input-wrap">
                <input type="password" id="cpNewPass" class="form-input" placeholder="Minimum 6 characters" minlength="6" autocomplete="new-password" required />
                <button type="button" class="pw-eye-btn" onmousedown="event.preventDefault()" onclick="kpTogglePasswordVisibility('cpNewPass', this)" title="Show password" aria-label="Show password" aria-pressed="false">${KP_EYE_SHOW_SVG}</button>
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">Confirm New Password <span class="req">*</span></label>
              <div class="pw-input-wrap">
                <input type="password" id="cpConfirmPass" class="form-input" placeholder="Re-enter new password" minlength="6" autocomplete="new-password" required />
                <button type="button" class="pw-eye-btn" onmousedown="event.preventDefault()" onclick="kpTogglePasswordVisibility('cpConfirmPass', this)" title="Show password" aria-label="Show password" aria-pressed="false">${KP_EYE_SHOW_SVG}</button>
              </div>
            </div>
            <div id="cpHoldNotice" class="auth-hold-notice hidden" role="alert"></div>
            <button type="submit" id="cpSaveBtn" class="btn btn-primary"><i class="fa-solid fa-key"></i> Update Password</button>
            <button type="button" class="toggle-link" onclick="openForgotPasswordModal(currentUser?.email || '')"><i class="fa-solid fa-circle-question"></i> Forgot password?</button>
          </form>
        </div>

      <!-- TAB 4: ORDER HISTORY -->
      ` : accountSubTab === 'orders' ? `
        <h3 style="font-size:0.94rem; margin-bottom:10px; color:var(--text-secondary);"><i class="fa-solid fa-receipt"></i> Order History (${userOrders.length})</h3>
        ${userOrders.length === 0
          ? `<div class="empty-state"><i class="fa-solid fa-receipt"></i>You haven't placed an order yet.</div>`
          : userOrders.map(o => `
              <div class="order-card">
                <div class="order-head">
                  <div>
                    <strong>${escapeHtml(o.order_code)}</strong> <span class="status-pill status-${o.status}" style="margin-left:6px;">${o.status.replace(/_/g, ' ')}</span>
                    ${Number(o.reward_points_earned || 0) > 0 ? `
                      <span class="pay-verify-pill ${o.status === 'delivered' ? 'verified' : 'pending'}" style="margin-left:6px;">
                        <i class="fa-solid fa-award"></i> +${formatPoints(o.reward_points_earned)} pts ${o.status === 'delivered' ? '' : '(On Delivery)'}
                      </span>
                    ` : ''}
                    <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">${formatOrderTime(o.created_at)} • ${escapeHtml(o.location_address)}</div>
                  </div>
                  <div class="order-head-actions">
                    <strong style="color:var(--crimson);">${formatRs(o.total)}</strong>
                    ${o.status === 'delivered' && !o.review_rating
                      ? `<button type="button" class="btn btn-primary btn-sm" onclick="openOrderReviewModal('${escapeHtml(o.order_code)}')"><i class="fa-regular fa-star"></i> Rate Order</button>`
                      : ''}
                    <button class="btn btn-outline btn-sm" onclick="fetchTrackedOrder('${escapeHtml(o.order_code)}'); switchCustomerView('track');"><i class="fa-solid fa-location-dot"></i> Track</button>
                  </div>
                </div>
                <div style="font-size:0.8rem; color:var(--text-secondary);">${(o.items || []).map(i => `${i.qty}× ${escapeHtml(i.name)}`).join(', ')}</div>
                ${o.status === 'cancelled' && o.cancel_reason ? `
                  <div class="order-inline-cancel"><i class="fa-solid fa-circle-info"></i> <strong>Cancellation Note:</strong> ${escapeHtml(o.cancel_reason)}</div>
                ` : ''}
                ${o.review_rating ? `
                  <div class="order-review-summary">
                    <div class="order-review-summary-top">
                      ${renderReviewStarsHtml(o.review_rating)}
                      <span class="review-score-text">${o.review_rating}/5 • Your Review</span>
                    </div>
                    ${Array.isArray(o.review_tags) && o.review_tags.length ? `<div class="review-tags-row">${o.review_tags.map(t => `<span class="review-tag-pill">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
                    ${o.review_note ? `<div class="review-note-quote">"${escapeHtml(o.review_note)}"</div>` : ''}
                  </div>
                ` : ''}
              </div>
            `).join('')
        }

      <!-- TAB 5: MY ADDRESSES (SAVE ADDRESS & ADD NEW ADDRESS) -->
      ` : accountSubTab === 'addresses' ? `
        <div class="form-grid two-col">
          <div class="acct-card" style="margin:0;">
            <div class="acct-card-title"><i class="fa-solid fa-plus-circle"></i> Add New Address</div>
            <form onsubmit="submitAddNewSavedAddress(event)" class="form-grid">
              <div class="form-group">
                <label class="form-label">Address Label <span class="req">*</span></label>
                <input type="text" id="naLabel" class="form-input" placeholder="Home, Work, Hostel, Office..." value="Home" required />
              </div>
              <div class="form-group">
                <label class="form-label">
                  <span>Full Street / Tole Address <span class="req">*</span></span>
                  <button type="button" class="btn btn-ghost btn-sm" style="min-height:26px; padding:2px 8px; font-size:0.72rem;" onclick="captureGpsForNewSavedAddress()">
                    <i class="fa-solid fa-location-crosshairs"></i> Use GPS
                  </button>
                </label>
                <input type="text" id="naAddress" class="form-input" placeholder="e.g. Tankisinuwari Chowk, Biratnagar" required />
              </div>
              <div class="form-group">
                <label class="form-label">Nearby Landmark</label>
                <input type="text" id="naLandmark" class="form-input" placeholder="Opposite temple, gate color..." />
              </div>
              <div class="form-group">
                <label class="form-label">Delivery Instructions</label>
                <input type="text" id="naNote" class="form-input" placeholder="Call on arrival, 2nd floor..." />
              </div>
              <button type="submit" class="btn btn-primary btn-block"><i class="fa-solid fa-bookmark"></i> Save Address</button>
            </form>
          </div>

          <div>
            <h3 style="font-size:0.94rem; margin-bottom:10px; color:var(--text-secondary);"><i class="fa-solid fa-map-location-dot"></i> My Saved Addresses (${savedAddrs.length})</h3>
            ${savedAddrs.length === 0
              ? `<div class="empty-state"><i class="fa-solid fa-house"></i>No saved addresses yet. Add your Home or Work address for 1-tap checkout.</div>`
              : `<div style="display:flex; flex-direction:column; gap:10px;">
                  ${savedAddrs.map(a => `
                    <div class="saved-addr-card">
                      <div>
                        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
                          <span class="saved-addr-label"><i class="fa-solid ${a.label.toLowerCase().includes('work') ? 'fa-briefcase' : 'fa-house'}"></i> ${escapeHtml(a.label)}</span>
                          ${a.is_default ? `<span class="pay-verify-pill verified"><i class="fa-solid fa-circle-check"></i> Default</span>` : ''}
                        </div>
                        <div style="font-weight:700; font-size:0.86rem;">${escapeHtml(a.address)}</div>
                        ${(a.landmark || a.note) ? `<div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">${escapeHtml(a.landmark || '')} ${a.note ? `• ${escapeHtml(a.note)}` : ''}</div>` : ''}
                      </div>
                      <div class="saved-addr-actions">
                        ${!a.is_default ? `<button type="button" class="btn btn-outline btn-sm" onclick="setDefaultSavedAddress('${escapeHtml(a.id)}')"><i class="fa-solid fa-check"></i> Set Default</button>` : ''}
                        <button type="button" class="btn btn-danger btn-sm" onclick="deleteSavedAddress('${escapeHtml(a.id)}')" title="Delete"><i class="fa-solid fa-trash"></i></button>
                      </div>
                    </div>
                  `).join('')}
                </div>`
            }
          </div>
        </div>

      <!-- TAB 6: REWARD POINTS & LOYALTY LEVELS -->
      ` : `
        <div class="reward-banner">
          <div class="reward-banner-emblem">
            ${renderRewardTierBadge(tierInfo.current, 'lg')}
          </div>
          <div style="flex:1; min-width:210px;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px;">
              <span class="tier-badge-pill" style="color:${escapeHtml(tierInfo.current.color)};">
                ${renderRewardTierBadge(tierInfo.current, 'xs')} ${escapeHtml(tierInfo.current.name)} Level
              </span>
              <span style="font-size:0.74rem; color:var(--text-muted); font-weight:600;">
                ${tierInfo.next ? `${formatPoints(tierInfo.ptsToNext)} pts to ${escapeHtml(tierInfo.next.name)}` : 'Maximum Tier Reached!'}
              </span>
            </div>
            <div class="reward-points-val">${formatPoints(ptsBalance)} <span style="font-size:0.9rem; font-family:var(--font-sans); font-weight:700;">Points</span></div>
            <div class="bar-track" style="margin:8px 0 6px; height:8px;">
              <div class="bar-fill" style="width:${tierInfo.progressPct}%; background-color:${escapeHtml(tierInfo.current.color)};"></div>
            </div>
            <div style="font-size:0.76rem; color:var(--text-muted);">
              Points are credited automatically after your order is delivered. Earn rate: <strong>Rs. ${rCfg.spendPerPoint} = ${formatPoints(rCfg.pointsPerSpend)} Point</strong> • Redeem: <strong>1 Point = ${formatRs(rCfg.pointValue)}</strong> off.
            </div>
            <div class="pts-calc-strip">
              ${[100, 500, 700, 900].map(amt => `
                <span class="pts-calc-chip">Rs. ${amt} → <strong>${formatPoints(calculateRewardPoints(amt, storeSettings))} pts</strong></span>
              `).join('')}
            </div>
          </div>
          <div class="reward-banner-right">
            <div style="font-size:0.72rem; color:var(--text-muted); font-weight:700; text-transform:uppercase;">Redeemable Value</div>
            <strong style="font-size:1.25rem; color:var(--open-text);">${formatRs(Math.floor(ptsBalance) * rCfg.pointValue)}</strong>
            ${tierInfo.current.discount_pct > 0 ? `<div style="font-size:0.74rem; color:var(--crimson); font-weight:700; margin-top:4px;"><i class="fa-solid fa-tag"></i> Active Benefit: ${tierInfo.current.discount_pct}% Off${tierInfo.current.free_delivery ? ' + Free Delivery' : ''}</div>` : ''}
          </div>
        </div>

        <h3 style="font-size:0.94rem; margin-bottom:10px; color:var(--text-secondary);"><i class="fa-solid fa-layer-group"></i> Loyalty Levels &amp; Badges</h3>
        <div class="tier-grid">
          ${tierInfo.tiers.map((t, idx) => {
            const isCurrent = idx === tierInfo.currentIdx;
            const isUnlocked = ptsBalance >= t.min;
            const rangeText = idx === tierInfo.tiers.length - 1 ? `${t.min}+ pts` : `${t.min} – ${t.max} pts`;
            return `
              <div class="tier-row-card ${isCurrent ? 'current' : (isUnlocked ? 'unlocked' : '')}">
                <div style="display:flex; align-items:center; gap:12px; min-width:0;">
                  <div class="tier-badge-slot ${isUnlocked ? '' : 'is-locked'}">
                    ${renderRewardTierBadge(t, 'md')}
                  </div>
                  <div style="min-width:0;">
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                      <strong>${escapeHtml(t.name)}</strong>
                      <span style="font-size:0.72rem; color:var(--text-muted); font-weight:700;">(${rangeText})</span>
                    </div>
                    <div style="font-size:0.75rem; color:var(--text-secondary); margin-top:2px;">
                      ${escapeHtml(t.perk)}
                      ${t.discount_pct > 0 ? ` • <strong>${t.discount_pct}% Off</strong>` : ''}
                      ${t.free_delivery ? ' • <strong>Free Delivery</strong>' : ''}
                    </div>
                  </div>
                </div>
                <span class="pay-verify-pill ${isCurrent ? 'verified' : (isUnlocked ? 'verified' : 'pending')}">
                  <i class="fa-solid ${isCurrent ? 'fa-circle-check' : (isUnlocked ? 'fa-check' : 'fa-lock')}"></i>
                  ${isCurrent ? 'Current' : (isUnlocked ? 'Unlocked' : `${t.min} pts`)}
                </span>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;
  if (accountSubTab === 'password') {
    kpRestorePortalHold('pwchange', currentUser?.email || '', 'cpHoldNotice', 'cpSaveBtn', '<i class="fa-solid fa-key"></i> Update Password');
  }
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
   CUSTOMER POST-DELIVERY ORDER REVIEW SYSTEM (Stars + Quick Tags + Optional Note)
   ========================================================================== */
const REVIEW_QUICK_TAGS = ['Hot & Fresh', 'Fast Delivery', 'Great Taste', 'Polite Rider', 'Good Packaging'];
let activeReviewRating = 0;
let activeReviewTags = new Set();
let activeReviewOrderCode = '';

function renderInlineOrderReviewCard(order) {
  if (order.review_rating) {
    const tags = Array.isArray(order.review_tags) ? order.review_tags : [];
    return `
      <div class="review-box review-box-done">
        <div class="review-box-head">
          <div>
            <strong><i class="fa-solid fa-circle-check" style="color:var(--open);"></i> Thank you for your review!</strong>
            <div style="font-size:0.74rem; color:var(--text-muted); margin-top:2px;">Your feedback helps Khante Pinte &amp; our riders serve you better.</div>
          </div>
          <div style="display:flex; align-items:center; gap:6px;">
            ${renderReviewStarsHtml(order.review_rating)}
            <strong style="font-size:0.84rem;">${order.review_rating}/5</strong>
          </div>
        </div>
        ${tags.length ? `<div class="review-tags-row">${tags.map(t => `<span class="review-tag-pill">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
        ${order.review_note ? `<div class="review-note-quote">"${escapeHtml(order.review_note)}"</div>` : ''}
      </div>
    `;
  }

  activeReviewOrderCode = order.order_code;
  activeReviewRating = activeReviewRating || 5;
  return `
    <div class="review-box">
      <div class="review-box-head">
        <div>
          <strong><i class="fa-solid fa-star" style="color:#d97706;"></i> Rate Your Delivered Order</strong>
          <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">How was the food &amp; delivery experience? Add an optional note if you'd like.</div>
        </div>
      </div>

      <div class="review-star-picker" id="inlineReviewStars" role="radiogroup" aria-label="Order Rating">
        ${[1, 2, 3, 4, 5].map(n => `
          <button type="button" class="review-star-btn ${n <= activeReviewRating ? 'active' : ''}" onclick="setReviewRating(${n}, 'inline')" aria-label="${n} stars">
            <i class="${n <= activeReviewRating ? 'fa-solid' : 'fa-regular'} fa-star"></i>
          </button>
        `).join('')}
        <span class="review-rating-caption" id="inlineReviewCaption">${getRatingCaption(activeReviewRating)}</span>
      </div>

      <div class="review-tags-picker" id="inlineReviewTags">
        ${REVIEW_QUICK_TAGS.map(t => `
          <button type="button" class="chip ${activeReviewTags.has(t) ? 'active' : ''}" onclick="toggleReviewTag('${escapeHtml(t)}', this)">${escapeHtml(t)}</button>
        `).join('')}
      </div>

      <textarea id="inlineReviewNote" class="form-textarea" rows="2" maxlength="500" placeholder="Optional note (e.g. Momo was piping hot, rider arrived right on time)..."></textarea>
      ${!currentUser ? `<input type="tel" id="inlineReviewPhone" class="form-input" value="${escapeHtml(order.customer_phone || '')}" placeholder="Confirm order phone number" />` : ''}

      <button type="button" id="inlineReviewSubmitBtn" class="btn btn-primary btn-sm" onclick="submitOrderReview('${escapeHtml(order.order_code)}', 'inline')">
        <i class="fa-solid fa-paper-plane"></i> Submit Review
      </button>
    </div>
  `;
}

function getRatingCaption(n) {
  const map = { 1: 'Poor', 2: 'Fair', 3: 'Good', 4: 'Very Good', 5: 'Excellent!' };
  return map[n] || 'Select rating';
}

function setReviewRating(num, scope) {
  activeReviewRating = num;
  const wrap = document.getElementById(scope === 'modal' ? 'modalReviewStars' : 'inlineReviewStars');
  const cap = document.getElementById(scope === 'modal' ? 'modalReviewCaption' : 'inlineReviewCaption');
  if (wrap) {
    wrap.querySelectorAll('.review-star-btn').forEach((btn, idx) => {
      const active = (idx + 1) <= num;
      btn.classList.toggle('active', active);
      const ic = btn.querySelector('i');
      if (ic) ic.className = `${active ? 'fa-solid' : 'fa-regular'} fa-star`;
    });
  }
  if (cap) cap.textContent = getRatingCaption(num);
}

function toggleReviewTag(tag, btn) {
  if (activeReviewTags.has(tag)) {
    activeReviewTags.delete(tag);
    btn?.classList.remove('active');
  } else {
    activeReviewTags.add(tag);
    btn?.classList.add('active');
  }
}

function ensureOrderReviewModal() {
  let m = document.getElementById('orderReviewModal');
  if (m) return m;
  m = document.createElement('div');
  m.id = 'orderReviewModal';
  m.className = 'modal-backdrop';
  m.style.zIndex = '112';
  m.setAttribute('onclick', "if(event.target===this) closeModal('orderReviewModal')");
  m.innerHTML = `
    <div class="modal-sheet" style="max-width:440px;">
      <div class="sheet-handle"></div>
      <div class="modal-head">
        <h3 class="modal-title"><i class="fa-solid fa-star" style="color:#d97706;"></i> RATE YOUR ORDER</h3>
        <button type="button" class="close-btn" onclick="closeModal('orderReviewModal')" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div id="orderReviewModalBody"></div>
    </div>
  `;
  document.body.appendChild(m);
  return m;
}

function openOrderReviewModal(orderCode) {
  ensureOrderReviewModal();
  activeReviewOrderCode = orderCode;
  activeReviewRating = 5;
  activeReviewTags = new Set();

  const body = document.getElementById('orderReviewModalBody');
  if (!body) return;
  body.innerHTML = `
    <div class="form-grid">
      <p class="panel-sub" style="margin:0;">Order <strong>${escapeHtml(orderCode)}</strong> delivered! Share your rating and an optional note.</p>

      <div class="review-star-picker" id="modalReviewStars" role="radiogroup" aria-label="Order Rating">
        ${[1, 2, 3, 4, 5].map(n => `
          <button type="button" class="review-star-btn active" onclick="setReviewRating(${n}, 'modal')" aria-label="${n} stars">
            <i class="fa-solid fa-star"></i>
          </button>
        `).join('')}
        <span class="review-rating-caption" id="modalReviewCaption">Excellent!</span>
      </div>

      <div class="review-tags-picker">
        ${REVIEW_QUICK_TAGS.map(t => `
          <button type="button" class="chip" onclick="toggleReviewTag('${escapeHtml(t)}', this)">${escapeHtml(t)}</button>
        `).join('')}
      </div>

      <div class="form-group">
        <label class="form-label">Optional Note</label>
        <textarea id="modalReviewNote" class="form-textarea" rows="3" maxlength="500" placeholder="Tell us what you liked or what we can improve (optional)..."></textarea>
      </div>

      <button type="button" id="modalReviewSubmitBtn" class="btn btn-primary btn-block" onclick="submitOrderReview('${escapeHtml(orderCode)}', 'modal')">
        <i class="fa-solid fa-paper-plane"></i> Submit Review
      </button>
    </div>
  `;
  openModal('orderReviewModal');
}

async function submitOrderReview(orderCode, scope) {
  if (!activeReviewRating || activeReviewRating < 1 || activeReviewRating > 5) {
    return showToast('Please pick a star rating from 1 to 5.', 'error', 'Rating Required');
  }
  const noteEl = document.getElementById(scope === 'modal' ? 'modalReviewNote' : 'inlineReviewNote');
  const phoneEl = document.getElementById('inlineReviewPhone');
  const btn = document.getElementById(scope === 'modal' ? 'modalReviewSubmitBtn' : 'inlineReviewSubmitBtn');
  const note = (noteEl?.value || '').trim();
  const verifyPhone = (phoneEl?.value || trackedOrder?.customer_phone || '').trim();

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-inline"></span> Submitting...';
  }
  try {
    const res = await callKhanteApi({
      action: 'submit_order_review',
      order_code: orderCode,
      rating: activeReviewRating,
      note,
      tags: Array.from(activeReviewTags),
      verify_phone: verifyPhone
    });

    activeReviewTags = new Set();
    if (trackedOrder && trackedOrder.order_code === orderCode) {
      trackedOrder = res.order;
      renderTrackedOrderResult();
    }
    if (currentUser) {
      await loadCurrentUserOrders();
      if (currentView === 'account') renderAccountView();
    }
    if (scope === 'modal') closeModal('orderReviewModal');
    showToast('Thank you for reviewing your order!', 'success', 'Review Submitted');
  } catch (err) {
    showToast(err.message || 'Could not submit review.', 'error', 'Review Failed');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Submit Review';
    }
  }
}

/* ==========================================================================
   8. 2ND CUSTOMER UI (MODERN APP VIEW) — Banner Slideshow, Quick Picks & Mind Grid
   ========================================================================== */
const V2_MIND_CATEGORIES = [
  { id: 'all',        label: 'All Menus',      img: 'assets/logo.jpg' },
  { id: 'momo',       label: 'Momo',           img: 'assets/menu/momo-steam.jpg' },
  { id: 'khaja',      label: 'Khaja',          img: 'assets/menu/chowmein.jpg' },
  { id: 'starter',    label: 'Starter',        img: 'assets/menu/lollipop.jpg' },
  { id: 'shitan',     label: 'Shitan',         img: 'assets/menu/sekuwa.jpg' },
  { id: 'bhojan',     label: 'Bhojan',         img: 'assets/menu/biryani.jpg' },
  { id: 'curry',      label: 'Curry & Gravy',  img: 'assets/menu/butter-chicken.jpg' },
  { id: 'pizza',      label: 'Pizza',          img: 'assets/menu/pizza.jpg' },
  { id: 'burger',     label: 'Burger',         img: 'assets/menu/burger.jpg' },
  { id: 'salad',      label: 'Salad',          img: 'assets/menu/salad.jpg' },
  { id: 'sweets',     label: 'Cakes & Sweets', img: 'assets/menu/cake.jpg' },
  { id: 'beverages',  label: 'Beverages',      img: 'assets/menu/coke.jpg' },
  { id: 'liquors',    label: 'Liquors',        img: 'assets/menu/old-durbar.jpg' },
  { id: 'party',      label: 'Party',          img: 'assets/menu/party-default.jpg' },
  { id: 'cigarettes', label: 'Cigarettes',     img: 'assets/menu/cigarette-default.jpg' }
];

const V2_CATEGORY_LABELS = {
  all: 'MENU',
  momo: 'MOMO',
  khaja: 'KHAJA & CHOWMEIN',
  starter: 'STARTERS',
  shitan: 'SHITAN & SEKUWA',
  bhojan: 'BHOJAN & BIRYANI',
  curry: 'CURRY & GRAVY',
  pizza: 'PIZZA',
  burger: 'BURGER',
  salad: 'SALAD',
  sweets: 'CAKES & SWEETS',
  beverages: 'BEVERAGES',
  liquors: 'LIQUORS',
  party: 'PARTY SUPPLIES',
  cigarettes: 'CIGARETTES'
};

function getActiveCustomerUiMode() {
  return storeSettings?.customer_ui_mode === 'v2' ? 'v2' : 'v1';
}

function applyCustomerUiMode() {
  const mode = getActiveCustomerUiMode();
  document.documentElement.setAttribute('data-customer-ui', mode);
  if (mode === 'v2') {
    startV2BannerAutoplay();
  } else {
    stopV2BannerAutoplay();
  }
}

function updateV2SectionHeading() {
  const heading = document.getElementById('menuSectionHeading');
  const resetBtn = document.getElementById('v2ActiveFilterReset');
  const q = (document.getElementById('menuSearchInput')?.value || '').trim();
  const isFiltered = activeCategory !== 'all' || activeDiet !== 'all' || Boolean(q);
  if (heading) {
    if (q) {
      heading.textContent = `RESULTS FOR "${q.toUpperCase()}"`;
    } else if (activeDiet === 'offers') {
      heading.textContent = 'SPECIAL OFFERS';
    } else if (activeDiet === 'veg') {
      heading.textContent = activeCategory === 'all' ? 'VEG MENU' : `VEG ${V2_CATEGORY_LABELS[activeCategory] || activeCategory.toUpperCase()}`;
    } else if (activeDiet === 'nonveg') {
      heading.textContent = activeCategory === 'all' ? 'NON-VEG MENU' : `NON-VEG ${V2_CATEGORY_LABELS[activeCategory] || activeCategory.toUpperCase()}`;
    } else {
      heading.textContent = V2_CATEGORY_LABELS[activeCategory] || 'MENU';
    }
  }
  if (resetBtn) {
    resetBtn.classList.toggle('hidden', !isFiltered);
  }
}

function onV2SearchInput(val) {
  const mainSearch = document.getElementById('menuSearchInput');
  if (mainSearch) mainSearch.value = val;
  const clearBtn = document.getElementById('v2SearchClearBtn');
  if (clearBtn) clearBtn.classList.toggle('hidden', !String(val || '').trim());
  renderMenu();
}

function clearSearchInputsOnly() {
  const v2In = document.getElementById('v2MenuSearchInput');
  const mainIn = document.getElementById('menuSearchInput');
  if (v2In) v2In.value = '';
  if (mainIn) mainIn.value = '';
  document.getElementById('v2SearchClearBtn')?.classList.add('hidden');
}

function clearV2Search() {
  clearSearchInputsOnly();
  renderMenu();
}

function syncV2TopTabHighlight(tabKey) {
  let activeBtn = null;
  document.querySelectorAll('#v2TopTabs .v2-utab').forEach(b => {
    const isAct = b.dataset.v2tab === tabKey;
    b.classList.toggle('active', isAct);
    if (isAct) activeBtn = b;
  });
  if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
    activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }
}

function setV2TopTab(tab, btn) {
  clearSearchInputsOnly();
  syncV2TopTabHighlight(tab);
  if (tab === 'home') {
    activeCategory = 'all';
    activeDiet = 'all';
    syncV1Controls();
    renderV2MindGrid();
    renderMenu();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } else if (tab === 'all') {
    activeCategory = 'all';
    activeDiet = 'all';
    syncV1Controls();
    renderV2MindGrid();
    renderMenu();
    document.getElementById('menuCatalog')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else if (tab === 'nonveg') {
    activeCategory = 'all';
    activeDiet = 'nonveg';
    syncV1Controls();
    renderV2MindGrid();
    renderMenu();
    document.getElementById('menuCatalog')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else if (tab === 'veg') {
    activeCategory = 'all';
    activeDiet = 'veg';
    syncV1Controls();
    renderV2MindGrid();
    renderMenu();
    document.getElementById('menuCatalog')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else if (tab === 'offers') {
    activeCategory = 'all';
    activeDiet = 'offers';
    syncV1Controls();
    renderV2MindGrid();
    renderMenu();
    showOffersCelebrationModal();
    document.getElementById('menuCatalog')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else {
    activeCategory = tab;
    activeDiet = 'all';
    syncV1Controls();
    renderV2MindGrid();
    renderMenu();
    document.getElementById('menuCatalog')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function syncV1Controls() {
  document.querySelectorAll('#categoryTabs .cat-btn').forEach(b => {
    const oc = b.getAttribute('onclick') || '';
    b.classList.toggle('active', oc.includes(`'${activeCategory}'`));
  });
  document.querySelectorAll('#dietFilterTabs .chip').forEach(b => {
    const oc = b.getAttribute('onclick') || '';
    b.classList.toggle('active', oc.includes(`'${activeDiet}'`));
  });
}

function setV2Category(cat) {
  clearSearchInputsOnly();
  activeCategory = cat;
  activeDiet = 'all';
  syncV1Controls();
  syncV2TopTabHighlight(cat === 'all' ? 'all' : cat);
  renderV2MindGrid();
  renderMenu();
  document.getElementById('menuCatalog')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function resetV2Filters() {
  activeCategory = 'all';
  activeDiet = 'all';
  clearV2Search();
  syncV1Controls();
  syncV2TopTabHighlight('home');
  renderV2MindGrid();
  renderMenu();
}

function v2PickFeaturedItem(itemName, cat) {
  activeCategory = cat || 'all';
  activeDiet = 'all';
  const v2In = document.getElementById('v2MenuSearchInput');
  const mainIn = document.getElementById('menuSearchInput');
  if (v2In) v2In.value = itemName || '';
  if (mainIn) mainIn.value = itemName || '';
  document.getElementById('v2SearchClearBtn')?.classList.toggle('hidden', !itemName);
  syncV1Controls();
  syncV2TopTabHighlight(cat === 'liquors' ? 'liquors' : 'home');
  renderV2MindGrid();
  renderMenu();
  document.getElementById('menuCatalog')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function v2BannerAction(actionType) {
  if (actionType === 'offers') {
    const hasOffers = menuItems.some(m => m.available && getOfferPercent(m) > 0);
    if (hasOffers) {
      setV2TopTab('offers');
    } else {
      setV2Category('momo');
    }
  } else if (actionType === 'top_menu') {
    setV2Category('momo');
  } else if (actionType === 'liquors') {
    setV2Category('liquors');
  } else if (actionType === 'rewards') {
    openAccountTab('rewards');
  }
}

function renderV2HomeWidgets() {
  renderV2BannerSlideshow();
  renderV2FeaturedStrip();
  renderV2MindGrid();
  renderV2OffersShowcase();
}

function renderV2BannerSlideshow() {
  const track = document.getElementById('v2BannerTrack');
  const dotsWrap = document.getElementById('v2BannerDots');
  if (!track || !dotsWrap) return;

  const offerItems = menuItems
    .filter(m => m.available && getOfferPercent(m) > 0)
    .sort((a, b) => getOfferPercent(b) - getOfferPercent(a));
  const topOffer = offerItems[0] || null;
  const topOfferPct = topOffer ? getOfferPercent(topOffer) : 0;

  const topMomo = menuItems.find(m => m.available && m.category === 'momo') || null;
  const topLiquor = menuItems.find(m => m.available && m.category === 'liquors' && /old durbar|red label|signature/i.test(m.name))
    || menuItems.find(m => m.available && m.category === 'liquors')
    || null;

  const sFee = Number(storeSettings.short_delivery_fee ?? 100);
  const lFee = Number(storeSettings.long_delivery_fee ?? 150);

  const slides = [
    topOffer ? {
      theme: 'offer',
      tag: `-${topOfferPct}% OFF`,
      title: topOffer.name,
      sub: `${offerItems.length} special deal${offerItems.length > 1 ? 's' : ''} live right now`,
      priceBadge: `${formatRs(getEffectivePrice(topOffer))}`,
      cta: 'ORDER NOW',
      img: resolveMenuImage(topOffer),
      action: 'offers'
    } : {
      theme: 'offer',
      tag: 'SPECIAL',
      title: 'HOT MOMO & SEKUWA',
      sub: `Biratnagar • 9 PM – 4 AM • Delivery Rs. ${sFee}–${lFee}`,
      priceBadge: topMomo ? `From ${formatRs(getEffectivePrice(topMomo))}` : 'Fresh Grill',
      cta: 'ORDER NOW',
      img: 'assets/menu/sekuwa.jpg',
      action: 'top_menu'
    },
    {
      theme: 'topmenu',
      tag: 'TOP MENU',
      title: 'STEAM & JHOL MOMO',
      sub: 'Prepared hot to order — Steam, Fry, Kothey & Chili',
      priceBadge: topMomo ? `${formatRs(getEffectivePrice(topMomo))}` : 'Fresh Hot',
      cta: 'ORDER NOW',
      img: 'assets/menu/momo-steam.jpg',
      action: 'top_menu'
    },
    {
      theme: 'liquors',
      tag: 'LIQUORS',
      title: 'CHILLED NIGHT BAR',
      sub: 'Whisky, Beer, Vodka & Mixers delivered fast',
      priceBadge: topLiquor ? `${formatRs(getEffectivePrice(topLiquor))}+` : 'In Stock',
      cta: 'SHOP NOW',
      img: topLiquor ? resolveMenuImage(topLiquor) : 'assets/menu/old-durbar.jpg',
      action: 'liquors'
    },
    {
      theme: 'rewards',
      tag: 'REWARDS',
      title: 'EARN REWARD POINTS',
      sub: '1 Pt per Rs. 500 • Unlock up to 15% OFF & Free Delivery',
      priceBadge: 'VIP Perks',
      cta: 'VIEW TIERS',
      img: 'assets/menu/biryani.jpg',
      action: 'rewards'
    }
  ];

  v2BannerTotal = slides.length;
  track.innerHTML = slides.map(s => `
    <div class="v2-banner-slide v2-banner-${s.theme}" onclick="v2BannerAction('${s.action}')">
      <div class="v2-banner-content">
        <span class="v2-banner-tag">${escapeHtml(s.tag)}</span>
        <h3 class="v2-banner-title">${escapeHtml(s.title)}</h3>
        <p class="v2-banner-sub">${escapeHtml(s.sub)}</p>
        <div class="v2-banner-foot">
          <span class="v2-banner-cta">${escapeHtml(s.cta)}</span>
          <span class="v2-banner-price">${escapeHtml(s.priceBadge)}</span>
        </div>
      </div>
      <div class="v2-banner-art">
        <img src="${escapeHtml(s.img)}" alt="${escapeHtml(s.title)}" loading="eager" />
      </div>
    </div>
  `).join('');

  dotsWrap.innerHTML = slides.map((_, i) => `
    <button type="button" class="v2-banner-dot ${i === v2BannerIndex ? 'active' : ''}" onclick="goV2Banner(${i})" aria-label="Slide ${i + 1}"></button>
  `).join('');

  if (!track.dataset.v2Bound) {
    track.dataset.v2Bound = '1';
    let scrollDebounce = null;
    track.addEventListener('scroll', () => {
      clearTimeout(scrollDebounce);
      scrollDebounce = setTimeout(() => {
        const firstSlide = track.querySelector('.v2-banner-slide');
        if (!firstSlide) return;
        const stepW = firstSlide.offsetWidth + 12;
        if (stepW > 0) {
          v2BannerIndex = Math.max(0, Math.min(v2BannerTotal - 1, Math.round(track.scrollLeft / stepW)));
          updateV2BannerDots();
        }
      }, 80);
    }, { passive: true });
    track.addEventListener('mouseenter', stopV2BannerAutoplay);
    track.addEventListener('mouseleave', () => { if (getActiveCustomerUiMode() === 'v2') startV2BannerAutoplay(); });
    track.addEventListener('touchstart', stopV2BannerAutoplay, { passive: true });
    track.addEventListener('touchend', () => { if (getActiveCustomerUiMode() === 'v2') startV2BannerAutoplay(); }, { passive: true });
  }
}

function updateV2BannerDots() {
  document.querySelectorAll('#v2BannerDots .v2-banner-dot').forEach((d, idx) => {
    d.classList.toggle('active', idx === v2BannerIndex);
  });
}

function goV2Banner(idx) {
  const track = document.getElementById('v2BannerTrack');
  if (!track || v2BannerTotal <= 0) return;
  v2BannerIndex = ((idx % v2BannerTotal) + v2BannerTotal) % v2BannerTotal;
  const firstSlide = track.querySelector('.v2-banner-slide');
  const stepW = firstSlide ? (firstSlide.offsetWidth + 12) : track.clientWidth;
  track.scrollTo({ left: v2BannerIndex * stepW, behavior: 'smooth' });
  updateV2BannerDots();
}

function stepV2Banner(dir) {
  goV2Banner(v2BannerIndex + dir);
}

function startV2BannerAutoplay() {
  stopV2BannerAutoplay();
  v2BannerTimer = setInterval(() => {
    if (getActiveCustomerUiMode() !== 'v2' || currentView !== 'menu') return;
    if (document.querySelector('.modal-backdrop.open')) return;
    goV2Banner(v2BannerIndex + 1);
  }, 4500);
}

function stopV2BannerAutoplay() {
  if (v2BannerTimer) {
    clearInterval(v2BannerTimer);
    v2BannerTimer = null;
  }
}

function renderV2FeaturedStrip() {
  const strip = document.getElementById('v2FeaturedStrip');
  if (!strip) return;
  const preferredCats = ['momo', 'shitan', 'khaja', 'bhojan', 'pizza', 'sweets', 'liquors', 'beverages'];
  const picks = [];
  const usedIds = new Set();

  for (const cat of preferredCats) {
    const match = menuItems.find(m => m.available && m.category === cat && !usedIds.has(m.id));
    if (match) {
      picks.push(match);
      usedIds.add(match.id);
    }
  }
  if (picks.length === 0) {
    strip.innerHTML = '';
    return;
  }

  strip.innerHTML = picks.map(item => {
    const offPct = getOfferPercent(item);
    return `
      <button type="button" class="v2-feat-tile" onclick="v2PickFeaturedItem('${escapeHtml(item.name).replace(/'/g, '')}', '${escapeHtml(item.category)}')">
        <div class="v2-feat-img-box">
          <img src="${escapeHtml(resolveMenuImage(item))}" alt="${escapeHtml(item.name)}" loading="lazy" />
          ${offPct > 0 ? `<span class="v2-feat-off">-${offPct}%</span>` : ''}
        </div>
        <span class="v2-feat-name">${escapeHtml(item.name)}</span>
        <span class="v2-feat-price">${formatRs(getEffectivePrice(item))}</span>
      </button>
    `;
  }).join('');
}

function renderV2MindGrid() {
  const grid = document.getElementById('v2MindGrid');
  if (!grid) return;
  grid.innerHTML = V2_MIND_CATEGORIES.map(c => `
    <button type="button" class="v2-mind-card ${activeCategory === c.id && activeDiet === 'all' ? 'active' : ''}" onclick="setV2Category('${c.id}')">
      <span class="v2-mind-label">${escapeHtml(c.label)}</span>
      <div class="v2-mind-img-wrap">
        <img src="${escapeHtml(c.img)}" alt="${escapeHtml(c.label)}" loading="lazy" />
      </div>
    </button>
  `).join('');
}

function renderV2OffersShowcase() {
  const box = document.getElementById('v2OffersShowcase');
  if (!box) return;
  const offerItems = menuItems
    .filter(m => m.available && getOfferPercent(m) > 0)
    .sort((a, b) => getOfferPercent(b) - getOfferPercent(a));

  if (offerItems.length === 0) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }

  const storeOpen = isStoreCurrentlyOpen();
  box.classList.remove('hidden');
  box.innerHTML = `
    <div class="v2-sec-head">
      <h2 class="v2-sec-title v2-offers-title">KHANTE PINTE OFFERS</h2>
      <button type="button" class="v2-sec-action" onclick="setV2TopTab('offers')">View All (${offerItems.length})</button>
    </div>
    <div class="v2-offers-rail">
      ${offerItems.slice(0, 8).map(item => {
        const eff = getEffectivePrice(item);
        const pct = getOfferPercent(item);
        const inCart = cart.find(c => c.id === item.id);
        const qty = inCart ? inCart.qty : 0;
        return `
          <div class="v2-offer-card">
            <div class="v2-offer-img">
              <img src="${escapeHtml(resolveMenuImage(item))}" alt="${escapeHtml(item.name)}" loading="lazy" />
              <span class="v2-offer-badge">-${pct}% OFF</span>
            </div>
            <div class="v2-offer-body">
              <div class="v2-offer-name">${escapeHtml(item.name)}</div>
              <div class="v2-offer-prices">
                <strong>${formatRs(eff)}</strong>
                <span class="price-old">${formatRs(item.price)}</span>
              </div>
              ${!storeOpen
                ? `<span class="closed-item-pill" style="width:100%; justify-content:center; margin-top:6px;"><i class="fa-solid fa-lock"></i> Closed</span>`
                : qty > 0
                  ? `<div class="qty-control" style="width:100%; justify-content:space-between; margin-top:6px;">
                       <button type="button" class="qty-btn" onclick="updateCartQty('${item.id}', -1)"><i class="fa-solid fa-minus"></i></button>
                       <span class="qty-val">${qty}</span>
                       <button type="button" class="qty-btn" onclick="updateCartQty('${item.id}', 1)"><i class="fa-solid fa-plus"></i></button>
                     </div>`
                  : `<button type="button" class="btn btn-primary btn-sm btn-block" style="margin-top:6px; min-height:32px;" onclick="updateCartQty('${item.id}', 1)"><i class="fa-solid fa-plus"></i> Add</button>`
              }
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

/* ==========================================================================
   9. BOOTSTRAP
   ========================================================================== */
document.addEventListener('DOMContentLoaded', () => {
  // Restore last open customer view if returning (unless payment callback overrides it)
  try {
    const savedView = localStorage.getItem(CUSTOMER_VIEW_KEY);
    if (savedView && ['menu', 'track', 'account'].includes(savedView) && !new URLSearchParams(window.location.search).get('pay_status')) {
      switchCustomerView(savedView, true);
    }
  } catch {}

  // Run menu load & session check in parallel for instant startup
  loadMenuAndSettings();
  handlePaymentReturnCallback();
  sb.auth.getSession().then(({ data: { session } }) => handleAuthSessionChange(session));

  sb.auth.onAuthStateChange((_event, sess) => {
    handleAuthSessionChange(sess);
  });

  setupRealtime();
  setInterval(updateClockUI, 1000);
});
