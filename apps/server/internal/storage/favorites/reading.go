package favorites

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/QianFuv/LitRadar/apps/server/internal/domain/identity"
	"github.com/QianFuv/LitRadar/apps/server/internal/storage/sqlc/favoritesdb"
	dbtypes "github.com/QianFuv/LitRadar/apps/server/internal/storage/sqlc/types"
	"github.com/QianFuv/LitRadar/apps/server/internal/storage/sqlite"
)

// ReadingState identifies one article and the current account's independent reading flags.
type ReadingState struct {
	Reference
	IsRead  bool `json:"is_read" nullable:"false"`
	IsSaved bool `json:"is_saved" nullable:"false"`
}

// ReadingUpdate changes only the flags supplied by the client.
type ReadingUpdate struct {
	DBName    string      `json:"db_name" nullable:"false" minLength:"1" maxLength:"255"`
	ArticleID identity.ID `json:"article_id" nullable:"false" pattern:"^[1-9][0-9]*$"`
	IsRead    *bool       `json:"is_read,omitempty" nullable:"false"`
	IsSaved   *bool       `json:"is_saved,omitempty" nullable:"false"`
}

func validateReadingDatabase(name string) error {
	if strings.TrimSpace(name) == "" || strings.ContainsAny(name, "/\\\x00") || name == "." || name == ".." {
		return InvalidInput{"db_name must be a database name"}
	}
	return characters("db_name", name, 255)
}

// UpdateReadingState merges concurrent devices' independent edits in one write transaction.
func (repository *Repository) UpdateReadingState(ctx context.Context, owner identity.ID, update ReadingUpdate) (ReadingState, error) {
	if err := validateReadingDatabase(update.DBName); err != nil {
		return ReadingState{}, err
	}
	if err := positive("article_id", int64(update.ArticleID)); err != nil {
		return ReadingState{}, err
	}
	if update.IsRead == nil && update.IsSaved == nil {
		return ReadingState{}, InvalidInput{"provide is_read or is_saved"}
	}
	state := ReadingState{Reference: Reference{ArticleID: update.ArticleID, DBName: update.DBName}}
	key := favoritesdb.ReadingFlagsParams{
		UserID: sqlite.Integer(owner), DBName: sqlite.Text(update.DBName), ArticleID: sqlite.Integer(update.ArticleID),
	}
	err := repository.auth.Immediate(ctx, false, func(connection *sql.Conn) error {
		flags, err := queries.ReadingFlags(ctx, connection, key)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		state.IsRead, state.IsSaved = flags.IsRead != 0, flags.SavedAt > 0
		if update.IsRead != nil {
			state.IsRead = *update.IsRead
		}
		if update.IsSaved != nil {
			state.IsSaved = *update.IsSaved
		}
		if state.IsRead == (flags.IsRead != 0) && state.IsSaved == (flags.SavedAt > 0) {
			return nil
		}
		if !state.IsRead && !state.IsSaved {
			return queries.ClearReadingFlags(ctx, connection, favoritesdb.ClearReadingFlagsParams(key))
		}
		if !state.IsSaved {
			flags.SavedAt = 0
		} else if flags.SavedAt == 0 {
			flags.SavedAt = sqlite.Number(nowSeconds())
		}
		return queries.SaveReadingFlags(ctx, connection, favoritesdb.SaveReadingFlagsParams{
			UserID: key.UserID, DBName: key.DBName, ArticleID: key.ArticleID,
			IsRead: sqlite.Integer(dbtypes.Boolean(state.IsRead)), SavedAt: flags.SavedAt,
		})
	})
	return state, err
}

// ReadingBasket lists saved references newest first without loading article bodies.
func (repository *Repository) ReadingBasket(ctx context.Context, owner identity.ID) ([]ReadingState, error) {
	var result []ReadingState
	err := repository.auth.WithConnection(ctx, func(connection *sql.Conn) error {
		rows, err := queries.ReadingBasket(ctx, connection, favoritesdb.ReadingBasketParams{UserID: sqlite.Integer(owner)})
		if err != nil {
			return err
		}
		result = make([]ReadingState, len(rows))
		for index, row := range rows {
			result[index] = ReadingState{
				Reference: Reference{ArticleID: identity.ID(row.ArticleID), DBName: string(row.DBName)},
				IsRead:    row.IsRead != 0, IsSaved: true,
			}
		}
		return nil
	})
	return result, err
}

// ReadingStates reports only marked references from a bounded single-database batch.
func (repository *Repository) ReadingStates(ctx context.Context, owner identity.ID, name string, ids []identity.ID) ([]ReadingState, error) {
	if err := validateReadingDatabase(name); err != nil {
		return nil, err
	}
	if err := itemCount("article_ids", len(ids)); err != nil {
		return nil, err
	}
	result := []ReadingState{}
	if len(ids) == 0 {
		return result, nil
	}
	args := []any{owner, name}
	for _, id := range ids {
		if err := positive("article_id", int64(id)); err != nil {
			return nil, err
		}
		args = append(args, id)
	}
	marks := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	err := repository.auth.WithConnection(ctx, func(connection *sql.Conn) (resultError error) {
		rows, err := connection.QueryContext(ctx, "SELECT article_id, is_read, saved_at FROM reading_states WHERE user_id = ? AND db_name = ? AND article_id IN ("+marks+") ORDER BY article_id", args...)
		if err != nil {
			return err
		}
		defer func() {
			resultError = errors.Join(resultError, rows.Close())
		}()
		for rows.Next() {
			var article, isRead sqlite.Integer
			var savedAt sqlite.Number
			if err := rows.Scan(&article, &isRead, &savedAt); err != nil {
				return err
			}
			result = append(result, ReadingState{
				Reference: Reference{ArticleID: identity.ID(article), DBName: name},
				IsRead:    isRead != 0, IsSaved: savedAt > 0,
			})
		}
		return rows.Err()
	})
	return result, err
}
