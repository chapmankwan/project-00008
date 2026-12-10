import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import {
  isSyncRequestItem,
  isSyncDeviceName,
  isSyncTableName,
  SYNC_PULL_PAGE_SIZE,
  SYNC_PUSH_BATCH_SIZE,
  type SyncRecord,
  type SyncRequestItem,
  type SyncPushResult,
} from "@/lib/sync-protocol";

const MAX_REQUEST_BYTES = 1_048_576;
type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseDecimal(value: unknown): string | null {
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  return null;
}

function parseRpcRecord(value: unknown): SyncRecord | null {
  if (!isObject(value)
    || !isSyncTableName(value.table_name)
    || typeof value.record_id !== "string"
    || value.record_id.length === 0
    || value.record_id.length > 200
    || typeof value.deleted !== "boolean") {
    return null;
  }

  const clientUpdatedAt = parseDecimal(value.client_updated_at);
  const revision = parseDecimal(value.revision);
  if (clientUpdatedAt === null || revision === null) return null;

  const payload = value.payload;
  let normalizedPayload: Record<string, unknown> | null;
  if (value.deleted) {
    if (payload !== null) return null;
    normalizedPayload = null;
  } else {
    if (!isObject(payload) || payload.id !== value.record_id) return null;
    normalizedPayload = payload;
  }

  return {
    table: value.table_name,
    recordId: value.record_id,
    payload: normalizedPayload,
    deleted: value.deleted,
    clientUpdatedAt,
    revision,
  };
}

function parsePushRpcRecord(value: unknown): SyncPushResult | null {
  if (!isObject(value) || typeof value.accepted !== "boolean") return null;
  const record = parseRpcRecord(value);
  return record ? { ...record, accepted: value.accepted } : null;
}

function parseRequestBody(value: unknown): {
  items: SyncRequestItem[];
  cursor: string;
  deviceName: string;
} | null {
  if (!isObject(value)
    || !Array.isArray(value.items)
    || value.items.length > SYNC_PUSH_BATCH_SIZE
    || !value.items.every(isSyncRequestItem)
    || !isSyncDeviceName(value.deviceName)) {
    return null;
  }

  const cursor = value.cursor === undefined ? "0" : value.cursor;
  if (typeof cursor !== "string" || !/^\d+$/.test(cursor)) return null;
  return {
    items: value.items,
    cursor,
    deviceName: value.deviceName,
  };
}

export async function POST(request: Request) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!supabaseUrl || !publishableKey) {
    return Response.json({ error: "Supabase sync is not configured on the server." }, { status: 503 });
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    return Response.json({ error: "Sync request is too large." }, { status: 413 });
  }

  let requestJson: unknown;
  try {
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_REQUEST_BYTES) {
      return Response.json({ error: "Sync request is too large." }, { status: 413 });
    }
    requestJson = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const body = parseRequestBody(requestJson);
  if (!body) {
    return Response.json({ error: "Invalid sync request." }, { status: 400 });
  }

  const cookieStore = await cookies();
  const supabase = createServerClient(supabaseUrl, publishableKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
      },
    },
  });

  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    return Response.json({ error: "Sign in to sync workout data." }, { status: 401 });
  }

  const { data: registration, error: registrationError } = await supabase.rpc("register_workout_sync_device", {
    p_device_name: body.deviceName.trim(),
  });
  if (registrationError || registration !== true) {
    if (registrationError?.code === "42501") {
      return Response.json({ error: registrationError.message }, { status: 403 });
    }
    console.error("Could not register the syncing device:", registrationError);
    return Response.json({
      error: "The device-management RPC is unavailable. Apply 20261210143300_workout_sync_devices.sql after the earlier migrations, then reload the Supabase API schema cache.",
    }, { status: 503 });
  }

  const { data: pushData, error: pushError } = await supabase.rpc("push_workout_changes", {
    p_items: body.items,
  });
  if (pushError || !Array.isArray(pushData)) {
    if (pushError?.code === "42501") {
      return Response.json({ error: pushError.message }, { status: 403 });
    }
    console.error("Could not push workout sync changes:", pushError);
    return Response.json({
      error: "Could not save workout changes. Verify that the Supabase sync migration is installed.",
    }, { status: 503 });
  }

  const pushResults = pushData.map(parsePushRpcRecord);
  if (pushResults.some((result) => result === null)) {
    console.error("Supabase returned malformed workout push results.");
    return Response.json({ error: "Sync returned invalid push data." }, { status: 502 });
  }

  const { data: pullData, error: pullError } = await supabase.rpc("pull_workout_changes", {
    p_after_revision: body.cursor,
    p_limit: SYNC_PULL_PAGE_SIZE,
  });
  if (pullError || !Array.isArray(pullData)) {
    if (pullError?.code === "42501") {
      return Response.json({ error: pullError.message }, { status: 403 });
    }
    console.error("Could not pull workout sync changes:", pullError);
    return Response.json({ error: "Could not retrieve workout changes. Sync will retry." }, { status: 503 });
  }

  const changes = pullData.map(parseRpcRecord);
  if (changes.some((change) => change === null)) {
    console.error("Supabase returned malformed workout pull changes.");
    return Response.json({ error: "Sync returned invalid change data." }, { status: 502 });
  }

  const normalizedPushResults = pushResults.filter((result): result is SyncPushResult => result !== null);
  const normalizedChanges = changes.filter((change): change is SyncRecord => change !== null);
  const nextCursor = normalizedChanges.at(-1)?.revision ?? body.cursor;

  return Response.json({
    accepted: normalizedPushResults.filter((result) => result.accepted).length,
    pushResults: normalizedPushResults,
    changes: normalizedChanges,
    nextCursor,
    hasMore: normalizedChanges.length === SYNC_PULL_PAGE_SIZE,
  });
}
