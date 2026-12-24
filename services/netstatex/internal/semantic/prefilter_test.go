package semantic

import (
	"math"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"github.com/openconfig/gnmi/proto/gnmi_ext"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

// eosCounterLeaves is what EOS 4.34 puts in one state/counters sample:
// all 15 leaves are now modelled.
var eosCounterLeaves = []string{"in-broadcast-pkts", "in-discards", "in-errors", "in-fcs-errors", "in-multicast-pkts",
	"in-octets", "in-pkts", "in-unicast-pkts", "out-broadcast-pkts", "out-discards", "out-errors",
	"out-multicast-pkts", "out-octets", "out-pkts", "out-unicast-pkts"}

// ethSampleLeaves mixes the 2 modelled ethernet/state/counters pause leaves
// with 8 unmodelled ethernet MAC siblings exported by Junos/EVO.
var ethSampleLeaves = []string{
	"in-mac-pause-frames", "out-mac-pause-frames",
	"in-8021q-frames", "in-block-errors", "in-crc-errors", "in-fragment-frames",
	"in-jabber-frames", "in-mac-control-frames", "in-oversize-frames", "out-mac-control-frames",
}

func sample(prefix *gnmipb.Path, leaves ...string) *gnmipb.SubscribeResponse {
	n := &gnmipb.Notification{Timestamp: 7, Prefix: prefix}
	for i, l := range leaves {
		n.Update = append(n.Update, &gnmipb.Update{Path: gnmitest.Path(l), Val: gnmitest.Uint(uint64(100 + i))})
	}
	return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}
}

func wire(t testing.TB, m proto.Message) []byte {
	t.Helper()
	b, err := proto.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// filtered decodes msg the way the codec does: the rewritten bytes when
// something was dropped, msg itself otherwise.
func filtered(t testing.TB, msg []byte) (*gnmipb.SubscribeResponse, int) {
	t.Helper()
	out, dropped := DropUnmodelled(nil, msg)
	if dropped == 0 {
		out = msg
	}
	r := &gnmipb.SubscribeResponse{}
	if err := proto.Unmarshal(out, r); err != nil {
		t.Fatal(err)
	}
	return r, dropped
}

var countersPrefix = gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters")

// Every capture in testdata must normalize identically with and without the filter.
func TestDropUnmodelled_everyCapture_normalizesAsUnfiltered(t *testing.T) {
	files, _ := filepath.Glob(filepath.Join("..", "..", "testdata", "*", "*.json"))
	total := 0
	for _, f := range files {
		name := filepath.Base(f)
		if name == "capabilities.json" || strings.HasPrefix(name, "get-") {
			continue // the only files that are not SubscribeResponse arrays
		}
		for i, resp := range fixture(t, filepath.Base(filepath.Dir(f)), name) {
			want := Normalize("d", resp, recv)
			got, dropped := filtered(t, wire(t, resp))
			have := Normalize("d", got, recv)
			total += dropped
			if !reflect.DeepEqual(have.Observations, want.Observations) || have.Sync != want.Sync ||
				have.DecodeErrors != want.DecodeErrors || have.Unmapped+dropped != want.Unmapped {
				t.Fatalf("%s[%d]: filtered %+v (dropped %d), unfiltered %+v", f, i, have, dropped, want)
			}
		}
	}
	if total == 0 {
		t.Fatal("no capture exercised the filter")
	}
}

func TestDropUnmodelled_everyModelledCounterLeaf_isKept(t *testing.T) {
	for leaf := range counterLeaves {
		shapes := map[string]*gnmipb.SubscribeResponse{
			"leaf under a prefix":      sample(countersPrefix, leaf),
			"whole path in the update": gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", leaf), gnmitest.Uint(1)),
			"module-prefixed names": gnmitest.Update(7, gnmitest.Path("openconfig-interfaces:interfaces", "openconfig-interfaces:interface[name=Ethernet7]",
				"openconfig-interfaces:state", "openconfig-interfaces:counters", "openconfig-interfaces:"+leaf), gnmitest.Uint(1)),
		}
		for shape, resp := range shapes {
			if _, dropped := DropUnmodelled(nil, wire(t, resp)); dropped != 0 {
				t.Errorf("%s, %s: dropped", leaf, shape)
			}
		}
	}
}

func TestDropUnmodelled_eosCounterSample_keepsAllFifteenModelledLeaves(t *testing.T) {
	resp := sample(countersPrefix, eosCounterLeaves...)
	if _, dropped := DropUnmodelled(nil, wire(t, resp)); dropped != 0 {
		t.Fatalf("dropped %d, want 0 (all 15 EOS state/counters leaves are modelled)", dropped)
	}
}

func TestDropUnmodelled_ethCounterSample_dropsTheEightUnmodelledLeaves(t *testing.T) {
	ethPrefix := gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters")
	resp := sample(ethPrefix, ethSampleLeaves...)
	want := proto.Clone(resp).(*gnmipb.SubscribeResponse)
	want.GetUpdate().Update = slices.DeleteFunc(want.GetUpdate().Update, func(u *gnmipb.Update) bool {
		_, modelled := ethCounterLeaves[u.GetPath().GetElem()[0].GetName()]
		return !modelled
	})
	got, dropped := filtered(t, wire(t, resp))
	if dropped != 8 || !proto.Equal(got, want) {
		t.Fatalf("dropped %d, got %v; want 8 and %v", dropped, got, want)
	}
}

// The MX204 shape: every leaf of a per-queue notification is unmodelled. The
// timestamp, the prefix and the extension must survive untouched.
func TestDropUnmodelled_junosQueueStats_dropsEveryUpdateAndKeepsTheRest(t *testing.T) {
	resp := sample(gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "state", "counters", "out-queue[queue-number=3]"),
		"queued-pkts", "queued-bytes", "lp-red-drop-pkts", "hp-red-drop-pkts")
	resp.Extension = []*gnmi_ext.Extension{{Ext: &gnmi_ext.Extension_RegisteredExt{
		RegisteredExt: &gnmi_ext.RegisteredExtension{Id: 1, Msg: []byte("sensor")}}}}
	want := proto.Clone(resp).(*gnmipb.SubscribeResponse)
	want.GetUpdate().Update = nil
	got, dropped := filtered(t, wire(t, resp))
	if dropped != 4 || !proto.Equal(got, want) {
		t.Fatalf("dropped %d, got %v; want 4 and %v", dropped, got, want)
	}
}

func TestDropUnmodelled_messagesItCannotReason_areLeftAlone(t *testing.T) {
	droppable := wire(t, sample(countersPrefix, "in-unknown-protos"))
	notif := wire(t, sample(countersPrefix, "in-unknown-protos").GetUpdate())
	prefix := wire(t, countersPrefix)
	path := wire(t, gnmitest.Path("in-unknown-protos"))
	field := func(b []byte, num protowire.Number, v []byte) []byte {
		return protowire.AppendBytes(protowire.AppendTag(b, num, protowire.BytesType), v)
	}
	deep := []string{"interfaces", "interface[name=Ethernet7]", "state", "counters"}
	for len(deep) < 17 { // one element more than the scan follows
		deep = append(deep, "x")
	}
	for name, msg := range map[string][]byte{
		"sync response":       wire(t, gnmitest.Sync()),
		"empty":               nil,
		"garbage":             {0xff, 0xff, 0xff},
		"truncated":           droppable[:len(droppable)-3],
		"two update fields":   append(append([]byte{}, droppable...), droppable...),
		"update and sync":     append(append([]byte{}, droppable...), wire(t, gnmitest.Sync())...), // the later oneof member wins
		"two prefixes":        field(nil, 1, field(append([]byte{}, notif...), 2, prefix)),
		"two paths in update": field(nil, 1, field(field(nil, 2, prefix), 4, field(field(nil, 1, path), 1, path))),
		"path too deep":       wire(t, gnmitest.Update(7, gnmitest.Path(deep...), gnmitest.Uint(1))),
	} {
		if out, dropped := DropUnmodelled(nil, msg); dropped != 0 || len(out) != 0 {
			t.Errorf("%s: dropped %d, out %d bytes; want the message left alone", name, dropped, len(out))
		}
	}
}

func TestDropUnmodelled_bufferWithRoom_allocatesNothing(t *testing.T) {
	ethPrefix := gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters")
	msg := wire(t, sample(ethPrefix, ethSampleLeaves...))
	dst := make([]byte, 0, len(msg))
	if allocs := testing.AllocsPerRun(100, func() {
		if _, dropped := DropUnmodelled(dst, msg); dropped != 8 {
			t.Fatalf("dropped = %d, want 8", dropped)
		}
	}); allocs != 0 {
		t.Fatalf("%v allocations per call; want 0", allocs)
	}
}

// The point of the filter: decoding the filtered sample must cost clearly
// fewer allocations than decoding it whole.
func TestDropUnmodelled_ethCounterSample_cutsDecodeAllocations(t *testing.T) {
	ethPrefix := gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters")
	msg := wire(t, sample(ethPrefix, ethSampleLeaves...))
	out, dropped := DropUnmodelled(nil, msg)
	if dropped != 8 {
		t.Fatalf("dropped = %d, want 8", dropped)
	}
	decode := func(b []byte) float64 {
		return testing.AllocsPerRun(100, func() { _ = proto.Unmarshal(b, &gnmipb.SubscribeResponse{}) })
	}
	if whole, kept := decode(msg), decode(out); kept > 0.7*whole {
		t.Fatalf("%v allocations filtered, %v whole; want at most 70 %%", kept, whole)
	}
}

// For any bytes: no panic, and a message that decodes whole must decode
// filtered and normalize to the same thing. The seeds run as a unit test.
func FuzzDropUnmodelled(f *testing.F) {
	f.Add(wire(f, sample(countersPrefix, eosCounterLeaves...)))
	f.Add(wire(f, sample(countersPrefix, "in-octets", "in-unknown-protos", "last-read-time")))
	f.Add(wire(f, sample(gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters"), ethSampleLeaves...)))
	f.Add(wire(f, sample(gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "state", "counters", "out-queue[queue-number=3]"), "queued-pkts", "queued-bytes")))
	f.Add(wire(f, gnmitest.Sync()))
	f.Add(wire(f, gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-unicast-pkts"), gnmitest.Uint(1))))
	fwdPfx := gnmitest.Path("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=1]")
	fwdPfx.Origin = "eos_native"
	f.Add(wire(f, sample(fwdPfx, "vrfId", "name")))
	f.Add(wire(f, sample(gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP]",
		"bgp", "neighbors", "neighbor[neighbor-address=10.0.0.1]", "afi-safis", "afi-safi[afi-safi-name=IPV4_UNICAST]", "state", "prefixes"),
		"received", "received-pre-policy", "best-paths")))
	f.Add(wire(f, sample(gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=UC0]", "state"),
		"transmit-pkts", "queue-type", "name")))
	f.Add(wire(f, sample(gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "thresholds", "threshold[severity=CRITICAL]", "state"),
		"input-power-lower", "laser-bias-current-upper")))
	f.Add(wire(f, sample(gnmitest.Path("components", "component[name=LC0]", "integrated-circuit", "utilization", "resources", "resource[name=LPM]", "state"),
		"used", "free", "high-watermark")))
	f.Fuzz(func(t *testing.T, msg []byte) {
		out, dropped := DropUnmodelled(nil, msg)
		if dropped == 0 {
			if len(out) != 0 {
				t.Fatalf("nothing dropped but out has %d bytes", len(out))
			}
			return
		}
		whole := &gnmipb.SubscribeResponse{}
		if proto.Unmarshal(msg, whole) != nil {
			return // malformed inside a field the scan does not open: no promise
		}
		kept := &gnmipb.SubscribeResponse{}
		if err := proto.Unmarshal(out, kept); err != nil {
			t.Fatalf("the message decodes whole but not filtered: %v", err)
		}
		want, have := Normalize("d", whole, recv), Normalize("d", kept, recv)
		if !reflect.DeepEqual(have.Observations, want.Observations) || have.Sync != want.Sync ||
			have.DecodeErrors != want.DecodeErrors || have.Unmapped+dropped != want.Unmapped {
			t.Fatalf("filtered %+v (dropped %d), unfiltered %+v\nmsg %x", have, dropped, want, msg)
		}
	})
}

