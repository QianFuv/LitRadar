package favorites

import (
	"slices"
	"testing"

	"github.com/QianFuv/LitRadar/apps/server/internal/domain/identity"
)

// TestReadingStateMergesDevices verifies independent writes from two clients on one account.
func TestReadingStateMergesDevices(t *testing.T) {
	repository, _, owner := fixtureRepository(t)
	secondDevice := New(repository.auth)
	ctx := t.Context()
	const id identity.ID = 9007199254740993
	update := func(device *Repository, name string, read, saved *bool) ReadingState {
		t.Helper()
		state, err := device.UpdateReadingState(ctx, owner, ReadingUpdate{
			DBName: name, ArticleID: id, IsRead: read, IsSaved: saved,
		})
		if err != nil {
			t.Fatal(err)
		}
		return state
	}
	first := update(repository, "a.sqlite", nil, new(true))
	runSQL(t, repository, "UPDATE reading_states SET saved_at=1")
	second := update(secondDevice, "b.sqlite", nil, new(true))
	if repeated := update(repository, "a.sqlite", nil, new(true)); repeated != first {
		t.Fatal("repeated save changed article flags", repeated)
	}
	first = update(secondDevice, "a.sqlite", new(true), nil)
	if !first.IsRead || !first.IsSaved || second.IsRead {
		t.Fatal("reading in one database must retain its saved flag and leave the other alone", first, second)
	}
	basket, err := repository.ReadingBasket(ctx, owner)
	if err != nil || !slices.Equal(basket, []ReadingState{second, first}) {
		t.Fatal("repeated saves or read changes reordered the basket", basket, err)
	}
	first = update(repository, "a.sqlite", nil, new(false))
	rows, err := secondDevice.ReadingStates(ctx, owner, "a.sqlite", []identity.ID{id, id, 37})
	if err != nil || !slices.Equal(rows, []ReadingState{first}) || !first.IsRead || first.IsSaved {
		t.Fatal("removing from the basket must retain the read flag", rows, err)
	}
	update(repository, "a.sqlite", new(false), nil)
	rows, err = secondDevice.ReadingStates(ctx, owner, "a.sqlite", []identity.ID{id})
	if err != nil || rows == nil || len(rows) != 0 {
		t.Fatal("unmarked state was not removed", rows, err)
	}
}
