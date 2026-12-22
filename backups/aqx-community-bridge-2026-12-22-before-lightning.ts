import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const TARGET_URL = "https://alygqabirvtmjhofhkqi.supabase.co";
const SOURCE_URL = "https://thqsmhdmqnqjcessjokz.supabase.co";
const SOURCE_PUBLISHABLE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRocXNtaGRtcW5xamNlc3Nqb2t6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTczNDczNjUsImV4cCI6MjExMjkyMzM2NX0.XjTaxIq-R0WrncMZnhkUtIkMJD5aFMxN9KKDcbXbF9o";
const IDENTITY_URL = "https://fkiokwwztbyztleeuwks.supabase.co";
const IDENTITY_PUBLISHABLE_KEY = "sb_publishable_4DCXObCqPUoNnI8ANOo8dA_nRAg0y5_";
const ENGINE = "AQX-COMMUNITY-BRIDGE-1.0.0";

function allowedOrigin(origin: string) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    return u.protocol === "https:" && (u.hostname === "alqurmanix.com" || u.hostname.endsWith(".alqurmanix.com")) && !u.port;
  } catch { return false; }
}
function headers(origin: string | null) {
  const allowed = origin && allowedOrigin(origin) ? origin : "https://id.alqurmanix.com";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-aqx-session, x-aqx-bridge-timestamp, x-aqx-bridge-signature",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  };
}
function reply(status: number, data: Record<string, unknown>, origin: string | null) {
  return new Response(JSON.stringify(data), { status, headers: headers(origin) });
}
async function sha256(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes)).map(x => x.toString(16).padStart(2, "0")).join("");
}
async function hmac(secret: string, value: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes)).map(x => x.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i=0;i<a.length;i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function verifyBridge(req: Request, rawBody: string, secret: string) {
  const timestamp = req.headers.get("x-aqx-bridge-timestamp") || "";
  const signature = req.headers.get("x-aqx-bridge-signature") || "";
  if (secret.length < 32 || timestamp.length < 10 || timestamp.length > 13 || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const numeric = Number(timestamp);
  const millis = timestamp.length === 13 ? numeric : numeric * 1000;
  if (!Number.isFinite(millis) || Math.abs(Date.now()-millis)>300000) return false;
  return safeEqual(await hmac(secret,timestamp+"."+rawBody),signature.toLowerCase());
}
async function sourceCall(body: Record<string, unknown>, secret: string) {
  const raw = JSON.stringify(body);
  const timestamp = String(Date.now());
  const signature = await hmac(secret,timestamp+"."+raw);
  const response = await fetch(SOURCE_URL + "/functions/v1/nexcode-code-community", {
    method:"POST",
    headers:{
      "Content-Type":"application/json",
      "apikey":SOURCE_PUBLISHABLE_KEY,
      "x-aqx-bridge-timestamp":timestamp,
      "x-aqx-bridge-signature":signature
    },
    body:raw,
    cache:"no-store"
  });
  const data = await response.json().catch(()=>null);
  return {ok:response.ok,data};
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response("ok",{headers:headers(origin)});
  if (req.method !== "POST") return reply(405,{error:"method_not_allowed"},origin);

  const declared = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > 8192) return reply(413,{error:"request_too_large"},origin);
  let rawBody = "";
  let input: Record<string, unknown>;
  try {
    rawBody = await req.text();
    if (rawBody.length > 8192) return reply(413,{error:"request_too_large"},origin);
    input = JSON.parse(rawBody);
  } catch {
    return reply(400,{error:"invalid_json"},origin);
  }

  const secret = Deno.env.get("AQX_COMMUNITY_BRIDGE_SECRET") || "";
  if (secret.length < 32) return reply(503,{error:"community_bridge_not_configured"},origin);

  if (input.action === "issue_code") {
    if (!await verifyBridge(req,rawBody,secret)) return reply(401,{error:"bridge_signature_invalid"},origin);
    const communityCode=String(input.community_code||"").trim().toLowerCase();
    const sourceGuestId=String(input.source_guest_id||"");
    const requestId=String(input.request_id||"");
    if (!/^[a-z0-9_-]{2,80}$/.test(communityCode) ||
        !/^[0-9a-f-]{36}$/i.test(requestId)) return reply(400,{error:"invalid_central_code_issue"},origin);
    const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
    if (!serviceKey) return reply(503,{error:"points_engine_not_configured"},origin);
    const db=createClient(TARGET_URL,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data:community,error:communityError}=await db.from("aqx_community_registry")
      .select("id,community_code,display_name,status,metadata").eq("community_code",communityCode).maybeSingle();
    if (communityError || !community) return reply(404,{error:"community_not_registered"},origin);
    if (community.status!=="active") return reply(503,{error:"community_not_active"},origin);
    if (communityCode!=="nexcode") return reply(400,{error:"community_issuer_not_configured"},origin);
    const mac=await hmac(secret,"aqx-community-code-v1:"+communityCode+":"+requestId);
    const codeBytes=new Uint8Array(mac.match(/../g)!.map(v=>parseInt(v,16)));
    const code="AQX-"+btoa(String.fromCharCode(...codeBytes)).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
    const codeHash=await sha256(code);
    const {error:insertError}=await db.from("aqx_community_issued_codes").insert({
      community_id:community.id,community_code:communityCode,source_guest_id:sourceGuestId,
      code_hash:codeHash,idempotency_key:requestId,owner_email:null,
      status:"issuing",expires_at:new Date(Date.now()+86400000).toISOString(),
      metadata:{issuer:"AQX Points",source_project:"thqsmhdmqnqjcessjokz"}
    });
    if (insertError && !String(insertError.code||"").startsWith("23")) {
      console.error("Central redemption code insert failed:",insertError.message);
      return reply(503,{error:"central_code_storage_failed"},origin);
    }
    const {data:existing,error:existingError}=await db.from("aqx_community_issued_codes")
      .select("id,source_guest_id,owner_email,status,points_amount,source_redemption_id,expires_at")
      .eq("community_id",community.id).eq("idempotency_key",requestId).maybeSingle();
    if (existingError || !existing || existing.source_guest_id!==sourceGuestId) {
      return reply(409,{error:"central_code_idempotency_conflict"},origin);
    }
    if (existing.status==="issued") {
      return reply(200,{success:true,code,points_amount:existing.points_amount,expires_at:existing.expires_at,issuer:"AQX Points",replayed:true,engine:ENGINE},origin);
    }
    if (existing.status==="consumed" || existing.status==="expired" || existing.status==="failed") {
      return reply(409,{error:"central_code_unavailable"},origin);
    }
    const issued=await sourceCall({action:"bridge_redemption_issue",guest_id:sourceGuestId,code_hash:codeHash,request_id:requestId},secret);
    if (!issued.ok || issued.data?.success!==true || issued.data?.result?.success!==true) {
      const result=issued.data?.result||{};
      if (issued.data?.success===false && result.reason) {
        await db.from("aqx_community_issued_codes").update({status:"failed"}).eq("id",existing.id);
      }
      return reply(issued.data?.success===false?409:503,{error:result.reason||issued.data?.error||"source_reservation_failed",result},origin);
    }
    const pointsAmount=Number(issued.data.result.points_spent);
    if (!Number.isSafeInteger(pointsAmount)||pointsAmount<10000) return reply(503,{error:"source_points_amount_invalid"},origin);
    const sourceRedemptionId=String(issued.data.result.redemption_id||"");
    if (!/^[0-9a-f-]{36}$/i.test(sourceRedemptionId)) return reply(503,{error:"source_redemption_reference_unavailable"},origin);
    const {error:updateError}=await db.from("aqx_community_issued_codes").update({
      source_redemption_id:sourceRedemptionId,points_amount:pointsAmount,status:"issued",
      expires_at:issued.data.result.expires_at||existing.expires_at
    }).eq("id",existing.id);
    if (updateError) return reply(503,{error:"central_code_finalize_failed"},origin);
    return reply(201,{success:true,code,points_amount:pointsAmount,expires_at:issued.data.result.expires_at||existing.expires_at,issuer:"AQX Points",replayed:false,engine:ENGINE},origin);
  }

  if (input.action === "community_status") {
    if (!await verifyBridge(req,rawBody,secret)) return reply(401,{error:"bridge_signature_invalid"},origin);
    const communityCode=String(input.community_code||"");
    if (!/^[a-z0-9_-]{2,80}$/i.test(communityCode)) return reply(400,{error:"invalid_community_code"},origin);
    const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
    if (!serviceKey) return reply(503,{error:"points_engine_not_configured"},origin);
    const db=createClient(TARGET_URL,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data,error}=await db.rpc("aqx_community_bridge_status",{p_community_code:communityCode});
    if (error) return reply(404,{error:"community_not_registered"},origin);
    return reply(200,{success:true,...data,engine:ENGINE},origin);
  }

  if (input.action === "guest_link_status") {
    if (!await verifyBridge(req,rawBody,secret)) return reply(401,{error:"bridge_signature_invalid"},origin);
    const communityCode=String(input.community_code||"");
    const sourceGuestId=String(input.source_guest_id||"");
    if (!/^[a-z0-9_-]{2,80}$/i.test(communityCode) || !/^[0-9a-f-]{36}$/i.test(sourceGuestId)) {
      return reply(400,{error:"invalid_guest_link_status"},origin);
    }
    const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
    if (!serviceKey) return reply(503,{error:"points_engine_not_configured"},origin);
    const db=createClient(TARGET_URL,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data,error}=await db.rpc("aqx_community_guest_link_status",{
      p_community_code:communityCode,p_source_guest_id:sourceGuestId
    });
    if (error) return reply(404,{error:"community_guest_link_status_unavailable"},origin);
    return reply(200,{success:true,...data,engine:ENGINE},origin);
  }

  if (input.action === "automatic_transfer") {
    if (!await verifyBridge(req,rawBody,secret)) return reply(401,{error:"bridge_signature_invalid"},origin);
    const communityCode = String(input.community_code || "");
    const sourceTransferId = String(input.source_transfer_id || "");
    const sourceGuestId = String(input.source_guest_id || "");
    const pointsAmount = Number(input.points_amount);
    if (!/^[a-z0-9_-]{2,80}$/i.test(communityCode) ||
        !/^[0-9a-f-]{36}$/i.test(sourceTransferId) ||
        !/^[0-9a-f-]{36}$/i.test(sourceGuestId) ||
        !Number.isSafeInteger(pointsAmount) || pointsAmount < 10000) {
      return reply(400,{error:"invalid_automatic_transfer"},origin);
    }
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!serviceKey) return reply(503,{error:"points_engine_not_configured"},origin);
    const db = createClient(TARGET_URL,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data,error} = await db.rpc("aqx_community_apply_external_transfer",{
      p_community_code:communityCode,
      p_source_transfer_id:sourceTransferId,
      p_source_guest_id:sourceGuestId,
      p_points_amount:pointsAmount,
      p_transfer_kind:"automatic",
      p_identity_subject:null,
      p_metadata:{source:"nexcode_edge_bridge",source_project:"thqsmhdmqnqjcessjokz"}
    });
    if (error) {
      console.error("AQX automatic community transfer failed:",error.message);
      return reply(409,{success:false,error:"automatic_transfer_rejected"},origin);
    }
    return reply(200,{
      success:true,
      transfer_id:data.transfer_id,
      destination_account_id:data.destination_account_id,
      points_credited:data.credits,
      replayed:data.replayed===true,
      engine:ENGINE
    },origin);
  }

  if (input.action !== "redeem_code" && input.action !== "preview_code") return reply(400,{error:"unknown_action"},origin);
  if (!allowedOrigin(origin || "")) return reply(403,{error:"origin_not_allowed"},origin);

  const auth = req.headers.get("authorization") || "";
  const accessToken = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!accessToken) return reply(401,{error:"aqx_identity_session_required"},origin);
  const code = String(input.code || "").trim();
  if (!/^AQX-[A-Za-z0-9_-]{43}$/.test(code)) return reply(400,{error:"invalid_redemption_code"},origin);

  let identityUser: Record<string, unknown> | null = null;
  try {
    const response = await fetch(IDENTITY_URL + "/auth/v1/user",{
      headers:{apikey:IDENTITY_PUBLISHABLE_KEY,Authorization:"Bearer "+accessToken},
      cache:"no-store"
    });
    if (response.ok) identityUser = await response.json();
  } catch { identityUser = null; }
  const userId = String(identityUser?.id || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return reply(401,{error:"aqx_identity_session_invalid"},origin);
  }
  if (identityUser?.banned_until && Date.parse(String(identityUser.banned_until)) > Date.now()) {
    return reply(403,{error:"aqx_identity_account_unavailable"},origin);
  }

  // Require the existing AQX normal session as well as the Supabase Auth JWT.
  // Restricted sessions and browser-supplied email addresses are never accepted.
  const aqxSessionToken = req.headers.get("x-aqx-session") || "";
  if (aqxSessionToken.length < 30 || aqxSessionToken.length > 100) {
    return reply(401,{error:"aqx_normal_session_required"},origin);
  }
  let aqxSessionValid = false;
  try {
    const sessionResponse = await fetch(IDENTITY_URL + "/functions/v1/aqx-identity/v1/session/check",{
      method:"POST",
      headers:{
        apikey:IDENTITY_PUBLISHABLE_KEY,
        Authorization:"Bearer "+accessToken,
        "x-aqx-session":aqxSessionToken,
        "Content-Type":"application/json",
        Accept:"application/json"
      },
      body:"{}",
      cache:"no-store"
    });
    const sessionData = await sessionResponse.json().catch(()=>null);
    aqxSessionValid = sessionResponse.ok && sessionData?.valid === true;
  } catch {
    aqxSessionValid = false;
  }
  if (!aqxSessionValid) return reply(401,{error:"aqx_normal_session_invalid"},origin);

  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!serviceKey) return reply(503,{error:"points_engine_not_configured"},origin);
  const db = createClient(TARGET_URL,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const codeHash = await sha256(code);
  if (input.action === "preview_code") {
    const {data:issuedCode,error:previewError}=await db.from("aqx_community_issued_codes")
      .select("community_code,points_amount,status,expires_at")
      .eq("code_hash",codeHash).maybeSingle();
    if (previewError || !issuedCode || issuedCode.status!=="issued" ||
        !Number.isSafeInteger(Number(issuedCode.points_amount)) ||
        (issuedCode.expires_at && Date.parse(issuedCode.expires_at)<=Date.now())) {
      return reply(404,{error:"redemption_code_not_found_or_unavailable"},origin);
    }
    const {data:community}=await db.from("aqx_community_registry")
      .select("display_name").eq("community_code",issuedCode.community_code).maybeSingle();
    return reply(200,{
      success:true,preview:true,points_amount:Number(issuedCode.points_amount),
      source_name:String(community?.display_name||issuedCode.community_code),
      expires_at:issuedCode.expires_at,engine:ENGINE
    },origin);
  }
  const {data:centralCode,error:centralCodeError}=await db.from("aqx_community_issued_codes")
    .select("id,community_code,source_guest_id,source_redemption_id,points_amount,status")
    .eq("code_hash",codeHash).maybeSingle();
  if (centralCodeError || !centralCode || centralCode.community_code!=="nexcode" ||
      !["issued","processing"].includes(centralCode.status) ||
      !centralCode.source_redemption_id) return reply(404,{error:"redemption_code_not_found_or_unavailable"},origin);
  const lookedUp = await sourceCall({action:"bridge_redemption_lookup",code_hash:codeHash},secret);
  if (!lookedUp.ok || lookedUp.data?.success !== true || !lookedUp.data?.redemption) {
    return reply(404,{error:"redemption_code_not_found_or_unavailable"},origin);
  }
  const redemption = lookedUp.data.redemption;
  const redemptionId = String(redemption.redemption_id || "");
  const sourceGuestId = String(redemption.guest_id || "");
  const pointsAmount = Number(redemption.points_amount);
  if (!/^[0-9a-f-]{36}$/i.test(redemptionId) ||
      !/^[0-9a-f-]{36}$/i.test(sourceGuestId) ||
      !Number.isSafeInteger(pointsAmount) || pointsAmount < 10000 ||
      redemptionId !== String(centralCode.source_redemption_id) ||
      sourceGuestId !== String(centralCode.source_guest_id) ||
      pointsAmount !== Number(centralCode.points_amount)) {
    return reply(409,{error:"central_source_redemption_mismatch"},origin);
  }

  const {data:transfer,error:transferError} = await db.rpc("aqx_community_apply_external_transfer",{
    p_community_code:"nexcode",
    p_source_transfer_id:redemptionId,
    p_source_guest_id:sourceGuestId,
    p_points_amount:pointsAmount,
    p_transfer_kind:"initial_code",
    p_identity_subject:userId,
    p_metadata:{source:"nexcode_redemption_code",source_redemption_id:redemptionId,source_email_reference:"not_used_for_identity"}
  });
  if (transferError) {
    const reason = String(transferError.message || "");
    console.error("AQX initial community redemption failed:",reason);
    const errorCode = reason.includes("community_not_active")
      ? "community_not_active"
      : "redemption_could_not_be_completed";
    return reply(409,{error:errorCode},origin);
  }

  const finalized = await sourceCall({
    action:"bridge_redemption_finalize",
    redemption_id:redemptionId,
    destination_account_id:transfer.destination_account_id,
    target_transfer_id:transfer.transfer_id
  },secret);
  if (finalized.ok && finalized.data?.success===true) {
    await db.from("aqx_community_issued_codes").update({status:"consumed",consumed_at:new Date().toISOString()}).eq("id",centralCode.id);
  } else {
    await db.from("aqx_community_issued_codes").update({status:"processing"}).eq("id",centralCode.id);
  }
  return reply(200,{
    success:true,
    points_credited:transfer.credits,
    destination_account_id:transfer.destination_account_id,
    transfer_id:transfer.transfer_id,
    replayed:transfer.replayed===true,
    source_finalize_pending:!finalized.ok || finalized.data?.success!==true,
    engine:ENGINE
  },origin);
});
