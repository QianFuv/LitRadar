package scholarly

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	domain "github.com/QianFuv/LitRadar/apps/server/internal/domain/sources"
)

// boundedCursorState starts a collection at the fixed creation floor, as new checkpoints do.
func boundedCursorState() CrossrefCheckpoint {
	state := worksetTestState()
	state.FrozenAt = 10
	state.CreatedFrom = new(crossrefCreatedFloor)
	state.restartCollection()
	return state
}

// TestCrossrefModeratePartitionUsesCursorInsteadOfSplitting pages a multi-second partition up to the cursor limit.
func TestCrossrefModeratePartitionUsesCursorInsteadOfSplitting(t *testing.T) {
	const total = crossrefCollectionRows + crossrefCollectionRows/2
	workset := createTestWorkset(t, boundedCursorState())
	state := acceptTestWorkset(t, workset, worksetTestPage(0, crossrefCollectionRows, 1, total))
	if state.Phase.Partition != 1 || state.Phase.Cursor == nil || *state.Phase.Cursor != "*" || state.Phase.From >= state.Phase.Until {
		t.Fatalf("moderate partition was not paged with a cursor: %+v", state.Phase)
	}
	acceptTestWorkset(t, workset, worksetTestPage(0, crossrefCollectionRows, 1, total))
	state = acceptTestWorkset(t, workset, worksetTestPage(crossrefCollectionRows, total-crossrefCollectionRows, 1, total))
	if state.Phase.Kind != "ready" || countWorksetRows(t, workset, "works") != total || countWorksetRows(t, workset, "partitions") != 1 {
		t.Fatalf("cursor collection incomplete: %+v", state.Phase)
	}
}

// TestCrossrefLargePartitionStillSplits keeps creation-time bisection above the cursor limit.
func TestCrossrefLargePartitionStillSplits(t *testing.T) {
	workset := createTestWorkset(t, boundedCursorState())
	state := acceptTestWorkset(t, workset, worksetTestPage(0, crossrefCollectionRows, 1, crossrefCursorLimit+1))
	if state.Phase.Partition == 1 || state.Phase.Cursor != nil || state.Phase.From != 0 || state.Phase.Until != 5 {
		t.Fatalf("large partition was not split: %+v", state.Phase)
	}
}

// TestCrossrefDriftingRangeCursorSplitsAfterRetry falls back to bisection instead of failing the journal.
func TestCrossrefDriftingRangeCursorSplitsAfterRetry(t *testing.T) {
	const total = crossrefCollectionRows + crossrefCollectionRows/2
	workset := createTestWorkset(t, boundedCursorState())
	acceptTestWorkset(t, workset, worksetTestPage(0, crossrefCollectionRows, 1, total))
	state := acceptTestWorkset(t, workset, worksetTestPage(0, crossrefCollectionRows, 1, total-1))
	if state.Phase.Retry != 1 || state.Phase.Cursor == nil {
		t.Fatalf("first drift was not retried: %+v", state.Phase)
	}
	state = acceptTestWorkset(t, workset, worksetTestPage(0, crossrefCollectionRows, 1, total-2))
	if state.Phase.Partition == 1 || state.Phase.Cursor != nil || state.Phase.From != 0 || state.Phase.Until != 5 || countWorksetRows(t, workset, "works") != 0 {
		t.Fatalf("persistent drift did not split the partition: %+v", state.Phase)
	}
}

// TestCrossrefIncrementalSmallJournalNeedsOneRequest skips the separate earliest-creation request.
func TestCrossrefIncrementalSmallJournalNeedsOneRequest(t *testing.T) {
	fixture := NewFixtureTransport(FixtureData{CrossrefWorks: []any{
		syncWindowWork("1", 1, time.Date(2026, 1, 5, 9, 0, 0, 0, time.UTC)),
		syncWindowWork("2", 2, time.Date(2026, 2, 3, 9, 0, 0, 0, time.UTC)),
	}})
	runSyncWindowIncrement(t, fixture, syncWindowAnchor(t, "1", "2026-01-01"))
	if requests := fixture.Captures().JournalWorkRequests; len(requests) != 1 || requests[0][1] != "2026-01-01" {
		t.Fatalf("crossref requests %v", requests)
	}
}

// TestCrossrefRootProbeNotFoundFallsBackToOpenAlex keeps journal fallback without a discovery request.
func TestCrossrefRootProbeNotFoundFallsBackToOpenAlex(t *testing.T) {
	status := uint16(404)
	fixture := NewFixtureTransport(FixtureData{CrossrefStatus: &status, OpenAlexSourceByIssns: map[string]any{"id": "https://openalex.org/S1", "issn_l": "1234-5679", "issn": []any{"1234-5679"}}, OpenAlexSourceWorks: []any{map[string]any{"id": "W1", "display_name": "Work", "publication_date": "2026-01-01", "publication_year": json.Number("2026"), "biblio": map[string]any{"volume": "1", "issue": "1"}}}})
	index := NewIndexProvider(fixture, false, t.TempDir())
	index.now = func() time.Time { return time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC) }
	catalog := domain.JournalCatalogEntry{CatalogID: "issn-1234-5679", Title: "Journal", Issn: new("1234-5679"), AllIssns: []string{"1234-5679"}}
	fetch := domain.IndexFetchContext{Mode: domain.Bootstrap}
	for range 20 {
		batch, err := index.Fetch(context.Background(), catalog, fetch)
		if err != nil {
			t.Fatal(err)
		}
		if batch.Progress.State == domain.Complete {
			if len(fixture.Captures().SourceWorkRequests) == 0 {
				t.Fatal("journal completed without the OpenAlex source list")
			}
			return
		}
		fetch.TraversalCheckpoint = batch.Progress.Checkpoint
	}
	t.Fatal("fallback traversal did not complete")
}
