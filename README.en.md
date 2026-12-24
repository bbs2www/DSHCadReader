# DSHCadReader

**English** | [简体中文](README.md)

[![Platform](https://img.shields.io/badge/platform-Windows%20x64-blue)](#prerequisites)
[![AutoCAD](https://img.shields.io/badge/AutoCAD-2021--2024-red)](#prerequisites)
[![MCP](https://img.shields.io/badge/MCP-stdio-green)](#mcp-client-configuration)
[![Version](https://img.shields.io/badge/version-1.23.0-orange)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow)](LICENSE)

**DSHCadReader** is a **Model Context Protocol (MCP)** server and native **.NET plugin for AutoCAD (2021–2024)**. Driven headlessly through AutoCAD Core Console (`accoreconsole.exe`), it enables any MCP-compatible AI agent to inspect, audit, edit, unfold sheet-metal parts, preview PNGs, and export verified PDFs and CNC-ready DXFs directly on native DWG files with strict reopen verification.

---

## Key Features

- **Native AutoCAD Kernel — Zero Third-Party DWG Distortion**: Uses official AutoCAD .NET APIs (`AcDbMgd` / `AcCoreMgd`) to preserve layers, block references, associative dimensions, hatches, proxy entities, and text styles in native DWG files.
- **Strict Source Protection & Reopen Verification**: Every write operation executes on a temporary copy, reopens the candidate DWG in read-only mode, and verifies target geometry, dimension measurements, untouched entities, DWG version, and source SHA-256 before atomic publication. Any mismatch aborts without modifying the original file.
- **Unified Single-Entry MCP Tool (`cad`)**: Clean `action`-routed interface covering the full CAD engineering lifecycle:
  - **Discovery & Inspection**: `list_dwgs`, `read`, `inspect` (filter by entity type, handle, layer, bounding window, or block reference; field projection with common alias support and configurable `vertexLimit` up to 200)
  - **Analysis & Health Audit**: `analyze` (spatial view clustering, layer summary, endpoint gap & T-junction topology check, two-drawing `diff`, and one-shot `audit`)
  - **Creation & Batch Editing**: `create_dwg` (pristine metric drawings), `edit` (batch geometry, texts, block attributes, ISO/GB/T layer lineweights, dimension styles, hatches, clones, explodes, sheet format scaling, rule-based window moves, safe atomic `inPlace: true` and `overwrite: true`), `change_dimensions`
  - **Cross-Drawing Linkage**: `cross_check` (drawing number consistency, manual dimension overrides, shared dimensions, topology) and `cross_edit` (batch text/attribute updates across multiple drawings with automatic rollback on error)
  - **Parametric Sheet-Metal Unfolding**: `unfold` (`cone_frustum`, `square_to_round`, `miter_elbow`, `tee_branch`, `tapered_tee`, `bend_profile`, `flange_ring`; neutral-axis K-factor, configurable seam placement `seamAt`/`seamAngleDeg`, automatic title-block frame returning `frameHandle`, `standalone` mode, and laser-ready `cncOnly` output)
  - **Visualization & Deliverables**: `preview` (native PNG full/region renders, handle overlay annotations, glyph-level OpenType `cmap` `missingFonts` validation for `.ttf`/`.ttc`/`.shx`, and proxy rendering diagnostics), `export_pdf` (native `DWG To PDF.pc3` exact scale/paper export with TrueType subset font diagnostics), `export_dxf` (native `R2007`/`R2013`/`R2018` ASCII DXF for CNC nesting)
  - **Experience & Cleanup**: `experience` (compact verified edit history) and `cleanup` (remove temporary preview artifacts by `previewId`)

---

## Architecture

```text
AI Clients (Claude / Codex / Cursor / Harness / Strata / ZCode / Hermes, etc.)
        │  JSON-RPC over stdio (MCP)
        ▼
Node.js MCP Server (harness-mcp.mjs + *.mjs, zero npm runtime dependencies)
  ├─ Schema validation & actionable error diagnostics
  ├─ Spatial / topology analysis & parametric sheet-metal unfolding
  └─ Read-only reopen verification & atomic file publication
        │  Headless accoreconsole.exe invocation
        ▼
AutoCAD 2021–2024 Core Console + Native .NET Framework 4.8 x64 Plugin DLL
  └─ DSHREAD / DSHEDITGEOMETRY / DSHCREATEDWG / DSHPREVIEW / DSHEXPORTPDF / DSHEXPORTDXF
```

---

## Prerequisites

- **OS**: Windows 10 / 11 (x64)
- **AutoCAD**: AutoCAD 2021–2024 installed locally (auto-detected; override via `DSHCAD_AUTOCAD_DIR`)
- **Node.js**: Node.js 18+ (20+ recommended)
- **Building from source additionally requires**: .NET SDK (with `net48` targeting) or Visual Studio 2022 (.NET Framework 4.8 Developer Pack)

---

## Quick Start

### Option 1: Prebuilt Windows Installer (Recommended)

1. Download the latest Windows x64 installer from the [Releases](../../releases) page (verify checksum against `.sha256`).
2. Run the installer UI, or install silently from PowerShell:
   ```powershell
   .\DSHCadReader-1.23.0-Setup-x64.exe --install-dir "$env:LOCALAPPDATA\Programs\DSHCadReader\1.23.0"
   ```
3. Register `harness-mcp.mjs` in your MCP client (see below).

### Option 2: Build from Source

```powershell
# Build Release x64 plugin DLL
powershell -ExecutionPolicy Bypass -File .\build.ps1 -Rebuild

# (Optional) Package standalone x64 installer (outputs to dist\)
powershell -ExecutionPolicy Bypass -File .\installer\Build-Installer.ps1
```

---

## MCP Client Configuration

Add the following stdio server entry to your MCP client configuration (replace the path with your actual installation or clone directory):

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

### Environment Variables

| Variable | Description |
| --- | --- |
| `DSHCAD_AUTOCAD_DIR` | Path to AutoCAD installation directory (auto-detects 2021–2024 if omitted) |
| `DSHCAD_LANGUAGE` | AutoCAD Core Console language code (e.g., `en-US`, `zh-CN`) |
| `DSHCAD_PREVIEW_DIR` | Output directory for PNG previews and reports |
| `DSHCAD_EXPERIENCE_DIR` | Directory for verified edit records |
| `DSHCAD_LEGACY_TOOLS` | Set to `1` to expose legacy individual tool names alongside unified `cad` |

---

## Usage Examples

### 1. Audit a Drawing

```json
{
  "action": "analyze",
  "dwgPath": "C:\\Drawings\\valve.dwg",
  "analysis": { "section": "audit" }
}
```

### 2. Unfold a Tapered Tee with Automatic Frame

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

### 3. Export Exact-Scale PDF or CNC DXF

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

## Documentation

- Release history: [CHANGELOG.md](CHANGELOG.md)
- Architecture & detailed reference (Chinese): [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md)
- Installation & multi-client deployment guide (Chinese): [installer/Install-Guide.md](installer/Install-Guide.md)

---

## License

This project is licensed under the [MIT License](LICENSE).
