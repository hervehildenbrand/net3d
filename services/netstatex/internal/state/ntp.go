package state

import (
	"math"
	"sort"
	"strings"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

type ntpSysRecord struct {
	enabled       *bool
	authEnabled   *bool
	authMismatch  *uint64
	systemPeer    string
	hasSystemPeer bool
	lastUpdate    time.Time
}

func (s *ntpSysRecord) hasData() bool {
	return s.enabled != nil || s.authEnabled != nil || s.authMismatch != nil || s.hasSystemPeer || s.systemPeer != ""
}

type ntpServerRecord struct {
	key             string
	address         string
	port            *uint64
	version         *uint64
	associationType string
	iburst          *bool
	prefer          *bool
	networkInstance string
	stratum         *uint64
	pollInterval    *uint64
	rootDelay       *float64
	rootDispersion  *float64
	offset          *float64
	isSysPeer       *bool
	reachability    *uint64
	peerStatus      string
	lastUpdate      time.Time
}

func (r *ntpServerRecord) hasData() bool {
	return r.address != "" || r.port != nil || r.version != nil || r.associationType != "" ||
		r.iburst != nil || r.prefer != nil || r.networkInstance != "" || r.stratum != nil ||
		r.pollInterval != nil || r.rootDelay != nil || r.rootDispersion != nil || r.offset != nil ||
		r.isSysPeer != nil || r.reachability != nil || r.peerStatus != ""
}

type ntpNodeRecord struct {
	node              string
	enabled           *bool
	synced            *bool
	sysStratum        *uint64
	sysOffset         *float64
	sysRootDelay      *float64
	sysRootDispersion *float64
	statusLastUpdate  time.Time
	peers             map[string]*ntpServerRecord
	lastUpdate        time.Time
}

func (n *ntpNodeRecord) hasStatusData() bool {
	return n.enabled != nil || n.synced != nil || n.sysStratum != nil ||
		n.sysOffset != nil || n.sysRootDelay != nil || n.sysRootDispersion != nil
}

func (n *ntpNodeRecord) clearStatus() {
	n.enabled = nil
	n.synced = nil
	n.sysStratum = nil
	n.sysOffset = nil
	n.sysRootDelay = nil
	n.sysRootDispersion = nil
	n.statusLastUpdate = time.Time{}
}

func (n *ntpNodeRecord) hasData() bool {
	return n.hasStatusData() || len(n.peers) > 0
}

type ntpStore struct {
	store        *Store
	sys          ntpSysRecord
	servers      map[string]*ntpServerRecord
	nodes        map[string]*ntpNodeRecord
	pendingEvent bool
}

func ntpBoolChanged(dst **bool, o semantic.Observation) (bool, bool) {
	if o.Delete {
		if *dst == nil {
			return false, false
		}
		*dst = nil
		return true, true
	}
	if *dst != nil && **dst == o.Bool {
		return true, false
	}
	*dst = boolPtr(o.Bool)
	return true, true
}

func ntpUintChanged(dst **uint64, o semantic.Observation) (bool, bool) {
	if o.Delete {
		if *dst == nil {
			return false, false
		}
		*dst = nil
		return true, true
	}
	if *dst != nil && **dst == o.Uint {
		return true, false
	}
	*dst = uintPtr(o.Uint)
	return true, true
}

func setBoolObs(dst **bool, o semantic.Observation) bool {
	if o.Delete {
		if *dst == nil {
			return false
		}
		*dst = nil
		return true
	}
	*dst = boolPtr(o.Bool)
	return true
}

func setFloatObs(dst **float64, o semantic.Observation) bool {
	if o.Delete {
		if *dst == nil {
			return false
		}
		*dst = nil
		return true
	}
	if math.IsNaN(o.Float) || math.IsInf(o.Float, 0) {
		return false
	}
	*dst = floatPtr(o.Float)
	return true
}

func (ns *ntpStore) hasData() bool {
	return ns.sys.hasData() || len(ns.servers) > 0 || len(ns.nodes) > 0
}

func (ns *ntpStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	hadData := ns.hasData()
	var touched, journalDirty bool
	var latestTS time.Time
	for _, o := range batch {
		if touchedObs, changedObs := ns.applyObs(o); touchedObs {
			touched = true
			if o.RecvTS.After(latestTS) {
				latestTS = o.RecvTS
			}
			if changedObs {
				journalDirty = true
			}
		}
	}
	if !ctx.hasSink || !touched {
		return
	}
	wantsFull := ns.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainNTP)
	if !wantsFull && !journalDirty {
		return
	}
	dom := dev.domains[semantic.DomainNTP]
	if dom != nil && dom.connected && !dom.synced {
		ns.pendingEvent = true
		return
	}
	snap := ns.snapshot(dev)
	if snap.HasData() || hadData {
		at := latestTS
		if snap.LastUpdate.After(at) {
			at = snap.LastUpdate
		}
		ctx.events = append(ctx.events, Event{Kind: NTPUpdate, Device: dev.Name, At: at, NTP: &snap})
	}
}

