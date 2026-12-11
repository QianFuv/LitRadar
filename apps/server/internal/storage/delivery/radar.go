package delivery

import (
	"context"

	"github.com/QianFuv/LitRadar/apps/server/internal/domain/identity"
	"github.com/QianFuv/LitRadar/apps/server/internal/platform/jsonobject"
	"github.com/QianFuv/LitRadar/apps/server/internal/storage/sqlc/deliverydb"
	"github.com/QianFuv/LitRadar/apps/server/internal/storage/sqlite"
)

// RecommendationBatch exposes one subscriber's selections for a single database.
type RecommendationBatch struct {
	ID                identity.ID   `json:"id"`
	DBName            string        `json:"db_name"`
	Trigger           TriggerKind   `json:"trigger" enum:"manual,scheduled"`
	FinishedAt        float64       `json:"finished_at" doc:"Completion time in Unix seconds."`
	Summary           string        `json:"summary"`
	ArticleIDs        []identity.ID `json:"article_ids"`
	FolderSyncedCount uint64        `json:"folder_synced_count"`
	PushplusStatus    string        `json:"pushplus_status" enum:"not_sent,sent,unknown"`
}

// RecentRecommendationBatches reads at most twenty nonempty results belonging to the signed-in user.
func (repository *Repository) RecentRecommendationBatches(ctx context.Context, userID int64) ([]RecommendationBatch, error) {
	if err := validatePositiveID(userID, "Recommendation user id is invalid"); err != nil {
		return nil, err
	}
	rows, err := queries.RecentRecommendationBatches(ctx, repository.database, deliverydb.RecentRecommendationBatchesParams{UserID: new(sqlite.Integer(userID))})
	if err != nil {
		return nil, storageError(err)
	}
	batches := make([]RecommendationBatch, 0, len(rows))
	for _, row := range rows {
		var result struct {
			ArticleIDs        []identity.ID `json:"selected_article_ids"`
			FolderSyncedCount uint64        `json:"folder_synced_count" default:"true"`
			Summary           string        `json:"summary" default:"true"`
		}
		if err := jsonobject.DecodeWithOptions([]byte(*row.ResultJSON), &result, jsonobject.Options{AllowUnknown: true}); err != nil {
			return nil, &Error{Kind: "stored", cause: err}
		}
		batch := RecommendationBatch{
			ID: identity.ID(row.ID), DBName: string(*row.DBName), FinishedAt: float64(*row.FinishedAt),
			Summary: result.Summary, ArticleIDs: result.ArticleIDs, FolderSyncedCount: result.FolderSyncedCount,
			Trigger: TriggerKindScheduled, PushplusStatus: "not_sent",
		}
		if row.RunUserID != nil {
			batch.Trigger = TriggerKindManual
		}
		if Workflow(row.Workflow) == WorkflowNotify {
			batch.PushplusStatus = "sent"
			if ItemStatus(row.Status) == ItemStatusUnknown {
				batch.PushplusStatus = "unknown"
			}
		}
		batches = append(batches, batch)
	}
	return batches, nil
}
