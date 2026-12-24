# DSHCadReader

[English](README.en.md) | **简体中文**

[![Platform](https://img.shields.io/badge/platform-Windows%20x64-blue)](#运行前提)
[![AutoCAD](https://img.shields.io/badge/AutoCAD-2021--2024-red)](#运行前提)
[![MCP](https://img.shields.io/badge/MCP-stdio-green)](#mcp-客户端配置)
[![Version](https://img.shields.io/badge/version-1.23.0-orange)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow)](LICENSE)

**DSHCadReader** 是一款面向 **AutoCAD 原生内核（支持 AutoCAD 2021–2024）** 的 **Model Context Protocol (MCP)** 服务与 .NET 插件。它通过无界面 AutoCAD Core Console (`accoreconsole.exe`) 驱动原生 DWG 读写、几何与标注批量编辑、图纸体检、多图联动核对、参数化钣金展开放样、原生 PNG 预览以及 PDF / DXF 导出，让各类 AI 智能体能够安全、精准、可验证地完成真实工程图任务。

---

## 核心特性

- **原生 AutoCAD 事务，零第三方解析失真**：直接调用 AutoCAD .NET API（`AcDbMgd` / `AcCoreMgd`），完整保真处理 DWG 图层、块参照、关联标注、填充、代理实体与字体样式。
- **严格源图保护与重开验收**：所有写操作均先作用于临时副本，完成后重新以只读模式打开目标 DWG，逐项比对实体几何、尺寸实测值、DWG 版本及源图 SHA-256，**全部通过后才原子发布**，校验失败自动回滚。
- **统一单入口 MCP (`cad`)**：面向任意支持 MCP 的 AI 客户端暴露清晰的 `action` 路由，覆盖从读图、分析、改图到交付出图的完整工程闭环：
  - **目录与读取**：`list_dwgs`、`read`、`inspect`（支持类型/Handle/图层/窗口/块参照筛选、常用字段别名自动兼容与 `vertexLimit` 分页）
  - **分析与体检**：`analyze`（空间视图分组、图层统计、断缝与 T 型搭接拓扑检测、双图 `diff`、一键 `audit` 图纸体检）
  - **创建与编辑**：`create_dwg`（原生新建公制标准图纸）、`edit`（批量几何/文字/块属性/图层线宽/标注样式/填充/复制/炸开/图框换幅/`rules` 窗选平移、支持安全 `inPlace: true` 与 `overwrite: true`）、`change_dimensions`
  - **跨图联动**：`cross_check`（多图图号齐套、手改标注偏差、共享尺寸与断缝核对）、`cross_edit`（跨图批量改字/属性与失败自动回滚）
  - **参数化钣金展开放样**：`unfold`（支持 `cone_frustum` 圆锥台、`square_to_round` 天圆地方、`miter_elbow` 多节虾米弯头、`tee_branch` 正交三通、`tapered_tee` 渐缩斜三通、`bend_profile` 折弯件、`flange_ring` 带孔圆法兰环；支持中性层 K 系数、`seamAt` 合缝位置、自动图框并返回 `frameHandle`、独立纯净输出 `standalone` 及 `cncOnly` 激光下料模式）
  - **可视化与交付**：`preview`（原生 PNG 整图/局部放大预览、Handle 叠加标注、字形级 `missingFonts` 与代理实体渲染诊断）、`export_pdf`（原生 `DWG To PDF.pc3` 精确图幅比例与 TrueType 字体子集嵌入检测）、`export_dxf`（原生 `R2007`/`R2013`/`R2018` CNC DXF 导出）
  - **经验库与清理**：`experience`（记录通过验收的历史操作摘要）、`cleanup`（按 `previewId` 清理预览临时产物）

---

## 系统架构

```text
AI 客户端 (Claude / Codex / Cursor / Harness / Strata / ZCode / Hermes 等)
        │  JSON-RPC over stdio (MCP)
        ▼
Node.js MCP 服务 (harness-mcp.mjs + *.mjs，零外部 npm 运行依赖)
  ├─ 参数 Schema 校验与错误提示
  ├─ 空间分析 / 拓扑比对 / 钣金展开放样计算
  └─ 候选副本重开核验与原子发布
        │  无界面调用 accoreconsole.exe
        ▼
AutoCAD 2021–2024 Core Console + 原生 .NET 4.8 x64 插件 DLL
  └─ DSHREAD / DSHEDITGEOMETRY / DSHCREATEDWG / DSHPREVIEW / DSHEXPORTPDF / DSHEXPORTDXF
```

---

## 运行前提

- **操作系统**：Windows 10 / 11（x64）
- **AutoCAD**：本机已安装 AutoCAD 2021–2024（自动探测安装目录；自定义目录可通过环境变量 `DSHCAD_AUTOCAD_DIR` 指定）
- **Node.js**：Node.js 18+（推荐 20+）
- **从源码编译额外需要**：.NET SDK（支持 `net48`）或 Visual Studio 2022（含 .NET Framework 4.8 Targeting Pack）

---

## 快速开始

### 方式一：使用 Release 安装包（推荐）

1. 从本仓库 [Releases](../../releases) 页面下载最新版 Windows x64 安装程序（可对照 `.sha256` 校验完整性）。
2. 双击运行安装向导，或通过命令行静默安装：
   ```powershell
   .\DSHCadReader-1.23.0-Setup-x64.exe --install-dir "$env:LOCALAPPDATA\Programs\DSHCadReader\1.23.0"
   ```
3. 按下方 **MCP 客户端配置** 将安装目录中的 `harness-mcp.mjs` 注册到你的 AI 客户端即可使用。

### 方式二：从源码编译

```powershell
# 编译 Release x64 插件 DLL
powershell -ExecutionPolicy Bypass -File .\build.ps1 -Rebuild

# （可选）打包独立 x64 安装程序（输出至 dist\）
powershell -ExecutionPolicy Bypass -File .\installer\Build-Installer.ps1
```

若 AutoCAD 安装在非默认路径，可在编译时指定 `AcadDir` 或在运行期设置 `DSHCAD_AUTOCAD_DIR`。

---

## MCP 客户端配置

将以下 stdio MCP 服务添加到你的客户端配置中（将路径替换为实际安装或克隆目录）：

```json
{
  "mcpServers": {
    "dshcad": {
      "command": "node",
      "args": ["C:\\Path\\To\\DSHCadReader\\harness-mcp.mjs"],
      "env": {
        "DSHCAD_AUTOCAD_DIR": "C:\\Program Files\\Autodesk\\AutoCAD 2024"
      }
    }
  }
}
```

### 常用环境变量

| 环境变量 | 说明 |
| --- | --- |
| `DSHCAD_AUTOCAD_DIR` | 指定 AutoCAD 安装目录（未设置时自动探测 2021–2024） |
| `DSHCAD_LANGUAGE` | AutoCAD Core Console 语言代码（如 `zh-CN`、`en-US`） |
| `DSHCAD_PREVIEW_DIR` | 预览 PNG 与报告输出目录 |
| `DSHCAD_EXPERIENCE_DIR` | 经验库存储目录 |
| `DSHCAD_LEGACY_TOOLS` | 设为 `1` 时额外暴露旧版独立工具名（默认仅暴露统一入口 `cad`） |

---

## 调用示例

### 1. 读取与体检图纸

```json
{
  "action": "analyze",
  "dwgPath": "C:\\Drawings\\valve.dwg",
  "analysis": { "section": "audit" }
}
```

### 2. 参数化钣金展开放样（带自动图框）

```json
{
  "action": "unfold",
  "outputPath": "C:\\Drawings\\tee-unfold.dwg",
  "unfold": {
    "partType": "tapered_tee",
    "mainStartDiameter": 350,
    "mainEndDiameter": 250,
    "mainLength": 584,
    "branchDiameter": 200,
    "branchAngleDeg": 30,
    "branchOffset": 242,
    "branchOffsetRef": "wall",
    "branchLength": 300,
    "thickness": 3,
    "diameterBasis": "inner",
    "seamAt": "shortest",
    "withFrame": true
  }
}
```

### 3. 按精确图幅导出 PDF 或 CNC DXF

```json
{
  "action": "export_pdf",
  "dwgPath": "C:\\Drawings\\tee-unfold.dwg",
  "outputPath": "C:\\Drawings\\tee-unfold.pdf",
  "overwrite": true,
  "pdf": { "paper": "A0", "orientation": "landscape", "fit": "frame", "frameHandle": "A5" }
}
```

```json
{
  "action": "export_dxf",
  "dwgPath": "C:\\Drawings\\tee-unfold.dwg",
  "outputPath": "C:\\Drawings\\tee-unfold.dxf",
  "dxfVersion": "R2013",
  "overwrite": true
}
```

---

## 更多文档

- 版本变更日志：[CHANGELOG.md](CHANGELOG.md)
- 详细架构与功能参考：[PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md)
- 安装与多客户端部署指南：[installer/Install-Guide.md](installer/Install-Guide.md)

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
