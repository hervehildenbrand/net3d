package platform

import (
	"regexp"
	"strings"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

var opts = Options{InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second}

func TestLookup(t *testing.T) {
	if _, ok := Lookup("arista-eos"); !ok {
		t.Fatal("arista-eos missing")
	}
	if _, ok := Lookup("openconfig"); !ok {
		t.Fatal("openconfig missing")
	}
	if _, ok := Lookup("cisco-nxos"); ok {
		t.Fatal("unknown platform must not resolve")
	}
	if n := Names(); len(n) != 6 || n[0] != "arista-eos" || n[1] != "cisco-iosxr" || n[2] != "juniper-junos" || n[3] != "juniper-junos-acx" || n[4] != "juniper-junos-evo" || n[5] != "openconfig" {
		t.Fatalf("Names = %v", n)
	}
}

func pathString(p *gnmipb.Path) string {
	s := ""
	for _, e := range p.GetElem() {
		s += "/" + e.GetName()
	}
	return s
}

func subs(t *testing.T, a Adapter, stream string) map[string]*gnmipb.Subscription {
	t.Helper()
	for _, st := range a.Streams(opts) {
		if st.Name == stream {
			out := map[string]*gnmipb.Subscription{}
			for _, s := range st.Subscriptions {
				out[pathString(s.GetPath())] = s
			}
			return out
		}
	}
	t.Fatalf("stream %q missing", stream)
	return nil
}

func TestOpenConfigGeneric_usesSampleEverywhere(t *testing.T) {
	a, _ := Lookup("openconfig")
	if got := len(a.Streams(opts)); got != 9 {
		t.Fatalf("streams = %d, want interface + lldp + optics + system + hardware + bfd + alarms + resources + ntp", got)
	}
	in := subs(t, a, "interface")
	c := in["/interfaces/interface/state/counters"]
	if c == nil || c.GetMode() != gnmipb.SubscriptionMode_SAMPLE || c.GetSampleInterval() != uint64(time.Second) || c.GetSuppressRedundant() {
		t.Fatalf("counters subscription = %v", c)
	}
	if s := in["/interfaces/interface/state/oper-status"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(10*time.Second) {
		t.Fatalf("oper-status subscription = %v", s)
	}
	if s := in["/interfaces/interface/state/admin-status"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE {
		t.Fatalf("admin-status subscription = %v", s)
	}
	if s := in["/interfaces/interface/ethernet/state/port-speed"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
		t.Fatalf("port-speed subscription = %v", s)
	}
	l := subs(t, a, "lldp")["/lldp/interfaces/interface/neighbors"]
	if l == nil || l.GetMode() != gnmipb.SubscriptionMode_SAMPLE || l.GetSampleInterval() != uint64(30*time.Second) {
		t.Fatalf("lldp subscription = %v", l)
	}
	if !a.LLDPAging() || !a.PerInterfaceStaleness() {
		t.Fatal("generic adapter must age LLDP in SAMPLE mode and assume idle ports report")
	}
}

func TestAdapters_haveAnOpticsStream(t *testing.T) {
	// Default streams per platform: EOS keeps alarms opt-in (defaultOn: false); ACX omits optics/hardware/bfd/alarms.
	want := map[string]int{"arista-eos": 9, "cisco-iosxr": 10, "juniper-junos": 10, "juniper-junos-acx": 6, "juniper-junos-evo": 10, "openconfig": 9}
	for _, name := range Names() {
		a, _ := Lookup(name)
		if got := len(a.Streams(opts)); got != want[name] {
			t.Fatalf("%s: streams = %d, want %d", name, got, want[name])
		}
		if name == "juniper-junos-acx" {
			continue // no components model on the ACX5448
		}
		in := subs(t, a, "optics")
		switch name {
		case "arista-eos":
			// Container path avoids EOS 4.28 InvalidArgument on /transceiver/thresholds
			// while collecting state, channels and thresholds on EOS 4.32/4.34/4.36.
			if len(in) != 1 {
				t.Errorf("%s: optics subs = %v, want single /components/component/transceiver", name, in)
			}
			if s := in["/components/component/transceiver"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: transceiver root = %v", name, s)
			}
		case "cisco-iosxr":
			if s := in["/optics-oper/optics-ports/optics-port/optics-info/optics-present"]; s == nil || s.GetPath().GetOrigin() != "Cisco-IOS-XR-controller-optics-oper" || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
				t.Errorf("%s: optics-present = %v", name, s)
			}
			if s := in["/optics-oper/optics-ports/optics-port/optics-info/lane-data"]; s == nil || s.GetPath().GetOrigin() != "Cisco-IOS-XR-controller-optics-oper" || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: lane-data = %v", name, s)
			}
			if s := in["/optics-oper/optics-ports/optics-port/optics-info/transceiver-info"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
				t.Errorf("%s: transceiver-info = %v", name, s)
			}
			if s := in["/optics-oper/optics-ports/optics-port/optics-info/optics-alarm-info/rx-los/is-detected"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: rx-los = %v", name, s)
			}
			for _, leaf := range []string{"temperature", "voltage"} {
				p := "/optics-oper/optics-ports/optics-port/optics-info/" + leaf
				s := in[p]
				if s == nil || s.GetPath().GetOrigin() != "Cisco-IOS-XR-controller-optics-oper" || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
					t.Errorf("%s: %s = %v, want SAMPLE 30s with Cisco-IOS-XR-controller-optics-oper origin", name, p, s)
				}
			}
		case "juniper-junos", "juniper-junos-evo":
			if s := in["/components/component/transceiver/state"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
				t.Errorf("%s: transceiver state = %v", name, s)
			}
			if s := in["/components/component/transceiver/physical-channels/channel/state"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: channel state = %v", name, s)
			}
			if s := in["/junos/system/linecard/optics"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: junos native optics = %v", name, s)
			}
		default:
			if s := in["/components/component/transceiver/state"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
				t.Errorf("%s: transceiver state = %v", name, s)
			}
			if s := in["/components/component/transceiver/physical-channels/channel/state"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: channel state = %v", name, s)
			}
		}
	}
}

func TestAristaEOS_onChangeForStatusAndLLDP_sampleForCounters(t *testing.T) {
	a, _ := Lookup("arista-eos")
	in := subs(t, a, "interface")
	if c := in["/interfaces/interface/state/counters"]; c.GetMode() != gnmipb.SubscriptionMode_SAMPLE || c.GetSampleInterval() != uint64(time.Second) {
		t.Fatalf("counters = %v", c)
	}
	for _, p := range []string{"/interfaces/interface/state/oper-status", "/interfaces/interface/state/admin-status", "/interfaces/interface/ethernet/state/port-speed"} {
		if in[p] == nil || in[p].GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
			t.Errorf("%s = %v, want ON_CHANGE", p, in[p])
		}
	}
	if l := subs(t, a, "lldp")["/lldp/interfaces/interface/neighbors"]; l.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
		t.Fatalf("lldp = %v", l)
	}
	if a.LLDPAging() || !a.PerInterfaceStaleness() {
		t.Fatal("EOS: ON_CHANGE LLDP needs no aging; idle ports keep reporting")
	}
}

// ON_CHANGE on the adjacency path sends the full state first on Junos (MX204,
// PTX) and an empty sync on EOS 4.34.0F. IOS XR
// and generic OpenConfig have no evidence, so they stay without the stream.
func TestAdapters_isisStream(t *testing.T) {
	const adj = "/network-instances/network-instance/protocols/protocol/isis/interfaces/interface/levels/level/adjacencies/adjacency/state"
	for _, name := range []string{"arista-eos", "juniper-junos", "juniper-junos-evo"} {
		a, _ := Lookup(name)
		st := a.Streams(opts)
		if len(st) < 4 || st[3].Name != "isis" {
			t.Fatalf("%s: isis is not the fourth stream", name)
		}
		if s := st[3].Subscriptions; len(s) != 1 || pathString(s[0].GetPath()) != adj || s[0].GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
			t.Errorf("%s: isis = %v, want one ON_CHANGE on %s", name, s, adj)
		}
	}
	for _, name := range []string{"cisco-iosxr", "openconfig"} {
		a, _ := Lookup(name)
		for _, st := range a.Streams(opts) {
			if st.Name == "isis" {
				t.Errorf("%s: IS-IS must stay opt-in (defaultOff)", name)
			}
		}
	}
	iosxr, _ := Lookup("cisco-iosxr")
	if !iosxr.SupportsDomain(semantic.DomainISIS) {
		t.Fatal("cisco-iosxr: SupportsDomain(DomainISIS) = false, want true (opt-in)")
	}
	withISIS := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains:           map[semantic.Domain]DomainSetting{semantic.DomainISIS: {Enabled: boolPtr(true)}},
	}
	isisSubs := streamSubs(t, iosxr, withISIS, "isis")
	if s := isisSubs[adj]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
		t.Errorf("cisco-iosxr opted-in isis = %v, want ON_CHANGE on %s", s, adj)
	}
	oc, _ := Lookup("openconfig")
	if oc.SupportsDomain(semantic.DomainISIS) {
		t.Error("openconfig: SupportsDomain(DomainISIS) = true, want false")
	}
}

// lsdb is opt-in per device (Options.LSDB), added only by junos.Streams (and
// inherited by junosEvo); EOS never gets it, even if the option is set, because
// the OC LSDB is empty on EOS 4.34.
func TestAdapters_lsdbStreamOnlyWhenOptedIn(t *testing.T) {
	const lsdb = "/network-instances/network-instance/protocols/protocol/isis/levels/level/link-state-database"
	withLSDB := Options{InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LSDB: true}
	for _, name := range []string{"juniper-junos", "juniper-junos-evo"} {
		a, _ := Lookup(name)
		if got := len(a.Streams(opts)); got != 10 {
			t.Fatalf("%s: without LSDB, streams = %d, want 10", name, got)
		}
		st := a.Streams(withLSDB)
		if len(st) != 11 || st[4].Name != "lsdb" {
			t.Fatalf("%s: lsdb is not at canonical index 4 of 11 streams: %v", name, st)
		}
		if s := st[4].Subscriptions; len(s) != 1 || pathString(s[0].GetPath()) != lsdb || s[0].GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
			t.Errorf("%s: lsdb = %v, want one ON_CHANGE on %s", name, s, lsdb)
		}
		if !st[4].DedicatedConn {
			t.Errorf("%s: lsdb stream must set DedicatedConn=true so Junos jsd does not throttle initial dump behind 13 shared streams", name)
		}
		for _, other := range st {
			if other.Name != "lsdb" && other.DedicatedConn {
				t.Errorf("%s: non-lsdb stream %q unexpectedly set DedicatedConn=true", name, other.Name)
			}
		}
	}
	a, _ := Lookup("arista-eos")
	for _, st := range a.Streams(withLSDB) {
		if st.Name == "lsdb" {
			t.Errorf("arista-eos: must never get the lsdb stream, even opted in")
		}
	}
}

func TestAdapters_bgpStreamOnlyWhenOptedIn_andNoPasswordOrRib(t *testing.T) {
	withBGP := Options{InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, BGP: true, BGPInterval: 20 * time.Second}
	for _, name := range []string{"juniper-junos", "juniper-junos-evo", "arista-eos", "cisco-iosxr", "openconfig"} {
		a, _ := Lookup(name)
		for _, st := range a.Streams(opts) {
			if st.Name == "bgp" {
				t.Errorf("%s: bgp stream present without opt-in", name)
			}
		}
		var foundSubs []*gnmipb.Subscription
		for _, st := range a.Streams(withBGP) {
			if st.Name == "bgp" {
				foundSubs = st.Subscriptions
				break
			}
		}
		if foundSubs == nil {
			t.Fatalf("%s: bgp stream missing when opted in", name)
		}
		paths := map[string]*gnmipb.Subscription{}
		for _, s := range foundSubs {
			p := pathString(s.GetPath())
			paths[p] = s
			if strings.Contains(p, "auth-password") || strings.Contains(p, "/rib") {
				t.Errorf("%s: forbidden subscription path %s", name, p)
			}
			if p == "/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state" ||
				p == "/network-instances/network-instance/protocols/protocol/bgp/peer-groups/peer-group/state" {
				t.Errorf("%s: must not subscribe to full neighbor/peer-group state container (exposes auth-password)", name)
			}
		}
		wantPaths := []string{
			"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/peer-as",
			"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/peer-group",
			"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/description",
			"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/session-state",
			"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/peer-type",
			"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/messages",
			"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/queues",
			"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/timers/state/negotiated-hold-time",
			"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/afi-safis/afi-safi/state/active",
			"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/afi-safis/afi-safi/state/prefixes",
			"/network-instances/network-instance/protocols/protocol/bgp/peer-groups/peer-group/state/peer-as",
			"/network-instances/network-instance/interfaces/interface/state/interface",
		}
		if name != "arista-eos" {
			wantPaths = append(wantPaths,
				"/network-instances/network-instance/protocols/protocol/bgp/peer-groups/peer-group/state/peer-type",
				"/network-instances/network-instance/protocols/protocol/bgp/peer-groups/peer-group/afi-safis/afi-safi/state/prefixes",
			)
		}
		for _, wp := range wantPaths {
			sub := paths[wp]
			if sub == nil {
				t.Errorf("%s: missing BGP subscription %s", name, wp)
			} else if sub.GetMode() != gnmipb.SubscriptionMode_SAMPLE {
				t.Errorf("%s: %s mode = %v, want SAMPLE", name, wp, sub.GetMode())
			}
		}
		if got := paths[wantPaths[0]].GetSampleInterval(); got != uint64(20*time.Second) {
			t.Errorf("%s: bgp interval = %v, want 20s", name, time.Duration(got))
		}
	}
}

