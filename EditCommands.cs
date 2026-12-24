using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Runtime;
using AcadApp = Autodesk.AutoCAD.ApplicationServices.Core.Application;

namespace DSHCadReader
{
    public class EditCommands
    {
        [CommandMethod("DSHREPLACETEXT")]
        public void ReplaceText()
        {
            var doc = AcadApp.DocumentManager.MdiActiveDocument;
            if (doc == null) return;

            try
            {
                string requestPath = Environment.GetEnvironmentVariable("DSHCAD_TEXT_REQUEST");
                if (string.IsNullOrEmpty(requestPath))
                    throw new InvalidOperationException("A local text edit request is required.");

                var request = new JavaScriptSerializer()
                    .Deserialize<Dictionary<string, string>>(File.ReadAllText(requestPath, Encoding.UTF8));
                string output = ValidateEditPaths(doc.Name, request["source"], request["output"]);

                var db = doc.Database;
                using (var transaction = db.TransactionManager.StartTransaction())
                {
                    var blocks = (BlockTable)transaction.GetObject(db.BlockTableId, OpenMode.ForRead);
                    ApplyText(db, transaction, blocks[BlockTableRecord.ModelSpace], new TextChange {
                        Handle = request["handle"], ExpectedText = request["expectedText"], NewText = request["newText"],
                    });
                    transaction.Commit();
                }

                db.SaveAs(output, db.OriginalFileVersion);
                doc.Editor.WriteMessage("\nDSHREPLACETEXT OK\n");
            }
            catch (System.Exception ex)
            {
                doc.Editor.WriteMessage("\nDSHREPLACETEXT ERROR: " + ex.Message);
            }
        }

        [CommandMethod("DSHCREATEDWG")]
        public void CreateDrawing()
        {
            var doc = AcadApp.DocumentManager.MdiActiveDocument;
            if (doc == null) return;

            try
            {
                string outputPath = Environment.GetEnvironmentVariable("DSHCAD_CREATE_OUTPUT");
                if (string.IsNullOrEmpty(outputPath))
                    throw new InvalidOperationException("A local output DWG path is required.");
                string output = Path.GetFullPath(outputPath);
                if (File.Exists(output))
                    throw new InvalidOperationException("Output path already exists.");

                int insunits = 4;
                string rawUnits = Environment.GetEnvironmentVariable("DSHCAD_CREATE_INSUNITS");
                if (!string.IsNullOrEmpty(rawUnits))
                {
                    if (!int.TryParse(rawUnits, out insunits) || !Enum.IsDefined(typeof(UnitsValue), insunits))
                        throw new InvalidOperationException("Invalid INSUNITS value: " + rawUnits);
                }

                string dir = Path.GetDirectoryName(output);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

                using (var db = new Database(true, true))
                {
                    db.Insunits = (UnitsValue)insunits;
                    bool isMetric = insunits >= 4 && insunits <= 7;
                    if (isMetric) db.Measurement = MeasurementValue.Metric;
                    db.Qtextmode = false;
                    using (var tr = db.TransactionManager.StartTransaction())
                    {
                        var styles = (TextStyleTable)tr.GetObject(db.TextStyleTableId, OpenMode.ForRead);
                        if (styles.Has("Standard"))
                        {
                            var std = (TextStyleTableRecord)tr.GetObject(styles["Standard"], OpenMode.ForWrite);
                            std.FileName = "gbenor.shx";
                            std.BigFontFileName = "gbcbig.shx";
                        }
                        if (isMetric)
                        {
                            var dimStyles = (DimStyleTable)tr.GetObject(db.DimStyleTableId, OpenMode.ForRead);
                            if (dimStyles.Has("Standard"))
                            {
                                var dimStd = (DimStyleTableRecord)tr.GetObject(dimStyles["Standard"], OpenMode.ForWrite);
                                dimStd.Dimtxt = 3.5;
                                dimStd.Dimasz = 2.5;
                                dimStd.Dimexo = 0.625;
                                dimStd.Dimexe = 1.25;
                                dimStd.Dimgap = 0.625;
                                dimStd.Dimdec = 2;
                                dimStd.Dimtih = true;
                                dimStd.Dimtoh = true;
                                db.SetDimstyleData(dimStd);
                            }
                        }
                        tr.Commit();
                    }
                    db.SaveAs(output, DwgVersion.Current);
                }
                doc.Editor.WriteMessage("\nDSHCREATEDWG OK\n");
            }
            catch (System.Exception ex)
            {
                doc.Editor.WriteMessage("\nDSHCREATEDWG ERROR: " + ex.Message);
            }
        }

        internal static void ApplyText(Database db, Transaction tr, ObjectId model, TextChange edit)
        {
            var id = db.GetObjectId(false, new Handle(Convert.ToInt64(edit.Handle, 16)), 0);
            string dxfName = id.ObjectClass.DxfName;
            if (dxfName != "TEXT" && dxfName != "MTEXT")
            {
                string hint = dxfName == "DIMENSION" ? " Use dimensions.displayText with the <> measurement placeholder." : "";
                throw new InvalidOperationException("Handle " + edit.Handle + " is " + dxfName
                    + ". The text operation requires TEXT or MTEXT." + hint);
            }

            var entity = (Entity)tr.GetObject(id, OpenMode.ForRead);
            if (entity.OwnerId != model)
                throw new InvalidOperationException("The " + dxfName + " is not in the top level of model space.");
            string current = entity is DBText text ? text.TextString : ((MText)entity).Contents;
            if (!string.Equals(current, edit.ExpectedText, StringComparison.Ordinal))
                throw new InvalidOperationException("The current " + dxfName + " does not match the expected text.");

            entity.UpgradeOpen();
            if (entity is DBText writableText) writableText.TextString = edit.NewText;
            else ((MText)entity).Contents = edit.NewText;
        }

        internal static string ValidateEditPaths(string drawing, string sourcePath, string outputPath)
        {
            string source = Path.GetFullPath(sourcePath);
            string output = Path.GetFullPath(outputPath);
            if (!string.Equals(source, Path.GetFullPath(drawing), StringComparison.OrdinalIgnoreCase)
                || string.Equals(source, output, StringComparison.OrdinalIgnoreCase)
                || File.Exists(output))
                throw new InvalidOperationException("Unexpected working drawing or save destination.");
            return output;
        }
    }

    public sealed class TextChange
    {
        public string Handle { get; set; }
        public string ExpectedText { get; set; }
        public string NewText { get; set; }
    }
}
