// ============================================================
// The App Review Index — submit-report Edge Function
// ------------------------------------------------------------
// The single write gateway. The frontend never writes to the
// table directly; it POSTs here. This function:
//   1. validates the payload
//   2. hashes the caller's IP (privacy-preserving)
//   3. enforces a limit of 3 inserts per IP per 24 hours
//   4. inserts the record using the service / secret key
//
// We talk to PostgREST directly with fetch instead of
// `@supabase/supabase-js` so the new `sb_secret_…` key format
// works regardless of client version.
//
// Deploy with:
//   supabase functions deploy submit-report --no-verify-jwt
// ============================================================

const DAILY_LIMIT = 3;
const HOUR_CEILING = 1440; // 60 days, matches the DB check constraint

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "content-type": "application/json" },
  });
}

// Irreversible hash of the IP. Enough to tell "same caller?" for rate
// limiting, without storing personal data.
async function hashIp(ip: string): Promise<string> {
  const data = new TextEncoder().encode(ip + ":app-review-index");
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

Deno.serve(async (req: Request) => {
  // CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  // ---- parse + validate payload ----------------------------------
  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const type = payload.type;
  const queueHours = Number(payload.queue_hours);
  const reviewHours = Number(payload.review_hours);
  const rejected = Number(payload.rejected ?? 0);
  const category =
    typeof payload.category === "string"
      ? payload.category.trim().slice(0, 40)
      : null;

  if (type !== "first" && type !== "update") {
    return json({ error: "Invalid submission type" }, 400);
  }
  if (!Number.isFinite(queueHours) || queueHours < 0 || queueHours > HOUR_CEILING) {
    return json({ error: "Queue time out of range" }, 400);
  }
  if (!Number.isFinite(reviewHours) || reviewHours < 0 || reviewHours > HOUR_CEILING) {
    return json({ error: "Review time out of range" }, 400);
  }
  if (queueHours + reviewHours <= 0) {
    return json({ error: "Total time must be greater than zero" }, 400);
  }
  if (![0, 1, 2].includes(rejected)) {
    return json({ error: "Invalid rejection value" }, 400);
  }

  // ---- env ----------------------------------------------------------
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SECRET_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!SUPABASE_URL || !SECRET_KEY) {
    console.error("Server misconfigured: missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY env.");
    return json({ error: "Server misconfigured" }, 500);
  }
  const restBase = `${SUPABASE_URL}/rest/v1`;
  const authHeaders = {
    apikey: SECRET_KEY,
    Authorization: `Bearer ${SECRET_KEY}`,
  };

  // ---- rate limit: 3 per IP per 24h ------------------------------
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    req.headers.get("cf-connecting-ip") ||
    "unknown";
  const ipHash = await hashIp(ip);

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const countUrl =
    `${restBase}/review_reports` +
    `?select=id` +
    `&ip_hash=eq.${encodeURIComponent(ipHash)}` +
    `&created_at=gte.${encodeURIComponent(since)}`;

  const countRes = await fetch(countUrl, {
    method: "GET",
    headers: {
      ...authHeaders,
      // Prefer: count=exact + HEAD-like behavior via Range
      Prefer: "count=exact",
      Range: "0-0",
    },
  });

  if (!countRes.ok && countRes.status !== 206) {
    // Log the upstream detail for the operator; return a generic message to the caller.
    const body = await countRes.text();
    console.error("rate limit lookup failed:", countRes.status, body);
    return json({ error: "Could not verify rate limit" }, 500);
  }

  // Content-Range header looks like: "0-0/3" or "*/3" or "*/0"
  const contentRange = countRes.headers.get("content-range") || "";
  const totalStr = contentRange.split("/")[1];
  const count = totalStr === "*" || !totalStr ? 0 : parseInt(totalStr, 10);

  if (count >= DAILY_LIMIT) {
    return json(
      { error: "Daily limit reached. Please come back tomorrow." },
      429,
    );
  }

  // ---- insert ----------------------------------------------------
  const insertRes = await fetch(`${restBase}/review_reports`, {
    method: "POST",
    headers: {
      ...authHeaders,
      "content-type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({
      type,
      queue_hours: queueHours,
      review_hours: reviewHours,
      rejected,
      category,
      ip_hash: ipHash,
    }),
  });

  if (!insertRes.ok) {
    // Log the upstream detail for the operator; return a generic message to the caller.
    const body = await insertRes.text();
    console.error("insert failed:", insertRes.status, body);
    return json({ error: "Could not save the report" }, 500);
  }

  return json({ ok: true }, 201);
});
