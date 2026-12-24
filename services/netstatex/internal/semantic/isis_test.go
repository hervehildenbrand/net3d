package semantic

import (
	"fmt"
	"reflect"
	"slices"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

// isisPrefix builds the Junos-style notification prefix down to one adjacency,
// matching captures from lab-mx204-01 and lab-ptx10k-1.
func isisPrefix(iface string, level int, sysid string) *gnmipb.Path {
	return gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
		"protocol[identifier=ISIS][name=DEFAULT]", "isis", "interfaces",
		"interface[interface-id="+iface+"]", "levels",
		fmt.Sprintf("level[level-number=%d]", level), "adjacencies",
		"adjacency[system-id="+sysid+"]")
}

func leaflist(vals ...string) *gnmipb.TypedValue {
	elems := make([]*gnmipb.TypedValue, len(vals))
	for i, v := range vals {
		elems[i] = gnmitest.Str(v)
	}
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_LeaflistVal{LeaflistVal: &gnmipb.ScalarArray{Element: elems}}}
}

func TestNormalize_isisAdjacencyLeaves(t *testing.T) {
	const iface, level, sysid = "et-0/0/2.0", 2, "0000.0000.0001"
	prefix := isisPrefix(iface, level, sysid)
	base := Observation{Domain: DomainISIS, Interface: iface, NeighborKey: sysid, Extra: &Scope{Level: level}}

	withField := func(f Field, mutate func(*Observation)) Observation {
		o := base
		o.Field = f
		mutate(&o)
		return o
	}

	cases := []struct {
		leaf string
		val  *gnmipb.TypedValue
		want Observation
	}{
		{"adjacency-state", gnmitest.Str("UP"), withField(ISISAdjState, func(o *Observation) { o.Str = "UP" })},
		{"area-address", leaflist("49.0002"), withField(ISISAreaAddresses, func(o *Observation) { o.Strs = []string{"49.0002"} })},
		{"up-timestamp", gnmitest.Uint(1785365314000000000), withField(ISISUpTimestamp, func(o *Observation) { o.Uint = 1785365314000000000 })},
		{"adjacency-type", gnmitest.Str("openconfig-isis-types:LEVEL_2"), withField(ISISAdjType, func(o *Observation) { o.Str = "LEVEL_2" })},
		{"neighbor-ipv6-address", gnmitest.Str(""), withField(ISISNeighborIPv6, func(o *Observation) { o.Str = "" })},
	}
	for _, c := range cases {
		resp := gnmitest.Update(1_000_000_000, gnmitest.Path("state", c.leaf), c.val)
		resp.GetUpdate().Prefix = prefix
		r := Normalize("d", resp, recv)
		if len(r.Observations) != 1 {
			t.Fatalf("%s: observations = %d (unmapped %d, decode errors %d)", c.leaf, len(r.Observations), r.Unmapped, r.DecodeErrors)
		}
		got := r.Observations[0]
		c.want.Device, c.want.DeviceTS, c.want.RecvTS = "d", time.Unix(0, 1_000_000_000), recv
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s:\n got %+v\nwant %+v", c.leaf, got, c.want)
		}
	}
}

