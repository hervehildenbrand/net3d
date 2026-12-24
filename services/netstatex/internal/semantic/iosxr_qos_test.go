package semantic

import (
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestNormalize_iosxrQoS_nativeServicePolicyStats(t *testing.T) {
	// Native Cisco-IOS-XR-qos-ma-oper notifications use origin
	// "Cisco-IOS-XR-qos-ma-oper" with sequential keyless class-stats entries.
	pfx := gnmitest.Path(
		"qos", "interface-table", "interface[interface-name=TenGigE0/0/0/1]",
		"output", "service-policy-names", "service-policy-instance[service-policy-name=EGRESS-POLICY]",
		"statistics",
	)
	pfx.Origin = "Cisco-IOS-XR-qos-ma-oper"

	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Prefix:    pfx,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("class-stats", "class-name"), Val: gnmitest.Str("VOICE")},
			{Path: gnmitest.Path("class-stats", "general-stats", "transmit-packets"), Val: gnmitest.Uint(5000)},
			{Path: gnmitest.Path("class-stats", "general-stats", "transmit-bytes"), Val: gnmitest.Uint(320000)},
			{Path: gnmitest.Path("class-stats", "general-stats", "total-drop-packets"), Val: gnmitest.Uint(15)},
			{Path: gnmitest.Path("class-stats", "general-stats", "total-drop-bytes"), Val: gnmitest.Uint(960)},
			{Path: gnmitest.Path("class-stats", "wred-stats-array", "random-drop-packets"), Val: gnmitest.Uint(4)},
			{Path: gnmitest.Path("class-stats", "queue-stats-array", "queue-max-length"), Val: gnmitest.Uint(4096)},
			{Path: gnmitest.Path("class-stats", "queue-stats-array", "queue-average-length"), Val: gnmitest.Uint(512)},
			{Path: gnmitest.Path("class-stats", "general-stats", "pre-policy-matched-packets"), Val: gnmitest.Uint(5015)},
			// Second class in same notification (keyless list)
			{Path: gnmitest.Path("class-stats", "class-name"), Val: gnmitest.Str("class-default")},
			{Path: gnmitest.Path("class-stats", "general-stats", "transmit-packets"), Val: gnmitest.Uint(90000)},
			{Path: gnmitest.Path("class-stats", "general-stats", "total-drop-packets"), Val: gnmitest.Uint(0)},
		},
	}}}

	r := Normalize("xr1", resp, recv)
	if r.DecodeErrors != 0 {
		t.Fatalf("DecodeErrors = %d, want 0", r.DecodeErrors)
	}
	if r.Unmapped != 1 {
		t.Fatalf("Unmapped = %d, want 1 (pre-policy-matched-packets)", r.Unmapped)
	}
	if len(r.Observations) != 9 {
		t.Fatalf("len(obs) = %d, want 9 (7 VOICE + 2 class-default)", len(r.Observations))
	}

	got := map[string]map[Field]uint64{}
	for _, o := range r.Observations {
		if o.Domain != DomainQoS || o.Interface != "TenGigE0/0/0/1" || o.Extra != nil {
			t.Fatalf("unexpected obs metadata: %+v", o)
		}
		if got[o.NeighborKey] == nil {
			got[o.NeighborKey] = map[Field]uint64{}
		}
		got[o.NeighborKey][o.Field] = o.Uint
	}
	if got["VOICE"][QoSQueueTransmitPkts] != 5000 ||
		got["VOICE"][QoSQueueTransmitOctets] != 320000 ||
		got["VOICE"][QoSQueueDroppedPkts] != 15 ||
		got["VOICE"][QoSQueueDroppedOctets] != 960 ||
		got["VOICE"][QoSQueueWREDDroppedPkts] != 4 ||
		got["VOICE"][QoSQueueMaxLenBytes] != 4096 ||
		got["VOICE"][QoSQueueAvgLenBytes] != 512 {
		t.Fatalf("VOICE stats = %+v", got["VOICE"])
	}
	if got["class-default"][QoSQueueTransmitPkts] != 90000 || got["class-default"][QoSQueueDroppedPkts] != 0 {
		t.Fatalf("class-default stats = %+v", got["class-default"])
	}
}

func TestNormalize_iosxrQoS_doesNotHijackOpenConfigQoS(t *testing.T) {
	// OpenConfig /qos/... has empty origin and must still route through classifyQoS.
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]", "state", "dropped-pkts"), Val: gnmitest.Uint(7)},
		},
	}}}
	r := Normalize("eos1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 1 || r.Observations[0].Field != QoSQueueDroppedPkts || r.Observations[0].Uint != 7 {
		t.Fatalf("OC QoS after XR registration = %+v", r)
	}
}

