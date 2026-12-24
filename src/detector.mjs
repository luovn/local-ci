import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function runGitSafe(cwd, args, timeoutMs = 15000) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
    env: {
      ...process.env,
      LC_ALL: 'C',
      LANG: 'C',
      LANGUAGE: 'C',
    },
  });
  return {
    ok: res.status === 0 && !res.error,
    status: res.status ?? -1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? (res.error ? res.error.message : ''),
  };
}

const MAX_HASH_BYTES = 5 * 1024 * 1024;

function fingerprintUntrackedFiles(targetDir, statusLines) {
  const fingerprints = {};
  for (const line of statusLines) {
    if (!line.startsWith('?? ')) continue;
    let relPath = line.slice(3);
    if (relPath.startsWith('"') && relPath.endsWith('"')) {
      relPath = relPath.slice(1, -1);
    }
    const fullPath = path.resolve(targetDir, relPath);
    try {
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        fingerprints[relPath] = `symlink:${fs.readlinkSync(fullPath)}`;
      } else if (stat.isFile()) {
        if (stat.size <= MAX_HASH_BYTES) {
          const contentHash = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
          fingerprints[relPath] = `file:${stat.size}:${contentHash}`;
        } else {
          fingerprints[relPath] = `large:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
        }
      } else {
        fingerprints[relPath] = `other:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
      }
    } catch {
      fingerprints[relPath] = 'unreadable';
    }
  }
  const sortedKeys = Object.keys(fingerprints).sort();
  const digest = crypto
    .createHash('sha256')
    .update(sortedKeys.map((k) => `${k}=${fingerprints[k]}`).join('\n'), 'utf8')
    .digest('hex');
  return { untrackedFingerprints: fingerprints, untrackedHash: digest };
}

export function captureGitSnapshot(targetDir) {
  const isGitRepo = fs.existsSync(path.join(targetDir, '.git'));
  if (!isGitRepo) {
    return {
      isGitRepo: false,
      branch: '',
      headSha: '',
      statusLines: [],
      dirtyCount: 0,
      diffHash: '',
      untrackedHash: '',
      untrackedFingerprints: {},
    };
  }

  const headRes = runGitSafe(targetDir, ['rev-parse', '--verify', 'HEAD']);
  const headSha = headRes.ok ? headRes.stdout.trim() : '';

  const branchRes = runGitSafe(targetDir, ['symbolic-ref', '--short', 'HEAD']);
  const branch = branchRes.ok ? branchRes.stdout.trim() : headSha ? 'HEAD (detached)' : '(unborn)';

  const statusRes = runGitSafe(targetDir, ['-c', 'core.quotepath=false', 'status', '--porcelain', '--untracked-files=all']);
  const statusLines = statusRes.ok ? statusRes.stdout.split(/\r?\n/).filter(Boolean) : [];

  let diffHash = '';
  if (headSha) {
    const diffRes = runGitSafe(targetDir, ['diff', 'HEAD']);
    if (diffRes.ok) {
      diffHash = crypto.createHash('sha256').update(diffRes.stdout, 'utf8').digest('hex');
    }
  }

  const { untrackedFingerprints, untrackedHash } = fingerprintUntrackedFiles(targetDir, statusLines);

  return {
    isGitRepo: true,
    branch,
    headSha,
    statusLines,
    dirtyCount: statusLines.length,
    diffHash,
    untrackedHash,
    untrackedFingerprints,
  };
}

function parseCmdSpec(raw, idx) {
  const sepIdx = raw.indexOf('::');
  if (sepIdx > 0) {
    const name = raw.slice(0, sepIdx).trim();
    const command = raw.slice(sepIdx + 2).trim();
    if (!command) {
      throw new Error(`--cmd 参数缺少命令本体: ${raw}`);
    }
    return {
      name: name || `cmd-${idx + 1}`,
      command,
      required: true,
      timeoutSec: null,
      allowZeroTests: false,
      env: {},
    };
  }
  return {
    name: `cmd-${idx + 1}`,
    command: raw.trim(),
    required: true,
    timeoutSec: null,
    allowZeroTests: false,
    env: {},
  };
}

