package semantic

import (
	"slices"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestDomainQoS_registeredInDomainsAndMetrics(t *testing.T) {
	dom, ok := ValidDomain("qos")
	if !ok || dom != DomainQoS {
		t.Fatalf("ValidDomain(\"qos\") = (%q, %v), want (%q, true)", dom, ok, DomainQoS)
	}
	if !slices.Contains(AllDomains(), DomainQoS) {
		t.Fatalf("AllDomains() missing DomainQoS")
	}
	for _, want := range []struct {
		name string
		unit string
	}{
		{"qos.queue", "queue"},
		{"qos.pfc", "pfc"},
	} {
		m, ok := Lookup(want.name)
		if !ok {
			t.Fatalf("Lookup(%q) = false, want true", want.name)
		}
		if m.Domain != DomainQoS || m.Kind != "object" || m.Unit != want.unit || m.Description == "" {
			t.Fatalf("Lookup(%q) = %+v, want domain=qos kind=object unit=%s", want.name, m, want.unit)
		}
	}
	expanded, err := Expand([]string{"qos.*"})
	if err != nil || !slices.Equal(expanded, []string{"qos.pfc", "qos.queue"}) {
		t.Fatalf("Expand(qos.*) = (%v, %v), want ([qos.pfc qos.queue], nil)", expanded, err)
	}
}

func TestNormalize_qos_openConfigQueuesAndPFC(t *testing.T) {
	// Replay hardware captures across EOS, Junos MX204, and Junos EVO PTX.
	for _, tc := range []struct {
		platform string
		device   string
		wantMin  int
	}{
		{"eos-4.34.0F", "eos-ref", 8},
		{"juniper-junos-23.4R2-S4.11", "mx-ref", 6},
		{"juniper-junos-evo-24.4R2-S4.11", "ptx-ref", 20},
	} {
		obs, _, _, errs := normalizeAll(t, tc.platform, tc.device, "qos.json")
		if errs != 0 {
			t.Fatalf("%s qos.json: DecodeErrors = %d, want 0", tc.platform, errs)
		}
		if len(obs) < tc.wantMin {
			t.Fatalf("%s qos.json: len(obs) = %d, want >= %d", tc.platform, len(obs), tc.wantMin)
		}
		for _, o := range obs {
			if o.Domain != DomainQoS {
				t.Fatalf("%s qos.json: unexpected domain %q on %+v", tc.platform, o.Domain, o)
			}
			if o.Interface == "" || o.NeighborKey == "" || o.Extra != nil {
				t.Fatalf("%s qos.json: unexpected metadata on %+v", tc.platform, o)
			}
		}
	}

	// Verify Junos EVO fixture maps both ECN marked packets and jnx-pfc-statistics pause frames.
	evoObs, _, _, _ := normalizeAll(t, "juniper-junos-evo-24.4R2-S4.11", "ptx-ref", "qos.json")
	var seenECN, seenRxPFC, seenTxPFC bool
	for _, o := range evoObs {
		switch o.Field {
		case QoSQueueECNMarkedPkts:
			seenECN = true
		case QoSPFCRxPausePkts:
			seenRxPFC = true
		case QoSPFCTxPausePkts:
			seenTxPFC = true
		}
	}
	if !seenECN || !seenRxPFC || !seenTxPFC {
		t.Fatalf("EVO qos.json: seenECN=%v seenRxPFC=%v seenTxPFC=%v, want all true", seenECN, seenRxPFC, seenTxPFC)
	}

	// Synthetic OC queue leaves (including WRED, ECN, queue lengths) + OC PFC + entity deletes.
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]", "state", "transmit-pkts"), Val: gnmitest.Uint(1000)},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]", "state", "transmit-octets"), Val: gnmitest.Uint(64000)},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]", "state", "dropped-pkts"), Val: gnmitest.Uint(12)},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]", "state", "dropped-octets"), Val: gnmitest.Uint(1500)},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]", "state", "wred-dropped-pkts"), Val: gnmitest.Uint(3)},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]", "state", "ecn-marked-pkts"), Val: gnmitest.Uint(7)},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]", "state", "max-queue-len"), Val: gnmitest.Uint(8192)},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]", "state", "avg-queue-len"), Val: gnmitest.Uint(1024)},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "pfc", "pfc-priorities", "pfc-priority[dot1p=3]", "state", "rx-pause-pkts"), Val: gnmitest.Uint(44)},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "pfc", "pfc-priorities", "pfc-priority[dot1p=3]", "state", "tx-pause-pkts"), Val: gnmitest.Uint(55)},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "pfc", "pfc-priorities", "pfc-priority[dot1p=3]", "state", "watchdog-detected"), Val: gnmitest.Uint(2)},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "pfc", "pfc-priorities", "pfc-priority[dot1p=3]", "state", "watchdog-restored"), Val: gnmitest.Uint(1)},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]"),
			gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "pfc", "pfc-priorities", "pfc-priority[dot1p=3]"),
			gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet2]"),
			gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "jnx-pfc-statistics[priority=4]"),
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 {
		t.Fatalf("synthetic OC QoS: errs=%d unmapped=%d, want 0/0", r.DecodeErrors, r.Unmapped)
	}
	if len(r.Observations) != 16 {
		t.Fatalf("len(obs) = %d, want 16", len(r.Observations))
	}
	gotVals := map[Field]uint64{}
	var delQueue, delPFC, delIface, delJunosPFC bool
	for _, o := range r.Observations {
		if o.Domain != DomainQoS || o.Extra != nil {
			t.Fatalf("unexpected obs metadata: %+v", o)
		}
		if o.Delete {
			switch {
			case o.Field == QoSQueueEntity && o.Interface == "Ethernet1" && o.NeighborKey == "0":
				delQueue = true
			case o.Field == QoSPFCEntity && o.Interface == "Ethernet1" && o.NeighborKey == "3":
				delPFC = true
			case o.Field == "" && o.Interface == "Ethernet2" && o.NeighborKey == "":
				delIface = true
			case o.Field == QoSPFCEntity && o.Interface == "et-0/0/1" && o.NeighborKey == "4":
				delJunosPFC = true
			default:
				t.Fatalf("unexpected delete obs: %+v", o)
			}
			continue
		}
		gotVals[o.Field] = o.Uint
	}
	wantVals := map[Field]uint64{
		QoSQueueTransmitPkts:    1000,
		QoSQueueTransmitOctets:  64000,
		QoSQueueDroppedPkts:     12,
		QoSQueueDroppedOctets:   1500,
		QoSQueueWREDDroppedPkts: 3,
		QoSQueueECNMarkedPkts:   7,
		QoSQueueMaxLenBytes:     8192,
		QoSQueueAvgLenBytes:     1024,
		QoSPFCRxPausePkts:       44,
		QoSPFCTxPausePkts:       55,
		QoSPFCWatchdogDetected:  2,
		QoSPFCWatchdogRestored:  1,
	}
	for f, want := range wantVals {
		if gotVals[f] != want {
			t.Errorf("field %s = %d, want %d", f, gotVals[f], want)
		}
	}
	if !delQueue || !delPFC || !delIface || !delJunosPFC {
		t.Fatalf("deletes: queue=%v pfc=%v iface=%v junosPFC=%v, want all true", delQueue, delPFC, delIface, delJunosPFC)
	}
}

func TestNormalize_qos_unmodelledLeavesIgnored(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]", "state", "name"), Val: gnmitest.Str("0")},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=0]", "state", "queue-type"), Val: gnmitest.Str("UC")},
			{Path: gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "scheduler-policy", "config", "name"), Val: gnmitest.Str("SHAPE-10G")},
			{Path: gnmitest.Path("qos", "classifiers", "classifier[name=DSCP]", "state", "type"), Val: gnmitest.Str("IPV4")},
			{Path: gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "jnx-pfc-statistics[priority=0]", "priority"), Val: gnmitest.Uint(0)},
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 0 || r.Unmapped != 5 {
		t.Fatalf("unmodelled QoS = %+v, want 0 obs, 0 errs, 5 unmapped", r)
	}
}
