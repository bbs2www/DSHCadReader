using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Autodesk.AutoCAD.ApplicationServices;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;
using Autodesk.AutoCAD.PlottingServices;
using FontDescriptor = Autodesk.AutoCAD.GraphicsInterface.FontDescriptor;
using Autodesk.AutoCAD.Runtime;
using AcadApp = Autodesk.AutoCAD.ApplicationServices.Core.Application;
using DrawingPlotType = Autodesk.AutoCAD.DatabaseServices.PlotType;

namespace DSHCadReader
{
    public class PreviewCommands
    {
        private const string PngDevice = "PublishToWeb PNG.pc3";

        [CommandMethod("DSHPREVIEW")]
        public void Preview()
        {
            var doc = AcadApp.DocumentManager.MdiActiveDocument;
            if (doc == null) return;
            try
            {
                string requestPath = Environment.GetEnvironmentVariable("DSHCAD_PREVIEW_REQUEST");
                if (string.IsNullOrEmpty(requestPath))
                    throw new InvalidOperationException("A local preview request is required.");
                var request = new JavaScriptSerializer().Deserialize<PreviewRequest>(File.ReadAllText(requestPath, Encoding.UTF8));
                if (request.Windows == null || request.Windows.Length == 0 || request.Windows.Length > 5)
                    throw new InvalidOperationException("Provide one to five preview views.");
                var layoutManager = LayoutManager.Current;
                layoutManager.CurrentLayout = "Model";
                AcadApp.SetSystemVariable("BACKGROUNDPLOT", 0);
                AcadApp.SetSystemVariable("QTEXTMODE", 0);
                try { AcadApp.SetSystemVariable("FONTALT", "gbenor.shx"); }
                catch (System.Exception) { }
                SetModelTopView(doc);
                using (var prepTr = doc.Database.TransactionManager.StartTransaction())
                {
                    EnsurePreviewChineseFonts(doc.Database, prepTr, doc.Name);
                    if (request.AnnotateHandles)
                        AddHandleAnnotations(doc.Database, prepTr);
                    prepTr.Commit();
                }
                try { doc.Editor.Regen(); }
                catch (System.Exception) { }
                for (int i = 0; i < request.Windows.Length; i++)
                {
                    using (var plotTr = doc.Database.TransactionManager.StartTransaction())
                    {
                        var layout = (Layout)plotTr.GetObject(layoutManager.GetLayoutId("Model"), OpenMode.ForRead);
                        Plot(doc, layout, request.Windows[i], Path.Combine(Path.GetDirectoryName(requestPath), "view-" + (i + 1) + ".png"));
                        plotTr.Commit();
                    }
                }
                doc.Editor.WriteMessage("\nDSHPREVIEW OK: " + request.Windows.Length + "\n");
            }
            catch (System.Exception ex)
            {
                doc.Editor.WriteMessage("\nDSHPREVIEW ERROR: " + ex.Message + "\n");
            }
        }

        private static void Plot(Document doc, Layout layout, double[] window, string output)
        {
            using (var settings = new PlotSettings(layout.ModelType))
            {
                settings.CopyFrom(layout);
                var plot = PlotSettingsValidator.Current;
                plot.SetPlotConfigurationName(settings, PngDevice, null);
                plot.RefreshLists(settings);
                plot.SetCanonicalMediaName(settings, SelectMedia(plot, settings, window));
                plot.SetPlotRotation(settings, PlotRotation.Degrees000);
                if (window == null)
                {
                    plot.SetPlotType(settings, DrawingPlotType.Extents);
                }
                else
                {
                    plot.SetPlotWindowArea(settings, new Extents2d(window[0], window[1], window[2], window[3]));
                    plot.SetPlotType(settings, DrawingPlotType.Window);
                }
                plot.SetUseStandardScale(settings, true);
                plot.SetStdScaleType(settings, StdScaleType.ScaleToFit);
                plot.SetPlotCentered(settings, true);
                PlotToFile(doc, layout, settings, output, MatchingPolicy.MatchEnabled);
            }
            if (!File.Exists(output)) throw new IOException("The PNG plotter did not produce " + Path.GetFileName(output) + ".");
        }

