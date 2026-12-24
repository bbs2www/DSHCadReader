# DSHCadReader 当前版本说明

**基线为 MCP 服务 1.23.0，整理日期 2026-12-24。** 版本声明位于 [harness-mcp.mjs](harness-mcp.mjs)，变更日志见 [CHANGELOG.md](CHANGELOG.md)。本说明用于维护功能、定位代码和安排回归测试。安装、编译和操作步骤见 [README](README.md)。

## 1. 项目结构和运行方式

- Windows 同机运行。Harness 通过 stdio MCP 调用 `mcp__dshcad2024__cad`。Node.js 负责参数校验、分析、编排、重开验收和经验记录。
- Node.js 启动 AutoCAD 2024 Core Console，加载 `bin\Release\net48\DSHCadReader.dll`。Harness 使用时无需打开桌面 AutoCAD。
- 插件项目目标为 .NET Framework 4.8、x64、C# 7.3。引用 AutoCAD 2024 的 `AcMgd.dll`、`AcDbMgd.dll`、`AcCoreMgd.dll`，由 AutoCAD 提供运行时程序集。
- 日常读图、分析、几何计算和改图通过现有 MCP 与原生插件完成。桌面 AutoCAD 可以用 `NETLOAD` 加载 DLL 后直接运行 `DSHREAD`。

| AutoCAD 命令 | 职责 |
| --- | --- |
| `DSHREAD` | 只读导出模型空间顶层实体、图层和指定静态块的直接子实体。 |
| `DSHPREVIEW` | 使用 AutoCAD 原生 PNG 绘图设备按模型空间范围出图，由 MCP 传入整图和区域请求。 |
| `DSHEDITGEOMETRY` | 从本机请求 JSON 执行批量几何、填充、文字和尺寸修改，并生成候选 DWG。由 MCP 设置请求环境变量。 |
| `DSHREPLACETEXT` | 执行旧版单项文字替换请求。统一的 `edit` 支持批量文字编辑。 |
| `DSHCREATEDWG` | 使用 AutoCAD 2024 原生数据库新建空白 DWG（可设 `$INSUNITS`，默认毫米、`AC1032`）。 |

## 2. 默认 MCP 功能

所有动作通过同一个 `cad` 工具发布。DWG 输入使用本机绝对路径。分析和查询可以复用工具返回的 `jsonPath`，避免重复启动 AutoCAD。

| `action` | 功能和主要参数 | 返回内容 |
| --- | --- | --- |
| `read` | 传 `dwgPath`。可附 `query` 一次取回一页实体，用 `includeTextStyles` 查询文字样式、`layout` 指定读取布局空间，或用 `blockReferences` 指定需要展开的静态块参照。 | 源图、JSON 路径、实体和图层数量、类型统计、绘图单位信息及可选明细。 |
| `create_dwg` | 传 `outputPath`（可选 `insunits` 默认 4=毫米），还可同批附带 `newLayers`/`newLines`/`newGeometry`/`newTextStyles`/`newTexts`/`newDimensions` 一步建图。 | 新建 DWG 路径、DWG 版本、单位、哈希与重开核验结果。 |
| `analyze` | 传 `dwgPath` 或已有的 `jsonPath`。用 `analysis.section` 选择分析项目。 | 整体摘要或分页结果，含范围、统计、样例 Handle 或断缝候选。 |
| `inspect` | 传 `dwgPath` 或已有的 `jsonPath`。用 `query` 按类型、Handle、图层、块或坐标窗口筛选。 | 选中实体的数据、导出路径、命中数和下一页索引。 |
| `preview` | 传 `dwgPath`，可附 `regions`、`includeFull` 和 `annotateHandles:true`（叠加实体 Handle 标签）。 | 整图、局部 PNG、Report JSON 路径、尺寸摘要、复用快照及 `previewId`。 |
| `export_pdf` | 可设图幅、方向、布局、模型空间图框、最小纸边距或固定出图比例。 | 返回 PDF 路径、页尺寸和旋转、文件大小及源 DWG 哈希。 |
| `change_dimensions` | 传 `dwgPath` 和 `changes`。按原值或 Handle 改实际几何，可选 `preview` 和 `outputPath`。 | 大小修改摘要和重开验收结果，或需进一步确认的候选。 |
| `cross_check` | 传 `directory`、`dwgPaths` 或 `jsonPaths`，可选 `codePattern` 与 `parameters`。 | 多图一致性核对报告：图号交叉索引、手改标注偏差、共享关键尺寸、断缝与单位汇总。 |
| `cross_edit` | 传 `tasks` 和/或 `sharedTextReplacements`（可配合 `directory`/`dwgPaths`），支持 `preview:true` 与 `rollbackOnError:true`。 | 多图联动预检计划，或各图重开验收后的副本路径与哈希（任一图失败自动回滚已生成副本）。 |
| `edit` | 传 `dwgPath`、`outputPath`，并提交一批规则、几何、文字、尺寸或补线操作。 | 新图路径、验证项和经验记录 ID。可用 `compact:true` 只返回摘要。 |
| `experience` | 通过 `experienceLimit` 查询最近通过验收的修改。 | 记录 ID、源图和输出路径、哈希、修改前后数据和验收项目。 |
| `cleanup` | 传 `previewId` 清理该批预览、报告和快照。 | 清理状态及文件计数。发现未知内容则拒绝。 |

