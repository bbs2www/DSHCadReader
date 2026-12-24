using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using Autodesk.AutoCAD.ApplicationServices;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.EditorInput;
using Autodesk.AutoCAD.Geometry;
using Autodesk.AutoCAD.Runtime;
using AcadApp = Autodesk.AutoCAD.ApplicationServices.Core.Application;

namespace DSHCadReader
{
    public class Commands
    {
        [CommandMethod("DSHREAD")]
        public void ReadDrawing()
        {
            Document doc = AcadApp.DocumentManager.MdiActiveDocument;
            if (doc == null) return;
            Editor ed = doc.Editor;
            var output = new Dictionary<string, object>();
            List<object> entities;
            var layers = new List<object>();
            Database db = doc.Database;
            try
            {
                using (Transaction tr = db.TransactionManager.StartTransaction())
                {
                    var layerTable = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForRead);
                    foreach (ObjectId id in layerTable)
                    {
                        var layer = (LayerTableRecord)tr.GetObject(id, OpenMode.ForRead);
                        var layerInfo = new Dictionary<string, object>
                        {
                            ["name"] = layer.Name,
                            ["off"] = layer.IsOff,
                            ["frozen"] = layer.IsFrozen,
                            ["linetype"] = LinetypeName(tr, layer.LinetypeObjectId),
                            ["colorIndex"] = layer.Color.ColorIndex
                        };
                        if ((int)layer.LineWeight >= 0)
                            layerInfo["lineweightMm"] = Math.Round((int)layer.LineWeight / 100.0, 2);
                        layers.Add(layerInfo);
                    }
                    var bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
                    output["currentLayer"] = ((LayerTableRecord)tr.GetObject(db.Clayer, OpenMode.ForRead)).Name;
                    output["currentLinetype"] = LinetypeName(tr, db.Celtype);
                    var currentDimStyle = (DimStyleTableRecord)tr.GetObject(db.Dimstyle, OpenMode.ForRead);
                    output["currentDimensionStyle"] = currentDimStyle.Name;
                    output["ltscale"] = db.Ltscale;
                    output["dimStyle"] = new Dictionary<string, object>
                    {
                        ["name"] = currentDimStyle.Name,
                        ["textHeight"] = currentDimStyle.Dimtxt,
                        ["arrowSize"] = currentDimStyle.Dimasz,
                        ["extensionOffset"] = currentDimStyle.Dimexo,
                        ["extensionExtend"] = currentDimStyle.Dimexe,
                        ["textGap"] = currentDimStyle.Dimgap,
                        ["decimals"] = currentDimStyle.Dimdec,
                        ["scale"] = currentDimStyle.Dimscale,
                        ["textInsideHorizontal"] = currentDimStyle.Dimtih,
                        ["textOutsideHorizontal"] = currentDimStyle.Dimtoh,
                    };
                    output["currentTextStyle"] = ((TextStyleTableRecord)tr.GetObject(db.Textstyle, OpenMode.ForRead)).Name;
                    var styles = (TextStyleTable)tr.GetObject(db.TextStyleTableId, OpenMode.ForRead);
                    var textStyles = new List<object>();
                    foreach (ObjectId id in styles)
                    {
                        var style = (TextStyleTableRecord)tr.GetObject(id, OpenMode.ForRead);
                        if (!style.IsShapeFile)
                        {
                            var entry = new Dictionary<string, object>
                            {
                                ["name"] = style.Name,
                                ["font"] = style.FileName
                            };
                            if (!string.IsNullOrEmpty(style.BigFontFileName))
                                entry["bigFont"] = style.BigFontFileName;
                            textStyles.Add(entry);
                        }
                    }
                    output["textStyles"] = textStyles;
                    var model = (BlockTableRecord)tr.GetObject(bt[BlockTableRecord.ModelSpace], OpenMode.ForRead);
                    string requestedLayout = Environment.GetEnvironmentVariable("DSHCAD_READ_LAYOUT");
                    BlockTableRecord targetSpace = model;
                    string scopeName = "model_space_top_level_only";
                    if (!string.IsNullOrEmpty(requestedLayout) && !string.Equals(requestedLayout, "Model", StringComparison.OrdinalIgnoreCase))
                    {
                        ObjectId layoutId = LayoutManager.Current.GetLayoutId(requestedLayout);
                        if (layoutId.IsNull)
                        {
                            var available = new List<string>();
                            var layoutDict = (DBDictionary)tr.GetObject(db.LayoutDictionaryId, OpenMode.ForRead);
                            foreach (DBDictionaryEntry entry in layoutDict) available.Add(entry.Key);
                            available.Sort(StringComparer.OrdinalIgnoreCase);
                            throw new InvalidOperationException("Layout not found: " + requestedLayout
                                + ". Available layouts: " + string.Join(", ", available));
                        }
                        var layout = (Layout)tr.GetObject(layoutId, OpenMode.ForRead);
                        targetSpace = (BlockTableRecord)tr.GetObject(layout.BlockTableRecordId, OpenMode.ForRead);
                        scopeName = "layout:" + layout.LayoutName;
                    }
                    string sheetFrame = Environment.GetEnvironmentVariable("DSHCAD_VERIFY_FRAME");
                    if (!string.IsNullOrEmpty(sheetFrame))
                        DrawingTransform.VerifySheetBounds(db, tr, model, sheetFrame);
                    entities = ReadEntities(targetSpace, tr);
                    string requestedBlocks = Environment.GetEnvironmentVariable("DSHCAD_BLOCK_REFERENCES");
                    if (!string.IsNullOrEmpty(requestedBlocks))
                    {
                        var definitions = new Dictionary<string, object>();
                        foreach (string handle in requestedBlocks.Split(','))
                        {
                            ObjectId referenceId;
                            var definition = GeometryCommands.GetBlockScope(db, tr, targetSpace.ObjectId, handle, out referenceId);
                            var references = definition.GetBlockReferenceIds(false, true);
                            definitions.Add(handle, new {
                                name = definition.Name,
                                referenceHandle = referenceId.Handle.ToString(),
                                referenceCount = references.Count,
                                editable = GeometryCommands.IsSingleReference(references, referenceId),
                                coordinateSystem = "block_definition",
                                entities = ReadEntities(definition, tr)
                            });
                        }
                        output["blockDefinitions"] = definitions;
                    }
                output["scope"] = scopeName;
                }
                output["drawing"] = doc.Name;
                output["insunits"] = (int)db.Insunits;
                try { output["proxyShow"] = Convert.ToInt32(AcadApp.GetSystemVariable("PROXYSHOW")); }
                catch (System.Exception) { }
                output["coordinateSystem"] = "WCS for exported point coordinates; arc angles are radians";
                output["layers"] = layers;
                output["entityCount"] = entities.Count;
                output["entities"] = entities;
                string folder = Environment.GetEnvironmentVariable("DSHCAD_EXPORT_DIR");
                if (string.IsNullOrEmpty(folder))
                {
                    string documents = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
                    if (string.IsNullOrEmpty(documents))
                        throw new IOException("Windows Documents folder could not be resolved.");

                    folder = Path.Combine(documents, "DSHCadExports");
                }
                string name = Path.GetFileNameWithoutExtension(doc.Name);
                string path = Path.Combine(folder, name + "_" + DateTime.Now.ToString("yyyyMMdd_HHmmss_fff") + ".json");
                var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                string json = serializer.Serialize(output);
                Directory.CreateDirectory(folder);
                string temporaryPath = Path.Combine(folder, Guid.NewGuid().ToString("N") + ".tmp");
                try
                {
                    File.WriteAllText(temporaryPath, json, new UTF8Encoding(false));
                    File.Move(temporaryPath, path);
                }
                finally
                {
                    File.Delete(temporaryPath);
                }
                ed.WriteMessage("\nDSHREAD OK: " + entities.Count + " entities.\n" + path);
            }
            catch (System.Exception ex)
            {
                ed.WriteMessage("\nDSHREAD ERROR: " + ex.Message);
            }
        }

