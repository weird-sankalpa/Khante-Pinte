/* ==========================================================================
   KHANTE PINTE — Shared Supabase Client, API Helper, Nepal Time & Utilities
   ========================================================================== */

const SUPABASE_URL = 'https://edxvoeukhxcnrqqbfmaw.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_QXczNhoh88Cw0WdbYpuvbA_DfdzUKpx';
const KHANTE_API_URL = `${SUPABASE_URL}/functions/v1/khante-api`;

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  }
});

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
  beverages: 'fa-bottle-droplet'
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
  sweets: 'assets/menu/sweets.jpg',
  beverages: 'assets/menu/coke.jpg'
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
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

/* ==========================================================================
   NEPAL TIME ENGINE (UTC+5:45 • Open 9:00 PM – 3:00 AM NPT)
   ========================================================================== */
function getNepalTimeParts(hoursOverride = 'auto') {
  const nptMs = Date.now() + (5 * 60 + 45) * 60 * 1000;
  const d = new Date(nptMs);
  const hours24 = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = d.getUTCSeconds();
  const pad = n => String(n).padStart(2, '0');
  const isScheduleOpen = (hours24 >= 21 || hours24 < 3);

  const nowSec = hours24 * 3600 + minutes * 60 + seconds;
  let diffSec = 0;
  if (isScheduleOpen) {
    const closeSec = 3 * 3600;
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

const DEFAULT_COMMISSION_SETTINGS = {
  short_ride_commission: 75,
  long_ride_commission: 150,
  milestone_order_threshold: 312000,
  milestone_bonus_pct: 2
};

/**
 * Returns normalized rider commission & milestone bonus settings from store_settings.
 */
function getCommissionSettings(settings = {}) {
  return {
    shortRate: Number(settings?.short_ride_commission ?? DEFAULT_COMMISSION_SETTINGS.short_ride_commission),
    longRate: Number(settings?.long_ride_commission ?? DEFAULT_COMMISSION_SETTINGS.long_ride_commission),
    milestoneThreshold: Number(settings?.milestone_order_threshold ?? DEFAULT_COMMISSION_SETTINGS.milestone_order_threshold),
    milestoneBonusPct: Number(settings?.milestone_bonus_pct ?? DEFAULT_COMMISSION_SETTINGS.milestone_bonus_pct)
  };
}

/**
 * Resolves an order's ride distance category ('short' | 'long').
 */
function getOrderRideType(order) {
  const raw = String(order?.ride_type || order?.delivery_ride_type || 'short').toLowerCase();
  return raw === 'long' ? 'long' : 'short';
}

/**
 * Computes a rider's monthly payroll across all supported pay types:
 * - 'salary': Fixed monthly salary + customer tips
 * - 'commission': Distance-based Short/Long ride commission + post-milestone % bonus + tips
 * - 'salary_commission': Monthly base salary + sales target % bonus + tips
 */
function computeRiderMonthlyPayroll(rider, allOrders = [], settings = {}) {
  const cfg = getCommissionSettings(settings);
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  const monthDelivered = (allOrders || [])
    .filter(o =>
      o.rider_id === rider?.id &&
      o.status === 'delivered' &&
      new Date(o.created_at).getTime() >= monthStart
    )
    .slice()
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

  const rawPayType = String(rider?.pay_type || 'salary_commission').toLowerCase();
  const payType = rawPayType === 'salary'
    ? 'salary'
    : (rawPayType === 'commission' ? 'commission' : 'salary_commission');

  const fixedSalary = Number(rider?.fixed_salary ?? rider?.monthly_salary ?? 0);
  const baseSalary = (payType === 'salary' || payType === 'salary_commission') ? fixedSalary : 0;

  let monthlySales = 0;
  let monthlyTips = 0;
  let shortCount = 0;
  let longCount = 0;
  let baseCommission = 0;
  let milestoneBonus = 0;
  const perOrderBreakdown = {};

  for (const o of monthDelivered) {
    const orderVal = Number(o.total || 0);
    const tipVal = Number(o.rider_tip || 0);
    const rideType = getOrderRideType(o);
    const rideComm = rideType === 'long' ? cfg.longRate : cfg.shortRate;
    const bonusEligible = cfg.milestoneThreshold > 0 && monthlySales >= cfg.milestoneThreshold;
    const bonusAmt = bonusEligible ? Math.round((orderVal * cfg.milestoneBonusPct) / 100) : 0;

    if (rideType === 'long') longCount += 1;
    else shortCount += 1;

    baseCommission += rideComm;
    milestoneBonus += bonusAmt;
    monthlySales += orderVal;
    monthlyTips += tipVal;

    perOrderBreakdown[o.id] = {
      rideType,
      rideComm,
      bonusEligible,
      bonusAmt,
      totalPay: rideComm + bonusAmt
    };
  }

  const deliveriesCount = monthDelivered.length;

  let target = cfg.milestoneThreshold;
  let commRate = cfg.milestoneBonusPct;
  let unlockedBonus = target > 0 && monthlySales >= target;
  let commissionBonus = 0;
  let perDropPay = 0;

  if (payType === 'commission') {
    perDropPay = baseCommission;
    commissionBonus = milestoneBonus;
  } else if (payType === 'salary_commission') {
    target = Number(rider?.monthly_sales_target ?? 300000);
    commRate = Number(rider?.commission_rate ?? 2);
    unlockedBonus = target > 0 && monthlySales >= target;
    commissionBonus = unlockedBonus ? Math.round((monthlySales * commRate) / 100) : 0;
  } else {
    // Fixed salary mode: no commission bonus
    target = 0;
    commRate = 0;
    unlockedBonus = false;
    commissionBonus = 0;
  }

  const progressPct = target > 0 ? Math.min(100, Math.round((monthlySales / target) * 100)) : 100;
  const remainingToTarget = Math.max(0, target - monthlySales);

  return {
    payType,
    deliveriesCount,
    monthlySales,
    monthlyTips,
    fixedSalary,
    baseSalary,
    perDropPay,
    shortCount,
    longCount,
    baseCommission,
    milestoneBonus,
    target,
    commRate,
    unlockedBonus,
    commissionBonus,
    progressPct,
    remainingToTarget,
    totalPayout: baseSalary + perDropPay + commissionBonus + monthlyTips,
    perOrderBreakdown,
    cfg
  };
}

function calculateRiderPayStats(rider, allOrders = [], settings = {}) {
  return computeRiderMonthlyPayroll(rider, allOrders, settings);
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

function showToast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3800);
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

/* ==========================================================================
   THEME ENGINE (System Default; Logged-In Light / Dark / System Override)
   ========================================================================== */
const ACTIVE_THEME_KEY = 'kp_active_theme_v1';
let currentThemePref = 'system';
let activeThemeUserId = null;
let themeUpdateSeq = 0;
let pendingThemeWriteUntil = 0;

function normalizeThemePref(val) {
  return val === 'light' || val === 'dark' ? val : 'system';
}

function isSystemDarkMode() {
  return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

function getResolvedTheme(pref = currentThemePref) {
  const normalized = normalizeThemePref(pref);
  if (normalized === 'light' || normalized === 'dark') return normalized;
  return isSystemDarkMode() ? 'dark' : 'light';
}

function getUserThemeStorageKey(userId) {
  return `kp_theme_pref_v1_${userId}`;
}

function updateThemeColorMeta(pref) {
  const lightMeta = document.querySelector('meta[name="theme-color"][media*="light"]');
  const darkMeta = document.querySelector('meta[name="theme-color"][media*="dark"]');
  if (!lightMeta || !darkMeta) return;
  if (pref === 'light') {
    lightMeta.setAttribute('content', '#f7f4f0');
    darkMeta.setAttribute('content', '#f7f4f0');
  } else if (pref === 'dark') {
    lightMeta.setAttribute('content', '#12100f');
    darkMeta.setAttribute('content', '#12100f');
  } else {
    lightMeta.setAttribute('content', '#f7f4f0');
    darkMeta.setAttribute('content', '#12100f');
  }
}

function updateThemeSwitcherButtons(pref) {
  document.querySelectorAll('.theme-btn[data-theme-opt]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.themeOpt === pref);
  });
  const hIcon = document.getElementById('headerThemeIcon');
  const hBtn = document.getElementById('headerThemeBtn');
  if (hIcon && hBtn) {
    const resolved = getResolvedTheme(pref);
    const isDark = resolved === 'dark';
    hIcon.className = isDark ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
    const title = isDark ? 'Switch to Light mode' : 'Switch to Dark mode';
    hBtn.title = title;
    hBtn.setAttribute('aria-label', title);
  }
}

function applyThemePreference(mode) {
  const pref = normalizeThemePref(mode);
  currentThemePref = pref;
  if (pref === 'light' || pref === 'dark') {
    document.documentElement.setAttribute('data-theme', pref);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  updateThemeColorMeta(pref);
  updateThemeSwitcherButtons(pref);
}

function syncThemeForSession(user) {
  activeThemeUserId = user?.id || null;
  if (!user) {
    pendingThemeWriteUntil = 0;
    try { localStorage.removeItem(ACTIVE_THEME_KEY); } catch {}
    applyThemePreference('system');
    return 'system';
  }
  const metaPref = user.user_metadata?.theme_pref;
  let localPref = null;
  try { localPref = localStorage.getItem(getUserThemeStorageKey(user.id)); } catch {}
  const useLocal = Date.now() < pendingThemeWriteUntil && localPref;
  const pref = normalizeThemePref(useLocal ? localPref : (metaPref || localPref || 'system'));
  try {
    localStorage.setItem(getUserThemeStorageKey(user.id), pref);
    if (pref === 'system') localStorage.removeItem(ACTIVE_THEME_KEY);
    else localStorage.setItem(ACTIVE_THEME_KEY, pref);
  } catch {}
  applyThemePreference(pref);
  return pref;
}

async function setUserThemePreference(mode) {
  let uid = activeThemeUserId;
  if (!uid) {
    const { data: { session } } = await sb.auth.getSession();
    uid = session?.user?.id || null;
    activeThemeUserId = uid;
  }
  if (!uid) {
    applyThemePreference('system');
    showToast('Sign in to switch between Dark and Light mode.', 'info');
    return;
  }
  const pref = normalizeThemePref(mode);
  const seq = ++themeUpdateSeq;
  pendingThemeWriteUntil = Date.now() + 8000;

  try {
    localStorage.setItem(getUserThemeStorageKey(uid), pref);
    if (pref === 'system') localStorage.removeItem(ACTIVE_THEME_KEY);
    else localStorage.setItem(ACTIVE_THEME_KEY, pref);
  } catch {}

  applyThemePreference(pref);
  if (typeof window.onThemePrefChanged === 'function') window.onThemePrefChanged(pref);

  const labels = { system: 'System theme', light: 'Light mode', dark: 'Dark mode' };
  showToast(`Switched to ${labels[pref]}.`, 'success');

  try {
    const { data } = await sb.auth.updateUser({ data: { theme_pref: pref } });
    if (seq === themeUpdateSeq && data?.user?.user_metadata?.theme_pref === pref) {
      pendingThemeWriteUntil = 0;
    }
  } catch {}
}

function cycleUserThemePreference() {
  const next = getResolvedTheme(currentThemePref) === 'dark' ? 'light' : 'dark';
  setUserThemePreference(next);
}

function renderThemeSwitcherHtml(compact = false) {
  const opts = [
    { key: 'system', label: 'System', icon: 'fa-circle-half-stroke' },
    { key: 'light', label: 'Light', icon: 'fa-sun' },
    { key: 'dark', label: 'Dark', icon: 'fa-moon' }
  ];
  return `
    <div class="theme-switcher" role="group" aria-label="Theme preference">
      ${opts.map(o => `
        <button type="button" class="theme-btn ${currentThemePref === o.key ? 'active' : ''}" data-theme-opt="${o.key}" onclick="setUserThemePreference('${o.key}')" title="${o.label} theme">
          <i class="fa-solid ${o.icon}"></i>${compact ? '' : `<span>${o.label}</span>`}
        </button>
      `).join('')}
    </div>
  `;
}

if (window.matchMedia) {
  try {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (currentThemePref === 'system') updateThemeSwitcherButtons('system');
    });
  } catch {}
}

// Register PWA service worker for Android / iPhone installable app support
if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
