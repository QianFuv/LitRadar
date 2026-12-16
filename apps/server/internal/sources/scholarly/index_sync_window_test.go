package scholarly

import (
	"context"
	"encoding/json"
	"strconv"
	"testing"
	"time"

	domain "github.com/QianFuv/LitRadar/apps/server/internal/domain/sources"
)

// syncWindowWork builds one Crossref work in volume 1 with its issue, publication month and creation date.
func syncWindowWork(issue string, month int, created time.Time) any {
	return map[string]any{
		"DOI":       "10.1234/issue-" + issue,
		"title":     []any{"Work " + issue},
		"created":   map[string]any{"timestamp": json.Number(strconv.FormatInt(created.UnixMilli(), 10))},
		"published": map[string]any{"date-parts": []any{[]any{json.Number("2026"), json.Number(strconv.Itoa(month)), json.Number("1")}}},
		"volume":    "1",
		"issue":     issue,
	}
}

// syncWindowAnchor encodes a volume 1 issue anchor with an explicit stored sync date.
func syncWindowAnchor(t *testing.T, issue, syncDate string) string {
	t.Helper()
	anchor := IssueAnchorFromFields(new(int64(2026)), nil, nil, new("1"), new(issue))
	if anchor == nil {
		t.Fatal("anchor")
	}
	anchor.FromSyncDate = &syncDate
	encoded, err := anchor.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	return string(encoded)
}

// runSyncWindowIncrement drives one incremental Crossref traversal to completion and returns its next anchor.
func runSyncWindowIncrement(t *testing.T, fixture *FixtureTransport, committed string) Anchor {
	t.Helper()
	index := NewIndexProvider(fixture, false, t.TempDir())
	index.now = func() time.Time { return time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC) }
	catalog := domain.JournalCatalogEntry{CatalogID: "issn-1234-5679", Title: "Journal", Issn: new("1234-5679"), AllIssns: []string{"1234-5679"}}
	fetch := domain.IndexFetchContext{Mode: domain.Incremental, CommittedAnchor: &committed}
	for range 50 {
		batch, err := index.Fetch(context.Background(), catalog, fetch)
		if err != nil {
			t.Fatal(err)
		}
		if batch.Progress.State == domain.Complete {
			var anchor Anchor
			if batch.Progress.NextAnchor == nil || json.Unmarshal([]byte(*batch.Progress.NextAnchor), &anchor) != nil {
				t.Fatalf("next anchor %v", batch.Progress.NextAnchor)
			}
			return anchor
		}
		fetch.TraversalCheckpoint = batch.Progress.Checkpoint
	}
	t.Fatal("incremental traversal did not complete")
	return Anchor{}
}

// TestCrossrefIncrementalStoresEarliestCreationOfLastTwoIssues checks the next lower bound covers the new head issue and the issue before it.
func TestCrossrefIncrementalStoresEarliestCreationOfLastTwoIssues(t *testing.T) {
	fixture := NewFixtureTransport(FixtureData{CrossrefWorks: []any{
		syncWindowWork("1", 1, time.Date(2026, 1, 5, 9, 0, 0, 0, time.UTC)),
		syncWindowWork("2", 2, time.Date(2026, 2, 3, 9, 0, 0, 0, time.UTC)),
		syncWindowWork("3", 3, time.Date(2026, 3, 4, 9, 0, 0, 0, time.UTC)),
	}})
	anchor := runSyncWindowIncrement(t, fixture, syncWindowAnchor(t, "1", "2026-01-01"))
	if anchor.Issue.Issue == nil || *anchor.Issue.Issue != "3" || anchor.FromSyncDate == nil || *anchor.FromSyncDate != "2026-02-03" {
		t.Fatalf("next anchor %+v sync %v", anchor.Issue, anchor.FromSyncDate)
	}
}

// TestCrossrefIncrementalKeepsUpdateFilterForFutureSyncDate replaces the unfiltered full-history scan of next-year anchors with a one-year lookback.
func TestCrossrefIncrementalKeepsUpdateFilterForFutureSyncDate(t *testing.T) {
	fixture := NewFixtureTransport(FixtureData{CrossrefWorks: []any{
		syncWindowWork("1", 1, time.Date(2026, 1, 5, 9, 0, 0, 0, time.UTC)),
		syncWindowWork("2", 2, time.Date(2026, 2, 3, 9, 0, 0, 0, time.UTC)),
	}})
	runSyncWindowIncrement(t, fixture, syncWindowAnchor(t, "1", "2027-01-01"))
	filtered := 0
	for _, request := range fixture.Captures().JournalWorkRequests {
		if request[1] != nil {
			filtered++
			if request[1] != "2025-04-01" {
				t.Fatalf("update filter %v", request[1])
			}
		}
	}
	if filtered == 0 {
		t.Fatal("future sync date dropped the update filter")
	}
}

// TestCrossrefWindowFilterOnlyRewritesFutureDates leaves current and unbounded windows unchanged.
func TestCrossrefWindowFilterOnlyRewritesFutureDates(t *testing.T) {
	frozen := "2026-01-10"
	for stored, expected := range map[string]string{"2026-01-01": "2026-01-01", "2026-01-10": "2026-01-10", "2027-01-01": "2025-01-10"} {
		window := indexWindow{Phase: "bounded", BaseAnchor: &Anchor{Version: 1, FromSyncDate: new(stored)}}
		if actual := crossrefWindowFilter(window, &frozen); actual == nil || *actual != expected {
			t.Fatalf("%s: %v", stored, actual)
		}
	}
	if crossrefWindowFilter(indexWindow{Phase: "unbounded", BaseAnchor: &Anchor{Version: 1, FromSyncDate: new("2027-01-01")}}, &frozen) != nil {
		t.Fatal("unbounded window gained an update filter")
	}
}