func assertCounterWireMatchesStandard(t testing.TB, label string, msg []byte, dst []Observation) (handled bool, prefiltered int) {
	t.Helper()
	got, pre, ok := DecodeCounterWireInto(dst, "d", msg, recv)
	if !ok {
		if len(got.Observations) != 0 || pre != 0 || got.Sync || got.Unmapped != 0 || got.DecodeErrors != 0 {
			t.Fatalf("%s: !handled returned non-zero state: res=%+v pre=%d", label, got, pre)
		}
		return false, 0
	}
	whole := &gnmipb.SubscribeResponse{}
	if err := proto.Unmarshal(msg, whole); err != nil {
		t.Fatalf("%s: DecodeCounterWireInto handled bytes that proto.Unmarshal rejected: %v", label, err)
	}
	out, dropped := DropUnmodelled(nil, msg)
	if dropped == 0 {
		out = msg
	}
	kept := &gnmipb.SubscribeResponse{}
	if err := proto.Unmarshal(out, kept); err != nil {
		t.Fatalf("%s: filtered bytes failed proto.Unmarshal: %v", label, err)
	}
	var wantDst, wholeDst []Observation
	if dst != nil {
		wantDst = make([]Observation, 0, cap(dst))
		wholeDst = make([]Observation, 0, cap(dst))
	}
	want := NormalizeInto(wantDst, "d", kept, recv)
	wantWhole := NormalizeInto(wholeDst, "d", whole, recv)
	if !reflect.DeepEqual(got.Observations, want.Observations) {
		t.Fatalf("%s: Observations mismatch\n got: %+v\nwant: %+v", label, got.Observations, want.Observations)
	}
	if !reflect.DeepEqual(got.Observations, wantWhole.Observations) {
		t.Fatalf("%s: Observations mismatch vs unfiltered\n got: %+v\nwant: %+v", label, got.Observations, wantWhole.Observations)
	}
	for i, o := range got.Observations {
		if o.Extra != nil {
			t.Fatalf("%s: obs[%d].Extra = %+v; want nil", label, i, o.Extra)
		}
	}
	if pre != dropped || got.Unmapped+pre != want.Unmapped+dropped || got.Unmapped+pre != wantWhole.Unmapped ||
		got.DecodeErrors != want.DecodeErrors || got.Sync != want.Sync {
		t.Fatalf("%s: metadata mismatch: fast=(unmapped=%d pre=%d errs=%d sync=%v) std=(unmapped=%d dropped=%d errs=%d sync=%v) wholeUnmapped=%d",
			label, got.Unmapped, pre, got.DecodeErrors, got.Sync,
			want.Unmapped, dropped, want.DecodeErrors, want.Sync, wantWhole.Unmapped)
	}
	return true, pre
}

