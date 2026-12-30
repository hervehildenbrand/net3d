package semantic

import (
	"errors"
	"math"
	"strconv"
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
)

const eosNativeOrigin = "eos_native"

func init() {
	RegisterNotificationNormalizer(eosNativeOrigin, "Sysdb", normalizeEOSTempConfig)
	RegisterNotificationNormalizer(eosNativeOrigin, "Sysdb", normalizeEOSPSU)
}

var (
	eosPSUSlotRoot   = []string{"Sysdb", "hardware", "entmib", "fixedSystem", "powerSupplySlot"}
	eosPSUStatusRoot = []string{"Sysdb", "environment", "archer", "power", "status", "powerSupply"}
)

// hasEOSRoot reports whether the joined path pe+ue starts with root. It does
// not join them: every eos_native Sysdb notification passes through here.
func hasEOSRoot(pe, ue []*gnmipb.PathElem, root []string) bool {
	if len(pe)+len(ue) < len(root) {
		return false
	}
	for i, want := range root {
		e := ue
		j := i - len(pe)
		if i < len(pe) {
			e, j = pe, i
		}
		if name(e[j]) != want {
			return false
		}
	}
	return true
}

func isEOSJSONNull(tv *gnmipb.TypedValue) bool {
	raw := tv.GetJsonVal()
	if raw == nil {
		raw = tv.GetJsonIetfVal()
	}
	return strings.TrimSpace(string(raw)) == "null"
}

// normalizeEOSPSU decodes the fixed-system supply slot inventory and the
// native supply state. OpenConfig omits a supply that is out of its slot.
func normalizeEOSPSU(base Observation, n *gnmipb.Notification) (Result, bool) {
	pe := n.GetPrefix().GetElem()
	var first []*gnmipb.PathElem
	if ups := n.GetUpdate(); len(ups) > 0 {
		first = ups[0].GetPath().GetElem()
	} else if dels := n.GetDelete(); len(dels) > 0 {
		first = dels[0].GetElem()
	}
	if !hasEOSRoot(pe, first, eosPSUSlotRoot) && !hasEOSRoot(pe, first, eosPSUStatusRoot) {
		return Result{}, false
	}

	var r Result
	obs := func(component string, f Field) *Observation {
		o := base
		o.Domain = DomainHardware
		o.Interface = component
		o.Field = f
		r.Observations = append(r.Observations, o)
		return &r.Observations[len(r.Observations)-1]
	}

	// gNMI: the deletes of a notification apply before its updates (a replace sends both).
	for _, p := range n.GetDelete() {
		elems := joinWithPrefix(nil, pe, p.GetElem())
		if hasEOSRoot(nil, elems, eosPSUSlotRoot) {
			rest := elems[len(eosPSUSlotRoot):]
			if len(rest) == 1 {
				obs("PowerSupply"+name(rest[0]), PSUSlotEmpty).Delete = true
			} else if len(rest) == 2 && name(rest[1]) == "powerSupply" {
				obs("PowerSupply"+name(rest[0]), PSUSlotEmpty).Bool = true
			}
			continue
		}
		if !hasEOSRoot(nil, elems, eosPSUStatusRoot) {
			continue
		}
		rest := elems[len(eosPSUStatusRoot):]
		if len(rest) == 1 || len(rest) == 2 && name(rest[1]) == "state" {
			obs(name(rest[0]), PSUNativeState).Delete = true
		}
	}

	for _, u := range n.GetUpdate() {
		elems := joinWithPrefix(nil, pe, u.GetPath().GetElem())
		if hasEOSRoot(nil, elems, eosPSUSlotRoot) {
			// <N>/powerSupply points at the supply in the slot, <N>/powerSupply/tag belongs to that supply.
			rest := elems[len(eosPSUSlotRoot):]
			if len(rest) == 2 && name(rest[1]) == "powerSupply" && isEOSJSONNull(u.GetVal()) {
				obs("PowerSupply"+name(rest[0]), PSUSlotEmpty).Bool = true
			} else if len(rest) == 3 && name(rest[1]) == "powerSupply" && name(rest[2]) == "tag" {
				obs("PowerSupply"+name(rest[0]), PSUSlotEmpty)
			}
			continue
		}
		if !hasEOSRoot(nil, elems, eosPSUStatusRoot) {
			continue
		}
		rest := elems[len(eosPSUStatusRoot):]
		if len(rest) != 2 || name(rest[1]) != "state" {
			continue
		}
		state, err := decodeEOSTempDescription(u.GetVal())
		if err != nil {
			recordDecodeError(&r, PSUNativeState, u.GetVal(), err)
			continue
		}
		obs(name(rest[0]), PSUNativeState).Str = state
	}

	return r, true
}

