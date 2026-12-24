package semantic

import (
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
)

const iosxrFIBCommonOrigin = "Cisco-IOS-XR-fib-common-oper"

func init() {
	RegisterClassifier("network-instances", classifyForwarding)
	RegisterClassifier("Sysdb", classifyEOSSysdbL3Intf)
	RegisterClassifier("Shark", classifyEOSRouteSummary)
	RegisterNotificationNormalizer(iosxrFIBCommonOrigin, "", normalizeIOSXRFIBSummary)
}

var fwdNIStateLeaves = map[string]Field{
	"type":                FwdNIType,
	"enabled":             FwdNIEnabled,
	"route-distinguisher": FwdNIRouteDistinguisher,
	"description":         FwdNIDescription,
}

var fwdAFTSummarySections = map[string]Field{
	"ipv4-unicast":    FwdIPv4UnicastEntries,
	"ipv6-unicast":    FwdIPv6UnicastEntries,
	"mpls":            FwdMPLSEntries,
	"next-hops":       FwdNextHopEntries,
	"next-hop-groups": FwdNextHopGroupEntries,
	"mac-entries":     FwdMACEntries,
	"mac":             FwdMACEntries,
}

var fwdAFTSummaryStateLeaves = map[string]Field{
	"ipv4-unicast-entries":   FwdIPv4UnicastEntries,
	"ipv6-unicast-entries":   FwdIPv6UnicastEntries,
	"mpls-entries":           FwdMPLSEntries,
	"next-hop-entries":       FwdNextHopEntries,
	"next-hop-group-entries": FwdNextHopGroupEntries,
	"mac-entries":            FwdMACEntries,
}

// iosxrFIBSummaryLeaves are the modelled leaves under the IOS-XR FIB summary.
// DropUnmodelled keeps exactly these.
var iosxrFIBSummaryLeaves = map[string]Field{
	"routes":                FwdIPv4UnicastEntries, // ipv4; iosxrFIBRouteFields has the field per protocol
	"next-hops":             FwdNextHopEntries,
	"load-sharing-elements": FwdNextHopGroupEntries,
	"cef-route-drops":       FwdFIBAnomalies,
	"unresolved-entries":    FwdFIBAnomalies,
	"incomplete-next-hops":  FwdFIBAnomalies,
}

var iosxrFIBRouteFields = map[string]Field{
	"ipv4": FwdIPv4UnicastEntries,
	"ipv6": FwdIPv6UnicastEntries,
	"mpls": FwdMPLSEntries,
}

// classifyForwarding maps OpenConfig network-instance state and AFT summary/sync
// leaves under /network-instances/network-instance[name=NI]/... into DomainForwarding.
// It deliberately never matches protocols/..., interfaces/..., full FIB entry lists
// (ipv4-entry, ipv6-entry, label-entry), or bare network-instance deletes belonging
// to BGP/IS-IS/OSPF.
func classifyForwarding(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 3 || name(elems[1]) != "network-instance" {
		return Observation{}, false
	}
	ni := elems[1].GetKey()["name"]
	if ni == "" || strings.HasPrefix(ni, "**") {
		return Observation{}, false
	}
	rest := elems[2:]
	switch name(rest[0]) {
	case "state":
		if len(rest) == 1 {
			return Observation{Domain: DomainForwarding, Interface: ni, Field: FwdNIEntity}, true
		}
		if len(rest) == 2 {
			if f, ok := fwdNIStateLeaves[name(rest[1])]; ok {
				return Observation{Domain: DomainForwarding, Interface: ni, Field: f}, true
			}
		}
	case "afts":
		if len(rest) < 2 {
			return Observation{}, false
		}
		switch name(rest[1]) {
		case "state-synced":
			if len(rest) == 2 {
				return Observation{Domain: DomainForwarding, Interface: ni, Field: FwdAFTStateSynced}, true
			}
			if len(rest) == 4 && name(rest[2]) == "state" {
				switch name(rest[3]) {
				case "aft-state-synced", "state-synced":
					return Observation{Domain: DomainForwarding, Interface: ni, Field: FwdAFTStateSynced}, true
				case "ipv4-unicast":
					return Observation{Domain: DomainForwarding, Interface: ni, Field: FwdAFTStateSynced, Extra: &Scope{AFI: "ipv4"}}, true
				case "ipv6-unicast":
					return Observation{Domain: DomainForwarding, Interface: ni, Field: FwdAFTStateSynced, Extra: &Scope{AFI: "ipv6"}}, true
				}
			}
		case "aft-summaries":
			if len(rest) == 4 && name(rest[2]) == "state" {
				if f, ok := fwdAFTSummaryStateLeaves[name(rest[3])]; ok {
					return Observation{Domain: DomainForwarding, Interface: ni, Field: f}, true
				}
			}
			if len(rest) == 5 && name(rest[3]) == "state" {
				if f, ok := fwdAFTSummarySections[name(rest[2])]; ok {
					switch name(rest[4]) {
					case "count", "active-entries", "entries":
						return Observation{Domain: DomainForwarding, Interface: ni, Field: f}, true
					}
				}
			}
		}
	}
	return Observation{}, false
}

