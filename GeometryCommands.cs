using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;
using Autodesk.AutoCAD.Runtime;
using AcadApp = Autodesk.AutoCAD.ApplicationServices.Core.Application;

namespace DSHCadReader
{
    public class GeometryCommands
    {
        private const double PlaneTolerance = 1e-8;
        private const double AnchorTolerance = 1e-6;

        [CommandMethod("DSHEDITGEOMETRY")]
        public void EditGeometry()
        {
            var doc = AcadApp.DocumentManager.MdiActiveDocument;
            if (doc == null) return;

            try
            {
                string requestPath = Environment.GetEnvironmentVariable("DSHCAD_GEOMETRY_REQUEST");
                if (string.IsNullOrEmpty(requestPath))
                    throw new InvalidOperationException("A local geometry edit request is required.");

                var request = new JavaScriptSerializer { MaxJsonLength = int.MaxValue }
                    .Deserialize<GeometryEditRequest>(File.ReadAllText(requestPath, Encoding.UTF8));
                if (request == null)
                    throw new InvalidOperationException("Invalid geometry edit request JSON.");
                string output = EditCommands.ValidateEditPaths(doc.Name, request.Source, request.Output);
                var db = doc.Database;
                var created = new List<string>();
                var createdLines = new List<string>();
                var createdGeometry = new List<string>();
                var createdTexts = new List<string>();
                var createdClones = new List<string>();
                var createdExploded = new List<string>();
                var autoDissociatedHatches = new List<string>();
                var automaticallyUpdated = new List<string>();
                bool refreshAssociations = ApplyEdits(db, request, created, createdLines, createdGeometry, createdTexts, createdClones, createdExploded, autoDissociatedHatches, automaticallyUpdated);
                if (refreshAssociations)
                {
                    try { doc.Editor.Command("_.DIMREGEN"); }
                    catch (System.Exception ex) { throw new InvalidOperationException("[DIMREGEN] " + ex.Message, ex); }
                }

                try { db.SaveAs(output, db.OriginalFileVersion); }
                catch (System.Exception ex) { throw new InvalidOperationException("[SaveAs] " + ex.Message, ex); }
                if (created.Count != 0)
                    doc.Editor.WriteMessage("\nDSHEDITGEOMETRY CREATED: " + string.Join(",", created) + "\n");
                if (createdLines.Count != 0)
                    doc.Editor.WriteMessage("\nDSHEDITGEOMETRY CREATED_LINES: " + string.Join(",", createdLines) + "\n");
                if (createdGeometry.Count != 0)
                    doc.Editor.WriteMessage("\nDSHEDITGEOMETRY CREATED_GEOMETRY: " + string.Join(",", createdGeometry) + "\n");
                if (createdTexts.Count != 0)
                    doc.Editor.WriteMessage("\nDSHEDITGEOMETRY CREATED_TEXTS: " + string.Join(",", createdTexts) + "\n");
                if (createdClones.Count != 0)
                    doc.Editor.WriteMessage("\nDSHEDITGEOMETRY CREATED_CLONES: " + string.Join(",", createdClones) + "\n");
                if (createdExploded.Count != 0)
                    doc.Editor.WriteMessage("\nDSHEDITGEOMETRY CREATED_EXPLODED: " + string.Join(",", createdExploded) + "\n");
                if (autoDissociatedHatches.Count != 0)
                    doc.Editor.WriteMessage("\nDSHEDITGEOMETRY AUTO_DISSOCIATED_HATCHES: " + string.Join(",", autoDissociatedHatches) + "\n");
                if (automaticallyUpdated.Count != 0)
                    doc.Editor.WriteMessage("\nDSHEDITGEOMETRY AUTO_DIMENSIONS: " + string.Join(",", automaticallyUpdated) + "\n");
                doc.Editor.WriteMessage("\nDSHEDITGEOMETRY OK\n");
            }
            catch (System.Exception ex)
            {
                doc.Editor.WriteMessage("\nDSHEDITGEOMETRY ERROR: " + ex.Message);
            }
        }

        internal static ObjectId DimensionAssociation(Dimension dimension, Transaction tr)
        {
            if (dimension.ExtensionDictionary.IsNull)
                return ObjectId.Null;
            var dictionary = (DBDictionary)tr.GetObject(dimension.ExtensionDictionary, OpenMode.ForRead);
            return dictionary.Contains("ACAD_DIMASSOC") ? dictionary.GetAt("ACAD_DIMASSOC") : ObjectId.Null;
        }

        internal static IEnumerable<ObjectId> DimensionReactors(Entity entity)
        {
            foreach (ObjectId reactor in entity.GetPersistentReactorIds())
            {
                if (!reactor.IsNull && !reactor.IsErased && reactor.ObjectClass.DxfName == "DIMASSOC")
                    yield return reactor;
            }
        }

