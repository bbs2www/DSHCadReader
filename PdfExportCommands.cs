using System;
using System.Globalization;
using System.IO;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;
using Autodesk.AutoCAD.PlottingServices;
using Autodesk.AutoCAD.Runtime;
using AcadApp = Autodesk.AutoCAD.ApplicationServices.Core.Application;
using DrawingPlotType = Autodesk.AutoCAD.DatabaseServices.PlotType;

namespace DSHCadReader
{
    public class PdfExportCommands
    {
        private const string Device = "DWG To PDF.pc3";

        [CommandMethod("DSHEXPORTPDF")]
        public void Export()
        {
            var doc = AcadApp.DocumentManager.MdiActiveDocument;
            if (doc == null) return;
            try
            {
                string path = Environment.GetEnvironmentVariable("DSHCAD_PDF_REQUEST");
                if (string.IsNullOrEmpty(path)) throw new InvalidOperationException("A PDF request is required.");
                var request = new JavaScriptSerializer().Deserialize<PdfExportRequest>(File.ReadAllText(path));
                var manager = LayoutManager.Current;
                var layoutId = manager.GetLayoutId(request.Layout);
                if (layoutId.IsNull) throw new InvalidOperationException("Layout not found: " + request.Layout);
                manager.CurrentLayout = request.Layout;
                AcadApp.SetSystemVariable("BACKGROUNDPLOT", 0);
                using (var tr = doc.Database.TransactionManager.StartTransaction())
                {
                    var layout = (Layout)tr.GetObject(layoutId, OpenMode.ForRead);
                    if (layout.ModelType)
                    {
                        PreviewCommands.SetModelTopView(doc);
                        PreviewCommands.EnsurePdfExportFonts(doc.Database, tr, doc.Name);
                    }
                    if (!layout.ModelType && (request.Window != null || request.FrameHandle != null))
                        throw new InvalidOperationException("PDF window and frameHandle require Model space.");
                    using (var settings = new PlotSettings(layout.ModelType))
                    {
                        settings.CopyFrom(layout);
                        var plot = PlotSettingsValidator.Current;
                        plot.SetPlotConfigurationName(settings, Device, null);
                        plot.RefreshLists(settings);
                        bool exact = request.Fit == "frame";
                        plot.SetCanonicalMediaName(settings, SelectPaper(plot, settings, request, exact));
                        if (exact) plot.SetPlotPaperUnits(settings, PlotPaperUnit.Millimeters);
                        plot.SetPlotRotation(settings, PlotRotation.Degrees000);
                        var size = settings.PlotPaperSize;
                        if ((size.X > size.Y) != (request.Orientation == "landscape"))
                            plot.SetPlotRotation(settings, PlotRotation.Degrees090);
                        var window = request.Window ?? FrameWindow(doc.Database, tr, layout, request.FrameHandle);
                        if (window == null) plot.SetPlotType(settings, DrawingPlotType.Extents);
                        else
                        {
                            plot.SetPlotWindowArea(settings, new Extents2d(window[0], window[1], window[2], window[3]));
                            plot.SetPlotType(settings, DrawingPlotType.Window);
                        }
                        if (exact)
                        {
                            if (window == null) throw new InvalidOperationException("Exact PDF fit requires frameHandle or window.");
                            var margins = settings.PlotPaperMargins;
                            if (Math.Max(Math.Max(margins.MinPoint.X, margins.MinPoint.Y),
                                Math.Max(margins.MaxPoint.X, margins.MaxPoint.Y)) > 0.15)
                                throw new InvalidOperationException("Selected full-bleed PDF paper has nonzero driver margins.");
                            double width = request.Orientation == "landscape" ? Math.Max(size.X, size.Y) : Math.Min(size.X, size.Y);
                            double height = request.Orientation == "landscape" ? Math.Min(size.X, size.Y) : Math.Max(size.X, size.Y);
                            double margin = request.MarginMm ?? 0;
                            double maximum = Math.Min((width - 2 * margin) / (window[2] - window[0]),
                                (height - 2 * margin) / (window[3] - window[1]));
                            if (maximum <= 0) throw new InvalidOperationException("PDF margins leave no usable area.");
                            double scale = request.Scale ?? maximum;
                            if (scale > maximum * (1 + 1e-9))
                                throw new InvalidOperationException("Requested PDF scale does not fit; maximum mm per drawing unit is "
                                    + maximum.ToString("G12", CultureInfo.InvariantCulture) + ".");
                            plot.SetUseStandardScale(settings, false);
                            plot.SetCustomPrintScale(settings, new CustomScale(scale, 1));
                            doc.Editor.WriteMessage("\nDSHEXPORTPDF SCALE: " + scale.ToString("R", CultureInfo.InvariantCulture) + "\n");
                        }
                        else
                        {
                            plot.SetUseStandardScale(settings, true);
                            plot.SetStdScaleType(settings, StdScaleType.ScaleToFit);
                        }
                        plot.SetPlotCentered(settings, true);
                        PreviewCommands.PlotToFile(doc, layout, settings, request.Output, MatchingPolicy.MatchEnabled,
                            requireSamePaper: true, requireFullBleed: exact);
                    }
                }
                if (!File.Exists(request.Output)) throw new IOException("The native PDF plotter did not produce a file.");
                doc.Editor.WriteMessage("\nDSHEXPORTPDF OK\n");
            }
            catch (System.Exception ex)
            {
                doc.Editor.WriteMessage("\nDSHEXPORTPDF ERROR: " + ex.Message + "\n");
            }
        }

