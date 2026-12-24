package state

import (
	"sort"
	"strings"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

var chassisSeparators = strings.NewReplacer(":", "", ".", "", "-", "")

// chassisKey is the join key for a chassis id: case and separators differ
// between platforms (EOS `00:00:5e:00:53:88`, XR `0000.5e00.5388`), the
// reported value stays as advertised.
func chassisKey(id string) string {
	if id == "" {
		return ""
	}
	var buf [64]byte
	out := buf[:0]
	if len(id) > len(buf) {
		out = make([]byte, 0, len(id))
	}
	for i := range len(id) {
		b := id[i]
		if b >= 0x80 {
			return strings.ToLower(chassisSeparators.Replace(id))
		}
		if b == ':' || b == '.' || b == '-' {
			continue
		}
		if b >= 'A' && b <= 'Z' {
			b += 'a' - 'A'
		}
		out = append(out, b)
	}
	return string(out)
}

type linkNeighbor struct {
	neighbor
	farKey string
}

type linkDevSnap struct {
	name       string
	chassisKey string
	lldp       LocalLLDP
	neighbors  []linkNeighbor
	byFar      map[string][]*neighbor // local per-read index: normalized neighbor ChassisID -> neighbors
}

// Links joins every neighbour to the monitored device that owns its chassis
// id. It is a join over facts the store already holds: nothing is inferred
// from names, and a far end that cannot be resolved is left empty.
func (s *Store) Links() []Link {
	devs := s.sortedDevices()
	snaps := make([]*linkDevSnap, 0, len(devs))
	totalNeighbors := 0
	for _, dev := range devs {
		dev.mu.RLock()
		if dev.removed {
			dev.mu.RUnlock()
			continue
		}
		var ns []linkNeighbor
		if ls := domainStoreOf[*lldpStore](dev, semantic.DomainLLDP); ls != nil && len(ls.neighbors) > 0 {
			ns = make([]linkNeighbor, 0, len(ls.neighbors))
			for _, n := range ls.neighbors {
				ns = append(ns, linkNeighbor{neighbor: *n})
			}
			totalNeighbors += len(ns)
		}
		snaps = append(snaps, &linkDevSnap{name: dev.Name, lldp: dev.lldp, neighbors: ns})
		dev.mu.RUnlock()
	}

	byChassis := make(map[string]*linkDevSnap, len(snaps))
	for _, dev := range snaps {
		id := chassisKey(dev.lldp.ChassisID)
		dev.chassisKey = id
		if id == "" {
			continue
		}
		if _, dup := byChassis[id]; dup {
			byChassis[id] = nil // two devices claim it: a link is never invented
		} else {
			byChassis[id] = dev
		}
	}

	// Build a one-shot per-read reverse index per device, normalizing each
	// neighbor's remote chassis ID once and indexing only monitored far ends.
	for _, dev := range snaps {
		if len(dev.neighbors) == 0 {
			continue
		}
		for i := range dev.neighbors {
			fk := chassisKey(dev.neighbors[i].ChassisID)
			dev.neighbors[i].farKey = fk
			if byChassis[fk] != nil {
				if dev.byFar == nil {
					dev.byFar = make(map[string][]*neighbor)
				}
				dev.byFar[fk] = append(dev.byFar[fk], &dev.neighbors[i].neighbor)
			}
		}
	}

	out := make([]Link, 0, totalNeighbors)
	for _, dev := range snaps {
		ourKey := dev.chassisKey
		for i := range dev.neighbors {
			n := &dev.neighbors[i].neighbor
			l := Link{
				A:        LinkEnd{Device: dev.name, Interface: n.LocalInterface, ChassisID: dev.lldp.ChassisID, SystemName: dev.lldp.SystemName},
				B:        LinkEnd{ChassisID: n.ChassisID, PortID: n.PortID, SystemName: n.RemoteSystemName},
				State:    n.NeighborState,
				LastSeen: n.LastSeen,
			}
			farKey := dev.neighbors[i].farKey
			if far := byChassis[farKey]; far != nil {
				l.B.Device = far.name
				if n.PortIDType == "INTERFACE_NAME" {
					l.B.Interface = n.PortID
				}
				// Only the reverse walk needs our own identity to be unambiguous, or
				// the far end cannot tell which device it is seeing back. The far
				// device itself resolves without it: identity arrives under SAMPLE, and
				// a device would otherwise report null far devices for up to a minute
				// after connect, for neighbours whose chassis id is already known.
				if byChassis[ourKey] == dev {
					if rev := bestReverse(far, ourKey, n); rev != nil {
						l.B.Interface = rev.LocalInterface
						l.Confirmed = rev.NeighborState == Present && n.NeighborState == Present
						// Emit a pair once, from the end that sorts first — but only when the
						// two ends pick each other. When the far entry mirrors a different
						// adjacency of ours (a re-cabled port keeps its withdrawn entry next
						// to the live one), ours is nobody's match and skipping it would drop
						// it from the list entirely.
						if bestReverse(dev, farKey, rev) == n {
							a, b := [2]string{l.A.Device, l.A.Interface}, [2]string{l.B.Device, l.B.Interface}
							if b[0] < a[0] || (b[0] == a[0] && b[1] < a[1]) {
								continue
							}
						}
					}
				}
			}
			out = append(out, l)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].A.Device != out[j].A.Device {
			return out[i].A.Device < out[j].A.Device
		}
		if out[i].A.Interface != out[j].A.Interface {
			return out[i].A.Interface < out[j].A.Interface
		}
		return out[i].B.ChassisID+out[i].B.PortID < out[j].B.ChassisID+out[j].B.PortID
	})
	return out
}

// bestReverse picks the entry on far that mirrors adjacency n, seen by the
// device whose chassis key is ourKey. The other end must agree on every
// interface name either side advertises: a port id that names an interface has
// to name the interface the other entry lives on, and at least one of the two
// must name one. When both sides advertise MAC port ids nothing can pair them,
// so each side lists the adjacency unconfirmed — the documented ceiling. Among
// mirroring candidates the one whose state matches n's wins (a withdrawn entry
// pairs with the withdrawn entry it went with, a live one with the live one),
// then the lower interface, so the choice never depends on map order. The rule
// is symmetric, so two ends of the same cable pick each other.
func bestReverse(far *linkDevSnap, ourKey string, n *neighbor) *neighbor {
	var best *neighbor
	for _, m := range far.byFar[ourKey] {
		if !mirrors(n, m) {
			continue
		}
		if best == nil || preferable(m, best, n.NeighborState) {
			best = m
		}
	}
	return best
}

// mirrors reports whether m is the other end of n.
func mirrors(n, m *neighbor) bool {
	nNames, mNames := n.PortIDType == "INTERFACE_NAME", m.PortIDType == "INTERFACE_NAME"
	return (nNames || mNames) &&
		(!nNames || m.LocalInterface == n.PortID) &&
		(!mNames || m.PortID == n.LocalInterface)
}

// preferable ranks two mirroring candidates: the state of the near adjacency
// first, then the order below.
func preferable(m, best *neighbor, want NeighborState) bool {
	if (m.NeighborState == want) != (best.NeighborState == want) {
		return m.NeighborState == want
	}
	return sortsBefore(m, best)
}

// sortsBefore orders two equally good reverse candidates.
func sortsBefore(m, other *neighbor) bool {
	if m.LocalInterface != other.LocalInterface {
		return m.LocalInterface < other.LocalInterface
	}
	return m.PortID < other.PortID
}
