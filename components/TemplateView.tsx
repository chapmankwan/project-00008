"use client";

import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, patch, putMany, remove, startSession, type TemplateExercise, type TemplateTargetSet } from "@/lib/db";
import { SET_TYPE_SHORT_LABELS, type SetType } from "@/lib/set-types";
import { Num, acceptanceBtn, baseBtn } from "./ui";
import { AddExercisesSheet, ExerciseActionsSheet, SettingSetTypeSheet } from "@/components";

import clsx from "clsx";
import { EllipsisVerticalIcon } from "@/app/icons";

function getTargetSets(entry: TemplateExercise): TemplateTargetSet[] {
  if (entry.targetSets?.length) return entry.targetSets;
  return Array.from({ length: Math.max(1, entry.sets ?? 3) }, () => ({
    weight: 0,
    reps: entry.reps ?? 10,
  }));
}

export default function TemplateView({ id, onBack, onStartSession }: {
  id: string;
  onBack: () => void;
  onStartSession: (sessionId: string) => void;
}) {
  const template = useLiveQuery(() => db.templates.get(id), [id]);
  const entries = useLiveQuery(() => db.templateExercises.where("templateId").equals(id).sortBy("position"), [id], []);
  const exercises = useLiveQuery(() => db.exercises.orderBy("name").toArray(), [], []);
  const exerciseTypes = new Map(exercises.map((exercise) => [exercise.id, exercise.type ?? "strength"]));
  const machineTypes = new Map(exercises.map((exercise) => [exercise.id, exercise.machineType]));
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const [setTypeTarget, setSetTypeTarget] = useState<{ entryId: string; setIndex: number } | null>(null);
  const [exerciseAction, setExerciseAction] = useState<{ entryId: string; exerciseId: string; mode: "menu" | "replace" } | null>(null);
  const names = new Map(exercises.map((e) => [e.id, e.name]));

  	async function addSelectedExercises(exerciseIds: string[]) {
    const alreadyAdded = new Set(entries.map((entry) => entry.exerciseId));
    const newExerciseIds = exerciseIds.filter((exerciseId) => !alreadyAdded.has(exerciseId));
    if (newExerciseIds.length === 0) return;

    const firstPosition = Math.max(-1, ...entries.map((entry) => entry.position)) + 1;
    await putMany("templateExercises", newExerciseIds.map((exerciseId, index) => {
      const isCardio = exerciseTypes.get(exerciseId) === "cardio";
      return {
        id: crypto.randomUUID(),
        templateId: id,
        exerciseId,
        position: firstPosition + index,
        targetSets: [{
          weight: 0,
          reps: isCardio ? 0 : 10,
          machineType: machineTypes.get(exerciseId),
          ...(isCardio && { durationMinutes: 0, distanceMiles: 0 }),
        }],
      };
    }));
  };

  async function updateTargetSets(entry: TemplateExercise, targetSets: TemplateTargetSet[]) {
    await patch("templateExercises", entry.id, { targetSets });
  };

  async function deleteTargetSet(entry: TemplateExercise, setIndex: number) {
    const targetSets = getTargetSets(entry);
    if (targetSets.length === 1) return;
    const next = targetSets.filter((_, index) => index !== setIndex);
    await updateTargetSets(entry, next);
  }

  async function replaceTemplateExercise(exerciseIds: string[]) {
    const selectedExerciseId = exerciseIds[0];
    if (!exerciseAction || !selectedExerciseId) return;
    const entry = entries.find((item) => item.id === exerciseAction.entryId);
    if (!entry) return;

    const previousType = exerciseTypes.get(entry.exerciseId) ?? "strength";
    const nextType = exerciseTypes.get(selectedExerciseId) ?? "strength";
    const targetSets = getTargetSets(entry);
    const updatedTargets = previousType === nextType
      ? targetSets
      : targetSets.map((target) => nextType === "cardio"
        ? { weight: 0, reps: 0, durationMinutes: 0, distanceMiles: 0, machineType: machineTypes.get(selectedExerciseId) }
        : { weight: 0, reps: 10, machineType: machineTypes.get(selectedExerciseId) });
    await patch("templateExercises", entry.id, {
      exerciseId: selectedExerciseId,
      targetSets: updatedTargets,
    });
  }

  async function removeTemplateExercise(entryId: string) {
    const entry = entries.find((item) => item.id === entryId);
    if (!entry) return false;
    const exerciseName = names.get(entry.exerciseId) ?? "this exercise";
    if (!window.confirm(`Remove ${exerciseName} from this routine?`)) return false;
    await remove("templateExercises", entryId);
    return true;
  }

  async function updateSetType(setType: SetType) {
    if (!setTypeTarget) return;
    const entry = entries.find((item) => item.id === setTypeTarget.entryId);
    if (!entry) return;

    const targetSets = getTargetSets(entry).map((target, index) =>
      index === setTypeTarget.setIndex ? { ...target, setType } : target,
    );
    await updateTargetSets(entry, targetSets);
    setSetTypeTarget(null);
  }

  async function deleteTemplate() {
    if (!window.confirm("Delete this template? Logged workouts are kept.")) return;
    for (const en of entries) await remove("templateExercises", en.id);
    await remove("templates", id);
    onBack();
  };

  async function startWorkout() {
    const sessionId = await startSession(id);
    onStartSession(sessionId);
  }

  return (
    <section className="mt-4 space-y-4 px-1 overflow-hidden">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex-1 truncate text-lg font-semibold">{template?.name}</h2>
        <button className={baseBtn} onClick={onBack}>
          Back
        </button>
        <button className={clsx(baseBtn, "text-blush-500")} onClick={deleteTemplate}>
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-6 w-6">
            <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
          </svg>
        </button>
      </div>

      <button
        type="button"
        className={clsx(acceptanceBtn, "w-full disabled:border-0 disabled:text-mono-700 disabled:bg-mono-700/50 disabled:cursor-not-allowed")}
        disabled={entries.length === 0}
        onClick={() => void startWorkout()}
      >
        Start workout
      </button>

      <button className={clsx(baseBtn, "w-full")} onClick={() => setIsSheetOpen(true)}>
        Add Exercises
      </button>

      {entries.length === 0 && <p className="text-mono-400">No exercises yet</p>}
      <div className="min-h-0 flex-1 flex-col overflow-y-auto">

        <ul className="space-y-3">
          {entries.map((en) => {
            const targetSets = getTargetSets(en);
            const isCardio = exerciseTypes.get(en.exerciseId) === "cardio";
            return (
              <li key={en.id} className="rounded-lg border border-mono-600 bg-mono-700 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{names.get(en.exerciseId) ?? "Unknown exercise"}</p>
                    {machineTypes.get(en.exerciseId) && (
                      <p className="truncate text-xs text-lavender-200">Machine: {machineTypes.get(en.exerciseId)}</p>
                    )}
                  </div>
                  <span className="shrink-0 rounded bg-mono-600 px-2 py-0.5 text-[10px] text-mono-300">
                    {isCardio ? "Cardio" : "Strength"}
                  </span>
                  <button
                    type="button"
                    aria-label={`Exercise actions for ${names.get(en.exerciseId) ?? "exercise"}`}
                    title="Exercise actions"
                    className="cursor-pointer grid size-9 shrink-0 place-items-center rounded-full text-mono-300 hover:bg-mono-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lavender-300"
                    onClick={() => setExerciseAction({ entryId: en.id, exerciseId: en.exerciseId, mode: "menu" })}
                  >
                    <EllipsisVerticalIcon />
                  </button>
                </div>
                <div className="grid grid-cols-[2.5rem_1fr_1fr_2rem] items-end gap-2">
                  <span className="text-xs font-semibold text-mono-300">{isCardio ? "Activity" : "Set"}</span>
                  {isCardio ? (
                    <>
                      <span className="text-xs font-semibold text-mono-300">Duration (min)</span>
                      <span className="text-xs font-semibold text-mono-300">Distance (mi)</span>
                    </>
                  ) : (
                    <>
                      <span className="text-xs font-semibold text-mono-300">Weight</span>
                      <span className="text-xs font-semibold text-mono-300">Reps</span>
                    </>
                  )}
                  <span aria-hidden="true" />
                </div>
                <ul className="my-2 space-y-2">
                  {targetSets.map((target, index) => (
                    <li key={`${en.id}-target-${index}`} className="grid grid-cols-[2.5rem_1fr_1fr_2rem] items-center gap-2">
                      {isCardio ? (
                        <span className="grid min-h-10 place-items-center rounded-lg bg-mono-600 text-xs font-medium text-mono-100">
                          A{index + 1}
                        </span>
                      ) : (
                        <button
                          type="button"
                          aria-label={`Set ${index + 1} type${target.setType ? `: ${target.setType}` : ""}`}
                          onClick={() => setSetTypeTarget({ entryId: en.id, setIndex: index })}
                          className="mb-1 flex min-h-10 flex-col items-center justify-center rounded-lg bg-mono-600 text-base font-medium text-mono-100 hover:bg-mono-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lavender-300"
                        >
                          {index + 1}
                          {target.setType && target.setType !== "normal" && (
                            <span className="text-[8px] leading-none text-lavender-200">
                              {SET_TYPE_SHORT_LABELS[target.setType]}
                            </span>
                          )}
                        </button>
                      )}
                      {isCardio ? (
                        <>
                          <Num
                            label={`Activity ${index + 1} duration in minutes`}
                            hideLabel
                            value={target.durationMinutes ?? 0}
                            onCommit={(durationMinutes) => {
                              const next = [...targetSets];
                              next[index] = { ...target, durationMinutes };
                              void updateTargetSets(en, next);
                            }}
                          />
                          <Num
                            label={`Activity ${index + 1} distance in miles`}
                            hideLabel
                            step={0.1}
                            decimalPlaces={1}
                            value={target.distanceMiles ?? 0}
                            onCommit={(distanceMiles) => {
                              const next = [...targetSets];
                              next[index] = { ...target, distanceMiles };
                              void updateTargetSets(en, next);
                            }}
                          />
                        </>
                      ) : (
                        <>
                          <Num
                            label="Weight (lbs)"
                            hideLabel
                            value={target.weight}
                            onCommit={(weight) => {
                              const next = [...targetSets];
                              next[index] = { ...target, weight, machineType: machineTypes.get(en.exerciseId) };
                              void updateTargetSets(en, next);
                            }}
                          />
                          <Num
                            label="Target reps"
                            hideLabel
                            value={target.reps}
                            onCommit={(reps) => {
                              const next = [...targetSets];
                              next[index] = {
                                ...target,
                                reps: Math.round(reps),
                                machineType: machineTypes.get(en.exerciseId),
                              };
                              void updateTargetSets(en, next);
                            }}
                          />
                        </>
                      )}
                      <button
                        type="button"
                        disabled={targetSets.length === 1}
                        aria-label={`Remove ${isCardio ? "activity" : "set"} ${index + 1}`}
                        onClick={() => void deleteTargetSet(en, index)}
                        className="grid size-8 place-items-center rounded-full text-blush-300 hover:bg-mono-600 disabled:cursor-not-allowed disabled:opacity-30"
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className={clsx(baseBtn, "w-full")}
                  onClick={() => void updateTargetSets(en, [...targetSets, { ...targetSets[targetSets.length - 1] }])}
                >
                  {isCardio ? "Add activity" : "Add set"}
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {isSheetOpen && (
        <AddExercisesSheet
          onClose={() => setIsSheetOpen(false)}
          onSubmit={addSelectedExercises}
          data={exercises}
        />
      )}

      {exerciseAction?.mode === "menu" && (
        <ExerciseActionsSheet
          exerciseName={names.get(exerciseAction.exerciseId) ?? "Exercise"}
          removeLabel="Remove from this routine"
          onClose={() => setExerciseAction(null)}
          onReplace={() => setExerciseAction({ ...exerciseAction, mode: "replace" })}
          onRemove={() => removeTemplateExercise(exerciseAction.entryId)}
        />
      )}

      {exerciseAction?.mode === "replace" && (
        <AddExercisesSheet
          title="Replace exercise"
          submitLabel="Replace"
          singleSelect
          excludeIds={entries.map((entry) => entry.exerciseId)}
          onClose={() => setExerciseAction(null)}
          onSubmit={replaceTemplateExercise}
          data={exercises}
        />
      )}

      {setTypeTarget && (
        <SettingSetTypeSheet
          title={`Set ${setTypeTarget.setIndex + 1} type`}
          onClose={() => setSetTypeTarget(null)}
          onSelect={updateSetType}
        />
      )}

    </section>
  );
}
