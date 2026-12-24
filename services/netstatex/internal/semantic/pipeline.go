package semantic

import (
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
)

const iosxrDPANPUStatsOrigin = "Cisco-IOS-XR-fretta-bcm-dpa-npu-stats-oper"

func init() {
	RegisterClassifier("components", classifyPipelineComponent)
	RegisterNotificationNormalizer(iosxrDPANPUStatsOrigin, "", normalizeIOSXRDPATraps)
}

// Bounded canonical snake_case allowlists guarantee strict Prometheus label
// cardinality across all ASIC vendors; unallowlisted leaves count as Unmapped.
var pipelineDropReasons = map[string]string{
	"adverse-aggregate":           "adverse_aggregate",
	"congestion-aggregate":        "congestion_aggregate",
	"packet-processing-aggregate": "packet_processing_aggregate",
	"lookup-aggregate":            "lookup_aggregate",
	"host-aggregate":              "host_aggregate",
	"queueing-aggregate":          "queueing_aggregate",
	"no-route":                    "no_route",
	"no-label":                    "no_label",
	"no-nexthop":                  "no_nexthop",
	"invalid-packet":              "invalid_packet",
	"urpf-fail":                   "urpf_fail",
	"acl-drops":                   "acl_drop",
	"fragment-total-drops":        "fragment_drop",
	"forwarding-policy":           "forwarding_policy",
	"incorrect-software-state":    "incorrect_software_state",
	"rate-limit":                  "rate_limit",
	"oversubscription":            "oversubscription",
	"in-drops":                    "in_drops",
	"out-drops":                   "out_drops",
}

var pipelineErrorReasons = map[string]string{
	"lookup-error":         "lookup_error",
	"parity-error":         "parity_error",
	"ecc-error":            "ecc_error",
	"crc-error":            "crc_error",
	"memory-error":         "memory_error",
	"tcam-error":           "tcam_error",
	"internal-error":       "internal_error",
	"fabric-error":         "fabric_error",
	"action-memory-error":  "action_memory_error",
	"host-interface-error": "host_interface_error",
	"queueing-error":       "queueing_error",
	"interface-error":      "interface_error",
	"lookup-memory":        "lookup_memory_error",
	"lookup-memory-ecc":    "lookup_memory_ecc",
}

var pipelineControlPlaneReasons = map[string]string{
	"queued-aggregate":        "cp_queued_pkts",
	"queued-bytes-aggregate":  "cp_queued_bytes",
	"dropped-aggregate":       "cp_dropped_pkts",
	"dropped-bytes-aggregate": "cp_dropped_bytes",
}

var pipelineFabricReasons = map[string]string{
	"fabric-aggregate": "fabric_aggregate",
	"fabric-drops":     "fabric_drop",
	"cell-drops":       "cell_drop",
	"crc-errors":       "fabric_crc_error",
	"link-down-drops":  "fabric_link_down_drop",
}

type pipelineResourceLeaf struct {
	resource string
	field    Field
}

var pipelineLookupPacketResources = map[string]pipelineResourceLeaf{
	"lookup-memory":       {resource: "lookup_memory", field: PipelineResourceMax},
	"lookup-memory-used":  {resource: "lookup_memory", field: PipelineResourceUsed},
	"lookup-utilization":  {resource: "lookup_memory", field: PipelineResourceUtilPct},
	"nexthop-memory":      {resource: "nexthop_memory", field: PipelineResourceMax},
	"nexthop-memory-used": {resource: "nexthop_memory", field: PipelineResourceUsed},
}

