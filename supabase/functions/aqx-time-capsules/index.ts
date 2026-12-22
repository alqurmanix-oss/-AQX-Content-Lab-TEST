import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-aqx-guest-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

    let userId: string | null = null;
    const auth = req.headers.get("Authorization") || "";
    if (auth.startsWith("Bearer ")) {
      const { data, error } = await admin.auth.getUser(auth.slice(7));
      if (!error && data.user) userId = data.user.id;
    }

    let guestHash: string | null = null;
    if (!userId) {
      const guestToken = req.headers.get("x-aqx-guest-token") || "";
      if (guestToken.length < 32 || guestToken.length > 200) return json({ error: "owner_auth_required" }, 401);
      guestHash = await sha256(guestToken);
    }

    const ownerFilter = userId
      ? { owner_user_id: userId, guest_owner_hash: null }
      : { owner_user_id: null, guest_owner_hash: guestHash };
    const scopeOwner = (query: any) => userId
      ? query.eq("owner_user_id", userId).is("guest_owner_hash", null)
      : query.is("owner_user_id", null).eq("guest_owner_hash", guestHash);

    if (req.method === "GET") {
      const { data, error } = await scopeOwner(admin.from("aqx_time_capsules")
        .select("id,message,opens_at,created_at,opened_at"))
        .is("opened_at", null)
        .order("opens_at", { ascending: true })
        .limit(100);
      if (error) throw error;
      return json({ items: data || [] });
    }

    if (req.method === "POST") {
      const body = await req.json();
      if (body.action === "create") {
        const message = String(body.message || "").trim();
        const opensAt = new Date(body.opens_at);
        if (!message || message.length > 10000 || !Number.isFinite(opensAt.getTime()) || opensAt.getTime() <= Date.now()) {
          return json({ error: "invalid_capsule" }, 400);
        }
        const { data, error } = await admin.from("aqx_time_capsules")
          .insert({ ...ownerFilter, message, opens_at: opensAt.toISOString() })
          .select("id,message,opens_at,created_at,opened_at")
          .single();
        if (error) throw error;
        return json({ item: data }, 201);
      }

      if (body.action === "open") {
        const id = String(body.id || "");
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "invalid_id" }, 400);
        const { data, error } = await scopeOwner(admin.from("aqx_time_capsules")
          .update({ opened_at: new Date().toISOString() }))
          .eq("id", id)
          .is("opened_at", null)
          .lte("opens_at", new Date().toISOString())
          .select("id,message,opens_at,created_at,opened_at")
          .maybeSingle();
        if (error) throw error;
        if (!data) return json({ error: "not_due_or_already_opened" }, 409);
        return json({ item: data });
      }
      return json({ error: "unknown_action" }, 400);
    }

    return json({ error: "method_not_allowed" }, 405);
  } catch (error) {
    console.error("aqx-time-capsules", error);
    return json({ error: "server_error" }, 500);
  }
});
