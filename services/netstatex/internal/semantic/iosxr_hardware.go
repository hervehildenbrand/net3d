package semantic

import (
	"errors"
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
)

const iosxrEnvmonOrigin = "Cisco-IOS-XR-sysadmin-fretta-envmon-ui"

func init() {
	RegisterNotificationNormalizer(iosxrEnvmonOrigin, "environment", normalizeIOSXREnvmon)
}

var iosxrTempThresholdLeaves = map[string]Field{
	"minor-hi":    CompTempHighWarnThreshold,
	"major-hi":    CompTempHighAlarmThreshold,
	"critical-hi": CompTempHighShutdownThreshold,
	"minor-lo":    CompTempLowWarnThreshold,
	"major-lo":    CompTempLowAlarmThreshold,
}

func isIOSXREnvmonPrefix(elems []*gnmipb.PathElem) bool {
	return len(elems) >= 3 &&
		name(elems[0]) == "environment" &&
		name(elems[1]) == "oper" &&
		name(elems[2]) == "temperatures"
}

func looksLikeIOSXREnvmonNotification(n *gnmipb.Notification) bool {
	pe := n.GetPrefix().GetElem()
	if len(pe) >= 3 {
		return isIOSXREnvmonPrefix(pe)
	}
	if len(pe) >= 1 && name(pe[0]) != "environment" {
		return false
	}
	if len(pe) >= 2 && name(pe[1]) != "oper" {
		return false
	}
	if ups := n.GetUpdate(); len(ups) > 0 {
		return isIOSXREnvmonPrefix(joinWithPrefix(nil, pe, ups[0].GetPath().GetElem()))
	}
	if dels := n.GetDelete(); len(dels) > 0 {
		return isIOSXREnvmonPrefix(joinWithPrefix(nil, pe, dels[0].GetElem()))
	}
	return false
}

func extractIOSXREnvmonPath(elems []*gnmipb.PathElem) (locKey, attrKey string, sub []*gnmipb.PathElem, isEntity, ok bool) {
	if len(elems) < 5 ||
		name(elems[0]) != "environment" ||
		name(elems[1]) != "oper" ||
		name(elems[2]) != "temperatures" ||
		name(elems[3]) != "location" ||
		name(elems[4]) != "sensor_attributes" {
		return "", "", nil, false, false
	}
	locKey = strings.TrimSpace(elems[3].GetKey()["location"])
	attrKey = strings.TrimSpace(elems[4].GetKey()["sensor"])
	if attrKey == "" && locKey == "" {
		return "", "", nil, false, false
	}
	if len(elems) == 5 {
		return locKey, attrKey, nil, true, true
	}
	return locKey, attrKey, elems[5:], false, true
}

func isIOSXROpticsTempSensor(sensor string) bool {
	return strings.HasSuffix(sensor, "-Module Temp") || strings.Contains(sensor, "Optics")
}

type xrTempRowKey struct {
	loc  string
	attr string
}

type xrTempLeaf struct {
	field Field
	val   float64
}

type xrTempRow struct {
	key         xrTempRowKey
	locationVal string
	sensorIDVal string
	leaves      []xrTempLeaf
}

func resolveIOSXRSensorName(row *xrTempRow) (string, bool) {
	loc := row.locationVal
	if loc == "" {
		loc = row.key.loc
	}
	sid := row.sensorIDVal
	var sensor string
	switch {
	case loc != "" && sid != "":
		if strings.HasPrefix(sid, loc+"-") {
			sensor = sid
		} else {
			sensor = loc + "-" + sid
		}
	case strings.Contains(row.key.attr, "-"):
		// Split-leaf incremental notifications omit location/sensor-id headers,
		// so only trust sensor_attributes[sensor] when it already includes "<loc>-<id>".
		sensor = row.key.attr
	default:
		return "", false
	}
	if sensor == "" || isIOSXROpticsTempSensor(sensor) {
		return "", false
	}
	return sensor, true
}

