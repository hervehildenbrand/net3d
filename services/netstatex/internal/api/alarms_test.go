package api

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func alarmsFixtureStore() (*state.Store, *Journal) {
	j := NewJournal(64)
	st := state.New(state.Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, j)
	st.AddDevice(state.Device{
		Name: "r2", Platform: "juniper-junos-evo", Address: "192.0.2.2:50051",
		Domains: []semantic.Domain{semantic.DomainAlarms},
	})
	st.AddDevice(state.Device{
		Name: "r1", Platform: "cisco-iosxr", Address: "192.0.2.1:57400",
		Domains: []semantic.Domain{semantic.DomainAlarms},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A-min", Field: semantic.AlarmSeverity, Str: "MINOR", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A-min", Field: semantic.AlarmText, Str: "Minor issue", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "B-crit", Field: semantic.AlarmSeverity, Str: "CRITICAL", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "B-crit", Field: semantic.AlarmResource, Str: "0/RP0/CPU0", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "B-crit", Field: semantic.AlarmTypeID, Str: "SMART_LIC_COMM_FAIL", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "B-crit", Field: semantic.AlarmTimeCreated, Uint: 1780617537, RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r2", NeighborKey: "EVO-1", Field: semantic.AlarmSeverity, Str: "CUSTOM_SEV", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r2", NeighborKey: "EVO-1", Field: semantic.AlarmTimeCreated, Uint: 1796536801000000000, RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r2", NeighborKey: "EVO-CLR", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: t0},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r2", NeighborKey: "EVO-CLR", Delete: true, RecvTS: t0.Add(time.Second)},
	})
	return st, j
}

func TestAlarmsREST_allAndPerDevice(t *testing.T) {
	st, j := alarmsFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)

	code, body := get(t, h, "/api/v1/alarms")
	if code != 200 {
		t.Fatalf("/api/v1/alarms: code=%d body=%s", code, body)
	}
	var all []AlarmDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 4 {
		t.Fatalf("all=%+v err=%v", all, err)
	}
	// Sorted by device (r1 before r2), active first, severity rank, then ID.
	if all[0].Device != "r1" || all[0].ID != "B-crit" || all[0].State != "ACTIVE" {
		t.Fatalf("all[0] = %+v, want r1/B-crit ACTIVE", all[0])
	}
	if all[0].TimeCreated == nil || all[0].TimeCreated.Unix() != 1780617537 {
		t.Fatalf("all[0].TimeCreated = %v", all[0].TimeCreated)
	}
	if all[1].Device != "r1" || all[1].ID != "A-min" {
		t.Fatalf("all[1] = %+v, want r1/A-min", all[1])
	}
	if all[2].Device != "r2" || all[2].ID != "EVO-1" || all[2].State != "ACTIVE" {
		t.Fatalf("all[2] = %+v, want r2/EVO-1 ACTIVE", all[2])
	}
	if all[3].Device != "r2" || all[3].ID != "EVO-CLR" || all[3].State != "CLEARED" {
		t.Fatalf("all[3] = %+v, want r2/EVO-CLR CLEARED", all[3])
	}

	code, body = get(t, h, "/api/v1/devices/r1/alarms")
	if code != 200 {
		t.Fatalf("/api/v1/devices/r1/alarms: code=%d body=%s", code, body)
	}
	var r1 []AlarmDTO
	if err := json.Unmarshal([]byte(body), &r1); err != nil || len(r1) != 2 {
		t.Fatalf("r1=%+v err=%v", r1, err)
	}
	if r1[0].ID != "B-crit" || r1[1].ID != "A-min" {
		t.Fatalf("r1 sort = %+v", r1)
	}

	code, body = get(t, h, "/api/v1/devices/unknown/alarms")
	if code != 404 || !strings.Contains(body, `"DEVICE_NOT_FOUND"`) || !strings.Contains(body, `device \"unknown\" does not exist`) {
		t.Fatalf("unknown device: code=%d body=%s", code, body)
	}
	if kind := reflect.TypeOf(AlarmDTO{}.TelemetryState).Kind(); kind != reflect.String {
		t.Fatalf("AlarmDTO.TelemetryState kind = %s, want string", kind)
	}
	// Verify alarmDTO normalizes non-UTC LastUpdate to UTC.
	nonUTC := time.Date(2026, 12, 1, 12, 0, 0, 0, time.FixedZone("CET", 3600))
	dto := alarmDTO(state.Alarm{Device: "r1", ID: "Z1", State: "ACTIVE", TelemetryState: state.Live, LastUpdate: nonUTC})
	if dto.LastUpdate.Location() != time.UTC {
		t.Fatalf("alarmDTO.LastUpdate location = %v, want UTC", dto.LastUpdate.Location())
	}
}

