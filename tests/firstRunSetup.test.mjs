import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  FIRST_RUN_SETTING_KEY,
  FIRST_RUN_STEPS,
  buildKeylessProviders,
  buildSetupProviders,
  configuredProviderIds,
  initialKeyState,
  interpretTestResult,
  isFirstRunComplete,
  isLastStep,
  maskKey,
  nextStep,
  previousStep,
  shouldShowFirstRunSetup,
  validateApiKeyInput,
} from "../src/services/firstRunSetup.ts";
import {
  ADULT_KEYLESS_PROVIDERS,
  ADULT_SETUP_PROVIDERS,
} from "../src/services/firstRunAdultProviders.ts";

test("wizard walks welcome → metadata → vision → household → done and clamps at the ends", () => {
  assert.deepEqual([...FIRST_RUN_STEPS], ["welcome", "metadata", "vision", "household", "done"]);
  assert.equal(nextStep("welcome"), "metadata");
  assert.equal(nextStep("metadata"), "vision");
  assert.equal(nextStep("vision"), "household");
  assert.equal(nextStep("household"), "done");
  assert.equal(nextStep("done"), "done");
  assert.equal(previousStep("welcome"), "welcome");
  assert.equal(previousStep("done"), "household");
  assert.equal(isLastStep("done"), true);
  assert.equal(isLastStep("vision"), false);
});

test("the setup is shown until first_run_setup_complete is \"true\"", () => {
  assert.equal(FIRST_RUN_SETTING_KEY, "first_run_setup_complete");
  assert.equal(shouldShowFirstRunSetup(null), true);
  assert.equal(shouldShowFirstRunSetup(undefined), true);
  assert.equal(shouldShowFirstRunSetup(""), true);
  assert.equal(shouldShowFirstRunSetup("false"), true);
  assert.equal(shouldShowFirstRunSetup("true"), false);
  assert.equal(isFirstRunComplete(" TRUE "), true);
});

test("store-safe edition never lists adult providers", () => {
  // The full edition asks only for adult keys; TMDb/OMDb are not in use.
  const full = buildSetupProviders(false, ADULT_SETUP_PROVIDERS).map((p) => p.id);
  assert.deepEqual(full, ["tpdb", "stashdb"]);
  const safe = buildSetupProviders(true, ADULT_SETUP_PROVIDERS);
  assert.deepEqual(safe.map((p) => p.id), ["tmdb", "omdb", "fanart"]);
  assert.ok(safe.every((p) => !p.adult));

  assert.deepEqual(
    buildKeylessProviders(false, ADULT_KEYLESS_PROVIDERS).map((p) => p.name),
    ["IAFD", "PGMA bridge"],
  );
  assert.deepEqual(
    buildKeylessProviders(true, ADULT_KEYLESS_PROVIDERS).map((p) => p.name),
    ["TVMaze", "Cinemeta"],
  );
  // Non-adult entries passed in the adult slot are ignored either way.
  assert.equal(
    buildSetupProviders(false, [{ ...ADULT_SETUP_PROVIDERS[0], adult: false }]).length,
    0,
  );
});

test("the full edition never requests regular provider keys", () => {
  const ids = buildSetupProviders(false, ADULT_SETUP_PROVIDERS).map((p) => p.id);
  for (const regular of ["tmdb", "omdb", "fanart"]) assert.ok(!ids.includes(regular), regular);
  const keyless = buildKeylessProviders(false, ADULT_KEYLESS_PROVIDERS).map((p) => p.id);
  for (const regular of ["tvmaze", "cinemeta"]) assert.ok(!keyless.includes(regular), regular);
});