func TestCapacity_parsesOpenConfigSpeedIdentities(t *testing.T) {
	a, _ := Lookup("openconfig")
	want := map[string]uint64{
		"SPEED_10MB": 10_000_000, "SPEED_100MB": 100_000_000, "SPEED_1GB": 1_000_000_000, "SPEED_2500MB": 2_500_000_000,
		"SPEED_10GB": 10_000_000_000, "SPEED_25GB": 25_000_000_000, "SPEED_100GB": 100_000_000_000, "SPEED_200GB": 200_000_000_000,
		"SPEED_400GB": 400_000_000_000, "SPEED_800GB": 800_000_000_000, "SPEED_1600GB": 1_600_000_000_000,
	}
	for in, w := range want {
		got, ok := a.Capacity(in)
		if !ok || got != w {
			t.Errorf("Capacity(%s) = %d, %v; want %d", in, got, ok, w)
		}
	}
	for _, in := range []string{"SPEED_UNKNOWN", "", "fast", "SPEED_GB"} {
		if _, ok := a.Capacity(in); ok {
			t.Errorf("Capacity(%q) must be unknown", in)
		}
	}
}

// Measured on IOS XR 25.2.2.
func TestCiscoIOSXR_encodesWhatWasMeasured(t *testing.T) {
	a, ok := Lookup("cisco-iosxr")
	if !ok {
		t.Fatal("cisco-iosxr missing")
	}
	in := subs(t, a, "interface")
	// Counters stay on SAMPLE: ON_CHANGE is accepted by the device but a stable
	// router would then send nothing for minutes and the arrival timers in
	// internal/state would take the whole device stale.
	c := in["/interfaces/interface/state/counters"]
	if c == nil || c.GetMode() != gnmipb.SubscriptionMode_SAMPLE || c.GetSampleInterval() != uint64(time.Second) {
		t.Fatalf("counters = %v, want 1 s SAMPLE", c)
	}
	for _, p := range []string{
		"/interfaces/interface/state/oper-status",
		"/interfaces/interface/state/admin-status",
		"/interfaces/interface/ethernet/state/port-speed",
	} {
		if in[p] == nil || in[p].GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
			t.Errorf("%s = %v, want ON_CHANGE", p, in[p])
		}
	}
	if l := subs(t, a, "lldp")["/lldp/interfaces/interface/neighbors"]; l == nil || l.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
		t.Fatalf("lldp = %v, want ON_CHANGE", l)
	}
	if a.LLDPAging() {
		t.Error("ON_CHANGE LLDP needs no collector-side aging")
	}
	if !a.PerInterfaceStaleness() {
		t.Error("under SAMPLE every XR interface reports every interval, idle or not")
	}
	if a.CounterMaxGap() < 46*time.Second {
		t.Errorf("CounterMaxGap = %v; refreshes of 45.8 s were measured on xr02", a.CounterMaxGap())
	}
}

func TestCounterMaxGap_onlyIOSXRAmongTheAdaptersMeasuredSoFar(t *testing.T) {
	for _, n := range []string{"arista-eos", "juniper-junos", "juniper-junos-evo", "openconfig"} {
		a, _ := Lookup(n)
		if a.CounterMaxGap() != 0 {
			t.Errorf("%s: no counter cache was measured on this platform", n)
		}
	}
}

func TestAdapters_sampleInterfaceMetadataEvery30s(t *testing.T) {
	for _, name := range Names() {
		a, _ := Lookup(name)
		in := subs(t, a, "interface")
		for _, p := range []string{"/interfaces/interface/state/description", "/interfaces/interface/state/mtu", "/interfaces/interface/state/type"} {
			if name == "juniper-junos-acx" {
				break // the state container carries description, MTU and type; 23.4 ignores leaf paths
			}
			s := in[p]
			if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: %s = %v, want SAMPLE 30s", name, p, s)
			}
		}
		// Appended last: the engine test pins SAMPLE at index 0 and ON_CHANGE at 1 for EOS.
		// juniper-junos-evo puts its first counter leaf there instead of the container.
		st := a.Streams(opts)[0].Subscriptions
		if !strings.HasPrefix(pathString(st[0].GetPath()), "/interfaces/interface/state/counters") {
			t.Errorf("%s: counters moved from index 0: %s", name, pathString(st[0].GetPath()))
		}
	}
}

func TestAdapters_lldpStreamCarriesLocalIdentity(t *testing.T) {
	for _, name := range Names() {
		a, _ := Lookup(name)
		in := subs(t, a, "lldp")
		for _, p := range []string{"/lldp/state/chassis-id", "/lldp/state/chassis-id-type", "/lldp/state/system-name"} {
			s := in[p]
			if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
				t.Errorf("%s: %s = %v, want SAMPLE 60s", name, p, s)
			}
		}
		if st := a.Streams(opts)[1].Subscriptions; pathString(st[0].GetPath()) != "/lldp/interfaces/interface/neighbors" {
			t.Errorf("%s: neighbours moved from index 0", name)
		}
	}
}

// Measured on an MX204, Junos 23.4R2-S4.11: leaf paths and mixed modes work as on EOS, a 1 s sample interval
// delivers nothing and 2 s is the floor, counters are fresh every sample, and a
// zero-valued counter is sent once (so a silent port is normal, not stale).
func TestJuniperJunos_eosShapeWithTheMeasuredFloorAndStaleness(t *testing.T) {
	a, ok := Lookup("juniper-junos")
	if !ok {
		t.Fatal("juniper-junos missing")
	}
	if junosMinSample >= 5*time.Second {
		t.Fatal("floor is not below the default stale_after; reject the configuration in engine.prepare instead of clamping")
	}
	in := subs(t, a, "interface")
	if c := in["/interfaces/interface/state/counters"]; c == nil || c.GetMode() != gnmipb.SubscriptionMode_SAMPLE || c.GetSampleInterval() != uint64(junosMinSample) {
		t.Fatalf("counters = %v, want SAMPLE clamped to the %s floor for the 1 s test options", c, junosMinSample)
	}
	for _, p := range []string{"/interfaces/interface/state/oper-status", "/interfaces/interface/state/admin-status", "/interfaces/interface/ethernet/state/port-speed"} {
		if in[p] == nil || in[p].GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
			t.Errorf("%s = %v, want ON_CHANGE", p, in[p])
		}
	}
	if l := subs(t, a, "lldp")["/lldp/interfaces/interface/neighbors"]; l == nil || l.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
		t.Fatalf("lldp = %v, want ON_CHANGE", l)
	}
	if a.LLDPAging() {
		t.Error("ON_CHANGE LLDP on Junos needs no collector-side aging")
	}
	if a.PerInterfaceStaleness() {
		t.Error("Junos sends a zero-valued counter once; a port that never carried a byte is silent by design, not stale")
	}
	if a.CounterMaxGap() != 0 {
		t.Errorf("CounterMaxGap = %v; counters advanced every sample on lab-mx204-01, no cache", a.CounterMaxGap())
	}
	// A configured interval above the floor is used as is.
	slow := Options{InterfaceInterval: 10 * time.Second, LLDPInterval: 30 * time.Second}
	for _, st := range a.Streams(slow) {
		for _, s := range st.Subscriptions {
			if pathString(s.GetPath()) == "/interfaces/interface/state/counters" && s.GetSampleInterval() != uint64(10*time.Second) {
				t.Fatalf("10 s request became %d ns", s.GetSampleInterval())
			}
		}
	}
}

// An MX204 names the module in et-0/0/1 FPC0:PIC0:PORT1:Xcvr0 and the one in
// xe-0/1/6 FPC0:PIC1:PORT6:Xcvr0: the triple is the interface's a/b/c on the
// MX204. The state/transceiver
// leafref is not usable there (PORT0 for every port), so the join is by name.
func TestJuniperJunos_transceiverPort_readsTheFPCPICPORTTriple(t *testing.T) {
	a, _ := Lookup("juniper-junos")
	want := map[string]string{
		"FPC0:PIC0:PORT1:Xcvr0":          "0/0/1",
		"FPC0:PIC1:PORT6:Xcvr0":          "0/1/6",
		"CHASSIS0:FPC0:PIC0:PORT3:Xcvr0": "0/0/3",
		"FPC1:PIC2:PORT47:Xcvr47":        "1/2/47",
		"FPC0:PIC0:PORT3":                "0/0/3", // if the transceiver container hangs off the port itself
	}
	for in, w := range want {
		if got, ok := a.TransceiverPort(in); !ok || got != w {
			t.Errorf("TransceiverPort(%q) = %q, %v; want %q", in, got, ok, w)
		}
	}
	for _, in := range []string{"FPC0:PIC0:PORT3:Xcvr0:Foo", "xFPC0:PIC0:PORT3:Xcvr0", "FPC0:PIC0", "PORT3:Xcvr0", "Ethernet53", "Optics0/0/0/3", ""} {
		if _, ok := a.TransceiverPort(in); ok {
			t.Errorf("TransceiverPort(%q) must not resolve", in)
		}
	}
}

// Measured on a PTX10001-36MR, Junos Evolved 24.4R2-S4.11: everything the MX204 does,
// with one difference that changes the subscription. Under Evolved the
// counters container also carries per-queue statistics (661 unmapped updates/s
// against 142 mapped on a 36-port box), while the nine counter leaves
// subscribed individually deliver exactly themselves; on the MX204 the leaf
// form delivers the container plus extra leaves, so only Evolved uses it.
func TestJuniperJunosEvo_junosShapeWithNineCounterLeaves(t *testing.T) {
	a, ok := Lookup("juniper-junos-evo")
	if !ok {
		t.Fatal("juniper-junos-evo missing")
	}
	in := subs(t, a, "interface")
	if in["/interfaces/interface/state/counters"] != nil {
		t.Fatal("the counters container floods the collector with per-queue statistics on Evolved")
	}
	for _, leaf := range []string{"in-octets", "out-octets", "in-pkts", "out-pkts", "in-errors", "out-errors", "in-discards", "out-discards", "carrier-transitions"} {
		c := in["/interfaces/interface/state/counters/"+leaf]
		if c == nil || c.GetMode() != gnmipb.SubscriptionMode_SAMPLE || c.GetSampleInterval() != uint64(junosMinSample) {
			t.Errorf("%s = %v, want SAMPLE clamped to the %s floor for the 1 s test options", leaf, c, junosMinSample)
		}
	}
	for _, p := range []string{"/interfaces/interface/state/oper-status", "/interfaces/interface/state/admin-status", "/interfaces/interface/ethernet/state/port-speed"} {
		if in[p] == nil || in[p].GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
			t.Errorf("%s = %v, want ON_CHANGE", p, in[p])
		}
	}
	junos, _ := Lookup("juniper-junos")
	for _, i := range []int{1, 2, 3} { // the LLDP, optics and isis streams are the MX204's
		if got, want := a.Streams(opts)[i].Subscriptions, junos.Streams(opts)[i].Subscriptions; len(got) != len(want) || pathString(got[0].GetPath()) != pathString(want[0].GetPath()) {
			t.Errorf("stream %d differs from juniper-junos: %v", i, got)
		}
	}
	if a.LLDPAging() || a.PerInterfaceStaleness() || a.CounterMaxGap() != 0 {
		t.Error("ON_CHANGE LLDP, a down port sends no counter at all, counters fresh every sample: the MX204 rules hold")
	}
	if p, ok := a.TransceiverPort("FPC0:PIC2:PORT11:Xcvr0"); !ok || p != "0/2/11" {
		t.Errorf("TransceiverPort = %q, %v; the PTX names modules by the same triple", p, ok)
	}
	if c, ok := a.Capacity("SPEED_400GB"); !ok || c != 400_000_000_000 {
		t.Errorf("Capacity(SPEED_400GB) = %d, %v; 17 of the PTX's ports report it", c, ok)
	}
}

// The interface names Junos sends under /interfaces/interface
// (MX204: 45 names; PTX10001-36MR: 65 names):
// beyond the physical ports, the aggregates, the loopback and the routing
// engine's own Ethernet ports, Junos exports its internal pseudo devices, none
// of which ever carries a counter the operator wants and all of which sit in
// the live table as INITIALIZING for ever. Both adapters name them so the
// engine drops them before the store.
func TestJunos_pseudoInterfaces_areTheMeasuredInternalDevices(t *testing.T) {
	pseudo := []string{
		// MX204
		"cbp0", "demux0", "dsc", "esi", "fti0", "fti7", "gre", "ipip", "irb", "jsrv", "lc-0/0/0", "lsi", "mif", "mtun",
		"pfe-0/0/0", "pfh-0/0/0", "pimd", "pime", "pip0", "pp0", "rbeb", "tap", "vtep",
		// PTX10001-36MR adds the load-balancing devices and .local.
		".dlb0", ".dlb5", ".rlb0", ".rlb5", ".local.",
	}
	real := []string{"et-0/0/1", "xe-0/1/6", "ge-0/0/0", "et-0/0/1:0", "gr-0/0/0", "ae0", "ae12", "lo0", "fxp0", "em2", "re0:mgmt-0"}
	for _, n := range []string{"juniper-junos", "juniper-junos-acx", "juniper-junos-evo"} {
		a, _ := Lookup(n)
		for _, name := range pseudo {
			if !a.PseudoInterface(name) {
				t.Errorf("%s: %q is an internal pseudo device on both routers", n, name)
			}
		}
		for _, name := range real {
			if a.PseudoInterface(name) {
				t.Errorf("%s: %q is a real interface", n, name)
			}
		}
	}
}

