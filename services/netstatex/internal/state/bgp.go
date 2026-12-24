package state

import (
	"sort"
	"strings"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

type bgpNeighborKey struct {
	ni   string
	addr string
}

type bgpGroupKey struct {
	ni   string
	name string
}

type niIfaceKey struct {
	ni string
	id string
}

type niIfaceEntry struct {
	base       string
	lastUpdate time.Time
}

type bgpStore struct {
	neighbors  map[bgpNeighborKey]*BGPNeighbor
	peerGroups map[bgpGroupKey]*BGPPeerGroup
	niIfaces   map[niIfaceKey]niIfaceEntry
	nbrAFIs    map[bgpNeighborKey]map[string]time.Time
	pgAFIs     map[bgpGroupKey]map[string]time.Time
}

func bgpPrefixesEmpty(p BGPPrefixes) bool {
	return p.Received == nil && p.Accepted == nil && p.Installed == nil && p.Sent == nil && p.Active == nil
}

func (bs *bgpStore) touchNbrAFI(k bgpNeighborKey, afi string, ts time.Time) {
	if bs.nbrAFIs == nil {
		bs.nbrAFIs = map[bgpNeighborKey]map[string]time.Time{}
	}
	m := bs.nbrAFIs[k]
	if m == nil {
		m = map[string]time.Time{}
		bs.nbrAFIs[k] = m
	}
	if ts.After(m[afi]) {
		m[afi] = ts
	}
}

func (bs *bgpStore) deleteNbrAFI(k bgpNeighborKey, n *BGPNeighbor, afi string) {
	delete(n.AFISAFIs, afi)
	if m := bs.nbrAFIs[k]; m != nil {
		delete(m, afi)
		if len(m) == 0 {
			delete(bs.nbrAFIs, k)
		}
	}
}

func (bs *bgpStore) touchPGAFI(k bgpGroupKey, afi string, ts time.Time) {
	if bs.pgAFIs == nil {
		bs.pgAFIs = map[bgpGroupKey]map[string]time.Time{}
	}
	m := bs.pgAFIs[k]
	if m == nil {
		m = map[string]time.Time{}
		bs.pgAFIs[k] = m
	}
	if ts.After(m[afi]) {
		m[afi] = ts
	}
}

func (bs *bgpStore) deletePGAFI(k bgpGroupKey, g *BGPPeerGroup, afi string) {
	delete(g.AFISAFIs, afi)
	if m := bs.pgAFIs[k]; m != nil {
		delete(m, afi)
		if len(m) == 0 {
			delete(bs.pgAFIs, k)
		}
	}
}

func cloneAFIs(in map[string]BGPPrefixes) map[string]BGPPrefixes {
	out := make(map[string]BGPPrefixes, len(in))
	for afi, p := range in {
		cp := BGPPrefixes{
			Received:  cloneUintPtr(p.Received),
			Accepted:  cloneUintPtr(p.Accepted),
			Installed: cloneUintPtr(p.Installed),
			Sent:      cloneUintPtr(p.Sent),
			Active:    cloneBoolPtr(p.Active),
		}
		out[afi] = cp
	}
	return out
}

func setUintObs(dst **uint64, o semantic.Observation) bool {
	if o.Delete {
		if *dst == nil {
			return false
		}
		*dst = nil
		return true
	}
	setUintPtrInPlace(dst, o.Uint)
	return true
}

func setEpochObs(dst **time.Time, o semantic.Observation) {
	if o.Delete {
		*dst = nil
		return
	}
	*dst = decodeEpochTime(o.Uint)
}

func setStrObs(dst *string, o semantic.Observation) bool {
	if o.Delete {
		if *dst == "" {
			return false
		}
		*dst = ""
		return true
	}
	*dst = o.Str
	return true
}

func uintPtr(v uint64) *uint64 { return &v }

func addUintPtr(sum *uint64, has *bool, v *uint64) {
	if v == nil {
		return
	}
	*sum += *v
	*has = true
}

func optSumUintPtr(sum uint64, has bool) *uint64 {
	if !has {
		return nil
	}
	return uintPtr(sum)
}

const (
	minPlausibleEpochSec = 946_684_800     // 2000-01-01T00:00:00Z
	maxPlausibleEpochSec = 253_402_300_799 // 9999-12-31T23:59:59Z, the last second JSON can carry
)

func decodeEpochTime(v uint64) *time.Time {
	if v == 0 {
		return nil
	}
	var t time.Time
	if v < 1_000_000_000_000 {
		if v < minPlausibleEpochSec || v > maxPlausibleEpochSec {
			// Reject relative uptime counters (e.g. Junos MX204 BFD last-failure-time)
			// rather than emitting bogus 1970-* timestamps.
			return nil
		}
		t = time.Unix(int64(v), 0).UTC()
	} else {
		t = time.Unix(0, int64(v)).UTC()
		if t.Unix() < minPlausibleEpochSec {
			return nil
		}
	}
	return &t
}

func (bs *bgpStore) Apply(dev *device, batch []semantic.Observation, _ *applyCtx) {
	for _, o := range batch {
		bs.applyObs(dev, o)
	}
}

func (bs *bgpStore) applyObs(dev *device, o semantic.Observation) {
	sc := o.Scope()
	if sc.NetworkInstance == "" {
		return
	}
	// Network-instance interface binding
	if o.Field == semantic.NIInterface || (o.Delete && o.Field == "" && sc.Key != "") {
		k := niIfaceKey{ni: sc.NetworkInstance, id: sc.Key}
		if o.Delete {
			delete(bs.niIfaces, k)
			return
		}
		if o.Str != "" {
			if bs.niIfaces == nil {
				bs.niIfaces = map[niIfaceKey]niIfaceEntry{}
			}
			bs.niIfaces[k] = niIfaceEntry{base: o.Str, lastUpdate: o.RecvTS}
		}
		return
	}

	// Neighbor observation
	if o.NeighborKey != "" {
		k := bgpNeighborKey{ni: sc.NetworkInstance, addr: o.NeighborKey}
		if o.Delete && o.Field == "" {
			delete(bs.neighbors, k)
			delete(bs.nbrAFIs, k)
			return
		}
		n := bs.neighbors[k]
		if n == nil {
			if o.Delete {
				return
			}
			if bs.neighbors == nil {
				bs.neighbors = map[bgpNeighborKey]*BGPNeighbor{}
			}
			n = &BGPNeighbor{
				Device:          dev.Name,
				NetworkInstance: sc.NetworkInstance,
				NeighborAddress: o.NeighborKey,
				AFISAFIs:        map[string]BGPPrefixes{},
			}
			bs.neighbors[k] = n
		}
		if o.RecvTS.After(n.LastUpdate) {
			n.LastUpdate = o.RecvTS
		}
		switch o.Field {
		case semantic.BGPAFISEntity:
			if o.Delete && sc.AFI != "" {
				bs.deleteNbrAFI(k, n, sc.AFI)
			}
		case semantic.BGPPeerAS:
			setUintObs(&n.PeerAS, o)
		case semantic.BGPLocalAS:
			setUintObs(&n.LocalAS, o)
		case semantic.BGPPeerType:
			setStrObs(&n.PeerType, o)
		case semantic.BGPPeerGroup:
			setStrObs(&n.PeerGroup, o)
		case semantic.BGPDescription:
			setStrObs(&n.Description, o)
		case semantic.BGPSessionState:
			setStrObs(&n.SessionState, o)
		case semantic.BGPLastEstablished:
			setEpochObs(&n.LastEstablished, o)
		case semantic.BGPEstablishedTransitions:
			setUintObs(&n.EstablishedTransitions, o)
		case semantic.BGPUpdatesReceived:
			setUintObs(&n.UpdatesReceived, o)
		case semantic.BGPUpdatesSent:
			setUintObs(&n.UpdatesSent, o)
		case semantic.BGPNotificationsReceived:
			setUintObs(&n.NotificationsReceived, o)
		case semantic.BGPNotificationsSent:
			setUintObs(&n.NotificationsSent, o)
		case semantic.BGPLastNotifErrorCodeReceived:
			setStrObs(&n.LastNotificationErrorCodeReceived, o)
		case semantic.BGPLastNotifErrorSubcodeReceived:
			setStrObs(&n.LastNotificationErrorSubcodeReceived, o)
		case semantic.BGPLastNotifTimeReceived:
			setEpochObs(&n.LastNotificationTimeReceived, o)
		case semantic.BGPLastNotifErrorCodeSent:
			setStrObs(&n.LastNotificationErrorCodeSent, o)
		case semantic.BGPLastNotifErrorSubcodeSent:
			setStrObs(&n.LastNotificationErrorSubcodeSent, o)
		case semantic.BGPLastNotifTimeSent:
			setEpochObs(&n.LastNotificationTimeSent, o)
		case semantic.BGPQueueInput:
			setUintObs(&n.QueueInput, o)
		case semantic.BGPQueueOutput:
			setUintObs(&n.QueueOutput, o)
		case semantic.BGPNegotiatedHoldTime:
			if o.Delete {
				n.NegotiatedHoldTime = nil
			} else {
				setFloatPtrInPlace(&n.NegotiatedHoldTime, o.Float)
			}
		case semantic.BGPAFISActive:
			if sc.AFI == "" {
				return
			}
			p := n.AFISAFIs[sc.AFI]
			if o.Delete {
				p.Active = nil
				if bgpPrefixesEmpty(p) {
					bs.deleteNbrAFI(k, n, sc.AFI)
				} else {
					n.AFISAFIs[sc.AFI] = p
				}
			} else {
				setBoolPtrInPlace(&p.Active, o.Bool)
				n.AFISAFIs[sc.AFI] = p
				bs.touchNbrAFI(k, sc.AFI, o.RecvTS)
			}
		case semantic.BGPPrefixesReceived, semantic.BGPPrefixesAccepted, semantic.BGPPrefixesInstalled, semantic.BGPPrefixesSent:
			if sc.AFI == "" {
				return
			}
			p := n.AFISAFIs[sc.AFI]
			applyPrefixField(&p, o)
			if o.Delete && bgpPrefixesEmpty(p) {
				bs.deleteNbrAFI(k, n, sc.AFI)
			} else {
				n.AFISAFIs[sc.AFI] = p
				if !o.Delete {
					bs.touchNbrAFI(k, sc.AFI, o.RecvTS)
				}
			}
		}
		return
	}

	// Peer-group observation
	if sc.PeerGroup != "" {
		k := bgpGroupKey{ni: sc.NetworkInstance, name: sc.PeerGroup}
		if o.Delete && o.Field == "" {
			delete(bs.peerGroups, k)
			delete(bs.pgAFIs, k)
			return
		}
		g := bs.peerGroups[k]
		if g == nil {
			if o.Delete {
				return
			}
			if bs.peerGroups == nil {
				bs.peerGroups = map[bgpGroupKey]*BGPPeerGroup{}
			}
			g = &BGPPeerGroup{
				Device:          dev.Name,
				NetworkInstance: sc.NetworkInstance,
				PeerGroup:       sc.PeerGroup,
				AFISAFIs:        map[string]BGPPrefixes{},
			}
			bs.peerGroups[k] = g
		}
		if o.RecvTS.After(g.LastUpdate) {
			g.LastUpdate = o.RecvTS
		}
		switch o.Field {
		case semantic.BGPAFISEntity:
			if o.Delete && sc.AFI != "" {
				bs.deletePGAFI(k, g, sc.AFI)
			}
		case semantic.BGPGroupPeerType:
			setStrObs(&g.PeerType, o)
		case semantic.BGPGroupPeerAS:
			if o.Delete {
				g.PeerAS = nil
			} else {
				setUintPtrInPlace(&g.PeerAS, o.Uint)
			}
		case semantic.BGPGroupPrefixesReceived, semantic.BGPGroupPrefixesAccepted, semantic.BGPGroupPrefixesInstalled, semantic.BGPGroupPrefixesSent:
			if sc.AFI == "" {
				return
			}
			p := g.AFISAFIs[sc.AFI]
			applyPrefixField(&p, o)
			if o.Delete && bgpPrefixesEmpty(p) {
				bs.deletePGAFI(k, g, sc.AFI)
			} else {
				g.AFISAFIs[sc.AFI] = p
				if !o.Delete {
					bs.touchPGAFI(k, sc.AFI, o.RecvTS)
				}
			}
		}
	}
}

func applyPrefixField(p *BGPPrefixes, o semantic.Observation) {
	var dst **uint64
	switch o.Field {
	case semantic.BGPPrefixesReceived, semantic.BGPGroupPrefixesReceived:
		dst = &p.Received
	case semantic.BGPPrefixesAccepted, semantic.BGPGroupPrefixesAccepted:
		dst = &p.Accepted
	case semantic.BGPPrefixesInstalled, semantic.BGPGroupPrefixesInstalled:
		dst = &p.Installed
	case semantic.BGPPrefixesSent, semantic.BGPGroupPrefixesSent:
		dst = &p.Sent
	default:
		return
	}
	if o.Delete {
		*dst = nil
		return
	}
	setUintPtrInPlace(dst, o.Uint)
}

func (bs *bgpStore) Reconcile(_ *device, since, _ time.Time, _ *applyCtx) []Event {
	for k, n := range bs.neighbors {
		if n.LastUpdate.Before(since) {
			delete(bs.neighbors, k)
			delete(bs.nbrAFIs, k)
			continue
		}
		afiTS := bs.nbrAFIs[k]
		for afi := range n.AFISAFIs {
			if afiTS[afi].Before(since) {
				bs.deleteNbrAFI(k, n, afi)
			}
		}
	}
	for k, g := range bs.peerGroups {
		if g.LastUpdate.Before(since) {
			delete(bs.peerGroups, k)
			delete(bs.pgAFIs, k)
			continue
		}
		afiTS := bs.pgAFIs[k]
		for afi := range g.AFISAFIs {
			if afiTS[afi].Before(since) {
				bs.deletePGAFI(k, g, afi)
			}
		}
	}
	for k, e := range bs.niIfaces {
		if e.lastUpdate.Before(since) {
			delete(bs.niIfaces, k)
		}
	}
	return nil
}

func (bs *bgpStore) TickInterval(dev *device) time.Duration {
	return max(15*time.Second, dev.BGPInterval/2)
}

func (bs *bgpStore) Tick(dev *device, _ time.Time) []Event {
	if dev.BGPInterval <= 0 {
		return nil
	}
	dom := dev.domains[semantic.DomainBGP]
	if dom == nil || !dom.connected || !dom.synced || dom.state != Live || dom.lastRecv.IsZero() {
		return nil
	}
	ref := dom.lastRecv
	ttl := 3 * dev.BGPInterval
	for k, n := range bs.neighbors {
		if ref.Sub(n.LastUpdate) > ttl {
			delete(bs.neighbors, k)
			delete(bs.nbrAFIs, k)
			continue
		}
		afiTS := bs.nbrAFIs[k]
		for afi := range n.AFISAFIs {
			if ts := afiTS[afi]; !ts.IsZero() && ref.Sub(ts) > ttl {
				bs.deleteNbrAFI(k, n, afi)
			}
		}
	}
	for k, g := range bs.peerGroups {
		if ref.Sub(g.LastUpdate) > ttl {
			delete(bs.peerGroups, k)
			delete(bs.pgAFIs, k)
			continue
		}
		afiTS := bs.pgAFIs[k]
		for afi := range g.AFISAFIs {
			if ts := afiTS[afi]; !ts.IsZero() && ref.Sub(ts) > ttl {
				bs.deletePGAFI(k, g, afi)
			}
		}
	}
	niTTL := 3 * max(dev.BGPInterval, 60*time.Second)
	for k, e := range bs.niIfaces {
		if ref.Sub(e.lastUpdate) > niTTL {
			delete(bs.niIfaces, k)
		}
	}
	return nil
}

func (dev *device) bgpDomainState() TelemetryState {
	if dom := dev.domains[semantic.DomainBGP]; dom != nil {
		return dom.state
	}
	return Unknown
}

func (bs *bgpStore) niInterfacesByNI() map[string][]string {
	if len(bs.niIfaces) == 0 {
		return nil
	}
	seenByNI := make(map[string]map[string]struct{})
	for k, e := range bs.niIfaces {
		if e.base == "" {
			continue
		}
		m := seenByNI[k.ni]
		if m == nil {
			m = map[string]struct{}{}
			seenByNI[k.ni] = m
		}
		m[e.base] = struct{}{}
	}
	out := make(map[string][]string, len(seenByNI))
	for ni, seen := range seenByNI {
		list := make([]string, 0, len(seen))
		for name := range seen {
			list = append(list, name)
		}
		sort.Strings(list)
		out[ni] = list
	}
	return out
}

func snapshotBGPNeighborsFiltered(dev *device, networkInstance string) []BGPNeighbor {
	bs := domainStoreOf[*bgpStore](dev, semantic.DomainBGP)
	if bs == nil {
		return []BGPNeighbor{}
	}
	st := dev.bgpDomainState()
	var out []BGPNeighbor
	if networkInstance == "" {
		out = make([]BGPNeighbor, 0, len(bs.neighbors))
	}
	for _, n := range bs.neighbors {
		if networkInstance != "" && n.NetworkInstance != networkInstance {
			continue
		}
		snap := *n
		snap.TelemetryState = st
		snap.PeerAS = cloneUintPtr(n.PeerAS)
		snap.LocalAS = cloneUintPtr(n.LocalAS)
		snap.LastEstablished = cloneTimePtr(n.LastEstablished)
		snap.EstablishedTransitions = cloneUintPtr(n.EstablishedTransitions)
		snap.UpdatesReceived = cloneUintPtr(n.UpdatesReceived)
		snap.UpdatesSent = cloneUintPtr(n.UpdatesSent)
		snap.NotificationsReceived = cloneUintPtr(n.NotificationsReceived)
		snap.NotificationsSent = cloneUintPtr(n.NotificationsSent)
		snap.LastNotificationTimeReceived = cloneTimePtr(n.LastNotificationTimeReceived)
		snap.LastNotificationTimeSent = cloneTimePtr(n.LastNotificationTimeSent)
		snap.QueueInput = cloneUintPtr(n.QueueInput)
		snap.QueueOutput = cloneUintPtr(n.QueueOutput)
		snap.NegotiatedHoldTime = cloneFloatPtr(n.NegotiatedHoldTime)
		snap.AFISAFIs = cloneAFIs(n.AFISAFIs)
		out = append(out, snap)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].NetworkInstance != out[j].NetworkInstance {
			return out[i].NetworkInstance < out[j].NetworkInstance
		}
		return out[i].NeighborAddress < out[j].NeighborAddress
	})
	return out
}

