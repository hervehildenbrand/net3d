package semantic

import (
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
)

func init() {
	RegisterClassifier("Sysdb", classifyEOSSysdbVXLAN)
}

var eosVTILeaves = map[string]Field{
	"operStatus":    VXLANOperState,
	"active":        VXLANAdminState,
	"srcIpIntf":     VXLANSourceInterface,
	"localVtepAddr": VXLANSourceVTEP,
	"udpPort":       VXLANUDPPort,
}

// hasForbiddenVXLANPath rejects per-MAC FDB, ARP, and unnamed counter subtrees
// so table-scale VXLAN entries can never enter observations.
func hasForbiddenVXLANPath(elems []*gnmipb.PathElem) bool {
	for _, e := range elems {
		switch strings.ToLower(name(e)) {
		case "fdb", "fdbstatus", "mac-table", "mac-entries", "macaddr", "activearpiptable", "vxlancounter", "mactable", "mac_table", "host-table", "hosttable":
			return true
		}
	}
	return false
}

// classifyEOSSysdbVXLAN maps bounded eos_native VXLAN state under
// /Sysdb/interface/status/eth/vxlan/vtiStatus/... and
// /Sysdb/vxlan/vtepHwStatus/vtepStatus/... into DomainVXLAN.
func classifyEOSSysdbVXLAN(elems []*gnmipb.PathElem) (Observation, bool) {
	if hasForbiddenVXLANPath(elems) {
		return Observation{}, false
	}
	if len(elems) >= 6 && name(elems[1]) == "interface" && name(elems[2]) == "status" &&
		name(elems[3]) == "eth" && name(elems[4]) == "vxlan" && name(elems[5]) == "vtiStatus" {
		return classifyEOSVTIStatus(elems[6:])
	}
	if len(elems) >= 5 && name(elems[1]) == "vxlan" && name(elems[2]) == "vtepHwStatus" &&
		name(elems[3]) == "vtepStatus" {
		return classifyEOSVTEPStatus(elems[4:])
	}
	return Observation{}, false
}

func classifyEOSVTIStatus(rest []*gnmipb.PathElem) (Observation, bool) {
	if len(rest) == 0 {
		return Observation{Domain: DomainVXLAN, Field: VXLANTunnelEntity}, true
	}
	iface := rest[0].GetName()
	if iface == "" {
		return Observation{}, false
	}
	sub := rest[1:]
	if len(sub) == 0 {
		return Observation{Domain: DomainVXLAN, Interface: iface, Field: VXLANTunnelEntity}, true
	}
	if len(sub) == 1 {
		if f, ok := eosVTILeaves[name(sub[0])]; ok {
			return Observation{Domain: DomainVXLAN, Interface: iface, Field: f}, true
		}
		return Observation{}, false
	}
	switch name(sub[0]) {
	case "vlanToVniMap":
		vlan := sub[1].GetName()
		if vlan == "" {
			return Observation{}, false
		}
		if len(sub) == 2 || (len(sub) == 3 && name(sub[2]) == "vni") ||
			(len(sub) == 4 && name(sub[2]) == "vni" && name(sub[3]) == "value") {
			return Observation{
				Domain:      DomainVXLAN,
				Interface:   iface,
				NeighborKey: "vlan:" + vlan,
				Field:       VXLANVNIVlan,
				Extra:       &Scope{Key: vlan},
			}, true
		}
	case "vrfToVniMap":
		vrf := sub[1].GetName()
		if vrf == "" {
			return Observation{}, false
		}
		if len(sub) == 2 || (len(sub) == 3 && name(sub[2]) == "value") {
			return Observation{
				Domain:      DomainVXLAN,
				Interface:   iface,
				NeighborKey: "vrf:" + vrf,
				Field:       VXLANVNIVrf,
				Extra:       &Scope{NetworkInstance: vrf},
			}, true
		}
	}
	return Observation{}, false
}

func classifyEOSVTEPStatus(rest []*gnmipb.PathElem) (Observation, bool) {
	tunnelType := rest[0].GetName()
	if tunnelType == "" {
		return Observation{}, false
	}
	switch len(rest) {
	case 1:
		return Observation{Domain: DomainVXLAN, Field: VXLANRemoteVTEP, Extra: &Scope{Key: tunnelType}}, true
	case 2:
		if name(rest[1]) == "vtepList" {
			return Observation{Domain: DomainVXLAN, Field: VXLANRemoteVTEP, Extra: &Scope{Key: tunnelType}}, true
		}
	case 3:
		if name(rest[1]) == "vtepList" {
			if ip := rest[2].GetName(); ip != "" {
				return Observation{Domain: DomainVXLAN, NeighborKey: ip, Field: VXLANRemoteVTEP, Extra: &Scope{Key: tunnelType}}, true
			}
		}
	}
	return Observation{}, false
}

func normalizeVXLANOperState(s string) string {
	switch strings.ToLower(s) {
	case "intfoperup", "up":
		return "UP"
	case "intfoperdown", "down":
		return "DOWN"
	case "intfopernotpresent", "not_present", "notpresent":
		return "NOT_PRESENT"
	default:
		return strings.ToUpper(s)
	}
}

func normalizeVXLANAdminState(s string) string {
	switch strings.ToLower(s) {
	case "true", "up":
		return "UP"
	case "false", "down":
		return "DOWN"
	default:
		return strings.ToUpper(s)
	}
}