func TestCiscoIOSXR_pseudoInterfaces_filtersNull0(t *testing.T) {
	a, _ := Lookup("cisco-iosxr")
	if !a.PseudoInterface("Null0") {
		t.Error("cisco-iosxr: Null0 is an internal pseudo interface and must be filtered")
	}
	for _, real := range []string{"TenGigE0/0/0/3", "HundredGigE0/0/1/0", "Bundle-Ether1", "Loopback0", "MgmtEth0/RP0/CPU0/0"} {
		if a.PseudoInterface(real) {
			t.Errorf("cisco-iosxr: %q is a real interface", real)
		}
	}
}

func TestPseudoInterface_onlyJunosAndIOSXRHaveMeasuredLists(t *testing.T) {
	for _, n := range []string{"arista-eos", "openconfig"} {
		a, _ := Lookup(n)
		for _, name := range []string{"dsc", "esi", "fti0", "Ethernet1", "Null0", "Loopback0"} {
			if a.PseudoInterface(name) {
				t.Errorf("%s: nothing was measured as a pseudo device on this platform, %q must pass", n, name)
			}
		}
	}
}

func TestCiscoIOSXR_transceiverPort_readsFourTuple(t *testing.T) {
	a, _ := Lookup("cisco-iosxr")
	want := map[string]string{
		"Optics0/0/0/3":  "0/0/0/3",
		"Optics0/0/0/31": "0/0/0/31",
		"Optics0/0/1/0":  "0/0/1/0",
	}
	for in, w := range want {
		if got, ok := a.TransceiverPort(in); !ok || got != w {
			t.Errorf("TransceiverPort(%q) = %q, %v; want %q", in, got, ok, w)
		}
	}
	for _, in := range []string{"FPC0:PIC0:PORT3:Xcvr0", "TenGigE0/0/0/3", "Optics0/0/0", "Optics0/0/0/3.100", ""} {
		if _, ok := a.TransceiverPort(in); ok {
			t.Errorf("TransceiverPort(%q) must not resolve", in)
		}
	}
}

func TestTransceiverPort_onlyJunosAndIOSXRNameComponentsByPort(t *testing.T) {
	for _, n := range []string{"arista-eos", "juniper-junos-acx", "openconfig"} {
		a, _ := Lookup(n)
		if _, ok := a.TransceiverPort("FPC0:PIC0:PORT3:Xcvr0"); ok {
			t.Errorf("%s: the component name is the interface name on this platform", n)
		}
		if _, ok := a.TransceiverPort("Optics0/0/0/3"); ok {
			t.Errorf("%s: Optics0/0/0/3 must not resolve on this platform", n)
		}
	}
}

// TestJuniperJunosACX_containersOnlyNoOpticsNoPortCounters pins what was
// measured on the ACX5448: 23.4
// ignores leaf paths, so status, speed and metadata come from two ON_CHANGE
// containers; the counters container stays for the routing-engine interfaces,
// whose 2 s samples feed the interface domain; no optics stream.
func TestJuniperJunosACX_containersOnlyNoOpticsNoPortCounters(t *testing.T) {
	a, ok := Lookup("juniper-junos-acx")
	if !ok {
		t.Fatal("juniper-junos-acx missing")
	}
	st := a.Streams(opts)
	if len(st) != 6 || st[0].Name != "interface" || st[1].Name != "lldp" || st[2].Name != "isis" || st[3].Name != "system" || st[4].Name != "resources" || st[5].Name != "ntp" {
		t.Fatalf("streams = %v, want interface, lldp, isis, system, resources, ntp", st)
	}
	in := subs(t, a, "interface")
	if len(in) != 5 {
		t.Fatalf("interface subscriptions = %d, want counters + state + ethernet/state + aggregation/state + lacp", len(in))
	}
	if c := in["/interfaces/interface/state/counters"]; c == nil || c.GetMode() != gnmipb.SubscriptionMode_SAMPLE || c.GetSampleInterval() != uint64(junosMinSample) {
		t.Errorf("counters = %v, want SAMPLE clamped to the 2 s floor", c)
	}
	for _, p := range []string{"/interfaces/interface/state", "/interfaces/interface/ethernet/state"} {
		if s := in[p]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
			t.Errorf("%s = %v, want ON_CHANGE", p, s)
		}
	}
	if !a.NoPortCounters() || a.PerInterfaceStaleness() || a.LLDPAging() || a.CounterMaxGap() != 0 {
		t.Error("want NoPortCounters, no per-interface staleness, no LLDP aging, no counter cache")
	}
	if n := len(a.Streams(Options{InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LSDB: true})); n != 6 {
		t.Errorf("LSDB on: %d streams; config rejects isis_lsdb for the ACX and the adapter adds nothing", n)
	}
	for _, n := range Names() {
		if b, _ := Lookup(n); n != "juniper-junos-acx" && b.NoPortCounters() {
			t.Errorf("%s: NoPortCounters, but its port counters were measured", n)
		}
	}
}

func TestAdapters_systemAndHardwareStreams(t *testing.T) {
	for _, name := range Names() {
		a, _ := Lookup(name)
		sys := subs(t, a, "system")
		switch name {
		case "juniper-junos", "juniper-junos-acx", "arista-eos":
			// Junos 23.4 lacks leaf support; EOS 4.28 rejects individual leaf paths
			// for software-version and last-configuration-timestamp with InvalidArgument,
			// whereas /system/state succeeds on both EOS 4.28 and 4.34.
			s := sys["/system/state"]
			if len(sys) != 1 || s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
				t.Errorf("%s: system subs = %v, want /system/state SAMPLE 60s", name, sys)
			}
		case "cisco-iosxr":
			// IOS-XR closes the stream with EOF on last-configuration-timestamp.
			if len(sys) != 4 || sys["/system/state/last-configuration-timestamp"] != nil {
				t.Errorf("%s: system subs = %v, want 4 leaves without last-configuration-timestamp", name, sys)
			}
			for _, p := range []string{"/system/state/hostname", "/system/state/software-version", "/system/state/boot-time", "/system/state/current-datetime"} {
				s := sys[p]
				if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
					t.Errorf("%s: %s = %v, want SAMPLE 60s", name, p, s)
				}
			}
		default:
			if len(sys) != 5 {
				t.Errorf("%s: system subs = %v, want 5 leaves", name, sys)
			}
			for _, p := range []string{
				"/system/state/hostname",
				"/system/state/software-version",
				"/system/state/boot-time",
				"/system/state/current-datetime",
				"/system/state/last-configuration-timestamp",
			} {
				s := sys[p]
				if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
					t.Errorf("%s: %s = %v, want SAMPLE 60s", name, p, s)
				}
			}
		}
		if name == "juniper-junos-acx" {
			for _, st := range a.Streams(opts) {
				if st.Name == "hardware" {
					t.Errorf("%s: must omit hardware stream (no /components)", name)
				}
			}
			continue
		}
		hw := subs(t, a, "hardware")
		if s := hw["/components/component/state"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
			t.Errorf("%s: hardware component/state = %v, want SAMPLE 60s", name, s)
		}
		psuSub := hw["/components/component/power-supply/state"]
		fanSub := hw["/components/component/fan/state"]
		if name == "juniper-junos" {
			if psuSub != nil || fanSub != nil {
				t.Errorf("%s: must not subscribe to power-supply/state or fan/state (rejected by Junos 23.4 MX204)", name)
			}
		} else {
			if psuSub == nil || psuSub.GetMode() != gnmipb.SubscriptionMode_SAMPLE || psuSub.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: hardware power-supply/state = %v, want SAMPLE 30s", name, psuSub)
			}
			if fanSub == nil || fanSub.GetMode() != gnmipb.SubscriptionMode_SAMPLE || fanSub.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: hardware fan/state = %v, want SAMPLE 30s", name, fanSub)
			}
		}
	}
}

func TestAdapters_lagAndLacpSubscriptions(t *testing.T) {
	for _, name := range Names() {
		a, _ := Lookup(name)
		in := subs(t, a, "interface")
		if s := in["/interfaces/interface/aggregation/state"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
			t.Errorf("%s: aggregation/state = %v, want SAMPLE 30s", name, s)
		}
		aggID := in["/interfaces/interface/ethernet/state/aggregate-id"]
		if name == "juniper-junos" || name == "juniper-junos-acx" {
			if aggID != nil {
				t.Errorf("%s: must not subscribe to ethernet/state/aggregate-id (rejected by Junos 23.4)", name)
			}
		} else if aggID == nil || aggID.GetMode() != gnmipb.SubscriptionMode_SAMPLE || aggID.GetSampleInterval() != uint64(30*time.Second) {
			t.Errorf("%s: aggregate-id = %v, want SAMPLE 30s", name, aggID)
		}
		switch name {
		case "arista-eos":
			if s := in["/lacp/interfaces/interface/members/member/state"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
				t.Errorf("%s: lacp = %v, want ON_CHANGE on members/member/state", name, s)
			}
		case "juniper-junos", "juniper-junos-evo", "juniper-junos-acx":
			if s := in["/lacp/interfaces/interface"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: lacp = %v, want SAMPLE 30s on /lacp/interfaces/interface", name, s)
			}
		default:
			if s := in["/lacp/interfaces/interface/members/member/state"]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: lacp = %v, want SAMPLE 30s on members/member/state", name, s)
			}
		}
	}
}

func TestAdapters_bfdStream(t *testing.T) {
	for _, name := range Names() {
		a, _ := Lookup(name)
		if name == "juniper-junos-acx" {
			for _, st := range a.Streams(opts) {
				if st.Name == "bfd" {
					t.Errorf("%s: must omit bfd stream (unsupported on ACX5448)", name)
				}
			}
			continue
		}
		bfdSubs := subs(t, a, "bfd")
		s := bfdSubs["/bfd/interfaces/interface"]
		if s == nil {
			t.Fatalf("%s: missing /bfd/interfaces/interface subscription", name)
		}
		if name == "openconfig" {
			if s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: bfd = %v, want SAMPLE 30s", name, s)
			}
		} else if s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
			t.Errorf("%s: bfd = %v, want ON_CHANGE", name, s)
		}
	}
}

func TestAdapters_ospfStream(t *testing.T) {
	const ospfPath = "/network-instances/network-instance/protocols/protocol/ospfv2/areas/area/interfaces/interface/neighbors/neighbor/state"
	a, _ := Lookup("cisco-iosxr")
	ospfSubs := subs(t, a, "ospf")
	s := ospfSubs[ospfPath]
	if s == nil || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
		t.Fatalf("cisco-iosxr: ospf = %v, want ON_CHANGE on %s", s, ospfPath)
	}
	const upPath = "/ospf/processes/process/default-vrf/adjacency-information/neighbors/neighbor/neighbor-up-time"
	up := ospfSubs[upPath]
	if up == nil || up.GetPath().GetOrigin() != "Cisco-IOS-XR-ipv4-ospf-oper" || up.GetMode() != gnmipb.SubscriptionMode_SAMPLE || up.GetSampleInterval() != uint64(30*time.Second) {
		t.Errorf("cisco-iosxr: ospf uptime = %v, want native SAMPLE 30s on %s", up, upPath)
	}
	for _, name := range []string{"arista-eos", "juniper-junos", "juniper-junos-acx", "juniper-junos-evo", "openconfig"} {
		other, _ := Lookup(name)
		for _, st := range other.Streams(opts) {
			if st.Name == "ospf" {
				t.Errorf("%s: ospf stream must not be enabled by default", name)
			}
		}
	}
	withOSPF := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains:           map[semantic.Domain]DomainSetting{semantic.DomainOSPF: {Enabled: boolPtr(true)}},
	}
	for _, name := range []string{"juniper-junos", "juniper-junos-evo"} {
		a, _ := Lookup(name)
		if !a.SupportsDomain(semantic.DomainOSPF) {
			t.Errorf("%s: SupportsDomain(DomainOSPF) = false, want true (opt-in)", name)
		}
		subs := streamSubs(t, a, withOSPF, "ospf")
		if s := subs[ospfPath]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
			t.Errorf("%s opted-in ospf = %v, want ON_CHANGE on %s", name, s, ospfPath)
		}
		if len(subs) != 1 {
			t.Errorf("%s: ospf has %d subscriptions, want 1: the native uptime is IOS XR only", name, len(subs))
		}
	}
	for _, name := range []string{"juniper-junos-acx", "openconfig"} {
		a, _ := Lookup(name)
		if a.SupportsDomain(semantic.DomainOSPF) {
			t.Errorf("%s: SupportsDomain(DomainOSPF) = true, want false", name)
		}
		for _, st := range a.Streams(withOSPF) {
			if st.Name == "ospf" {
				t.Errorf("%s: must not produce ospf stream even when opted in", name)
			}
		}
	}
}

