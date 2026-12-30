package semantic

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
)

// maxPathElems is the longest path, prefix included, that is looked at. The longest
// one modelled is an IS-IS adjacency SID, 22 elements.
const maxPathElems = 32

// pathBufPool recycles fixed-size path-join scratch arrays across notifications
// with a non-empty Prefix, avoiding per-notification heap allocations when
// dispatching through registered ClassifierFunc values.
var pathBufPool = sync.Pool{New: func() any { return new([maxPathElems]*gnmipb.PathElem) }}

func init() {
	RegisterClassifier("interfaces", classifyInterfaces)
	RegisterClassifier("lacp", classifyLACP)
	RegisterClassifier("lldp", classifyLLDP)
	RegisterClassifier("components", classifyOpticsComponent)
}

// counterLeaves are the modelled leaves under state/counters. DropUnmodelled
// keeps exactly these.
var counterLeaves = map[string]Field{
	"in-octets": RxOctets, "out-octets": TxOctets,
	"in-pkts": RxPkts, "out-pkts": TxPkts,
	"in-errors": RxErrors, "out-errors": TxErrors,
	"in-discards": RxDiscards, "out-discards": TxDiscards,
	"in-fcs-errors":   RxFCSErrors,
	"in-unicast-pkts": RxUnicastPkts, "out-unicast-pkts": TxUnicastPkts,
	"in-multicast-pkts": RxMulticastPkts, "out-multicast-pkts": TxMulticastPkts,
	"in-broadcast-pkts": RxBroadcastPkts, "out-broadcast-pkts": TxBroadcastPkts,
	"in-pause-pkts": RxPausePkts, "out-pause-pkts": TxPausePkts,
	"carrier-transitions": CarrierTransitions,
}

// ethCounterLeaves are the modelled leaves under ethernet/state/counters.
// DropUnmodelled keeps exactly these.
var ethCounterLeaves = map[string]Field{
	"in-mac-pause-frames":  RxPausePkts,
	"out-mac-pause-frames": TxPausePkts,
}

var lldpLeaves = map[string]Field{
	"chassis-id": LLDPChassisID, "chassis-id-type": LLDPChassisIDType,
	"port-id": LLDPPortID, "port-id-type": LLDPPortIDType,
	"system-name": LLDPSystemName, "system-description": LLDPSystemDesc,
	"port-description":   LLDPPortDesc,
	"management-address": LLDPMgmtAddr, "management-address-type": LLDPMgmtAddrType,
	"last-update-time": LLDPLastUpdate,
}

var opticLeaves = map[string]Field{
	"present": OpticPresent, "form-factor": OpticFormFactor, "vendor": OpticVendor,
	"vendor-part": OpticVendorPart, "serial-no": OpticSerial, "ethernet-pmd": OpticPMD,
	"fec-mode": OpticFECMode, "fec-status": OpticFECStatus,
	"fec-corrected-bits": OpticFECCorrectedBits, "fec-uncorrectable-blocks": OpticFECUncorrectableBlocks,
	"fault-condition": OpticFaultCondition,
}
var channelInstant = map[string]Field{"input-power": OpticRxPower, "output-power": OpticTxPower, "laser-bias-current": OpticBias}
var channelBools = map[string]Field{"rx-los": OpticRxLOS, "tx-failure": OpticTxFault, "rx-cdr-lol": OpticRxCDRLOL}

var ocThresholdLeaves = map[string]map[string]Field{
	"WARNING": {
		"input-power-lower":  OpticRxLowWarnThreshold,
		"input-power-upper":  OpticRxHighWarnThreshold,
		"output-power-lower": OpticTxLowWarnThreshold,
		"output-power-upper": OpticTxHighWarnThreshold,
	},
	"CRITICAL": {
		"input-power-lower":  OpticRxLowAlarmThreshold,
		"input-power-upper":  OpticRxHighAlarmThreshold,
		"output-power-lower": OpticTxLowAlarmThreshold,
		"output-power-upper": OpticTxHighAlarmThreshold,
	},
}

