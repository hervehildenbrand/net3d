package semantic

import (
	"reflect"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestNormalize_bfdFixtures_mapsPeersAcrossEOSMX204PTXWithZeroDecodeErrors(t *testing.T) {
	cases := []struct {
		platform    string
		wantMinPeer int
		wantProto   string
	}{
		{"eos-4.34.0F", 2, "ISIS"},
		{"cisco-iosxr-25.2.2", 2, ""},
		{"juniper-junos-23.4R2-S4.11", 2, "ISIS L2"},
		{"juniper-junos-evo-24.4R2-S4.11", 1, "ISIS L2"},
	}
	for _, tc := range cases {
		t.Run(tc.platform, func(t *testing.T) {
			obs, syncs, _, decodeErrs := normalizeAll(t, tc.platform, "r1", "bfd.json")
			if syncs != 1 || decodeErrs != 0 {
				t.Fatalf("syncs=%d decodeErrs=%d", syncs, decodeErrs)
			}
			peers := map[string]map[Field]Observation{}
			ifaceFields := map[string]map[Field]Observation{}
			for _, o := range obs {
				if o.Domain != DomainBFD {
					t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
				}
				if o.NeighborKey == "" {
					if ifaceFields[o.Interface] == nil {
						ifaceFields[o.Interface] = map[Field]Observation{}
					}
					ifaceFields[o.Interface][o.Field] = o
					continue
				}
				k := o.Interface + "|" + o.NeighborKey
				if peers[k] == nil {
					peers[k] = map[Field]Observation{}
				}
				peers[k][o.Field] = o
			}
			if len(peers) < tc.wantMinPeer {
				t.Fatalf("peers = %d, want >= %d", len(peers), tc.wantMinPeer)
			}
			var sawProto bool
			for k, fields := range peers {
				if fields[BFDSessionState].Str == "" {
					t.Errorf("%s: missing session-state", k)
				}
				if fields[BFDLocalAddress].Str == "" || fields[BFDRemoteAddress].Str == "" {
					t.Errorf("%s: missing local/remote address", k)
				}
				for _, p := range fields[BFDSubscribedProtocols].Strs {
					if p == tc.wantProto {
						sawProto = true
					}
				}
			}
			if tc.wantProto != "" && !sawProto {
				t.Errorf("did not see stripped protocol %q in peers", tc.wantProto)
			}
			switch tc.platform {
			case "eos-4.34.0F", "juniper-junos-23.4R2-S4.11", "juniper-junos-evo-24.4R2-S4.11":
				var sawPeerRemoteMinRx, sawIfaceTimers bool
				for _, fields := range peers {
					if _, ok := fields[BFDRemoteMinRxInterval]; ok && fields[BFDRemoteMinRxInterval].Uint > 0 {
						sawPeerRemoteMinRx = true
					}
				}
				for _, fields := range ifaceFields {
					if fields[BFDDesiredMinTxInterval].Uint > 0 && fields[BFDDetectionMultiplier].Uint > 0 {
						sawIfaceTimers = true
					}
				}
				if !sawPeerRemoteMinRx {
					t.Errorf("%s: missing remote-minimum-receive-interval on peer observations", tc.platform)
				}
				if !sawIfaceTimers {
					t.Errorf("%s: missing desired-minimum-tx-interval / detection-multiplier on interface observations", tc.platform)
				}
			}
		})
	}
}

func TestNormalize_bfd_deletesAndDiagnostics(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "peers", "peer[local-discriminator=42]", "state", "session-state"), Val: gnmitest.Str("openconfig-bfd:DOWN")},
			{Path: gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "peers", "peer[local-discriminator=42]", "state", "local-diagnostic-code"), Val: gnmitest.Str("openconfig-bfd:CTRL_DETECTION_TIME_EXPIRED")},
			{Path: gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "peers", "peer[local-discriminator=42]", "state", "failure-transitions"), Val: gnmitest.Uint(7)},
			{Path: gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "peers", "peer[local-discriminator=42]", "state", "last-failure-time"), Val: gnmitest.Uint(1700000000000000000)},
			{Path: gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "peers", "peer[local-discriminator=42]", "state", "subscribed-protocols"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_LeaflistVal{
				LeaflistVal: &gnmipb.ScalarArray{Element: []*gnmipb.TypedValue{gnmitest.Str("openconfig-policy-types:ISIS"), gnmitest.Str("openconfig-policy-types:BGP")}},
			}}},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "peers", "peer[local-discriminator=42]", "state", "session-state"),
			gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/2.0]"),
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 7 {
		t.Fatalf("got %d obs, %d errs: %+v", len(r.Observations), r.DecodeErrors, r.Observations)
	}
	if r.Observations[0].Str != "DOWN" || r.Observations[1].Str != "CTRL_DETECTION_TIME_EXPIRED" ||
		r.Observations[2].Uint != 7 || r.Observations[3].Uint != 1700000000000000000 {
		t.Fatalf("unexpected update obs: %+v", r.Observations[:4])
	}
	if !reflect.DeepEqual(r.Observations[4].Strs, []string{"ISIS", "BGP"}) {
		t.Fatalf("subscribed-protocols = %v, want [ISIS BGP]", r.Observations[4].Strs)
	}
	// Deleting session-state becomes an entity delete for peer 42.
	if !r.Observations[5].Delete || r.Observations[5].Field != "" || r.Observations[5].NeighborKey != "42" {
		t.Fatalf("session-state delete = %+v", r.Observations[5])
	}
	// Deleting interface removes all peers on et-0/0/2.0.
	if !r.Observations[6].Delete || r.Observations[6].Field != "" || r.Observations[6].Interface != "et-0/0/2.0" || r.Observations[6].NeighborKey != "" {
		t.Fatalf("interface delete = %+v", r.Observations[6])
	}
}