func boolPtr(v bool) *bool { return &v }

func streamNames(a Adapter, o Options) []semantic.Domain {
	st := a.Streams(o)
	out := make([]semantic.Domain, len(st))
	for i, s := range st {
		out[i] = semantic.Domain(s.Name)
	}
	return out
}

func streamSubs(t *testing.T, a Adapter, o Options, stream string) map[string]*gnmipb.Subscription {
	t.Helper()
	for _, st := range a.Streams(o) {
		if st.Name == stream {
			out := map[string]*gnmipb.Subscription{}
			for _, s := range st.Subscriptions {
				out[pathString(s.GetPath())] = s
			}
			return out
		}
	}
	t.Fatalf("%s: stream %q missing", a.Name(), stream)
	return nil
}

func TestAdapters_domainsOverrideEnableDisableAndInterval(t *testing.T) {
	// Verify SupportsDomain and DefaultDomains across every adapter.
	wantSupported := map[string]map[semantic.Domain]bool{
		"openconfig": {
			semantic.DomainInterface: true, semantic.DomainLLDP: true, semantic.DomainOptics: true,
			semantic.DomainBGP: true, semantic.DomainSystem: true, semantic.DomainHardware: true,
			semantic.DomainBFD: true, semantic.DomainAlarms: true, semantic.DomainResources: true,
			semantic.DomainNTP: true, semantic.DomainQoS: true, semantic.DomainPipeline: true,
			semantic.DomainForwarding: true,
		},
		"arista-eos": {
			semantic.DomainInterface: true, semantic.DomainLLDP: true, semantic.DomainOptics: true,
			semantic.DomainISIS: true, semantic.DomainBGP: true, semantic.DomainSystem: true,
			semantic.DomainHardware: true, semantic.DomainBFD: true, semantic.DomainOSPF: true,
			semantic.DomainAlarms: true, semantic.DomainResources: true, semantic.DomainNTP: true,
			semantic.DomainQoS: true, semantic.DomainPipeline: true, semantic.DomainForwarding: true,
			semantic.DomainEVPN: true, semantic.DomainVXLAN: true,
		},
		"cisco-iosxr": {
			semantic.DomainInterface: true, semantic.DomainLLDP: true, semantic.DomainOptics: true,
			semantic.DomainISIS: true, semantic.DomainBGP: true, semantic.DomainSystem: true, semantic.DomainHardware: true,
			semantic.DomainBFD: true, semantic.DomainOSPF: true, semantic.DomainAlarms: true,
			semantic.DomainResources: true, semantic.DomainNTP: true, semantic.DomainQoS: true,
			semantic.DomainPipeline: true, semantic.DomainForwarding: true,
		},
		"juniper-junos": {
			semantic.DomainInterface: true, semantic.DomainLLDP: true, semantic.DomainOptics: true,
			semantic.DomainISIS: true, semantic.DomainLSDB: true, semantic.DomainBGP: true,
			semantic.DomainSystem: true, semantic.DomainHardware: true, semantic.DomainBFD: true,
			semantic.DomainOSPF: true, semantic.DomainAlarms: true, semantic.DomainResources: true,
			semantic.DomainNTP: true, semantic.DomainQoS: true, semantic.DomainPipeline: true,
			semantic.DomainForwarding: true,
		},
		"juniper-junos-evo": {
			semantic.DomainInterface: true, semantic.DomainLLDP: true, semantic.DomainOptics: true,
			semantic.DomainISIS: true, semantic.DomainLSDB: true, semantic.DomainBGP: true,
			semantic.DomainSystem: true, semantic.DomainHardware: true, semantic.DomainBFD: true,
			semantic.DomainOSPF: true, semantic.DomainAlarms: true, semantic.DomainResources: true,
			semantic.DomainNTP: true, semantic.DomainQoS: true, semantic.DomainPipeline: true,
			semantic.DomainForwarding: true,
		},
		"juniper-junos-acx": {
			semantic.DomainInterface: true, semantic.DomainLLDP: true, semantic.DomainISIS: true, semantic.DomainSystem: true,
			semantic.DomainResources: true, semantic.DomainNTP: true, semantic.DomainForwarding: true,
		},
	}

	allDoms := semantic.AllDomains()
	for _, name := range Names() {
		a, _ := Lookup(name)
		sup := wantSupported[name]
		for _, d := range allDoms {
			if got := a.SupportsDomain(d); got != sup[d] {
				t.Errorf("%s: SupportsDomain(%q) = %v, want %v", name, d, got, sup[d])
			}
		}
		gotDefault := a.DefaultDomains()
		gotStreams := streamNames(a, opts)
		if len(gotDefault) != len(gotStreams) {
			t.Fatalf("%s: DefaultDomains = %v, Streams(opts) = %v", name, gotDefault, gotStreams)
		}
		for i := range gotDefault {
			if gotDefault[i] != gotStreams[i] {
				t.Errorf("%s: DefaultDomains[%d] = %q, Streams[%d] = %q", name, i, gotDefault[i], i, gotStreams[i])
			}
		}
	}

	// Disabling optics and hardware omits those streams while keeping canonical order.
	eosAdapter, _ := Lookup("arista-eos")
	eosDisabled := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainOptics:   {Enabled: boolPtr(false)},
			semantic.DomainHardware: {Enabled: boolPtr(false)},
		},
	}
	wantEOS := []semantic.Domain{
		semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainISIS, semantic.DomainSystem, semantic.DomainBFD, semantic.DomainResources, semantic.DomainNTP,
	}
	gotEOS := streamNames(eosAdapter, eosDisabled)
	if len(gotEOS) != len(wantEOS) {
		t.Fatalf("arista-eos disabled streams = %v, want %v", gotEOS, wantEOS)
	}
	for i := range wantEOS {
		if gotEOS[i] != wantEOS[i] {
			t.Errorf("arista-eos disabled[%d] = %q, want %q", i, gotEOS[i], wantEOS[i])
		}
	}

	// Enabling BGP via Options.Domains with custom SampleInterval works on EOS (12s)
	// and is clamped to junosMinSample (2s) on Junos and Junos EVO when 1s is requested.
	eosBGP := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainBGP: {Enabled: boolPtr(true), SampleInterval: 12 * time.Second},
		},
	}
	bgpSubs := streamSubs(t, eosAdapter, eosBGP, "bgp")
	const bgpPeerAS = "/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/peer-as"
	if got := bgpSubs[bgpPeerAS].GetSampleInterval(); got != uint64(12*time.Second) {
		t.Errorf("arista-eos bgp interval = %v, want 12s", time.Duration(got))
	}

	for _, name := range []string{"juniper-junos", "juniper-junos-evo"} {
		a, _ := Lookup(name)
		jOpts := Options{
			InterfaceInterval: time.Second,
			LLDPInterval:      30 * time.Second,
			Domains: map[semantic.Domain]DomainSetting{
				semantic.DomainBGP:       {Enabled: boolPtr(true), SampleInterval: time.Second},
				semantic.DomainLSDB:      {Enabled: boolPtr(true)},
				semantic.DomainInterface: {SampleInterval: 5 * time.Second},
				semantic.DomainOptics:    {SampleInterval: time.Second},
				semantic.DomainSystem:    {SampleInterval: time.Second},
				semantic.DomainHardware:  {SampleInterval: time.Second},
			},
		}
		jBGP := streamSubs(t, a, jOpts, "bgp")
		if got := jBGP[bgpPeerAS].GetSampleInterval(); got != uint64(junosMinSample) {
			t.Errorf("%s bgp interval = %v, want clamped %v", name, time.Duration(got), junosMinSample)
		}
		// Verify canonical order when both lsdb and bgp are enabled: interface, lldp, optics, isis, lsdb, bgp, system, hardware, bfd, alarms, resources, ntp
		names := streamNames(a, jOpts)
		wantOrder := []semantic.Domain{
			semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainOptics,
			semantic.DomainISIS, semantic.DomainLSDB, semantic.DomainBGP,
			semantic.DomainSystem, semantic.DomainHardware, semantic.DomainBFD, semantic.DomainAlarms, semantic.DomainResources, semantic.DomainNTP,
		}
		if len(names) != len(wantOrder) {
			t.Fatalf("%s canonical streams = %v, want %v", name, names, wantOrder)
		}
		for i := range wantOrder {
			if names[i] != wantOrder[i] {
				t.Errorf("%s stream[%d] = %q, want %q", name, i, names[i], wantOrder[i])
			}
		}
		// Interface custom interval (5s > 2s floor) honored.
		jIf := streamSubs(t, a, jOpts, "interface")
		var counterSub *gnmipb.Subscription
		for p, s := range jIf {
			if strings.HasPrefix(p, "/interfaces/interface/state/counters") {
				counterSub = s
				break
			}
		}
		if counterSub == nil || counterSub.GetSampleInterval() != uint64(5*time.Second) {
			t.Errorf("%s interface custom interval = %v, want 5s", name, counterSub)
		}
		// Optics, system, hardware clamped to junosMinSample when 1s requested.
		jOpt := streamSubs(t, a, jOpts, "optics")
		if got := jOpt["/components/component/transceiver/physical-channels/channel/state"].GetSampleInterval(); got != uint64(junosMinSample) {
			t.Errorf("%s optics channel interval = %v, want clamped %v", name, time.Duration(got), junosMinSample)
		}
		jSys := streamSubs(t, a, jOpts, "system")
		for p, s := range jSys {
			if s.GetSampleInterval() != uint64(junosMinSample) {
				t.Errorf("%s system %s interval = %v, want clamped %v", name, p, time.Duration(s.GetSampleInterval()), junosMinSample)
			}
		}
		jHW := streamSubs(t, a, jOpts, "hardware")
		if name == "juniper-junos" {
			if got := jHW["/components/component/state"].GetSampleInterval(); got != uint64(junosMinSample) {
				t.Errorf("%s hardware state interval = %v, want clamped %v", name, time.Duration(got), junosMinSample)
			}
		} else {
			if got := jHW["/components/component/fan/state"].GetSampleInterval(); got != uint64(junosMinSample) {
				t.Errorf("%s hardware fan interval = %v, want clamped %v", name, time.Duration(got), junosMinSample)
			}
		}
	}

	// Custom intervals on openconfig, eos, iosxr, and acx.
	ocAdapter, _ := Lookup("openconfig")
	ocOpts := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainLLDP:     {SampleInterval: 15 * time.Second},
			semantic.DomainOptics:   {SampleInterval: 20 * time.Second},
			semantic.DomainSystem:   {SampleInterval: 120 * time.Second},
			semantic.DomainHardware: {SampleInterval: 10 * time.Second},
			semantic.DomainBFD:      {SampleInterval: 5 * time.Second},
		},
	}
	if got := streamSubs(t, ocAdapter, ocOpts, "lldp")["/lldp/interfaces/interface/neighbors"].GetSampleInterval(); got != uint64(15*time.Second) {
		t.Errorf("openconfig lldp interval = %v, want 15s", time.Duration(got))
	}
	if got := streamSubs(t, ocAdapter, ocOpts, "optics")["/components/component/transceiver/physical-channels/channel/state"].GetSampleInterval(); got != uint64(20*time.Second) {
		t.Errorf("openconfig optics channel interval = %v, want 20s", time.Duration(got))
	}
	if got := streamSubs(t, ocAdapter, ocOpts, "system")["/system/state/hostname"].GetSampleInterval(); got != uint64(120*time.Second) {
		t.Errorf("openconfig system interval = %v, want 120s", time.Duration(got))
	}
	if got := streamSubs(t, ocAdapter, ocOpts, "hardware")["/components/component/power-supply/state"].GetSampleInterval(); got != uint64(10*time.Second) {
		t.Errorf("openconfig hardware psu interval = %v, want 10s", time.Duration(got))
	}
	if got := streamSubs(t, ocAdapter, ocOpts, "bfd")["/bfd/interfaces/interface"].GetSampleInterval(); got != uint64(5*time.Second) {
		t.Errorf("openconfig bfd interval = %v, want 5s", time.Duration(got))
	}

	xrAdapter, _ := Lookup("cisco-iosxr")
	xrOpts := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainOptics: {SampleInterval: 15 * time.Second},
			semantic.DomainOSPF:   {Enabled: boolPtr(false)},
		},
	}
	if got := streamSubs(t, xrAdapter, xrOpts, "optics")["/optics-oper/optics-ports/optics-port/optics-info/lane-data"].GetSampleInterval(); got != uint64(15*time.Second) {
		t.Errorf("cisco-iosxr optics lane-data interval = %v, want 15s", time.Duration(got))
	}
	for _, st := range xrAdapter.Streams(xrOpts) {
		if st.Name == "ospf" {
			t.Errorf("cisco-iosxr ospf should be omitted when disabled")
		}
	}

	// EOS optics and system custom intervals.
	eosCustom := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainOptics: {SampleInterval: 45 * time.Second},
			semantic.DomainSystem: {SampleInterval: 90 * time.Second},
		},
	}
	if got := streamSubs(t, eosAdapter, eosCustom, "optics")["/components/component/transceiver"].GetSampleInterval(); got != uint64(45*time.Second) {
		t.Errorf("arista-eos optics interval = %v, want 45s", time.Duration(got))
	}
	if got := streamSubs(t, eosAdapter, eosCustom, "system")["/system/state"].GetSampleInterval(); got != uint64(90*time.Second) {
		t.Errorf("arista-eos system interval = %v, want 90s", time.Duration(got))
	}
}