var junosOpticThresholds = map[string]Field{
	"laser_rx_power_high_alarm_threshold_dbm":       OpticRxHighAlarmThreshold,
	"laser_rx_power_low_alarm_threshold_dbm":        OpticRxLowAlarmThreshold,
	"laser_rx_power_high_warning_threshold_dbm":     OpticRxHighWarnThreshold,
	"laser_rx_power_low_warning_threshold_dbm":      OpticRxLowWarnThreshold,
	"laser_output_power_high_alarm_threshold_dbm":   OpticTxHighAlarmThreshold,
	"laser_output_power_low_alarm_threshold_dbm":    OpticTxLowAlarmThreshold,
	"laser_output_power_high_warning_threshold_dbm": OpticTxHighWarnThreshold,
	"laser_output_power_low_warning_threshold_dbm":  OpticTxLowWarnThreshold,
}

var junosLaneLeaves = map[string]Field{
	"lane_rx_loss_of_signal_alarm":           OpticRxLOS,
	"lane_laser_receiver_power_low_alarm":    OpticRxLowAlarm,
	"lane_laser_receiver_power_low_warning":  OpticRxLowWarn,
	"lane_laser_receiver_power_high_alarm":   OpticRxHighAlarm,
	"lane_laser_receiver_power_high_warning": OpticRxHighWarn,
	"lane_laser_output_power_low_alarm":      OpticTxLowAlarm,
	"lane_laser_output_power_low_warning":    OpticTxLowWarn,
	"lane_laser_output_power_high_alarm":     OpticTxHighAlarm,
	"lane_laser_output_power_high_warning":   OpticTxHighWarn,
	"media_fec_corr_bits":                    OpticLaneFECCorrectedBits,
	"media_fec_uncorr_blocks":                OpticLaneFECUncorrectableBlocks,
}

// Normalize turns one SubscribeResponse into Observations. Unknown paths are
// counted, never fatal; a value that does not fit its field is a decode error.
func Normalize(device string, resp *gnmipb.SubscribeResponse, recv time.Time) Result {
	return NormalizeInto(nil, device, resp, recv)
}

// NormalizeInto is Normalize appending to buf[:0], so a caller that handles one
// response at a time reuses one buffer instead of allocating per response.
func NormalizeInto(buf []Observation, device string, resp *gnmipb.SubscribeResponse, recv time.Time) Result {
	return NormalizeStreamInto(buf, device, "", resp, recv)
}