func (ns *ntpStore) TickInterval(dev *device) time.Duration {
	return max(30*time.Second, dev.NTPInterval/2)
}

func (ns *ntpStore) Tick(dev *device, now time.Time) []Event {
	if dev.NTPInterval <= 0 {
		return nil
	}
	dom := dev.domains[semantic.DomainNTP]
	if dom == nil || !dom.connected || !dom.synced || dom.state != Live || dom.lastRecv.IsZero() {
		return nil
	}
	ref := dom.lastRecv
	ttl := 3 * dev.NTPInterval
	var removed bool
	for k, r := range ns.servers {
		if ref.Sub(r.lastUpdate) > ttl {
			delete(ns.servers, k)
			removed = true
		}
	}
	for k, n := range ns.nodes {
		for pk, r := range n.peers {
			if ref.Sub(r.lastUpdate) > ttl {
				delete(n.peers, pk)
				removed = true
			}
		}
		if !n.hasData() {
			delete(ns.nodes, k)
			removed = true
		}
	}
	if !removed || ns.store == nil || ns.store.sink == nil {
		return nil
	}
	snap := ns.snapshot(dev)
	return []Event{{Kind: NTPUpdate, Device: dev.Name, At: now, NTP: &snap}}
}

func (ns *ntpStore) applyObs(o semantic.Observation) (bool, bool) {
	if o.Delete && (o.Field == "" || o.Field == semantic.NTPSysEntity || o.Field == semantic.NTPServersEntity) {
		touched := ns.applyEntityDelete(o)
		return touched, touched
	}
	node := o.Scope().Key
	if node != "" {
		return ns.applyNodeObs(node, o)
	}
	if o.NeighborKey != "" {
		return applyServerMapObs(&ns.servers, o.NeighborKey, o)
	}
	return ns.applySysObs(o)
}

func (ns *ntpStore) applyEntityDelete(o semantic.Observation) bool {
	node := o.Scope().Key
	switch o.Field {
	case semantic.NTPSysEntity:
		if node != "" {
			n := ns.nodes[node]
			if n == nil || !n.hasStatusData() {
				return false
			}
			n.clearStatus()
			if !n.hasData() {
				delete(ns.nodes, node)
			}
			return true
		}
		if !ns.sys.hasData() {
			return false
		}
		ns.sys = ntpSysRecord{}
		return true
	case semantic.NTPServersEntity:
		if node != "" {
			n := ns.nodes[node]
			if n == nil || len(n.peers) == 0 {
				return false
			}
			n.peers = nil
			if !n.hasData() {
				delete(ns.nodes, node)
			}
			return true
		}
		if len(ns.servers) == 0 {
			return false
		}
		ns.servers = nil
		return true
	case "":
		switch {
		case o.NeighborKey != "" && node != "":
			n := ns.nodes[node]
			if n == nil {
				return false
			}
			if !deleteMapKey(n.peers, o.NeighborKey) {
				return false
			}
			if !n.hasData() {
				delete(ns.nodes, node)
			}
			return true
		case o.NeighborKey != "":
			return deleteMapKey(ns.servers, o.NeighborKey)
		case node != "":
			return deleteMapKey(ns.nodes, node)
		default:
			if !ns.hasData() {
				return false
			}
			ns.sys = ntpSysRecord{}
			ns.servers = nil
			ns.nodes = nil
			return true
		}
	default:
		return false
	}
}