func TestNormalize_isisAdjacencyDeletes(t *testing.T) {
	const iface, level, sysid = "et-0/0/2.0", 2, "0000.0000.0001"
	cases := map[string]struct {
		path *gnmipb.Path
		want Observation
	}{
		// Deletes above "isis" also resolve to a device-wide adjacency
		// delete, gated by the protocol's identifier (module prefix stripped) being ISIS.
		"protocol": {gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=ISIS][name=DEFAULT]"),
			Observation{Domain: DomainISIS}},
		"protocols": {gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols"),
			Observation{Domain: DomainISIS}},
		"network-instance": {gnmitest.Path("network-instances", "network-instance[name=DEFAULT]"),
			Observation{Domain: DomainISIS}},

		"isis": {gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
			"protocol[identifier=ISIS][name=DEFAULT]", "isis"),
			Observation{Domain: DomainISIS}},
		"interfaces": {gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
			"protocol[identifier=ISIS][name=DEFAULT]", "isis", "interfaces"),
			Observation{Domain: DomainISIS}},
		"interface[i]": {gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
			"protocol[identifier=ISIS][name=DEFAULT]", "isis", "interfaces", "interface[interface-id="+iface+"]"),
			Observation{Domain: DomainISIS, Interface: iface}},
		"levels": {gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
			"protocol[identifier=ISIS][name=DEFAULT]", "isis", "interfaces", "interface[interface-id="+iface+"]", "levels"),
			Observation{Domain: DomainISIS, Interface: iface}},
		"level[n]": {gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
			"protocol[identifier=ISIS][name=DEFAULT]", "isis", "interfaces", "interface[interface-id="+iface+"]", "levels",
			fmt.Sprintf("level[level-number=%d]", level)),
			Observation{Domain: DomainISIS, Interface: iface, Extra: &Scope{Level: level}}},
		"adjacencies": {gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
			"protocol[identifier=ISIS][name=DEFAULT]", "isis", "interfaces", "interface[interface-id="+iface+"]", "levels",
			fmt.Sprintf("level[level-number=%d]", level), "adjacencies"),
			Observation{Domain: DomainISIS, Interface: iface, Extra: &Scope{Level: level}}},
		"adjacency[s]": {gnmitest.Path(pathElemsAdjacency(iface, level, sysid)...),
			Observation{Domain: DomainISIS, Interface: iface, NeighborKey: sysid, Extra: &Scope{Level: level}}},
		"adjacency[s]/state": {gnmitest.Path(append(pathElemsAdjacency(iface, level, sysid), "state")...),
			Observation{Domain: DomainISIS, Interface: iface, NeighborKey: sysid, Extra: &Scope{Level: level}}},
		"state/adjacency-state": {gnmitest.Path(append(pathElemsAdjacency(iface, level, sysid), "state", "adjacency-state")...),
			Observation{Domain: DomainISIS, Interface: iface, NeighborKey: sysid, Extra: &Scope{Level: level}}},
		"state/neighbor-ipv4-address": {gnmitest.Path(append(pathElemsAdjacency(iface, level, sysid), "state", "neighbor-ipv4-address")...),
			Observation{Domain: DomainISIS, Interface: iface, NeighborKey: sysid, Field: ISISNeighborIPv4, Extra: &Scope{Level: level}}},
	}
	for name, c := range cases {
		r := Normalize("d", gnmitest.Delete(5, c.path), recv)
		if len(r.Observations) != 1 {
			t.Fatalf("%s: observations = %d (unmapped %d)", name, len(r.Observations), r.Unmapped)
		}
		got := r.Observations[0]
		c.want.Device, c.want.DeviceTS, c.want.RecvTS, c.want.Delete = "d", time.Unix(0, 5), recv, true
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s:\n got %+v\nwant %+v", name, got, c.want)
		}
	}

	// The identifier must match: a non-IS-IS protocol delete must not resolve to an
	// IS-IS adjacency delete.
	other := gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP][name=DEFAULT]")
	if r := Normalize("d", gnmitest.Delete(5, other), recv); len(r.Observations) != 0 || r.Unmapped != 1 {
		t.Fatalf("non-ISIS protocol delete: observations=%d unmapped=%d, want 0 and 1", len(r.Observations), r.Unmapped)
	}
}

func pathElemsAdjacency(iface string, level int, sysid string) []string {
	return []string{"network-instances", "network-instance[name=DEFAULT]", "protocols",
		"protocol[identifier=ISIS][name=DEFAULT]", "isis", "interfaces", "interface[interface-id=" + iface + "]", "levels",
		fmt.Sprintf("level[level-number=%d]", level), "adjacencies", "adjacency[system-id=" + sysid + "]"}
}