test("the wizard component keeps adult provider names out of its own source", () => {
  const wizard = readFileSync(
    new URL("../src/components/setup/FirstRunSetup.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(wizard, /ThePornDB|StashDB/);
  assert.match(wizard, /IS_STORE_SAFE \? \[\] : ADULT_SETUP_PROVIDERS/);
  assert.match(wizard, /"run_library_enrichment", \{ renameFiles: false \}/);
  assert.match(wizard, /"set_api_key", \{ provider: providerId, apiKey/);
  assert.match(wizard, /createSerialSaver\(/);
  assert.match(wizard, /"test_api_key", \{/);
});

test("key validation, test interpretation and masking", () => {
  const tmdb = buildSetupProviders(true).find((p) => p.id === "tmdb");
  assert.ok(tmdb, "store-safe still lists TMDb");
  assert.equal(validateApiKeyInput(tmdb, "   ").ok, false);
  assert.match(validateApiKeyInput(tmdb, "abc def ghi jkl mno").message, /spaces/);
  assert.match(validateApiKeyInput(tmdb, "short").message, /too short/);
  assert.deepEqual(validateApiKeyInput(tmdb, " 0123456789abcdef0123 "), { ok: true, message: null });

  assert.equal(interpretTestResult(tmdb, { provider: "tmdb", valid: true }).status, "valid");
  assert.equal(interpretTestResult(tmdb, { provider: "tmdb", valid: false }).status, "invalid");
  assert.equal(interpretTestResult(tmdb, null).status, "invalid");

  assert.deepEqual([...configuredProviderIds({ tmdb: "ab...yz", omdb: "", TPDB: "****" })], ["tmdb", "tpdb"]);
  assert.deepEqual([...configuredProviderIds(null)], []);
  assert.equal(initialKeyState(true).status, "saved");
  assert.equal(initialKeyState(false).status, "empty");

  assert.equal(maskKey("abc"), "••••");
  assert.equal(maskKey("abcdefgh"), "ab••••gh");
});

test("serial saver keeps the newest key when an older save finishes last", async () => {
  const { createSerialSaver } = await import("../src/services/firstRunSetup.ts");
  const stored = new Map();
  const releases = [];
  // Each save waits until the test releases it, in an order the test chooses.
  const saver = createSerialSaver((id, value) =>
    new Promise((resolve) => releases.push(() => { stored.set(id, value); resolve(true); })),
  );
  const first = saver("tmdb", "old-key");
  const second = saver("tmdb", "new-key");
  await new Promise((r) => setImmediate(r));
  // Only the first save has started: the second waits for it.
  assert.equal(releases.length, 1);
  releases[0]();
  assert.deepEqual(await first, { saved: true, latest: false });
  await new Promise((r) => setImmediate(r));
  releases[1]();
  assert.deepEqual(await second, { saved: true, latest: true });
  assert.equal(stored.get("tmdb"), "new-key");
});

test("serial saver keeps going after a failed save", async () => {
  const { createSerialSaver } = await import("../src/services/firstRunSetup.ts");
  let calls = 0;
  const saver = createSerialSaver(async () => {
    calls += 1;
    if (calls === 1) throw new Error("keyring locked");
    return true;
  });
  await assert.rejects(saver("tpdb", "a"), /keyring locked/);
  assert.deepEqual(await saver("tpdb", "b"), { saved: true, latest: true });
});

test("the wizard never opens while the vault would discard its writes", async () => {
  const { isVaultBlockingSetup, shouldOpenFirstRunSetup } = await import(
    "../src/services/firstRunSetup.ts"
  );
  const locked = { configured: true, unlocked: false, needsSetup: false };
  const needsSetup = { configured: false, unlocked: false, needsSetup: true };
  const unlocked = { configured: true, unlocked: true, needsSetup: false };
  const legacy = { configured: false, unlocked: false, needsSetup: false };

  assert.equal(isVaultBlockingSetup(locked), true);
  assert.equal(isVaultBlockingSetup(needsSetup), true);
  assert.equal(isVaultBlockingSetup(unlocked), false);
  assert.equal(isVaultBlockingSetup(legacy), false);
  assert.equal(isVaultBlockingSetup(null), false);

  // Locked or not-yet-set-up vault: even an unset flag must not open the
  // wizard — its saves would land in the throwaway placeholder database.
  assert.equal(shouldOpenFirstRunSetup(locked, null), false);
  assert.equal(shouldOpenFirstRunSetup(needsSetup, null), false);
  // Unlocked / legacy / no back end: the stored flag decides, as before.
  assert.equal(shouldOpenFirstRunSetup(unlocked, null), true);
  assert.equal(shouldOpenFirstRunSetup(unlocked, "true"), false);
  assert.equal(shouldOpenFirstRunSetup(legacy, null), true);
  assert.equal(shouldOpenFirstRunSetup(null, "true"), false);
});

test("setup completion round-trips: what Finish writes is what boot reads", async () => {
  const { FIRST_RUN_SETTING_KEY, isFirstRunComplete, shouldOpenFirstRunSetup } =
    await import("../src/services/firstRunSetup.ts");
  // A stand-in for the backend settings table: one key, written once by
  // the wizard's markComplete, read back by the next launch's boot check.
  const settings = new Map();
  const unlocked = { configured: true, unlocked: true, needsSetup: false };
  assert.equal(shouldOpenFirstRunSetup(unlocked, settings.get(FIRST_RUN_SETTING_KEY) ?? null), true);
  settings.set(FIRST_RUN_SETTING_KEY, "true");
  const readBack = settings.get(FIRST_RUN_SETTING_KEY) ?? null;
  assert.equal(isFirstRunComplete(readBack), true);
  assert.equal(shouldOpenFirstRunSetup(unlocked, readBack), false);
});

test("the wizard component consults the vault before the setup flag", () => {
  const component = readFileSync("src/components/setup/FirstRunSetup.tsx", "utf8");
  const vaultCheck = component.indexOf('invoke<VaultStatus>("vault_status")');
  const settingCheck = component.indexOf('invoke<string | null>("get_setting"');
  assert.ok(vaultCheck >= 0, "boot check must query vault_status");
  assert.ok(settingCheck > vaultCheck, "vault state must be known before the flag is read");
  assert.match(component, /shouldOpenFirstRunSetup\(vault, value\)/);
  // Finish/Skip write the same key the boot check reads.
  assert.match(component, /invoke\("set_setting", \{ key: FIRST_RUN_SETTING_KEY, value: "true" \}\)/);
});

test("the vault persists setup state: seal on exit, no unlock data loss", () => {
  const vault = readFileSync("src-tauri/src/vault.rs", "utf8");
  const lib = readFileSync("src-tauri/src/lib.rs", "utf8");
  const commands = readFileSync("src-tauri/src/vault_commands.rs", "utf8");
  // Unlock must recover the freshest copy instead of deleting an
  // unsealed session database (the lost-setup root cause).
  assert.match(vault, /SessionRecovery::KeepSession/);
  assert.match(vault, /pub fn session_recovery/);
  // Quitting the app seals an unlocked vault, so the next unlock has a
  // sealed database to restore.
  assert.match(commands, /pub fn seal_vault_on_exit/);
  assert.match(lib, /RunEvent::ExitRequested/);
  assert.match(lib, /seal_vault_on_exit\(app_handle\)/);
});