        private static bool ApplyEdits(Database db, GeometryEditRequest request, List<string> created,
            List<string> createdLines, List<string> createdGeometry, List<string> createdTexts,
            List<string> createdClones, List<string> createdExploded, List<string> autoDissociatedHatches, List<string> automaticallyUpdated)
        {
            using (var tr = db.TransactionManager.StartTransaction())
            {
                var blocks = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
                ObjectId model = blocks[BlockTableRecord.ModelSpace];
                bool transformedAssociations = DrawingTransform.Apply(db, tr, model, request);
                GeometryCreation.AddLayers(db, tr, request.NewLayers);
                ApplyDrawingSettings(db, tr, model, request);
                var associations = new HashSet<ObjectId>();
                var editedMoves = new Dictionary<ObjectId, Vector3d?>();
                var anchorMoves = new List<HatchBoundary.AnchorMove>();
                var postCommitHatches = new List<ObjectId>();
                var detachedHatchIds = new HashSet<ObjectId>();

                ValidateDimensions(db, tr, model, request.Dimensions, associations);
                ApplyGeometryEdits(db, tr, model, request, associations, editedMoves, anchorMoves, automaticallyUpdated);
                RefreshAssociatedHatches(tr, model, request, editedMoves, anchorMoves, autoDissociatedHatches, postCommitHatches);
                ApplyDimensionUpdates(db, tr, model, request.Dimensions);
                ApplyHatchAndTextOps(db, tr, model, request, createdLines, createdGeometry, createdTexts, createdClones, detachedHatchIds);
                ApplyDeletionAndExplodeOps(db, tr, model, request, detachedHatchIds, createdExploded);

                if (request.NewDimensions != null && request.NewDimensions.Length != 0)
                {
                    var writableModel = (BlockTableRecord)tr.GetObject(model, OpenMode.ForWrite);
                    foreach (var addition in request.NewDimensions)
                        created.Add(DimensionCreation.Append(db, tr, writableModel, addition));
                }
                tr.Commit();
                EvaluatePostCommitHatches(db, postCommitHatches);
                return transformedAssociations || associations.Count != 0;
            }
        }

        private static void ApplyDrawingSettings(Database db, Transaction tr, ObjectId model, GeometryEditRequest request)
        {
            if (request.Ltscale.HasValue)
            {
                if (request.Ltscale.Value <= 0)
                    throw new InvalidOperationException("LTSCALE must be positive.");
                db.Ltscale = request.Ltscale.Value;
            }
            var edit = request.DimStyle;
            if (edit == null) return;
            try
            {
                var dimTable = (DimStyleTable)tr.GetObject(db.DimStyleTableId, OpenMode.ForRead);
                ObjectId styleId;
                DimStyleTableRecord style;
                if (string.IsNullOrEmpty(edit.Name))
                {
                    styleId = db.Dimstyle;
                    style = (DimStyleTableRecord)tr.GetObject(styleId, OpenMode.ForWrite);
                }
                else if (dimTable.Has(edit.Name))
                {
                    styleId = dimTable[edit.Name];
                    style = (DimStyleTableRecord)tr.GetObject(styleId, OpenMode.ForWrite);
                }
                else
                {
                    dimTable.UpgradeOpen();
                    var currentStyle = (DimStyleTableRecord)tr.GetObject(db.Dimstyle, OpenMode.ForRead);
                    style = new DimStyleTableRecord();
                    style.CopyFrom(currentStyle);
                    style.Name = edit.Name;
                    styleId = dimTable.Add(style);
                    tr.AddNewlyCreatedDBObject(style, true);
                    db.Dimstyle = styleId;
                }
                if (edit.TextHeight.HasValue) style.Dimtxt = edit.TextHeight.Value;
                if (edit.ArrowSize.HasValue) style.Dimasz = edit.ArrowSize.Value;
                if (edit.ExtensionOffset.HasValue) style.Dimexo = edit.ExtensionOffset.Value;
                if (edit.ExtensionExtend.HasValue) style.Dimexe = edit.ExtensionExtend.Value;
                if (edit.TextGap.HasValue) style.Dimgap = edit.TextGap.Value;
                if (edit.Decimals.HasValue) style.Dimdec = edit.Decimals.Value;
                if (edit.Scale.HasValue) style.Dimscale = edit.Scale.Value;
                if (edit.TextInsideHorizontal.HasValue) style.Dimtih = edit.TextInsideHorizontal.Value;
                if (edit.TextOutsideHorizontal.HasValue) style.Dimtoh = edit.TextOutsideHorizontal.Value;

                if (styleId == db.Dimstyle)
                    db.SetDimstyleData(style);

                if (edit.ApplyToExisting ?? true)
                {
                    var owner = (BlockTableRecord)tr.GetObject(model, OpenMode.ForRead);
                    foreach (ObjectId id in owner)
                    {
                        if (id.ObjectClass.DxfName != "DIMENSION") continue;
                        var dim = (Dimension)tr.GetObject(id, OpenMode.ForRead);
                        if (dim.DimensionStyle != styleId) continue;
                        double savedLfac = dim.Dimlfac;
                        bool hasCustomLfac = Math.Abs(savedLfac - style.Dimlfac) > 1e-9;
                        dim.UpgradeOpen();
                        dim.SetDimstyleData(style);
                        if (hasCustomLfac) dim.Dimlfac = savedLfac;
                        dim.RecomputeDimensionBlock(true);
                    }
                }
            }
            catch (System.Exception ex)
            {
                throw new InvalidOperationException("[DimStyle] " + ex.Message, ex);
            }
        }

