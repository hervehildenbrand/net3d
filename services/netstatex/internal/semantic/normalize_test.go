package semantic

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"google.golang.org/protobuf/encoding/protojson"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

var recv = time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)

// fixture loads an array of protobuf-JSON SubscribeResponses captured from an EOS switch.
func fixture(t *testing.T, platform, name string) []*gnmipb.SubscribeResponse {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", platform, name))
	if err != nil {
		t.Fatal(err)
	}
	var raw []json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		t.Fatal(err)
	}
	out := make([]*gnmipb.SubscribeResponse, 0, len(raw))
	for _, r := range raw {
		resp := &gnmipb.SubscribeResponse{}
		if err := protojson.Unmarshal(r, resp); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		out = append(out, resp)
	}
	return out
}

func normalizeAll(t *testing.T, platform, device, name string) (obs []Observation, syncs int, unmapped int, decodeErrors int) {
	t.Helper()
	for _, resp := range fixture(t, platform, name) {
		r := Normalize(device, resp, recv)
		if r.Sync {
			syncs++
		}
		obs = append(obs, r.Observations...)
		unmapped += r.Unmapped
		decodeErrors += r.DecodeErrors
	}
	return
}

func TestNormalize_eosCounters_mapsEightCountersPerInterfaceWithDeviceTimestamps(t *testing.T) {
	obs, syncs, _, _ := normalizeAll(t, "eos-4.34.0F", "lab-arista", "counters-1s.json")
	if syncs != 1 {
		t.Fatalf("syncs = %d", syncs)
	}
	perIface := map[string]map[Field]int{}
	var lastRx uint64
	var lastTS time.Time
	for _, o := range obs {
		if o.Domain != DomainInterface || o.Device != "lab-arista" {
			t.Fatalf("unexpected observation %+v", o)
		}
		if perIface[o.Interface] == nil {
			perIface[o.Interface] = map[Field]int{}
		}
		perIface[o.Interface][o.Field]++
		if o.Interface == "Management1" && o.Field == RxOctets {
			if o.Uint < lastRx {
				t.Fatalf("Management1 rx_octets decreased: %d < %d", o.Uint, lastRx)
			}
			if o.DeviceTS.Before(lastTS) {
				t.Fatalf("device timestamps went backwards on a live counter")
			}
			lastRx, lastTS = o.Uint, o.DeviceTS
		}
		if o.DeviceTS.Year() != 2026 || !o.RecvTS.Equal(recv) {
			t.Fatalf("timestamps not carried: %+v", o)
		}
	}
	for _, iface := range []string{"Management1", "Ethernet1"} {
		fields := perIface[iface]
		for _, f := range []Field{RxOctets, TxOctets, RxPkts, TxPkts, RxErrors, TxErrors, RxDiscards, TxDiscards} {
			if fields[f] < 4 {
				t.Errorf("%s %s: only %d observations", iface, f, fields[f])
			}
		}
	}
	if lastRx == 0 {
		t.Fatal("no Management1 rx_octets seen")
	}
}

func TestNormalize_eosOperStatus_keepsOpenConfigEnumNames(t *testing.T) {
	obs, _, _, _ := normalizeAll(t, "eos-4.34.0F", "lab-arista", "oper-status-on-change.json")
	if len(obs) != 57 {
		t.Fatalf("observations = %d, want 57 interfaces", len(obs))
	}
	seen := map[string]int{}
	names := map[string]bool{}
	for _, o := range obs {
		if o.Field != OperStatus {
			t.Fatalf("field = %s", o.Field)
		}
		seen[o.Str]++
		names[o.Interface] = true
	}
	if seen["UP"] != 1 || seen["DOWN"] != 6 || seen["NOT_PRESENT"] != 50 {
		t.Fatalf("values = %v", seen)
	}
	if !names["Ethernet49/1"] || !names["Management1"] {
		t.Fatalf("slash-named interface missing: %v", names)
	}
}

func TestNormalize_eosPortSpeed_stripsModulePrefix(t *testing.T) {
	obs, _, _, _ := normalizeAll(t, "eos-4.34.0F", "lab-arista", "port-speed.json")
	want := map[string]string{"Management1": "SPEED_1GB", "Ethernet1": "SPEED_10GB", "Ethernet49/1": "SPEED_200GB"}
	if len(obs) != len(want) {
		t.Fatalf("observations = %d", len(obs))
	}
	for _, o := range obs {
		if o.Field != PortSpeed || o.Str != want[o.Interface] {
			t.Errorf("%s: got %s=%q want %q", o.Interface, o.Field, o.Str, want[o.Interface])
		}
	}
}

func TestNormalize_eosAdminStatus(t *testing.T) {
	obs, _, _, _ := normalizeAll(t, "eos-4.34.0F", "lab-arista", "admin-status.json")
	if len(obs) != 2 || obs[0].Field != AdminStatus || obs[0].Str != "UP" {
		t.Fatalf("obs = %+v", obs)
	}
}

func TestNormalize_eosLLDP_neighborLeavesKeyedByOpenConfigID(t *testing.T) {
	obs, syncs, unmapped, _ := normalizeAll(t, "eos-4.34.0F", "lab-arista", "lldp-on-change.json")
	if syncs != 1 || unmapped == 0 {
		t.Fatalf("syncs = %d unmapped = %d (custom TLVs must be ignored, not errors)", syncs, unmapped)
	}
	got := map[Field]Observation{}
	for _, o := range obs {
		if o.Domain != DomainLLDP || o.Interface != "Management1" || o.NeighborKey != "3" {
			t.Fatalf("unexpected observation %+v", o)
		}
		got[o.Field] = o
	}
	want := map[Field]string{
		LLDPChassisID: "00:11:22:33:44:55", LLDPChassisIDType: "MAC_ADDRESS",
		LLDPPortID: "Ethernet1/21", LLDPPortIDType: "INTERFACE_NAME",
		LLDPSystemName: "oob-switch01.example.net", LLDPPortDesc: "lab-arista",
		LLDPMgmtAddr: "00:11:22:33:44:55", LLDPMgmtAddrType: "AFAll802",
	}
	for f, w := range want {
		if got[f].Str != w {
			t.Errorf("%s = %q, want %q", f, got[f].Str, w)
		}
	}
	if got[LLDPSystemDesc].Str == "" || got[LLDPLastUpdate].Uint == 0 {
		t.Errorf("system description or last-update heartbeat missing: %+v", got)
	}
}

func TestNormalize_emptyLLDP_isSyncOnly(t *testing.T) {
	obs, syncs, _, _ := normalizeAll(t, "eos-4.34.0F", "lab-arista", "lldp-empty.json")
	if syncs != 1 || len(obs) != 0 {
		t.Fatalf("obs = %d syncs = %d", len(obs), syncs)
	}
}

func TestNormalize_deletes(t *testing.T) {
	cases := map[string]struct {
		path *gnmipb.Path
		want Observation
	}{
		"neighbor entry": {gnmitest.Path("lldp", "interfaces", "interface[name=Management1]", "neighbors", "neighbor[id=3]"),
			Observation{Domain: DomainLLDP, Interface: "Management1", NeighborKey: "3", Delete: true}},
		"neighbor leaf": {gnmitest.Path("lldp", "interfaces", "interface[name=Management1]", "neighbors", "neighbor[id=3]", "state", "management-address"),
			Observation{Domain: DomainLLDP, Interface: "Management1", NeighborKey: "3", Field: LLDPMgmtAddr, Delete: true}},
		"all neighbors of interface": {gnmitest.Path("lldp", "interfaces", "interface[name=Management1]", "neighbors"),
			Observation{Domain: DomainLLDP, Interface: "Management1", Delete: true}},
		"interface": {gnmitest.Path("interfaces", "interface[name=Ethernet1]"),
			Observation{Domain: DomainInterface, Interface: "Ethernet1", Delete: true}},
		"interface counter leaf": {gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters", "in-octets"),
			Observation{Domain: DomainInterface, Interface: "Ethernet1", Field: RxOctets, Delete: true}},
	}
	for name, c := range cases {
		r := Normalize("d", gnmitest.Delete(5, c.path), recv)
		if len(r.Observations) != 1 {
			t.Fatalf("%s: observations = %d", name, len(r.Observations))
		}
		got := r.Observations[0]
		c.want.Device, c.want.DeviceTS, c.want.RecvTS = "d", time.Unix(0, 5), recv
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s:\n got %+v\nwant %+v", name, got, c.want)
		}
	}
}

func TestNormalize_prefixIsJoinedWithUpdatePath(t *testing.T) {
	resp := gnmitest.Update(7, gnmitest.Path("in-octets"), gnmitest.Uint(99))
	resp.GetUpdate().Prefix = gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters")
	r := Normalize("d", resp, recv)
	if len(r.Observations) != 1 || r.Observations[0].Interface != "Ethernet7" || r.Observations[0].Field != RxOctets || r.Observations[0].Uint != 99 {
		t.Fatalf("obs = %+v", r.Observations)
	}
}

func TestNormalize_unknownPathsAreCountedNotFatal(t *testing.T) {
	resp := gnmitest.Update(1, gnmitest.Path("system", "state", "login-banner"), gnmitest.Str("x"))
	r := Normalize("d", resp, recv)
	if len(r.Observations) != 0 || r.Unmapped != 1 {
		t.Fatalf("r = %+v", r)
	}
}