func TestNormalize_isisUnmodelled(t *testing.T) {
	prefix := isisPrefix("et-0/0/2.0", 2, "0000.0000.0001")

	// packet-counters is a sibling of adjacencies under levels/level, not below it.
	pc := gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
		"protocol[identifier=ISIS][name=DEFAULT]", "isis", "interfaces", "interface[interface-id=et-0/0/2.0]",
		"levels", "level[level-number=2]", "packet-counters", "state", "iih-in")
	if r := Normalize("d", gnmitest.Update(1, pc, gnmitest.Uint(1)), recv); len(r.Observations) != 0 || r.Unmapped != 1 {
		t.Fatalf("packet-counters: observations=%d unmapped=%d", len(r.Observations), r.Unmapped)
	}

	// A device-level hostname leaf, with no network-instances prefix at all.
	hostname := gnmitest.Path("hostname", "state", "hostname")
	if r := Normalize("d", gnmitest.Update(1, hostname, gnmitest.Str("x")), recv); len(r.Observations) != 0 || r.Unmapped != 1 {
		t.Fatalf("hostname: observations=%d unmapped=%d", len(r.Observations), r.Unmapped)
	}

	// LSDB paths map to the lsdb domain.
	lsdb := gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
		"protocol[identifier=ISIS][name=DEFAULT]", "isis", "levels", "level[level-number=2]",
		"link-state-database", "lsp[lsp-id=0000.0000.0007.00-00]", "state", "sequence-number")
	if r := Normalize("d", gnmitest.Update(1, lsdb, gnmitest.Uint(1)), recv); len(r.Observations) != 1 || r.Unmapped != 0 ||
		r.Observations[0].Domain != DomainLSDB || r.Observations[0].Field != LSDBSequence {
		t.Fatalf("lsdb: observations=%+v unmapped=%d, want one lsdb sequence", r.Observations, r.Unmapped)
	}

	// The LSDB leaves of the capture that NetStateX does not model: the
	// header, the TLV type leaves, key-repeat leaves, link-id, unmodelled TLVs and
	// an empty-prefix orphan (the hostname orphan is the hostname case above).
	capab := []string{"tlvs", "tlv[type=ROUTER_CAPABILITIES]", "router-capabilities", "capability[instance-number=1]"}
	srgb := below(capab, "subtlvs", "subtlv[type=TLV242_SR_CAPABILITY]", "segment-routing-capability",
		"srgb-descriptors", "srgb-descriptor[range=65536]")
	nbr := []string{"tlvs", "tlv[type=EXTENDED_IS_REACHABILITY]", "extended-is-reachability", "neighbors", "neighbor[system-id=0000.0000.0008]"}
	inst := below(nbr, "instances", "instance[id=0]")
	adjSID := below(inst, "subtlvs", "subtlv[type=TLV22_ADJ_SID]", "adjacency-sids", "adjacency-sid[value=19]")
	pfx := []string{"tlvs", "tlv[type=EXTENDED_IPV4_REACHABILITY]", "extended-ipv4-reachability", "prefixes", "prefix[prefix=192.0.2.45/32]"}
	pfxSID := below(pfx, "subtlvs", "subtlv[type=TLV135_PREFIX_SID]", "prefix-sids", "prefix-sid[value=7]")
	lsdbUnmodelled := [][]string{
		{"lsp-id"}, {"state", "remaining-lifetime"},
		{"tlvs", "tlv[type=DYNAMIC_NAME]", "state", "type"},
		{"tlvs", "tlv[type=AREA_ADDRESSES]", "area-address", "state", "address"},
		below(capab, "instance-number"), below(capab, "state", "instance-number"),
		below(srgb, "range"), below(srgb, "state", "range"),
		below(nbr, "system-id"), below(nbr, "state", "system-id"), below(inst, "id"),
		below(inst, "subtlvs", "subtlv[type=TLV22_ADJ_SID]", "state", "type"),
		below(inst, "subtlvs", "subtlv[type=TLV22_IPV4_INTERFACE_INDEX]", "link-id", "state", "local"),
		below(adjSID, "value"), below(adjSID, "state", "value"),
		below(pfx, "prefix"), below(pfx, "state", "prefix"), below(pfx, "state", "s-bit"),
		below(pfxSID, "value"), below(pfxSID, "state", "value"),
	}
	for _, rel := range lsdbUnmodelled {
		resp := gnmitest.Update(1, gnmitest.Path(rel...), gnmitest.Str("x"))
		resp.GetUpdate().Prefix = gnmitest.Path(lspElems...)
		if r := Normalize("d", resp, recv); len(r.Observations) != 0 || r.Unmapped != 1 {
			t.Errorf("%v: observations=%+v unmapped=%d, want Unmapped", rel, r.Observations, r.Unmapped)
		}
	}
	orphan := gnmitest.Path("ipv4-interface-address", "state", "address")
	if r := Normalize("d", gnmitest.Update(1, orphan, leaflist("203.0.113.180")), recv); len(r.Observations) != 0 || r.Unmapped != 1 {
		t.Fatalf("orphan: observations=%d unmapped=%d", len(r.Observations), r.Unmapped)
	}

	// The 13 leaves of the 19-leaf adjacency state container NetStateX does not model.
	unmodelled := []string{
		"system-id", "neighbor-snpa", "local-extended-circuit-id", "neighbor-extended-circuit-id",
		"priority", "restart-support", "restart-suppress", "restart-status", "multi-topology",
		"neighbor-circuit-type", "dis-system-id", "topology", "nlpid",
	}
	if len(unmodelled) != 13 {
		t.Fatalf("test bug: %d leaf names, want 13", len(unmodelled))
	}
	var unmapped int
	for _, leaf := range unmodelled {
		resp := gnmitest.Update(1, gnmitest.Path("state", leaf), gnmitest.Str("x"))
		resp.GetUpdate().Prefix = prefix
		r := Normalize("d", resp, recv)
		if len(r.Observations) != 0 {
			t.Errorf("%s: got an observation, want Unmapped: %+v", leaf, r.Observations)
		}
		unmapped += r.Unmapped
	}
	if unmapped != len(unmodelled) {
		t.Fatalf("unmapped = %d, want %d", unmapped, len(unmodelled))
	}
}