type xrFIBKey struct {
	node  string
	proto string
	vrf   string
}

type xrFIBAnomAcc struct {
	anomalies uint64
	hasAny    bool
}

func extractIOSXRFIBPath(elems []*gnmipb.PathElem) (node, proto, vrf, leaf string, ok bool) {
	// /fib/nodes/node[node-name=N]/protocols/protocol[protocol-name=P]/vrfs/vrf[vrf-name=V]/summary/<leaf>
	if len(elems) != 9 || name(elems[0]) != "fib" || name(elems[1]) != "nodes" || name(elems[2]) != "node" ||
		name(elems[3]) != "protocols" || name(elems[4]) != "protocol" ||
		name(elems[5]) != "vrfs" || name(elems[6]) != "vrf" || name(elems[7]) != "summary" {
		return "", "", "", "", false
	}
	node = elems[2].GetKey()["node-name"]
	proto = strings.ToLower(elems[4].GetKey()["protocol-name"])
	vrf = elems[6].GetKey()["vrf-name"]
	if node == "" || proto == "" || vrf == "" || strings.HasPrefix(vrf, "**") {
		return "", "", "", "", false
	}
	if vrf == "default" {
		vrf = "DEFAULT"
	}
	return node, proto, vrf, name(elems[8]), true
}

// normalizeIOSXRFIBSummary decodes native Cisco-IOS-XR-fib-common-oper per-VRF
// FIB summaries into DomainForwarding observations without subscribing to full FIB tables.
func normalizeIOSXRFIBSummary(base Observation, n *gnmipb.Notification) (Result, bool) {
	var r Result
	var joinBuf [maxPathElems]*gnmipb.PathElem
	pe := n.GetPrefix().GetElem()
	var pfxBuf []*gnmipb.PathElem
	if len(pe) > 0 && len(pe) < len(joinBuf) {
		copy(joinBuf[:], pe)
		pfxBuf = joinBuf[:len(pe)]
	}

	var anomOrder []xrFIBKey
	anomByKey := map[xrFIBKey]*xrFIBAnomAcc{}

	for _, u := range n.GetUpdate() {
		elems := joinWithPrefix(pfxBuf, pe, u.GetPath().GetElem())
		node, proto, vrf, leaf, ok := extractIOSXRFIBPath(elems)
		if !ok {
			r.Unmapped++
			continue
		}
		routes, protoOK := iosxrFIBRouteFields[proto]
		field, leafOK := iosxrFIBSummaryLeaves[leaf]
		if !protoOK || !leafOK {
			r.Unmapped++
			continue
		}
		switch {
		case leaf == "routes":
			field = routes
		case field == FwdFIBAnomalies:
			v, err := gnmi.Uint(u.GetVal())
			if err != nil {
				recordDecodeError(&r, FwdFIBAnomalies, u.GetVal(), err)
				continue
			}
			k := xrFIBKey{node: node, proto: proto, vrf: vrf}
			acc := anomByKey[k]
			if acc == nil {
				acc = &xrFIBAnomAcc{}
				anomByKey[k] = acc
				anomOrder = append(anomOrder, k)
			}
			acc.anomalies += v
			acc.hasAny = true
			continue
		}

		o := base
		o.Domain = DomainForwarding
		o.Interface = vrf
		o.Field = field
		o.Extra = &Scope{Key: node, AFI: proto}
		if err := decodeSpec(&o, fieldSpecs[field], u.GetVal()); err != nil {
			recordDecodeError(&r, field, u.GetVal(), err)
			continue
		}
		r.Observations = append(r.Observations, o)
	}

	for _, k := range anomOrder {
		acc := anomByKey[k]
		if !acc.hasAny {
			continue
		}
		o := base
		o.Domain = DomainForwarding
		o.Interface = k.vrf
		o.Field = FwdFIBAnomalies
		o.Uint = acc.anomalies
		o.Extra = &Scope{Key: k.node, AFI: k.proto}
		r.Observations = append(r.Observations, o)
	}

	for range n.GetDelete() {
		r.Unmapped++
	}
	return r, true
}