// normalizeIOSXREnvmon decodes Cisco-IOS-XR-sysadmin-fretta-envmon-ui:environment/oper/temperatures
// notifications into DomainHardware multi-level CompTemp* threshold observations.
func normalizeIOSXREnvmon(base Observation, n *gnmipb.Notification) (Result, bool) {
	if !looksLikeIOSXREnvmonNotification(n) {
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

	var rows []*xrTempRow
	var byKey map[xrTempRowKey]*xrTempRow
	getRow := func(k xrTempRowKey) *xrTempRow {
		if len(rows) > 0 && rows[len(rows)-1].key == k {
			return rows[len(rows)-1]
		}
		if byKey != nil {
			if existing, ok := byKey[k]; ok {
				return existing
			}
		}
		row := &xrTempRow{key: k}
		rows = append(rows, row)
		if len(rows) > 1 {
			if byKey == nil {
				byKey = make(map[xrTempRowKey]*xrTempRow, 4)
				for _, prev := range rows {
					byKey[prev.key] = prev
				}
			} else {
				byKey[k] = row
			}
		}
		return row
	}

	for _, u := range n.GetUpdate() {
		elems := joinWithPrefix(joinBuf, pe, u.GetPath().GetElem())
		locKey, attrKey, sub, isEnt, ok := extractIOSXREnvmonPath(elems)
		if !ok || isEnt || len(sub) == 0 {
			r.Unmapped++
			continue
		}
		row := getRow(xrTempRowKey{loc: locKey, attr: attrKey})
		tv := u.GetVal()

		if len(sub) == 2 && name(sub[1]) == "value" {
			switch name(sub[0]) {
			case "location":
				s, err := gnmi.String(tv)
				if err != nil {
					recordDecodeError(&r, xrLocationLabel, tv, err)
					continue
				}
				row.locationVal = strings.TrimSpace(s)
				continue
			case "sensor-id":
				s, err := gnmi.String(tv)
				if err != nil {
					recordDecodeError(&r, xrSensorIDLabel, tv, err)
					continue
				}
				row.sensorIDVal = strings.TrimSpace(s)
				continue
			}
		}

		if len(sub) == 1 {
			if f, mapped := iosxrTempThresholdLeaves[name(sub[0])]; mapped {
				v, err := gnmi.Float(tv)
				if err != nil {
					if errors.Is(err, gnmi.ErrNonFiniteFloat) {
						continue
					}
					recordDecodeError(&r, f, tv, err)
					continue
				}
				row.leaves = append(row.leaves, xrTempLeaf{field: f, val: v})
				continue
			}
		}

		r.Unmapped++
	}

	for _, row := range rows {
		sensor, ok := resolveIOSXRSensorName(row)
		if !ok {
			continue
		}
		for _, leaf := range row.leaves {
			o := base
			o.Domain = DomainHardware
			o.Interface = sensor
			o.Field = leaf.field
			o.Float = leaf.val
			r.Observations = append(r.Observations, o)
		}
	}

	for _, p := range n.GetDelete() {
		elems := joinWithPrefix(joinBuf, pe, p.GetElem())
		_, attrKey, sub, isEnt, ok := extractIOSXREnvmonPath(elems)
		if !ok || !strings.Contains(attrKey, "-") || isIOSXROpticsTempSensor(attrKey) {
			r.Unmapped++
			continue
		}
		if isEnt {
			for _, f := range []Field{
				CompTempLowAlarmThreshold,
				CompTempLowWarnThreshold,
				CompTempHighWarnThreshold,
				CompTempHighAlarmThreshold,
				CompTempHighShutdownThreshold,
			} {
				o := base
				o.Domain = DomainHardware
				o.Interface = attrKey
				o.Field = f
				o.Delete = true
				r.Observations = append(r.Observations, o)
			}
			continue
		}
		if len(sub) == 1 {
			if f, mapped := iosxrTempThresholdLeaves[name(sub[0])]; mapped {
				o := base
				o.Domain = DomainHardware
				o.Interface = attrKey
				o.Field = f
				o.Delete = true
				r.Observations = append(r.Observations, o)
				continue
			}
		}
		r.Unmapped++
	}

	return r, true
}