func TestNormalize_badCounterValueIsCountedAsDecodeError(t *testing.T) {
	resp := gnmitest.Update(1, gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters", "in-octets"), gnmitest.Str("UP"))
	r := Normalize("d", resp, recv)
	if len(r.Observations) != 0 || r.DecodeErrors != 1 {
		t.Fatalf("r = %+v", r)
	}
}

func TestRegistry_hasAllV1MetricsWithUniqueNames(t *testing.T) {
	if len(Metrics) != 59 {
		t.Fatalf("metrics = %d, want 59", len(Metrics))
	}
	seen := map[string]bool{}
	for _, m := range Metrics {
		if seen[m.Name] || m.Domain == "" || m.Unit == "" || m.Description == "" {
			t.Errorf("bad or duplicate metric %+v", m)
		}
		seen[m.Name] = true
	}
	for _, n := range []string{
		"interface.rx_bps", "interface.rx_utilization", "interface.state", "interface.speed",
		"interface.rx_fcs_errors_rate", "interface.rx_unicast_pps", "interface.tx_unicast_pps",
		"interface.rx_multicast_pps", "interface.tx_multicast_pps", "interface.rx_broadcast_pps",
		"interface.tx_broadcast_pps", "interface.rx_pause_pps", "interface.tx_pause_pps",
		"lldp.neighbor", "lldp.neighbor_state",
		"bgp.neighbor", "bgp.peer_group", "lsdb.topology",
		"resources.cpu", "resources.memory", "ntp.state",
	} {
		if _, ok := Lookup(n); !ok {
			t.Errorf("missing metric %s", n)
		}
	}
	if _, ok := Lookup("optics.rx_power_dbm"); ok {
		t.Error("v2 metric must not be registered")
	}
}

func TestExpand_supportsDomainWildcards(t *testing.T) {
	got, err := Expand([]string{"lldp.*", "interface.rx_bps"})
	if err != nil || len(got) != 3 {
		t.Fatalf("got %v, %v", got, err)
	}
	if _, err := Expand([]string{"interface.nope"}); err == nil {
		t.Fatal("unknown metric must be rejected")
	}
}

func TestNormalize_interfaceMetadata_mapsDescriptionMTUTypeAndCarrierTransitions(t *testing.T) {
	p := func(elems ...string) *gnmipb.Path {
		return gnmitest.Path(append([]string{"interfaces", "interface[name=Ethernet1]", "state"}, elems...)...)
	}
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1_000_000_000,
		Update: []*gnmipb.Update{
			{Path: p("description"), Val: gnmitest.Str("uplink to spine01")},
			{Path: p("mtu"), Val: gnmitest.Uint(9214)},
			{Path: p("type"), Val: gnmitest.Str("iana-if-type:ethernetCsmacd")},
			{Path: p("counters", "carrier-transitions"), Val: gnmitest.Uint(3)},
		}}}}
	r := Normalize("leaf01", resp, recv)
	if r.Unmapped != 0 || r.DecodeErrors != 0 || len(r.Observations) != 4 {
		t.Fatalf("result = %+v", r)
	}
	got := map[Field]Observation{}
	for _, o := range r.Observations {
		got[o.Field] = o
	}
	if got[Description].Str != "uplink to spine01" || got[MTU].Uint != 9214 || got[IfType].Str != "ethernetCsmacd" || got[CarrierTransitions].Uint != 3 {
		t.Fatalf("observations = %+v", got)
	}
	// The transition count is a raw counter for consumers, never a rate input.
	if CarrierTransitions.IsCounter() || MTU.IsCounter() {
		t.Fatal("metadata fields must not feed the rate tracker")
	}
	// A description that is not a string is a decode error, not a silent drop.
	bad := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Update: []*gnmipb.Update{{Path: p("mtu"), Val: gnmitest.Str("big")}}}}}
	if r := Normalize("leaf01", bad, recv); r.DecodeErrors != 1 || len(r.Observations) != 0 {
		t.Fatalf("bad mtu: %+v", r)
	}
}

// --- Cisco IOS XR 25.2.2, captured from an N540.
// XR only yields per-leaf typed values under PROTO encoding, and it answers a
// subscription with the whole container, so sibling leaves the registry does not
// model (name, mtu, ttl, age) are expected to land in Unmapped.

const xr = "cisco-iosxr-25.2.2"

func TestNormalize_iosxrCounters_mapsEightCountersFromThePrefixKeyedInterface(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, xr, "lab-iosxr", "counters-1s.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d, want 0", decodeErrors)
	}
	perIface := map[string]map[Field]bool{}
	for _, o := range obs {
		if o.Domain != DomainInterface || !o.Field.IsCounter() {
			continue
		}
		if o.Interface == "" {
			t.Fatalf("counter observation without an interface name: %+v", o)
		}
		if perIface[o.Interface] == nil {
			perIface[o.Interface] = map[Field]bool{}
		}
		perIface[o.Interface][o.Field] = true
	}
	if len(perIface) == 0 {
		t.Fatal("no interfaces normalized; XR keys the interface in the notification prefix")
	}
	want := []Field{RxOctets, TxOctets, RxPkts, TxPkts, RxErrors, TxErrors, RxDiscards, TxDiscards}
	for iface, got := range perIface {
		for _, f := range want {
			if !got[f] {
				t.Errorf("%s: missing counter %s", iface, f)
			}
		}
	}
}

func TestNormalize_iosxrOperAndAdminStatus_areBareOpenConfigEnums(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, xr, "lab-iosxr", "oper-status-on-change.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d, want 0", decodeErrors)
	}
	valid := map[string]bool{"UP": true, "DOWN": true, "TESTING": true, "UNKNOWN": true,
		"DORMANT": true, "NOT_PRESENT": true, "LOWER_LAYER_DOWN": true}
	var oper, admin int
	for _, o := range obs {
		switch o.Field {
		case OperStatus:
			oper++
		case AdminStatus:
			admin++
		default:
			continue
		}
		if !valid[o.Str] {
			t.Errorf("%s on %s = %q, want a bare OpenConfig enum name", o.Field, o.Interface, o.Str)
		}
	}
	if oper == 0 || admin == 0 {
		t.Fatalf("oper=%d admin=%d; XR sends both in the state container", oper, admin)
	}
}

func TestNormalize_iosxrPortSpeed_isABareSpeedIdentity(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, xr, "lab-iosxr", "port-speed-on-change.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d, want 0", decodeErrors)
	}
	var n int
	for _, o := range obs {
		if o.Field != PortSpeed {
			continue
		}
		n++
		if !strings.HasPrefix(o.Str, "SPEED_") {
			t.Errorf("port-speed on %s = %q, want a bare SPEED_ identity", o.Interface, o.Str)
		}
	}
	if n == 0 {
		t.Fatal("no port-speed observations")
	}
}

func TestNormalize_iosxrLLDP_keyedByTheDeviceSuppliedCompositeID(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, xr, "lab-iosxr", "lldp-on-change.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d, want 0", decodeErrors)
	}
	got := map[Field]bool{}
	neighbors := map[string]bool{}
	for _, o := range obs {
		if o.Domain != DomainLLDP {
			continue
		}
		if o.NeighborKey == "" {
			t.Fatalf("LLDP observation without a neighbor key: %+v", o)
		}
		neighbors[o.NeighborKey] = true
		got[o.Field] = true
	}
	if len(neighbors) == 0 {
		t.Fatal("no LLDP neighbors normalized")
	}
	// XR's list key is system-name#port-id, not the device-generated index EOS uses.
	for k := range neighbors {
		if !strings.Contains(k, "#") {
			t.Errorf("neighbor key %q: XR keys neighbors as <system-name>#<port-id>", k)
		}
	}
	for _, f := range []Field{LLDPChassisID, LLDPChassisIDType, LLDPPortID, LLDPPortIDType,
		LLDPSystemName, LLDPSystemDesc, LLDPPortDesc, LLDPMgmtAddr} {
		if !got[f] {
			t.Errorf("missing LLDP field %s", f)
		}
	}
}

// TestNormalize_interfaceMetaFixtures_bothPlatforms pins the description, MTU,
// type and carrier-transitions mapping to real captures from both platforms.
// EOS Management1 carries no description, so no Description leaf must arrive;
// XR TenGigE0/0/0/11's description is scrubbed to a placeholder before commit.
func TestNormalize_interfaceMetaFixtures_bothPlatforms(t *testing.T) {
	obs, _, unmapped, decodeErrors := normalizeAll(t, "eos-4.34.0F", "lab-arista", "interface-meta.json")
	got := map[Field]Observation{}
	for _, o := range obs {
		got[o.Field] = o
	}
	if unmapped != 0 || decodeErrors != 0 || got[IfType].Str != "ethernetCsmacd" || got[MTU].Uint != 0 || got[CarrierTransitions].Uint != 8 {
		t.Fatalf("eos: unmapped=%d decode=%d obs=%+v", unmapped, decodeErrors, got)
	}
	if _, has := got[Description]; has {
		t.Fatal("eos: no description is configured on Management1, so no leaf must arrive")
	}
	obs, _, unmapped, decodeErrors = normalizeAll(t, "cisco-iosxr-25.2.2", "xr02", "interface-meta.json")
	got = map[Field]Observation{}
	for _, o := range obs {
		got[o.Field] = o
	}
	// The captured interface (TenGigE0/0/0/11) reports MTU 9216, not the
	// default 1514.
	if unmapped != 0 || decodeErrors != 0 || got[Description].Str != "descr-placeholder" || got[MTU].Uint != 9216 || got[IfType].Str != "ethernetCsmacd" {
		t.Fatalf("xr: unmapped=%d decode=%d obs=%+v", unmapped, decodeErrors, got)
	}
}

func TestNormalize_optics_transceiverAndChannelLeaves(t *testing.T) {
	tx := func(elems ...string) *gnmipb.Path {
		return gnmitest.Path(append([]string{"components", "component[name=Ethernet53]", "transceiver"}, elems...)...)
	}
	dbl := func(f float64) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: f}}
	}
	boolean := func(b bool) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: b}}
	}
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1_000_000_000,
		Update: []*gnmipb.Update{
			{Path: tx("state", "present"), Val: gnmitest.Str("PRESENT")},
			{Path: tx("state", "form-factor"), Val: gnmitest.Str("openconfig-transport-types:QSFP28")},
			{Path: tx("state", "vendor"), Val: gnmitest.Str("CISCO-PROLABS   ")},
			{Path: tx("state", "vendor-part"), Val: gnmitest.Str("QSFP-100G-SR4-S ")},
			{Path: tx("state", "serial-no"), Val: gnmitest.Str("SN1 ")},
			{Path: tx("state", "ethernet-pmd"), Val: gnmitest.Str("openconfig-transport-types:ETH_100GBASE_SR4")},
			{Path: tx("state", "date-code"), Val: gnmitest.Str("2019-07-23T00:00:00Z")}, // not modelled
			{Path: tx("physical-channels", "channel[index=1]", "state", "input-power", "instant"), Val: dbl(-1.25)},
			{Path: tx("physical-channels", "channel[index=1]", "state", "output-power", "instant"), Val: gnmitest.Str("0.5")},
			{Path: tx("physical-channels", "channel[index=1]", "state", "laser-bias-current", "instant"), Val: dbl(35.1)},
			{Path: tx("physical-channels", "channel[index=1]", "state", "rx-los"), Val: boolean(false)},
			{Path: tx("physical-channels", "channel[index=1]", "state", "tx-failure"), Val: boolean(true)},
			{Path: tx("physical-channels", "channel[index=1]", "state", "rx-cdr-lol"), Val: boolean(false)},
		}}}}
	r := Normalize("leaf01", resp, recv)
	if r.Unmapped != 1 || r.DecodeErrors != 0 || len(r.Observations) != 12 {
		t.Fatalf("result = %+v", r)
	}
	got := map[Field]Observation{}
	for _, o := range r.Observations {
		if o.Domain != DomainOptics || o.Interface != "Ethernet53" {
			t.Fatalf("wrong domain or entity: %+v", o)
		}
		got[o.Field] = o
	}
	if got[OpticPresent].Str != "PRESENT" || got[OpticFormFactor].Str != "QSFP28" || got[OpticVendor].Str != "CISCO-PROLABS   " || got[OpticPMD].Str != "ETH_100GBASE_SR4" {
		t.Fatalf("transceiver leaves = %+v", got)
	}
	if c := got[OpticRxPower]; c.Scope().Channel != 1 || c.Float != -1.25 {
		t.Fatalf("rx power = %+v", c)
	}
	if got[OpticTxPower].Float != 0.5 || got[OpticBias].Float != 35.1 || got[OpticRxLOS].Bool || !got[OpticTxFault].Bool || got[OpticRxCDRLOL].Bool || got[OpticRxCDRLOL].Scope().Channel != 1 {
		t.Fatalf("channel leaves = %+v", got)
	}
	// A component delete is an entity delete of the optic.
	del := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Delete: []*gnmipb.Path{gnmitest.Path("components", "component[name=Ethernet53]")}}}}
	if r := Normalize("leaf01", del, recv); len(r.Observations) != 1 || !r.Observations[0].Delete || r.Observations[0].Field != "" || r.Observations[0].Domain != DomainOptics {
		t.Fatalf("delete = %+v", r)
	}
}