func (ns *ntpStore) applySysObs(o semantic.Observation) (bool, bool) {
	had := ns.sys.hasData()
	if o.Delete && !had {
		return false, false
	}
	var journalChanged bool
	switch o.Field {
	case semantic.NTPEnabled:
		touched, changed := ntpBoolChanged(&ns.sys.enabled, o)
		if !touched {
			return false, false
		}
		journalChanged = changed
	case semantic.NTPAuthEnabled:
		if !setBoolObs(&ns.sys.authEnabled, o) {
			return false, false
		}
		journalChanged = o.Delete
	case semantic.NTPAuthMismatch:
		if !setUintObs(&ns.sys.authMismatch, o) {
			return false, false
		}
		journalChanged = o.Delete
	case semantic.NTPSystemPeer:
		if o.Delete {
			if !ns.sys.hasSystemPeer {
				return false, false
			}
			ns.sys.hasSystemPeer = false
			ns.sys.systemPeer = ""
			journalChanged = true
		} else {
			v := strings.TrimSpace(o.Str)
			journalChanged = !ns.sys.hasSystemPeer || ns.sys.systemPeer != v
			ns.sys.hasSystemPeer = true
			ns.sys.systemPeer = v
		}
	default:
		return false, false
	}
	if o.RecvTS.After(ns.sys.lastUpdate) {
		ns.sys.lastUpdate = o.RecvTS
	}
	if !ns.sys.hasData() {
		ns.sys = ntpSysRecord{}
		return had, had && journalChanged
	}
	return true, journalChanged
}

func applyServerMapObs(m *map[string]*ntpServerRecord, key string, o semantic.Observation) (bool, bool) {
	srv := (*m)[key]
	if srv == nil {
		if o.Delete {
			return false, false
		}
		candidate := &ntpServerRecord{key: key}
		touched, changed := applyServerLeaf(candidate, o)
		if !touched || !candidate.hasData() {
			return false, false
		}
		if *m == nil {
			*m = map[string]*ntpServerRecord{}
		}
		candidate.lastUpdate = o.RecvTS
		(*m)[key] = candidate
		return true, changed
	}
	touched, changed := applyServerLeaf(srv, o)
	if !touched {
		return false, false
	}
	if o.RecvTS.After(srv.lastUpdate) {
		srv.lastUpdate = o.RecvTS
	}
	if !srv.hasData() {
		delete(*m, key)
	}
	return true, changed
}

func applyServerLeaf(srv *ntpServerRecord, o semantic.Observation) (bool, bool) {
	switch o.Field {
	case semantic.NTPServerAddress:
		if o.Delete {
			if srv.address == "" {
				return false, false
			}
			srv.address = ""
			return true, true
		}
		v := strings.TrimSpace(o.Str)
		changed := srv.address != v
		srv.address = v
		return true, changed
	case semantic.NTPPort:
		t := setUintObs(&srv.port, o)
		return t, t && o.Delete
	case semantic.NTPVersion:
		t := setUintObs(&srv.version, o)
		return t, t && o.Delete
	case semantic.NTPAssociationType:
		t := setStrObs(&srv.associationType, o)
		return t, t && o.Delete
	case semantic.NTPIburst:
		t := setBoolObs(&srv.iburst, o)
		return t, t && o.Delete
	case semantic.NTPPrefer:
		return ntpBoolChanged(&srv.prefer, o)
	case semantic.NTPNetworkInstance:
		t := setStrObs(&srv.networkInstance, o)
		return t, t && o.Delete
	case semantic.NTPStratum:
		return ntpUintChanged(&srv.stratum, o)
	case semantic.NTPPollInterval:
		t := setUintObs(&srv.pollInterval, o)
		return t, t && o.Delete
	case semantic.NTPRootDelay:
		t := setFloatObs(&srv.rootDelay, o)
		return t, t && o.Delete
	case semantic.NTPRootDispersion:
		t := setFloatObs(&srv.rootDispersion, o)
		return t, t && o.Delete
	case semantic.NTPOffset:
		t := setFloatObs(&srv.offset, o)
		return t, t && o.Delete
	case semantic.NTPIsSysPeer:
		return ntpBoolChanged(&srv.isSysPeer, o)
	case semantic.NTPReachability:
		t := setUintObs(&srv.reachability, o)
		return t, t && o.Delete
	case semantic.NTPPeerStatus:
		t := setStrObs(&srv.peerStatus, o)
		return t, t && o.Delete
	default:
		return false, false
	}
}

