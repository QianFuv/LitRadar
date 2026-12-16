package scholarly

import (
	"encoding/json"
	"reflect"
	"strings"
	"time"

	domain "github.com/QianFuv/LitRadar/apps/server/internal/domain/sources"
	"github.com/QianFuv/LitRadar/apps/server/internal/provider"
)

type indexWindow struct {
	SyncMode            domain.IndexSyncMode `json:"sync_mode"`
	Phase               string               `json:"phase"`
	BaseAnchor          *Anchor              `json:"base_anchor,omitempty"`
	CandidateAnchor     *Anchor              `json:"candidate_anchor,omitempty"`
	HasReachedCandidate bool                 `json:"has_reached_candidate"`
	HasSeenBase         bool                 `json:"has_seen_base"`
}

func (window *indexWindow) UnmarshalJSON(body []byte) error {
	type wire struct {
		SyncMode            indexUnit `json:"sync_mode"`
		Phase               indexUnit `json:"phase"`
		BaseAnchor          *Anchor   `json:"base_anchor,omitempty"`
		CandidateAnchor     *Anchor   `json:"candidate_anchor,omitempty"`
		HasReachedCandidate bool      `json:"has_reached_candidate"`
		HasSeenBase         bool      `json:"has_seen_base"`
	}
	var decoded wire
	if err := decodeWorksetStruct(body, &decoded); err != nil {
		return err
	}
	mode := domain.IndexSyncMode(decoded.SyncMode)
	if mode != domain.Bootstrap && mode != domain.Incremental && mode != domain.FullRescan || decoded.Phase != "bounded" && decoded.Phase != "unbounded" {
		return errWorksetJSON
	}
	*window = indexWindow{mode, string(decoded.Phase), decoded.BaseAnchor, decoded.CandidateAnchor, decoded.HasReachedCandidate, decoded.HasSeenBase}
	return nil
}

type indexUnit string

func (unit *indexUnit) UnmarshalJSON(body []byte) error {
	var name string
	if json.Unmarshal(body, &name) != nil {
		return errWorksetJSON
	}
	*unit = indexUnit(name)
	return nil
}

func (window indexWindow) clone() indexWindow {
	window.BaseAnchor = copyAnchor(window.BaseAnchor)
	window.CandidateAnchor = copyAnchor(window.CandidateAnchor)
	return window
}

type indexSource struct {
	Kind     string
	State    *CrossrefCheckpoint
	Cursor   *string
	SourceID string
}

type worksetSourceWire struct {
	Kind  string             `json:"kind"`
	State CrossrefCheckpoint `json:"state"`
}
type openAlexSourceWire struct {
	Kind     string  `json:"kind"`
	SourceID string  `json:"source_id"`
	Cursor   *string `json:"cursor,omitempty"`
}

func (source indexSource) MarshalJSON() ([]byte, error) {
	switch source.Kind {
	case "crossref_workset":
		if source.State == nil {
			return nil, errWorksetJSON
		}
		return encodeWorksetStruct(worksetSourceWire{source.Kind, *source.State})
	case "open_alex":
		return encodeWorksetStruct(openAlexSourceWire{source.Kind, source.SourceID, source.Cursor})
	default:
		return nil, errWorksetJSON
	}
}

func (source *indexSource) UnmarshalJSON(body []byte) error {
	kind, err := worksetKind(body)
	if err != nil {
		return err
	}
	decoded := indexSource{Kind: kind}
	switch kind {
	case "crossref_workset":
		var wire worksetSourceWire
		if err := decodeWorksetStruct(body, &wire); err != nil {
			return err
		}
		decoded.State = &wire.State
	case "open_alex":
		var wire openAlexSourceWire
		if err := decodeWorksetStruct(body, &wire); err != nil {
			return err
		}
		decoded.SourceID, decoded.Cursor = wire.SourceID, wire.Cursor
	default:
		return errWorksetJSON
	}
	*source = decoded
	return nil
}

type indexCheckpoint struct {
	Version uint32      `json:"version"`
	Window  indexWindow `json:"window"`
	Source  indexSource `json:"source"`
}

func (checkpoint *indexCheckpoint) UnmarshalJSON(body []byte) error {
	type wire indexCheckpoint
	var decoded wire
	if err := decodeWorksetStruct(body, &decoded); err != nil {
		return err
	}
	*checkpoint = indexCheckpoint(decoded)
	return nil
}

func encodeIndexCheckpoint(checkpoint indexCheckpoint) (string, error) {
	encoded, err := encodeWorksetStruct(checkpoint)
	if err != nil {
		return "", &provider.Error{Kind: provider.Internal, Message: "scholarly checkpoint could not be encoded"}
	}
	if len(encoded) > 65536 {
		return "", invalidWorkset("scholarly checkpoint exceeds the provider contract limit")
	}
	return string(encoded), nil
}

func decodeIndexAnchor(raw string) (*Anchor, error) {
	var anchor Anchor
	if json.Unmarshal([]byte(raw), &anchor) != nil || !anchor.IsValid() {
		return nil, invalidWorkset("scholarly committed anchor is invalid")
	}
	return &anchor, nil
}

// indexCheckpointVersion changes whenever a traversal checkpoint can no longer be resumed by the current request shape.
const indexCheckpointVersion = 3