// TestNormalize_eosTransceiverFixture pins a Subscribe ONCE capture from
// Ethernet1, an SFP+: the QSFP28 in Ethernet53 advertised its
// lanes but delivered no power readings, so the SFP+ port is what proves the
// decode path. EOS carries the decimal leaves as doubleVal under Subscribe,
// not decimal strings; this fixture is the evidence for that.
func TestNormalize_eosTransceiverFixture(t *testing.T) {
	obs, _, unmapped, decodeErrors := normalizeAll(t, "eos-4.34.0F", "lab-arista", "transceiver.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d (unmapped %d)", decodeErrors, unmapped)
	}
	var present, lanes int
	var rxPower Observation
	var rxLOS Observation
	for _, o := range obs {
		if o.Field == OpticPresent && o.Str == "PRESENT" {
			present++
		}
		if o.Field == OpticRxPower {
			lanes++
			rxPower = o
		}
		if o.Field == OpticRxLOS {
			rxLOS = o
		}
	}
	if present != 1 || lanes != 1 {
		t.Fatalf("present=%d lanes=%d", present, lanes)
	}
	if rxPower.Float != -30 {
		t.Fatalf("rx power = %+v, want -30 (doubleVal on an uncabled lane)", rxPower)
	}
	if !rxLOS.Bool {
		t.Fatalf("rx los = %+v, want true", rxLOS)
	}
}

func TestNormalize_lldpLocalIdentity(t *testing.T) {
	p := func(leaf string) *gnmipb.Path { return gnmitest.Path("lldp", "state", leaf) }
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1_000_000_000,
		Update: []*gnmipb.Update{
			{Path: p("chassis-id"), Val: gnmitest.Str("00:00:5e:00:53:88")},
			{Path: p("chassis-id-type"), Val: gnmitest.Str("openconfig-lldp-types:MAC_ADDRESS")},
			{Path: p("system-name"), Val: gnmitest.Str("leaf01")},
			{Path: p("enabled"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
		}}}}
	r := Normalize("leaf01", resp, recv)
	if r.Unmapped != 1 || r.DecodeErrors != 0 || len(r.Observations) != 3 {
		t.Fatalf("result = %+v", r)
	}
	got := map[Field]Observation{}
	for _, o := range r.Observations {
		if o.Domain != DomainLLDP || o.Interface != "" || o.NeighborKey != "" {
			t.Fatalf("local identity must be a device-level lldp observation: %+v", o)
		}
		got[o.Field] = o
	}
	if got[LLDPLocalChassisID].Str != "00:00:5e:00:53:88" || got[LLDPLocalChassisIDType].Str != "MAC_ADDRESS" || got[LLDPLocalSystemName].Str != "leaf01" {
		t.Fatalf("observations = %+v", got)
	}
}

// --- Juniper Junos 23.4R2-S4.11, captured from an MX204. Junos serves per-leaf typed values under
// PROTO; the forwarding engine adds leaves beyond the mapped set (out-queue
// counters, high-speed, init-time, unicast/multicast/broadcast packets,
// ifindex, last-change, ...), which land in Unmapped: correct and harmless.

const junos = "juniper-junos-23.4R2-S4.11"

var junosUp = []string{"et-0/0/1", "et-0/0/2", "et-0/0/3", "xe-0/1/6"}

func TestNormalize_junosCounters_eightCountersPerUpPortWithNanosecondStamps(t *testing.T) {
	obs, syncs, _, decodeErrors := normalizeAll(t, junos, "lab-junos", "counters-2s.json")
	if decodeErrors != 0 || syncs != 1 {
		t.Fatalf("decode errors = %d, syncs = %d; want 0 and 1", decodeErrors, syncs)
	}
	perIface := map[string]map[Field]bool{}
	for _, o := range obs {
		if o.Domain != DomainInterface || !o.Field.IsCounter() {
			continue
		}
		if o.Interface == "" {
			t.Fatalf("counter observation without an interface name: %+v", o)
		}
		if o.DeviceTS.Year() != 2026 {
			t.Fatalf("device timestamp %s is not nanoseconds since the epoch", o.DeviceTS)
		}
		if perIface[o.Interface] == nil {
			perIface[o.Interface] = map[Field]bool{}
		}
		perIface[o.Interface][o.Field] = true
	}
	want := []Field{RxOctets, TxOctets, RxPkts, TxPkts, RxErrors, TxErrors, RxDiscards, TxDiscards}
	for _, iface := range junosUp {
		for _, f := range want {
			if !perIface[iface][f] {
				t.Errorf("%s: missing counter %s (the forwarding engine exports it on this platform)", iface, f)
			}
		}
	}
}

func TestNormalize_junosInterfaceState_oneContainerCarriesCountersStatusAndMetadata(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, junos, "lab-junos", "interface-state.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d", decodeErrors)
	}
	got := map[Field]Observation{}
	for _, o := range obs {
		if o.Interface == "et-0/0/1" {
			got[o.Field] = o
		}
	}
	for _, f := range []Field{RxOctets, TxOctets, OperStatus, AdminStatus, Description, MTU, IfType, CarrierTransitions} {
		if _, ok := got[f]; !ok {
			t.Errorf("et-0/0/1: %s missing from the state container", f)
		}
	}
	if got[OperStatus].Str != "UP" || got[Description].Str != "descr-placeholder" || got[MTU].Uint != 1514 || got[IfType].Str != "ethernetCsmacd" {
		t.Fatalf("et-0/0/1: %+v", got)
	}
}

func TestNormalize_junosPortSpeed_isABareIdentityWithCapacity(t *testing.T) {
	obs, _, _, _ := normalizeAll(t, junos, "lab-junos", "ethernet-state.json")
	speeds := map[string]string{}
	for _, o := range obs {
		if o.Field == PortSpeed {
			speeds[o.Interface] = o.Str
		}
	}
	if speeds["et-0/0/1"] != "SPEED_100GB" || speeds["xe-0/1/6"] != "SPEED_10GB" || speeds["lo0"] != "SPEED_10MB" {
		t.Fatalf("port speeds = %v", speeds)
	}
}

func TestNormalize_junosOperStatus_initialSyncCoversEveryInterface(t *testing.T) {
	obs, syncs, _, _ := normalizeAll(t, junos, "lab-junos", "state-onchange.json")
	seen := map[string]bool{}
	for _, o := range obs {
		if o.Field != OperStatus {
			continue
		}
		switch o.Str {
		case "UP", "DOWN", "NOT_PRESENT", "LOWER_LAYER_DOWN", "TESTING", "UNKNOWN", "DORMANT":
		default:
			t.Errorf("oper-status %q", o.Str)
		}
		seen[o.Interface] = true
	}
	if syncs != 1 || len(seen) != 45 { // 11 physical ports, the RE interfaces and every pseudo interface; no logical units
		t.Fatalf("syncs = %d, interfaces with oper-status = %d, want 1 and 45", syncs, len(seen))
	}
}

func TestNormalize_junosLLDP_threeNeighborsKeyedById(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, junos, "lab-junos", "lldp-onchange.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d", decodeErrors)
	}
	neighbors := map[string]map[Field]bool{}
	for _, o := range obs {
		if o.Domain != DomainLLDP || o.NeighborKey == "" {
			continue
		}
		k := o.Interface + "/" + o.NeighborKey
		if neighbors[k] == nil {
			neighbors[k] = map[Field]bool{}
		}
		neighbors[k][o.Field] = true
	}
	if len(neighbors) != 3 {
		t.Fatalf("neighbors = %d, want the 3 of `show lldp neighbors`: %v", len(neighbors), neighbors)
	}
	for k, got := range neighbors {
		for _, f := range []Field{LLDPChassisID, LLDPPortID, LLDPPortIDType, LLDPSystemName, LLDPMgmtAddr} {
			if !got[f] {
				t.Errorf("%s: missing %s", k, f)
			}
		}
	}
}

func TestNormalize_junosLLDPLocal_identityComesFromTheStateContainer(t *testing.T) {
	obs, _, _, _ := normalizeAll(t, junos, "lab-junos", "lldp-state.json")
	got := map[Field]string{}
	for _, o := range obs {
		if o.Domain == DomainLLDP && o.Interface == "" && o.NeighborKey == "" {
			got[o.Field] = o.Str
		}
	}
	if got[LLDPLocalSystemName] != "lab-junos" || got[LLDPLocalChassisID] == "" || got[LLDPLocalChassisIDType] == "" {
		t.Fatalf("local identity = %v", got)
	}
}

func TestNormalize_junosTransceiver_presentModulesAndFourLanesOn100G(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, junos, "lab-junos", "transceiver.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d", decodeErrors)
	}
	present, lanes := map[string]bool{}, map[string]map[int]bool{}
	for _, o := range obs {
		switch o.Field {
		case OpticPresent:
			if o.Str == "PRESENT" {
				present[o.Interface] = true
			}
		case OpticRxPower:
			ch := o.Scope().Channel
			if ch < 0 {
				continue // module-level reading, covered by TestNormalize_junosModuleLevelPower
			}
			if lanes[o.Interface] == nil {
				lanes[o.Interface] = map[int]bool{}
			}
			lanes[o.Interface][ch] = true
			if o.Float > 10 || o.Float < -60 {
				t.Errorf("%s lane %d rx power %v dBm is not a plausible reading", o.Interface, ch, o.Float)
			}
		}
	}
	if len(present) != 4 {
		t.Fatalf("present modules = %v, want the four of `show chassis hardware`", present)
	}
	var fourLane int
	for name, ch := range lanes {
		if len(ch) == 4 {
			fourLane++
		}
		if !strings.Contains(name, ":Xcvr") {
			t.Errorf("component %q is not the FPC/PIC/PORT:Xcvr form the report recorded; the optics join rests on it", name)
		}
	}
	if fourLane != 3 || lanes["FPC0:PIC1:PORT6:Xcvr0"] != nil {
		t.Fatalf("100G modules with four lanes = %d (want 3: LR4, SR4, SR4); SFP+ lanes = %v (want none)", fourLane, lanes["FPC0:PIC1:PORT6:Xcvr0"])
	}
}

// Junos reports a single-lane module's power at module level, under
// transceiver/state, with no physical channel at all, while a four-lane module
// sends zeros there and real values per lane. Module-level readings carry Channel -1 so the store can
// file them as lane 0 only where no real lane exists.
func isFloatField(f Field) bool {
	spec, ok := LookupField(f)
	return ok && spec.Kind == KindFloat
}

