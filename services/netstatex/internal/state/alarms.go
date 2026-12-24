package state

import (
	"sort"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

const (
	alarmStateActive  = "ACTIVE"
	alarmStateCleared = "CLEARED"
)

type alarmsStore struct {
	store  *Store
	alarms retainedTable[string, Alarm]
}

func alarmVisible(a *Alarm) bool {
	return a.State == alarmStateActive
}

func alarmRecorded(a *Alarm) bool {
	return a.State != ""
}

func alarmHasContent(a *Alarm) bool {
	return a.Severity != "" || a.Text != "" || a.Resource != ""
}

func cloneAlarm(a *Alarm) Alarm {
	cp := *a
	cp.TimeCreated = cloneTimePtr(a.TimeCreated)
	return cp
}

func alarmSeverityRank(sev string) int {
	switch sev {
	case "CRITICAL":
		return 0
	case "MAJOR":
		return 1
	case "MINOR":
		return 2
	case "WARNING":
		return 3
	default:
		return 4
	}
}

func sortAlarms(out []Alarm) {
	sort.Slice(out, func(i, j int) bool {
		ai, aj := out[i].State == alarmStateActive, out[j].State == alarmStateActive
		if ai != aj {
			return ai
		}
		ri, rj := alarmSeverityRank(out[i].Severity), alarmSeverityRank(out[j].Severity)
		if ri != rj {
			return ri < rj
		}
		return out[i].ID < out[j].ID
	})
}

func (dev *device) alarmsDomainState() TelemetryState {
	if dom := dev.domains[semantic.DomainAlarms]; dom != nil {
		return dom.state
	}
	return Unknown
}

func (al *alarmsStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	var changes map[string]string
	var order []string
	record := func(id, chg string) {
		if !ctx.hasSink || chg == "" {
			return
		}
		if changes == nil {
			changes = map[string]string{}
		}
		prev := changes[id]
		if prev == "" {
			order = append(order, id)
		}
		if rank(chg) > rank(prev) {
			changes[id] = chg
		}
	}
	flush := func() {
		if !ctx.hasSink || len(order) == 0 {
			return
		}
		telState := dev.alarmsDomainState()
		for _, id := range order {
			a := al.alarms.Get(id)
			if a == nil || !alarmRecorded(a) {
				continue
			}
			cp := cloneAlarm(a)
			cp.TelemetryState = telState
			ctx.events = append(ctx.events, Event{
				Kind:   AlarmUpdate,
				Device: dev.Name,
				At:     cp.LastUpdate,
				Alarm:  &cp,
				Change: changes[id],
			})
		}
		clear(changes)
		order = order[:0]
	}

	for _, o := range batch {
		if o.Delete && o.Field == "" {
			flush()
			var cleared []Alarm
			pred := func(k string, _ *Alarm) bool {
				return o.NeighborKey == "" || k == o.NeighborKey
			}
			al.alarms.DeleteWhere(pred, o.RecvTS, alarmVisible, func(a *Alarm) {
				a.State = alarmStateCleared
				if o.RecvTS.After(a.LastUpdate) {
					a.LastUpdate = o.RecvTS
				}
				if ctx.hasSink {
					cp := cloneAlarm(a)
					cleared = append(cleared, cp)
				}
			})
			if ctx.hasSink && len(cleared) > 0 {
				sortAlarms(cleared)
				telState := dev.alarmsDomainState()
				for i := range cleared {
					cleared[i].TelemetryState = telState
					cp := cleared[i]
					ctx.events = append(ctx.events, Event{
						Kind:   AlarmUpdate,
						Device: dev.Name,
						At:     cp.LastUpdate,
						Alarm:  &cp,
						Change: "disappeared",
					})
				}
			}
			continue
		}

		id := o.NeighborKey
		if id == "" {
			continue
		}
		a := al.alarms.Get(id)
		if a == nil {
			if o.Delete {
				continue
			}
			a = al.alarms.GetOrCreate(id, func() Alarm {
				return Alarm{Device: dev.Name, ID: id}
			})
		}
		al.alarms.Touch(id, o.RecvTS)
		if o.RecvTS.After(a.LastUpdate) {
			a.LastUpdate = o.RecvTS
		}

		wasVisible := alarmVisible(a)
		var contentUpdated bool
		var mutated bool

		switch o.Field {
		case semantic.AlarmID:
			// a.ID is pinned to NeighborKey (the retainedTable key); Touch/LastUpdate already ran.
		case semantic.AlarmResource:
			val := ""
			if !o.Delete {
				val = o.Str
				contentUpdated = true
			}
			if a.Resource != val {
				a.Resource = val
				mutated = true
			}
		case semantic.AlarmSeverity:
			if !o.Delete {
				contentUpdated = true
				if a.Severity != o.Str {
					a.Severity = o.Str
					mutated = true
				}
			}
		case semantic.AlarmText:
			val := ""
			if !o.Delete {
				val = o.Str
				contentUpdated = true
			}
			if a.Text != val {
				a.Text = val
				mutated = true
			}
		case semantic.AlarmTypeID:
			val := ""
			if !o.Delete {
				val = o.Str
			}
			if a.TypeID != val {
				a.TypeID = val
				mutated = true
			}
		case semantic.AlarmTimeCreated:
			if applyEpochFact(&a.TimeCreated, o) {
				mutated = true
			}
		}

		if !wasVisible {
			if (a.State == "" && alarmHasContent(a)) || (a.State == alarmStateCleared && contentUpdated && alarmHasContent(a)) {
				a.State = alarmStateActive
				al.alarms.MarkPresent(id)
				record(id, "appeared")
			}
		} else if mutated {
			record(id, "changed")
		}
	}
	flush()
}

func (al *alarmsStore) Reconcile(dev *device, since, now time.Time, _ *applyCtx) []Event {
	var disappeared []Alarm
	al.alarms.Reconcile(since, now, alarmVisible, func(a *Alarm) {
		a.State = alarmStateCleared
		if now.After(a.LastUpdate) {
			a.LastUpdate = now
		}
		disappeared = append(disappeared, cloneAlarm(a))
	})
	if len(disappeared) == 0 {
		return nil
	}
	sortAlarms(disappeared)
	telState := dev.alarmsDomainState()
	events := make([]Event, len(disappeared))
	for i := range disappeared {
		disappeared[i].TelemetryState = telState
		cp := disappeared[i]
		events[i] = Event{
			Kind:   AlarmUpdate,
			Device: dev.Name,
			At:     cp.LastUpdate,
			Alarm:  &cp,
			Change: "disappeared",
		}
	}
	return events
}

func (al *alarmsStore) Tick(_ *device, now time.Time) []Event {
	al.alarms.Purge(now, al.store.opts.LLDPRemovedRetention)
	return nil
}

// Alarms returns a deep-copied snapshot of all active and retained cleared
// alarms on one device, ordered active-first, severity rank, then ID.
func (s *Store) Alarms(device string) ([]Alarm, bool) {
	dev := s.getDevice(device)
	if dev == nil {
		return nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	return s.alarmsOf(dev), true
}

func (s *Store) alarmsOf(dev *device) []Alarm {
	as, _ := dev.stores[semantic.DomainAlarms].(*alarmsStore)
	if as == nil {
		return []Alarm{}
	}
	telState := dev.alarmsDomainState()
	out := make([]Alarm, 0, as.alarms.Len())
	as.alarms.Range(func(_ string, a *Alarm) {
		if !alarmRecorded(a) {
			return
		}
		cp := cloneAlarm(a)
		cp.TelemetryState = telState
		out = append(out, cp)
	})
	sortAlarms(out)
	return out
}

// AllAlarms returns alarms across all devices sorted by device name, then
// active-first, severity rank, then alarm ID.
func (s *Store) AllAlarms() []Alarm {
	out := []Alarm{}
	for _, dev := range s.sortedDevices() {
		dev.mu.RLock()
		if !dev.removed {
			out = append(out, s.alarmsOf(dev)...)
		}
		dev.mu.RUnlock()
	}
	return out
}
