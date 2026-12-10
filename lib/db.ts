import Dexie, { type EntityTable } from "dexie";
import exerciseCatalog from "./exercises.json";
import type { SetType } from "./set-types";
import type { SyncTableName } from "./sync-protocol";

export type TableName = SyncTableName;
type Rec = { id: string } & Record<string, unknown>;
export type SyncMetadata = { key: string; value: string };

export type ExerciseType = "strength" | "cardio";
export type Exercise = {
  id: string;
  name: string;
  muscle: string;
  type?: ExerciseType;
  machineType?: string;
  updatedAt?: number;
};
export type Template = { id: string; name: string; updatedAt: number };
export type TemplateTargetSet = {
  weight: number;
  reps: number;
  durationMinutes?: number;
  distanceMiles?: number;
  machineType?: string;
  setType?: SetType;
};
// Template entries store planned strength sets or cardio activities; legacy scalar fields remain readable.
export type TemplateExercise = {
  id: string;
  templateId: string;
  exerciseId: string;
  position: number;
  targetSets?: TemplateTargetSet[];
  sets?: number;
  reps?: number;
  updatedAt: number;
};
// A session is one logged workout, started from a template. Name is copied so history survives template edits or deletion.
export type Session = {
  id: string;
  templateId: string;
  name: string;
  startedAt: number;
  status?: "active" | "completed";
  finishedAt?: number;
  durationSeconds?: number;
  totalVolume?: number;
  recordsBroken?: number;
  updatedAt: number;
};
export type SessionSet = {
  id: string;
  sessionId: string;
  exerciseId: string;
  position: number;
  setNumber: number;
  weight: number;
  reps: number;
  durationMinutes?: number;
  distanceMiles?: number;
  machineType?: string;
  done: boolean;
  setType?: SetType;
  updatedAt: number;
};
export type OutboxItem = { seq?: number; table: TableName; recordId: string; op: "put" | "delete"; payload?: unknown; ts: number };
export type SyncConflictVersion = {
  deleted: boolean;
  payload: Record<string, unknown> | null;
};
export type SyncConflict = {
  key: string;
  table: TableName;
  recordId: string;
  local: SyncConflictVersion;
  server: {
    deleted: boolean;
    payload: Record<string, unknown> | null;
    revision: string;
  };
  detectedAt: number;
};

class WorkoutDB extends Dexie {
  exercises!: EntityTable<Exercise, "id">;
  templates!: EntityTable<Template, "id">;
  templateExercises!: EntityTable<TemplateExercise, "id">;
  sessions!: EntityTable<Session, "id">;
  sessionSets!: EntityTable<SessionSet, "id">;
  outbox!: EntityTable<OutboxItem, "seq">;
  syncMetadata!: EntityTable<SyncMetadata, "key">;
  syncConflicts!: EntityTable<SyncConflict, "key">;

  constructor() {
    super("workout-pwa");
    this.version(1).stores({
      exercises: "id, name", templates: "id", templateExercises: "id, templateId", outbox: "++seq",
    });
    this.version(2).stores({
      exercises: "id, name", templates: "id", templateExercises: "id, templateId", outbox: "++seq",
      sessions: "id, startedAt", sessionSets: "id, sessionId, exerciseId",
    });
    this.version(3).stores({
      exercises: "id, name", templates: "id, name", templateExercises: "id, templateId", outbox: "++seq",
      sessions: "id, startedAt", sessionSets: "id, sessionId, exerciseId",
    });
    this.version(4).stores({
      exercises: "id, name", templates: "id, name", templateExercises: "id, templateId", outbox: "++seq",
      sessions: "id, startedAt", sessionSets: "id, sessionId, exerciseId", syncMetadata: "key",
    });
    this.version(5).stores({
      exercises: "id, name", templates: "id, name", templateExercises: "id, templateId", outbox: "++seq",
      sessions: "id, startedAt", sessionSets: "id, sessionId, exerciseId", syncMetadata: "key",
      syncConflicts: "key",
    });
  }
}