func TestStreams_interfaceExtendedCounters_perVendor(t *testing.T) {
	const (
		inPausePath  = "/interfaces/interface/ethernet/state/counters/in-mac-pause-frames"
		outPausePath = "/interfaces/interface/ethernet/state/counters/out-mac-pause-frames"
	)
	evoNewLeaves := []string{
		"/interfaces/interface/state/counters/in-fcs-errors",
		"/interfaces/interface/state/counters/in-unicast-pkts",
		"/interfaces/interface/state/counters/out-unicast-pkts",
		"/interfaces/interface/state/counters/in-multicast-pkts",
		"/interfaces/interface/state/counters/out-multicast-pkts",
		"/interfaces/interface/state/counters/in-broadcast-pkts",
		"/interfaces/interface/state/counters/out-broadcast-pkts",
	}

	fastOpts := Options{InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second}
	slowOpts := Options{InterfaceInterval: 5 * time.Second, LLDPInterval: 30 * time.Second}

	// eos, iosxr, generic: include ethernet/state/counters/{in,out}-mac-pause-frames at every.
	for _, name := range []string{"arista-eos", "cisco-iosxr", "openconfig"} {
		a, _ := Lookup(name)
		for _, tc := range []struct {
			label string
			o     Options
			want  time.Duration
		}{
			{"1s", fastOpts, time.Second},
			{"5s", slowOpts, 5 * time.Second},
		} {
			in := streamSubs(t, a, tc.o, "interface")
			for _, p := range []string{inPausePath, outPausePath} {
				s := in[p]
				if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(tc.want) {
					t.Errorf("%s (%s): %s = %v, want SAMPLE %v", name, tc.label, p, s, tc.want)
				}
			}
		}
		if name == "arista-eos" || name == "cisco-iosxr" {
			st := a.Streams(fastOpts)[0].Subscriptions
			if pathString(st[0].GetPath()) != "/interfaces/interface/state/counters" || st[0].GetMode() != gnmipb.SubscriptionMode_SAMPLE {
				t.Errorf("%s: index 0 changed to %v", name, st[0])
			}
			if pathString(st[1].GetPath()) != "/interfaces/interface/state/oper-status" || st[1].GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
				t.Errorf("%s: index 1 changed to %v", name, st[1])
			}
		}
	}

	// juniper-junos-evo: 7 verified state/counters leaves + ethernet/state/counters/{in,out}-mac-pause-frames
	// clamped at junosMinSample, and MUST NOT include rejected state/counters/{in,out}-pause-pkts or in-unknown-proto-pkts.
	evoAdapter, _ := Lookup("juniper-junos-evo")
	for _, tc := range []struct {
		label string
		o     Options
		want  time.Duration
	}{
		{"1s clamped", fastOpts, junosMinSample},
		{"5s", slowOpts, 5 * time.Second},
	} {
		in := streamSubs(t, evoAdapter, tc.o, "interface")
		for _, p := range append(append([]string(nil), evoNewLeaves...), inPausePath, outPausePath) {
			s := in[p]
			if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(tc.want) {
				t.Errorf("juniper-junos-evo (%s): %s = %v, want SAMPLE %v", tc.label, p, s, tc.want)
			}
		}
		for _, rejected := range []string{
			"/interfaces/interface/state/counters",
			"/interfaces/interface/state/counters/in-pause-pkts",
			"/interfaces/interface/state/counters/out-pause-pkts",
			"/interfaces/interface/state/counters/in-unknown-proto-pkts",
		} {
			if in[rejected] != nil {
				t.Errorf("juniper-junos-evo (%s): rejected path %s must NOT be subscribed", tc.label, rejected)
			}
		}
	}

	// juniper-junos: unchanged state/counters container (already emits all 9 new leaves incl. in/out-pause-pkts).
	junosAdapter, _ := Lookup("juniper-junos")
	junosIn := streamSubs(t, junosAdapter, fastOpts, "interface")
	if c := junosIn["/interfaces/interface/state/counters"]; c == nil || c.GetMode() != gnmipb.SubscriptionMode_SAMPLE || c.GetSampleInterval() != uint64(junosMinSample) {
		t.Errorf("juniper-junos: state/counters = %v, want SAMPLE %v", c, junosMinSample)
	}
	for _, p := range append(append([]string(nil), evoNewLeaves...), inPausePath, outPausePath) {
		if junosIn[p] != nil {
			t.Errorf("juniper-junos: unexpected individual leaf path %s (uses state/counters container)", p)
		}
	}

	// juniper-junos-acx: unchanged (NoPortCounters).
	acxAdapter, _ := Lookup("juniper-junos-acx")
	acxIn := streamSubs(t, acxAdapter, fastOpts, "interface")
	if !acxAdapter.NoPortCounters() || len(acxIn) != 5 {
		t.Errorf("juniper-junos-acx: NoPortCounters=%v len=%d, want true and 5", acxAdapter.NoPortCounters(), len(acxIn))
	}
	if acxIn[inPausePath] != nil || acxIn[outPausePath] != nil {
		t.Errorf("juniper-junos-acx: unexpected ethernet pause subscriptions")
	}
}

func TestStreams_systemDomain_perVendor(t *testing.T) {
	allFive := []string{
		"/system/state/hostname",
		"/system/state/software-version",
		"/system/state/boot-time",
		"/system/state/current-datetime",
		"/system/state/last-configuration-timestamp",
	}

	// EOS 4.28 & 4.34: container /system/state only (never leaf last-configuration-timestamp).
	eosAdapter, _ := Lookup("arista-eos")
	eosSys := streamSubs(t, eosAdapter, opts, "system")
	if len(eosSys) != 1 || eosSys["/system/state"] == nil || eosSys["/system/state"].GetMode() != gnmipb.SubscriptionMode_SAMPLE || eosSys["/system/state"].GetSampleInterval() != uint64(60*time.Second) {
		t.Fatalf("arista-eos system = %v, want single /system/state SAMPLE 60s", eosSys)
	}
	for _, leaf := range allFive {
		if eosSys[leaf] != nil {
			t.Errorf("arista-eos must not subscribe to leaf %s (breaks EOS 4.28)", leaf)
		}
	}

	// IOS-XR: 4 leaves ONLY; last-configuration-timestamp closes stream with EOF on live hardware.
	xrAdapter, _ := Lookup("cisco-iosxr")
	xrSys := streamSubs(t, xrAdapter, opts, "system")
	if len(xrSys) != 4 || xrSys["/system/state/last-configuration-timestamp"] != nil {
		t.Fatalf("cisco-iosxr system = %v, want 4 leaves without last-configuration-timestamp", xrSys)
	}
	for _, leaf := range allFive[:4] {
		s := xrSys[leaf]
		if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
			t.Errorf("cisco-iosxr %s = %v, want SAMPLE 60s", leaf, s)
		}
	}

	// openconfig & juniper-junos-evo: all 5 leaves, with junosMinSample clamping preserved on EVO.
	for _, name := range []string{"openconfig", "juniper-junos-evo"} {
		a, _ := Lookup(name)
		sys := streamSubs(t, a, opts, "system")
		if len(sys) != 5 {
			t.Fatalf("%s system = %v, want all 5 leaves", name, sys)
		}
		for _, leaf := range allFive {
			s := sys[leaf]
			if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
				t.Errorf("%s %s = %v, want SAMPLE 60s", name, leaf, s)
			}
		}
	}
	evoAdapter, _ := Lookup("juniper-junos-evo")
	evoClamped := streamSubs(t, evoAdapter, Options{Domains: map[semantic.Domain]DomainSetting{
		semantic.DomainSystem: {SampleInterval: time.Second},
	}}, "system")
	for _, leaf := range allFive {
		if got := evoClamped[leaf].GetSampleInterval(); got != uint64(junosMinSample) {
			t.Errorf("juniper-junos-evo %s clamped interval = %v, want %v", leaf, time.Duration(got), junosMinSample)
		}
	}

	// juniper-junos & juniper-junos-acx: /system/state container unchanged.
	for _, name := range []string{"juniper-junos", "juniper-junos-acx"} {
		a, _ := Lookup(name)
		sys := streamSubs(t, a, opts, "system")
		if len(sys) != 1 || sys["/system/state"] == nil || sys["/system/state"].GetSampleInterval() != uint64(60*time.Second) {
			t.Errorf("%s system = %v, want /system/state SAMPLE 60s", name, sys)
		}
	}
}

func TestAdapters_alarmsStream(t *testing.T) {
	const alarmPath = "/system/alarms/alarm"

	// openconfig generic uses SAMPLE 30s default and honors custom SampleInterval.
	oc, _ := Lookup("openconfig")
	subs := streamSubs(t, oc, opts, "alarms")
	s := subs[alarmPath]
	if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
		t.Fatalf("openconfig alarms sub = %v, want SAMPLE 30s", s)
	}
	customOC := Options{
		Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainAlarms: {SampleInterval: 15 * time.Second},
		},
	}
	if got := streamSubs(t, oc, customOC, "alarms")[alarmPath].GetSampleInterval(); got != uint64(15*time.Second) {
		t.Fatalf("openconfig custom alarms interval = %v, want 15s", time.Duration(got))
	}

	// iosxr, junos, junos-evo enable ON_CHANGE /system/alarms/alarm by default.
	for _, name := range []string{"cisco-iosxr", "juniper-junos", "juniper-junos-evo"} {
		a, _ := Lookup(name)
		subs := streamSubs(t, a, opts, "alarms")
		s := subs[alarmPath]
		if s == nil || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
			t.Fatalf("%s alarms sub = %v, want ON_CHANGE", name, s)
		}
	}

	// arista-eos supports alarms but keeps defaultOn=false (EOS 4.28 rejects the path).
	eos, _ := Lookup("arista-eos")
	if !eos.SupportsDomain(semantic.DomainAlarms) {
		t.Fatal("arista-eos SupportsDomain(DomainAlarms) = false, want true")
	}
	for _, st := range eos.Streams(opts) {
		if st.Name == "alarms" {
			t.Fatal("arista-eos should NOT include alarms stream by default")
		}
	}
	eosOptIn := Options{
		Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainAlarms: {Enabled: boolPtr(true)},
		},
	}
	eosSubs := streamSubs(t, eos, eosOptIn, "alarms")
	if s := eosSubs[alarmPath]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
		t.Fatalf("arista-eos opt-in alarms sub = %v, want ON_CHANGE", s)
	}

	// juniper-junos-acx omits alarms completely even if requested.
	acx, _ := Lookup("juniper-junos-acx")
	if acx.SupportsDomain(semantic.DomainAlarms) {
		t.Fatal("juniper-junos-acx SupportsDomain(DomainAlarms) = true, want false")
	}
	acxOptIn := Options{
		Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainAlarms: {Enabled: boolPtr(true)},
		},
	}
	for _, st := range acx.Streams(acxOptIn) {
		if st.Name == "alarms" {
			t.Fatal("juniper-junos-acx should omit alarms stream even when opted in")
		}
	}
}

