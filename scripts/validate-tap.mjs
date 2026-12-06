#!/usr/bin/env node
import fs from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("Usage: validate-tap.mjs <tap-output-file>");
  process.exit(2);
}
const text = fs.readFileSync(file, "utf8");
const lines = text.split(/\r?\n/);

let plan = null;
const seen = new Set();
const duplicates = [];
let badLines = 0;
let bail = false;
let failed = 0;
let passed = 0;
let maxSeen = 0;

for (const line of lines) {
  const planMatch = line.match(/^1\.\.(\d+)\s*$/);
  if (planMatch) {
    if (plan !== null) {
      console.error("TAP ERROR: multiple plans");
      process.exit(1);
    }
    plan = Number(planMatch[1]);
    continue;
  }
  if (/^Bail out!/i.test(line)) {
    bail = true;
  }
  const m = line.match(/^(ok|not ok)\s+(\d+)?/);
  if (m) {
    const status = m[1];
    const num = m[2] ? Number(m[2]) : null;
    if (status === "ok") passed += 1;
    else failed += 1;
    if (num !== null) {
      if (seen.has(num)) duplicates.push(num);
      seen.add(num);
      if (num > maxSeen) maxSeen = num;
    } else {
      badLines += 1;
    }
  }
}

const errors = [];
if (plan === null) errors.push("missing plan");
if (bail) errors.push("bailout");
if (failed > 0) errors.push(`failed assertions=${failed}`);
if (duplicates.length > 0) errors.push(`duplicate assertion numbers=${duplicates.join(",")}`);
if (badLines > 0) errors.push(`unnumbered ok/not ok lines=${badLines}`);
const total = passed + failed;
if (plan !== null && total !== plan) errors.push(`plan mismatch plan=${plan} actual=${total}`);
if (plan !== null) {
  for (let i = 1; i <= plan; i += 1) {
    if (!seen.has(i)) {
      errors.push(`missing assertion number=${i}`);
      break;
    }
  }
}
if (maxSeen > (plan ?? maxSeen))
  errors.push(`assertion number exceeds plan maxSeen=${maxSeen} plan=${plan}`);

if (errors.length > 0) {
  console.error(`TAP INVALID: ${errors.join("; ")}`);
  console.error(`summary: plan=${plan ?? "none"} passed=${passed} failed=${failed} total=${total}`);
  process.exit(1);
}
console.log(`TAP VALID: plan=${plan} passed=${passed} failed=${failed} total=${total}`);
