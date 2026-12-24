import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveRunDir } from '../src/runner.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOCAL_CI_BIN = path.resolve(__dirname, '..', 'bin', 'local-ci.mjs');

function runCli(args) {
  return spawnSync('node', [LOCAL_CI_BIN, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  });
}

function git(cwd, args) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
  });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  }
  return r.stdout.trim();
}

function createTempGitProject(baseDir, name) {
  const dir = path.join(baseDir, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.name', 'CI Test']);
  git(dir, ['config', 'user.email', 'ci@test.local']);
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`, 'utf8');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'init']);
  return dir;
}

describe('local-ci CLI P0 MVP', () => {
  let sandboxRoot;
  let outRoot;

  before(() => {
    sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'local-ci-test-'));
    outRoot = path.join(sandboxRoot, '_out');
    fs.mkdirSync(outRoot, { recursive: true });
  });

  after(() => {
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  });

  it('PASS: executes manifest checks cleanly and writes summary.json', () => {
    const proj = createTempGitProject(sandboxRoot, 'proj-pass');
    fs.writeFileSync(
      path.join(proj, '.local-ci.json'),
      JSON.stringify({
        version: 1,
        readOnly: true,
        checks: [
          {
            name: 'smoke-test',
            command: 'node -e "console.log(\'# tests 2\\n# pass 2\')"',
            required: true,
          },
        ],
      }),
      'utf8'
    );
    git(proj, ['add', '.']);
    git(proj, ['commit', '-m', 'add manifest']);

    const res = runCli(['run', proj, '--out', outRoot, '--json']);
    assert.equal(res.status, 0, res.stderr);
    const summary = JSON.parse(res.stdout);
    assert.equal(summary.status, 'PASS');
    assert.equal(summary.source, 'manifest');
    assert.equal(summary.environment.readOnlyEnforced, true);
    assert.equal(summary.environment.readOnlyViolation, false);
    assert.equal(fs.existsSync(summary.artifacts.summaryPath), true);
    assert.equal(fs.existsSync(path.join(summary.artifacts.runDir, summary.checks[0].logFile)), true);
  });

  it('FAIL: enforces read-only guard when a test mutates the target git workspace', () => {
    const proj = createTempGitProject(sandboxRoot, 'proj-readonly');
    const res = runCli([
      'run',
      proj,
      '--out',
      outRoot,
      '--cmd',
      'dirty-step::node -e "require(\'node:fs\').writeFileSync(\'leaked.txt\', \'oops\')"',
      '--json',
    ]);
    assert.equal(res.status, 1);
    const summary = JSON.parse(res.stdout);
    assert.equal(summary.status, 'FAIL');
    assert.equal(summary.environment.readOnlyViolation, true);
    assert.ok(summary.environment.sideEffectFiles.some((line) => line.includes('leaked.txt')));

    // Clean leaked file and verify --allow-dirty-side-effects permits intentional write
    fs.rmSync(path.join(proj, 'leaked.txt'), { force: true });
    const allowRes = runCli([
      'run',
      proj,
      '--out',
      outRoot,
      '--allow-dirty-side-effects',
      '--cmd',
      'write-ok::node -e "require(\'node:fs\').writeFileSync(\'allowed.txt\', \'ok\')"',
      '--json',
    ]);
    assert.equal(allowRes.status, 0, allowRes.stderr);
    const allowSummary = JSON.parse(allowRes.stdout);
    assert.equal(allowSummary.status, 'PASS');
    assert.equal(allowSummary.environment.readOnlyEnforced, false);
  });

  it('PARTIAL: blocks greenwashing when a test runner reports 0 tests executed', () => {
    const proj = createTempGitProject(sandboxRoot, 'proj-zero-tests');
    const res = runCli([
      'run',
      proj,
      '--out',
      outRoot,
      '--cmd',
      'unit-test::node -e "console.log(\'# tests 0\')"',
      '--json',
    ]);
    assert.equal(res.status, 2);
    const summary = JSON.parse(res.stdout);
    assert.equal(summary.status, 'PARTIAL');
    assert.equal(summary.checks[0].zeroTestsDetected, true);
    assert.ok(summary.limitations.some((l) => l.includes('0 个用例')));
  });

  it('PARTIAL: reports PARTIAL when auto-detect finds only build/typecheck without automated tests', () => {
    const proj = createTempGitProject(sandboxRoot, 'proj-build-only');
    fs.writeFileSync(
      path.join(proj, 'package.json'),
      JSON.stringify({
        name: 'build-only',
        scripts: {
          typecheck: 'node -e "console.log(\'types ok\')"',
        },
      }),
      'utf8'
    );
    git(proj, ['add', '.']);
    git(proj, ['commit', '-m', 'add pkg']);

    const pre = runCli(['precheck', proj, '--json']);
    assert.equal(pre.status, 0);
    const plan = JSON.parse(pre.stdout);
    assert.equal(plan.source, 'auto-detect');
    assert.equal(plan.checks[0].name, 'typecheck');
    assert.ok(plan.limitations.length > 0);

    const runRes = runCli(['run', proj, '--out', outRoot, '--json']);
    assert.equal(runRes.status, 2);
    const summary = JSON.parse(runRes.stdout);
    assert.equal(summary.status, 'PARTIAL');
  });

  it('FAIL: fails with exitCode 1 when required check fails or times out', () => {
    const proj = createTempGitProject(sandboxRoot, 'proj-fail');
    const failRes = runCli([
      'run',
      proj,
      '--out',
      outRoot,
      '--cmd',
      'broken::node -e "process.exit(3)"',
      '--json',
    ]);
    assert.equal(failRes.status, 1);
    const failSummary = JSON.parse(failRes.stdout);
    assert.equal(failSummary.status, 'FAIL');
    assert.equal(failSummary.checks[0].exitCode, 3);

    const timeoutRes = runCli([
      'run',
      proj,
      '--out',
      outRoot,
      '--timeout',
      '1',
      '--cmd',
      'slow::node -e "setTimeout(() => {}, 5000)"',
      '--json',
    ]);
    assert.equal(timeoutRes.status, 1);
    const timeoutSummary = JSON.parse(timeoutRes.stdout);
    assert.equal(timeoutSummary.status, 'FAIL');
    assert.equal(timeoutSummary.checks[0].timedOut, true);
  });

  it('FAIL: detects in-place overwrite of pre-existing untracked file in an unborn repo', () => {
    const dir = path.join(sandboxRoot, 'proj-unborn-untracked');
    fs.mkdirSync(dir, { recursive: true });
    git(dir, ['init', '-b', 'main']);
    fs.writeFileSync(path.join(dir, 'wip.txt'), 'original content\n', 'utf8');

    const res = runCli([
      'run',
      dir,
      '--out',
      outRoot,
      '--cmd',
      'overwrite-untracked::node -e "require(\'node:fs\').writeFileSync(\'wip.txt\', \'mutated content\\n\')"',
      '--json',
    ]);
    assert.equal(res.status, 1, res.stderr);
    const summary = JSON.parse(res.stdout);
    assert.equal(summary.status, 'FAIL');
    assert.equal(summary.environment.readOnlyViolation, true);
    assert.ok(
      summary.environment.sideEffectFiles.some((line) => line.includes('~?? wip.txt')),
      `expected ~?? wip.txt in sideEffectFiles, got: ${JSON.stringify(summary.environment.sideEffectFiles)}`
    );
  });

  it('AUTO-DETECT: uses dotnet run for Exe test projects without TestSDK', () => {
    const proj = createTempGitProject(sandboxRoot, 'proj-dotnet-exe-test');
    const testProjDir = path.join(proj, 'host', 'Sample.Tests');
    fs.mkdirSync(testProjDir, { recursive: true });
    fs.writeFileSync(
      path.join(testProjDir, 'Sample.Tests.csproj'),
      '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>\n',
      'utf8'
    );

    const pre = runCli(['precheck', proj, '--json']);
    assert.equal(pre.status, 0, pre.stderr);
    const plan = JSON.parse(pre.stdout);
    assert.equal(plan.checks.length, 1);
    assert.ok(plan.checks[0].command.startsWith('dotnet run --project '), `expected dotnet run, got: ${plan.checks[0].command}`);
  });

  it('WORKSPACE-TEMP: reads workspaceTempDir from projects.json and falls back safely on missing/malformed config', () => {
    const wsRoot = path.join(sandboxRoot, 'ws-configured');
    fs.mkdirSync(path.join(wsRoot, '.project'), { recursive: true });
    fs.writeFileSync(
      path.join(wsRoot, '.project', 'projects.json'),
      JSON.stringify({
        schemaVersion: 2,
        workspace: { workspaceTempDir: '.tmp/workspaces/custom-ws' },
      }),
      'utf8'
    );
    const proj = createTempGitProject(wsRoot, 'demo-app');

    const res = runCli([
      'run',
      proj,
      '--cmd',
      'smoke-test::node -e "console.log(\'# tests 1\\n# pass 1\')"',
      '--json',
    ]);
    assert.equal(res.status, 0, res.stderr);
    const summary = JSON.parse(res.stdout);
    assert.equal(summary.status, 'PASS');
    const expectedCiRoot = path.join(wsRoot, '.tmp', 'workspaces', 'custom-ws', 'ci');
    assert.equal(path.dirname(summary.artifacts.runDir), expectedCiRoot);
    assert.equal(fs.existsSync(summary.artifacts.summaryPath), true);

    const wsMissing = path.join(sandboxRoot, 'ws-missing-field');
    fs.mkdirSync(path.join(wsMissing, '.project'), { recursive: true });
    fs.writeFileSync(path.join(wsMissing, '.project', 'projects.json'), JSON.stringify({ schemaVersion: 2 }), 'utf8');
    const missingDir = resolveRunDir(path.join(wsMissing, 'app-a'), 'app-a');
    assert.equal(path.dirname(missingDir), path.join(wsMissing, '.tmp', 'workspaces', 'projects', 'ci'));

    const wsMalformed = path.join(sandboxRoot, 'ws-malformed');
    fs.mkdirSync(path.join(wsMalformed, '.project'), { recursive: true });
    fs.writeFileSync(path.join(wsMalformed, '.project', 'projects.json'), '{not-valid-json', 'utf8');
    const malformedDir = resolveRunDir(path.join(wsMalformed, 'app-b'), 'app-b');
    assert.equal(path.dirname(malformedDir), path.join(wsMalformed, '.tmp', 'workspaces', 'projects', 'ci'));
  });

  it('FAIL: rejects invalid subcommands and missing target directories', () => {
    const badCmd = runCli(['unknown-cmd', sandboxRoot]);
    assert.equal(badCmd.status, 1);

    const missingDir = runCli(['precheck', path.join(sandboxRoot, 'does-not-exist')]);
    assert.equal(missingDir.status, 1);
  });
});