        private static string LinetypeName(Transaction tr, ObjectId id)
        {
            return ((LinetypeTableRecord)tr.GetObject(id, OpenMode.ForRead)).Name;
        }

        private static List<object> ReadEntities(BlockTableRecord record, Transaction tr)
        {
            var entities = new List<object>();
            var associatedDimensions = new Dictionary<ObjectId, string>();
            var geometryWithReactors = new List<KeyValuePair<Dictionary<string, object>, List<ObjectId>>>();
            foreach (ObjectId id in record)
            {
                var entity = tr.GetObject(id, OpenMode.ForRead) as Entity;
                if (entity == null) continue;
                var item = new Dictionary<string, object>();
                item["handle"] = entity.Handle.ToString();
                item["type"] = id.ObjectClass.DxfName;
                item["layer"] = entity.Layer;
                item["linetype"] = entity.Linetype;
                item["colorIndex"] = entity.ColorIndex;
                var line = entity as Line;
                var circle = entity as Circle;
                var arc = entity as Arc;
                var poly = entity as Polyline;
                var text = entity as DBText;
                var mtext = entity as MText;
                var block = entity as BlockReference;
                var dim = entity as Dimension;
                if (line != null) { item["start"] = P(line.StartPoint); item["end"] = P(line.EndPoint); }
                else if (circle != null)
                {
                    item["center"] = P(circle.Center);
                    item["radius"] = circle.Radius;
                    item["normal"] = V(circle.Normal);
                }
                else if (arc != null)
                {
                    item["center"] = P(arc.Center);
                    item["radius"] = arc.Radius;
                    item["startAngle"] = arc.StartAngle;
                    item["endAngle"] = arc.EndAngle;
                    item["normal"] = new { x = arc.Normal.X, y = arc.Normal.Y, z = arc.Normal.Z };
                }
                else if (poly != null)
                {
                    item["closed"] = poly.Closed;
                    item["normal"] = V(poly.Normal);
                    item["elevation"] = poly.Elevation;
                    var vertices = new List<object>();
                    for (int i = 0; i < poly.NumberOfVertices; i++)
                    {
                        Point3d pt = poly.GetPoint3dAt(i);
                        vertices.Add(new { x = pt.X, y = pt.Y, z = pt.Z, bulge = poly.GetBulgeAt(i) });
                    }
                    item["vertices"] = vertices;
                }
                else if (text != null)
                {
                    item["text"] = text.TextString;
                    item["position"] = P(text.Position);
                    item["height"] = text.Height;
                    item["textStyle"] = ((TextStyleTableRecord)tr.GetObject(text.TextStyleId, OpenMode.ForRead)).Name;
                    item["rotation"] = text.Rotation;
                    if (text.IsMirroredInX) item["mirroredInX"] = true;
                    if (text.IsMirroredInY) item["mirroredInY"] = true;
                    if (!text.IsDefaultAlignment) item["alignmentPoint"] = P(text.AlignmentPoint);
                    try
                    {
                        var bounds = text.GeometricExtents;
                        item["textBox"] = new[] { bounds.MinPoint.X, bounds.MinPoint.Y, bounds.MaxPoint.X, bounds.MaxPoint.Y };
                    }
                    catch (Autodesk.AutoCAD.Runtime.Exception) { }
                }
                else if (mtext != null)
                {
                    item["text"] = mtext.Contents;
                    item["position"] = P(mtext.Location);
                    item["height"] = mtext.TextHeight;
                    item["width"] = mtext.Width;
                    item["rotation"] = mtext.Rotation;
                    item["textStyle"] = ((TextStyleTableRecord)tr.GetObject(mtext.TextStyleId, OpenMode.ForRead)).Name;
                    try
                    {
                        var bounds = mtext.GeometricExtents;
                        item["textBox"] = new[] { bounds.MinPoint.X, bounds.MinPoint.Y, bounds.MaxPoint.X, bounds.MaxPoint.Y };
                    }
                    catch (Autodesk.AutoCAD.Runtime.Exception) { }
                }
                else if (entity is Hatch hatch)
                {
                    item["hatchAssociative"] = hatch.Associative;
                    item["normal"] = V(hatch.Normal);
                    item["hatchLoops"] = hatch.NumberOfLoops;
                    if (hatch.Associative)
                    {
                        try
                        {
                            var handles = new List<string>();
                            foreach (ObjectId boundary in hatch.GetAssociatedObjectIds())
                                if (!boundary.IsNull && !boundary.IsErased) handles.Add(boundary.Handle.ToString());
                            handles.Sort(StringComparer.Ordinal);
                            item["hatchBoundaryHandles"] = handles;
                        }
                        catch (Autodesk.AutoCAD.Runtime.Exception) { }
                    }
                    try
                    {
                        var bounds = hatch.GeometricExtents;
                        item["hatchBox"] = new[] { bounds.MinPoint.X, bounds.MinPoint.Y, bounds.MaxPoint.X, bounds.MaxPoint.Y };
                        item["hatchArea"] = hatch.Area;
                        item["hatchStyle"] = hatch.HatchStyle.ToString();
                        item["hatchPattern"] = hatch.PatternName;
                        item["hatchAngle"] = hatch.PatternAngle;
                        item["hatchScale"] = hatch.PatternScale;
                    }
                    catch (Autodesk.AutoCAD.Runtime.Exception)
                    {
                        // Unsupported native hatch representations still retain their common fields.
                    }
                    if ((hatch.Normal - Vector3d.ZAxis).Length <= 1e-8)
                    {
                        try
                        {
                            var polygons = HatchBoundary.Polygons(hatch);
                            if (polygons != null)
                            {
                                var loops = new List<object>();
                                foreach (var polygon in polygons)
                                    loops.Add(Array.ConvertAll(polygon, point => P(new Point3d(point.X, point.Y, hatch.Elevation))));
                                item["hatchPolygons"] = loops;
                            }
                        }
                        catch (Autodesk.AutoCAD.Runtime.Exception) { }
                    }
                }
                else if (block != null)
                {
                    var definition = (BlockTableRecord)tr.GetObject(block.BlockTableRecord, OpenMode.ForRead);
                    item["blockName"] = definition.Name;
                    item["position"] = P(block.Position);
                    item["rotation"] = block.Rotation;
                    item["scale"] = new { x = block.ScaleFactors.X, y = block.ScaleFactors.Y, z = block.ScaleFactors.Z };
                    if (block.ScaleFactors.X * block.ScaleFactors.Y < 0) item["isMirrored"] = true;
                    if (block.AttributeCollection.Count > 0)
                    {
                        var attributes = new List<object>();
                        foreach (ObjectId attId in block.AttributeCollection)
                        {
                            var att = tr.GetObject(attId, OpenMode.ForRead) as AttributeReference;
                            if (att == null) continue;
                            var attItem = new Dictionary<string, object>
                            {
                                ["handle"] = att.Handle.ToString(),
                                ["tag"] = att.Tag,
                                ["text"] = att.TextString,
                                ["position"] = P(att.Position)
                            };
                            if (att.IsMirroredInX) attItem["mirroredInX"] = true;
                            if (att.IsMirroredInY) attItem["mirroredInY"] = true;
                            attributes.Add(attItem);
                        }
                        if (attributes.Count > 0) item["attributes"] = attributes;
                    }
                    try
                    {
                        var bounds = block.GeometricExtents;
                        item["box"] = new[] { bounds.MinPoint.X, bounds.MinPoint.Y, bounds.MaxPoint.X, bounds.MaxPoint.Y };
                    }
                    catch (Autodesk.AutoCAD.Runtime.Exception) { }
                }
                else if (entity is MLeader mleader)
                {
                    if (mleader.ContentType == ContentType.MTextContent && mleader.MText != null)
                    {
                        item["text"] = mleader.MText.Contents;
                        item["position"] = P(mleader.MText.Location);
                    }
                    var leaders = new List<object>();
                    for (int i = 0; i < mleader.LeaderCount; i++)
                    {
                        var lineIndices = mleader.GetLeaderLineIndexes(i);
                        foreach (int lineIndex in lineIndices)
                        {
                            var pts = new List<object>();
                            int count = mleader.VerticesCount(lineIndex);
                            for (int v = 0; v < count; v++)
                                pts.Add(P(mleader.GetVertex(lineIndex, v)));
                            leaders.Add(pts);
                        }
                    }
                    if (leaders.Count > 0) item["leaderLines"] = leaders;
                }
                else if (entity is Viewport viewport)
                {
                    item["center"] = P(viewport.CenterPoint);
                    item["width"] = viewport.Width;
                    item["height"] = viewport.Height;
                    item["viewCenter"] = new { x = viewport.ViewCenter.X, y = viewport.ViewCenter.Y };
                    item["customScale"] = viewport.CustomScale;
                    item["standardScale"] = viewport.StandardScale.ToString();
                    item["on"] = viewport.On;
                }
                else if (entity is ProxyEntity proxy)
                {
                    item["originalClassName"] = proxy.OriginalClassName;
                    item["originalDxfName"] = proxy.OriginalDxfName;
                    item["applicationDescription"] = proxy.ApplicationDescription;
                    item["proxyFlags"] = proxy.ProxyFlags;
                    item["graphicsMetafileType"] = proxy.GraphicsMetafileType.ToString();
                }
                else if (dim != null)
                {
                    item["measurement"] = dim.Measurement;
                    item["dimensionStyle"] = ((DimStyleTableRecord)tr.GetObject(dim.DimensionStyle, OpenMode.ForRead)).Name;
                    item["dimensionText"] = dim.DimensionText;
                    item["dimensionLinearScale"] = dim.Dimlfac;
                    ObjectId association = GeometryCommands.DimensionAssociation(dim, tr);
                    item["associative"] = !association.IsNull;
                    if (!association.IsNull) associatedDimensions[association] = entity.Handle.ToString();
                    item["definition"] = DimensionDefinition(dim);
                    item["textPosition"] = P(dim.TextPosition);
                    try
                    {
                        var bounds = dim.GeometricExtents;
                        item["box"] = new[] { bounds.MinPoint.X, bounds.MinPoint.Y, bounds.MaxPoint.X, bounds.MaxPoint.Y };
                    }
                    catch (Autodesk.AutoCAD.Runtime.Exception) { }
                }
                if (line != null || circle != null || arc != null || poly != null)
                {
                    geometryWithReactors.Add(new KeyValuePair<Dictionary<string, object>, List<ObjectId>>(
                        item, new List<ObjectId>(GeometryCommands.DimensionReactors(entity))));
                }
                else if (text == null && mtext == null && block == null && dim == null && !(entity is Hatch))
                {
                    try
                    {
                        var bounds = entity.GeometricExtents;
                        item["box"] = new[] { bounds.MinPoint.X, bounds.MinPoint.Y, bounds.MaxPoint.X, bounds.MaxPoint.Y };
                    }
                    catch (Autodesk.AutoCAD.Runtime.Exception) { }
                }
                entities.Add(item);
            }
            foreach (var geometry in geometryWithReactors)
            {
                var linked = new List<string>();
                int outsideModelSpace = 0;
                foreach (ObjectId reactor in geometry.Value)
                {
                    if (associatedDimensions.TryGetValue(reactor, out string dimensionHandle))
                        linked.Add(dimensionHandle);
                    else
                        outsideModelSpace++;
                }
                linked.Sort(StringComparer.Ordinal);
                geometry.Key["linkedDimensions"] = linked;
                geometry.Key["unresolvedDimensionLinks"] = outsideModelSpace;
            }
            return entities;
        }