// junosNPUMemoryProps allowlists the four top-level Junos NPU memory pools
// delivered under /components/component[name=FPC*:NPU*]/properties/property/state/value.
var junosNPUMemoryProps = map[string]pipelineResourceLeaf{
	"mem-util-edmem-allocated":            {resource: "npu_edmem", field: PipelineResourceUsed},
	"mem-util-edmem-size":                 {resource: "npu_edmem", field: PipelineResourceMax},
	"mem-util-edmem-utilization":          {resource: "npu_edmem", field: PipelineResourceUtilPct},
	"mem-util-idmem-allocated":            {resource: "npu_idmem", field: PipelineResourceUsed},
	"mem-util-idmem-size":                 {resource: "npu_idmem", field: PipelineResourceMax},
	"mem-util-idmem-utilization":          {resource: "npu_idmem", field: PipelineResourceUtilPct},
	"mem-util-bulk-dmem-allocated":        {resource: "npu_bulk_dmem", field: PipelineResourceUsed},
	"mem-util-bulk-dmem-size":             {resource: "npu_bulk_dmem", field: PipelineResourceMax},
	"mem-util-bulk-dmem-utilization":      {resource: "npu_bulk_dmem", field: PipelineResourceUtilPct},
	"mem-util-next-hop-edmem-allocated":   {resource: "npu_nexthop_edmem", field: PipelineResourceUsed},
	"mem-util-next-hop-edmem-size":        {resource: "npu_nexthop_edmem", field: PipelineResourceMax},
	"mem-util-next-hop-edmem-utilization": {resource: "npu_nexthop_edmem", field: PipelineResourceUtilPct},
}

// pipelineResourceAllowlist maps OpenConfig and verified EOS/Junos EVO
// integrated-circuit/utilization resource names into bounded snake_case labels.
var pipelineResourceAllowlist = map[string]string{
	// Generic OpenConfig
	"ipv4-lpm":   "ipv4_lpm",
	"ipv6-lpm":   "ipv6_lpm",
	"tcam-acl":   "tcam_acl",
	"tcam-qos":   "tcam_qos",
	"tcam-pbr":   "tcam_pbr",
	"ecmp":       "ecmp",
	"fec":        "fec",
	"arp":        "arp",
	"nd":         "nd",
	"mpls-label": "mpls_label",
	"mac":        "mac",
	"nexthop":    "nexthop",
	"lpm":        "lpm",
	"lem":        "lem",
	// Arista EOS Jericho2c / SAND tables
	"ECMP/-/-":                "ecmp",
	"EcmpLevel1/-/-":          "ecmp_level1",
	"EcmpLevel2/-/-":          "ecmp_level2",
	"EcmpLevel3/-/-":          "ecmp_level3",
	"FEC/-/-":                 "fec",
	"FecLevel1/-/-":           "fec_level1",
	"FecLevel2/-/-":           "fec_level2",
	"FecLevel2/VxlanTunnel/-": "fec_level2_vxlan",
	"FecLevel3/-/-":           "fec_level3",
	"EEDB/-/-":                "eedb",
	"EEDB/ARP/-":              "eedb_arp",
	"EEDB/MplsTunnel/-":       "eedb_mpls_tunnel",
	"GLEM/Glem/-":             "glem",
	"LEM/-/-":                 "lem",
	"ESEM/-/-":                "esem",
	"ISEM1/-/-":               "isem1",
	"ISEM2/-/-":               "isem2",
	"ISEM3/-/-":               "isem3",
	"MCDB/-/-":                "mcdb",
	"TCAM/ACL/-":              "tcam_acl",
	"TCAM/PBR/-":              "tcam_pbr",
	"TCAM/QOS/-":              "tcam_qos",
	"TCAM/Flowspec/-":         "tcam_flowspec",
	"TCAM/CpuPolicy/-":        "tcam_cpu_policy",
	"Routing/Resource1/-":     "routing_resource1",
	"Routing/Resource2/-":     "routing_resource2",
	// Junos Evolved PTX tables
	"flt-vfilter":    "flt_vfilter",
	"flt-tcam":       "flt_tcam",
	"jnh-loadbal":    "jnh_loadbal",
	"jnh-mpls":       "jnh_mpls",
	"jnh-mm-global":  "jnh_mm_global",
	"jnh-replicated": "jnh_replicated",
	"policer-id":     "policer_id",
	"if-l2domain":    "if_l2domain",
	"mce-lag-member": "mce_lag_member",
	"mce-nh-map":     "mce_nh_map",
}

func pipelineBlockAllowed(block string) bool {
	switch block {
	case "lookup-block", "interface-block", "queueing-block", "host-interface-block", "fabric-block":
		return true
	default:
		return false
	}
}

// pipelineBlockPrefix maps allowed OpenConfig pipeline-counters sub-blocks to
// a short snake_case prefix used to disambiguate leaves shared across blocks.
var pipelineBlockPrefix = map[string]string{
	"lookup-block":         "lookup",
	"interface-block":      "interface",
	"queueing-block":       "queueing",
	"host-interface-block": "host_interface",
	"fabric-block":         "fabric",
}

