package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"
	"google.golang.org/protobuf/encoding/protojson"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func bgpTestStore() *state.Store {
	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{Name: "xr1", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainBGP}})
	now := time.Date(2026, 11, 29, 17, 0, 0, 0, time.UTC)
	st.SetStream("xr1", semantic.DomainBGP, gnmi.StreamConnected, nil, now)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPPeerAS, Uint: 51706, RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPPeerType, Str: "EXTERNAL", RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPPeerGroup, Str: "IPV4-FRANCE-IX", RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPDescription, Str: "PEERING: AS51706 - FRANCE-IX", RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPPrefixesSent, Uint: 120, RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "INET", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.BGPGroupPeerType, Str: "EXTERNAL", RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "INET", PeerGroup: "IPV4-FRANCE-IX"}},
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.BGPGroupPrefixesReceived, Uint: 410483, RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "INET", PeerGroup: "IPV4-FRANCE-IX", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.BGPGroupPrefixesSent, Uint: 120, RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "INET", PeerGroup: "IPV4-FRANCE-IX", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.NIInterface, Str: "et-0/0/1", RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "INET", Key: "et-0/0/1.0"}},
	})
	st.SetStream("xr1", semantic.DomainBGP, gnmi.StreamSynced, nil, now)
	return st
}

func TestREST_bgpEndpoints(t *testing.T) {
	h := NewREST(bgpTestStore(), "test", nil, nil)

	// All BGP neighbors
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/bgp/neighbors", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/bgp/neighbors = %d: %s", rec.Code, rec.Body.String())
	}
	var ns []BGPNeighborDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &ns); err != nil || len(ns) != 1 {
		t.Fatalf("neighbors decode = %v, len=%d", err, len(ns))
	}
	if ns[0].Device != "xr1" || ns[0].NetworkInstance != "INET" || ns[0].PeerAS == nil || *ns[0].PeerAS != 51706 {
		t.Fatalf("neighbor DTO = %+v", ns[0])
	}

	// Device BGP peer-groups
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/devices/xr1/bgp/peer-groups", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET device peer-groups = %d: %s", rec.Code, rec.Body.String())
	}
	var pgs []BGPPeerGroupDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &pgs); err != nil || len(pgs) != 1 {
		t.Fatalf("peer-groups decode = %v, len=%d", err, len(pgs))
	}
	if pgs[0].PeerGroup != "IPV4-FRANCE-IX" || len(pgs[0].Interfaces) != 1 || pgs[0].Interfaces[0] != "et-0/0/1" {
		t.Fatalf("peer-group DTO = %+v", pgs[0])
	}
	if rx := pgs[0].AFISAFIs["IPV4_UNICAST"].Received; rx == nil || *rx != 410483 {
		t.Fatalf("peer-group received = %v, want 410483", rx)
	}

	// Unknown device -> 404
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/devices/nope/bgp/neighbors", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown device = %d, want 404", rec.Code)
	}
}

func TestPrometheus_bgpPeerGroupMetrics(t *testing.T) {
	reg := prometheus.NewRegistry()
	reg.MustRegister(NewCollector(bgpTestStore(), nil))
	out, err := testutil.GatherAndCount(reg,
		"network_bgp_peer_group_prefixes_received",
		"network_bgp_peer_group_prefixes_sent",
	)
	if err != nil || out != 2 {
		t.Fatalf("GatherAndCount = %d, err=%v (want 2 BGP metrics)", out, err)
	}
	// Verify no auth-password metric ever exists
	mfs, _ := reg.Gather()
	for _, mf := range mfs {
		if strings.Contains(mf.GetName(), "password") {
			t.Fatalf("unexpected password metric: %s", mf.GetName())
		}
	}
}

func TestREST_bgpExtraHealthDTOsAndBackwardCompatOmitEmpty(t *testing.T) {
	// Baseline store without extra health leaves omits new fields cleanly.
	hBase := NewREST(bgpTestStore(), "test", nil, nil)
	rec := httptest.NewRecorder()
	hBase.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/bgp/neighbors", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	for _, omitted := range []string{"updates_received", "notifications_received", "queue_input", "negotiated_hold_time", `"active"`} {
		if strings.Contains(rec.Body.String(), omitted) {
			t.Errorf("baseline BGP JSON unexpectedly contains %s: %s", omitted, rec.Body.String())
		}
	}

	// Enriched store serializes all new BGP health DTO fields.
	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{Name: "r1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainBGP}})
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	rxTS := uint64(1733480000)
	txTS := uint64(1733480100)
	ni := &semantic.Scope{NetworkInstance: "INET"}
	afi := &semantic.Scope{NetworkInstance: "INET", AFI: "IPV4_UNICAST"}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPUpdatesReceived, Uint: 10, RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPUpdatesSent, Uint: 20, RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPNotificationsReceived, Uint: 1, RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPNotificationsSent, Uint: 2, RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorCodeReceived, Str: "CEASE", RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorSubcodeReceived, Str: "PEER_DE_CONFIGURED", RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifTimeReceived, Uint: rxTS, RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorCodeSent, Str: "HOLD_TIMER_EXPIRED", RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorSubcodeSent, Str: "0", RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifTimeSent, Uint: txTS, RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPQueueInput, Uint: 3, RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPQueueOutput, Uint: 4, RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPNegotiatedHoldTime, Float: 90, RecvTS: now, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.10", Field: semantic.BGPAFISActive, Bool: true, RecvTS: now, Extra: afi},
	})
	h := NewREST(st, "test", nil, nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/bgp/neighbors", nil))
	var ns []BGPNeighborDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &ns); err != nil || len(ns) != 1 {
		t.Fatalf("decode = %v, len=%d", err, len(ns))
	}
	d := ns[0]
	if d.UpdatesReceived == nil || *d.UpdatesReceived != 10 || d.UpdatesSent == nil || *d.UpdatesSent != 20 ||
		d.NotificationsReceived == nil || *d.NotificationsReceived != 1 || d.NotificationsSent == nil || *d.NotificationsSent != 2 ||
		d.LastNotificationErrorCodeReceived == nil || *d.LastNotificationErrorCodeReceived != "CEASE" ||
		d.LastNotificationErrorSubcodeReceived == nil || *d.LastNotificationErrorSubcodeReceived != "PEER_DE_CONFIGURED" ||
		d.LastNotificationTimeReceived == nil ||
		d.LastNotificationErrorCodeSent == nil || *d.LastNotificationErrorCodeSent != "HOLD_TIMER_EXPIRED" ||
		d.LastNotificationErrorSubcodeSent == nil || *d.LastNotificationErrorSubcodeSent != "0" ||
		d.LastNotificationTimeSent == nil ||
		d.QueueInput == nil || *d.QueueInput != 3 || d.QueueOutput == nil || *d.QueueOutput != 4 ||
		d.NegotiatedHoldTime == nil || *d.NegotiatedHoldTime != 90 ||
		d.AFISAFIs["IPV4_UNICAST"].Active == nil || !*d.AFISAFIs["IPV4_UNICAST"].Active {
		t.Fatalf("unexpected enriched BGP DTO: %+v", d)
	}
}

