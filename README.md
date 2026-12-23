# local-ci

面向 Windows 多项目工作区的证据驱动本地 CI 与自动验收 CLI 工具，将多技术栈项目的预检、真实执行、只读防篡改守卫、结构化 `summary.json` 取证和 `PASS` / `PARTIAL` / `FAIL` 三态回单收口为统一确定性入口。

## 核心功能

- **多栈预检与自定义清单**：自动探测目标项目的 Git 状态与技术栈（`.NET`、`Node.js / pnpm / npm`），支持通过项目根目录可选 `.local-ci.json` 或 `--cmd` 显式覆盖验证步骤。
- **只读守卫与隔离临时目录**：为子进程注入独立 `TEMP` / `TMP` 目录，并比对执行前后 `git status --porcelain` 与 `HEAD SHA`，防止「只读测试」意外污染业务仓库。
- **防洗绿三态回单**：按确定规则生成 `summary.json` 与分步日志，严格判定 `PASS`（退出码 `0`）、`PARTIAL`（退出码 `2`）或 `FAIL`（退出码 `1`）。

## 快速开始

运行前提：Node.js `>= 20`（当前环境实测 `v24.21.0`）、Git CLI；零外部依赖，无需安装 `node_modules`。

```powershell
# 预检目标项目（只读探测技术栈与待执行步骤）
node D:\TeamProject\local-ci\bin\local-ci.mjs precheck D:\TeamProject\local-ci

# 执行验收并输出 summary.json 与三态回单
node D:\TeamProject\local-ci\bin\local-ci.mjs run D:\TeamProject\local-ci

# 也可在 Windows 终端直接使用包装脚本
D:\TeamProject\local-ci\bin\local-ci.cmd run D:\TeamProject\local-ci
```

## 使用说明

```powershell
# 1. 对任意项目显式指定定向验证命令（支持重复传多个 --cmd）
node bin/local-ci.mjs run D:\TeamProject\ppt-demo --cmd "typecheck::pnpm typecheck"

# 2. 自定义输出目录与单步超时（秒）
node bin/local-ci.mjs run D:\TeamProject\login-keeper --out D:\TeamProject\.tmp\ci-out --timeout 180

# 3. 输出机器可读 JSON（stdout 仅输出 summary.json 内容）
node bin/local-ci.mjs run D:\TeamProject\local-ci --json
```

### 退出码约定

- `0`：`PASS`（至少 1 项真实检查通过，无必选失败、无受限项、无只读违规）
- `2`：`PARTIAL`（核心检查通过，但存在可选跳过、未测覆盖缺口或受限声明）
- `1`：`FAIL`（必选检查失败、超时、命令出错、只读守卫检测到工作区污染或参数非法）

## 配置说明（可选 `.local-ci.json`）

在目标项目根目录按需放置 `.local-ci.json` 即可精确声明验收集（缺省时自动探测）：

```json
{
  "version": 1,
  "readOnly": true,
  "checks": [
    {
      "name": "unit-tests",
      "command": "node --test tests/local-ci.test.mjs",
      "required": true,
      "timeoutSec": 120,
      "allowZeroTests": false
    }
  ],
  "limitations": []
}
```

## 相关文档

- [项目进度与验证](ROADMAP.md)
- [架构设计与三态判定契约](docs/architecture.md)
