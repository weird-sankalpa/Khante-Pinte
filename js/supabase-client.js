/* ==========================================================================
   KHANTE PINTE — Shared Supabase Client, API Helper, Nepal Time & Utilities
   ========================================================================== */

const SUPABASE_URL = 'https://edxvoeukhxcnrqqbfmaw.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_QXczNhoh88Cw0WdbYpuvbA_DfdzUKpx';
const KHANTE_API_URL = `${SUPABASE_URL}/functions/v1/khante-api`;

function getPortalAuthStorageKey() {
  const path = (window.location.pathname || '').toLowerCase();
  if (path.includes('owner')) return 'kp_auth_owner_v1';
  if (path.includes('rider')) return 'kp_auth_rider_v1';
  return 'kp_auth_customer_v1';
}

const KP_PORTAL_STORAGE_KEY = getPortalAuthStorageKey();

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storageKey: KP_PORTAL_STORAGE_KEY,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  },
  global: {
    fetch: (url, opts = {}) => fetch(url, { ...opts, cache: 'no-store' })
  }
});

const KP_SETTINGS_CHANNEL_NAME = 'kp_store_settings_sync_v1';
function broadcastStoreSettingsUpdate(settingsObj) {
  if (!settingsObj || typeof settingsObj !== 'object') return;
  try {
    localStorage.setItem('kp_cached_settings_v1', JSON.stringify(settingsObj));
    localStorage.setItem('kp_settings_sync_ping', String(Date.now()));
  } catch {}
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(KP_SETTINGS_CHANNEL_NAME);
      ch.postMessage({ type: 'store_settings_updated', data: settingsObj });
      ch.close();
    }
  } catch {}
}

const LOCAL_KEYS = {
  CART: 'kp_cart_prod_v1',
  RECENT_ORDERS: 'kp_recent_order_codes_v1'
};

const ORDER_STATUSES = [
  { key: 'placed', label: 'Order Placed', icon: 'fa-receipt', pct: 12 },
  { key: 'confirmed', label: 'Confirmed', icon: 'fa-check', pct: 30 },
  { key: 'preparing', label: 'Preparing', icon: 'fa-fire-burner', pct: 50 },
  { key: 'assigned', label: 'Rider Assigned', icon: 'fa-motorcycle', pct: 68 },
  { key: 'out_for_delivery', label: 'On the Way', icon: 'fa-route', pct: 86 },
  { key: 'delivered', label: 'Delivered', icon: 'fa-circle-check', pct: 100 }
];

const CATEGORY_ICONS = {
  momo: 'fa-bowl-food',
  khaja: 'fa-utensils',
  starter: 'fa-fire-burner',
  shitan: 'fa-drumstick-bite',
  bhojan: 'fa-bowl-rice',
  curry: 'fa-plate-wheat',
  pizza: 'fa-pizza-slice',
  burger: 'fa-burger',
  salad: 'fa-leaf',
  sweets: 'fa-cake-candles',
  beverages: 'fa-bottle-droplet',
  liquors: 'fa-wine-bottle',
  party: 'fa-champagne-glasses',
  cigarettes: 'fa-smoking'
};

const CATEGORY_DEFAULT_IMAGES = {
  momo: 'assets/menu/momo-steam.jpg',
  khaja: 'assets/menu/chowmein.jpg',
  starter: 'assets/menu/chatpate.jpg',
  shitan: 'assets/menu/sekuwa.jpg',
  bhojan: 'assets/menu/biryani.jpg',
  curry: 'assets/menu/curry-meat.jpg',
  pizza: 'assets/menu/pizza.jpg',
  burger: 'assets/menu/burger.jpg',
  salad: 'assets/menu/salad.jpg',
  sweets: 'assets/menu/cake.jpg',
  beverages: 'assets/menu/coke.jpg',
  liquors: 'assets/menu/liquor-default.jpg',
  party: 'assets/menu/party-default.jpg',
  cigarettes: 'assets/menu/cigarette-default.jpg'
};

function resolveMenuImage(item) {
  if (!item) return 'assets/menu/momo-steam.jpg';
  if (item.name && item.name.toLowerCase().includes('ras malai')) return 'assets/menu/rasmalai.jpg';
  if (item.image_url) return item.image_url;
  return CATEGORY_DEFAULT_IMAGES[item.category] || 'assets/menu/momo-steam.jpg';
}