func snapshotBGPSummary(dev *device) (BGPDeviceSummary, bool) {
	bs := domainStoreOf[*bgpStore](dev, semantic.DomainBGP)
	if bs == nil || len(bs.neighbors) == 0 {
		return BGPDeviceSummary{}, false
	}
	out := BGPDeviceSummary{
		Device:         dev.Name,
		TelemetryState: dev.bgpDomainState(),
		PeerCount:      len(bs.neighbors),
	}
	var (
		rx, acc, inst, sent, notifRx, notifTx, qIn, qOut                         uint64
		hasRx, hasAcc, hasInst, hasSent, hasNotifRx, hasNotifTx, hasQIn, hasQOut bool
	)
	for _, n := range bs.neighbors {
		if strings.EqualFold(n.SessionState, "ESTABLISHED") {
			out.EstablishedCount++
		} else {
			out.DownCount++
		}
		addUintPtr(&notifRx, &hasNotifRx, n.NotificationsReceived)
		addUintPtr(&notifTx, &hasNotifTx, n.NotificationsSent)
		addUintPtr(&qIn, &hasQIn, n.QueueInput)
		addUintPtr(&qOut, &hasQOut, n.QueueOutput)
		for _, p := range n.AFISAFIs {
			if p.Active != nil && !*p.Active {
				continue
			}
			addUintPtr(&rx, &hasRx, p.Received)
			addUintPtr(&acc, &hasAcc, p.Accepted)
			addUintPtr(&inst, &hasInst, p.Installed)
			addUintPtr(&sent, &hasSent, p.Sent)
		}
		if n.LastUpdate.After(out.LastUpdate) {
			out.LastUpdate = n.LastUpdate
		}
	}
	out.PrefixesReceived = optSumUintPtr(rx, hasRx)
	out.PrefixesAccepted = optSumUintPtr(acc, hasAcc)
	out.PrefixesInstalled = optSumUintPtr(inst, hasInst)
	out.PrefixesSent = optSumUintPtr(sent, hasSent)
	out.NotificationsReceived = optSumUintPtr(notifRx, hasNotifRx)
	out.NotificationsSent = optSumUintPtr(notifTx, hasNotifTx)
	out.QueueInput = optSumUintPtr(qIn, hasQIn)
	out.QueueOutput = optSumUintPtr(qOut, hasQOut)
	return out, true
}