// classifyEOSSysdbL3Intf maps eos_native /Sysdb/l3/intf/input/status/system/intfStatus/<iface>/{vrf,vrfId}
// into DomainForwarding so EOS vrfId-keyed route summaries can be joined cleanly onto VRF names.
func classifyEOSSysdbL3Intf(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 8 || name(elems[1]) != "l3" || name(elems[2]) != "intf" ||
		name(elems[3]) != "input" || name(elems[4]) != "status" ||
		name(elems[5]) != "system" || name(elems[6]) != "intfStatus" {
		return Observation{}, false
	}
	last := name(elems[len(elems)-1])
	if len(elems) >= 9 && (last == "vrf" || last == "vrfId") {
		iface := joinElemNames(elems[7 : len(elems)-1])
		if iface == "" {
			return Observation{}, false
		}
		field := FwdIntfVRFName
		if last == "vrfId" {
			field = FwdIntfVRFID
		}
		return Observation{Domain: DomainForwarding, Interface: iface, Field: field}, true
	}
	if len(elems) >= 9 && (last == "name" || last == "intfId") {
		return Observation{}, false
	}
	iface := joinElemNames(elems[7:])
	if iface == "" {
		return Observation{}, false
	}
	return Observation{Domain: DomainForwarding, Interface: iface, Field: FwdIntfVRFEntity}, true
}

func joinElemNames(elems []*gnmipb.PathElem) string {
	if len(elems) == 1 {
		return elems[0].GetName()
	}
	var b strings.Builder
	for i, e := range elems {
		seg := e.GetName()
		if seg == "" {
			return ""
		}
		if i > 0 {
			b.WriteByte('/')
		}
		b.WriteString(seg)
	}
	return b.String()
}

// classifyEOSRouteSummary maps eos_native /Shark/routing/routeSummary/aggregated/vrfRouteSummary[vrfId=N]/
// {v4RouteCount,v6RouteCount}[key__type=T]/... summary buckets into DomainForwarding.
// Supports both EOS 4.34/4.36 (prioritiesCount/counter[counterKey=K]/counterValue) and EOS 4.28 (count).
func classifyEOSRouteSummary(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 5 || name(elems[1]) != "routing" || name(elems[2]) != "routeSummary" ||
		name(elems[3]) != "aggregated" || name(elems[4]) != "vrfRouteSummary" {
		return Observation{}, false
	}
	vrfID := elems[4].GetKey()["vrfId"]
	if vrfID == "" {
		return Observation{}, false
	}
	if len(elems) == 5 {
		return Observation{Domain: DomainForwarding, Interface: vrfID, Field: FwdEOSRouteBucket}, true
	}
	sec := name(elems[5])
	var afi string
	switch sec {
	case "v4RouteCount":
		afi = "ipv4"
	case "v6RouteCount":
		afi = "ipv6"
	default:
		return Observation{}, false
	}
	rt := elems[5].GetKey()["key__type"]
	if rt == "" {
		return Observation{}, false
	}
	if len(elems) == 6 {
		return Observation{
			Domain:    DomainForwarding,
			Interface: vrfID,
			Field:     FwdEOSRouteBucket,
			Extra:     &Scope{AFI: afi, Key: rt + "|"},
		}, true
	}
	// EOS 4.28: .../v4RouteCount[key__type=T]/count
	if len(elems) == 7 && name(elems[6]) == "count" {
		return Observation{
			Domain:    DomainForwarding,
			Interface: vrfID,
			Field:     FwdEOSRouteBucket,
			Extra:     &Scope{AFI: afi, Key: rt + "|"},
		}, true
	}
	// EOS 4.34/4.36: .../v4RouteCount[key__type=T]/prioritiesCount/counter[counterKey=K]/counterValue
	if len(elems) == 9 && name(elems[6]) == "prioritiesCount" && name(elems[7]) == "counter" && name(elems[8]) == "counterValue" {
		ck := elems[7].GetKey()["counterKey"]
		if ck == "" {
			return Observation{}, false
		}
		return Observation{
			Domain:    DomainForwarding,
			Interface: vrfID,
			Field:     FwdEOSRouteBucket,
			Extra:     &Scope{AFI: afi, Key: rt + "|" + ck},
		}, true
	}
	return Observation{}, false
}
