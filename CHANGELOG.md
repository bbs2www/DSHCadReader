# Changelog

本项目遵循语义化版本规范，权威版本号声明位于 [harness-mcp.mjs](harness-mcp.mjs) 的 `serverInfo.version`。

## [1.23.0] - 2026-12-24

### 新增功能 (Added)
- **原生 DXF 导出 (`cad.export_dxf` / `DSHEXPORTDXF`)**：
  - 支持直接从 DWG 导出 `R2007` / `R2013`（默认）/ `R2018` ASCII DXF，内置源图哈希保护、`SECTION`/`EOF` 结构校验与 `overwrite: true` 原子替换，打通 `unfold(cncOnly: true)` → 激光/CNC 下料链路。
- **钣金展开放样全面增强 (`cad.unfold`)**：
  - 新增 `partType: "flange_ring"` 原生带孔圆法兰环下料（支持外径/内孔/盲板、分度圆、均布螺栓孔、十字中心线、直径标注与精确扣孔净面积/重量）。
  - `tapered_tee` 支持 `seamAt: "shortest" | "longest"`（默认 `"shortest"` 最短母线合缝）与 `seamAngleDeg` 自定义合缝角度；规范化展开方向为管端直边朝下（`y=0`）、相贯曲线朝上，并在图面与 `metrics` 中标注合缝与最短/最长母线长度。
  - `withFrame: true` 返回值直接附带 `frameHandle` 与 `innerFrameHandle`，可直接传给 `export_pdf(fit: "frame")`。
  - 新增 `standalone` 选项：同时传 `dwgPath` 与 `outputPath` 且 `withFrame: true`（非 `inPlace`）时默认 `standalone: true`，仅用源图做 `sourceCheck` 并生成纯净独立展开图，不再混入源图实体。
  - `unfoldSummary` 新增 `totalPieceInstances`（实际下料总件数）及 `seamAllowance === 0` 时的显式 `seamNote` 提示。
- **新增标注直接支持 `displayText` (`newDimensions.displayText`)**：
  - Schema、Node.js 校验/重开核对与 C# `DimensionCreation.cs` 三处同步支持新建标注直接带 `<>` 模板（如 `"8-<>"`、`"16-%%c<>"`），无需拆成两批 `edit`。

### 改进与修复 (Changed & Fixed)
- **`inspect` / `read` 查询体验优化**：
  - `fields` 自动兼容常用别名 `boundingBox`/`bbox` → `box`、`displayText` → `dimensionText`；非法字段报错直接列出完整有效字段枚举。
  - `handlesOnly: true` 与 `fields` 同传时明确提示三种互斥查询模式及 `limit` 上限。
  - `vertexLimit` 上限从 `30` 提升至 `200`（默认 `12`），可一次读取复杂相贯曲线多段线顶点。
- **经验库与字形修复**：
  - `experience` 默认启用 `compact: true` 摘要返回（避免超百 KB 响应撑爆上下文；传 `compact: false` 可取全量）。
  - 展开图面积文字统一使用 ASCII `m2` 替代 Unicode `m²`，避免 `simhei.ttf` 等字体预览出现缺字豆腐块。
  - `export_pdf` 在 SHX 矢量字体导出时于 `pdfFonts.note` 明确说明已转为纯矢量路径。
- **文档与发布准备**：重写脱敏版中英文 [README.md](README.md) 与 [README.en.md](README.en.md)，单元测试扩展至 18 组场景。

---

## [1.22.0] - 2026-12-14

### 新增功能 (Added)
- **钣金展开放样 (`cad.unfold`)**：
  - 新增 [sheet-metal-unfold.mjs](sheet-metal-unfold.mjs)，支持标准钣金件展开放样计算与几何生成。
- **`export_pdf` 覆盖与 PDF 字体子集嵌入诊断**：
  - `export_pdf` 支持顶层 `overwrite: true`（在 AutoCAD 出图、页面方向校正、PDF 头尾校验与源 DWG 哈希校验全部通过后原子替换目标 PDF，失败时保留原文件；默认 `false` 拒绝覆盖）。
  - `export_pdf` 返回新增 `pdfFonts: { embeddedCount, fonts }`，便于直接核验 TrueType 字体子集是否已嵌入 PDF。