async function callKhanteApi(payload) {
  const { data: { session } } = await sb.auth.getSession();
  const headers = {
    'Content-Type': 'application/json',
    'apikey': SUPABASE_PUBLISHABLE_KEY
  };
  if (session?.access_token) {
    headers['Authorization'] = `Bearer ${session.access_token}`;
  }

  const res = await fetch(KHANTE_API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/* ==========================================================================
   SHOW / HIDE PASSWORD EYE ICON & 5-ATTEMPT / 2-MIN HOLD HELPERS
   ========================================================================== */
const KP_EYE_SHOW_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
const KP_EYE_HIDE_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.4 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3.6 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';

function kpTogglePasswordVisibility(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  const showing = inp.type === 'text';
  inp.type = showing ? 'password' : 'text';
  const nextVisible = !showing;
  if (btn) {
    btn.innerHTML = nextVisible ? KP_EYE_HIDE_SVG : KP_EYE_SHOW_SVG;
    btn.classList.toggle('is-visible', nextVisible);
    const lbl = nextVisible ? 'Hide password' : 'Show password';
    btn.title = lbl;
    btn.setAttribute('aria-label', lbl);
    btn.setAttribute('aria-pressed', nextVisible ? 'true' : 'false');
  }
}

const _kpHoldTimers = {};
const _kpHoldState = {};
const KP_HOLD_PREFIX = 'kp_pw_hold_v2_';

function kpGetDeviceId() {
  const key = 'kp_device_id_v1';
  try {
    let id = localStorage.getItem(key);
    if (!id || id.length < 8) {
      const arr = new Uint32Array(4);
      if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
      else for (let i = 0; i < 4; i++) arr[i] = Math.floor(Math.random() * 0xffffffff);
      id = 'dev_' + Array.from(arr).map(n => n.toString(36)).join('');
      localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return 'dev_fallback';
  }
}

function kpFormatHoldTimer(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}m ${String(r).padStart(2, '0')}s` : `${r}s`;
}

// Clock-skew-proof expiry calculation using server remaining_seconds first
function kpComputeHoldMs(remainingSeconds, lockedUntilIso) {
  const rem = Number(remainingSeconds);
  if (Number.isFinite(rem) && rem > 0) {
    return Date.now() + Math.ceil(rem) * 1000;
  }
  if (lockedUntilIso) {
    const ms = typeof lockedUntilIso === 'number' ? lockedUntilIso : new Date(lockedUntilIso).getTime();
    if (Number.isFinite(ms) && ms > Date.now()) return ms;
  }
  return 0;
}

function kpGetLocalHoldUntil(key) {
  const fullKey = `${KP_HOLD_PREFIX}${key}`;
  let ms = 0;
  try { ms = Math.max(ms, Number(localStorage.getItem(fullKey) || 0)); } catch {}
  try { ms = Math.max(ms, Number(sessionStorage.getItem(fullKey) || 0)); } catch {}
  if (!Number.isFinite(ms) || ms <= Date.now()) {
    try { localStorage.removeItem(fullKey); } catch {}
    try { sessionStorage.removeItem(fullKey); } catch {}
    return 0;
  }
  return ms;
}

function kpSetLocalHoldUntil(key, holdUntilMs) {
  const fullKey = `${KP_HOLD_PREFIX}${key}`;
  const ms = Number(holdUntilMs);
  if (!Number.isFinite(ms) || ms <= Date.now()) {
    try { localStorage.removeItem(fullKey); } catch {}
    try { sessionStorage.removeItem(fullKey); } catch {}
    return 0;
  }
  try { localStorage.setItem(fullKey, String(ms)); } catch {}
  try { sessionStorage.setItem(fullKey, String(ms)); } catch {}
  return ms;
}

function kpGetActivePortalHold(portal, email = '') {
  const normEmail = String(email || '').trim().toLowerCase();
  const pHold = kpGetLocalHoldUntil(`portal_${portal}`);
  const eHold = normEmail ? kpGetLocalHoldUntil(`${portal}_${normEmail}`) : 0;
  return Math.max(pHold, eHold);
}

function kpSetPortalHold(portal, email, holdUntilMs) {
  const normEmail = String(email || '').trim().toLowerCase();
  const ms = kpSetLocalHoldUntil(`portal_${portal}`, holdUntilMs);
  if (normEmail) kpSetLocalHoldUntil(`${portal}_${normEmail}`, holdUntilMs);
  return ms;
}

function kpClearPortalHold(portal, noticeId, btnId, idleBtnHtml) {
  if (_kpHoldTimers[portal]) {
    clearInterval(_kpHoldTimers[portal]);
    delete _kpHoldTimers[portal];
  }
  delete _kpHoldState[portal];
  const prefixes = [`${KP_HOLD_PREFIX}portal_${portal}`, `${KP_HOLD_PREFIX}${portal}_`];
  [localStorage, sessionStorage].forEach((store) => {
    try {
      const toDel = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && prefixes.some(p => k === p || k.startsWith(p))) toDel.push(k);
      }
      toDel.forEach(k => store.removeItem(k));
    } catch {}
  });
  const notice = noticeId ? document.getElementById(noticeId) : null;
  if (notice) { notice.classList.add('hidden'); notice.classList.remove('is-locked'); notice.innerHTML = ''; }
  const btn = btnId ? document.getElementById(btnId) : null;
  if (btn) { btn.disabled = false; if (idleBtnHtml) btn.innerHTML = idleBtnHtml; }
}

function kpStartHoldCountdown(portal, holdUntilMs, noticeId, btnId, idleBtnHtml) {
  if (_kpHoldTimers[portal]) {
    clearInterval(_kpHoldTimers[portal]);
    delete _kpHoldTimers[portal];
  }
  _kpHoldState[portal] = { holdUntilMs, noticeId, btnId, idleBtnHtml };
  const tick = () => {
    const remSec = Math.ceil((holdUntilMs - Date.now()) / 1000);
    const notice = noticeId ? document.getElementById(noticeId) : null;
    const btn = btnId ? document.getElementById(btnId) : null;
    if (remSec <= 0) {
      kpClearPortalHold(portal, noticeId, btnId, idleBtnHtml);
      return;
    }
    const label = kpFormatHoldTimer(remSec);
    if (notice) {
      notice.classList.remove('hidden');
      notice.classList.add('is-locked');
      notice.innerHTML = `<i class="fa-regular fa-clock"></i><span>Too many failed attempts. Please wait <strong>${label}</strong> before trying again.</span>`;
    }
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<i class="fa-regular fa-clock"></i> Try again in ${label}`;
    }
  };
  tick();
  _kpHoldTimers[portal] = setInterval(tick, 1000);
}

