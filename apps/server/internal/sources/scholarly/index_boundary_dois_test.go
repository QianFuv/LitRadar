package scholarly

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	domain "github.com/QianFuv/LitRadar/apps/server/internal/domain/sources"
)

// TestCrossrefIncrementalRelocatesDatedBoundaryByDoi keeps a bounded window when an online-first boundary work joins a volume.
func TestCrossrefIncrementalRelocatesDatedBoundaryByDoi(t *testing.T) {
	fixture := NewFixtureTransport(FixtureData{CrossrefWorks: []any{
		syncWindowWork("1", 1, time.Date(2026, 1, 5, 9, 0, 0, 0, time.UTC)),
		syncWindowWork("2", 2, time.Date(2026, 2, 3, 9, 0, 0, 0, time.UTC)),
		syncWindowWork("3", 3, time.Date(2026, 3, 4, 9, 0, 0, 0, time.UTC)),
	}})
	base := Anchor{Version: 1, Issue: IssueFingerprint{Kind: "date", Date: "2026-02-10"}, FromSyncDate: new("2026-01-01"), Dois: &[]string{"10.1234/issue-2"}}
	encoded, err := base.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	index := NewIndexProvider(fixture, false, t.TempDir())
	index.now = func() time.Time { return time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC) }
	catalog := domain.JournalCatalogEntry{CatalogID: "issn-1234-5679", Title: "Journal", Issn: new("1234-5679"), AllIssns: []string{"1234-5679"}}
	fetch := domain.IndexFetchContext{Mode: domain.Incremental, CommittedAnchor: new(string(encoded))}
	emitted := map[string]bool{}
	for range 50 {
		batch, err := index.Fetch(context.Background(), catalog, fetch)
		if err != nil {
			t.Fatal(err)
		}
		for _, article := range batch.Articles {
			if article.Doi != nil {
				emitted[*article.Doi] = true
			}
		}
		if batch.Progress.State != domain.Complete {
			fetch.TraversalCheckpoint = batch.Progress.Checkpoint
			continue
		}
		var next Anchor
		if json.Unmarshal([]byte(*batch.Progress.NextAnchor), &next) != nil || next.Dois == nil || len(*next.Dois) != 1 || (*next.Dois)[0] != "10.1234/issue-3" {
			t.Fatalf("next anchor %s", *batch.Progress.NextAnchor)
		}
		if requests := fixture.Captures().JournalWorkRequests; len(requests) != 1 || requests[0][1] == nil {
			t.Fatalf("relocated boundary still replayed unfiltered history: %v", requests)
		}
		if len(emitted) != 2 || !emitted["10.1234/issue-2"] || !emitted["10.1234/issue-3"] {
			t.Fatalf("emitted %v", emitted)
		}
		return
	}
	t.Fatal("incremental traversal did not complete")
}

// TestAnchorDoisAreBoundedAndNormalized rejects oversized, duplicate or unnormalized boundary DOI lists.
func TestAnchorDoisAreBoundedAndNormalized(t *testing.T) {
	for dois, expected := range map[string]bool{
		`[]`:                                    true,
		`["10.1/a","10.1/b","10.1/c"]`:          true,
		`["10.1/a","10.1/b","10.1/c","10.1/d"]`: false,
		`["10.1/a","10.1/a"]`:                   false,
		`["10.1/A"]`:                            false,
	} {
		var values []string
		if err := json.Unmarshal([]byte(dois), &values); err != nil {
			t.Fatal(err)
		}
		anchor := Anchor{Version: 1, Issue: IssueFingerprint{Kind: "date", Date: "2026-02-10"}, Dois: &values}
		if anchor.IsValid() != expected {
			t.Fatalf("%s valid=%v", dois, anchor.IsValid())
		}
	}
}