function loadManifest(targetDir) {
  const manifestPath = path.join(targetDir, '.local-ci.json');
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (parsed.version !== 1) {
    throw new Error(`不支持的 .local-ci.json version: ${parsed.version}（预期为 1）`);
  }
  if (!Array.isArray(parsed.checks) || parsed.checks.length === 0) {
    throw new Error('.local-ci.json 必须包含非空的 checks 数组');
  }
  const checks = parsed.checks.map((c, i) => {
    if (!c || typeof c !== 'object' || !c.command) {
      throw new Error(`.local-ci.json checks[${i}] 缺少 command 字段`);
    }
    return {
      name: String(c.name || `check-${i + 1}`),
      command: String(c.command),
      required: c.required !== false,
      timeoutSec: typeof c.timeoutSec === 'number' ? c.timeoutSec : null,
      allowZeroTests: Boolean(c.allowZeroTests),
      env: c.env && typeof c.env === 'object' ? c.env : {},
      skipReason: c.skipReason ? String(c.skipReason) : '',
    };
  });

  return {
    manifestPath,
    readOnly: parsed.readOnly !== false,
    checks,
    limitations: Array.isArray(parsed.limitations) ? parsed.limitations.map(String) : [],
  };
}

function findDotnetTargets(targetDir) {
  const slns = [];
  const testProjects = [];
  const otherProjects = [];

  const scanDirs = [targetDir, path.join(targetDir, 'backend'), path.join(targetDir, 'host'), path.join(targetDir, 'src')];
  for (const dir of scanDirs) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(targetDir, full);
      if (entry.isFile() && /\.(slnx|sln)$/i.test(entry.name)) {
        slns.push(rel);
      } else if (entry.isFile() && /\.csproj$/i.test(entry.name)) {
        if (/test/i.test(entry.name)) testProjects.push(rel);
        else otherProjects.push(rel);
      } else if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
        try {
          const subEntries = fs.readdirSync(full, { withFileTypes: true });
          for (const sub of subEntries) {
            if (sub.isFile() && /\.csproj$/i.test(sub.name)) {
              const subRel = path.relative(targetDir, path.join(full, sub.name));
              if (/test/i.test(sub.name)) testProjects.push(subRel);
              else otherProjects.push(subRel);
            }
          }
        } catch {
          // ignore unreadable dirs
        }
      }
    }
  }

  return { slns, testProjects, otherProjects };
}

function inspectDotnetTestCommand(targetDir, projRelPath) {
  const fullPath = path.join(targetDir, projRelPath);
  const assetsPath = path.join(path.dirname(fullPath), 'obj', 'project.assets.json');
  const noRestoreFlag = fs.existsSync(assetsPath) ? ' --no-restore' : '';
  try {
    const xml = fs.readFileSync(fullPath, 'utf8');
    const isExe = /<OutputType>\s*Exe\s*<\/OutputType>/i.test(xml);
    const hasTestSdk = /(Microsoft\.NET\.Test\.Sdk|<IsTestProject>\s*true\s*<\/IsTestProject>|xunit|MSTest|NUnit)/i.test(xml);
    if (isExe && !hasTestSdk) {
      return `dotnet run${noRestoreFlag} --project "${projRelPath}"`;
    }
  } catch {
    // fallback to dotnet test
  }
  return `dotnet test "${projRelPath}" --nologo${noRestoreFlag}`;
}

