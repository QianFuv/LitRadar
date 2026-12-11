package api

import (
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

// TestRadarRecommendationsStayPrivate checks owner isolation, delivery status, and legacy summaries.
func TestRadarRecommendationsStayPrivate(t *testing.T) {
	_, auth, router, admin, member := trackingFixture(t)
	const path = "/api/tracking/recommendations"
	if response := authRequest(router, "GET", path, "", ""); response.Code != 401 {
		t.Fatalf("anonymous request returned %d", response.Code)
	}
	if response := authRequest(router, "GET", path, "", member); response.Code != 200 || strings.TrimSpace(response.Body.String()) != "[]" {
		t.Fatal(response.Code, response.Body.String())
	}
	err := auth.repository.WithConnection(t.Context(), func(connection *sql.Conn) error {
		_, err := connection.ExecContext(t.Context(), `
			INSERT INTO delivery_runs
			(id, external_id, workflow, scope_key, db_name, trigger_kind, mode, user_id, status, created_at, updated_at, finished_at)
			VALUES
			(1,'r1','notify','a','a.sqlite','scheduled','execute',NULL,'completed',1,10,10),
			(2,'r2','push','b','b.sqlite','scheduled','execute',2,'completed',1,30,30),
			(3,'r3','notify','c','c.sqlite','scheduled','execute',2,'unknown',1,20,20),
			(4,'r4','notify','d','d.sqlite','scheduled','dry_run',NULL,'completed',1,50,50);
			INSERT INTO delivery_run_items
			(id, delivery_run_id, item_kind, item_key, user_id, status, result_json, created_at, updated_at, finished_at)
			VALUES
			(1,1,'subscriber','1',1,'succeeded','{"selected_article_ids":[99],"summary":"admin-only"}',1,10,10),
			(2,1,'subscriber','2',2,'succeeded','{"selected_article_ids":[9007199254740993],"folder_synced_count":0,"message_id":"private-id"}',1,10,10),
			(3,2,'subscriber','2',2,'succeeded','{"selected_article_ids":[33,22],"folder_synced_count":2,"summary":"member-only","message_content":"private-body","pushplus_token":"private-token"}',1,30,30),
			(4,3,'subscriber','2',2,'unknown','{"selected_article_ids":[11],"folder_synced_count":1,"message_id":null}',1,20,20),
			(5,4,'subscriber','2',2,'succeeded','{"selected_article_ids":[55]}',1,50,50),
			(6,2,'subscriber','1',1,'succeeded','{"selected_article_ids":[88]}',1,40,40)`)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	response := authRequest(router, "GET", path, "", member)
	var batches []struct {
		ID         string   `json:"id"`
		DBName     string   `json:"db_name"`
		Trigger    string   `json:"trigger"`
		ArticleIDs []string `json:"article_ids"`
		Summary    string   `json:"summary"`
		Folder     int      `json:"folder_synced_count"`
		Pushplus   string   `json:"pushplus_status"`
		FinishedAt float64  `json:"finished_at"`
	}
	if response.Code != 200 || strings.Contains(response.Body.String(), "private-") || strings.Contains(response.Body.String(), "admin-only") {
		t.Fatal("unexpected private data or response", response.Code)
	}
	if err := json.Unmarshal(response.Body.Bytes(), &batches); err != nil || len(batches) != 3 {
		t.Fatal(err, response.Body.String())
	}
	if first := batches[0]; first.ID != "3" || first.Trigger != "manual" || first.DBName != "b.sqlite" || first.FinishedAt != 30 || first.Folder != 2 || first.Pushplus != "not_sent" || first.Summary != "member-only" || !slices.Equal(first.ArticleIDs, []string{"33", "22"}) {
		t.Fatalf("manual selection changed: %+v", first)
	}
	if second := batches[1]; second.Trigger != "manual" || second.Folder != 1 || second.Pushplus != "unknown" {
		t.Fatalf("ambiguous external send changed: %+v", second)
	}
	if third := batches[2]; third.Trigger != "scheduled" || third.Pushplus != "sent" || third.Summary != "" || !slices.Equal(third.ArticleIDs, []string{"9007199254740993"}) {
		t.Fatalf("legacy selection changed: %+v", third)
	}
	response = authRequest(router, "GET", path, "", admin)
	if err := json.Unmarshal(response.Body.Bytes(), &batches); response.Code != 200 || err != nil || len(batches) != 1 || batches[0].Summary != "admin-only" {
		t.Fatal("administrators must also see only their own selections", response.Code, err)
	}
}
