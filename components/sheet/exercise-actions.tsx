"use client";

import { Sheet } from "./index";

export interface ExerciseActionsSheetProps {
  exerciseName: string;
  onClose: () => void;
  onReplace: () => void;
  onRemove: () => boolean | void | Promise<boolean | void>;
  removeLabel?: string;
}

export function ExerciseActionsSheet({
  exerciseName,
  onClose,
  onReplace,
  onRemove,
  removeLabel = "Remove from this workout",
}: ExerciseActionsSheetProps) {
  return (
    <Sheet title={exerciseName} onClose={onClose}>
      {(closeSheet) => (
        <div className="space-y-2">
          <button
            type="button"
            className="min-h-11 w-full rounded-lg bg-mono-700 px-4 text-left hover:bg-mono-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lavender-300"
            onClick={onReplace}
          >
            Replace exercise
          </button>
          <button
            type="button"
            className="min-h-11 w-full rounded-lg bg-blush-900/60 px-4 text-left text-blush-200 hover:bg-blush-900"
            onClick={async () => {
              const removed = await onRemove();
              if (removed !== false) closeSheet();
            }}
          >
            {removeLabel}
          </button>
        </div>
      )}
    </Sheet>
  );
}
