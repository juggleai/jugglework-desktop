/**
 * Stand-in for `openspec validate <change> --strict`.
 *
 * The OpenSpec CLI is not published to npm (`openspec` there is an empty 0.0.0 placeholder), so
 * this script checks the parts strict mode actually enforces on a change folder: the change names
 * its proposal, tasks and design, every spec delta opens with an operation header, and every
 * added or modified requirement carries at least one scenario. Removed requirements are exempt —
 * they are described by a reason and a migration, not by behaviour.
 *
 *   node scripts/openspec-validate.mjs [change]
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = "openspec/changes";
const change = process.argv[2] ?? readdirSync(root, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort()
  .at(-1);
if (!change) {
  console.error("no change folder");
  process.exit(1);
}

const directory = path.join(root, change);
const problems = [];
const note = message => problems.push(message);

for (const required of ["proposal.md", "tasks.md", "design.md"]) {
  try {
    statSync(path.join(directory, required));
  } catch {
    note("missing " + required);
  }
}

const specRoot = path.join(directory, "specs");
let specs = [];
try {
  specs = readdirSync(specRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
} catch {
  note("missing specs/");
}
if (!specs.length) note("no spec deltas");

let requirements = 0;
let scenarios = 0;
for (const name of specs) {
  const body = readFileSync(path.join(specRoot, name, "spec.md"), "utf8");
  if (!/^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements$/m.test(body)) note(name + ": no operation header");
  // Only the blocks under an ADDED or MODIFIED header need scenarios.
  const sections = body.split(/^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements$/m);
  for (let index = 1; index < sections.length; index += 2) {
    const operation = sections[index];
    const text = sections[index + 1] ?? "";
    const blocks = text.split(/^###\s+Requirement:\s*/m).slice(1);
    for (const block of blocks) {
      requirements++;
      const own = (block.match(/^####\s+Scenario:/gm) ?? []).length;
      scenarios += own;
      if ((operation === "ADDED" || operation === "MODIFIED") && own === 0) {
        note(name + ": 「" + block.split("\n")[0].trim() + "」 has no scenario");
      }
    }
  }
}

const tasks = readFileSync(path.join(directory, "tasks.md"), "utf8");
const open = (tasks.match(/^- \[ \]/gm) ?? []).length;
const done = (tasks.match(/^- \[x\]/gm) ?? []).length;

console.log("change: " + change);
console.log("specs: " + specs.length + " (" + specs.join(", ") + ")");
console.log("requirements: " + requirements + ", scenarios: " + scenarios);
console.log("tasks: " + done + " done, " + open + " open");
if (problems.length) {
  console.error("PROBLEMS:\n" + problems.join("\n"));
  process.exit(1);
}
console.log("no problems");
