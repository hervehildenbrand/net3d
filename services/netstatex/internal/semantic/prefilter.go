package semantic

import (
	"bytes"
	"encoding/binary"
	"time"
	"unicode/utf8"

	"google.golang.org/protobuf/encoding/protowire"
)

// maxNames is how many path elements, prefix and path together, the scan follows.
const maxNames = 16

// lenPad reserves the room of a length prefix that is written once the length is known.
var lenPad [binary.MaxVarintLen64]byte

// DropUnmodelled removes, from the wire encoding of one gnmi.SubscribeResponse,
// unmodelled updates under high-volume subtrees declared in prefilterRules so
// they are never protobuf-decoded.
//
// out is dst[:0], extended with the rewritten message when dropped > 0;
// otherwise the caller decodes msg as received. Everything but the dropped
// updates is copied byte for byte, and a message the scan cannot fully reason
// about is left alone: protobuf merges a repeated singular message field, so
// one prefix per notification and one path per update are the only cases a
// byte scan can decide.
func DropUnmodelled(dst, msg []byte) (out []byte, dropped int) {
	// The single update field of the SubscribeResponse: [lenStart, bodyStart) is
	// its length prefix, [bodyStart, end) the Notification.
	lenStart, bodyStart, end := -1, 0, 0
	for off := 0; off < len(msg); {
		num, body, n := field(msg[off:])
		if n < 0 {
			return dst[:0], 0
		}
		switch num {
		case 1:
			if lenStart >= 0 || body == nil {
				return dst[:0], 0
			}
			_, _, tagLen := protowire.ConsumeTag(msg[off:]) // tags and lengths need not be minimally encoded
			lenStart, end = off+tagLen, off+n
			bodyStart = end - len(body)
		case 3, 4: // another member of the response oneof: the last one decoded wins
			return dst[:0], 0
		}
		off += n
	}
	if lenStart < 0 {
		return dst[:0], 0
	}
	notif := msg[bodyStart:end]

	var names [maxNames][]byte
	var prefixKeyed uint16
	var prefixResKey []byte
	var prefixResState uint8
	prefixLen, havePrefix, sawUpdate := 0, false, false
	out = dst[:0]
	hdr := 0 // where the Notification's length prefix goes in out
	run := 0 // start of the Notification bytes not yet copied
	for off := 0; off < len(notif); {
		num, body, n := field(notif[off:])
		if n < 0 {
			return dst[:0], 0
		}
		switch {
		case num == 2 && body != nil: // prefix
			if havePrefix || sawUpdate {
				return dst[:0], 0
			}
			havePrefix = true
			var ok bool
			if prefixLen, prefixKeyed, prefixResKey, prefixResState, ok = appendNames(&names, 0, 0, nil, resKeyUnseen, body); !ok || !underPrefiltered(names[:prefixLen]) {
				return dst[:0], 0 // unreadable, or nothing below this prefix is prefiltered
			}
		case num == 4 && body != nil: // update
			sawUpdate = true
			path, ok := updatePath(body)
			if !ok {
				return dst[:0], 0
			}
			total, keyed, resKey, resState, ok := appendNames(&names, prefixLen, prefixKeyed, prefixResKey, prefixResState, path)
			if !ok {
				return dst[:0], 0
			}
			if unmodelledUpdate(names[:total], keyed, resKey, resState) {
				if dropped == 0 {
					out = append(out, msg[:lenStart]...)
					hdr = len(out)
					out = append(out, lenPad[:bodyStart-lenStart]...)
				}
				out = append(out, notif[run:off]...)
				run = off + n
				dropped++
			}
		}
		off += n
	}
	if dropped == 0 {
		return dst[:0], 0
	}
	out = append(out, notif[run:]...)
	// The Notification shrank: its length prefix is at most as long as before.
	pad := bodyStart - lenStart
	newLen := len(out) - hdr - pad
	if size := protowire.SizeVarint(uint64(newLen)); size < pad {
		copy(out[hdr+size:], out[hdr+pad:])
		out = out[:len(out)-(pad-size)]
	}
	protowire.AppendVarint(out[:hdr], uint64(newLen))
	return append(out, msg[end:]...), dropped
}

// field reads the field at the start of b: its number, its body when it is
// length-delimited (nil otherwise) and its encoded size, negative when b is
// malformed.
func field(b []byte) (num protowire.Number, body []byte, size int) {
	num, typ, n := protowire.ConsumeTag(b)
	if n < 0 {
		return 0, nil, -1
	}
	if typ == protowire.BytesType {
		v, m := protowire.ConsumeBytes(b[n:])
		if m < 0 {
			return 0, nil, -1
		}
		return num, v, n + m
	}
	m := protowire.ConsumeFieldValue(num, typ, b[n:])
	if m < 0 {
		return 0, nil, -1
	}
	return num, nil, n + m
}

type prefilterKind uint8

