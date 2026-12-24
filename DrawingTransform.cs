using System;
using System.Collections.Generic;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace DSHCadReader
{
    internal static class DrawingTransform
    {
        internal static bool Apply(Database db, Transaction tr, ObjectId model, GeometryEditRequest request)
        {
            var scale = request.ModelScale;
            var overrides = request.DimensionOverrides ?? new DimensionOverride[0];
            if (scale == null && overrides.Length == 0) return false;
            var record = (BlockTableRecord)tr.GetObject(model, OpenMode.ForRead);
            var dimensions = new List<Dimension>();
            var entities = new List<Entity>();
            var excludedLayers = new HashSet<string>(scale?.ExcludeLayers ?? new string[0], StringComparer.OrdinalIgnoreCase);
            foreach (ObjectId id in record)
            {
                var entity = tr.GetObject(id, OpenMode.ForRead) as Entity;
                if (entity == null) continue;
                if (entity is Dimension dim) dimensions.Add(dim);
                if (scale == null) continue;
                if (excludedLayers.Contains(entity.Layer)) continue;
                if (scale.SkipProxyEntities && id.ObjectClass.DxfName == "ACAD_PROXY_ENTITY") continue;
                if (!(entity is Line || entity is Circle || entity is Arc || entity is Polyline
                    || entity is DBText || entity is MText || entity is BlockReference
                    || (entity is Dimension supported && Kind(supported) != null)))
                    throw new InvalidOperationException("Model scaling does not support " + id.ObjectClass.DxfName
                        + " at Handle " + entity.Handle + ".");
                if (entity is BlockReference block)
                {
                    var definition = (BlockTableRecord)tr.GetObject(block.BlockTableRecord, OpenMode.ForRead);
                    if (definition.IsFromExternalReference || definition.IsFromOverlayReference)
                        throw new InvalidOperationException("Model scaling does not support external reference " + entity.Handle + ".");
                }
                entities.Add(entity);
            }
            if (scale != null && entities.Count == 0) throw new InvalidOperationException("Model space is empty.");
            var placements = new Dictionary<string, Vector3d>(StringComparer.OrdinalIgnoreCase);
            foreach (var placement in scale?.Placements ?? new SheetPlacement[0])
                placements.Add(placement.Handle, new Vector3d(placement.Dx, placement.Dy, 0));
            if (scale != null)
            {
                var scopedAssociations = new Dictionary<ObjectId, Dimension>();
                foreach (var dim in dimensions)
                {
                    var association = GeometryCommands.DimensionAssociation(dim, tr);
                    if (!association.IsNull) scopedAssociations.Add(association, dim);
                }
                foreach (var entity in entities)
                    foreach (var association in GeometryCommands.DimensionReactors(entity))
                    {
                        if (!scopedAssociations.TryGetValue(association, out var dim))
                            throw new InvalidOperationException("Model scaling found a dimension outside model space at Handle "
                                + entity.Handle + ".");
                        placements.TryGetValue(entity.Handle.ToString(), out var entityMove);
                        placements.TryGetValue(dim.Handle.ToString(), out var dimensionMove);
                        if (!entityMove.IsEqualTo(dimensionMove) || entity.Handle.ToString() == scale.Frame?.Handle)
                            throw new InvalidOperationException("Sheet movement conflicts with the association for dimension "
                                + dim.Handle + " at Handle " + entity.Handle + ".");
                    }
            }

            var edits = new Dictionary<ObjectId, DimensionOverride>();
            foreach (var edit in overrides)
            {
                int count = 0;
                foreach (var dim in dimensions)
                {
                    string kind = Kind(dim);
                    if (edit.Handles != null && !Array.Exists(edit.Handles, handle =>
                            string.Equals(handle, dim.Handle.ToString(), StringComparison.OrdinalIgnoreCase))
                        || edit.Layer != null && !string.Equals(edit.Layer, dim.Layer, StringComparison.OrdinalIgnoreCase)
                        || edit.Kinds != null && !Array.Exists(edit.Kinds, name => name == kind)) continue;
                    if (kind == null) throw new InvalidOperationException("Unsupported dimension at Handle " + dim.Handle + ".");
                    if (edits.ContainsKey(dim.ObjectId))
                        throw new InvalidOperationException("Multiple dimension overrides match Handle " + dim.Handle + ".");
                    edits.Add(dim.ObjectId, edit);
                    count++;
                }
                if (count == 0 || edit.Handles != null && count != edit.Handles.Length)
                    throw new InvalidOperationException("Dimension override selection did not match all requested targets.");
            }

            var factors = new Dictionary<ObjectId, double>();
            if (scale?.PreserveDimensionValues == true)
                foreach (var dim in dimensions)
                    factors.Add(dim.ObjectId, dim.Dimlfac / scale.Factor);

            if (scale != null)
            {
                var transform = Matrix3d.Scaling(scale.Factor, scale.BasePoint.Point);
                if (scale.Translation != null)
                    transform = Matrix3d.Displacement(new Vector3d(scale.Translation.Dx, scale.Translation.Dy, 0)) * transform;
                foreach (var entity in entities)
                {
                    entity.UpgradeOpen();
                    string handle = entity.Handle.ToString();
                    if (placements.TryGetValue(handle, out var offset))
                        entity.TransformBy(Matrix3d.Displacement(offset) * transform);
                    else
                        entity.TransformBy(transform);
                    if (handle == scale.Frame?.Handle)
                    {
                        if (!(entity is Polyline frame) || !frame.Closed || frame.NumberOfVertices != 4)
                            throw new InvalidOperationException("Sheet frame is not a closed rectangular polyline.");
                        for (int i = 0; i < 4; i++)
                            frame.SetPointAt(i, new Point2d(scale.Frame.Vertices[i].X, scale.Frame.Vertices[i].Y));
                    }
                }
            }

            bool regenAssociations = false;
            foreach (var dim in dimensions)
            {
                edits.TryGetValue(dim.ObjectId, out var edit);
                if (scale == null && edit == null) continue;
                if (!dim.IsWriteEnabled) dim.UpgradeOpen();
                if (edit?.LinearScale != null) dim.Dimlfac = edit.LinearScale.Value;
                else if (factors.TryGetValue(dim.ObjectId, out double factor)) dim.Dimlfac = factor;
                if (edit?.DisplayText != null) dim.DimensionText = edit.DisplayText;
                dim.RecomputeDimensionBlock(true);
                regenAssociations |= !GeometryCommands.DimensionAssociation(dim, tr).IsNull;
            }
            return regenAssociations;
        }

        internal static void VerifySheetBounds(Database db, Transaction tr, BlockTableRecord model, string handle)
        {
            var id = db.GetObjectId(false, new Handle(Convert.ToInt64(handle, 16)), 0);
            var frame = tr.GetObject(id, OpenMode.ForRead) as Polyline;
            if (frame == null || frame.OwnerId != model.ObjectId)
                throw new InvalidOperationException("Cannot reopen sheet frame " + handle + ".");
            var bounds = frame.GeometricExtents;
            double tolerance = Math.Max(1e-7, bounds.MinPoint.DistanceTo(bounds.MaxPoint) * 1e-8);
            bool skipProxy = Environment.GetEnvironmentVariable("DSHCAD_VERIFY_SKIP_PROXY") == "1";
            string excludedRaw = Environment.GetEnvironmentVariable("DSHCAD_VERIFY_EXCLUDE_LAYERS") ?? "";
            var excludedLayers = new HashSet<string>(
                excludedRaw.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries),
                StringComparer.OrdinalIgnoreCase);
            foreach (ObjectId item in model)
            {
                if (item == id || !(tr.GetObject(item, OpenMode.ForRead) is Entity entity)) continue;
                if (excludedLayers.Contains(entity.Layer)) continue;
                if (skipProxy && item.ObjectClass.DxfName == "ACAD_PROXY_ENTITY") continue;
                Extents3d extents;
                try { extents = entity.GeometricExtents; }
                catch (Autodesk.AutoCAD.Runtime.Exception ex)
                {
                    throw new InvalidOperationException("Cannot verify sheet bounds of Handle " + entity.Handle + ".", ex);
                }
                if (extents.MinPoint.X < bounds.MinPoint.X - tolerance || extents.MinPoint.Y < bounds.MinPoint.Y - tolerance
                    || extents.MaxPoint.X > bounds.MaxPoint.X + tolerance || extents.MaxPoint.Y > bounds.MaxPoint.Y + tolerance)
                    throw new InvalidOperationException("Entity " + entity.Handle + " " + item.ObjectClass.DxfName
                        + " extends outside the target sheet frame.");
            }
        }

        internal static string Kind(Dimension dimension)
        {
            if (dimension is RotatedDimension) return "rotated";
            if (dimension is AlignedDimension) return "aligned";
            if (dimension is DiametricDimension) return "diameter";
            if (dimension is RadialDimension) return "radius";
            return null;
        }
    }

    public sealed class ModelScale
    {
        public double Factor { get; set; }
        public EditPoint BasePoint { get; set; }
        public bool PreserveDimensionValues { get; set; }
        public bool SkipProxyEntities { get; set; }
        public string[] ExcludeLayers { get; set; }
        public SheetFrame Frame { get; set; }
        public SheetPlacement[] Placements { get; set; }
        public SheetPlacement Translation { get; set; }
    }

    public sealed class SheetFrame
    {
        public string Handle { get; set; }
        public EditPoint[] Vertices { get; set; }
    }

    public sealed class SheetPlacement
    {
        public string Handle { get; set; }
        public double Dx { get; set; }
        public double Dy { get; set; }
    }

    public sealed class DimensionOverride
    {
        public string[] Handles { get; set; }
        public string Layer { get; set; }
        public string[] Kinds { get; set; }
        public double? LinearScale { get; set; }
        public string DisplayText { get; set; }
    }
}
