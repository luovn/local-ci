# local-ci ROADMAP

> 本项目进度快照源；同一事项只留一个当前状态，历史「下一步」不构成授权。

## 当前阶段

P0（MVP 最小可用闭环）已落地并通过全部单元测试、自举验收与工作区双栈预检，可直接用于日常只读自动测试与三态回单。

## 进行中

- 无

## 待办

- 按需扩展跨环境执行器（如 WSL2 / Docker 隔离跑 Linux 用例并汇总多平台 `summary.json`）。

## 阻塞与待确认

- 无

## 最近完成

- 2026-12-24 17:50：对齐工作区更名并消除默认输出路径硬编码 -- 修改 `src/runner.mjs` 的 `resolveRunDir` 动态读取上级 `.project/projects.json` 的 `workspace.workspaceTempDir`（缺失或配置异常时安全回退 `.tmp/workspaces/projects`），同步更新 `AGENTS.md`、`README.md` 与 `docs/architecture.md` 示例路径为 `D:\Projects`，并在 `tests/local-ci.test.mjs` 补充端到端与容错回归用例。
- 2026-12-24 10:10：增强只读守卫指纹 -- 在 `detector.mjs` 与 `runner.mjs` 中为未跟踪文件（含 0 提交 unborn 仓库）补充路径 + 体积 + SHA-256 内容指纹比对（`~?? <file>`），堵死测试原地覆写已有未跟踪文件漏报盲区，并新增专项回归用例；同步收口已关联 GitHub 远端待办。
- 2026-12-23 18:23：结合 `login-keeper` 实测升级 `.NET` 探测与执行隔离 -- 子进程默认注入 `DOTNET_CLI_TELEMETRY_OPTOUT=1` / `DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1` / `DOTNET_NOLOGO=1`；自动识别零 NuGet 的 `<OutputType>Exe</OutputType>` 测试工程改用 `dotnet run --project`（已有 `obj/project.assets.json` 时自动附加 `--no-restore`）；强化 `dotnet test` 静默空输出防洗绿并补齐回归用例。
- 2026-12-23 18:16：完成 `local-ci` P0 MVP 核心实现与测试套件（`bin/local-ci.mjs`、`bin/local-ci.cmd`、`src/cli.mjs`、`src/detector.mjs`、`src/runner.mjs`、`src/reporter.mjs`、`tests/local-ci.test.mjs`、`.local-ci.json`），支持多栈预检、Windows 进程树超时清理（`taskkill /T /F`）、执行前后 `git status` + `diffHash` 只读守卫、0 用例防洗绿与 `summary.json` 三态回单。
- 2026-12-23 18:10：按 `project-init.md` 规范初始化 `local-ci` 项目骨架（`git init -b main`、`.gitignore`、`AGENTS.md`、`README.md`、`ROADMAP.md`、`docs/architecture.md`）。

## 最近验证

- 2026-12-24 17:48：`node --test tests/local-ci.test.mjs` 9/9 通过（新增 `WORKSPACE-TEMP` 用例覆盖自定义 `workspaceTempDir`、字段缺失与损坏 JSON 回退）；自举执行 `node bin/local-ci.mjs run D:\Projects\local-ci` 返回 `PASS`（退出码 `0`，只读守卫通过、零新增污染，取证文件落盘至工作区标准 `projects/ci` 目录）。限制：仅验证当前 Windows 本机离线环境，未验证 Linux/WSL2 环境。
- 2026-12-24 10:09：`node --test tests/local-ci.test.mjs` 8/8 通过（新增 unborn 仓库未跟踪文件原地覆写拦截用例，确认 `readOnlyViolation=true` 且精确标记 `~?? wip.txt`）。
- 2026-12-23 18:22：零配置全自动验收 `login-keeper`（`local-ci.cmd run D:\TeamProject\login-keeper`）返回 `PASS`（退出码 `0`，只读守卫通过、零新增污染）：`node --test tests\mvp.test.mjs` 6/6 通过（466ms）、`dotnet run --no-restore --project host\SessionKeeper.Host.Tests\SessionKeeper.Host.Tests.csproj` 11/11 通过（1571ms）；`local-ci` 自身 `node --test tests/local-ci.test.mjs` 7/7 通过。限制：仅证明当前 Windows 本机离线环境，未验证真实浏览器扩展加载与 `HKCU` 注册表写入。
- 2026-12-23 18:15：全量自测、自举与跨项目预检验收通过：
  - `node --test tests/local-ci.test.mjs` 6/6 通过（覆盖 `PASS`、必选失败、超时进程树清理零 `EPERM`、只读守卫违规拦截与 `--allow-dirty-side-effects` 放行、0 用例防洗绿 `PARTIAL`、仅构建自动探测 `PARTIAL`、非法子命令/缺失目录报错）。
  - 自举执行 `node bin/local-ci.mjs run D:\TeamProject\local-ci` 返回 `PASS`（退出码 `0`，只读守卫通过，成功落盘 `summary.json`）。
  - 通过 `bin/local-ci.cmd precheck` 对 `ppt-demo`（Node/pnpm）与 `login-keeper`（Node + .NET 10 双栈）只读预检均精准识别命令与受限项。
  - 初始化自检通过（`AGENTS.md` / `README.md` / `ROADMAP.md` 占位符 0、`git diff --check` 通过）；限制：尚未在真实 Linux/WSL2 环境中验证非 Windows 进程组清理分支。