func TestPrometheus_EOSMultiVRFAndEVPN_boundedSeries(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", "eos-4.34.0F", "bgp.json"))
	if err != nil {
		t.Fatal(err)
	}
	var raw []json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		t.Fatal(err)
	}
	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{Name: "eos1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainBGP}})
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	st.SetStream("eos1", semantic.DomainBGP, gnmi.StreamConnected, nil, now)
	for _, r := range raw {
		resp := &gnmipb.SubscribeResponse{}
		if err := protojson.Unmarshal(r, resp); err != nil {
			t.Fatal(err)
		}
		res := semantic.Normalize("eos1", resp, now)
		if res.DecodeErrors != 0 {
			t.Fatalf("decode errors = %d", res.DecodeErrors)
		}
		st.Apply(res.Observations)
	}
	st.SetStream("eos1", semantic.DomainBGP, gnmi.StreamSynced, nil, now.Add(time.Second))

	reg := prometheus.NewPedanticRegistry()
	reg.MustRegister(NewCollector(st, nil))
	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("PedanticRegistry.Gather failed: %v", err)
	}

	// Count total BGP series emitted: bounded per neighbor + configured AFIs with prefix counts.
	// - 3 neighbors x 1 network_bgp_neighbor_state = 3
	// - 2 default neighbors x (transitions + notif_rx + notif_tx + queue_in + queue_out) = 10; tenant has transitions only = 1
	// - prefix series: default neighbors have 3 AFIs x 3 (received, installed, sent) x 2 = 18; tenant has 1 AFI x 3 = 3
	// - inactive MULTICAST/L2VPN_EVPN(tenant) with nil prefix counts emit 0 series; peer-group PG_FABRIC_1 without prefixes emits 0 series.
	totalBGP := 0
	for _, mf := range mfs {
		if strings.HasPrefix(mf.GetName(), "network_bgp_") {
			totalBGP += len(mf.GetMetric())
		}
	}
	if totalBGP != 35 {
		t.Fatalf("total BGP series = %d, want 35 (bounded by neighbors and reported AFI prefix counts)", totalBGP)
	}

	// Verify L2VPN_EVPN and VRF_TENANT_1 series values.
	if got := testutil.CollectAndCount(NewCollector(st, nil), "network_bgp_neighbor_state"); got != 3 {
		t.Fatalf("network_bgp_neighbor_state = %d, want 3", got)
	}
	wantEVPN := `
# HELP network_bgp_neighbor_prefixes_received BGP prefixes received from a neighbor and AFI/SAFI.
# TYPE network_bgp_neighbor_prefixes_received gauge
network_bgp_neighbor_prefixes_received{afi_safi="IPV4_UNICAST",device="eos1",neighbor="198.51.100.50",network_instance="VRF_TENANT_1"} 42
network_bgp_neighbor_prefixes_received{afi_safi="IPV4_UNICAST",device="eos1",neighbor="192.0.2.10",network_instance="default"} 0
network_bgp_neighbor_prefixes_received{afi_safi="IPV4_UNICAST",device="eos1",neighbor="192.0.2.11",network_instance="default"} 0
network_bgp_neighbor_prefixes_received{afi_safi="IPV6_UNICAST",device="eos1",neighbor="192.0.2.10",network_instance="default"} 0
network_bgp_neighbor_prefixes_received{afi_safi="IPV6_UNICAST",device="eos1",neighbor="192.0.2.11",network_instance="default"} 0
network_bgp_neighbor_prefixes_received{afi_safi="L2VPN_EVPN",device="eos1",neighbor="192.0.2.10",network_instance="default"} 12000
network_bgp_neighbor_prefixes_received{afi_safi="L2VPN_EVPN",device="eos1",neighbor="192.0.2.11",network_instance="default"} 12000
`
	if err := testutil.GatherAndCompare(reg, strings.NewReader(wantEVPN), "network_bgp_neighbor_prefixes_received"); err != nil {
		t.Fatalf("received mismatch: %v", err)
	}
}
