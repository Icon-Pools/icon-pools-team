// ============================================================================
// Icon Pools Team app: receipt-photo server function (Supabase Edge Function)
// Stores receipt photos (private "receipts" bucket) and plan pages (private "plans"
// bucket), and hands out short-lived links to view them. Every request carries the
// person's app sign-in; the database functions in sql/11_receipts.sql and
// sql/12_plans.sql decide what they may do.
//
// UPDATING: open receipt-photo in Supabase > Edge Functions, replace all of index.ts
// with this file, and Deploy. "Verify JWT" stays off.
//
// SETUP (once): Supabase > Edge Functions > Deploy a new function > "Via Editor".
//   Name it exactly: receipt-photo. Paste this whole file, Deploy.
//   Then open the function's Details and turn OFF "Verify JWT" (the app signs in its
//   own way, the same as notify-announcement), and Save.
// ============================================================================
import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } });
const BUCKET = "receipts";
const PLANS = "plans";
const PATH = /^[0-9a-f-]{36}\.jpg$/;
const MAX_BYTES = 4 * 1024 * 1024;     // the app shrinks photos to well under this

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "POST only" }, 405);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply({ error: "Bad request" }, 400); }
  const token = String(body.token ?? "");
  try {
    if (body.action === "upload") {
      // photo as base64 JPEG; the database checks who may upload
      const b64 = String(body.image ?? "");
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      if (bytes.length < 1000 || bytes.length > MAX_BYTES) return reply({ error: "That photo is too small or too large." }, 400);
      if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return reply({ error: "That isn't a JPEG photo." }, 400);
      const path = crypto.randomUUID() + ".jpg";
      const up = await db.storage.from(BUCKET).upload(path, bytes, { contentType: "image/jpeg", upsert: false });
      if (up.error) return reply({ error: "Couldn't store the photo: " + up.error.message }, 500);
      const r = await db.rpc("receipt_create", { p_token: token, p_path: path, p_note: body.note ?? null, p_bulk: !!body.bulk });
      if (r.error) { await db.storage.from(BUCKET).remove([path]); return reply({ error: r.error.message }, 400); }
      return reply(r.data);
    }
    if (body.action === "urls") {
      // short-lived links to view photos (Owners and Administrators)
      const ok = await db.rpc("receipt_can_view", { p_token: token });
      if (ok.error) return reply({ error: ok.error.message }, 403);
      const paths = (Array.isArray(body.paths) ? body.paths : []).map(String).filter((p) => PATH.test(p)).slice(0, 100);
      if (!paths.length) return reply({ urls: {} });
      const s = await db.storage.from(BUCKET).createSignedUrls(paths, 3600);
      if (s.error) return reply({ error: s.error.message }, 500);
      const urls: Record<string, string> = {};
      for (const x of s.data ?? []) if (x.path && x.signedUrl) urls[x.path] = x.signedUrl;
      return reply({ urls });
    }
    if (body.action === "delete") {
      // the Tonya step's Delete: the record and the photo, for good
      const r = await db.rpc("receipt_delete", { p_token: token, p_id: String(body.id ?? "") });
      if (r.error) return reply({ error: r.error.message }, 400);
      const path = (r.data as { photo_path?: string })?.photo_path;
      if (path && PATH.test(path)) await db.storage.from(BUCKET).remove([path]);
      return reply({ ok: true });
    }
    if (body.action === "plan_upload") {
      // one plan page as base64 JPEG (Owners and Administrators)
      const b64 = String(body.image ?? "");
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      if (bytes.length < 1000 || bytes.length > MAX_BYTES) return reply({ error: "That page is too small or too large." }, 400);
      if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return reply({ error: "That isn't a JPEG image." }, 400);
      const path = crypto.randomUUID() + ".jpg";
      const up = await db.storage.from(PLANS).upload(path, bytes, { contentType: "image/jpeg", upsert: false });
      if (up.error) return reply({ error: "Couldn't store the page: " + up.error.message }, 500);
      const r = await db.rpc("plan_create", { p_token: token, p_job_id: String(body.job_id ?? ""), p_path: path,
        p_title: body.title ?? null, p_source_name: body.source_name ?? null });
      if (r.error) { await db.storage.from(PLANS).remove([path]); return reply({ error: r.error.message }, 400); }
      return reply(r.data);
    }
    if (body.action === "plan_urls") {
      // short-lived links to view plan pages (crew, Office Staff, Owners, Administrators)
      const ok = await db.rpc("plan_can_view", { p_token: token });
      if (ok.error) return reply({ error: ok.error.message }, 403);
      const paths = (Array.isArray(body.paths) ? body.paths : []).map(String).filter((p) => PATH.test(p)).slice(0, 100);
      if (!paths.length) return reply({ urls: {} });
      const s = await db.storage.from(PLANS).createSignedUrls(paths, 3600);
      if (s.error) return reply({ error: s.error.message }, 500);
      const urls: Record<string, string> = {};
      for (const x of s.data ?? []) if (x.path && x.signedUrl) urls[x.path] = x.signedUrl;
      return reply({ urls });
    }
    if (body.action === "plan_delete") {
      const r = await db.rpc("plan_delete", { p_token: token, p_id: String(body.id ?? "") });
      if (r.error) return reply({ error: r.error.message }, 400);
      const path = (r.data as { photo_path?: string })?.photo_path;
      if (path && PATH.test(path)) await db.storage.from(PLANS).remove([path]);
      return reply({ ok: true });
    }
    return reply({ error: "Unknown action" }, 400);
  } catch (e) {
    return reply({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