        private static void ValidateDimensions(Database db, Transaction tr, ObjectId model,
            DimensionEdit[] dimensions, HashSet<ObjectId> associations)
        {
            foreach (var edit in dimensions ?? new DimensionEdit[0])
            {
                try
                {
                    var dim = (Dimension)ModelEntity(db, tr, model, edit.Handle, "DIMENSION");
                    if (!WithinTolerance(dim.Measurement, edit.ExpectedMeasurement))
                        throw new InvalidOperationException("Dimension " + edit.Handle + " does not match the expected measurement.");
                    if (edit.DisplayText == null)
                    {
                        if (edit.Translation == null) CheckDimensionText(dim);
                    }
                    else if (edit.DisplayText.Length != 0
                        && (edit.DisplayText.IndexOf("<>", StringComparison.Ordinal) < 0
                            || edit.DisplayText.IndexOf("<>", StringComparison.Ordinal)
                                != edit.DisplayText.LastIndexOf("<>", StringComparison.Ordinal)))
                        throw new InvalidOperationException("Dimension " + edit.Handle + " display text requires one <> measurement placeholder.");
                    ObjectId association = DimensionAssociation(dim, tr);
                    if (edit.Definition == null && edit.Translation == null)
                    {
                        if (association.IsNull && edit.DisplayText == null)
                            throw new InvalidOperationException("Dimension " + edit.Handle + " requires explicit definition points.");
                        if (!association.IsNull) associations.Add(association);
                    }
                    else if (!association.IsNull)
                    {
                        throw new InvalidOperationException("Dimension " + edit.Handle + " is associative. Omit explicit definition points or translation.");
                    }
                }
                catch (System.Exception ex)
                {
                    throw new InvalidOperationException("[DimensionCheck " + edit.Handle + "] " + ex.Message, ex);
                }
            }
        }

        private static void ApplyGeometryEdits(Database db, Transaction tr, ObjectId model, GeometryEditRequest request,
            HashSet<ObjectId> associations, Dictionary<ObjectId, Vector3d?> editedMoves,
            List<HatchBoundary.AnchorMove> anchorMoves, List<string> automaticallyUpdated)
        {
            Dictionary<ObjectId, Dimension> nativeDimensions = null;
            foreach (var edit in request.Geometry ?? new GeometryEdit[0])
            {
                try
                {
                    ObjectId owner = model;
                    if (!string.IsNullOrEmpty(edit.BlockReference))
                    {
                        var definition = GetBlockScope(db, tr, model, edit.BlockReference, out ObjectId reference);
                        if (!IsSingleReference(definition.GetBlockReferenceIds(false, true), reference))
                        {
                            if (!edit.CloneBlockOnEdit)
                                throw new InvalidOperationException("Block " + edit.BlockReference + " is shared by multiple references.");
                            definition = CloneBlockDefinition(db, tr, definition, reference);
                        }
                        owner = definition.ObjectId;
                    }
                    var entity = ScopedEntity(db, tr, owner, edit.Handle, edit.Type);
                    foreach (ObjectId reactor in DimensionReactors(entity))
                    {
                        if (owner == model && associations.Contains(reactor)) continue;
                        if (owner != model || !request.AutoLinkedDimensions)
                            throw new InvalidOperationException("Geometry " + edit.Handle + " has an unlisted associative dimension.");
                        if (nativeDimensions == null)
                            nativeDimensions = GetModelDimensionAssociations(tr, model);
                        if (!nativeDimensions.TryGetValue(reactor, out Dimension dimension))
                            throw new InvalidOperationException("Geometry " + edit.Handle + " has an association outside model space.");
                        CheckDimensionText(dimension);
                        associations.Add(reactor);
                        automaticallyUpdated.Add(dimension.Handle.ToString());
                    }
                    entity = (Entity)tr.GetObject(entity.ObjectId, OpenMode.ForWrite);
                    Vector3d? uniformDelta = ComputeUniformDelta(entity, edit.After);
                    if (owner == model) CollectAnchorMoves(entity, edit.After, anchorMoves);
                    ApplyGeometry(entity, edit.After);
                    if (owner == model) editedMoves[entity.ObjectId] = uniformDelta;
                }
                catch (System.Exception ex)
                {
                    throw new InvalidOperationException("[GeometryEdit " + edit.Type + " " + edit.Handle + "] " + ex.Message, ex);
                }
            }
        }