func TestDecodeCounterWireInto_matchesStandardAcrossAllCaptures(t *testing.T) {
	// 1. Replay every capture file in testdata/*/*.json.
	files, _ := filepath.Glob(filepath.Join("..", "..", "testdata", "*", "*.json"))
	handledCaptures := 0
	handledByVendor := map[string]int{}
	totalPrefiltered := 0
	for _, f := range files {
		name := filepath.Base(f)
		if name == "capabilities.json" || strings.HasPrefix(name, "get-") {
			continue
		}
		vendorDir := filepath.Base(filepath.Dir(f))
		for i, resp := range fixture(t, vendorDir, name) {
			ok, pre := assertCounterWireMatchesStandard(t, f+"["+strings.TrimSpace(time.Duration(i).String())+"]", wire(t, resp), nil)
			if ok {
				handledCaptures++
				handledByVendor[vendorDir]++
				totalPrefiltered += pre
			}
		}
	}
	if handledCaptures == 0 || totalPrefiltered == 0 {
		t.Fatalf("captures exercised fast path %d times (prefiltered %d); want both > 0", handledCaptures, totalPrefiltered)
	}
	for _, dir := range []string{
		"eos-4.34.0F",
		"cisco-iosxr-25.2.2",
		"juniper-junos-23.4R2-S4.11",
		"juniper-junos-evo-24.4R2-S4.11",
		"juniper-junos-acx-23.4R2-S8.7",
	} {
		if handledByVendor[dir] == 0 {
			t.Errorf("vendor capture %s exercised fast path 0 times; want > 0", dir)
		}
	}

	// 2. Synthetic shapes that MUST be handled on the fast path and match standard 100%.
	prefix8, full8 := decodeEightFixtures()
	modPrefixed := gnmitest.Update(7, gnmitest.Path(
		"openconfig-interfaces:interfaces",
		"openconfig-interfaces:interface[name=Ethernet7]",
		"openconfig-interfaces:state",
		"openconfig-interfaces:counters",
		"openconfig-interfaces:in-octets",
	), gnmitest.Uint(42))
	intValSample := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 99,
		Prefix:    countersPrefix,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("in-octets"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: 0}}},
			{Path: gnmitest.Path("out-octets"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: math.MaxInt64}}},
			{Path: gnmitest.Path("in-pkts"), Val: gnmitest.Uint(0)},
			{Path: gnmitest.Path("out-pkts"), Val: gnmitest.Uint(math.MaxUint64)},
			{Path: gnmitest.Path("carrier-transitions"), Val: gnmitest.Uint(12)},
		},
	}}}
	zeroTS := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Prefix: countersPrefix,
		Update: []*gnmipb.Update{{Path: gnmitest.Path("in-octets"), Val: gnmitest.Uint(1)}},
	}}}
	negTS := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: -500,
		Prefix:    countersPrefix,
		Update:    []*gnmipb.Update{{Path: gnmitest.Path("in-octets"), Val: gnmitest.Uint(1)}},
	}}}
	split2 := sample(gnmitest.Path("interfaces", "interface[name=et-0/0/1]"))
	split2.GetUpdate().Update = []*gnmipb.Update{
		{Path: gnmitest.Path("state", "counters", "in-octets"), Val: gnmitest.Uint(10)},
		{Path: gnmitest.Path("state", "counters", "in-unicast-pkts"), Val: gnmitest.Uint(20)},
	}
	split5Modelled := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 7,
		Prefix:    gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-octets"),
		Update:    []*gnmipb.Update{{Val: gnmitest.Uint(77)}},
	}}}
	queueNoExt := sample(gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "state", "counters", "out-queue[queue-number=3]"),
		"queued-pkts", "queued-bytes", "lp-red-drop-pkts", "hp-red-drop-pkts")
	multiIfaceFull := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 7,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters", "in-octets"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("interfaces", "interface[name=Ethernet2]", "state", "counters", "out-octets"), Val: gnmitest.Uint(2)},
			{Path: gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters", "in-pkts"), Val: gnmitest.Uint(3)},
		},
	}}}
	withExt := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	withExt.Extension = []*gnmi_ext.Extension{{Ext: &gnmi_ext.Extension_RegisteredExt{
		RegisteredExt: &gnmi_ext.RegisteredExtension{Id: 1, Msg: []byte("sensor")}}}}
	withTwoExt := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	withTwoExt.Extension = []*gnmi_ext.Extension{
		{},
		{Ext: &gnmi_ext.Extension_RegisteredExt{RegisteredExt: &gnmi_ext.RegisteredExtension{Id: 1, Msg: []byte{0xff, 0x00, 0xfe}}}},
	}
	junosQueue := proto.Clone(queueNoExt).(*gnmipb.SubscribeResponse)
	junosQueue.Extension = withExt.Extension
	withOrigin := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	withOrigin.GetUpdate().Prefix.Origin = "openconfig"
	withUpdateOrigin := proto.Clone(full8).(*gnmipb.SubscribeResponse)
	withUpdateOrigin.GetUpdate().Update[0].Path.Origin = "openconfig"

	for name, resp := range map[string]*gnmipb.SubscribeResponse{
		"8-leaf prefix":             prefix8,
		"8-leaf full-path":          full8,
		"EOS15":                     sample(countersPrefix, eosCounterLeaves...),
		"module-prefixed":           modPrefixed,
		"int_val and boundary uint": intValSample,
		"zero timestamp":            zeroTS,
		"negative timestamp":        negTS,
		"prefix depth 2":            split2,
		"prefix depth 5 modelled":   split5Modelled,
		"queue without extension":   queueNoExt,
		"multi-interface full-path": multiIfaceFull,
		"registered extension":      withExt,
		"multiple + binary ext":     withTwoExt,
		"junos queue4 with ext":     junosQueue,
		"openconfig prefix origin":  withOrigin,
		"openconfig update origin":  withUpdateOrigin,
	} {
		msg := wire(t, resp)
		if ok, _ := assertCounterWireMatchesStandard(t, name, msg, nil); !ok {
			t.Errorf("%s: handled = false; want true", name)
		}
		dirtyDst := make([]Observation, 16)
		for i := range dirtyDst {
			dirtyDst[i] = Observation{
				Domain:      DomainLLDP,
				Device:      "stale-dev",
				Interface:   "stale-if",
				NeighborKey: "stale-nbr",
				Field:       Description,
				Str:         "stale",
				Strs:        []string{"stale"},
				Extra:       &Scope{Key: "stale", Channel: 9},
				Uint:        999,
				Float:       1.25,
				Bool:        true,
				Delete:      true,
			}
		}
		if ok, _ := assertCounterWireMatchesStandard(t, name+" (reused dst)", msg, dirtyDst); !ok {
			t.Errorf("%s (reused dst): handled = false; want true", name)
		}
	}

	// 3. Synthetic & raw-wire shapes that MUST fall back (handled == false).
	fieldBytes := func(b []byte, num protowire.Number, v []byte) []byte {
		return protowire.AppendBytes(protowire.AppendTag(b, num, protowire.BytesType), v)
	}
	fieldVarint := func(b []byte, num protowire.Number, v uint64) []byte {
		return protowire.AppendVarint(protowire.AppendTag(b, num, protowire.VarintType), v)
	}
	validResp := wire(t, sample(countersPrefix, "in-octets"))
	validNotif := wire(t, sample(countersPrefix, "in-octets").GetUpdate())
	validPrefix := wire(t, countersPrefix)
	validPath := wire(t, gnmitest.Path("in-octets"))
	validVal := wire(t, gnmitest.Uint(1))

	withDepthExt := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	withDepthExt.Extension = []*gnmi_ext.Extension{{Ext: &gnmi_ext.Extension_Depth{
		Depth: &gnmi_ext.Depth{Level: 1}}}}

	withClaimedOrigin := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	withClaimedOrigin.GetUpdate().Prefix.Origin = "Cisco-IOS-XR-controller-optics-oper"

	withTarget := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	withTarget.GetUpdate().Prefix.Target = "r1"

	withDelete := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	withDelete.GetUpdate().Delete = []*gnmipb.Path{gnmitest.Path("in-octets")}

	withAtomic := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	withAtomic.GetUpdate().Atomic = true

	withDuplicates := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	withDuplicates.GetUpdate().Update[0].Duplicates = 1

	// Deprecated protobuf fields encoded via protowire (Path.element=1, Update.value=2,
	// SubscribeResponse.error=4, TypedValue.float_val=6 fixed32).
	withDeprecatedElementMsg := fieldBytes(nil, 1, fieldBytes(
		fieldBytes(nil, 2, fieldBytes(append([]byte{}, validPrefix...), 1, []byte("interfaces"))),
		4, fieldBytes(fieldBytes(nil, 1, validPath), 3, validVal)))
	withDeprecatedValueMsg := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix),
		4, fieldBytes(fieldBytes(nil, 1, validPath), 2, fieldBytes(nil, 1, []byte("1")))))
	errorRespMsg := fieldBytes(nil, 4, fieldBytes(nil, 2, []byte("boom")))
	floatValBytes := protowire.AppendFixed32(protowire.AppendTag(nil, 6, protowire.Fixed32Type), math.Float32bits(1.5))
	floatValMsg := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix),
		4, fieldBytes(fieldBytes(nil, 1, validPath), 3, floatValBytes)))

	mixedNonCounter := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	mixedNonCounter.GetUpdate().Prefix = gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state")
	mixedNonCounter.GetUpdate().Update = []*gnmipb.Update{
		{Path: gnmitest.Path("counters", "in-octets"), Val: gnmitest.Uint(1)},
		{Path: gnmitest.Path("oper-status"), Val: gnmitest.Str("UP")},
	}

	extraKeyPath := gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-octets")
	extraKeyPath.Elem[1].Key["extra"] = "bad"

	emptyNameKeyPath := gnmitest.Path("interfaces", "interface", "state", "counters", "in-octets")
	emptyNameKeyPath.Elem[1].Key = map[string]string{"name": ""}

	wrongKeyPath := gnmitest.Path("interfaces", "interface[id=Ethernet7]", "state", "counters", "in-octets")
	noKeyPath := gnmitest.Path("interfaces", "interface", "state", "counters", "in-octets")

	leafWithKeyPath := gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-octets")
	leafWithKeyPath.Elem[4].Key = map[string]string{"k": "v"}

	deep := []string{"interfaces", "interface[name=Ethernet7]", "state", "counters"}
	for len(deep) < 17 {
		deep = append(deep, "x")
	}

	// Build raw wire cases with repeated singular fields, duplicate map keys, invalid UTF-8, and unknown tags.
	dupNameMapEntry := fieldBytes(fieldBytes(nil, 1, []byte("name")), 2, []byte("Ethernet7"))
	dupIfaceElem := fieldBytes(fieldBytes(fieldBytes(nil, 1, []byte("interface")), 2, dupNameMapEntry), 2, dupNameMapEntry)
	dupIfacePrefix := fieldBytes(fieldBytes(fieldBytes(fieldBytes(nil,
		3, fieldBytes(nil, 1, []byte("interfaces"))),
		3, dupIfaceElem),
		3, fieldBytes(nil, 1, []byte("state"))),
		3, fieldBytes(nil, 1, []byte("counters")))
	dupIfaceKeyMsg := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, dupIfacePrefix), 4, fieldBytes(fieldBytes(nil, 1, validPath), 3, validVal)))

	invalidUTF8MapEntry := fieldBytes(fieldBytes(nil, 1, []byte("name")), 2, []byte{0xff, 0xfe})
	invalidUTF8IfaceElem := fieldBytes(fieldBytes(nil, 1, []byte("interface")), 2, invalidUTF8MapEntry)
	invalidUTF8Prefix := fieldBytes(fieldBytes(fieldBytes(fieldBytes(nil,
		3, fieldBytes(nil, 1, []byte("interfaces"))),
		3, invalidUTF8IfaceElem),
		3, fieldBytes(nil, 1, []byte("state"))),
		3, fieldBytes(nil, 1, []byte("counters")))
	invalidUTF8KeyMsg := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, invalidUTF8Prefix), 4, fieldBytes(fieldBytes(nil, 1, validPath), 3, validVal)))

	invalidUTF8ModLeaf := fieldBytes(nil, 3, fieldBytes(nil, 1, []byte{0xff, ':', 'i', 'n', '-', 'o', 'c', 't', 'e', 't', 's'}))
	invalidUTF8ModMsg := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix), 4, fieldBytes(fieldBytes(nil, 1, invalidUTF8ModLeaf), 3, validVal)))

	dupTypedValue := fieldVarint(fieldVarint(nil, 3, 1), 2, 2)
	dupTypedValueMsg := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix), 4, fieldBytes(fieldBytes(nil, 1, validPath), 3, dupTypedValue)))

	dupPathElemName := fieldBytes(nil, 3, fieldBytes(fieldBytes(nil, 1, []byte("in-pkts")), 1, []byte("in-octets")))
	dupPathElemNameMsg := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix), 4, fieldBytes(fieldBytes(nil, 1, dupPathElemName), 3, validVal)))

	tsAfterUpdate := fieldBytes(nil, 1, fieldVarint(fieldBytes(fieldBytes(nil, 2, validPrefix), 4, fieldBytes(fieldBytes(nil, 1, validPath), 3, validVal)), 1, 7))
	twoTS := fieldBytes(nil, 1, fieldVarint(append([]byte{}, validNotif...), 1, 9))
	twoUpdates := append(append([]byte{}, validResp...), validResp...)
	updateAndSync := append(append([]byte{}, validResp...), wire(t, gnmitest.Sync())...)
	twoPrefixes := fieldBytes(nil, 1, fieldBytes(append([]byte{}, validNotif...), 2, validPrefix))
	twoPaths := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix), 4, fieldBytes(fieldBytes(fieldBytes(nil, 1, validPath), 1, validPath), 3, validVal)))
	twoVals := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix), 4, fieldBytes(fieldBytes(fieldBytes(nil, 1, validPath), 3, validVal), 3, validVal)))
	unknownRespTag := fieldVarint(append([]byte{}, validResp...), 99, 1)
	unknownNotifTag := fieldBytes(nil, 1, fieldVarint(append([]byte{}, validNotif...), 99, 1))
	unknownUpdateTag := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix), 4, fieldVarint(fieldBytes(fieldBytes(nil, 1, validPath), 3, validVal), 99, 1)))
	unknownValTag := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix), 4, fieldBytes(fieldBytes(nil, 1, validPath), 3, fieldVarint(nil, 99, 1))))

	// Malformed wire-level edge cases inside Notification, Path, PathElem, MapEntry, Update, and TypedValue.
	badNotifTag := fieldBytes(nil, 1, []byte{0xff, 0xff})
	badNotifTSVarint := fieldBytes(nil, 1, []byte{0x08, 0xff, 0xff})
	badNotifPrefixLen := fieldBytes(nil, 1, []byte{0x12, 0x05, 0x01})
	badNotifUpdateType := fieldBytes(nil, 1, fieldVarint(nil, 4, 1))
	badNotifUpdateLen := fieldBytes(nil, 1, []byte{0x22, 0x05, 0x01})
	badPathElemLen := fieldBytes(nil, 1, fieldBytes(nil, 2, []byte{0x1a, 0x05, 0x01}))
	badPathElemFieldTag := fieldBytes(nil, 1, fieldBytes(nil, 2, fieldBytes(nil, 3, []byte{0xff, 0xff})))
	badPathElemFieldLen := fieldBytes(nil, 1, fieldBytes(nil, 2, fieldBytes(nil, 3, []byte{0x0a, 0x05, 0x01})))
	unknownPathElemTag := fieldBytes(nil, 1, fieldBytes(nil, 2, fieldBytes(nil, 3, fieldBytes(nil, 9, []byte("x")))))
	keyOnRootElem := fieldBytes(nil, 1, fieldBytes(nil, 2, fieldBytes(nil, 3, fieldBytes(fieldBytes(nil, 1, []byte("interfaces")), 2, dupNameMapEntry))))
	badMapEntryOnQueue := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix), 4,
		fieldBytes(fieldBytes(nil, 1, fieldBytes(nil, 3, fieldBytes(fieldBytes(nil, 1, []byte("out-queue")), 2, []byte{0xff, 0xff}))), 3, validVal)))
	badMapEntryTag := fieldBytes(nil, 1, fieldBytes(nil, 2, fieldBytes(fieldBytes(nil, 3, fieldBytes(nil, 1, []byte("interfaces"))),
		3, fieldBytes(fieldBytes(nil, 1, []byte("interface")), 2, []byte{0xff, 0xff}))))
	badMapEntryLen := fieldBytes(nil, 1, fieldBytes(nil, 2, fieldBytes(fieldBytes(nil, 3, fieldBytes(nil, 1, []byte("interfaces"))),
		3, fieldBytes(fieldBytes(nil, 1, []byte("interface")), 2, []byte{0x0a, 0x05, 0x01}))))
	dupMapEntryKey := fieldBytes(nil, 1, fieldBytes(nil, 2, fieldBytes(fieldBytes(nil, 3, fieldBytes(nil, 1, []byte("interfaces"))),
		3, fieldBytes(fieldBytes(nil, 1, []byte("interface")), 2, fieldBytes(fieldBytes(nil, 1, []byte("name")), 1, []byte("name"))))))
	unknownMapEntryTag := fieldBytes(nil, 1, fieldBytes(nil, 2, fieldBytes(fieldBytes(nil, 3, fieldBytes(nil, 1, []byte("interfaces"))),
		3, fieldBytes(fieldBytes(nil, 1, []byte("interface")), 2, fieldBytes(nil, 9, []byte("x"))))))
	badUpdateBytesLen := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix), 4, []byte{0x0a, 0x05, 0x01}))
	badTypedValVarint := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, validPrefix), 4, fieldBytes(fieldBytes(nil, 1, validPath), 3, []byte{0x18, 0xff, 0xff})))

	// Extension & origin strict-fallback edge cases.
	validRegExt := fieldBytes(fieldVarint(nil, 1, 1), 2, []byte("sensor"))
	dupRegExt := fieldBytes(append([]byte{}, validResp...), 5, fieldBytes(fieldBytes(nil, 1, validRegExt), 1, validRegExt))
	badExtTag := fieldBytes(append([]byte{}, validResp...), 5, []byte{0xff, 0xff})
	badExtRegLen := fieldBytes(append([]byte{}, validResp...), 5, []byte{0x0a, 0x05, 0x01})
	badRegTag := fieldBytes(append([]byte{}, validResp...), 5, fieldBytes(nil, 1, []byte{0xff, 0xff}))
	badRegIDType := fieldBytes(append([]byte{}, validResp...), 5, fieldBytes(nil, 1, fieldBytes(nil, 1, []byte("x"))))
	badRegIDVarint := fieldBytes(append([]byte{}, validResp...), 5, fieldBytes(nil, 1, []byte{0x08, 0xff, 0xff}))
	dupRegID := fieldBytes(append([]byte{}, validResp...), 5, fieldBytes(nil, 1, fieldVarint(fieldVarint(nil, 1, 1), 1, 2)))
	badRegMsgType := fieldBytes(append([]byte{}, validResp...), 5, fieldBytes(nil, 1, fieldVarint(nil, 2, 1)))
	badRegMsgLen := fieldBytes(append([]byte{}, validResp...), 5, fieldBytes(nil, 1, []byte{0x12, 0x05, 0x01}))
	dupRegMsg := fieldBytes(append([]byte{}, validResp...), 5, fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, []byte("a")), 2, []byte("b"))))
	unknownRegTag := fieldBytes(append([]byte{}, validResp...), 5, fieldBytes(nil, 1, fieldVarint(nil, 9, 1)))
	badExtWireType := fieldVarint(append([]byte{}, validResp...), 5, 1)
	invalidUTF8PrefixOrigin := fieldBytes(nil, 1, fieldBytes(
		fieldBytes(nil, 2, fieldBytes(append([]byte{}, validPrefix...), 2, []byte{0xff, 0xfe})),
		4, fieldBytes(fieldBytes(nil, 1, validPath), 3, validVal)))
	invalidUTF8UpdateOrigin := fieldBytes(nil, 1, fieldBytes(
		fieldBytes(nil, 2, validPrefix),
		4, fieldBytes(fieldBytes(nil, 1, fieldBytes(append([]byte{}, validPath...), 2, []byte{0xff, 0xfe})), 3, validVal)))
	dupOriginPrefix := fieldBytes(nil, 1, fieldBytes(
		fieldBytes(nil, 2, fieldBytes(fieldBytes(append([]byte{}, validPrefix...), 2, []byte("openconfig")), 2, []byte("openconfig"))),
		4, fieldBytes(fieldBytes(nil, 1, validPath), 3, validVal)))

	fallbackCases := map[string][]byte{
		"empty":                  nil,
		"garbage":                {0xff, 0xff, 0xff},
		"truncated":              validResp[:len(validResp)-3],
		"sync response":          wire(t, gnmitest.Sync()),
		"error response":         errorRespMsg,
		"empty notification":     wire(t, &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{Timestamp: 7}}}),
		"depth extension":        wire(t, withDepthExt),
		"dup registered_ext":     dupRegExt,
		"bad ext wire type":      badExtWireType,
		"bad ext tag":            badExtTag,
		"bad ext reg len":        badExtRegLen,
		"bad reg tag":            badRegTag,
		"bad reg id type":        badRegIDType,
		"bad reg id varint":      badRegIDVarint,
		"dup reg id":             dupRegID,
		"bad reg msg type":       badRegMsgType,
		"bad reg msg len":        badRegMsgLen,
		"dup reg msg":            dupRegMsg,
		"unknown reg tag":        unknownRegTag,
		"claimed prefix origin":  wire(t, withClaimedOrigin),
		"invalid utf8 pfx orig":  invalidUTF8PrefixOrigin,
		"invalid utf8 upd orig":  invalidUTF8UpdateOrigin,
		"duplicate origin":       dupOriginPrefix,
		"non-empty target":       wire(t, withTarget),
		"deprecated element":     withDeprecatedElementMsg,
		"with delete":            wire(t, withDelete),
		"with atomic":            wire(t, withAtomic),
		"with duplicates":        wire(t, withDuplicates),
		"deprecated Update.Val":  withDeprecatedValueMsg,
		"nil Update.Val":         wire(t, &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{Timestamp: 7, Prefix: countersPrefix, Update: []*gnmipb.Update{{Path: gnmitest.Path("in-octets")}}}}}),
		"empty TypedValue":       wire(t, gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-octets"), &gnmipb.TypedValue{})),
		"negative int_val":       wire(t, gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-octets"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: -1}})),
		"string_val":             wire(t, gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-octets"), gnmitest.Str("123"))),
		"json_val":               wire(t, gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-octets"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte("123")}})),
		"json_ietf_val":          wire(t, gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-octets"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonIetfVal{JsonIetfVal: []byte(`"123"`)}})),
		"float_val":              floatValMsg,
		"double_val":             wire(t, gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-octets"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: 1.5}})),
		"bool_val":               wire(t, gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-octets"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}})),
		"non-counter oper":       wire(t, gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "oper-status"), gnmitest.Str("UP"))),
		"mixed counter+non":      wire(t, mixedNonCounter),
		"container only (len 4)": wire(t, gnmitest.Update(7, countersPrefix, gnmitest.Uint(1))),
		"extra interface key":    wire(t, gnmitest.Update(7, extraKeyPath, gnmitest.Uint(1))),
		"empty interface name":   wire(t, gnmitest.Update(7, emptyNameKeyPath, gnmitest.Uint(1))),
		"wrong interface key":    wire(t, gnmitest.Update(7, wrongKeyPath, gnmitest.Uint(1))),
		"missing interface key":  wire(t, gnmitest.Update(7, noKeyPath, gnmitest.Uint(1))),
		"leaf with key":          wire(t, gnmitest.Update(7, leafWithKeyPath, gnmitest.Uint(1))),
		"path too deep":          wire(t, gnmitest.Update(7, gnmitest.Path(deep...), gnmitest.Uint(1))),
		"dup interface key":      dupIfaceKeyMsg,
		"invalid utf8 key":       invalidUTF8KeyMsg,
		"invalid utf8 mod pfx":   invalidUTF8ModMsg,
		"dup TypedValue oneof":   dupTypedValueMsg,
		"dup PathElem.name":      dupPathElemNameMsg,
		"timestamp after update": tsAfterUpdate,
		"two timestamps":         twoTS,
		"two update fields":      twoUpdates,
		"update and sync":        updateAndSync,
		"two prefixes":           twoPrefixes,
		"two paths in update":    twoPaths,
		"two vals in update":     twoVals,
		"unknown resp tag":       unknownRespTag,
		"unknown notif tag":      unknownNotifTag,
		"unknown update tag":     unknownUpdateTag,
		"unknown val tag":        unknownValTag,
		"bad notif tag":          badNotifTag,
		"bad notif ts varint":    badNotifTSVarint,
		"bad notif prefix len":   badNotifPrefixLen,
		"bad notif update type":  badNotifUpdateType,
		"bad notif update len":   badNotifUpdateLen,
		"bad path elem len":      badPathElemLen,
		"bad path elem tag":      badPathElemFieldTag,
		"bad path elem fieldlen": badPathElemFieldLen,
		"unknown path elem tag":  unknownPathElemTag,
		"key on root elem":       keyOnRootElem,
		"bad map entry on queue": badMapEntryOnQueue,
		"bad map entry tag":      badMapEntryTag,
		"bad map entry len":      badMapEntryLen,
		"dup map entry key":      dupMapEntryKey,
		"unknown map entry tag":  unknownMapEntryTag,
		"bad update bytes len":   badUpdateBytesLen,
		"bad typed val varint":   badTypedValVarint,
	}
	for name, msg := range fallbackCases {
		if ok, _ := assertCounterWireMatchesStandard(t, name, msg, nil); ok {
			t.Errorf("%s: handled = true; want false (strict fallback)", name)
		}
	}

	// Partial-write fallback (update 0 is a valid counter leaf, update 1 is non-counter)
	// must zero every slot written into a pre-allocated dst before returning !handled.
	partialBuf := make([]Observation, 1, 16)
	partialBuf[0] = Observation{Device: "stale", Str: "stale", Extra: &Scope{Key: "stale"}, Delete: true}
	gotPartial, prePartial, handledPartial := DecodeCounterWireInto(partialBuf[:0], "d", wire(t, mixedNonCounter), recv)
	if handledPartial || len(gotPartial.Observations) != 0 || prePartial != 0 {
		t.Fatalf("mixedNonCounter with pre-allocated dst: handled=%v res=%+v pre=%d; want false, zero", handledPartial, gotPartial, prePartial)
	}
	for i, slot := range partialBuf[:cap(partialBuf)] {
		if !reflect.DeepEqual(slot, Observation{}) {
			t.Fatalf("partial-write fallback left non-zero slot %d in dst backing array: %+v", i, slot)
		}
	}

	// Custom rootNormalizers["interfaces"] must force strict fallback.
	rootNormalizers["interfaces"] = func(Observation, *gnmipb.Notification) (Result, bool) { return Result{}, false }
	defer delete(rootNormalizers, "interfaces")
	if _, _, ok := DecodeCounterWireInto(nil, "d", wire(t, prefix8), recv); ok {
		t.Fatal("DecodeCounterWireInto handled notification despite custom rootNormalizers[\"interfaces\"]")
	}
}

func TestDropUnmodelled_keepsExtendedCounters(t *testing.T) {
	allStateModelled := []string{
		"in-octets", "out-octets", "in-pkts", "out-pkts",
		"in-errors", "out-errors", "in-discards", "out-discards",
		"carrier-transitions",
		"in-fcs-errors", "in-unicast-pkts", "out-unicast-pkts",
		"in-multicast-pkts", "out-multicast-pkts", "in-broadcast-pkts", "out-broadcast-pkts",
		"in-pause-pkts", "out-pause-pkts",
	}
	for _, leaf := range allStateModelled {
		for shape, resp := range map[string]*gnmipb.SubscribeResponse{
			"prefix":          sample(countersPrefix, leaf),
			"full-path":       gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", leaf), gnmitest.Uint(1)),
			"module-prefixed": gnmitest.Update(7, gnmitest.Path("openconfig-interfaces:interfaces", "openconfig-interfaces:interface[name=Ethernet7]", "openconfig-interfaces:state", "openconfig-interfaces:counters", "openconfig-interfaces:"+leaf), gnmitest.Uint(1)),
		} {
			if _, dropped := DropUnmodelled(nil, wire(t, resp)); dropped != 0 {
				t.Errorf("state/counters/%s (%s): dropped %d, want 0", leaf, shape, dropped)
			}
		}
	}

	ethCountersPrefix := gnmitest.Path("interfaces", "interface[name=et-0/0/0]", "ethernet", "state", "counters")
	for _, leaf := range []string{"in-mac-pause-frames", "out-mac-pause-frames"} {
		for shape, resp := range map[string]*gnmipb.SubscribeResponse{
			"eth-counters prefix": sample(ethCountersPrefix, leaf),
			"eth-state prefix": {Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
				Timestamp: 7,
				Prefix:    gnmitest.Path("interfaces", "interface[name=et-0/0/0]", "ethernet", "state"),
				Update:    []*gnmipb.Update{{Path: gnmitest.Path("counters", leaf), Val: gnmitest.Uint(1)}},
			}}},
			"iface prefix": {Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
				Timestamp: 7,
				Prefix:    gnmitest.Path("interfaces", "interface[name=et-0/0/0]"),
				Update:    []*gnmipb.Update{{Path: gnmitest.Path("ethernet", "state", "counters", leaf), Val: gnmitest.Uint(1)}},
			}}},
			"full-path":       gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=et-0/0/0]", "ethernet", "state", "counters", leaf), gnmitest.Uint(1)),
			"module-prefixed": gnmitest.Update(7, gnmitest.Path("openconfig-interfaces:interfaces", "openconfig-interfaces:interface[name=et-0/0/0]", "openconfig-if-ethernet:ethernet", "openconfig-if-ethernet:state", "openconfig-if-ethernet:counters", "openconfig-if-ethernet:"+leaf), gnmitest.Uint(1)),
		} {
			if _, dropped := DropUnmodelled(nil, wire(t, resp)); dropped != 0 {
				t.Errorf("ethernet/state/counters/%s (%s): dropped %d, want 0", leaf, shape, dropped)
			}
		}
	}

	// Mixed notification under interface prefix: keeps modelled state/counters + eth pause + port-speed;
	// drops unmodelled siblings under both state/counters and ethernet/state/counters.
	mixed := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 7,
		Prefix:    gnmitest.Path("interfaces", "interface[name=et-0/0/0]"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("state", "counters", "in-fcs-errors"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("state", "counters", "in-unknown-protos"), Val: gnmitest.Uint(2)},
			{Path: gnmitest.Path("state", "counters", "out-queue[queue-number=3]", "queued-pkts"), Val: gnmitest.Uint(3)},
			{Path: gnmitest.Path("ethernet", "state", "port-speed"), Val: gnmitest.Str("SPEED_100GB")},
			{Path: gnmitest.Path("ethernet", "state", "counters", "in-mac-pause-frames"), Val: gnmitest.Uint(4)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "out-mac-pause-frames"), Val: gnmitest.Uint(5)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "in-crc-errors"), Val: gnmitest.Uint(6)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "in-8021q-frames"), Val: gnmitest.Uint(7)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "in-distribution", "in-frames-64-octets"), Val: gnmitest.Uint(8)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "jnx-pfc-statistics", "in-mac-pause-frames"), Val: gnmitest.Uint(9)},
		},
	}}}
	got, dropped := filtered(t, wire(t, mixed))
	if dropped != 6 {
		t.Fatalf("mixed notification dropped = %d, want 6", dropped)
	}
	wantNorm := Normalize("d", mixed, recv)
	gotNorm := Normalize("d", got, recv)
	if !reflect.DeepEqual(gotNorm.Observations, wantNorm.Observations) || gotNorm.Unmapped+dropped != wantNorm.Unmapped {
		t.Fatalf("filtered normalize mismatch: got %+v (dropped=%d), want %+v", gotNorm, dropped, wantNorm)
	}
}