func TestNormalize_junosModuleLevelPower_isChannelMinusOne(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, junos, "lab-junos", "transceiver.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d", decodeErrors)
	}
	module := map[Field]float64{}
	lanes := map[int]bool{}
	for _, o := range obs {
		if o.Interface != "FPC0:PIC1:PORT6:Xcvr0" || !isFloatField(o.Field) {
			continue
		}
		if ch := o.Scope().Channel; ch < 0 {
			module[o.Field] = o.Float
		} else {
			lanes[ch] = true
		}
	}
	near := func(got, want float64) bool { return got > want-0.001 && got < want+0.001 } // the device sends 32-bit floats
	if len(lanes) != 0 || !near(module[OpticRxPower], -4.32) || !near(module[OpticTxPower], -2.58) || !near(module[OpticBias], 38.3) {
		t.Fatalf("SFP+ module-level readings = %v, lanes = %v; want rx -4.32, tx -2.58, bias 38.3 and no lane", module, lanes)
	}
	var moduleZeros int
	for _, o := range obs {
		if o.Interface == "FPC0:PIC0:PORT1:Xcvr0" && o.Scope().Channel < 0 && isFloatField(o.Field) && o.Float == 0 {
			moduleZeros++
		}
	}
	if moduleZeros == 0 {
		t.Fatal("the LR4 module sends zeros at module level; the capture should show them")
	}
}

// --- Juniper Junos Evolved 24.4R2-S4.11, captured from a
// PTX10001-36MR. Same value
// shapes as the MX204 with three measured differences the tests below pin:
// the counters container carries per-queue statistics (so the adapter
// subscribes to the nine counter leaves, which is what counters-2s.json holds),
// every module reports power at module level as well as per lane, and the
// state/transceiver leafref is correct.

const evo = "juniper-junos-evo-24.4R2-S4.11"

var evoUp = []string{"et-0/0/0", "et-0/0/1", "et-0/0/2", "et-0/0/4", "et-0/0/5", "et-0/0/6", "et-0/0/7", "et-0/1/0",
	"et-0/1/1", "et-0/1/4", "et-0/1/6", "et-0/1/7", "et-0/2/2", "et-0/2/3", "et-0/2/6", "et-0/2/7"}

func TestNormalize_evoCounterLeaves_eightCountersPerUpPortAndNothingUnmapped(t *testing.T) {
	obs, syncs, unmapped, decodeErrors := normalizeAll(t, evo, "lab-evo", "counters-2s.json")
	if decodeErrors != 0 || syncs != 1 || unmapped != 0 {
		t.Fatalf("decode errors = %d, syncs = %d, unmapped = %d; want 0, 1, 0 (nine leaf paths deliver only the leaves on Evolved)", decodeErrors, syncs, unmapped)
	}
	perIface := map[string]map[Field]bool{}
	for _, o := range obs {
		if o.Domain != DomainInterface || (!o.Field.IsCounter() && o.Field != CarrierTransitions) {
			continue
		}
		if o.DeviceTS.Year() != 2026 {
			t.Fatalf("device timestamp %s is not nanoseconds since the epoch", o.DeviceTS)
		}
		if perIface[o.Interface] == nil {
			perIface[o.Interface] = map[Field]bool{}
		}
		perIface[o.Interface][o.Field] = true
	}
	for _, iface := range evoUp {
		for _, f := range []Field{RxOctets, TxOctets, RxPkts, TxPkts, RxErrors, TxErrors, RxDiscards, TxDiscards, CarrierTransitions} {
			if !perIface[iface][f] {
				t.Errorf("%s: missing %s", iface, f)
			}
		}
	}
	for f := range perIface["et-0/0/3"] {
		if f.IsCounter() {
			t.Errorf("et-0/0/3 is down and the forwarding engine sends no counter for it; got %s (only the routing engine's carrier-transitions is expected)", f)
		}
	}
}

func TestNormalize_evoInterfaceState_containerCarriesStatusMetadataAndTheQueueFlood(t *testing.T) {
	obs, _, unmapped, decodeErrors := normalizeAll(t, evo, "lab-evo", "interface-state.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d", decodeErrors)
	}
	got := map[Field]Observation{}
	for _, o := range obs {
		if o.Interface == "et-0/0/5" {
			got[o.Field] = o
		}
	}
	for _, f := range []Field{RxOctets, TxOctets, OperStatus, AdminStatus, Description, MTU, IfType, CarrierTransitions} {
		if _, ok := got[f]; !ok {
			t.Errorf("et-0/0/5: %s missing from the state container", f)
		}
	}
	if got[OperStatus].Str != "UP" || got[Description].Str != "descr-placeholder" || got[MTU].Uint != 9216 || got[IfType].Str != "ethernetCsmacd" {
		t.Fatalf("et-0/0/5: %+v", got)
	}
	// The measured reason the Evolved adapter does not subscribe to this
	// container for counters: out-queue statistics outnumber everything mapped.
	if unmapped < 2*len(obs) {
		t.Fatalf("unmapped = %d, mapped = %d; the capture should show the per-queue flood", unmapped, len(obs))
	}
}

func TestNormalize_evoPortSpeed_hundredAndFourHundredGigIdentities(t *testing.T) {
	obs, _, _, _ := normalizeAll(t, evo, "lab-evo", "ethernet-state.json")
	speeds := map[string]string{}
	for _, o := range obs {
		if o.Field == PortSpeed {
			speeds[o.Interface] = o.Str
		}
	}
	if len(speeds) != 36 || speeds["et-0/0/5"] != "SPEED_100GB" || speeds["et-0/0/3"] != "SPEED_400GB" {
		t.Fatalf("port speeds (%d) = %v", len(speeds), speeds)
	}
}

func TestNormalize_evoOperStatus_initialSyncCoversEveryInterface(t *testing.T) {
	obs, syncs, _, _ := normalizeAll(t, evo, "lab-evo", "state-onchange.json")
	seen := map[string]bool{}
	for _, o := range obs {
		if o.Field == OperStatus {
			seen[o.Interface] = true
		}
	}
	if syncs != 1 || len(seen) != 53 { // 36 physical ports, the management port and every pseudo interface
		t.Fatalf("syncs = %d, interfaces with oper-status = %d, want 1 and 53", syncs, len(seen))
	}
}

func TestNormalize_evoLLDP_seventeenNeighborsKeyedById(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, evo, "lab-evo", "lldp-onchange.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d", decodeErrors)
	}
	neighbors := map[string]map[Field]bool{}
	for _, o := range obs {
		if o.Domain != DomainLLDP || o.NeighborKey == "" {
			continue
		}
		k := o.Interface + "/" + o.NeighborKey
		if neighbors[k] == nil {
			neighbors[k] = map[Field]bool{}
		}
		neighbors[k][o.Field] = true
	}
	if len(neighbors) != 17 {
		t.Fatalf("neighbors = %d, want the 17 of `show lldp neighbors`", len(neighbors))
	}
	for k, got := range neighbors {
		for _, f := range []Field{LLDPChassisID, LLDPPortID, LLDPPortIDType, LLDPSystemName, LLDPMgmtAddr} {
			if !got[f] {
				t.Errorf("%s: missing %s", k, f)
			}
		}
	}
}

func TestNormalize_evoLLDPLocal_identityComesFromTheStateContainer(t *testing.T) {
	obs, _, _, _ := normalizeAll(t, evo, "lab-evo", "lldp-state.json")
	got := map[Field]string{}
	for _, o := range obs {
		if o.Domain == DomainLLDP && o.Interface == "" && o.NeighborKey == "" {
			got[o.Field] = o.Str
		}
	}
	if got[LLDPLocalSystemName] != "lab-evo" || got[LLDPLocalChassisID] == "" || got[LLDPLocalChassisIDType] == "" {
		t.Fatalf("local identity = %v", got)
	}
}

// Every module on the PTX is a four-lane QSFP, and Evolved reports power at
// module level for each of them too (doubleVal; the bias is the sum of the
// lanes), unlike the MX204 whose four-lane modules send zeros there. The
// store keeps the lanes and drops the module-level reading where lanes exist.
func TestNormalize_evoTransceiver_twentyModulesWithFourLanesAndModuleLevelPower(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, evo, "lab-evo", "transceiver.json")
	// Record 18 (FPC0:PIC1:PORT2:Xcvr0) emits -Infinity for module-level
	// input-power and output-power, which now clear cleanly without decode errors.
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d, want 0", decodeErrors)
	}
	var clearedRx, clearedTx bool
	for _, o := range obs {
		if o.Interface == "FPC0:PIC1:PORT2:Xcvr0" && o.Scope().Channel < 0 && o.Delete {
			switch o.Field {
			case OpticRxPower:
				clearedRx = true
			case OpticTxPower:
				clearedTx = true
			}
		}
	}
	if !clearedRx || !clearedTx {
		t.Fatalf("FPC0:PIC1:PORT2:Xcvr0 dark-fiber clears: rx=%v tx=%v, want true/true", clearedRx, clearedTx)
	}
	present, lanes := map[string]bool{}, map[string]map[int]bool{}
	module := map[Field]float64{}
	for _, o := range obs {
		ch := o.Scope().Channel
		switch {
		case o.Field == OpticPresent && o.Str == "PRESENT":
			present[o.Interface] = true
		case o.Field == OpticRxPower && ch >= 0:
			if lanes[o.Interface] == nil {
				lanes[o.Interface] = map[int]bool{}
			}
			lanes[o.Interface][ch] = true
		case o.Interface == "FPC0:PIC0:PORT5:Xcvr0" && ch < 0 && isFloatField(o.Field):
			module[o.Field] = o.Float
		}
	}
	if len(present) != 20 || len(lanes) != 20 {
		t.Fatalf("present = %d, modules with lanes = %d; want 20 and 20", len(present), len(lanes))
	}
	for name, ch := range lanes {
		if len(ch) != 4 || !strings.Contains(name, ":Xcvr") {
			t.Errorf("%s: lanes = %v, want four on an FPC/PIC/PORT:Xcvr component", name, ch)
		}
	}
	near := func(got, want float64) bool { return got > want-0.001 && got < want+0.001 }
	if !near(module[OpticRxPower], -7.41) || !near(module[OpticTxPower], 5.74) || !near(module[OpticBias], 180.23) {
		t.Fatalf("module-level readings of et-0/0/5's module = %v; want rx -7.41, tx 5.74, bias 180.23", module)
	}
}

// isisAdjacencies groups IS-IS observations by their (interface, level, system-id) key.
func isisAdjacencies(obs []Observation) map[string]bool {
	adj := map[string]bool{}
	for _, o := range obs {
		if o.Domain != DomainISIS || o.Interface == "" || o.NeighborKey == "" {
			continue
		}
		adj[o.Interface+"/"+strconv.Itoa(o.Scope().Level)+"/"+o.NeighborKey] = true
	}
	return adj
}