        private static void RefreshAssociatedHatches(Transaction tr, ObjectId model, GeometryEditRequest request,
            Dictionary<ObjectId, Vector3d?> editedMoves, List<HatchBoundary.AnchorMove> anchorMoves,
            List<string> autoDissociatedHatches, List<ObjectId> postCommitHatches)
        {
            if (editedMoves.Count == 0) return;
            var skippedHatches = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string handle in request.DeleteHatches ?? new string[0]) skippedHatches.Add(handle);
            foreach (string handle in request.DetachHatches ?? new string[0]) skippedHatches.Add(handle);
            foreach (var h in request.Hatches ?? new HatchChange[0])
                if (h.Dissociate) skippedHatches.Add(h.Handle);
            var owner = (BlockTableRecord)tr.GetObject(model, OpenMode.ForRead);
            foreach (ObjectId id in owner)
            {
                if (id.ObjectClass.DxfName != "HATCH") continue;
                var hatch = (Hatch)tr.GetObject(id, OpenMode.ForRead);
                if (skippedHatches.Contains(hatch.Handle.ToString())) continue;
                try
                {
                    if (HatchBoundary.RefreshAssociated(hatch, editedMoves, anchorMoves, autoDissociatedHatches))
                        postCommitHatches.Add(id);
                }
                catch (System.Exception ex)
                {
                    throw new InvalidOperationException("[RefreshAssociatedHatch " + hatch.Handle + "] " + ex.Message, ex);
                }
            }
        }

        private static void ApplyDimensionUpdates(Database db, Transaction tr, ObjectId model, DimensionEdit[] dimensions)
        {
            foreach (var edit in dimensions ?? new DimensionEdit[0])
            {
                if (edit.Definition == null && edit.Translation == null && edit.DisplayText == null) continue;
                try
                {
                    var entity = ModelEntity(db, tr, model, edit.Handle, "DIMENSION");
                    var dim = (Dimension)tr.GetObject(entity.ObjectId, OpenMode.ForWrite);
                    if (edit.Translation != null)
                        dim.TransformBy(Matrix3d.Displacement(new Vector3d(edit.Translation.X, edit.Translation.Y, edit.Translation.Z)));
                    else if (edit.Definition != null)
                        ApplyDimensionDefinition(dim, edit.Definition);
                    if (edit.DisplayText != null) dim.DimensionText = edit.DisplayText;
                    dim.RecomputeDimensionBlock(true);
                }
                catch (System.Exception ex)
                {
                    throw new InvalidOperationException("[DimensionUpdate " + edit.Handle + "] " + ex.Message, ex);
                }
            }
        }

        private static void ApplyHatchAndTextOps(Database db, Transaction tr, ObjectId model, GeometryEditRequest request,
            List<string> createdLines, List<string> createdGeometry, List<string> createdTexts,
            List<string> createdClones, HashSet<ObjectId> detachedHatchIds)
        {
            foreach (var edit in request.Hatches ?? new HatchChange[0])
            {
                try
                {
                    var hatch = (Hatch)ModelEntity(db, tr, model, edit.Handle, "HATCH");
                    HatchBoundary.Apply(hatch, edit);
                    if (edit.Dissociate) detachedHatchIds.Add(hatch.ObjectId);
                }
                catch (System.Exception ex)
                {
                    throw new InvalidOperationException("[HatchApply " + edit.Handle + "] " + ex.Message, ex);
                }
            }
            GeometryCreation.AddEntities(db, tr, model, request.NewLines, createdLines);
            GeometryCreation.AddEntities(db, tr, model, request.NewGeometry, createdGeometry);
            if (request.Text != null)
                foreach (var edit in request.Text)
                    EditCommands.ApplyText(db, tr, model, edit);
            TextEntityEdits.ApplyBlockAttributes(db, tr, model, request.BlockAttributes);
            TextEntityEdits.AddStyles(db, tr, request.NewTextStyles);
            TextEntityEdits.AddTexts(db, tr, model, request.NewTexts, createdTexts);
            if (request.TextMoves != null)
                foreach (var edit in request.TextMoves)
                    TextEntityEdits.Move(ModelTextEntity(db, tr, model, edit.Handle), edit);
            if (request.EntityMoves != null)
                foreach (var edit in request.EntityMoves)
                    MoveModelEntity(db, tr, model, edit);
            if (request.Clones != null)
                CloneEntities(db, tr, model, request.Clones, createdClones);
        }