func TestDecodeCounterWireInto_extendedAndEthPause_equivalence(t *testing.T) {
	allState18 := []string{
		"in-octets", "out-octets", "in-pkts", "out-pkts",
		"in-errors", "out-errors", "in-discards", "out-discards",
		"carrier-transitions",
		"in-fcs-errors", "in-unicast-pkts", "out-unicast-pkts",
		"in-multicast-pkts", "out-multicast-pkts", "in-broadcast-pkts", "out-broadcast-pkts",
		"in-pause-pkts", "out-pause-pkts",
	}
	ethCountersPrefix := gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters")

	statePrefixed := sample(countersPrefix, allState18...)
	stateFull := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{Timestamp: 7}}}
	for i, leaf := range allState18 {
		stateFull.GetUpdate().Update = append(stateFull.GetUpdate().Update, &gnmipb.Update{
			Path: gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", leaf),
			Val:  gnmitest.Uint(uint64(200 + i)),
		})
	}

	ethPrefixed := sample(ethCountersPrefix, "in-mac-pause-frames", "out-mac-pause-frames")
	ethFull := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 7,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "in-mac-pause-frames"), Val: gnmitest.Uint(11)},
			{Path: gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "out-mac-pause-frames"), Val: gnmitest.Uint(22)},
		},
	}}}
	ethModPrefixed := gnmitest.Update(7, gnmitest.Path(
		"openconfig-interfaces:interfaces", "openconfig-interfaces:interface[name=et-0/0/1]",
		"openconfig-if-ethernet:ethernet", "openconfig-if-ethernet:state", "openconfig-if-ethernet:counters",
		"openconfig-if-ethernet:in-mac-pause-frames",
	), gnmitest.Uint(33))
	ethPrefixDepth2 := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 7,
		Prefix:    gnmitest.Path("interfaces", "interface[name=et-0/0/1]"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("state", "counters", "in-fcs-errors"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("state", "counters", "in-unicast-pkts"), Val: gnmitest.Uint(2)},
			{Path: gnmitest.Path("state", "counters", "in-unknown-protos"), Val: gnmitest.Uint(3)},
			{Path: gnmitest.Path("state", "counters", "out-queue[queue-number=3]", "queued-pkts"), Val: gnmitest.Uint(4)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "in-mac-pause-frames"), Val: gnmitest.Uint(5)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "out-mac-pause-frames"), Val: gnmitest.Uint(6)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "in-crc-errors"), Val: gnmitest.Uint(7)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "in-8021q-frames"), Val: gnmitest.Uint(8)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "in-distribution", "in-frames-64-octets"), Val: gnmitest.Uint(9)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "jnx-pfc-statistics", "in-mac-pause-frames"), Val: gnmitest.Uint(10)},
		},
	}}}
	ethPrefixDepth3 := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 7,
		Prefix:    gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("state", "counters", "in-mac-pause-frames"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("state", "counters", "in-crc-errors"), Val: gnmitest.Uint(2)},
		},
	}}}
	ethPrefixDepth4 := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 7,
		Prefix:    gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("counters", "out-mac-pause-frames"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("counters", "in-8021q-frames"), Val: gnmitest.Uint(2)},
		},
	}}}
	ethPrefixDepth6 := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 7,
		Prefix:    gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "in-mac-pause-frames"),
		Update:    []*gnmipb.Update{{Val: gnmitest.Uint(77)}},
	}}}
	ethOrigin := proto.Clone(ethPrefixed).(*gnmipb.SubscribeResponse)
	ethOrigin.GetUpdate().Prefix.Origin = "openconfig"
	ethExt := proto.Clone(ethPrefixed).(*gnmipb.SubscribeResponse)
	ethExt.Extension = []*gnmi_ext.Extension{{Ext: &gnmi_ext.Extension_RegisteredExt{
		RegisteredExt: &gnmi_ext.RegisteredExtension{Id: 1, Msg: []byte("sensor")}}}}

	handledCases := map[string]struct {
		resp        *gnmipb.SubscribeResponse
		wantObs     int
		wantPrefilt int
	}{
		"all 18 state/counters prefix":       {statePrefixed, 18, 0},
		"all 18 state/counters full-path":    {stateFull, 18, 0},
		"eth pause prefix":                   {ethPrefixed, 2, 0},
		"eth pause full-path":                {ethFull, 2, 0},
		"eth pause module-prefixed":          {ethModPrefixed, 1, 0},
		"mixed depth-2 iface prefix":         {ethPrefixDepth2, 4, 6},
		"eth depth-3 prefix":                 {ethPrefixDepth3, 1, 1},
		"eth depth-4 prefix":                 {ethPrefixDepth4, 1, 1},
		"eth depth-6 modelled prefix":        {ethPrefixDepth6, 1, 0},
		"eth pause IOS-XR openconfig origin": {ethOrigin, 2, 0},
		"eth pause Junos registered_ext":     {ethExt, 2, 0},
	}
	for name, tc := range handledCases {
		msg := wire(t, tc.resp)
		ok, pre := assertCounterWireMatchesStandard(t, name, msg, nil)
		if !ok {
			t.Errorf("%s: handled = false; want true", name)
			continue
		}
		if pre != tc.wantPrefilt {
			t.Errorf("%s: prefiltered = %d; want %d", name, pre, tc.wantPrefilt)
		}
		res, _, _ := DecodeCounterWireInto(make([]Observation, 0, 24), "d", msg, recv)
		if len(res.Observations) != tc.wantObs {
			t.Errorf("%s: obs = %d; want %d", name, len(res.Observations), tc.wantObs)
		}
	}

	// Strict fallback cases for ethernet/state/counters edge cases.
	ethContainerOnly := gnmitest.Update(7, ethCountersPrefix, gnmitest.Uint(1))
	mixedEthSpeed := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 7,
		Prefix:    gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("counters", "in-mac-pause-frames"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("port-speed"), Val: gnmitest.Str("SPEED_100GB")},
		},
	}}}
	ethLeafWithKey := gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "in-mac-pause-frames")
	ethLeafWithKey.Elem[5].Key = map[string]string{"k": "v"}
	ethElemWithKey := gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters", "in-mac-pause-frames")
	ethElemWithKey.Elem[4].Key = map[string]string{"k": "v"}

	for name, resp := range map[string]*gnmipb.SubscribeResponse{
		"iface only (len 2)":         gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=et-0/0/1]"), gnmitest.Uint(1)),
		"eth non-state (len 4)":      gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "config"), gnmitest.Uint(1)),
		"eth state non-ctr (len 5)":  gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "other"), gnmitest.Uint(1)),
		"eth container only (len 5)": ethContainerOnly,
		"mixed eth pause+port-speed": mixedEthSpeed,
		"eth leaf with key":          gnmitest.Update(7, ethLeafWithKey, gnmitest.Uint(1)),
		"eth counters elem with key": gnmitest.Update(7, ethElemWithKey, gnmitest.Uint(1)),
	} {
		if ok, _ := assertCounterWireMatchesStandard(t, name, wire(t, resp), nil); ok {
			t.Errorf("%s: handled = true; want false (strict fallback)", name)
		}
	}

	// Steady-state buffer reuse on ethernet/state/counters allocates at most the interface string once.
	ethWire := wire(t, ethPrefixed)
	ethObs := make([]Observation, 0, 8)
	if allocs := testing.AllocsPerRun(100, func() {
		res, pre, ok := DecodeCounterWireInto(ethObs[:0], "d", ethWire, recv)
		if !ok || pre != 0 || len(res.Observations) != 2 {
			t.Fatalf("eth fastpath: ok=%v pre=%d len=%d", ok, pre, len(res.Observations))
		}
		ethObs = res.Observations
	}); allocs > 1 {
		t.Fatalf("DecodeCounterWireInto eth pause allocs = %v, want <= 1", allocs)
	}

	// Partial-write fallback on ethernet/state/counters mixed with port-speed
	// must zero every slot written into dst.
	ethPartialBuf := make([]Observation, 1, 8)
	ethPartialBuf[0] = Observation{Device: "stale", Str: "stale", Extra: &Scope{Key: "stale"}, Delete: true}
	if res, pre, ok := DecodeCounterWireInto(ethPartialBuf[:0], "d", wire(t, mixedEthSpeed), recv); ok || len(res.Observations) != 0 || pre != 0 {
		t.Fatalf("mixedEthSpeed partial fallback: handled=%v res=%+v pre=%d", ok, res, pre)
	}
	for i, slot := range ethPartialBuf[:cap(ethPartialBuf)] {
		if !reflect.DeepEqual(slot, Observation{}) {
			t.Fatalf("eth partial-write fallback left non-zero slot %d: %+v", i, slot)
		}
	}
}