func TestAdapters_resourcesStream(t *testing.T) {
	const (
		cpuPath     = "/system/cpus/cpu/state"
		memPath     = "/system/memory/state"
		compCPUPath = "/components/component/cpu/utilization/state"
		xrMemPath   = "/memory-summary/nodes/node/summary"
	)

	// generic, eos: SAMPLE 30s on system/cpus/cpu/state, system/memory/state, components/component/cpu/utilization/state.
	for _, name := range []string{"openconfig", "arista-eos"} {
		a, _ := Lookup(name)
		var stSkip bool
		for _, st := range a.Streams(opts) {
			if st.Name == "resources" {
				stSkip = st.SkipPrefilter
			}
		}
		if !stSkip {
			t.Errorf("%s: resources stream SkipPrefilter = false, want true", name)
		}
		subs := streamSubs(t, a, opts, "resources")
		if len(subs) != 3 {
			t.Fatalf("%s: resources subs = %d, want 3", name, len(subs))
		}
		for _, p := range []string{cpuPath, memPath, compCPUPath} {
			s := subs[p]
			if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: %s = %v, want SAMPLE 30s", name, p, s)
			}
		}
		custom := Options{Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainResources: {SampleInterval: 15 * time.Second},
		}}
		if got := streamSubs(t, a, custom, "resources")[cpuPath].GetSampleInterval(); got != uint64(15*time.Second) {
			t.Errorf("%s: custom interval = %v, want 15s", name, time.Duration(got))
		}
	}

	// cisco-iosxr: SAMPLE 30s on system/cpus/cpu/state, components/component/cpu/utilization/state,
	// and native Cisco-IOS-XR-nto-misc-oper:memory-summary/nodes/node/summary (NO system/memory/state).
	xr, _ := Lookup("cisco-iosxr")
	var xrSkip bool
	for _, st := range xr.Streams(opts) {
		if st.Name == "resources" {
			xrSkip = st.SkipPrefilter
		}
	}
	if !xrSkip {
		t.Error("cisco-iosxr: resources stream SkipPrefilter = false, want true")
	}
	xrSubs := streamSubs(t, xr, opts, "resources")
	if len(xrSubs) != 3 || xrSubs[memPath] != nil {
		t.Fatalf("cisco-iosxr resources subs = %v, want 3 paths without %s", xrSubs, memPath)
	}
	for _, p := range []string{cpuPath, compCPUPath} {
		s := xrSubs[p]
		if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
			t.Errorf("cisco-iosxr: %s = %v, want SAMPLE 30s", p, s)
		}
	}
	nativeMem := xrSubs[xrMemPath]
	if nativeMem == nil || nativeMem.GetPath().GetOrigin() != "Cisco-IOS-XR-nto-misc-oper" ||
		nativeMem.GetMode() != gnmipb.SubscriptionMode_SAMPLE || nativeMem.GetSampleInterval() != uint64(30*time.Second) {
		t.Fatalf("cisco-iosxr native memory = %v, want SAMPLE 30s origin=Cisco-IOS-XR-nto-misc-oper", nativeMem)
	}

	// juniper-junos, juniper-junos-evo: clampJunos(every, 30s) on all 3 OC paths.
	for _, name := range []string{"juniper-junos", "juniper-junos-evo"} {
		a, _ := Lookup(name)
		subs := streamSubs(t, a, opts, "resources")
		if len(subs) != 3 {
			t.Fatalf("%s: resources subs = %d, want 3", name, len(subs))
		}
		for _, p := range []string{cpuPath, memPath, compCPUPath} {
			s := subs[p]
			if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
				t.Errorf("%s: %s = %v, want SAMPLE 30s", name, p, s)
			}
		}
		clamped := streamSubs(t, a, Options{Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainResources: {SampleInterval: time.Second},
		}}, "resources")
		for _, p := range []string{cpuPath, memPath, compCPUPath} {
			if got := clamped[p].GetSampleInterval(); got != uint64(junosMinSample) {
				t.Errorf("%s: %s clamped = %v, want %v", name, p, time.Duration(got), junosMinSample)
			}
		}
	}

	// juniper-junos-acx: clampJunos(every, 30s) on system/cpus/cpu/state and system/memory/state ONLY
	// (MUST NOT subscribe to /components/component/cpu/...).
	acx, _ := Lookup("juniper-junos-acx")
	acxSubs := streamSubs(t, acx, opts, "resources")
	if len(acxSubs) != 2 || acxSubs[compCPUPath] != nil {
		t.Fatalf("juniper-junos-acx resources subs = %v, want 2 paths without %s", acxSubs, compCPUPath)
	}
	for _, p := range []string{cpuPath, memPath} {
		s := acxSubs[p]
		if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(30*time.Second) {
			t.Errorf("juniper-junos-acx: %s = %v, want SAMPLE 30s", p, s)
		}
	}
	acxClamped := streamSubs(t, acx, Options{Domains: map[semantic.Domain]DomainSetting{
		semantic.DomainResources: {SampleInterval: time.Second},
	}}, "resources")
	for _, p := range []string{cpuPath, memPath} {
		if got := acxClamped[p].GetSampleInterval(); got != uint64(junosMinSample) {
			t.Errorf("juniper-junos-acx: %s clamped = %v, want %v", p, time.Duration(got), junosMinSample)
		}
	}
}

func TestAdapters_ntpStream(t *testing.T) {
	const (
		ntpStatePath  = "/system/ntp/state"
		ntpServerPath = "/system/ntp/servers/server/state"
		xrStatusPath  = "/ntp/nodes/node/status"
		xrAssocsPath  = "/ntp/nodes/node/associations"
	)

	// generic, eos: SAMPLE 60s on system/ntp/state and system/ntp/servers/server/state (SkipPrefilter=true, defaultOn=true).
	for _, name := range []string{"openconfig", "arista-eos"} {
		a, _ := Lookup(name)
		var stSkip bool
		for _, st := range a.Streams(opts) {
			if st.Name == "ntp" {
				stSkip = st.SkipPrefilter
			}
		}
		if !stSkip {
			t.Errorf("%s: ntp stream SkipPrefilter = false, want true", name)
		}
		subs := streamSubs(t, a, opts, "ntp")
		if len(subs) != 2 {
			t.Fatalf("%s: ntp subs = %d, want 2", name, len(subs))
		}
		for _, p := range []string{ntpStatePath, ntpServerPath} {
			s := subs[p]
			if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
				t.Errorf("%s: %s = %v, want SAMPLE 60s", name, p, s)
			}
		}
		custom := Options{Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainNTP: {SampleInterval: 120 * time.Second},
		}}
		if got := streamSubs(t, a, custom, "ntp")[ntpStatePath].GetSampleInterval(); got != uint64(120*time.Second) {
			t.Errorf("%s: custom interval = %v, want 120s", name, time.Duration(got))
		}
	}

	// junos, junosEvo, junosACX: clampJunos(every, 60s) on system/ntp/state and system/ntp/servers/server/state.
	for _, name := range []string{"juniper-junos", "juniper-junos-evo", "juniper-junos-acx"} {
		a, _ := Lookup(name)
		var stSkip bool
		for _, st := range a.Streams(opts) {
			if st.Name == "ntp" {
				stSkip = st.SkipPrefilter
			}
		}
		if !stSkip {
			t.Errorf("%s: ntp stream SkipPrefilter = false, want true", name)
		}
		subs := streamSubs(t, a, opts, "ntp")
		if len(subs) != 2 {
			t.Fatalf("%s: ntp subs = %d, want 2", name, len(subs))
		}
		for _, p := range []string{ntpStatePath, ntpServerPath} {
			s := subs[p]
			if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
				t.Errorf("%s: %s = %v, want SAMPLE 60s", name, p, s)
			}
		}
		clamped := streamSubs(t, a, Options{Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainNTP: {SampleInterval: time.Second},
		}}, "ntp")
		for _, p := range []string{ntpStatePath, ntpServerPath} {
			if got := clamped[p].GetSampleInterval(); got != uint64(junosMinSample) {
				t.Errorf("%s: %s clamped = %v, want %v", name, p, time.Duration(got), junosMinSample)
			}
		}
	}

	// cisco-iosxr: SAMPLE 60s on native Cisco-IOS-XR-ip-ntp-oper:ntp/nodes/node/{status,associations}.
	xr, _ := Lookup("cisco-iosxr")
	var xrSkip bool
	for _, st := range xr.Streams(opts) {
		if st.Name == "ntp" {
			xrSkip = st.SkipPrefilter
		}
	}
	if !xrSkip {
		t.Error("cisco-iosxr: ntp stream SkipPrefilter = false, want true")
	}
	xrSubs := streamSubs(t, xr, opts, "ntp")
	if len(xrSubs) != 2 || xrSubs[ntpStatePath] != nil || xrSubs[ntpServerPath] != nil {
		t.Fatalf("cisco-iosxr ntp subs = %v, want 2 native paths without OC paths", xrSubs)
	}
	for _, p := range []string{xrStatusPath, xrAssocsPath} {
		s := xrSubs[p]
		if s == nil || s.GetPath().GetOrigin() != "Cisco-IOS-XR-ip-ntp-oper" ||
			s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(60*time.Second) {
			t.Errorf("cisco-iosxr: %s = %v, want SAMPLE 60s origin=Cisco-IOS-XR-ip-ntp-oper", p, s)
		}
	}
	xrCustom := Options{Domains: map[semantic.Domain]DomainSetting{
		semantic.DomainNTP: {SampleInterval: 45 * time.Second},
	}}
	if got := streamSubs(t, xr, xrCustom, "ntp")[xrStatusPath].GetSampleInterval(); got != uint64(45*time.Second) {
		t.Errorf("cisco-iosxr: custom interval = %v, want 45s", time.Duration(got))
	}
}

func TestStreams_qos_optInAndVendorPaths(t *testing.T) {
	const (
		ocQueuePath  = "/qos/interfaces/interface/output/queues/queue/state"
		junosPFCPath = "/interfaces/interface/ethernet/state/counters/jnx-pfc-statistics"
		xrNativeQoS  = "/qos/interface-table/interface/output/service-policy-names/service-policy-instance/statistics"
	)
	enabled := true
	qosOpts := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainQoS: {Enabled: &enabled},
		},
	}

	// DomainQoS must be opt-in (NOT in DefaultDomains) on every adapter.
	for _, name := range Names() {
		a, _ := Lookup(name)
		for _, d := range a.DefaultDomains() {
			if d == semantic.DomainQoS {
				t.Errorf("%s: DomainQoS must be opt-in, found in DefaultDomains", name)
			}
		}
		wantSupport := name != "juniper-junos-acx"
		if got := a.SupportsDomain(semantic.DomainQoS); got != wantSupport {
			t.Errorf("%s: SupportsDomain(qos) = %v, want %v", name, got, wantSupport)
		}
		if !wantSupport {
			for _, st := range a.Streams(qosOpts) {
				if st.Name == "qos" {
					t.Errorf("%s: unsupported qos stream must not be emitted", name)
				}
			}
		}
	}

	// openconfig & arista-eos: single OC output queue state stream at 30s SAMPLE, SkipPrefilter=true.
	for _, name := range []string{"openconfig", "arista-eos"} {
		a, _ := Lookup(name)
		var found bool
		for _, st := range a.Streams(qosOpts) {
			if st.Name == "qos" {
				found = true
				if !st.SkipPrefilter {
					t.Errorf("%s: qos SkipPrefilter = false, want true", name)
				}
			}
		}
		if !found {
			t.Fatalf("%s: qos stream missing when opted in", name)
		}
		subs := streamSubs(t, a, qosOpts, "qos")
		if len(subs) != 1 || subs[ocQueuePath] == nil || subs[ocQueuePath].GetMode() != gnmipb.SubscriptionMode_SAMPLE || subs[ocQueuePath].GetSampleInterval() != uint64(30*time.Second) {
			t.Errorf("%s: qos subs = %v, want single SAMPLE 30s %s", name, subs, ocQueuePath)
		}
	}

	// cisco-iosxr: OC queue state + native Cisco-IOS-XR-qos-ma-oper.
	xr, _ := Lookup("cisco-iosxr")
	xrSubs := streamSubs(t, xr, qosOpts, "qos")
	if len(xrSubs) != 2 || xrSubs[ocQueuePath] == nil || xrSubs[xrNativeQoS] == nil || xrSubs[xrNativeQoS].GetPath().GetOrigin() != "Cisco-IOS-XR-qos-ma-oper" {
		t.Errorf("cisco-iosxr: qos subs = %v, want OC queue + native Cisco-IOS-XR-qos-ma-oper", xrSubs)
	}

	// juniper-junos: OC queue state clamped to junosMinSample.
	jx, _ := Lookup("juniper-junos")
	jxSubs := streamSubs(t, jx, qosOpts, "qos")
	if len(jxSubs) != 1 || jxSubs[ocQueuePath] == nil || jxSubs[ocQueuePath].GetSampleInterval() != uint64(30*time.Second) {
		t.Errorf("juniper-junos: qos subs = %v, want OC queue 30s", jxSubs)
	}
	jxClamped := streamSubs(t, jx, Options{Domains: map[semantic.Domain]DomainSetting{
		semantic.DomainQoS: {Enabled: &enabled, SampleInterval: time.Second},
	}}, "qos")
	if got := jxClamped[ocQueuePath].GetSampleInterval(); got != uint64(junosMinSample) {
		t.Errorf("juniper-junos: clamped qos interval = %v, want %v", time.Duration(got), junosMinSample)
	}

	// juniper-junos-evo: OC queue state + jnx-pfc-statistics, both clamped.
	evo, _ := Lookup("juniper-junos-evo")
	evoSubs := streamSubs(t, evo, qosOpts, "qos")
	if len(evoSubs) != 2 || evoSubs[ocQueuePath] == nil || evoSubs[junosPFCPath] == nil {
		t.Errorf("juniper-junos-evo: qos subs = %v, want OC queue + jnx-pfc-statistics", evoSubs)
	}
	evoClamped := streamSubs(t, evo, Options{Domains: map[semantic.Domain]DomainSetting{
		semantic.DomainQoS: {Enabled: &enabled, SampleInterval: time.Second},
	}}, "qos")
	for _, p := range []string{ocQueuePath, junosPFCPath} {
		if got := evoClamped[p].GetSampleInterval(); got != uint64(junosMinSample) {
			t.Errorf("juniper-junos-evo: %s clamped = %v, want %v", p, time.Duration(got), junosMinSample)
		}
	}
}