        internal static void SetModelTopView(Document doc)
        {
            // A top view with zero target and twist makes plot-window XY match WCS.
            using (var view = doc.Editor.GetCurrentView())
            {
                view.ViewDirection = Vector3d.ZAxis;
                view.Target = Point3d.Origin;
                view.ViewTwist = 0;
                view.PerspectiveEnabled = false;
                doc.Editor.SetCurrentView(view);
            }
        }

        internal static void PlotToFile(Document doc, Layout layout, PlotSettings settings, string output,
            MatchingPolicy mediaMatching, bool requireSamePaper = false, bool requireFullBleed = false)
        {
            if (File.Exists(output) || PlotFactory.ProcessPlotState != ProcessPlotState.NotPlotting)
                throw new InvalidOperationException("Plot output already exists or another plot is running.");
            using (var info = new PlotInfo())
            using (var validator = new PlotInfoValidator())
            {
                info.Layout = layout.ObjectId;
                info.OverrideSettings = settings;
                validator.MediaMatchingPolicy = mediaMatching;
                validator.Validate(info);
                if (requireSamePaper && !info.ValidatedSettings.PlotPaperSize.IsEqualTo(settings.PlotPaperSize))
                    throw new InvalidOperationException("AutoCAD substituted a different PDF paper size.");
                if (requireFullBleed && !string.Equals(info.ValidatedSettings.CanonicalMediaName,
                    settings.CanonicalMediaName, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("AutoCAD substituted a different full-bleed PDF paper preset.");
                if (requireFullBleed)
                {
                    var asked = settings.CustomPrintScale;
                    var actual = info.ValidatedSettings.CustomPrintScale;
                    double ratio = asked.Numerator / asked.Denominator;
                    double actualRatio = actual.Numerator / actual.Denominator;
                    if (double.IsNaN(actualRatio) || Math.Abs(ratio - actualRatio) > ratio * 1e-9)
                        throw new InvalidOperationException("AutoCAD substituted a different PDF plot scale.");
                }
                using (var engine = PlotFactory.CreatePublishEngine())
                using (var page = new PlotPageInfo())
                {
                    engine.BeginPlot(null, null);
                    engine.BeginDocument(info, doc.Name, null, 1, true, output);
                    engine.BeginPage(page, info, true, null);
                    engine.BeginGenerateGraphics(null);
                    engine.EndGenerateGraphics(null);
                    engine.EndPage(null);
                    engine.EndDocument(null);
                    engine.EndPlot(null);
                }
            }
        }

        private static bool HasNonAscii(string value)
        {
            if (string.IsNullOrEmpty(value)) return false;
            foreach (char c in value) if (c > 127) return true;
            return false;
        }

        private static string FindFontFilePath(string fileName, string drawingPath)
        {
            if (string.IsNullOrWhiteSpace(fileName)) return null;
            string baseName = Path.GetFileName(fileName.Trim());
            string withShx = Path.HasExtension(baseName) ? baseName : baseName + ".shx";
            string acadDir = Environment.GetEnvironmentVariable("DSHCAD_AUTOCAD_DIR");
            if (string.IsNullOrEmpty(acadDir) || !Directory.Exists(acadDir))
                acadDir = AppDomain.CurrentDomain.BaseDirectory;
            if (string.IsNullOrEmpty(acadDir) || !Directory.Exists(Path.Combine(acadDir, "Fonts")))
                acadDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk", "AutoCAD 2024");
            string winFonts = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Fonts");
            string[] dirs = { string.IsNullOrEmpty(drawingPath) ? null : Path.GetDirectoryName(drawingPath), Path.Combine(acadDir, "Fonts"), winFonts };
            foreach (string dir in dirs)
            {
                if (string.IsNullOrEmpty(dir)) continue;
                string exact = Path.Combine(dir, baseName);
                if (File.Exists(exact)) return exact;
                string shx = Path.Combine(dir, withShx);
                if (File.Exists(shx)) return shx;
            }
            return null;
        }

        private static bool FontFileExists(string fileName, string drawingPath)
        {
            return FindFontFilePath(fileName, drawingPath) != null;
        }

        private static ushort ReadUInt16BE(BinaryReader br)
        {
            byte b0 = br.ReadByte(), b1 = br.ReadByte();
            return (ushort)((b0 << 8) | b1);
        }

        private static uint ReadUInt32BE(BinaryReader br)
        {
            byte b0 = br.ReadByte(), b1 = br.ReadByte(), b2 = br.ReadByte(), b3 = br.ReadByte();
            return ((uint)b0 << 24) | ((uint)b1 << 16) | ((uint)b2 << 8) | b3;
        }

        internal static string ResolveTrueTypeFamilyName(string fontFile, string drawingPath)
        {
            string fullPath = FindFontFilePath(fontFile, drawingPath);
            if (string.IsNullOrEmpty(fullPath)) return null;
            string ext = Path.GetExtension(fullPath).ToLowerInvariant();
            if (ext != ".ttf" && ext != ".ttc" && ext != ".otf") return null;
            try
            {
                using (var fs = new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                using (var br = new BinaryReader(fs))
                {
                    if (fs.Length < 16) return null;
                    uint tag = ReadUInt32BE(br);
                    long sfntOffset = 0;
                    if (tag == 0x74746366) // 'ttcf' TrueType Collection
                    {
                        fs.Seek(8, SeekOrigin.Begin);
                        uint numFonts = ReadUInt32BE(br);
                        if (numFonts == 0 || fs.Length < 16) return null;
                        sfntOffset = ReadUInt32BE(br);
                    }
                    fs.Seek(sfntOffset + 4, SeekOrigin.Begin);
                    ushort numTables = ReadUInt16BE(br);
                    fs.Seek(sfntOffset + 12, SeekOrigin.Begin);
                    long nameOffset = -1;
                    for (int i = 0; i < numTables; i++)
                    {
                        uint tableTag = ReadUInt32BE(br);
                        ReadUInt32BE(br); // checksum
                        uint offset = ReadUInt32BE(br);
                        ReadUInt32BE(br); // length
                        if (tableTag == 0x6E616D65) { nameOffset = offset; break; } // 'name'
                    }
                    if (nameOffset < 0 || nameOffset + 6 > fs.Length) return null;
                    fs.Seek(nameOffset + 2, SeekOrigin.Begin);
                    ushort count = ReadUInt16BE(br);
                    ushort stringOffset = ReadUInt16BE(br);
                    string fallback = null;
                    for (int i = 0; i < count; i++)
                    {
                        fs.Seek(nameOffset + 6 + i * 12, SeekOrigin.Begin);
                        ushort platformId = ReadUInt16BE(br);
                        ushort encodingId = ReadUInt16BE(br);
                        ushort languageId = ReadUInt16BE(br);
                        ushort nameId = ReadUInt16BE(br);
                        ushort length = ReadUInt16BE(br);
                        ushort offset = ReadUInt16BE(br);
                        if (nameId != 1 || length == 0) continue;
                        long pos = nameOffset + stringOffset + offset;
                        if (pos + length > fs.Length) continue;
                        fs.Seek(pos, SeekOrigin.Begin);
                        byte[] raw = br.ReadBytes(length);
                        string decoded = (platformId == 3 || platformId == 0)
                            ? Encoding.BigEndianUnicode.GetString(raw).Trim()
                            : Encoding.ASCII.GetString(raw).Trim();
                        if (string.IsNullOrEmpty(decoded)) continue;
                        if (platformId == 3 && encodingId == 1 && languageId == 0x0409) return decoded;
                        if (fallback == null) fallback = decoded;
                    }
                    return fallback;
                }
            }
            catch (System.Exception)
            {
                return null;
            }
        }

        private static bool NeedsCjkHandling(string value)
        {
            return HasNonAscii(value) || (!string.IsNullOrEmpty(value) && value.IndexOf("%%", StringComparison.Ordinal) >= 0);
        }

        private static void EnsurePreviewChineseFonts(Database db, Transaction tr, string drawingPath)
        {
            var bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
            var model = (BlockTableRecord)tr.GetObject(bt[BlockTableRecord.ModelSpace], OpenMode.ForRead);
            var usedStyleIds = new HashSet<ObjectId>();
            var cjkStyleIds = new HashSet<ObjectId>();
            var modelDimensions = new List<Dimension>();
            foreach (ObjectId id in model)
            {
                var entity = tr.GetObject(id, OpenMode.ForRead) as Entity;
                if (entity is DBText text)
                {
                    usedStyleIds.Add(text.TextStyleId);
                    if (NeedsCjkHandling(text.TextString)) cjkStyleIds.Add(text.TextStyleId);
                }
                else if (entity is MText mtext)
                {
                    usedStyleIds.Add(mtext.TextStyleId);
                    if (NeedsCjkHandling(mtext.Contents)) cjkStyleIds.Add(mtext.TextStyleId);
                }
                else if (entity is Dimension dim)
                {
                    modelDimensions.Add(dim);
                    if (!dim.TextStyleId.IsNull) { usedStyleIds.Add(dim.TextStyleId); cjkStyleIds.Add(dim.TextStyleId); }
                }
                else if (entity is BlockReference block)
                {
                    foreach (ObjectId attId in block.AttributeCollection)
                    {
                        var att = tr.GetObject(attId, OpenMode.ForRead) as AttributeReference;
                        if (att == null) continue;
                        usedStyleIds.Add(att.TextStyleId);
                        if (NeedsCjkHandling(att.TextString)) cjkStyleIds.Add(att.TextStyleId);
                    }
                }
            }
            if (usedStyleIds.Count == 0) return;
            var updatedStyles = new HashSet<ObjectId>();
            foreach (ObjectId styleId in usedStyleIds)
            {
                if (styleId.IsNull || styleId.IsErased) continue;
                var style = tr.GetObject(styleId, OpenMode.ForRead) as TextStyleTableRecord;
                if (style == null || style.IsShapeFile) continue;
                string fontFile = style.FileName ?? string.Empty;
                string ext = Path.GetExtension(fontFile).ToLowerInvariant();
                bool isTtc = ext == ".ttc";
                bool hasTtfDescriptor = !string.IsNullOrWhiteSpace(style.Font.TypeFace);
                bool isTtf = ext == ".ttf" || isTtc || ext == ".otf" || hasTtfDescriptor;
                bool hasCjk = cjkStyleIds.Contains(styleId);
                if (!isTtc && !hasCjk) continue;
                bool fontMissing = !hasTtfDescriptor && !FontFileExists(fontFile, drawingPath);
                bool bigFontMissing = !isTtf && (string.IsNullOrWhiteSpace(style.BigFontFileName)
                    || !FontFileExists(style.BigFontFileName, drawingPath));
                // AutoCAD Core Console PublishToWeb PNG.pc3 often renders TrueType/TTC CJK as '?' or boxes without a desktop GDI context.
                // Clear FontDescriptor and substitute built-in GB SHX pair in-memory for preview only (DWG is never saved).
                if (!isTtf && !fontMissing && !bigFontMissing) continue;
                style.UpgradeOpen();
                if (isTtf || fontMissing)
                {
                    style.Font = new FontDescriptor();
                    style.FileName = "gbenor.shx";
                }
                style.BigFontFileName = "gbcbig.shx";
                updatedStyles.Add(styleId);
            }
            if (updatedStyles.Count > 0)
            {
                foreach (var dim in modelDimensions)
                {
                    if (!updatedStyles.Contains(dim.TextStyleId)) continue;
                    try
                    {
                        dim.UpgradeOpen();
                        dim.RecomputeDimensionBlock(true);
                    }
                    catch (System.Exception) { }
                }
            }
        }

        internal static void EnsurePdfExportFonts(Database db, Transaction tr, string drawingPath)
        {
            var bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
            var model = (BlockTableRecord)tr.GetObject(bt[BlockTableRecord.ModelSpace], OpenMode.ForRead);
            var usedStyleIds = new HashSet<ObjectId>();
            var cjkStyleIds = new HashSet<ObjectId>();
            var modelDimensions = new List<Dimension>();
            foreach (ObjectId id in model)
            {
                var entity = tr.GetObject(id, OpenMode.ForRead) as Entity;
                if (entity is DBText text)
                {
                    usedStyleIds.Add(text.TextStyleId);
                    if (HasNonAscii(text.TextString)) cjkStyleIds.Add(text.TextStyleId);
                }
                else if (entity is MText mtext)
                {
                    usedStyleIds.Add(mtext.TextStyleId);
                    if (HasNonAscii(mtext.Contents)) cjkStyleIds.Add(mtext.TextStyleId);
                }
                else if (entity is Dimension dim)
                {
                    modelDimensions.Add(dim);
                    if (!dim.TextStyleId.IsNull) usedStyleIds.Add(dim.TextStyleId);
                }
                else if (entity is BlockReference block)
                {
                    foreach (ObjectId attId in block.AttributeCollection)
                    {
                        var att = tr.GetObject(attId, OpenMode.ForRead) as AttributeReference;
                        if (att == null) continue;
                        usedStyleIds.Add(att.TextStyleId);
                        if (HasNonAscii(att.TextString)) cjkStyleIds.Add(att.TextStyleId);
                    }
                }
            }
            if (usedStyleIds.Count == 0) return;
            var updatedStyles = new HashSet<ObjectId>();
            foreach (ObjectId styleId in usedStyleIds)
            {
                if (styleId.IsNull || styleId.IsErased) continue;
                var style = tr.GetObject(styleId, OpenMode.ForRead) as TextStyleTableRecord;
                if (style == null || style.IsShapeFile) continue;
                string fontFile = style.FileName ?? string.Empty;
                string ext = Path.GetExtension(fontFile).ToLowerInvariant();
                bool isTtf = ext == ".ttf" || ext == ".ttc" || ext == ".otf";
                bool fontExists = FontFileExists(fontFile, drawingPath);
                if (isTtf && fontExists)
                {
                    if (string.IsNullOrWhiteSpace(style.Font.TypeFace))
                    {
                        string family = ResolveTrueTypeFamilyName(fontFile, drawingPath);
                        if (!string.IsNullOrEmpty(family))
                        {
                            style.UpgradeOpen();
                            style.Font = new FontDescriptor(family, false, false, 134, 0);
                            updatedStyles.Add(styleId);
                        }
                    }
                    continue;
                }
                bool hasCjk = cjkStyleIds.Contains(styleId);
                bool bigFontMissing = !isTtf && hasCjk && (string.IsNullOrWhiteSpace(style.BigFontFileName)
                    || !FontFileExists(style.BigFontFileName, drawingPath));
                if (fontExists && !bigFontMissing) continue;
                style.UpgradeOpen();
                if (!fontExists)
                {
                    style.Font = new FontDescriptor();
                    style.FileName = "gbenor.shx";
                }
                if (hasCjk || !fontExists) style.BigFontFileName = "gbcbig.shx";
                updatedStyles.Add(styleId);
            }
            if (updatedStyles.Count > 0)
            {
                foreach (var dim in modelDimensions)
                {
                    if (!updatedStyles.Contains(dim.TextStyleId)) continue;
                    try
                    {
                        dim.UpgradeOpen();
                        dim.RecomputeDimensionBlock(true);
                    }
                    catch (System.Exception) { }
                }
            }
        }

        private static void AddHandleAnnotations(Database db, Transaction tr)
        {
            var bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
            var model = (BlockTableRecord)tr.GetObject(bt[BlockTableRecord.ModelSpace], OpenMode.ForWrite);
            var ids = new System.Collections.Generic.List<ObjectId>();
            foreach (ObjectId id in model) ids.Add(id);

            double minX = double.PositiveInfinity, minY = double.PositiveInfinity;
            double maxX = double.NegativeInfinity, maxY = double.NegativeInfinity;
            var labels = new System.Collections.Generic.List<System.Collections.Generic.KeyValuePair<string, Point3d>>();
            foreach (ObjectId id in ids)
            {
                var entity = tr.GetObject(id, OpenMode.ForRead) as Entity;
                if (entity == null) continue;
                try
                {
                    var ext = entity.GeometricExtents;
                    minX = Math.Min(minX, ext.MinPoint.X);
                    minY = Math.Min(minY, ext.MinPoint.Y);
                    maxX = Math.Max(maxX, ext.MaxPoint.X);
                    maxY = Math.Max(maxY, ext.MaxPoint.Y);
                    Point3d anchor = entity is Line line
                        ? new Point3d((line.StartPoint.X + line.EndPoint.X) / 2, (line.StartPoint.Y + line.EndPoint.Y) / 2, line.StartPoint.Z)
                        : entity is Circle circle ? circle.Center
                        : entity is Arc arc ? arc.Center
                        : entity is Polyline poly && poly.NumberOfVertices > 0 ? poly.GetPoint3dAt(0)
                        : entity is DBText text ? text.Position
                        : entity is MText mtext ? mtext.Location
                        : entity is BlockReference block ? block.Position
                        : entity is Dimension dim ? dim.TextPosition
                        : new Point3d((ext.MinPoint.X + ext.MaxPoint.X) / 2, (ext.MinPoint.Y + ext.MaxPoint.Y) / 2, 0);
                    labels.Add(new System.Collections.Generic.KeyValuePair<string, Point3d>(entity.Handle.ToString(), anchor));
                }
                catch (Autodesk.AutoCAD.Runtime.Exception) { }
            }
            if (labels.Count == 0 || double.IsInfinity(minX)) return;
            double span = Math.Max(maxX - minX, maxY - minY);
            double height = Math.Max(0.5, span * 0.012);
            foreach (var entry in labels)
            {
                using (var label = new DBText())
                {
                    label.SetDatabaseDefaults(db);
                    label.ColorIndex = 1;
                    label.Height = height;
                    label.Position = entry.Value;
                    label.TextString = "#" + entry.Key;
                    model.AppendEntity(label);
                    tr.AddNewlyCreatedDBObject(label, true);
                }
            }
        }

        private static string SelectMedia(PlotSettingsValidator plot, PlotSettings settings, double[] window)
        {
            double desiredRatio = window == null ? 1.4 : (window[2] - window[0]) / (window[3] - window[1]);
            string first = null;
            string best = null;
            double bestScore = double.NegativeInfinity;
            foreach (string name in plot.GetCanonicalMediaNameList(settings))
            {
                if (first == null) first = name;
                var match = Regex.Match(name, @"(\d+)(?:\.\d+)?_x_(\d+)(?:\.\d+)?", RegexOptions.IgnoreCase);
                if (!match.Success || !int.TryParse(match.Groups[1].Value, out int width)
                    || !int.TryParse(match.Groups[2].Value, out int height) || width == 0 || height == 0
                    || Math.Max(width, height) > 2400) continue;
                double ratioError = Math.Abs(Math.Log((double)width / height / desiredRatio));
                double score = Math.Log((double)width * height) - 2 * ratioError;
                if (score <= bestScore) continue;
                best = name;
                bestScore = score;
            }
            if (first == null) throw new InvalidOperationException("The native PNG plotter has no available media.");
            return best ?? first;
        }
    }

    public sealed class PreviewRequest
    {
        public double[][] Windows { get; set; }
        public bool AnnotateHandles { get; set; }
    }
}