export const db = new WorkoutDB();

interface ExerciseCatalogEntry {
  id: string;
  name: string;
  variation: string | null;
  description: string;
  primary_muscles: string[];
  secondary_muscles: string[];
  equipment: string;
}

type ExerciseCatalog = Record<ExerciseType, ExerciseCatalogEntry[]>;
const catalog: ExerciseCatalog = exerciseCatalog;

// Every write also enqueues outbox items, atomically, so nothing is lost offline.
export async function putMany(table: TableName, records: Rec[]) {
  const ts = Date.now();
  const recs = records.map((r) => ({ ...r, updatedAt: ts }));
  const t = db.table(table);
  await db.transaction("rw", t, db.outbox, async () => {
    await t.bulkPut(recs);
    await db.outbox.bulkAdd(recs.map((r) => ({ table, recordId: r.id, op: "put" as const, payload: r, ts })));
  });
}

export const put = (table: TableName, record: Rec) => putMany(table, [record]);

// Read-modify-write inside one transaction, so a stale in-memory object can never overwrite newer fields.
export async function patch(table: TableName, id: string, changes: Record<string, unknown>) {
  const t = db.table(table);
  await db.transaction("rw", t, db.outbox, async () => {
    const cur = await t.get(id);
    if (!cur) return;
    const rec = { ...cur, ...changes, updatedAt: Date.now() };
    await t.put(rec);
    await db.outbox.add({ table, recordId: id, op: "put", payload: rec, ts: rec.updatedAt });
  });
}

export async function remove(table: TableName, id: string) {
  const t = db.table(table);
  await db.transaction("rw", t, db.outbox, async () => {
    await t.delete(id);
    await db.outbox.add({ table, recordId: id, op: "delete", ts: Date.now() });
  });
}

export async function removeExerciseFromSession(sessionId: string, position: number) {
  await db.transaction("rw", [db.sessions, db.sessionSets, db.outbox], async () => {
    const session = await db.sessions.get(sessionId);
    if (!session || session.status === "completed") return;

    const exerciseSets = (await db.sessionSets.where("sessionId").equals(sessionId).toArray())
      .filter((set) => set.position === position);
    if (exerciseSets.length === 0) return;

    const timestamp = Date.now();
    await db.sessionSets.bulkDelete(exerciseSets.map((set) => set.id));
    await db.outbox.bulkAdd(exerciseSets.map((set) => ({
      table: "sessionSets" as const,
      recordId: set.id,
      op: "delete" as const,
      ts: timestamp,
    })));
  });
}

export async function replaceSessionExercise(
  sessionId: string,
  position: number,
  previousExerciseId: string,
  nextExerciseId: string,
  updateTemplate: boolean,
) {
  await db.transaction("rw", [db.exercises, db.sessions, db.sessionSets, db.templateExercises, db.outbox], async () => {
    const session = await db.sessions.get(sessionId);
    if (!session || session.status === "completed" || previousExerciseId === nextExerciseId) return;

    const previousExercise = await db.exercises.get(previousExerciseId);
    const nextExercise = await db.exercises.get(nextExerciseId);
    const isTypeChange = (previousExercise?.type === "cardio") !== (nextExercise?.type === "cardio");
    const timestamp = Date.now();
    const exerciseSets = (await db.sessionSets.where("sessionId").equals(sessionId).toArray())
      .filter((set) => set.position === position && set.exerciseId === previousExerciseId);
    if (exerciseSets.length === 0) return;

    const updatedSets: SessionSet[] = exerciseSets.map((set) => {
      const base = {
        ...set,
        exerciseId: nextExerciseId,
        machineType: nextExercise?.machineType,
        done: false,
        updatedAt: timestamp,
      };
      if (!isTypeChange) return base;
      if (nextExercise?.type === "cardio") {
        return { ...base, weight: 0, reps: 0, durationMinutes: 0, distanceMiles: 0 };
      }

      const strengthSet = { ...base };
      delete strengthSet.durationMinutes;
      delete strengthSet.distanceMiles;
      return { ...strengthSet, weight: 0, reps: 10 };
    });
    await db.sessionSets.bulkPut(updatedSets);
    await db.outbox.bulkAdd(updatedSets.map((set) => ({
      table: "sessionSets" as const,
      recordId: set.id,
      op: "put" as const,
      payload: set,
      ts: timestamp,
    })));

    if (updateTemplate && session.templateId) {
      const templateEntry = (await db.templateExercises.where("templateId").equals(session.templateId).toArray())
        .find((entry) => entry.position === position && entry.exerciseId === previousExerciseId);
      if (templateEntry) {
        const updatedEntry: TemplateExercise = {
          ...templateEntry,
          exerciseId: nextExerciseId,
          updatedAt: timestamp,
        };
        await db.templateExercises.put(updatedEntry);
        await db.outbox.add({
          table: "templateExercises",
          recordId: updatedEntry.id,
          op: "put",
          payload: updatedEntry,
          ts: timestamp,
        });
      }
    }
  });
}

