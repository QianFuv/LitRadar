package scholarly

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/QianFuv/LitRadar/apps/server/internal/storage/sqlc/worksetdb"
	storage "github.com/QianFuv/LitRadar/apps/server/internal/storage/sqlite"
	"github.com/QianFuv/LitRadar/apps/server/internal/transport"
)

// IssueGroup carries a safe issue identity and the group's maximum sorting date.
type IssueGroup struct {
	Anchor Anchor
	Date   string
}

// EmissionPage retains the core-owned keyset cursor without changing the local sealed state.
type EmissionPage struct {
	Works   []any
	After   *EmissionKey
	HasMore bool
}

// SealSelection persists the chosen issue window before canonical article emission.
func (workset *CrossrefWorkset) SealSelection(upper string, lower *string, candidate *Anchor) (CrossrefCheckpoint, error) {
	if workset.state.Phase.Kind != "ready" {
		return CrossrefCheckpoint{}, invalidWorkset("Crossref selection is already sealed")
	}
	next := workset.state.Clone()
	if next.Sequence == math.MaxUint64 {
		return CrossrefCheckpoint{}, invalidWorkset("Crossref sequence overflow")
	}
	next.Sequence++
	next.Candidate = copyAnchor(candidate)
	next.Phase = CrossrefPhase{Kind: "emit", Upper: upper, Lower: clonePointer(lower)}
	if err := next.Validate(); err != nil {
		return CrossrefCheckpoint{}, err
	}
	if err := workset.saveState(next, workset.state); err != nil {
		return CrossrefCheckpoint{}, err
	}
	workset.state = next
	return workset.Checkpoint(), nil
}

// FirstGroup selects the newest safe issue in the complete locally sorted result.
func (workset *CrossrefWorkset) FirstGroup() (*IssueGroup, error) {
	row, err := worksetQueries.FirstGroup(context.Background(), workset.connection)
	return decodeWorksetGroup(row.Anchor, row.Date, err)
}

// Group resolves identity independently of the supplied anchor's synchronization date.
func (workset *CrossrefWorkset) Group(anchor Anchor) (*IssueGroup, error) {
	key, err := anchor.Issue.MarshalJSON()
	if err != nil {
		return nil, worksetStorageError(err)
	}
	row, err := worksetQueries.GroupByFingerprint(context.Background(), workset.connection, worksetdb.GroupByFingerprintParams{Fingerprint: storage.Text(key)})
	return decodeWorksetGroup(row.Anchor, row.Date, err)
}

// SyncLowerBound returns the UTC date of the earliest Crossref creation among the anchor's issue and the next older issue.
// Every later update of those works is no earlier than their creation, so the next incremental update filter still sees the whole boundary issue.
func (workset *CrossrefWorkset) SyncLowerBound(anchor Anchor) (*string, error) {
	key, err := anchor.Issue.MarshalJSON()
	if err != nil {
		return nil, worksetStorageError(err)
	}
	earliest, err := worksetQueries.EarliestCreatedFromGroup(context.Background(), workset.connection, worksetdb.EarliestCreatedFromGroupParams{Fingerprint: storage.Text(key)})
	if err != nil {
		return nil, worksetStorageError(err)
	}
	if earliest < 0 {
		return nil, nil
	}
	date := time.UnixMilli(earliest).UTC().Format(time.DateOnly)
	return &date, nil
}

// GroupDois returns up to three DOIs of the anchor's issue in key order.
func (workset *CrossrefWorkset) GroupDois(anchor Anchor) ([]string, error) {
	key, err := anchor.Issue.MarshalJSON()
	if err != nil {
		return nil, worksetStorageError(err)
	}
	dois, err := worksetQueries.GroupDois(context.Background(), workset.connection, worksetdb.GroupDoisParams{Fingerprint: storage.Text(key)})
	return dois, worksetStorageError(err)
}

// GroupContainingDois resolves the current issue of the first stored DOI still present in the collected works.
func (workset *CrossrefWorkset) GroupContainingDois(dois []string) (*IssueGroup, error) {
	for _, doi := range dois {
		row, err := worksetQueries.GroupByWorkKey(context.Background(), workset.connection, worksetdb.GroupByWorkKeyParams{Key: storage.Text("doi:" + doi)})
		group, err := decodeWorksetGroup(row.Anchor, row.Date, err)
		if err != nil || group != nil {
			return group, err
		}
	}
	return nil, nil
}

// decodeWorksetGroup validates a generated projection before decoding its anchor.
func decodeWorksetGroup(encoded *storage.Text, date storage.Text, err error) (*IssueGroup, error) {
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, worksetStorageError(err)
	}
	if encoded == nil {
		return nil, invalidWorkset("invalid Crossref workset metadata")
	}
	var anchor Anchor
	if json.Unmarshal([]byte(*encoded), &anchor) != nil {
		return nil, invalidWorkset("invalid Crossref workset metadata")
	}
	return &IssueGroup{anchor, string(date)}, nil
}

