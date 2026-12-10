"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type SyncConflict, type SyncConflictVersion } from "@/lib/db";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import {
    fetchSyncDevices,
    getSyncError,
    registerSyncDevice,
    resolveSyncConflict,
    revokeSyncDevice,
    subscribeToSyncErrors,
} from "@/lib/sync";
import type { SyncDevice } from "@/lib/sync-protocol";
import { acceptanceBtn, baseBtn, simpleInput } from "@/components/ui";

function getErrorMessage(error: unknown, fallback: string) {
    return error instanceof Error ? error.message : fallback;
}

function tableLabel(table: SyncConflict["table"]) {
    switch (table) {
        case "exercises": return "Exercise";
        case "templates": return "Routine";
        case "templateExercises": return "Routine exercise";
        case "sessions": return "Workout";
        case "sessionSets": return "Workout set";
    }
}

function versionLabel(table: SyncConflict["table"], version: SyncConflictVersion) {
    if (version.deleted) return "Deleted";
    const payload = version.payload;
    if (!payload) return "Unavailable";

    if (table === "sessionSets") {
        const setNumber = typeof payload.setNumber === "number" ? `Set ${payload.setNumber}` : "Workout set";
        const reps = typeof payload.reps === "number" ? `${payload.reps} reps` : null;
        const weight = typeof payload.weight === "number" ? `${payload.weight} weight` : null;
        const duration = typeof payload.durationMinutes === "number" ? `${payload.durationMinutes} min` : null;
        return [setNumber, reps, weight, duration].filter(Boolean).join(" · ");
    }

    for (const field of ["name", "exerciseId", "id"]) {
        if (typeof payload[field] === "string") return payload[field];
    }
    return "Changed";
}

function formatDeviceDate(value: string) {
    return new Date(value).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
    });
}

async function loadCurrentDevice() {
    let devices = await fetchSyncDevices();
    const currentDevice = devices.find((device) => device.isCurrent);
    if (!currentDevice || currentDevice.revokedAt === null) {
        await registerSyncDevice();
        devices = await fetchSyncDevices();
    }
    return devices;
}

