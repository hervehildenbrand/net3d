package semantic

import (
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
)

const iosxrQoSOperOrigin = "Cisco-IOS-XR-qos-ma-oper"

func init() {
	// Register by origin only so OpenConfig /qos/... notifications keep routing through classifyQoS.
	RegisterNotificationNormalizer(iosxrQoSOperOrigin, "", normalizeIOSXRQoS)
}

var iosxrQoSGeneralLeaves = map[string]Field{
	"transmit-packets":   QoSQueueTransmitPkts,
	"transmit-bytes":     QoSQueueTransmitOctets,
	"total-drop-packets": QoSQueueDroppedPkts,
	"total-drop-bytes":   QoSQueueDroppedOctets,
}

var iosxrQoSQueueLeaves = map[string]Field{
	"queue-max-length":     QoSQueueMaxLenBytes,
	"queue-average-length": QoSQueueAvgLenBytes,
}

var iosxrQoSWREDLeaves = map[string]Field{
	"random-drop-packets": QoSQueueWREDDroppedPkts,
}

// extractIOSXRQoSPath parses
// /qos/interface-table/interface[interface-name=X]/output/service-policy-names/service-policy-instance/statistics/class-stats/...
func extractIOSXRQoSPath(elems []*gnmipb.PathElem) (iface, classKey string, sub []*gnmipb.PathElem, isIfaceDel, ok bool) {
	if len(elems) < 3 || name(elems[0]) != "qos" || name(elems[1]) != "interface-table" || name(elems[2]) != "interface" {
		return "", "", nil, false, false
	}
	iface = elems[2].GetKey()["interface-name"]
	if iface == "" {
		iface = elems[2].GetKey()["name"]
	}
	if iface == "" {
		return "", "", nil, false, false
	}
	if len(elems) == 3 {
		return iface, "", nil, true, true
	}
	if len(elems) == 6 && name(elems[3]) == "output" && name(elems[4]) == "service-policy-names" &&
		name(elems[5]) == "service-policy-instance" {
		return iface, "", nil, true, true
	}
	if len(elems) < 8 || name(elems[3]) != "output" || name(elems[4]) != "service-policy-names" ||
		name(elems[5]) != "service-policy-instance" || name(elems[6]) != "statistics" || name(elems[7]) != "class-stats" {
		return "", "", nil, false, false
	}
	classKey = elems[7].GetKey()["class-name"]
	return iface, classKey, elems[8:], false, true
}

func iosxrQoSLeafField(sub []*gnmipb.PathElem) (Field, bool) {
	if len(sub) != 2 {
		return "", false
	}
	switch name(sub[0]) {
	case "general-stats":
		f, ok := iosxrQoSGeneralLeaves[name(sub[1])]
		return f, ok
	case "queue-stats-array":
		f, ok := iosxrQoSQueueLeaves[name(sub[1])]
		return f, ok
	case "wred-stats-array":
		f, ok := iosxrQoSWREDLeaves[name(sub[1])]
		return f, ok
	}
	return "", false
}

type iosxrQoSClassBuf struct {
	iface     string
	className string
	obs       []Observation
	aggIdx    map[Field]int
	seen      map[string]bool
}

func (b *iosxrQoSClassBuf) add(o Observation) {
	switch o.Field {
	case QoSQueueWREDDroppedPkts:
		if idx, ok := b.aggIdx[o.Field]; ok {
			b.obs[idx].Uint += o.Uint
			return
		}
		b.aggIdx[o.Field] = len(b.obs)
	case QoSQueueMaxLenBytes, QoSQueueAvgLenBytes:
		if idx, ok := b.aggIdx[o.Field]; ok {
			if o.Uint > b.obs[idx].Uint {
				b.obs[idx].Uint = o.Uint
			}
			return
		}
		b.aggIdx[o.Field] = len(b.obs)
	}
	b.obs = append(b.obs, o)
}

func (b *iosxrQoSClassBuf) flush(r *Result) {
	if len(b.obs) > 0 {
		if b.className == "" {
			r.Unmapped += len(b.obs)
		} else {
			for _, o := range b.obs {
				o.NeighborKey = b.className
				r.Observations = append(r.Observations, o)
			}
		}
		b.obs = b.obs[:0]
	}
	b.iface = ""
	b.className = ""
	clear(b.aggIdx)
	clear(b.seen)
}