// NormalizeStreamInto is NormalizeInto scoped to the originating stream domain
// so ambiguous parent-path deletes (such as /network-instances/network-instance[name=X]
// or /components/component[name=X]) route only to the owning stream's domain.
func NormalizeStreamInto(buf []Observation, device string, stream Domain, resp *gnmipb.SubscribeResponse, recv time.Time) Result {
	r := Result{Observations: buf[:0]}
	if resp.GetSyncResponse() {
		r.Sync = true
		return r
	}
	n := resp.GetUpdate()
	if n == nil {
		return r
	}
	base := Observation{Device: device, DeviceTS: time.Unix(0, n.GetTimestamp()), RecvTS: recv}
	if fn := lookupNotificationNormalizer(n); fn != nil {
		if res, ok := fn(base, n); ok {
			return res
		}
	}
	prefix := n.GetPrefix()
	pe := prefix.GetElem()
	updates := n.GetUpdate()
	deletes := n.GetDelete()
	if (len(pe) > 0 && name(pe[0]) == "Sysdb") || (len(pe) == 0 && (prefix.GetOrigin() == eosNativeOrigin || prefix.GetOrigin() == "")) {
		updates, deletes = normalizeEOSHardware(&r, base, n)
	}
	var prefixClassifiers []ClassifierFunc
	if len(pe) > 0 {
		prefixClassifiers = rootClassifiers[name(pe[0])]
		if len(prefixClassifiers) == 0 {
			r.Unmapped += len(updates) + len(deletes)
			return r
		}
	}
	var jb *[maxPathElems]*gnmipb.PathElem
	var joinBuf []*gnmipb.PathElem
	if len(pe) > 0 && len(pe) < len(jb) && (len(updates) > 0 || len(deletes) > 0) {
		jb = pathBufPool.Get().(*[maxPathElems]*gnmipb.PathElem)
		copy(jb[:], pe)
		joinBuf = jb[:len(pe)]
	}
	for _, u := range updates {
		elems := joinWithPrefix(joinBuf, pe, u.GetPath().GetElem())
		o, ok := classify(prefixClassifiers, elems)
		if !ok || o.Field == "" || (o.Field == EVPNVNI && isEOSIMETLabelEntryPath(elems)) || (o.Field == FwdEOSRouteBucket && len(elems) <= 6) {
			r.Unmapped++
			continue
		}
		spec, ok := fieldSpecs[o.Field]
		if !ok || spec.Kind == KindEntity {
			r.Unmapped++
			continue
		}
		o.Device, o.DeviceTS, o.RecvTS = base.Device, base.DeviceTS, base.RecvTS
		if err := decodeSpec(&o, spec, u.GetVal()); err != nil {
			recordDecodeError(&r, o.Field, u.GetVal(), err)
			continue
		}
		if o.Field == CompLastSwitchoverReason && len(elems) > 0 && name(elems[len(elems)-1]) == "trigger" {
			o.Str = gnmi.StripPrefix(o.Str)
		}
		if o.Field == OSPFAdjState {
			o.Str = normalizeOSPFAdjState(o.Str)
		}
		if o.Field == EVPNVNI && isEOSIMETLabelPath(elems) {
			o.Uint &= 0xFFFFFF
		}
		r.Observations = append(r.Observations, o)
	}
	for _, p := range deletes {
		elems := joinWithPrefix(joinBuf, pe, p.GetElem())
		o, ok := classifyDelete(prefixClassifiers, elems, stream)
		if !ok {
			r.Unmapped++
			continue
		}
		if o.Field != "" {
			if spec, ok := fieldSpecs[o.Field]; ok && spec.DeleteTarget != nil {
				o.Field = *spec.DeleteTarget
			}
		}
		o.Device, o.DeviceTS, o.RecvTS, o.Delete = base.Device, base.DeviceTS, base.RecvTS, true
		r.Observations = append(r.Observations, o)
	}
	if jb != nil {
		clear(jb[:])
		pathBufPool.Put(jb)
	}
	return r
}

// joinWithPrefix joins pe and ue, reusing buf when cap(buf) >= len(pe)+len(ue).
// Precondition: when len(pe) > 0 and cap(buf) >= len(pe), buf[:len(pe)] must
// already hold pe.
// A path over maxPathElems comes back nil, which no classifier maps: joining it
// for every update let one frame of a few megabytes allocate gigabytes.
func joinWithPrefix(buf, pe, ue []*gnmipb.PathElem) []*gnmipb.PathElem {
	if len(pe)+len(ue) > maxPathElems {
		return nil
	}
	if len(pe) == 0 {
		return ue
	}
	if len(ue) == 0 {
		return pe
	}
	if len(pe)+len(ue) <= cap(buf) {
		return append(buf[:len(pe)], ue...)
	}
	out := make([]*gnmipb.PathElem, 0, len(pe)+len(ue))
	out = append(out, pe...)
	return append(out, ue...)
}

func name(e *gnmipb.PathElem) string { return gnmi.StripPrefix(e.GetName()) }

// classify dispatches a joined path to the classifiers registered for its
// top-level YANG root element (reusing fns when already resolved from Prefix).
// An entity-level path yields an empty Field.
func classify(fns []ClassifierFunc, elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 2 {
		return Observation{}, false
	}
	if fns == nil {
		fns = rootClassifiers[name(elems[0])]
	}
	for _, fn := range fns {
		if o, ok := fn(elems); ok {
			return o, true
		}
	}
	return Observation{}, false
}

// classifyDelete routes delete paths with optional stream affinity so shared
// YANG parent paths never cross-delete or revive an unrelated domain.
func classifyDelete(fns []ClassifierFunc, elems []*gnmipb.PathElem, stream Domain) (Observation, bool) {
	if stream == "" {
		return classify(fns, elems)
	}
	if len(elems) < 2 {
		return Observation{}, false
	}
	root := name(elems[0])
	if len(elems) == 2 {
		switch {
		case stream == DomainForwarding && root == "network-instances" && name(elems[1]) == "network-instance":
			ni := elems[1].GetKey()["name"]
			if ni == "" || strings.HasPrefix(ni, "**") {
				return Observation{}, false
			}
			return Observation{Domain: DomainForwarding, Interface: ni, Field: FwdNIEntity}, true
		case stream == DomainHardware && root == "components" && name(elems[1]) == "component":
			comp := elems[1].GetKey()["name"]
			if comp == "" {
				return Observation{}, false
			}
			return Observation{Domain: DomainHardware, Interface: comp, Field: CompEntity}, true
		}
	}
	if fns == nil {
		fns = rootClassifiers[root]
	}
	for _, fn := range fns {
		if o, ok := fn(elems); ok && o.Domain == stream {
			return o, true
		}
	}
	return Observation{}, false
}