### 2.1 读图和导出

所有实体都有 Handle、DXF 类型、图层和颜色索引。图层表记录关停、冻结状态，图纸另有当前图层、当前命名标注样式和 `insunits`。值为 0 时沿用原图单位。

| 实体 | 主要导出数据 |
| --- | --- |
| `LINE` | 起止点。 |
| `CIRCLE`、`ARC` | 圆心、半径、法向量。圆弧另有起止角，使用实体坐标系和弧度。 |
| `LWPOLYLINE` | 各顶点、凸度 `bulge`、法向量、高程和闭合状态。 |
| `TEXT`、`MTEXT` | 可读取文字、位置、高度、旋转、样式；`TEXT` 另有非默认文字对齐点，`MTEXT` 另有宽度。 |
| `INSERT` | 块名、位置、旋转、比例及属性文字 `attributes`。指定静态块可额外导出直接子实体和可编辑状态。 |
| `DIMENSION` | 实测值、覆盖显示文字、样式和原生关联状态。支持旋转线性、对齐、直径、半径及角度标注（只读定义点）。可编辑几何还会导出已解析的关联标注 Handle 和未解析关联数。 |
| `MULTILEADER`、`VIEWPORT` | 只读导出多重引线文字/折线顶点，以及布局视口中心、宽高、视图中心和比例。 |
| `HATCH` | 可读时返回范围、面积、填充图案、样式、角度、比例和闭环数。关联填充可返回源边界 Handle，符合条件的平面直边闭环可返回顶点。 |
| 其他类型 | 通用字段。样条、代理实体等的完整几何当前不在导出范围。 |

模型空间的点使用 WCS。展开块的直接子实体使用块定义坐标。图纸空间、嵌套块和外参内容需要扩展读取范围。

### 2.2 查询、几何分析和端点检查

- `inspect` 的 `query` 支持 `types`、`handles`、`layer`、`blockReference`、`window`、`windowMode`、`fields`。窗口顺序为 `[minX,minY,maxX,maxY]`，默认按二维范围相交，也可要求完全位于窗口内。字段投影始终保留 Handle。没有可用范围的实体单独计数。
- `summary` 汇总实体、图层、几何范围、主要分组、长线和圆径分布。可用 `window`、`excludeLayers` 限定范围。
- `groups` 按二维外包框间距做空间聚类，可设 `gap`。结果是候选区域。区域是否对应主视、俯视或独立零件，需结合图纸标注确认。
- `members` 返回指定 `group` 的实体。须沿用该分组的窗口、图层和间距参数。
- `layers` 按层统计数量和范围。 `lines` 按长度列直线，可筛水平、垂直或其他方向。 `radii` 统计圆与圆弧各半径、直径及出现次数。圆是否代表孔，需结合图纸判断。
- `topology` 检查直线、平面圆弧和开放轻量多段线的端点配对。可查看疑似断缝或所有未配对端点。默认配对误差为 0.000001，疑似断缝搜索距离为 0.1，均沿用原图单位。检查只读，T 形连接、刻意留空的线头和曲线内部交点需要另行判断。
- 查询和分析分页使用各自的 `offset`、`limit` 和结果中的 `nextOffset`。单页默认 6 项、最多请求 20 项，还会按结果大小收缩。单个多段线可用 `vertexOffset` 和 `vertexLimit` 翻顶点页。

