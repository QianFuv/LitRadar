package delivery

import (
	"context"
	"strings"
	"testing"

	domain "github.com/QianFuv/LitRadar/apps/server/internal/domain/delivery"
	"github.com/QianFuv/LitRadar/apps/server/internal/recommend"
	store "github.com/QianFuv/LitRadar/apps/server/internal/storage/delivery"
)

// TestRadarReusesSelectionSummary verifies both delivery methods retain only the selected digest.
func TestRadarReusesSelectionSummary(t *testing.T) {
	for _, workflow := range []store.Workflow{store.WorkflowNotify, store.WorkflowPush} {
		t.Run(string(workflow), func(t *testing.T) {
			calls := 0
			engine := deliveryEngine{selectArticles: func(context.Context, recommend.SelectionRequest) (recommend.SelectionOutcome, error) {
				calls++
				return recommend.SelectionOutcome{Accepted: []domain.RankedSelection{{ArticleID: 7}}, Summary: "One digest"}, nil
			}}
			request := recommend.SelectionRequest{Subscriber: domain.Subscriber{
				UserID: 1, Name: "private-name", PushplusToken: "private-token", AiAPIKey: new("private-key"), TrackingFolderID: new(int64(2)),
			}}
			plan, err := engine.buildPlan(t.Context(), RunConfig{Workflow: workflow, Mode: store.RunModeExecute}, "private-run", request)
			if err != nil {
				t.Fatal(err)
			}
			record := subscriberResultJSON(plan)
			if calls != 1 || !strings.Contains(record, `"summary":"One digest"`) || strings.Contains(record, "private-") {
				t.Fatal("expected an isolated summary from the existing selection")
			}
			recovered, err := store.ParseSubscriberResult([]byte(record))
			if err != nil || len(recovered.SelectedArticleIds) != 1 || recovered.SelectedArticleIds[0] != 7 {
				t.Fatal("delivery recovery lost the selected article", err)
			}
		})
	}
}
