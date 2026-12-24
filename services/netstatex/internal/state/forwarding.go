package state

import (
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

type fwdProtoStats struct {
	nextHops      *uint64
	nextHopGroups *uint64
	fibAnomalies  *uint64
	lastUpdate    time.Time
}

func (p *fwdProtoStats) hasData() bool {
	return p.nextHops != nil || p.nextHopGroups != nil || p.fibAnomalies != nil
}

type fwdNodeStats struct {
	ipv4       *uint64
	ipv6       *uint64
	mpls       *uint64
	byProto    map[string]*fwdProtoStats
	lastUpdate time.Time
}

func (n *fwdNodeStats) hasData() bool {
	return n.ipv4 != nil || n.ipv6 != nil || n.mpls != nil || len(n.byProto) > 0
}

func (n *fwdNodeStats) routeSum() uint64 {
	var sum uint64
	if n.ipv4 != nil {
		sum += *n.ipv4
	}
	if n.ipv6 != nil {
		sum += *n.ipv6
	}
	if n.mpls != nil {
		sum += *n.mpls
	}
	return sum
}

type fwdInstanceRecord struct {
	name               string
	niType             string
	enabled            *bool
	routeDistinguisher string
	description        string
	aftStateSynced     *bool
	aftSyncedByAFI     map[string]bool
	ipv4               *uint64
	ipv6               *uint64
	mpls               *uint64
	nextHops           *uint64
	nextHopGroups      *uint64
	mac                *uint64
	fibAnomalies       *uint64
	nodes              map[string]*fwdNodeStats
	lastUpdate         time.Time
}

func (r *fwdInstanceRecord) hasData() bool {
	return r.niType != "" || r.enabled != nil || r.routeDistinguisher != "" || r.description != "" ||
		r.aftStateSynced != nil || len(r.aftSyncedByAFI) > 0 ||
		r.ipv4 != nil || r.ipv6 != nil || r.mpls != nil ||
		r.nextHops != nil || r.nextHopGroups != nil || r.mac != nil ||
		r.fibAnomalies != nil || len(r.nodes) > 0
}

func (r *fwdInstanceRecord) pickNode() *fwdNodeStats {
	if len(r.nodes) == 0 {
		return nil
	}
	var bestName string
	var best *fwdNodeStats
	var bestRoutes uint64
	for name, ns := range r.nodes {
		routes := ns.routeSum()
		if best == nil {
			bestName, best, bestRoutes = name, ns, routes
			continue
		}
		if routes != bestRoutes {
			if routes > bestRoutes {
				bestName, best, bestRoutes = name, ns, routes
			}
			continue
		}
		// Tie-break: prefer linecard (non-RP/RSP) over RP/RSP, then lexicographically first.
		curRP := isRPNode(name)
		bestRP := isRPNode(bestName)
		if curRP != bestRP {
			if !curRP {
				bestName, best = name, ns
			}
			continue
		}
		if name < bestName {
			bestName, best = name, ns
		}
	}
	return best
}

func (r *fwdInstanceRecord) snapshot() NetworkInstanceForwarding {
	out := NetworkInstanceForwarding{
		Name:               r.name,
		Type:               r.niType,
		Enabled:            cloneBoolPtr(r.enabled),
		RouteDistinguisher: r.routeDistinguisher,
		Description:        r.description,
		AFTStateSynced:     cloneBoolPtr(r.aftStateSynced),
		IPv4UnicastEntries: cloneUintPtr(r.ipv4),
		IPv6UnicastEntries: cloneUintPtr(r.ipv6),
		MPLSEntries:        cloneUintPtr(r.mpls),
		NextHopEntries:     cloneUintPtr(r.nextHops),
		NextHopGroups:      cloneUintPtr(r.nextHopGroups),
		MACEntries:         cloneUintPtr(r.mac),
		FIBAnomalies:       cloneUintPtr(r.fibAnomalies),
		LastUpdate:         r.lastUpdate,
	}
	if len(r.aftSyncedByAFI) > 0 {
		synced := true
		if out.AFTStateSynced != nil && !*out.AFTStateSynced {
			synced = false
		}
		for _, v := range r.aftSyncedByAFI {
			if !v {
				synced = false
				break
			}
		}
		out.AFTStateSynced = boolPtr(synced)
	}
	if ns := r.pickNode(); ns != nil {
		if out.IPv4UnicastEntries == nil {
			out.IPv4UnicastEntries = cloneUintPtr(ns.ipv4)
		}
		if out.IPv6UnicastEntries == nil {
			out.IPv6UnicastEntries = cloneUintPtr(ns.ipv6)
		}
		if out.MPLSEntries == nil {
			out.MPLSEntries = cloneUintPtr(ns.mpls)
		}
		var (
			nhSum, nhgSum uint64
			hasNH, hasNHG bool
		)
		for _, ps := range ns.byProto {
			if ps.nextHops != nil {
				nhSum += *ps.nextHops
				hasNH = true
			}
			if ps.nextHopGroups != nil {
				nhgSum += *ps.nextHopGroups
				hasNHG = true
			}
		}
		if out.NextHopEntries == nil && hasNH {
			out.NextHopEntries = uintPtr(nhSum)
		}
		if out.NextHopGroups == nil && hasNHG {
			out.NextHopGroups = uintPtr(nhgSum)
		}
	}
	// Aggregate FIB anomalies across ALL nodes so a degraded linecard with fewer
	// programmed routes is never hidden behind a healthy peer linecard.
	if out.FIBAnomalies == nil && len(r.nodes) > 0 {
		var anomSum uint64
		var hasAnom bool
		for _, ns := range r.nodes {
			for _, ps := range ns.byProto {
				if ps.fibAnomalies != nil {
					anomSum += *ps.fibAnomalies
					hasAnom = true
				}
			}
		}
		if hasAnom {
			out.FIBAnomalies = uintPtr(anomSum)
		}
	}
	return out
}

type eosIntfVRFRecord struct {
	vrfName    string
	vrfID      uint64
	hasID      bool
	lastUpdate time.Time
}

type eosBucketEntry struct {
	count      uint64
	lastUpdate time.Time
}

type eosVRFRouteSummary struct {
	hasV4        bool
	hasV6        bool
	v4LastUpdate time.Time
	v6LastUpdate time.Time
	v4Buckets    map[string]eosBucketEntry
	v6Buckets    map[string]eosBucketEntry
	v4Sum        uint64
	v6Sum        uint64
	lastUpdate   time.Time
}

func isEOSInternalRouteType(key string) bool {
	rt, _, _ := strings.Cut(key, "|")
	switch rt {
	case "martian", "receive", "receiveBcast":
		return true
	}
	return false
}

type forwardingStore struct {
	store           *Store
	instances       map[string]*fwdInstanceRecord
	eosIntfVRF      map[string]*eosIntfVRFRecord
	eosIDToVRF      map[uint64]string
	eosVRFSummaries map[uint64]*eosVRFRouteSummary
	pendingEvent    bool
}

func (fs *forwardingStore) resolveEOSVRFName(vrfID uint64) string {
	if name, ok := fs.eosIDToVRF[vrfID]; ok && name != "" {
		return name
	}
	if vrfID == 0 {
		return "default"
	}
	return ""
}

func (fs *forwardingStore) rebuildEOSVRFMap() {
	if len(fs.eosIntfVRF) == 0 {
		fs.eosIDToVRF = nil
		return
	}
	m := make(map[uint64]string, len(fs.eosIntfVRF))
	for _, r := range fs.eosIntfVRF {
		if r.vrfName != "" && r.hasID {
			m[r.vrfID] = r.vrfName
		}
	}
	if len(m) == 0 {
		fs.eosIDToVRF = nil
		return
	}
	fs.eosIDToVRF = m
}

func (fs *forwardingStore) hasData() bool {
	if len(fs.instances) > 0 {
		return true
	}
	for vrfID := range fs.eosVRFSummaries {
		if fs.resolveEOSVRFName(vrfID) != "" {
			return true
		}
	}
	return false
}

func (fs *forwardingStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	hadData := fs.hasData()
	var touched, journalDirty bool
	var latestTS time.Time
	for _, o := range batch {
		t, jd := fs.applyObs(o)
		if t {
			touched = true
			if o.RecvTS.After(latestTS) {
				latestTS = o.RecvTS
			}
		}
		if jd {
			journalDirty = true
		}
	}
	if !ctx.hasSink || (!touched && !journalDirty) {
		return
	}
	wantsFull := fs.store.wantsFullSnapshot(semantic.DomainForwarding)
	if !wantsFull && !journalDirty {
		return
	}
	dom := dev.domains[semantic.DomainForwarding]
	if dom != nil && dom.connected && !dom.synced {
		fs.pendingEvent = true
		return
	}
	snap := fs.snapshot(dev)
	if snap.HasData() || hadData {
		at := latestTS
		if snap.LastUpdate.After(at) {
			at = snap.LastUpdate
		}
		ctx.events = append(ctx.events, Event{Kind: ForwardingUpdate, Device: dev.Name, At: at, Forwarding: &snap})
	}
}

func (fs *forwardingStore) applyObs(o semantic.Observation) (touched, journalDirty bool) {
	switch o.Field {
	case semantic.FwdIntfVRFName, semantic.FwdIntfVRFID, semantic.FwdIntfVRFEntity, semantic.FwdEOSRouteBucket:
		return fs.applyEOSForwardingObs(o)
	}
	if o.Delete && (o.Field == "" || o.Field == semantic.FwdNIEntity) {
		if o.Interface == "" {
			if !fs.hasData() {
				return false, false
			}
			fs.instances = nil
			return true, true
		}
		deleted := deleteMapKey(fs.instances, o.Interface)
		return deleted, deleted
	}
	if o.Interface == "" {
		return false, false
	}
	r := fs.instances[o.Interface]
	var created bool
	if r == nil {
		if o.Delete {
			return false, false
		}
		if fs.instances == nil {
			fs.instances = map[string]*fwdInstanceRecord{}
		}
		r = &fwdInstanceRecord{name: o.Interface}
		fs.instances[o.Interface] = r
		created = true
	}

	if o.Extra != nil && o.Extra.Key != "" {
		t, jd := applyNodeFIBObs(r, o.Extra.Key, o.Extra.AFI, o)
		if t {
			if o.Delete && !r.hasData() {
				delete(fs.instances, o.Interface)
				jd = true
			} else if o.RecvTS.After(r.lastUpdate) {
				r.lastUpdate = o.RecvTS
			}
		}
		return t, jd || created
	}

	switch o.Field {
	case semantic.FwdNIType:
		if o.Delete {
			if r.niType == "" {
				return false, created
			}
			r.niType = ""
		} else {
			r.niType = o.Str
		}
		touched = true
	case semantic.FwdNIEnabled:
		touched, journalDirty = setBoolInPlace(&r.enabled, o)
	case semantic.FwdNIRouteDistinguisher:
		if o.Delete {
			if r.routeDistinguisher == "" {
				return false, created
			}
			r.routeDistinguisher = ""
		} else {
			r.routeDistinguisher = o.Str
		}
		touched = true
	case semantic.FwdNIDescription:
		if o.Delete {
			if r.description == "" {
				return false, created
			}
			r.description = ""
		} else {
			r.description = o.Str
		}
		touched = true
	case semantic.FwdAFTStateSynced:
		if o.Extra != nil && o.Extra.AFI != "" {
			if o.Delete {
				if _, ok := r.aftSyncedByAFI[o.Extra.AFI]; ok {
					delete(r.aftSyncedByAFI, o.Extra.AFI)
					touched = true
					journalDirty = true
				}
			} else {
				if r.aftSyncedByAFI == nil {
					r.aftSyncedByAFI = map[string]bool{}
				}
				prev, ok := r.aftSyncedByAFI[o.Extra.AFI]
				r.aftSyncedByAFI[o.Extra.AFI] = o.Bool
				touched = true
				if !ok || prev != o.Bool {
					journalDirty = true
				}
			}
		} else {
			touched, journalDirty = setBoolInPlace(&r.aftStateSynced, o)
		}
	case semantic.FwdIPv4UnicastEntries:
		touched, _ = setUintInPlace(&r.ipv4, o)
	case semantic.FwdIPv6UnicastEntries:
		touched, _ = setUintInPlace(&r.ipv6, o)
	case semantic.FwdMPLSEntries:
		touched, _ = setUintInPlace(&r.mpls, o)
	case semantic.FwdNextHopEntries:
		touched, _ = setUintInPlace(&r.nextHops, o)
	case semantic.FwdNextHopGroupEntries:
		touched, _ = setUintInPlace(&r.nextHopGroups, o)
	case semantic.FwdMACEntries:
		touched, _ = setUintInPlace(&r.mac, o)
	case semantic.FwdFIBAnomalies:
		touched, journalDirty = setUintInPlace(&r.fibAnomalies, o)
	}
	if touched {
		if o.Delete && !r.hasData() {
			delete(fs.instances, o.Interface)
			journalDirty = true
		} else if o.RecvTS.After(r.lastUpdate) {
			r.lastUpdate = o.RecvTS
		}
	}
	return touched, journalDirty || created
}

func applyNodeFIBObs(r *fwdInstanceRecord, node, proto string, o semantic.Observation) (touched, journalDirty bool) {
	if r.nodes == nil {
		if o.Delete {
			return false, false
		}
		r.nodes = map[string]*fwdNodeStats{}
	}
	ns := r.nodes[node]
	if ns == nil {
		if o.Delete {
			return false, false
		}
		ns = &fwdNodeStats{}
		r.nodes[node] = ns
	}
	switch o.Field {
	case semantic.FwdIPv4UnicastEntries:
		touched, _ = setUintInPlace(&ns.ipv4, o)
	case semantic.FwdIPv6UnicastEntries:
		touched, _ = setUintInPlace(&ns.ipv6, o)
	case semantic.FwdMPLSEntries:
		touched, _ = setUintInPlace(&ns.mpls, o)
	case semantic.FwdNextHopEntries, semantic.FwdNextHopGroupEntries, semantic.FwdFIBAnomalies:
		if ns.byProto == nil {
			if o.Delete {
				return false, false
			}
			ns.byProto = map[string]*fwdProtoStats{}
		}
		ps := ns.byProto[proto]
		if ps == nil {
			if o.Delete {
				return false, false
			}
			ps = &fwdProtoStats{}
			ns.byProto[proto] = ps
		}
		switch o.Field {
		case semantic.FwdNextHopEntries:
			touched, _ = setUintInPlace(&ps.nextHops, o)
		case semantic.FwdNextHopGroupEntries:
			touched, _ = setUintInPlace(&ps.nextHopGroups, o)
		case semantic.FwdFIBAnomalies:
			touched, journalDirty = setUintInPlace(&ps.fibAnomalies, o)
		}
		if touched {
			if o.Delete && !ps.hasData() {
				delete(ns.byProto, proto)
			} else if o.RecvTS.After(ps.lastUpdate) {
				ps.lastUpdate = o.RecvTS
			}
		}
	}
	if touched {
		if o.Delete && !ns.hasData() {
			delete(r.nodes, node)
		} else if o.RecvTS.After(ns.lastUpdate) {
			ns.lastUpdate = o.RecvTS
		}
	}
	return touched, journalDirty
}

func (fs *forwardingStore) applyEOSForwardingObs(o semantic.Observation) (touched, journalDirty bool) {
	switch o.Field {
	case semantic.FwdIntfVRFEntity:
		if !o.Delete || o.Interface == "" {
			return false, false
		}
		if deleteMapKey(fs.eosIntfVRF, o.Interface) {
			fs.rebuildEOSVRFMap()
			return true, false
		}
		return false, false
	case semantic.FwdIntfVRFName, semantic.FwdIntfVRFID:
		if o.Interface == "" {
			return false, false
		}
		if o.Delete {
			r := fs.eosIntfVRF[o.Interface]
			if r == nil {
				return false, false
			}
			if o.Field == semantic.FwdIntfVRFName {
				r.vrfName = ""
			} else {
				r.vrfID = 0
				r.hasID = false
			}
			if r.vrfName == "" && !r.hasID {
				delete(fs.eosIntfVRF, o.Interface)
			}
			fs.rebuildEOSVRFMap()
			return true, false
		}
		if fs.eosIntfVRF == nil {
			fs.eosIntfVRF = map[string]*eosIntfVRFRecord{}
		}
		r := fs.eosIntfVRF[o.Interface]
		if r == nil {
			r = &eosIntfVRFRecord{}
			fs.eosIntfVRF[o.Interface] = r
		}
		prevName, prevID, prevHasID := r.vrfName, r.vrfID, r.hasID
		if o.Field == semantic.FwdIntfVRFName {
			r.vrfName = o.Str
		} else {
			r.vrfID = o.Uint
			r.hasID = true
		}
		if o.RecvTS.After(r.lastUpdate) {
			r.lastUpdate = o.RecvTS
		}
		if prevName != r.vrfName || prevID != r.vrfID || prevHasID != r.hasID {
			if prevHasID && prevName != "" && (prevID != r.vrfID || prevName != r.vrfName) {
				fs.rebuildEOSVRFMap()
			} else if r.vrfName != "" && r.hasID {
				if fs.eosIDToVRF == nil {
					fs.eosIDToVRF = map[uint64]string{}
				}
				fs.eosIDToVRF[r.vrfID] = r.vrfName
			}
		}
		return true, false
	case semantic.FwdEOSRouteBucket:
		vrfID, err := strconv.ParseUint(o.Interface, 10, 64)
		if err != nil {
			return false, false
		}
		if o.Delete {
			rs := fs.eosVRFSummaries[vrfID]
			if rs == nil {
				return false, false
			}
			if o.Extra == nil {
				delete(fs.eosVRFSummaries, vrfID)
				return true, true
			}
			var buckets map[string]eosBucketEntry
			var sum *uint64
			switch o.Extra.AFI {
			case "ipv4":
				buckets, sum = rs.v4Buckets, &rs.v4Sum
			case "ipv6":
				buckets, sum = rs.v6Buckets, &rs.v6Sum
			default:
				return false, false
			}
			if len(buckets) == 0 {
				return false, false
			}
			var removed bool
			if strings.HasSuffix(o.Extra.Key, "|") {
				for k, b := range buckets {
					if strings.HasPrefix(k, o.Extra.Key) {
						*sum -= b.count
						delete(buckets, k)
						removed = true
					}
				}
			} else if b, ok := buckets[o.Extra.Key]; ok {
				*sum -= b.count
				delete(buckets, o.Extra.Key)
				removed = true
			}
			if removed && o.RecvTS.After(rs.lastUpdate) {
				rs.lastUpdate = o.RecvTS
			}
			return removed, false
		}
		if o.Extra == nil {
			return false, false
		}
		if fs.eosVRFSummaries == nil {
			fs.eosVRFSummaries = map[uint64]*eosVRFRouteSummary{}
		}
		rs := fs.eosVRFSummaries[vrfID]
		if rs == nil {
			rs = &eosVRFRouteSummary{}
			fs.eosVRFSummaries[vrfID] = rs
		}
		if o.RecvTS.After(rs.lastUpdate) {
			rs.lastUpdate = o.RecvTS
		}
		var (
			hasAFI   *bool
			afiTS    *time.Time
			bucketsP *map[string]eosBucketEntry
			sum      *uint64
		)
		switch o.Extra.AFI {
		case "ipv4":
			hasAFI, afiTS, bucketsP, sum = &rs.hasV4, &rs.v4LastUpdate, &rs.v4Buckets, &rs.v4Sum
		case "ipv6":
			hasAFI, afiTS, bucketsP, sum = &rs.hasV6, &rs.v6LastUpdate, &rs.v6Buckets, &rs.v6Sum
		default:
			return false, false
		}
		*hasAFI = true
		if o.RecvTS.After(*afiTS) {
			*afiTS = o.RecvTS
		}
		if isEOSInternalRouteType(o.Extra.Key) {
			return true, false
		}
		if *bucketsP == nil {
			*bucketsP = map[string]eosBucketEntry{}
		}
		old := (*bucketsP)[o.Extra.Key].count
		(*bucketsP)[o.Extra.Key] = eosBucketEntry{count: o.Uint, lastUpdate: o.RecvTS}
		*sum = *sum - old + o.Uint
		return true, false
	}
	return false, false
}

func (fs *forwardingStore) Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event {
	removedVRF := pruneBefore(fs.instances, since, func(r *fwdInstanceRecord) time.Time { return r.lastUpdate })
	if pruneBefore(fs.eosIntfVRF, since, func(r *eosIntfVRFRecord) time.Time { return r.lastUpdate }) {
		fs.rebuildEOSVRFMap()
		removedVRF = true
	}
	if pruneBefore(fs.eosVRFSummaries, since, func(r *eosVRFRouteSummary) time.Time { return r.lastUpdate }) {
		removedVRF = true
	}
	for _, rs := range fs.eosVRFSummaries {
		for k, b := range rs.v4Buckets {
			if b.lastUpdate.Before(since) {
				rs.v4Sum -= b.count
				delete(rs.v4Buckets, k)
				removedVRF = true
			}
		}
		for k, b := range rs.v6Buckets {
			if b.lastUpdate.Before(since) {
				rs.v6Sum -= b.count
				delete(rs.v6Buckets, k)
				removedVRF = true
			}
		}
		if rs.hasV4 && rs.v4LastUpdate.Before(since) {
			rs.hasV4 = false
			rs.v4Sum = 0
			removedVRF = true
		}
		if rs.hasV6 && rs.v6LastUpdate.Before(since) {
			rs.hasV6 = false
			rs.v6Sum = 0
			removedVRF = true
		}
	}
	var removedChild, removedAnom bool
	for _, r := range fs.instances {
		for node, ns := range r.nodes {
			if ns.lastUpdate.Before(since) {
				for _, ps := range ns.byProto {
					if ps.fibAnomalies != nil {
						removedAnom = true
					}
				}
				delete(r.nodes, node)
				removedChild = true
			}
		}
		for _, ns := range r.nodes {
			for proto, ps := range ns.byProto {
				if ps.lastUpdate.Before(since) {
					if ps.fibAnomalies != nil {
						removedAnom = true
					}
					delete(ns.byProto, proto)
					removedChild = true
				}
			}
		}
	}
	pending := fs.pendingEvent
	fs.pendingEvent = false
	if ctx == nil || !ctx.hasSink {
		return nil
	}
	wantsFull := fs.store.wantsFullSnapshot(semantic.DomainForwarding)
	if !pending && !removedVRF && !removedAnom && (!wantsFull || !removedChild) {
		return nil
	}
	snap := fs.snapshot(dev)
	return []Event{{Kind: ForwardingUpdate, Device: dev.Name, At: now, Forwarding: &snap}}
}

func (fs *forwardingStore) Tick(_ *device, _ time.Time) []Event { return nil }

func (fs *forwardingStore) snapshot(dev *device) DeviceForwarding {
	st := Unknown
	if dom := dev.domains[semantic.DomainForwarding]; dom != nil {
		st = dom.state
	}
	out := DeviceForwarding{
		Device:         dev.Name,
		Instances:      make([]NetworkInstanceForwarding, 0, len(fs.instances)+len(fs.eosVRFSummaries)),
		TelemetryState: st,
	}
	var (
		totV4, totV6, totMPLS, totNH, totAnom uint64
		hasV4, hasV6, hasMPLS, hasNH, hasAnom bool
		hasSynced                             bool
		allSynced                             = true
	)
	var idxByName map[string]int
	if len(fs.eosVRFSummaries) > 0 {
		idxByName = make(map[string]int, len(fs.instances)+len(fs.eosVRFSummaries))
	}
	for _, r := range fs.instances {
		inst := r.snapshot()
		if idxByName != nil {
			idxByName[inst.Name] = len(out.Instances)
		}
		out.Instances = append(out.Instances, inst)
		if inst.LastUpdate.After(out.LastUpdate) {
			out.LastUpdate = inst.LastUpdate
		}
		if inst.IPv4UnicastEntries != nil {
			totV4 += *inst.IPv4UnicastEntries
			hasV4 = true
		}
		if inst.IPv6UnicastEntries != nil {
			totV6 += *inst.IPv6UnicastEntries
			hasV6 = true
		}
		if inst.MPLSEntries != nil {
			totMPLS += *inst.MPLSEntries
			hasMPLS = true
		}
		if inst.NextHopEntries != nil {
			totNH += *inst.NextHopEntries
			hasNH = true
		}
		if inst.FIBAnomalies != nil {
			totAnom += *inst.FIBAnomalies
			hasAnom = true
		}
		if inst.AFTStateSynced != nil {
			hasSynced = true
			if !*inst.AFTStateSynced {
				allSynced = false
			}
		}
	}
	if len(fs.eosVRFSummaries) > 0 {
		for vrfID, rs := range fs.eosVRFSummaries {
			name := fs.resolveEOSVRFName(vrfID)
			if name == "" {
				continue
			}
			if name == "default" {
				if _, hasUpper := idxByName["DEFAULT"]; hasUpper {
					if _, hasLower := idxByName["default"]; !hasLower {
						name = "DEFAULT"
					}
				}
			}
			if idx, ok := idxByName[name]; ok {
				inst := &out.Instances[idx]
				if rs.hasV4 && inst.IPv4UnicastEntries == nil {
					inst.IPv4UnicastEntries = uintPtr(rs.v4Sum)
					totV4 += rs.v4Sum
					hasV4 = true
				}
				if rs.hasV6 && inst.IPv6UnicastEntries == nil {
					inst.IPv6UnicastEntries = uintPtr(rs.v6Sum)
					totV6 += rs.v6Sum
					hasV6 = true
				}
				if rs.lastUpdate.After(inst.LastUpdate) {
					inst.LastUpdate = rs.lastUpdate
				}
				if rs.lastUpdate.After(out.LastUpdate) {
					out.LastUpdate = rs.lastUpdate
				}
				continue
			}
			inst := NetworkInstanceForwarding{
				Name:       name,
				LastUpdate: rs.lastUpdate,
			}
			if rs.hasV4 {
				inst.IPv4UnicastEntries = uintPtr(rs.v4Sum)
				totV4 += rs.v4Sum
				hasV4 = true
			}
			if rs.hasV6 {
				inst.IPv6UnicastEntries = uintPtr(rs.v6Sum)
				totV6 += rs.v6Sum
				hasV6 = true
			}
			idxByName[name] = len(out.Instances)
			out.Instances = append(out.Instances, inst)
			if rs.lastUpdate.After(out.LastUpdate) {
				out.LastUpdate = rs.lastUpdate
			}
		}
	}
	sort.Slice(out.Instances, func(i, j int) bool { return out.Instances[i].Name < out.Instances[j].Name })
	out.VRFCount = len(out.Instances)
	if hasV4 {
		out.TotalIPv4Entries = uintPtr(totV4)
	}
	if hasV6 {
		out.TotalIPv6Entries = uintPtr(totV6)
	}
	if hasMPLS {
		out.TotalMPLSEntries = uintPtr(totMPLS)
	}
	if hasNH {
		out.TotalNextHops = uintPtr(totNH)
	}
	if hasSynced {
		out.AllSynced = boolPtr(allSynced)
	}
	if hasAnom {
		out.FIBAnomalies = uintPtr(totAnom)
	}
	return out
}

// HasData reports whether DeviceForwarding holds any VRF/network-instance telemetry.
func (f DeviceForwarding) HasData() bool {
	return len(f.Instances) > 0
}

// Forwarding returns a deep-copied snapshot of one device's forwarding telemetry.
// Returns false when the device does not exist or does not have DomainForwarding enabled.
func (s *Store) Forwarding(deviceName string) (DeviceForwarding, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return DeviceForwarding{}, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return DeviceForwarding{}, false
	}
	fs := domainStoreOf[*forwardingStore](dev, semantic.DomainForwarding)
	if fs == nil {
		return DeviceForwarding{}, false
	}
	return fs.snapshot(dev), true
}

// AllForwarding returns forwarding telemetry sorted by device name for every
// device that has DomainForwarding enabled and reported data.
func (s *Store) AllForwarding() []DeviceForwarding {
	devs := s.sortedDevices()
	out := make([]DeviceForwarding, 0, len(devs))
	for _, dev := range devs {
		dev.mu.RLock()
		if !dev.removed {
			if fs := domainStoreOf[*forwardingStore](dev, semantic.DomainForwarding); fs != nil && fs.hasData() {
				out = append(out, fs.snapshot(dev))
			}
		}
		dev.mu.RUnlock()
	}
	return out
}