### 2.3 直接改尺寸

`changes` 每批可有 1 至 20 项。每项提供 `newValue`，并按 `oldValue`、标注 `handle` 或实体 `geometryHandle` 定位。可按 `layer`、`kind` 缩小候选。线性尺寸支持 `keep:first`、`second`、`center`，默认固定标注的第一个定义点。圆和独立圆弧改半径或直径时保持圆心。

工具计算直线和直段多段线的连通轮廓拉伸，处理可识别的标注。多个匹配返回候选并等待定位。独立视图可各自指定一项；同一轮廓可合并无冲突的多个目标。`preview:true` 只返回计划。省略输出路径时在源图同目录生成带编号的副本文件名，避免覆盖。

### 2.4 批量编辑和通用规则

| 参数 | 功能 | 边界 |
| --- | --- | --- |
| `geometry` | 指定 Handle、实体类型和 `after`，可省略 `before` 让工具按源图读取。支持直线端点、圆心/半径、圆弧起止角、轻量多段线顶点/凸度/闭合。 | 固定给出的 `before` 必须与源图一致。多段线保留顶点数。块内写入须显式给出 `blockReference`，且是单引用本地静态块。 |
| `rules` | 用 Handle 列表和 `dx`、`dy` 批量平移。带 `window` 时按直线端点、直段多段线顶点或单行文字的对齐点/插入点筛选。各规则按源图坐标匹配，命中位移累加。 | 圆、圆弧和文字使用整体平移。可通过多个规则将独立视图放入同一批次。适用于模型空间顶层。可用 `preview:true` 预览数量和标注结果。 |
| `rules` 中的 `HATCH` | 平移可读取的非关联平面填充。带窗口时可局部拉伸非关联填充的直边闭合环，支持多环。 | 直边关联填充通过移动其源边界触发更新，并保留原引用。复杂曲线关联边界、不可读边界须另行实现验证。 |
| `newLines` | 用 `start`、`end` 补建直线，可选图层和线型。 | 在模型空间新增非零、同一 XY 平面的直线。 |
| `newGeometry` | 新增直线、圆、圆弧、开口或闭合轻量多段线。可指定图层和线型，重开核对实体。 | 新增对象在模型空间，使用平行于 WCS XY 的平面。 |
| `newLayers` | 同批创建图层，可设 ACI 颜色及已有或 AutoCAD 标准线型。 | 同批的新几何、标注和文字可引用新图层。重复名称会被拒绝。 |
| `modelScale` | 按 WCS 基点等比缩放模型空间，可同步补偿原生标注测量比例。 | 支持指定的二维实体和无属性图块。遇到不支持的实体时拒绝发布。 |
| `translate` | 一次平移模型空间，保留固定标注文字和测量比例。 | 支持范围同 `modelScale`。与局部坐标操作、缩放及换幅分批使用。 |
| `sheetFormat` | 标准或自定义模型空间图幅转换，自动计算等比适配，支持横竖方向、按 Handle 平移视图和更新标题。 | 外图框须是轴对齐闭合矩形轻量多段线。另存重开并检查实体边界。 |
| `dimensionOverrides` | 按 Handle、图层或标注类型设置测量比例、动态模板或固定文字。可和 `modelScale` 同批。 | 支持旋转线性、对齐、直径和半径标注。重开核对实际测量比例、读数和文字。 |
| `deleteLines` | 根据 Handle 和原始端点删除指定直线，重开后核对目标已移除。 | 仅用于模型空间顶层直线，拦截已识别的关联和标注引用。 |
| `text`、`blockAttributes` | 按 Handle 和完整 `expectedText` 批量替换 `TEXT` 或 `MTEXT`；按块参照 Handle 与 `tag` 修改 `INSERT` 属性文字。 | 多行文字格式码须按原文匹配；属性块支持 `modelScale` 变换。 |
| `clone` | 按 Handle 批量复制实体并叠加位移、旋转或镜像变换。 | 在模型空间生成新实体并在重开时核对新增 Handle。 |
| `newTextStyles`、`newTexts`、`textMoves` | 新建字体样式和单行文字，或按 Handle、原文及 XY 位移移动已有文字。对同一条文字，可同时替换内容和平移。 | 新样式须用未注册名称和本机字体文件名。字体显示依赖打开图纸的环境。 |
| `unfold`（独立 action） | 参数化钣金展开放样：支持圆锥台/锥形斗、天圆地方（同心/偏心）、多节虾米弯头、正交圆管三通、多段折弯件（L/U/Z），自动按 CNC 图层（`CUT_OUTER`/`BEND_LINE`/`CENTER`/`DIM`/`TEXT`）输出。 | 支持 `preview:true` 预检面积/单重、`cncOnly:true` 仅出切割/折弯层、新建独立下料 DWG 或追加到已有 DWG。 |
| `dimensions` | 核对既有尺寸的原值与目标值。原生关联标注通过 AutoCAD 更新。非关联标注可给新定义点，也可整体平移并保持测量值。用 `displayText` 设动态单位模板。 | 支持旋转线性、对齐、直径和半径。已有标注的 `rotation` 用于核对源角度。显示模板须保留一个 `<>`，或用空字符串恢复默认。固定或隐藏文字会拦截一般几何改动。 |
| `newDimensions` | 批量新增旋转线性、对齐、直径、半径四类标注。核对定义点和 `expectedMeasurement`，可指定现有图层及样式。 | 新标注为非关联。未给 `rotation` 的旋转线性标注默认水平方向。垂直或斜向可明确给角度，或按需要用 `aligned`。 |
| `topologyTolerance` | 启用改前改后端点比较，阻止新增未配对端点，记录前后数量。 | 可发现检测范围内的新断缝。现有开口、T 形连接、任意曲线交点、完整装配关系仍有各自的检查范围。 |
| `compact` | 返回输出路径、计数、哈希、验收项和经验记录 ID。 | 完整修改明细可在经验记录中查询。 |