        private static string SelectPaper(PlotSettingsValidator plot, PlotSettings settings, PdfExportRequest request, bool exact)
        {
            string paper = Regex.Escape(request.Paper);
            string preferred = "^ISO_" + paper + "_";
            string fullBleed = "^ISO_full_bleed_" + paper + "_";
            string expandable = "^ISO_expand_" + paper + "_";
            string best = null;
            int score = -1;
            foreach (string name in plot.GetCanonicalMediaNameList(settings))
            {
                bool full = Regex.IsMatch(name, fullBleed, RegexOptions.IgnoreCase);
                bool normal = Regex.IsMatch(name, preferred, RegexOptions.IgnoreCase);
                if (exact && !full || !exact && !normal && !full && !Regex.IsMatch(name, expandable, RegexOptions.IgnoreCase))
                    continue;
                var dimensions = Regex.Match(name, @"\((\d+(?:\.\d+)?)_x_(\d+(?:\.\d+)?)_MM\)", RegexOptions.IgnoreCase);
                bool nativeDirection = dimensions.Success
                    && (double.Parse(dimensions.Groups[1].Value, CultureInfo.InvariantCulture)
                        > double.Parse(dimensions.Groups[2].Value, CultureInfo.InvariantCulture)) == (request.Orientation == "landscape");
                int candidate = (normal ? 4 : (full ? 2 : 0)) + (nativeDirection ? 1 : 0);
                if (candidate <= score) continue;
                score = candidate;
                best = name;
            }
            if (best != null) return best;
            throw new InvalidOperationException(Device + " does not list ISO " + request.Paper + (exact ? " full-bleed." : "."));
        }

        private static double[] FrameWindow(Database db, Transaction tr, Layout layout, string handle)
        {
            if (handle == null) return null;
            var id = db.GetObjectId(false, new Handle(Convert.ToInt64(handle, 16)), 0);
            var frame = tr.GetObject(id, OpenMode.ForRead) as Polyline;
            if (frame == null || !frame.Closed || frame.OwnerId != layout.BlockTableRecordId
                || !frame.Normal.IsEqualTo(Vector3d.ZAxis))
                throw new InvalidOperationException("Frame " + handle + " must be a closed XY model-space polyline.");
            var bounds = frame.GeometricExtents;
            if (bounds.MaxPoint.X <= bounds.MinPoint.X || bounds.MaxPoint.Y <= bounds.MinPoint.Y)
                throw new InvalidOperationException("Frame " + handle + " has no area.");
            return new[] { bounds.MinPoint.X, bounds.MinPoint.Y, bounds.MaxPoint.X, bounds.MaxPoint.Y };
        }

        [CommandMethod("DSHEXPORTDXF")]
        public void ExportDxf()
        {
            var doc = AcadApp.DocumentManager.MdiActiveDocument;
            if (doc == null) return;
            try
            {
                string path = Environment.GetEnvironmentVariable("DSHCAD_DXF_REQUEST");
                if (string.IsNullOrEmpty(path)) throw new InvalidOperationException("A DXF request is required.");
                var request = new JavaScriptSerializer().Deserialize<DxfExportRequest>(File.ReadAllText(path));
                if (string.IsNullOrEmpty(request.Output)) throw new InvalidOperationException("DXF output path is required.");
                DwgVersion version = DwgVersion.AC1027;
                if (string.Equals(request.Version, "R2007", StringComparison.OrdinalIgnoreCase)) version = DwgVersion.AC1021;
                else if (string.Equals(request.Version, "R2018", StringComparison.OrdinalIgnoreCase)) version = DwgVersion.AC1032;
                doc.Database.DxfOut(request.Output, 16, version);
                if (!File.Exists(request.Output)) throw new IOException("AutoCAD did not produce a DXF file.");
                doc.Editor.WriteMessage("\nDSHEXPORTDXF OK\n");
            }
            catch (System.Exception ex)
            {
                doc.Editor.WriteMessage("\nDSHEXPORTDXF ERROR: " + ex.Message + "\n");
            }
        }
    }

    public sealed class DxfExportRequest
    {
        public string Output { get; set; }
        public string Version { get; set; }
    }

    public sealed class PdfExportRequest
    {
        public string Output { get; set; }
        public string Layout { get; set; }
        public string Paper { get; set; }
        public string Orientation { get; set; }
        public string FrameHandle { get; set; }
        public double[] Window { get; set; }
        public string Fit { get; set; }
        public double? MarginMm { get; set; }
        public double? Scale { get; set; }
    }
}
