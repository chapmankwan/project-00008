# minifridge

Next.js (App Router) + Tailwind v4 + Dexie (IndexedDB) + Serwist (service worker).

    npm install
    npm run build && npm start    # test PWA behavior on the production build
    npm run dev                   # service worker is disabled in dev

Offline test: open the app once online, then DevTools > Network > Offline, reload, add a workout.
Installability: DevTools > Application > Manifest.

## Not done yet
- Pull sync (server to device), workout data persistence, conflict handling beyond "last write wins"
- Weight units (kg vs lb), exercise rename/delete, charts of progress
- Real icons (current ones are generated placeholders)
- In-app install prompt, update-available toast

## Authentication setup

The Profile tab supports Supabase passwordless email-link sign-in. Create a Supabase project, enable the Email provider, and set its Site URL and allowed redirect URLs to your app origins (for local development, `http://localhost:3000/**`).

Copy `.env.example` to `.env.local` and set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from your Supabase project settings, then restart the app. The publishable key is intended for browser use; never put a Supabase service-role key in a `NEXT_PUBLIC_` variable.

Sign-in creates an account on first use. Authentication is available now, but workouts still remain in local IndexedDB; account-linked persistence and cross-device sync are not implemented yet.

## Data model
templates + templateExercises (plan: strength targets or cardio duration/distance) -> startSession() copies them into sessions + sessionSets (logged activity metrics and completion).
Exercises are categorized as strength or cardio; cardio activities track minutes and miles instead of weight and reps.
Every write also lands in `outbox`, which `lib/sync.ts` flushes to `/api/sync`.