        private static void ApplyDeletionAndExplodeOps(Database db, Transaction tr, ObjectId model, GeometryEditRequest request,
            HashSet<ObjectId> detachedHatchIds, List<string> createdExploded)
        {
            foreach (string handle in request.DetachHatches ?? new string[0])
            {
                try
                {
                    var hatch = (Hatch)ModelEntity(db, tr, model, handle, "HATCH");
                    hatch.UpgradeOpen();
                    hatch.Associative = false;
                    detachedHatchIds.Add(hatch.ObjectId);
                }
                catch (System.Exception ex)
                {
                    throw new InvalidOperationException("[DetachHatch " + handle + "] " + ex.Message, ex);
                }
            }
            foreach (string handle in request.DeleteHatches ?? new string[0])
            {
                try
                {
                    var hatch = (Hatch)ModelEntity(db, tr, model, handle, "HATCH");
                    hatch.UpgradeOpen();
                    hatch.Erase();
                    detachedHatchIds.Add(hatch.ObjectId);
                }
                catch (System.Exception ex)
                {
                    throw new InvalidOperationException("[DeleteHatch " + handle + "] " + ex.Message, ex);
                }
            }
            if (request.DeleteLines != null)
                foreach (var edit in request.DeleteLines)
                    DeleteLine(db, tr, model, edit, detachedHatchIds);
            if (request.DeleteEntities != null)
                foreach (string handle in request.DeleteEntities)
                    DeleteModelEntity(db, tr, model, handle, detachedHatchIds);
            if (request.ExplodeEntities != null)
                foreach (string handle in request.ExplodeEntities)
                    ExplodeModelEntity(db, tr, model, handle, detachedHatchIds, createdExploded);
        }

        private static void EvaluatePostCommitHatches(Database db, List<ObjectId> postCommitHatches)
        {
            if (postCommitHatches.Count == 0) return;
            using (var tr2 = db.TransactionManager.StartTransaction())
            {
                foreach (ObjectId id in postCommitHatches)
                {
                    var hatch = (Hatch)tr2.GetObject(id, OpenMode.ForWrite);
                    try { hatch.EvaluateHatch(true); }
                    catch (System.Exception ex)
                    {
                        throw new InvalidOperationException("[PostCommitHatch " + hatch.Handle + "] " + ex.Message
                            + " (Use hatches with dissociate:true or deleteHatches to handle this hatch explicitly.)", ex);
                    }
                }
                tr2.Commit();
            }
        }

        private static Entity RequireModelEntity(Database db, Transaction tr, ObjectId model, string handle, out ObjectId id)
        {
            id = db.GetObjectId(false, new Handle(Convert.ToInt64(handle, 16)), 0);
            var entity = tr.GetObject(id, OpenMode.ForRead) as Entity;
            if (entity == null || entity.OwnerId != model)
                throw new InvalidOperationException("Handle " + handle + " is not an entity in model space.");
            return entity;
        }

        private static void EnsureNoActiveReactors(Entity entity, string dxfName, string handle, HashSet<ObjectId> detachedHatchIds)
        {
            foreach (ObjectId reactor in entity.GetPersistentReactorIds())
                if (!reactor.IsNull && !reactor.IsErased && !detachedHatchIds.Contains(reactor))
                    throw new InvalidOperationException(dxfName + " " + handle + " is referenced by another object.");
        }

        private static void DeleteModelEntity(Database db, Transaction tr, ObjectId model, string handle, HashSet<ObjectId> detachedHatchIds)
        {
            try
            {
                var entity = RequireModelEntity(db, tr, model, handle, out ObjectId id);
                EnsureNoActiveReactors(entity, id.ObjectClass.DxfName, handle, detachedHatchIds);
                entity.UpgradeOpen();
                entity.Erase();
            }
            catch (System.Exception ex)
            {
                throw new InvalidOperationException("[DeleteEntity " + handle + "] " + ex.Message, ex);
            }
        }