func TestNormalize_bfd_timerLeavesConfigIgnoredAndLeafDeletes(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 2000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "state", "desired-minimum-tx-interval"), Val: gnmitest.Uint(50)},
			{Path: gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "state", "detection-multiplier"), Val: gnmitest.Uint(3)},
			{Path: gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "config", "desired-minimum-tx-interval"), Val: gnmitest.Uint(999)},
			{Path: gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "peers", "peer[local-discriminator=42]", "state", "remote-minimum-receive-interval"), Val: gnmitest.Uint(300)},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "state", "desired-minimum-tx-interval"),
			gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "state", "detection-multiplier"),
			gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "peers", "peer[local-discriminator=42]", "state", "remote-minimum-receive-interval"),
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 1 || len(r.Observations) != 6 {
		t.Fatalf("got %d obs, unmapped=%d, errs=%d: %+v", len(r.Observations), r.Unmapped, r.DecodeErrors, r.Observations)
	}
	if r.Observations[0].Field != BFDDesiredMinTxInterval || r.Observations[0].Uint != 50 || r.Observations[0].NeighborKey != "" {
		t.Errorf("desired-min-tx = %+v", r.Observations[0])
	}
	if r.Observations[1].Field != BFDDetectionMultiplier || r.Observations[1].Uint != 3 || r.Observations[1].NeighborKey != "" {
		t.Errorf("detection-mult = %+v", r.Observations[1])
	}
	if r.Observations[2].Field != BFDRemoteMinRxInterval || r.Observations[2].Uint != 300 || r.Observations[2].NeighborKey != "42" {
		t.Errorf("remote-min-rx = %+v", r.Observations[2])
	}
	if !r.Observations[3].Delete || r.Observations[3].Field != BFDDesiredMinTxInterval ||
		!r.Observations[4].Delete || r.Observations[4].Field != BFDDetectionMultiplier ||
		!r.Observations[5].Delete || r.Observations[5].Field != BFDRemoteMinRxInterval {
		t.Errorf("deletes = %+v", r.Observations[3:])
	}
}
