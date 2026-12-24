using Autodesk.AutoCAD.Geometry;

namespace DSHCadReader
{
    public sealed class GeometryEditRequest
    {
        public string Source { get; set; }
        public string Output { get; set; }
        public ModelScale ModelScale { get; set; }
        public DimensionOverride[] DimensionOverrides { get; set; }
        public GeometryEdit[] Geometry { get; set; }
        public DimensionEdit[] Dimensions { get; set; }
        public DimensionAddition[] NewDimensions { get; set; }
        public TextChange[] Text { get; set; }
        public HatchChange[] Hatches { get; set; }
        public GeometryAddition[] NewLines { get; set; }
        public GeometryAddition[] NewGeometry { get; set; }
        public LayerAddition[] NewLayers { get; set; }
        public LineDeletion[] DeleteLines { get; set; }
        public string[] DeleteEntities { get; set; }
        public string[] ExplodeEntities { get; set; }
        public string[] DeleteHatches { get; set; }
        public string[] DetachHatches { get; set; }
        public TextStyleAddition[] NewTextStyles { get; set; }
        public TextAddition[] NewTexts { get; set; }
        public TextMovement[] TextMoves { get; set; }
        public EntityMovement[] EntityMoves { get; set; }
        public BlockAttributeEdit[] BlockAttributes { get; set; }
        public EntityClone[] Clones { get; set; }
        public DimStyleEdit DimStyle { get; set; }
        public double? Ltscale { get; set; }
        public bool AutoLinkedDimensions { get; set; }
    }

    public sealed class DimStyleEdit
    {
        public string Name { get; set; }
        public double? TextHeight { get; set; }
        public double? ArrowSize { get; set; }
        public double? ExtensionOffset { get; set; }
        public double? ExtensionExtend { get; set; }
        public double? TextGap { get; set; }
        public int? Decimals { get; set; }
        public double? Scale { get; set; }
        public bool? TextInsideHorizontal { get; set; }
        public bool? TextOutsideHorizontal { get; set; }
        public bool? ApplyToExisting { get; set; }
    }

    public sealed class EntityMovement
    {
        public string Handle { get; set; }
        public string Type { get; set; }
        public double Dx { get; set; }
        public double Dy { get; set; }
    }

    public sealed class EntityClone
    {
        public string[] Handles { get; set; }
        public double Dx { get; set; }
        public double Dy { get; set; }
        public double Rotation { get; set; }
        public EditPoint BasePoint { get; set; }
        public CloneMirrorLine MirrorLine { get; set; }
    }

    public sealed class CloneMirrorLine
    {
        public EditPoint Start { get; set; }
        public EditPoint End { get; set; }
    }

    public sealed class HatchChange
    {
        public string Handle { get; set; }
        public double X { get; set; }
        public double Y { get; set; }
        public int[] Indices { get; set; }
        public bool Dissociate { get; set; }
    }

    public sealed class LineDeletion
    {
        public string Handle { get; set; }
        public EditPoint Start { get; set; }
        public EditPoint End { get; set; }
    }

    public sealed class GeometryEdit
    {
        public string Handle { get; set; }
        public string Type { get; set; }
        public string BlockReference { get; set; }
        public bool CloneBlockOnEdit { get; set; }
        public GeometryShape After { get; set; }
    }

    public sealed class DimensionEdit
    {
        public string Handle { get; set; }
        public double ExpectedMeasurement { get; set; }
        public DimensionShape Definition { get; set; }
        public EditPoint Translation { get; set; }
        public string DisplayText { get; set; }
    }

    public class GeometryShape
    {
        public EditPoint Start { get; set; }
        public EditPoint End { get; set; }
        public EditPoint Center { get; set; }
        public double Radius { get; set; }
        public double StartAngle { get; set; }
        public double EndAngle { get; set; }
        public bool Closed { get; set; }
        public EditPoint[] Vertices { get; set; }
    }

    public sealed class DimensionShape
    {
        public string Kind { get; set; }
        public EditPoint First { get; set; }
        public EditPoint Second { get; set; }
        public EditPoint LinePoint { get; set; }
        public EditPoint Center { get; set; }
        public EditPoint ChordPoint { get; set; }
        public EditPoint FarChordPoint { get; set; }
    }

    public sealed class EditPoint
    {
        public double X { get; set; }
        public double Y { get; set; }
        public double Z { get; set; }
        public double Bulge { get; set; }
        internal Point3d Point => new Point3d(X, Y, Z);
    }
}