export async function addSessionSet(sessionId: string, exerciseId: string, position: number): Promise<void> {
  await db.transaction("rw", [db.exercises, db.sessions, db.sessionSets, db.outbox], async () => {
    const session = await db.sessions.get(sessionId);
    if (!session || session.status === "completed") return;

    const exercise = await db.exercises.get(exerciseId);
    const isCardio = exercise?.type === "cardio";
    const group = (await db.sessionSets.where("sessionId").equals(sessionId).toArray())
      .filter((set) => set.position === position)
      .sort((a, b) => a.setNumber - b.setNumber);
    const last = group[group.length - 1];
    if (!last) return;

    const timestamp = Date.now();
    const setNumber = Math.max(...group.map((set) => set.setNumber)) + 1;
    const nextSet: SessionSet = {
      id: crypto.randomUUID(),
      sessionId,
      exerciseId,
      position,
      setNumber,
      machineType: exercise?.machineType,
      weight: isCardio ? 0 : last.weight,
      reps: isCardio ? 0 : last.reps,
      ...(isCardio && {
        durationMinutes: last.durationMinutes,
        distanceMiles: last.distanceMiles,
      }),
      done: false,
      setType: "normal",
      updatedAt: timestamp,
    };
    await db.sessionSets.add(nextSet);
    await db.outbox.add({
      table: "sessionSets",
      recordId: nextSet.id,
      op: "put",
      payload: nextSet,
      ts: timestamp,
    });
  });
}

export async function deleteSessionSet(sessionId: string, position: number, setId: string): Promise<void> {
  await db.transaction("rw", [db.sessions, db.sessionSets, db.outbox], async () => {
    const session = await db.sessions.get(sessionId);
    if (!session || session.status === "completed") return;

    const set = await db.sessionSets.get(setId);
    if (!set || set.sessionId !== sessionId) return;

    const timestamp = Date.now();
    const remaining = (await db.sessionSets.where("sessionId").equals(sessionId).toArray())
      .filter((item) => item.position === position && item.id !== setId)
      .sort((a, b) => a.setNumber - b.setNumber);

    await db.sessionSets.delete(setId);
    await db.outbox.add({
      table: "sessionSets",
      recordId: setId,
      op: "delete",
      ts: timestamp,
    });

    for (const [index, item] of remaining.entries()) {
      if (item.setNumber === index + 1) continue;
      const updated = { ...item, setNumber: index + 1, updatedAt: timestamp };
      await db.sessionSets.put(updated);
      await db.outbox.add({
        table: "sessionSets",
        recordId: updated.id,
        op: "put",
        payload: updated,
        ts: timestamp,
      });
    }
  });
}