- **`.ttc` 集合字体支持与字形级 `missingFonts` 验证**：
  - C# 新增 OpenType `name` 表解析（兼容 `.ttf`/`.ttc` `ttcf` 集合头），`DSHEXPORTPDF` 只读出图前自动为 `.ttc`/`.ttf` 样式补齐 `FontDescriptor` 以支持 PDF 字体子集嵌入；缺字库或纯 ASCII `.shx` 缺 `bigFont` 时在内存态回退 `gbenor.shx` + `gbcbig.shx`（不修改源 DWG）；预览同步覆盖所有 `.ttc` 样式及 `%%` 特殊符号。
  - Node.js `detectMissingFonts` 升级为字形级验证：内置零依赖 OpenType `cmap`（Format 4/12，支持 `.ttc`）解析器，扫描 `TEXT`、`MTEXT`、`INSERT.attributes` 与 `DIMENSION.dimensionText`，按 `file_not_found`、`missing_glyphs`、`missing_bigfont_for_cjk` 三类精细回报并附带 `missingChars`。
- **`dimStyle` 支持自动新建命名标注样式**：
  - 传入不存在的 `dimStyle.name`（如 `GB35`）时，自动克隆当前标注样式新建 `DimStyleTableRecord`、应用参数并设为当前样式，不再报 `Dimension style not found`。
- **多客户端 Agent 部署说明与 AutoCAD 2021–2024 自动探测**：
  - `acad-runner.mjs`、`installer/Setup.cs`（含注册表 `R24.3`~`R24.0`）与 `PreviewCommands.cs` 字体目录解析均支持自动探测 AutoCAD 2021–2024；更新 [installer/Install-Guide.md](installer/Install-Guide.md) 并随发布包提供 `dist/DEPLOY-AGENT.md`，涵盖静默命令行安装与 Harness / Codex / Strata / ZCode / 通用 MCP 客户端注册与验收步骤。

### 改进与修复 (Changed & Fixed)
- **修复 `dimStyle` 刷新覆盖单实体 `linearScale` (`Dimlfac`) 的缺陷**：
  - `GeometryCommands.cs` 在 `dim.SetDimstyleData(style)` 前后保留并恢复单条标注自定义的 `Dimlfac`，彻底修复 1:5 等比例缩放图纸刷新标注样式后测量值回退的问题。
- **修复 `dimStyle` 刷新既有旋转标注被“计划外 `DIMENSION.definition` 变化”拦截**：
  - `edit-verify.mjs` 的 `verifyDrawingSettings` 无论 `applyToExisting` 为 `true` 或 `false`，均通过 `matchingDefinition` 核验几何未偏移后同步重投影后的 `definition`/`textPosition`/`box`。
- **增强 `edit` 参数错误诊断**：
  - 列表参数非数组时直接指出具体字段名与实际类型；操作为空时列出未识别的顶层字段名；垂直/水平 `rotated` 标注漏传旋转角时直接提示 `rotation=1.5707963267948966 (π/2)` 或 `0`。
- **回归测试**：单元测试扩展至 15 组场景，实机 `create-dwg` 回归覆盖 `linearScale:5 + dimStyle` 同批/二次刷新、新建命名样式 `GB35`、`simsun.ttc` PDF 字体子集嵌入与 `export_pdf` `overwrite:true`。

---

## [1.21.0] - 2026-12-10

### 新增功能 (Added)
- **原生新建图纸 (`cad.create_dwg` / `DSHCREATEDWG`)**：
  - 无需外部空白模板，直接通过 AutoCAD 2024 原生 `Database(true, true)` 创建纯净 `AC1032` 新图纸；公制单位（默认 `insunits=4` 毫米）自动初始化 `MeasurementValue.Metric`、国标字库 `Standard`（`gbenor.shx` + `gbcbig.shx`）与公制默认标注样式（`DIMTXT=3.5`、`DIMASZ=2.5`、水平文字）。
  - 支持单步带初始内容建图（`dimStyle`、`ltscale`、`newLayers`、`newLines`、`newGeometry`、`newTextStyles`、`newTexts`、`newDimensions`）并走完整重开核验。
- **跨图联动（轻量 v1：`cad.cross_check` / `cad.cross_edit`）**：
  - 新增 [cross-drawing.mjs](cross-drawing.mjs)：`cross_check` 支持目录/多图/JSON 批量核对图号齐套性、手改标注偏差、共享关键尺寸、断缝与单位一致性；`cross_edit` 支持共享文字/块属性批量替换、按图联动任务、`preview: true` 全局预检及 `rollbackOnError: true` 失败自动回滚副本。