func FuzzDecodeCounterWireInto(f *testing.F) {
	prefix8, full8 := decodeEightFixtures()
	withExt := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	withExt.Extension = []*gnmi_ext.Extension{{Ext: &gnmi_ext.Extension_RegisteredExt{
		RegisteredExt: &gnmi_ext.RegisteredExtension{Id: 1, Msg: []byte("sensor")}}}}
	withOrigin := proto.Clone(prefix8).(*gnmipb.SubscribeResponse)
	withOrigin.GetUpdate().Prefix.Origin = "openconfig"
	junosQueue := sample(gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "state", "counters", "out-queue[queue-number=3]"), "queued-pkts", "queued-bytes")
	junosQueue.Extension = withExt.Extension
	ethSample := sample(gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "ethernet", "state", "counters"), ethSampleLeaves...)
	ethMixed := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 7,
		Prefix:    gnmitest.Path("interfaces", "interface[name=et-0/0/1]"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("state", "counters", "in-fcs-errors"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("state", "counters", "in-unknown-protos"), Val: gnmitest.Uint(2)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "in-mac-pause-frames"), Val: gnmitest.Uint(3)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "jnx-pfc-statistics", "in-mac-pause-frames"), Val: gnmitest.Uint(4)},
		},
	}}}
	f.Add(wire(f, prefix8))
	f.Add(wire(f, full8))
	f.Add(wire(f, withExt))
	f.Add(wire(f, withOrigin))
	f.Add(wire(f, sample(countersPrefix, eosCounterLeaves...)))
	f.Add(wire(f, sample(countersPrefix, "in-fcs-errors", "in-pause-pkts", "in-unknown-protos")))
	f.Add(wire(f, ethSample))
	f.Add(wire(f, ethMixed))
	f.Add(wire(f, junosQueue))
	f.Add(wire(f, gnmitest.Sync()))
	f.Add(wire(f, gnmitest.Update(7, gnmitest.Path("openconfig-interfaces:interfaces", "openconfig-interfaces:interface[name=Ethernet7]", "openconfig-interfaces:state", "openconfig-interfaces:counters", "openconfig-interfaces:in-octets"), gnmitest.Uint(1))))
	f.Add(wire(f, gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", "in-octets"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: 42}})))
	f.Add(wire(f, gnmitest.Update(7, gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "oper-status"), gnmitest.Str("UP"))))
	f.Fuzz(func(t *testing.T, msg []byte) {
		assertCounterWireMatchesStandard(t, "fuzz", msg, nil)
	})
}

func TestDropUnmodelled_topUnmappedSubtrees_areDropped(t *testing.T) {
	cases := []struct {
		name        string
		resp        *gnmipb.SubscribeResponse
		wantDropped int
	}{
		{
			name: "eos_forwarding_vrfRouteSummary",
			resp: func() *gnmipb.SubscribeResponse {
				pfx := gnmitest.Path("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=1]")
				pfx.Origin = "eos_native"
				n := &gnmipb.Notification{Timestamp: 7, Prefix: pfx}
				add := func(elems ...string) {
					n.Update = append(n.Update, &gnmipb.Update{Path: gnmitest.Path(elems...), Val: gnmitest.Uint(42)})
				}
				// Modelled (EOS 4.34 + EOS 4.28):
				add("v4RouteCount[key__type=BGP]", "prioritiesCount", "counter[counterKey=0]", "counterValue")
				add("v6RouteCount[key__type=BGP]", "count")
				// Unmodelled (the most frequent ones):
				add("v4RouteCount[key__type=BGP]", "prioritiesCount", "counter[counterKey=0]", "counterKey")
				add("v4RouteCount[key__type=BGP]", "key__type")
				add("v4RouteCount[key__type=BGP]", "key", "type")
				add("v4MaskLen[key=24]", "key")
				add("v4MaskLen[key=24]", "count")
				add("v6MaskLen[key=64]", "count")
				add("vrfId")
				add("name")
				return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}
			}(),
			wantDropped: 8,
		},
		{
			name: "bgp_neighbor_prefixes",
			resp: sample(
				gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP]",
					"bgp", "neighbors", "neighbor[neighbor-address=10.0.0.1]", "afi-safis", "afi-safi[afi-safi-name=IPV4_UNICAST]", "state", "prefixes"),
				"received", "accepted", "installed", "sent",
				"received-pre-policy", "best-paths", "best-ecmp-paths",
			),
			wantDropped: 3,
		},
		{
			name: "bgp_peer_group_prefixes",
			resp: sample(
				gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP]",
					"bgp", "peer-groups", "peer-group[peer-group-name=FABRIC]", "afi-safis", "afi-safi[afi-safi-name=L2VPN_EVPN]", "state", "prefixes"),
				"received", "installed", "sent",
				"received-pre-policy", "best-paths", "best-ecmp-paths",
			),
			wantDropped: 3,
		},
		{
			name: "qos_output_queue_state",
			resp: sample(
				gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=UC0]", "state"),
				"transmit-pkts", "dropped-pkts", "queue-type", "name",
			),
			wantDropped: 2,
		},
		{
			name: "optics_thresholds",
			resp: func() *gnmipb.SubscribeResponse {
				pfx := gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "thresholds", "threshold[severity=CRITICAL]")
				n := &gnmipb.Notification{Timestamp: 7, Prefix: pfx}
				add := func(elems ...string) {
					n.Update = append(n.Update, &gnmipb.Update{Path: gnmitest.Path(elems...), Val: gnmitest.Uint(1)})
				}
				// Modelled:
				add("state", "input-power-lower")
				add("state", "output-power-upper")
				// Unmodelled:
				add("severity")
				add("state", "laser-bias-current-upper")
				add("state", "laser-bias-current-lower")
				add("state", "supply-voltage-lower")
				add("state", "supply-voltage-upper")
				return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}
			}(),
			wantDropped: 5,
		},
		{
			name: "pipeline_utilization_resource_state",
			resp: sample(
				gnmitest.Path("components", "component[name=Linecard0/0]", "integrated-circuit", "utilization", "resources", "resource[name=lpm]", "state"),
				"used", "max-limit", "used-percent",
				"free", "high-watermark", "last-high-watermark", "used-threshold-upper", "name", "committed",
			),
			wantDropped: 6,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			want := Normalize("d", tc.resp, recv)
			got, dropped := filtered(t, wire(t, tc.resp))
			if dropped != tc.wantDropped {
				t.Fatalf("dropped = %d; want %d", dropped, tc.wantDropped)
			}
			have := Normalize("d", got, recv)
			if !reflect.DeepEqual(have.Observations, want.Observations) || have.DecodeErrors != want.DecodeErrors || have.Unmapped+dropped != want.Unmapped {
				t.Fatalf("filtered %+v (dropped %d) != unfiltered %+v", have, dropped, want)
			}
		})
	}
}

func TestDropUnmodelled_everyModelledLeafAcrossPrefilteredDomains_isKept(t *testing.T) {
	check := func(name string, prefix *gnmipb.Path, rel ...string) {
		t.Helper()
		// 1. Prefix + relative path
		n1 := &gnmipb.Notification{Timestamp: 7, Prefix: prefix, Update: []*gnmipb.Update{{Path: gnmitest.Path(rel...), Val: gnmitest.Uint(1)}}}
		if _, dropped := DropUnmodelled(nil, wire(t, &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n1}})); dropped != 0 {
			t.Errorf("%s (prefix+rel): unexpectedly dropped %d", name, dropped)
		}
		// 2. Full path in update
		full := &gnmipb.Path{Origin: prefix.GetOrigin(), Elem: append(append([]*gnmipb.PathElem{}, prefix.GetElem()...), gnmitest.Path(rel...).GetElem()...)}
		if _, dropped := DropUnmodelled(nil, wire(t, gnmitest.Update(7, full, gnmitest.Uint(1)))); dropped != 0 {
			t.Errorf("%s (full): unexpectedly dropped %d", name, dropped)
		}
		// 3. Module-prefixed elements
		mod := &gnmipb.Path{Origin: prefix.GetOrigin()}
		for _, e := range full.GetElem() {
			mod.Elem = append(mod.Elem, &gnmipb.PathElem{Name: "openconfig-mod:" + e.GetName(), Key: e.GetKey()})
		}
		if _, dropped := DropUnmodelled(nil, wire(t, gnmitest.Update(7, mod, gnmitest.Uint(1)))); dropped != 0 {
			t.Errorf("%s (module-prefixed): unexpectedly dropped %d", name, dropped)
		}
	}

	bgpNbrPfx := gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP]",
		"bgp", "neighbors", "neighbor[neighbor-address=10.0.0.1]", "afi-safis", "afi-safi[afi-safi-name=IPV4_UNICAST]", "state", "prefixes")
	for leaf := range bgpNeighborPrefixLeaves {
		check("bgp-neighbor/"+leaf, bgpNbrPfx, leaf)
	}
	bgpGrpPfx := gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP]",
		"bgp", "peer-groups", "peer-group[peer-group-name=FABRIC]", "afi-safis", "afi-safi[afi-safi-name=IPV4_UNICAST]", "state", "prefixes")
	for leaf := range bgpGroupPrefixLeaves {
		check("bgp-group/"+leaf, bgpGrpPfx, leaf)
	}
	qosPfx := gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=UC0]", "state")
	for leaf := range qosQueueLeaves {
		check("qos/"+leaf, qosPfx, leaf)
	}
	optPfx := gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "thresholds", "threshold[severity=CRITICAL]")
	for _, table := range ocThresholdLeaves {
		for leaf := range table {
			check("optics-threshold/"+leaf, optPfx, "state", leaf)
		}
	}
	pipePfx := gnmitest.Path("components", "component[name=LC0]", "integrated-circuit", "utilization", "resources", "resource[name=lpm]", "state")
	for leaf := range pipelineResourceStateLeaves {
		check("pipeline-resource/"+leaf, pipePfx, leaf)
	}
	fwdPfx := gnmitest.Path("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=1]")
	fwdPfx.Origin = "eos_native"
	for _, sec := range []string{"v4RouteCount[key__type=BGP]", "v6RouteCount[key__type=BGP]"} {
		check("eos-fwd-container/"+sec, fwdPfx, sec)
		check("eos-fwd-428/"+sec, fwdPfx, sec, "count")
		check("eos-fwd-434/"+sec, fwdPfx, sec, "prioritiesCount", "counter[counterKey=0]", "counterValue")
	}
}