export async function addExerciseToSession(sessionId: string, exerciseId: string, updateTemplate: boolean) {
  await db.transaction("rw", [db.exercises, db.sessions, db.sessionSets, db.templateExercises, db.outbox], async () => {
    const session = await db.sessions.get(sessionId);
    if (!session || session.status === "completed") return;

    const exercise = await db.exercises.get(exerciseId);
    const isCardio = exercise?.type === "cardio";
    const sessionSets = await db.sessionSets.where("sessionId").equals(sessionId).toArray();
    const position = Math.max(-1, ...sessionSets.map((set) => set.position)) + 1;
    const last = (await lastSets(exerciseId, exercise?.machineType, session.startedAt)).at(-1);
    const timestamp = Date.now();
    const newSet: SessionSet = {
      id: crypto.randomUUID(),
      sessionId,
      exerciseId,
      position,
      setNumber: 1,
      machineType: exercise?.machineType,
      weight: isCardio ? 0 : last?.weight ?? 0,
      reps: isCardio ? 0 : last?.reps ?? 10,
      ...(isCardio && { durationMinutes: last?.durationMinutes ?? 0, distanceMiles: last?.distanceMiles ?? 0 }),
      done: false,
      setType: "normal",
      updatedAt: timestamp,
    };
    await db.sessionSets.add(newSet);
    await db.outbox.add({ table: "sessionSets", recordId: newSet.id, op: "put", payload: newSet, ts: timestamp });

    if (updateTemplate && session.templateId) {
      const entries = await db.templateExercises.where("templateId").equals(session.templateId).toArray();
      if (!entries.some((entry) => entry.exerciseId === exerciseId)) {
        const templateEntry: TemplateExercise = {
          id: crypto.randomUUID(),
          templateId: session.templateId,
          exerciseId,
          position: Math.max(-1, ...entries.map((entry) => entry.position)) + 1,
          targetSets: [{
            weight: isCardio ? 0 : last?.weight ?? 0,
            reps: isCardio ? 0 : last?.reps ?? 10,
            machineType: exercise?.machineType,
            ...(isCardio && { durationMinutes: last?.durationMinutes ?? 0, distanceMiles: last?.distanceMiles ?? 0 }),
            setType: "normal",
          }],
          updatedAt: timestamp,
        };
        await db.templateExercises.add(templateEntry);
        await db.outbox.add({
          table: "templateExercises",
          recordId: templateEntry.id,
          op: "put",
          payload: templateEntry,
          ts: timestamp,
        });
      }
    }
  });
}

function normalizeMachineType(machineType?: string) {
  return machineType?.trim().replace(/\s+/g, " ").toLowerCase() ?? "";
}

async function lastSets(
  exerciseId: string,
  machineType: string | undefined,
  beforeStartedAt = Number.POSITIVE_INFINITY,
) {
  const completedSets = (await db.sessionSets.where("exerciseId").equals(exerciseId).toArray())
    .filter((set) => set.done && normalizeMachineType(set.machineType) === normalizeMachineType(machineType));
  if (completedSets.length === 0) return [];

  const sessions = await db.sessions.bulkGet([...new Set(completedSets.map((set) => set.sessionId))]);
  const latestCompletedSession = sessions
    .filter((candidate): candidate is Session =>
      !!candidate && candidate.status !== "active" && candidate.startedAt < beforeStartedAt,
    )
    .sort((a, b) => b.startedAt - a.startedAt)[0];

  return latestCompletedSession
    ? completedSets
      .filter((set) => set.sessionId === latestCompletedSession.id)
      .sort((a, b) => a.setNumber - b.setNumber)
    : [];
}

