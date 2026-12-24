package semantic

import (
	"errors"
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
)

const iosxrNTPOperOrigin = "Cisco-IOS-XR-ip-ntp-oper"

func init() {
	RegisterNotificationNormalizer(iosxrNTPOperOrigin, "ntp", normalizeIOSXRNTP)
}

var iosxrNTPStatusLeaves = map[string]Field{
	"is-ntp-enabled":      NTPEnabled,
	"loop-filter-state":   NTPSynced,
	"sys-stratum":         NTPSysStratum,
	"sys-offset":          NTPSysOffset,
	"sys-root-delay":      NTPSysRootDelay,
	"sys-root-dispersion": NTPSysRootDispersion,
}

var iosxrNTPPeerLeaves = map[string]Field{
	"address":      NTPServerAddress,
	"stratum":      NTPStratum,
	"offset":       NTPOffset,
	"delay":        NTPRootDelay,
	"dispersion":   NTPRootDispersion,
	"is-sys-peer":  NTPIsSysPeer,
	"reachability": NTPReachability,
	"status":       NTPPeerStatus,
	"host-poll":    NTPPollInterval,
}

// extractIOSXRNTPPath splits /ntp/nodes/node[node=N]/... into the node name
// (accepting both "node" and "node-name" keys) and the subpath beneath node.
func extractIOSXRNTPPath(elems []*gnmipb.PathElem) (node string, sub []*gnmipb.PathElem, isEntity bool, ok bool) {
	if len(elems) == 0 || name(elems[0]) != "ntp" {
		return "", nil, false, false
	}
	if len(elems) == 1 {
		return "", nil, true, true
	}
	if name(elems[1]) != "nodes" {
		return "", nil, false, false
	}
	if len(elems) == 2 {
		return "", nil, true, true
	}
	if name(elems[2]) != "node" {
		return "", nil, false, false
	}
	k := elems[2].GetKey()
	node = k["node"]
	if node == "" {
		node = k["node-name"]
	}
	if len(elems) == 3 {
		return node, nil, true, true
	}
	if node == "" {
		return "", nil, false, false
	}
	return node, elems[3:], false, true
}

func peerLeafKey(peerSub []*gnmipb.PathElem) string {
	switch len(peerSub) {
	case 1:
		return name(peerSub[0])
	case 2:
		return name(peerSub[0]) + "/" + name(peerSub[1])
	default:
		var b strings.Builder
		for i, e := range peerSub {
			if i > 0 {
				b.WriteByte('/')
			}
			b.WriteString(name(e))
		}
		return b.String()
	}
}

func iosxrPeerLeafName(peerSub []*gnmipb.PathElem) string {
	if len(peerSub) == 1 {
		return name(peerSub[0])
	}
	if len(peerSub) == 2 && name(peerSub[0]) == "peer-info-common" {
		return name(peerSub[1])
	}
	return ""
}

// decodeIOSXRMillis decodes an IOS-XR millisecond numeric or string TypedValue
// into canonical seconds.
func decodeIOSXRMillis(tv *gnmipb.TypedValue) (float64, error) {
	if sv, ok := tv.GetValue().(*gnmipb.TypedValue_StringVal); ok {
		if trimmed := strings.TrimSpace(sv.StringVal); trimmed != sv.StringVal {
			tv = &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: trimmed}}
		}
	}
	v, err := gnmi.Float(tv)
	if err != nil {
		return 0, err
	}
	return v / 1000.0, nil
}

func decodeIOSXRNTPField(o *Observation, tv *gnmipb.TypedValue) error {
	if o.Field == NTPSynced {
		s, err := gnmi.String(tv)
		if err != nil {
			return err
		}
		o.Bool = strings.TrimSpace(gnmi.StripPrefix(s)) == "ntp-loop-flt-sync"
		return nil
	}
	if o.Field == NTPPollInterval {
		// Cisco-IOS-XR-ip-ntp-oper host-poll is the NTP log2 exponent (e.g. 6 -> 64s, 10 -> 1024s),
		// whereas canonical NTPPollInterval (and OpenConfig poll-interval) is in seconds.
		v, err := gnmi.Uint(tv)
		if err != nil {
			return err
		}
		if v > 30 {
			return errors.New("semantic: NTP poll exponent out of range")
		}
		if v == 0 {
			o.Uint = 0
		} else {
			o.Uint = 1 << v
		}
		return nil
	}
	spec := fieldSpecs[o.Field]
	if spec.Kind == KindFloat {
		v, err := decodeIOSXRMillis(tv)
		if err != nil {
			return err
		}
		o.Float = v
		return nil
	}
	return decodeSpec(o, spec, tv)
}

type iosxrNTPPeerBuf struct {
	node    string
	address string
	obs     []Observation
	seen    map[string]bool
}

func (b *iosxrNTPPeerBuf) flush(r *Result, onNode func(string)) {
	if len(b.obs) > 0 {
		if b.address == "" {
			r.Unmapped += len(b.obs)
		} else {
			if onNode != nil {
				onNode(b.node)
			}
			for _, o := range b.obs {
				o.NeighborKey = b.address
				r.Observations = append(r.Observations, o)
			}
		}
		b.obs = b.obs[:0]
	}
	b.address = ""
	clear(b.seen)
}

