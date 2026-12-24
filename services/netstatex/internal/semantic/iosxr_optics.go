package semantic

import (
	"errors"
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
)

const iosxrOpticsOrigin = "Cisco-IOS-XR-controller-optics-oper"

func init() {
	RegisterNotificationNormalizer(iosxrOpticsOrigin, "optics-oper", normalizeIOSXROptics)
}

var iosxrThresholdLeaves = map[string]Field{
	"rx-high-threshold":         OpticRxHighAlarmThreshold,
	"rx-high-warning-threshold": OpticRxHighWarnThreshold,
	"rx-low-warning-threshold":  OpticRxLowWarnThreshold,
	"rx-low-threshold":          OpticRxLowAlarmThreshold,
	"tx-high-threshold":         OpticTxHighAlarmThreshold,
	"tx-high-warning-threshold": OpticTxHighWarnThreshold,
	"tx-low-warning-threshold":  OpticTxLowWarnThreshold,
	"tx-low-threshold":          OpticTxLowAlarmThreshold,
}

var iosxrTransceiverInfoLeaves = map[string]Field{
	"vendor-name":        OpticVendor,
	"optics-vendor-part": OpticVendorPart,
	"optics-serial-no":   OpticSerial,
}

var iosxrScaledDOMLeaves = map[string]struct {
	field Field
	scale float64
}{
	"temperature": {field: OpticTemperatureC, scale: 100.0},
	"voltage":     {field: OpticSupplyVoltage, scale: 100.0},
}

var iosxrLaneFloatLeaves = map[string]Field{
	"receive-power":                 OpticRxPower,
	"transmit-power":                OpticTxPower,
	"laser-bias-current-milli-amps": OpticBias,
}

// decodeIOSXROpticFloat stores tv/scale in o, or marks o as a delete when the
// value is non-finite. It returns false, counting a decode error, otherwise.
func decodeIOSXROpticFloat(r *Result, o *Observation, tv *gnmipb.TypedValue, scale float64) bool {
	v, err := gnmi.Float(tv)
	switch {
	case errors.Is(err, gnmi.ErrNonFiniteFloat):
		o.Delete = true
	case err != nil:
		recordDecodeError(r, o.Field, tv, err)
		return false
	default:
		o.Float = v / scale
	}
	return true
}

// extractIOSXROpticsPath splits /optics-oper/optics-ports/optics-port[name=P]/optics-info/...
// into the port name P and the path elements beneath optics-info (or nil for port/info deletes).
func extractIOSXROpticsPath(elems []*gnmipb.PathElem) (port string, sub []*gnmipb.PathElem, isEntity bool, ok bool) {
	if len(elems) < 3 || name(elems[0]) != "optics-oper" || name(elems[1]) != "optics-ports" || name(elems[2]) != "optics-port" {
		return "", nil, false, false
	}
	port = elems[2].GetKey()["name"]
	if port == "" {
		return "", nil, false, false
	}
	if len(elems) == 3 {
		return port, nil, true, true
	}
	if name(elems[3]) != "optics-info" {
		return "", nil, false, false
	}
	if len(elems) == 4 {
		return port, nil, true, true
	}
	return port, elems[4:], false, true
}

