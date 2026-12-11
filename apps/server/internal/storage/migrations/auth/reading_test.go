package auth

import "testing"

// TestReadingMigrationPreservesAccounts upgrades an existing account and verifies state cleanup.
func TestReadingMigrationPreservesAccounts(t *testing.T) {
	filename, connection := historicalDatabase(t, 23)
	mustExecute(t, connection, "INSERT INTO users(username,password_hash,salt,created_at,updated_at) VALUES('reader','hash','salt',1,1)")
	if _, err := Migrate(t.Context(), filename); err != nil {
		t.Fatal(err)
	}
	mustExecute(t, connection, "INSERT INTO reading_states VALUES(1,'a.sqlite',42,1,0)")
	if _, err := Migrate(t.Context(), filename); err != nil {
		t.Fatal(err)
	}
	if scalar[int](t, connection, "SELECT count(*) FROM reading_states JOIN users ON users.id=reading_states.user_id WHERE username='reader'") != 1 {
		t.Fatal("the second migration lost reading state or account ownership")
	}
	if err := execute(t.Context(), connection, "INSERT INTO reading_states VALUES(1,'b.sqlite',42,0,0)"); err == nil {
		t.Fatal("empty reading state accepted")
	}
	mustExecute(t, connection, "DELETE FROM users WHERE id=1")
	if scalar[int](t, connection, "SELECT count(*) FROM reading_states") != 0 {
		t.Fatal("reading states did not cascade")
	}
}
