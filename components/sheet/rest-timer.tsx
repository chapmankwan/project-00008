"use client";

import { useEffect, useRef } from "react";
import clsx from "clsx";
import { Sheet } from "./index";

export const REST_TIMER_MAX_SECONDS = 5 * 60;
const REST_TIMER_STEP_SECONDS = 5;
const REST_TIMER_ROW_HEIGHT = 44;
const REST_TIMER_OPTIONS = [
  0,
  ...Array.from(
    { length: (REST_TIMER_MAX_SECONDS - 10) / REST_TIMER_STEP_SECONDS + 1 },
    (_, index) => 10 + index * REST_TIMER_STEP_SECONDS,
  ),
];

export function formatRestDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes === 0) return `${seconds}s`;
  return remainingSeconds === 0 ? `${minutes}m` : `${minutes}m ${remainingSeconds}s`;
}

function RestDurationPicker({ durationSeconds, onChange }: {
  durationSeconds: number;
  onChange: (seconds: number) => void;
}) {
  const pickerRef = useRef<HTMLDivElement>(null);
  const selectedIndex = Math.max(0, REST_TIMER_OPTIONS.indexOf(durationSeconds));

  useEffect(() => {
    pickerRef.current?.scrollTo({ top: selectedIndex * REST_TIMER_ROW_HEIGHT });
  }, []);

  function selectIndex(index: number) {
    const nextIndex = Math.max(0, Math.min(REST_TIMER_OPTIONS.length - 1, index));
    onChange(REST_TIMER_OPTIONS[nextIndex]);
    pickerRef.current?.scrollTo({
      top: nextIndex * REST_TIMER_ROW_HEIGHT,
      behavior: "smooth",
    });
  }

  return (
    <div className="space-y-2">
      <p className="text-sm text-mono-300">Choose rest duration</p>
      <div className="relative h-[220px] overflow-hidden">
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-2 top-1/2 z-10 h-11 -translate-y-1/2 rounded-lg border border-lavender-400/40 bg-mono-700/60" />
        <div
          ref={pickerRef}
          role="listbox"
          aria-label="Rest timer duration"
          aria-activedescendant={`rest-duration-${durationSeconds}`}
          tabIndex={0}
          onScroll={(event) => {
            const index = Math.round(event.currentTarget.scrollTop / REST_TIMER_ROW_HEIGHT);
            const nextDuration = REST_TIMER_OPTIONS[index];
            if (nextDuration !== undefined && nextDuration !== durationSeconds) onChange(nextDuration);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              selectIndex(selectedIndex + (event.key === "ArrowDown" ? 1 : -1));
            } else if (event.key === "Home" || event.key === "End") {
              event.preventDefault();
              selectIndex(event.key === "Home" ? 0 : REST_TIMER_OPTIONS.length - 1);
            }
          }}
          className="relative z-0 h-full snap-y snap-mandatory overflow-y-auto overscroll-contain py-[88px] text-center"
        >
          <div aria-hidden="true" className="h-0" />
          {REST_TIMER_OPTIONS.map((seconds, index) => (
            <div
              id={`rest-duration-${seconds}`}
              key={seconds}
              role="option"
              aria-selected={seconds === durationSeconds}
              onClick={() => selectIndex(index)}
              className={clsx(
                "flex h-11 shrink-0 snap-center cursor-pointer items-center justify-center text-base",
                seconds === durationSeconds ? "font-semibold text-mono-100" : "text-mono-400",
              )}
            >
              {seconds === 0 ? "Off" : formatRestDuration(seconds)}
            </div>
          ))}
          <div aria-hidden="true" className="h-0" />
        </div>
      </div>
    </div>
  );
}

export function RestTimerSheet({
  exerciseName,
  durationSeconds,
  onDurationChange,
  onClose,
  error,
}: {
  exerciseName: string;
  durationSeconds: number;
  onDurationChange: (seconds: number) => void;
  onClose: () => void;
  error?: string | null;
}) {
  return (
    <Sheet title={`${exerciseName} rest timer`} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-mono-300">Automatically start this timer when you complete a strength set.</p>
        <RestDurationPicker durationSeconds={durationSeconds} onChange={onDurationChange} />
        {error && <p role="alert" className="text-sm text-blush-300">{error}</p>}
      </div>
    </Sheet>
  );
}