export function AccountPanel() {
    const [client, setClient] = useState<SupabaseClient | null>(null);
    const [email, setEmail] = useState("");
    const [userEmail, setUserEmail] = useState<string | null>(null);
    const [isRecoveryMode, setIsRecoveryMode] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);
    const [syncError, setSyncError] = useState(getSyncError);
    const conflicts = useLiveQuery(
        () => db.syncConflicts.toArray().then((items) => items.sort((a, b) => a.detectedAt - b.detectedAt)),
        [],
        [],
    );
    const [resolvingConflict, setResolvingConflict] = useState<string | null>(null);
    const [devices, setDevices] = useState<SyncDevice[]>([]);
    const [isLoadingDevices, setIsLoadingDevices] = useState(false);
    const [deviceError, setDeviceError] = useState<string | null>(null);
    const [confirmingRevokeId, setConfirmingRevokeId] = useState<string | null>(null);
    const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);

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
            setIsRecoveryMode(false);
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

    useEffect(() => {
        if (!client || !userEmail) {
            setDevices([]);
            setIsLoadingDevices(false);
            return;
        }

        let isMounted = true;
        setIsLoadingDevices(true);
        setDeviceError(null);
        void loadCurrentDevice().then((loadedDevices) => {
            if (!isMounted) return;
            setDevices(loadedDevices);
        }).catch((error: unknown) => {
            if (!isMounted) return;
            setDeviceError(getErrorMessage(error, "Could not load synced devices."));
        }).finally(() => {
            if (isMounted) setIsLoadingDevices(false);
        });

        return () => {
            isMounted = false;
        };
    }, [client, userEmail]);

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
                options: {
                    emailRedirectTo: window.location.origin,
                    shouldCreateUser: !isRecoveryMode,
                },
            });
            if (error) {
                setErrorMessage(error.message);
                return;
            }
            setStatusMessage(isRecoveryMode
                ? "If an account exists for this email, check your inbox for a recovery sign-in link."
                : "Check your email for a sign-in link. First-time sign-in creates your account.");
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
            const { error } = await client.auth.signOut({ scope: "local" });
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

    async function refreshDevices() {
        setIsLoadingDevices(true);
        setDeviceError(null);
        try {
            const loadedDevices = await fetchSyncDevices();
            setDevices(loadedDevices);
        } catch (error) {
            setDeviceError(getErrorMessage(error, "Could not refresh synced devices."));
        } finally {
            setIsLoadingDevices(false);
        }
    }

    async function revokeDevice(device: SyncDevice) {
        setRevokingDeviceId(device.sessionId);
        setDeviceError(null);
        try {
            await revokeSyncDevice(device.sessionId);
            setDevices(await fetchSyncDevices());
            setConfirmingRevokeId(null);
            setStatusMessage(`Sync access revoked for ${device.deviceName}. Its local workouts were not deleted.`);
        } catch (error) {
            setDeviceError(getErrorMessage(error, "Could not revoke this device's sync access."));
        } finally {
            setRevokingDeviceId(null);
        }
    }

    async function resolveConflict(conflict: SyncConflict, choice: "local" | "server") {
        setResolvingConflict(conflict.key);
        setErrorMessage(null);
        try {
            await resolveSyncConflict(conflict.table, conflict.recordId, choice);
        } catch (error) {
            setErrorMessage(getErrorMessage(error, "Could not resolve this sync conflict."));
        } finally {
            setResolvingConflict(null);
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
                <div className="space-y-3">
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
                    <div className="space-y-3 border-t border-mono-500/30 pt-3">
                        <div className="flex items-center justify-between gap-2">
                            <h3 className="text-sm font-semibold">Device sessions</h3>
                            <button
                                type="button"
                                disabled={isLoadingDevices}
                                onClick={() => void refreshDevices()}
                                className={`${baseBtn} min-h-8 px-3 text-xs disabled:cursor-not-allowed disabled:opacity-50`}
                            >
                                {isLoadingDevices ? "Refreshing…" : "Refresh"}
                            </button>
                        </div>
                        <p className="text-xs text-mono-300">
                            Each sign-in session appears separately. Revoking blocks its sync but does not sign it out or delete local workouts. Sign out and back in to restore sync on this device.
                        </p>
                        {deviceError && <p role="alert" className="text-sm text-blush-300">{deviceError}</p>}
                        {isLoadingDevices && devices.length === 0 ? (
                            <p role="status" className="text-sm text-mono-300">Loading devices…</p>
                        ) : devices.length === 0 ? (
                            <p className="text-sm text-mono-300">No devices are registered for sync.</p>
                        ) : (
                            <ul className="space-y-2">
                                {devices.map((device) => {
                                    const isCurrentDevice = device.isCurrent;
                                    const isRevoked = device.revokedAt !== null;
                                    return (
                                        <li key={device.sessionId} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-mono-500/30 p-3">
                                            <div className="min-w-0">
                                                <p className="truncate text-sm font-medium">
                                                    {isCurrentDevice ? "This device" : device.deviceName}
                                                        <span className="ml-1 text-xs text-mono-400">· {device.sessionId.slice(0, 8)}</span>
                                                </p>
                                                <p className="text-xs text-mono-400">
                                                    {isRevoked
                                                        ? `Revoked ${device.revokedAt ? formatDeviceDate(device.revokedAt) : ""}`
                                                        : `Last seen ${formatDeviceDate(device.lastSeenAt)}`}
                                                </p>
                                            </div>
                                            {isRevoked ? (
                                                <span className="text-xs text-mono-400">Revoked</span>
                                            ) : confirmingRevokeId === device.sessionId ? (
                                                <div className="flex flex-wrap gap-2">
                                                    <button
                                                        type="button"
                                                        disabled={revokingDeviceId !== null}
                                                        onClick={() => void revokeDevice(device)}
                                                        className={`${acceptanceBtn} min-h-9 disabled:cursor-not-allowed disabled:opacity-50`}
                                                    >
                                                        {revokingDeviceId === device.sessionId ? "Revoking…" : "Confirm revoke"}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={revokingDeviceId !== null}
                                                        onClick={() => setConfirmingRevokeId(null)}
                                                        className={`${baseBtn} min-h-9 disabled:cursor-not-allowed disabled:opacity-50`}
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            ) : (
                                                <button
                                                    type="button"
                                                    disabled={revokingDeviceId !== null}
                                                    onClick={() => setConfirmingRevokeId(device.sessionId)}
                                                    className={`${baseBtn} min-h-9 disabled:cursor-not-allowed disabled:opacity-50`}
                                                >
                                                    Revoke sync
                                                </button>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </div>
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
                        {isSubmitting
                            ? "Sending link…"
                            : isRecoveryMode
                                ? "Send recovery link"
                                : "Email me a sign-in link"}
                    </button>
                    <p className="text-xs text-mono-400">
                        {isRecoveryMode
                            ? "Recovery sends a fresh sign-in link only for an existing account. If you no longer control this inbox, recover it with your email provider."
                            : "We’ll email a one-time link. Your account is created the first time you sign in."}
                    </p>
                    <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => {
                            setIsRecoveryMode((current) => !current);
                            setStatusMessage(null);
                            setErrorMessage(null);
                        }}
                        className="text-left text-xs text-lavender-200 underline underline-offset-2 disabled:opacity-50"
                    >
                        {isRecoveryMode ? "Back to sign in" : "Recover an existing account"}
                    </button>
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
            {conflicts && conflicts.length > 0 && (
                <div className="space-y-3 border-t border-mono-500/30 pt-3" aria-live="polite">
                    <div>
                        <h3 className="text-sm font-semibold">Resolve conflicting changes</h3>
                        <p className="mt-1 text-xs text-mono-300">
                            Both versions are kept until you choose which one to keep.
                        </p>
                    </div>
                    <ul className="space-y-3">
                        {conflicts.map((conflict) => (
                            <li key={conflict.key} className="space-y-2 rounded-xl border border-mono-500/30 p-3">
                                <p className="text-sm font-medium">{tableLabel(conflict.table)}</p>
                                <div className="grid gap-2 text-xs text-mono-300 sm:grid-cols-2">
                                    <p><span className="text-mono-100">This device:</span> {versionLabel(conflict.table, conflict.local)}</p>
                                    <p><span className="text-mono-100">Synced version:</span> {versionLabel(conflict.table, conflict.server)}</p>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <button
                                        type="button"
                                        disabled={resolvingConflict !== null}
                                        onClick={() => void resolveConflict(conflict, "local")}
                                        className={`${acceptanceBtn} min-h-9 disabled:cursor-not-allowed disabled:opacity-50`}
                                    >
                                        Keep this device
                                    </button>
                                    <button
                                        type="button"
                                        disabled={resolvingConflict !== null}
                                        onClick={() => void resolveConflict(conflict, "server")}
                                        className={`${baseBtn} min-h-9 disabled:cursor-not-allowed disabled:opacity-50`}
                                    >
                                        Use synced version
                                    </button>
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </section>
    );
}