func snapshotBGPPeerGroups(dev *device, withInterfaces bool) []BGPPeerGroup {
	bs := domainStoreOf[*bgpStore](dev, semantic.DomainBGP)
	if bs == nil {
		return []BGPPeerGroup{}
	}
	st := dev.bgpDomainState()
	var byNI map[string][]string
	if withInterfaces {
		byNI = bs.niInterfacesByNI()
	}
	out := make([]BGPPeerGroup, 0, len(bs.peerGroups))
	for _, g := range bs.peerGroups {
		snap := *g
		snap.TelemetryState = st
		snap.PeerAS = cloneUintPtr(g.PeerAS)
		snap.AFISAFIs = cloneAFIs(g.AFISAFIs)
		if withInterfaces {
			if list := byNI[g.NetworkInstance]; len(list) > 0 {
				cp := make([]string, len(list))
				copy(cp, list)
				snap.Interfaces = cp
			} else {
				snap.Interfaces = []string{}
			}
		}
		out = append(out, snap)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].NetworkInstance != out[j].NetworkInstance {
			return out[i].NetworkInstance < out[j].NetworkInstance
		}
		return out[i].PeerGroup < out[j].PeerGroup
	})
	return out
}

// BGPNeighbors returns every BGP neighbor on one device, sorted by (network-instance, address).
func (s *Store) BGPNeighbors(deviceName string) ([]BGPNeighbor, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	return snapshotBGPNeighborsFiltered(dev, ""), true
}

