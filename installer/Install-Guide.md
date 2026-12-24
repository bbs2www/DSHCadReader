# DSHCadReader 安装与 Agent 部署指南

本文档既可供人工安装参考，也可直接交给目标电脑上的 AI Agent（Harness / Codex / Strata / ZCode / 任意 stdio MCP 客户端）按步骤自动完成部署。

## 1. 目标电脑前置条件

1. **操作系统**：64 位 Windows。
2. **AutoCAD 2021–2024**：已安装并激活任意一版（2021/2022/2023/2024，安装与运行均自动按 `2024→2023→2022→2021` 探测），且当前 Windows 用户**至少交互启动过一次桌面版 AutoCAD**（生成 HKCU Profile，否则 `accoreconsole.exe` 会报 Profile 错误）。
3. **运行环境**：
   - `.NET Framework 4.8`（Windows 10/11 自带，目标机无需安装 Visual Studio 或 .NET SDK）。
   - `Node.js` x64（建议 v20+，终端执行 `node --version` 可返回版本号）。

## 2. 校验并静默安装（推荐 Agent 执行）

将 `DSHCadReader-<版本>-Setup-x64.exe`（及可选 `.sha256`）放到目标电脑本地目录后，使用 `--install-dir <全新绝对路径>` 执行**无弹窗静默安装**：

```powershell
# 1) 可选：核对 SHA-256（与同目录 .sha256 文件比对）
Get-FileHash -LiteralPath '.\DSHCadReader-1.23.0-Setup-x64.exe' -Algorithm SHA256

# 2) 静默安装到全新的版本目录（注意：目标目录必须尚不存在，否则安装程序会拒绝覆盖）
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\DSHCadReader\1.23.0'
Start-Process -FilePath '.\DSHCadReader-1.23.0-Setup-x64.exe' -ArgumentList "--install-dir `"$installDir`"" -Wait -PassThru

# 3) 查看自动探测结果（Node.js 路径、AutoCAD 路径、语言）
Get-Content -LiteralPath (Join-Path $installDir 'install-result.txt')
```

> 双击 `.exe` 则进入交互模式，默认安装到 `%LOCALAPPDATA%\Programs\DSHCadReader\<版本号>`。

安装完成后，目录内包含：
- `harness-mcp.mjs` 及依赖 `.mjs`（MCP stdio 服务端入口）
- `bin\Release\net48\DSHCadReader.dll`（AutoCAD 2024 插件）
- `install-result.txt`（环境探测摘要）
- `harness-registration.yml`（预生成的 Harness 注册片段）

## 3. 注册到各类 MCP 客户端

> 统一约定：
> - **command**：本机 `node.exe` 完整路径（如 `C:\Program Files\nodejs\node.exe`）
> - **args**：`["<installDir>\\harness-mcp.mjs"]`
> - **timeout**：建议不低于 `90s`（AutoCAD Core Console 冷启动需 3~10 秒）
> - **可选环境变量**（未设置时自动探测默认值）：
>   - `DSHCAD_AUTOCAD_DIR`：包含 `accoreconsole.exe` 的目录（默认 `C:\Program Files\Autodesk\AutoCAD 2024`）
>   - `DSHCAD_AUTOCAD_LANGUAGE`：`zh-CN` 或 `en-US`

### 3.1 DeepSeek Harness
1. 退出 Harness，备份 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`。
2. 打开 `<installDir>\harness-registration.yml`，将片段合并到 `cordis.patch.yml`（若已有 `id: mcp-dshcad2024`，直接更新其 `command`、`args`、`env`，不要重复 ID）。
3. UTF-8 保存并重启 Harness。

### 3.2 Codex CLI (`%USERPROFILE%\.codex\config.toml`)
```toml
[mcp_servers.dshcad2024]
command = "C:\\Program Files\\nodejs\\node.exe"
args = ["C:\\Users\\<用户名>\\AppData\\Local\\Programs\\DSHCadReader\\1.23.0\\harness-mcp.mjs"]
startup_timeout_sec = 30
tool_timeout_sec = 120
```

