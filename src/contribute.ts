// Contribute — stream a save (PR or direct commit) from app code
// (UI_AS_APPS_SPEC §5.1, CONTRIBUTE_SPEC). The host runs the *existing*
// contribution orchestrator and streams its stages back; this is the typed
// front door over `protocolStream`.
//
// The OAuth token never reaches here — it stays on the host. The app passes a
// commit message + save mode and watches stages go by; the host owns the token,
// the GitHub API calls, and the user-facing consent.
import { protocolStream } from './protocolStream';
import { PROTOCOL_CONTRIBUTE } from './generated/protocol';

/** The save strategy. `direct` requires the first-party `contribute:direct`
 *  capability and a scarier consent line — a `contribute:any` app asking for it
 *  is REJECTED (`forbidden`), never silently downgraded to a PR (threat T11). */
export type ContributeMode = 'pr' | 'direct';

/** The recovery a recoverable save error offers (CONTRIBUTE_SPEC §12), so an app
 *  renders the specified action instead of a generic "try again". Mirrors the
 *  host orchestrator's `RecoveryAction`.
 *  - `retry` — the failed step is idempotent; re-running the save is safe.
 *  - `use-different-name` — a branch with that name exists and is not this
 *    session's lineage; renaming (or, for a caller-supplied name, the §8.8 gated
 *    force-update) is the only way on.
 *  - `open-pr` — the branch was pushed but opening the PR failed; resume with the
 *    event's `openPR` context (CT-6), never re-push.
 *  - `switch-to-pr` — a direct commit was rejected as a non-fast-forward; offer a
 *    new branch + PR instead (CT-3). On a `git` target (no pull requests) it
 *    offers a commit to a new branch.
 *  - `refresh-and-retry` — `git` targets only: the mounted branch moved on the
 *    server. Offer to refresh to its head and commit again, with
 *    {@link ContributeOptions.refreshFirst}; only the user starts it
 *    (GIT_SERVE_SPEC §8a). */
export type RecoveryAction = 'retry' | 'use-different-name' | 'open-pr' | 'switch-to-pr' | 'refresh-and-retry';

/** Identifiers for the `open-pr` resume: the branch already exists on the push
 *  repo (the upstream or the user's fork) and only the PR is missing. `head` is
 *  the PR head ref (`branch` or `forkOwner:branch`). Minted by the host; an app
 *  passes it back unchanged in {@link ContributeOptions.resume}. */
export interface OpenPRResumeContext {
  pushOwner: string;
  repository: string;
  branchName: string;
  base: string;
  head: string;
}

/** A stage emitted as the contribution runs. Mirrors the host orchestrator's
 *  event union; carries progress metadata only — never the token or file blobs. */
export type ContributionEvent =
  | { stage: 'auth-check' }
  | { stage: 'diff-compute' }
  | { stage: 'permission-check' }
  | { stage: 'install-required'; targetOwner: string; targetRepo: string; installUrl: string }
  | { stage: 'conflict-check' }
  | { stage: 'fork-prepare'; forkOwner: string; alreadyExists: boolean }
  | { stage: 'upload-blob'; path: string; index: number; total: number }
  | { stage: 'create-tree' }
  | { stage: 'create-commit' }
  | { stage: 'create-branch'; branchName: string }
  | { stage: 'create-pr' }
  | { stage: 'pr-updated'; prNumber: number; prUrl: string; commitSha: string }
  | { stage: 'commit-pushed'; ref: string; commitSha: string }
  | {
      stage: 'switch-branch';
      /** `git` when the save made a new branch on a git-serve server (GIT_SERVE_SPEC §8a). */
      provider: 'github' | 'git';
      pushOwner: string;
      repository: string;
      branchName: string;
    }
  | { stage: 'done'; prUrl?: string; prNumber?: number; commitSha: string }
  | { stage: 'warning'; message: string; details?: unknown }
  | {
      stage: 'error';
      message: string;
      recoverable: boolean;
      /** The specific recovery to offer. Absent ⇒ the generic recoverable surface. */
      recovery?: RecoveryAction;
      /** Present only with `recovery === 'open-pr'`: the existing branch to open a PR for. */
      openPR?: OpenPRResumeContext;
    };

/** The settled outcome (the stream's return value). */
export interface ContributionResult {
  prUrl?: string;
  prNumber?: number;
  commitSha: string;
  treeSha: string;
  branchName: string;
  /** On a `git` target every save is `direct-commit`: to the mounted branch, or to
   *  the new branch `branchName` names (a `switch-branch` event precedes `done`
   *  then). There is no pull request (GIT_SERVE_SPEC §8a). */
  mode: 'direct-commit' | 'new-branch-pr' | 'extend-existing';
}

/** Options for a contribution: the commit message, save {@link ContributeMode},
 *  (PR mode) an optional branch name, and the transcript request hint. */
export interface ContributeOptions {
  /** The commit message / PR title. */
  commitMessage: string;
  /** `'pr'` (default) opens a PR; `'direct'` commits to the branch and needs
   *  the first-party `contribute:direct` capability. On a `git` target
   *  (`VcsTarget.provider`, GIT_SERVE_SPEC §8a) there is no PR: `'pr'` commits to
   *  the new branch `branchName` names, and `'direct'` to the mounted branch. */
  mode?: ContributeMode;
  /** Override the generated branch name (PR mode). On a `git` target it is
   *  required in PR mode: there is no generated name, and the host refuses an
   *  empty one with `invalid`. */
  branchName?: string;
  /** CONTRIBUTE_TRANSCRIPT_SPEC §4 R-CT-5: the "Commit session transcript"
   *  checkbox's sole effect — a boolean request HINT, never bytes/path/render
   *  (R-CT-6). The host's disclosure review remains the consent (R-CT-7) and
   *  the hint is spent per contribution (R-CT-8). */
  transcriptRequested?: boolean;
  /** CONTRIBUTE_SPEC §8.8: update a caller-supplied branch that already exists.
   *  Offer it only after a `use-different-name` error on a name the user typed;
   *  the host's lineage gate (CT-4) still decides whether the update is allowed.
   *  GitHub targets only: the host refuses it on a `git` target with `invalid`. */
  forceUpdateBranch?: boolean;
  /** `git` targets only, with `mode: 'direct'`: refresh the copy to the mounted
   *  branch's head on the server, then commit to it. Offer it only after a
   *  `refresh-and-retry` error; the host refuses it on any other target
   *  (GIT_SERVE_SPEC §8a). */
  refreshFirst?: boolean;
  /** Resume instead of a fresh save. `open-pr` opens the PR for the branch a
   *  failed attempt already pushed (CT-6), using the error event's `openPR`
   *  context unchanged; the host refuses a context it did not mint for this app. */
  resume?: { kind: 'open-pr'; context: OpenPRResumeContext };
}

/**
 * Save the current working tree, streaming each stage.
 *
 * ```ts
 * for await (const ev of contribute({ commitMessage: 'Edit post' })) {
 *   if (ev.stage === 'done') console.log(ev.prUrl);
 * }
 * ```
 *
 * Yields {@link ContributionEvent}s and returns a {@link ContributionResult}.
 * Throws a `StreamError` (`.code`) if the host rejects the request — notably
 * `forbidden` when a `contribute:any` app asks for `mode: 'direct'` (T11).
 */
export function contribute(opts: ContributeOptions): AsyncGenerator<ContributionEvent, ContributionResult, void> {
  return protocolStream<ContributionEvent, ContributionResult>(PROTOCOL_CONTRIBUTE, 'run', [opts]);
}
