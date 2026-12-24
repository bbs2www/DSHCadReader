using System;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace DSHCadReader
{
    internal static class DimensionCreation
    {
        internal static string Append(Database db, Transaction tr, BlockTableRecord model, DimensionAddition addition)
        {
            ObjectId style = db.Dimstyle;
            if (!string.IsNullOrEmpty(addition.Style))
            {
                var styles = (DimStyleTable)tr.GetObject(db.DimStyleTableId, OpenMode.ForRead);
                if (!styles.Has(addition.Style))
                    throw new InvalidOperationException("Dimension style not found: " + addition.Style);
                style = styles[addition.Style];
            }
            ObjectId layerId = db.Clayer;
            if (!string.IsNullOrEmpty(addition.Layer))
            {
                var layers = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForRead);
                if (!layers.Has(addition.Layer))
                    throw new InvalidOperationException("Dimension layer not found: " + addition.Layer);
                layerId = layers[addition.Layer];
            }
            var layer = (LayerTableRecord)tr.GetObject(layerId, OpenMode.ForRead);
            if (layer.IsLocked || layer.IsOff || layer.IsFrozen)
                throw new InvalidOperationException("Dimension layer is locked, off or frozen: " + layer.Name);

            using (Dimension dimension = Create(addition, style))
            {
                dimension.SetDatabaseDefaults(db);
                dimension.LayerId = layerId;
                dimension.DimensionStyle = style;
                model.AppendEntity(dimension);
                tr.AddNewlyCreatedDBObject(dimension, true);
                dimension.RecomputeDimensionBlock(true);
                return dimension.Handle.ToString();
            }
        }

        private static Dimension Create(DimensionAddition addition, ObjectId style)
        {
            var shape = addition.Definition;
            string dimText = addition.DisplayText ?? "";
            if (dimText.Length != 0)
            {
                int first = dimText.IndexOf("<>", StringComparison.Ordinal);
                if (first < 0 || first != dimText.LastIndexOf("<>", StringComparison.Ordinal))
                    throw new InvalidOperationException("New dimension displayText requires one <> measurement placeholder.");
            }
            switch (shape.Kind)
            {
                case "rotated":
                    return new RotatedDimension(addition.Rotation, shape.First.Point, shape.Second.Point,
                        shape.LinePoint.Point, dimText, style);
                case "aligned":
                    return new AlignedDimension(shape.First.Point, shape.Second.Point, shape.LinePoint.Point, dimText, style);
                case "diameter":
                    return new DiametricDimension(shape.ChordPoint.Point, shape.FarChordPoint.Point,
                        addition.LeaderLength, dimText, style);
                case "radius":
                    return new RadialDimension(shape.Center.Point, shape.ChordPoint.Point,
                        addition.LeaderLength, dimText, style);
                default:
                    throw new InvalidOperationException("Unsupported new dimension type: " + shape.Kind);
            }
        }
    }

    public sealed class DimensionAddition
    {
        public DimensionShape Definition { get; set; }
        public double Rotation { get; set; }
        public double LeaderLength { get; set; }
        public string Style { get; set; }
        public string Layer { get; set; }
        public string DisplayText { get; set; }
    }
}