// lspElems is the joined path down to one LSP: the Junos notification prefix of
// the LSDB capture, sanitized.
const lspID = "0000.0000.0007.00-00"

var lspElems = []string{"network-instances", "network-instance[name=DEFAULT]", "protocols",
	"protocol[identifier=ISIS][name=DEFAULT]", "isis", "levels", "level[level-number=2]",
	"link-state-database", "lsp[lsp-id=" + lspID + "]"}

// below returns base extended by elems, never sharing base's backing array.
func below(base []string, elems ...string) []string { return slices.Concat(base, elems) }

type lsdbCase struct {
	name string
	rel  []string // path below the LSP
	val  *gnmipb.TypedValue
	want Observation // Domain, Device, Level, LSP and the timestamps are filled in
}

// checkLSDBUpdates sends each case as one update under the LSP prefix, the way
// Junos splits prefix and path, and wants exactly its Observation back.
func checkLSDBUpdates(t *testing.T, cases []lsdbCase) {
	t.Helper()
	for _, c := range cases {
		resp := gnmitest.Update(1_000_000_000, gnmitest.Path(c.rel...), c.val)
		resp.GetUpdate().Prefix = gnmitest.Path(lspElems...)
		r := Normalize("d", resp, recv)
		if len(r.Observations) != 1 {
			t.Errorf("%s: observations = %d (unmapped %d, decode errors %d)", c.name, len(r.Observations), r.Unmapped, r.DecodeErrors)
			continue
		}
		c.want.Domain, c.want.Device = DomainLSDB, "d"
		if c.want.Extra == nil {
			c.want.Extra = &Scope{}
		}
		c.want.Extra.Level, c.want.Extra.LSP = 2, lspID
		c.want.DeviceTS, c.want.RecvTS = time.Unix(0, 1_000_000_000), recv
		if got := r.Observations[0]; !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s:\n got %+v\nwant %+v", c.name, got, c.want)
		}
	}
}

func TestNormalize_lsdbNodeLeaves(t *testing.T) {
	capab := []string{"tlvs", "tlv[type=ROUTER_CAPABILITIES]", "router-capabilities", "capability[instance-number=1]"}
	srCap := below(capab, "subtlvs", "subtlv[type=TLV242_SR_CAPABILITY]", "segment-routing-capability")
	checkLSDBUpdates(t, []lsdbCase{
		{"sequence", []string{"state", "sequence-number"}, gnmitest.Uint(59573),
			Observation{Field: LSDBSequence, Uint: 59573}},
		{"hostname", []string{"tlvs", "tlv[type=DYNAMIC_NAME]", "hostname", "state", "hostname"}, leaflist("node-07"),
			Observation{Field: LSDBHostname, Strs: []string{"node-07"}}},
		{"router-id", below(capab, "state", "router-id"), gnmitest.Str("192.0.2.23"),
			Observation{Field: LSDBRouterID, Str: "192.0.2.23"}},
		{"srgb", below(srCap, "srgb-descriptors", "srgb-descriptor[range=65536]", "state", "label"), gnmitest.Uint(900000),
			Observation{Field: LSDBSRGBLabel, Extra: &Scope{Key: "65536"}, Uint: 900000}},
		{"sr flags", below(srCap, "state", "flags"), leaflist("IPV4_MPLS"),
			Observation{Field: LSDBSRFlags, Strs: []string{"IPV4_MPLS"}}},
		{"sr algorithms", below(capab, "subtlvs", "subtlv[type=TLV242_SR_ALGORITHM]", "segment-routing-algorithms", "state", "algorithm"),
			leaflist("SPF", "STRICT_SPF"), Observation{Field: LSDBSRAlgorithms, Strs: []string{"SPF", "STRICT_SPF"}}},
	})
}

