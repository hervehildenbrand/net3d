package semantic

import (
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
)

func init() {
	RegisterClassifier("arista", classifyEOSAristaEVPN)
	RegisterClassifier("Sysdb", classifyEOSSysdbEVPN)
	RegisterClassifier("network-instances", classifyOCEVPN)
}

var ocEVPNInstanceLeaves = map[string]Field{
	"vni":                 EVPNVNI,
	"vlan-id":             EVPNVlan,
	"vrf":                 EVPNVrf,
	"route-distinguisher": EVPNRouteDistinguisher,
	"import-route-target": EVPNImportRT,
	"export-route-target": EVPNExportRT,
	"oper-state":          EVPNOperState,
	"type2-routes":        EVPNType2Routes,
	"type3-routes":        EVPNType3Routes,
	"type5-routes":        EVPNType5Routes,
	"mac-count":           EVPNMacCount,
	"ip-count":            EVPNIpCount,
}

var ocEVPNESILeaves = map[string]Field{
	"oper-state":           EVPNESIState,
	"designated-forwarder": EVPNESIDesignatedForwarder,
	"redundancy-mode":      EVPNESIRedundancyMode,
	"interface":            EVPNESIInterface,
}

// hasForbiddenEVPNPath rejects per-MAC, per-IP, RIB, and FDB subtrees so
// table-scale EVPN entries can never enter observations.
func hasForbiddenEVPNPath(elems []*gnmipb.PathElem) bool {
	for _, e := range elems {
		switch strings.ToLower(name(e)) {
		case "mac-table", "mac-entries", "routes", "rib", "host-table", "fdb", "mactable", "mac_table", "hosttable":
			return true
		}
	}
	return false
}

func firstKey(e *gnmipb.PathElem, keys ...string) string {
	k := e.GetKey()
	for _, key := range keys {
		if v := k[key]; v != "" {
			return v
		}
	}
	return ""
}

// classifyEOSAristaEVPN maps /arista/eos/evpn/evpn-instances/... leaves and
// delete scopes into DomainEVPN.
func classifyEOSAristaEVPN(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 3 || name(elems[1]) != "eos" || name(elems[2]) != "evpn" {
		return Observation{}, false
	}
	if hasForbiddenEVPNPath(elems) {
		return Observation{}, false
	}
	if len(elems) == 3 {
		return Observation{Domain: DomainEVPN, Field: EVPNEntity}, true
	}
	if name(elems[3]) != "evpn-instances" {
		return Observation{}, false
	}
	if len(elems) == 4 {
		return Observation{Domain: DomainEVPN, Field: EVPNEntity}, true
	}
	if name(elems[4]) != "evpn-instance" {
		return Observation{}, false
	}
	evi := firstKey(elems[4], "name", "evi")
	if evi == "" {
		return Observation{}, false
	}
	rest := elems[5:]
	switch len(rest) {
	case 0:
		return Observation{Domain: DomainEVPN, Interface: evi, Field: EVPNEntity}, true
	case 1:
		if n := name(rest[0]); n == "config" || n == "state" {
			return Observation{Domain: DomainEVPN, Interface: evi, Field: EVPNEntity}, true
		}
	case 2:
		if n := name(rest[0]); n == "config" || n == "state" {
			switch name(rest[1]) {
			case "route-distinguisher":
				return Observation{Domain: DomainEVPN, Interface: evi, Field: EVPNRouteDistinguisher}, true
			case "vni":
				return Observation{Domain: DomainEVPN, Interface: evi, Field: EVPNVNI}, true
			case "oper-state":
				return Observation{Domain: DomainEVPN, Interface: evi, Field: EVPNOperState}, true
			}
		}
	case 3:
		switch name(rest[0]) {
		case "route-target":
			if n := name(rest[1]); n == "config" || n == "state" {
				switch name(rest[2]) {
				case "import", "import-route-target":
					return Observation{Domain: DomainEVPN, Interface: evi, Field: EVPNImportRT}, true
				case "export", "export-route-target":
					return Observation{Domain: DomainEVPN, Interface: evi, Field: EVPNExportRT}, true
				}
			}
		case "vlans":
			if name(rest[1]) == "vlan" && name(rest[2]) == "vlan-id" {
				return Observation{Domain: DomainEVPN, Interface: evi, Field: EVPNVlan}, true
			}
		}
	case 4:
		if name(rest[0]) == "vlans" && name(rest[1]) == "vlan" &&
			(name(rest[2]) == "config" || name(rest[2]) == "state") && name(rest[3]) == "vlan-id" {
			return Observation{Domain: DomainEVPN, Interface: evi, Field: EVPNVlan}, true
		}
	}
	return Observation{}, false
}

