package layouts

import (
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
)

var (
	ErrNotFound = errors.New("layout not found")
	ErrConflict = errors.New("layout revision conflict")
	// ErrIDInUse reports a new Layout whose ID already names another one.
	ErrIDInUse = errors.New("layout ID is in use")
	ErrInUse   = errors.New("layout is in use")
	// ErrTemplate refuses the publication of a template.
	ErrTemplate = errors.New("layout is a template")
)

type Layout struct {
	ID                    uuid.UUID    `json:"id"`
	Name                  string       `json:"name"`
	Description           string       `json:"description"`
	Orientation           string       `json:"orientation"`
	CanvasWidth           int          `json:"canvasWidth"`
	CanvasHeight          int          `json:"canvasHeight"`
	IsTemplate            bool         `json:"isTemplate"`
	Draft                 Document     `json:"draft"`
	DraftRevision         int64        `json:"draftRevision"`
	PublishedRevisionID   *uuid.UUID   `json:"publishedRevisionId,omitempty"`
	PublishedRevision     *int64       `json:"publishedRevision,omitempty"`
	PublishedAt           *time.Time   `json:"publishedAt,omitempty"`
	HasUnpublishedChanges bool         `json:"hasUnpublishedChanges"`
	CreatedAt             time.Time    `json:"createdAt"`
	UpdatedAt             time.Time    `json:"updatedAt"`
	PreviewImageURL       string       `json:"previewImageUrl,omitempty"`
	PreviewCaptureVersion *int         `json:"previewCaptureVersion,omitempty"`
	Dependencies          []Dependency `json:"dependencies"`
	Usage                 Usage        `json:"usage"`
}

type Usage struct {
	Screens   []UsageItem `json:"screens"`
	Schedules []UsageItem `json:"schedules"`
	Campaigns []UsageItem `json:"campaigns"`
	// LinkedFrom names the Layouts with an action that opens this Layout.
	LinkedFrom []UsageItem `json:"linkedFrom"`
	// StartPageOf names the Playlists whose first touch opens this Layout.
	StartPageOf []UsageItem `json:"startPageOf"`
}
type UsageItem struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

type Summary struct {
	ID                    uuid.UUID  `json:"id"`
	Name                  string     `json:"name"`
	Description           string     `json:"description"`
	Orientation           string     `json:"orientation"`
	CanvasWidth           int        `json:"canvasWidth"`
	CanvasHeight          int        `json:"canvasHeight"`
	IsTemplate            bool       `json:"isTemplate"`
	DraftRevision         int64      `json:"draftRevision"`
	PublishedRevision     *int64     `json:"publishedRevision,omitempty"`
	PublishedAt           *time.Time `json:"publishedAt,omitempty"`
	HasUnpublishedChanges bool       `json:"hasUnpublishedChanges"`
	CreatedAt             time.Time  `json:"createdAt"`
	UpdatedAt             time.Time  `json:"updatedAt"`
	PreviewImageURL       string     `json:"previewImageUrl,omitempty"`
	PreviewCaptureVersion *int       `json:"previewCaptureVersion,omitempty"`
	// Interactive reports that visitors can open a page from the published
	// revision, or use a Widget in it.
	Interactive bool `json:"interactive,omitempty"`
	// RecordDataSourceID is set when the draft is a details page.
	RecordDataSourceID *uuid.UUID `json:"recordDataSourceId,omitempty"`
	// PublishedDetailsPage reports that the published revision is a details
	// page, so it cannot play by itself. The draft can differ.
	PublishedDetailsPage bool `json:"publishedDetailsPage,omitempty"`
}

type PreviewImage struct {
	Data        []byte
	ContentType string
	Width       int
	Height      int
	UpdatedAt   time.Time
}

type ListResult struct {
	Items    []Summary `json:"items"`
	Total    int       `json:"total"`
	Page     int       `json:"page"`
	PageSize int       `json:"pageSize"`
}

type Revision struct {
	ID             uuid.UUID  `json:"id"`
	LayoutID       uuid.UUID  `json:"layoutId"`
	Revision       int64      `json:"revision"`
	Document       Document   `json:"document"`
	DocumentSHA256 string     `json:"documentSha256"`
	PublishedBy    *uuid.UUID `json:"publishedBy,omitempty"`
	// PublishedByName is empty when the account no longer exists.
	PublishedByName string    `json:"publishedByName,omitempty"`
	PublishedAt     time.Time `json:"publishedAt"`
}

type RevisionList struct {
	Items    []Revision `json:"items"`
	Total    int        `json:"total"`
	Page     int        `json:"page"`
	PageSize int        `json:"pageSize"`
}

type Document struct {
	SchemaVersion int                  `json:"schemaVersion"`
	Canvas        Canvas               `json:"canvas"`
	Placements    []Placement          `json:"placements"`
	Interaction   *DocumentInteraction `json:"interaction,omitempty"`
}

type Canvas struct {
	Width               int        `json:"width"`
	Height              int        `json:"height"`
	Orientation         string     `json:"orientation"`
	BackgroundColor     string     `json:"backgroundColor"`
	BackgroundAssetID   *uuid.UUID `json:"backgroundAssetId,omitempty"`
	BackgroundVariantID *uuid.UUID `json:"backgroundVariantId,omitempty"`
	// BackgroundGradient blends BackgroundColor into a second color.
	BackgroundGradient *Gradient `json:"backgroundGradient,omitempty"`
	SafeAreaPercent    float64   `json:"safeAreaPercent"`
}

