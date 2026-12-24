import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { captureGitSnapshot } from './detector.mjs';

function sanitizeFileSegment(name) {
  return String(name || 'step')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'step';
}

export function formatTimestampForPath(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function readWorkspaceTempDir(parentDir, wsConfigPath) {
  const fallback = path.join(parentDir, '.tmp', 'workspaces', 'projects');
  try {
    const raw = fs.readFileSync(wsConfigPath, 'utf8');
    const parsed = JSON.parse(raw);
    const configured = parsed?.workspace?.workspaceTempDir;
    if (typeof configured === 'string' && configured.trim()) {
      return path.resolve(parentDir, configured.trim());
    }
  } catch {
    // Fallback to standard workspace temp dir when config is malformed
  }
  return fallback;
}

export function resolveRunDir(targetDir, projectId, outOverride = null) {
  const stamp = formatTimestampForPath();
  if (outOverride) {
    return path.resolve(outOverride, `${projectId}-${stamp}`);
  }

  const parentDir = path.dirname(path.resolve(targetDir));
  const wsConfig = path.join(parentDir, '.project', 'projects.json');
  if (fs.existsSync(wsConfig)) {
    const wsTempDir = readWorkspaceTempDir(parentDir, wsConfig);
    return path.join(wsTempDir, 'ci', `${projectId}-${stamp}`);
  }

  return path.join(os.tmpdir(), 'local-ci', `${projectId}-${stamp}`);
}

export function detectZeroTestsOutput(check, combinedLog) {
  if (check.allowZeroTests) {
    return false;
  }
  const looksLikeTestStep = /test/i.test(check.name) || /\b(test|vitest|jest|pytest|mocha)\b/i.test(check.command);
  if (!looksLikeTestStep) {
    return false;
  }

  const patterns = [
    /^#\s*tests\s+0\s*$/im,
    /Total tests:\s*0\b/i,
    /No test is available/i,
    /\b0\s+tests?\s+ran\b/i,
    /collected\s+0\s+items/i,
    /No test files found/i,
  ];
  if (patterns.some((re) => re.test(combinedLog))) {
    return true;
  }

  // Guard against `dotnet test` silently exiting 0 on non-TestSDK console projects
  if (/\bdotnet\s+test\b/i.test(check.command)) {
    const hasTestRunnerSummary = /(Passed!|Failed!|Total tests:|已通过!|总测试数|测试运行成功)/i.test(combinedLog);
    if (!hasTestRunnerSummary) {
      return true;
    }
  }

  return false;
}

function diffGitSnapshots(before, after) {
  if (!before.isGitRepo || !after.isGitRepo) {
    return { violated: false, sideEffectFiles: [], headChanged: false, diffChanged: false, untrackedChanged: false };
  }

  const headChanged = before.headSha !== after.headSha;
  const beforeSet = new Set(before.statusLines);
  const afterSet = new Set(after.statusLines);

  const changedLines = [];
  for (const line of after.statusLines) {
    if (!beforeSet.has(line)) changedLines.push(`+${line}`);
  }
  for (const line of before.statusLines) {
    if (!afterSet.has(line)) changedLines.push(`-${line}`);
  }

  // Detect in-place content mutation of pre-existing untracked files (including unborn repos)
  const beforeFp = before.untrackedFingerprints || {};
  const afterFp = after.untrackedFingerprints || {};
  let untrackedModified = false;
  for (const [relPath, fpAfter] of Object.entries(afterFp)) {
    if (Object.prototype.hasOwnProperty.call(beforeFp, relPath) && beforeFp[relPath] !== fpAfter) {
      untrackedModified = true;
      changedLines.push(`~?? ${relPath}`);
    }
  }

  const diffChanged = before.diffHash !== after.diffHash;
  const untrackedChanged = untrackedModified || (before.untrackedHash || '') !== (after.untrackedHash || '');
  const violated = headChanged || changedLines.length > 0 || diffChanged || untrackedChanged;

  return {
    violated,
    sideEffectFiles: changedLines,
    headChanged,
    diffChanged,
    untrackedChanged,
  };
}

function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 5000,
    });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already exited
      }
    }
  }
}