func decodeIndexCheckpoint(raw string, _ *string) (indexCheckpoint, error) {
	var checkpoint indexCheckpoint
	if len(raw) > 65536 {
		return checkpoint, invalidWorkset("scholarly checkpoint exceeds the provider contract limit")
	}
	if json.Unmarshal([]byte(raw), &checkpoint) != nil {
		return checkpoint, invalidWorkset("scholarly checkpoint is invalid or obsolete; restart the indexing run")
	}
	source, window := checkpoint.Source, checkpoint.Window
	isSourceValid := validIndexSource(checkpoint.Version, source)
	isWindowValid := validIndexWindowAnchors(window) && validIndexWindowProgress(window)
	if checkpoint.Version != indexCheckpointVersion || !isSourceValid || !isWindowValid {
		return checkpoint, invalidWorkset("scholarly checkpoint is invalid or obsolete; restart the indexing run")
	}
	return checkpoint, nil
}

func indexWindowFromContext(context domain.IndexFetchContext, currentDate *string) (indexWindow, *indexSource, error) {
	var anchor *Anchor
	var err error
	if context.Mode == domain.Incremental && context.CommittedAnchor != nil {
		anchor, err = decodeIndexAnchor(*context.CommittedAnchor)
		if err != nil {
			return indexWindow{}, nil, err
		}
	}
	if context.TraversalCheckpoint != nil {
		checkpoint, err := decodeIndexCheckpoint(*context.TraversalCheckpoint, currentDate)
		if err != nil {
			return indexWindow{}, nil, err
		}
		if checkpoint.Window.SyncMode != context.Mode || !reflect.DeepEqual(checkpoint.Window.BaseAnchor, anchor) {
			return indexWindow{}, nil, invalidWorkset("scholarly checkpoint does not match the frozen synchronization window")
		}
		return checkpoint.Window, &checkpoint.Source, nil
	}
	phase := "unbounded"
	if anchor != nil && anchor.FromSyncDate != nil {
		phase = "bounded"
	}
	return indexWindow{SyncMode: context.Mode, Phase: phase, BaseAnchor: anchor}, nil, nil
}

func indexWindowFilter(window indexWindow, currentDate *string) *string {
	if window.Phase != "bounded" || window.BaseAnchor == nil || window.BaseAnchor.FromSyncDate == nil {
		return nil
	}
	from := window.BaseAnchor.FromSyncDate
	if currentDate != nil && *from > *currentDate {
		return nil
	}
	return clonePointer(from)
}

// crossrefWindowFilter keeps the Crossref update filter when a stored sync date lies after the frozen date.
// Anchors written before the issue-based lower bound may carry next year's January 1; those look back one year instead of scanning unfiltered history.
func crossrefWindowFilter(window indexWindow, frozenDate *string) *string {
	from := indexWindowFilter(window, nil)
	if from == nil || frozenDate == nil || *from <= *frozenDate {
		return from
	}
	frozen, err := time.Parse(time.DateOnly, *frozenDate)
	if err != nil {
		return nil
	}
	lookback := frozen.AddDate(-1, 0, 0).Format(time.DateOnly)
	return &lookback
}

func prepareIndexReplay(window *indexWindow) {
	window.HasReachedCandidate = false
	window.HasSeenBase = false
}
func unboundIndexWindow(window *indexWindow) { window.Phase = "unbounded"; prepareIndexReplay(window) }

func indexWorksetScope(catalog domain.JournalCatalogEntry, window indexWindow) (string, error) {
	type catalogWire domain.JournalCatalogEntry
	encodedCatalog, err := encodeWorksetStruct(catalogWire(catalog))
	if err != nil {
		return "", &provider.Error{Kind: provider.Internal, Message: "Crossref frozen context could not be encoded"}
	}
	mode, err := domain.JSON(string(window.SyncMode))
	if err != nil {
		return "", err
	}
	anchor := []byte("null")
	if window.BaseAnchor != nil {
		anchor, err = window.BaseAnchor.MarshalJSON()
		if err != nil {
			return "", err
		}
	}
	return "[" + string(encodedCatalog) + "," + string(mode) + "," + string(anchor) + "]", nil
}

// validIndexSource preserves version, cursor and state admission for each source variant.
func validIndexSource(version uint32, source indexSource) bool {
	switch source.Kind {
	case "crossref_workset":
		return version == indexCheckpointVersion && source.State != nil && source.State.Validate() == nil
	case "open_alex":
		return strings.TrimSpace(source.SourceID) != "" && (source.Cursor == nil || *source.Cursor != "")
	}
	return false
}

// validIndexWindowAnchors checks anchor validity and bounded-window authority.
func validIndexWindowAnchors(window indexWindow) bool {
	return (window.BaseAnchor == nil || window.BaseAnchor.IsValid()) && (window.CandidateAnchor == nil || window.CandidateAnchor.IsValid()) && (window.Phase != "bounded" || window.BaseAnchor != nil && window.BaseAnchor.FromSyncDate != nil)
}

// validIndexWindowProgress preserves candidate and base-observation state implications.
func validIndexWindowProgress(window indexWindow) bool {
	return (window.CandidateAnchor != nil || !window.HasReachedCandidate && !window.HasSeenBase) && (!window.HasSeenBase || window.Phase == "bounded" && window.HasReachedCandidate)
}