// AllBGPNeighbors returns BGP neighbors across all devices, sorted by (device, network-instance, address).
func (s *Store) AllBGPNeighbors() []BGPNeighbor {
	return s.AllBGPNeighborsFiltered(nil, "")
}

// AllBGPNeighborsFiltered returns BGP neighbors matching devices (all when nil) and
// networkInstance (all when empty), skipping non-matching devices and neighbors before cloning.
func (s *Store) AllBGPNeighborsFiltered(devices map[string]struct{}, networkInstance string) []BGPNeighbor {
	out := []BGPNeighbor{}
	for _, dev := range s.sortedDevicesFiltered(devices) {
		dev.mu.RLock()
		if !dev.removed {
			out = append(out, snapshotBGPNeighborsFiltered(dev, networkInstance)...)
		}
		dev.mu.RUnlock()
	}
	return out
}

// AllBGPSummaries returns per-device aggregated BGP neighbor summaries sorted by
// device name without cloning individual neighbors or AFI/SAFI maps.
func (s *Store) AllBGPSummaries() []BGPDeviceSummary {
	devs := s.sortedDevices()
	out := make([]BGPDeviceSummary, 0, len(devs))
	for _, dev := range devs {
		dev.mu.RLock()
		if !dev.removed {
			if sum, ok := snapshotBGPSummary(dev); ok {
				out = append(out, sum)
			}
		}
		dev.mu.RUnlock()
	}
	return out
}

// BGPPeerGroups returns every BGP peer-group on one device, sorted by (network-instance, peer-group).
func (s *Store) BGPPeerGroups(deviceName string) ([]BGPPeerGroup, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	return snapshotBGPPeerGroups(dev, true), true
}

// BGPPeerGroupsRaw returns every BGP peer-group without building the per-NI
// Interfaces slice, for callers (such as Prometheus scrapes) that only read
// prefix counts.
func (s *Store) BGPPeerGroupsRaw(deviceName string) ([]BGPPeerGroup, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	return snapshotBGPPeerGroups(dev, false), true
}

// AllBGPPeerGroups returns BGP peer-groups across all devices, sorted by (device, network-instance, peer-group).
func (s *Store) AllBGPPeerGroups() []BGPPeerGroup {
	var out []BGPPeerGroup
	for _, dev := range s.sortedDevices() {
		dev.mu.RLock()
		if !dev.removed {
			out = append(out, snapshotBGPPeerGroups(dev, true)...)
		}
		dev.mu.RUnlock()
	}
	return out
}