通用规则执行已明确的设计条件，例如指定两条边各外移多少、哪些孔组整体平移、哪些视图对应同一部件。对于缺少参数化关系的二维装配图，单给一个目标尺寸无法确定法兰、间隙、材料或容积如何联动。需要先读图确认对象关系和约束，再交给工具执行。

## 3. 保存、验收和经验

写图以源 DWG 的临时副本为输入，在同目录保存候选文件，以便保留相对外参路径。候选文件经 AutoCAD 重开后，工具核对已提交的几何、文字、尺寸、填充和其他导出字段。使用了端点比较时，还要通过新增断点检查。随后核对 DWG 版本及原图 SHA-256，成功后才发布到尚不存在的目标路径。验收范围是支持导出和验证的字段，外观质量和工程设计校核需要各自的验证步骤。

从 1.11.1 起，新增原生尺寸核验通过后，可接受 AutoCAD 从无到有创建的标准 `Defpoints` 图层，并记录 `auto_created_defpoints_layer`。已有图层的改动、其他新增图层和能够在导出实体中看到的计划外变化继续按原规则检查。

成功记录默认写入 `%LOCALAPPDATA%\DSHCadReader\experience`。经验库是结构化修改记录，可查询和追溯。经验保存失败时，已经发布的图纸会随错误信息返回。当前通用流程没有从历史记录自动学习或推导未知图纸设计规则。

## 4. 兼容功能和运行配置

