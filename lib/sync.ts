import { db, type OutboxItem } from "./db";
import { getSupabaseBrowserClient } from "./supabase/client";
import {
  parseSyncResponse,
  SYNC_PUSH_BATCH_SIZE,
  type SyncRecord,
} from "./sync-protocol";

const DEVICE_OWNER_KEY = "sync:owner";
const BOOTSTRAP_OWNER_KEY = "sync:bootstrap-owner";
const SYNC_CURSOR_PREFIX = "sync:cursor:";

let running = false;
let lastSyncError: string | null = null;
const syncErrorListeners = new Set<() => void>();

function updateSyncError(error: string | null) {
  lastSyncError = error;
  for (const listener of syncErrorListeners) listener();
}

export function getSyncError() {
  return lastSyncError;
}

export function subscribeToSyncErrors(listener: () => void) {
  syncErrorListeners.add(listener);
  return () => {
    syncErrorListeners.delete(listener);
  };
}

function compareRevisions(left: string, right: string) {
  const normalizedLeft = left.replace(/^0+(?=\d)/, "");
  const normalizedRight = right.replace(/^0+(?=\d)/, "");
  if (normalizedLeft.length !== normalizedRight.length) {
    return normalizedLeft.length - normalizedRight.length;
  }
  return normalizedLeft === normalizedRight ? 0 : normalizedLeft < normalizedRight ? -1 : 1;
}

function mergeSyncRecords(records: SyncRecord[]) {
  const latest = new Map<string, SyncRecord>();
  for (const record of records) {
    const key = `${record.table}\u0000${record.recordId}`;
    const previous = latest.get(key);
    if (!previous || compareRevisions(record.revision, previous.revision) >= 0) latest.set(key, record);
  }
  return [...latest.values()].sort((a, b) => compareRevisions(a.revision, b.revision));
}

async function prepareInitialSync(userId: string) {
  const tables = [
    db.exercises,
    db.templates,
    db.templateExercises,
    db.sessions,
    db.sessionSets,
    db.outbox,
    db.syncMetadata,
  ];

  await db.transaction("rw", tables, async () => {
    const owner = await db.syncMetadata.get(DEVICE_OWNER_KEY);
    const bootstrapOwner = await db.syncMetadata.get(BOOTSTRAP_OWNER_KEY);
    if ((owner && owner.value !== userId) || (bootstrapOwner && bootstrapOwner.value !== userId)) {
      throw new Error("This device's workout data is linked to another account. Sign in with that account to sync; local data was not uploaded.");
    }
    if (owner || bootstrapOwner) return;

    const pending = new Set(
      (await db.outbox.toArray()).map((item) => `${item.table}\u0000${item.recordId}`),
    );
    const records: Array<{ table: OutboxItem["table"]; record: { id: string; updatedAt?: number } }> = [
      ...(await db.templates.toArray()).map((record) => ({ table: "templates" as const, record })),
      ...(await db.templateExercises.toArray()).map((record) => ({ table: "templateExercises" as const, record })),
      ...(await db.sessions.toArray()).map((record) => ({ table: "sessions" as const, record })),
      ...(await db.sessionSets.toArray()).map((record) => ({ table: "sessionSets" as const, record })),
      ...(await db.exercises.toArray())
        .filter((record) => (record.updatedAt ?? 0) > 0)
        .map((record) => ({ table: "exercises" as const, record })),
    ];
    const snapshot = records
      .filter(({ table, record }) => !pending.has(`${table}\u0000${record.id}`))
      .map(({ table, record }) => ({
        table,
        recordId: record.id,
        op: "put" as const,
        payload: record,
        ts: record.updatedAt ?? Date.now(),
      }));

    if (snapshot.length > 0) await db.outbox.bulkAdd(snapshot);
    await db.syncMetadata.put({ key: BOOTSTRAP_OWNER_KEY, value: userId });
  });
}

async function postSyncBatch(items: OutboxItem[], cursor: string) {
  const response = await fetch("/api/sync", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items, cursor }),
  });

  let responseJson: unknown;
  try {
    responseJson = await response.json();
  } catch {
    throw new Error(`Sync returned invalid JSON (${response.status}).`);
  }

  if (!response.ok) {
    const message = typeof responseJson === "object"
      && responseJson !== null
      && "error" in responseJson
      && typeof responseJson.error === "string"
      ? responseJson.error
      : `Sync failed (${response.status}).`;
    throw new Error(message);
  }

  const result = parseSyncResponse(responseJson);
  if (!result) throw new Error("Sync returned an invalid response.");
  if (result.pushResults.length !== items.length) {
    throw new Error("Sync did not return a result for every uploaded change.");
  }
  if (compareRevisions(result.nextCursor, cursor) < 0) {
    throw new Error("Sync returned a cursor older than the local cursor.");
  }
  if (result.hasMore && compareRevisions(result.nextCursor, cursor) <= 0) {
    throw new Error("Sync pagination did not advance its cursor.");
  }
  if (result.accepted > items.length) throw new Error("Sync accepted more changes than were sent.");
  return result;
}