func TestNormalize_lsdbNeighborAndAdjSID(t *testing.T) {
	const sysid = "0000.0000.0008"
	inst := []string{"tlvs", "tlv[type=EXTENDED_IS_REACHABILITY]", "extended-is-reachability", "neighbors",
		"neighbor[system-id=" + sysid + "]", "instances", "instance[id=0]"}
	adjSID := below(inst, "subtlvs", "subtlv[type=TLV22_ADJ_SID]", "adjacency-sids", "adjacency-sid[value=19]", "state")
	checkLSDBUpdates(t, []lsdbCase{
		{"metric", below(inst, "state", "metric"), gnmitest.Uint(10000),
			Observation{Field: LSDBMetric, NeighborKey: sysid, Uint: 10000}},
		{"local addresses", below(inst, "subtlvs", "subtlv[type=TLV22_IPV4_INTERFACE_ADDRESS]", "ipv4-interface-address", "state", "address"),
			leaflist("198.51.100.9"), Observation{Field: LSDBLocalAddrs, NeighborKey: sysid, Strs: []string{"198.51.100.9"}}},
		{"neighbor addresses", below(inst, "subtlvs", "subtlv[type=TLV22_IPV4_NEIGHBOR_ADDRESS]", "ipv4-neighbor-address", "state", "address"),
			leaflist("198.51.100.8"), Observation{Field: LSDBNeighborAddrs, NeighborKey: sysid, Strs: []string{"198.51.100.8"}}},
		{"adj-SID flags", below(adjSID, "flags"), leaflist("VALUE", "LOCAL"),
			Observation{Field: LSDBAdjSIDFlags, NeighborKey: sysid, Extra: &Scope{Key: "19"}, Strs: []string{"VALUE", "LOCAL"}}},
		{"adj-SID weight", below(adjSID, "weight"), gnmitest.Uint(0),
			Observation{Field: LSDBAdjSIDWeight, NeighborKey: sysid, Extra: &Scope{Key: "19"}}},
	})
}

func TestNormalize_lsdbPrefixAndPrefixSID(t *testing.T) {
	const prefix = "192.0.2.45/32"
	pfx := []string{"tlvs", "tlv[type=EXTENDED_IPV4_REACHABILITY]", "extended-ipv4-reachability", "prefixes", "prefix[prefix=" + prefix + "]"}
	sid := below(pfx, "subtlvs", "subtlv[type=TLV135_PREFIX_SID]", "prefix-sids", "prefix-sid[value=7]", "state")
	checkLSDBUpdates(t, []lsdbCase{
		{"metric", below(pfx, "state", "metric"), gnmitest.Uint(10),
			Observation{Field: LSDBMetric, Extra: &Scope{Prefix: prefix}, Uint: 10}},
		{"prefix-SID flags", below(sid, "flags"), leaflist("NODE"),
			Observation{Field: LSDBPrefixSIDFlags, Extra: &Scope{Prefix: prefix, Key: "7"}, Strs: []string{"NODE"}}},
		{"prefix-SID algorithm", below(sid, "algorithm"), gnmitest.Uint(0),
			Observation{Field: LSDBPrefixSIDAlgorithm, Extra: &Scope{Prefix: prefix, Key: "7"}}},
	})
}

