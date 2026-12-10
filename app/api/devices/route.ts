import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import {
  isSyncDeviceName,
  isSyncSessionId,
  parseSyncDevicesResponse,
} from "@/lib/sync-protocol";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function getAuthenticatedClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!supabaseUrl || !publishableKey) {
    return { error: Response.json({ error: "Supabase device management is not configured." }, { status: 503 }) };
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
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) {
    return { error: Response.json({ error: "Sign in to manage synced devices." }, { status: 401 }) };
  }
  return { supabase };
}

async function readJson(request: Request): Promise<unknown | null> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function normalizeDevice(value: unknown) {
  if (!isObject(value)) return null;
  const devices = parseSyncDevicesResponse({
    devices: [{
      sessionId: value.session_id,
      deviceName: value.device_name,
      createdAt: value.created_at,
      lastSeenAt: value.last_seen_at,
      revokedAt: value.revoked_at,
      isCurrent: value.is_current,
    }],
  });
  return devices?.[0] ?? null;
}

function rpcErrorResponse(error: { code?: string; message?: string }, action: string) {
  if (error.code === "42501") {
    return Response.json({ error: error.message ?? "This device is not permitted to sync." }, { status: 403 });
  }
  if (error.code === "PGRST202" || error.code === "PGRST203" || error.code === "42883") {
    return Response.json({
      error: "The device-management RPC is unavailable. Apply 20261210143300_workout_sync_devices.sql after the earlier migrations, then reload the Supabase API schema cache.",
    }, { status: 503 });
  }
  console.error(`Could not ${action}:`, error);
  return Response.json({ error: `Could not ${action}. Verify the Supabase device-management migration is installed.` }, { status: 503 });
}

export async function GET() {
  const context = await getAuthenticatedClient();
  if (context.error) return context.error;

  const { data, error } = await context.supabase.rpc("list_workout_sync_devices");
  if (error) return rpcErrorResponse(error, "load synced devices");
  if (!Array.isArray(data)) {
    console.error("Supabase returned malformed synced-device data.");
    return Response.json({ error: "Device management returned invalid data." }, { status: 502 });
  }

  const devices = data.map(normalizeDevice);
  if (devices.some((device) => device === null)) {
    console.error("Supabase returned malformed synced-device data.");
    return Response.json({ error: "Device management returned invalid data." }, { status: 502 });
  }
  return Response.json({ devices });
}

export async function POST(request: Request) {
  const body = await readJson(request);
  if (!isObject(body) || !isSyncDeviceName(body.deviceName)) {
    return Response.json({ error: "Invalid device registration." }, { status: 400 });
  }

  const context = await getAuthenticatedClient();
  if (context.error) return context.error;

  const { data, error } = await context.supabase.rpc("register_workout_sync_device", {
    p_device_name: body.deviceName.trim(),
  });
  if (error) return rpcErrorResponse(error, "register this device");
  if (data !== true) return Response.json({ error: "This device cannot be registered for sync." }, { status: 403 });
  return Response.json({ registered: true });
}

export async function DELETE(request: Request) {
  const body = await readJson(request);
  if (!isObject(body) || !isSyncSessionId(body.sessionId)) {
    return Response.json({ error: "Invalid device session identifier." }, { status: 400 });
  }

  const context = await getAuthenticatedClient();
  if (context.error) return context.error;

  const { data, error } = await context.supabase.rpc("revoke_workout_sync_device", {
    p_session_id: body.sessionId,
  });
  if (error) return rpcErrorResponse(error, "revoke device sync access");
  if (data !== true) return Response.json({ error: "Device not found for this account." }, { status: 404 });
  return Response.json({ revoked: true });
}
