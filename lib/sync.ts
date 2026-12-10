import { db, type OutboxItem, type SyncConflict, type SyncConflictVersion } from "./db";
import { getSupabaseBrowserClient } from "./supabase/client";
import {
  parseSyncResponse,
  parseSyncDevicesResponse,
  isSyncSessionId,
  SYNC_PUSH_BATCH_SIZE,
  type SyncDevice,
  type SyncRequestItem,
  type SyncRecord,
  type SyncTableName,
} from "./sync-protocol";

const DEVICE_OWNER_KEY = "sync:owner";
const BOOTSTRAP_OWNER_KEY = "sync:bootstrap-owner";
const SYNC_SNAPSHOT_PREFIX = "sync:snapshot:";
const SYNC_CURSOR_PREFIX = "sync:cursor:";
const SYNC_BASELINE_CURSOR_PREFIX = "sync:baseline-cursor:";
const SYNC_STRATEGY_PREFIX = "sync:strategy:";
const SYNC_STRATEGY_VERSION = "2";
const SYNC_REVISION_PREFIX = "sync:revision:";

let running = false;
let rerunRequested = false;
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

function recordKey(table: SyncTableName, recordId: string) {
  return `${table}\u0000${recordId}`;
}

function conflictKey(table: SyncTableName, recordId: string) {
  return JSON.stringify([table, recordId]);
}

function revisionKey(table: SyncTableName, recordId: string) {
  return `${SYNC_REVISION_PREFIX}${conflictKey(table, recordId)}`;
}

function getSyncDeviceName() {
  const userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const platform = /iPhone|iPad|iPod/i.test(userAgent)
    ? "iOS"
    : /Android/i.test(userAgent)
      ? "Android"
      : /Mac OS/i.test(userAgent)
        ? "macOS"
        : /Windows/i.test(userAgent)
          ? "Windows"
          : /Linux/i.test(userAgent)
            ? "Linux"
            : "Web";
  return `Minifridge · ${platform}`;
}

