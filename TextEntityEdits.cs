using System;
using System.Collections.Generic;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace DSHCadReader
{
    internal static class TextEntityEdits
    {
        internal static void AddStyles(Database db, Transaction tr, TextStyleAddition[] additions)
        {
            if (additions == null || additions.Length == 0) return;
            var table = (TextStyleTable)tr.GetObject(db.TextStyleTableId, OpenMode.ForWrite);
            foreach (var edit in additions)
            {
                if (table.Has(edit.Name))
                    throw new InvalidOperationException("Text style already exists: " + edit.Name);
                using (var style = new TextStyleTableRecord { Name = edit.Name, FileName = edit.Font })
                {
                    table.Add(style);
                    tr.AddNewlyCreatedDBObject(style, true);
                }
            }
        }

        internal static void AddTexts(Database db, Transaction tr, ObjectId model, TextAddition[] additions,
            List<string> created)
        {
            if (additions == null || additions.Length == 0) return;
            var owner = (BlockTableRecord)tr.GetObject(model, OpenMode.ForWrite);
            var layers = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForRead);
            var styles = (TextStyleTable)tr.GetObject(db.TextStyleTableId, OpenMode.ForRead);
            foreach (var edit in additions)
            {
                if (edit.Layer != null && !layers.Has(edit.Layer))
                    throw new InvalidOperationException("Text layer not found: " + edit.Layer);
                if (edit.Style != null && !styles.Has(edit.Style))
                    throw new InvalidOperationException("Text style not found: " + edit.Style);
                ObjectId layerId = edit.Layer == null ? db.Clayer : layers[edit.Layer];
                var layer = (LayerTableRecord)tr.GetObject(layerId, OpenMode.ForRead);
                if (layer.IsLocked || layer.IsOff || layer.IsFrozen)
                    throw new InvalidOperationException("Text layer is locked, off or frozen: " + layer.Name);
                using (var text = new DBText())
                {
                    text.SetDatabaseDefaults(db);
                    text.LayerId = layerId;
                    text.TextStyleId = edit.Style == null ? db.Textstyle : styles[edit.Style];
                    text.TextString = edit.Text;
                    text.Height = edit.Height;
                    text.Position = edit.Position.Point;
                    text.Rotation = edit.Rotation;
                    owner.AppendEntity(text);
                    tr.AddNewlyCreatedDBObject(text, true);
                    created.Add(text.Handle.ToString());
                }
            }
        }

        internal static void Move(Entity entity, TextMovement edit)
        {
            string current = entity is DBText text ? text.TextString
                : entity is MText mtext ? mtext.Contents
                : throw new InvalidOperationException("Handle " + edit.Handle + " is not a TEXT or MTEXT.");
            if (!string.Equals(current, edit.ExpectedText, StringComparison.Ordinal))
                throw new InvalidOperationException("TEXT " + edit.Handle + " does not match expected text.");
            entity.UpgradeOpen();
            entity.TransformBy(Matrix3d.Displacement(new Vector3d(edit.Dx, edit.Dy, 0)));
        }

        internal static void ApplyBlockAttributes(Database db, Transaction tr, ObjectId model, BlockAttributeEdit[] edits)
        {
            if (edits == null || edits.Length == 0) return;
            foreach (var edit in edits)
            {
                ObjectId blockId = db.GetObjectId(false, new Handle(Convert.ToInt64(edit.BlockReference, 16)), 0);
                var block = tr.GetObject(blockId, OpenMode.ForRead) as BlockReference;
                if (block == null || block.OwnerId != model)
                    throw new InvalidOperationException("Handle " + edit.BlockReference + " is not an INSERT in model space.");

                AttributeReference matched = null;
                foreach (ObjectId attId in block.AttributeCollection)
                {
                    var att = tr.GetObject(attId, OpenMode.ForRead) as AttributeReference;
                    if (att == null) continue;
                    if (!string.IsNullOrEmpty(edit.Handle) && !string.Equals(att.Handle.ToString(), edit.Handle, StringComparison.OrdinalIgnoreCase))
                        continue;
                    if (!string.Equals(att.Tag, edit.Tag, StringComparison.OrdinalIgnoreCase)) continue;
                    if (matched != null)
                        throw new InvalidOperationException("Multiple attributes with tag " + edit.Tag + " on block " + edit.BlockReference + ". Specify attribute handle.");
                    matched = att;
                }
                if (matched == null)
                    throw new InvalidOperationException("Attribute " + edit.Tag + " not found on block " + edit.BlockReference + ".");
                if (!string.Equals(matched.TextString, edit.ExpectedText, StringComparison.Ordinal))
                    throw new InvalidOperationException("Attribute " + edit.Tag + " on block " + edit.BlockReference + " does not match expected text.");
                matched.UpgradeOpen();
                matched.TextString = edit.NewText;
            }
        }
    }

    public sealed class BlockAttributeEdit
    {
        public string BlockReference { get; set; }
        public string Handle { get; set; }
        public string Tag { get; set; }
        public string ExpectedText { get; set; }
        public string NewText { get; set; }
    }

    public sealed class TextStyleAddition
    {
        public string Name { get; set; }
        public string Font { get; set; }
    }

    public sealed class TextAddition
    {
        public string Text { get; set; }
        public EditPoint Position { get; set; }
        public double Height { get; set; }
        public double Rotation { get; set; }
        public string Style { get; set; }
        public string Layer { get; set; }
    }

    public sealed class TextMovement
    {
        public string Handle { get; set; }
        public string ExpectedText { get; set; }
        public double Dx { get; set; }
        public double Dy { get; set; }
    }
}
