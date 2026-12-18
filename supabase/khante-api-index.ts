import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const BLOCKED_DOMAINS = new Set([
  "example.com", "test.com", "fake.com", "mailinator.com", "tempmail.com",
  "guerrillamail.com", "10minutemail.com", "yopmail.com", "trashmail.com", "nomail.com"
]);

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isValidRealEmail(email: string): boolean {
  const e = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) return false;
  const domain = e.split("@")[1] || "";
  return !BLOCKED_DOMAINS.has(domain);
}

function normalizeNepalPhone(raw: string): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("977") && digits.length === 13) return `+${digits}`;
  if (digits.length === 10 && (digits.startsWith("98") || digits.startsWith("97") || digits.startsWith("96"))) {
    return `+977${digits}`;
  }
  if (digits.length >= 10) return `+${digits}`;
  return "";
}

function maskSecret(secret: string): string {
  const s = String(secret || "").trim();
  if (!s) return "";
  if (s.length <= 4) return "••••";
  return "••••••••" + s.slice(-4);
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return Number((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
}

function computeVoucherDiscount(
  voucher: { discount_type: string; discount_value: number; min_order: number; max_discount?: number | null; is_active: boolean; expires_at?: string | null } | null,
  subtotal: number
): { valid: boolean; discount: number; error?: string } {
  if (!voucher) return { valid: false, discount: 0, error: "Invalid voucher code." };
  if (!voucher.is_active) return { valid: false, discount: 0, error: "This voucher is currently inactive." };
  if (voucher.expires_at && new Date(voucher.expires_at).getTime() < Date.now()) {
    return { valid: false, discount: 0, error: "This voucher has expired." };
  }
  if (subtotal < Number(voucher.min_order || 0)) {
    return { valid: false, discount: 0, error: `Minimum order Rs. ${voucher.min_order} required for this voucher.` };
  }
  let discount = 0;
  if (voucher.discount_type === "percent") {
    discount = Math.round((subtotal * Number(voucher.discount_value)) / 100);
    if (voucher.max_discount && discount > Number(voucher.max_discount)) {
      discount = Number(voucher.max_discount);
    }
  } else {
    discount = Math.min(subtotal, Number(voucher.discount_value));
  }
  return { valid: true, discount: Math.max(0, discount) };
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacBase64(secret: string, message: string, alg: "SHA-256" | "SHA-512" = "SHA-256"): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: alg }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  const bytes = new Uint8Array(sig);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function hmacHex(secret: string, message: string, alg: "SHA-256" | "SHA-512" = "SHA-512"): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: alg }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function random6Digits(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
}

function randomDigitsString(digits: number): string {
  const d = Math.max(6, Math.min(10, Math.floor(digits)));
  const min = Math.pow(10, d - 1);
  const span = 9 * min; // e.g. 6 digits -> 900,000; 7 digits -> 9,000,000
  const arr = new Uint32Array(2);
  crypto.getRandomValues(arr);
  // Combine 53 bits of entropy for safe uniform integers up to 10 digits
  const high = arr[0] & 0x1fffff;
  const low = arr[1];
  const rand53 = high * 4294967296 + low;
  const num = min + (rand53 % span);
  return String(num);
}

// Professional 6-digit order ID generator with automatic 6 -> 7 -> 8 -> 9 -> 10 digit scale-up when packed
async function generateUniqueOrderCode(
  admin: ReturnType<typeof createClient>
): Promise<string> {
  for (let digits = 6; digits <= 10; digits++) {
    const capacity = 9 * Math.pow(10, digits - 1);
    const pattern = "KP-" + "_".repeat(digits);
    const { count } = await admin
      .from("orders")
      .select("id", { count: "exact", head: true })
      .like("order_code", pattern);

    // If this digit tier is >= 90% packed, seamlessly escalate to the next digit length (6 -> 7 -> 8...)
    if (typeof count === "number" && count >= Math.floor(capacity * 0.9)) {
      continue;
    }

    for (let attempt = 0; attempt < 12; attempt++) {
      const candidate = `KP-${randomDigitsString(digits)}`;
      const { data: exists } = await admin
        .from("orders")
        .select("id")
        .eq("order_code", candidate)
        .maybeSingle();
      if (!exists) return candidate;
    }
  }
  return `KP-${Date.now().toString().slice(-10)}`;
}

const MAX_PASSWORD_ATTEMPTS = 5;
const PASSWORD_HOLD_MS = 2 * 60 * 1000; // 2 minutes

function formatHoldDuration(sec: number): string {
  const s = Math.max(1, Math.ceil(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins <= 0) return `${rem}s`;
  return `${mins}m ${String(rem).padStart(2, "0")}s`;
}

function getClientIp(req: Request): string {
  const raw =
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for") ||
    req.headers.get("x-real-ip") ||
    "";
  return raw.split(",")[0].trim().slice(0, 64) || "unknown";
}

const DEFAULT_REWARD_TIERS = [
  { name: "Bronze", min: 0, max: 25, discount_pct: 0, free_delivery: false },
  { name: "Silver", min: 25, max: 40, discount_pct: 3, free_delivery: false },
  { name: "Gold", min: 40, max: 60, discount_pct: 5, free_delivery: false },
  { name: "Platinum", min: 60, max: 80, discount_pct: 7, free_delivery: false },
  { name: "Diamond", min: 80, max: 100, discount_pct: 10, free_delivery: false },
  { name: "Diamond 2", min: 100, max: 125, discount_pct: 12, free_delivery: false },
  { name: "Diamond 3", min: 125, max: 150, discount_pct: 15, free_delivery: true },
];

function getTierForPoints(points: number, tiersRaw: unknown) {
  const list = Array.isArray(tiersRaw) && tiersRaw.length > 0 ? tiersRaw : DEFAULT_REWARD_TIERS;
  const sorted = [...list]
    .map((t: Record<string, unknown>) => ({
      name: String(t?.name || "Member"),
      min: Number(t?.min ?? 0),
      discount_pct: Math.max(0, Math.min(80, Number(t?.discount_pct ?? 0))),
      free_delivery: Boolean(t?.free_delivery),
    }))
    .sort((a, b) => a.min - b.min);
  const pts = Math.max(0, Number(points) || 0);
  let active = sorted[0] || DEFAULT_REWARD_TIERS[0];
  for (const t of sorted) {
    if (pts >= t.min) active = t;
  }
  return active;
}

function isNepalOpenNow(override: string): boolean {
  if (override === "open") return true;
  if (override === "closed") return false;
  const nptMs = Date.now() + (5 * 60 + 45) * 60 * 1000;
  const h = new Date(nptMs).getUTCHours();
  return h >= 21 || h < 4;
}

interface DeliveryZoneRow {
  id: string;
  name: string;
  charge: number;
  keywords?: string | null;
  center_lat?: number | null;
  center_lng?: number | null;
  radius_km?: number | null;
  is_active?: boolean;
}

function matchDeliveryZone(
  zones: DeliveryZoneRow[],
  addressText: string,
  landmarkText: string,
  lat: number,
  lng: number
): DeliveryZoneRow | null {
  const active = (zones || []).filter((z) => z && z.is_active !== false);
  if (active.length === 0) return null;

  // 1. GPS radius match (closest configured zone center wins)
  let bestGpsZone: DeliveryZoneRow | null = null;
  let bestGpsDist = Infinity;
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    for (const z of active) {
      const zLat = Number(z.center_lat);
      const zLng = Number(z.center_lng);
      const zRad = Number(z.radius_km);
      if (z.center_lat != null && z.center_lng != null && Number.isFinite(zLat) && Number.isFinite(zLng) && zRad > 0) {
        const d = haversineKm(zLat, zLng, lat, lng);
        if (d <= zRad && d < bestGpsDist) {
          bestGpsDist = d;
          bestGpsZone = z;
        }
      }
    }
  }
  if (bestGpsZone) return bestGpsZone;

  // 2. Location name / keyword match (longest specific match wins)
  const haystack = `${addressText || ""} ${landmarkText || ""}`.toLowerCase();
  if (!haystack.trim()) return null;

  let bestTextZone: DeliveryZoneRow | null = null;
  let bestTokenLen = 0;
  for (const z of active) {
    const tokens = [
      String(z.name || "").trim().toLowerCase(),
      ...String(z.keywords || "")
        .split(",")
        .map((k) => k.trim().toLowerCase()),
    ].filter((t) => t.length >= 2);

    for (const tok of tokens) {
      if (haystack.includes(tok) && tok.length > bestTokenLen) {
        bestTokenLen = tok.length;
        bestTextZone = z;
      }
    }
  }
  return bestTextZone;
}

async function sendOptionalNepalSms(phone: string, otp: string): Promise<{ sent: boolean; provider: string; note: string }> {
  const sparrowToken = Deno.env.get("SPARROW_SMS_TOKEN");
  const sparrowFrom = Deno.env.get("SPARROW_SMS_FROM") || "TheAlert";
  const twilioSid = Deno.env.get("TWILIO_ACCOUNT_SID");
  const twilioToken = Deno.env.get("TWILIO_AUTH_TOKEN");
  const twilioFrom = Deno.env.get("TWILIO_FROM");

  if (sparrowToken) {
    const local10 = phone.replace(/^\+977/, "");
    const res = await fetch("https://api.sparrowsms.com/v2/sms/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: sparrowToken, from: sparrowFrom, to: local10, text: `Khante Pinte Rider OTP: ${otp}. Valid for 10 minutes.` }),
    });
    if (res.ok) return { sent: true, provider: "sparrow_sms", note: "SMS OTP sent via Sparrow SMS." };
    return { sent: false, provider: "sparrow_sms", note: `Sparrow SMS error (${res.status}).` };
  }

  if (twilioSid && twilioToken && twilioFrom) {
    const body = new URLSearchParams({ To: phone, From: twilioFrom, Body: `Khante Pinte Rider OTP: ${otp}. Valid for 10 minutes.` });
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: "Basic " + btoa(`${twilioSid}:${twilioToken}`), "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (res.ok) return { sent: true, provider: "twilio", note: "SMS OTP sent via Twilio." };
    return { sent: false, provider: "twilio", note: `Twilio SMS error (${res.status}).` };
  }

  return { sent: false, provider: "none", note: "" };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const anon = createClient(supabaseUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });

  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  let callerUser: { id: string; email?: string; phone?: string; user_metadata?: Record<string, unknown> } | null = null;
  if (token && token !== anonKey && !token.startsWith("sb_publishable_")) {
    const { data } = await admin.auth.getUser(token);
    if (data?.user) callerUser = data.user;
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON payload" }, 400);
  }

  const action = String(body.action || "");

  async function requireOwner() {
    if (!callerUser) return { ok: false, error: "Authentication required" };
    const { data: prof } = await admin.from("profiles").select("role").eq("id", callerUser.id).maybeSingle();
    if (!prof || prof.role !== "owner") return { ok: false, error: "Owner permission required" };
    return { ok: true };
  }

  try {
    // PUBLIC: VALIDATE VOUCHER CODE
    if (action === "validate_voucher") {
      const code = String(body.code || "").trim().toUpperCase();
      const subtotal = Math.max(0, Number(body.subtotal || 0));
      if (!code) return json({ error: "Enter a voucher code." }, 400);

      const { data: voucher } = await admin.from("vouchers").select("*").ilike("code", code).maybeSingle();
      const calc = computeVoucherDiscount(voucher, subtotal);
      if (!calc.valid) return json({ error: calc.error }, 400);

      return json({
        voucher: {
          code: voucher.code,
          discount_type: voucher.discount_type,
          discount_value: voucher.discount_value,
          min_order: voucher.min_order,
          max_discount: voucher.max_discount,
        },
        discount: calc.discount,
      });
    }

    // PUBLIC: GET SAFE PAYMENT METHODS CONFIG
    if (action === "get_public_payment_methods") {
      const { data: rows } = await admin
        .from("payment_gateways")
        .select("provider, display_name, is_enabled, environment, merchant_id, public_key, secret_key, qr_image_url");
      const safe = (rows || []).map((r) => ({
        provider: r.provider,
        display_name: r.display_name,
        is_enabled: r.is_enabled,
        environment: r.environment,
        merchant_id: r.merchant_id,
        public_key: r.public_key,
        qr_image_url: r.qr_image_url || "",
        api_ready: Boolean(r.secret_key && (r.merchant_id || r.public_key || r.provider === "khalti")),
      }));
      return json({ gateways: safe });
    }

    // OWNER: GET PAYMENT GATEWAYS
    if (action === "owner_get_payment_gateways") {
      const check = await requireOwner();
      if (!check.ok) return json({ error: check.error }, 403);
      const { data: rows, error } = await admin
        .from("payment_gateways")
        .select("provider, display_name, is_enabled, environment, merchant_id, public_key, secret_key, qr_image_url, updated_at")
        .order("provider", { ascending: true });
      if (error) return json({ error: error.message }, 500);
      return json({
        gateways: (rows || []).map((r) => ({
          provider: r.provider,
          display_name: r.display_name,
          is_enabled: r.is_enabled,
          environment: r.environment,
          merchant_id: r.merchant_id,
          public_key: r.public_key,
          qr_image_url: r.qr_image_url || "",
          has_secret_key: Boolean(r.secret_key),
          secret_key_masked: maskSecret(r.secret_key),
          updated_at: r.updated_at,
        })),
      });
    }

    // OWNER: SAVE PAYMENT GATEWAY
    if (action === "owner_save_payment_gateway") {
      const check = await requireOwner();
      if (!check.ok) return json({ error: check.error }, 403);
      const provider = String(body.provider || "").trim().toLowerCase();
      if (!["esewa", "khalti", "fonepay"].includes(provider)) return json({ error: "Invalid payment gateway." }, 400);

      const patch: Record<string, unknown> = {
        is_enabled: Boolean(body.is_enabled),
        environment: body.environment === "live" ? "live" : "sandbox",
        merchant_id: String(body.merchant_id || "").trim(),
        public_key: String(body.public_key || "").trim(),
        updated_by: callerUser!.id,
        updated_at: new Date().toISOString(),
      };
      const newSecret = String(body.secret_key || "").trim();
      if (body.clear_secret) patch.secret_key = "";
      else if (newSecret) patch.secret_key = newSecret;

      if (body.clear_qr) patch.qr_image_url = "";
      else if (typeof body.qr_image_url === "string" && body.qr_image_url.trim()) {
        const qrStr = body.qr_image_url.trim();
        if (qrStr.length > 260000) return json({ error: "QR image is too large. Please upload a smaller image." }, 400);
        patch.qr_image_url = qrStr;
      }

      const { data: updated, error } = await admin
        .from("payment_gateways")
        .update(patch)
        .eq("provider", provider)
        .select("provider, display_name, is_enabled, environment, merchant_id, public_key, secret_key, qr_image_url, updated_at")
        .single();
      if (error) return json({ error: error.message }, 500);

      return json({
        gateway: {
          provider: updated.provider,
          display_name: updated.display_name,
          is_enabled: updated.is_enabled,
          environment: updated.environment,
          merchant_id: updated.merchant_id,
          public_key: updated.public_key,
          qr_image_url: updated.qr_image_url || "",
          has_secret_key: Boolean(updated.secret_key),
          secret_key_masked: maskSecret(updated.secret_key),
          updated_at: updated.updated_at,
        },
      });
    }

    // SERVER-SIDE GATEWAY INITIATION
    if (action === "initiate_payment") {
      const orderCode = String(body.order_code || "").trim().toUpperCase();
      const returnUrl = String(body.return_url || "").trim();
      if (!orderCode) return json({ error: "Order code is required." }, 400);

      const { data: order } = await admin.from("orders").select("*").eq("order_code", orderCode).maybeSingle();
      if (!order) return json({ error: "Order not found." }, 404);

      const providerMap: Record<string, string> = { esewa: "esewa", khalti: "khalti", mobile_bank: "fonepay" };
      const gwKey = providerMap[order.payment_method];
      if (!gwKey) return json({ mode: "cod" });

      const { data: gw } = await admin.from("payment_gateways").select("*").eq("provider", gwKey).maybeSingle();
      if (!gw || !gw.is_enabled || !gw.secret_key) {
        return json({ mode: "manual", note: `${gw?.display_name || gwKey} API secret key not configured yet.` });
      }
      const baseReturn = returnUrl || "http://localhost:8765/index.html";

      if (gwKey === "esewa") {
        const productCode = gw.merchant_id || "EPAYTEST";
        const totalAmount = String(order.total);
        const txnUuid = `${order.order_code}-${Date.now()}`;
        const signedFields = "total_amount,transaction_uuid,product_code";
        const msg = `total_amount=${totalAmount},transaction_uuid=${txnUuid},product_code=${productCode}`;
        const signature = await hmacBase64(gw.secret_key, msg, "SHA-256");
        const endpoint = gw.environment === "live"
          ? "https://epay.esewa.com.np/api/epay/main/v2/form"
          : "https://rc-epay.esewa.com.np/api/epay/main/v2/form";
        return json({
          mode: "form_post",
          provider: "esewa",
          endpoint,
          fields: {
            amount: String(Math.max(0, order.subtotal - order.discount)),
            tax_amount: "0",
            total_amount: totalAmount,
            transaction_uuid: txnUuid,
            product_code: productCode,
            product_service_charge: String(order.rider_tip || 0),
            product_delivery_charge: String(order.delivery_fee),
            success_url: `${baseReturn}?pay_status=esewa&order=${encodeURIComponent(order.order_code)}`,
            failure_url: `${baseReturn}?pay_status=failed&order=${encodeURIComponent(order.order_code)}`,
            signed_field_names: signedFields,
            signature,
          },
        });
      }

      if (gwKey === "khalti") {
        const endpoint = gw.environment === "live"
          ? "https://khalti.com/api/v2/epayment/initiate/"
          : "https://dev.khalti.com/api/v2/epayment/initiate/";
        const khaltiRes = await fetch(endpoint, {
          method: "POST",
          headers: { Authorization: `Key ${gw.secret_key}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            return_url: `${baseReturn}?pay_status=khalti&order=${encodeURIComponent(order.order_code)}`,
            website_url: new URL(baseReturn).origin,
            amount: Number(order.total) * 100,
            purchase_order_id: order.order_code,
            purchase_order_name: `Khante Pinte Order ${order.order_code}`,
            customer_info: { name: order.customer_name, phone: order.customer_phone.replace(/^\+977/, "") },
          }),
        });
        const kData = await khaltiRes.json().catch(() => ({}));
        if (!khaltiRes.ok || !kData.payment_url) return json({ mode: "manual", error: kData.detail || "Khalti check failed." });
        return json({ mode: "redirect", provider: "khalti", payment_url: kData.payment_url, pidx: kData.pidx });
      }

      if (gwKey === "fonepay") {
        const pid = gw.merchant_id;
        if (!pid) return json({ mode: "manual", note: "Fonepay PID not configured." });
        const md = "P";
        const amt = Number(order.total).toFixed(2);
        const crn = "NPR";
        const now = new Date();
        const dt = `${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}/${now.getFullYear()}`;
        const r1 = `Khante Pinte ${order.order_code}`;
        const r2 = "Online Delivery";
        const prn = order.order_code;
        const ru = `${baseReturn}?pay_status=fonepay&order=${encodeURIComponent(order.order_code)}`;
        const dv = await hmacHex(gw.secret_key, `${pid},${md},${prn},${amt},${crn},${dt},${r1},${r2},${ru}`, "SHA-512");
        const baseEp = gw.environment === "live"
          ? "https://clientapi.fonepay.com/api/merchantRequest"
          : "https://dev-clientapi.fonepay.com/api/merchantRequest";
        const params = new URLSearchParams({ PID: pid, MD: md, PRN: prn, AMT: amt, CRN: crn, DT: dt, R1: r1, R2: r2, RU: ru, DV: dv });
        return json({ mode: "redirect", provider: "fonepay", payment_url: `${baseEp}?${params.toString()}` });
      }
      return json({ mode: "manual" });
    }

    // SERVER-SIDE PAYMENT VERIFICATION (eSewa v2, Khalti v2, Fonepay)
    if (action === "verify_payment") {
      const provider = String(body.provider || "").trim().toLowerCase();
      const orderCode = String(body.order_code || "").trim().toUpperCase();
      if (!orderCode) return json({ error: "Order code is required." }, 400);

      const { data: order } = await admin.from("orders").select("*").eq("order_code", orderCode).maybeSingle();
      if (!order) return json({ error: "Order not found." }, 404);
      if (order.payment_paid && order.payment_status === "verified") {
        return json({ verified: true, order, ref_id: order.payment_ref_id || "" });
      }

      const gwKey = provider === "mobile_bank" ? "fonepay" : provider;
      const { data: gw } = await admin.from("payment_gateways").select("*").eq("provider", gwKey).maybeSingle();
      if (!gw || !gw.secret_key) return json({ error: "Payment gateway secret key is not configured." }, 400);

      let verified = false;
      let refId = "";
      let verifyDetail = order.payment_detail || "";

      if (gwKey === "esewa") {
        const encoded = String(body.data || "").trim();
        if (!encoded) return json({ error: "Missing eSewa verification payload." }, 400);
        let decoded: Record<string, unknown> = {};
        try {
          decoded = JSON.parse(atob(encoded));
        } catch {
          return json({ error: "Invalid eSewa response payload." }, 400);
        }
        const signedNames = String(decoded.signed_field_names || "").split(",").map((s) => s.trim()).filter(Boolean);
        const signMsg = signedNames.map((k) => `${k}=${decoded[k] ?? ""}`).join(",");
        const expectedSig = await hmacBase64(gw.secret_key, signMsg, "SHA-256");
        const sigOk = expectedSig === String(decoded.signature || "");
        const statusOk = String(decoded.status || "").toUpperCase() === "COMPLETE";
        const txnUuid = String(decoded.transaction_uuid || "");
        const productCode = String(decoded.product_code || gw.merchant_id || "EPAYTEST");
        const totalAmt = String(decoded.total_amount || order.total).replace(/,/g, "");

        let apiOk = false;
        if (txnUuid) {
          const checkUrl = gw.environment === "live"
            ? `https://epay.esewa.com.np/api/epay/transaction/status/?product_code=${encodeURIComponent(productCode)}&total_amount=${encodeURIComponent(totalAmt)}&transaction_uuid=${encodeURIComponent(txnUuid)}`
            : `https://rc.esewa.com.np/api/epay/transaction/status/?product_code=${encodeURIComponent(productCode)}&total_amount=${encodeURIComponent(totalAmt)}&transaction_uuid=${encodeURIComponent(txnUuid)}`;
          const stRes = await fetch(checkUrl).catch(() => null);
          if (stRes && stRes.ok) {
            const stJson = await stRes.json().catch(() => ({}));
            if (String(stJson.status || "").toUpperCase() === "COMPLETE") {
              apiOk = true;
              refId = String(stJson.ref_id || decoded.transaction_code || txnUuid);
            }
          }
        }
        if (sigOk && statusOk && (apiOk || Number(totalAmt) >= Number(order.total))) {
          verified = true;
          refId = refId || String(decoded.transaction_code || txnUuid);
          verifyDetail = `eSewa Verified (Ref #${refId})`;
        }
      } else if (gwKey === "khalti") {
        const pidx = String(body.pidx || "").trim();
        if (!pidx) return json({ error: "Missing Khalti pidx." }, 400);
        const lookupUrl = gw.environment === "live"
          ? "https://khalti.com/api/v2/epayment/lookup/"
          : "https://dev.khalti.com/api/v2/epayment/lookup/";
        const kRes = await fetch(lookupUrl, {
          method: "POST",
          headers: { Authorization: `Key ${gw.secret_key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ pidx }),
        });
        const kJson = await kRes.json().catch(() => ({}));
        if (kRes.ok && String(kJson.status || "") === "Completed" && Number(kJson.total_amount || 0) >= Number(order.total) * 100) {
          verified = true;
          refId = String(kJson.transaction_id || pidx);
          verifyDetail = `Khalti Verified (Txn #${refId})`;
        }
      } else if (gwKey === "fonepay") {
        const prn = String(body.PRN || body.prn || "").trim().toUpperCase();
        const bid = String(body.BID || body.bid || "").trim();
        const uid = String(body.UID || body.uid || "").trim();
        const ps = String(body.PS || body.ps || "").toLowerCase();
        const rc = String(body.RC || body.rc || "").toLowerCase();
        const pAmt = String(body.P_AMT || order.total);
        const rAmt = String(body.R_AMT || order.total);
        const bc = String(body.BC || "N/A");
        const ini = String(body.INI || "N/A");
        const dv = String(body.DV || "").trim().toLowerCase();

        if (prn === order.order_code && (ps === "true" || rc === "successful")) {
          let dvOk = true;
          if (dv) {
            const expectedDv = (await hmacHex(gw.secret_key, `${prn},${gw.merchant_id},${ps},${rc},${uid},${bc},${ini},${pAmt},${rAmt}`, "SHA-512")).toLowerCase();
            dvOk = expectedDv === dv;
          }
          if (dvOk) {
            verified = true;
            refId = uid || bid || prn;
            verifyDetail = `Fonepay Verified (UID #${refId})`;
          }
        }
      }

      if (!verified) {
        await admin.from("orders").update({ payment_status: "failed", updated_at: new Date().toISOString() }).eq("id", order.id);
        return json({ verified: false, error: "Payment could not be verified by the gateway." }, 400);
      }

      const { data: updated } = await admin
        .from("orders")
        .update({
          payment_paid: true,
          payment_status: "verified",
          payment_ref_id: refId,
          payment_detail: verifyDetail,
          payment_verified_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", order.id)
        .select("*")
        .single();

      return json({ verified: true, order: updated || order, ref_id: refId });
    }

    // CUSTOMER SIGN UP
    if (action === "register_customer") {
      const fullName = String(body.full_name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      const phone = normalizeNepalPhone(String(body.phone || ""));
      const password = String(body.password || "");

      if (!fullName || fullName.length < 2) return json({ error: "Please enter your full name." }, 400);
      if (!isValidRealEmail(email)) return json({ error: "Please enter a valid Gmail or email address." }, 400);
      if (password.length < 6) return json({ error: "Password must be at least 6 characters." }, 400);

      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName, phone: phone || "" },
      });
      if (createErr) {
        const msg = createErr.message.toLowerCase();
        if (msg.includes("already") || msg.includes("registered") || msg.includes("exists")) {
          return json({ error: "An account with this email already exists. Please Sign In instead." }, 409);
        }
        return json({ error: createErr.message }, 400);
      }
      if (created?.user?.id) {
        await admin.from("profiles").upsert({
          id: created.user.id, email, phone: phone || null, full_name: fullName, role: "customer", updated_at: new Date().toISOString(),
        });
      }
      return json({ success: true, email, full_name: fullName });
    }

    // PLACE ORDER (Supports Item Offers, DB Vouchers, Short Rs.50 / Long Rs.150 Delivery, Rider Tips)
    if (action === "place_order") {
      const customerName = String(body.customer_name || "").trim();
      const customerPhone = normalizeNepalPhone(String(body.customer_phone || ""));
      const locationAddress = String(body.location_address || "").trim();
      const lat = Number(body.lat);
      const lng = Number(body.lng);
      const landmark = String(body.landmark || "").trim();
      const locationNote = String(body.location_note || "").trim();
      const paymentMethod = String(body.payment_method || "cod");
      const paymentDetail = String(body.payment_detail || paymentMethod).trim();
      const promoCode = String(body.promo_code || "").trim().toUpperCase();
      const riderTip = Math.max(0, Math.min(10000, Math.floor(Number(body.rider_tip) || 0)));
      const rawItems = Array.isArray(body.items) ? body.items : [];

      if (!customerName) return json({ error: "Full name is required." }, 400);
      if (!customerPhone) return json({ error: "Valid Nepal phone number (e.g. 98XXXXXXXX) is required." }, 400);
      if (!locationAddress || !Number.isFinite(lat) || !Number.isFinite(lng)) {
        return json({ error: "Please set your delivery location on the map." }, 400);
      }
      if (rawItems.length === 0) return json({ error: "Cart is empty." }, 400);
      if (!["esewa", "khalti", "mobile_bank", "cod"].includes(paymentMethod)) return json({ error: "Invalid payment method." }, 400);

      const ids = rawItems.map((i: { id?: string }) => String(i.id || "")).filter(Boolean);
      const { data: dbItems, error: mErr } = await admin
        .from("menu_items")
        .select("id, name, price, offer_price, available, is_veg")
        .in("id", ids);
      if (mErr || !dbItems || dbItems.length === 0) return json({ error: "Could not verify menu items." }, 400);

      const verifiedItems: Array<{ id: string; name: string; price: number; original_price: number; qty: number; is_veg: boolean }> = [];
      let subtotal = 0;
      for (const reqItem of rawItems as Array<{ id: string; qty: number }>) {
        const match = dbItems.find((d) => d.id === reqItem.id);
        const qty = Math.max(1, Math.min(50, Math.floor(Number(reqItem.qty) || 0)));
        if (!match || !match.available || qty <= 0) continue;
        const unitPrice = (match.offer_price && match.offer_price > 0 && match.offer_price < match.price)
          ? match.offer_price
          : match.price;
        verifiedItems.push({ id: match.id, name: match.name, price: unitPrice, original_price: match.price, qty, is_veg: Boolean(match.is_veg) });
        subtotal += unitPrice * qty;
      }
      if (verifiedItems.length === 0) return json({ error: "No available menu items in cart." }, 400);

      // Fetch store settings & active location-specific delivery zones
      const [{ data: cfg }, { data: activeZones }] = await Promise.all([
        admin
          .from("store_settings")
          .select("hours_override, short_delivery_fee, long_delivery_fee, short_ride_km, kitchen_lat, kitchen_lng, rewards_enabled, reward_spend_per_point, reward_points_per_spend, reward_point_value, reward_tiers")
          .eq("id", 1)
          .single(),
        admin
          .from("delivery_zones")
          .select("id, name, charge, keywords, center_lat, center_lng, radius_km, is_active")
          .eq("is_active", true),
      ]);

      // Block customer orders when store is closed
      const isOpen = isNepalOpenNow(cfg?.hours_override || "auto");
      if (!isOpen) {
        return json(
          { error: "Store is currently closed. Ordering is available during open hours (9:00 PM – 4:00 AM Nepal Time)." },
          403
        );
      }

      const kLat = Number(cfg?.kitchen_lat ?? 26.5294);
      const kLng = Number(cfg?.kitchen_lng ?? 87.2799);
      const shortKm = Number(cfg?.short_ride_km ?? 3.0);
      const shortFee = Number(cfg?.short_delivery_fee ?? 100);
      const longFee = Number(cfg?.long_delivery_fee ?? 150);

      const distKm = haversineKm(kLat, kLng, lat, lng);
      const matchedZone = matchDeliveryZone((activeZones || []) as DeliveryZoneRow[], locationAddress, landmark, lat, lng);
      const isShort = matchedZone ? Number(matchedZone.charge) <= shortFee : distKm <= shortKm;
      let deliveryFee = matchedZone ? Math.max(0, Math.round(Number(matchedZone.charge))) : (isShort ? shortFee : longFee);
      const rideType = isShort ? "short" : "long";
      const deliveryZoneName = matchedZone ? String(matchedZone.name || "") : "";

      // Validate Voucher Code against public.vouchers
      let discount = 0;
      let appliedVoucherCode = "";
      if (promoCode) {
        const { data: vRow } = await admin.from("vouchers").select("*").ilike("code", promoCode).maybeSingle();
        const vCalc = computeVoucherDiscount(vRow, subtotal);
        if (vCalc.valid && vRow) {
          discount = vCalc.discount;
          appliedVoucherCode = vRow.code;
          await admin.from("vouchers").update({ used_count: (vRow.used_count || 0) + 1 }).eq("id", vRow.id);
        }
      }

      // Dynamic Owner-Configured Reward Points & Loyalty Tier (credited ONLY upon delivery)
      const rewardsEnabled = cfg?.rewards_enabled !== false;
      const spendPerPoint = Math.max(1, Number(cfg?.reward_spend_per_point ?? 500));
      const pointsPerSpend = Math.max(0.01, Number(cfg?.reward_points_per_spend ?? 1));
      const pointValue = Math.max(0, Number(cfg?.reward_point_value ?? 10));

      let pointsRedeemed = 0;
      let currentPtsBalance = 0;
      if (callerUser && rewardsEnabled) {
        const { data: prof } = await admin.from("profiles").select("reward_points").eq("id", callerUser.id).maybeSingle();
        currentPtsBalance = Number(prof?.reward_points || 0);
        const tier = getTierForPoints(currentPtsBalance, cfg?.reward_tiers);
        const afterVoucher = Math.max(0, subtotal - discount);
        if (tier.discount_pct > 0 && afterVoucher > 0) {
          discount += Math.round((afterVoucher * tier.discount_pct) / 100);
        }
        if (tier.free_delivery) {
          deliveryFee = 0;
        }
        const afterTier = Math.max(0, subtotal - discount);
        if (Boolean(body.redeem_points) && currentPtsBalance >= 1 && pointValue > 0 && afterTier > 0) {
          const usablePts = Math.floor(Math.min(currentPtsBalance, Math.floor(afterTier / pointValue)));
          if (usablePts >= 1) {
            pointsRedeemed = usablePts;
            discount += usablePts * pointValue;
          }
        }
      }

      const eligibleForPoints = Math.max(0, subtotal - discount);
      const rewardPointsEarned = callerUser && rewardsEnabled
        ? Math.round(((eligibleForPoints / spendPerPoint) * pointsPerSpend) * 100) / 100
        : 0;

      const total = Math.max(0, subtotal - discount + deliveryFee + riderTip);

      const orderCode = await generateUniqueOrderCode(admin);

      const { data: inserted, error: insErr } = await admin
        .from("orders")
        .insert({
          order_code: orderCode,
          user_id: callerUser ? callerUser.id : null,
          source: "customer",
          placed_by_label: callerUser ? `Account (${callerUser.email || "Member"})` : "Guest Order",
          customer_name: customerName,
          customer_phone: customerPhone,
          is_guest: !callerUser,
          location_address: locationAddress,
          lat,
          lng,
          landmark,
          location_note: locationNote,
          payment_method: paymentMethod,
          payment_detail: paymentDetail,
          payment_paid: false,
          payment_status: paymentMethod === "cod" ? "cod" : (Boolean(body.awaiting_api_redirect) ? "unpaid" : "pending_verification"),
          items: verifiedItems,
          subtotal,
          delivery_fee: deliveryFee,
          delivery_ride_type: rideType,
          delivery_zone_name: deliveryZoneName,
          distance_km: distKm,
          discount,
          voucher_code: appliedVoucherCode,
          rider_tip: riderTip,
          reward_points_earned: rewardPointsEarned,
          reward_points_redeemed: pointsRedeemed,
          reward_points_awarded: false,
          total,
          status: "placed",
          eta: isShort ? "20–30 mins" : "35–45 mins",
          is_preorder: false,
        })
        .select("*")
        .single();

      if (insErr) return json({ error: insErr.message }, 500);

      // Redeemed & earned points are synced atomically from the orders ledger by Postgres trigger trg_sync_user_reward_points
      return json({ order: inserted });
    }

    // TRACK ORDER (Guests: Order ID + matching phone required; Signed-in users: Order ID only for their own orders)
    if (action === "track_order") {
      const rawCode = String(body.order_code || body.query || "").trim().toUpperCase();
      const normPhone = normalizeNepalPhone(String(body.phone || body.customer_phone || ""));
      if (!rawCode || !rawCode.startsWith("KP-")) {
        return json({ error: "Enter a valid Order ID (e.g. KP-4821)." }, 400);
      }

      const { data: order } = await admin.from("orders").select("*").ilike("order_code", rawCode).maybeSingle();

      let isOwnerCaller = false;
      let callerProfilePhone = "";
      if (callerUser) {
        const { data: callerProf } = await admin.from("profiles").select("role, phone").eq("id", callerUser.id).maybeSingle();
        isOwnerCaller = callerProf?.role === "owner";
        callerProfilePhone = normalizeNepalPhone(String(callerProf?.phone || ""));
      }

      if (callerUser) {
        const isOwnOrder = Boolean(
          order && (
            isOwnerCaller ||
            (order.user_id && callerUser.id === order.user_id) ||
            (callerProfilePhone && order.customer_phone && order.customer_phone === callerProfilePhone)
          )
        );
        if (!isOwnOrder) {
          return json({ error: "No order found under your account matching that Order ID." }, 404);
        }
      } else {
        if (!normPhone) {
          return json(
            {
              error: "For security, please enter both your Order ID and the phone number used to place this order.",
              require_phone: true,
            },
            400
          );
        }
        if (!order || order.customer_phone !== normPhone) {
          return json(
            {
              error: "No order found matching that Order ID and phone number. Please check your Order ID and enter the same phone number used to order.",
            },
            404
          );
        }
      }

      let rider = null;
      if (order!.rider_id) {
        const { data: r } = await admin.from("riders").select("id, full_name, phone, vehicle, zone, rating").eq("id", order!.rider_id).maybeSingle();
        rider = r;
      }
      return json({ order, rider });
    }

    // UPDATE ORDER LOCATION
    if (action === "update_order_location") {
      const orderCode = String(body.order_code || "").trim().toUpperCase();
      const verifyPhone = normalizeNepalPhone(String(body.verify_phone || ""));
      const locationAddress = String(body.location_address || "").trim();
      const lat = Number(body.lat);
      const lng = Number(body.lng);
      const landmark = String(body.landmark || "").trim();
      const locationNote = String(body.location_note || "").trim();

      if (!orderCode || !locationAddress || !Number.isFinite(lat) || !Number.isFinite(lng)) {
        return json({ error: "Valid Order ID and map coordinates are required." }, 400);
      }
      const { data: existing } = await admin.from("orders").select("*").eq("order_code", orderCode).maybeSingle();
      if (!existing) return json({ error: "Order not found." }, 404);
      if (!["placed", "confirmed", "preparing", "assigned"].includes(existing.status)) {
        return json({ error: "Location cannot be changed once the rider is already out for delivery." }, 400);
      }

      const isAuthorized = (callerUser && existing.user_id && callerUser.id === existing.user_id) || (verifyPhone && verifyPhone === existing.customer_phone);
      if (!isAuthorized) return json({ error: "Confirm the phone number used on this order to update location." }, 403);

      const { data: updated, error: upErr } = await admin
        .from("orders")
        .update({ location_address: locationAddress, lat, lng, landmark, location_note: locationNote, updated_at: new Date().toISOString() })
        .eq("id", existing.id)
        .select("*")
        .single();
      if (upErr) return json({ error: upErr.message }, 500);
      return json({ order: updated });
    }

    // CHECK OWNER STATUS & CLAIM
    if (action === "check_owner_status") {
      if (!callerUser) return json({ error: "Sign in required." }, 401);
      const { data: prof } = await admin.from("profiles").select("role, full_name, email").eq("id", callerUser.id).maybeSingle();
      const { count } = await admin.from("profiles").select("id", { count: "exact", head: true }).eq("role", "owner");
      return json({ isOwner: prof?.role === "owner", hasAnyOwner: (count || 0) > 0, email: callerUser.email || "", name: prof?.full_name || "" });
    }

    if (action === "claim_initial_owner") {
      if (!callerUser) return json({ error: "Sign in first." }, 401);
      const { count } = await admin.from("profiles").select("id", { count: "exact", head: true }).eq("role", "owner");
      if ((count || 0) > 0) return json({ error: "An Owner is already registered." }, 403);
      const { error: upErr } = await admin.from("profiles").upsert({
        id: callerUser.id, email: callerUser.email || null, full_name: String(callerUser.user_metadata?.full_name || "Owner"), role: "owner", updated_at: new Date().toISOString(),
      });
      if (upErr) return json({ error: upErr.message }, 500);
      return json({ success: true, isOwner: true });
    }

    // OWNER: CREATE RIDER (With Salary/Commission Payroll Settings)
    if (action === "create_rider") {
      const check = await requireOwner();
      if (!check.ok) return json({ error: check.error }, 403);

      const fullName = String(body.full_name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      const phone = normalizeNepalPhone(String(body.phone || ""));
      const vehicle = String(body.vehicle || "").trim();
      const zone = String(body.zone || "Kathmandu Valley").trim();
      const password = String(body.password || "").trim();
      const sendOtpFlag = body.send_otp !== false;
      const payType = ["salary", "commission", "salary_commission"].includes(String(body.pay_type)) ? String(body.pay_type) : "salary_commission";
      const monthlySalary = Math.max(0, Number(body.monthly_salary ?? 15000));
      const perDeliveryRate = Math.max(0, Number(body.per_delivery_rate ?? 50));
      const monthlySalesTarget = Math.max(0, Number(body.monthly_sales_target ?? 300000));
      const commissionRate = Math.max(0, Number(body.commission_rate ?? 2));

      if (!fullName || !isValidRealEmail(email)) return json({ error: "Valid rider full name and email address are required." }, 400);
      if (!phone) return json({ error: "Valid Nepal phone number is required." }, 400);
      if (!vehicle) return json({ error: "Vehicle and plate number are required." }, 400);
      if (password && password.length < 6) return json({ error: "Rider password must be at least 6 characters." }, 400);

      let riderUserId: string | null = null;
      const { data: existingProf } = await admin.from("profiles").select("id, role").ilike("email", email).maybeSingle();
      if (existingProf?.id) {
        riderUserId = existingProf.id;
        if (password) await admin.auth.admin.updateUserById(riderUserId, { password, email_confirm: true });
      } else {
        const { data: createdAuth, error: authErr } = await admin.auth.admin.createUser({
          email, password: password || undefined, email_confirm: Boolean(password), user_metadata: { full_name: fullName, phone },
        });
        if (authErr && !authErr.message.toLowerCase().includes("already")) return json({ error: authErr.message }, 400);
        if (createdAuth?.user?.id) riderUserId = createdAuth.user.id;
      }

      if (riderUserId) {
        await admin.from("profiles").upsert({
          id: riderUserId, email, phone, full_name: fullName, role: existingProf?.role === "owner" ? "owner" : "rider", updated_at: new Date().toISOString(),
        });
      }

      const { data: riderRow, error: rErr } = await admin
        .from("riders")
        .upsert(
          {
            user_id: riderUserId,
            full_name: fullName,
            email,
            phone,
            vehicle,
            zone,
            pay_type: payType,
            monthly_salary: monthlySalary,
            per_delivery_rate: perDeliveryRate,
            monthly_sales_target: monthlySalesTarget,
            commission_rate: commissionRate,
            is_online: true,
            email_verified: Boolean(password && !sendOtpFlag),
            phone_verified: false,
            created_by: callerUser!.id,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "email" }
        )
        .select("*")
        .single();
      if (rErr) return json({ error: rErr.message }, 400);

      let emailOtpSent = false;
      let emailOtpError: string | null = null;
      if (sendOtpFlag) {
        const { error: otpErr } = await anon.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
        emailOtpSent = !otpErr;
        emailOtpError = otpErr ? otpErr.message : null;
      }

      const phoneOtp = random6Digits();
      const smsResult = await sendOptionalNepalSms(phone, phoneOtp);
      if (smsResult.sent) {
        await admin.from("rider_phone_otps").upsert({
          rider_id: riderRow.id, phone, otp_hash: await sha256(phoneOtp), expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        });
      }

      return json({ rider: riderRow, emailOtpSent, emailOtpError, smsOtpSent: smsResult.sent, smsNote: smsResult.note });
    }

    if (action === "resend_rider_otp") {
      const check = await requireOwner();
      if (!check.ok) return json({ error: check.error }, 403);
      const { data: rider } = await admin.from("riders").select("*").eq("id", String(body.rider_id || "")).maybeSingle();
      if (!rider) return json({ error: "Rider not found." }, 404);
      const { error: otpErr } = await anon.auth.signInWithOtp({ email: rider.email, options: { shouldCreateUser: true } });
      return json({ emailOtpSent: !otpErr, emailOtpError: otpErr ? otpErr.message : null });
    }

    if (action === "verify_rider_otp") {
      const check = await requireOwner();
      if (!check.ok) return json({ error: check.error }, 403);
      const { data: rider } = await admin.from("riders").select("*").eq("id", String(body.rider_id || "")).maybeSingle();
      if (!rider) return json({ error: "Rider not found." }, 404);
      const emailOtp = String(body.email_otp || "").trim();
      let verifyRes = await anon.auth.verifyOtp({ email: rider.email, token: emailOtp, type: "email" });
      if (verifyRes.error) verifyRes = await anon.auth.verifyOtp({ email: rider.email, token: emailOtp, type: "signup" });
      if (verifyRes.error || !verifyRes.data?.user) return json({ error: "Invalid or expired OTP." }, 400);
      const { data: updatedRider, error: uErr } = await admin
        .from("riders")
        .update({ user_id: verifyRes.data.user.id, email_verified: true, updated_at: new Date().toISOString() })
        .eq("id", rider.id)
        .select("*")
        .single();
      if (uErr) return json({ error: uErr.message }, 500);
      return json({ rider: updatedRider, verified: true });
    }

    if (action === "check_rider_profile") {
      if (!callerUser || !callerUser.email) return json({ error: "Sign in with your registered rider email." }, 401);
      const { data: rider } = await admin.from("riders").select("*").ilike("email", callerUser.email).maybeSingle();
      if (!rider) return json({ isRider: false, error: `No rider profile registered for ${callerUser.email}.` });
      const { data: linked } = await admin
        .from("riders")
        .update({ user_id: callerUser.id, email_verified: true, updated_at: new Date().toISOString() })
        .eq("id", rider.id)
        .select("*")
        .single();
      const { data: prof } = await admin.from("profiles").select("role").eq("id", callerUser.id).maybeSingle();
      if (!prof || prof.role === "customer") {
        await admin.from("profiles").upsert({ id: callerUser.id, email: callerUser.email, phone: rider.phone, full_name: rider.full_name, role: "rider", updated_at: new Date().toISOString() });
      }
      return json({ isRider: true, rider: linked || rider });
    }

    // OWNER / ASSIGNED RIDER: CREDIT REWARD POINTS UPON ORDER DELIVERY
    if (action === "award_order_reward_points") {
      if (!callerUser) return json({ error: "Authentication required." }, 401);
      const orderId = String(body.order_id || "").trim();
      if (!orderId) return json({ error: "order_id is required." }, 400);

      const { data: ord } = await admin.from("orders").select("*").eq("id", orderId).maybeSingle();
      if (!ord) return json({ error: "Order not found." }, 404);

      const { data: callerProf } = await admin.from("profiles").select("role").eq("id", callerUser.id).maybeSingle();
      const isOwnerCaller = callerProf?.role === "owner";
      let isAssignedRider = false;
      if (!isOwnerCaller && ord.rider_id) {
        const { data: rRow } = await admin.from("riders").select("user_id").eq("id", ord.rider_id).maybeSingle();
        isAssignedRider = Boolean(rRow && rRow.user_id === callerUser.id);
      }
      if (!isOwnerCaller && !isAssignedRider) {
        return json({ error: "Only owner or assigned rider can award delivery points." }, 403);
      }

      if (ord.status !== "delivered") return json({ awarded: false, reason: "Order is not delivered yet." });
      if (!ord.user_id || Number(ord.reward_points_earned || 0) <= 0) return json({ awarded: false });

      // Balance is already synced atomically by Postgres ledger trigger trg_sync_user_reward_points;
      // simply return the authoritative current balance (no double-crediting).
      const { data: custProf } = await admin.from("profiles").select("reward_points").eq("id", ord.user_id).maybeSingle();
      return json({
        awarded: true,
        points_added: Number(ord.reward_points_earned || 0),
        new_balance: Number(custProf?.reward_points || 0),
      });
    }

    // CUSTOMER: SUBMIT REVIEW AFTER ORDER DELIVERY (With Optional Note & Tags)
    if (action === "submit_order_review") {
      const orderCode = String(body.order_code || "").trim().toUpperCase();
      const ratingNum = Math.round(Number(body.rating || 0));
      const note = String(body.note || "").trim().slice(0, 500);
      const rawTags = Array.isArray(body.tags) ? body.tags : [];
      const tags = rawTags
        .map((t) => String(t || "").trim().slice(0, 40))
        .filter(Boolean)
        .slice(0, 6);
      const verifyPhone = normalizeNepalPhone(String(body.verify_phone || ""));

      if (!orderCode) return json({ error: "Order code is required." }, 400);
      if (!Number.isFinite(ratingNum) || ratingNum < 1 || ratingNum > 5) {
        return json({ error: "Please select a star rating from 1 to 5." }, 400);
      }

      const { data: existing } = await admin.from("orders").select("*").eq("order_code", orderCode).maybeSingle();
      if (!existing) return json({ error: "Order not found." }, 404);
      if (existing.status !== "delivered") {
        return json({ error: "You can review an order once it has been delivered." }, 400);
      }

      const isAuthorized =
        (callerUser && existing.user_id && callerUser.id === existing.user_id) ||
        (verifyPhone && verifyPhone === existing.customer_phone);
      if (!isAuthorized) {
        return json({ error: "Confirm the phone number used on this order to submit your review." }, 403);
      }

      const nowIso = new Date().toISOString();
      const { data: updated, error: upErr } = await admin
        .from("orders")
        .update({
          review_rating: ratingNum,
          review_note: note,
          review_tags: tags,
          reviewed_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", existing.id)
        .select("*")
        .single();
      if (upErr) return json({ error: upErr.message }, 500);

      // Recalculate live average rating for the assigned rider
      if (existing.rider_id) {
        const { data: rOrders } = await admin
          .from("orders")
          .select("review_rating")
          .eq("rider_id", existing.rider_id)
          .eq("status", "delivered")
          .not("review_rating", "is", null);
        if (rOrders && rOrders.length > 0) {
          const sum = rOrders.reduce((acc, row) => acc + Number(row.review_rating || 0), 0);
          const avg = Math.round((sum / rOrders.length) * 10) / 10;
          await admin.from("riders").update({ rating: avg, updated_at: nowIso }).eq("id", existing.rider_id);
        }
      }

      return json({ order: updated });
    }

    // OWNER: MARK RIDER PAID & START NEW SALARY/COMMISSION JOURNEY
    if (action === "owner_mark_rider_paid") {
      const check = await requireOwner();
      if (!check.ok) return json({ error: check.error }, 403);

      const riderId = String(body.rider_id || "").trim();
      const note = String(body.note || "").trim().slice(0, 300);
      if (!riderId) return json({ error: "rider_id is required." }, 400);

      const { data: rider } = await admin.from("riders").select("*").eq("id", riderId).maybeSingle();
      if (!rider) return json({ error: "Rider not found." }, 404);

      const { data: unsettledOrders } = await admin
        .from("orders")
        .select("id, total, rider_tip, created_at")
        .eq("rider_id", rider.id)
        .eq("status", "delivered")
        .is("settled_payout_id", null);

      const list = unsettledOrders || [];
      const deliveriesCount = list.length;
      const salesTotal = list.reduce((s, o) => s + Number(o.total || 0), 0);
      const tipsTotal = list.reduce((s, o) => s + Number(o.rider_tip || 0), 0);

      const payType = rider.pay_type || "salary_commission";
      const baseSalary = (payType === "salary" || payType === "salary_commission") ? Number(rider.monthly_salary || 0) : 0;
      const dropCommission = payType === "commission" ? deliveriesCount * Number(rider.per_delivery_rate || 50) : 0;
      const target = Number(rider.monthly_sales_target ?? 300000);
      const commRate = Number(rider.commission_rate ?? 2);
      const targetBonus = (target > 0 && salesTotal >= target) ? Math.round((salesTotal * commRate) / 100) : 0;
      const calculatedTotal = Math.max(0, Math.round(baseSalary + dropCommission + targetBonus + tipsTotal));

      const hasCustomAmt = body.custom_total_paid !== undefined && body.custom_total_paid !== null && String(body.custom_total_paid).trim() !== "";
      const totalPaid = hasCustomAmt ? Math.max(0, Math.round(Number(body.custom_total_paid) || 0)) : calculatedTotal;

      const nowIso = new Date().toISOString();
      const periodStart = rider.payroll_cycle_start || rider.created_at || nowIso;

      const { data: payout, error: pErr } = await admin
        .from("rider_payouts")
        .insert({
          rider_id: rider.id,
          period_start: periodStart,
          period_end: nowIso,
          pay_type: payType,
          deliveries_count: deliveriesCount,
          sales_total: Math.round(salesTotal),
          base_salary: Math.round(baseSalary),
          drop_commission: Math.round(dropCommission),
          target_bonus: Math.round(targetBonus),
          tips_total: Math.round(tipsTotal),
          total_paid: totalPaid,
          note,
          paid_by: callerUser!.id,
          paid_at: nowIso,
        })
        .select("*")
        .single();
      if (pErr) return json({ error: pErr.message }, 500);

      const unsettledIds = list.map((o) => o.id);
      if (unsettledIds.length > 0) {
        await admin
          .from("orders")
          .update({ settled_payout_id: payout.id, updated_at: nowIso })
          .in("id", unsettledIds);
      }

      const { data: updatedRider, error: rUpErr } = await admin
        .from("riders")
        .update({
          payroll_cycle_start: nowIso,
          last_paid_at: nowIso,
          last_paid_amount: totalPaid,
          updated_at: nowIso,
        })
        .eq("id", rider.id)
        .select("*")
        .single();
      if (rUpErr) return json({ error: rUpErr.message }, 500);

      return json({
        payout,
        rider: updatedRider,
        settled_orders_count: unsettledIds.length,
      });
    }

    // OWNER: UPDATE STORE SETTINGS (hours_override: auto/open/closed, customer_ui_mode: v1/v2)
    if (action === "owner_update_store_settings") {
      const check = await requireOwner();
      if (!check.ok) return json({ error: check.error }, 403);

      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (body.hours_override !== undefined) {
        const hv = String(body.hours_override);
        if (!["auto", "open", "closed"].includes(hv)) {
          return json({ error: "Invalid hours_override value" }, 400);
        }
        patch.hours_override = hv;
      }
      if (body.customer_ui_mode !== undefined) {
        const mv = String(body.customer_ui_mode);
        if (!["v1", "v2"].includes(mv)) {
          return json({ error: "Invalid customer_ui_mode value" }, 400);
        }
        patch.customer_ui_mode = mv;
      }

      const { data: updated, error: uErr } = await admin
        .from("store_settings")
        .update(patch)
        .eq("id", 1)
        .select("*")
        .single();
      if (uErr || !updated) {
        return json({ error: uErr?.message || "Failed to update store settings" }, 500);
      }
      return json({ settings: updated });
    }

    // CUSTOMER: UPDATE PROFILE (Name, Phone & Email cleanly without JWT bloat or email rate limits)
    if (action === "update_customer_profile") {
      if (!callerUser) return json({ error: "Please sign in first." }, 401);

      const fullName = String(body.full_name || "").trim().slice(0, 80);
      const rawPhone = String(body.phone || "").trim();
      const newEmail = String(body.email || "").trim().toLowerCase();

      if (!fullName || fullName.length < 2) {
        return json({ error: "Please enter your full name." }, 400);
      }
      if (!isValidRealEmail(newEmail)) {
        return json({ error: "Please enter a valid email address." }, 400);
      }

      let normPhone: string | null = null;
      if (rawPhone) {
        normPhone = normalizeNepalPhone(rawPhone);
        if (!normPhone) {
          return json({ error: "Enter a valid 10-digit Nepal phone number (e.g. 98XXXXXXXX)." }, 400);
        }
      }

      const currentEmail = String(callerUser.email || "").trim().toLowerCase();
      const emailChanged = newEmail !== currentEmail;

      if (emailChanged) {
        const { data: existingProf } = await admin
          .from("profiles")
          .select("id")
          .ilike("email", newEmail)
          .neq("id", callerUser.id)
          .maybeSingle();
        if (existingProf?.id) {
          return json({ error: "This email address is already used by another account." }, 409);
        }
      }

      // Clean out any legacy base64 avatar_url from user_metadata so JWT stays tiny & fast
      const prevMeta = { ...(callerUser.user_metadata || {}) };
      if (typeof prevMeta.avatar_url === "string" && prevMeta.avatar_url.startsWith("data:")) {
        delete prevMeta.avatar_url;
      }
      const nextMeta = {
        ...prevMeta,
        full_name: fullName,
        phone: normPhone || "",
      };

      const authPayload: Record<string, unknown> = { user_metadata: nextMeta };
      if (emailChanged) {
        authPayload.email = newEmail;
        authPayload.email_confirm = true;
      }

      const { error: authUpErr } = await admin.auth.admin.updateUserById(callerUser.id, authPayload);
      if (authUpErr) {
        const msg = authUpErr.message.toLowerCase();
        if (msg.includes("already") || msg.includes("exists") || msg.includes("duplicate")) {
          return json({ error: "This email address is already registered to another account." }, 409);
        }
        return json({ error: authUpErr.message }, 400);
      }

      const { data: updatedProf, error: profErr } = await admin
        .from("profiles")
        .update({
          full_name: fullName,
          phone: normPhone,
          email: newEmail,
          updated_at: new Date().toISOString(),
        })
        .eq("id", callerUser.id)
        .select("*")
        .single();
      if (profErr) return json({ error: profErr.message }, 500);

      return json({ profile: updatedProf, email: newEmail, email_changed: emailChanged });
    }

    // AUTH: GENERATE NEXT 6->7->8+ DIGIT ORDER CODE (for Owner/Rider self-orders)
    if (action === "generate_order_code") {
      if (!callerUser) return json({ error: "Authentication required." }, 401);
      const orderCode = await generateUniqueOrderCode(admin);
      return json({ order_code: orderCode });
    }

    // SECURITY: CHECK ACTIVE HOLD STATUS (restores 2-minute hold even after Back / refresh)
    if (action === "check_login_hold") {
      const portal = String(body.portal || "customer").trim().toLowerCase();
      const email = String(body.email || "").trim().toLowerCase();
      const deviceId = String(body.device_id || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);

      const keys: string[] = [];
      if (portal === "pwchange" && callerUser?.email) {
        keys.push(`pwchange:${String(callerUser.email).trim().toLowerCase()}`);
      } else {
        if (email) keys.push(`login:${portal}:${email}`);
        if (deviceId) keys.push(`login_dev:${portal}:${deviceId}`);
      }

      if (keys.length === 0) return json({ locked: false, locked_until: null, remaining_seconds: 0 });

      const { data: rows } = await admin
        .from("login_rate_limits")
        .select("rate_key, locked_until")
        .in("rate_key", keys);

      const nowMs = Date.now();
      let maxLockMs = 0;
      let maxLockIso: string | null = null;
      const expiredKeys: string[] = [];
      for (const r of rows || []) {
        if (r?.locked_until) {
          const ms = new Date(r.locked_until).getTime();
          if (ms > nowMs) {
            if (ms > maxLockMs) {
              maxLockMs = ms;
              maxLockIso = r.locked_until;
            }
          } else {
            expiredKeys.push(r.rate_key);
          }
        }
      }
      if (expiredKeys.length > 0) {
        await admin.from("login_rate_limits").upsert(
          expiredKeys.map((k) => ({
            rate_key: k,
            failed_attempts: 0,
            locked_until: null,
            updated_at: new Date().toISOString(),
          }))
        );
      }
      if (maxLockMs > nowMs) {
        return json({
          locked: true,
          locked_until: maxLockIso,
          remaining_seconds: Math.ceil((maxLockMs - nowMs) / 1000),
        });
      }
      return json({ locked: false, locked_until: null, remaining_seconds: 0 });
    }

    // SECURITY: SERVER-ENFORCED PASSWORD LOGIN (5 wrong attempts -> 2-minute hold)
    if (action === "secure_password_login") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const portal = String(body.portal || "customer").trim().toLowerCase();
      const deviceId = String(body.device_id || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);

      if (!isValidRealEmail(email) || !password) {
        return json({ error: "Please enter a valid email address and password." }, 400);
      }

      const emailKey = `login:${portal}:${email}`;
      const devKey = deviceId ? `login_dev:${portal}:${deviceId}` : "";
      const checkKeys = [emailKey, devKey].filter(Boolean);

      const nowMs = Date.now();
      const { data: rateRows } = await admin
        .from("login_rate_limits")
        .select("rate_key, failed_attempts, locked_until")
        .in("rate_key", checkKeys);

      const rowByKey = new Map<string, { rate_key: string; failed_attempts: number; locked_until: string | null }>();
      for (const r of rateRows || []) rowByKey.set(r.rate_key, r);

      const expiredKeys: string[] = [];
      let emailLockMs = 0;
      let emailLockIso: string | null = null;
      let devLockMs = 0;
      let devLockIso: string | null = null;
      let emailFailed = 0;
      let devFailed = 0;

      const emailRow = rowByKey.get(emailKey);
      if (emailRow?.locked_until) {
        const ms = new Date(emailRow.locked_until).getTime();
        if (ms > nowMs) { emailLockMs = ms; emailLockIso = emailRow.locked_until; }
        else { expiredKeys.push(emailKey); }
      } else if (emailRow) {
        emailFailed = Number(emailRow.failed_attempts || 0);
      }

      const devRow = devKey ? rowByKey.get(devKey) : undefined;
      if (devRow?.locked_until) {
        const ms = new Date(devRow.locked_until).getTime();
        if (ms > nowMs) { devLockMs = ms; devLockIso = devRow.locked_until; }
        else { expiredKeys.push(devKey); }
      } else if (devRow) {
        devFailed = Number(devRow.failed_attempts || 0);
      }

      // Clean up any expired locks immediately
      if (expiredKeys.length > 0) {
        await admin.from("login_rate_limits").upsert(
          expiredKeys.map((k) => ({
            rate_key: k,
            failed_attempts: 0,
            locked_until: null,
            updated_at: new Date().toISOString(),
          }))
        );
      }

      // If either this account OR this device is in an active 2-minute hold, enforce the wait
      const activeLockMs = Math.max(emailLockMs, devLockMs);
      const activeLockIso = emailLockMs >= devLockMs ? emailLockIso : devLockIso;
      if (activeLockMs > nowMs && activeLockIso) {
        const remainingSec = Math.ceil((activeLockMs - nowMs) / 1000);
        return json(
          {
            error: `Too many failed attempts. Please try again in ${formatHoldDuration(remainingSec)}.`,
            locked: true,
            locked_until: activeLockIso,
            remaining_seconds: remainingSec,
            attempts_left: 0,
          },
          429
        );
      }

      const { data: signInData, error: signInErr } = await anon.auth.signInWithPassword({ email, password });

      if (signInErr || !signInData?.session) {
        const errMsgLower = String(signInErr?.message || "").toLowerCase();
        // Do not punish attempt counter for non-password issues like unconfirmed email or upstream rate limits
        if (errMsgLower.includes("email not confirmed")) {
          return json({ error: "Please confirm your email address before signing in." }, 401);
        }
        if (signInErr?.status === 429 || errMsgLower.includes("rate limit") || errMsgLower.includes("too many requests")) {
          return json({ error: "Too many requests right now. Please wait a moment and try again." }, 429);
        }

        const nextEmailFailed = emailFailed + 1;
        const nextDevFailed = devKey ? devFailed + 1 : 0;
        const hitLimit = nextEmailFailed >= MAX_PASSWORD_ATTEMPTS || (devKey && nextDevFailed >= MAX_PASSWORD_ATTEMPTS);
        const attemptsLeft = Math.max(
          0,
          Math.min(
            MAX_PASSWORD_ATTEMPTS - nextEmailFailed,
            devKey ? MAX_PASSWORD_ATTEMPTS - nextDevFailed : MAX_PASSWORD_ATTEMPTS
          )
        );

        const nowIso = new Date().toISOString();
        if (hitLimit) {
          const lockedUntilIso = new Date(nowMs + PASSWORD_HOLD_MS).toISOString();
          const upserts = [
            { rate_key: emailKey, failed_attempts: nextEmailFailed, locked_until: lockedUntilIso, updated_at: nowIso },
          ];
          if (devKey) {
            upserts.push({ rate_key: devKey, failed_attempts: nextDevFailed, locked_until: lockedUntilIso, updated_at: nowIso });
          }
          await admin.from("login_rate_limits").upsert(upserts);
          return json(
            {
              error: "Too many failed attempts. Please try again in 2m 00s.",
              locked: true,
              locked_until: lockedUntilIso,
              remaining_seconds: Math.floor(PASSWORD_HOLD_MS / 1000),
              attempts_left: 0,
              failed_attempts: Math.max(nextEmailFailed, nextDevFailed),
            },
            429
          );
        }

        const upserts = [
          { rate_key: emailKey, failed_attempts: nextEmailFailed, locked_until: null, updated_at: nowIso },
        ];
        if (devKey) {
          upserts.push({ rate_key: devKey, failed_attempts: nextDevFailed, locked_until: null, updated_at: nowIso });
        }
        await admin.from("login_rate_limits").upsert(upserts);

        return json(
          {
            error: `Incorrect email or password. ${attemptsLeft} attempt${attemptsLeft === 1 ? "" : "s"} remaining.`,
            locked: false,
            attempts_left: attemptsLeft,
            failed_attempts: Math.max(nextEmailFailed, nextDevFailed),
          },
          401
        );
      }

      // Login succeeded — reset failed attempts cleanly on both account & device
      const nowIso = new Date().toISOString();
      await admin.from("login_rate_limits").upsert(
        checkKeys.map((k) => ({
          rate_key: k,
          failed_attempts: 0,
          locked_until: null,
          updated_at: nowIso,
        }))
      );

      return json({
        session: {
          access_token: signInData.session.access_token,
          refresh_token: signInData.session.refresh_token,
        },
        user: signInData.user,
      });
    }

    // CUSTOMER: RELIABLE PASSWORD CHANGE (Verifies current password with 5-attempt / 2-min hold, updates cleanly)
    if (action === "change_customer_password") {
      if (!callerUser || !callerUser.email) {
        return json({ error: "Please sign in first." }, 401);
      }

      const currentPassword = String(body.current_password || "");
      const newPassword = String(body.new_password || "");
      if (!currentPassword) return json({ error: "Enter your current password." }, 400);
      if (newPassword.length < 6) return json({ error: "New password must be at least 6 characters." }, 400);
      if (newPassword === currentPassword) {
        return json({ error: "New password must be different from your current password." }, 400);
      }

      const email = String(callerUser.email).trim().toLowerCase();
      const rateKey = `pwchange:${email}`;
      const nowMs = Date.now();
      const { data: rateRow } = await admin
        .from("login_rate_limits")
        .select("failed_attempts, locked_until")
        .eq("rate_key", rateKey)
        .maybeSingle();

      let prevFailed = Number(rateRow?.failed_attempts || 0);
      if (rateRow?.locked_until) {
        const lockMs = new Date(rateRow.locked_until).getTime();
        if (lockMs > nowMs) {
          const remainingSec = Math.ceil((lockMs - nowMs) / 1000);
          return json(
            {
              error: `Too many failed attempts. Please try again in ${formatHoldDuration(remainingSec)}.`,
              locked: true,
              locked_until: rateRow.locked_until,
              remaining_seconds: remainingSec,
              attempts_left: 0,
            },
            429
          );
        } else {
          prevFailed = 0;
          await admin.from("login_rate_limits").upsert({
            rate_key: rateKey,
            failed_attempts: 0,
            locked_until: null,
            updated_at: new Date().toISOString(),
          });
        }
      }

      const { error: verifyErr } = await anon.auth.signInWithPassword({ email, password: currentPassword });
      if (verifyErr) {
        const nextFailed = prevFailed + 1;
        const attemptsLeft = Math.max(0, MAX_PASSWORD_ATTEMPTS - nextFailed);

        if (nextFailed >= MAX_PASSWORD_ATTEMPTS) {
          const lockedUntilIso = new Date(nowMs + PASSWORD_HOLD_MS).toISOString();
          await admin.from("login_rate_limits").upsert({
            rate_key: rateKey,
            failed_attempts: nextFailed,
            locked_until: lockedUntilIso,
            updated_at: new Date().toISOString(),
          });
          return json(
            {
              error: "Too many failed attempts. Please try again in 2m 00s.",
              locked: true,
              locked_until: lockedUntilIso,
              remaining_seconds: Math.floor(PASSWORD_HOLD_MS / 1000),
              attempts_left: 0,
            },
            429
          );
        }

        await admin.from("login_rate_limits").upsert({
          rate_key: rateKey,
          failed_attempts: nextFailed,
          locked_until: null,
          updated_at: new Date().toISOString(),
        });

        return json(
          {
            error: `Incorrect current password. ${attemptsLeft} attempt${attemptsLeft === 1 ? "" : "s"} remaining.`,
            locked: false,
            attempts_left: attemptsLeft,
          },
          401
        );
      }

      const { error: upErr } = await admin.auth.admin.updateUserById(callerUser.id, { password: newPassword });
      if (upErr) return json({ error: upErr.message }, 500);

      // Clear rate limits on success
      await admin.from("login_rate_limits").upsert({
        rate_key: rateKey,
        failed_attempts: 0,
        locked_until: null,
        updated_at: new Date().toISOString(),
      });

      const { data: freshSign } = await anon.auth.signInWithPassword({ email, password: newPassword });
      return json({
        success: true,
        session: freshSign?.session
          ? { access_token: freshSign.session.access_token, refresh_token: freshSign.session.refresh_token }
          : null,
      });
    }

    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Server error" }, 500);
  }
});
