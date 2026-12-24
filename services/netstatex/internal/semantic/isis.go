package semantic

import (
	"strconv"
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
)

func init() {
	RegisterClassifier("network-instances", classifyISIS)
}

// IS-IS paths below /network-instances, list keys dropped and the tlv and subtlv
// types kept in brackets, as classifyISIS spells them.
const (
	isisPath   = "network-instance/protocols/protocol/isis"
	adjPath    = isisPath + "/interfaces/interface/levels/level/adjacencies/adjacency"
	lspPath    = isisPath + "/levels/level/link-state-database/lsp"
	hostPath   = lspPath + "/tlvs/tlv[DYNAMIC_NAME]"
	rcapPath   = lspPath + "/tlvs/tlv[ROUTER_CAPABILITIES]"
	capPath    = rcapPath + "/router-capabilities/capability"
	srCapPath  = capPath + "/subtlvs/subtlv[TLV242_SR_CAPABILITY]/segment-routing-capability"
	srgbPath   = srCapPath + "/srgb-descriptors/srgb-descriptor"
	srAlgPath  = capPath + "/subtlvs/subtlv[TLV242_SR_ALGORITHM]/segment-routing-algorithms"
	isTLVPath  = lspPath + "/tlvs/tlv[EXTENDED_IS_REACHABILITY]"
	nbrPath    = isTLVPath + "/extended-is-reachability/neighbors/neighbor"
	instPath   = nbrPath + "/instances/instance"
	ifAddrPath = instPath + "/subtlvs/subtlv[TLV22_IPV4_INTERFACE_ADDRESS]"
	nbAddrPath = instPath + "/subtlvs/subtlv[TLV22_IPV4_NEIGHBOR_ADDRESS]"
	adjSIDPath = instPath + "/subtlvs/subtlv[TLV22_ADJ_SID]"
	ipTLVPath  = lspPath + "/tlvs/tlv[EXTENDED_IPV4_REACHABILITY]"
	pfxPath    = ipTLVPath + "/extended-ipv4-reachability/prefixes/prefix"
	pfxSIDPath = pfxPath + "/subtlvs/subtlv[TLV135_PREFIX_SID]"
)

// isisPaths maps every IS-IS path NetStateX recognises to its Field. Leaves are
// what updates map to; the other entries are delete scopes, following the
// design's rule that a delete resolves to its deepest recognised ancestor.
// Anything else is Unmapped: the LSP header except sequence-number, the TLV type
// leaves, key-repeat leaves, link-id, undefined TLVs and sub-TLVs, and the 13
// adjacency leaves not modelled.
var isisPaths = map[string]Field{
	// Adjacencies. At or above isis a delete clears every adjacency on the
	// device; below it, the adjacencies its keys select.
	"network-instance": "", "network-instance/protocols": "", "network-instance/protocols/protocol": "", isisPath: "",
	isisPath + "/interfaces": "", isisPath + "/interfaces/interface": "", isisPath + "/interfaces/interface/levels": "",
	isisPath + "/interfaces/interface/levels/level": "", isisPath + "/interfaces/interface/levels/level/adjacencies": "",
	adjPath: "", adjPath + "/state": "",

	adjPath + "/state/adjacency-state":       ISISAdjState,
	adjPath + "/state/adjacency-type":        ISISAdjType,
	adjPath + "/state/neighbor-ipv4-address": ISISNeighborIPv4,
	adjPath + "/state/neighbor-ipv6-address": ISISNeighborIPv6,
	adjPath + "/state/area-address":          ISISAreaAddresses,
	adjPath + "/state/up-timestamp":          ISISUpTimestamp,

	// LSDB delete scopes: a level (every level for levels), an LSP, then the
	// entities and "and below" leaves of each TLV.
	isisPath + "/levels": "", isisPath + "/levels/level": "", isisPath + "/levels/level/link-state-database": "",
	lspPath: "", lspPath + "/tlvs": "",
	hostPath: LSDBHostname, hostPath + "/hostname": LSDBHostname, hostPath + "/hostname/state": LSDBHostname,
	rcapPath: LSDBRouterCap, rcapPath + "/router-capabilities": LSDBRouterCap, capPath: LSDBRouterCap,
	srCapPath + "/srgb-descriptors": LSDBSRGBLabel, srgbPath: LSDBSRGBLabel, srgbPath + "/state": LSDBSRGBLabel,
	isTLVPath: LSDBNeighbor, isTLVPath + "/extended-is-reachability": LSDBNeighbor, isTLVPath + "/extended-is-reachability/neighbors": LSDBNeighbor,
	nbrPath: LSDBNeighbor, nbrPath + "/instances": LSDBNeighbor, instPath: LSDBNeighbor,
	adjSIDPath: LSDBAdjSID, adjSIDPath + "/adjacency-sids": LSDBAdjSID,
	adjSIDPath + "/adjacency-sids/adjacency-sid": LSDBAdjSID, adjSIDPath + "/adjacency-sids/adjacency-sid/state": LSDBAdjSID,
	ifAddrPath: LSDBLocalAddrs, ifAddrPath + "/ipv4-interface-address": LSDBLocalAddrs, ifAddrPath + "/ipv4-interface-address/state": LSDBLocalAddrs,
	nbAddrPath: LSDBNeighborAddrs, nbAddrPath + "/ipv4-neighbor-address": LSDBNeighborAddrs, nbAddrPath + "/ipv4-neighbor-address/state": LSDBNeighborAddrs,
	ipTLVPath: LSDBPrefix, ipTLVPath + "/extended-ipv4-reachability": LSDBPrefix, ipTLVPath + "/extended-ipv4-reachability/prefixes": LSDBPrefix,
	pfxPath: LSDBPrefix, pfxSIDPath: LSDBPrefixSID, pfxSIDPath + "/prefix-sids": LSDBPrefixSID,
	pfxSIDPath + "/prefix-sids/prefix-sid": LSDBPrefixSID, pfxSIDPath + "/prefix-sids/prefix-sid/state": LSDBPrefixSID,

	// LSDB leaves.
	lspPath + "/state/sequence-number":                        LSDBSequence,
	hostPath + "/hostname/state/hostname":                     LSDBHostname,
	capPath + "/state/router-id":                              LSDBRouterID,
	srCapPath + "/state/flags":                                LSDBSRFlags,
	srgbPath + "/state/label":                                 LSDBSRGBLabel,
	srAlgPath + "/state/algorithm":                            LSDBSRAlgorithms,
	instPath + "/state/metric":                                LSDBMetric,
	ifAddrPath + "/ipv4-interface-address/state/address":      LSDBLocalAddrs,
	nbAddrPath + "/ipv4-neighbor-address/state/address":       LSDBNeighborAddrs,
	adjSIDPath + "/adjacency-sids/adjacency-sid/state/flags":  LSDBAdjSIDFlags,
	adjSIDPath + "/adjacency-sids/adjacency-sid/state/weight": LSDBAdjSIDWeight,
	pfxPath + "/state/metric":                                 LSDBMetric,
	pfxSIDPath + "/prefix-sids/prefix-sid/state/flags":        LSDBPrefixSIDFlags,
	pfxSIDPath + "/prefix-sids/prefix-sid/state/algorithm":    LSDBPrefixSIDAlgorithm,
}

