package state

import (
	"testing"
	"time"
)

type testRetainedItem struct {
	ID    string
	State string
}

func testRetainedVisible(it *testRetainedItem) bool {
	return it.State != "" && it.State != string(Removed)
}

func TestRetainedTable_lifecycleReconcileAndPurge(t *testing.T) {
	var tbl retainedTable[string, testRetainedItem]

	// Empty table: Get returns nil, Len is 0, Touch/MarkRemoved/MarkPresent/Purge/Reconcile/DeleteWhere are safe no-ops.
	if got := tbl.Get("missing"); got != nil {
		t.Fatalf("Get(missing) = %+v, want nil", got)
	}
	if tbl.Len() != 0 {
		t.Fatalf("empty Len() = %d, want 0", tbl.Len())
	}
	tbl.Touch("missing", at(1))
	tbl.MarkRemoved("missing", at(1))
	tbl.MarkPresent("missing")
	tbl.Purge(at(100), 10*time.Minute)

	// 1. Hidden-until-visible creation: created with State == "".
	h1 := tbl.GetOrCreate("hidden-del", func() testRetainedItem { return testRetainedItem{ID: "hidden-del"} })
	tbl.Touch("hidden-del", at(1))
	// Touch with older timestamp must not regress updatedAt.
	tbl.Touch("hidden-del", at(0.5))
	if h1 == nil || tbl.Get("hidden-del") != h1 {
		t.Fatalf("GetOrCreate/Get mismatch for hidden-del")
	}

	h2 := tbl.GetOrCreate("hidden-rec", func() testRetainedItem { return testRetainedItem{ID: "hidden-rec"} })
	tbl.Touch("hidden-rec", at(1))
	if h2 == nil {
		t.Fatal("hidden-rec nil")
	}

	// DeleteWhere on hidden entry drops it silently without invoking onDisappear.
	var disappeared []string
	tbl.DeleteWhere(func(k string, _ *testRetainedItem) bool { return k == "hidden-del" }, at(2), testRetainedVisible, func(v *testRetainedItem) {
		v.State = string(Removed)
		disappeared = append(disappeared, v.ID)
	})
	if tbl.Get("hidden-del") != nil || len(disappeared) != 0 {
		t.Fatalf("hidden DeleteWhere: item=%v disappeared=%v, want nil and none", tbl.Get("hidden-del"), disappeared)
	}

	// Reconcile drops stale hidden entry silently without invoking onDisappear.
	tbl.Reconcile(at(2), at(3), testRetainedVisible, func(v *testRetainedItem) {
		v.State = string(Removed)
		disappeared = append(disappeared, v.ID)
	})
	if tbl.Get("hidden-rec") != nil || len(disappeared) != 0 {
		t.Fatalf("hidden Reconcile: item=%v disappeared=%v, want nil and none", tbl.Get("hidden-rec"), disappeared)
	}

	// 2. Visible entries: one survives reconcile, one disappears via reconcile, one disappears via DeleteWhere.
	keep := tbl.GetOrCreate("keep", func() testRetainedItem { return testRetainedItem{ID: "keep"} })
	keep.State = "UP"
	tbl.Touch("keep", at(10))

	rec := tbl.GetOrCreate("rec", func() testRetainedItem { return testRetainedItem{ID: "rec"} })
	rec.State = "UP"
	tbl.Touch("rec", at(5))

	del := tbl.GetOrCreate("del", func() testRetainedItem { return testRetainedItem{ID: "del"} })
	del.State = "UP"
	tbl.Touch("del", at(10))

	// GetOrCreate on existing key returns same pointer without invoking init.
	if got := tbl.GetOrCreate("keep", func() testRetainedItem {
		t.Fatal("init called for existing key")
		return testRetainedItem{}
	}); got != keep {
		t.Fatalf("GetOrCreate returned different pointer for existing key")
	}

	// Reconcile since=at(8), now=at(12): "rec" disappears, "keep" and "del" stay visible.
	tbl.Reconcile(at(8), at(12), testRetainedVisible, func(v *testRetainedItem) {
		v.State = string(Removed)
		disappeared = append(disappeared, v.ID)
	})
	if len(disappeared) != 1 || disappeared[0] != "rec" {
		t.Fatalf("Reconcile disappeared = %v, want [rec]", disappeared)
	}
	if rec.State != string(Removed) || keep.State != "UP" {
		t.Fatalf("post-Reconcile states: rec=%q keep=%q", rec.State, keep.State)
	}

	// Second Reconcile must not re-disappear or prematurely delete already-REMOVED "rec".
	disappeared = nil
	tbl.Reconcile(at(15), at(16), testRetainedVisible, func(v *testRetainedItem) {
		v.State = string(Removed)
		disappeared = append(disappeared, v.ID)
	})
	if tbl.Get("rec") == nil {
		t.Fatal("already-REMOVED rec was dropped by second Reconcile before Purge")
	}
	// Note: keep and del were also < at(15), check del separately below using fresh entry;
	// instead let's touch keep & del first? Wait: keep & del WERE < at(15) above.
	// Reset by recreating fresh visibility on keep & del to test exact retention & re-appear.
	if len(disappeared) != 2 { // keep and del disappeared, rec did NOT re-disappear
		t.Fatalf("second Reconcile disappeared = %v, want [keep, del] (no duplicate rec)", disappeared)
	}

	// 3. Re-appear resets removedAt: bring "keep" back to UP via MarkPresent.
	keep.State = "UP"
	tbl.MarkPresent("keep")
	tbl.Touch("keep", at(17))

	// Bring "del" back to UP and test DeleteWhere on it.
	del.State = "UP"
	tbl.MarkPresent("del")
	tbl.Touch("del", at(17))

	disappeared = nil
	tbl.DeleteWhere(func(k string, _ *testRetainedItem) bool { return k == "del" || k == "rec" }, at(18), testRetainedVisible, func(v *testRetainedItem) {
		v.State = string(Removed)
		disappeared = append(disappeared, v.ID)
	})
	if len(disappeared) != 1 || disappeared[0] != "del" {
		t.Fatalf("DeleteWhere disappeared = %v, want [del] (rec already removed)", disappeared)
	}

	// 4. Retention before TTL and purge after TTL.
	const ttl = 10 * time.Minute
	// rec was removed at at(12), del at at(18).
	// At at(12)+ttl (exact boundary): neither purged.
	tbl.Purge(at(12).Add(ttl), ttl)
	if tbl.Get("rec") == nil || tbl.Get("del") == nil || tbl.Get("keep") == nil {
		t.Fatalf("Purge at exact boundary dropped an entry: len=%d", tbl.Len())
	}
	// At at(12)+ttl+1s: rec purged, del retained, re-appeared keep retained!
	tbl.Purge(at(12).Add(ttl+time.Second), ttl)
	if tbl.Get("rec") != nil {
		t.Fatal("rec was not purged after TTL")
	}
	if tbl.Get("del") == nil {
		t.Fatal("del purged before its own TTL")
	}
	if tbl.Get("keep") == nil {
		t.Fatal("re-appeared keep was purged despite MarkPresent resetting removedAt")
	}
	// At at(18)+ttl+1s: del purged, keep STILL retained!
	tbl.Purge(at(18).Add(ttl+time.Second), ttl)
	if tbl.Get("del") != nil {
		t.Fatal("del was not purged after TTL")
	}
	if tbl.Get("keep") == nil || tbl.Len() != 1 {
		t.Fatalf("keep must survive Purge after re-appear: len=%d", tbl.Len())
	}

	// 5. MarkRemoved directly sets removedAt and enables Purge after TTL; Range visits entries.
	var seen []string
	tbl.Range(func(k string, v *testRetainedItem) {
		seen = append(seen, k+":"+v.State)
	})
	if len(seen) != 1 || seen[0] != "keep:UP" {
		t.Fatalf("Range = %v, want [keep:UP]", seen)
	}
	keep.State = string(Removed)
	tbl.MarkRemoved("keep", at(100))
	tbl.Purge(at(100).Add(ttl), ttl)
	if tbl.Get("keep") == nil {
		t.Fatal("MarkRemoved entry purged at exact boundary")
	}
	tbl.Purge(at(100).Add(ttl+time.Second), ttl)
	if tbl.Get("keep") != nil || tbl.Len() != 0 {
		t.Fatalf("MarkRemoved entry not purged after TTL: len=%d", tbl.Len())
	}

	// 6. nil onDisappear callback is safe.
	n := tbl.GetOrCreate("nil-cb", func() testRetainedItem { return testRetainedItem{ID: "nil-cb", State: "UP"} })
	tbl.Touch("nil-cb", at(1))
	tbl.DeleteWhere(func(k string, _ *testRetainedItem) bool { return k == "nil-cb" }, at(2), testRetainedVisible, nil)
	n.State = string(Removed)
	tbl.Purge(at(2).Add(ttl+time.Second), ttl)
	if tbl.Len() != 0 {
		t.Fatalf("nil-cb entry not purged: len=%d", tbl.Len())
	}
}