// normalizeIOSXRQoS decodes native Cisco-IOS-XR-qos-ma-oper notifications into
// DomainQoS queue observations keyed by (interface-name, class-name).
func normalizeIOSXRQoS(base Observation, n *gnmipb.Notification) (Result, bool) {
	var r Result
	var joinBuf [maxPathElems]*gnmipb.PathElem
	pe := n.GetPrefix().GetElem()
	var pfxBuf []*gnmipb.PathElem
	if len(pe) > 0 && len(pe) < len(joinBuf) {
		copy(joinBuf[:], pe)
		pfxBuf = joinBuf[:len(pe)]
	}

	buf := iosxrQoSClassBuf{
		aggIdx: make(map[Field]int, 4),
		seen:   make(map[string]bool, 12),
	}
	for _, u := range n.GetUpdate() {
		elems := joinWithPrefix(pfxBuf, pe, u.GetPath().GetElem())
		iface, classKey, sub, isIfaceDel, ok := extractIOSXRQoSPath(elems)
		if !ok || isIfaceDel || len(sub) == 0 {
			r.Unmapped++
			continue
		}
		if classKey != "" {
			if buf.iface != iface || buf.className != classKey {
				buf.flush(&r)
				buf.iface = iface
				buf.className = classKey
			}
			f, mapped := iosxrQoSLeafField(sub)
			if !mapped {
				r.Unmapped++
				continue
			}
			o := base
			o.Domain = DomainQoS
			o.Interface = iface
			o.NeighborKey = classKey
			o.Field = f
			if err := decodeSpec(&o, fieldSpecs[f], u.GetVal()); err != nil {
				recordDecodeError(&r, f, u.GetVal(), err)
				continue
			}
			buf.add(o)
			continue
		}

		// Keyless sequential class-stats entry.
		if buf.iface != "" && buf.iface != iface {
			buf.flush(&r)
		}
		leafKey := peerLeafKey(sub)
		if len(sub) == 1 && name(sub[0]) == "class-name" {
			if buf.seen[leafKey] || buf.className != "" {
				buf.flush(&r)
			}
			buf.iface = iface
			buf.seen[leafKey] = true
			s, err := gnmi.String(u.GetVal())
			if err != nil {
				recordDecodeError(&r, qosClassNameLabel, u.GetVal(), err)
				continue
			}
			s = strings.TrimSpace(s)
			if s == "" {
				r.Unmapped++
				continue
			}
			buf.className = s
			continue
		}
		// Only repeat of general-stats/* leaves (not nested *-array lists, which
		// legitimately repeat multiple times inside one class-stats entry) marks
		// a new keyless class-stats entry when class-name arrives later.
		isGeneral := len(sub) >= 1 && name(sub[0]) == "general-stats"
		if isGeneral && buf.seen[leafKey] {
			buf.flush(&r)
		}
		buf.iface = iface
		if isGeneral {
			buf.seen[leafKey] = true
		}
		f, mapped := iosxrQoSLeafField(sub)
		if !mapped {
			r.Unmapped++
			continue
		}
		o := base
		o.Domain = DomainQoS
		o.Interface = iface
		o.Field = f
		if err := decodeSpec(&o, fieldSpecs[f], u.GetVal()); err != nil {
			recordDecodeError(&r, f, u.GetVal(), err)
			continue
		}
		buf.add(o)
	}
	buf.flush(&r)

	for _, p := range n.GetDelete() {
		elems := joinWithPrefix(pfxBuf, pe, p.GetElem())
		iface, classKey, sub, isIfaceDel, ok := extractIOSXRQoSPath(elems)
		if !ok {
			r.Unmapped++
			continue
		}
		o := base
		o.Domain = DomainQoS
		o.Interface = iface
		o.Delete = true
		if isIfaceDel {
			r.Observations = append(r.Observations, o)
			continue
		}
		if len(sub) == 0 && classKey != "" {
			o.NeighborKey = classKey
			o.Field = QoSQueueEntity
			r.Observations = append(r.Observations, o)
			continue
		}
		r.Unmapped++
	}
	return r, true
}
