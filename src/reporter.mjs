import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const EXIT_CODES = {
  PASS: 0,
  FAIL: 1,
  PARTIAL: 2,
};

function formatIsoWithOffset(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const oh = pad(Math.floor(abs / 60));
  const om = pad(abs % 60);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${oh}:${om}`;
}

export function computeVerdict(plan, runResult) {
  const limitations = [...(plan.limitations || [])];
  const checks = runResult.checkResults || [];
  const readOnlyEnforced = Boolean(plan.readOnly && plan.gitBefore.isGitRepo);
  const readOnlyViolation = readOnlyEnforced && Boolean(runResult.readOnlyDiff.violated);

  if (readOnlyViolation) {
    const details = [];
    if (runResult.readOnlyDiff.headChanged) details.push('HEAD SHA 发生变化');
    if (runResult.readOnlyDiff.sideEffectFiles.length > 0) {
      details.push(`工作区新增/变更项: ${runResult.readOnlyDiff.sideEffectFiles.join(', ')}`);
    } else if (runResult.readOnlyDiff.diffChanged) {
      details.push('已跟踪文件 diff 内容发生变化');
    }
    limitations.push(`只读守卫违规：测试过程修改了目标仓库（${details.join('；')}）`);
  }

  for (const c of checks) {
    if (c.zeroTestsDetected) {
      limitations.push(`检查 ${c.name} 运行了 0 个用例，按防洗绿规则不得判为 PASS`);
    }
    if (c.status === 'SKIP') {
      limitations.push(`检查 ${c.name} 已跳过：${c.notes}`);
    }
    if (!c.required && c.status === 'FAIL') {
      limitations.push(`可选检查 ${c.name} 失败：${c.notes}`);
    }
  }

  const requiredFailed = checks.some((c) => c.required && c.status === 'FAIL');
  const executedPassed = checks.filter((c) => c.status === 'PASS').length;
  const hasPartialCheck = checks.some((c) => c.status === 'PARTIAL' || c.status === 'SKIP');

  let status = 'PASS';
  if (readOnlyViolation) {
    status = 'FAIL';
  } else if (checks.length === 0) {
    status = 'FAIL';
    limitations.push('未探测到任何可执行检查项，且未传入 --cmd 或 .local-ci.json');
  } else if (requiredFailed) {
    status = 'FAIL';
  } else if (executedPassed === 0) {
    status = 'PARTIAL';
    limitations.push('没有任何检查项真实通过（全部跳过或零用例），禁止判为 PASS');
  } else if (hasPartialCheck || limitations.length > 0) {
    status = 'PARTIAL';
  }

  return {
    status,
    exitCode: EXIT_CODES[status],
    readOnlyEnforced,
    readOnlyViolation,
    limitations,
  };
}

export function writeSummaryAndReport(plan, runResult) {
  const verdict = computeVerdict(plan, runResult);
  const summaryPath = path.join(runResult.runDir, 'summary.json');

  const summary = {
    schemaVersion: 1,
    projectId: plan.projectId,
    targetDir: plan.targetDir,
    source: plan.source,
    timestamp: formatIsoWithOffset(),
    status: verdict.status,
    exitCode: verdict.exitCode,
    platform: {
      os: process.platform,
      release: os.release(),
      arch: process.arch,
      nodeVersion: process.version,
      note: '仅证明当前运行环境实测结果，禁止跨平台外推',
    },
    environment: {
      isGitRepo: plan.gitBefore.isGitRepo,
      branch: plan.gitBefore.branch,
      headSha: plan.gitBefore.headSha,
      dirtyBeforeCount: plan.gitBefore.dirtyCount,
      dirtyAfterCount: runResult.gitAfter.dirtyCount,
      readOnlyEnforced: verdict.readOnlyEnforced,
      readOnlyViolation: verdict.readOnlyViolation,
      sideEffectFiles: runResult.readOnlyDiff.sideEffectFiles || [],
    },
    artifacts: {
      runDir: runResult.runDir,
      summaryPath,
      logsDir: runResult.logsDir,
    },
    checks: runResult.checkResults,
    limitations: verdict.limitations,
  };

  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2), 'utf8');
  return summary;
}

export function formatHumanSummary(summary) {
  const lines = [];
  lines.push(`=== local-ci 自动验收回单: [${summary.status}] ===`);
  lines.push(`目标项目: ${summary.projectId} (${summary.targetDir})`);
  lines.push(`计划来源: ${summary.source} | 时间: ${summary.timestamp}`);
  lines.push(
    `运行环境: ${summary.platform.os}/${summary.platform.arch} (Node ${summary.platform.nodeVersion}) | 分支: ${summary.environment.branch || '非 Git'} | HEAD: ${summary.environment.headSha ? summary.environment.headSha.slice(0, 8) : '-'}`
  );
  lines.push(
    `只读守卫: ${summary.environment.readOnlyEnforced ? (summary.environment.readOnlyViolation ? '违规 FAIL' : '通过（工作区零新增污染）') : '未启用'}`
  );

  lines.push('\n[检查明细]');
  if (summary.checks.length === 0) {
    lines.push('- 无可执行检查项');
  } else {
    for (const c of summary.checks) {
      const reqLabel = c.required ? '必选' : '可选';
      const noteText = c.notes ? ` | ${c.notes}` : '';
      lines.push(
        `- [${c.status}] ${c.name} (${reqLabel}, exit=${c.exitCode ?? '-'}, ${c.durationMs}ms): ${c.command}${noteText}`
      );
    }
  }

  if (summary.limitations.length > 0) {
    lines.push('\n[受限说明 / 风险]');
    for (const item of summary.limitations) {
      lines.push(`- ${item}`);
    }
  }

  lines.push(`\n取证文件: ${summary.artifacts.summaryPath}`);
  lines.push(`环境声明: ${summary.platform.note}`);
  return lines.join('\n');
}