func (ns *ntpStore) applyNodeObs(node string, o semantic.Observation) (bool, bool) {
	n := ns.nodes[node]
	if n == nil {
		if o.Delete {
			return false, false
		}
		n = &ntpNodeRecord{node: node}
	}
	var ok, changed bool
	if o.NeighborKey != "" {
		ok, changed = applyServerMapObs(&n.peers, o.NeighborKey, o)
	} else if ok, changed = applyNodeStatusLeaf(n, o); ok && o.RecvTS.After(n.statusLastUpdate) {
		n.statusLastUpdate = o.RecvTS
	}
	if !ok {
		return false, false
	}
	if o.RecvTS.After(n.lastUpdate) {
		n.lastUpdate = o.RecvTS
	}
	if !n.hasData() {
		delete(ns.nodes, node)
		return true, changed
	}
	if ns.nodes == nil {
		ns.nodes = map[string]*ntpNodeRecord{}
	}
	ns.nodes[node] = n
	return true, changed
}

func applyNodeStatusLeaf(n *ntpNodeRecord, o semantic.Observation) (bool, bool) {
	switch o.Field {
	case semantic.NTPEnabled:
		return ntpBoolChanged(&n.enabled, o)
	case semantic.NTPSynced:
		return ntpBoolChanged(&n.synced, o)
	case semantic.NTPSysStratum:
		t := setUintObs(&n.sysStratum, o)
		return t, t && o.Delete
	case semantic.NTPSysOffset:
		t := setFloatObs(&n.sysOffset, o)
		return t, t && o.Delete
	case semantic.NTPSysRootDelay:
		t := setFloatObs(&n.sysRootDelay, o)
		return t, t && o.Delete
	case semantic.NTPSysRootDispersion:
		t := setFloatObs(&n.sysRootDispersion, o)
		return t, t && o.Delete
	default:
		return false, false
	}
}

func nodeBetter(a, b *ntpNodeRecord) bool {
	if b == nil {
		return true
	}
	// Prefer NTP-enabled nodes, then RP/RSP nodes, so a linecard reporting
	// internal DLRSC chassis sync (enabled=false, synced=true) never masks the RP.
	aEn := a.enabled != nil && *a.enabled
	bEn := b.enabled != nil && *b.enabled
	if aEn != bEn {
		return aEn
	}
	aRP := isRPNode(a.node)
	bRP := isRPNode(b.node)
	if aRP != bRP {
		return aRP
	}
	aSync := a.synced != nil && *a.synced
	bSync := b.synced != nil && *b.synced
	if aSync != bSync {
		return aSync
	}
	return a.node < b.node
}

func serverBetter(a, b *NTPServerState) bool {
	if b == nil {
		return true
	}
	if *a.Stratum != *b.Stratum {
		return *a.Stratum < *b.Stratum
	}
	aPref := a.Prefer != nil && *a.Prefer
	bPref := b.Prefer != nil && *b.Prefer
	if aPref != bPref {
		return aPref
	}
	return a.Address < b.Address
}