### 3.3 Strata (`%USERPROFILE%\.strata\data\state.json`)
在 `agentTools.custom` 数组中新增（或更新 `id: "dshcad2024"`）：
```json
{
  "id": "dshcad2024",
  "name": "DSHCAD2024",
  "about": "AutoCAD DWG MCP: list, read, inspect and modify local DWG drawings.",
  "kind": "server",
  "enabled": true,
  "instructions": "",
  "command": "",
  "address": "C:\\Program Files\\nodejs\\node.exe",
  "args": ["C:\\Users\\<用户名>\\AppData\\Local\\Programs\\DSHCadReader\\1.23.0\\harness-mcp.mjs"],
  "cwd": "",
  "shell": "auto",
  "timeoutSec": 120
}
```

### 3.4 ZCode / 通用 stdio MCP 客户端（Claude Desktop、Cursor 等）
```json
{
  "mcpServers": {
    "dshcad2024": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\Users\\<用户名>\\AppData\\Local\\Programs\\DSHCadReader\\1.23.0\\harness-mcp.mjs"]
    }
  }
}
```

> **重要**：所有客户端修改配置或升级版本后，**必须重启客户端（或重载 MCP 服务）**，因为 `node.exe harness-mcp.mjs` 为常驻子进程，未重启会继续执行旧版 JS 逻辑。

## 4. 最小化部署验收

### 4.1 协议握手自检（无需启动 AutoCAD）
在终端验证 MCP 服务可正常启动并返回 `1.23.0`：
```powershell
'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"verify","version":"1.0"}}}' | node "$installDir\harness-mcp.mjs"
```
输出中应包含 `"name":"dshcad2024","version":"1.23.0"`。

### 4.2 实机端到端验收（在客户端会话中执行）
1. 建图自检：调用 `cad(action="create_dwg", outputPath="D:\\cad-test\\smoke.dwg", overwrite=true)`，确认返回 `status` 成功且生成 `smoke.dwg`。
2. 读图自检：调用 `cad(action="inspect", dwgPath="D:\\cad-test\\smoke.dwg", query={"limit": 5})`，确认返回正常。
3. 出图自检：调用 `cad(action="export_pdf", dwgPath="D:\\cad-test\\smoke.dwg", overwrite=true)`，确认生成 PDF 且返回 `pdfFonts`。

## 5. 升级、卸载与常见问题

- **升级**：新旧版本并排安装在 `%LOCALAPPDATA%\Programs\DSHCadReader\<版本号>`；将客户端配置中的 `args` 指向新版目录并重启客户端，验证无误后可删除旧版本目录。
- **卸载**：从客户端移除 `dshcad2024` 配置并退出客户端，然后删除对应安装目录；缓存与经验记录位于 `%LOCALAPPDATA%\DSHCadReader`，按需保留或清理。
- **排错**：
  - `Problem with setting up current profile`：目标用户未运行过桌面版 AutoCAD 2024，或客户端沙箱拦截了注册表访问（需以普通主机权限运行 MCP 进程）。
  - 工具超时：将客户端 MCP 单次调用超时调至 `>= 90s`（推荐 `120s`）。
  - 无法找到 AutoCAD：在 MCP 配置 `env` 中显式设置 `DSHCAD_AUTOCAD_DIR` 指向含 `accoreconsole.exe` 的目录（如 `C:\Program Files\Autodesk\AutoCAD 2021`）。
  - AutoCAD 2021 实机若报 `AcDbMgd`/`AcMgd` `24.3.0.0` 版本找不到：说明 2021 未自动重定向高版本引用，将 2021 安装目录下的 `AcMgd.dll`/`AcDbMgd.dll`/`AcCoreMgd.dll` 用于基线编译即可全系列兼容。