async function readDeviceApiResponse(response: Response) {
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Device management returned invalid JSON (${response.status}).`);
  }
  if (!response.ok) {
    if (response.status === 401) {
      throw new Error("The server could not verify your sign-in. Sign out and sign in again, then retry.");
    }
    const message = typeof result === "object"
      && result !== null
      && "error" in result
      && typeof result.error === "string"
      ? result.error
      : `Device management failed (${response.status}).`;
    throw new Error(message);
  }
  return result;
}

export async function registerSyncDevice() {
  const response = await fetch("/api/devices", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deviceName: getSyncDeviceName() }),
  });
  const result = await readDeviceApiResponse(response);
  if (typeof result !== "object" || result === null || !("registered" in result) || result.registered !== true) {
    throw new Error("Device registration returned an invalid response.");
  }
}

export async function fetchSyncDevices(): Promise<SyncDevice[]> {
  const response = await fetch("/api/devices", { credentials: "same-origin" });
  const result = await readDeviceApiResponse(response);
  const devices = parseSyncDevicesResponse(result);
  if (!devices) throw new Error("Device management returned an invalid device list.");
  return devices;
}

export async function revokeSyncDevice(sessionId: string) {
  if (!isSyncSessionId(sessionId)) throw new Error("The selected device session is invalid.");
  const response = await fetch("/api/devices", {
    method: "DELETE",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId }),
  });
  const result = await readDeviceApiResponse(response);
  if (typeof result !== "object" || result === null || !("revoked" in result) || result.revoked !== true) {
    throw new Error("Device revocation returned an invalid response.");
  }
}

function valuesMatch(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left)
      && Array.isArray(right)
      && left.length === right.length
      && left.every((value, index) => valuesMatch(value, right[index]));
  }
  if (typeof left !== "object" || typeof right !== "object") return false;
  const leftObject = left as Record<string, unknown>;
  const rightObject = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObject).sort();
  const rightKeys = Object.keys(rightObject).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index]
      && valuesMatch(leftObject[key], rightObject[key]));
}

function sameVersion(left: SyncConflictVersion, right: SyncConflictVersion): boolean {
  return left.deleted === right.deleted && valuesMatch(left.payload, right.payload);
}

function mergeSyncRecords(records: SyncRecord[]) {
  const latest = new Map<string, SyncRecord>();
  for (const record of records) {
    const key = recordKey(record.table, record.recordId);
    const previous = latest.get(key);
    if (!previous || compareRevisions(record.revision, previous.revision) >= 0) latest.set(key, record);
  }
  return [...latest.values()].sort((a, b) => compareRevisions(a.revision, b.revision));
}

async function getLocalVersion(
  tableName: SyncTableName,
  recordId: string,
  pendingItems: OutboxItem[],
  fallback?: SyncConflictVersion,
): Promise<SyncConflictVersion> {
  const latestPending = pendingItems
    .filter((item) => item.table === tableName && item.recordId === recordId)
    .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0))[0];
  if (latestPending?.op === "delete") return { deleted: true, payload: null };

  if (latestPending?.op === "put"
    && latestPending.payload !== null
    && typeof latestPending.payload === "object"
    && !Array.isArray(latestPending.payload)) {
    return { deleted: false, payload: latestPending.payload as Record<string, unknown> };
  }
  const localRecord = await db.table(tableName).get(recordId);
  if (localRecord && typeof localRecord === "object" && !Array.isArray(localRecord)) {
    return { deleted: false, payload: localRecord as Record<string, unknown> };
  }
  return fallback ?? { deleted: true, payload: null };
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
    const strategy = await db.syncMetadata.get(`${SYNC_STRATEGY_PREFIX}${userId}`);
    const snapshotKey = `${SYNC_SNAPSHOT_PREFIX}${userId}`;
    const snapshotMarker = await db.syncMetadata.get(snapshotKey);
    if ((owner && owner.value !== userId) || (bootstrapOwner && bootstrapOwner.value !== userId)) {
      throw new Error("This device's workout data is linked to another account. Sign in with that account to sync; local data was not uploaded.");
    }
    if ((owner || bootstrapOwner) && strategy?.value === SYNC_STRATEGY_VERSION) return;
    if (snapshotMarker?.value === SYNC_STRATEGY_VERSION) return;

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
    const snapshotRecords = records
      .filter(({ table, record }) => !pending.has(`${table}\u0000${record.id}`))
      .map(({ table, record }) => ({
        table,
        recordId: record.id,
        op: "put" as const,
        payload: record,
        ts: record.updatedAt ?? Date.now(),
      }));

    if (snapshotRecords.length > 0) await db.outbox.bulkAdd(snapshotRecords);
    await db.syncMetadata.bulkPut([
      { key: BOOTSTRAP_OWNER_KEY, value: userId },
      { key: snapshotKey, value: SYNC_STRATEGY_VERSION },
    ]);
  });
}

async function postSyncBatch(items: SyncRequestItem[], cursor: string) {
  const response = await fetch("/api/sync", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items, cursor, deviceName: getSyncDeviceName() }),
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
  outboxItems: OutboxItem[],
  requestItems: SyncRequestItem[],
  records: SyncRecord[],
  pushResults: Array<SyncRecord & { accepted: boolean }>,
  baseline = false,
) {
  const sentSequenceNumbers: number[] = [];
  for (const item of outboxItems) {
    if (item.seq === undefined) throw new Error("A local sync item is missing its sequence number.");
    sentSequenceNumbers.push(item.seq);
  }

  const requestByKey = new Map(requestItems.map((item) => [recordKey(item.table, item.recordId), item]));
  const pushResultByKey = new Map(pushResults.map((item) => [recordKey(item.table, item.recordId), item]));
  const tables = [
    db.exercises,
    db.templates,
    db.templateExercises,
    db.sessions,
    db.sessionSets,
    db.outbox,
    db.syncMetadata,
    db.syncConflicts,
  ];

  await db.transaction("rw", tables, async () => {
    const owner = await db.syncMetadata.get(DEVICE_OWNER_KEY);
    const bootstrapOwner = await db.syncMetadata.get(BOOTSTRAP_OWNER_KEY);
    if ((owner && owner.value !== userId) || (bootstrapOwner && bootstrapOwner.value !== userId)) {
      throw new Error("This device's workout data is linked to another account. Sign in with that account to sync; local data was not uploaded.");
    }

    await db.outbox.bulkDelete(sentSequenceNumbers);
    const remainingOutbox = await db.outbox.toArray();
    const pendingKeys = new Set(remainingOutbox.map((item) => recordKey(item.table, item.recordId)));
    const allLocalChanges = [...remainingOutbox, ...outboxItems];

    for (const record of records) {
      const key = recordKey(record.table, record.recordId);
      const conflictId = conflictKey(record.table, record.recordId);
      const recordRevisionKey = revisionKey(record.table, record.recordId);
      const knownRevision = (await db.syncMetadata.get(recordRevisionKey))?.value ?? "0";
      if (compareRevisions(record.revision, knownRevision) < 0) continue;

      const existingConflict = await db.syncConflicts.get(conflictId);
      const pushResult = pushResultByKey.get(key);
      const requestItem = requestByKey.get(key);
      const requestBaseRevision = requestItem?.baseRevision ?? knownRevision;
      const comparisonRevision = pushResult?.accepted ? pushResult.revision : requestBaseRevision;
      const pendingForRecord = remainingOutbox.filter(
        (item) => item.table === record.table && item.recordId === record.recordId,
      );
      const hasPending = pendingForRecord.length > 0;
      const localVersion = await getLocalVersion(
        record.table,
        record.recordId,
        allLocalChanges,
        existingConflict?.local,
      );
      const serverVersion: SyncConflict["server"] = {
        deleted: record.deleted,
        payload: record.payload,
        revision: record.revision,
      };

      await db.syncMetadata.put({ key: recordRevisionKey, value: record.revision });

      if (existingConflict) {
        if (compareRevisions(record.revision, existingConflict.server.revision) > 0) {
          await db.syncConflicts.put({ ...existingConflict, server: serverVersion });
        }
        continue;
      }

      const versionsMatch = sameVersion(localVersion, serverVersion);
      const hasConflict = Boolean(pushResult && !pushResult.accepted)
        || (baseline && hasPending && !versionsMatch)
        || (hasPending && !baseline
          && compareRevisions(record.revision, comparisonRevision) > 0);

      if (baseline && hasPending && versionsMatch) {
        const matchingSequenceNumbers = pendingForRecord
          .map((item) => item.seq)
          .filter((seq): seq is number => seq !== undefined);
        if (matchingSequenceNumbers.length > 0) {
          await db.outbox.bulkDelete(matchingSequenceNumbers);
          pendingKeys.delete(key);
        }
        continue;
      }

      if (hasConflict) {
        await db.syncConflicts.put({
          key: conflictId,
          table: record.table,
          recordId: record.recordId,
          local: localVersion,
          server: serverVersion,
          detectedAt: Date.now(),
        });
        const conflictingSequenceNumbers = pendingForRecord
          .map((item) => item.seq)
          .filter((seq): seq is number => seq !== undefined);
        if (conflictingSequenceNumbers.length > 0) {
          await db.outbox.bulkDelete(conflictingSequenceNumbers);
          pendingKeys.delete(key);
        }
        continue;
      }

      if (pendingKeys.has(key)) continue;
      const table = db.table(record.table);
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

export async function resolveSyncConflict(
  tableName: SyncTableName,
  recordId: string,
  choice: "local" | "server",
) {
  const key = conflictKey(tableName, recordId);
  const table = db.table(tableName);
  const tables = [
    db.exercises,
    db.templates,
    db.templateExercises,
    db.sessions,
    db.sessionSets,
    db.outbox,
    db.syncMetadata,
    db.syncConflicts,
  ];

  await db.transaction("rw", tables, async () => {
    const conflict = await db.syncConflicts.get(key);
    if (!conflict) throw new Error("This sync conflict has already been resolved.");

    const queued = (await db.outbox.toArray())
      .filter((item) => item.table === tableName && item.recordId === recordId);
    const sequenceNumbers = queued
      .map((item) => item.seq)
      .filter((seq): seq is number => seq !== undefined);
    if (sequenceNumbers.length > 0) await db.outbox.bulkDelete(sequenceNumbers);

    if (choice === "server") {
      if (conflict.server.deleted) {
        await table.delete(recordId);
      } else {
        if (!conflict.server.payload || conflict.server.payload.id !== recordId) {
          throw new Error("The server version of this conflict is invalid.");
        }
        await table.put(conflict.server.payload);
      }
    } else {
      const local = await getLocalVersion(tableName, recordId, queued, conflict.local);
      if (local.deleted) {
        await table.delete(recordId);
        await db.outbox.add({
          table: tableName,
          recordId,
          op: "delete",
          ts: Date.now(),
        });
      } else {
        if (!local.payload || local.payload.id !== recordId) {
          throw new Error("The local version of this conflict is invalid.");
        }
        await table.put(local.payload);
        await db.outbox.add({
          table: tableName,
          recordId,
          op: "put",
          payload: local.payload,
          ts: Date.now(),
        });
      }
    }

    await db.syncMetadata.put({
      key: revisionKey(tableName, recordId),
      value: conflict.server.revision,
    });
    await db.syncConflicts.delete(key);
  });

  void flushOutbox();
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "An unexpected sync error occurred.";
}

async function verifyAccountSession(
  supabase: NonNullable<ReturnType<typeof getSupabaseBrowserClient>>,
  userId: string,
) {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) throw new Error(`Could not verify the active account: ${error.message}`);
  if (session?.user.id !== userId) {
    throw new Error("The signed-in account changed during sync. Sign in again to continue.");
  }
}

async function establishRevisionBaseline(
  supabase: NonNullable<ReturnType<typeof getSupabaseBrowserClient>>,
  userId: string,
) {
  const strategyKey = `${SYNC_STRATEGY_PREFIX}${userId}`;
  if ((await db.syncMetadata.get(strategyKey))?.value === SYNC_STRATEGY_VERSION) return true;

  const baselineCursorKey = `${SYNC_BASELINE_CURSOR_PREFIX}${userId}`;
  let cursor = (await db.syncMetadata.get(baselineCursorKey))?.value ?? "0";
  while (navigator.onLine) {
    const response = await postSyncBatch([], cursor);
    await verifyAccountSession(supabase, userId);

    const records = mergeSyncRecords([...response.pushResults, ...response.changes]);
    await applySyncResponse(
      userId,
      baselineCursorKey,
      response.nextCursor,
      [],
      [],
      records,
      response.pushResults,
      true,
    );
    cursor = response.nextCursor;

    if (!response.hasMore) {
      const currentCursor = (await db.syncMetadata.get(`${SYNC_CURSOR_PREFIX}${userId}`))?.value ?? "0";
      await db.syncMetadata.bulkPut([
        { key: `${SYNC_CURSOR_PREFIX}${userId}`, value: compareRevisions(cursor, currentCursor) > 0 ? cursor : currentCursor },
        { key: strategyKey, value: SYNC_STRATEGY_VERSION },
      ]);
      await db.syncMetadata.delete(baselineCursorKey);
      return true;
    }
  }
  return false;
}

export async function flushOutbox() {
  if (running) {
    rerunRequested = true;
    return;
  }
  if (typeof navigator === "undefined" || !navigator.onLine) return;
  running = true;

  try {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError) throw new Error(`Could not verify the account before syncing: ${authError.message}`);
    if (!user) return;

    await prepareInitialSync(user.id);
    await registerSyncDevice();
    if (!await establishRevisionBaseline(supabase, user.id)) return;

    const cursorKey = `${SYNC_CURSOR_PREFIX}${user.id}`;
    while (navigator.onLine) {
      const owner = await db.syncMetadata.get(DEVICE_OWNER_KEY);
      if (owner && owner.value !== user.id) {
        throw new Error("This device's workout data is linked to another account. Sign in with that account to sync; local data was not uploaded.");
      }

      const conflicts = await db.syncConflicts.toArray();
      const conflictedKeys = new Set(conflicts.map((item) => recordKey(item.table, item.recordId)));
      const queuedItems = await db.outbox.orderBy("seq").toArray();
      const outboxItems = queuedItems
        .filter((item) => !conflictedKeys.has(recordKey(item.table, item.recordId)))
        .slice(0, SYNC_PUSH_BATCH_SIZE);
      const latestByKey = new Map<string, OutboxItem>();
      for (const item of outboxItems) latestByKey.set(recordKey(item.table, item.recordId), item);
      const requestItems: SyncRequestItem[] = [];
      for (const item of latestByKey.values()) {
        requestItems.push({
          ...item,
          baseRevision: (await db.syncMetadata.get(revisionKey(item.table, item.recordId)))?.value ?? "0",
        });
      }

      const cursor = (await db.syncMetadata.get(cursorKey))?.value ?? "0";
      const response = await postSyncBatch(requestItems, cursor);
      await verifyAccountSession(supabase, user.id);

      const records = mergeSyncRecords([...response.pushResults, ...response.changes]);
      await applySyncResponse(
        user.id,
        cursorKey,
        response.nextCursor,
        outboxItems,
        requestItems,
        records,
        response.pushResults,
      );
      updateSyncError(null);

      const pendingConflicts = await db.syncConflicts.toArray();
      const pendingConflictKeys = new Set(pendingConflicts.map((item) => recordKey(item.table, item.recordId)));
      const pendingOutbox = await db.outbox.toArray();
      const hasSyncableOutbox = pendingOutbox.some(
        (item) => !pendingConflictKeys.has(recordKey(item.table, item.recordId)),
      );
      if (!response.hasMore && !hasSyncableOutbox) break;
    }
  } catch (error) {
    const message = errorMessage(error);
    console.warn("Sync will retry:", error);
    updateSyncError(message);
  } finally {
    running = false;
    if (rerunRequested) {
      rerunRequested = false;
      void flushOutbox();
    }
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