var eosTempThresholdLeaves = map[string]Field{
	"overheatThreshold": CompTempHighWarnThreshold,
	"criticalThreshold": CompTempHighAlarmThreshold,
	"lowTempThreshold":  CompTempLowAlarmThreshold,
}

func isEOSTempPrefix(elems []*gnmipb.PathElem) bool {
	return len(elems) >= 3 &&
		name(elems[0]) == "Sysdb" &&
		name(elems[1]) == "environment" &&
		name(elems[2]) == "temperature"
}

func looksLikeEOSTempNotification(n *gnmipb.Notification) bool {
	pe := n.GetPrefix().GetElem()
	if len(pe) >= 3 {
		return isEOSTempPrefix(pe)
	}
	if len(pe) >= 1 && name(pe[0]) != "Sysdb" {
		return false
	}
	if len(pe) >= 2 && name(pe[1]) != "environment" {
		return false
	}
	if ups := n.GetUpdate(); len(ups) > 0 {
		return isEOSTempPrefix(joinWithPrefix(nil, pe, ups[0].GetPath().GetElem()))
	}
	if dels := n.GetDelete(); len(dels) > 0 {
		return isEOSTempPrefix(joinWithPrefix(nil, pe, dels[0].GetElem()))
	}
	return false
}

// canonicalEOSTempSensor extracts the OpenConfig-matching sensor component name
// from the path elements between /Sysdb/environment/temperature/config/tempSensor
// and the leaf (stripping cell/<id>/ or system/ prefixes when present).
func canonicalEOSTempSensor(elems []*gnmipb.PathElem) (string, bool) {
	if len(elems) >= 2 && name(elems[0]) == "cell" {
		elems = elems[2:]
	} else if len(elems) >= 1 && name(elems[0]) == "system" {
		elems = elems[1:]
	}
	if len(elems) == 0 {
		return "", false
	}
	var sensor string
	if len(elems) == 1 {
		sensor = strings.TrimSpace(name(elems[0]))
	} else {
		parts := make([]string, 0, len(elems))
		for _, e := range elems {
			if p := strings.TrimSpace(name(e)); p != "" {
				parts = append(parts, p)
			}
		}
		sensor = strings.Join(parts, "/")
	}
	if sensor == "" || strings.HasPrefix(sensor, "DomTemperatureSensor") {
		return "", false
	}
	return sensor, true
}

func decodeEOSTempThreshold(tv *gnmipb.TypedValue) (val float64, skip bool, err error) {
	f, err := gnmi.Float(tv)
	if err == nil {
		return f, false, nil
	}
	if errors.Is(err, gnmi.ErrNonFiniteFloat) { // an unset bound
		return 0, true, nil
	}
	if f, jOK := decodeEOSJSONValue[float64](tv); jOK {
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, true, nil
		}
		return f, false, nil
	}
	if s, sOK := decodeEOSJSONValue[string](tv); sOK {
		trimmed := strings.TrimSpace(s)
		switch strings.ToLower(trimmed) {
		case "-infinity", "infinity", "+infinity", "-inf", "inf", "+inf", "nan":
			// EOS encodes unset lowTempThreshold / hysteretic bounds as "-Infinity" in JSON.
			return 0, true, nil
		}
		f, perr := strconv.ParseFloat(trimmed, 64)
		if perr != nil {
			return 0, false, err
		}
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, true, nil
		}
		return f, false, nil
	}
	return 0, false, err
}

func decodeEOSTempDescription(tv *gnmipb.TypedValue) (string, error) {
	s, err := gnmi.String(tv)
	if err == nil {
		return strings.TrimSpace(s), nil
	}
	if s, ok := decodeEOSJSONValue[string](tv); ok {
		return strings.TrimSpace(s), nil
	}
	return "", err
}