// HasUnknownGroups detects records without a safe issue identity before window selection.
func (workset *CrossrefWorkset) HasUnknownGroups() (bool, error) {
	result, err := worksetQueries.HasUnknownGroups(context.Background(), workset.connection)
	return result, worksetStorageError(err)
}

// Emit reads at most 225 works and 16 MiB, selecting whole issue groups by their maximum date.
func (workset *CrossrefWorkset) Emit(upper string, lower *string, after *EmissionKey) (resultValue1 EmissionPage, resultError error) {
	page := EmissionPage{Works: []any{}, After: clonePointer(after)}
	rank, sortDate, key, err := workset.emissionStart(after)
	if err != nil {
		return page, err
	}
	rows, err := workset.connection.QueryContext(context.Background(), worksetdb.EmissionRows, upper, lower, rank, sortDate, key)
	if err != nil {
		return page, worksetStorageError(err)
	}
	defer func() {
		if closeError := rows.Close(); closeError != nil {
			resultError = errors.Join(resultError, fmt.Errorf("close rows: %w", closeError))
		}
	}()
	var lookup *sql.Stmt
	defer func() {
		if lookup != nil {
			if err := lookup.Close(); err != nil {
				slog.Warn("cleanup.failed", "operation", "lookup.Close", "error", err)
			}
		}
	}()
	bytes := 0
	for rows.Next() {
		var rankValue, dateValue, keyValue any
		var size storage.Integer
		if err := rows.Scan(&rankValue, &dateValue, &keyValue, &size); err != nil {
			return page, worksetStorageError(err)
		}
		shouldStop, err := checkEmissionBudget(size, bytes, len(page.Works))
		if err != nil {
			return page, err
		}
		if shouldStop {
			page.HasMore = true
			break
		}
		if lookup == nil && len(page.Works) > 0 {
			lookup, err = workset.connection.PrepareContext(context.Background(), worksetdb.WorkPayload)
			if err != nil {
				return page, worksetStorageError(err)
			}
		}
		decoded, position, payloadBytes, err := workset.readEmissionWork(lookup, rankValue, dateValue, keyValue)
		if err != nil {
			return page, err
		}
		bytes += payloadBytes
		page.Works = append(page.Works, decoded)
		page.After = position
	}
	if err := rows.Err(); err != nil {
		return page, worksetStorageError(err)
	}
	return page, nil
}

// emissionStart validates cursor existence before deriving the indexed tuple position.
func (workset *CrossrefWorkset) emissionStart(after *EmissionKey) (int64, int64, string, error) {
	var rank, sortDate int64
	key := ""
	if after != nil {
		exists, err := worksetQueries.HasEmissionKey(context.Background(), workset.connection, worksetdb.HasEmissionKeyParams{Key: storage.Text(after.Key), GroupRank: storage.Integer(after.Rank), Date: storage.Text(after.Date)})
		if err != nil {
			return 0, 0, "", worksetStorageError(err)
		}
		if !exists {
			return 0, 0, "", invalidWorkset("Crossref emission key is not present in its verified workset")
		}
		rank, key = after.Rank, after.Key
		if parsed, err := strconv.ParseInt(strings.ReplaceAll(after.Date, "-", ""), 10, 64); err == nil {
			sortDate = -parsed
		}
	}
	return rank, sortDate, key, nil
}

// checkEmissionBudget rejects negative sizes and excludes over-budget rows before payload or cursor typing.
func checkEmissionBudget(size storage.Integer, usedBytes, count int) (bool, error) {
	if size < 0 {
		return false, worksetStorageError(errors.New("integer out of range"))
	}
	if count == 225 || int64(size) > 16*1024*1024-int64(usedBytes) {
		if count == 0 {
			return false, invalidWorkset("Crossref work exceeds the local emission size limit")
		}
		return true, nil
	}
	return false, nil
}

// readEmissionWork loads and decodes an admitted payload before validating its cursor field types.
func (workset *CrossrefWorkset) readEmissionWork(lookup *sql.Stmt, rankValue, dateValue, keyValue any) (any, *EmissionKey, int, error) {
	var payload, date, key storage.Text
	var rank storage.Integer
	var row *sql.Row
	if lookup == nil {
		row = workset.row(worksetdb.WorkPayload, keyValue)
	} else {
		row = lookup.QueryRowContext(context.Background(), keyValue)
	}
	if err := row.Scan(&payload); err != nil {
		return nil, nil, 0, worksetStorageError(err)
	}
	decoded, err := transport.ParseJSON([]byte(payload))
	if err != nil {
		return nil, nil, 0, invalidWorkset("invalid Crossref workset metadata")
	}
	if err := rank.Scan(rankValue); err != nil {
		return nil, nil, 0, worksetStorageError(err)
	}
	if err := date.Scan(dateValue); err != nil {
		return nil, nil, 0, worksetStorageError(err)
	}
	if err := key.Scan(keyValue); err != nil {
		return nil, nil, 0, worksetStorageError(err)
	}
	return decoded, &EmissionKey{int64(rank), string(date), string(key)}, len(payload), nil
}