func deriveServerReachable(srv NTPServerState, systemPeer string) *bool {
	if srv.Reachability != nil {
		return boolPtr(*srv.Reachability > 0)
	}
	if srv.Stratum != nil {
		return boolPtr(*srv.Stratum >= 1 && *srv.Stratum < 16)
	}
	if systemPeer != "" && srv.Address == systemPeer {
		return boolPtr(true)
	}
	return nil
}

func cloneServerRecord(r *ntpServerRecord) NTPServerState {
	addr := r.address
	if addr == "" {
		addr = r.key
	}
	return NTPServerState{
		Address:               addr,
		Port:                  cloneUintPtr(r.port),
		Version:               cloneUintPtr(r.version),
		AssociationType:       r.associationType,
		Iburst:                cloneBoolPtr(r.iburst),
		Prefer:                cloneBoolPtr(r.prefer),
		NetworkInstance:       r.networkInstance,
		Stratum:               cloneUintPtr(r.stratum),
		PollInterval:          cloneUintPtr(r.pollInterval),
		RootDelaySeconds:      cloneFloatPtr(r.rootDelay),
		RootDispersionSeconds: cloneFloatPtr(r.rootDispersion),
		OffsetSeconds:         cloneFloatPtr(r.offset),
		IsSysPeer:             cloneBoolPtr(r.isSysPeer),
		Reachability:          cloneUintPtr(r.reachability),
		PeerStatus:            r.peerStatus,
		LastUpdate:            r.lastUpdate,
	}
}

func buildServerList(src map[string]*ntpServerRecord) ([]NTPServerState, time.Time) {
	out := make([]NTPServerState, 0, len(src))
	var latest time.Time
	for _, r := range src {
		if r.lastUpdate.After(latest) {
			latest = r.lastUpdate
		}
		out = append(out, cloneServerRecord(r))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Address < out[j].Address })
	return out, latest
}

func (ns *ntpStore) snapshot(dev *device) DeviceNTP {
	domState := Unknown
	if dom := dev.domains[semantic.DomainNTP]; dom != nil {
		domState = dom.state
	}
	out := DeviceNTP{
		Device:         dev.Name,
		Enabled:        cloneBoolPtr(ns.sys.enabled),
		AuthEnabled:    cloneBoolPtr(ns.sys.authEnabled),
		AuthMismatch:   cloneUintPtr(ns.sys.authMismatch),
		TelemetryState: domState,
		LastUpdate:     ns.sys.lastUpdate,
	}

	var chosen *ntpNodeRecord
	for _, n := range ns.nodes {
		if n.lastUpdate.After(out.LastUpdate) {
			out.LastUpdate = n.lastUpdate
		}
		if nodeBetter(n, chosen) {
			chosen = n
		}
	}

	if chosen != nil {
		out.ActiveNode = chosen.node
		if chosen.enabled != nil {
			out.Enabled = cloneBoolPtr(chosen.enabled)
		}
		out.Synchronized = cloneBoolPtr(chosen.synced)
		out.Stratum = cloneUintPtr(chosen.sysStratum)
		out.OffsetSeconds = cloneFloatPtr(chosen.sysOffset)
		out.RootDelaySeconds = cloneFloatPtr(chosen.sysRootDelay)
		out.RootDispersionSeconds = cloneFloatPtr(chosen.sysRootDispersion)
		out.Servers, _ = buildServerList(chosen.peers)
		for i := range out.Servers {
			if out.Servers[i].IsSysPeer != nil && *out.Servers[i].IsSysPeer {
				out.SystemPeer = out.Servers[i].Address
				break
			}
		}
	} else {
		var srvLatest time.Time
		out.Servers, srvLatest = buildServerList(ns.servers)
		if srvLatest.After(out.LastUpdate) {
			out.LastUpdate = srvLatest
		}
		if ns.sys.hasSystemPeer {
			out.SystemPeer = ns.sys.systemPeer
			out.Synchronized = boolPtr(ns.sys.systemPeer != "")
			if ns.sys.systemPeer != "" {
				for i := range out.Servers {
					if out.Servers[i].Address == ns.sys.systemPeer {
						out.Stratum = cloneUintPtr(out.Servers[i].Stratum)
						out.OffsetSeconds = cloneFloatPtr(out.Servers[i].OffsetSeconds)
						out.RootDelaySeconds = cloneFloatPtr(out.Servers[i].RootDelaySeconds)
						out.RootDispersionSeconds = cloneFloatPtr(out.Servers[i].RootDispersionSeconds)
						break
					}
				}
			}
		} else {
			var anyStratum bool
			var best *NTPServerState
			for i := range out.Servers {
				s := &out.Servers[i]
				if s.Stratum == nil {
					continue
				}
				anyStratum = true
				if *s.Stratum >= 1 && *s.Stratum < 16 && serverBetter(s, best) {
					best = s
				}
			}
			if best != nil {
				out.Synchronized = boolPtr(true)
				out.SystemPeer = best.Address
				out.Stratum = cloneUintPtr(best.Stratum)
				out.OffsetSeconds = cloneFloatPtr(best.OffsetSeconds)
				out.RootDelaySeconds = cloneFloatPtr(best.RootDelaySeconds)
				out.RootDispersionSeconds = cloneFloatPtr(best.RootDispersionSeconds)
			} else if anyStratum {
				out.Synchronized = boolPtr(false)
			}
		}
	}

	for i := range out.Servers {
		out.Servers[i].Reachable = deriveServerReachable(out.Servers[i], out.SystemPeer)
	}
	return out
}