// normalizeIOSXRNTP decodes Cisco-IOS-XR-ip-ntp-oper notifications.
// associations/peer-summary-info is a keyless YANG list whose updates arrive
// sequentially per node in each SAMPLE snapshot, so pending peer leaves are
// buffered per peer and flushed whenever a new address arrives, a leaf repeats,
// the node changes, or the notification ends. Because keyless lists do not emit
// per-peer gNMI Deletes when NTP servers are removed from config, each node's
// associations snapshot emits a leading NTPServersEntity delete so ntpStore
// replaces that node's peer table atomically.
func normalizeIOSXRNTP(base Observation, n *gnmipb.Notification) (Result, bool) {
	var r Result
	var joinBuf [maxPathElems]*gnmipb.PathElem
	pe := n.GetPrefix().GetElem()
	var pfxBuf []*gnmipb.PathElem
	if len(pe) > 0 && len(pe) < len(joinBuf) {
		copy(joinBuf[:], pe)
		pfxBuf = joinBuf[:len(pe)]
	}

	var assocReset map[string]bool
	emitAssocReset := func(node string) {
		if node == "" || assocReset[node] {
			return
		}
		if assocReset == nil {
			assocReset = make(map[string]bool, 2)
		}
		assocReset[node] = true
		o := base
		o.Domain = DomainNTP
		o.Field = NTPServersEntity
		o.Extra = &Scope{Key: node}
		o.Delete = true
		r.Observations = append(r.Observations, o)
	}

	buf := iosxrNTPPeerBuf{seen: make(map[string]bool, 12)}
	for _, u := range n.GetUpdate() {
		elems := joinWithPrefix(pfxBuf, pe, u.GetPath().GetElem())
		node, sub, isEnt, ok := extractIOSXRNTPPath(elems)
		if !ok || isEnt || len(sub) == 0 {
			r.Unmapped++
			continue
		}
		if buf.node != "" && buf.node != node {
			buf.flush(&r, emitAssocReset)
		}
		switch name(sub[0]) {
		case "status":
			if len(sub) != 2 {
				r.Unmapped++
				continue
			}
			f, ok := iosxrNTPStatusLeaves[name(sub[1])]
			if !ok {
				r.Unmapped++
				continue
			}
			o := base
			o.Domain = DomainNTP
			o.Field = f
			o.Extra = &Scope{Key: node}
			if err := decodeIOSXRNTPField(&o, u.GetVal()); err != nil {
				recordDecodeError(&r, f, u.GetVal(), err)
				continue
			}
			r.Observations = append(r.Observations, o)

		case "associations":
			if len(sub) == 2 && (name(sub[1]) == "is-ntp-enabled" || name(sub[1]) == "sys-leap") {
				emitAssocReset(node)
				r.Unmapped++
				continue
			}
			if len(sub) < 3 || name(sub[1]) != "peer-summary-info" {
				r.Unmapped++
				continue
			}
			peerSub := sub[2:]
			leafKey := peerLeafKey(peerSub)
			f, mapped := iosxrNTPPeerLeaves[iosxrPeerLeafName(peerSub)]
			if buf.seen[leafKey] || (mapped && f == NTPServerAddress && buf.address != "") {
				buf.flush(&r, emitAssocReset)
			}
			buf.node = node
			buf.seen[leafKey] = true
			if !mapped {
				r.Unmapped++
				continue
			}
			o := base
			o.Domain = DomainNTP
			o.Field = f
			o.Extra = &Scope{Key: node}
			if err := decodeIOSXRNTPField(&o, u.GetVal()); err != nil {
				recordDecodeError(&r, f, u.GetVal(), err)
				continue
			}
			if f == NTPServerAddress {
				addr := strings.TrimSpace(o.Str)
				if addr == "" {
					r.Unmapped++
					continue
				}
				o.Str = addr
				buf.address = addr
			}
			buf.obs = append(buf.obs, o)

		default:
			r.Unmapped++
		}
	}
	buf.flush(&r, emitAssocReset)

	for _, p := range n.GetDelete() {
		elems := joinWithPrefix(pfxBuf, pe, p.GetElem())
		node, sub, isEnt, ok := extractIOSXRNTPPath(elems)
		if !ok {
			r.Unmapped++
			continue
		}
		var extra *Scope
		if node != "" {
			extra = &Scope{Key: node}
		}
		if isEnt {
			o := base
			o.Domain = DomainNTP
			o.Extra = extra
			o.Delete = true
			r.Observations = append(r.Observations, o)
			continue
		}
		if len(sub) == 1 && name(sub[0]) == "status" {
			o := base
			o.Domain = DomainNTP
			o.Field = NTPSysEntity
			o.Extra = extra
			o.Delete = true
			r.Observations = append(r.Observations, o)
			continue
		}
		if (len(sub) == 1 && name(sub[0]) == "associations") ||
			(len(sub) == 2 && name(sub[0]) == "associations" && name(sub[1]) == "peer-summary-info") {
			o := base
			o.Domain = DomainNTP
			o.Field = NTPServersEntity
			o.Extra = extra
			o.Delete = true
			r.Observations = append(r.Observations, o)
			continue
		}
		if len(sub) == 2 && name(sub[0]) == "status" {
			if f, ok := iosxrNTPStatusLeaves[name(sub[1])]; ok {
				o := base
				o.Domain = DomainNTP
				o.Field = f
				o.Extra = extra
				o.Delete = true
				r.Observations = append(r.Observations, o)
				continue
			}
		}
		r.Unmapped++
	}
	return r, true
}