func BenchmarkDropUnmodelled_noisySubtrees(b *testing.B) {
	fwdPfx := gnmitest.Path("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=1]")
	fwdPfx.Origin = "eos_native"
	fwdN := &gnmipb.Notification{Timestamp: 7, Prefix: fwdPfx}
	for _, p := range [][]string{
		{"v4RouteCount[key__type=BGP]", "prioritiesCount", "counter[counterKey=0]", "counterValue"},
		{"v4RouteCount[key__type=BGP]", "prioritiesCount", "counter[counterKey=0]", "counterKey"},
		{"v4RouteCount[key__type=BGP]", "key__type"},
		{"v4RouteCount[key__type=BGP]", "key", "type"},
		{"v4MaskLen[key=24]", "key"},
		{"v4MaskLen[key=24]", "count"},
	} {
		fwdN.Update = append(fwdN.Update, &gnmipb.Update{Path: gnmitest.Path(p...), Val: gnmitest.Uint(10)})
	}
	bgpMsg := sample(
		gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP]",
			"bgp", "neighbors", "neighbor[neighbor-address=10.0.0.1]", "afi-safis", "afi-safi[afi-safi-name=IPV4_UNICAST]", "state", "prefixes"),
		"received", "installed", "sent", "received-pre-policy", "best-paths", "best-ecmp-paths",
	)
	qosMsg := sample(
		gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=UC0]", "state"),
		"transmit-pkts", "transmit-octets", "dropped-pkts", "dropped-octets", "queue-type", "name",
	)
	for name, msg := range map[string][]byte{
		"eosForwarding": wire(b, &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: fwdN}}),
		"eosBGPPrefix":  wire(b, bgpMsg),
		"eosQoSQueue":   wire(b, qosMsg),
	} {
		b.Run(name+"/whole", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				_ = proto.Unmarshal(msg, &gnmipb.SubscribeResponse{})
			}
		})
		b.Run(name+"/filtered", func(b *testing.B) {
			var buf []byte
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				buf, _ = DropUnmodelled(buf, msg)
				_ = proto.Unmarshal(buf, &gnmipb.SubscribeResponse{})
			}
		})
	}
}

func BenchmarkDecodeCounterSample(b *testing.B) {
	queue := sample(gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "state", "counters", "out-queue[queue-number=3]"),
		"queued-pkts", "queued-bytes", "lp-red-drop-pkts", "hp-red-drop-pkts")
	queue.Extension = []*gnmi_ext.Extension{{Ext: &gnmi_ext.Extension_RegisteredExt{
		RegisteredExt: &gnmi_ext.RegisteredExtension{Id: 1, Msg: make([]byte, 150)}}}}
	for name, msg := range map[string][]byte{
		"eos15":       wire(b, sample(countersPrefix, eosCounterLeaves...)),
		"junosQueue4": wire(b, queue),
	} {
		b.Run(name+"/whole", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				_ = proto.Unmarshal(msg, &gnmipb.SubscribeResponse{})
			}
		})
		b.Run(name+"/filtered", func(b *testing.B) {
			var buf []byte
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				buf, _ = DropUnmodelled(buf, msg)
				_ = proto.Unmarshal(buf, &gnmipb.SubscribeResponse{})
			}
		})
		b.Run(name+"/fastpath", func(b *testing.B) {
			var buf []byte
			obs := make([]Observation, 0, 16)
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				res, _, handled := DecodeCounterWireInto(obs[:0], "dev001", msg, recv)
				if handled {
					obs = res.Observations
					continue
				}
				var dropped int
				buf, dropped = DropUnmodelled(buf[:0], msg)
				in := msg
				if dropped > 0 {
					in = buf
				}
				decoded := &gnmipb.SubscribeResponse{}
				if err := proto.Unmarshal(in, decoded); err != nil {
					b.Fatal(err)
				}
				res = NormalizeInto(obs[:0], "dev001", decoded, recv)
				obs = res.Observations
			}
		})
	}
}

func TestHasPrefilter_CoversHardwareAndResources(t *testing.T) {
	wantTrue := []Domain{
		DomainHardware,
		DomainResources,
		DomainOptics,
		DomainPipeline,
		DomainBGP,
		DomainQoS,
		DomainInterface,
		DomainForwarding,
		DomainVXLAN,
	}
	for _, dom := range wantTrue {
		if !HasPrefilter(dom) {
			t.Errorf("HasPrefilter(%q) = false, want true", dom)
		}
	}
	wantFalse := []Domain{
		DomainLSDB,
		DomainLLDP,
		DomainISIS,
		DomainBFD,
		DomainOSPF,
		DomainSystem,
		DomainAlarms,
		DomainNTP,
		DomainEVPN,
	}
	for _, dom := range wantFalse {
		if HasPrefilter(dom) {
			t.Errorf("HasPrefilter(%q) = true, want false", dom)
		}
	}
}

func fixtureDomain(name string) Domain {
	switch {
	case strings.HasPrefix(name, "hardware"):
		return DomainHardware
	case name == "transceiver.json" || name == "optics-native.json":
		return DomainOptics
	case name == "pipeline.json":
		return DomainPipeline
	case name == "bgp.json":
		return DomainBGP
	case name == "qos.json":
		return DomainQoS
	case name == "forwarding.json":
		return DomainForwarding
	case strings.HasPrefix(name, "lldp-"):
		return DomainLLDP
	case name == "bfd.json":
		return DomainBFD
	case strings.HasPrefix(name, "ospf"):
		return DomainOSPF
	case name == "isis-adjacency-onchange.json":
		return DomainISIS
	case name == "isis-lsdb-onchange.json":
		return DomainLSDB
	case name == "evpn.json":
		return DomainEVPN
	case name == "vxlan.json":
		return DomainVXLAN
	case name == "system.json":
		return DomainSystem
	case strings.HasPrefix(name, "counters-") || strings.HasPrefix(name, "interface") ||
		strings.HasPrefix(name, "port-speed") || name == "ethernet-state.json" ||
		name == "state-onchange.json" || name == "admin-status.json" ||
		name == "aggregation.json" || name == "lacp.json" || name == "oper-status-on-change.json":
		return DomainInterface
	default:
		return ""
	}
}

func TestDropUnmodelled_CaptureParity_ZeroModelledLoss(t *testing.T) {
	files, err := filepath.Glob(filepath.Join("..", "..", "testdata", "*", "*.json"))
	if err != nil {
		t.Fatal(err)
	}
	if len(files) == 0 {
		t.Fatal("no testdata JSON fixtures found")
	}

	droppedByFixture := map[string]int{}
	totalDropped := 0
	for _, f := range files {
		vendor := filepath.Base(filepath.Dir(f))
		name := filepath.Base(f)
		if name == "capabilities.json" || strings.HasPrefix(name, "get-") {
			continue
		}
		dom := fixtureDomain(name)
		key := vendor + "/" + name
		for i, resp := range fixture(t, vendor, name) {
			want := NormalizeStreamInto(nil, "d", dom, resp, recv)
			gotResp, dropped := filtered(t, wire(t, resp))
			have := NormalizeStreamInto(nil, "d", dom, gotResp, recv)
			droppedByFixture[key] += dropped
			totalDropped += dropped
			if !reflect.DeepEqual(have.Observations, want.Observations) || have.Sync != want.Sync ||
				have.DecodeErrors != want.DecodeErrors || have.Unmapped+dropped != want.Unmapped {
				t.Fatalf("%s[%d] (stream=%q): filtered %+v (dropped %d), unfiltered %+v", key, i, dom, have, dropped, want)
			}
		}
		if d := droppedByFixture[key]; d > 0 {
			t.Logf("%s: dropped %d unmodelled updates", key, d)
		}
	}
	if totalDropped == 0 {
		t.Fatal("no capture exercised DropUnmodelled")
	}

	for _, wantKey := range []string{
		"juniper-junos-evo-24.4R2-S4.11/transceiver.json",
		"juniper-junos-23.4R2-S4.11/transceiver.json",
		"eos-4.34.0F/transceiver.json",
		"eos-4.34.0F/hardware.json",
		"juniper-junos-evo-24.4R2-S4.11/hardware.json",
		"cisco-iosxr-25.2.2/hardware.json",
		"eos-4.34.0F/pipeline.json",
		"juniper-junos-23.4R2-S4.11/pipeline.json",
		"juniper-junos-evo-24.4R2-S4.11/pipeline.json",
		"cisco-iosxr-25.2.2/optics-native.json",
		"juniper-junos-23.4R2-S4.11/forwarding.json",
	} {
		if droppedByFixture[wantKey] == 0 {
			t.Errorf("%s: dropped = 0, want > 0", wantKey)
		}
	}
	if d := droppedByFixture["cisco-iosxr-25.2.2/forwarding.json"]; d < 200 {
		t.Errorf("cisco-iosxr-25.2.2/forwarding.json: dropped = %d, want >= 200", d)
	}
	// 3 tunnel leaves (intfId, name, linkStatus) and vti, internalVlan on each of 4 VLANs.
	if d := droppedByFixture["eos-4.34.0F/vxlan.json"]; d != 11 {
		t.Errorf("eos-4.34.0F/vxlan.json: dropped = %d, want 11", d)
	}
}

// assertSubtreeFilter checks that, below prefix, exactly the dropped paths are
// removed and the kept ones survive in order. The normalizer is the oracle: a
// kept path must be one it models, a dropped path one it counts as unmapped.
func assertSubtreeFilter(t *testing.T, stream Domain, prefix *gnmipb.Path, kept, dropped [][]string) {
	t.Helper()
	update := func(rel []string) *gnmipb.Update {
		return &gnmipb.Update{Path: gnmitest.Path(rel...), Val: gnmitest.Uint(1)}
	}
	response := func(prefix *gnmipb.Path, ups []*gnmipb.Update) *gnmipb.SubscribeResponse {
		return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{
			Update: &gnmipb.Notification{Timestamp: 7, Prefix: prefix, Update: ups}}}
	}
	unmapped := func(rel []string) int {
		return NormalizeStreamInto(nil, "d", stream, response(prefix, []*gnmipb.Update{update(rel)}), recv).Unmapped
	}
	var all, modelled []*gnmipb.Update
	for i := 0; i < max(len(kept), len(dropped)); i++ {
		if i < len(dropped) {
			if unmapped(dropped[i]) != 1 {
				t.Errorf("test bug: %v is modelled", dropped[i])
			}
			all = append(all, update(dropped[i]))
		}
		if i < len(kept) {
			if unmapped(kept[i]) != 0 {
				t.Errorf("test bug: %v is not modelled", kept[i])
			}
			u := update(kept[i])
			all, modelled = append(all, u), append(modelled, u)
		}
	}

	// Devices split a path between prefix and update at any element, and may
	// qualify names with their module.
	full := prefix.GetElem()
	for _, split := range []int{0, 2, len(full)} {
		for _, module := range []string{"", "mod:"} {
			reshape := func(ups []*gnmipb.Update) *gnmipb.SubscribeResponse {
				rename := func(elems []*gnmipb.PathElem) []*gnmipb.PathElem {
					var out []*gnmipb.PathElem
					for _, e := range elems {
						out = append(out, &gnmipb.PathElem{Name: module + e.GetName(), Key: e.GetKey()})
					}
					return out
				}
				moved := make([]*gnmipb.Update, 0, len(ups))
				for _, u := range ups {
					elems := slices.Concat(full[split:], u.GetPath().GetElem())
					moved = append(moved, &gnmipb.Update{Path: &gnmipb.Path{Elem: rename(elems)}, Val: u.GetVal()})
				}
				return response(&gnmipb.Path{Origin: prefix.GetOrigin(), Elem: rename(full[:split])}, moved)
			}
			resp, want := reshape(all), reshape(modelled)
			msg := wire(t, resp)
			got, n := filtered(t, msg)
			if n != len(dropped) || !proto.Equal(got, want) {
				t.Errorf("split %d, module %q: dropped %d, want %d\ngot  %v\nwant %v", split, module, n, len(dropped), got, want)
			}
			before := NormalizeStreamInto(nil, "d", stream, resp, recv)
			after := NormalizeStreamInto(nil, "d", stream, got, recv)
			if !reflect.DeepEqual(after.Observations, before.Observations) || after.DecodeErrors != before.DecodeErrors ||
				after.Unmapped+n != before.Unmapped {
				t.Errorf("split %d, module %q: filtered %+v, unfiltered %+v", split, module, after, before)
			}
			dst := make([]byte, 0, len(msg))
			if allocs := testing.AllocsPerRun(20, func() { DropUnmodelled(dst, msg) }); allocs != 0 {
				t.Errorf("split %d, module %q: %v allocations, want 0", split, module, allocs)
			}
		}
	}
}

