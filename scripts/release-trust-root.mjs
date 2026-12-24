#!/usr/bin/env node
/*
 * Commit a release's integrity trust root, tag it, and bring it to `main`, without
 * moving the tree that was built (SDK_PACKAGING_SPEC §5.2.1, R3-1326).
 *
 * The release job waits for a person's approval, so `main` can move between the
 * commit a run built and the moment it publishes. The step this replaces rebased the
 * job's own checkout onto the moved `main`, and the tag and `npm publish` then took a
 * later version's source: on 2026-11-04 the 0.91.0 run tagged v0.91.0 on 0.92.0's
 * tree. So here the checkout only ever gains one commit, the trust root: the run's
 * own commit plus `integrity/`. The tag names that commit, and when `main` has moved,
 * a COPY of it is made in a temporary worktree and pushed there. The tag is then not
 * an ancestor of `main`, and need not be: site-main reads the manifests at the tag.
 *
 * It reads EVERY version's manifest at the newest tag, so `integrity/` starts from
 * `main`'s, which holds those of releases that finished while this one waited.
 *
 * The tag is pushed before `main`. If `main` then refuses all the attempts, nothing
 * has been published, and re-running the job finds the tag and finishes the rest.
 *
 * Usage, both from the root of the release checkout:
 *   node scripts/release-trust-root.mjs <pubDir>
 *     <pubDir> is the gh-pages payload. $GITHUB_SHA must name the commit that was
 *     built. Writes trust_root, tag, version and new_tag to $GITHUB_OUTPUT; new_tag
 *     says that this run created the tag.
 *   node scripts/release-trust-root.mjs --assert-publishable <trustRoot> <tag>
 *     The guard before `npm publish`: exits 1 unless HEAD is still that commit and
 *     package.json's version is still that tag's.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncRepoIntegrity } from './sync-repo-integrity.mjs';

const MAIN_PUSH_ATTEMPTS = 3;
// Passed per command, so that running this never edits a checkout's git config.
const IDENTITY = [
  '-c',
  'user.name=github-actions[bot]',
  '-c',
  'user.email=github-actions[bot]@users.noreply.github.com',
];

const git = (args, cwd = process.cwd()) =>
  execFileSync('git', [...IDENTITY, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const packageVersion = () => JSON.parse(readFileSync('package.json', 'utf8')).version;

/** Refuse a checkout that is not what the job built. Untracked files are the job's own
 *  output (the payload), so only tracked ones count. */
const assertBuiltTree = (builtSha) => {
  if (!builtSha) throw new Error('GITHUB_SHA is not set, so the commit that was built is unknown.');
  const head = git(['rev-parse', 'HEAD']);
  if (head !== builtSha)
    throw new Error(`The checkout is at ${head}, but this run built ${builtSha}. Nothing was tagged.`);
  const modified = git(['diff', '--name-only', 'HEAD']);
  if (modified) {
    throw new Error(
      `The checkout differs from the built commit ${builtSha} in: ${modified
        .split('\n')
        .join(', ')}. Nothing was tagged.`,
    );
  }
};

/** Take `main`'s manifests into the checkout. Without them the tag would lack a version
 *  released during the approval wait, and the immutability guard would not see it. */
const adoptMainManifests = () => {
  git(['fetch', 'origin', 'main']);
  if (git(['ls-tree', 'FETCH_HEAD', 'integrity/'])) git(['checkout', 'FETCH_HEAD', '--', 'integrity/']);
};

/** Commit `integrity/` on top of the built commit, if it changed. */
const commitTrustRoot = (pubDir, tag) => {
  adoptMainManifests();
  syncRepoIntegrity(pubDir, process.cwd());
  git(['add', 'integrity/']);
  if (!git(['diff', '--cached', '--name-only'])) {
    console.log('::notice::integrity trust root already up to date.');
    return false;
  }
  git(['commit', '--no-verify', '-m', `chore(integrity): sync SDK trust root for ${tag} [skip ci]`]);
  return true;
};

/** Refuse an existing tag that pins other bytes for this version than this run built. */
const assertTagPinsThisBuild = (tag, trustRoot) => {
  git(['fetch', '--no-tags', 'origin', `refs/tags/${tag}`]);
  const manifestAt = (commit) => git(['ls-tree', commit, `integrity/${tag}/integrity.json`]);
  if (manifestAt('FETCH_HEAD') !== manifestAt(trustRoot)) {
    throw new Error(
      `Tag ${tag} already exists, and its integrity/${tag}/integrity.json is not the one this run built. ` +
        'Bump the package version. Nothing was pushed.',
    );
  }
};