// pipelineMultiBlockLeaves lists leaves that appear under multiple OpenConfig
// pipeline-counters blocks on the same component; prefixing them by block
// prevents silent overwrites and false rate resets across sibling blocks.
var pipelineMultiBlockLeaves = map[string]bool{
	"adverse-aggregate":        true,
	"congestion-aggregate":     true,
	"in-drops":                 true,
	"out-drops":                true,
	"rate-limit":               true,
	"oversubscription":         true,
	"incorrect-software-state": true,
	"parity-error":             true,
	"ecc-error":                true,
	"memory-error":             true,
	"internal-error":           true,
}

func scopedBlockReason(block, leaf, canonical string) string {
	if pipelineMultiBlockLeaves[leaf] {
		if pfx := pipelineBlockPrefix[block]; pfx != "" {
			return pfx + "_" + canonical
		}
	}
	return canonical
}

// classifyPipelineComponent maps OpenConfig /components/component[name=C]/integrated-circuit/...
// and allowlisted Junos NPU memory properties into DomainPipeline.
func classifyPipelineComponent(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 3 || name(elems[1]) != "component" {
		return Observation{}, false
	}
	comp := elems[1].GetKey()["name"]
	if comp == "" {
		return Observation{}, false
	}
	switch name(elems[2]) {
	case "integrated-circuit":
		if len(elems) == 3 {
			return Observation{Domain: DomainPipeline, Interface: comp, Field: PipelineComponentEntity}, true
		}
		return classifyIntegratedCircuit(comp, elems[3:])
	case "properties":
		// Junos /junos/system/linecard/npu/memory arrives as
		// /components/component[name=FPC0:NPU0]/properties/property[name=mem-util-*]/state/value.
		if len(elems) == 6 && name(elems[3]) == "property" && name(elems[4]) == "state" && name(elems[5]) == "value" {
			if rl, ok := junosNPUMemoryProps[elems[3].GetKey()["name"]]; ok {
				return Observation{Domain: DomainPipeline, Interface: comp, NeighborKey: rl.resource, Field: rl.field}, true
			}
		}
	}
	return Observation{}, false
}

// pipelineResourceStateLeaves are the modelled leaves under
// /components/component/integrated-circuit/utilization/resources/resource/state.
// DropUnmodelled keeps exactly these.
var pipelineResourceStateLeaves = map[string]Field{
	"used":         PipelineResourceUsed,
	"max-limit":    PipelineResourceMax,
	"used-percent": PipelineResourceUtilPct,
}

func classifyIntegratedCircuit(comp string, rest []*gnmipb.PathElem) (Observation, bool) {
	switch name(rest[0]) {
	case "pipeline-counters":
		if len(rest) < 3 {
			return Observation{}, false
		}
		sub := rest[1:]
		switch name(sub[0]) {
		case "drop":
			if len(sub) == 3 && name(sub[1]) == "state" {
				if reason, ok := pipelineDropReasons[name(sub[2])]; ok {
					return Observation{Domain: DomainPipeline, Interface: comp, NeighborKey: reason, Field: PipelineDropCounter}, true
				}
			}
			if len(sub) == 4 && pipelineBlockAllowed(name(sub[1])) && name(sub[2]) == "state" {
				block, leaf := name(sub[1]), name(sub[3])
				if block == "fabric-block" {
					if reason, ok := pipelineFabricReasons[leaf]; ok {
						return Observation{Domain: DomainPipeline, Interface: comp, NeighborKey: reason, Field: PipelineFabricCounter}, true
					}
				}
				if reason, ok := pipelineDropReasons[leaf]; ok {
					return Observation{Domain: DomainPipeline, Interface: comp, NeighborKey: scopedBlockReason(block, leaf, reason), Field: PipelineDropCounter}, true
				}
			}
		case "errors":
			if len(sub) == 3 && name(sub[1]) == "state" {
				if reason, ok := pipelineErrorReasons[name(sub[2])]; ok {
					return Observation{Domain: DomainPipeline, Interface: comp, NeighborKey: reason, Field: PipelineErrorCounter}, true
				}
			}
			if len(sub) == 4 && pipelineBlockAllowed(name(sub[1])) && name(sub[2]) == "state" {
				block, leaf := name(sub[1]), name(sub[3])
				if reason, ok := pipelineErrorReasons[leaf]; ok {
					return Observation{Domain: DomainPipeline, Interface: comp, NeighborKey: scopedBlockReason(block, leaf, reason), Field: PipelineErrorCounter}, true
				}
			}
		case "control-plane-traffic":
			if len(sub) == 3 && name(sub[1]) == "state" {
				if reason, ok := pipelineControlPlaneReasons[name(sub[2])]; ok {
					return Observation{Domain: DomainPipeline, Interface: comp, NeighborKey: reason, Field: PipelineControlPlaneCounter}, true
				}
			}
		case "packet":
			if len(sub) == 4 && name(sub[1]) == "lookup-block" && name(sub[2]) == "state" {
				if rl, ok := pipelineLookupPacketResources[name(sub[3])]; ok {
					return Observation{Domain: DomainPipeline, Interface: comp, NeighborKey: rl.resource, Field: rl.field}, true
				}
			}
		}
	case "utilization":
		// utilization/resources/resource[name=R]/state/{used,max-limit,used-percent}
		if len(rest) == 5 && name(rest[1]) == "resources" && name(rest[2]) == "resource" && name(rest[3]) == "state" {
			canonical, ok := pipelineResourceAllowlist[rest[2].GetKey()["name"]]
			if !ok {
				return Observation{}, false
			}
			if f, ok := pipelineResourceStateLeaves[name(rest[4])]; ok {
				return Observation{Domain: DomainPipeline, Interface: comp, NeighborKey: canonical, Field: f}, true
			}
		}
	}
	return Observation{}, false
}