func TestNormalize_junosISISAdjacencyFixture(t *testing.T) {
	obs, _, unmapped, decodeErrors := normalizeAll(t, junos, "lab-mx204-01", "isis-adjacency-onchange.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d", decodeErrors)
	}
	if adj := isisAdjacencies(obs); len(adj) != 2 {
		t.Fatalf("adjacencies = %d, want 2: %v", len(adj), adj)
	}
	if unmapped != 13*2 {
		t.Fatalf("unmapped = %d, want %d (13 unmodeled leaves x 2 adjacencies)", unmapped, 13*2)
	}
}

func TestNormalize_evoISISAdjacencyFixture(t *testing.T) {
	obs, _, unmapped, decodeErrors := normalizeAll(t, evo, "lab-ptx10k-1", "isis-adjacency-onchange.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d", decodeErrors)
	}
	adj := isisAdjacencies(obs)
	if len(adj) != 16 {
		t.Fatalf("adjacencies = %d, want 16: %v", len(adj), adj)
	}
	sysids := map[string]bool{}
	for _, o := range obs {
		if o.Domain == DomainISIS && o.NeighborKey != "" {
			sysids[o.NeighborKey] = true
		}
	}
	if len(sysids) != 15 {
		t.Fatalf("distinct system-ids = %d, want 15: %v", len(sysids), sysids)
	}
	if unmapped != 13*16 {
		t.Fatalf("unmapped = %d, want %d (13 unmodeled leaves x 16 adjacencies)", unmapped, 13*16)
	}
}

// ACX5448, Junos 23.4R2-S8.7: the adapter subscribes to containers only, because 23.4 ignores
// leaf paths; the normalizer maps their leaves by path like any other.
const acx = "juniper-junos-acx-23.4R2-S8.7"

func TestNormalize_acxInterfaceContainers_statusSpeedAndMetadataForEveryInterface(t *testing.T) {
	obs, syncs, _, decodeErrors := normalizeAll(t, acx, "lab-acx", "interfaces-onchange.json")
	if decodeErrors != 0 || syncs != 1 {
		t.Fatalf("decodeErrors=%d syncs=%d", decodeErrors, syncs)
	}
	seen := map[Field]map[string]bool{}
	for _, o := range obs {
		if seen[o.Field] == nil {
			seen[o.Field] = map[string]bool{}
		}
		seen[o.Field][o.Interface] = true
	}
	for _, f := range []Field{OperStatus, AdminStatus, Description, MTU, IfType, PortSpeed} {
		if len(seen[f]) != 71 {
			t.Errorf("%s on %d interfaces, want all 71", f, len(seen[f]))
		}
	}
	for _, f := range []Field{RxOctets, TxOctets} {
		if len(seen[f]) != 0 {
			t.Errorf("%s from the status containers on %v; the ethernet MAC counters must stay unmapped", f, seen[f])
		}
	}
}

// The forwarding engine exports no port counters: only routing-engine
// interfaces carry them, every 2 s sample.
func TestNormalize_acxCounters_onlyRoutingEngineInterfaces(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, acx, "lab-acx", "counters-2s.json")
	if decodeErrors != 0 {
		t.Fatalf("decodeErrors=%d", decodeErrors)
	}
	em0 := 0
	for _, o := range obs {
		if strings.HasPrefix(o.Interface, "xe-") || strings.HasPrefix(o.Interface, "et-") {
			t.Fatalf("counter on %s: the ACX5448 forwarding engine exports none", o.Interface)
		}
		if o.Interface == "em0" && o.Field == RxOctets {
			em0++
		}
	}
	if em0 < 5 {
		t.Fatalf("em0 rx-octets samples = %d in 10 s, want the 2 s heartbeat", em0)
	}
}

func TestNormalize_acxLLDP_neighborsAndLocalIdentity(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, acx, "lab-acx", "lldp-onchange.json")
	n := map[string]bool{}
	for _, o := range obs {
		if o.Field == LLDPChassisID {
			n[o.Interface+"/"+o.NeighborKey] = true
		}
	}
	if decodeErrors != 0 || len(n) != 6 {
		t.Fatalf("neighbours = %d, want 6 (show lldp neighbors); decodeErrors=%d", len(n), decodeErrors)
	}
	local, _, _, decodeErrors := normalizeAll(t, acx, "lab-acx", "lldp-state.json")
	got := map[Field]string{}
	for _, o := range local {
		got[o.Field] = o.Str
	}
	if decodeErrors != 0 || got[LLDPLocalChassisID] == "" || got[LLDPLocalChassisIDType] == "" || got[LLDPLocalSystemName] != "lab-acx.example.net" {
		t.Fatalf("local identity = %v, decodeErrors=%d", got, decodeErrors)
	}
}

func TestNormalize_acxISISAdjacencyFixture(t *testing.T) {
	obs, _, unmapped, decodeErrors := normalizeAll(t, acx, "lab-acx", "isis-adjacency-onchange.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d", decodeErrors)
	}
	ifaces := map[string]bool{}
	for k := range isisAdjacencies(obs) {
		ifaces[strings.SplitN(k, "/2/", 2)[0]] = true // key is interface/level/system-id
	}
	if len(ifaces) != 2 || !ifaces["et-0/1/4.0"] || !ifaces["et-0/1/5.0"] {
		t.Fatalf("adjacency interfaces = %v, want the two L2 adjacencies on et-0/1/4.0 and et-0/1/5.0 (show isis adjacency)", ifaces)
	}
	if unmapped != 13*2 {
		t.Fatalf("unmapped = %d, want %d (13 unmodeled leaves x 2 adjacencies, as on the MX)", unmapped, 13*2)
	}
}

func TestNormalize_optics_openconfigThresholds(t *testing.T) {
	p := func(sev, leaf string) *gnmipb.Path {
		return gnmitest.Path("components", "component[name=Ethernet49]", "transceiver", "thresholds", "threshold[severity="+sev+"]", "state", leaf)
	}
	dbl := func(v float64) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: v}}
	}
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 10,
		Update: []*gnmipb.Update{
			{Path: p("WARNING", "input-power-lower"), Val: dbl(-13.0)},
			{Path: p("WARNING", "input-power-upper"), Val: dbl(4.5)},
			{Path: p("WARNING", "output-power-lower"), Val: dbl(-6.0)},
			{Path: p("WARNING", "output-power-upper"), Val: dbl(5.0)},
			{Path: p("openconfig-alarm-types:CRITICAL", "input-power-lower"), Val: dbl(-16.0)},
			{Path: p("openconfig-alarm-types:CRITICAL", "input-power-upper"), Val: dbl(5.5)},
			{Path: p("CRITICAL", "output-power-lower"), Val: dbl(-7.0)},
			{Path: p("CRITICAL", "output-power-upper"), Val: dbl(6.0)},
			// Empty EOS cages send bias/voltage thresholds without power: must stay unmapped.
			{Path: p("CRITICAL", "laser-bias-current-upper"), Val: dbl(0)},
			{Path: p("CRITICAL", "supply-voltage-lower"), Val: dbl(0)},
		},
	}}}
	r := Normalize("bl632", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 2 || len(r.Observations) != 8 {
		t.Fatalf("got obs=%d unmapped=%d decodeErr=%d", len(r.Observations), r.Unmapped, r.DecodeErrors)
	}
	got := map[Field]float64{}
	for _, o := range r.Observations {
		sc := o.Scope()
		if o.Domain != DomainOptics || o.Interface != "Ethernet49" || sc.Channel != -1 || sc.ByInterface {
			t.Fatalf("unexpected observation %+v", o)
		}
		got[o.Field] = o.Float
	}
	want := map[Field]float64{
		OpticRxLowWarnThreshold: -13.0, OpticRxHighWarnThreshold: 4.5,
		OpticTxLowWarnThreshold: -6.0, OpticTxHighWarnThreshold: 5.0,
		OpticRxLowAlarmThreshold: -16.0, OpticRxHighAlarmThreshold: 5.5,
		OpticTxLowAlarmThreshold: -7.0, OpticTxHighAlarmThreshold: 6.0,
	}
	for f, w := range want {
		if got[f] != w {
			t.Errorf("%s = %v, want %v", f, got[f], w)
		}
	}
}

func TestNormalize_optics_junosNativeThresholdsAndLaneFlags(t *testing.T) {
	modPath := func(iface, leaf string) *gnmipb.Path {
		return gnmitest.Path("interfaces", "interface[name="+iface+"]", "optics", leaf)
	}
	lanePath := func(iface, lane, leaf string) *gnmipb.Path {
		return gnmitest.Path("interfaces", "interface[name="+iface+"]", "optics", "lanediags", "lane[lane_number="+lane+"]", leaf)
	}
	flt := func(v float32) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_FloatVal{FloatVal: v}} //nolint:staticcheck // devices still send it
	}
	dbl := func(v float64) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: v}}
	}
	bl := func(v bool) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: v}}
	}
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 20,
		Update: []*gnmipb.Update{
			// MX204 sends float_val thresholds, PTX Evo sends double_val thresholds.
			{Path: modPath("xe-0/1/5", "laser_rx_power_low_warning_threshold_dbm"), Val: flt(-16.0)},
			{Path: modPath("xe-0/1/5", "laser_rx_power_low_alarm_threshold_dbm"), Val: flt(-17.0)},
			{Path: modPath("xe-0/1/5", "laser_rx_power_high_warning_threshold_dbm"), Val: flt(0.0)},
			{Path: modPath("xe-0/1/5", "laser_rx_power_high_alarm_threshold_dbm"), Val: flt(1.0)},
			{Path: modPath("et-0/0/2", "laser_output_power_low_warning_threshold_dbm"), Val: dbl(-2.5)},
			{Path: modPath("et-0/0/2", "laser_output_power_low_alarm_threshold_dbm"), Val: dbl(-3.5)},
			{Path: modPath("et-0/0/2", "laser_output_power_high_warning_threshold_dbm"), Val: dbl(6.5)},
			{Path: modPath("et-0/0/2", "laser_output_power_high_alarm_threshold_dbm"), Val: dbl(7.5)},
			// Per-lane alarm/warning booleans + RX LOS.
			{Path: lanePath("et-0/0/2", "0", "lane_rx_loss_of_signal_alarm"), Val: bl(false)},
			{Path: lanePath("et-0/0/2", "0", "lane_laser_receiver_power_low_alarm"), Val: bl(false)},
			{Path: lanePath("et-0/0/2", "0", "lane_laser_receiver_power_low_warning"), Val: bl(true)},
			{Path: lanePath("et-0/0/2", "0", "lane_laser_receiver_power_high_alarm"), Val: bl(false)},
			{Path: lanePath("et-0/0/2", "0", "lane_laser_receiver_power_high_warning"), Val: bl(false)},
			{Path: lanePath("et-0/0/2", "1", "lane_laser_output_power_low_alarm"), Val: bl(true)},
			{Path: lanePath("et-0/0/2", "1", "lane_laser_output_power_low_warning"), Val: bl(false)},
			{Path: lanePath("et-0/0/2", "1", "lane_laser_output_power_high_alarm"), Val: bl(false)},
			{Path: lanePath("et-0/0/2", "1", "lane_laser_output_power_high_warning"), Val: bl(true)},
			// Non-modeled native leaves (tx laser disabled, raw bytes power) must stay unmapped, not decode errors.
			{Path: lanePath("et-0/0/2", "0", "lane_tx_laser_disabled_alarm"), Val: bl(true)},
			{Path: lanePath("et-0/0/2", "0", "lane_laser_receiver_power_dbm"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BytesVal{BytesVal: []byte{0xc1, 0xb5, 0x5c, 0x29}}}},
		},
	}}}
	r := Normalize("lab-ptx10k-2", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 2 || len(r.Observations) != 17 {
		t.Fatalf("got obs=%d unmapped=%d decodeErr=%d", len(r.Observations), r.Unmapped, r.DecodeErrors)
	}
	type key struct {
		iface string
		ch    int
		f     Field
	}
	got := map[key]Observation{}
	for _, o := range r.Observations {
		sc := o.Scope()
		if o.Domain != DomainOptics || !sc.ByInterface {
			t.Fatalf("unexpected observation %+v", o)
		}
		got[key{o.Interface, sc.Channel, o.Field}] = o
	}
	if got[key{"xe-0/1/5", -1, OpticRxLowWarnThreshold}].Float != -16.0 ||
		got[key{"xe-0/1/5", -1, OpticRxLowAlarmThreshold}].Float != -17.0 ||
		got[key{"et-0/0/2", -1, OpticTxLowAlarmThreshold}].Float != -3.5 ||
		got[key{"et-0/0/2", 0, OpticRxLOS}].Bool != false ||
		got[key{"et-0/0/2", 0, OpticRxLowWarn}].Bool != true ||
		got[key{"et-0/0/2", 1, OpticTxLowAlarm}].Bool != true ||
		got[key{"et-0/0/2", 1, OpticTxHighWarn}].Bool != true {
		t.Fatalf("unexpected normalized values: %+v", got)
	}
}

