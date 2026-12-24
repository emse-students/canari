#!/usr/bin/env bun
/**
 * RERUN THE macOS JOBS THAT GITHUB NEVER STARTED (owner, 2026-12-25).
 *
 * GitHub's hosted macOS capacity runs out in bursts: a job on the `xcode-27` label sits queued, then
 * GitHub CANCELS it with no runner name and zero steps ("not acquired by Runner of type hosted even
 * after multiple attempts", community discussions 211885 and 215089, actions/runner#4833). It cost
 * the iOS release build of `v1.12.3-alpha.4` and `-alpha.5`, and a stable cannot deploy production
 * until the App Store holds the build. The cure is to ask again, and ONLY for that signature.
 *
 * THE SIGNATURE, read from the jobs API and never from log text: the job is `cancelled`, has no
 * runner (`runner_name` empty, `runner_id` 0 or null), and ran no step. The RUN is `failure`, not
 * `cancelled`: a human cancel or a concurrency group cancels the whole run (and its queued jobs look
 * identical, which is why the run's own conclusion is part of the test). Anything else is a real
 * failure and is never rerun: a job that started (steps > 0), one cancelled with a runner, a job that
 * is not one of the two iOS jobs.
 *
 * THE CAP IS DURABLE STATE, NOT A CLOCK: `run_attempt` of the run. A run is rerun only while its
 * attempt number is below MAX_ATTEMPTS, so three attempts in all, however often this sweep fires.
 * The window of runs read is a COUNT (the newest completed failures), never a time span.
 *
 * A RERUN IS A SIGNAL, NEVER A SILENT PATH: each one is a `::warning::` naming the run, job and
 * attempt, and the sweep ends with a counted summary line so the rate is visible.
 *
 * Usage: bun macos-never-started-rerun.mjs        (env: GH_TOKEN, REPO; optional DRY_RUN=1)
 * The decision (`decide`) is pure and is what `macos-never-started-rerun.test.mjs` feeds fixtures.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The only jobs ever rerun: release (`ios.yml` called from `release.yml`) and the pull-request compile. */
export const IOS_JOB_NAMES = ['App Store / Build iOS IPA', 'Compile iOS app'];
/** Total attempts a run may have; the sweep reruns only while `run_attempt` is below this. */
export const MAX_ATTEMPTS = 3;
/** The workflows whose runs hold those jobs. */
export const WORKFLOWS = ['release.yml', 'ci.yml'];
/** How many of the newest completed failed runs per workflow are read (a count, not a clock). */
export const RUN_WINDOW = 30;

/** True for a job GitHub cancelled before any runner took it. */
export function isNeverStarted(job) {
  const noRunner = !job.runner_name && !job.runner_id;
  const noSteps = !Array.isArray(job.steps) || job.steps.length === 0;
  return job.conclusion === 'cancelled' && noRunner && noSteps;
}

/**
 * Decide, for one completed run and its latest-attempt jobs, which jobs to rerun.
 * @returns {{rerun: object[], skipped: {job: string, reason: string}[]}}
 */
export function decide(run, jobs, maxAttempts = MAX_ATTEMPTS) {
  const rerun = [];
  const skipped = [];
  if (run.status !== 'completed' || run.conclusion !== 'failure') {
    // `cancelled` is a human or a concurrency group; anything else is not ours to judge.
    return { rerun, skipped: [{ job: '*', reason: `run is ${run.status}/${run.conclusion}` }] };
  }
  for (const job of jobs) {
    if (!IOS_JOB_NAMES.includes(job.name)) continue;
    if (!isNeverStarted(job)) {
      if (job.conclusion === 'cancelled' || job.conclusion === 'failure') {
        skipped.push({ job: job.name, reason: 'started or cancelled with a runner: a real failure' });
      }
      continue;
    }
    if ((run.run_attempt ?? 1) >= maxAttempts) {
      skipped.push({ job: job.name, reason: `attempt cap ${maxAttempts} reached` });
      continue;
    }
    rerun.push(job);
  }
  return { rerun, skipped };
}

function gh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
}

function ghJson(path) {
  return JSON.parse(gh(['api', path]));
}

function main() {
  const repo = process.env.REPO;
  if (!repo) {
    console.error('::error::REPO is not set');
    process.exit(2);
  }
  const dry = process.env.DRY_RUN === '1';
  console.log(`macos-never-started-rerun: sweeping ${WORKFLOWS.join(', ')} on ${repo} (dry=${dry})`);
  let reruns = 0;
  let errors = 0;
  for (const wf of WORKFLOWS) {
    let runs;
    try {
      runs = ghJson(
        `repos/${repo}/actions/workflows/${wf}/runs?status=failure&per_page=${RUN_WINDOW}`,
      ).workflow_runs;
    } catch (e) {
      errors += 1;
      console.log(`::error::cannot list runs of ${wf}: ${e.message}`);
      continue;
    }
    console.log(`${wf}: ${runs.length} failed run(s) read`);
    for (const run of runs) {
      let jobs;
      try {
        jobs = ghJson(`repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`).jobs;
      } catch (e) {
        errors += 1;
        console.log(`::error::cannot read jobs of run ${run.id}: ${e.message}`);
        continue;
      }
      const { rerun, skipped } = decide(run, jobs);
      for (const s of skipped) {
        if (s.job !== '*') console.log(`run ${run.id}: ${s.job} left alone (${s.reason})`);
      }
      for (const job of rerun) {
        console.log(
          `::warning::macOS job never started by GitHub, rerunning: run ${run.id} (${wf}) job "${job.name}" (${job.id}) attempt ${run.run_attempt} -> ${run.run_attempt + 1}`,
        );
        if (dry) continue;
        try {
          gh(['api', '-X', 'POST', `repos/${repo}/actions/jobs/${job.id}/rerun`]);
          reruns += 1;
        } catch (e) {
          errors += 1;
          console.log(`::error::rerun of job ${job.id} (run ${run.id}) refused: ${e.message}`);
        }
      }
    }
  }
  const line = `macos-never-started-rerun: ${reruns} job(s) rerun, ${errors} error(s)`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  if (errors > 0) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