| 配置 | 默认行为或用途 |
| --- | --- |
| `DSHCAD_LEGACY_TOOLS=1` | 额外公开旧工具名 `read_dwg`、`replace_text`、`edit_geometry`、`add_dimensions`、`list_edit_experience`。默认不发布这些旧名称。 |
| `DSHCAD_HOPPER_COMPAT=1` | 启用 JHY20M-01 专用的 `resize_hopper`、`plan_hopper_resize` 和上口验证参数。只按已验证图型的结构运行。原版和可追溯副本可做上口或出料口等容改径。规划动作负责上口试算。此开关默认关闭。 |
| `DSHCAD_AUTOCAD_DIR`、`DSHCAD_LANGUAGE` | 覆盖 AutoCAD 安装目录和 Core Console 命令行语言，默认使用 AutoCAD 2024 安装目录、`zh-CN`。 |
| `DSHCAD_PLUGIN_DLL` | 指向候选或测试 DLL，默认使用项目的 Release DLL。 |
| `DSHCAD_EXPORT_DIR`、`DSHCAD_EXPERIENCE_DIR` | 覆盖导出目录和经验库。默认读图导出到 Windows 文档目录下的 `DSHCadExports`。 |
| `DSHCAD_PREVIEW_DIR` | 覆盖预览及报告目录，默认使用 `%LOCALAPPDATA%\DSHCadReader\previews`。 |
| `DSHCAD_BLOCK_REFERENCES`、`DSHCAD_GEOMETRY_REQUEST`、`DSHCAD_TEXT_REQUEST` | MCP 与原生插件之间的内部参数，用于指定块或本地编辑请求。 |

仓库中的 [harness.patch.yml](harness.patch.yml) 保存本机接入示例。搬迁项目时需更新 Node 和脚本路径。更新 JS 或 DLL 后重载 Harness CAD 服务，确认工具描述和参数已刷新。

## 5. 修改功能时从哪里入手

| 想改什么 | 首要修改位置 | 回归重点 |
| --- | --- | --- |
| 工具动作、参数、路由、保存和经验 | [harness-mcp.mjs](harness-mcp.mjs)、[harness.patch.yml](harness.patch.yml) | MCP 发现、只读/写入路径、错误回执、旧入口兼容。 |
| Core Console 调用、导出解析与文件校验 | [acad-runner.mjs](acad-runner.mjs) | 进程启动、脚本生成、JSON 导出解析、DWG 版本与 SHA-256 核验。 |
| 编辑 Schema、前置规划与重开验收 | [edit-schemas.mjs](edit-schemas.mjs)、[geometry-edit.mjs](geometry-edit.mjs)、[edit-verify.mjs](edit-verify.mjs) | 参数校验、原始坐标、重开快照全字段比对、计划外变化拦截。 |
| 增加实体类型或导出字段 | [DSHCadReader.cs](DSHCadReader.cs)、[drawing-bounds.mjs](drawing-bounds.mjs) | AutoCAD 类型读取、坐标系、旧快照兼容、重开前后字段比较。 |
| 按区域或字段查询 | [drawing-inspect.mjs](drawing-inspect.mjs)、[drawing-bounds.mjs](drawing-bounds.mjs) | 窗口交集、分页、结果长度、缺少范围的数据。 |
| 整体聚类、范围和尺寸统计 | [drawing-analysis.mjs](drawing-analysis.mjs)、[drawing-bounds.mjs](drawing-bounds.mjs) | 真实 DWG 与复用快照结果一致，返回页大小可控。 |
| 原生出图、区域放大、报告和清理 | [PreviewCommands.cs](PreviewCommands.cs)、[drawing-preview.mjs](drawing-preview.mjs) | PNG 内容、局部坐标、报告尺寸、源图哈希和清理目录边界。 |
| 悬空端点和保存前后拓扑比较 | [drawing-topology.mjs](drawing-topology.mjs)、[geometry-edit.mjs](geometry-edit.mjs) | 容差、圆弧端点、原有开口、新增开口拦截。 |
| 通过原尺寸推导修改 | [dimension-change.mjs](dimension-change.mjs) | 目标歧义、固定侧、同批冲突、关联和非关联标注联动。 |
| 新增几何或联动操作 | [geometry-rules.mjs](geometry-rules.mjs)、[geometry-edit.mjs](geometry-edit.mjs)、[GeometryCommands.cs](GeometryCommands.cs)、[EditModels.cs](EditModels.cs) | 参数、原始坐标、AutoCAD 原生执行、重开验收、精简结果。 |
| 编辑 HATCH | [HatchBoundary.cs](HatchBoundary.cs)、[DSHCadReader.cs](DSHCadReader.cs)、[geometry-edit.mjs](geometry-edit.mjs) | 闭环、关联 Handle、填充面积及图案字段。 |
| 文字、样式或原生标注 | [EditCommands.cs](EditCommands.cs)、[TextEntityEdits.cs](TextEntityEdits.cs)、[DimensionCreation.cs](DimensionCreation.cs)、[GeometryCommands.cs](GeometryCommands.cs) | 原文校验、插入点和对齐点、字体、定义点、旋转角、标注样式及测量值。 |
| 维护旧秤斗配置 | [hopper.mjs](hopper.mjs)、[hopper-resize.mjs](hopper-resize.mjs) | 源图识别、三处投影、上口及出料口、容积复算。 |
| .NET 目标框架和 AutoCAD API 引用 | [DSHCadReader.csproj](DSHCadReader.csproj) | Release x64、引用路径、AutoCAD 2024 实机加载。 |