func classifyInterfaces(elems []*gnmipb.PathElem) (Observation, bool) {
	if name(elems[1]) != "interface" {
		return Observation{}, false
	}
	o := Observation{Domain: DomainInterface, Interface: elems[1].GetKey()["name"]}
	rest := elems[2:]
	switch {
	case len(rest) == 0:
		return o, true
	case len(rest) == 3 && name(rest[0]) == "state" && name(rest[1]) == "counters":
		if f, ok := counterLeaves[name(rest[2])]; ok {
			o.Field = f
			return o, true
		}
	case len(rest) == 2 && name(rest[0]) == "state":
		switch name(rest[1]) {
		case "oper-status":
			o.Field = OperStatus
			return o, true
		case "admin-status":
			o.Field = AdminStatus
			return o, true
		case "description":
			o.Field = Description
			return o, true
		case "mtu":
			o.Field = MTU
			return o, true
		case "type":
			o.Field = IfType
			return o, true
		}
	case len(rest) == 4 && name(rest[0]) == "ethernet" && name(rest[1]) == "state" && name(rest[2]) == "counters":
		if f, ok := ethCounterLeaves[name(rest[3])]; ok {
			o.Field = f
			return o, true
		}
	case len(rest) == 3 && name(rest[0]) == "ethernet" && name(rest[1]) == "state":
		switch name(rest[2]) {
		case "port-speed":
			o.Field = PortSpeed
			return o, true
		case "aggregate-id":
			o.Field = AggregateID
			return o, true
		}
	case len(rest) == 3 && name(rest[0]) == "aggregation" && name(rest[1]) == "state":
		switch name(rest[2]) {
		case "lag-type":
			o.Field = LagType
			return o, true
		case "lag-speed":
			o.Field = LagSpeed
			return o, true
		case "min-links":
			o.Field = LagMinLinks
			return o, true
		case "member":
			o.Field = LagMembers
			return o, true
		}
	case len(rest) >= 2 && name(rest[0]) == "optics":
		return classifyJunosOptics(o.Interface, rest[1:])
	}
	return Observation{}, false
}

var lacpMemberStateLeaves = map[string]Field{
	"synchronization": LACPSyncState,
	"activity":        LACPActivity,
	"collecting":      LACPCollecting,
	"distributing":    LACPDistributing,
	"selected":        LACPSelected,
	"timeout":         LACPTimeout,
}

var lacpMemberCounterLeaves = map[string]Field{
	"lacp-errors":                   LACPErrors,
	"lacp-rx-errors":                LACPRxErrors,
	"lacp-tx-errors":                LACPTxErrors,
	"lacp-actor-sync-transitions":   LACPActorSyncTransitions,
	"lacp-partner-sync-transitions": LACPPartnerSyncTransitions,
}

func classifyLACP(elems []*gnmipb.PathElem) (Observation, bool) {
	// /lacp/interfaces/interface[name=<bundle>]/members/member[interface=<member>](/state/<leaf>|/state/counters/<leaf>)
	if len(elems) < 5 || name(elems[1]) != "interfaces" || name(elems[2]) != "interface" ||
		name(elems[3]) != "members" || name(elems[4]) != "member" {
		return Observation{}, false
	}
	bundle := elems[2].GetKey()["name"]
	member := elems[4].GetKey()["interface"]
	if bundle == "" || member == "" {
		return Observation{}, false
	}
	rest := elems[5:]
	if len(rest) == 0 {
		return Observation{Domain: DomainInterface, Interface: member, Field: LACPMember, Extra: &Scope{Key: bundle}}, true
	}
	var f Field
	var ok bool
	switch {
	case len(rest) == 2 && name(rest[0]) == "state":
		f, ok = lacpMemberStateLeaves[name(rest[1])]
	case len(rest) == 3 && name(rest[0]) == "state" && name(rest[1]) == "counters":
		f, ok = lacpMemberCounterLeaves[name(rest[2])]
	}
	if !ok {
		return Observation{}, false
	}
	return Observation{Domain: DomainInterface, Interface: member, Field: f, Extra: &Scope{Key: bundle}}, true
}

