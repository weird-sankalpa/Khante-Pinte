# Khante Pinte — Production Online Delivery Web App (Supabase Backend)

Clean, flat, light/auto-dark, mobile-first late-night delivery web application for **Khante Pinte** (Open **9:00 PM – 3:00 AM Nepal Time**, Delivery Charge **Rs. 150**), powered by a live **Supabase** backend (Postgres + RLS + Realtime + Auth + Edge Functions) and **OpenStreetMap / Leaflet** real GPS maps.

## Separate Pages / Links
1. **Customer Website**: `index.html`
   - Real Supabase live menu & `Rs. 150` delivery fee
   - Real **Google OAuth** & real **Email OTP** sign-in / sign-up (zero fake accounts; hero Login button hides automatically once signed in)
   - Guest checkout supported without creating an account
   - Real **Leaflet + OpenStreetMap** GPS pin picker & address search + Additional Location Details
   - Nepali payments: **eSewa**, **Khalti**, **Nepali Mobile Banking / Fonepay**, **Cash on Delivery**
   - Live **Track Order** with real pinned map, Google Maps navigation link, and ability to set/update your own real location before dispatch
2. **Private Owner Portal**: `owner.html` *(no link from customer site)*
   - Real Google / Email OTP Owner login (one-time Owner Claim locks admin access to your real account)
   - Live Realtime orders, Rider assignment, Owner Self Order, Menu & Delivery Fee management, Store Hours override
   - **Create Rider with real Email & real Nepal Phone Number + real 6-digit OTP Verification**
3. **Private Rider Portal**: `rider.html` *(no link from customer site)*
   - Riders sign in with their registered real Gmail / Email OTP
   - View live assigned parcels, one-tap GPS navigation to customer's real pin, COD collection status, delivery updates, and Rider Self Order

## Supabase Configuration (Already Wired)
- Project URL: `https://edxvoeukhxcnrqqbfmaw.supabase.co`
- Edge Function: `khante-api` (live)
- Tables: `profiles`, `riders`, `menu_items`, `store_settings`, `orders`, `rider_phone_otps` (RLS enabled)

### One-Time Dashboard Settings (for Google OAuth & Optional Nepal SMS OTP)
1. **Enable Google Login**:
   - In Supabase Dashboard → **Authentication → Providers → Google**, enable Google and paste your Google Cloud OAuth Client ID & Secret.
   - Under **Authentication → URL Configuration → Redirect URLs**, add your site URLs (e.g. `http://localhost:8765/index.html`, `http://localhost:8765/owner.html`, `http://localhost:8765/rider.html`, plus your production domain when deployed).
2. **Optional Real Nepal Phone SMS OTP** *(Real Email OTP already works out of the box!)*:
   - In Supabase Dashboard → **Edge Functions → Secrets**, add either:
     - **Sparrow SMS (Nepal)**: `SPARROW_SMS_TOKEN` and `SPARROW_SMS_FROM`
     - **Twilio**: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`
