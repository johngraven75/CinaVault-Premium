import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const hasPwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;
const WORKFLOWS = [".github/workflows/v2-build-1-04-release.yml", ".github/workflows/windows-installer.yml"];

// Returns the `run: |` body of every step that declares `shell: pwsh`.
export function pwshRunBlocks(yamlText) {
  const lines = yamlText.split(/\r?\n/);
  const blocks = [];
  let stepStart = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*- (name|uses|run|id):/.test(lines[i])) stepStart = i;
    const run = /^(\s*)run: \|\s*$/.exec(lines[i]);
    if (!run || stepStart < 0) continue;
    const header = lines.slice(stepStart, i).join("\n");
    if (!/^\s*shell: pwsh\s*$/m.test(header)) continue;
    const indent = run[1].length;
    const body = [];
    let j = i + 1;
    for (; j < lines.length; j += 1) {
      const line = lines[j];
      if (line.trim() !== "" && line.length - line.trimStart().length <= indent) break;
      body.push(line);
    }
    // YAML strips the block's common indentation; do the same so here-strings stay valid.
    const margin = Math.min(...body.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length));
    const name = /- name: (.+)/.exec(header)?.[1] ?? `line ${i + 1}`;
    blocks.push({ name, script: body.map((line) => line.slice(margin)).join("\n").trimEnd() });
    i = j - 1;
  }
  return blocks;
}

test("pwshRunBlocks finds only PowerShell run blocks", () => {
  const yaml = [
    "steps:",
    "  - name: First",
    "    shell: pwsh",
    "    run: |",
    "      Write-Host one",
    "      Write-Host two",
    "  - name: Second",
    "    shell: bash",
    "    run: |",
    "      echo three",
  ].join("\n");
  assert.deepEqual(pwshRunBlocks(yaml), [{ name: "First", script: "Write-Host one\nWrite-Host two" }]);
});

test("release workflows contain the installer build step", () => {
  const names = pwshRunBlocks(fs.readFileSync(WORKFLOWS[0], "utf8")).map((block) => block.name);
  assert.ok(names.includes("Build Windows installers"), `found: ${names.join(", ")}`);
});

test("Windows installer retries only verified-download hash failures", { skip: !hasPwsh && "pwsh not installed" }, () => {
  const { script } = pwshRunBlocks(fs.readFileSync(WORKFLOWS[1], "utf8"))
    .find((block) => block.name === "Build Windows Installers");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cv-installer-retry-"));
  const stub = path.join(dir, "npx.cjs");
  const runner = path.join(dir, "build.ps1");
  fs.writeFileSync(stub, `
    const fs = require("node:fs");
    const state = JSON.parse(fs.readFileSync(process.env.TEST_STATE, "utf8"));
    state.args.push(process.argv.slice(2));
    const result = state.results[state.args.length - 1];
    fs.writeFileSync(process.env.TEST_STATE, JSON.stringify(state));
    console.error(result.message);
    process.exit(result.code);
  `);
  fs.writeFileSync(runner, `
    $ErrorActionPreference = 'Stop'
    function npx { & $env:NODE_EXE $env:NPX_STUB @args }
    function Start-Sleep { param($Seconds) Write-Host "sleep $Seconds" }
    ${script}
  `);

  const mismatch = { code: 1, message: "failed to bundle project: hash mismatch of downloaded file" };
  const success = { code: 0, message: "built installers" };
  const other = { code: 42, message: "compiler failed" };
  try {
    for (const [results, expectedCalls, succeeds] of [
      [[success], 1, true],
      [[mismatch, success], 2, true],
      [[mismatch, mismatch, mismatch], 3, false],
      [[other, success], 1, false],
      [[mismatch, other, success], 2, false],
    ]) {
      const statePath = path.join(dir, "state.json");
      fs.writeFileSync(statePath, JSON.stringify({ results, args: [] }));
      const result = spawnSync("pwsh", ["-NoProfile", "-File", runner], {
        encoding: "utf8",
        env: {
          ...process.env,
          NODE_EXE: process.execPath,
          NPX_STUB: stub,
          TEST_STATE: statePath,
          CINAVAULT_SIGNING_CONFIG: "signing config.json",
        },
      });
      const { args } = JSON.parse(fs.readFileSync(statePath, "utf8"));
      assert.equal(result.status === 0, succeeds, result.stdout + result.stderr);
      assert.equal(args.length, expectedCalls, result.stdout + result.stderr);
      for (const call of args) {
        assert.deepEqual(call, [
          "--no-install", "tauri", "build", "--target", "x86_64-pc-windows-msvc",
          "--config", "signing config.json",
        ]);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("every PowerShell step in the release workflows parses", { skip: !hasPwsh && "pwsh not installed" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cv-pwsh-parse-"));
  const checker = path.join(dir, "parse.ps1");
  fs.writeFileSync(
    checker,
    [
      "param([string]$Path)",
      "$tokens = $null; $errors = $null",
      "[System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$errors) | Out-Null",
      "$errors | ForEach-Object { \"line $($_.Extent.StartLineNumber): $($_.Message)\" }",
    ].join("\n"),
  );
  const failures = [];
  for (const workflow of WORKFLOWS) {
    for (const [index, block] of pwshRunBlocks(fs.readFileSync(workflow, "utf8")).entries()) {
      const file = path.join(dir, `step-${index}.ps1`);
      fs.writeFileSync(file, block.script);
      const result = spawnSync("pwsh", ["-NoProfile", "-File", checker, file], { encoding: "utf8" });
      const errors = result.stdout.trim();
      if (result.status !== 0 || errors) failures.push(`${workflow} › ${block.name}: ${errors || result.stderr}`);
    }
  }
  assert.deepEqual(failures, []);
});