- **标注样式与全局线型比例 (`dimStyle` / `ltscale`)**：
  - `create_dwg` 与 `edit` 支持配置 `ltscale` 及 `dimStyle`（`textHeight`、`arrowSize`、`extensionOffset`、`extensionExtend`、`textGap`、`decimals`、`scale`、`textInsideHorizontal`、`textOutsideHorizontal`、`applyToExisting`），`DSHREAD` 同步导出并在重开阶段逐项核验。
- **图层标准线宽 (`newLayers.lineweightMm`)**：
  - 支持 ISO/GB/T 标准线宽（如粗实线 `0.5`/`0.7` mm、细实线/中心线 `0.25` mm），`DSHREAD` 同步导出 `lineweightMm` 并经重开核验。
- **安全原地更新与显式覆盖 (`inPlace: true` / `overwrite: true`)**：
  - `edit` 新增 `inPlace: true`（在完整临时副本重开核验通过后原子替换源 DWG，消除多批链式临时文件）；`create_dwg` / `edit` 新增 `overwrite: true` 允许核验通过后覆盖已存在目标路径。
- **`DIMENSION` 文字落点与外包框回读**：
  - `DSHREAD` 为 `DIMENSION` 导出 `textPosition` 与完整 `GeometricExtents` 外包框 `box`，并纳入 `inspect.fields` 白名单，支持无视觉模型直接核验标注重叠。

### 改进与修复 (Changed & Fixed)
- **预览中文与标注块渲染修复 (`PreviewCommands.cs`)**：
  - 修复 `PublishToWeb PNG.pc3` 在无界面 Core Console 下将 TrueType 中文（`simsun.ttc` 等）渲染为 `?` 的问题：只读内存态自动回退为 `gbenor.shx` + `gbcbig.shx` 渲染，不修改源 DWG 与 PDF 字体。
  - 将 `DIMENSION.TextStyleId` 纳入预览字体回退并执行 `RecomputeDimensionBlock(true)`，同时将整图与各 `regions` 局部出图统一至独立只读事务与前置 `Regen()` 管线。
  - 全量 C# JSON 请求读取显式指定 `Encoding.UTF8`。
- **`newDimensions` 校验体验与精度修复**：
  - `requireShape` 报错精确列出缺少字段、多余字段与允许字段；Schema 明确 `diameter` 仅需 `chordPoint` + `farChordPoint`（不含 `center`）。
  - 新增标注测量值改用合理工程容差 `matchesMeasurement`（`max(1e-3, |expected| * 1e-5)`），正交旋转角（距 `0 / ±π/2 / ±π` ≤ `1e-5` 弧度）自动归一化，消除浮点尾差误拒。
  - 修复 `requireShape` 对 `integer` 类型的支持（如 `dimStyle.decimals`）。
- **工程化与测试**：
  - `build.ps1` 自动探测持久化 `.NET SDK` 路径（`%LOCALAPPDATA%\DSHCadReader2024\dotnet-sdk`）；新增 `.verification/create-dwg/smoke.mjs` 与 `.verification/cross-drawing/smoke.mjs`，单元测试扩至 13 场景；MCP `instructions` 明确禁止编写外部 stdio 桥接脚本。

---

## [1.20.0] - 2026-11-27

### 新增功能 (Added)
- **目录递归枚举图纸 (`cad.list_dwgs`)**：
  - 新增 `action: "list_dwgs"`，支持 `directory`、`recursive`（默认 `true`）与 `limit`（1–500），无需调用 PowerShell 即可递归列出目录下全部 `.dwg` 文件的路径、大小和修改时间。
- **一键图纸体检 (`cad.analyze`, `section: "audit"`)**：
  - 一次返回代理对象统计与退化包围盒检测（`proxies`）、镜像文字/块参照/块属性（`mirroredTexts`）、最大外框外残留实体（`outsideFrame`）、断缝与 T 型搭接汇总（`topology`）及图层使用情况（`layers`）。