        private static void ExplodeModelEntity(Database db, Transaction tr, ObjectId model, string handle,
            HashSet<ObjectId> detachedHatchIds, List<string> createdExploded)
        {
            try
            {
                var entity = RequireModelEntity(db, tr, model, handle, out ObjectId id);
                EnsureNoActiveReactors(entity, id.ObjectClass.DxfName, handle, detachedHatchIds);
                var exploded = new DBObjectCollection();
                entity.Explode(exploded);
                var owner = (BlockTableRecord)tr.GetObject(model, OpenMode.ForWrite);
                foreach (DBObject obj in exploded)
                {
                    if (obj is Entity part)
                    {
                        owner.AppendEntity(part);
                        tr.AddNewlyCreatedDBObject(part, true);
                        createdExploded.Add(part.Handle.ToString());
                    }
                    else
                    {
                        obj.Dispose();
                    }
                }
                entity.UpgradeOpen();
                entity.Erase();
            }
            catch (System.Exception ex)
            {
                throw new InvalidOperationException("[ExplodeEntity " + handle + "] " + ex.Message, ex);
            }
        }

        private static void DeleteLine(Database db, Transaction tr, ObjectId model, LineDeletion edit, HashSet<ObjectId> detachedHatchIds)
        {
            var line = (Line)ModelEntity(db, tr, model, edit.Handle, "LINE");
            bool forward = line.StartPoint.DistanceTo(edit.Start.Point) <= PlaneTolerance
                && line.EndPoint.DistanceTo(edit.End.Point) <= PlaneTolerance;
            bool reversed = line.StartPoint.DistanceTo(edit.End.Point) <= PlaneTolerance
                && line.EndPoint.DistanceTo(edit.Start.Point) <= PlaneTolerance;
            if (!forward && !reversed)
                throw new InvalidOperationException("LINE " + edit.Handle + " does not match its expected endpoints.");
            EnsureNoActiveReactors(line, "LINE", edit.Handle, detachedHatchIds);
            line.UpgradeOpen();
            line.Erase();
        }

        private static Dictionary<ObjectId, Dimension> GetModelDimensionAssociations(Transaction tr, ObjectId model)
        {
            var record = (BlockTableRecord)tr.GetObject(model, OpenMode.ForRead);
            var dimensions = new Dictionary<ObjectId, Dimension>();
            foreach (ObjectId id in record)
            {
                if (id.ObjectClass.DxfName != "DIMENSION") continue;
                var dimension = (Dimension)tr.GetObject(id, OpenMode.ForRead);
                var association = DimensionAssociation(dimension, tr);
                if (!association.IsNull) dimensions.Add(association, dimension);
            }
            return dimensions;
        }

        private static void CheckDimensionText(Dimension dimension)
        {
            if (!string.IsNullOrEmpty(dimension.DimensionText) && !dimension.DimensionText.Contains("<>"))
                throw new InvalidOperationException("Dimension " + dimension.Handle + " has fixed or suppressed display text.");
        }

        private static void MoveModelEntity(Database db, Transaction tr, ObjectId model, EntityMovement edit)
        {
            ObjectId id = db.GetObjectId(false, new Handle(Convert.ToInt64(edit.Handle, 16)), 0);
            var entity = tr.GetObject(id, OpenMode.ForRead) as Entity;
            if (entity == null || entity.OwnerId != model || id.ObjectClass.DxfName != edit.Type)
                throw new InvalidOperationException("Handle " + edit.Handle + " is not a " + edit.Type + " in model space.");
            entity.UpgradeOpen();
            entity.TransformBy(Matrix3d.Displacement(new Vector3d(edit.Dx, edit.Dy, 0)));
        }

        private static Entity ModelTextEntity(Database db, Transaction tr, ObjectId model, string handle)
        {
            ObjectId id = db.GetObjectId(false, new Handle(Convert.ToInt64(handle, 16)), 0);
            var entity = tr.GetObject(id, OpenMode.ForRead) as Entity;
            string dxfName = id.ObjectClass.DxfName;
            if (entity == null || entity.OwnerId != model || (dxfName != "TEXT" && dxfName != "MTEXT"))
                throw new InvalidOperationException("Handle " + handle + " is not a TEXT or MTEXT in model space.");
            return entity;
        }

