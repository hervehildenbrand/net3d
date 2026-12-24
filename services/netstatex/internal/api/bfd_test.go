package api

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func bfdFixtureStore() (*state.Store, *Journal) {
	j := NewJournal(64)
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, j)
	st.AddDevice(state.Device{
		Name: "ptx1", Platform: "juniper-junos-evo", Address: "192.0.2.20:50051",
		Domains: []semantic.Domain{semantic.DomainBFD},
	})
	lastFail := uint64(1777540000_000_000_000)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDSessionState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDRemoteSessionState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDLocalDiag, Str: "NO_DIAGNOSTIC", RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDRemoteDiag, Str: "NO_DIAGNOSTIC", RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDLocalAddress, Str: "198.51.100.1", RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDRemoteAddress, Str: "198.51.100.2", RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDFailureTransitions, Uint: 1, RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDLastFailureTime, Uint: lastFail, RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDSubscribedProtocols, Strs: []string{"ISIS"}, RecvTS: t0},
	})
	return st, j
}

func TestBFDREST_listsAllAndPerDeviceSessions(t *testing.T) {
	st, j := bfdFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)

	for _, url := range []string{"/api/v1/bfd/sessions", "/api/v1/devices/ptx1/bfd/sessions"} {
		code, body := get(t, h, url)
		if code != 200 {
			t.Fatalf("%s: code=%d body=%s", url, code, body)
		}
		var list []BFDSessionDTO
		if err := json.Unmarshal([]byte(body), &list); err != nil {
			t.Fatalf("%s: unmarshal: %v", url, err)
		}
		if len(list) != 1 {
			t.Fatalf("%s: len=%d, want 1", url, len(list))
		}
		s := list[0]
		if s.Device != "ptx1" || s.Interface != "et-0/0/2.0" || s.LocalDiscriminator != "1001" ||
			s.SessionState != "UP" || s.RemoteSessionState == nil || *s.RemoteSessionState != "UP" ||
			s.LocalDiagnosticCode == nil || *s.LocalDiagnosticCode != "NO_DIAGNOSTIC" ||
			s.FailureTransitions == nil || *s.FailureTransitions != 1 ||
			s.LastFailureTime == nil || len(s.SubscribedProtocols) != 1 || s.SubscribedProtocols[0] != "ISIS" {
			t.Fatalf("%s: unexpected DTO %+v", url, s)
		}
	}

	code, body := get(t, h, "/api/v1/devices/nope/bfd/sessions")
	if code != 404 || !strings.Contains(body, `"DEVICE_NOT_FOUND"`) {
		t.Fatalf("unknown device: code=%d body=%s", code, body)
	}
}

func TestCollector_bfdMetricsAndRemovedOmitted(t *testing.T) {
	st, _ := bfdFixtureStore()
	c := NewCollector(st, stats{})
	want := `
# HELP network_bfd_failure_transitions_total Cumulative BFD session failure transitions.
# TYPE network_bfd_failure_transitions_total counter
network_bfd_failure_transitions_total{device="ptx1",discriminator="1001",interface="et-0/0/2.0"} 1
# HELP network_bfd_session_up Whether the BFD peer session is UP (1) or not (0).
# TYPE network_bfd_session_up gauge
network_bfd_session_up{device="ptx1",discriminator="1001",interface="et-0/0/2.0"} 1
`
	names := []string{"network_bfd_session_up", "network_bfd_failure_transitions_total"}
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), names...); err != nil {
		t.Fatal(err)
	}

	// Delete peer -> REMOVED session must omit network_bfd_session_up so stale/gone peers don't fire UP=0 forever.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Delete: true, RecvTS: t0.Add(time.Second)},
	})
	if err := testutil.CollectAndCompare(c, strings.NewReader(""), "network_bfd_session_up"); err != nil {
		t.Fatalf("REMOVED session should omit session_up: %v", err)
	}
}