type Placement struct {
	ID         uuid.UUID       `json:"id"`
	Type       string          `json:"type"`
	Name       string          `json:"name"`
	X          float64         `json:"x"`
	Y          float64         `json:"y"`
	Width      float64         `json:"width"`
	Height     float64         `json:"height"`
	Layer      int             `json:"layer"`
	Opacity    float64         `json:"opacity"`
	Visible    bool            `json:"visible"`
	Locked     bool            `json:"locked"`
	GroupID    *uuid.UUID      `json:"groupId,omitempty"`
	WidgetID   *uuid.UUID      `json:"widgetId,omitempty"`
	AssetID    *uuid.UUID      `json:"assetId,omitempty"`
	VariantID  *uuid.UUID      `json:"variantId,omitempty"`
	PlaylistID *uuid.UUID      `json:"playlistId,omitempty"`
	Overrides  json.RawMessage `json:"overrides,omitempty"`
	Primitive  *Primitive      `json:"primitive,omitempty"`
	Playback   *Playback       `json:"playback,omitempty"`
	// Record is "selected" when the Widget shows only the record that a visitor
	// selected. The Layout must be a details page.
	Record string `json:"record,omitempty"`
	// Interaction gives the placement an action that a visitor can start.
	Interaction *PlacementInteraction `json:"interaction,omitempty"`
	// Rotation turns the placement clockwise around its center, in degrees. X,
	// Y, Width and Height stay those of the box before it turns.
	Rotation float64 `json:"rotation,omitempty"`
	Shadow   *Shadow `json:"shadow,omitempty"`
	// Entrance plays when the Layout comes on screen.
	Entrance *Entrance `json:"entrance,omitempty"`
	// WidgetInput lets a visitor use the Widget. It replaces Interaction.
	WidgetInput *WidgetInput `json:"widgetInput,omitempty"`
}

// Gradient adds a second color to a fill. A Player that does not know it shows
// the first color, which stays in the color field beside it.
type Gradient struct {
	Type  string `json:"type"`
	Color string `json:"color"`
	// Angle is the direction of a linear gradient, in degrees clockwise from
	// upward. An absent angle points downward, so zero must be stored.
	Angle *float64 `json:"angle,omitempty"`
}

// Shadow is drawn under a placement. Lengths are in canvas units.
type Shadow struct {
	Color string  `json:"color"`
	X     float64 `json:"x"`
	Y     float64 `json:"y"`
	Blur  float64 `json:"blur"`
}

type Entrance struct {
	Effect     string `json:"effect"`
	DurationMS int    `json:"durationMs"`
	DelayMS    int    `json:"delayMs,omitempty"`
}

type Primitive struct {
	Kind       string `json:"kind"`
	Text       string `json:"text,omitempty"`
	FontFamily string `json:"fontFamily,omitempty"`
	// FontID selects a family from the organization font library. FontFamily
	// stays the bundled fallback for Players that predate the library.
	FontID          *uuid.UUID `json:"fontId,omitempty"`
	FontSize        float64    `json:"fontSize,omitempty"`
	FontWeight      int        `json:"fontWeight,omitempty"`
	Italic          bool       `json:"italic,omitempty"`
	TextAlign       string     `json:"textAlign,omitempty"`
	VerticalAlign   string     `json:"verticalAlign,omitempty"`
	Color           string     `json:"color,omitempty"`
	BackgroundColor string     `json:"backgroundColor,omitempty"`
	// BackgroundGradient and FillGradient blend the color beside them.
	BackgroundGradient *Gradient `json:"backgroundGradient,omitempty"`
	LineHeight         float64   `json:"lineHeight,omitempty"`
	LetterSpacing      float64   `json:"letterSpacing,omitempty"`
	Padding            float64   `json:"padding,omitempty"`
	BorderWidth        float64   `json:"borderWidth,omitempty"`
	BorderColor        string    `json:"borderColor,omitempty"`
	CornerRadius       float64   `json:"cornerRadius,omitempty"`
	MaximumLines       int       `json:"maximumLines,omitempty"`
	Overflow           string    `json:"overflow,omitempty"`
	AutoFit            bool      `json:"autoFit,omitempty"`
	MinimumFontSize    float64   `json:"minimumFontSize,omitempty"`
	FillColor          string    `json:"fillColor,omitempty"`
	FillGradient       *Gradient `json:"fillGradient,omitempty"`
	StrokeColor        string    `json:"strokeColor,omitempty"`
	StrokeWidth        float64   `json:"strokeWidth,omitempty"`
	Binding            *Binding  `json:"binding,omitempty"`
}

type Binding struct {
	DataSourceID  uuid.UUID `json:"dataSourceId"`
	Field         string    `json:"field"`
	Prefix        string    `json:"prefix,omitempty"`
	Suffix        string    `json:"suffix,omitempty"`
	FallbackText  string    `json:"fallbackText,omitempty"`
	HideWhenEmpty bool      `json:"hideWhenEmpty,omitempty"`
	Format        string    `json:"format,omitempty"`
	// Record is "selected" when the text shows the record that a visitor
	// selected. Without it, the text shows the first record.
	Record string `json:"record,omitempty"`
}

type Playback struct {
	Fit          string  `json:"fit,omitempty"`
	Muted        bool    `json:"muted,omitempty"`
	Loop         bool    `json:"loop,omitempty"`
	Fallback     string  `json:"fallback,omitempty"`
	CornerRadius float64 `json:"cornerRadius,omitempty"`
	Crop         *Crop   `json:"crop,omitempty"`
}

// Crop is the part of a picture that shows. X and Y name the point that stays
// in place, from 0 (left, top) to 1 (right, bottom).
type Crop struct {
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	Zoom float64 `json:"zoom"`
}

type Dependency struct {
	Type string    `json:"type"`
	ID   uuid.UUID `json:"id"`
}
