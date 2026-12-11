package api

import (
	"context"

	"github.com/QianFuv/LitRadar/apps/server/internal/domain/identity"
	"github.com/QianFuv/LitRadar/apps/server/internal/openapi"
	"github.com/QianFuv/LitRadar/apps/server/internal/storage/favorites"
)

type listReadingBasketInput struct {
	RequestMetadata
}

type checkReadingStatesInput struct {
	RequestMetadata
	Body readingBatchRequest `required:"true"`
}

type readingBatchRequest struct {
	DBName     string        `json:"db_name" nullable:"false" minLength:"1" maxLength:"255"`
	ArticleIDs []identity.ID `json:"article_ids" nullable:"false" maxItems:"500"`
}

type updateReadingStateInput struct {
	RequestMetadata
	Body favorites.ReadingUpdate `required:"true"`
}

func (handlers *favoriteHandlers) readingRoutes() []route {
	return []route{
		typedRoute(openapi.Operation{Method: "POST", Path: "/api/reading/export", ID: "export_reading_selection"}, handlers.exportReadingSelection),
		typedRoute(openapi.Operation{Method: "GET", Path: "/api/reading/basket", ID: "list_reading_basket"}, func(ctx context.Context, input *listReadingBasketInput) (*output[[]favorites.ReadingState], error) {
			current, failure := handlers.authenticator.requireUser(input.request)
			if failure != nil {
				return nil, failure.problem()
			}
			return admitted(ctx, handlers.pool, func() ([]favorites.ReadingState, error) {
				return handlers.repository.ReadingBasket(context.WithoutCancel(ctx), current.authorization.User.ID)
			}, mapBusinessError)
		}),
		typedRoute(openapi.Operation{Method: "POST", Path: "/api/reading/check", ID: "check_reading_states"}, func(ctx context.Context, input *checkReadingStatesInput) (*output[[]favorites.ReadingState], error) {
			current, failure := handlers.authenticator.requireUser(input.request)
			if failure != nil {
				return nil, failure.problem()
			}
			return admitted(ctx, handlers.pool, func() ([]favorites.ReadingState, error) {
				return handlers.repository.ReadingStates(context.WithoutCancel(ctx), current.authorization.User.ID, input.Body.DBName, input.Body.ArticleIDs)
			}, mapBusinessError)
		}),
		typedRoute(openapi.Operation{Method: "PUT", Path: "/api/reading", ID: "update_reading_state"}, func(ctx context.Context, input *updateReadingStateInput) (*output[favorites.ReadingState], error) {
			current, failure := handlers.authenticator.requireUser(input.request)
			if failure != nil {
				return nil, failure.problem()
			}
			return admitted(ctx, handlers.pool, func() (favorites.ReadingState, error) {
				return handlers.repository.UpdateReadingState(context.WithoutCancel(ctx), current.authorization.User.ID, input.Body)
			}, mapBusinessError)
		}),
	}
}
