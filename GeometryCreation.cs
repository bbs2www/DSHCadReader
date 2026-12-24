using System;
using System.Collections.Generic;
using Autodesk.AutoCAD.Colors;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace DSHCadReader
{
    internal static class GeometryCreation
    {
        internal static void AddLayers(Database db, Transaction tr, LayerAddition[] additions)
        {
            if (additions == null || additions.Length == 0) return;
            var layers = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForWrite);
            foreach (var addition in additions)
            {
                if (layers.Has(addition.Name))
                    throw new InvalidOperationException("Layer already exists: " + addition.Name);
                using (var layer = new LayerTableRecord())
                {
                    layer.Name = addition.Name;
                    layer.LinetypeObjectId = ResolveLinetype(db, tr, addition.Linetype);
                    layer.Color = Color.FromColorIndex(ColorMethod.ByAci, addition.ColorIndex);
                    if (addition.LineweightMm.HasValue)
                        layer.LineWeight = ResolveLineWeight(addition.LineweightMm.Value);
                    layers.Add(layer);
                    tr.AddNewlyCreatedDBObject(layer, true);
                }
            }
        }

        internal static void AddEntities(Database db, Transaction tr, ObjectId model, GeometryAddition[] additions,
            List<string> handles)
        {
            if (additions == null || additions.Length == 0) return;
            var owner = (BlockTableRecord)tr.GetObject(model, OpenMode.ForWrite);
            var layers = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForRead);
            foreach (var addition in additions)
            {
                if (addition.Layer != null && !layers.Has(addition.Layer))
                    throw new InvalidOperationException("Layer does not exist: " + addition.Layer);
                ObjectId layerId = addition.Layer == null ? db.Clayer : layers[addition.Layer];
                var layer = (LayerTableRecord)tr.GetObject(layerId, OpenMode.ForRead);
                if ((addition.Type != null || addition.Linetype != null) && (layer.IsLocked || layer.IsOff || layer.IsFrozen))
                    throw new InvalidOperationException("Geometry layer is locked, off or frozen: " + layer.Name);
                using (Entity entity = Create(addition))
                {
                    entity.SetDatabaseDefaults(db);
                    entity.LayerId = layerId;
                    if (addition.Linetype != null)
                        entity.LinetypeId = ResolveLinetype(db, tr, addition.Linetype);
                    owner.AppendEntity(entity);
                    tr.AddNewlyCreatedDBObject(entity, true);
                    handles.Add(entity.Handle.ToString());
                }
            }
        }

        private static LineWeight ResolveLineWeight(double mm)
        {
            int code = (int)Math.Round(mm * 100.0);
            if (code >= 0 && Enum.IsDefined(typeof(LineWeight), code))
                return (LineWeight)code;
            throw new InvalidOperationException("Unsupported ISO/GB/T lineweight (mm): " + mm);
        }

        private static ObjectId ResolveLinetype(Database db, Transaction tr, string name)
        {
            var types = (LinetypeTable)tr.GetObject(db.LinetypeTableId, OpenMode.ForRead);
            if (!types.Has(name))
            {
                string library = db.Measurement == MeasurementValue.Metric ? "acadiso.lin" : "acad.lin";
                try { db.LoadLineTypeFile(name, library); }
                catch (Autodesk.AutoCAD.Runtime.Exception ex)
                {
                    throw new InvalidOperationException("Linetype " + name + " could not be loaded from " + library
                        + " (" + ex.ErrorStatus + "). Use an existing or standard AutoCAD linetype.", ex);
                }
            }
            return types[name];
        }

        private static Entity Create(GeometryAddition shape)
        {
            switch (shape.Type)
            {
                case null: // Legacy native newLines payload.
                case "LINE":
                    return new Line(shape.Start.Point, shape.End.Point);
                case "CIRCLE":
                    return new Circle(shape.Center.Point, Vector3d.ZAxis, shape.Radius);
                case "ARC":
                    return new Arc(shape.Center.Point, Vector3d.ZAxis, shape.Radius, shape.StartAngle, shape.EndAngle);
                case "LWPOLYLINE":
                    var polyline = new Polyline(shape.Vertices.Length);
                    polyline.Elevation = shape.Vertices[0].Z;
                    polyline.Closed = shape.Closed;
                    for (int index = 0; index < shape.Vertices.Length; index++)
                    {
                        var vertex = shape.Vertices[index];
                        polyline.AddVertexAt(index, new Point2d(vertex.X, vertex.Y), vertex.Bulge, 0, 0);
                    }
                    return polyline;
                default:
                    throw new InvalidOperationException("Unsupported new geometry type: " + shape.Type);
            }
        }
    }

    public sealed class GeometryAddition : GeometryShape
    {
        public string Type { get; set; }
        public string Layer { get; set; }
        public string Linetype { get; set; }
    }

    public sealed class LayerAddition
    {
        public string Name { get; set; }
        public string Linetype { get; set; }
        public short ColorIndex { get; set; }
        public double? LineweightMm { get; set; }
    }
}