func TestAlarmsJournal_recordsTransitions(t *testing.T) {
	st, j := alarmsFixtureStore()
	p := j.Since(0, "", 100)
	var got []string
	for _, ev := range p.Events {
		if ev.Type == "alarm" {
			if ev.Domain != "alarms" {
				t.Fatalf("alarm event missing domain=alarms: %+v", ev)
			}
			got = append(got, ev.Device+":"+ev.NeighborID+":"+ev.Change)
		}
	}
	if len(got) != 5 {
		t.Fatalf("alarm journal events = %v, want 5 transitions (4 appeared + 1 disappeared)", got)
	}

	// Update severity on r1/A-min -> emits changed with Field="severity", From="MINOR", To="MAJOR".
	seq := p.Newest
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A-min", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: t0.Add(2 * time.Second)},
	})
	p2 := j.Since(seq, "r1", 100)
	if len(p2.Events) != 1 || p2.Events[0].Type != "alarm" || p2.Events[0].Domain != "alarms" ||
		p2.Events[0].Change != "changed" || p2.Events[0].Field != "severity" ||
		p2.Events[0].From != "MINOR" || p2.Events[0].To != "MAJOR" {
		t.Fatalf("severity change journal = %+v", p2.Events)
	}
	seq = p2.Newest

	// Non-severity metadata edits (text, resource, type_id) emit exact field/from/to, NOT field="severity".
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A-min", Field: semantic.AlarmText, Str: "Escalated issue", RecvTS: t0.Add(3 * time.Second)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A-min", Field: semantic.AlarmResource, Str: "0/0/CPU0", RecvTS: t0.Add(3 * time.Second)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A-min", Field: semantic.AlarmTypeID, Str: "FAN_FAIL", RecvTS: t0.Add(3 * time.Second)},
	})
	p3 := j.Since(seq, "r1", 100)
	if len(p3.Events) != 3 {
		t.Fatalf("metadata edits journal = %+v, want 3 entries", p3.Events)
	}
	wantMeta := []struct{ field, from, to string }{
		{"text", "Minor issue", "Escalated issue"},
		{"resource", "", "0/0/CPU0"},
		{"type_id", "", "FAN_FAIL"},
	}
	for i, w := range wantMeta {
		ev := p3.Events[i]
		if ev.Change != "changed" || ev.Field != w.field || ev.From != w.from || ev.To != w.to {
			t.Fatalf("meta[%d] = %+v, want field=%q from=%q to=%q", i, ev, w.field, w.from, w.to)
		}
	}
	seq = p3.Newest

	// Disappear clears tracked alarm cleanly and prunes journalDev state so re-appear emits "appeared".
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A-min", Delete: true, RecvTS: t0.Add(4 * time.Second)},
	})
	p4 := j.Since(seq, "r1", 100)
	if len(p4.Events) != 1 || p4.Events[0].Change != "disappeared" || p4.Events[0].Field != "" || p4.Events[0].From != "" || p4.Events[0].To != "" {
		t.Fatalf("disappeared journal = %+v, want clean disappeared", p4.Events)
	}
	seq = p4.Newest

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A-min", Field: semantic.AlarmSeverity, Str: "CRITICAL", RecvTS: t0.Add(5 * time.Second)},
	})
	p5 := j.Since(seq, "r1", 100)
	if len(p5.Events) != 1 || p5.Events[0].Change != "appeared" || p5.Events[0].Field != "severity" || p5.Events[0].To != "CRITICAL" {
		t.Fatalf("re-appear journal = %+v, want clean appeared", p5.Events)
	}
	seq = p5.Newest

	// ev.Removed prunes alarm tracking so subsequent event is treated as fresh appeared.
	j.Publish(state.Event{
		Kind:    state.AlarmUpdate,
		Device:  "r1",
		At:      t0.Add(6 * time.Second),
		Removed: true,
		Alarm:   &state.Alarm{Device: "r1", ID: "A-min", State: "ACTIVE", Severity: "CRITICAL"},
	})
	if evs := j.Since(seq, "r1", 100).Events; len(evs) != 0 {
		t.Fatalf("Removed without Change emitted journal entries: %+v", evs)
	}
	j.Publish(state.Event{
		Kind:   state.AlarmUpdate,
		Device: "r1",
		At:     t0.Add(7 * time.Second),
		Change: "changed",
		Alarm:  &state.Alarm{Device: "r1", ID: "A-min", State: "ACTIVE", Severity: "MAJOR"},
	})
	p6 := j.Since(seq, "r1", 100)
	if len(p6.Events) != 1 || p6.Events[0].Change != "appeared" {
		t.Fatalf("after Removed prune = %+v, want fresh appeared", p6.Events)
	}
}