// normalizeEOSTempConfig decodes eos_native:/Sysdb/environment/temperature/config/tempSensor
// notifications into DomainHardware CompTemp* observations and lets all other eos_native
// Sysdb / Shark paths fall through unchanged.
func normalizeEOSTempConfig(base Observation, n *gnmipb.Notification) (Result, bool) {
	if !looksLikeEOSTempNotification(n) {
		return Result{}, false
	}

	var r Result
	jb := pathBufPool.Get().(*[maxPathElems]*gnmipb.PathElem)
	defer func() {
		clear(jb[:])
		pathBufPool.Put(jb)
	}()

	pe := n.GetPrefix().GetElem()
	var joinBuf []*gnmipb.PathElem
	if len(pe) > 0 && len(pe) < len(jb) {
		copy(jb[:], pe)
		joinBuf = jb[:len(pe)]
	}

	for _, u := range n.GetUpdate() {
		elems := joinWithPrefix(joinBuf, pe, u.GetPath().GetElem())
		// Expect Sysdb/environment/temperature/config/tempSensor/<sensorElems...>/<leaf>.
		if len(elems) < 7 || name(elems[3]) != "config" || name(elems[4]) != "tempSensor" {
			r.Unmapped++
			continue
		}
		sensor, keep := canonicalEOSTempSensor(elems[5 : len(elems)-1])
		if !keep {
			continue
		}
		leaf := name(elems[len(elems)-1])
		if leaf == "description" {
			desc, err := decodeEOSTempDescription(u.GetVal())
			if err != nil {
				recordDecodeError(&r, CompTempDescription, u.GetVal(), err)
				continue
			}
			o := base
			o.Domain = DomainHardware
			o.Interface = sensor
			o.Field = CompTempDescription
			o.Str = desc
			r.Observations = append(r.Observations, o)
			continue
		}
		f, isThresh := eosTempThresholdLeaves[leaf]
		if !isThresh {
			r.Unmapped++
			continue
		}
		val, skip, err := decodeEOSTempThreshold(u.GetVal())
		if skip {
			continue
		}
		if err != nil {
			recordDecodeError(&r, f, u.GetVal(), err)
			continue
		}
		o := base
		o.Domain = DomainHardware
		o.Interface = sensor
		o.Field = f
		o.Float = val
		r.Observations = append(r.Observations, o)
	}

	for _, p := range n.GetDelete() {
		elems := joinWithPrefix(joinBuf, pe, p.GetElem())
		if len(elems) < 6 || name(elems[3]) != "config" || name(elems[4]) != "tempSensor" {
			r.Unmapped++
			continue
		}
		last := name(elems[len(elems)-1])
		if f, ok := eosTempThresholdLeaves[last]; ok && len(elems) >= 7 {
			sensor, keep := canonicalEOSTempSensor(elems[5 : len(elems)-1])
			if !keep {
				continue
			}
			o := base
			o.Domain = DomainHardware
			o.Interface = sensor
			o.Field = f
			o.Delete = true
			r.Observations = append(r.Observations, o)
			continue
		}
		if last == "description" && len(elems) >= 7 {
			sensor, keep := canonicalEOSTempSensor(elems[5 : len(elems)-1])
			if !keep {
				continue
			}
			o := base
			o.Domain = DomainHardware
			o.Interface = sensor
			o.Field = CompTempDescription
			o.Delete = true
			r.Observations = append(r.Observations, o)
			continue
		}
		// Whole-sensor config delete: clear EOS-owned config fields only (keep OC tempInstant intact).
		sensor, keep := canonicalEOSTempSensor(elems[5:])
		if !keep {
			continue
		}
		for _, f := range []Field{
			CompTempDescription,
			CompTempLowAlarmThreshold,
			CompTempHighWarnThreshold,
			CompTempHighAlarmThreshold,
		} {
			o := base
			o.Domain = DomainHardware
			o.Interface = sensor
			o.Field = f
			o.Delete = true
			r.Observations = append(r.Observations, o)
		}
	}

	return r, true
}