async function kpRestorePortalHold(portal, email, noticeId, btnId, idleBtnHtml) {
  const normEmail = String(email || '').trim().toLowerCase();
  const localHold = kpGetActivePortalHold(portal, normEmail);
  if (localHold > Date.now()) {
    kpStartHoldCountdown(portal, localHold, noticeId, btnId, idleBtnHtml);
  }
  // Always sync with authoritative server state so stale local locks never false-block
  try {
    const res = await callKhanteApi({
      action: 'check_login_hold',
      portal,
      email: normEmail,
      device_id: kpGetDeviceId()
    });
    if (res?.locked) {
      const ms = kpComputeHoldMs(res.remaining_seconds, res.locked_until);
      if (ms > Date.now()) {
        kpSetPortalHold(portal, normEmail, ms);
        kpStartHoldCountdown(portal, ms, noticeId, btnId, idleBtnHtml);
        return true;
      }
    }
    // Server says NOT locked -> clear any stale local hold immediately
    if (localHold > Date.now() || _kpHoldState[portal]) {
      kpClearPortalHold(portal, noticeId, btnId, idleBtnHtml);
    }
  } catch {}
  return false;
}

function kpSyncActiveHoldTimers() {
  Object.keys(_kpHoldState).forEach((portal) => {
    const st = _kpHoldState[portal];
    if (st && st.holdUntilMs > Date.now()) {
      kpStartHoldCountdown(portal, st.holdUntilMs, st.noticeId, st.btnId, st.idleBtnHtml);
    }
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', kpSyncActiveHoldTimers);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) kpSyncActiveHoldTimers();
  });
}

async function kpSecurePasswordLogin(portal, email, password, noticeId, btnId, idleBtnHtml) {
  const normEmail = String(email || '').trim().toLowerCase();
  // Clear non-locked warning before submitting so a fresh try feels clean
  const noticePre = noticeId ? document.getElementById(noticeId) : null;
  if (noticePre && !noticePre.classList.contains('is-locked')) {
    noticePre.classList.add('hidden');
    noticePre.innerHTML = '';
  }

  try {
    const res = await callKhanteApi({
      action: 'secure_password_login',
      portal,
      email: normEmail,
      password,
      device_id: kpGetDeviceId()
    });
    kpClearPortalHold(portal, noticeId, btnId, idleBtnHtml);
    if (res?.session?.access_token && res?.session?.refresh_token) {
      const { error: setErr } = await sb.auth.setSession({
        access_token: res.session.access_token,
        refresh_token: res.session.refresh_token
      });
      if (setErr) throw setErr;
    }
    return res;
  } catch (err) {
    if (err?.data?.locked && (err?.data?.remaining_seconds || err?.data?.locked_until)) {
      const ms = kpComputeHoldMs(err.data.remaining_seconds, err.data.locked_until);
      if (ms > Date.now()) {
        kpSetPortalHold(portal, normEmail, ms);
        kpStartHoldCountdown(portal, ms, noticeId, btnId, idleBtnHtml);
      }
      err.locked = true;
    } else if (err?.data?.attempts_left !== undefined && noticeId) {
      const notice = document.getElementById(noticeId);
      if (notice) {
        const left = Number(err.data.attempts_left);
        notice.classList.remove('hidden', 'is-locked');
        notice.innerHTML = `<i class="fa-solid fa-circle-exclamation"></i><span>Incorrect email or password. <strong>${left}</strong> attempt${left === 1 ? '' : 's'} remaining.</span>`;
      }
    }
    throw err;
  }
}

async function kpGenerateOrderCode() {
  try {
    const res = await callKhanteApi({ action: 'generate_order_code' });
    if (res?.order_code) return res.order_code;
  } catch {}
  return `KP-${Math.floor(100000 + Math.random() * 900000)}`;
}

/* ==========================================================================
   NEPAL TIME ENGINE (UTC+5:45 • Open 9:00 PM – 4:00 AM NPT)
   ========================================================================== */
function getNepalTimeParts(hoursOverride = 'auto') {
  const nptMs = Date.now() + (5 * 60 + 45) * 60 * 1000;
  const d = new Date(nptMs);
  const hours24 = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = d.getUTCSeconds();
  const pad = n => String(n).padStart(2, '0');
  const isScheduleOpen = (hours24 >= 21 || hours24 < 4);

  const nowSec = hours24 * 3600 + minutes * 60 + seconds;
  let diffSec = 0;
  if (isScheduleOpen) {
    const closeSec = 4 * 3600;
    diffSec = hours24 >= 21 ? (24 * 3600 - nowSec) + closeSec : (closeSec - nowSec);
  } else {
    diffSec = (21 * 3600) - nowSec;
  }
  const ch = Math.floor(diffSec / 3600);
  const cm = Math.floor((diffSec % 3600) / 60);
  const cs = diffSec % 60;
  const countdownStr = `${ch}h ${pad(cm)}m ${pad(cs)}s`;

  let effectiveOpen = isScheduleOpen;
  let overrideNote = '';
  if (hoursOverride === 'open') {
    effectiveOpen = true;
    overrideNote = ' (Extended)';
  } else if (hoursOverride === 'closed') {
    effectiveOpen = false;
    overrideNote = ' (Paused)';
  }

  return { hours24, minutes, seconds, isScheduleOpen, effectiveOpen, overrideNote, countdownStr };
}