func TestStreams_pipeline_optInAndVendorPaths(t *testing.T) {
	const (
		icRoot      = "/components/component/integrated-circuit"
		pcRoot      = "/components/component/integrated-circuit/pipeline-counters"
		pcDrop      = "/components/component/integrated-circuit/pipeline-counters/drop"
		pcErrors    = "/components/component/integrated-circuit/pipeline-counters/errors"
		pcCP        = "/components/component/integrated-circuit/pipeline-counters/control-plane-traffic"
		icUtil      = "/components/component/integrated-circuit/utilization"
		junosNPUMem = "/junos/system/linecard/npu/memory"
		xrDPATraps  = "/dpa/stats/nodes/node/npu-numbers/npu-number/display/trap-ids"
	)
	enabled := true
	pipeOpts := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainPipeline: {Enabled: &enabled},
		},
	}

	for _, name := range Names() {
		a, _ := Lookup(name)
		for _, d := range a.DefaultDomains() {
			if d == semantic.DomainPipeline {
				t.Errorf("%s: DomainPipeline must be opt-in, found in DefaultDomains", name)
			}
		}
		wantSupport := name != "juniper-junos-acx"
		if got := a.SupportsDomain(semantic.DomainPipeline); got != wantSupport {
			t.Errorf("%s: SupportsDomain(pipeline) = %v, want %v", name, got, wantSupport)
		}
	}

	// arista-eos: single container /components/component/integrated-circuit (works on EOS 4.28 & 4.34).
	eosA, _ := Lookup("arista-eos")
	for _, st := range eosA.Streams(pipeOpts) {
		if st.Name == "pipeline" && !st.SkipPrefilter {
			t.Error("arista-eos: pipeline SkipPrefilter = false, want true")
		}
	}
	eosSubs := streamSubs(t, eosA, pipeOpts, "pipeline")
	if len(eosSubs) != 1 || eosSubs[icRoot] == nil || eosSubs[icRoot].GetSampleInterval() != uint64(30*time.Second) {
		t.Errorf("arista-eos: pipeline subs = %v, want single %s at 30s", eosSubs, icRoot)
	}

	// cisco-iosxr: OC drop + errors + utilization + native Fretta DPA traps.
	xrA, _ := Lookup("cisco-iosxr")
	xrSubs := streamSubs(t, xrA, pipeOpts, "pipeline")
	if len(xrSubs) != 4 || xrSubs[pcDrop] == nil || xrSubs[pcErrors] == nil || xrSubs[icUtil] == nil ||
		xrSubs[xrDPATraps] == nil || xrSubs[xrDPATraps].GetPath().GetOrigin() != "Cisco-IOS-XR-fretta-bcm-dpa-npu-stats-oper" {
		t.Errorf("cisco-iosxr: pipeline subs = %v", xrSubs)
	}

	// juniper-junos: OC pipeline-counters + native /junos/system/linecard/npu/memory (clamped).
	jxA, _ := Lookup("juniper-junos")
	jxSubs := streamSubs(t, jxA, pipeOpts, "pipeline")
	if len(jxSubs) != 2 || jxSubs[pcRoot] == nil || jxSubs[junosNPUMem] == nil {
		t.Errorf("juniper-junos: pipeline subs = %v", jxSubs)
	}
	jxClamped := streamSubs(t, jxA, Options{Domains: map[semantic.Domain]DomainSetting{
		semantic.DomainPipeline: {Enabled: &enabled, SampleInterval: time.Second},
	}}, "pipeline")
	for _, p := range []string{pcRoot, junosNPUMem} {
		if got := jxClamped[p].GetSampleInterval(); got != uint64(junosMinSample) {
			t.Errorf("juniper-junos: %s clamped = %v, want %v", p, time.Duration(got), junosMinSample)
		}
	}

	// juniper-junos-evo: OC pipeline-counters (already covers control-plane-traffic) + utilization (clamped).
	evoA, _ := Lookup("juniper-junos-evo")
	evoSubs := streamSubs(t, evoA, pipeOpts, "pipeline")
	if len(evoSubs) != 2 || evoSubs[pcRoot] == nil || evoSubs[pcCP] != nil || evoSubs[icUtil] == nil {
		t.Errorf("juniper-junos-evo: pipeline subs = %v", evoSubs)
	}

	// openconfig: OC pipeline-counters + utilization.
	genA, _ := Lookup("openconfig")
	genSubs := streamSubs(t, genA, pipeOpts, "pipeline")
	if len(genSubs) != 2 || genSubs[pcRoot] == nil || genSubs[icUtil] == nil {
		t.Errorf("openconfig: pipeline subs = %v", genSubs)
	}
}

func TestStreams_forwarding_optInAndNoFullTableSubs(t *testing.T) {
	const (
		niState      = "/network-instances/network-instance/state"
		aftSynced    = "/network-instances/network-instance/afts/state-synced"
		aftSummaries = "/network-instances/network-instance/afts/aft-summaries"
		xrFIBSummary = "/fib/nodes/node/protocols/protocol/vrfs/vrf/summary"
	)
	enabled := true
	fwdOpts := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains: map[semantic.Domain]DomainSetting{
			semantic.DomainForwarding: {Enabled: &enabled},
		},
	}

	// Hard guard: opt-in on every adapter, SkipPrefilter=true, and NEVER subscribe
	// to /ipv4-entry, /ipv6-entry, /label-entry, /rib, or a bare /afts container.
	for _, name := range Names() {
		a, _ := Lookup(name)
		for _, d := range a.DefaultDomains() {
			if d == semantic.DomainForwarding {
				t.Errorf("%s: DomainForwarding must be opt-in, found in DefaultDomains", name)
			}
		}
		if !a.SupportsDomain(semantic.DomainForwarding) {
			t.Errorf("%s: SupportsDomain(forwarding) = false, want true", name)
		}
		var found bool
		for _, st := range a.Streams(fwdOpts) {
			if st.Name != "forwarding" {
				continue
			}
			found = true
			if !st.SkipPrefilter {
				t.Errorf("%s: forwarding SkipPrefilter = false, want true", name)
			}
			for _, sub := range st.Subscriptions {
				p := pathString(sub.GetPath())
				for _, forbidden := range []string{"/ipv4-entry", "/ipv6-entry", "/label-entry", "/rib"} {
					if strings.Contains(p, forbidden) {
						t.Errorf("%s: forbidden full-table path %q", name, p)
					}
				}
				if strings.HasSuffix(p, "/afts") {
					t.Errorf("%s: bare /afts container subscription forbidden: %q", name, p)
				}
			}
		}
		if !found {
			t.Fatalf("%s: forwarding stream missing when opted in", name)
		}
	}

	// openconfig: NI state + aft state-synced + aft-summaries at 60s.
	genSubs := streamSubs(t, generic{}, fwdOpts, "forwarding")
	if len(genSubs) != 3 || genSubs[niState] == nil || genSubs[aftSynced] == nil || genSubs[aftSummaries] == nil {
		t.Errorf("openconfig: forwarding subs = %v", genSubs)
	}
	// junos + junos-evo + junos-acx: NI state only at 60s (clamped on Junos).
	for _, name := range []string{"juniper-junos", "juniper-junos-evo", "juniper-junos-acx"} {
		a, _ := Lookup(name)
		subs := streamSubs(t, a, fwdOpts, "forwarding")
		if len(subs) != 1 || subs[niState] == nil || subs[niState].GetSampleInterval() != uint64(60*time.Second) {
			t.Errorf("%s: forwarding subs = %v, want single %s at 60s", name, subs, niState)
		}
	}
	// arista-eos: OC NI state (SAMPLE 60s) + eos_native L3 intfStatus (ON_CHANGE) + Shark routeSummary/aggregated (ON_CHANGE).
	eosA, _ := Lookup("arista-eos")
	eosSubs := streamSubs(t, eosA, fwdOpts, "forwarding")
	const (
		eosL3Intf = "/Sysdb/l3/intf/input/status/system/intfStatus"
		eosRS     = "/Shark/routing/routeSummary/aggregated"
	)
	if len(eosSubs) != 3 || eosSubs[niState] == nil || eosSubs[niState].GetSampleInterval() != uint64(60*time.Second) ||
		eosSubs[eosL3Intf] == nil || eosSubs[eosL3Intf].GetPath().GetOrigin() != "eos_native" || eosSubs[eosL3Intf].GetMode() != gnmipb.SubscriptionMode_ON_CHANGE ||
		eosSubs[eosRS] == nil || eosSubs[eosRS].GetPath().GetOrigin() != "eos_native" || eosSubs[eosRS].GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
		t.Errorf("arista-eos: forwarding subs = %v", eosSubs)
	}
	// cisco-iosxr: OC NI state + native Cisco-IOS-XR-fib-common-oper summary.
	xrA, _ := Lookup("cisco-iosxr")
	xrSubs := streamSubs(t, xrA, fwdOpts, "forwarding")
	if len(xrSubs) != 2 || xrSubs[niState] == nil || xrSubs[xrFIBSummary] == nil ||
		xrSubs[xrFIBSummary].GetPath().GetOrigin() != "Cisco-IOS-XR-fib-common-oper" {
		t.Errorf("cisco-iosxr: forwarding subs = %v", xrSubs)
	}
	// Junos clamping check.
	jxA, _ := Lookup("juniper-junos")
	jxClamped := streamSubs(t, jxA, Options{Domains: map[semantic.Domain]DomainSetting{
		semantic.DomainForwarding: {Enabled: &enabled, SampleInterval: time.Second},
	}}, "forwarding")
	if got := jxClamped[niState].GetSampleInterval(); got != uint64(junosMinSample) {
		t.Errorf("juniper-junos: clamped forwarding interval = %v, want %v", time.Duration(got), junosMinSample)
	}
}

func TestEOSPlatformSupportsOSPFOptIn(t *testing.T) {
	a, ok := Lookup("arista-eos")
	if !ok {
		t.Fatal("arista-eos missing")
	}
	if !a.SupportsDomain(semantic.DomainOSPF) {
		t.Fatal("arista-eos: SupportsDomain(DomainOSPF) = false, want true")
	}
	for _, d := range a.DefaultDomains() {
		if d == semantic.DomainOSPF {
			t.Fatal("arista-eos: DomainOSPF must be opt-in, found in DefaultDomains")
		}
	}
	for _, st := range a.Streams(opts) {
		if st.Name == "ospf" {
			t.Fatal("arista-eos: ospf stream must not be emitted without opt-in")
		}
	}
	withOSPF := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains:           map[semantic.Domain]DomainSetting{semantic.DomainOSPF: {Enabled: boolPtr(true)}},
	}
	ospfSubs := streamSubs(t, a, withOSPF, "ospf")
	const wantPath = "/Shark/routing/ospf/ospfExport"
	if len(ospfSubs) != 1 {
		t.Fatalf("arista-eos ospf subs = %v, want single %s", ospfSubs, wantPath)
	}
	s := ospfSubs[wantPath]
	if s == nil || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE || s.GetPath().GetOrigin() != "eos_native" {
		t.Fatalf("arista-eos ospf sub = %v, want ON_CHANGE with origin=eos_native on %s", s, wantPath)
	}
}

func TestEOSPlatformBGPStreamOmitsRejectedPeerGroupPaths(t *testing.T) {
	a, ok := Lookup("arista-eos")
	if !ok {
		t.Fatal("arista-eos missing")
	}
	if !a.SupportsDomain(semantic.DomainBGP) {
		t.Fatal("arista-eos: SupportsDomain(DomainBGP) = false, want true")
	}
	for _, d := range a.DefaultDomains() {
		if d == semantic.DomainBGP {
			t.Fatal("arista-eos: DomainBGP must stay opt-in, found in DefaultDomains")
		}
	}
	for _, st := range a.Streams(opts) {
		if st.Name == "bgp" {
			t.Fatal("arista-eos: bgp stream must not be emitted without opt-in")
		}
	}

	// Default interval (0 -> 30s, niIfacePath -> 60s) and explicit interval (20s, niIfacePath -> 60s).
	for _, tc := range []struct {
		name      string
		o         Options
		wantEvery time.Duration
		wantNI    time.Duration
	}{
		{
			name:      "default",
			o:         Options{InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, BGP: true},
			wantEvery: 30 * time.Second,
			wantNI:    60 * time.Second,
		},
		{
			name:      "custom 20s",
			o:         Options{InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, BGP: true, BGPInterval: 20 * time.Second},
			wantEvery: 20 * time.Second,
			wantNI:    60 * time.Second,
		},
		{
			name:      "custom 90s scales niIfacePath",
			o:         Options{InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, BGP: true, BGPInterval: 90 * time.Second},
			wantEvery: 90 * time.Second,
			wantNI:    90 * time.Second,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bgpSubs := streamSubs(t, a, tc.o, "bgp")
			wantBGPPaths := []string{
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/peer-as",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/local-as",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/peer-type",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/peer-group",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/description",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/session-state",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/last-established",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/established-transitions",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/messages",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state/queues",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/timers/state/negotiated-hold-time",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/afi-safis/afi-safi/state/active",
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/afi-safis/afi-safi/state/prefixes",
				"/network-instances/network-instance/protocols/protocol/bgp/peer-groups/peer-group/state/peer-as",
			}
			const niPath = "/network-instances/network-instance/interfaces/interface/state/interface"
			if len(bgpSubs) != len(wantBGPPaths)+1 {
				t.Fatalf("arista-eos bgp subs count = %d, want %d (13 neighbor + peer-as + niIface): %v", len(bgpSubs), len(wantBGPPaths)+1, bgpSubs)
			}
			for _, wp := range wantBGPPaths {
				s := bgpSubs[wp]
				if s == nil || s.GetMode() != gnmipb.SubscriptionMode_SAMPLE || s.GetSampleInterval() != uint64(tc.wantEvery) {
					t.Errorf("%s = %v, want SAMPLE %v", wp, s, tc.wantEvery)
				}
			}
			niSub := bgpSubs[niPath]
			if niSub == nil || niSub.GetMode() != gnmipb.SubscriptionMode_SAMPLE || niSub.GetSampleInterval() != uint64(tc.wantNI) {
				t.Errorf("%s = %v, want SAMPLE %v", niPath, niSub, tc.wantNI)
			}

			forbiddenExact := map[string]bool{
				"/network-instances/network-instance/protocols/protocol/bgp/peer-groups/peer-group/state/peer-type":                   true,
				"/network-instances/network-instance/protocols/protocol/bgp/peer-groups/peer-group/afi-safis/afi-safi/state/prefixes": true,
				"/network-instances/network-instance/protocols/protocol/bgp/peer-groups/peer-group/state":                             true,
				"/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor/state":                                 true,
			}
			for p := range bgpSubs {
				if forbiddenExact[p] || strings.Contains(p, "auth-password") || strings.Contains(p, "/rib") {
					t.Errorf("arista-eos bgp subscribed to forbidden path %s", p)
				}
			}
		})
	}

	// Other platforms keep bgpStream untouched with peer-group peer-type and prefixes.
	withBGP := Options{InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, BGP: true}
	for _, name := range []string{"openconfig", "cisco-iosxr", "juniper-junos", "juniper-junos-evo"} {
		other, _ := Lookup(name)
		subs := streamSubs(t, other, withBGP, "bgp")
		for _, pgPath := range []string{
			"/network-instances/network-instance/protocols/protocol/bgp/peer-groups/peer-group/state/peer-type",
			"/network-instances/network-instance/protocols/protocol/bgp/peer-groups/peer-group/afi-safis/afi-safi/state/prefixes",
		} {
			if subs[pgPath] == nil {
				t.Errorf("%s: missing expected bgpStream path %s", name, pgPath)
			}
		}
	}
}