func TestNormalize_unmappedNotification_zeroAllocs(t *testing.T) {
	// Unmapped leaves (IOS-XR in-unknown-protos, Junos out-queue stats, unmodelled
	// ethernet/state/counters leaves) arrive at high rates; normalizing them must allocate nothing.
	bare := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 100,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters", "in-unknown-protos"), Val: gnmitest.Uint(42)},
		},
	}}}
	prefixed := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 100,
		Prefix:    gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("in-unknown-protos"), Val: gnmitest.Uint(42)},
		},
	}}}
	for name, resp := range map[string]*gnmipb.SubscribeResponse{"bare": bare, "prefixed": prefixed} {
		allocs := testing.AllocsPerRun(200, func() {
			r := Normalize("leaf01", resp, recv)
			if r.Unmapped != 1 || len(r.Observations) != 0 {
				t.Fatalf("%s: got obs=%d unmapped=%d", name, len(r.Observations), r.Unmapped)
			}
		})
		if allocs != 0 {
			t.Fatalf("%s unmapped Normalize allocs = %.1f, want 0", name, allocs)
		}
	}
}

// NormalizeInto is Normalize writing into the caller's buffer: on every captured
// EOS counter notification the two must agree.
func TestNormalizeInto_eosCounters_matchesNormalize(t *testing.T) {
	buf := make([]Observation, 0, 32)
	for i, resp := range fixture(t, "eos-4.34.0F", "counters-1s.json") {
		want := Normalize("leaf1", resp, recv)
		got := NormalizeInto(buf, "leaf1", resp, recv)
		if len(got.Observations) == 0 {
			got.Observations = nil // Normalize leaves an empty result nil
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("response %d: NormalizeInto = %+v, want %+v", i, got, want)
		}
	}
}

// The observation slice was 30 % of every byte the collector allocated with
// hundreds of devices; a buffer with room must be reused, not replaced.
func TestNormalizeInto_bufferWithRoom_allocatesNothing(t *testing.T) {
	var resp *gnmipb.SubscribeResponse
	for _, r := range fixture(t, "eos-4.34.0F", "counters-1s.json") {
		if len(r.GetUpdate().GetUpdate()) > len(resp.GetUpdate().GetUpdate()) {
			resp = r
		}
	}
	buf := make([]Observation, 0, len(resp.GetUpdate().GetUpdate()))
	var got Result
	allocs := testing.AllocsPerRun(100, func() { got = NormalizeInto(buf, "leaf1", resp, recv) })
	if allocs != 0 || len(got.Observations) != 15 {
		t.Fatalf("%v allocations and %d observations per call; want 0 and the 15 mapped counters", allocs, len(got.Observations))
	}
}

func TestNormalize_extendedCounters_allVendors(t *testing.T) {
	// 1. All 9 new state/counters leaves + ethernet/state/counters/{in,out}-mac-pause-frames.
	wantStateLeaves := []struct {
		leaf  string
		field Field
		val   uint64
	}{
		{"in-fcs-errors", RxFCSErrors, 11},
		{"in-unicast-pkts", RxUnicastPkts, 12},
		{"out-unicast-pkts", TxUnicastPkts, 13},
		{"in-multicast-pkts", RxMulticastPkts, 14},
		{"out-multicast-pkts", TxMulticastPkts, 15},
		{"in-broadcast-pkts", RxBroadcastPkts, 16},
		{"out-broadcast-pkts", TxBroadcastPkts, 17},
		{"in-pause-pkts", RxPausePkts, 18},
		{"out-pause-pkts", TxPausePkts, 19},
	}
	wantEthLeaves := []struct {
		leaf  string
		field Field
		val   uint64
	}{
		{"in-mac-pause-frames", RxPausePkts, 20},
		{"out-mac-pause-frames", TxPausePkts, 21},
	}

	n := &gnmipb.Notification{Timestamp: 5_000_000_000}
	for _, tc := range wantStateLeaves {
		n.Update = append(n.Update, &gnmipb.Update{
			Path: gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "state", "counters", tc.leaf),
			Val:  gnmitest.Uint(tc.val),
		})
	}
	for _, tc := range wantEthLeaves {
		n.Update = append(n.Update, &gnmipb.Update{
			Path: gnmitest.Path("openconfig-interfaces:interfaces", "openconfig-interfaces:interface[name=et-0/0/1]",
				"openconfig-if-ethernet:ethernet", "openconfig-if-ethernet:state", "openconfig-if-ethernet:counters", "openconfig-if-ethernet:"+tc.leaf),
			Val: gnmitest.Uint(tc.val),
		})
	}
	// Unmodelled siblings under ethernet/state/counters (and nested pfc/distribution) must stay unmapped.
	for _, unmappedPath := range [][]string{
		{"interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "in-8021q-frames"},
		{"interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "in-crc-errors"},
		{"interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "jnx-pfc-statistics", "in-mac-pause-frames"},
	} {
		n.Update = append(n.Update, &gnmipb.Update{Path: gnmitest.Path(unmappedPath...), Val: gnmitest.Uint(99)})
	}

	r := Normalize("dev1", &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 3 || len(r.Observations) != 11 {
		t.Fatalf("synthetic extended counters: obs=%d unmapped=%d decodeErr=%d; want 11, 3, 0", len(r.Observations), r.Unmapped, r.DecodeErrors)
	}
	for i, tc := range wantStateLeaves {
		o := r.Observations[i]
		if o.Field != tc.field || o.Uint != tc.val || o.Domain != DomainInterface || o.Interface != "et-0/0/1" || o.Extra != nil || !o.Field.IsCounter() {
			t.Errorf("state[%s] obs = %+v, want field=%s val=%d", tc.leaf, o, tc.field, tc.val)
		}
	}
	for i, tc := range wantEthLeaves {
		o := r.Observations[len(wantStateLeaves)+i]
		if o.Field != tc.field || o.Uint != tc.val || o.Domain != DomainInterface || o.Interface != "et-0/0/1" || o.Extra != nil || !o.Field.IsCounter() {
			t.Errorf("eth[%s] obs = %+v, want field=%s val=%d", tc.leaf, o, tc.field, tc.val)
		}
	}

	// Deletes and decode error for ethernet/state/counters pause frames.
	delResp := gnmitest.Delete(9, gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "in-mac-pause-frames"))
	dr := Normalize("dev1", delResp, recv)
	if len(dr.Observations) != 1 || !dr.Observations[0].Delete || dr.Observations[0].Field != RxPausePkts || dr.Observations[0].Interface != "et-0/0/1" {
		t.Fatalf("eth pause delete = %+v", dr)
	}
	badVal := gnmitest.Update(9, gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "out-mac-pause-frames"), gnmitest.Str("bad"))
	if br := Normalize("dev1", badVal, recv); br.DecodeErrors != 1 || len(br.Observations) != 0 {
		t.Fatalf("eth pause bad val = %+v, want DecodeErrors=1", br)
	}

	// 2. Replay EOS counters-1s.json: 7 new state/counters leaves per interface, 0 decode errors, 0 unmapped.
	eosObs, _, eosUnmapped, eosErrs := normalizeAll(t, "eos-4.34.0F", "lab-arista", "counters-1s.json")
	if eosErrs != 0 || eosUnmapped != 0 {
		t.Fatalf("eos counters-1s: unmapped=%d decodeErrors=%d, want 0, 0", eosUnmapped, eosErrs)
	}
	eosExtFields := []Field{
		RxFCSErrors, RxUnicastPkts, TxUnicastPkts,
		RxMulticastPkts, TxMulticastPkts, RxBroadcastPkts, TxBroadcastPkts,
	}
	eosByIf := map[string]map[Field]int{}
	for _, o := range eosObs {
		if eosByIf[o.Interface] == nil {
			eosByIf[o.Interface] = map[Field]int{}
		}
		eosByIf[o.Interface][o.Field]++
	}
	for _, iface := range []string{"Ethernet1", "Management1"} {
		for _, f := range eosExtFields {
			if eosByIf[iface][f] < 4 {
				t.Errorf("eos %s missing extended counter %s (got %d)", iface, f, eosByIf[iface][f])
			}
		}
	}

	// 3. Replay IOS-XR counters-1s.json: 7 new state/counters leaves on both captured interfaces, 0 decode errors.
	xrObs, _, _, xrErrs := normalizeAll(t, xr, "lab-iosxr", "counters-1s.json")
	if xrErrs != 0 {
		t.Fatalf("iosxr counters-1s: decodeErrors=%d, want 0", xrErrs)
	}
	xrByIf := map[string]map[Field]bool{}
	for _, o := range xrObs {
		if xrByIf[o.Interface] == nil {
			xrByIf[o.Interface] = map[Field]bool{}
		}
		xrByIf[o.Interface][o.Field] = true
	}
	for _, iface := range []string{"MgmtEth0/RP0/CPU0/0", "TenGigE0/0/0/3"} {
		for _, f := range eosExtFields {
			if !xrByIf[iface][f] {
				t.Errorf("iosxr %s missing extended counter %s", iface, f)
			}
		}
	}

	// 4. Replay Junos MX204 counters-2s.json: all 9 new state/counters leaves (incl. in/out-pause-pkts), 0 decode errors.
	junosObs, _, _, junosErrs := normalizeAll(t, junos, "lab-junos", "counters-2s.json")
	if junosErrs != 0 {
		t.Fatalf("junos counters-2s: decodeErrors=%d, want 0", junosErrs)
	}
	junosAll9 := append(append([]Field(nil), eosExtFields...), RxPausePkts, TxPausePkts)
	junosByIf := map[string]map[Field]bool{}
	for _, o := range junosObs {
		if junosByIf[o.Interface] == nil {
			junosByIf[o.Interface] = map[Field]bool{}
		}
		junosByIf[o.Interface][o.Field] = true
	}
	for _, iface := range junosUp {
		for _, f := range junosAll9 {
			if !junosByIf[iface][f] {
				t.Errorf("junos %s missing extended counter %s", iface, f)
			}
		}
	}

	// 5. Replay Junos EVO ethernet-state.json: 36 interfaces with ethernet/state/counters/{in,out}-mac-pause-frames,
	// and jnx-pfc-statistics/{in,out}-mac-pause-frames must NOT be mapped (so exactly 36 each, not 324).
	evoObs, _, _, evoErrs := normalizeAll(t, evo, "lab-evo", "ethernet-state.json")
	if evoErrs != 0 {
		t.Fatalf("evo ethernet-state: decodeErrors=%d, want 0", evoErrs)
	}
	rxPauseIfs, txPauseIfs := map[string]int{}, map[string]int{}
	for _, o := range evoObs {
		switch o.Field {
		case RxPausePkts:
			rxPauseIfs[o.Interface]++
		case TxPausePkts:
			txPauseIfs[o.Interface]++
		}
	}
	if len(rxPauseIfs) != 36 || len(txPauseIfs) != 36 {
		t.Fatalf("evo ethernet-state pause interfaces: rx=%d tx=%d, want 36 and 36", len(rxPauseIfs), len(txPauseIfs))
	}
	for iface, n := range rxPauseIfs {
		if n != 1 || txPauseIfs[iface] != 1 {
			t.Errorf("evo %s pause count rx=%d tx=%d, want 1 and 1 (jnx-pfc-statistics must stay unmapped)", iface, n, txPauseIfs[iface])
		}
	}
}

func TestNormalize_eosTransceiver_supplyVoltageAndRxCDRLOL(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, "eos-4.34.0F", "lab-arista", "transceiver.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d", decodeErrors)
	}
	var volt, lol *Observation
	for i := range obs {
		o := &obs[i]
		if o.Field == OpticSupplyVoltage {
			volt = o
		}
		if o.Field == OpticRxCDRLOL {
			lol = o
		}
	}
	if volt == nil || volt.Interface != "Ethernet1" || volt.Scope().Channel != -1 || volt.Scope().ByInterface || math.Abs(volt.Float-3.296799898147583) > 1e-6 {
		t.Fatalf("OpticSupplyVoltage = %+v, want Ethernet1 ch=-1 3.2968", volt)
	}
	if lol == nil || lol.Interface != "Ethernet1" || lol.Scope().Channel != 0 || lol.Scope().ByInterface || lol.Bool {
		t.Fatalf("OpticRxCDRLOL = %+v, want Ethernet1 ch=0 false", lol)
	}
}