func classifyLLDP(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) == 3 && name(elems[1]) == "state" {
		o := Observation{Domain: DomainLLDP}
		switch name(elems[2]) {
		case "chassis-id":
			o.Field = LLDPLocalChassisID
		case "chassis-id-type":
			o.Field = LLDPLocalChassisIDType
		case "system-name":
			o.Field = LLDPLocalSystemName
		default:
			return Observation{}, false
		}
		return o, true
	}
	if len(elems) < 4 || name(elems[1]) != "interfaces" || name(elems[2]) != "interface" || name(elems[3]) != "neighbors" {
		return Observation{}, false
	}
	o := Observation{Domain: DomainLLDP, Interface: elems[2].GetKey()["name"]}
	rest := elems[4:]
	if len(rest) == 0 {
		return o, true
	}
	if name(rest[0]) != "neighbor" {
		return Observation{}, false
	}
	o.NeighborKey = rest[0].GetKey()["id"]
	switch {
	case len(rest) == 1:
		return o, true
	case len(rest) == 3 && name(rest[1]) == "state":
		if f, ok := lldpLeaves[name(rest[2])]; ok {
			o.Field = f
			return o, true
		}
	}
	return Observation{}, false
}

func classifyOpticsComponent(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 2 || name(elems[1]) != "component" {
		return Observation{}, false
	}
	o := Observation{Domain: DomainOptics, Interface: elems[1].GetKey()["name"]}
	if len(elems) == 2 {
		return o, true // the component itself: an entity delete
	}
	if name(elems[2]) != "transceiver" {
		return Observation{}, false
	}
	rest := elems[3:]
	switch {
	case len(rest) == 0:
		return o, true
	case len(rest) == 2 && name(rest[0]) == "state":
		if f, ok := opticLeaves[name(rest[1])]; ok {
			o.Field = f
			return o, true
		}
	case len(rest) == 3 && name(rest[0]) == "state" && name(rest[2]) == "instant":
		if name(rest[1]) == "supply-voltage" {
			o.Field = OpticSupplyVoltage
			return o, true
		}
		// Module-level power and bias (transceiver/state/input-power/instant):
		// Junos reports a single-lane module there, with no physical channel.
		// Nil Extra yields Scope().Channel == -1 so the store files it as lane 0
		// only where no real lane exists.
		if f, ok := channelInstant[name(rest[1])]; ok {
			o.Field = f
			return o, true
		}
	case len(rest) >= 4 && name(rest[0]) == "physical-channels" && name(rest[1]) == "channel" && name(rest[2]) == "state":
		idx, err := strconv.Atoi(rest[1].GetKey()["index"])
		if err != nil {
			return Observation{}, false
		}
		if len(rest) == 5 && name(rest[4]) == "instant" {
			if f, ok := channelInstant[name(rest[3])]; ok {
				o.Field = f
				o.Extra = &Scope{Channel: idx}
				return o, true
			}
		}
		if len(rest) == 4 {
			if f, ok := channelBools[name(rest[3])]; ok {
				o.Field = f
				o.Extra = &Scope{Channel: idx}
				return o, true
			}
		}
	case len(rest) == 4 && name(rest[0]) == "thresholds" && name(rest[1]) == "threshold" && name(rest[2]) == "state":
		sev := gnmi.StripPrefix(rest[1].GetKey()["severity"])
		if byLeaf, ok := ocThresholdLeaves[sev]; ok {
			if f, ok := byLeaf[name(rest[3])]; ok {
				// Module-level threshold: nil Extra yields Scope().Channel == -1.
				o.Field = f
				return o, true
			}
		}
	}
	return Observation{}, false
}

