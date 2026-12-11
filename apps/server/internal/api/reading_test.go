package api

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/QianFuv/LitRadar/apps/server/internal/storage/favorites"
)

// TestReadingRoutesScopeMarksByAccount protects both basket and batched reads from cross-account access.
func TestReadingRoutesScopeMarksByAccount(t *testing.T) {
	auth, handlers, router, token := favoriteFixture(t)
	registerFixtureRoutes(t, router, handlers.readingRoutes())
	request := func(bearer, method, path, body string, want int) []byte {
		t.Helper()
		response := authRequest(router, method, path, body, bearer)
		if response.Code != want {
			t.Fatalf("%s %s: got %d, want %d: %.500s", method, path, response.Code, want, response.Body.String())
		}
		return response.Body.Bytes()
	}
	const save = `{"db_name":"a.sqlite","article_id":"9007199254740993","is_saved":true}`
	const check = `{"db_name":"a.sqlite","article_ids":["9007199254740993","37"]}`
	const basket = "/api/reading/basket"
	const batch = "/api/reading/check"
	const update = "/api/reading"
	request("", "PUT", update, save, 401)
	request("", "GET", basket, "", 401)
	request("", "POST", batch, check, 401)
	request(token, "PUT", update, `{"db_name":"a.sqlite","article_id":"1"}`, 400)
	request(token, "PUT", update, `{"db_name":"../a.sqlite","article_id":"1","is_saved":true}`, 400)
	request(token, "PUT", update, `{"db_name":"a.sqlite","article_id":"0","is_read":true}`, 422)
	request(token, "POST", batch, `{"db_name":"a.sqlite","article_ids":[`+strings.Repeat(`"1",`, 500)+`"2"]}`, 422)
	saved := request(token, "PUT", update, save, 200)
	if !strings.Contains(string(saved), `"article_id":"9007199254740993"`) {
		t.Fatal("article ID not encoded as decimal text", string(saved))
	}

	invite, err := auth.service.IssueInvite(t.Context(), 1, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	other, err := auth.service.Register(t.Context(), "reading_other", "long enough password", &invite.Code, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := auth.service.CreateTrustedToken(t.Context(), other.ID, "foreign", 3600, nil)
	if err != nil {
		t.Fatal(err)
	}
	if string(request(foreign.Token, "GET", basket, "", 200)) != "[]" || string(request(foreign.Token, "POST", batch, check, 200)) != "[]" {
		t.Fatal("another account saw private marks")
	}
	request(foreign.Token, "PUT", update, `{"db_name":"a.sqlite","article_id":"9007199254740993","is_saved":false,"is_read":true}`, 200)
	for _, data := range [][]byte{request(token, "GET", basket, "", 200), request(token, "POST", batch, check, 200)} {
		var states []favorites.ReadingState
		if err := json.Unmarshal(data, &states); err != nil {
			t.Fatal(err)
		}
		if len(states) != 1 || !states[0].IsSaved || states[0].IsRead || states[0].ArticleID != 9007199254740993 || states[0].DBName != "a.sqlite" {
			t.Fatal("another account overwrote private marks", states)
		}
	}
}