- **代理对象元信息导出与批量炸开转换 (`explodeEntities`)**：
  - `DSHREAD` 为 `ACAD_PROXY_ENTITY` 导出 `originalClassName`、`originalDxfName`、`applicationDescription`、`proxyFlags`、`graphicsMetafileType` 与图纸 `proxyShow`。
  - `cad.edit` 新增 `explodeEntities`，原生调用 `Entity.Explode` 将代理对象或块转为基本图元，移除原实体并经重开校验新增 Handle。
- **预览缺失字体与代理实体渲染诊断**：
  - `DSHREAD` 补充导出文字样式大字体 `bigFont`；`cad.preview` 返回并写入 `report.json` 的 `missingFonts`（缺失字体、样式、受影响数量与句柄）及 `proxyRenderingDiagnostics`（`FullGraphics` / `BoundingBox` / `NoGraphics` 分类与受影响句柄）。
- **批量填充窗选与批次解绑默认值**：
  - `cad.edit.hatches` 支持省略 `handle` 按 `window`（`windowMode: "contains" | "intersects"`）批量筛选平移；新增顶层参数 `dissociateHatches: true` 作为本批 `hatches` 与 `rules` 关联填充的默认解绑开关。
- **镜像文字与块参照真实外包框**：
  - `DSHREAD` 为 `TEXT` 与 `INSERT.attributes` 导出 `mirroredInX`/`mirroredInY`，为 `INSERT` 导出 `isMirrored` 与真实 `GeometricExtents` 外包框 `box`。

### 改进与修复 (Changed & Fixed)
- **项目架构拆分与瘦身**：
  - C# 层抽离 `EditModels.cs`，拆分 `GeometryCommands.cs` 与 `HatchBoundary.cs` 长函数并统一容差常量。
  - Node.js 层拆分 `edit-schemas.mjs`、`edit-verify.mjs`、`acad-runner.mjs`，精简 `geometry-edit.mjs` 与 `harness-mcp.mjs`。
- **`inspect` 参数校验、分页说明与白名单修复**：
  - `drawingQuerySchema` 改为三模式互斥 `oneOf`（完整实体上限 20、指定 `fields` 上限 200、`handlesOnly:true` 上限 500），并将 `query`/`analysis` 校验前置到 `resolveDrawingExport` 之前，确保传 `dwgPath` 遇越界参数时 0 ms 拒收、不启动 AutoCAD。
  - `inspect` 与 `analyze` 分页响应新增 `requestedLimit`、`returned` 及字节上限截断标识（`truncated: true`、`truncationReason: "response_size_limit"`）。
  - `inspect.fields` 白名单补齐 `associative`、`definition`、`blockName`、`scale`、`isMirrored`、`graphicsMetafileType` 等全部导出字段；传单个 `blockReferences` 时自动切换查询作用域至该块。
- **编辑规则与容错修复**：
  - `edit.rules` 窗选默认跳过 `ACAD_PROXY_ENTITY`，新增 `excludeLayers` / `excludeTypes`，对未命中或净位移为零的候选输出显式 `warnings`；块参照平移汇报 `movedAttributeCount`。
  - `LWPOLYLINE.after` 允许省略 `closed`（自动沿用原值）；`deleteLines` 改为无序端点匹配（正向/反向均接受）。
  - `read` 找不到 `layout` 时在报错中列出全部可用布局名；`analyze(section="summary")` 扩展显示前 6 个图层并标注 `layersTruncated`。
  - 修复 `dimensionOverrides.fixedText` 与 `args.dimensions.displayText` 覆盖校验、`verifyDeletedEntities` 关联标注检查、`sheetFormat` 重开校验透传 `skipProxyEntities`/`excludeLayers` 及 `HatchApply` 解绑顺序等 5 处缺陷。
- **测试体系**：新增零依赖单元测试套件 `.verification/unit/smoke.mjs`（覆盖 11 个核心场景），清理 71 个过期临时测试目录。

---

## [1.19.0] - 2026-11-25

### 新增功能 (Added)
- **属性块 (`AttributeReference`) 读写与缩放**：
  - `DSHREAD` 导出 `INSERT` 上的 `attributes`（`handle`、`tag`、`text`、`position`）。
  - `cad.edit` 新增 `blockAttributes`，支持按块参照 Handle 与 `tag` 修改属性文字，并放开 `modelScale` / `translate` 对带属性图块的限制。