async function applySyncResponse(
  userId: string,
  cursorKey: string,
  responseCursor: string,
  items: OutboxItem[],
  records: SyncRecord[],
) {
  const sentSequenceNumbers: number[] = [];
  for (const item of items) {
    if (item.seq === undefined) throw new Error("A local sync item is missing its sequence number.");
    sentSequenceNumbers.push(item.seq);
  }

  const tables = [
    db.exercises,
    db.templates,
    db.templateExercises,
    db.sessions,
    db.sessionSets,
    db.outbox,
    db.syncMetadata,
  ];

  await db.transaction("rw", tables, async () => {
    const owner = await db.syncMetadata.get(DEVICE_OWNER_KEY);
    const bootstrapOwner = await db.syncMetadata.get(BOOTSTRAP_OWNER_KEY);
    if ((owner && owner.value !== userId) || (bootstrapOwner && bootstrapOwner.value !== userId)) {
      throw new Error("This device's workout data is linked to another account. Sign in with that account to sync; local data was not uploaded.");
    }

    await db.outbox.bulkDelete(sentSequenceNumbers);
    const remainingOutbox = await db.outbox.toArray();
    const pendingKeys = new Set(remainingOutbox.map((item) => `${item.table}\u0000${item.recordId}`));

    for (const record of records) {
      const key = `${record.table}\u0000${record.recordId}`;
      if (pendingKeys.has(key)) continue;

      const table = db.table(record.table);
      const local = await table.get(record.recordId) as { updatedAt?: unknown } | undefined;
      const localUpdatedAt = typeof local?.updatedAt === "number" ? local.updatedAt : Number.NEGATIVE_INFINITY;
      if (localUpdatedAt > Number(record.clientUpdatedAt)) continue;

      if (record.deleted) {
        await table.delete(record.recordId);
      } else {
        if (!record.payload || record.payload.id !== record.recordId) {
          throw new Error(`Server returned an invalid ${record.table} record.`);
        }
        await table.put(record.payload);
      }
    }

    await db.syncMetadata.bulkPut([
      { key: DEVICE_OWNER_KEY, value: userId },
      { key: cursorKey, value: responseCursor },
    ]);
    await db.syncMetadata.delete(BOOTSTRAP_OWNER_KEY);
  });
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "An unexpected sync error occurred.";
}

export async function flushOutbox() {
  if (running || typeof navigator === "undefined" || !navigator.onLine) return;
  running = true;

  try {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError) throw new Error(`Could not verify the account before syncing: ${authError.message}`);
    if (!user) return;

    await prepareInitialSync(user.id);
    const cursorKey = `${SYNC_CURSOR_PREFIX}${user.id}`;
    while (navigator.onLine) {
      const owner = await db.syncMetadata.get(DEVICE_OWNER_KEY);
      if (owner && owner.value !== user.id) {
        throw new Error("This device's workout data is linked to another account. Sign in with that account to sync; local data was not uploaded.");
      }

      const items = await db.outbox.orderBy("seq").limit(SYNC_PUSH_BATCH_SIZE).toArray();
      const cursor = (await db.syncMetadata.get(cursorKey))?.value ?? "0";
      const response = await postSyncBatch(items, cursor);
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw new Error(`Could not verify the active account: ${sessionError.message}`);
      if (session?.user.id !== user.id) {
        throw new Error("The signed-in account changed during sync. Sign in again to continue.");
      }

      const records = mergeSyncRecords([...response.pushResults, ...response.changes]);
      await applySyncResponse(user.id, cursorKey, response.nextCursor, items, records);
      updateSyncError(null);

      if (!response.hasMore && await db.outbox.count() === 0) break;
    }
  } catch (error) {
    const message = errorMessage(error);
    console.warn("Sync will retry:", error);
    updateSyncError(message);
  } finally {
    running = false;
  }
}

// Sync after authentication, initial load, reconnect, and returning to the app.
export function startSync() {
  const onVisible = () => document.visibilityState === "visible" && void flushOutbox();
  const onOnline = () => void flushOutbox();
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisible);

  let authSubscription: { unsubscribe: () => void } | undefined;
  try {
    const supabase = getSupabaseBrowserClient();
    if (supabase) {
      const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
        if (session) window.setTimeout(() => void flushOutbox(), 0);
        else if (event === "SIGNED_OUT") updateSyncError(null);
      });
      authSubscription = subscription;
    }
  } catch (error) {
    updateSyncError(errorMessage(error));
  }

  void flushOutbox();
  return () => {
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onVisible);
    authSubscription?.unsubscribe();
  };
}