        private static object P(Point3d p) { return new { x = p.X, y = p.Y, z = p.Z }; }
        private static object V(Vector3d v) { return new { x = v.X, y = v.Y, z = v.Z }; }

        private static object DimensionDefinition(Dimension dimension)
        {
            if (dimension is RotatedDimension rotated)
                return new { kind = "rotated", first = P(rotated.XLine1Point), second = P(rotated.XLine2Point),
                    linePoint = P(rotated.DimLinePoint), rotation = rotated.Rotation };
            if (dimension is AlignedDimension aligned)
                return new { kind = "aligned", first = P(aligned.XLine1Point), second = P(aligned.XLine2Point),
                    linePoint = P(aligned.DimLinePoint) };
            if (dimension is DiametricDimension diameter)
                return new { kind = "diameter", chordPoint = P(diameter.ChordPoint), farChordPoint = P(diameter.FarChordPoint) };
            if (dimension is RadialDimension radius)
                return new { kind = "radius", center = P(radius.Center), chordPoint = P(radius.ChordPoint) };
            if (dimension is LineAngularDimension2 lineAngular)
                return new { kind = "angular2Line", line1Start = P(lineAngular.XLine1Start), line1End = P(lineAngular.XLine1End),
                    line2Start = P(lineAngular.XLine2Start), line2End = P(lineAngular.XLine2End), arcPoint = P(lineAngular.ArcPoint) };
            if (dimension is Point3AngularDimension pointAngular)
                return new { kind = "angular3Point", centerPoint = P(pointAngular.CenterPoint),
                    xLine1Point = P(pointAngular.XLine1Point), xLine2Point = P(pointAngular.XLine2Point), arcPoint = P(pointAngular.ArcPoint) };
            return null;
        }
    }
}