// One row per path of the LSDB delete scopes, plus a descendant for each
// "and below" row: a delete resolves to its deepest recognised ancestor.
func TestNormalize_lsdbDeleteScopes(t *testing.T) {
	const sysid, prefix = "0000.0000.0008", "192.0.2.45/32"
	lsp := lspElems
	dynName := below(lsp, "tlvs", "tlv[type=DYNAMIC_NAME]")
	rcTLV := below(lsp, "tlvs", "tlv[type=ROUTER_CAPABILITIES]")
	capab := below(rcTLV, "router-capabilities", "capability[instance-number=1]")
	srgbs := below(capab, "subtlvs", "subtlv[type=TLV242_SR_CAPABILITY]", "segment-routing-capability", "srgb-descriptors")
	isTLV := below(lsp, "tlvs", "tlv[type=EXTENDED_IS_REACHABILITY]")
	nbrs := below(isTLV, "extended-is-reachability", "neighbors")
	nbr := below(nbrs, "neighbor[system-id="+sysid+"]")
	inst := below(nbr, "instances", "instance[id=0]")
	adjSIDs := below(inst, "subtlvs", "subtlv[type=TLV22_ADJ_SID]")
	ipTLV := below(lsp, "tlvs", "tlv[type=EXTENDED_IPV4_REACHABILITY]")
	pfxs := below(ipTLV, "extended-ipv4-reachability", "prefixes")
	pfx := below(pfxs, "prefix[prefix="+prefix+"]")
	pfxSIDs := below(pfx, "subtlvs", "subtlv[type=TLV135_PREFIX_SID]")

	onLSP := func(f Field) Observation { return Observation{Field: f, Extra: &Scope{Level: 2, LSP: lspID}} }
	onNbr := func(f Field, key string) Observation {
		o := onLSP(f)
		o.NeighborKey = sysid
		o.Extra.Key = key
		return o
	}
	onPfx := func(f Field, key string) Observation {
		o := onLSP(f)
		o.Extra.Prefix, o.Extra.Key = prefix, key
		return o
	}
	srgb := Observation{Field: LSDBSRGBLabel, Extra: &Scope{Level: 2, LSP: lspID, Key: "65536"}}
	cases := []struct {
		name string
		path []string
		want Observation // Domain, Device, timestamps and Delete are filled in
	}{
		{"levels", lsp[:6], Observation{}},
		{"level", lsp[:7], Observation{Extra: &Scope{Level: 2}}},
		{"link-state-database", lsp[:8], Observation{Extra: &Scope{Level: 2}}},
		{"lsp", lsp, onLSP("")},
		{"lsp/tlvs", below(lsp, "tlvs"), onLSP("")},
		{"tlv[DYNAMIC_NAME]", dynName, onLSP(LSDBHostname)},
		{"tlv[DYNAMIC_NAME]/hostname/state", below(dynName, "hostname", "state"), onLSP(LSDBHostname)},
		{"tlv[ROUTER_CAPABILITIES]", rcTLV, onLSP(LSDBRouterCap)},
		{"router-capabilities", below(rcTLV, "router-capabilities"), onLSP(LSDBRouterCap)},
		{"capability", capab, onLSP(LSDBRouterCap)},
		{"srgb-descriptors", srgbs, onLSP(LSDBSRGBLabel)},
		{"srgb-descriptor", below(srgbs, "srgb-descriptor[range=65536]"), srgb},
		{"srgb-descriptor/state/label", below(srgbs, "srgb-descriptor[range=65536]", "state", "label"), srgb},
		{"tlv[EXTENDED_IS_REACHABILITY]", isTLV, onLSP(LSDBNeighbor)},
		{"neighbors", nbrs, onLSP(LSDBNeighbor)},
		{"neighbor", nbr, onNbr(LSDBNeighbor, "")},
		{"instances", below(nbr, "instances"), onNbr(LSDBNeighbor, "")},
		{"instance", inst, onNbr(LSDBNeighbor, "")},
		{"subtlv[TLV22_ADJ_SID]", adjSIDs, onNbr(LSDBAdjSID, "")},
		{"adjacency-sids", below(adjSIDs, "adjacency-sids"), onNbr(LSDBAdjSID, "")},
		{"adjacency-sid", below(adjSIDs, "adjacency-sids", "adjacency-sid[value=19]"), onNbr(LSDBAdjSID, "19")},
		{"adjacency-sid/state/flags", below(adjSIDs, "adjacency-sids", "adjacency-sid[value=19]", "state", "flags"), onNbr(LSDBAdjSID, "19")},
		{"subtlv[TLV22_IPV4_INTERFACE_ADDRESS]", below(inst, "subtlvs", "subtlv[type=TLV22_IPV4_INTERFACE_ADDRESS]"), onNbr(LSDBLocalAddrs, "")},
		{"subtlv[TLV22_IPV4_NEIGHBOR_ADDRESS]/.../address", below(inst, "subtlvs", "subtlv[type=TLV22_IPV4_NEIGHBOR_ADDRESS]",
			"ipv4-neighbor-address", "state", "address"), onNbr(LSDBNeighborAddrs, "")},
		{"tlv[EXTENDED_IPV4_REACHABILITY]", ipTLV, onLSP(LSDBPrefix)},
		{"prefixes", pfxs, onLSP(LSDBPrefix)},
		{"prefix", pfx, onPfx(LSDBPrefix, "")},
		{"subtlv[TLV135_PREFIX_SID]", pfxSIDs, onPfx(LSDBPrefixSID, "")},
		{"prefix-sids", below(pfxSIDs, "prefix-sids"), onPfx(LSDBPrefixSID, "")},
		{"prefix-sid", below(pfxSIDs, "prefix-sids", "prefix-sid[value=7]"), onPfx(LSDBPrefixSID, "7")},
		{"prefix-sid/state/algorithm", below(pfxSIDs, "prefix-sids", "prefix-sid[value=7]", "state", "algorithm"), onPfx(LSDBPrefixSID, "7")},
	}
	for _, c := range cases {
		r := Normalize("d", gnmitest.Delete(5, gnmitest.Path(c.path...)), recv)
		if len(r.Observations) != 1 {
			t.Errorf("%s: observations = %d (unmapped %d)", c.name, len(r.Observations), r.Unmapped)
			continue
		}
		c.want.Domain, c.want.Device, c.want.DeviceTS, c.want.RecvTS, c.want.Delete = DomainLSDB, "d", time.Unix(0, 5), recv, true
		if got := r.Observations[0]; !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s:\n got %+v\nwant %+v", c.name, got, c.want)
		}
	}

	// Everything else is Unmapped: the header, TLV type leaves, link-id, unmodelled TLVs.
	for name, p := range map[string][]string{
		"lsp/state":                  below(lsp, "state"),
		"tlv/state/type":             below(isTLV, "state", "type"),
		"link-id":                    below(inst, "subtlvs", "subtlv[type=TLV22_IPV4_INTERFACE_INDEX]"),
		"tlv[AREA_ADDRESSES]":        below(lsp, "tlvs", "tlv[type=AREA_ADDRESSES]"),
		"neighbor/system-id (a key)": below(nbr, "system-id"),
	} {
		if r := Normalize("d", gnmitest.Delete(5, gnmitest.Path(p...)), recv); len(r.Observations) != 0 || r.Unmapped != 1 {
			t.Errorf("%s: observations=%+v unmapped=%d, want Unmapped", name, r.Observations, r.Unmapped)
		}
	}
}