func TestEOSPlatformSupportsEVPNOptIn(t *testing.T) {
	a, ok := Lookup("arista-eos")
	if !ok {
		t.Fatal("arista-eos missing")
	}
	if !a.SupportsDomain(semantic.DomainEVPN) {
		t.Fatal("arista-eos: SupportsDomain(DomainEVPN) = false, want true")
	}
	for _, d := range a.DefaultDomains() {
		if d == semantic.DomainEVPN {
			t.Fatal("arista-eos: DomainEVPN must be opt-in, found in DefaultDomains")
		}
	}
	for _, st := range a.Streams(opts) {
		if st.Name == "evpn" {
			t.Fatal("arista-eos: evpn stream must not be emitted without opt-in")
		}
	}

	withEVPN := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains:           map[semantic.Domain]DomainSetting{semantic.DomainEVPN: {Enabled: boolPtr(true)}},
	}
	var stFound bool
	for _, st := range a.Streams(withEVPN) {
		if st.Name == "evpn" {
			stFound = true
			if !st.SkipPrefilter {
				t.Error("arista-eos: evpn SkipPrefilter = false, want true")
			}
		}
	}
	if !stFound {
		t.Fatal("arista-eos: evpn stream missing when opted in")
	}
	evpnSubs := streamSubs(t, a, withEVPN, "evpn")
	const (
		eosEVPNPath = "/arista/eos/evpn/evpn-instances/evpn-instance"
		sysdbPath   = "/Sysdb/evpn/status"
	)
	if len(evpnSubs) != 2 {
		t.Fatalf("arista-eos evpn subs = %v, want 2 paths", evpnSubs)
	}
	if s := evpnSubs[eosEVPNPath]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE || s.GetPath().GetOrigin() != "" {
		t.Errorf("evpn-instance sub = %v, want ON_CHANGE default origin", s)
	}
	if s := evpnSubs[sysdbPath]; s == nil || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE || s.GetPath().GetOrigin() != "eos_native" {
		t.Errorf("Sysdb evpn status sub = %v, want ON_CHANGE origin=eos_native", s)
	}
	for p := range evpnSubs {
		for _, bad := range []string{"mac-table", "mac-entries", "routes", "rib", "host-table", "fdb"} {
			if strings.Contains(p, bad) {
				t.Errorf("evpn subscribed to forbidden path %q", p)
			}
		}
	}

	// Unsupported platforms must report SupportsDomain(DomainEVPN) == false and emit no evpn stream.
	for _, name := range []string{"openconfig", "cisco-iosxr", "juniper-junos", "juniper-junos-evo", "juniper-junos-acx"} {
		other, _ := Lookup(name)
		if other.SupportsDomain(semantic.DomainEVPN) {
			t.Errorf("%s: SupportsDomain(DomainEVPN) = true, want false", name)
		}
		for _, st := range other.Streams(withEVPN) {
			if st.Name == "evpn" {
				t.Errorf("%s: must not produce evpn stream even when opted in", name)
			}
		}
	}
}

func TestEOSPlatformSupportsVXLANOptIn(t *testing.T) {
	a, ok := Lookup("arista-eos")
	if !ok {
		t.Fatal("arista-eos missing")
	}
	if !a.SupportsDomain(semantic.DomainVXLAN) {
		t.Fatal("arista-eos: SupportsDomain(DomainVXLAN) = false, want true")
	}
	for _, d := range a.DefaultDomains() {
		if d == semantic.DomainVXLAN {
			t.Fatal("arista-eos: DomainVXLAN must be opt-in, found in DefaultDomains")
		}
	}
	for _, st := range a.Streams(opts) {
		if st.Name == "vxlan" {
			t.Fatal("arista-eos: vxlan stream must not be emitted without opt-in")
		}
	}

	withVXLAN := Options{
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
		Domains:           map[semantic.Domain]DomainSetting{semantic.DomainVXLAN: {Enabled: boolPtr(true)}},
	}
	var stFound bool
	for _, st := range a.Streams(withVXLAN) {
		if st.Name == "vxlan" {
			stFound = true
			if !st.SkipPrefilter {
				t.Error("arista-eos: vxlan SkipPrefilter = false, want true")
			}
		}
	}
	if !stFound {
		t.Fatal("arista-eos: vxlan stream missing when opted in")
	}
	vxlanSubs := streamSubs(t, a, withVXLAN, "vxlan")
	const (
		vtiPath  = "/Sysdb/interface/status/eth/vxlan/vtiStatus"
		vtepPath = "/Sysdb/vxlan/vtepHwStatus/vtepStatus"
	)
	if len(vxlanSubs) != 2 {
		t.Fatalf("arista-eos vxlan subs = %v, want 2 paths", vxlanSubs)
	}
	for _, p := range []string{vtiPath, vtepPath} {
		s := vxlanSubs[p]
		if s == nil || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE || s.GetPath().GetOrigin() != "eos_native" {
			t.Errorf("%s sub = %v, want ON_CHANGE origin=eos_native", p, s)
		}
	}
	for p := range vxlanSubs {
		for _, bad := range []string{"fdb", "fdbStatus", "mac-table", "mac-entries", "macaddr", "activeArpIpTable", "vxlanCounter"} {
			if strings.Contains(p, bad) {
				t.Errorf("vxlan subscribed to forbidden path %q", p)
			}
		}
	}

	// Unsupported platforms must report SupportsDomain(DomainVXLAN) == false and emit no vxlan stream.
	for _, name := range []string{"openconfig", "cisco-iosxr", "juniper-junos", "juniper-junos-evo", "juniper-junos-acx"} {
		other, _ := Lookup(name)
		if other.SupportsDomain(semantic.DomainVXLAN) {
			t.Errorf("%s: SupportsDomain(DomainVXLAN) = true, want false", name)
		}
		for _, st := range other.Streams(withVXLAN) {
			if st.Name == "vxlan" {
				t.Errorf("%s: must not produce vxlan stream even when opted in", name)
			}
		}
	}
}

func TestAdapters_hardwareNativeThresholdSubscriptions(t *testing.T) {
	eosAdapter, _ := Lookup("arista-eos")
	eosHW := subs(t, eosAdapter, "hardware")
	if len(eosHW) != 6 {
		t.Fatalf("arista-eos hardware subs = %v, want 3 OC + 3 eos_native", eosHW)
	}
	eosNative := eosHW["/Sysdb/environment/temperature/config/tempSensor"]
	if eosNative == nil || eosNative.GetPath().GetOrigin() != "eos_native" || eosNative.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
		t.Fatalf("arista-eos native temp sub = %v, want ON_CHANGE origin=eos_native", eosNative)
	}

	xrAdapter, _ := Lookup("cisco-iosxr")
	xrHW := subs(t, xrAdapter, "hardware")
	if len(xrHW) != 4 {
		t.Fatalf("cisco-iosxr hardware subs = %v, want 3 OC + 1 native envmon", xrHW)
	}
	xrNative := xrHW["/environment/oper/temperatures"]
	if xrNative == nil || xrNative.GetPath().GetOrigin() != "Cisco-IOS-XR-sysadmin-fretta-envmon-ui" ||
		xrNative.GetMode() != gnmipb.SubscriptionMode_SAMPLE || xrNative.GetSampleInterval() < uint64(60*time.Second) {
		t.Fatalf("cisco-iosxr native temp sub = %v, want SAMPLE >= 60s origin=Cisco-IOS-XR-sysadmin-fretta-envmon-ui", xrNative)
	}

	// Unsupported platforms must stay unchanged with zero native threshold paths or extra RPCs.
	for _, tc := range []struct {
		name     string
		wantSubs int
	}{
		{name: "openconfig", wantSubs: 3},
		{name: "juniper-junos", wantSubs: 1},
		{name: "juniper-junos-evo", wantSubs: 3},
	} {
		a, _ := Lookup(tc.name)
		got := subs(t, a, "hardware")
		if len(got) != tc.wantSubs {
			t.Errorf("%s hardware subs = %v, want %d untouched OC subs", tc.name, got, tc.wantSubs)
		}
	}
	acx, _ := Lookup("juniper-junos-acx")
	if acx.SupportsDomain(semantic.DomainHardware) {
		t.Error("juniper-junos-acx must not support DomainHardware")
	}
}

func TestJunosPseudoInterface_matchesRegexAndZeroAllocs(t *testing.T) {
	junosPseudoRE := regexp.MustCompile(`^(\.|(cbp|demux|dsc|esi|fti|gre|ipip|irb|jsrv|lsi|mif|mtun|pimd|pime|pip|pp|rbeb|tap|vtep)\d*$|(lc|pfe|pfh)-\d+/\d+/\d+$)`)
	a, _ := Lookup("juniper-junos")
	cases := []string{
		"", ".", ".local", ".dlb0", ".rlb5",
		"cbp", "cbp0", "cbp12", "demux0", "dsc", "esi", "fti0", "fti7",
		"gre", "gre0", "gre-0/0/0", "grex", "ipip", "irb", "irb0", "jsrv",
		"lsi", "mif", "mtun", "pimd", "pime", "pip", "pip0", "pp", "pp0",
		"rbeb", "tap", "tap1", "vtep", "vtep99",
		"lc-0/0/0", "lc-12/3/45", "pfe-0/0/0", "pfh-0/0/0",
		"lc-0/0", "lc-0/0/0/0", "lc-0/0/a", "lc-/0/0", "lc-0//0", "lc-0/0/",
		"et-0/0/0", "xe-0/0/1", "ae0", "lo0", "fxp0", "em0", "re0:mgmt-0",
		"irb.100", "pfe-0/0/0.0", "gre.0", "GRE",
	}
	for _, name := range cases {
		want := junosPseudoRE.MatchString(name)
		got := a.PseudoInterface(name)
		if got != want {
			t.Errorf("PseudoInterface(%q) = %v, want %v (regex)", name, got, want)
		}
	}
	if allocs := testing.AllocsPerRun(200, func() { _ = a.PseudoInterface("et-0/0/0"); _ = a.PseudoInterface("pfh-0/0/0") }); allocs != 0 {
		t.Fatalf("PseudoInterface allocated %.2f allocs/op, want 0", allocs)
	}
}

func TestAdapters_eosPSUNativeSubscriptions(t *testing.T) {
	eosAdapter, _ := Lookup("arista-eos")
	eosHW := subs(t, eosAdapter, "hardware")
	for _, p := range []string{
		"/Sysdb/hardware/entmib/fixedSystem/powerSupplySlot",
		"/Sysdb/environment/archer/power/status/powerSupply",
	} {
		s := eosHW[p]
		if s == nil || s.GetPath().GetOrigin() != "eos_native" || s.GetMode() != gnmipb.SubscriptionMode_ON_CHANGE {
			t.Errorf("arista-eos hardware sub %s = %v, want ON_CHANGE origin=eos_native", p, s)
		}
	}
	// Every other platform, on every stream: none may carry the EOS supply paths.
	for _, name := range Names() {
		if name == "arista-eos" {
			continue
		}
		a, _ := Lookup(name)
		for _, st := range a.Streams(opts) {
			for _, sub := range st.Subscriptions {
				if p := pathString(sub.GetPath()); strings.Contains(p, "powerSupply") {
					t.Errorf("%s stream %s must not subscribe to %s", name, st.Name, p)
				}
			}
		}
	}
}