/** Tag the trust root unless origin has the tag. Returns whether this run created it. */
const pushTag = (tag, version, trustRoot) => {
  if (git(['ls-remote', '--tags', 'origin', `refs/tags/${tag}`])) {
    assertTagPinsThisBuild(tag, trustRoot);
    console.log(`::notice::tag ${tag} already exists — skipping.`);
    return false;
  }
  git(['tag', '-a', tag, '-m', `@immediately-run/sdk ${version}`, trustRoot]);
  git(['push', 'origin', `refs/tags/${tag}`]);
  return true;
};

/** An error's message, with git's own reason first: an annotation shows only the first line. */
const describeError = (err) => {
  const lines = (err.stderr ?? '').split('\n').filter((line) => line.trim() && !line.startsWith('hint:'));
  const reason = lines.find((line) => line.startsWith(' ! ')) ?? lines.at(-1);
  return reason ? `${reason.trim()} (${err.message.split('\n')[0]})` : err.message;
};

/** Copy the trust-root commit onto `base` in a temporary worktree. Returns the copy, or
 *  null when `base` already holds the same manifests. */
const copyOnto = (base, trustRoot) => {
  const scratch = mkdtempSync(join(tmpdir(), 'ir-trust-root-'));
  const worktree = join(scratch, 'main');
  git(['worktree', 'add', '--detach', worktree, base]);
  try {
    git(['cherry-pick', '--no-commit', trustRoot], worktree);
    if (!git(['diff', '--cached', '--name-only'], worktree)) return null;
    git(['commit', '--no-verify', `--reuse-message=${trustRoot}`], worktree);
    return git(['rev-parse', 'HEAD'], worktree);
  } finally {
    git(['worktree', 'remove', '--force', worktree]);
    rmSync(scratch, { recursive: true, force: true });
  }
};

/** Bring the trust root to `main`, again from the new tip each time a push is refused. */
const pushToMain = (trustRoot) => {
  const built = git(['rev-parse', `${trustRoot}^`]);
  for (let attempt = 1; ; attempt += 1) {
    git(['fetch', 'origin', 'main']);
    const main = git(['rev-parse', 'FETCH_HEAD']);
    const commit = main === built ? trustRoot : copyOnto(main, trustRoot);
    if (!commit) return;
    try {
      git(['push', 'origin', `${commit}:refs/heads/main`]);
      return;
    } catch (err) {
      if (attempt === MAIN_PUSH_ATTEMPTS) throw err;
      console.log(
        `::notice::push to main refused (attempt ${attempt} of ${MAIN_PUSH_ATTEMPTS}); trying its new tip. ${describeError(
          err,
        )}`,
      );
    }
  }
};

const release = (pubDir) => {
  assertBuiltTree(process.env.GITHUB_SHA);
  const version = packageVersion();
  const tag = `v${version}`;
  const committed = commitTrustRoot(pubDir, tag);
  const trustRoot = git(['rev-parse', 'HEAD']);
  const newTag = pushTag(tag, version, trustRoot);
  if (committed) pushToMain(trustRoot);

  const outputs = `trust_root=${trustRoot}\ntag=${tag}\nversion=${version}\nnew_tag=${newTag}\n`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputs);
  console.log(outputs.trimEnd());
};

const assertPublishable = (trustRoot, tag) => {
  const head = git(['rev-parse', 'HEAD']);
  if (head !== trustRoot)
    throw new Error(`HEAD is ${head}, but ${tag}'s trust root is ${trustRoot}. Refusing to publish.`);
  const version = packageVersion();
  if (`v${version}` !== tag)
    throw new Error(`package.json says ${version}, but the tag is ${tag}. Refusing to publish.`);
};

const args = process.argv.slice(2);
try {
  if (args.length === 3 && args[0] === '--assert-publishable') assertPublishable(args[1], args[2]);
  else if (args.length === 1 && !args[0].startsWith('--')) release(args[0]);
  else throw new Error('usage: release-trust-root.mjs <pubDir> | --assert-publishable <trustRoot> <tag>');
} catch (err) {
  console.error(`::error::${describeError(err)}`);
  process.exit(1);
}