function runShellCommand(command, cwd, env, timeoutMs) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const isWin = process.platform === 'win32';
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      detached: !isWin,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let timedOut = false;
    let settled = false;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        durationMs: Date.now() - startedAt,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        ...payload,
      });
    };

    child.stdout?.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr?.on('data', (chunk) => stderrChunks.push(chunk));

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, timeoutMs);

    child.on('error', (err) => {
      finish({
        exitCode: 1,
        timedOut,
        spawnError: err.message,
      });
    });

    child.on('close', (code) => {
      finish({
        exitCode: timedOut ? -1 : (code ?? 1),
        timedOut,
        spawnError: '',
      });
    });
  });
}

export async function executeVerificationPlan(plan, options = {}) {
  const defaultTimeoutSec = options.timeoutSec ?? 180;
  const runDir = resolveRunDir(plan.targetDir, plan.projectId, options.outDir || null);
  const logsDir = path.join(runDir, 'logs');
  const isolatedTmpDir = path.join(runDir, 'isolated-tmp');

  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(isolatedTmpDir, { recursive: true });

  const checkResults = [];

  for (let i = 0; i < plan.checks.length; i += 1) {
    const check = plan.checks[i];
    const indexPrefix = String(i + 1).padStart(2, '0');
    const logRelPath = `logs/${indexPrefix}-${sanitizeFileSegment(check.name)}.log`;
    const logFullPath = path.join(runDir, logRelPath);

    if (check.skipReason) {
      fs.writeFileSync(logFullPath, `SKIPPED: ${check.skipReason}\n`, 'utf8');
      checkResults.push({
        name: check.name,
        command: check.command,
        required: check.required,
        status: 'SKIP',
        exitCode: null,
        timedOut: false,
        zeroTestsDetected: false,
        durationMs: 0,
        logFile: logRelPath,
        notes: check.skipReason,
      });
      continue;
    }

    const timeoutSec = check.timeoutSec ?? defaultTimeoutSec;
    const childEnv = {
      ...process.env,
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
      DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
      DOTNET_NOLOGO: '1',
      ...check.env,
      TEMP: isolatedTmpDir,
      TMP: isolatedTmpDir,
      LOCAL_CI_RUN_DIR: runDir,
      LOCAL_CI_READ_ONLY: plan.readOnly ? '1' : '0',
    };

    const exec = await runShellCommand(check.command, plan.targetDir, childEnv, timeoutSec * 1000);
    const combinedLog = [
      `# Command: ${check.command}`,
      `# Cwd: ${plan.targetDir}`,
      `# ExitCode: ${exec.exitCode} | TimedOut: ${exec.timedOut} | DurationMs: ${exec.durationMs}`,
      '',
      '--- STDOUT ---',
      exec.stdout,
      '',
      '--- STDERR ---',
      exec.stderr,
      exec.spawnError ? `\n--- SPAWN ERROR ---\n${exec.spawnError}` : '',
    ].join('\n');

    fs.writeFileSync(logFullPath, combinedLog, 'utf8');

    const zeroTestsDetected =
      exec.exitCode === 0 && !exec.timedOut && detectZeroTestsOutput(check, `${exec.stdout}\n${exec.stderr}`);

    let status = 'PASS';
    let notes = '';
    if (exec.timedOut) {
      status = 'FAIL';
      notes = `命令超时（超过 ${timeoutSec}s），已终止进程树`;
    } else if (exec.spawnError) {
      status = 'FAIL';
      notes = `进程启动失败: ${exec.spawnError}`;
    } else if (exec.exitCode !== 0) {
      status = 'FAIL';
      const tail = (exec.stderr || exec.stdout).trim().split(/\r?\n/).slice(-3).join(' | ');
      notes = tail ? `退出码 ${exec.exitCode}: ${tail.slice(0, 220)}` : `退出码 ${exec.exitCode}`;
    } else if (zeroTestsDetected) {
      status = 'PARTIAL';
      notes = '检测到测试框架实际运行 0 个用例，按防洗绿规则禁止判 PASS';
    }

    checkResults.push({
      name: check.name,
      command: check.command,
      required: check.required,
      status,
      exitCode: exec.exitCode,
      timedOut: exec.timedOut,
      zeroTestsDetected,
      durationMs: exec.durationMs,
      logFile: logRelPath,
      notes,
    });
  }

  const gitAfter = captureGitSnapshot(plan.targetDir);
  const diff = diffGitSnapshots(plan.gitBefore, gitAfter);

  return {
    runDir,
    logsDir,
    isolatedTmpDir,
    checkResults,
    gitAfter,
    readOnlyDiff: diff,
  };
}