const (
	prefilterLeaves prefilterKind = iota
	prefilterEthCounters
	prefilterEOSFwdSummary
	prefilterCompState
	prefilterSysCPUState
	prefilterCompCPUState
	prefilterOpticState
	prefilterOpticChannelState
	prefilterOpticThreshold
	prefilterPipelineCounters
	prefilterPipelineResource
	prefilterEOSSysdbL3Intf
	prefilterIOSXROpticsInfo
	prefilterJunosOptics
	prefilterEOSVTIStatus
	prefilterEOSVTEPStatus
)

// prefilterRule defines one prefiltered YANG subtree and the domain(s) it serves.
// Static kind dispatch keeps the path scan buffer on the stack (zero heap allocs).
type prefilterRule struct {
	path    []string
	domains []Domain
	kind    prefilterKind
	leaves  map[string]Field
}

const (
	resKeyUnseen uint8 = iota
	resKeyValid
	resKeyAmbiguous
)

var (
	countersPath         = [...]string{"interfaces", "interface", "state", "counters"}
	ethCountersPath      = [...]string{"interfaces", "interface", "ethernet", "state", "counters"}
	eosFwdSummaryPath    = [...]string{"Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary"}
	bgpNbrPrefixesPath   = [...]string{"network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "afi-safis", "afi-safi", "state", "prefixes"}
	bgpGrpPrefixesPath   = [...]string{"network-instances", "network-instance", "protocols", "protocol", "bgp", "peer-groups", "peer-group", "afi-safis", "afi-safi", "state", "prefixes"}
	bgpNbrMsgRxPath      = [...]string{"network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "messages", "received"}
	bgpNbrMsgTxPath      = [...]string{"network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "messages", "sent"}
	qosQueueStatePath    = [...]string{"qos", "interfaces", "interface", "output", "queues", "queue", "state"}
	compStatePath        = [...]string{"components", "component", "state"}
	sysCPUStatePath      = [...]string{"system", "cpus", "cpu", "state"}
	compCPUStatePath     = [...]string{"components", "component", "cpu", "utilization", "state"}
	opticStatePath       = [...]string{"components", "component", "transceiver", "state"}
	opticChannelPath     = [...]string{"components", "component", "transceiver", "physical-channels", "channel", "state"}
	opticThresholdPath   = [...]string{"components", "component", "transceiver", "thresholds", "threshold"}
	pipeCountersPath     = [...]string{"components", "component", "integrated-circuit", "pipeline-counters"}
	pipeResourceBasePath = [...]string{"components", "component", "integrated-circuit", "utilization", "resources", "resource"}
	iosxrFIBSummaryPath  = [...]string{"fib", "nodes", "node", "protocols", "protocol", "vrfs", "vrf", "summary"}
	ocNIStatePath        = [...]string{"network-instances", "network-instance", "state"}
	eosSysdbL3IntfPath   = [...]string{"Sysdb", "l3", "intf", "input", "status", "system", "intfStatus"}
	iosxrOpticsInfoPath  = [...]string{"optics-oper", "optics-ports", "optics-port", "optics-info"}
	junosOpticsPath      = [...]string{"interfaces", "interface", "optics"}
	eosVTIStatusPath     = [...]string{"Sysdb", "interface", "status", "eth", "vxlan", "vtiStatus"}
	eosVTEPStatusPath    = [...]string{"Sysdb", "vxlan", "vtepHwStatus", "vtepStatus"}
)

// prefilterRules is the single declarative registry backing both
// DropUnmodelled and HasPrefilter; every rule references the classifiers'
// existing leaf maps directly.
var prefilterRules = []prefilterRule{
	{path: countersPath[:], domains: []Domain{DomainInterface}, kind: prefilterLeaves, leaves: counterLeaves},
	{path: ethCountersPath[:], domains: []Domain{DomainInterface, DomainQoS}, kind: prefilterEthCounters},
	{path: eosFwdSummaryPath[:], domains: []Domain{DomainForwarding}, kind: prefilterEOSFwdSummary},
	{path: bgpNbrPrefixesPath[:], domains: []Domain{DomainBGP}, kind: prefilterLeaves, leaves: bgpNeighborPrefixLeaves},
	{path: bgpGrpPrefixesPath[:], domains: []Domain{DomainBGP}, kind: prefilterLeaves, leaves: bgpGroupPrefixLeaves},
	{path: bgpNbrMsgRxPath[:], domains: []Domain{DomainBGP}, kind: prefilterLeaves, leaves: bgpNeighborMsgRxLeaves},
	{path: bgpNbrMsgTxPath[:], domains: []Domain{DomainBGP}, kind: prefilterLeaves, leaves: bgpNeighborMsgTxLeaves},
	{path: qosQueueStatePath[:], domains: []Domain{DomainQoS}, kind: prefilterLeaves, leaves: qosQueueLeaves},
	{path: compStatePath[:], domains: []Domain{DomainHardware}, kind: prefilterCompState},
	{path: sysCPUStatePath[:], domains: []Domain{DomainResources}, kind: prefilterSysCPUState},
	{path: compCPUStatePath[:], domains: []Domain{DomainResources}, kind: prefilterCompCPUState},
	{path: opticStatePath[:], domains: []Domain{DomainOptics}, kind: prefilterOpticState},
	{path: opticChannelPath[:], domains: []Domain{DomainOptics}, kind: prefilterOpticChannelState},
	{path: opticThresholdPath[:], domains: []Domain{DomainOptics}, kind: prefilterOpticThreshold},
	{path: pipeCountersPath[:], domains: []Domain{DomainPipeline}, kind: prefilterPipelineCounters},
	{path: pipeResourceBasePath[:], domains: []Domain{DomainPipeline}, kind: prefilterPipelineResource},
	{path: iosxrFIBSummaryPath[:], domains: []Domain{DomainForwarding}, kind: prefilterLeaves, leaves: iosxrFIBSummaryLeaves},
	{path: ocNIStatePath[:], domains: []Domain{DomainForwarding}, kind: prefilterLeaves, leaves: fwdNIStateLeaves},
	{path: eosSysdbL3IntfPath[:], domains: []Domain{DomainForwarding}, kind: prefilterEOSSysdbL3Intf},
	{path: iosxrOpticsInfoPath[:], domains: []Domain{DomainOptics}, kind: prefilterIOSXROpticsInfo},
	{path: junosOpticsPath[:], domains: []Domain{DomainOptics}, kind: prefilterJunosOptics},
	{path: eosVTIStatusPath[:], domains: []Domain{DomainVXLAN}, kind: prefilterEOSVTIStatus},
	{path: eosVTEPStatusPath[:], domains: []Domain{DomainVXLAN}, kind: prefilterEOSVTEPStatus},
}

var (
	rootPrefilterRules map[string][]prefilterRule
	prefilteredDomains map[Domain]bool
)

func init() {
	rootPrefilterRules = make(map[string][]prefilterRule, len(prefilterRules))
	prefilteredDomains = make(map[Domain]bool)
	for _, r := range prefilterRules {
		root := r.path[0]
		rootPrefilterRules[root] = append(rootPrefilterRules[root], r)
		for _, d := range r.domains {
			prefilteredDomains[d] = true
		}
	}
}

// HasPrefilter reports whether dom is covered by at least one prefilter rule
// in DropUnmodelled.
func HasPrefilter(dom Domain) bool {
	return prefilteredDomains[dom]
}

func hasLeaf(leaves map[string]Field, name []byte) bool {
	_, ok := leaves[string(name)]
	return ok
}

func matchPathPrefix(names [][]byte, target []string) bool {
	for i := 0; i < len(names) && i < len(target); i++ {
		if string(names[i]) != target[i] {
			return false
		}
	}
	return true
}

// underPrefiltered reports whether names is a prefix of, or lies under, any
// prefiltered subtree. Empty prefix returns true so updates carry the full path.
func underPrefiltered(names [][]byte) bool {
	if len(names) == 0 {
		return true
	}
	for _, r := range rootPrefilterRules[string(names[0])] {
		if matchPathPrefix(names, r.path) {
			return true
		}
	}
	return false
}

// unmodelledUpdate reports whether names lie under one of the prefiltered
// subtrees without matching a modelled leaf.
func unmodelledUpdate(names [][]byte, keyed uint16, resKey []byte, resKeyState uint8) bool {
	if len(names) == 0 {
		return false
	}
	for _, r := range rootPrefilterRules[string(names[0])] {
		if len(names) <= len(r.path) || !matchPathPrefix(names, r.path) {
			continue
		}
		switch r.kind {
		case prefilterLeaves:
			return len(names) != len(r.path)+1 || !hasLeaf(r.leaves, names[len(r.path)])
		case prefilterEthCounters:
			return unmodelledEthCounters(names, keyed)
		case prefilterEOSFwdSummary:
			return unmodelledEOSFwdSummary(names)
		case prefilterCompState:
			return unmodelledCompState(names)
		case prefilterSysCPUState:
			return unmodelledSysCPUState(names)
		case prefilterCompCPUState:
			return unmodelledCompCPUState(names)
		case prefilterOpticState:
			return unmodelledOpticState(names)
		case prefilterOpticChannelState:
			return unmodelledOpticChannelState(names)
		case prefilterOpticThreshold:
			return unmodelledOpticThreshold(names)
		case prefilterPipelineCounters:
			return unmodelledPipelineCounters(names)
		case prefilterPipelineResource:
			return unmodelledPipelineResource(names, resKey, resKeyState)
		case prefilterEOSSysdbL3Intf:
			return unmodelledEOSSysdbL3Intf(names)
		case prefilterIOSXROpticsInfo:
			return unmodelledIOSXROpticsInfo(names)
		case prefilterJunosOptics:
			return unmodelledJunosOptics(names)
		case prefilterEOSVTIStatus:
			return unmodelledEOSVTIStatus(names)
		case prefilterEOSVTEPStatus:
			return unmodelledEOSVTEPStatus(names)
		}
	}
	return false
}

func unmodelledEthCounters(names [][]byte, keyed uint16) bool {
	// Keep keyed Junos Evolved per-priority PFC pause frames modelled in DomainQoS.
	if len(names) == len(ethCountersPath)+2 &&
		keyed&(1<<uint(len(ethCountersPath))) != 0 &&
		string(names[len(ethCountersPath)]) == "jnx-pfc-statistics" {
		if hasLeaf(ethCounterLeaves, names[len(ethCountersPath)+1]) {
			return false
		}
	}
	return len(names) != len(ethCountersPath)+1 || !hasLeaf(ethCounterLeaves, names[len(ethCountersPath)])
}

func unmodelledEOSFwdSummary(names [][]byte) bool {
	sec := string(names[5])
	if sec != "v4RouteCount" && sec != "v6RouteCount" {
		return true
	}
	switch len(names) {
	case 6:
		return false // section container
	case 7:
		return string(names[6]) != "count" // EOS 4.28
	case 9:
		return string(names[6]) != "prioritiesCount" || string(names[7]) != "counter" || string(names[8]) != "counterValue" // EOS 4.34/4.36
	default:
		return true
	}
}

func unmodelledCompState(names [][]byte) bool {
	switch len(names) {
	case 4:
		return !hasLeaf(compStateLeaves, names[3])
	case 5:
		switch string(names[3]) {
		case "memory":
			return !hasLeaf(compMemoryLeaves, names[4])
		case "last-switchover-reason":
			return !hasLeaf(compSwitchoverReasonLeaves, names[4])
		case "temperature":
			return !hasLeaf(compTempLeaves, names[4])
		}
	}
	return true
}

func unmodelledSysCPUState(names [][]byte) bool {
	if len(names) != 6 {
		return true
	}
	if _, ok := sysCPULeaves[string(names[4])]; !ok {
		return true
	}
	_, ok := cpuStatIndex[string(names[5])]
	return !ok
}

func unmodelledCompCPUState(names [][]byte) bool {
	if len(names) != 6 {
		return true
	}
	_, ok := cpuStatIndex[string(names[5])]
	return !ok
}

func unmodelledOpticState(names [][]byte) bool {
	switch len(names) {
	case 5:
		return !hasLeaf(opticLeaves, names[4])
	case 6:
		if string(names[5]) != "instant" {
			return true
		}
		if string(names[4]) == "supply-voltage" {
			return false
		}
		return !hasLeaf(channelInstant, names[4])
	}
	return true
}

func unmodelledOpticChannelState(names [][]byte) bool {
	switch len(names) {
	case 7:
		return !hasLeaf(channelBools, names[6])
	case 8:
		return string(names[7]) != "instant" || !hasLeaf(channelInstant, names[6])
	}
	return true
}

func unmodelledOpticThreshold(names [][]byte) bool {
	if len(names) == len(opticThresholdPath)+2 && string(names[len(opticThresholdPath)]) == "state" {
		leaf := names[len(opticThresholdPath)+1]
		for _, table := range ocThresholdLeaves {
			if hasLeaf(table, leaf) {
				return false
			}
		}
	}
	return true
}

func unmodelledPipelineCounters(names [][]byte) bool {
	switch string(names[4]) {
	case "drop":
		if len(names) == 7 && string(names[5]) == "state" {
			_, ok := pipelineDropReasons[string(names[6])]
			return !ok
		}
		if len(names) == 8 && pipelineBlockAllowed(string(names[5])) && string(names[6]) == "state" {
			if string(names[5]) == "fabric-block" {
				if _, ok := pipelineFabricReasons[string(names[7])]; ok {
					return false
				}
			}
			_, ok := pipelineDropReasons[string(names[7])]
			return !ok
		}
	case "errors":
		if len(names) == 7 && string(names[5]) == "state" {
			_, ok := pipelineErrorReasons[string(names[6])]
			return !ok
		}
		if len(names) == 8 && pipelineBlockAllowed(string(names[5])) && string(names[6]) == "state" {
			_, ok := pipelineErrorReasons[string(names[7])]
			return !ok
		}
	case "control-plane-traffic":
		if len(names) == 7 && string(names[5]) == "state" {
			_, ok := pipelineControlPlaneReasons[string(names[6])]
			return !ok
		}
	case "packet":
		if len(names) == 8 && string(names[5]) == "lookup-block" && string(names[6]) == "state" {
			_, ok := pipelineLookupPacketResources[string(names[7])]
			return !ok
		}
	}
	return true
}

func unmodelledPipelineResource(names [][]byte, resKey []byte, resKeyState uint8) bool {
	if len(names) != 8 || string(names[6]) != "state" || !hasLeaf(pipelineResourceStateLeaves, names[7]) {
		return true
	}
	// Drop non-allowlisted resource names only when uniquely decoded; ambiguous
	// or duplicate map entries fall through untouched to proto.Unmarshal.
	if resKeyState == resKeyValid {
		_, allowed := pipelineResourceAllowlist[string(resKey)]
		return !allowed
	}
	return false
}

func unmodelledEOSSysdbL3Intf(names [][]byte) bool {
	// Slashes in an interface name (Ethernet1/1) add path elements, so only the
	// last element is at a known place.
	if len(names) < len(eosSysdbL3IntfPath)+2 {
		return true
	}
	last := names[len(names)-1]
	return string(last) != "vrf" && string(last) != "vrfId"
}

func unmodelledIOSXROpticsInfo(names [][]byte) bool {
	sub := names[len(iosxrOpticsInfoPath):]
	switch len(sub) {
	case 1:
		switch string(sub[0]) {
		case "optics-present", "form-factor", "derived-optics-type":
			return false
		}
		if hasLeaf(iosxrThresholdLeaves, sub[0]) {
			return false
		}
		_, ok := iosxrScaledDOMLeaves[string(sub[0])]
		return !ok
	case 2:
		switch string(sub[0]) {
		case "lane-data":
			// lane-data is keyless: without lane-index every lane would read as lane 0.
			return string(sub[1]) != "lane-index" && !hasLeaf(iosxrLaneFloatLeaves, sub[1])
		case "transceiver-info":
			return !hasLeaf(iosxrTransceiverInfoLeaves, sub[1])
		}
	case 3:
		return string(sub[0]) != "optics-alarm-info" || string(sub[2]) != "is-detected" ||
			(string(sub[1]) != "rx-los" && string(sub[1]) != "tx-fault")
	}
	return true
}

func unmodelledJunosOptics(names [][]byte) bool {
	sub := names[len(junosOpticsPath):]
	switch len(sub) {
	case 1:
		return string(sub[0]) != "module_temp" && !hasLeaf(junosOpticThresholds, sub[0])
	case 3:
		return string(sub[0]) != "lanediags" || string(sub[1]) != "lane" || !hasLeaf(junosLaneLeaves, sub[2])
	}
	return true
}

// The interface, VLAN, VRF, tunnel type and VTEP names below are keys. They are
// never checked: names has lost everything up to a first colon, which in a key
// is no module prefix.

func unmodelledEOSVTIStatus(names [][]byte) bool {
	sub := names[len(eosVTIStatusPath)+1:] // below the interface
	switch len(sub) {
	case 0:
		return true // the tunnel itself carries no value
	case 1:
		return !hasLeaf(eosVTILeaves, sub[0])
	}
	entry := sub[2:] // below the VLAN or VRF
	switch string(sub[0]) {
	case "vlanToVniMap":
		switch len(entry) {
		case 0:
			return false
		case 1:
			return string(entry[0]) != "vni"
		case 2:
			return string(entry[0]) != "vni" || string(entry[1]) != "value"
		}
	case "vrfToVniMap":
		switch len(entry) {
		case 0:
			return false
		case 1:
			return string(entry[0]) != "value"
		}
	}
	return true
}

func unmodelledEOSVTEPStatus(names [][]byte) bool {
	sub := names[len(eosVTEPStatusPath)+1:] // below the tunnel type
	switch len(sub) {
	case 0:
		return false // modelled by the classifier, like vtepList itself
	case 1, 2:
		return string(sub[0]) != "vtepList"
	}
	return true
}

// updatePath returns the path of an encoded Update; ok is false when the
// Update cannot be parsed or holds more than one path.
func updatePath(update []byte) (path []byte, ok bool) {
	seen := false
	for len(update) > 0 {
		num, body, n := field(update)
		if n < 0 {
			return nil, false
		}
		if num == 1 && body != nil {
			if seen {
				return nil, false
			}
			seen, path = true, body
		}
		update = update[n:]
	}
	return path, true
}

// appendNames writes the element names of an encoded Path into names from
// index n on, module prefixes stripped as classify does, sets bit i of keyed
// when element i carries a key map entry, captures the resource "name" key
// under pipeResourceBasePath, and returns the updated state; ok is false when
// the Path cannot be parsed or names is full.
func appendNames(names *[maxNames][]byte, n int, keyed uint16, resKey []byte, resState uint8, path []byte) (int, uint16, []byte, uint8, bool) {
	for len(path) > 0 {
		num, elem, size := field(path)
		if size < 0 {
			return 0, 0, nil, 0, false
		}
		if num == 3 && elem != nil {
			if n == maxNames {
				return 0, 0, nil, 0, false
			}
			captureRes := n == len(pipeResourceBasePath)-1 && matchPathPrefix(names[:n], pipeResourceBasePath[:n])
			var name []byte
			var haveName, dupName, seenNameKey, ambigKey bool
			var localResKey []byte
			for len(elem) > 0 {
				enum, v, esize := field(elem)
				if esize < 0 {
					return 0, 0, nil, 0, false
				}
				if enum == 1 && v != nil {
					if haveName {
						dupName = true
					}
					haveName = true
					name = v
				} else if enum == 2 {
					if v != nil {
						keyed |= 1 << uint(n)
						if captureRes && !ambigKey {
							k, val, mok := scanPathKeyEntry(v)
							if !mok {
								ambigKey = true
							} else if string(k) == "name" {
								if seenNameKey {
									ambigKey = true
								} else {
									seenNameKey = true
									localResKey = val
								}
							}
						}
					} else if captureRes {
						ambigKey = true
					}
				}
				elem = elem[esize:]
			}
			if i := bytes.IndexByte(name, ':'); i >= 0 {
				name = name[i+1:]
			}
			if captureRes && string(name) == "resource" {
				if dupName || ambigKey {
					resKey, resState = nil, resKeyAmbiguous
				} else {
					resKey, resState = localResKey, resKeyValid
				}
			}
			names[n] = name
			n++
		}
		path = path[size:]
	}
	return n, keyed, resKey, resState, true
}

// DecodeCounterWireInto decodes a pure counter-only gNMI SubscribeResponse
// directly from protobuf wire bytes into dst[:0], skipping protobuf PathElem,
// key-map, TypedValue, and Notification allocations on the hot counter path.
//
// It handles well-formed registered_ext extensions (field 5, carried by Junos
// telemetry) and valid UTF-8 Path.origin values not claimed by an origin
// normalizer (e.g. IOS-XR's origin="openconfig"). It returns handled=false on
// any message it cannot reason about with 100% equivalence to DropUnmodelled +
// proto.Unmarshal + NormalizeInto: sync_response, error, non-registered or
// malformed extension, delete, atomic, empty notification, Prefix.origin in
// originNormalizers, non-empty target, deprecated fields, non-counter path,
// repeated singular fields, extra/missing/duplicate interface keys, invalid
// UTF-8, unknown/malformed wire tags, or non-integer/negative TypedValues.
// Whenever handled=false, callers must fall back to the standard path.
func DecodeCounterWireInto(dst []Observation, device string, msg []byte, recv time.Time) (res Result, prefiltered int, handled bool) {
	if _, custom := rootNormalizers["interfaces"]; custom {
		return Result{}, 0, false
	}

	// Level 1: SubscribeResponse — one update (field 1) plus optional
	// well-formed registered_ext extensions (field 5).
	var notif []byte
	haveNotif := false
	for off := 0; off < len(msg); {
		num, typ, n := protowire.ConsumeTag(msg[off:])
		if n < 0 || typ != protowire.BytesType {
			return Result{}, 0, false
		}
		v, m := protowire.ConsumeBytes(msg[off+n:])
		if m < 0 {
			return Result{}, 0, false
		}
		switch num {
		case 1:
			if haveNotif {
				return Result{}, 0, false
			}
			notif, haveNotif = v, true
		case 5:
			if !scanRegisteredExtension(v) {
				return Result{}, 0, false
			}
		default:
			return Result{}, 0, false
		}
		off += n + m
	}
	if !haveNotif {
		return Result{}, 0, false
	}

	// Level 2: Notification — optional timestamp (1) and prefix (2) before updates (4).
	var (
		ts               int64
		haveTS           bool
		havePrefix       bool
		sawUpdate        bool
		prefixLen        int
		prefixBranch     uint8
		prefixIfaceBytes []byte
		prefixLeafBytes  []byte
		prefixLeafHasKey bool
		devTS            time.Time
		lastIface        string
	)
	obs := dst[:0]

	for off := 0; off < len(notif); {
		num, typ, n := protowire.ConsumeTag(notif[off:])
		if n < 0 {
			goto fallback
		}
		off += n
		switch num {
		case 1: // timestamp (int64 varint)
			if typ != protowire.VarintType || haveTS || sawUpdate {
				goto fallback
			}
			v, m := protowire.ConsumeVarint(notif[off:])
			if m < 0 {
				goto fallback
			}
			ts, haveTS = int64(v), true
			off += m
		case 2: // prefix (Path)
			if typ != protowire.BytesType || havePrefix || sawUpdate {
				goto fallback
			}
			body, m := protowire.ConsumeBytes(notif[off:])
			if m < 0 {
				goto fallback
			}
			off += m
			havePrefix = true
			var ok bool
			prefixLen, prefixBranch, prefixIfaceBytes, prefixLeafBytes, prefixLeafHasKey, ok = scanCounterPath(body, 0, true, counterBranchUnknown, nil, nil, false)
			if !ok {
				goto fallback
			}
		case 4: // update (Update)
			if typ != protowire.BytesType {
				goto fallback
			}
			body, m := protowire.ConsumeBytes(notif[off:])
			if m < 0 {
				goto fallback
			}
			off += m
			if !sawUpdate {
				sawUpdate = true
				devTS = time.Unix(0, ts)
			}
			pathBytes, val, ok := scanCounterUpdate(body)
			if !ok {
				goto fallback
			}
			total, branch, ifaceBytes, leafBytes, leafHasKey, ok := scanCounterPath(pathBytes, prefixLen, false, prefixBranch, prefixIfaceBytes, prefixLeafBytes, prefixLeafHasKey)
			if !ok {
				goto fallback
			}
			var (
				leafDepth int
				leaves    map[string]Field
			)
			switch branch {
			case counterBranchState:
				leafDepth = len(countersPath) + 1
				leaves = counterLeaves
			case counterBranchEth:
				leafDepth = len(ethCountersPath) + 1
				leaves = ethCounterLeaves
			default:
				goto fallback
			}
			if total < leafDepth {
				goto fallback
			}
			if total == leafDepth {
				if f, modelled := leaves[string(leafBytes)]; modelled {
					if leafHasKey {
						goto fallback
					}
					if len(lastIface) != len(ifaceBytes) || lastIface != string(ifaceBytes) {
						lastIface = string(ifaceBytes)
					}
					obs = append(obs, Observation{
						Domain:    DomainInterface,
						Device:    device,
						Interface: lastIface,
						Field:     f,
						DeviceTS:  devTS,
						RecvTS:    recv,
						Uint:      val,
					})
					continue
				}
			}
			if branch == counterBranchEth && total == leafDepth+1 && leafHasKey && string(leafBytes) == "jnx-pfc-statistics" {
				goto fallback
			}
			prefiltered++
		default:
			goto fallback
		}
	}
	if !sawUpdate {
		goto fallback
	}
	return Result{Observations: obs}, prefiltered, true

fallback:
	clear(obs)
	return Result{}, 0, false
}

// scanRegisteredExtension validates one encoded gnmi_ext.Extension carrying at
// most a single well-formed registered_ext (field 1) with optional id (1, varint)
// and msg (2, bytes) fields. Any other extension type, repeated singular field,
// or malformed wire encoding returns false so DecodeCounterWireInto falls back
// to proto.Unmarshal.
func scanRegisteredExtension(ext []byte) bool {
	haveReg := false
	for len(ext) > 0 {
		num, typ, n := protowire.ConsumeTag(ext)
		if n < 0 || num != 1 || typ != protowire.BytesType || haveReg {
			return false
		}
		reg, m := protowire.ConsumeBytes(ext[n:])
		if m < 0 {
			return false
		}
		ext = ext[n+m:]
		haveReg = true
		haveID, haveMsg := false, false
		for len(reg) > 0 {
			rnum, rtyp, rn := protowire.ConsumeTag(reg)
			if rn < 0 {
				return false
			}
			reg = reg[rn:]
			switch rnum {
			case 1: // id (ExtensionID enum -> varint)
				if rtyp != protowire.VarintType || haveID {
					return false
				}
				_, rm := protowire.ConsumeVarint(reg)
				if rm < 0 {
					return false
				}
				reg, haveID = reg[rm:], true
			case 2: // msg (bytes)
				if rtyp != protowire.BytesType || haveMsg {
					return false
				}
				_, rm := protowire.ConsumeBytes(reg)
				if rm < 0 {
					return false
				}
				reg, haveMsg = reg[rm:], true
			default:
				return false
			}
		}
	}
	return true
}

const (
	counterBranchUnknown uint8 = iota
	counterBranchState
	counterBranchEth
)

// scanCounterPath validates one encoded gNMI Path starting at element index idx
// (0 for Prefix or a full update path; prefixLen for a relative update path).
func scanCounterPath(path []byte, idx int, isPrefix bool, branch uint8, ifaceBytes, leafBytes []byte, leafHasKey bool) (total int, outBranch uint8, iface, leaf []byte, hasKey, ok bool) {
	iface, leaf, hasKey = ifaceBytes, leafBytes, leafHasKey
	haveOrigin := false
	for len(path) > 0 {
		num, typ, n := protowire.ConsumeTag(path)
		if n < 0 || typ != protowire.BytesType {
			return 0, 0, nil, nil, false, false
		}
		v, m := protowire.ConsumeBytes(path[n:])
		if m < 0 {
			return 0, 0, nil, nil, false, false
		}
		path = path[n+m:]
		switch num {
		case 2: // origin (string)
			if haveOrigin || !utf8.Valid(v) {
				return 0, 0, nil, nil, false, false
			}
			if isPrefix && len(v) > 0 {
				if _, custom := originNormalizers[string(v)]; custom {
					return 0, 0, nil, nil, false, false
				}
			}
			haveOrigin = true
			continue
		case 3: // elem (PathElem)
			if idx == maxNames {
				return 0, 0, nil, nil, false, false
			}
		default:
			return 0, 0, nil, nil, false, false
		}
		elem := v

		var rawName []byte
		haveName := false
		var keyVal []byte
		keyCount := 0
		for len(elem) > 0 {
			enum, etyp, en := protowire.ConsumeTag(elem)
			if en < 0 || etyp != protowire.BytesType {
				return 0, 0, nil, nil, false, false
			}
			v, em := protowire.ConsumeBytes(elem[en:])
			if em < 0 {
				return 0, 0, nil, nil, false, false
			}
			elem = elem[en+em:]
			switch enum {
			case 1: // name
				if haveName {
					return 0, 0, nil, nil, false, false
				}
				rawName, haveName = v, true
			case 2: // key map entry
				switch idx {
				case 1:
					if keyCount > 0 {
						return 0, 0, nil, nil, false, false
					}
					k, kv, mok := scanPathKeyEntry(v)
					if !mok || string(k) != "name" || len(kv) == 0 {
						return 0, 0, nil, nil, false, false
					}
					keyVal = kv
					keyCount++
				case 0, 2, 3:
					return 0, 0, nil, nil, false, false
				case 4:
					if branch == counterBranchEth {
						return 0, 0, nil, nil, false, false
					}
					fallthrough
				default:
					if _, _, mok := scanPathKeyEntry(v); !mok {
						return 0, 0, nil, nil, false, false
					}
					keyCount++
				}
			default:
				return 0, 0, nil, nil, false, false
			}
		}
		if !haveName || len(rawName) == 0 || !utf8.Valid(rawName) {
			return 0, 0, nil, nil, false, false
		}
		name := rawName
		if i := bytes.IndexByte(name, ':'); i >= 0 {
			name = name[i+1:]
		}
		switch idx {
		case 0:
			if string(name) != "interfaces" {
				return 0, 0, nil, nil, false, false
			}
		case 1:
			if string(name) != "interface" || keyCount != 1 {
				return 0, 0, nil, nil, false, false
			}
			iface = keyVal
		case 2:
			switch string(name) {
			case "state":
				branch = counterBranchState
			case "ethernet":
				branch = counterBranchEth
			default:
				return 0, 0, nil, nil, false, false
			}
		case 3:
			if branch == counterBranchState {
				if string(name) != "counters" {
					return 0, 0, nil, nil, false, false
				}
			} else if string(name) != "state" {
				return 0, 0, nil, nil, false, false
			}
		case 4:
			if branch == counterBranchEth {
				if string(name) != "counters" {
					return 0, 0, nil, nil, false, false
				}
			} else {
				leaf = name
				hasKey = keyCount > 0
			}
		case 5:
			if branch == counterBranchEth {
				leaf = name
				hasKey = keyCount > 0
			}
		}
		idx++
	}
	return idx, branch, iface, leaf, hasKey, true
}

func scanPathKeyEntry(entry []byte) (k, v []byte, ok bool) {
	haveK, haveV := false, false
	for len(entry) > 0 {
		num, typ, n := protowire.ConsumeTag(entry)
		if n < 0 || typ != protowire.BytesType {
			return nil, nil, false
		}
		val, m := protowire.ConsumeBytes(entry[n:])
		if m < 0 {
			return nil, nil, false
		}
		entry = entry[n+m:]
		switch num {
		case 1:
			if haveK || !utf8.Valid(val) {
				return nil, nil, false
			}
			k, haveK = val, true
		case 2:
			if haveV || !utf8.Valid(val) {
				return nil, nil, false
			}
			v, haveV = val, true
		default:
			return nil, nil, false
		}
	}
	return k, v, true
}

func scanCounterUpdate(upd []byte) (pathBytes []byte, val uint64, ok bool) {
	var valBytes []byte
	havePath, haveVal := false, false
	for len(upd) > 0 {
		num, typ, n := protowire.ConsumeTag(upd)
		if n < 0 || typ != protowire.BytesType {
			return nil, 0, false
		}
		v, m := protowire.ConsumeBytes(upd[n:])
		if m < 0 {
			return nil, 0, false
		}
		upd = upd[n+m:]
		switch num {
		case 1: // path
			if havePath {
				return nil, 0, false
			}
			pathBytes, havePath = v, true
		case 3: // val (TypedValue)
			if haveVal {
				return nil, 0, false
			}
			valBytes, haveVal = v, true
		default:
			return nil, 0, false
		}
	}
	if !haveVal {
		return nil, 0, false
	}
	val, ok = scanCounterUintVal(valBytes)
	if !ok {
		return nil, 0, false
	}
	return pathBytes, val, true
}

func scanCounterUintVal(tv []byte) (uint64, bool) {
	var val uint64
	have := false
	for len(tv) > 0 {
		num, typ, n := protowire.ConsumeTag(tv)
		if n < 0 || typ != protowire.VarintType || have {
			return 0, false
		}
		u, m := protowire.ConsumeVarint(tv[n:])
		if m < 0 {
			return 0, false
		}
		tv = tv[n+m:]
		switch num {
		case 3: // uint_val
			val, have = u, true
		case 2: // int_val (non-negative only)
			if int64(u) < 0 {
				return 0, false
			}
			val, have = u, true
		default:
			return 0, false
		}
	}
	return val, have
}