export async function getPreviousSetsForSession(sessionId: string): Promise<Map<string, SessionSet>> {
  const session = await db.sessions.get(sessionId);
  if (!session) return new Map();

  const currentSets = await db.sessionSets.where("sessionId").equals(sessionId).toArray();
  const groupedSets = new Map<string, { exerciseId: string; machineType?: string; sets: SessionSet[] }>();
  for (const set of currentSets) {
    const key = JSON.stringify([set.exerciseId, normalizeMachineType(set.machineType)]);
    const group = groupedSets.get(key) ?? { exerciseId: set.exerciseId, machineType: set.machineType, sets: [] };
    group.sets.push(set);
    groupedSets.set(key, group);
  }
  const previousByGroup = new Map(await Promise.all([...groupedSets].map(async ([key, group]) => [
    key,
    await lastSets(group.exerciseId, group.machineType, session.startedAt),
  ] as const)));
  const previousSets = new Map<string, SessionSet>();

  for (const [key, group] of groupedSets) {
    const history = previousByGroup.get(key) ?? [];
    for (const currentSet of group.sets) {
      const previousSet = history[currentSet.setNumber - 1] ?? history[history.length - 1];
      if (previousSet) previousSets.set(currentSet.id, previousSet);
    }
  }

  return previousSets;
}

export async function startSession(templateId: string): Promise<string> {
  const sessionId = crypto.randomUUID();
  await db.transaction("rw", [db.exercises, db.templates, db.templateExercises, db.sessions, db.sessionSets, db.outbox], async () => {
    const template = await db.templates.get(templateId);
    const entries = await db.templateExercises.where("templateId").equals(templateId).sortBy("position");
    const sets: Rec[] = [];
    for (const en of entries) {
      const exercise = await db.exercises.get(en.exerciseId);
      const last = await lastSets(en.exerciseId, exercise?.machineType);
      const isCardio = exercise?.type === "cardio";
      const targetSets: TemplateTargetSet[] = en.targetSets?.length
        ? en.targetSets
        : Array.from({ length: Math.max(1, en.sets ?? 3) }, () => ({ weight: 0, reps: en.reps ?? 10 }));
      for (const [index, target] of targetSets.entries()) {
        const previousSet = last[index] ?? last[last.length - 1];
        const targetMatchesMachine = normalizeMachineType(target.machineType)
          === normalizeMachineType(exercise?.machineType);
        const targetWeight = targetMatchesMachine && target.weight > 0
          ? target.weight
          : previousSet?.weight ?? 0;
        const defaultReps = en.reps ?? 10;
        const hasCustomRepTarget = target.reps !== defaultReps;
        const targetReps = targetMatchesMachine && hasCustomRepTarget && target.reps
          ? target.reps
          : previousSet?.reps || target.reps || 10;
        sets.push({
          id: crypto.randomUUID(), sessionId, exerciseId: en.exerciseId, position: en.position, setNumber: index + 1,
          machineType: exercise?.machineType,
          weight: isCardio ? 0 : targetWeight,
          reps: isCardio ? 0 : targetReps,
          ...(isCardio && {
            durationMinutes: target.durationMinutes !== undefined && target.durationMinutes > 0
              ? target.durationMinutes
              : previousSet?.durationMinutes ?? 0,
            distanceMiles: target.distanceMiles !== undefined && target.distanceMiles > 0
              ? target.distanceMiles
              : previousSet?.distanceMiles ?? 0,
          }),
          setType: target.setType ?? "normal",
          done: false,
        });
      }
    }
    await putMany("sessions", [{
      id: sessionId,
      templateId,
      name: template?.name ?? "Workout",
      startedAt: Date.now(),
      status: "active",
    }]);
    await putMany("sessionSets", sets);
  });
  return sessionId;
}

export async function removeSession(id: string) {
  await db.transaction("rw", [db.sessions, db.sessionSets, db.outbox], async () => {
    for (const s of await db.sessionSets.where("sessionId").equals(id).toArray()) await remove("sessionSets", s.id);
    await remove("sessions", id);
  });
}