/* ==========================================================================
   REAL OPENSTREETMAP GEOCODING (Nominatim)
   ========================================================================== */
async function reverseGeocodeNepal(lat, lng) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`;
    const res = await fetch(url, { headers: { 'Accept-Language': 'en' } });
    if (res.ok) {
      const data = await res.json();
      const a = data?.address || {};
      const parts = [
        a.road || a.pedestrian || a.neighbourhood || a.suburb || a.hamlet,
        a.village || a.town || a.city_district || a.municipality || a.city,
        a.county || a.state_district
      ].filter(Boolean);
      const unique = [];
      for (const p of parts) {
        if (!unique.some(u => u.toLowerCase() === p.toLowerCase())) unique.push(p);
      }
      if (unique.length >= 2) return unique.slice(0, 3).join(', ');
      if (data && data.display_name) {
        return data.display_name.split(',').slice(0, 3).join(', ').trim();
      }
    }
  } catch {}
  try {
    const bRes = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}&localityLanguage=en`);
    if (bRes.ok) {
      const b = await bRes.json();
      const parts = [b.locality, b.city, b.principalSubdivision].filter(Boolean);
      if (parts.length) return [...new Set(parts)].slice(0, 3).join(', ');
    }
  } catch {}
  return 'Selected Delivery Location';
}

async function searchAddressNepal(query) {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=np&limit=5&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: { 'Accept-Language': 'en' } });
  if (!res.ok) return [];
  return await res.json();
}

/* ==========================================================================
   UI & FORMAT HELPERS
   ========================================================================== */
function getEffectivePrice(item) {
  if (!item) return 0;
  if (item.offer_price && Number(item.offer_price) > 0 && Number(item.offer_price) < Number(item.price)) {
    return Number(item.offer_price);
  }
  return Number(item.price || 0);
}

function getOfferPercent(item) {
  if (!item || !item.offer_price || Number(item.offer_price) >= Number(item.price)) return 0;
  return Math.round(((Number(item.price) - Number(item.offer_price)) / Number(item.price)) * 100);
}

const DEFAULT_REWARD_TIERS = [
  { name: 'Bronze',    min: 0,   max: 25,  discount_pct: 0,  free_delivery: false, icon: 'fa-medal',         badge_img: 'assets/rewards/bronze.png',    color: '#b45309', perk: 'Starter tier — earn points on every delivered order' },
  { name: 'Silver',    min: 25,  max: 40,  discount_pct: 3,  free_delivery: false, icon: 'fa-award',         badge_img: 'assets/rewards/silver.png',    color: '#64748b', perk: '3% instant tier discount on orders' },
  { name: 'Gold',      min: 40,  max: 60,  discount_pct: 5,  free_delivery: false, icon: 'fa-crown',         badge_img: 'assets/rewards/gold.png',      color: '#d97706', perk: '5% instant tier discount on orders' },
  { name: 'Platinum',  min: 60,  max: 80,  discount_pct: 7,  free_delivery: false, icon: 'fa-shield-halved', badge_img: 'assets/rewards/platinum.png',  color: '#0ea5e9', perk: '7% instant tier discount + priority prep' },
  { name: 'Diamond',   min: 80,  max: 100, discount_pct: 10, free_delivery: false, icon: 'fa-gem',           badge_img: 'assets/rewards/diamond.png',   color: '#2563eb', perk: '10% instant tier discount on orders' },
  { name: 'Diamond 2', min: 100, max: 125, discount_pct: 12, free_delivery: false, icon: 'fa-gem',           badge_img: 'assets/rewards/diamond-2.png', color: '#7c3aed', perk: '12% instant tier discount on orders' },
  { name: 'Diamond 3', min: 125, max: 150, discount_pct: 15, free_delivery: true,  icon: 'fa-trophy',        badge_img: 'assets/rewards/diamond-3.png', color: '#772728', perk: '15% VIP discount + Free Delivery' }
];

const REWARD_BADGE_BY_NAME = {
  'bronze':    'assets/rewards/bronze.png',
  'silver':    'assets/rewards/silver.png',
  'gold':      'assets/rewards/gold.png',
  'platinum':  'assets/rewards/platinum.png',
  'diamond':   'assets/rewards/diamond.png',
  'diamond 1': 'assets/rewards/diamond.png',
  'diamond 2': 'assets/rewards/diamond-2.png',
  'diamond2':  'assets/rewards/diamond-2.png',
  'diamond 3': 'assets/rewards/diamond-3.png',
  'diamond3':  'assets/rewards/diamond-3.png'
};

function getRewardTierBadgeSrc(tierOrName) {
  if (!tierOrName) return '';
  if (typeof tierOrName === 'object' && tierOrName.badge_img) return String(tierOrName.badge_img);
  const rawName = typeof tierOrName === 'string' ? tierOrName : String(tierOrName.name || '');
  const key = rawName.trim().toLowerCase().replace(/\s+/g, ' ');
  return REWARD_BADGE_BY_NAME[key] || '';
}

