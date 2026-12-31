#!/usr/bin/env bun
/**
 * ONE WAY TO READ A JOB (OR A STEP) OUT OF A WORKFLOW FILE, for every test that asserts something about ONE job.
 *
 * A workflow file can hold several jobs that repeat a step name (`serve-prod.yml` has the stable's
 * `deploy-to-server` and the server-only `deploy-server-pins`, each with a "Record the released commit" step), and a
 * test that takes the first occurrence in the FILE reads the wrong job the day a second one appears. Slice the job
 * first, then look inside it.
 *
 * As a module: `jobOf(workflowText, jobName)`, `stepOf(text, stepName)`.
 * As a command (for the shell tests): `bun workflow-job.mjs <workflow.yml> <job>` prints the job's text, exit 1 if
 * there is no such job.
 */
import { readFileSync } from 'node:fs';

/** The text of the job `name` (up to the next job at the same indentation), or null. */
export function jobOf(workflow, name) {
  const marker = `\n  ${name}:\n`;
  const at = workflow.indexOf(marker);
  if (at < 0) return null;
  const rest = workflow.slice(at + marker.length);
  const next = rest.search(/\n  [a-z][a-z0-9-]*:\n/);
  return workflow.slice(at, next < 0 ? undefined : at + marker.length + next);
}

/** The text of the step named `name` (up to the next `      - name:`), or null. */
export function stepOf(workflow, name) {
  const marker = `      - name: ${name}\n`;
  const at = workflow.indexOf(marker);
  if (at < 0) return null;
  const next = workflow.indexOf('\n      - name:', at + marker.length);
  return workflow.slice(at, next < 0 ? undefined : next);
}

if (import.meta.main) {
  const [file, job] = process.argv.slice(2);
  const text = file && job ? jobOf(readFileSync(file, 'utf8'), job) : null;
  if (text === null) {
    console.error(`workflow-job: no job ${job} in ${file}`);
    process.exit(1);
  }
  process.stdout.write(text.replace(/^\n/, '') + '\n');
}