// classifyISIS spells the path below /network-instances the way isisPaths does,
// picking up the list keys NetStateX uses on the way, and looks it up. Paths under
// isis/levels belong to the lsdb domain, the rest to isis.
//
// The network-instance and protocol names are ignored (ponytail: one IS-IS
// instance per device; several would merge), but protocol's identifier must be
// ISIS: a delete on another protocol must not clear IS-IS state. A
// side effect of that one-instance limit: a delete of any network-instance[name=X]
// or of protocol[identifier=ISIS][name=other] still classifies, and so clears
// every adjacency on the device.
func classifyISIS(elems []*gnmipb.PathElem) (Observation, bool) {
	o := Observation{Domain: DomainISIS}
	var level int
	var lsp, prefix, key string
	var path strings.Builder
	for i, e := range elems[1:] {
		k := e.GetKey()
		switch name(e) {
		case "protocol":
			if gnmi.StripPrefix(k["identifier"]) != "ISIS" {
				return Observation{}, false
			}
		case "interface":
			o.Interface = k["interface-id"]
		case "level":
			lvl, err := strconv.Atoi(k["level-number"])
			if err != nil {
				return Observation{}, false
			}
			level = lvl
		case "adjacency", "neighbor":
			o.NeighborKey = k["system-id"]
		case "lsp":
			lsp = k["lsp-id"]
		case "prefix":
			prefix = k["prefix"]
		case "srgb-descriptor":
			key = k["range"]
		case "adjacency-sid", "prefix-sid":
			key = k["value"]
		}
		if i > 0 {
			path.WriteByte('/')
		}
		path.WriteString(name(e))
		if t, ok := k["type"]; ok {
			path.WriteString("[" + gnmi.StripPrefix(t) + "]")
		}
	}
	p := path.String()
	f, ok := isisPaths[p]
	if !ok {
		return Observation{}, false
	}
	if strings.HasPrefix(p, isisPath+"/levels") {
		o.Domain = DomainLSDB
	}
	if level != 0 || lsp != "" || prefix != "" || key != "" {
		o.Extra = &Scope{Level: level, LSP: lsp, Prefix: prefix, Key: key}
	}
	o.Field = f
	return o, true
}