// HasData reports whether DeviceNTP holds any reported NTP telemetry.
func (n DeviceNTP) HasData() bool {
	return n.Enabled != nil || n.AuthEnabled != nil || n.AuthMismatch != nil ||
		n.Synchronized != nil || n.SystemPeer != "" || n.Stratum != nil ||
		n.OffsetSeconds != nil || n.RootDelaySeconds != nil ||
		n.RootDispersionSeconds != nil || n.ActiveNode != "" || len(n.Servers) > 0
}

func (ns *ntpStore) Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event {
	removed := pruneBefore(ns.servers, since, func(r *ntpServerRecord) time.Time { return r.lastUpdate })
	if ns.sys.hasData() && ns.sys.lastUpdate.Before(since) {
		ns.sys = ntpSysRecord{}
		removed = true
	}
	for k, n := range ns.nodes {
		if pruneBefore(n.peers, since, func(r *ntpServerRecord) time.Time { return r.lastUpdate }) {
			removed = true
		}
		if n.hasStatusData() && n.statusLastUpdate.Before(since) {
			n.clearStatus()
			removed = true
		}
		if !n.hasData() {
			delete(ns.nodes, k)
			removed = true
		}
	}
	pending := ns.pendingEvent
	ns.pendingEvent = false
	if (!removed && !pending) || ctx == nil || !ctx.hasSink {
		return nil
	}
	snap := ns.snapshot(dev)
	return []Event{{Kind: NTPUpdate, Device: dev.Name, At: now, NTP: &snap}}
}

func (s *Store) ntpOf(dev *device) DeviceNTP {
	ns := domainStoreOf[*ntpStore](dev, semantic.DomainNTP)
	if ns == nil {
		return DeviceNTP{
			Device:         dev.Name,
			Servers:        []NTPServerState{},
			TelemetryState: Unknown,
		}
	}
	return ns.snapshot(dev)
}

// NTP returns a deep-copied snapshot of one device's NTP telemetry.
func (s *Store) NTP(deviceName string) (DeviceNTP, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return DeviceNTP{}, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return DeviceNTP{}, false
	}
	return s.ntpOf(dev), true
}

// AllNTP returns NTP telemetry sorted by device name for every device that has
// reported NTP state or servers.
func (s *Store) AllNTP() []DeviceNTP {
	devs := s.sortedDevices()
	out := make([]DeviceNTP, 0, len(devs))
	for _, dev := range devs {
		dev.mu.RLock()
		if !dev.removed {
			ntp := s.ntpOf(dev)
			if ntp.HasData() {
				out = append(out, ntp)
			}
		}
		dev.mu.RUnlock()
	}
	return out
}
