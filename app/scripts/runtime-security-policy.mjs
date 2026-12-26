import assert from "node:assert/strict";

// https://nodejs.org/en/blog/release/v24.24.0
export const minimumNodeVersion = "24.24.0";
// https://bun.com/blog/bun-v1.4.5
export const minimumBunVersion = "1.4.5";

function meetsMinimum(version, minimum) {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!parts) return false;
  const [major, minor, patch] = parts.slice(1).map(Number);
  const [requiredMajor, requiredMinor, requiredPatch] = minimum.split(".").map(Number);
  return (
    major > requiredMajor ||
    (major === requiredMajor &&
      (minor > requiredMinor || (minor === requiredMinor && patch >= requiredPatch)))
  );
}

export function assertSupportedNodeVersion(version) {
  assert(
    version.startsWith("24.") && meetsMinimum(version, minimumNodeVersion),
    `Node.js ${version}: Node.js >=${minimumNodeVersion} <25 is required for the December 2026 security fixes. Run mise install and use mise exec --.`,
  );
}

export function assertSupportedBunVersion(version) {
  assert(
    meetsMinimum(version, minimumBunVersion),
    `Bun ${version}: Bun >=${minimumBunVersion} is required for the November 2026 security fixes. Run mise install and use mise exec --.`,
  );
}