type iosxrDPATrapSpec struct {
	reason      string
	field       Field
	useAccepted bool
}

// iosxrDPATraps maps verified Cisco IOS-XR Fretta BCM DPA trap strings 1:1 into
// bounded canonical reasons so distinct trap-ids never collide on one counter.
var iosxrDPATraps = map[string]iosxrDPATrapSpec{
	"RxTrapMimDiscardMacsaDrop (IRB)":     {reason: "mac_sa_discard_drop", field: PipelineDropCounter},
	"RxTrapMimDiscardMacsaTrap (ERP_BDL)": {reason: "mac_sa_discard_trap", field: PipelineControlPlaneCounter, useAccepted: true},
	"RxTrapMimDiscardMacsaSnoop(dot1x)":   {reason: "mac_sa_discard_snoop", field: PipelineControlPlaneCounter, useAccepted: true},
	"RxTrapL2DiscardMacsaTrap":            {reason: "l2_mac_sa_discard", field: PipelineDropCounter},
	"RxTrapSaEqualsDa":                    {reason: "sa_equals_da", field: PipelineDropCounter},
	"RxTrapIpv4Ttl0":                      {reason: "ipv4_ttl_expired", field: PipelineDropCounter},
	"RxTrapIpv4Ttl1":                      {reason: "ipv4_ttl1_trap", field: PipelineControlPlaneCounter, useAccepted: true},
	"RxTrapIpv6HopLimit0":                 {reason: "ipv6_hop_limit_expired", field: PipelineDropCounter},
	"RxTrapUcLooseRpfFail":                {reason: "urpf_loose_fail", field: PipelineDropCounter},
	"RxTrapUcStrictRpfFail":               {reason: "urpf_strict_fail", field: PipelineDropCounter},
	"RxTrapL3UcNoRoute":                   {reason: "no_route", field: PipelineDropCounter},
	"RxTrapIpv4NoRoute":                   {reason: "ipv4_no_route", field: PipelineDropCounter},
	"RxTrapMplsUnexpectedBos":             {reason: "mpls_unexpected_bos", field: PipelineDropCounter},
	"RxTrapMplsTtl0":                      {reason: "mpls_ttl_expired", field: PipelineDropCounter},
	"RxTrapAclDrop":                       {reason: "acl_drop", field: PipelineDropCounter},
	"RxTrapParityError":                   {reason: "parity_error", field: PipelineErrorCounter},
	"RxTrapEccError":                      {reason: "ecc_error", field: PipelineErrorCounter},
}

type dpaTrapKey struct {
	comp   string
	trapID string
}

type dpaTrapAcc struct {
	trapStr     string
	dropped     uint64
	hasDropped  bool
	accepted    uint64
	hasAccepted bool
}

