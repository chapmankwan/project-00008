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

Sign-in creates an account on first use. Apply all SQL files in `supabase/migrations` in timestamp order in the Supabase SQL editor (or with the Supabase CLI) to create authenticated sync storage, revision-based conflict handling, and per-install device revocation.

For account recovery, request a fresh email link in recovery mode; it is sent only for an existing account and does not create a new one. If you have lost access to that inbox, recover the email account with its provider first. The Account panel lists sign-in sessions and can revoke sync access per session. Revocation does not sign out the Supabase session or erase offline workouts; sign out and back in to create a new sync session for that device.

Signed-in devices push local outbox changes and pull server changes when online, on reconnect, and when returning to the app. The first sync seeds the account with existing local records. Sync is per-account; an IndexedDB database is bound to the first account that starts syncing, and sync is blocked if another account signs in on that device.

Each record write includes the server revision last seen by that device. The server accepts it only if that revision is still current; otherwise, the app keeps the device's version and the server version as a conflict. The user chooses which version to keep in the Account panel. Keeping the device version retries it against the latest server revision. Changes to different records sync independently, and deletes use the same revision check with tombstones. Client timestamps do not decide which version wins.

Workouts remain available offline. Changes made offline are queued and synced after reconnecting and signing in.

## Data model
templates + templateExercises (plan: strength targets or cardio duration/distance) -> startSession() copies them into sessions + sessionSets (logged activity metrics and completion).
Exercises are categorized as strength or cardio; cardio activities track minutes and miles instead of weight and reps.
Every write also lands in `outbox`, which `lib/sync.ts` pushes to `/api/sync`; the endpoint applies per-user changes and returns server updates for the client to merge.