func TestRetainedTable_GetOrRevive_resetsOnceOnRevival(t *testing.T) {
	type item struct {
		ID    string
		State string
		Extra string
	}
	var tbl retainedTable[string, item]
	v := tbl.GetOrRevive("k", func() item { return item{ID: "k"} })
	v.State, v.Extra = "UP", "old"
	tbl.Touch("k", at(1))
	tbl.DeleteWhere(func(k string, _ *item) bool { return k == "k" }, at(2),
		func(it *item) bool { return it.State != "" && it.State != string(Removed) },
		func(it *item) { it.State = string(Removed) })

	// First call on retained REMOVED entry resets val via init and clears removedAt.
	initCalls := 0
	rev := tbl.GetOrRevive("k", func() item { initCalls++; return item{ID: "k"} })
	if initCalls != 1 || rev.State != "" || rev.Extra != "" {
		t.Fatalf("first GetOrRevive: initCalls=%d rev=%+v, want 1 and blank", initCalls, *rev)
	}
	rev.Extra = "new-pre-state"

	// Second call (e.g. state leaf arriving later) must NOT wipe rev.Extra!
	rev2 := tbl.GetOrRevive("k", func() item { initCalls++; return item{ID: "k"} })
	if initCalls != 1 || rev2.Extra != "new-pre-state" {
		t.Fatalf("second GetOrRevive wiped pre-state field: initCalls=%d rev2=%+v", initCalls, *rev2)
	}
	rev2.State = "UP"
	// Purge after TTL must NOT drop the revived entry because removedAt was cleared on revival.
	tbl.Purge(at(2).Add(20*time.Minute), 10*time.Minute)
	if got := tbl.Get("k"); got == nil || got.State != "UP" || got.Extra != "new-pre-state" {
		t.Fatalf("revived entry purged or corrupted: %+v", got)
	}
}
