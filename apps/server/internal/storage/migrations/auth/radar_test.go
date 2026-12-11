package auth

import (
	"fmt"
	"strings"
	"testing"

	"github.com/QianFuv/LitRadar/apps/server/internal/storage/sqlc/deliverydb"
)

// TestRadarIndexBoundsHistoryReads checks the production query on fresh and upgraded schemas.
func TestRadarIndexBoundsHistoryReads(t *testing.T) {
	for _, version := range []int{0, 24} {
		t.Run(fmt.Sprint(version), func(t *testing.T) {
			filename, connection := historicalDatabase(t, version)
			if version == 24 {
				mustExecute(t, connection, `INSERT INTO delivery_runs
				    (external_id, workflow, scope_key, db_name, trigger_kind, mode, status, created_at, updated_at, finished_at)
				    VALUES ('fixture', 'push', 'a', 'a', 'scheduled', 'execute', 'completed', 1, 2, 2);
				    INSERT INTO delivery_run_items
				    (delivery_run_id, item_kind, item_key, user_id, status, result_json, created_at, updated_at, finished_at)
				    VALUES (1, 'subscriber', 'member', 1, 'succeeded', '{"selected_article_ids":[7]}', 1, 2, 2)`)
			}
			if summary, err := Migrate(t.Context(), filename); err != nil || summary != (Summary{version, SchemaVersion}) {
				t.Fatalf("upgrade: %+v %v", summary, err)
			}
			if version == 24 && scalar[string](t, connection, "SELECT result_json FROM delivery_run_items") != `{"selected_article_ids":[7]}` {
				t.Fatal("upgrade changed a previous selection")
			}
			rows, err := connection.QueryContext(t.Context(), "EXPLAIN QUERY PLAN "+deliverydb.RecentRecommendationBatches, 1)
			if err != nil {
				t.Fatal(err)
			}
			defer func() {
				if err := rows.Close(); err != nil {
					t.Error(err)
				}
			}()
			hasIndex := false
			for rows.Next() {
				var detail string
				var id, parent, unused int
				if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
					t.Fatal(err)
				}
				hasIndex = hasIndex || strings.Contains(detail, "idx_delivery_subscriber_recent")
				if strings.Contains(detail, "TEMP B-TREE") {
					t.Fatal("recommendation history must not sort the entire delivery history", detail)
				}
			}
			if err := rows.Err(); err != nil || !hasIndex {
				t.Fatal("recommendation history needs the subscriber index", err)
			}
			if summary, err := Migrate(t.Context(), filename); err != nil || summary != (Summary{SchemaVersion, SchemaVersion}) {
				t.Fatalf("repeat upgrade: %+v %v", summary, err)
			}
		})
	}
}

// TestRadarIndexFailureRetainsVersion verifies an index collision rolls back the migration.
func TestRadarIndexFailureRetainsVersion(t *testing.T) {
	filename, connection := historicalDatabase(t, 24)
	mustExecute(t, connection, "CREATE TABLE idx_delivery_subscriber_recent(marker TEXT)")
	if _, err := Migrate(t.Context(), filename); err == nil || scalar[int](t, connection, "PRAGMA user_version") != 24 {
		t.Fatal("index collision must leave the previous version intact")
	}
}