// classifyJunosOptics maps Junos native /junos/system/linecard/optics leaves
// (emitted under /interfaces/interface[name=<iface>]/optics/...) into
// DomainOptics observations keyed by interface name.
func classifyJunosOptics(iface string, sub []*gnmipb.PathElem) (Observation, bool) {
	if iface == "" {
		return Observation{}, false
	}
	if len(sub) == 1 {
		f, ok := junosOpticThresholds[name(sub[0])]
		// A leaf added here must also be added to unmodelledJunosOptics (prefilter.go), or it is dropped on the wire.
		if !ok && name(sub[0]) == "module_temp" {
			f, ok = OpticTemperatureC, true
		}
		if ok {
			return Observation{
				Domain:    DomainOptics,
				Interface: iface,
				Field:     f,
				Extra:     &Scope{ByInterface: true, Channel: -1},
			}, true
		}
		return Observation{}, false
	}
	if len(sub) == 3 && name(sub[0]) == "lanediags" && name(sub[1]) == "lane" {
		idx, err := strconv.Atoi(sub[1].GetKey()["lane_number"])
		if err != nil {
			return Observation{}, false
		}
		if f, ok := junosLaneLeaves[name(sub[2])]; ok {
			return Observation{
				Domain:    DomainOptics,
				Interface: iface,
				Field:     f,
				Extra:     &Scope{ByInterface: true, Channel: idx},
			}, true
		}
	}
	return Observation{}, false
}

// isClearableOpticFloatField lists the optical DOM floats whose non-finite
// readings (empty or dark lanes) mean "no value" rather than a decode error.
func isClearableOpticFloatField(f Field) bool {
	switch f {
	case OpticRxPower, OpticTxPower, OpticBias, OpticSupplyVoltage, OpticTemperatureC,
		OpticRxHighAlarmThreshold, OpticRxHighWarnThreshold, OpticRxLowWarnThreshold, OpticRxLowAlarmThreshold,
		OpticTxHighAlarmThreshold, OpticTxHighWarnThreshold, OpticTxLowWarnThreshold, OpticTxLowAlarmThreshold:
		return true
	}
	return false
}

// Diagnostic names for decoded leaves that have no canonical Field of their own.
const (
	qosClassNameLabel      Field = "qos_class_name"
	xrLocationLabel        Field = "xr_sensor_location"
	xrSensorIDLabel        Field = "xr_sensor_id"
	xrLaneIndexLabel       Field = "lane_index"
	dpaTrapStringLabel     Field = "dpa_trap_string"
	dpaPacketDroppedLabel  Field = "dpa_packet_dropped"
	dpaPacketAcceptedLabel Field = "dpa_packet_accepted"
)

// recordDecodeError counts a rejected value and keeps a payload-free description
// of the first one.
func recordDecodeError(r *Result, f Field, tv *gnmipb.TypedValue, err error) {
	r.DecodeErrors++
	if r.DecodeErrors == 1 {
		r.FirstDecodeErr = DecodeErrorDetail{Field: f, ValueType: typedValueKind(tv), Reason: decodeErrorReason(err)}
	}
}

func typedValueKind(tv *gnmipb.TypedValue) string {
	switch tv.GetValue().(type) {
	case nil:
		return "nil"
	case *gnmipb.TypedValue_DoubleVal:
		return "DoubleVal"
	case *gnmipb.TypedValue_FloatVal:
		return "FloatVal"
	case *gnmipb.TypedValue_StringVal:
		return "StringVal"
	case *gnmipb.TypedValue_UintVal:
		return "UintVal"
	case *gnmipb.TypedValue_IntVal:
		return "IntVal"
	case *gnmipb.TypedValue_BoolVal:
		return "BoolVal"
	case *gnmipb.TypedValue_JsonVal:
		return "JsonVal"
	case *gnmipb.TypedValue_JsonIetfVal:
		return "JsonIetfVal"
	case *gnmipb.TypedValue_BytesVal:
		return "BytesVal"
	case *gnmipb.TypedValue_DecimalVal:
		return "DecimalVal"
	case *gnmipb.TypedValue_LeaflistVal:
		return "LeaflistVal"
	default:
		return "other"
	}
}

