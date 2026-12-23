# local-ci 架构与三态判定契约

## 1. 模块职责

```text
bin/local-ci.mjs  --->  src/cli.mjs       参数解析、子命令路由与退出码映射
                          ├── src/detector.mjs   Git 快照、技术栈自动探测、.local-ci.json 解析
                          ├── src/runner.mjs     隔离临时环境、分步命令执行、超时处理、只读防篡改校验
                          └── src/reporter.mjs   防洗绿规则、PASS/PARTIAL/FAIL 三态判定、summary.json 与终端回单
```

## 2. 执行生命周期

1. **Precheck（预检）**
   - 校验目标目录存在且可读。
   - 若存在 `.git`，通过 `git rev-parse` / `git status --porcelain`（强制 `LC_ALL=C`）采集初始分支、`HEAD SHA` 与脏文件基线快照。
   - 按优先级构建检查清单：CLI `--cmd` > 目标项目 `.local-ci.json` > 自动技术栈探测（`package.json` / `.slnx` / `.sln` / `.csproj`）。
2. **Isolated & Guarded Run（隔离与只读守卫执行）**
   - 在输出目录创建 `<runDir>/isolated-tmp/` 与 `<runDir>/logs/`，将子进程 `TEMP`、`TMP` 与 `LOCAL_CI_RUN_DIR` 指向该隔离目录。
   - 按顺序执行每个检查项，完整捕获 `stdout` / `stderr` 落盘至 `<runDir>/logs/<index>-<name>.log`，记录精确 `exitCode`、`durationMs`、`timedOut`。
   - 执行完毕后再次采集目标目录 `git status --porcelain` 与 `HEAD SHA`；计算与基线快照的精确差集，定位任何测试期间产生的新增、修改或删除文件。
3. **Anti-Greenwashing & Tri-State Verdict（防洗绿与三态判定）**
   - 若开启只读模式且检测到工作区污染或 `HEAD` 变更 -> 强制 `FAIL`，记录 `readOnlyViolation: true` 与污染文件列表。
   - 若任一 `required !== false` 的检查退出码非 `0` 或超时 -> `FAIL`。
   - 若无任何真实执行成功的检查（`executedCount === 0`）-> `FAIL`（无配置命令时）或 `PARTIAL`（仅有未测覆盖缺口时），绝不判 `PASS`。
   - 若某检查未声明 `allowZeroTests: true`，且日志命中 `0 tests ran` / `No test is available` / `tests 0` / `Total tests: 0` 等零用例信号 -> 禁止判 `PASS`，自动降级为 `PARTIAL` 并追加 `limitations`。
   - 若存在可选检查失败、被跳过项、或存在任何 `limitations`（如缺少自动化测试脚本）-> `PARTIAL`。
   - 仅当至少 1 项检查真实通过、无必选失败、无只读违规且 `limitations` 为空 -> `PASS`。

## 3. `summary.json` 契约（Schema v1）

```json
{
  "schemaVersion": 1,
  "projectId": "local-ci",
  "targetDir": "D:\\TeamProject\\local-ci",
  "source": "manifest | cli | auto-detect",
  "timestamp": "2026-12-23T18:15:00+08:00",
  "status": "PASS",
  "exitCode": 0,
  "platform": {
    "os": "win32",
    "release": "10.0.26100",
    "arch": "x64",
    "nodeVersion": "v24.21.0",
    "note": "仅证明当前运行环境实测结果，禁止跨平台外推"
  },
  "environment": {
    "isGitRepo": true,
    "branch": "main",
    "headSha": "...",
    "dirtyBeforeCount": 0,
    "dirtyAfterCount": 0,
    "readOnlyEnforced": true,
    "readOnlyViolation": false,
    "sideEffectFiles": []
  },
  "artifacts": {
    "runDir": "...",
    "summaryPath": "...",
    "logsDir": "..."
  },
  "checks": [
    {
      "name": "node-test",
      "command": "node --test tests/local-ci.test.mjs",
      "required": true,
      "status": "PASS",
      "exitCode": 0,
      "timedOut": false,
      "zeroTestsDetected": false,
      "durationMs": 230,
      "logFile": "logs/01-node-test.log",
      "notes": ""
    }
  ],
  "limitations": []
}
```