// Entity Fields are delete scopes only: their values arrive on their leaves, so
// an update on the entity's own path is Unmapped.
func TestNormalize_lsdbEntityUpdateIsUnmapped(t *testing.T) {
	nbr := []string{"tlvs", "tlv[type=EXTENDED_IS_REACHABILITY]", "extended-is-reachability", "neighbors", "neighbor[system-id=0000.0000.0008]"}
	pfx := []string{"tlvs", "tlv[type=EXTENDED_IPV4_REACHABILITY]", "extended-ipv4-reachability", "prefixes", "prefix[prefix=192.0.2.45/32]"}
	for name, rel := range map[string][]string{
		"router capability": {"tlvs", "tlv[type=ROUTER_CAPABILITIES]", "router-capabilities", "capability[instance-number=1]"},
		"neighbor":          nbr,
		"adj-SID": below(nbr, "instances", "instance[id=0]", "subtlvs", "subtlv[type=TLV22_ADJ_SID]",
			"adjacency-sids", "adjacency-sid[value=19]"),
		"prefix":     pfx,
		"prefix-SID": below(pfx, "subtlvs", "subtlv[type=TLV135_PREFIX_SID]", "prefix-sids", "prefix-sid[value=7]"),
	} {
		resp := gnmitest.Update(1, gnmitest.Path(rel...), gnmitest.Str("x"))
		resp.GetUpdate().Prefix = gnmitest.Path(lspElems...)
		if r := Normalize("d", resp, recv); len(r.Observations) != 0 || r.Unmapped != 1 {
			t.Errorf("%s: observations=%+v unmapped=%d, want Unmapped", name, r.Observations, r.Unmapped)
		}
	}
}
