using System;
using System.Collections.Generic;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace DSHCadReader
{
    internal static class HatchBoundary
    {
        private const double NormalTolerance = 1e-8;
        private const double LoopCloseTolerance = 1e-7;
        private const double AnchorTolerance = 1e-6;
        private static readonly HashSet<string> CurveDxfTypes = new HashSet<string>(StringComparer.Ordinal)
        {
            "LINE", "ARC", "CIRCLE", "LWPOLYLINE", "POLYLINE", "SPLINE", "ELLIPSE"
        };

        // A polygon can be changed without approximating curved edges or losing associations.
        internal static List<Point2d[]> Polygons(Hatch hatch)
        {
            var loops = new List<Point2d[]>();
            for (int i = 0; i < hatch.NumberOfLoops; i++)
            {
                if ((hatch.LoopTypeAt(i) & (HatchLoopTypes.Textbox | HatchLoopTypes.NotClosed
                    | HatchLoopTypes.SelfIntersecting | HatchLoopTypes.Duplicate)) != 0) return null;
                var loop = hatch.GetLoopAt(i);
                var vertices = new List<Point2d>();
                if (loop.IsPolyline)
                {
                    foreach (BulgeVertex vertex in loop.Polyline)
                    {
                        if (vertex.Bulge != 0) return null;
                        vertices.Add(vertex.Vertex);
                    }
                }
                else
                {
                    Point2d? previous = null;
                    foreach (Curve2d curve in loop.Curves)
                    {
                        var segment = curve as LineSegment2d;
                        if (segment == null || (previous.HasValue && previous.Value.GetDistanceTo(segment.StartPoint) > LoopCloseTolerance))
                            return null;
                        vertices.Add(segment.StartPoint);
                        previous = segment.EndPoint;
                    }
                    if (!previous.HasValue || vertices.Count == 0 || previous.Value.GetDistanceTo(vertices[0]) > LoopCloseTolerance)
                        return null;
                }
                if (vertices.Count > 1 && vertices[0].GetDistanceTo(vertices[vertices.Count - 1]) <= LoopCloseTolerance)
                    vertices.RemoveAt(vertices.Count - 1);
                if (vertices.Count < 3) return null;
                loops.Add(vertices.ToArray());
            }
            return loops;
        }

        internal static void Apply(Hatch hatch, HatchChange edit)
        {
            if ((hatch.Normal - Vector3d.ZAxis).Length > NormalTolerance)
                throw new InvalidOperationException("HATCH " + edit.Handle + " requires an XY normal.");
            if (hatch.Associative && !edit.Dissociate)
                throw new InvalidOperationException("HATCH " + edit.Handle + " is associative. Set dissociate:true (or dissociateHatches:true) or edit its boundary entities.");
            hatch.UpgradeOpen();
            if (hatch.Associative && edit.Dissociate)
                hatch.Associative = false;
            if (edit.Indices == null)
            {
                hatch.TransformBy(Matrix3d.Displacement(new Vector3d(edit.X, edit.Y, 0)));
                hatch.EvaluateHatch(false);
                return;
            }

            var polygons = Polygons(hatch);
            if (polygons == null || polygons.Count == 0)
                throw new InvalidOperationException("HATCH " + edit.Handle + " requires closed, straight-edged polygon loops for stretching.");
            var selected = new HashSet<int>(edit.Indices);
            var loopTypes = new HatchLoopTypes[polygons.Count];
            for (int i = 0; i < polygons.Count; i++)
                loopTypes[i] = hatch.LoopTypeAt(i) & (HatchLoopTypes.External | HatchLoopTypes.Outermost);
            int index = 0;
            foreach (var vertices in polygons)
            {
                for (int i = 0; i < vertices.Length; i++, index++)
                    if (selected.Contains(index)) vertices[i] = vertices[i] + new Vector2d(edit.X, edit.Y);
            }
            if (selected.Count == 0)
                throw new InvalidOperationException("Invalid hatch vertex index.");
            foreach (int vertex in selected)
                if (vertex < 0 || vertex >= index) throw new InvalidOperationException("Invalid hatch vertex index.");

            RemoveAllLoops(hatch);
            AppendPolylineLoops(hatch, polygons, loopTypes);
            hatch.EvaluateHatch(false);
        }

        internal sealed class AnchorMove
        {
            public Point2d Before;
            public Point2d After;
        }

        internal static bool RefreshAssociated(Hatch hatch, Dictionary<ObjectId, Vector3d?> editedMoves,
            List<AnchorMove> anchorMoves, List<string> autoDissociated)
        {
            if (!hatch.Associative) return false;
            if (!AnalyzeAssociatedMoves(hatch, editedMoves, out bool allEdited, out bool uniform, out Vector3d? uniformDelta))
                return false;
            if ((hatch.Normal - Vector3d.ZAxis).Length > NormalTolerance)
                throw new InvalidOperationException("Associative HATCH " + hatch.Handle + " requires XY normal.");

            if (allEdited && uniform && uniformDelta.HasValue)
            {
                hatch.UpgradeOpen();
                hatch.TransformBy(Matrix3d.Displacement(uniformDelta.Value));
                hatch.EvaluateHatch(false);
                return false;
            }

            var polygons = Polygons(hatch);
            if (polygons == null)
            {
                // Curved (ARC) associative hatch with stretched/partial boundary: let AutoCAD
                // commit the boundary geometry first, then re-evaluate in a post-commit transaction.
                return true;
            }

            CollectLoopBoundaries(hatch, out var boundaries, out var types, out bool hasNonCurveBoundary);
            bool anyVertexMoved = HasMovedPolygonVertex(polygons, anchorMoves);

            hatch.UpgradeOpen();
            if (!anyVertexMoved && hasNonCurveBoundary)
            {
                // Boundary polygons did not move (e.g. only internal centerlines or INSERTs moved):
                // dissociate in-place without rebuilding loops.
                hatch.Associative = false;
                autoDissociated.Add(hatch.Handle.ToString());
                return false;
            }

            RemoveAllLoops(hatch);
            if (!hasNonCurveBoundary)
            {
                try
                {
                    hatch.Associative = true;
                    for (int i = 0; i < boundaries.Count; i++)
                        hatch.AppendLoop(types[i], boundaries[i]);
                    hatch.EvaluateHatch(false);
                    return false;
                }
                catch (Autodesk.AutoCAD.Runtime.Exception)
                {
                    RemoveAllLoops(hatch);
                }
            }

            // Fallback: dissociate and rebuild straight-edged loops with moved boundary vertices.
            hatch.Associative = false;
            var shifted = ApplyAnchorMoves(polygons, anchorMoves);
            AppendPolylineLoops(hatch, shifted, types);
            hatch.EvaluateHatch(false);
            autoDissociated.Add(hatch.Handle.ToString());
            return false;
        }

        private static bool AnalyzeAssociatedMoves(Hatch hatch, Dictionary<ObjectId, Vector3d?> editedMoves,
            out bool allEdited, out bool uniform, out Vector3d? uniformDelta)
        {
            var allIds = hatch.GetAssociatedObjectIds();
            bool affected = false;
            allEdited = allIds.Count > 0;
            uniformDelta = null;
            uniform = true;
            var tolerance = new Tolerance(AnchorTolerance, AnchorTolerance);
            foreach (ObjectId id in allIds)
            {
                if (editedMoves.TryGetValue(id, out Vector3d? delta))
                {
                    affected = true;
                    if (!delta.HasValue) uniform = false;
                    else if (!uniformDelta.HasValue) uniformDelta = delta;
                    else if (!uniformDelta.Value.IsEqualTo(delta.Value, tolerance)) uniform = false;
                }
                else
                {
                    allEdited = false;
                    uniform = false;
                }
            }
            return affected;
        }

        private static void CollectLoopBoundaries(Hatch hatch, out List<ObjectIdCollection> boundaries,
            out List<HatchLoopTypes> types, out bool hasNonCurveBoundary)
        {
            boundaries = new List<ObjectIdCollection>();
            types = new List<HatchLoopTypes>();
            hasNonCurveBoundary = false;
            for (int i = 0; i < hatch.NumberOfLoops; i++)
            {
                var ids = hatch.GetAssociatedObjectIdsAt(i);
                if (ids.Count == 0)
                    throw new InvalidOperationException("Associative HATCH " + hatch.Handle + " has a loop without source entities.");
                foreach (ObjectId bid in ids)
                {
                    if (!CurveDxfTypes.Contains(bid.ObjectClass.DxfName))
                        hasNonCurveBoundary = true;
                }
                boundaries.Add(ids);
                types.Add(hatch.LoopTypeAt(i) & (HatchLoopTypes.External | HatchLoopTypes.Outermost));
            }
        }

        private static bool HasMovedPolygonVertex(List<Point2d[]> polygons, List<AnchorMove> anchorMoves)
        {
            foreach (var poly in polygons)
                foreach (Point2d pt in poly)
                    foreach (var m in anchorMoves)
                        if (pt.GetDistanceTo(m.Before) <= AnchorTolerance && pt.GetDistanceTo(m.After) > AnchorTolerance)
                            return true;
            return false;
        }

        private static List<Point2d[]> ApplyAnchorMoves(List<Point2d[]> polygons, List<AnchorMove> anchorMoves)
        {
            var shifted = new List<Point2d[]>(polygons.Count);
            foreach (var poly in polygons)
            {
                var next = new Point2d[poly.Length];
                for (int i = 0; i < poly.Length; i++)
                {
                    Point2d moved = poly[i];
                    foreach (var m in anchorMoves)
                    {
                        if (poly[i].GetDistanceTo(m.Before) <= AnchorTolerance)
                        {
                            moved = m.After;
                            break;
                        }
                    }
                    next[i] = moved;
                }
                shifted.Add(next);
            }
            return shifted;
        }

        private static void RemoveAllLoops(Hatch hatch)
        {
            for (int i = hatch.NumberOfLoops - 1; i >= 0; i--) hatch.RemoveLoopAt(i);
        }

        private static void AppendPolylineLoops(Hatch hatch, List<Point2d[]> polygons, IList<HatchLoopTypes> loopTypes)
        {
            for (int i = 0; i < polygons.Count; i++)
            {
                var vertices = new Point2dCollection();
                var bulges = new DoubleCollection();
                foreach (Point2d point in polygons[i]) { vertices.Add(point); bulges.Add(0); }
                vertices.Add(polygons[i][0]);
                bulges.Add(0);
                hatch.AppendLoop(loopTypes[i] | HatchLoopTypes.Polyline, vertices, bulges);
            }
        }
    }
}
