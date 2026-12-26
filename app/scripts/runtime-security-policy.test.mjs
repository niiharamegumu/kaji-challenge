import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  assertSupportedBunVersion,
  assertSupportedNodeVersion,
  minimumBunVersion,
  minimumNodeVersion,
} from "./runtime-security-policy.mjs";

for (const version of ["24.24.0", "24.24.1", "24.25.0"]) {
  test(`accepts supported patched Node.js ${version}`, () => {
    assert.doesNotThrow(() => assertSupportedNodeVersion(version));
  });
}

for (const version of [
  "24.22.1",
  "24.22.2",
  "24.22.3",
  "24.21.99",
  "24.23.99",
  "22.23.5",
  "25.0.0",
  "26.13.1",
  "24.24.0-rc.1",
  "24.24",
  "invalid",
]) {
  test(`rejects unpatched or unsupported Node.js ${version}`, () => {
    assert.throws(() => assertSupportedNodeVersion(version), /December 2026 security fixes/);
  });
}

for (const version of ["1.4.5", "1.4.6", "1.5.0"]) {
  test(`accepts patched Bun ${version}`, () => {
    assert.doesNotThrow(() => assertSupportedBunVersion(version));
  });
}

for (const version of ["0.9.9", "1.3.99", "1.4.4", "1.4.5-rc.1", "1.4", "invalid"]) {
  test(`rejects unpatched or invalid Bun ${version}`, () => {
    assert.throws(() => assertSupportedBunVersion(version), /November 2026 security fixes/);
  });
}

test("keeps the runtime requirements aligned with package.json", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.engines.node, `>=${minimumNodeVersion} <25`);
  assert.equal(manifest.engines.bun, `>=${minimumBunVersion}`);
  assert.equal(manifest.packageManager, `bun@${minimumBunVersion}`);
});
