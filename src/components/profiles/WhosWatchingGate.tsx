// "Who's watching?" — the launch gate shown when household profiles are on
// and more than one profile exists (UX review F3). Choosing a profile uses
// the same switch path (and PIN rules) as the header switcher; the choice
// is remembered for the session, so the gate appears once per launch.
import { useCallback, useEffect, useState } from "react";
import type { JSX } from "react";
import { Lock } from "lucide-react";

import { useFeature } from "../../features/featureFlags";
import {
  pinError,
  profileInitials,
  switchNeedsPin,
  type ParentalStatus,
  type Profile,
} from "../../features/profileLogic.ts";
import {
  activeProfile,
  listProfiles,
  parentalStatus,
  switchProfile,
} from "../../services/profiles";
import { useAppStore } from "../../store/appStore";

const SESSION_KEY = "cinavault:whos-watching-done";

export default function WhosWatchingGate(): JSX.Element | null {
  const { enabled } = useFeature("user_profiles");
  const addStatusMessage = useAppStore((state) => state.addStatusMessage);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [active, setActive] = useState<Profile | null>(null);
  const [parental, setParental] = useState<ParentalStatus | null>(null);
  const [ready, setReady] = useState(false);
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(SESSION_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [pinFor, setPinFor] = useState<Profile | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || dismissed) return;
    let live = true;
    void (async () => {
      try {
        const [list, current, status] = await Promise.all([
          listProfiles(),
          activeProfile(),
          parentalStatus(),
        ]);
        if (!live) return;
        setProfiles(list);
        setActive(current);
        setParental(status);
        setReady(true);
        if (list.length < 2) {
          try {
            sessionStorage.setItem(SESSION_KEY, "true");
          } catch {
            /* session storage unavailable — the gate simply re-evaluates */
          }
          setDismissed(true);
        }
      } catch {
        if (live) setDismissed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [enabled, dismissed]);

  const finish = useCallback(() => {
    try {
      sessionStorage.setItem(SESSION_KEY, "true");
    } catch {
      /* ignore */
    }
    setDismissed(true);
  }, []);

  const choose = async (target: Profile, withPin?: string) => {
    if (!withPin && switchNeedsPin(active, target, parental)) {
      setPinFor(target);
      setPin("");
      setError(null);
      return;
    }
    try {
      const profile = await switchProfile(target.id, withPin);
      setActive(profile);
      addStatusMessage(`Watching as ${profile.name}`);
      finish();
    } catch (err) {
      setError(String(err));
    }
  };

  const submitPin = () => {
    const problem = pinError(pin);
    if (problem) {
      setError(problem);
      return;
    }
    if (pinFor) void choose(pinFor, pin.trim());
  };

  if (!enabled || dismissed || !ready || profiles.length < 2) return null;

  return (
    <div
      className="fixed inset-0 z-[105] flex items-center justify-center bg-black/85 p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Who's watching?"
    >
      <div className="w-full max-w-2xl text-center">
        <h2 className="text-3xl font-black tracking-tight text-white">
          Who&rsquo;s watching?
        </h2>
        <p className="mt-2 text-sm text-cv-subtext">
          Each profile keeps its own Continue Watching, watchlist and history.
        </p>

        <div className="mt-8 flex flex-wrap items-start justify-center gap-5">
          {profiles.map((profile) => (
            <button
              key={profile.id}
              type="button"
              onClick={() => void choose(profile)}
              className="group flex w-28 flex-col items-center gap-2 outline-none"
              aria-label={`Watch as ${profile.name}`}
            >
              <span
                className="grid h-20 w-20 place-items-center rounded-2xl text-2xl font-black text-white shadow-lg transition group-hover:scale-105 group-focus-visible:ring-2 group-focus-visible:ring-[var(--cv-accent)]"
                style={{ background: profile.color || "var(--cv-accent)" }}
              >
                {profileInitials(profile.name)}
              </span>
              <span className="flex items-center gap-1 text-sm font-semibold text-cv-text">
                {profile.name}
                {profile.restricted && <Lock size={12} className="text-cv-subtext" />}
              </span>
              {active?.id === profile.id && (
                <span className="text-[11px] text-cv-subtext">Last used</span>
              )}
            </button>
          ))}
        </div>

        {pinFor && (
          <form
            className="mx-auto mt-8 flex max-w-xs items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              submitPin();
            }}
          >
            <label className="sr-only" htmlFor="cv-gate-pin">
              Parental PIN for {pinFor.name}
            </label>
            <input
              id="cv-gate-pin"
              type="password"
              inputMode="numeric"
              autoFocus
              value={pin}
              onChange={(event) => setPin(event.target.value)}
              placeholder={`PIN for ${pinFor.name}`}
              className="cv-input min-w-0 flex-1 text-sm"
            />
            <button type="submit" className="cv-btn cv-btn-primary text-sm">
              Unlock
            </button>
          </form>
        )}
        {error && (
          <p role="alert" className="mt-4 text-sm text-red-300">
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={finish}
          className="mt-10 text-xs font-semibold text-cv-subtext underline-offset-4 hover:text-cv-text hover:underline"
        >
          Continue as {active?.name ?? "the current profile"}
        </button>
      </div>
    </div>
  );
}