- **多行文字 (`MTEXT`) 完整导出与编辑**：
  - `DSHREAD` 补齐 `MTEXT` 的 `rotation` 与 `textStyle` 字段；`cad.edit` 的 `text`、`textMoves` 与 `rules` 均已支持 `MTEXT`。
- **更多 CAD 实体只读导出与布局空间读取**：
  - `DSHREAD` 新增角度标注（`angular2Line` / `angular3Point`）、`MULTILEADER` 文字与引线顶点、`VIEWPORT` 视口参数以及非几何实体（含 `ACAD_PROXY_ENTITY`）外包范围 `box` 导出。
  - `cad.read` 新增 `layout` 参数，支持读取指定图纸空间（PaperSpace）实体与视口。
- **共享块克隆与实体复制变换**：
  - `cad.edit.geometry` 新增 `cloneBlockOnEdit: true`，修改多引用静态块时自动克隆独立块定义再编辑，避免影响其他引用。
  - `cad.edit` 新增 `clone` 操作，支持按 Handle 复制实体并叠加平移、旋转或镜像变换。
- **`HATCH` 显式控制与自动兜底**：
  - `cad.edit` 新增 `detachHatches`（解除关联但保留图元）与 `deleteHatches`（批量删除填充），并支持直接传 `hatches: [{ handle, dx, dy, dissociate: true }]`。
  - 关联填充在全部边界一致平移时走 `TransformBy` 直通路径；含 `ARC` 边界拉伸时走提交后重算；遇到包含 `INSERT` 块边界或局部子环重建 `InvalidInput` 时，自动解除关联并按边界位移同步更新环顶点（`AUTO_DISSOCIATED_HATCHES`）。
- **辅助看图与批量分析增强**：
  - `cad.preview` 新增 `annotateHandles: true`，在只读内存副本出图中叠加 `#Handle` 红色标签以便定位。
  - `cad.inspect` 新增 `handlesOnly: true`（单页最多 500 个 Handle），且指定 `fields` 时单页上限放宽至 100 条。
  - `cad.analyze` 新增双图对比模式 `section: "diff"`（及 `section: "topology"` 传入 `baselineDwgPath` / `baselineJsonPath`），支持检测新增开放端点、已闭合端点与 `HATCH` 范围/面积/关联变化。
  - `cad.analyze (section="topology")` 与 `cad.edit (topologyTolerance)` 新增 **T 型搭接（点到线段内部垂足）** 检测与修改后脱离拦截（`topologyKind: "t_junctions"`、`diffKind: "detached_tjunctions"`）。

### 改进与修复 (Changed & Fixed)
- **规则引擎 (`edit.rules`) 增强**：
  - 支持省略 `handles` 直接按 `window` + 可选 `types` / `layers` 筛选实体。
  - `ARC` / `CIRCLE` 与 `ACAD_PROXY_ENTITY` / `INSERT` / `SPLINE` 等实体完全位于 `window` 内时自动按整体平移处理，且支持多条规则自动累加 `(dx, dy)`。
  - 放宽含圆弧段（`bulge !== 0`）多段线的拉伸限制：只要弧段两端点位移一致（弧段自身不变形），允许参与窗口拉伸与 `change_dimensions`。
- **异常定位与工程化**：
  - `DSHEDITGEOMETRY` 全阶段异常附带 `[阶段名 Handle]` 精确上下文，消除裸 `eInvalidInput`。
  - `dimension-change.mjs` 明确区分“原生关联标注”与“几何联动标注（非原生关联）”报错文案。
  - 非 NTFS 卷发布文件时，`fs.link` 遇 `EXDEV`/`EPERM`/`ENOTSUP` 自动降级为 `copyFile`。
  - 修复 `.csproj` 排除 `installer/**` 与 `.verification/**`、修复 `Build-Installer.ps1` 重复打包覆盖问题、同步 `.verification/unified/smoke.mjs` 枚举断言，并新增 `build.ps1`。

---

## [1.18.1] - 2026-11-24

- 基线版本：支持模型空间顶层实体只读导出（`read`）、空间聚类与拓扑检查（`analyze`）、分页检索（`inspect`）、PNG 预览与局部放大（`preview`/`cleanup`）、单页精确 PDF 导出（`export_pdf`）、尺寸联动（`change_dimensions`）、批量编辑与重开验收（`edit`）及经验库（`experience`）。