func TestDropUnmodelled_ForwardingSubtrees_KeepModelledAndDropUnmodelled(t *testing.T) {
	t.Run("iosxr_fib_summary", func(t *testing.T) {
		pfx := gnmitest.Path("fib", "nodes", "node[node-name=0/RP0/CPU0]", "protocols", "protocol[protocol-name=ipv4]", "vrfs", "vrf[vrf-name=default]", "summary")
		pfx.Origin = iosxrFIBCommonOrigin
		assertSubtreeFilter(t, DomainForwarding, pfx,
			[][]string{{"routes"}, {"next-hops"}, {"load-sharing-elements"}, {"cef-route-drops"}, {"unresolved-entries"}, {"incomplete-next-hops"}},
			[][]string{
				{"prefix-masklen-distribution", "unicast-prefix", "mask-length"},
				{"prefix-masklen-distribution", "unicast-prefix", "number-of-prefixes"},
				{"exclusive-load-sharing-element", "total-load-sharing-element-bytes"},
				{"exclusive-load-sharing-element", "routes"}, // a modelled name at the wrong depth
				{"table-id"}, {"vrf-id"},
			})
	})
	t.Run("oc_network_instance_state", func(t *testing.T) {
		var kept [][]string
		for _, leaf := range []string{"type", "enabled", "route-distinguisher", "description"} {
			kept = append(kept, []string{leaf})
		}
		pfx := gnmitest.Path("network-instances", "network-instance[name=VRF_A]", "state")
		assertSubtreeFilter(t, DomainForwarding, pfx, kept,
			[][]string{{"name"}, {"router-id"}, {"enabled-address-families"}})
	})
	t.Run("eos_sysdb_intfStatus", func(t *testing.T) {
		pfx := gnmitest.Path("Sysdb", "l3", "intf", "input", "status", "system", "intfStatus")
		pfx.Origin = "eos_native"
		assertSubtreeFilter(t, DomainForwarding, pfx,
			[][]string{{"Vlan100", "vrf"}, {"Vlan100", "vrfId"}, {"Ethernet1", "1", "vrf"}, {"Ethernet1", "1", "vrfId"}, {"Ethernet1/1", "vrf"}},
			[][]string{{"Ethernet1", "1", "name"}, {"Ethernet1", "1", "intfId"}, {"Ethernet1", "1", "mtu"}, {"Vlan100", "name"}, {"Vlan100", "mtu"},
				{"Vlan100", "aLeafNameLongerThanThe32BytesGoConvertsOnTheStack"}})
	})
	// Neighbouring subtrees other classifiers own share these roots.
	for _, p := range [][]string{
		{"network-instances", "network-instance[name=VRF_A]", "state"},
		{"network-instances", "network-instance[name=VRF_A]", "interfaces", "interface[id=Ethernet1]", "state", "interface"},
		{"network-instances", "network-instance[name=VRF_A]", "afts", "aft-summaries", "state", "ipv4-unicast-entries"},
		{"network-instances", "network-instance[name=VRF_A]", "evpn", "evpn-instances", "evpn-instance[evi=1]", "state", "vni"},
		{"Sysdb", "evpn", "status", "vxlanEnabled"},
		{"Sysdb", "environment", "temperature", "config", "tempSensor", "system", "TempSensor1", "overheatThreshold"},
		{"Sysdb", "interface", "status", "eth", "vxlan", "vtiStatus", "Vxlan1", "operStatus"},
	} {
		if _, dropped := DropUnmodelled(nil, wire(t, gnmitest.Update(7, gnmitest.Path(p...), gnmitest.Uint(1)))); dropped != 0 {
			t.Errorf("%s: dropped", strings.Join(p, "/"))
		}
	}
}

func TestDropUnmodelled_VXLANSubtrees_KeepModelledAndDropUnmodelled(t *testing.T) {
	const long = "aNameLongerThanThe32BytesGoConvertsOnTheStack"
	vtiPfx := gnmitest.Path("Sysdb", "interface", "status", "eth", "vxlan", "vtiStatus")
	vtiPfx.Origin = eosNativeOrigin
	vtiKept := [][]string{
		{"Vxlan1", "vlanToVniMap", "403"}, {"Vxlan1", "vlanToVniMap", "403", "vni"}, {"Vxlan1", "vlanToVniMap", "403", "vni", "value"},
		{"Vxlan1", "vrfToVniMap", "VRF_A"}, {"Vxlan1", "vrfToVniMap", "VRF_A", "value"},
		{"Vxlan1", "vrfToVniMap", long}, {"Vxlan1", "vrfToVniMap", long, "value"},
		{"Vxlan1", "vrfToVniMap", "VRF_A:"}, // not a module prefix: the name is a key
	}
	for leaf := range eosVTILeaves {
		vtiKept = append(vtiKept, []string{"Vxlan1", leaf})
	}
	vtiDropped := [][]string{
		{"Vxlan1"}, // the tunnel itself carries no value
		{"Vxlan1", "floodList"}, {"Vxlan1", "vxlanCounter"}, {"Vxlan1", "linkStatus"}, {"Vxlan1", long},
		{"Vxlan1", "vlanToVniMap"}, {"Vxlan1", "vrfToVniMap"},
		{"Vxlan1", "operStatus", "extra"}, {"Vxlan1", long, "operStatus"},
		{"Vxlan1", "fdbStatus", "00:11:22:33:44:55"}, {"Vxlan1", "macTable", "403", "vni"}, {"Vxlan1", "activeArpIpTable", "198.51.100.11", "macaddr"},
		{"Vxlan1", "vlanToVniMap", "403", "vti"}, {"Vxlan1", "vlanToVniMap", "403", "internalVlan"}, {"Vxlan1", "vlanToVniMap", "403", long},
		{"Vxlan1", "vlanToVniMap", "403", "value"}, {"Vxlan1", "vlanToVniMap", "403", "vni", long}, {"Vxlan1", "vlanToVniMap", "403", "vti", "value"},
		{"Vxlan1", "vlanToVniMap", "403", "vni", "value", "extra"},
		{"Vxlan1", "vrfToVniMap", "VRF_A", "vni"}, {"Vxlan1", "vrfToVniMap", long, long}, {"Vxlan1", "vrfToVniMap", "VRF_A", "value", "extra"},
	}
	vtepPfx := gnmitest.Path("Sysdb", "vxlan", "vtepHwStatus", "vtepStatus")
	vtepPfx.Origin = eosNativeOrigin
	vtepKept := [][]string{
		{"vxlanTunnel"}, {"vxlanTunnel", "vtepList"}, // the classifier models these two containers as well
		{"vxlanTunnel", "vtepList", "198.51.100.11"}, {"vxlanHwHerTunnel", "vtepList", "2001:db8::1"},
		{"vxlanTunnel", "vtepList", "2001:0db8:1111:2222:3333:4444:5555:6666"},
		{"vxlanTunnel", "vtepList", "2001:"}, // not a module prefix: the name is a key
	}
	vtepDropped := [][]string{
		{"vxlanTunnel", "vtepCount"}, {"vxlanTunnel", long}, {"vxlanTunnel", long, "198.51.100.11"},
		{"vxlanTunnel", "fdb"}, {"vxlanTunnel", "mac-table"}, {"vxlanTunnel", "macaddr", "00:11:22:33:44:55"}, {"vxlanTunnel", "activeArpIpTable", "198.51.100.11"},
		{"vxlanTunnel", "vtepList", "198.51.100.11", "state"}, {"vxlanTunnel", "vtepList", "2001:0db8:1111:2222:3333:4444:5555:6666", long},
	}

	for _, tc := range []struct {
		name          string
		prefix        *gnmipb.Path
		kept, dropped [][]string
	}{
		{"vtiStatus", vtiPfx, vtiKept, vtiDropped},
		{"vtepStatus", vtepPfx, vtepKept, vtepDropped},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assertSubtreeFilter(t, DomainVXLAN, tc.prefix, tc.kept, tc.dropped)
		})
		// Every path is deleted as well, the unmodelled ones included: a delete is never the filter's to drop.
		t.Run(tc.name+"_deletes_pass_through", func(t *testing.T) {
			deletes := []*gnmipb.Path{{}} // the whole subtree
			for _, rel := range slices.Concat(tc.kept, tc.dropped) {
				deletes = append(deletes, gnmitest.Path(rel...))
			}
			for _, kept := range [][][]string{tc.kept, nil} { // nil: only the deletes survive
				response := func(rels [][]string) *gnmipb.SubscribeResponse {
					n := &gnmipb.Notification{Timestamp: 7, Prefix: tc.prefix, Delete: deletes}
					for _, rel := range rels {
						n.Update = append(n.Update, &gnmipb.Update{Path: gnmitest.Path(rel...), Val: gnmitest.Uint(1)})
					}
					return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}
				}
				resp, want := response(slices.Concat(tc.dropped, kept)), response(kept)
				got, n := filtered(t, wire(t, resp))
				if n != len(tc.dropped) || !proto.Equal(got, want) {
					t.Errorf("dropped %d, want %d\ngot  %v\nwant %v", n, len(tc.dropped), got, want)
				}
				before := NormalizeStreamInto(nil, "d", DomainVXLAN, resp, recv)
				after := NormalizeStreamInto(nil, "d", DomainVXLAN, got, recv)
				removed := 0
				for _, o := range after.Observations {
					if o.Delete {
						removed++
					}
				}
				if removed == 0 || !reflect.DeepEqual(after.Observations, before.Observations) || after.DecodeErrors != before.DecodeErrors ||
					after.Unmapped+n != before.Unmapped {
					t.Errorf("filtered %+v, unfiltered %+v", after, before)
				}
			}
		})
	}
}

func TestDropUnmodelled_NativeOpticsSubtrees_KeepModelledAndDropUnmodelled(t *testing.T) {
	xrPfx := gnmitest.Path("optics-oper", "optics-ports", "optics-port[name=Optics0/0/0/0]", "optics-info")
	xrPfx.Origin = iosxrOpticsOrigin
	t.Run("iosxr_optics_info", func(t *testing.T) {
		kept := [][]string{
			{"optics-present"}, {"form-factor"}, {"derived-optics-type"},
			{"optics-alarm-info", "rx-los", "is-detected"}, {"optics-alarm-info", "tx-fault", "is-detected"},
			{"lane-data", "lane-index"},
		}
		for leaf := range iosxrLaneFloatLeaves {
			kept = append(kept, []string{"lane-data", leaf})
		}
		for leaf := range iosxrTransceiverInfoLeaves {
			kept = append(kept, []string{"transceiver-info", leaf})
		}
		for leaf := range iosxrThresholdLeaves {
			kept = append(kept, []string{leaf})
		}
		for leaf := range iosxrScaledDOMLeaves {
			kept = append(kept, []string{leaf})
		}
		assertSubtreeFilter(t, DomainOptics, xrPfx, kept, [][]string{
			{"lane-data", "lane-alarm-info", "high-rx-power", "is-detected"},
			{"lane-data", "lane-alarm-info", "low-tx-power", "is-detected"},
			{"lane-data", "output-frequency"},
			{"transceiver-info", "date"}, {"transceiver-info", "vendor-name", "extra"},
			{"optics-alarm-info", "rx-los", "counter"}, {"optics-alarm-info", "high-rx-power", "is-detected"},
			{"optics-type-str"}, {"temperature", "extra"}, {"vendor-name"},
		})
	})
	// lane-data is keyless: a leaf belongs to the last lane-index before it.
	t.Run("iosxr_lanes_keep_their_index", func(t *testing.T) {
		n := &gnmipb.Notification{Timestamp: 7, Prefix: xrPfx}
		add := func(v uint64, rel ...string) {
			n.Update = append(n.Update, &gnmipb.Update{Path: gnmitest.Path(rel...), Val: gnmitest.Uint(v)})
		}
		for lane := uint64(0); lane < 4; lane++ {
			add(lane, "lane-data", "lane-index")
			add(0, "lane-data", "lane-alarm-info", "high-rx-power", "is-detected")
			add(100*(lane+1), "lane-data", "receive-power")
			add(1000*(lane+1), "lane-data", "transmit-power")
			add(0, "lane-data", "lane-alarm-info", "high-lbc", "is-detected")
			add(10000*(lane+1), "lane-data", "laser-bias-current-milli-amps")
		}
		resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}
		got, dropped := filtered(t, wire(t, resp))
		if dropped != 8 {
			t.Errorf("dropped = %d, want 8", dropped)
		}
		obs := NormalizeStreamInto(nil, "d", DomainOptics, got, recv).Observations
		if len(obs) != 12 {
			t.Fatalf("%d observations, want 12", len(obs))
		}
		scale := map[Field]float64{OpticRxPower: 1, OpticTxPower: 10, OpticBias: 100}
		for i, o := range obs {
			lane := i / 3
			if o.Scope().Channel != lane || o.Float != scale[o.Field]*float64(lane+1) {
				t.Errorf("observation %d: %s = %v on lane %d, want lane %d", i, o.Field, o.Float, o.Scope().Channel, lane)
			}
		}
	})
	t.Run("junos_optics", func(t *testing.T) {
		kept := [][]string{{"module_temp"}}
		for leaf := range junosOpticThresholds {
			kept = append(kept, []string{leaf})
		}
		for leaf := range junosLaneLeaves {
			kept = append(kept, []string{"lanediags", "lane[lane_number=1]", leaf})
		}
		assertSubtreeFilter(t, DomainOptics, gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "optics"), kept, [][]string{
			{"optics_type"}, {"module_temp_high_alarm"}, {"module_temp", "extra"},
			{"lanediags", "lane[lane_number=1]", "lane_number"},
			{"lanediags", "lane[lane_number=1]", "lane_laser_temperature"},
			{"lanediags", "lane[lane_number=1]", "media_fec_corr_bits", "extra"},
			{"lanediags", "media_fec_corr_bits"},
		})
	})
}