function renderRewardTierBadge(tier, size = 'md', extraClass = '') {
  const src = getRewardTierBadgeSrc(tier);
  const name = escapeHtml(typeof tier === 'string' ? tier : (tier?.name || 'Tier'));
  if (src) {
    return `<img src="${escapeHtml(src)}" alt="${name} badge" class="reward-tier-badge-img reward-tier-${size} ${extraClass}" loading="lazy" />`;
  }
  const icon = escapeHtml(tier?.icon || 'fa-award');
  const color = escapeHtml(tier?.color || '#772728');
  return `<span class="reward-tier-fallback reward-tier-${size} ${extraClass}" style="color:${color};"><i class="fa-solid ${icon}"></i></span>`;
}

function getRewardConfig(settings) {
  const s = settings || {};
  const enabled = s.rewards_enabled !== false;
  const spendPerPoint = Math.max(1, Number(s.reward_spend_per_point ?? 500));
  const pointsPerSpend = Math.max(0.01, Number(s.reward_points_per_spend ?? 1));
  const pointValue = Math.max(0, Number(s.reward_point_value ?? 10));
  const tiersRaw = Array.isArray(s.reward_tiers) && s.reward_tiers.length > 0 ? s.reward_tiers : DEFAULT_REWARD_TIERS;
  const tiers = [...tiersRaw]
    .map((t, i) => ({
      name: String(t.name || `Tier ${i + 1}`),
      min: Number(t.min ?? 0),
      max: Number(t.max ?? 9999),
      discount_pct: Math.max(0, Math.min(80, Number(t.discount_pct ?? 0))),
      free_delivery: Boolean(t.free_delivery),
      icon: String(t.icon || 'fa-award'),
      badge_img: String(t.badge_img || getRewardTierBadgeSrc(t.name) || ''),
      color: String(t.color || '#772728'),
      perk: String(t.perk || (Number(t.discount_pct || 0) > 0 ? `${t.discount_pct}% tier discount` : 'Earn & redeem points'))
    }))
    .sort((a, b) => a.min - b.min);
  return { enabled, spendPerPoint, pointsPerSpend, pointValue, tiers };
}

// Reward Points: exact proportional calculation across ALL amounts (e.g. Rs. 100 -> 0.2, 500 -> 1, 700 -> 1.4, 900 -> 1.8)
function calculateRewardPoints(amountRs, settingsOrSpend = 500) {
  const amt = Math.max(0, Number(amountRs) || 0);
  if (amt <= 0) return 0;
  let spendPerPt = 500;
  let ptsPerSpend = 1;
  if (typeof settingsOrSpend === 'object' && settingsOrSpend !== null) {
    const cfg = getRewardConfig(settingsOrSpend);
    if (!cfg.enabled) return 0;
    spendPerPt = cfg.spendPerPoint;
    ptsPerSpend = cfg.pointsPerSpend;
  } else {
    spendPerPt = Math.max(1, Number(settingsOrSpend) || 500);
  }
  return Math.round(((amt / spendPerPt) * ptsPerSpend) * 100) / 100;
}

function getCustomerRewardTier(points, settings) {
  const cfg = getRewardConfig(settings);
  const pts = Math.max(0, Number(points) || 0);
  const tiers = cfg.tiers;
  let currentIdx = 0;
  for (let i = 0; i < tiers.length; i++) {
    if (pts >= tiers[i].min) currentIdx = i;
  }
  const current = tiers[currentIdx] || tiers[0];
  const next = tiers[currentIdx + 1] || null;
  const span = next ? Math.max(1, next.min - current.min) : Math.max(1, current.max - current.min);
  const progressPct = next
    ? Math.min(100, Math.max(0, Math.round(((pts - current.min) / span) * 100)))
    : 100;
  const ptsToNext = next ? Math.max(0, Math.round((next.min - pts) * 100) / 100) : 0;
  return { current, next, progressPct, ptsToNext, currentIdx, tiers, cfg };
}

function formatPoints(pts) {
  const n = Math.round((Number(pts) || 0) * 100) / 100;
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, '');
}

/* ==========================================================================
   LIGHT / DARK MODE THEME TOGGLE (Auto OS + Manual Switch)
   ========================================================================== */
const THEME_STORAGE_KEY = 'kp_theme_mode_v1';

