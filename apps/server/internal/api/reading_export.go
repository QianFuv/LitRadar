package api

import (
	"context"

	"github.com/QianFuv/LitRadar/apps/server/internal/storage/favorites"
)

type readingExportRequest struct {
	Articles []FavoriteArticleRef `json:"articles" nullable:"false" minItems:"1" maxItems:"500"`
	Format   string               `json:"format" nullable:"false" enum:"bibtex,ris,endnote"`
}

type readingExportInput struct {
	RequestMetadata
	Body readingExportRequest `required:"true"`
}

func (handlers *favoriteHandlers) exportReadingSelection(ctx context.Context, input *readingExportInput) (*exportOutput, error) {
	if _, failure := handlers.authenticator.requireUser(input.request); failure != nil {
		return nil, failure.problem()
	}
	format, failure := selectFavoriteCitationFormat(input.Body.Format)
	if failure != nil {
		return nil, failure.problem()
	}
	snapshot := favorites.CitationSnapshot{FolderName: "selection", References: make([]favorites.Reference, len(input.Body.Articles))}
	for index, item := range input.Body.Articles {
		snapshot.References[index] = favorites.Reference{ArticleID: item.ArticleID, DBName: item.DBName}
	}
	value, err := admitted(ctx, handlers.pool, func() (favoriteExport, error) {
		return handlers.renderCitations(context.WithoutCancel(ctx), snapshot, format)
	}, mapBusinessError)
	if err != nil {
		return nil, err
	}
	return value.Body.download(), nil
}
