// Edge Function: khante-reset  (deployed with verify_jwt = false)
// Forgot-password by Email OR Nepal phone number, using a 6-digit email OTP.
//   action "request_reset": { identifier }                          -> sends OTP only if the account exists
//   action "verify_reset":  { identifier, token, new_password }     -> checks OTP, sets the new password, returns a session
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
function isEmail(v: string) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); }
function normalizeNepalPhone(raw: string): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("977") && digits.length === 13) return `+${digits}`;
  if (digits.length === 10 && (digits.startsWith("98") || digits.startsWith("97") || digits.startsWith("96"))) return `+977${digits}`;
  return "";
}
function maskEmail(email: string) {
  const [u, d] = email.split("@");
  return `${u.slice(0, 1)}${"*".repeat(Math.max(2, Math.min(5, u.length - 1)))}@${d}`;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { autoRefreshToken: false, persistSession: false } });
  const anon = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { autoRefreshToken: false, persistSession: false } });

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, 400); }

  const action = String(body.action || "");
  const identifier = String(body.identifier || "").trim();
  if (!identifier) return json({ error: "Enter your email or phone number." }, 400);

  async function resolveEmail(): Promise<{ email: string; error?: string }> {
    if (identifier.includes("@")) {
      const e = identifier.toLowerCase();
      if (!isEmail(e)) return { email: "", error: "Enter a valid email address." };
      return { email: e };
    }
    const norm = normalizeNepalPhone(identifier);
    if (!norm) return { email: "", error: "Enter a valid email or 10-digit Nepal phone number." };
    const local10 = norm.replace(/^\+977/, "");
    const { data } = await admin.from("profiles").select("email, phone").in("phone", [norm, local10, `977${local10}`]).not("email", "is", null).limit(1);
    const email = data && data[0] && data[0].email ? String(data[0].email).toLowerCase() : "";
    if (!email) return { email: "", error: "No account is registered with this phone number." };
    return { email };
  }

  try {
    const r = await resolveEmail();
    if (r.error) return json({ error: r.error }, r.error.startsWith("No account") ? 404 : 400);
    const email = r.email;

    if (action === "request_reset") {
      const { error } = await anon.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
      if (error) {
        const m = String(error.message || "").toLowerCase();
        if (m.includes("signups not allowed") || m.includes("not found") || m.includes("otp_disabled") || (error as { code?: string }).code === "otp_disabled") {
          return json({ error: "No account is registered with this email." }, 404);
        }
        if (m.includes("rate limit") || m.includes("security purposes")) {
          return json({ error: "Too many requests. Please wait a minute and try again." }, 429);
        }
        return json({ error: error.message || "Could not send OTP." }, 400);
      }
      return json({ sent: true, masked_email: maskEmail(email) });
    }

    if (action === "verify_reset") {
      const token = String(body.token || "").trim();
      const newPassword = String(body.new_password || "");
      if (token.length < 6) return json({ error: "Enter the 6-digit OTP from your email." }, 400);
      if (newPassword.length < 6) return json({ error: "Password must be at least 6 characters." }, 400);

      const { data, error } = await anon.auth.verifyOtp({ email, token, type: "email" });
      if (error || !data?.user) return json({ error: "Invalid or expired OTP. Please request a new one." }, 400);

      const { error: upErr } = await admin.auth.admin.updateUserById(data.user.id, { password: newPassword });
      if (upErr) return json({ error: upErr.message }, 400);

      return json({
        success: true,
        session: data.session ? { access_token: data.session.access_token, refresh_token: data.session.refresh_token } : null,
      });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Server error" }, 500);
  }
});
