package api

import (
	"context"

	"github.com/QianFuv/LitRadar/apps/server/internal/openapi"
	"github.com/QianFuv/LitRadar/apps/server/internal/storage/delivery"
)

func (handlers *trackingHandlers) radarRoute() route {
	return typedRoute(openapi.Operation{Method: "GET", Path: "/api/tracking/recommendations", ID: "list_recommendation_batches"}, func(ctx context.Context, input *RequestMetadata) (*output[[]delivery.RecommendationBatch], error) {
		current, failure := handlers.authenticator.requireUser(input.request)
		if failure != nil {
			return nil, failure.problem()
		}
		owner := current.authorization.User.ID
		workContext := context.WithoutCancel(ctx)
		return admitted(ctx, handlers.pool, func() ([]delivery.RecommendationBatch, error) {
			return handlers.repository.RecentRecommendationBatches(workContext, int64(owner))
		}, mapBusinessError)
	})
}
