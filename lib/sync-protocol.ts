export const SYNC_TABLES = [
    "exercises",
    "templates",
    "templateExercises",
    "sessions",
    "sessionSets",
] as const;
export const SYNC_PUSH_BATCH_SIZE = 200;
export const SYNC_PULL_PAGE_SIZE = 500;

export type SyncTableName = typeof SYNC_TABLES[number];
export type SyncRequestItem = {
    seq?: number;
    table: SyncTableName;
    recordId: string;
    op: "put" | "delete";
    payload?: unknown;
    ts: number;
    baseRevision: string;
};

export type SyncRecord = {
    table: SyncTableName;
    recordId: string;
    payload: Record<string, unknown> | null;
    deleted: boolean;
    clientUpdatedAt: string;
    revision: string;
};

export type SyncPushResult = SyncRecord & { accepted: boolean };
export type SyncResponse = {
    accepted: number;
    pushResults: SyncPushResult[];
    changes: SyncRecord[];
    nextCursor: string;
    hasMore: boolean;
};
const syncTableNames: ReadonlySet<string> = new Set(SYNC_TABLES);

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDecimalString(value: unknown): value is string {
    return typeof value === "string" && /^\d+$/.test(value);
}

function isBaseRevision(value: unknown): value is string {
    return isDecimalString(value)
        && value.length <= 19
        && (value.length < 19 || value <= "9223372036854775807");
}

export function isSyncTableName(value: unknown): value is SyncTableName {
    return typeof value === "string" && syncTableNames.has(value);
}

export function isSyncRequestItem(value: unknown): value is SyncRequestItem {
    if (!isObject(value)
        || !isSyncTableName(value.table)
        || typeof value.recordId !== "string"
        || value.recordId.length === 0
        || value.recordId.length > 200
        || typeof value.ts !== "number"
        || !Number.isSafeInteger(value.ts)
        || value.ts < 0
        || !isBaseRevision(value.baseRevision)
        || (value.op !== "put" && value.op !== "delete")) {
        return false;
    }

    if (value.seq !== undefined
        && (typeof value.seq !== "number" || !Number.isSafeInteger(value.seq) || value.seq < 1)) return false;
    if (value.op === "delete") return true;

    return isObject(value.payload) && value.payload.id === value.recordId;
}

function isSyncRecord(value: unknown): value is SyncRecord {
    if (!isObject(value)
        || !isSyncTableName(value.table)
        || typeof value.recordId !== "string"
        || value.recordId.length === 0
        || value.recordId.length > 200
        || typeof value.deleted !== "boolean"
        || !isDecimalString(value.clientUpdatedAt)
        || !Number.isSafeInteger(Number(value.clientUpdatedAt))
        || !isDecimalString(value.revision)) {
        return false;
    }

    return value.deleted
        ? value.payload === null
        : isObject(value.payload) && value.payload.id === value.recordId;
}

export function parseSyncResponse(value: unknown): SyncResponse | null {
    if (!isObject(value)
        || !Array.isArray(value.pushResults)
        || !Array.isArray(value.changes)
        || !isDecimalString(value.nextCursor)
        || typeof value.hasMore !== "boolean"
        || typeof value.accepted !== "number"
        || !Number.isSafeInteger(value.accepted)
        || value.accepted < 0) {
        return null;
    }

    const pushResults: SyncPushResult[] = [];
    for (const item of value.pushResults) {
        if (!isSyncRecord(item) || !("accepted" in item) || typeof item.accepted !== "boolean") return null;
        pushResults.push({ ...item, accepted: item.accepted });
    }

    const changes: SyncRecord[] = [];
    for (const item of value.changes) {
        if (!isSyncRecord(item)) return null;
        changes.push(item);
    }
    if (value.accepted !== pushResults.filter((item) => item.accepted).length) return null;

    return {
        accepted: value.accepted,
        pushResults,
        changes,
        nextCursor: value.nextCursor,
        hasMore: value.hasMore,
    };
}
