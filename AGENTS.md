# local-ci 项目规范

## 项目定位与核心功能

基于零依赖 Node.js ESM（Node.js `>= 20`）的证据驱动本地自动测试与验收 CLI 工具，面向 Windows 多项目工作区提供统一验证入口。

- 自动探测目标项目技术栈（`.NET` / `Node.js + pnpm`）或读取项目级 `.local-ci.json` 验收集，执行预检与隔离环境下的真实命令。
- 通过执行前后 `git status` / `HEAD SHA` 快照实现只读边界防篡改守卫，输出结构化 `summary.json`、分步日志与 `PASS` / `PARTIAL` / `FAIL` 三态回单。

## 核心目录结构

```text
local-ci/
├── bin/               # CLI 入口（local-ci.mjs 与 Windows local-ci.cmd）
├── src/               # 核心模块（参数解析、预检探测、隔离执行、三态报告）
├── tests/             # 基于 node --test 的单元与端到端回归测试
└── docs/              # 现行架构与 summary.json 契约文档
```

## 文档入口

- 项目说明与使用手册：`README.md`
- 当前进度与验证快照：`ROADMAP.md`
- 架构与三态判定契约：`docs/architecture.md`

## 约定与注意事项

- 工具与风格：零外部 npm 依赖，纯 Node.js ESM（`.mjs`），统一 UTF-8 无 BOM；调用 `git` 时固定 `LC_ALL=C` 与 `windowsHide: true`。
- 标杆与禁区：不引入构建编译步骤或重型第三方框架；运行产物与取证日志默认落入 `.tmp/`，禁止写入被测项目源码树。
- 常见雷区：Windows 下执行 `pnpm` / `npm` 等 `.cmd` 封装脚本需通过正确 shell 或 `cmd.exe /d /s /c` 调度，且超时终止需清理进程树避免句柄挂起。

## 项目红线

- **只读测试边界**：默认强制开启执行前后工作区快照对比；未显式传入 `--allow-dirty-side-effects` 时，测试过程污染目标仓库一律判 `FAIL` 并列出变动文件。
- **严禁洗绿**：0 项检查执行、所有检查被跳过、或测试框架输出 0 个用例运行（除非配置显式标注 `allowZeroTests: true`）时，绝不判定为 `PASS`。
- **严禁跨环境外推**：`summary.json` 必须记录真实 OS、架构、运行时版本与受限项（`limitations`），仅证明当前实测环境。

## 常用命令与验证

预检与运行示例：

```powershell
node bin/local-ci.mjs precheck D:\TeamProject\local-ci
node bin/local-ci.mjs run D:\TeamProject\local-ci
```

日常局部与全量测试：

```powershell
node --test tests/local-ci.test.mjs
```