func TestJournal_bfdTransitionsAndFlapCounts(t *testing.T) {
	st, j := bfdFixtureStore()

	// Initial appeared entry must be logged.
	initial := j.Since(0, "ptx1", 100)
	var sawAppeared bool
	for _, e := range initial.Events {
		if e.Type == "bfd" && e.Interface == "et-0/0/2.0" && e.NeighborID == "1001" && e.Change == "appeared" && e.Field == "session_state" && e.To == "UP" {
			sawAppeared = true
		}
	}
	if !sawAppeared {
		t.Fatalf("missing bfd appeared entry in %+v", initial.Events)
	}

	// State UP -> DOWN + failure_transitions 1 -> 2.
	seq := initial.Newest
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDSessionState, Str: "DOWN", RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDFailureTransitions, Uint: 2, RecvTS: t0.Add(time.Second)},
	})
	p1 := j.Since(seq, "ptx1", 100)
	var sawDown, sawFlap bool
	for _, e := range p1.Events {
		if e.Type == "bfd" && e.Field == "session_state" && e.From == "UP" && e.To == "DOWN" {
			sawDown = true
		}
		if e.Type == "bfd" && e.Field == "failure_transitions" && e.From == "1" && e.To == "2" {
			sawFlap = true
		}
	}
	if !sawDown || !sawFlap {
		t.Fatalf("expected session_state DOWN and failure_transitions 1->2, got %+v", p1.Events)
	}

	// Quick bounce that stays UP with failure_transitions 2 -> 3 must still log a flap!
	seq = p1.Newest
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDSessionState, Str: "UP", RecvTS: t0.Add(2 * time.Second)},
	})
	seq = j.Since(seq, "ptx1", 100).Newest
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDFailureTransitions, Uint: 3, RecvTS: t0.Add(3 * time.Second)},
	})
	p2 := j.Since(seq, "ptx1", 100)
	var sawSilentFlap bool
	for _, e := range p2.Events {
		if e.Type == "bfd" && e.Field == "failure_transitions" && e.From == "2" && e.To == "3" {
			sawSilentFlap = true
		}
	}
	if !sawSilentFlap {
		t.Fatalf("expected silent flap failure_transitions 2->3, got %+v", p2.Events)
	}

	// Peer delete -> disappeared.
	seq = p2.Newest
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Delete: true, RecvTS: t0.Add(4 * time.Second)},
	})
	p3 := j.Since(seq, "ptx1", 100)
	var sawDisappeared bool
	for _, e := range p3.Events {
		if e.Type == "bfd" && e.Change == "disappeared" {
			sawDisappeared = true
		}
	}
	if !sawDisappeared {
		t.Fatalf("expected disappeared entry, got %+v", p3.Events)
	}
}

func TestWS_bfdSnapshotAndLiveUpdate(t *testing.T) {
	_, st, srv := newHubServer(t)
	st.AddDevice(state.Device{
		Name: "ptx1", Platform: "juniper-junos-evo", Address: "192.0.2.20:50051",
		Domains: []semantic.Domain{semantic.DomainBFD},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDSessionState, Str: "UP", RecvTS: t0},
	})

	ws := dial(t, srv)
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"ptx1"}, "metrics": []string{"bfd.*"}, "snapshot": true}})
	sub := ws.read()
	if sub["type"] != "subscribed" {
		t.Fatalf("expected subscribed, got %+v", sub)
	}
	snap := ws.readUntil(func(m msg) bool { return m["type"] == "bfd_update" && m["snapshot"] == true })
	if snap["interface"] != "et-0/0/2.0" || snap["discriminator"] != "1001" || snap["session_state"] != "UP" {
		t.Fatalf("unexpected bfd snapshot: %+v", snap)
	}

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDSessionState, Str: "DOWN", RecvTS: t0.Add(time.Second)},
	})
	live := ws.readUntil(func(m msg) bool {
		return m["type"] == "bfd_update" && m["snapshot"] == nil && m["session_state"] == "DOWN"
	})
	if live["change"] != "changed" {
		t.Fatalf("unexpected live bfd update: %+v", live)
	}
}

func TestEventsREST_tailReturnsNewestMatchingEntries(t *testing.T) {
	st, j := bfdFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)

	for i := uint64(2); i <= 11; i++ {
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDFailureTransitions, Uint: i, RecvTS: t0.Add(time.Duration(i) * time.Second)},
		})
	}
	code, body := get(t, h, "/api/v1/events?tail=1&limit=2")
	if code != 200 {
		t.Fatalf("code=%d body=%s", code, body)
	}
	var page Page
	if err := json.Unmarshal([]byte(body), &page); err != nil {
		t.Fatal(err)
	}
	if len(page.Events) != 2 {
		t.Fatalf("len=%d want 2: %+v", len(page.Events), page)
	}
	if page.Events[0].To != "10" || page.Events[1].To != "11" || page.Events[1].Seq != page.Newest {
		t.Fatalf("tail did not return newest 2 events: %+v (newest=%d)", page.Events, page.Newest)
	}
}

func TestREST_bfdTimerDTOFieldsAndBackwardCompatOmitEmpty(t *testing.T) {
	st, j := bfdFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)
	_, baseBody := get(t, h, "/api/v1/bfd/sessions")
	for _, omitted := range []string{"remote_min_rx_interval", "desired_min_tx_interval", "detection_multiplier"} {
		if strings.Contains(baseBody, omitted) {
			t.Errorf("baseline BFD JSON unexpectedly contains %s: %s", omitted, baseBody)
		}
	}

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", Field: semantic.BFDDesiredMinTxInterval, Uint: 300, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", Field: semantic.BFDDetectionMultiplier, Uint: 3, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainBFD, Device: "ptx1", Interface: "et-0/0/2.0", NeighborKey: "1001", Field: semantic.BFDRemoteMinRxInterval, Uint: 50, RecvTS: t0.Add(time.Second)},
	})
	_, body := get(t, h, "/api/v1/bfd/sessions")
	var list []BFDSessionDTO
	if err := json.Unmarshal([]byte(body), &list); err != nil || len(list) != 1 {
		t.Fatalf("decode=%v len=%d", err, len(list))
	}
	s := list[0]
	if s.DesiredMinTxInterval == nil || *s.DesiredMinTxInterval != 300 ||
		s.DetectionMultiplier == nil || *s.DetectionMultiplier != 3 ||
		s.RemoteMinRxInterval == nil || *s.RemoteMinRxInterval != 50 {
		t.Fatalf("enriched BFD DTO = %+v", s)
	}
}
