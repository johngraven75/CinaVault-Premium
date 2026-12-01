import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ui = readFileSync("src/components/tabs/SecurityTab.tsx", "utf8");
const vpn = readFileSync("src-tauri/src/vpn.rs", "utf8");
const profiles = readFileSync("src-tauri/src/vpn_profile_store.rs", "utf8");

test("WireGuard UI gives truthful persistent readiness and verified-default feedback", () => {
  // Readiness copy is three-state since the engine-source rework (cf36a8f):
  // an official client verified under Program Files, a bundled-only engine
  // (which must NOT be reported as an installed client), or nothing available.
  // The original two-state label "Official engine verified" (78a99e4) claimed
  // verification whenever anything was installed, bundled engine included.
  assert.match(ui, /Official client installed and verified/);
  assert.match(ui, /Bundled engine only — official client not installed/);
  assert.match(ui, /Official engine unavailable/);
  assert.match(ui, /Install official WireGuard/);
  assert.match(ui, /role="alert"/);
  assert.match(ui, /vpn_select_default/);
  assert.match(ui, /Save as verified default/);
  assert.doesNotMatch(ui, /profile\.path/);
});

test("WireGuard backend keeps startup bounded, cleanup explicit, and summaries secret-safe", () => {
  assert.match(vpn, /Duration::from_secs\(15\)/);
  assert.match(vpn, /cleanup\(\)\.await/);
  // Handshake verification now lives in the elevated connect script (#176):
  // the tunnel only counts as up after a logged handshake response, and is
  // uninstalled with EXIT_NO_HANDSHAKE when none arrives.
  assert.match(vpn, /handshake response/);
  assert.match(vpn, /EXIT_NO_HANDSHAKE/);
  assert.match(vpn, /uninstalltunnelservice/);
  assert.match(profiles, /successful manual connection verification first/);
  const summary = profiles.slice(
    profiles.indexOf("pub struct StoredVpnProfile"),
    profiles.indexOf("struct ProfileState"),
  );
  assert.doesNotMatch(summary, /private_key|PrivateKey|path:/);
});