        private static BlockTableRecord CloneBlockDefinition(Database db, Transaction tr, BlockTableRecord source, ObjectId referenceId)
        {
            var bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForWrite);
            string suffix = "_edit_" + Guid.NewGuid().ToString("N").Substring(0, 6);
            string newName = source.Name + suffix;
            using (var cloneDef = new BlockTableRecord { Name = newName, Origin = source.Origin })
            {
                ObjectId cloneId = bt.Add(cloneDef);
                tr.AddNewlyCreatedDBObject(cloneDef, true);
                var ids = new ObjectIdCollection();
                foreach (ObjectId id in source) ids.Add(id);
                var mapping = new IdMapping();
                db.DeepCloneObjects(ids, cloneId, mapping, false);
                var blockRef = (BlockReference)tr.GetObject(referenceId, OpenMode.ForWrite);
                blockRef.BlockTableRecord = cloneId;
                return cloneDef;
            }
        }

        private static void CloneEntities(Database db, Transaction tr, ObjectId model, EntityClone[] clones, List<string> createdClones)
        {
            var owner = (BlockTableRecord)tr.GetObject(model, OpenMode.ForWrite);
            foreach (var op in clones)
            {
                var matrix = Matrix3d.Displacement(new Vector3d(op.Dx, op.Dy, 0));
                if (op.MirrorLine != null)
                {
                    matrix = Matrix3d.Mirroring(new Line3d(op.MirrorLine.Start.Point, op.MirrorLine.End.Point)) * matrix;
                }
                if (Math.Abs(op.Rotation) > PlaneTolerance)
                {
                    Point3d origin = op.BasePoint != null ? op.BasePoint.Point : Point3d.Origin;
                    matrix = Matrix3d.Rotation(op.Rotation, Vector3d.ZAxis, origin) * matrix;
                }
                foreach (string handle in op.Handles)
                {
                    ObjectId id = db.GetObjectId(false, new Handle(Convert.ToInt64(handle, 16)), 0);
                    var source = tr.GetObject(id, OpenMode.ForRead) as Entity;
                    if (source == null || source.OwnerId != model)
                        throw new InvalidOperationException("Clone target " + handle + " is not in model space.");
                    using (var copy = (Entity)source.Clone())
                    {
                        copy.TransformBy(matrix);
                        owner.AppendEntity(copy);
                        tr.AddNewlyCreatedDBObject(copy, true);
                        createdClones.Add(copy.Handle.ToString());
                    }
                }
            }
        }

        private static Entity ModelEntity(Database db, Transaction tr, ObjectId model, string handle, string type)
        {
            return ScopedEntity(db, tr, model, handle, type);
        }

        private static Entity ScopedEntity(Database db, Transaction tr, ObjectId owner, string handle, string type)
        {
            ObjectId id = db.GetObjectId(false, new Handle(Convert.ToInt64(handle, 16)), 0);
            var entity = tr.GetObject(id, OpenMode.ForRead) as Entity;
            if (entity == null || entity.OwnerId != owner || id.ObjectClass.DxfName != type)
                throw new InvalidOperationException("Handle " + handle + " is not a " + type + " in the requested scope.");
            return entity;
        }

        internal static BlockTableRecord GetBlockScope(Database db, Transaction tr, ObjectId model, string handle,
            out ObjectId referenceId)
        {
            var reference = (BlockReference)ModelEntity(db, tr, model, handle, "INSERT");
            var definition = (BlockTableRecord)tr.GetObject(reference.BlockTableRecord, OpenMode.ForRead);
            if (reference.IsDynamicBlock || definition.IsAnonymous || definition.IsDynamicBlock
                || definition.IsFromExternalReference || definition.IsFromOverlayReference)
                throw new InvalidOperationException("Block " + handle + " is not a local static block.");
            referenceId = reference.ObjectId;
            return definition;
        }

        internal static bool IsSingleReference(ObjectIdCollection references, ObjectId expected)
        {
            return references.Count == 1 && references[0] == expected;
        }

        private static void CollectAnchorMoves(Entity entity, GeometryShape after, List<HatchBoundary.AnchorMove> moves)
        {
            if (entity is Line line)
            {
                moves.Add(new HatchBoundary.AnchorMove { Before = new Point2d(line.StartPoint.X, line.StartPoint.Y), After = new Point2d(after.Start.X, after.Start.Y) });
                moves.Add(new HatchBoundary.AnchorMove { Before = new Point2d(line.EndPoint.X, line.EndPoint.Y), After = new Point2d(after.End.X, after.End.Y) });
            }
            else if (entity is Polyline poly && after.Vertices != null && poly.NumberOfVertices == after.Vertices.Length)
            {
                for (int i = 0; i < poly.NumberOfVertices; i++)
                {
                    var p = poly.GetPoint3dAt(i);
                    moves.Add(new HatchBoundary.AnchorMove { Before = new Point2d(p.X, p.Y), After = new Point2d(after.Vertices[i].X, after.Vertices[i].Y) });
                }
            }
        }

        private static Vector3d? ComputeUniformDelta(Entity entity, GeometryShape after)
        {
            var tolerance = new Tolerance(AnchorTolerance, AnchorTolerance);
            if (entity is Line line)
            {
                var d1 = after.Start.Point - line.StartPoint;
                var d2 = after.End.Point - line.EndPoint;
                return d1.IsEqualTo(d2, tolerance) ? (Vector3d?)d1 : null;
            }
            if (entity is Circle circle)
            {
                return Math.Abs(circle.Radius - after.Radius) <= AnchorTolerance ? (Vector3d?)(after.Center.Point - circle.Center) : null;
            }
            if (entity is Arc arc)
            {
                if (Math.Abs(arc.Radius - after.Radius) > AnchorTolerance
                    || Math.Abs(arc.StartAngle - after.StartAngle) > AnchorTolerance
                    || Math.Abs(arc.EndAngle - after.EndAngle) > AnchorTolerance) return null;
                return after.Center.Point - arc.Center;
            }
            if (entity is Polyline poly && after.Vertices != null && poly.NumberOfVertices == after.Vertices.Length)
            {
                Vector3d? first = null;
                for (int i = 0; i < poly.NumberOfVertices; i++)
                {
                    var d = after.Vertices[i].Point - poly.GetPoint3dAt(i);
                    if (!first.HasValue) first = d;
                    else if (!first.Value.IsEqualTo(d, tolerance)) return null;
                }
                return first;
            }
            return null;
        }

        private static void ApplyGeometry(Entity entity, GeometryShape shape)
        {
            if (entity is Line line)
            {
                Point3d start = shape.Start.Point;
                Point3d end = shape.End.Point;
                if (Math.Abs(line.StartPoint.Z - line.EndPoint.Z) > PlaneTolerance
                    || Math.Abs(start.Z - line.StartPoint.Z) > PlaneTolerance
                    || Math.Abs(end.Z - line.EndPoint.Z) > PlaneTolerance
                    || start.DistanceTo(end) <= PlaneTolerance)
                    throw new InvalidOperationException("LINE must remain nonzero and in its original XY plane.");
                line.StartPoint = start;
                line.EndPoint = end;
            }
            else if (entity is Circle circle)
            {
                CheckPlane(circle.Center, shape.Center.Point, circle.Normal);
                circle.Center = shape.Center.Point;
                circle.Radius = shape.Radius;
            }
            else if (entity is Arc arc)
            {
                CheckPlane(arc.Center, shape.Center.Point, arc.Normal);
                arc.Center = shape.Center.Point;
                arc.Radius = shape.Radius;
                arc.StartAngle = shape.StartAngle;
                arc.EndAngle = shape.EndAngle;
            }
            else if (entity is Polyline polyline)
            {
                if (polyline.NumberOfVertices != shape.Vertices.Length)
                    throw new InvalidOperationException("LWPOLYLINE vertex count must stay unchanged.");
                var worldToPlane = Matrix3d.WorldToPlane(polyline.Normal);
                for (int index = 0; index < polyline.NumberOfVertices; index++)
                {
                    var vertex = shape.Vertices[index];
                    Point3d local = vertex.Point.TransformBy(worldToPlane);
                    if (Math.Abs(local.Z - polyline.Elevation) > PlaneTolerance)
                        throw new InvalidOperationException("LWPOLYLINE vertex is outside the original plane.");
                    polyline.SetPointAt(index, new Point2d(local.X, local.Y));
                    polyline.SetBulgeAt(index, vertex.Bulge);
                }
                polyline.Closed = shape.Closed;
            }
            else
            {
                throw new InvalidOperationException("Unsupported geometry type.");
            }
        }

        private static void CheckPlane(Point3d before, Point3d after, Vector3d normal)
        {
            if (Math.Abs((after - before).DotProduct(normal)) > PlaneTolerance)
                throw new InvalidOperationException("Center is outside the original plane.");
        }

        private static bool WithinTolerance(double actual, double expected)
        {
            return Math.Abs(actual - expected) <= Math.Max(1e-8, Math.Abs(expected) * 1e-12);
        }

        private static void ApplyDimensionDefinition(Dimension dim, DimensionShape shape)
        {
            if (dim is RotatedDimension rotated && shape.Kind == "rotated")
            {
                rotated.XLine1Point = shape.First.Point;
                rotated.XLine2Point = shape.Second.Point;
                rotated.DimLinePoint = shape.LinePoint.Point;
            }
            else if (dim is AlignedDimension aligned && shape.Kind == "aligned")
            {
                aligned.XLine1Point = shape.First.Point;
                aligned.XLine2Point = shape.Second.Point;
                aligned.DimLinePoint = shape.LinePoint.Point;
            }
            else if (dim is DiametricDimension diameter && shape.Kind == "diameter")
            {
                diameter.ChordPoint = shape.ChordPoint.Point;
                diameter.FarChordPoint = shape.FarChordPoint.Point;
            }
            else if (dim is RadialDimension radius && shape.Kind == "radius")
            {
                radius.Center = shape.Center.Point;
                radius.ChordPoint = shape.ChordPoint.Point;
            }
            else
            {
                throw new InvalidOperationException("Unsupported or mismatched dimension definition.");
            }
        }
    }
}