func TestNormalize_evoTransceiver_supplyVoltageFECAndFaultCondition(t *testing.T) {
	obs, _, _, decodeErrors := normalizeAll(t, evo, "lab-evo", "transceiver.json")
	// Record 18 (FPC0:PIC1:PORT2:Xcvr0) emits -Infinity for module-level
	// input-power and output-power, which now clear cleanly without decode errors.
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d, want 0", decodeErrors)
	}
	byComp := map[string]map[Field]Observation{}
	for _, o := range obs {
		if o.Scope().Channel >= 0 {
			continue
		}
		if byComp[o.Interface] == nil {
			byComp[o.Interface] = map[Field]Observation{}
		}
		byComp[o.Interface][o.Field] = o
	}
	p0 := byComp["FPC0:PIC0:PORT0:Xcvr0"]
	if p0 == nil {
		t.Fatal("missing FPC0:PIC0:PORT0:Xcvr0")
	}
	if got := p0[OpticSupplyVoltage]; math.Abs(got.Float-3.26) > 1e-6 || got.Scope().Channel != -1 {
		t.Errorf("PORT0 OpticSupplyVoltage = %+v, want 3.26 ch=-1", got)
	}
	if got := p0[OpticFECMode]; got.Str != "FEC_DISABLED" || got.Scope().Channel != -1 {
		t.Errorf("PORT0 OpticFECMode = %+v, want FEC_DISABLED", got)
	}
	if got := p0[OpticFECStatus]; got.Str != "FEC_STATUS_LOCKED" || got.Scope().Channel != -1 {
		t.Errorf("PORT0 OpticFECStatus = %+v, want FEC_STATUS_LOCKED", got)
	}
	if got, ok := p0[OpticFECCorrectedBits]; !ok || got.Uint != 0 || got.Scope().Channel != -1 {
		t.Errorf("PORT0 OpticFECCorrectedBits = (%+v, ok=%v), want 0", got, ok)
	}
	if got, ok := p0[OpticFECUncorrectableBlocks]; !ok || got.Uint != 0 || got.Scope().Channel != -1 {
		t.Errorf("PORT0 OpticFECUncorrectableBlocks = (%+v, ok=%v), want 0", got, ok)
	}
	if got, ok := p0[OpticFaultCondition]; !ok || got.Bool || got.Scope().Channel != -1 {
		t.Errorf("PORT0 OpticFaultCondition = (%+v, ok=%v), want false", got, ok)
	}

	p12 := byComp["FPC0:PIC1:PORT2:Xcvr0"]
	if p12 == nil || !p12[OpticFaultCondition].Bool || p12[OpticFECStatus].Str != "FEC_STATUS_UNKNOWN" || math.Abs(p12[OpticSupplyVoltage].Float-3.28) > 1e-6 {
		t.Fatalf("PORT2 (PIC1) = %+v, want fault_condition=true, FEC_STATUS_UNKNOWN, 3.28V", p12)
	}

	// Verify OpenConfig module prefix stripping on fec-mode and fec-status.
	prefixed := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "state", "fec-mode"), Val: gnmitest.Str("openconfig-platform-types:FEC_RS528")},
			{Path: gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "state", "fec-status"), Val: gnmitest.Str("openconfig-platform-types:FEC_STATUS_LOCKED")},
		},
	}}}
	pr := Normalize("leaf01", prefixed, recv)
	if pr.DecodeErrors != 0 || len(pr.Observations) != 2 || pr.Observations[0].Str != "FEC_RS528" || pr.Observations[1].Str != "FEC_STATUS_LOCKED" {
		t.Fatalf("prefixed FEC = %+v", pr)
	}
}

func TestNormalize_optics_junosNativeTemperatureAndLaneFEC(t *testing.T) {
	modPath := func(iface, leaf string) *gnmipb.Path {
		return gnmitest.Path("interfaces", "interface[name="+iface+"]", "optics", leaf)
	}
	lanePath := func(iface, lane, leaf string) *gnmipb.Path {
		return gnmitest.Path("interfaces", "interface[name="+iface+"]", "optics", "lanediags", "lane[lane_number="+lane+"]", leaf)
	}
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 30,
		Update: []*gnmipb.Update{
			// MX204 sends floatVal, EVO sends doubleVal for module_temp.
			{Path: modPath("et-0/0/1", "module_temp"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_FloatVal{FloatVal: 40.5}}}, //nolint:staticcheck // devices still send it
			{Path: modPath("et-0/0/2", "module_temp"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: 31.1}}},
			{Path: lanePath("et-0/0/2", "0", "media_fec_corr_bits"), Val: gnmitest.Uint(42)},
			{Path: lanePath("et-0/0/2", "0", "media_fec_uncorr_blocks"), Val: gnmitest.Uint(3)},
			{Path: lanePath("et-0/0/2", "1", "media_fec_corr_bits"), Val: gnmitest.Uint(7)},
			{Path: lanePath("et-0/0/2", "1", "media_fec_uncorr_blocks"), Val: gnmitest.Uint(0)},
			// Non-numeric lane_number stays unmapped safely.
			{Path: lanePath("et-0/0/2", "bad", "media_fec_corr_bits"), Val: gnmitest.Uint(1)},
		},
	}}}
	r := Normalize("lab-ptx10k-1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 1 || len(r.Observations) != 6 {
		t.Fatalf("got obs=%d unmapped=%d decodeErr=%d", len(r.Observations), r.Unmapped, r.DecodeErrors)
	}
	type key struct {
		iface string
		ch    int
		f     Field
	}
	got := map[key]Observation{}
	for _, o := range r.Observations {
		sc := o.Scope()
		if o.Domain != DomainOptics || !sc.ByInterface {
			t.Fatalf("unexpected observation %+v", o)
		}
		got[key{o.Interface, sc.Channel, o.Field}] = o
	}
	if got[key{"et-0/0/1", -1, OpticTemperatureC}].Float != 40.5 {
		t.Errorf("MX204 module_temp = %+v, want 40.5", got[key{"et-0/0/1", -1, OpticTemperatureC}])
	}
	if math.Abs(got[key{"et-0/0/2", -1, OpticTemperatureC}].Float-31.1) > 1e-6 {
		t.Errorf("EVO module_temp = %+v, want 31.1", got[key{"et-0/0/2", -1, OpticTemperatureC}])
	}
	if got[key{"et-0/0/2", 0, OpticLaneFECCorrectedBits}].Uint != 42 ||
		got[key{"et-0/0/2", 0, OpticLaneFECUncorrectableBlocks}].Uint != 3 ||
		got[key{"et-0/0/2", 1, OpticLaneFECCorrectedBits}].Uint != 7 ||
		got[key{"et-0/0/2", 1, OpticLaneFECUncorrectableBlocks}].Uint != 0 {
		t.Fatalf("lane FEC = %+v", got)
	}
}

