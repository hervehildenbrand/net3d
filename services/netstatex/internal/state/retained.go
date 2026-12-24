package state

import "time"

type retainedEntry[V any] struct {
	val       V
	updatedAt time.Time
	removedAt time.Time
}

// retainedTable holds keyed protocol entities that start hidden until their
// state leaf arrives, transition to REMOVED on explicit delete or resync miss,
// remain listed for a retention window, and are purged after TTL expiry.
type retainedTable[K comparable, V any] struct {
	items map[K]*retainedEntry[V]
}

// Get returns a pointer to the stored value for k, or nil if absent.
func (t *retainedTable[K, V]) Get(k K) *V {
	if e := t.items[k]; e != nil {
		return &e.val
	}
	return nil
}

// GetOrCreate returns the existing value pointer for k or inserts a new entry
// initialized by init. The backing map is allocated lazily on first insert.
func (t *retainedTable[K, V]) GetOrCreate(k K, init func() V) *V {
	if e := t.items[k]; e != nil {
		return &e.val
	}
	if t.items == nil {
		t.items = map[K]*retainedEntry[V]{}
	}
	e := &retainedEntry[V]{val: init()}
	t.items[k] = e
	return &e.val
}

// GetOrRevive behaves like GetOrCreate, except when an existing entry is
// retained as removed (!removedAt.IsZero()): it resets val via init and clears
// removedAt once so subsequent leaves in the revival accumulate on a clean slate.
func (t *retainedTable[K, V]) GetOrRevive(k K, init func() V) *V {
	if e := t.items[k]; e != nil {
		if !e.removedAt.IsZero() {
			e.val = init()
			e.removedAt = time.Time{}
		}
		return &e.val
	}
	if t.items == nil {
		t.items = map[K]*retainedEntry[V]{}
	}
	e := &retainedEntry[V]{val: init()}
	t.items[k] = e
	return &e.val
}

// Touch advances the entry's last-update timestamp when ts is newer.
func (t *retainedTable[K, V]) Touch(k K, ts time.Time) {
	if e := t.items[k]; e != nil && ts.After(e.updatedAt) {
		e.updatedAt = ts
	}
}

// MarkPresent clears any prior removal timestamp when an entry re-appears.
func (t *retainedTable[K, V]) MarkPresent(k K) {
	if e := t.items[k]; e != nil {
		e.removedAt = time.Time{}
	}
}

// MarkRemoved stamps k's removal time so Purge drops it after retention elapses.
func (t *retainedTable[K, V]) MarkRemoved(k K, now time.Time) {
	if e := t.items[k]; e != nil {
		e.removedAt = now
	}
}

// Reconcile drops unseen hidden entries and marks unseen visible entries
// removed as of now, invoking onDisappear on each newly disappeared entry.
func (t *retainedTable[K, V]) Reconcile(since, now time.Time, isVisible func(*V) bool, onDisappear func(*V)) {
	for k, e := range t.items {
		if !e.updatedAt.Before(since) {
			continue
		}
		t.removeEntry(k, e, now, isVisible, onDisappear)
	}
}

// DeleteWhere drops matching hidden entries silently and marks matching visible
// entries removed as of now, invoking onDisappear on each newly disappeared entry.
func (t *retainedTable[K, V]) DeleteWhere(pred func(K, *V) bool, now time.Time, isVisible func(*V) bool, onDisappear func(*V)) {
	for k, e := range t.items {
		if !pred(k, &e.val) {
			continue
		}
		t.removeEntry(k, e, now, isVisible, onDisappear)
	}
}

func (t *retainedTable[K, V]) removeEntry(k K, e *retainedEntry[V], now time.Time, isVisible func(*V) bool, onDisappear func(*V)) {
	switch {
	case isVisible(&e.val):
		e.removedAt = now
		if onDisappear != nil {
			onDisappear(&e.val)
		}
	case e.removedAt.IsZero():
		delete(t.items, k)
	}
}

// Purge deletes entries that have been removed for longer than retention.
func (t *retainedTable[K, V]) Purge(now time.Time, retention time.Duration) {
	for k, e := range t.items {
		if !e.removedAt.IsZero() && now.Sub(e.removedAt) > retention {
			delete(t.items, k)
		}
	}
}

// Len returns the number of entries currently in the table (hidden, visible, and retained).
func (t *retainedTable[K, V]) Len() int {
	return len(t.items)
}

// Range visits every entry in the table.
func (t *retainedTable[K, V]) Range(fn func(K, *V)) {
	for k, e := range t.items {
		fn(k, &e.val)
	}
}