function autoDetectChecks(targetDir) {
  const checks = [];
  const stacks = [];
  const limitations = [];

  const pkgPath = path.join(targetDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    stacks.push('node');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const scripts = pkg.scripts || {};
    const pm = fs.existsSync(path.join(targetDir, 'pnpm-lock.yaml'))
      ? 'pnpm'
      : fs.existsSync(path.join(targetDir, 'yarn.lock'))
        ? 'yarn'
        : 'npm';

    if (scripts.typecheck) {
      checks.push({
        name: 'typecheck',
        command: pm === 'npm' ? 'npm run typecheck' : `${pm} typecheck`,
        required: true,
        timeoutSec: 180,
        allowZeroTests: true,
        env: {},
      });
    }

    const hasRealTest =
      typeof scripts.test === 'string' &&
      scripts.test.trim().length > 0 &&
      !/no test specified/i.test(scripts.test);

    if (hasRealTest) {
      checks.push({
        name: 'test',
        command: pm === 'npm' ? 'npm test' : `${pm} test`,
        required: true,
        timeoutSec: 180,
        allowZeroTests: false,
        env: {},
      });
    } else if (scripts.build) {
      checks.push({
        name: 'build',
        command: pm === 'npm' ? 'npm run build' : `${pm} build`,
        required: true,
        timeoutSec: 180,
        allowZeroTests: true,
        env: {},
      });
      limitations.push('Node 项目未检测到有效 test 脚本，仅执行编译/类型检查，不可等同于行为测试通过');
    } else if (scripts.typecheck) {
      limitations.push('Node 项目仅检测到 typecheck 脚本，缺少自动化行为测试');
    }
  }

  // Standalone node --test folder without package.json
  if (checks.length === 0) {
    const testsDir = path.join(targetDir, 'tests');
    if (fs.existsSync(testsDir) && fs.statSync(testsDir).isDirectory()) {
      const mjsTests = fs
        .readdirSync(testsDir)
        .filter((f) => /\.test\.m?js$/i.test(f))
        .map((f) => path.join('tests', f));
      if (mjsTests.length > 0) {
        stacks.push('node-test');
        checks.push({
          name: 'node-test',
          command: `node --test ${mjsTests.map((t) => `"${t}"`).join(' ')}`,
          required: true,
          timeoutSec: 120,
          allowZeroTests: false,
          env: {},
        });
      }
    }
  }

  // .NET detection
  const dotnet = findDotnetTargets(targetDir);
  if (dotnet.slns.length > 0 || dotnet.testProjects.length > 0 || dotnet.otherProjects.length > 0) {
    stacks.push('dotnet');
    if (dotnet.testProjects.length > 0) {
      for (let i = 0; i < Math.min(dotnet.testProjects.length, 3); i += 1) {
        const proj = dotnet.testProjects[i];
        checks.push({
          name: `dotnet-test-${i + 1}`,
          command: inspectDotnetTestCommand(targetDir, proj),
          required: true,
          timeoutSec: 300,
          allowZeroTests: false,
          env: {},
        });
      }
      if (dotnet.testProjects.length > 3) {
        limitations.push(`自动探测发现 ${dotnet.testProjects.length} 个 .NET 测试工程，默认仅运行前 3 个；完整列表请通过 .local-ci.json 或 --cmd 指定`);
      }
    } else if (dotnet.slns.length > 0) {
      checks.push({
        name: 'dotnet-build',
        command: `dotnet build "${dotnet.slns[0]}" --nologo`,
        required: true,
        timeoutSec: 300,
        allowZeroTests: true,
        env: {},
      });
      limitations.push('仅检测到 .NET 解决方案但未自动识别测试工程，本次仅执行构建检查');
    } else if (dotnet.otherProjects.length > 0) {
      checks.push({
        name: 'dotnet-build',
        command: `dotnet build "${dotnet.otherProjects[0]}" --nologo`,
        required: true,
        timeoutSec: 300,
        allowZeroTests: true,
        env: {},
      });
      limitations.push('未发现 .NET 测试工程，仅对首个工程执行编译检查');
    }
  }

  return { stacks, checks, limitations };
}

export function buildPrecheckPlan(targetDirRaw, options = {}) {
  const targetDir = path.resolve(targetDirRaw);
  if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    throw new Error(`目标项目目录不存在: ${targetDir}`);
  }

  const projectId = path.basename(targetDir);
  const gitBefore = captureGitSnapshot(targetDir);
  const cliCmds = options.cmds || [];
  const extraLimitations = [];

  if (!gitBefore.isGitRepo) {
    extraLimitations.push('目标目录不是 Git 仓库，无法执行基于 git status 的只读变更比对');
  }

  let source = 'auto-detect';
  let readOnly = !options.allowDirtySideEffects;
  let checks = [];
  let stacks = [];
  let limitations = [...extraLimitations];

  if (cliCmds.length > 0) {
    source = 'cli';
    checks = cliCmds.map((raw, idx) => parseCmdSpec(raw, idx));
  } else {
    const manifest = loadManifest(targetDir);
    if (manifest) {
      source = 'manifest';
      readOnly = options.allowDirtySideEffects ? false : manifest.readOnly;
      checks = manifest.checks;
      limitations = [...extraLimitations, ...manifest.limitations];
    } else {
      const detected = autoDetectChecks(targetDir);
      source = 'auto-detect';
      stacks = detected.stacks;
      checks = detected.checks;
      limitations = [...extraLimitations, ...detected.limitations];
    }
  }

  return {
    projectId,
    targetDir,
    source,
    stacks,
    readOnly,
    gitBefore,
    checks,
    limitations,
  };
}