func TestAlarmsPrometheus_boundedSeverityAndClearsExcluded(t *testing.T) {
	st, _ := alarmsFixtureStore()
	c := NewCollector(st, stats{})
	want := `
# HELP network_device_alarms_active Number of currently active device alarms by device and severity.
# TYPE network_device_alarms_active gauge
network_device_alarms_active{device="r1",severity="CRITICAL"} 1
network_device_alarms_active{device="r1",severity="MINOR"} 1
network_device_alarms_active{device="r2",severity="UNKNOWN"} 1
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), "network_device_alarms_active"); err != nil {
		t.Fatal(err)
	}

	reg := prometheus.NewPedanticRegistry()
	reg.MustRegister(c)
	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	for _, mf := range mfs {
		if mf.GetName() != "network_device_alarms_active" {
			continue
		}
		for _, m := range mf.GetMetric() {
			if len(m.GetLabel()) != 2 {
				t.Fatalf("unexpected labels on %s: %+v", mf.GetName(), m.GetLabel())
			}
			for _, lp := range m.GetLabel() {
				if lp.GetName() != "device" && lp.GetName() != "severity" {
					t.Fatalf("unbounded or unexpected label %q", lp.GetName())
				}
			}
		}
	}
}

func TestAlarmsWS_snapshotAndLiveUpdates(t *testing.T) {
	_, st, srv := newHubServer(t)
	st.AddDevice(state.Device{
		Name: "r1", Platform: "cisco-iosxr", Address: "192.0.2.1:57400",
		Domains: []semantic.Domain{semantic.DomainAlarms},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A1", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A1", Field: semantic.AlarmText, Str: "Fan fault", RecvTS: t0},
	})

	ws := dial(t, srv)
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"r1"}, "metrics": []string{"alarms.*"}, "snapshot": true}})
	if ack := ws.read(); ack["type"] != "subscribed" {
		t.Fatalf("expected subscribed, got %+v", ack)
	}
	snap := ws.readUntil(func(m msg) bool { return m["type"] == "alarm_update" && m["snapshot"] == true })
	if snap["device"] != "r1" || snap["id"] != "A1" || snap["severity"] != "MAJOR" || snap["alarm_state"] != "ACTIVE" || snap["alarm"] == nil {
		t.Fatalf("unexpected alarm snapshot: %+v", snap)
	}

	// Live change + clear.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A1", Field: semantic.AlarmSeverity, Str: "CRITICAL", RecvTS: t0.Add(time.Second)},
	})
	live := ws.readUntil(func(m msg) bool {
		return m["type"] == "alarm_update" && m["snapshot"] == nil && m["change"] == "changed"
	})
	if live["severity"] != "CRITICAL" {
		t.Fatalf("unexpected live update: %+v", live)
	}

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A1", Delete: true, RecvTS: t0.Add(2 * time.Second)},
	})
	clr := ws.readUntil(func(m msg) bool { return m["type"] == "alarm_update" && m["change"] == "disappeared" })
	if clr["alarm_state"] != "CLEARED" {
		t.Fatalf("unexpected clear update: %+v", clr)
	}
}

func TestAlarmsWS_eventMapCapExact(t *testing.T) {
	ts := time.Unix(1780617537, 0).UTC()
	a := state.Alarm{
		Device:         "r1",
		ID:             "LIC-01",
		Resource:       "0/RP0/CPU0",
		Severity:       "MAJOR",
		Text:           "License check failed",
		TypeID:         "SMART_LIC_COMM_FAIL",
		TimeCreated:    &ts,
		State:          "ACTIVE",
		TelemetryState: state.Live,
		LastUpdate:     t0,
	}
	sub := &subscription{}
	for _, snap := range []bool{false, true} {
		for _, chg := range []string{"", "appeared", "changed", "disappeared"} {
			q := queued{
				ev: state.Event{
					Kind:   state.AlarmUpdate,
					Device: "r1",
					At:     t0,
					Alarm:  &a,
					Change: chg,
				},
				snapshot: snap,
			}
			wantCap := eventMapCap(q, sub)
			m := encodeEvent(q, sub)
			if len(m) != wantCap {
				t.Fatalf("snap=%v change=%q: len(encodeEvent)=%d != eventMapCap=%d", snap, chg, len(m), wantCap)
			}
		}
	}
}

func TestAlarmsPrometheus_allCanonicalSeverities(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{
		Name: "r1", Platform: "cisco-iosxr", Address: "192.0.2.1:57400",
		Domains: []semantic.Domain{semantic.DomainAlarms},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A1", Field: semantic.AlarmSeverity, Str: "CRITICAL", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A2", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A3", Field: semantic.AlarmSeverity, Str: "MINOR", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A4", Field: semantic.AlarmSeverity, Str: "WARNING", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A5", Field: semantic.AlarmText, Str: "no severity set", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A6", Field: semantic.AlarmSeverity, Str: "VENDOR_INFO", RecvTS: t0},
	})
	c := NewCollector(st, stats{})
	want := `
# HELP network_device_alarms_active Number of currently active device alarms by device and severity.
# TYPE network_device_alarms_active gauge
network_device_alarms_active{device="r1",severity="CRITICAL"} 1
network_device_alarms_active{device="r1",severity="MAJOR"} 1
network_device_alarms_active{device="r1",severity="MINOR"} 1
network_device_alarms_active{device="r1",severity="UNKNOWN"} 2
network_device_alarms_active{device="r1",severity="WARNING"} 1
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), "network_device_alarms_active"); err != nil {
		t.Fatal(err)
	}
}
