package semantic

import (
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
)

func init() {
	RegisterClassifier("network-instances", classifyOSPF)
	RegisterClassifier("Shark", classifyEOSNativeOSPF)
	RegisterClassifier("ospf", classifyIOSXRNativeOSPF)
}

const (
	ospfPath    = "network-instance/protocols/protocol/ospfv2"
	ospfNbrPath = ospfPath + "/areas/area/interfaces/interface/neighbors/neighbor"
)

var ospfPaths = map[string]Field{
	// Delete scopes at or below protocol[identifier=OSPF].
	"network-instance/protocols/protocol":                   "",
	ospfPath:                                                "",
	ospfPath + "/areas":                                     "",
	ospfPath + "/areas/area":                                "",
	ospfPath + "/areas/area/interfaces":                     "",
	ospfPath + "/areas/area/interfaces/interface":           "",
	ospfPath + "/areas/area/interfaces/interface/neighbors": "",

	ospfNbrPath:            "",
	ospfNbrPath + "/state": "",

	// Modeled neighbor state leaves.
	ospfNbrPath + "/state/adjacency-state":             OSPFAdjState,
	ospfNbrPath + "/state/state-changes":               OSPFStateChanges,
	ospfNbrPath + "/state/last-established-time":       OSPFLastEstablished,
	ospfNbrPath + "/state/priority":                    OSPFPriority,
	ospfNbrPath + "/state/dead-time":                   OSPFDeadTime,
	ospfNbrPath + "/state/remote-address":              OSPFRemoteAddress,
	ospfNbrPath + "/state/designated-router":           OSPFDesignatedRouter,
	ospfNbrPath + "/state/backup-designated-router":    OSPFBackupDesignatedRouter,
	ospfNbrPath + "/state/retransmission-queue-length": OSPFRetransmissionQueueLength,
}

// classifyOSPF maps /network-instances/network-instance/protocols/protocol[identifier=OSPF]/
// ospfv2/areas/area[identifier=A]/interfaces/interface[id=I]/neighbors/neighbor[router-id=R]/state/*
// into DomainOSPF. Only matches once protocol[identifier=OSPF] is present so deletes
// on higher network-instance nodes or other protocols never collide with IS-IS or BGP.
func classifyOSPF(elems []*gnmipb.PathElem) (Observation, bool) {
	o := Observation{Domain: DomainOSPF}
	var path strings.Builder
	var ni, area string
	var sawOSPF bool
	for i, e := range elems[1:] {
		k := e.GetKey()
		switch name(e) {
		case "network-instance":
			ni = k["name"]
		case "protocol":
			if gnmi.StripPrefix(k["identifier"]) != "OSPF" {
				return Observation{}, false
			}
			sawOSPF = true
		case "area":
			area = k["identifier"]
		case "interface":
			o.Interface = k["id"]
		case "neighbor":
			o.NeighborKey = k["router-id"]
		}
		if i > 0 {
			path.WriteByte('/')
		}
		path.WriteString(name(e))
	}
	if !sawOSPF {
		return Observation{}, false
	}
	f, ok := ospfPaths[path.String()]
	if !ok {
		return Observation{}, false
	}
	if ni != "" || area != "" {
		o.Extra = &Scope{NetworkInstance: ni, Area: area}
	}
	o.Field = f
	return o, true
}

// classifyIOSXRNativeOSPF maps Cisco-IOS-XR-ipv4-ospf-oper ospf/processes/process/
// default-vrf/adjacency-information/neighbors/neighbor[interface-name][neighbor-address]/
// neighbor-up-time into DomainOSPF; neighbor-address is the neighbor's router-id.
// Only the leaf maps: a delete above it must not become an adjacency delete.
// shortcut: default VRF only, add vrfs/vrf[vrf-name] when a device runs OSPF in a VRF.
func classifyIOSXRNativeOSPF(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) != 8 || name(elems[1]) != "processes" || name(elems[2]) != "process" || name(elems[3]) != "default-vrf" ||
		name(elems[4]) != "adjacency-information" || name(elems[5]) != "neighbors" || name(elems[6]) != "neighbor" || name(elems[7]) != "neighbor-up-time" {
		return Observation{}, false
	}
	k := elems[6].GetKey()
	return Observation{Domain: DomainOSPF, Field: OSPFUpSeconds, Interface: k["interface-name"], NeighborKey: k["neighbor-address"]}, true
}

var eosOSPFLeaves = map[string]Field{
	"adjacencyState":    OSPFAdjState,
	"neighborIpAddress": OSPFRemoteAddress,
	"drIpAddr":          OSPFDesignatedRouter,
	"bdrIpAddr":         OSPFBackupDesignatedRouter,
	"numOfStateChanges": OSPFStateChanges,
}

// classifyEOSNativeOSPF maps eos_native Shark/routing/ospf/ospfExport/<vrf>/
// instanceStatus[instanceId=<id>]/area[areaId=<area>]/intf[intfId=<iface>]/
// neighbor[nbrId=<routerID>]/<leaf> into DomainOSPF.
func classifyEOSNativeOSPF(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 4 || name(elems[1]) != "routing" || name(elems[2]) != "ospf" || name(elems[3]) != "ospfExport" {
		return Observation{}, false
	}
	if len(elems) == 4 {
		return Observation{Domain: DomainOSPF}, true
	}
	vrf := name(elems[4])
	if vrf == "" {
		return Observation{}, false
	}
	o := Observation{Domain: DomainOSPF}
	if len(elems) == 5 {
		o.Extra = &Scope{NetworkInstance: vrf}
		return o, true
	}
	if name(elems[5]) != "instanceStatus" {
		return Observation{}, false
	}
	if len(elems) == 6 {
		o.Extra = &Scope{NetworkInstance: vrf}
		return o, true
	}
	if name(elems[6]) != "area" {
		return Observation{}, false
	}
	area := elems[6].GetKey()["areaId"]
	if len(elems) == 7 {
		o.Extra = &Scope{NetworkInstance: vrf, Area: area}
		return o, true
	}
	if area == "" || name(elems[7]) != "intf" {
		return Observation{}, false
	}
	iface := elems[7].GetKey()["intfId"]
	if len(elems) == 8 {
		o.Interface = iface
		o.Extra = &Scope{NetworkInstance: vrf, Area: area}
		return o, true
	}
	if iface == "" || name(elems[8]) != "neighbor" {
		return Observation{}, false
	}
	nbr := elems[8].GetKey()["nbrId"]
	if len(elems) == 9 {
		o.Interface = iface
		o.NeighborKey = nbr
		o.Extra = &Scope{NetworkInstance: vrf, Area: area}
		return o, true
	}
	if nbr == "" || len(elems) != 10 {
		return Observation{}, false
	}
	f, ok := eosOSPFLeaves[name(elems[9])]
	if !ok {
		return Observation{}, false
	}
	o.Interface = iface
	o.NeighborKey = nbr
	o.Field = f
	o.Extra = &Scope{NetworkInstance: vrf, Area: area}
	return o, true
}

func normalizeOSPFAdjState(s string) string {
	switch strings.ToLower(s) {
	case "full":
		return "FULL"
	case "twoway", "2way":
		return "TWO_WAY"
	case "exstart":
		return "EXSTART"
	case "exchange":
		return "EXCHANGE"
	case "loading":
		return "LOADING"
	case "init":
		return "INIT"
	case "attempt":
		return "ATTEMPT"
	case "down":
		return "DOWN"
	default:
		return strings.ToUpper(s)
	}
}