// decodeErrorReason maps err to a bounded label. Error text is never copied: it
// quotes the device's payload.
func decodeErrorReason(err error) string {
	var num *strconv.NumError
	switch {
	case errors.Is(err, gnmi.ErrNonFiniteFloat):
		return "non-finite"
	case errors.Is(err, gnmi.ErrNegative):
		return "negative"
	case errors.Is(err, gnmi.ErrParseUint):
		return "parse-uint"
	case errors.Is(err, gnmi.ErrParseFloat):
		return "parse-float"
	case errors.As(err, &num) && num.Func == "ParseBool":
		return "parse-bool"
	case errors.Is(err, gnmi.ErrJSONContainer):
		return "json-container"
	case errors.Is(err, gnmi.ErrTypeMismatch):
		return "type-mismatch"
	default:
		return "other"
	}
}

func decodeSpec(o *Observation, spec FieldSpec, tv *gnmipb.TypedValue) error {
	switch spec.Kind {
	case KindFloat:
		f, err := gnmi.Float(tv)
		if err != nil {
			if errors.Is(err, gnmi.ErrNonFiniteFloat) && isClearableOpticFloatField(o.Field) {
				o.Delete = true
				o.Float = 0
				return nil
			}
			return err
		}
		if spec.Divisor > 0 {
			f /= spec.Divisor
		}
		o.Float = f
		return nil
	case KindBool:
		b, err := gnmi.Bool(tv)
		if err != nil {
			// Arista EOS encodes /lacp/.../state/selected as its selected-enum: "selected", "unselected" or "standby".
			// shortcut: standby reads as not selected, add a string field if the API must tell it from unselected.
			if o.Field == LACPSelected {
				if s, serr := gnmi.String(tv); serr == nil {
					switch strings.ToLower(gnmi.StripPrefix(s)) {
					case "selected":
						o.Bool = true
						return nil
					case "unselected", "standby":
						o.Bool = false
						return nil
					}
				}
			}
			return err
		}
		o.Bool = b
		return nil
	case KindStringList, KindEnumList:
		ss, err := gnmi.Strings(tv)
		if err != nil {
			return err
		}
		if spec.Kind == KindEnumList {
			for i, s := range ss {
				ss[i] = gnmi.StripPrefix(s)
			}
		}
		o.Strs = ss
		return nil
	case KindCounter, KindUint:
		u, err := gnmi.Uint(tv)
		if err != nil {
			if o.Field == VXLANVNIVlan || o.Field == VXLANVNIVrf || o.Field == FwdIntfVRFID {
				if wrapped, ok := decodeEOSJSONValue[uint64](tv); ok {
					o.Uint = wrapped
					return nil
				}
			}
			return err
		}
		o.Uint = u
		return nil
	case KindString, KindEnum:
		if spec.AllowEmptyNil && (tv == nil || tv.GetValue() == nil) {
			o.Str = ""
			return nil
		}
		s, err := gnmi.String(tv)
		if err != nil {
			if o.Field == EVPNVrf || o.Field == FwdIntfVRFName {
				if wrapped, ok := decodeEOSJSONValue[string](tv); ok {
					o.Str = wrapped
					return nil
				}
			}
			return err
		}
		if spec.Kind == KindEnum {
			s = gnmi.StripPrefix(s)
		}
		switch o.Field {
		case VXLANOperState:
			s = normalizeVXLANOperState(s)
		case VXLANAdminState:
			s = normalizeVXLANAdminState(s)
		}
		o.Str = s
		return nil
	default:
		return fmt.Errorf("semantic: field %q has no decodable kind", o.Field)
	}
}

// decodeEOSJSONValue unwraps EOS Sysdb jsonVal payloads formatted as {"value":T}.
func decodeEOSJSONValue[T any](tv *gnmipb.TypedValue) (T, bool) {
	var zero T
	var raw []byte
	switch v := tv.GetValue().(type) {
	case *gnmipb.TypedValue_JsonVal:
		raw = v.JsonVal
	case *gnmipb.TypedValue_JsonIetfVal:
		raw = v.JsonIetfVal
	default:
		return zero, false
	}
	var wrapper struct {
		Value *T `json:"value"`
	}
	if err := json.Unmarshal(raw, &wrapper); err != nil || wrapper.Value == nil {
		return zero, false
	}
	return *wrapper.Value, true
}
