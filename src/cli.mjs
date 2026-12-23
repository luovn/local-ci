import { buildPrecheckPlan } from './detector.mjs';
import { executeVerificationPlan } from './runner.mjs';
import { writeSummaryAndReport, formatHumanSummary } from './reporter.mjs';

function printHelp() {
  console.log(`用法: node local-ci/bin/local-ci.mjs <precheck|run> <目标目录> [选项]

证据驱动本地自动测试与三态验收 CLI（PASS / PARTIAL / FAIL）。

子命令:
  precheck <dir>                 只读预检目标项目（技术栈、Git 快照与待执行检查清单）
  run <dir>                      隔离执行验证、校验只读边界并输出 summary.json 与三态回单

选项:
  --cmd "<name::cmd|cmd>"        显式指定验证命令（可多次传入，覆盖自动探测与清单）
  --out <dir>                    指定取证产物根目录（默认落工作区 .tmp 或系统临时目录）
  --timeout <sec>                单步超时秒数（默认 180）
  --allow-dirty-side-effects     关闭只读守卫（仅在明确允许测试改写目标工作区时使用）
  --json                         仅输出机器可读 JSON
  -h, --help                     显示帮助信息

退出码:
  0 = PASS | 2 = PARTIAL | 1 = FAIL 或参数错误`);
}

function parseArgs(argv) {
  const positionals = [];
  const options = {
    cmds: [],
    outDir: null,
    timeoutSec: 180,
    allowDirtySideEffects: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      options.help = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--allow-dirty-side-effects') {
      options.allowDirtySideEffects = true;
    } else if (arg === '--cmd' && i + 1 < argv.length) {
      options.cmds.push(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--cmd=')) {
      options.cmds.push(arg.slice('--cmd='.length));
    } else if (arg === '--out' && i + 1 < argv.length) {
      options.outDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--out=')) {
      options.outDir = arg.slice('--out='.length);
    } else if (arg === '--timeout' && i + 1 < argv.length) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`无效 --timeout 参数: ${argv[i + 1]}`);
      }
      options.timeoutSec = parsed;
      i += 1;
    } else if (arg.startsWith('--timeout=')) {
      const val = arg.slice('--timeout='.length);
      const parsed = Number.parseInt(val, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`无效 --timeout 参数: ${val}`);
      }
      options.timeoutSec = parsed;
    } else if (!arg.startsWith('-')) {
      positionals.push(arg);
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }

  return { positionals, options };
}

export async function main(argv) {
  const { positionals, options } = parseArgs(argv);
  if (options.help || positionals.length === 0) {
    printHelp();
    process.exit(options.help ? 0 : 1);
  }

  const command = positionals[0].toLowerCase();
  if (command !== 'precheck' && command !== 'run') {
    console.error(`无效子命令: ${command}（仅支持 precheck 或 run）`);
    printHelp();
    process.exit(1);
  }

  const targetDir = positionals[1] || process.cwd();
  const plan = buildPrecheckPlan(targetDir, options);

  if (command === 'precheck') {
    if (options.json) {
      console.log(JSON.stringify(plan, null, 2));
    } else {
      console.log(`=== local-ci 预检（只读）===`);
      console.log(`目标项目: ${plan.projectId} (${plan.targetDir})`);
      console.log(`计划来源: ${plan.source} | 探测栈: ${plan.stacks.join(', ') || '-'}`);
      console.log(
        `Git 状态: ${plan.gitBefore.isGitRepo ? `${plan.gitBefore.branch} | HEAD=${plan.gitBefore.headSha ? plan.gitBefore.headSha.slice(0, 8) : '(unborn)'} | 改动=${plan.gitBefore.dirtyCount}` : '非 Git 目录'}`
      );
      console.log(`只读守卫: ${plan.readOnly ? '开启' : '关闭'}`);
      console.log('\n[待执行检查]');
      if (plan.checks.length === 0) {
        console.log('- 未探测到检查项（请传入 --cmd 或添加 .local-ci.json）');
      } else {
        for (const c of plan.checks) {
          console.log(`- ${c.name} (${c.required ? '必选' : '可选'}): ${c.command}`);
        }
      }
      if (plan.limitations.length > 0) {
        console.log('\n[已知受限项]');
        for (const l of plan.limitations) {
          console.log(`- ${l}`);
        }
      }
    }
    process.exit(0);
  }

  const runResult = await executeVerificationPlan(plan, options);
  const summary = writeSummaryAndReport(plan, runResult);

  if (options.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(formatHumanSummary(summary));
  }

  process.exit(summary.exitCode);
}
