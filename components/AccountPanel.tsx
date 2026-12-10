"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { getSyncError, subscribeToSyncErrors } from "@/lib/sync";
import { acceptanceBtn, baseBtn, simpleInput } from "@/components/ui";

function getErrorMessage(error: unknown, fallback: string) {
    return error instanceof Error ? error.message : fallback;
}

export function AccountPanel() {
    const [client, setClient] = useState<SupabaseClient | null>(null);
    const [email, setEmail] = useState("");
    const [userEmail, setUserEmail] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);
    const [syncError, setSyncError] = useState(getSyncError);

    useEffect(() => {
        return subscribeToSyncErrors(() => setSyncError(getSyncError()));
    }, []);

    useEffect(() => {
        let isMounted = true;
        let supabaseClient: SupabaseClient | null;

        try {
            supabaseClient = getSupabaseBrowserClient();
        } catch (error) {
            setErrorMessage(getErrorMessage(error, "Supabase could not be initialized."));
            setIsLoading(false);
            return;
        }

        if (!supabaseClient) {
            setIsLoading(false);
            return;
        }

        setClient(supabaseClient);
        const { data: { subscription } } = supabaseClient.auth.onAuthStateChange((_event, session) => {
            setUserEmail(session?.user.email ?? null);
            setIsLoading(false);
            setErrorMessage(null);
        });

        void supabaseClient.auth.getSession().then(({ data, error }) => {
            if (!isMounted) return;
            if (error) setErrorMessage(error.message);
            setUserEmail(data.session?.user.email ?? null);
            setIsLoading(false);
        }).catch((error: unknown) => {
            if (!isMounted) return;
            setErrorMessage(getErrorMessage(error, "Could not check the account session."));
            setIsLoading(false);
        });

        return () => {
            isMounted = false;
            subscription.unsubscribe();
        };
    }, []);

    async function sendSignInLink(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!client) {
            setErrorMessage("Supabase authentication is not configured.");
            return;
        }

        setIsSubmitting(true);
        setErrorMessage(null);
        setStatusMessage(null);
        try {
            const { error } = await client.auth.signInWithOtp({
                email: email.trim(),
                options: { emailRedirectTo: window.location.origin },
            });
            if (error) {
                setErrorMessage(error.message);
                return;
            }
            setStatusMessage("Check your email for a sign-in link. First-time sign-in creates your account.");
        } catch (error) {
            setErrorMessage(getErrorMessage(error, "Could not send the sign-in link."));
        } finally {
            setIsSubmitting(false);
        }
    }

    async function signOut() {
        if (!client) {
            setErrorMessage("Supabase authentication is not configured.");
            return;
        }

        setIsSubmitting(true);
        setErrorMessage(null);
        setStatusMessage(null);
        try {
            const { error } = await client.auth.signOut();
            if (error) {
                setErrorMessage(error.message);
                return;
            }
            setStatusMessage("You have been signed out.");
        } catch (error) {
            setErrorMessage(getErrorMessage(error, "Could not sign out."));
        } finally {
            setIsSubmitting(false);
        }
    }

    return (
        <section className="space-y-3 rounded-2xl border border-mono-500/30 bg-mono-700/70 p-4">
            <div>
                <h2 className="font-semibold">Account</h2>
                <p className="mt-1 text-xs text-mono-300">
                    Signed-in workouts sync across devices when online. The app remains usable offline.
                </p>
            </div>

            {isLoading ? (
                <p role="status" className="text-sm text-mono-300">Checking account…</p>
            ) : errorMessage && !client ? (
                <p role="alert" className="text-sm text-blush-300">{errorMessage}</p>
            ) : !client ? (
                <p role="status" className="text-sm text-mono-300">
                    Add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY to your local environment to enable sign-in.
                </p>
            ) : userEmail ? (
                <div className="flex items-center justify-between gap-3">
                    <p className="min-w-0 truncate text-sm text-mono-100">{userEmail}</p>
                    <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => void signOut()}
                        className={`${baseBtn} min-h-10 shrink-0 disabled:cursor-not-allowed disabled:opacity-50`}
                    >
                        Sign out
                    </button>
                </div>
            ) : (
                <form onSubmit={sendSignInLink} className="space-y-2">
                    <label className="block space-y-1 text-xs text-mono-300">
                        <span>Email</span>
                        <input
                            type="email"
                            autoComplete="email"
                            required
                            value={email}
                            onChange={(event) => setEmail(event.target.value)}
                            className={simpleInput}
                            placeholder="you@example.com"
                        />
                    </label>
                    <button
                        type="submit"
                        disabled={isSubmitting}
                        className={`${acceptanceBtn} min-h-10 w-full disabled:cursor-not-allowed disabled:opacity-50`}
                    >
                        {isSubmitting ? "Sending link…" : "Email me a sign-in link"}
                    </button>
                    <p className="text-xs text-mono-400">
                        We’ll email a one-time link. Your account is created the first time you sign in.
                    </p>
                </form>
            )}

            {statusMessage && (
                <p role="status" className="text-sm text-lavender-200">{statusMessage}</p>
            )}
            {errorMessage && client && (
                <p role="alert" className="text-sm text-blush-300">{errorMessage}</p>
            )}
            {syncError && (
                <p role="alert" className="text-sm text-blush-300">Sync paused: {syncError}</p>
            )}
        </section>
    );
}