func TestNormalize_OpticalPowerNonFinite_ClearsWithoutDecodeError(t *testing.T) {
	tx := func(elems ...string) *gnmipb.Path {
		return gnmitest.Path(append([]string{"components", "component[name=Ethernet53]", "transceiver"}, elems...)...)
	}
	dbl := func(f float64) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: f}}
	}
	ietf := func(s string) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonIetfVal{JsonIetfVal: []byte(s)}}
	}

	// OpenConfig optical power non-finite values emit Delete=true with DecodeErrors=0.
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 100,
		Update: []*gnmipb.Update{
			{Path: tx("physical-channels", "channel[index=1]", "state", "input-power", "instant"), Val: dbl(math.Inf(-1))},
			{Path: tx("physical-channels", "channel[index=1]", "state", "output-power", "instant"), Val: ietf(`"-Infinity"`)},
			{Path: tx("physical-channels", "channel[index=1]", "state", "laser-bias-current", "instant"), Val: dbl(math.NaN())},
			{Path: tx("state", "input-power", "instant"), Val: gnmitest.Str("-Inf")},
		},
	}}}
	res := Normalize("leaf01", resp, recv)
	if res.DecodeErrors != 0 {
		t.Fatalf("DecodeErrors = %d, want 0 (res=%+v)", res.DecodeErrors, res)
	}
	if len(res.Observations) != 4 {
		t.Fatalf("observations = %d, want 4 (%+v)", len(res.Observations), res.Observations)
	}
	want := []struct {
		field Field
		ch    int
	}{
		{OpticRxPower, 1},
		{OpticTxPower, 1},
		{OpticBias, 1},
		{OpticRxPower, -1},
	}
	for i, w := range want {
		o := res.Observations[i]
		if !o.Delete || o.Field != w.field || o.Scope().Channel != w.ch {
			t.Errorf("obs[%d] = %+v (ch=%d), want Delete=true field=%s ch=%d", i, o, o.Scope().Channel, w.field, w.ch)
		}
	}

	// Malformed string on optical power still increments DecodeErrors.
	bad := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 101,
		Update: []*gnmipb.Update{
			{Path: tx("physical-channels", "channel[index=1]", "state", "input-power", "instant"), Val: gnmitest.Str("not-a-float")},
		},
	}}}
	if r := Normalize("leaf01", bad, recv); r.DecodeErrors != 1 || len(r.Observations) != 0 {
		t.Fatalf("malformed optical power: %+v, want DecodeErrors=1 and 0 obs", r)
	}

	// A float field that is not clearable still counts -Inf as a decode error.
	badTemp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 102,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("components", "component[name=CPU0]", "state", "temperature", "instant"), Val: dbl(math.Inf(-1))},
		},
	}}}
	if r := Normalize("leaf01", badTemp, recv); r.DecodeErrors != 1 || len(r.Observations) != 0 || r.FirstDecodeErr.Field != CompTempInstant {
		t.Fatalf("non-clearable -Inf: %+v, want DecodeErrors=1 on %s and 0 obs", r, CompTempInstant)
	}

	// Optical supply voltage -Inf clears the value without a decode error.
	darkVolt := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 103,
		Update: []*gnmipb.Update{
			{Path: tx("state", "supply-voltage", "instant"), Val: dbl(math.Inf(-1))},
		},
	}}}
	if r := Normalize("leaf01", darkVolt, recv); r.DecodeErrors != 0 || len(r.Observations) != 1 || r.Observations[0].Field != OpticSupplyVoltage || !r.Observations[0].Delete {
		t.Fatalf("supply voltage -Inf: %+v, want DecodeErrors=0 and one delete", r)
	}

	// IOS-XR hardware temp threshold NaN / -Inf skips cleanly without DecodeErrors.
	hwPfx := gnmitest.Path("environment", "oper", "temperatures", "location[location=0/RP0]", "sensor_attributes[sensor=0/RP0-CPU]")
	hwPfx.Origin = "Cisco-IOS-XR-sysadmin-fretta-envmon-ui"
	hwResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 200,
		Prefix:    hwPfx,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("minor-hi"), Val: dbl(math.NaN())},
			{Path: gnmitest.Path("major-hi"), Val: dbl(math.Inf(-1))},
			{Path: gnmitest.Path("critical-hi"), Val: gnmitest.Str("bad")},
		},
	}}}
	if hr := Normalize("xr1", hwResp, recv); hr.DecodeErrors != 1 || len(hr.Observations) != 0 {
		t.Fatalf("iosxr hardware non-finite: %+v, want DecodeErrors=1 (only 'bad') and 0 obs", hr)
	}

	// IOS-XR native optics lane power non-finite emits Delete=true with DecodeErrors=0.
	optPfx := gnmitest.Path("optics-oper", "optics-ports", "optics-port[name=Optics0/0/1/0]", "optics-info")
	optPfx.Origin = "Cisco-IOS-XR-controller-optics-oper"
	optResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 300,
		Prefix:    optPfx,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("lane-data", "lane-index"), Val: gnmitest.Uint(2)},
			{Path: gnmitest.Path("lane-data", "receive-power"), Val: dbl(math.Inf(-1))},
			{Path: gnmitest.Path("lane-data", "transmit-power"), Val: ietf(`"-Infinity"`)},
			{Path: gnmitest.Path("lane-data", "laser-bias-current-milli-amps"), Val: dbl(math.NaN())},
			{Path: gnmitest.Path("lane-data", "receive-power"), Val: gnmitest.Str("bad")},
		},
	}}}
	or := Normalize("xr1", optResp, recv)
	if or.DecodeErrors != 1 || len(or.Observations) != 3 {
		t.Fatalf("iosxr optics non-finite: DecodeErrors=%d obs=%+v, want DecodeErrors=1 and 3 deletes", or.DecodeErrors, or.Observations)
	}
	for i, f := range []Field{OpticRxPower, OpticTxPower, OpticBias} {
		o := or.Observations[i]
		if !o.Delete || o.Field != f || o.Scope().Channel != 2 {
			t.Errorf("iosxr opt obs[%d] = %+v (ch=%d), want Delete=true field=%s ch=2", i, o, o.Scope().Channel, f)
		}
	}
}

func TestNormalize_FirstDecodeErr_RecordsSanitizedDetailWithoutPayloadLeak(t *testing.T) {
	const secret = "SECRET_TOKEN_12345"
	optic := func(tv *gnmipb.TypedValue) *gnmipb.SubscribeResponse {
		return gnmitest.Update(1, gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "physical-channels", "channel[index=1]", "state", "input-power", "instant"), tv)
	}
	cases := []struct {
		name string
		resp *gnmipb.SubscribeResponse
		want DecodeErrorDetail
	}{
		{"string on float", gnmitest.Update(1, gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "thresholds", "threshold[severity=WARNING]", "state", "input-power-lower"), gnmitest.Str(secret)),
			DecodeErrorDetail{Field: OpticRxLowWarnThreshold, ValueType: "StringVal", Reason: "parse-float"}},
		{"negative counter", gnmitest.Update(1, gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters", "in-octets"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: -5}}),
			DecodeErrorDetail{Field: RxOctets, ValueType: "IntVal", Reason: "negative"}},
		{"nil bool", gnmitest.Update(1, gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "physical-channels", "channel[index=1]", "state", "rx-los"), nil),
			DecodeErrorDetail{Field: OpticRxLOS, ValueType: "nil", Reason: "type-mismatch"}},
		{"unsigned", gnmitest.Update(1, gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters", "in-octets"), gnmitest.Str(secret)),
			DecodeErrorDetail{Field: RxOctets, ValueType: "StringVal", Reason: "parse-uint"}},
		{"nil float", optic(nil), DecodeErrorDetail{Field: OpticRxPower, ValueType: "nil", Reason: "type-mismatch"}},
		{"parse bool", gnmitest.Update(1, gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "physical-channels", "channel[index=1]", "state", "rx-los"), gnmitest.Str(secret)),
			DecodeErrorDetail{Field: OpticRxLOS, ValueType: "StringVal", Reason: "parse-bool"}},
		{"json container", gnmitest.Update(1, gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "description"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonIetfVal{JsonIetfVal: []byte(`{"k":"` + secret + `"}`)}}),
			DecodeErrorDetail{Field: Description, ValueType: "JsonIetfVal", Reason: "json-container"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := Normalize("d1", tc.resp, recv)
			if r.DecodeErrors != 1 || r.FirstDecodeErr != tc.want {
				t.Fatalf("DecodeErrors=%d FirstDecodeErr=%+v, want 1 %+v", r.DecodeErrors, r.FirstDecodeErr, tc.want)
			}
			if strings.Contains(fmt.Sprintf("%+v", r.FirstDecodeErr), secret) {
				t.Fatalf("payload leaked: %+v", r.FirstDecodeErr)
			}
		})
	}
}

func TestNormalize_FirstDecodeErr_KeepsOnlyFirstOfSeveral(t *testing.T) {
	var r Result
	recordDecodeError(&r, RxOctets, gnmitest.Str("x"), errors.New("boom"))
	recordDecodeError(&r, TxOctets, nil, nil)
	want := DecodeErrorDetail{Field: RxOctets, ValueType: "StringVal", Reason: "other"}
	if r.DecodeErrors != 2 || r.FirstDecodeErr != want {
		t.Fatalf("DecodeErrors=%d FirstDecodeErr=%+v, want 2 %+v", r.DecodeErrors, r.FirstDecodeErr, want)
	}
}

func TestNormalize_OpticThresholdsVoltageTemp_NonFiniteClearsWithoutDecodeError(t *testing.T) {
	tx := func(elems ...string) *gnmipb.Path {
		return gnmitest.Path(append([]string{"components", "component[name=Ethernet53]", "transceiver"}, elems...)...)
	}
	junos := func(leaf string) *gnmipb.Path {
		return gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "optics", leaf)
	}
	paths := []struct {
		path  *gnmipb.Path
		field Field
	}{
		{tx("thresholds", "threshold[severity=CRITICAL]", "state", "input-power-lower"), OpticRxLowAlarmThreshold},
		{tx("thresholds", "threshold[severity=CRITICAL]", "state", "output-power-upper"), OpticTxHighAlarmThreshold},
		{tx("state", "supply-voltage", "instant"), OpticSupplyVoltage},
		{junos("module_temp"), OpticTemperatureC},
		{junos("laser_rx_power_low_alarm_threshold_dbm"), OpticRxLowAlarmThreshold},
	}
	values := map[string]*gnmipb.TypedValue{}
	for _, v := range []float64{math.Inf(-1), math.Inf(1), math.NaN()} {
		text := strconv.FormatFloat(v, 'g', -1, 64)
		values["double "+text] = &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: v}}
		values["json_ietf "+text] = &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonIetfVal{JsonIetfVal: []byte(`"` + text + `"`)}}
	}
	for label, val := range values {
		for _, p := range paths {
			res := Normalize("leaf01", gnmitest.Update(1, p.path, val), recv)
			if res.DecodeErrors != 0 || len(res.Observations) != 1 {
				t.Fatalf("%s on %s: %+v, want DecodeErrors=0 and 1 obs", label, p.field, res)
			}
			if o := res.Observations[0]; o.Field != p.field || !o.Delete {
				t.Fatalf("%s on %s: obs = %+v, want Delete=true", label, p.field, o)
			}
		}
	}

	res := Normalize("leaf01", gnmitest.Update(1, paths[0].path, gnmitest.Str("not-a-float")), recv)
	if res.DecodeErrors != 1 || res.FirstDecodeErr.Field != OpticRxLowAlarmThreshold || len(res.Observations) != 0 {
		t.Fatalf("malformed threshold: %+v, want DecodeErrors=1 on %s", res, OpticRxLowAlarmThreshold)
	}
}