// classifyEOSSysdbEVPN maps bounded eos_native /Sysdb/evpn/status leaves
// (vxlanEnabled, imetLabel/<vlan>/storage, brIdToL3VrfName/{ipv4,ipv6}/l3VrfName/<brId>).
func classifyEOSSysdbEVPN(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 4 || name(elems[1]) != "evpn" || name(elems[2]) != "status" {
		return Observation{}, false
	}
	if hasForbiddenEVPNPath(elems) {
		return Observation{}, false
	}
	switch name(elems[3]) {
	case "vxlanEnabled":
		if len(elems) == 4 {
			return Observation{Domain: DomainEVPN, Field: EVPNVXLANEnabled}, true
		}
	case "imetLabel":
		if len(elems) >= 5 {
			if vlan := name(elems[4]); vlan != "" && (len(elems) == 5 || (len(elems) == 6 && name(elems[5]) == "storage")) {
				return Observation{Domain: DomainEVPN, Interface: vlan, Field: EVPNVNI}, true
			}
		}
	case "brIdToL3VrfName":
		if len(elems) == 7 && (name(elems[4]) == "ipv4" || name(elems[4]) == "ipv6") && name(elems[5]) == "l3VrfName" {
			if brID := name(elems[6]); brID != "" {
				return Observation{Domain: DomainEVPN, Interface: "l3:" + brID, Field: EVPNVrf}, true
			}
		}
	}
	return Observation{}, false
}

// classifyOCEVPN maps OpenConfig /network-instances/network-instance[name=NI]/evpn/...
// instances and ethernet segments into DomainEVPN without touching protocols/interfaces/afts.
func classifyOCEVPN(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 3 || name(elems[1]) != "network-instance" || name(elems[2]) != "evpn" {
		return Observation{}, false
	}
	ni := elems[1].GetKey()["name"]
	if ni == "" || strings.HasPrefix(ni, "**") || hasForbiddenEVPNPath(elems) {
		return Observation{}, false
	}
	sub := elems[3:]
	if len(sub) == 0 {
		return Observation{Domain: DomainEVPN}, true
	}
	switch name(sub[0]) {
	case "evpn-instances":
		return classifyOCEVPNInstances(sub[1:])
	case "ethernet-segments":
		return classifyOCEVPNSegments(sub[1:])
	}
	return Observation{}, false
}

func classifyOCEVPNInstances(rest []*gnmipb.PathElem) (Observation, bool) {
	if len(rest) == 0 {
		return Observation{Domain: DomainEVPN, Field: EVPNEntity}, true
	}
	if name(rest[0]) != "evpn-instance" {
		return Observation{}, false
	}
	evi := firstKey(rest[0], "evi", "name")
	if evi == "" {
		return Observation{}, false
	}
	sub := rest[1:]
	if len(sub) == 0 || (len(sub) == 1 && (name(sub[0]) == "state" || name(sub[0]) == "config")) {
		return Observation{Domain: DomainEVPN, Interface: evi, Field: EVPNEntity}, true
	}
	if len(sub) == 2 && (name(sub[0]) == "state" || name(sub[0]) == "config") {
		if f, ok := ocEVPNInstanceLeaves[name(sub[1])]; ok {
			return Observation{Domain: DomainEVPN, Interface: evi, Field: f}, true
		}
	}
	return Observation{}, false
}

func classifyOCEVPNSegments(rest []*gnmipb.PathElem) (Observation, bool) {
	if len(rest) == 0 {
		return Observation{Domain: DomainEVPN, Field: EVPNESIEntity}, true
	}
	if name(rest[0]) != "ethernet-segment" {
		return Observation{}, false
	}
	esi := firstKey(rest[0], "name", "esi")
	if esi == "" {
		return Observation{}, false
	}
	sub := rest[1:]
	if len(sub) == 0 || (len(sub) == 1 && (name(sub[0]) == "state" || name(sub[0]) == "config")) {
		return Observation{Domain: DomainEVPN, NeighborKey: esi, Field: EVPNESIEntity}, true
	}
	if len(sub) == 2 && name(sub[0]) == "state" {
		if f, ok := ocEVPNESILeaves[name(sub[1])]; ok {
			return Observation{Domain: DomainEVPN, NeighborKey: esi, Field: f}, true
		}
	}
	return Observation{}, false
}

func isEOSIMETLabelRoot(elems []*gnmipb.PathElem) bool {
	return len(elems) >= 5 &&
		name(elems[0]) == "Sysdb" &&
		name(elems[1]) == "evpn" &&
		name(elems[2]) == "status" &&
		name(elems[3]) == "imetLabel"
}

func isEOSIMETLabelPath(elems []*gnmipb.PathElem) bool {
	return len(elems) == 6 && isEOSIMETLabelRoot(elems) && name(elems[5]) == "storage"
}

func isEOSIMETLabelEntryPath(elems []*gnmipb.PathElem) bool {
	return len(elems) == 5 && isEOSIMETLabelRoot(elems)
}