func extractIOSXRDPATrapPath(elems []*gnmipb.PathElem) (comp, trapID, leaf string, ok bool) {
	// /dpa/stats/nodes/node[node-name=N]/npu-numbers/npu-number[npu-id=I]/display/trap-ids/trap-id[trap-id=T]/<leaf>
	if len(elems) != 10 || name(elems[0]) != "dpa" || name(elems[1]) != "stats" ||
		name(elems[2]) != "nodes" || name(elems[3]) != "node" ||
		name(elems[4]) != "npu-numbers" || name(elems[5]) != "npu-number" ||
		name(elems[6]) != "display" || name(elems[7]) != "trap-ids" || name(elems[8]) != "trap-id" {
		return "", "", "", false
	}
	node := elems[3].GetKey()["node-name"]
	npu := elems[5].GetKey()["npu-id"]
	trapID = elems[8].GetKey()["trap-id"]
	if node == "" || npu == "" || trapID == "" {
		return "", "", "", false
	}
	return node + ":NPU" + npu, trapID, name(elems[9]), true
}

// normalizeIOSXRDPATraps decodes Cisco-IOS-XR-fretta-bcm-dpa-npu-stats-oper
// trap-ids notifications using a strict 1:1 trap-string allowlist.
func normalizeIOSXRDPATraps(base Observation, n *gnmipb.Notification) (Result, bool) {
	var r Result
	var joinBuf [maxPathElems]*gnmipb.PathElem
	pe := n.GetPrefix().GetElem()
	var pfxBuf []*gnmipb.PathElem
	if len(pe) > 0 && len(pe) < len(joinBuf) {
		copy(joinBuf[:], pe)
		pfxBuf = joinBuf[:len(pe)]
	}

	var order []dpaTrapKey
	traps := map[dpaTrapKey]*dpaTrapAcc{}
	for _, u := range n.GetUpdate() {
		elems := joinWithPrefix(pfxBuf, pe, u.GetPath().GetElem())
		comp, trapID, leaf, ok := extractIOSXRDPATrapPath(elems)
		if !ok {
			r.Unmapped++
			continue
		}
		k := dpaTrapKey{comp: comp, trapID: trapID}
		acc := traps[k]
		if acc == nil {
			acc = &dpaTrapAcc{}
			traps[k] = acc
			order = append(order, k)
		}
		switch leaf {
		case "trap-string":
			s, err := gnmi.String(u.GetVal())
			if err != nil {
				recordDecodeError(&r, dpaTrapStringLabel, u.GetVal(), err)
				continue
			}
			acc.trapStr = strings.TrimSpace(s)
		case "packet-dropped":
			v, err := gnmi.Uint(u.GetVal())
			if err != nil {
				recordDecodeError(&r, dpaPacketDroppedLabel, u.GetVal(), err)
				continue
			}
			acc.dropped = v
			acc.hasDropped = true
		case "packet-accepted":
			v, err := gnmi.Uint(u.GetVal())
			if err != nil {
				recordDecodeError(&r, dpaPacketAcceptedLabel, u.GetVal(), err)
				continue
			}
			acc.accepted = v
			acc.hasAccepted = true
		default:
			r.Unmapped++
		}
	}

	for _, k := range order {
		acc := traps[k]
		spec, allowed := iosxrDPATraps[acc.trapStr]
		if !allowed {
			if acc.trapStr != "" {
				r.Unmapped++
			}
			if acc.hasDropped {
				r.Unmapped++
			}
			if acc.hasAccepted {
				r.Unmapped++
			}
			continue
		}
		if spec.useAccepted {
			if acc.hasAccepted {
				o := base
				o.Domain = DomainPipeline
				o.Interface = k.comp
				o.NeighborKey = spec.reason
				o.Field = spec.field
				o.Uint = acc.accepted
				r.Observations = append(r.Observations, o)
			}
			if acc.hasDropped {
				r.Unmapped++
			}
		} else {
			if acc.hasDropped {
				o := base
				o.Domain = DomainPipeline
				o.Interface = k.comp
				o.NeighborKey = spec.reason
				o.Field = spec.field
				o.Uint = acc.dropped
				r.Observations = append(r.Observations, o)
			}
			if acc.hasAccepted {
				r.Unmapped++
			}
		}
	}

	for range n.GetDelete() {
		r.Unmapped++
	}
	return r, true
}