func TestNormalize_iosxrQoS_repeatedArraysKeepClassNameAndPolicyDelete(t *testing.T) {
	pfx := gnmitest.Path(
		"qos", "interface-table", "interface[interface-name=TenGigE0/0/0/1]",
		"output", "service-policy-names", "service-policy-instance[service-policy-name=EGRESS-POLICY]",
		"statistics",
	)
	pfx.Origin = "Cisco-IOS-XR-qos-ma-oper"

	// Multi-entry keyless queue-stats-array and wred-stats-array inside one class-stats
	// entry must NOT flush or clear className before subsequent leaves arrive.
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Prefix:    pfx,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("class-stats", "class-name"), Val: gnmitest.Str("VOICE")},
			{Path: gnmitest.Path("class-stats", "queue-stats-array", "queue-max-length"), Val: gnmitest.Uint(1024)},
			{Path: gnmitest.Path("class-stats", "queue-stats-array", "queue-max-length"), Val: gnmitest.Uint(4096)},
			{Path: gnmitest.Path("class-stats", "wred-stats-array", "random-drop-packets"), Val: gnmitest.Uint(2)},
			{Path: gnmitest.Path("class-stats", "wred-stats-array", "random-drop-packets"), Val: gnmitest.Uint(5)},
			{Path: gnmitest.Path("class-stats", "general-stats", "total-drop-packets"), Val: gnmitest.Uint(11)},
		},
	}}}
	r := Normalize("xr1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 3 {
		t.Fatalf("repeated arrays = %+v, want 3 aggregated obs 0 errs 0 unmapped", r)
	}
	got := map[Field]uint64{}
	for _, o := range r.Observations {
		if o.NeighborKey != "VOICE" {
			t.Fatalf("repeated array cleared className: %+v", o)
		}
		got[o.Field] = o.Uint
	}
	if got[QoSQueueMaxLenBytes] != 4096 || got[QoSQueueWREDDroppedPkts] != 7 || got[QoSQueueDroppedPkts] != 11 {
		t.Fatalf("aggregated repeated arrays = %+v, want maxLen=4096 wred=7 drops=11", got)
	}

	// Deleting service-policy-instance must emit an interface-level delete observation.
	delPfx := gnmitest.Path("qos", "interface-table", "interface[interface-name=TenGigE0/0/0/1]", "output", "service-policy-names")
	delPfx.Origin = "Cisco-IOS-XR-qos-ma-oper"
	delResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Prefix:    delPfx,
		Delete: []*gnmipb.Path{
			gnmitest.Path("service-policy-instance[service-policy-name=EGRESS-POLICY]"),
		},
	}}}
	dr := Normalize("xr1", delResp, recv)
	if dr.DecodeErrors != 0 || dr.Unmapped != 0 || len(dr.Observations) != 1 ||
		!dr.Observations[0].Delete || dr.Observations[0].Interface != "TenGigE0/0/0/1" || dr.Observations[0].Field != "" {
		t.Fatalf("service-policy-instance delete = %+v, want 1 iface delete obs", dr)
	}
}

func TestNormalize_iosxrQoS_aggregatesMultiEntryArrays_keylessAndKeyed(t *testing.T) {
	pfx := gnmitest.Path(
		"qos", "interface-table", "interface[interface-name=TenGigE0/0/0/1]",
		"output", "service-policy-names", "service-policy-instance[service-policy-name=EGRESS-POLICY]",
		"statistics",
	)
	pfx.Origin = "Cisco-IOS-XR-qos-ma-oper"

	for _, tc := range []struct {
		name string
		elem string
	}{
		{"keyless", "class-stats"},
		{"keyed", "class-stats[class-name=VOICE]"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			updates := []*gnmipb.Update{}
			if tc.name == "keyless" {
				updates = append(updates, &gnmipb.Update{Path: gnmitest.Path(tc.elem, "class-name"), Val: gnmitest.Str("VOICE")})
			}
			updates = append(updates,
				&gnmipb.Update{Path: gnmitest.Path(tc.elem, "queue-stats-array", "queue-max-length"), Val: gnmitest.Uint(4096)},
				&gnmipb.Update{Path: gnmitest.Path(tc.elem, "queue-stats-array", "queue-max-length"), Val: gnmitest.Uint(1024)},
				&gnmipb.Update{Path: gnmitest.Path(tc.elem, "queue-stats-array", "queue-average-length"), Val: gnmitest.Uint(256)},
				&gnmipb.Update{Path: gnmitest.Path(tc.elem, "queue-stats-array", "queue-average-length"), Val: gnmitest.Uint(512)},
				&gnmipb.Update{Path: gnmitest.Path(tc.elem, "wred-stats-array", "random-drop-packets"), Val: gnmitest.Uint(2)},
				&gnmipb.Update{Path: gnmitest.Path(tc.elem, "wred-stats-array", "random-drop-packets"), Val: gnmitest.Uint(5)},
				&gnmipb.Update{Path: gnmitest.Path(tc.elem, "general-stats", "total-drop-packets"), Val: gnmitest.Uint(11)},
			)
			resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
				Timestamp: 1796662200000000000,
				Prefix:    pfx,
				Update:    updates,
			}}}
			r := Normalize("xr1", resp, recv)
			if r.DecodeErrors != 0 || r.Unmapped != 0 {
				t.Fatalf("errs=%d unmapped=%d", r.DecodeErrors, r.Unmapped)
			}
			if len(r.Observations) != 4 {
				t.Fatalf("len(obs) = %d, want 4 aggregated observations: %+v", len(r.Observations), r.Observations)
			}
			got := map[Field]uint64{}
			for _, o := range r.Observations {
				if o.NeighborKey != "VOICE" {
					t.Fatalf("unexpected NeighborKey %q", o.NeighborKey)
				}
				got[o.Field] = o.Uint
			}
			if got[QoSQueueWREDDroppedPkts] != 7 || got[QoSQueueMaxLenBytes] != 4096 ||
				got[QoSQueueAvgLenBytes] != 512 || got[QoSQueueDroppedPkts] != 11 {
				t.Fatalf("aggregated stats = %+v, want wred=7 maxLen=4096 avgLen=512 drops=11", got)
			}
		})
	}
}