新增写入能力时应同时更新三处。MCP 参数校验负责明确输入，AutoCAD 插件负责原生事务，重开验证负责判断是否达到预期。只更新其中一处会出现工具不可发现、请求无法执行或候选无法安全发布的问题。

## 6. 实机验证基线

从仓库根目录运行下列命令。测试依赖本机 AutoCAD 2024、Node 和 Harness 附带的 MCP SDK，测试图和输出位于工作区副本。脚本包含本机夹具路径，迁移环境时需先更新这些路径。

```powershell
node DSHCadReader/.verification/unit/smoke.mjs
node DSHCadReader/.verification/unified/smoke.mjs --release
node DSHCadReader/.verification/rules/smoke.mjs --release
node DSHCadReader/.verification/title-edit/smoke.mjs --release
node DSHCadReader/.verification/preview/smoke.mjs --release
node DSHCadReader/.verification/dimension-units/smoke.mjs --release
```

| 已验证项目 | 结果 |
| --- | --- |
| 编译与运行 | Release x64 构建通过，0 警告、0 错误。AutoCAD 2024 Core Console 实机加载并执行通过。Harness CAD 子进程已重载。 |
| 默认入口回归 | 读图、分析、普通改尺寸、文字、关联标注、批量新增标注和经验查询通过。 |
| 通用规则 | 实机验证窗口拉伸联动 3 处标注，工具耗时约 7 秒；补线通过；故意造成新增断点的测试被拒绝发布。 |
| 填充 | 用 `Z.dwg` 副本验证非关联多环填充平移与局部拉伸。用测试夹具验证直边关联填充重开后仍引用原边界，面积达到目标。工具耗时约 7–9 秒。 |
| 标题栏 | 用 `test.dwg` 的副本验证单批新增文字/中文样式、移动视图名称、删除临时分隔线及新建六处标注，重开验收通过，约 7 秒。 |
| 整体分析 | `Z.dwg` 副本的读取加分析约 2.4 秒。复用快照查分组约 0.01 秒。 |
| 预览和报告 | 三视图定稿副本一次生成整图和两个局部约 4 秒。核对两处 120 mm 和四处 10 mm，验证快照分页可用以及预览清理不影响源图。 |
| 历史验证 | 旧版块内写入、各类标注、三视图批量改尺寸及 JHY20M-01 等容兼容流程有独立测试。 |

这里的时间是单次 MCP 操作实测，用于定位性能变化。完整的阀体 550×550 改型未在 1.11.0 用通用规则重跑，Harness 自然语言从理解到完工的总时长也未重新测量。
