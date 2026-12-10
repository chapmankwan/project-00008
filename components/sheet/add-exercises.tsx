"use client";

import { useEffect, useState, type FormEvent } from "react";
import { patch, put, type Exercise, type ExerciseType } from "@/lib/db";
import { baseBtn, simpleInput } from "@/components/ui";
import { Sheet } from "./index";

export interface AddExercisesSheetProps {
  onClose: () => void;
  onSubmit: (exerciseIds: string[], updateRoutine: boolean) => Promise<void>;
  data?: Exercise[];
  routineOption?: boolean;
  routineOptionLabel?: string;
  title?: string;
  submitLabel?: string;
  singleSelect?: boolean;
  excludeIds?: string[];
}

export function AddExercisesSheet({
  onClose,
  onSubmit,
  data,
  routineOption = false,
  routineOptionLabel = "Also add to this routine for future workouts",
  title = "Add exercises",
  submitLabel = "Add",
  singleSelect = false,
  excludeIds = [],
}: AddExercisesSheetProps) {
  const [exercises, setExercises] = useState<Exercise[]>(data ?? []);
  const [selectedExercises, setSelectedExercises] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [customName, setCustomName] = useState("");
  const [primaryMuscles, setPrimaryMuscles] = useState("");
  const [secondaryMuscles, setSecondaryMuscles] = useState("");
  const [customMachineType, setCustomMachineType] = useState("");
  const [exerciseType, setExerciseType] = useState<ExerciseType>("strength");
  const [editingMachineTypeId, setEditingMachineTypeId] = useState<string | null>(null);
  const [machineTypeDraft, setMachineTypeDraft] = useState("");
  const [savingMachineType, setSavingMachineType] = useState(false);
  const [machineTypeError, setMachineTypeError] = useState<string | null>(null);
  const [updateRoutine, setUpdateRoutine] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setExercises(data ?? []);
  }, [data]);

  const normalizedSearch = search.trim().toLocaleLowerCase();
  const excluded = new Set(excludeIds);
  const filteredExercises = exercises.filter((exercise) => !excluded.has(exercise.id)).filter((exercise) =>
    `${exercise.name} ${exercise.muscle} ${exercise.machineType ?? ""}`.toLocaleLowerCase().includes(normalizedSearch),
  );

  function toggleExercise(exerciseId: string, checked: boolean) {
    setSelectedExercises((current) => {
      if (!checked) return current.filter((id) => id !== exerciseId);
      if (singleSelect) return [exerciseId];
      return current.includes(exerciseId) ? current : [...current, exerciseId];
    });
  }

  async function createExercise(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = customName.trim();
    if (!name) return;

    const muscles = [primaryMuscles.trim(), secondaryMuscles.trim()].filter(Boolean).join(", ") || "Custom";
    const exercise: Exercise = {
      id: crypto.randomUUID(),
      name,
      muscle: muscles,
      type: exerciseType,
      machineType: customMachineType.trim() || undefined,
      updatedAt: Date.now(),
    };
    await put("exercises", exercise);
    setExercises((current) => current.some((item) => item.id === exercise.id)
      ? current
      : [...current, exercise].sort((a, b) => a.name.localeCompare(b.name)));
    setSelectedExercises((current) => singleSelect ? [exercise.id] : [...current, exercise.id]);
    setCustomName("");
    setPrimaryMuscles("");
    setSecondaryMuscles("");
    setCustomMachineType("");
    setExerciseType("strength");
    setCreating(false);
  }

  function startEditingMachineType(exercise: Exercise) {
    setEditingMachineTypeId(exercise.id);
    setMachineTypeDraft(exercise.machineType ?? "");
    setMachineTypeError(null);
  }

  async function saveMachineType(exercise: Exercise, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingMachineType) return;

    const machineType = machineTypeDraft.trim() || undefined;
    setSavingMachineType(true);
    setMachineTypeError(null);
    try {
      await patch("exercises", exercise.id, { machineType });
      setExercises((current) => current.map((item) =>
        item.id === exercise.id ? { ...item, machineType } : item,
      ));
      setEditingMachineTypeId(null);
    } catch (error) {
      setMachineTypeError(error instanceof Error ? error.message : "Unable to save machine type.");
    } finally {
      setSavingMachineType(false);
    }
  }

  async function submit(closeSheet: () => void) {
    if (selectedExercises.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(selectedExercises, updateRoutine);
      closeSheet();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Sheet
      title={title}
      onClose={onClose}
      action={(closeSheet) => (
        <button
          type="button"
          disabled={selectedExercises.length === 0 || submitting}
          onClick={() => void submit(closeSheet)}
          className="cursor-pointer whitespace-nowrap text-base text-mint-400 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {submitLabel}{!singleSelect && selectedExercises.length > 0 ? ` (${selectedExercises.length})` : ""}
        </button>
      )}
    >
      <div className="flex flex-col gap-3">
        <div className="flex gap-2">
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search exercises"
            className={`${simpleInput} min-w-0 flex-1`}
          />
          {!creating && (
            <button type="button" className={`${baseBtn} shrink-0`} onClick={() => setCreating(true)}>
              Create
            </button>
          )}
        </div>

        {creating && (
          <form onSubmit={createExercise} className="flex flex-col gap-2 rounded-lg bg-mono-700/60 p-3">
            <input
              required
              value={customName}
              onChange={(event) => setCustomName(event.target.value)}
              placeholder="Exercise name"
              className={simpleInput}
            />
            <input
              value={primaryMuscles}
              onChange={(event) => setPrimaryMuscles(event.target.value)}
              placeholder="Primary muscle(s)"
              className={simpleInput}
            />
            <input
              value={secondaryMuscles}
              onChange={(event) => setSecondaryMuscles(event.target.value)}
              placeholder="Secondary muscle(s)"
              className={simpleInput}
            />
            <label className="flex flex-col gap-1 text-xs text-mono-400">
              <span>Machine type / setup (optional)</span>
              <input
                value={customMachineType}
                onChange={(event) => setCustomMachineType(event.target.value)}
                placeholder="e.g. Life Fitness dual pulley"
                className={simpleInput}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-mono-400">
              <span>Exercise type</span>
              <select
                value={exerciseType}
                onChange={(event) => setExerciseType(event.target.value as ExerciseType)}
                className={simpleInput}
              >
                <option value="strength">Strength</option>
                <option value="cardio">Cardio</option>
              </select>
            </label>
            <div className="flex gap-2">
              <button type="submit" className={`${baseBtn} flex-1`}>Create exercise</button>
              <button type="button" className={`${baseBtn} flex-1`} onClick={() => setCreating(false)}>Cancel</button>
            </div>
          </form>
        )}

        {routineOption && (
          <label className="flex items-start gap-3 rounded-lg bg-mono-700 p-3 text-base">
            <input
              type="checkbox"
              checked={updateRoutine}
              onChange={(event) => setUpdateRoutine(event.target.checked)}
              className="mt-1 size-4 accent-lavender-400"
            />
            <span>{routineOptionLabel}</span>
          </label>
        )}

        <ul className="flex flex-col">
          {filteredExercises.map((exercise) => (
            <li key={exercise.id} className="touch-manipulation border-b border-mono-500/30 last:border-b-0 bg-mono-700/60 p-3">
              <div className="flex items-center gap-2">
                <label className="flex min-h-8 min-w-0 flex-1 cursor-pointer touch-manipulation items-center gap-3">
                  <input
                    type="checkbox"
                    name="exercise"
                    value={exercise.id}
                    checked={selectedExercises.includes(exercise.id)}
                    onChange={(event) => toggleExercise(exercise.id, event.target.checked)}
                    className="size-5 shrink-0 cursor-pointer rounded border-mono-500/30 bg-mono-700/60 text-lavender-400 focus:ring-lavender-300"
                  />
                  <span className="min-w-0 flex-1 text-base text-mono-200">{exercise.name}</span>
                  <span className="ml-auto flex max-w-[40%] shrink-0 flex-col items-end gap-1">
                    <span className="rounded bg-mono-600 px-2 py-0.5 text-[10px] text-mono-300">
                      {exercise.type === "cardio" ? "Cardio" : "Strength"}
                    </span>
                    <span className="max-w-full wrap-break-word text-right text-xs text-mono-400">{exercise.muscle}</span>
                    {exercise.machineType && (
                      <span className="max-w-full wrap-break-word text-right text-xs text-lavender-200">
                        Machine: {exercise.machineType}
                      </span>
                    )}
                  </span>
                </label>
                <button
                  type="button"
                  aria-label={`Set machine type for ${exercise.name}`}
                  className="shrink-0 text-xs text-lavender-300 underline underline-offset-2"
                  onClick={() => startEditingMachineType(exercise)}
                >
                  Machine
                </button>
              </div>
              {editingMachineTypeId === exercise.id && (
                <form onSubmit={(event) => void saveMachineType(exercise, event)} className="mt-2 flex flex-col gap-2">
                  <label className="flex flex-col gap-1 text-xs text-mono-400">
                    <span>Machine type / setup</span>
                    <input
                      autoFocus
                      value={machineTypeDraft}
                      onChange={(event) => setMachineTypeDraft(event.target.value)}
                      placeholder="e.g. Life Fitness dual pulley"
                      className={simpleInput}
                    />
                  </label>
                  {machineTypeError && <p role="alert" className="text-xs text-blush-300">{machineTypeError}</p>}
                  <div className="flex gap-2">
                    <button type="submit" disabled={savingMachineType} className={`${baseBtn} flex-1 disabled:opacity-40`}>
                      Save
                    </button>
                    <button
                      type="button"
                      disabled={savingMachineType}
                      className={`${baseBtn} flex-1 disabled:opacity-40`}
                      onClick={() => setEditingMachineTypeId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
        {filteredExercises.length === 0 && (
          <p className="py-4 text-center text-base text-mono-400">No exercises match “{search}”.</p>
        )}
      </div>
    </Sheet>
  );
}