// normalizeIOSXROptics decodes Cisco-IOS-XR-controller-optics-oper notifications.
// lane-data is a keyless YANG list whose updates arrive sequentially within one
// Notification after each lane-data/lane-index leaf, so we track the active lane
// index across the notification.
//
// Scaling verified against NCS 540 IOS-XR 25.2.2 CLI ("show controllers optics"):
//   - lane-data/{receive-power,transmit-power}: 0.01 dBm (/ 100)
//   - lane-data/laser-bias-current-milli-amps:  0.01 mA  (/ 100)
//   - optics-info/temperature, voltage:         0.01 °C  (/ 100), 0.01 V (/ 100)
//   - {rx,tx}-{high,low}[{-warning}]-threshold: 0.1 dBm  (/ 10)
//
// lane-data/lane-alarm-info/* is intentionally unmapped because IOS-XR leaves it
// false on SFP+ even under RX-LOS; omitting per-lane flags lets consumers evaluate
// real EEPROM thresholds alongside optics-alarm-info/{rx-los,tx-fault}.
func normalizeIOSXROptics(base Observation, n *gnmipb.Notification) (Result, bool) {
	var r Result
	var joinBuf [maxPathElems]*gnmipb.PathElem
	pe := n.GetPrefix().GetElem()
	var pfxBuf []*gnmipb.PathElem
	if len(pe) > 0 && len(pe) < len(joinBuf) {
		copy(joinBuf[:], pe)
		pfxBuf = joinBuf[:len(pe)]
	}
	lastPort := ""
	curLane := 0

	for _, u := range n.GetUpdate() {
		elems := joinWithPrefix(pfxBuf, pe, u.GetPath().GetElem())
		port, sub, isEnt, ok := extractIOSXROpticsPath(elems)
		if !ok || isEnt || len(sub) == 0 {
			r.Unmapped++
			continue
		}
		// One notification carries one port (its key is in the prefix); the wire prefilter relies on it.
		if port != lastPort {
			lastPort = port
			curLane = 0
		}
		o := base
		o.Domain = DomainOptics
		o.Interface = port
		tv := u.GetVal()

		// A leaf added here must also be added to unmodelledIOSXROpticsInfo (prefilter.go), or it is dropped on the wire.
		switch name(sub[0]) {
		case "optics-present":
			if len(sub) != 1 {
				r.Unmapped++
				continue
			}
			b, err := gnmi.Bool(tv)
			if err != nil {
				recordDecodeError(&r, OpticPresent, tv, err)
				continue
			}
			o.Field = OpticPresent
			if b {
				o.Str = "PRESENT"
			} else {
				o.Str = "NOT_PRESENT"
			}
			r.Observations = append(r.Observations, o)

		case "form-factor":
			if len(sub) != 1 {
				r.Unmapped++
				continue
			}
			s, err := gnmi.String(tv)
			if err != nil {
				recordDecodeError(&r, OpticFormFactor, tv, err)
				continue
			}
			s = strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(s), "-", "_"))
			if s == "" {
				continue
			}
			o.Field = OpticFormFactor
			o.Str = s
			r.Observations = append(r.Observations, o)

		case "derived-optics-type":
			if len(sub) != 1 {
				r.Unmapped++
				continue
			}
			s, err := gnmi.String(tv)
			if err != nil {
				recordDecodeError(&r, OpticPMD, tv, err)
				continue
			}
			s = strings.TrimSpace(s)
			if s == "" || strings.EqualFold(s, "Unavailable") {
				continue
			}
			o.Field = OpticPMD
			o.Str = s
			r.Observations = append(r.Observations, o)

		case "transceiver-info":
			if len(sub) != 2 {
				r.Unmapped++
				continue
			}
			f, ok := iosxrTransceiverInfoLeaves[name(sub[1])]
			if !ok {
				r.Unmapped++
				continue
			}
			s, err := gnmi.String(tv)
			if err != nil {
				recordDecodeError(&r, f, tv, err)
				continue
			}
			o.Field = f
			o.Str = strings.TrimSpace(s)
			r.Observations = append(r.Observations, o)

		case "lane-data":
			if len(sub) != 2 {
				r.Unmapped++
				continue
			}
			if name(sub[1]) == "lane-index" {
				idx, err := gnmi.Uint(tv)
				if err != nil {
					recordDecodeError(&r, xrLaneIndexLabel, tv, err)
					continue
				}
				curLane = int(idx)
				continue
			}
			f, ok := iosxrLaneFloatLeaves[name(sub[1])]
			if !ok {
				r.Unmapped++
				continue
			}
			o.Field, o.Extra = f, &Scope{Channel: curLane}
			if decodeIOSXROpticFloat(&r, &o, tv, 100.0) {
				r.Observations = append(r.Observations, o)
			}

		case "optics-alarm-info":
			if len(sub) != 3 || name(sub[2]) != "is-detected" {
				r.Unmapped++
				continue
			}
			var f Field
			switch name(sub[1]) {
			case "rx-los":
				f = OpticRxLOS
			case "tx-fault":
				f = OpticTxFault
			default:
				r.Unmapped++
				continue
			}
			b, err := gnmi.Bool(tv)
			if err != nil {
				recordDecodeError(&r, f, tv, err)
				continue
			}
			// Emit on lane 0 so module-level LOS/TxFault attaches cleanly without
			// colliding with store.applyOptic's moduleLevel (-1) lane replacement.
			o.Field, o.Bool, o.Extra = f, b, &Scope{Channel: 0}
			r.Observations = append(r.Observations, o)

		default:
			if len(sub) == 1 {
				if f, ok := iosxrThresholdLeaves[name(sub[0])]; ok {
					// Module-level threshold: nil Extra yields Scope().Channel == -1.
					o.Field = f
					if decodeIOSXROpticFloat(&r, &o, tv, 10.0) {
						r.Observations = append(r.Observations, o)
					}
					continue
				}
				if spec, ok := iosxrScaledDOMLeaves[name(sub[0])]; ok {
					o.Field = spec.field
					// Empty cages and ports without DOM report 0 for temperature/voltage.
					if decodeIOSXROpticFloat(&r, &o, tv, spec.scale) && (o.Delete || o.Float != 0) {
						r.Observations = append(r.Observations, o)
					}
					continue
				}
			}
			r.Unmapped++
		}
	}

	for _, p := range n.GetDelete() {
		elems := joinWithPrefix(pfxBuf, pe, p.GetElem())
		port, sub, isEnt, ok := extractIOSXROpticsPath(elems)
		if !ok {
			r.Unmapped++
			continue
		}
		if isEnt || (len(sub) == 1 && name(sub[0]) == "optics-present") {
			o := base
			o.Domain = DomainOptics
			o.Interface = port
			o.Delete = true
			r.Observations = append(r.Observations, o)
			continue
		}
		r.Unmapped++
	}
	return r, true
}