function getEffectiveTheme() {
  let saved = '';
  try { saved = localStorage.getItem(THEME_STORAGE_KEY) || ''; } catch {}
  if (saved === 'dark' || saved === 'light') return saved;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyThemeMode(mode) {
  const root = document.documentElement;
  if (mode === 'dark' || mode === 'light') {
    root.setAttribute('data-theme', mode);
    try { localStorage.setItem(THEME_STORAGE_KEY, mode); } catch {}
  } else {
    root.removeAttribute('data-theme');
  }
  const active = getEffectiveTheme();
  const iconEl = document.getElementById('themeToggleIcon');
  const btnEl = document.getElementById('themeToggleBtn');
  if (iconEl) {
    iconEl.className = active === 'dark' ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
  }
  if (btnEl) {
    btnEl.title = active === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode';
    btnEl.setAttribute('aria-label', active === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode');
  }
}

function toggleThemeMode() {
  const next = getEffectiveTheme() === 'dark' ? 'light' : 'dark';
  applyThemeMode(next);
}

// Apply saved theme immediately on script parse
(function () {
  let saved = '';
  try { saved = localStorage.getItem(THEME_STORAGE_KEY) || ''; } catch {}
  applyThemeMode(saved || null);
})();

document.addEventListener('DOMContentLoaded', () => {
  let saved = '';
  try { saved = localStorage.getItem(THEME_STORAGE_KEY) || ''; } catch {}
  applyThemeMode(saved || null);
});

function haversineKmClient(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return Number((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
}

function matchDeliveryZoneClient(zones, addressText, landmarkText, lat, lng) {
  const active = (zones || []).filter(z => z && z.is_active !== false);
  if (active.length === 0) return null;

  // 1. GPS radius match (closest configured zone center wins)
  let bestGpsZone = null;
  let bestGpsDist = Infinity;
  if (lat !== null && lng !== null && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
    const pLat = Number(lat);
    const pLng = Number(lng);
    for (const z of active) {
      const zLat = Number(z.center_lat);
      const zLng = Number(z.center_lng);
      const zRad = Number(z.radius_km);
      if (z.center_lat !== null && z.center_lat !== undefined && z.center_lng !== null && z.center_lng !== undefined && Number.isFinite(zLat) && Number.isFinite(zLng) && zRad > 0) {
        const d = haversineKmClient(zLat, zLng, pLat, pLng);
        if (d <= zRad && d < bestGpsDist) {
          bestGpsDist = d;
          bestGpsZone = z;
        }
      }
    }
  }
  if (bestGpsZone) return bestGpsZone;

  // 2. Location name / keyword match (longest specific match wins)
  const haystack = `${addressText || ''} ${landmarkText || ''}`.toLowerCase();
  if (!haystack.trim()) return null;

  let bestTextZone = null;
  let bestTokenLen = 0;
  for (const z of active) {
    const tokens = [
      String(z.name || '').trim().toLowerCase(),
      ...String(z.keywords || '').split(',').map(k => k.trim().toLowerCase())
    ].filter(t => t.length >= 2);

    for (const tok of tokens) {
      if (haystack.includes(tok) && tok.length > bestTokenLen) {
        bestTokenLen = tok.length;
        bestTextZone = z;
      }
    }
  }
  return bestTextZone;
}

function computeRiderMonthlyPayroll(rider, allOrders) {
  const cycleStartIso = rider.payroll_cycle_start || rider.created_at || new Date().toISOString();
  const cycleStartMs = new Date(cycleStartIso).getTime();
  const nowMs = Date.now();
  const cycleDays = Math.max(1, Math.ceil((nowMs - cycleStartMs) / 86400000));

  // Unpaid running cycle: counts every delivered order not yet settled by a payout.
  // Never resets blindly on calendar month — only resets when Owner marks the rider PAID!
  const unpaidDelivered = (allOrders || []).filter(o =>
    o.rider_id === rider.id &&
    o.status === 'delivered' &&
    !o.settled_payout_id
  );

  const cycleSales = unpaidDelivered.reduce((s, o) => s + Number(o.total || 0), 0);
  const cycleTips = unpaidDelivered.reduce((s, o) => s + Number(o.rider_tip || 0), 0);
  const deliveriesCount = unpaidDelivered.length;

  const payType = rider.pay_type || 'salary_commission';
  const monthlySalary = Math.max(0, Number(rider.monthly_salary || 0));
  const perDeliveryRate = Math.max(0, Number(rider.per_delivery_rate || 50));
  const baseSalary = (payType === 'salary' || payType === 'salary_commission') ? monthlySalary : 0;
  const proratedSalary = baseSalary > 0 ? Math.round((baseSalary / 30) * cycleDays) : 0;
  const perDropPay = (payType === 'commission') ? deliveriesCount * perDeliveryRate : 0;
  const target = Math.max(0, Number(rider.monthly_sales_target ?? 300000));
  const commRate = Math.max(0, Number(rider.commission_rate ?? 2));
  const unlockedBonus = target > 0 && cycleSales >= target;
  const commissionBonus = unlockedBonus ? Math.round((cycleSales * commRate) / 100) : 0;
  const progressPct = target > 0 ? Math.min(100, Math.round((cycleSales / target) * 100)) : 100;
  const remainingToTarget = Math.max(0, target - cycleSales);
  const totalPayout = Math.max(0, Math.round(baseSalary + perDropPay + commissionBonus + cycleTips));

  return {
    payType,
    cycleStartIso,
    cycleDays,
    deliveriesCount,
    monthlyDeliveries: deliveriesCount,
    monthlySales: cycleSales,
    cycleSales,
    monthlyTips: cycleTips,
    tipsTotal: cycleTips,
    baseSalary,
    proratedSalary,
    perDeliveryRate,
    perDropPay,
    dropPay: perDropPay,
    target,
    targetSales: target,
    commRate,
    commissionRate: commRate,
    unlockedBonus,
    targetMet: unlockedBonus,
    commissionBonus,
    progressPct,
    remainingToTarget,
    totalPayout,
    lastPaidAt: rider.last_paid_at || null,
    lastPaidAmount: Number(rider.last_paid_amount || 0)
  };
}

function renderReviewStarsHtml(rating) {
  const r = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
  let html = '<span class="review-stars-inline" aria-label="' + r + ' out of 5 stars">';
  for (let i = 1; i <= 5; i++) {
    html += `<i class="${i <= r ? 'fa-solid' : 'fa-regular'} fa-star"></i>`;
  }
  html += '</span>';
  return html;
}

function formatShortDate(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return '—';
  }
}

function formatRs(num) {
  return `Rs. ${Number(num || 0).toLocaleString('en-NP')}`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getInitials(name) {
  if (!name) return 'KP';
  const parts = name.trim().split(/\s+/);
  return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
}

function formatOrderTime(iso) {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' • ' +
           d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  } catch {
    return 'Just now';
  }
}

function paymentLabel(method) {
  const map = {
    esewa: 'eSewa',
    khalti: 'Khalti',
    mobile_bank: 'Fonepay (Any Mobile Banking)',
    cod: 'Cash on Delivery',
    owner_comp: 'Owner Self Account',
    rider_deduct: 'Rider Staff Account'
  };
  return map[method] || method;
}

function isValidRealEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim());
}

function normalizeNepalPhoneClient(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('977') && digits.length === 13) return `+${digits}`;
  if (digits.length === 10 && (digits.startsWith('98') || digits.startsWith('97') || digits.startsWith('96'))) {
    return `+977${digits}`;
  }
  return '';
}