export async function finishSession(id: string): Promise<boolean> {
  return db.transaction("rw", [db.exercises, db.sessions, db.sessionSets, db.outbox], async () => {
    const session = await db.sessions.get(id);
    if (!session || session.status === "completed") return false;

    const finishedAt = Date.now();
    const currentSets = await db.sessionSets.where("sessionId").equals(id).toArray();
    if (currentSets.length === 0 || currentSets.some((set) => !set.done)) return false;

    const completedSets = currentSets.filter((set) => set.done);
    const exerciseIds = [...new Set(completedSets.map((set) => set.exerciseId))];
    const exercises = await db.exercises.bulkGet(exerciseIds);
    const exerciseTypes = new Map(exercises.filter((exercise): exercise is Exercise => !!exercise)
      .map((exercise) => [exercise.id, exercise.type ?? "strength"]));
    const totalVolume = completedSets.reduce((total, set) =>
      total + (exerciseTypes.get(set.exerciseId) === "cardio" ? 0 : set.weight * set.reps), 0);
    const strengthGroups = new Map<string, { exerciseId: string; machineType?: string; sets: SessionSet[] }>();
    for (const set of completedSets) {
      if (exerciseTypes.get(set.exerciseId) === "cardio") continue;
      const key = JSON.stringify([set.exerciseId, normalizeMachineType(set.machineType)]);
      const group = strengthGroups.get(key) ?? { exerciseId: set.exerciseId, machineType: set.machineType, sets: [] };
      group.sets.push(set);
      strengthGroups.set(key, group);
    }
    let recordsBroken = 0;

    for (const { exerciseId, machineType, sets } of strengthGroups.values()) {
      const exerciseSets = (await db.sessionSets.where("exerciseId").equals(exerciseId).toArray())
        .filter((set) => normalizeMachineType(set.machineType) === normalizeMachineType(machineType));
      const relatedSessions = await db.sessions.bulkGet([...new Set(exerciseSets.map((set) => set.sessionId))]);
      const sessionsById = new Map(relatedSessions.filter((item): item is Session => !!item).map((item) => [item.id, item]));
      const previousBestWeight = exerciseSets.reduce((best, set) => {
        const setSession = sessionsById.get(set.sessionId);
        const isEarlierCompletedSession = set.sessionId !== id
          && !!setSession
          && setSession.startedAt < session.startedAt
          && setSession.status !== "active";
        return isEarlierCompletedSession && set.done ? Math.max(best, set.weight) : best;
      }, 0);
      const currentBestWeight = sets.reduce((best, set) => Math.max(best, set.weight), 0);

      if (currentBestWeight > previousBestWeight) recordsBroken++;
    }

    const updatedSession: Session = {
      ...session,
      status: "completed",
      finishedAt,
      durationSeconds: Math.max(0, Math.floor((finishedAt - session.startedAt) / 1000)),
      totalVolume,
      recordsBroken,
      updatedAt: finishedAt,
    };
    await db.sessions.put(updatedSession);
    await db.outbox.add({
      table: "sessions",
      recordId: id,
      op: "put",
      payload: updatedSession,
      ts: finishedAt,
    });
    return true;
  });
}

// Stable catalog ids keep references consistent across devices. Catalog data is bundled locally
// for offline use and is not queued for sync. Add missing entries without overwriting user data.
export async function seedExercises() {
  const records: Exercise[] = (["strength", "cardio"] as const).flatMap((type) => catalog[type].map((entry) => ({
    id: entry.id,
    name: entry.variation ? `${entry.name} (${entry.variation})` : entry.name,
    muscle: entry.primary_muscles.join(", "),
    type,
    updatedAt: 0,
  })));
  const existingRecords = (await db.exercises.bulkGet(records.map(({ id }) => id)))
    .filter((exercise): exercise is Exercise => exercise !== undefined);
  const existing = new Map(existingRecords.map((exercise) => [exercise.id, exercise]));
  const missing = records.filter(({ id }) => !existing.has(id));
  const missingTypes = records.flatMap((record) => {
    const stored = existing.get(record.id);
    return stored && stored.type === undefined ? [{ ...stored, type: record.type }] : [];
  });
  if (missing.length === 0 && missingTypes.length === 0) return;

  await db.transaction("rw", db.exercises, async () => {
    if (missing.length > 0) await db.exercises.bulkAdd(missing);
    if (missingTypes.length > 0) await db.exercises.bulkPut(missingTypes);
  });
}
