package api

import (
	"strings"
	"testing"
)

func TestReadingSelectionExport(t *testing.T) {
	_, handlers, router, token := favoriteFixture(t)
	registerFixtureRoutes(t, router, handlers.readingRoutes())
	const path = "/api/reading/export"
	const payload = `{"format":"ris","articles":[{"db_name":"first.sqlite","article_id":"41"},{"db_name":"second.sqlite","article_id":"43"}]}`
	response := authRequest(router, "POST", path, payload, token)
	if response.Code != 200 || strings.Count(response.Body.String(), "TY  -") != 2 || response.Header().Get("Content-Disposition") != `attachment; filename="selection.ris"` {
		t.Fatal(response.Code, response.Header(), response.Body.String())
	}
	if response = authRequest(router, "POST", path, payload, ""); response.Code != 401 {
		t.Fatal(response.Code)
	}
	if response = authRequest(router, "POST", path, `{"format":"ris","articles":[]}`, token); response.Code < 400 || response.Code >= 500 {
		t.Fatal(response.Code)
	}
}