function showToast(msg, type = 'info', title = '') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const iconMap = {
    success: 'fa-circle-check',
    error: 'fa-circle-exclamation',
    celebrate: 'fa-trophy',
    offer: 'fa-tag',
    info: 'fa-circle-info'
  };
  const defaultTitles = {
    success: 'Success',
    error: 'Notice',
    celebrate: 'Congratulations!',
    offer: 'Great Offer!',
    info: 'Update'
  };
  const iconCls = iconMap[type] || iconMap.info;
  const heading = title || defaultTitles[type] || '';

  // Keep at most 2 visible toasts for a clean, uncluttered view
  while (container.children.length >= 2) {
    container.firstElementChild.remove();
  }

  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', 'status');
  el.innerHTML = `
    <span class="toast-icon"><i class="fa-solid ${iconCls}"></i></span>
    <div class="toast-body">
      ${heading ? `<div class="toast-title">${escapeHtml(heading)}</div>` : ''}
      <div class="toast-msg">${escapeHtml(msg)}</div>
    </div>
    <button type="button" class="toast-close" aria-label="Dismiss"><i class="fa-solid fa-xmark"></i></button>
  `;
  const dismiss = () => {
    if (el.classList.contains('is-leaving')) return;
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 220);
  };
  el.querySelector('.toast-close')?.addEventListener('click', dismiss);
  container.appendChild(el);
  requestAnimationFrame(() => el.classList.add('is-visible'));
  setTimeout(dismiss, type === 'error' ? 4400 : 3600);
}

function openModal(id) {
  const m = document.getElementById(id);
  if (m) m.classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeModal(id) {
  const m = document.getElementById(id);
  if (m) m.classList.remove('open');
  if (id === 'cartModal' && typeof stopGpsWatch === 'function') stopGpsWatch();
  if (!document.querySelector('.modal-backdrop.open')) {
    document.body.style.overflow = '';
  }
}

function loadLocalJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveLocalJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {}
}

function getOAuthRedirectUrl() {
  // Works automatically on localhost AND any live public HTTPS domain (Vercel, Netlify, Cloudflare, custom domain)
  const origin = window.location.origin;
  const path = window.location.pathname || '/';
  return origin + path;
}

function isGpsSecureOrigin() {
  return Boolean(
    window.isSecureContext ||
    window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1'
  );
}

async function startGoogleOAuth(fallbackEmailInputId) {
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/settings`, {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY }
    });
    if (res.ok) {
      const cfg = await res.json();
      if (!cfg?.external?.google) {
        showToast('Google Sign-In is not enabled in Supabase Dashboard yet. Sign in or Sign up with your Gmail & Password below.', 'info');
        if (fallbackEmailInputId) document.getElementById(fallbackEmailInputId)?.focus();
        return;
      }
    }
  } catch {
    // Proceed to OAuth if settings check failed
  }

  const { error } = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: getOAuthRedirectUrl(),
      queryParams: { prompt: 'select_account' }
    }
  });
  if (error) {
    showToast(error.message || 'Google Sign-In unavailable right now.', 'error');
  }
}

// Register PWA service worker for Android / iPhone installable app support
if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

/* ==========================================================================
   FORGOT PASSWORD (shared by Customer + Owner)
   Step 1: enter Email OR Phone number -> if registered, a 6-digit OTP is emailed
   Step 2: enter OTP + new password + confirm -> password is changed & user is signed in
   ========================================================================== */
const KP_RESET_API = `${SUPABASE_URL}/functions/v1/khante-reset`;
let kpResetIdentifier = '';

async function kpResetApi(payload) {
  const res = await fetch(KP_RESET_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_PUBLISHABLE_KEY },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function kpEnsureResetModal() {
  let m = document.getElementById('kpResetModal');
  if (m) return m;
  m = document.createElement('div');
  m.id = 'kpResetModal';
  m.className = 'modal-backdrop';
  m.setAttribute('onclick', "if(event.target===this) closeKpResetModal()");
  m.innerHTML = `
    <div class="modal-sheet" style="max-width:430px;">
      <div class="sheet-handle"></div>
      <div class="modal-head">
        <h3 class="modal-title"><i class="fa-solid fa-key"></i> FORGOT PASSWORD</h3>
        <button class="close-btn" type="button" onclick="closeKpResetModal()" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
      </div>

      <form id="kpResetStep1" class="form-grid" onsubmit="kpSubmitResetRequest(event)">
        <div class="note-box"><i class="fa-solid fa-circle-info"></i> Enter your registered email or phone number. We will send a 6-digit OTP to your account email.</div>
        <div class="form-group">
          <label class="form-label">Email or Phone Number <span class="req">*</span></label>
          <input type="text" id="kpResetIdentifier" class="form-input" placeholder="name@gmail.com or 98XXXXXXXX" autocomplete="username" required />
        </div>
        <button type="submit" id="kpResetSendBtn" class="btn btn-primary btn-block">
          <i class="fa-solid fa-paper-plane"></i> Send OTP
        </button>
      </form>

      <form id="kpResetStep2" class="form-grid hidden" onsubmit="kpSubmitResetVerify(event)">
        <div class="note-box"><i class="fa-solid fa-envelope-circle-check"></i> OTP sent to <strong id="kpResetSentTo"></strong>. Enter it below and choose a new password.</div>
        <div class="form-group">
          <label class="form-label">6-digit OTP <span class="req">*</span></label>
          <input type="text" id="kpResetCode" class="form-input" placeholder="6-digit OTP" inputmode="numeric" maxlength="8" autocomplete="one-time-code" required />
        </div>
        <div class="form-group">
          <label class="form-label">New Password <span class="req">*</span></label>
          <div class="pw-input-wrap">
            <input type="password" id="kpResetNew1" class="form-input" placeholder="Minimum 6 characters" minlength="6" autocomplete="new-password" required />
            <button type="button" class="pw-eye-btn" onmousedown="event.preventDefault()" onclick="kpTogglePasswordVisibility('kpResetNew1', this)" title="Show password" aria-label="Show password" aria-pressed="false">${KP_EYE_SHOW_SVG}</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">Confirm New Password <span class="req">*</span></label>
          <div class="pw-input-wrap">
            <input type="password" id="kpResetNew2" class="form-input" placeholder="Re-enter new password" minlength="6" autocomplete="new-password" required />
            <button type="button" class="pw-eye-btn" onmousedown="event.preventDefault()" onclick="kpTogglePasswordVisibility('kpResetNew2', this)" title="Show password" aria-label="Show password" aria-pressed="false">${KP_EYE_SHOW_SVG}</button>
          </div>
        </div>
        <button type="submit" id="kpResetVerifyBtn" class="btn btn-primary btn-block">
          <i class="fa-solid fa-check"></i> Change Password
        </button>
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn btn-ghost btn-sm btn-block" onclick="kpResendResetOtp()"><i class="fa-solid fa-rotate-right"></i> Resend OTP</button>
          <button type="button" class="btn btn-ghost btn-sm btn-block" onclick="kpShowResetStep(1)"><i class="fa-solid fa-pen"></i> Change</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(m);
  return m;
}

