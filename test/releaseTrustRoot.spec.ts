/*
 * R3-1326 — the release's tag and publish take the tree that was built, whatever merged
 * during the approval wait (SDK_PACKAGING_SPEC §5.2.1). Each test runs the script's CLI,
 * the way the workflow does, in a shallow clone (what actions/checkout makes) of a
 * throwaway bare origin.
 */
import { spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = join(__dirname, '..', 'scripts', 'release-trust-root.mjs');
const MANIFEST = 'integrity/v0.91.0/integrity.json';

// No user or system git config, so a developer's hooks, signing or default branch do not count.
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'dev',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'dev',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
};

// Each test runs a dozen git commands and the script; the default 5 s is short on a busy runner.
jest.setTimeout(30_000);

describe('release-trust-root', () => {
  let dir: string;
  let origin: string;
  let dev: string;
  let clone: string;
  let pubDir: string;
  let built: string;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  const run = (args: string[], sha = built) => {
    const output = join(dir, 'output');
    writeFileSync(output, '');
    // Captured, never echoed: `::error::` in jest's output would become a CI annotation.
    const r = spawnSync('node', [script, ...args], {
      cwd: clone,
      env: { ...env, GITHUB_SHA: sha, GITHUB_OUTPUT: output },
      encoding: 'utf8',
    });
    const outputs = Object.fromEntries(
      readFileSync(output, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('=')),
    );
    return { status: r.status, stderr: r.stderr, outputs };
  };

  /** Commit `version` in the developer's clone and push it to main, as a merge would. */
  const merge = (version: string) => {
    writeFileSync(join(dev, 'package.json'), JSON.stringify({ name: '@immediately-run/sdk', version }));
    writeFileSync(join(dev, 'source.txt'), `source of ${version}`);
    git(dev, 'add', '.');
    git(dev, 'commit', '-m', version);
    git(dev, 'push', 'origin', 'HEAD:main');
    return git(dev, 'rev-parse', 'HEAD');
  };

  const changedFiles = (from: string, to: string) => git(origin, 'diff', '--name-only', from, to).split('\n');
  const mainLog = (since: string) => git(origin, 'log', '--format=%s', `${since}..main`).split('\n');
  const taggedCommit = () => git(origin, 'rev-parse', 'v0.91.0^{commit}');

  /** The checkout and the tag are the built commit plus `integrity/`, and nothing else. */
  const expectReleaseIsBuiltTree = (trustRoot: string) => {
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(trustRoot);
    expect(git(clone, 'status', '--porcelain')).toBe('');
    expect(taggedCommit()).toBe(trustRoot);
    expect(git(origin, 'rev-parse', `${trustRoot}^`)).toBe(built);
    expect(changedFiles(built, trustRoot)).toEqual([MANIFEST]);
    expect(JSON.parse(readFileSync(join(clone, 'package.json'), 'utf8')).version).toBe('0.91.0');
    expect(git(clone, 'worktree', 'list').split('\n')).toHaveLength(1);
  };

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'ir-release-')));
    origin = join(dir, 'origin.git');
    dev = join(dir, 'dev');
    clone = join(dir, 'clone');
    pubDir = join(dir, 'payload');
    git(dir, 'init', '--bare', '-b', 'main', origin);
    git(dir, 'clone', origin, dev);
    merge('0.90.0');
    built = merge('0.91.0');
    git(dir, 'clone', '--depth', '1', `file://${origin}`, clone);
    mkdirSync(join(pubDir, 'v', '0.91.0'), { recursive: true });
    writeFileSync(join(pubDir, 'v', '0.91.0', 'integrity.json'), '{"version":"0.91.0"}\n');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('tags the built tree when main moved, and brings only the manifest to main', () => {
    const moved = merge('0.92.0');

    const { status, outputs } = run([pubDir]);

    expect(status).toBe(0);
    expect(outputs).toEqual({ trust_root: taggedCommit(), tag: 'v0.91.0', version: '0.91.0', new_tag: 'true' });
    expectReleaseIsBuiltTree(outputs.trust_root);
    expect(mainLog(moved)).toEqual(['chore(integrity): sync SDK trust root for v0.91.0 [skip ci]']);
    expect(changedFiles(moved, 'main')).toEqual([MANIFEST]);
  });

  it('puts the tagged commit itself on main when main has not moved', () => {
    // A copy made within the same second would be the same commit, so let a second pass.
    const hook = join(clone, '.git', 'hooks', 'post-commit');
    writeFileSync(hook, '#!/bin/sh\nsleep 1.1\n');
    chmodSync(hook, 0o755);

    const { status, outputs } = run([pubDir]);

    expect(status).toBe(0);
    expectReleaseIsBuiltTree(outputs.trust_root);
    expect(git(origin, 'rev-parse', 'main')).toBe(outputs.trust_root);
  });

  /** Before the clone's first `count` pushes to main, main moves again. */
  const moveMainDuringPushes = (count: number) => {
    const hook = join(clone, '.git', 'hooks', 'pre-push');
    const pushes = join(dir, 'pushes');
    writeFileSync(
      hook,
      `#!/bin/sh
grep -q refs/heads/main || exit 0
echo push >> '${pushes}'
[ "$(wc -l < '${pushes}')" -le ${count} ] || exit 0
unset GIT_DIR
cd '${dev}' && git commit -q --allow-empty -m raced && git push -q origin HEAD:main
`,
    );
    chmodSync(hook, 0o755);
    return () => readFileSync(pushes, 'utf8').trim().split('\n').length;
  };

  it('retries from the new tip when main moves during the push', () => {
    const moved = merge('0.92.0');
    const pushes = moveMainDuringPushes(1);

    const { status, outputs } = run([pubDir]);

    expect(status).toBe(0);
    expect(pushes()).toBe(2);
    expectReleaseIsBuiltTree(outputs.trust_root);
    expect(mainLog(moved)).toEqual(['chore(integrity): sync SDK trust root for v0.91.0 [skip ci]', 'raced']);
    expect(changedFiles(moved, 'main')).toEqual([MANIFEST]);
  });

  it('fails after three refused pushes, and a re-run finishes the release', () => {
    const pushes = moveMainDuringPushes(3);

    const failed = run([pubDir]);

    expect(failed.status).toBe(1);
    expect(failed.stderr).toMatch(/^::error::! \[(remote )?rejected\].*push/m);
    expect(pushes()).toBe(3);
    expect(failed.outputs).toEqual({});

    // A re-run checks the same commit out again.
    const tagged = taggedCommit();
    git(clone, 'reset', '--hard', built);
    git(clone, 'tag', '-d', 'v0.91.0');
    const rerun = run([pubDir]);

    expect(rerun.status).toBe(0);
    expect(rerun.outputs.new_tag).toBe('false');
    expect(taggedCommit()).toBe(tagged);
    expect(git(clone, 'diff', '--name-only', tagged, rerun.outputs.trust_root)).toBe('');
    expect(changedFiles(built, 'main')).toEqual([MANIFEST]);
  });

  /** Put a manifest for `version` in the payload, as the build or the backfill does. */
  const addToPayload = (version: string, content: string) => {
    mkdirSync(join(pubDir, 'v', version), { recursive: true });
    writeFileSync(join(pubDir, 'v', version, 'integrity.json'), content);
  };

  it('keeps the manifest of a release that finished during the approval wait', () => {
    // 0.92.0 is built with 0.91.0 merged but not yet released, so its commit lacks that manifest.
    const built092 = merge('0.92.0');
    const clone092 = join(dir, 'clone092');
    git(dir, 'clone', '--depth', '1', `file://${origin}`, clone092);
    expect(run([pubDir]).status).toBe(0);

    clone = clone092;
    pubDir = join(dir, 'payload092');
    addToPayload('0.92.0', '{"version":"0.92.0"}\n');
    const { status, outputs } = run([pubDir], built092);

    expect(status).toBe(0);
    const manifests = [MANIFEST, 'integrity/v0.92.0/integrity.json'];
    expect(changedFiles(built092, 'v0.92.0')).toEqual(manifests);
    expect(changedFiles(built092, 'main')).toEqual(manifests);
    expect(git(origin, 'show', `v0.92.0:${MANIFEST}`)).toBe('{"version":"0.91.0"}');
    expect(git(origin, 'rev-parse', `${outputs.trust_root}^`)).toBe(built092);
  });

  it('refuses before tagging when the payload disagrees with a manifest on main', () => {
    mkdirSync(join(dev, 'integrity', 'v0.90.0'), { recursive: true });
    writeFileSync(join(dev, 'integrity', 'v0.90.0', 'integrity.json'), '{"version":"0.90.0"}\n');
    const moved = merge('0.92.0');
    addToPayload('0.90.0', '{"version":"0.90.0","altered":true}\n');

    const { status, stderr } = run([pubDir]);

    expect(status).toBe(1);
    expect(stderr).toMatch(/^::error::Immutability violation.*0\.90\.0/m);
    expect(git(origin, 'tag', '--list')).toBe('');
    expect(git(origin, 'rev-parse', 'main')).toBe(moved);
  });

  it('refuses when the tag pins other bytes for the version', () => {
    // A run tags 0.91.0 but never reaches main; then the version is built again from other source.
    moveMainDuringPushes(3);
    expect(run([pubDir]).status).toBe(1);
    const tagged = taggedCommit();
    const main = git(origin, 'rev-parse', 'main');
    clone = join(dir, 'later');
    git(dir, 'clone', '--depth', '1', `file://${origin}`, clone);
    addToPayload('0.91.0', '{"version":"0.91.0","other":true}\n');

    const { status, stderr } = run([pubDir], main);

    expect(status).toBe(1);
    expect(stderr).toMatch(/^::error::Tag v0\.91\.0 already exists/m);
    expect(taggedCommit()).toBe(tagged);
    expect(git(origin, 'rev-parse', 'main')).toBe(main);
  });

  it('leaves main alone when it already holds the manifest', () => {
    // A merge that did not bump the version, built before 0.91.0's trust root reached main.
    mkdirSync(join(dev, 'integrity', 'v0.91.0'), { recursive: true });
    writeFileSync(join(dev, MANIFEST), '{"version":"0.91.0"}\n');
    const moved = merge('0.92.0');

    expect(run([pubDir]).status).toBe(0);
    expect(git(origin, 'rev-parse', 'main')).toBe(moved);
  });

  it('makes no commit and no tag when the version is already released', () => {
    run([pubDir]);
    const released = taggedCommit();

    const { status, outputs } = run([pubDir], released);

    expect(status).toBe(0);
    expect(outputs).toEqual({ trust_root: released, tag: 'v0.91.0', version: '0.91.0', new_tag: 'false' });
    expect(git(origin, 'rev-parse', 'main')).toBe(released);
  });

  describe('refuses to tag a tree that was not built', () => {
    const expectRefused = (sha: string | undefined, message: RegExp) => {
      const main = git(origin, 'rev-parse', 'main');
      const { status, stderr } = run([pubDir], sha);
      expect(status).toBe(1);
      expect(stderr).toMatch(message);
      expect(git(origin, 'tag', '--list')).toBe('');
      expect(git(origin, 'rev-parse', 'main')).toBe(main);
    };

    it('when the checkout moved to another commit', () => {
      const moved = merge('0.92.0');
      git(clone, 'fetch', 'origin', 'main');
      git(clone, 'checkout', 'FETCH_HEAD');
      expectRefused(built, new RegExp(`^::error::.*${moved}.*${built}`, 'm'));
    });

    it('when a tracked file changed', () => {
      writeFileSync(join(clone, 'source.txt'), 'edited');
      expectRefused(built, /^::error::.*source\.txt/m);
    });

    it('when the built commit is unknown', () => {
      expectRefused('', /^::error::GITHUB_SHA/m);
    });
  });

  describe('--assert-publishable', () => {
    let trustRoot: string;
    beforeEach(() => {
      trustRoot = run([pubDir]).outputs.trust_root;
    });

    it('passes on the trust root', () => {
      expect(run(['--assert-publishable', trustRoot, 'v0.91.0']).status).toBe(0);
    });

    it('fails when HEAD is another commit, naming both', () => {
      git(clone, 'checkout', built);
      const { status, stderr } = run(['--assert-publishable', trustRoot, 'v0.91.0']);
      expect(status).toBe(1);
      expect(stderr).toMatch(new RegExp(`^::error::.*${built}.*${trustRoot}`, 'm'));
    });

    it("fails when package.json's version is not the tag's, naming both", () => {
      const { status, stderr } = run(['--assert-publishable', trustRoot, 'v0.92.0']);
      expect(status).toBe(1);
      expect(stderr).toMatch(/^::error::.*0\.91\.0.*v0\.92\.0/m);
    });
  });
});