func TestDropUnmodelled_newSubtrees_keepModelledAndDropUnmodelled(t *testing.T) {
	checkKept := func(name string, prefix *gnmipb.Path, rel ...string) {
		t.Helper()
		n1 := &gnmipb.Notification{Timestamp: 7, Prefix: prefix, Update: []*gnmipb.Update{{Path: gnmitest.Path(rel...), Val: gnmitest.Uint(1)}}}
		if _, dropped := DropUnmodelled(nil, wire(t, &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n1}})); dropped != 0 {
			t.Errorf("%s (prefix+rel): unexpectedly dropped %d", name, dropped)
		}
		full := &gnmipb.Path{Origin: prefix.GetOrigin(), Elem: append(append([]*gnmipb.PathElem{}, prefix.GetElem()...), gnmitest.Path(rel...).GetElem()...)}
		if _, dropped := DropUnmodelled(nil, wire(t, gnmitest.Update(7, full, gnmitest.Uint(1)))); dropped != 0 {
			t.Errorf("%s (full): unexpectedly dropped %d", name, dropped)
		}
		mod := &gnmipb.Path{Origin: prefix.GetOrigin()}
		for _, e := range full.GetElem() {
			mod.Elem = append(mod.Elem, &gnmipb.PathElem{Name: "openconfig-mod:" + e.GetName(), Key: e.GetKey()})
		}
		if _, dropped := DropUnmodelled(nil, wire(t, gnmitest.Update(7, mod, gnmitest.Uint(1)))); dropped != 0 {
			t.Errorf("%s (module-prefixed): unexpectedly dropped %d", name, dropped)
		}
	}
	checkDropped := func(name string, prefix *gnmipb.Path, rel ...string) {
		t.Helper()
		n1 := &gnmipb.Notification{Timestamp: 7, Prefix: prefix, Update: []*gnmipb.Update{{Path: gnmitest.Path(rel...), Val: gnmitest.Uint(1)}}}
		resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n1}}
		want := Normalize("d", resp, recv)
		if len(want.Observations) != 0 {
			t.Fatalf("%s: test bug — unfiltered normalized to %+v, want 0 observations", name, want.Observations)
		}
		got, dropped := filtered(t, wire(t, resp))
		if dropped != 1 {
			t.Errorf("%s (prefix+rel): dropped = %d, want 1", name, dropped)
		}
		have := Normalize("d", got, recv)
		if !reflect.DeepEqual(have.Observations, want.Observations) || have.Unmapped+dropped != want.Unmapped {
			t.Errorf("%s (prefix+rel): mismatch got %+v (dropped=%d), want %+v", name, have, dropped, want)
		}
		full := &gnmipb.Path{Origin: prefix.GetOrigin(), Elem: append(append([]*gnmipb.PathElem{}, prefix.GetElem()...), gnmitest.Path(rel...).GetElem()...)}
		if _, d := DropUnmodelled(nil, wire(t, gnmitest.Update(7, full, gnmitest.Uint(1)))); d != 1 {
			t.Errorf("%s (full): dropped = %d, want 1", name, d)
		}
		mod := &gnmipb.Path{Origin: prefix.GetOrigin()}
		for _, e := range full.GetElem() {
			mod.Elem = append(mod.Elem, &gnmipb.PathElem{Name: "openconfig-mod:" + e.GetName(), Key: e.GetKey()})
		}
		if _, d := DropUnmodelled(nil, wire(t, gnmitest.Update(7, mod, gnmitest.Uint(1)))); d != 1 {
			t.Errorf("%s (module-prefixed): dropped = %d, want 1", name, d)
		}
	}

	// 1. Hardware: components/component/state
	compStatePfx := gnmitest.Path("components", "component[name=Chassis]", "state")
	for leaf := range compStateLeaves {
		checkKept("comp-state/"+leaf, compStatePfx, leaf)
	}
	for leaf := range compMemoryLeaves {
		checkKept("comp-mem/"+leaf, compStatePfx, "memory", leaf)
	}
	for leaf := range compSwitchoverReasonLeaves {
		checkKept("comp-switchover/"+leaf, compStatePfx, "last-switchover-reason", leaf)
	}
	for leaf := range compTempLeaves {
		checkKept("comp-temp/"+leaf, compStatePfx, "temperature", leaf)
	}
	for _, rel := range [][]string{
		{"id"}, {"entity-id"}, {"name"}, {"location"}, {"removable"},
		{"mfg-date"}, {"base-mac-address"}, {"max-module-power"},
		{"temperature", "interval"}, {"temperature", "min"}, {"temperature", "max-time"}, {"temperature", "min-time"},
		{"memory", "total"}, {"last-switchover-reason", "other"}, {"extra", "deep"},
	} {
		checkDropped("comp-state-drop/"+strings.Join(rel, "/"), compStatePfx, rel...)
	}

	// 2. Resources: system/cpus/cpu/state and components/component/cpu/utilization/state
	sysCPUPfx := gnmitest.Path("system", "cpus", "cpu[index=ALL]", "state")
	for bucket := range sysCPULeaves {
		for stat := range cpuStatIndex {
			checkKept("sys-cpu/"+bucket+"/"+stat, sysCPUPfx, bucket, stat)
		}
	}
	for _, rel := range [][]string{
		{"index"}, {"total"}, {"total", "interval"}, {"total", "min-time"},
		{"unknown", "instant"}, {"total", "instant", "extra"},
	} {
		checkDropped("sys-cpu-drop/"+strings.Join(rel, "/"), sysCPUPfx, rel...)
	}

	compCPUPfx := gnmitest.Path("components", "component[name=RE0]", "cpu", "utilization", "state")
	for stat := range cpuStatIndex {
		checkKept("comp-cpu/"+stat, compCPUPfx, stat)
	}
	for _, rel := range [][]string{
		{"interval"}, {"min-time"}, {"max-time"}, {"unknown"}, {"instant", "extra"},
	} {
		checkDropped("comp-cpu-drop/"+strings.Join(rel, "/"), compCPUPfx, rel...)
	}

	// 3. Optics: transceiver/physical-channels/channel/state and transceiver/state
	chanPfx := gnmitest.Path("components", "component[name=et-0/0/0]", "transceiver", "physical-channels", "channel[index=0]", "state")
	for leaf := range channelBools {
		checkKept("chan-bool/"+leaf, chanPfx, leaf)
	}
	for leaf := range channelInstant {
		checkKept("chan-inst/"+leaf, chanPfx, leaf, "instant")
	}
	for _, rel := range [][]string{
		{"description"}, {"index"}, {"output-frequency"}, {"target-output-power"},
		{"tx-laser"}, {"associated-optical-channel"},
		{"input-power", "avg"}, {"input-power", "min"}, {"input-power", "max"},
		{"input-power", "interval"}, {"input-power", "max-time"}, {"input-power", "min-time"},
	} {
		checkDropped("chan-drop/"+strings.Join(rel, "/"), chanPfx, rel...)
	}

	xcvrPfx := gnmitest.Path("components", "component[name=et-0/0/0]", "transceiver", "state")
	for leaf := range opticLeaves {
		checkKept("xcvr/"+leaf, xcvrPfx, leaf)
	}
	checkKept("xcvr/supply-voltage/instant", xcvrPfx, "supply-voltage", "instant")
	for leaf := range channelInstant {
		checkKept("xcvr/"+leaf+"/instant", xcvrPfx, leaf, "instant")
	}
	for _, rel := range [][]string{
		{"connector-type"}, {"date-code"}, {"enabled"}, {"vendor-rev"},
		{"ethernet-pmd-preconf"}, {"form-factor-preconf"}, {"module-functional-type"},
		{"otn-compliance-code"}, {"sonet-sdh-compliance-code"},
		{"supply-voltage", "avg"}, {"supply-voltage", "interval"}, {"supply-voltage", "max-time"},
	} {
		checkDropped("xcvr-drop/"+strings.Join(rel, "/"), xcvrPfx, rel...)
	}

	// 4. BGP: neighbors/neighbor/state/messages/{received,sent}
	bgpMsgBase := []string{"network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP]",
		"bgp", "neighbors", "neighbor[neighbor-address=10.0.0.1]", "state", "messages"}
	bgpRxPfx := gnmitest.Path(append(append([]string{}, bgpMsgBase...), "received")...)
	bgpTxPfx := gnmitest.Path(append(append([]string{}, bgpMsgBase...), "sent")...)
	for leaf := range bgpNeighborMsgRxLeaves {
		checkKept("bgp-msg-rx/"+leaf, bgpRxPfx, leaf)
	}
	for leaf := range bgpNeighborMsgTxLeaves {
		checkKept("bgp-msg-tx/"+leaf, bgpTxPfx, leaf)
	}
	for _, rel := range [][]string{{"OPEN"}, {"KEEPALIVE"}, {"ROUTE_REFRESH"}, {"last-notification-error-data"}, {"UPDATE", "extra"}} {
		checkDropped("bgp-msg-rx-drop/"+strings.Join(rel, "/"), bgpRxPfx, rel...)
		checkDropped("bgp-msg-tx-drop/"+strings.Join(rel, "/"), bgpTxPfx, rel...)
	}

	// 5. Pipeline: pipeline-counters and utilization/resources/resource
	pipeCntPfx := gnmitest.Path("components", "component[name=FPC0:NPU0]", "integrated-circuit", "pipeline-counters")
	for leaf := range pipelineDropReasons {
		checkKept("pipe-drop/"+leaf, pipeCntPfx, "drop", "state", leaf)
		checkKept("pipe-drop-lookup/"+leaf, pipeCntPfx, "drop", "lookup-block", "state", leaf)
	}
	for leaf := range pipelineFabricReasons {
		checkKept("pipe-fabric/"+leaf, pipeCntPfx, "drop", "fabric-block", "state", leaf)
	}
	for leaf := range pipelineErrorReasons {
		checkKept("pipe-err/"+leaf, pipeCntPfx, "errors", "state", leaf)
		checkKept("pipe-err-queue/"+leaf, pipeCntPfx, "errors", "queueing-block", "state", leaf)
	}
	for leaf := range pipelineControlPlaneReasons {
		checkKept("pipe-cp/"+leaf, pipeCntPfx, "control-plane-traffic", "state", leaf)
	}
	for leaf := range pipelineLookupPacketResources {
		checkKept("pipe-pkt/"+leaf, pipeCntPfx, "packet", "lookup-block", "state", leaf)
	}
	for _, rel := range [][]string{
		{"packet", "host-interface-block", "state", "in-packets"},
		{"packet", "lookup-block", "state", "in-packets"},
		{"drop", "unknown-block", "state", "no-route"},
		{"drop", "lookup-block", "state", "fabric-drops"},
		{"drop", "lookup-block", "state", "unlisted"},
		{"errors", "state", "unlisted"},
		{"control-plane-traffic", "state", "unlisted"},
		{"unknown-section", "state", "foo"},
	} {
		checkDropped("pipe-cnt-drop/"+strings.Join(rel, "/"), pipeCntPfx, rel...)
	}

	pipeAllowPfx := gnmitest.Path("components", "component[name=LC0]", "integrated-circuit", "utilization", "resources", "resource[name=ECMP/-/-]")
	for leaf := range pipelineResourceStateLeaves {
		checkKept("pipe-res-allowed/"+leaf, pipeAllowPfx, "state", leaf)
	}
	for _, rel := range [][]string{{"name"}, {"state", "free"}, {"state", "high-watermark"}, {"state", "used-threshold-upper"}} {
		checkDropped("pipe-res-allowed-drop/"+strings.Join(rel, "/"), pipeAllowPfx, rel...)
	}

	pipeDenyPfx := gnmitest.Path("components", "component[name=LC0]", "integrated-circuit", "utilization", "resources", "resource[name=UNLISTED_TABLE]")
	for leaf := range pipelineResourceStateLeaves {
		checkDropped("pipe-res-denied/"+leaf, pipeDenyPfx, "state", leaf)
	}
	pipeNoKeyPfx := gnmitest.Path("components", "component[name=LC0]", "integrated-circuit", "utilization", "resources", "resource")
	checkDropped("pipe-res-missing-key", pipeNoKeyPfx, "state", "used")

	// Duplicate "name" key on resource must conservatively keep the update so protobuf last-key-wins still runs.
	fieldBytes := func(b []byte, num protowire.Number, v []byte) []byte {
		return protowire.AppendBytes(protowire.AppendTag(b, num, protowire.BytesType), v)
	}
	fieldVarint := func(b []byte, num protowire.Number, v uint64) []byte {
		return protowire.AppendVarint(protowire.AppendTag(b, num, protowire.VarintType), v)
	}
	dupName := fieldBytes(fieldBytes(nil, 1, []byte("name")), 2, []byte("ipv4-lpm"))
	dupName2 := fieldBytes(fieldBytes(nil, 1, []byte("name")), 2, []byte("UNLISTED"))
	resElem := fieldBytes(fieldBytes(fieldBytes(nil, 1, []byte("resource")), 2, dupName), 2, dupName2)
	dupResPfx := fieldBytes(fieldBytes(fieldBytes(fieldBytes(fieldBytes(fieldBytes(nil,
		3, fieldBytes(nil, 1, []byte("components"))),
		3, fieldBytes(fieldBytes(nil, 1, []byte("component")), 2, fieldBytes(fieldBytes(nil, 1, []byte("name")), 2, []byte("LC0")))),
		3, fieldBytes(nil, 1, []byte("integrated-circuit"))),
		3, fieldBytes(nil, 1, []byte("utilization"))),
		3, fieldBytes(nil, 1, []byte("resources"))),
		3, resElem)
	dupResPath := fieldBytes(fieldBytes(nil, 3, fieldBytes(nil, 1, []byte("state"))), 3, fieldBytes(nil, 1, []byte("used")))
	dupResMsg := fieldBytes(nil, 1, fieldBytes(fieldBytes(nil, 2, dupResPfx), 4, fieldBytes(fieldBytes(nil, 1, dupResPath), 3, fieldVarint(nil, 3, 9))))
	if out, dropped := DropUnmodelled(nil, dupResMsg); dropped != 0 || len(out) != 0 {
		t.Errorf("duplicate resource name key: dropped=%d out=%d, want 0, 0 (conservative keep)", dropped, len(out))
	}
}