function kpShowResetStep(step) {
  kpEnsureResetModal();
  document.getElementById('kpResetStep1')?.classList.toggle('hidden', step !== 1);
  document.getElementById('kpResetStep2')?.classList.toggle('hidden', step !== 2);
}

function openForgotPasswordModal(prefill) {
  kpEnsureResetModal();
  kpShowResetStep(1);
  const el = document.getElementById('kpResetIdentifier');
  const pre = String(prefill || '').trim();
  if (el && pre) el.value = pre;
  openModal('kpResetModal');
}

function closeKpResetModal() { closeModal('kpResetModal'); }

async function kpSendResetOtp(identifier, btn, idleHtml) {
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-inline"></span> Sending OTP...'; }
  try {
    const res = await kpResetApi({ action: 'request_reset', identifier });
    kpResetIdentifier = identifier;
    document.getElementById('kpResetSentTo').textContent = res.masked_email || 'your email';
    kpShowResetStep(2);
    showToast('OTP sent. Check your email inbox (and spam).', 'success');
  } catch (err) {
    showToast(err.message || 'Could not send OTP.', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = idleHtml; }
  }
}

function kpSubmitResetRequest(e) {
  e.preventDefault();
  const identifier = document.getElementById('kpResetIdentifier').value.trim();
  if (!identifier) return showToast('Enter your email or phone number.', 'error');
  kpSendResetOtp(identifier, document.getElementById('kpResetSendBtn'), '<i class="fa-solid fa-paper-plane"></i> Send OTP');
}

function kpResendResetOtp() {
  if (!kpResetIdentifier) return kpShowResetStep(1);
  kpSendResetOtp(kpResetIdentifier, null, '');
}

async function kpSubmitResetVerify(e) {
  e.preventDefault();
  const token = document.getElementById('kpResetCode').value.trim();
  const p1 = document.getElementById('kpResetNew1').value;
  const p2 = document.getElementById('kpResetNew2').value;
  if (token.length < 6) return showToast('Enter the 6-digit OTP from your email.', 'error');
  if (p1.length < 6) return showToast('Password must be at least 6 characters.', 'error');
  if (p1 !== p2) return showToast('New password and confirm password do not match.', 'error');

  const btn = document.getElementById('kpResetVerifyBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-inline"></span> Changing...';
  try {
    const res = await kpResetApi({ action: 'verify_reset', identifier: kpResetIdentifier, token, new_password: p1 });
    kpClearPortalHold('customer');
    kpClearPortalHold('owner');
    kpClearPortalHold('pwchange');
    if (res.session?.access_token && res.session?.refresh_token) {
      await sb.auth.setSession({ access_token: res.session.access_token, refresh_token: res.session.refresh_token });
      showToast('Password changed. You are signed in.', 'success');
    } else {
      showToast('Password changed. Please sign in with your new password.', 'success');
    }
    closeKpResetModal();
    closeModal('authModal');
  } catch (err) {
    showToast(err.message || 'Could not change password.', 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-check"></i> Change Password';
  }
}
