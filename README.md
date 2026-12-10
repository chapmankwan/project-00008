# minifridge

Next.js (App Router) + Tailwind v4 + Dexie (IndexedDB) + Serwist (service worker).

    npm install
    npm run build && npm start    # test PWA behavior on the production build
    npm run dev                   # service worker is disabled in dev

Offline test: open the app once online, then DevTools > Network > Offline, reload, add a workout.
Installability: DevTools > Application > Manifest.

## Not done yet
- Weight units (kg vs lb), exercise rename/delete, charts of progress
- Real icons (current ones are generated placeholders)
- In-app install prompt, update-available toast

## Authentication setup

The Profile tab supports Supabase passwordless email-link sign-in. Create a Supabase project, enable the Email provider, and set its Site URL and allowed redirect URLs to your app origins (for local development, `http://localhost:3000/**`).

Copy `.env.example` to `.env.local` and set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from your Supabase project settings, then restart the app. The publishable key is intended for browser use; never put a Supabase service-role key in a `NEXT_PUBLIC_` variable.

Sign-in creates an account on first use. Apply [`supabase/migrations/20261210140000_workout_sync.sql`](./supabase/migrations/20261210140000_workout_sync.sql) in the Supabase SQL editor (or with the Supabase CLI) to create the authenticated sync storage and RPC functions.

Signed-in devices push local outbox changes and pull server changes when online, on reconnect, and when returning to the app. The first sync seeds the account with existing local records. Sync is per-account; an IndexedDB database is bound to the first account that starts syncing, and sync is blocked if another account signs in on that device. Records use last-write-wins by client `updatedAt`; when timestamps match, the later server-accepted write wins. Deletes are stored as tombstones so they propagate to other devices.

Workouts remain available offline. Changes made offline are queued and synced after reconnecting and signing in.

## Data model
templates + templateExercises (plan: strength targets or cardio duration/distance) -> startSession() copies them into sessions + sessionSets (logged activity metrics and completion).
Exercises are categorized as strength or cardio; cardio activities track minutes and miles instead of weight and reps.
Every write also lands in `outbox`, which `lib/sync.ts` pushes to `/api/sync`; the endpoint applies per-user changes and returns server updates for the client to merge.
