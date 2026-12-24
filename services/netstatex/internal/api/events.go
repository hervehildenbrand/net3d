package api

import (
	"maps"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

// Journal is a bounded, in-memory log of state transitions: interfaces
// appearing, changing oper, admin or telemetry state, or being removed; LLDP
// neighbours appearing, changing or disappearing; transceivers appearing or
// being removed; IS-IS adjacencies appearing, changing adjacency state, or
// disappearing; device telemetry domains changing state, or devices being
// removed. Counter and optical-power samples never enter it.
// It lets a poller ask "what changed since sequence N" instead of holding a
// WebSocket open. It is not a history: when full, the oldest entry goes, and a
// reader that asks for what was dropped is told there is a gap.
//
// Per-device deduplication state lives in journalDev behind its own mutex so
// steady-state counter samples never contend on the ring lock j.mu. Lock order:
// devsMu (released before journalDev.mu) < journalDev.mu < j.mu.
type Journal struct {
	mu   sync.RWMutex
	ring []Entry
	head int    // index of the oldest entry once the ring is full
	seq  uint64 // sequence of the last entry written

	devsMu sync.RWMutex
	devs   map[string]*journalDev
}

type journalDev struct {
	mu              sync.Mutex
	last            map[string]ifaceLast // interface → last recorded states
	optics          map[string]bool      // component of each transceiver seen present
	doms            map[string]string    // domain → last recorded telemetry state
	facts           factsLast
	bfd             map[string]bfdLast // interface \x1f disc → last recorded state & flap count
	unstable        map[string]bool    // interface \x1f neighbor id of each LLDP neighbour flagged unstable
	hw              hwLast
	hasHW           bool
	hwModules       map[string]hwModuleLast // component name → last recorded module HA state
	ntp             ntpLast
	alarms          map[string]alarmLast  // alarm ID → last recorded state & metadata
	qosPFCWatchdog  map[string]uint64     // interface \x1f priority → last recorded watchdog_detected count
	pipelineErrLast map[string]uint64     // component \x1f reason → last recorded error count
	fwdVRFs         map[string]fwdVRFLast // VRF name → last recorded enabled & aft_state_synced
	fwdAnomLast     uint64
	hasFwdAnom      bool
	evpnEVIs        map[string]string      // EVI name → last recorded oper_state
	evpnESIs        map[string]evpnESILast // ESI → last recorded oper_state, DF & interface
	vxlanVTIs       map[string]string      // VTI name → last recorded oper_state
	vxlanVNIs       map[vxlanVNIKey]string // (VTI, VNI) → last recorded oper_state
	vxlanVTEPs      map[string]struct{}    // remote VTEP IPs currently present
}

type fwdVRFLast struct{ enabled, aftSynced string }
type evpnESILast struct{ operState, df, iface string }
type vxlanVNIKey struct {
	iface string
	vni   uint64
}

type ifaceLast struct{ oper, admin, telemetry, lagDegraded string }
type factsLast struct{ softwareVersion, bootTime, lastConfigChange string }
type bfdLast struct{ sessionState, failureTransitions string }
type hwLast struct{ psuFaults, fanFaults, tempAlarms int }
type hwModuleLast struct{ switchoverReady, redundantRole, equipMismatch string }
type ntpLast struct{ synchronized, systemPeer string }
type alarmLast struct{ state, severity, text, resource, typeID string }

// Entry is one recorded transition.
type Entry struct {
	Seq        uint64    `json:"seq"`
	Timestamp  time.Time `json:"timestamp"`
	Type       string    `json:"type"` // interface, lldp, optic, isis, device
	Device     string    `json:"device"`
	Interface  string    `json:"interface,omitempty"`
	NeighborID string    `json:"neighbor_id,omitempty"`
	Domain     string    `json:"domain,omitempty"`
	Change     string    `json:"change"`          // appeared, changed, disappeared, removed
	Field      string    `json:"field,omitempty"` // oper_state, admin_state, telemetry_state, adjacency_state
	From       string    `json:"from,omitempty"`
	To         string    `json:"to,omitempty"`
}

// Page answers one Since query.
type Page struct {
	Events []Entry `json:"events"`
	Oldest uint64  `json:"oldest"` // oldest sequence still held; 0 when empty
	Newest uint64  `json:"newest"` // last sequence written; 0 when empty
	Gap    bool    `json:"gap"`    // entries after since were evicted, or since predates a restart
}

// WantsFullSnapshot implements state.DomainSnapshotSink. The journal tracks
// only sparse state transitions (PFC watchdog, pipeline errors, VRF/sync/anomaly
// changes) and never requires full-device snapshots on routine counter updates.
func (*Journal) WantsFullSnapshot(semantic.Domain) bool { return false }

// WantsDeviceDomainSnapshot implements state.DeviceDomainSnapshotSink.
func (*Journal) WantsDeviceDomainSnapshot(string, semantic.Domain) bool { return false }

// NewJournal makes a journal holding at most capacity entries.
func NewJournal(capacity int) *Journal {
	return &Journal{ring: make([]Entry, 0, max(capacity, 1)), devs: map[string]*journalDev{}}
}

func (j *Journal) deviceState(dev string) *journalDev {
	j.devsMu.RLock()
	d := j.devs[dev]
	j.devsMu.RUnlock()
	if d != nil {
		return d
	}
	j.devsMu.Lock()
	d = j.devs[dev]
	if d == nil {
		d = &journalDev{
			last:            map[string]ifaceLast{},
			optics:          map[string]bool{},
			doms:            map[string]string{},
			bfd:             map[string]bfdLast{},
			unstable:        map[string]bool{},
			hwModules:       map[string]hwModuleLast{},
			alarms:          map[string]alarmLast{},
			qosPFCWatchdog:  map[string]uint64{},
			pipelineErrLast: map[string]uint64{},
			fwdVRFs:         map[string]fwdVRFLast{},
			evpnEVIs:        map[string]string{},
			evpnESIs:        map[string]evpnESILast{},
			vxlanVTIs:       map[string]string{},
			vxlanVNIs:       map[vxlanVNIKey]string{},
			vxlanVTEPs:      map[string]struct{}{},
		}
		j.devs[dev] = d
	}
	j.devsMu.Unlock()
	return d
}

// Publish implements state.Sink.
func (j *Journal) Publish(ev state.Event) {
	switch ev.Kind {
	case state.InterfaceUpdate:
		d := j.deviceState(ev.Device)
		d.mu.Lock()
		j.iface(d, ev)
		d.mu.Unlock()
	case state.LLDPUpdate:
		if ev.Change != "" {
			d := j.deviceState(ev.Device)
			d.mu.Lock()
			j.lldp(d, ev)
			d.mu.Unlock()
		}
	case state.OpticUpdate:
		d := j.deviceState(ev.Device)
		d.mu.Lock()
		j.optic(d, ev)
		d.mu.Unlock()
	case state.ISISUpdate:
		if ev.Change != "" {
			j.add(Entry{Timestamp: ev.At, Type: "isis", Device: ev.Device, Interface: ev.Adjacency.Interface, NeighborID: ev.Adjacency.SystemID, Change: ev.Change, Field: "adjacency_state", To: ev.Adjacency.State})
		}
	case state.OSPFUpdate:
		if ev.Change != "" {
			j.add(Entry{Timestamp: ev.At, Type: "ospf", Device: ev.Device, Interface: ev.OSPFAdjacency.Interface, NeighborID: ev.OSPFAdjacency.NeighborRouterID, Change: ev.Change, Field: "adjacency_state", To: ev.OSPFAdjacency.State})
		}
	case state.BFDUpdate:
		d := j.deviceState(ev.Device)
		d.mu.Lock()
		j.bfdUpdate(d, ev)
		d.mu.Unlock()
	case state.HardwareUpdate:
		d := j.deviceState(ev.Device)
		d.mu.Lock()
		j.hardwareUpdate(d, ev)
		d.mu.Unlock()
	case state.NTPUpdate:
		d := j.deviceState(ev.Device)
		d.mu.Lock()
		j.ntpUpdate(d, ev)
		d.mu.Unlock()
	case state.QoSUpdate:
		d := j.deviceState(ev.Device)
		d.mu.Lock()
		j.qosUpdate(d, ev)
		d.mu.Unlock()
	case state.PipelineUpdate:
		d := j.deviceState(ev.Device)
		d.mu.Lock()
		j.pipelineUpdate(d, ev)
		d.mu.Unlock()
	case state.ForwardingUpdate:
		d := j.deviceState(ev.Device)
		d.mu.Lock()
		j.forwardingUpdate(d, ev)
		d.mu.Unlock()
	case state.EVPNUpdate:
		d := j.deviceState(ev.Device)
		d.mu.Lock()
		j.evpnUpdate(d, ev)
		d.mu.Unlock()
	case state.VXLANUpdate:
		d := j.deviceState(ev.Device)
		d.mu.Lock()
		j.vxlanUpdate(d, ev)
		d.mu.Unlock()
	case state.AlarmUpdate:
		if ev.Alarm != nil && (ev.Change != "" || ev.Removed) {
			d := j.deviceState(ev.Device)
			d.mu.Lock()
			j.alarmUpdate(d, ev)
			d.mu.Unlock()
		}
	case state.DeviceUpdate:
		j.device(ev)
	}
}

// lldp records a neighbour transition. A neighbour whose attributes start or
// stop flipping (state.LLDPNeighbor.Unstable) says so in field, from and to;
// the flips themselves never reach the journal, the store holds them.
func (j *Journal) lldp(d *journalDev, ev state.Event) {
	n := ev.Neighbor
	e := Entry{Timestamp: ev.At, Type: "lldp", Device: ev.Device, Interface: n.LocalInterface, NeighborID: n.NeighborID, Change: ev.Change}
	key := n.LocalInterface + "\x1f" + n.NeighborID
	switch was := d.unstable[key]; {
	case ev.Change == "disappeared":
		delete(d.unstable, key)
	case was != n.Unstable:
		e.Field, e.From, e.To = "unstable", strconv.FormatBool(was), strconv.FormatBool(n.Unstable)
		if n.Unstable {
			d.unstable[key] = true
		} else {
			delete(d.unstable, key)
		}
	}
	j.add(e)
}

func (j *Journal) hardwareUpdate(d *journalDev, ev state.Event) {
	h := ev.Hardware
	if h == nil {
		return
	}
	now := hwLast{psuFaults: h.PSUFaultCount, fanFaults: h.FanFaultCount, tempAlarms: h.TempAlarmCount}
	prev, known := d.hw, d.hasHW
	d.hw, d.hasHW = now, true
	if known {
		for _, f := range []struct {
			name     string
			from, to int
		}{
			{"psu_fault_count", prev.psuFaults, now.psuFaults},
			{"fan_fault_count", prev.fanFaults, now.fanFaults},
			{"temp_alarm_count", prev.tempAlarms, now.tempAlarms},
		} {
			if f.from != f.to {
				j.add(Entry{Timestamp: ev.At, Type: "hardware", Device: ev.Device, Domain: "hardware", Change: "changed", Field: f.name, From: strconv.Itoa(f.from), To: strconv.Itoa(f.to)})
			}
		}
	}
	j.hardwareModules(d, ev.Device, ev.At, h.Modules)
}

func (j *Journal) alarmUpdate(d *journalDev, ev state.Event) {
	a := ev.Alarm
	if a == nil {
		return
	}
	id := a.ID
	if ev.Removed || ev.Change == "disappeared" || a.State == "CLEARED" {
		delete(d.alarms, id)
		if ev.Change == "disappeared" {
			j.add(Entry{
				Timestamp:  ev.At,
				Type:       "alarm",
				Domain:     "alarms",
				Device:     ev.Device,
				NeighborID: id,
				Change:     "disappeared",
			})
		}
		return
	}
	if ev.Change == "" {
		return
	}
	now := alarmLast{
		state:    a.State,
		severity: a.Severity,
		text:     a.Text,
		resource: a.Resource,
		typeID:   a.TypeID,
	}
	prev, known := d.alarms[id]
	d.alarms[id] = now
	if !known || ev.Change == "appeared" {
		field, to := "severity", a.Severity
		if to == "" {
			field, to = "alarm_state", a.State
		}
		j.add(Entry{
			Timestamp:  ev.At,
			Type:       "alarm",
			Domain:     "alarms",
			Device:     ev.Device,
			NeighborID: id,
			Change:     "appeared",
			Field:      field,
			To:         to,
		})
		return
	}
	for _, f := range []struct{ name, from, to string }{
		{"alarm_state", prev.state, now.state},
		{"severity", prev.severity, now.severity},
		{"text", prev.text, now.text},
		{"resource", prev.resource, now.resource},
		{"type_id", prev.typeID, now.typeID},
	} {
		if f.name == "alarm_state" && f.from == "" {
			continue
		}
		if f.from != f.to {
			j.add(Entry{
				Timestamp:  ev.At,
				Type:       "alarm",
				Domain:     "alarms",
				Device:     ev.Device,
				NeighborID: id,
				Change:     "changed",
				Field:      f.name,
				From:       f.from,
				To:         f.to,
			})
		}
	}
}

func (j *Journal) ntpUpdate(d *journalDev, ev state.Event) {
	n := ev.NTP
	if n == nil {
		return
	}
	if !n.HasData() {
		d.ntp = ntpLast{}
		return
	}
	nowSync := formatBoolPtr(n.Synchronized)
	nowPeer := n.SystemPeer
	pn := d.ntp
	for _, f := range []struct{ name, from, to string }{
		{"synchronized", pn.synchronized, nowSync},
		{"system_peer", pn.systemPeer, nowPeer},
	} {
		if f.from != "" && f.to != "" && f.from != f.to {
			j.add(Entry{Timestamp: ev.At, Type: "ntp", Device: ev.Device, Domain: "ntp", Change: "changed", Field: f.name, From: f.from, To: f.to})
		}
	}
	if nowSync != "" {
		pn.synchronized = nowSync
	}
	if nowPeer != "" {
		pn.systemPeer = nowPeer
	}
	d.ntp = pn
}

func (j *Journal) qosUpdate(d *journalDev, ev state.Event) {
	q := ev.QoS
	if q == nil {
		return
	}
	var seen map[string]struct{}
	if len(d.qosPFCWatchdog) > 0 {
		seen = make(map[string]struct{}, len(q.PFC))
	}
	for _, p := range q.PFC {
		if p.WatchdogDetected == nil {
			continue
		}
		key := p.Interface + "\x1f" + p.Priority
		if seen != nil {
			seen[key] = struct{}{}
		}
		cur := *p.WatchdogDetected
		prev, known := d.qosPFCWatchdog[key]
		d.qosPFCWatchdog[key] = cur
		if known && cur != prev {
			j.add(Entry{
				Timestamp:  ev.At,
				Type:       "qos",
				Domain:     "qos",
				Device:     ev.Device,
				Interface:  p.Interface,
				NeighborID: p.Priority,
				Change:     "changed",
				Field:      "pfc_watchdog_detected",
				From:       strconv.FormatUint(prev, 10),
				To:         strconv.FormatUint(cur, 10),
			})
		}
	}
	if seen != nil && len(d.qosPFCWatchdog) > len(seen) {
		for k := range d.qosPFCWatchdog {
			if _, ok := seen[k]; !ok {
				delete(d.qosPFCWatchdog, k)
			}
		}
	}
}

func (j *Journal) pipelineUpdate(d *journalDev, ev state.Event) {
	p := ev.Pipeline
	if p == nil {
		return
	}
	var seen map[string]struct{}
	if len(d.pipelineErrLast) > 0 {
		seen = make(map[string]struct{})
	}
	for _, comp := range p.Components {
		for _, e := range comp.Errors {
			if e.Count == nil {
				continue
			}
			key := comp.Component + "\x1f" + e.Reason
			if seen != nil {
				seen[key] = struct{}{}
			}
			cur := *e.Count
			prev, known := d.pipelineErrLast[key]
			d.pipelineErrLast[key] = cur
			if known && prev == 0 && cur > 0 {
				j.add(Entry{
					Timestamp:  ev.At,
					Type:       "pipeline",
					Domain:     "pipeline",
					Device:     ev.Device,
					Interface:  comp.Component,
					NeighborID: e.Reason,
					Change:     "changed",
					Field:      "error_count",
					From:       "0",
					To:         strconv.FormatUint(cur, 10),
				})
			}
		}
	}
	if seen != nil && len(d.pipelineErrLast) > len(seen) {
		for k := range d.pipelineErrLast {
			if _, ok := seen[k]; !ok {
				delete(d.pipelineErrLast, k)
			}
		}
	}
}

func (j *Journal) forwardingUpdate(d *journalDev, ev state.Event) {
	f := ev.Forwarding
	if f == nil {
		return
	}
	seen := make(map[string]struct{}, len(f.Instances))
	for _, inst := range f.Instances {
		seen[inst.Name] = struct{}{}
		cur := fwdVRFLast{
			enabled:   formatBoolPtr(inst.Enabled),
			aftSynced: formatBoolPtr(inst.AFTStateSynced),
		}
		prev, known := d.fwdVRFs[inst.Name]
		if !known {
			d.fwdVRFs[inst.Name] = cur
			j.add(Entry{
				Timestamp: ev.At,
				Type:      "forwarding",
				Domain:    "forwarding",
				Device:    ev.Device,
				Interface: inst.Name,
				Change:    "appeared",
			})
			continue
		}
		for _, ch := range []struct{ field, from, to string }{
			{"enabled", prev.enabled, cur.enabled},
			{"aft_state_synced", prev.aftSynced, cur.aftSynced},
		} {
			if ch.from != "" && ch.to != "" && ch.from != ch.to {
				j.add(Entry{
					Timestamp: ev.At,
					Type:      "forwarding",
					Domain:    "forwarding",
					Device:    ev.Device,
					Interface: inst.Name,
					Change:    "changed",
					Field:     ch.field,
					From:      ch.from,
					To:        ch.to,
				})
			}
		}
		if cur.enabled != "" {
			prev.enabled = cur.enabled
		}
		if cur.aftSynced != "" {
			prev.aftSynced = cur.aftSynced
		}
		d.fwdVRFs[inst.Name] = prev
	}
	if len(d.fwdVRFs) > len(seen) {
		removed := make([]string, 0)
		for name := range d.fwdVRFs {
			if _, ok := seen[name]; !ok {
				removed = append(removed, name)
			}
		}
		slices.Sort(removed)
		for _, name := range removed {
			delete(d.fwdVRFs, name)
			j.add(Entry{
				Timestamp: ev.At,
				Type:      "forwarding",
				Domain:    "forwarding",
				Device:    ev.Device,
				Interface: name,
				Change:    "removed",
			})
		}
	}
	if f.FIBAnomalies != nil {
		cur := *f.FIBAnomalies
		if d.hasFwdAnom {
			if (d.fwdAnomLast == 0 && cur > 0) || (d.fwdAnomLast > 0 && cur == 0) {
				j.add(Entry{
					Timestamp: ev.At,
					Type:      "forwarding",
					Domain:    "forwarding",
					Device:    ev.Device,
					Change:    "changed",
					Field:     "fib_anomalies",
					From:      strconv.FormatUint(d.fwdAnomLast, 10),
					To:        strconv.FormatUint(cur, 10),
				})
			}
		}
		d.fwdAnomLast = cur
		d.hasFwdAnom = true
	}
}

func (j *Journal) evpnUpdate(d *journalDev, ev state.Event) {
	e := ev.EVPN
	if e == nil {
		return
	}
	prevEVICount := len(d.evpnEVIs)
	keptEVIs := 0
	for _, inst := range e.Instances {
		if inst.OperState == "" {
			if _, ok := d.evpnEVIs[inst.Name]; ok {
				delete(d.evpnEVIs, inst.Name)
				keptEVIs++
			}
			continue
		}
		prev, known := d.evpnEVIs[inst.Name]
		d.evpnEVIs[inst.Name] = inst.OperState
		if known {
			keptEVIs++
			if prev != "" && prev != inst.OperState {
				j.add(Entry{
					Timestamp: ev.At,
					Type:      "evpn",
					Domain:    "evpn",
					Device:    ev.Device,
					Interface: inst.Name,
					Change:    "changed",
					Field:     "evi_state",
					From:      prev,
					To:        inst.OperState,
				})
			}
		}
	}
	if keptEVIs < prevEVICount {
		seenEVIs := make(map[string]struct{}, len(e.Instances))
		for _, inst := range e.Instances {
			if inst.OperState != "" {
				seenEVIs[inst.Name] = struct{}{}
			}
		}
		for name := range d.evpnEVIs {
			if _, ok := seenEVIs[name]; !ok {
				delete(d.evpnEVIs, name)
			}
		}
	}

	prevESICount := len(d.evpnESIs)
	keptESIs := 0
	for _, esi := range e.ESIs {
		cur := evpnESILast{
			operState: esi.OperState,
			df:        formatBoolPtr(esi.DesignatedForwarder),
			iface:     esi.Interface,
		}
		prev, known := d.evpnESIs[esi.ESI]
		if !known {
			d.evpnESIs[esi.ESI] = cur
			entry := Entry{
				Timestamp:  ev.At,
				Type:       "evpn",
				Domain:     "evpn",
				Device:     ev.Device,
				Interface:  esi.Interface,
				NeighborID: esi.ESI,
				Change:     "appeared",
			}
			if cur.operState != "" {
				entry.Field = "esi_state"
				entry.To = cur.operState
			}
			j.add(entry)
			continue
		}
		keptESIs++
		if prev.operState != "" && cur.operState != "" && prev.operState != cur.operState {
			j.add(Entry{
				Timestamp:  ev.At,
				Type:       "evpn",
				Domain:     "evpn",
				Device:     ev.Device,
				Interface:  cur.iface,
				NeighborID: esi.ESI,
				Change:     "changed",
				Field:      "esi_state",
				From:       prev.operState,
				To:         cur.operState,
			})
		}
		if prev.df != "" && cur.df != "" && prev.df != cur.df {
			j.add(Entry{
				Timestamp:  ev.At,
				Type:       "evpn",
				Domain:     "evpn",
				Device:     ev.Device,
				Interface:  cur.iface,
				NeighborID: esi.ESI,
				Change:     "changed",
				Field:      "esi_df",
				From:       prev.df,
				To:         cur.df,
			})
		}
		if cur != prev {
			d.evpnESIs[esi.ESI] = cur
		}
	}
	if keptESIs < prevESICount {
		var seenESIs map[string]struct{}
		if len(e.ESIs) > 0 {
			seenESIs = make(map[string]struct{}, len(e.ESIs))
			for _, esi := range e.ESIs {
				seenESIs[esi.ESI] = struct{}{}
			}
		}
		removed := make([]string, 0, prevESICount-keptESIs)
		for esi := range d.evpnESIs {
			if _, ok := seenESIs[esi]; !ok {
				removed = append(removed, esi)
			}
		}
		slices.Sort(removed)
		for _, esi := range removed {
			prev := d.evpnESIs[esi]
			delete(d.evpnESIs, esi)
			j.add(Entry{
				Timestamp:  ev.At,
				Type:       "evpn",
				Domain:     "evpn",
				Device:     ev.Device,
				Interface:  prev.iface,
				NeighborID: esi,
				Change:     "removed",
			})
		}
	}
}

func (j *Journal) vxlanUpdate(d *journalDev, ev state.Event) {
	v := ev.VXLAN
	if v == nil {
		return
	}
	prevVTICount := len(d.vxlanVTIs)
	keptVTIs := 0
	prevVNICount := len(d.vxlanVNIs)
	keptVNIs := 0

	for _, tun := range v.Tunnels {
		if tun.OperState == "" {
			if _, ok := d.vxlanVTIs[tun.Interface]; ok {
				delete(d.vxlanVTIs, tun.Interface)
				keptVTIs++
			}
		} else {
			prev, known := d.vxlanVTIs[tun.Interface]
			d.vxlanVTIs[tun.Interface] = tun.OperState
			if known {
				keptVTIs++
				if prev != "" && prev != tun.OperState {
					j.add(Entry{
						Timestamp: ev.At,
						Type:      "vxlan",
						Domain:    "vxlan",
						Device:    ev.Device,
						Interface: tun.Interface,
						Change:    "changed",
						Field:     "vti_state",
						From:      prev,
						To:        tun.OperState,
					})
				}
			}
		}

		for _, vni := range tun.VNIs {
			if vni.OperState == "" {
				if prevVNICount > 0 {
					k := vxlanVNIKey{iface: tun.Interface, vni: vni.VNI}
					if _, ok := d.vxlanVNIs[k]; ok {
						delete(d.vxlanVNIs, k)
						keptVNIs++
					}
				}
				continue
			}
			k := vxlanVNIKey{iface: tun.Interface, vni: vni.VNI}
			prev, known := d.vxlanVNIs[k]
			d.vxlanVNIs[k] = vni.OperState
			if known {
				keptVNIs++
				if prev != "" && prev != vni.OperState {
					j.add(Entry{
						Timestamp:  ev.At,
						Type:       "vxlan",
						Domain:     "vxlan",
						Device:     ev.Device,
						Interface:  tun.Interface,
						NeighborID: strconv.FormatUint(vni.VNI, 10),
						Change:     "changed",
						Field:      "vni_state",
						From:       prev,
						To:         vni.OperState,
					})
				}
			}
		}
	}

	if keptVTIs < prevVTICount {
		seenVTIs := make(map[string]struct{}, len(v.Tunnels))
		for _, tun := range v.Tunnels {
			if tun.OperState != "" {
				seenVTIs[tun.Interface] = struct{}{}
			}
		}
		for iface := range d.vxlanVTIs {
			if _, ok := seenVTIs[iface]; !ok {
				delete(d.vxlanVTIs, iface)
			}
		}
	}
	if keptVNIs < prevVNICount {
		seenVNIs := make(map[vxlanVNIKey]struct{}, len(d.vxlanVNIs))
		for _, tun := range v.Tunnels {
			for _, vni := range tun.VNIs {
				if vni.OperState != "" {
					seenVNIs[vxlanVNIKey{iface: tun.Interface, vni: vni.VNI}] = struct{}{}
				}
			}
		}
		for k := range d.vxlanVNIs {
			if _, ok := seenVNIs[k]; !ok {
				delete(d.vxlanVNIs, k)
			}
		}
	}

	prevVTEPCount := len(d.vxlanVTEPs)
	keptVTEPs := 0
	for _, ip := range v.RemoteVTEPs {
		if ip == "" {
			continue
		}
		if _, known := d.vxlanVTEPs[ip]; !known {
			d.vxlanVTEPs[ip] = struct{}{}
			j.add(Entry{
				Timestamp:  ev.At,
				Type:       "vxlan",
				Domain:     "vxlan",
				Device:     ev.Device,
				NeighborID: ip,
				Change:     "appeared",
				Field:      "vtep_appeared",
				To:         ip,
			})
			continue
		}
		keptVTEPs++
	}
	if keptVTEPs < prevVTEPCount {
		var seenVTEPs map[string]struct{}
		if len(v.RemoteVTEPs) > 0 {
			seenVTEPs = make(map[string]struct{}, len(v.RemoteVTEPs))
			for _, ip := range v.RemoteVTEPs {
				if ip != "" {
					seenVTEPs[ip] = struct{}{}
				}
			}
		}
		removed := make([]string, 0, prevVTEPCount-keptVTEPs)
		for ip := range d.vxlanVTEPs {
			if _, ok := seenVTEPs[ip]; !ok {
				removed = append(removed, ip)
			}
		}
		slices.Sort(removed)
		for _, ip := range removed {
			delete(d.vxlanVTEPs, ip)
			j.add(Entry{
				Timestamp:  ev.At,
				Type:       "vxlan",
				Domain:     "vxlan",
				Device:     ev.Device,
				NeighborID: ip,
				Change:     "disappeared",
				Field:      "vtep_disappeared",
				From:       ip,
			})
		}
	}
}

func formatBoolPtr(b *bool) string {
	if b == nil {
		return ""
	}
	return strconv.FormatBool(*b)
}

func (j *Journal) hardwareModules(d *journalDev, dev string, at time.Time, modules []state.HardwareModuleState) {
	for _, m := range modules {
		now := hwModuleLast{
			switchoverReady: formatBoolPtr(m.SwitchoverReady),
			redundantRole:   m.RedundantRole,
			equipMismatch:   formatBoolPtr(m.EquipmentMismatch),
		}
		prev, known := d.hwModules[m.Name]
		if !known {
			d.hwModules[m.Name] = now
			continue
		}
		if prev == now {
			continue
		}
		for _, f := range []struct{ name, from, to string }{
			{"switchover_ready", prev.switchoverReady, now.switchoverReady},
			{"redundant_role", prev.redundantRole, now.redundantRole},
			{"equipment_mismatch", prev.equipMismatch, now.equipMismatch},
		} {
			if f.from != "" && f.to != "" && f.from != f.to {
				j.add(Entry{Timestamp: at, Type: "hardware", Device: dev, Interface: m.Name, Domain: "hardware", Change: "changed", Field: f.name, From: f.from, To: f.to})
			}
		}
		if now.switchoverReady != "" {
			prev.switchoverReady = now.switchoverReady
		}
		if now.redundantRole != "" {
			prev.redundantRole = now.redundantRole
		}
		if now.equipMismatch != "" {
			prev.equipMismatch = now.equipMismatch
		}
		d.hwModules[m.Name] = prev
	}
	if len(d.hwModules) > len(modules) {
		seen := make(map[string]struct{}, len(modules))
		for _, m := range modules {
			seen[m.Name] = struct{}{}
		}
		for name := range d.hwModules {
			if _, ok := seen[name]; !ok {
				delete(d.hwModules, name)
			}
		}
	}
}

func (j *Journal) bfdUpdate(d *journalDev, ev state.Event) {
	b := ev.BFDSession
	key := b.Interface + "\x1f" + b.LocalDiscriminator
	if ev.Change == "disappeared" || b.SessionState == string(state.Removed) {
		delete(d.bfd, key)
		if ev.Change == "disappeared" {
			j.add(Entry{Timestamp: ev.At, Type: "bfd", Device: ev.Device, Interface: b.Interface, NeighborID: b.LocalDiscriminator, Change: "disappeared"})
		}
		return
	}
	prev, known := d.bfd[key]
	nowState := b.SessionState
	nowFlaps := prev.failureTransitions
	if b.FailureTransitions != nil {
		nowFlaps = strconv.FormatUint(*b.FailureTransitions, 10)
	}
	d.bfd[key] = bfdLast{sessionState: nowState, failureTransitions: nowFlaps}
	if !known {
		j.add(Entry{Timestamp: ev.At, Type: "bfd", Device: ev.Device, Interface: b.Interface, NeighborID: b.LocalDiscriminator, Change: "appeared", Field: "session_state", To: nowState})
		return
	}
	if prev.sessionState != "" && nowState != "" && prev.sessionState != nowState {
		j.add(Entry{Timestamp: ev.At, Type: "bfd", Device: ev.Device, Interface: b.Interface, NeighborID: b.LocalDiscriminator, Change: "changed", Field: "session_state", From: prev.sessionState, To: nowState})
	}
	if prev.failureTransitions != "" && nowFlaps != "" && prev.failureTransitions != nowFlaps {
		j.add(Entry{Timestamp: ev.At, Type: "bfd", Device: ev.Device, Interface: b.Interface, NeighborID: b.LocalDiscriminator, Change: "changed", Field: "failure_transitions", From: prev.failureTransitions, To: nowFlaps})
	}
}

// optic records a transceiver appearing or being removed. The store publishes
// an OpticUpdate for every power sample and none when the optics domain goes
// stale (the device entry carries that), so presence is the only transition.
// It is tracked by component name: the reported interface resolves on read
// and changes once a Junos port's interface is learned.
func (j *Journal) optic(d *journalDev, ev state.Event) {
	key := ev.Optic.Component
	switch {
	case ev.Removed && d.optics[key]:
		delete(d.optics, key)
		j.add(Entry{Timestamp: ev.At, Type: "optic", Device: ev.Device, Interface: ev.Optic.Interface, Change: "removed"})
	case !ev.Removed && !d.optics[key]:
		d.optics[key] = true
		j.add(Entry{Timestamp: ev.At, Type: "optic", Device: ev.Device, Interface: ev.Optic.Interface, Change: "appeared"})
	}
}

func (j *Journal) iface(d *journalDev, ev state.Event) {
	name := ev.Interface.Name
	if ev.Removed {
		if _, known := d.last[name]; known {
			delete(d.last, name)
			j.add(Entry{Timestamp: ev.At, Type: "interface", Device: ev.Device, Interface: name, Change: "removed"})
		}
		return
	}
	lagDeg := ""
	if ev.Interface.LAG != nil {
		if ev.Interface.LAG.Degraded {
			lagDeg = "true"
		} else {
			lagDeg = "false"
		}
	}
	now := ifaceLast{ev.Interface.OperState, ev.Interface.AdminState, string(ev.Interface.TelemetryState), lagDeg}
	prev, known := d.last[name]
	if known && prev == now {
		return
	}
	d.last[name] = now
	if !known {
		j.add(Entry{Timestamp: ev.At, Type: "interface", Device: ev.Device, Interface: name, Change: "appeared", Field: "oper_state", To: now.oper})
		return
	}
	for _, f := range []struct{ name, from, to string }{
		{"oper_state", prev.oper, now.oper}, {"admin_state", prev.admin, now.admin}, {"telemetry_state", prev.telemetry, now.telemetry},
		{"lag_degraded", prev.lagDegraded, now.lagDegraded},
	} {
		// A first value is learned, not changed: only a known value that moved is a transition.
		if f.from != "" && f.from != f.to {
			j.add(Entry{Timestamp: ev.At, Type: "interface", Device: ev.Device, Interface: name, Change: "changed", Field: f.name, From: f.from, To: f.to})
		}
	}
}

func (j *Journal) device(ev state.Event) {
	if ev.Removed {
		// Forget everything recorded under the device, so memory follows the
		// configured estate and a device re-added later starts from nothing.
		j.devsMu.Lock()
		delete(j.devs, ev.Device)
		j.devsMu.Unlock()
		j.add(Entry{Timestamp: ev.At, Type: "device", Device: ev.Device, Change: "removed"})
		return
	}
	d := j.deviceState(ev.Device)
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, dom := range slices.Sorted(maps.Keys(ev.State.Domains)) {
		from, to := d.doms[string(dom)], string(ev.State.Domains[dom].TelemetryState)
		if from == "" {
			from = string(state.Unknown) // the store's initial state
		}
		if from != to {
			j.add(Entry{Timestamp: ev.At, Type: "device", Device: ev.Device, Domain: string(dom), Change: "changed", Field: "telemetry_state", From: from, To: to})
		}
		d.doms[string(dom)] = to
	}
	if f := ev.State.Facts; f != nil {
		pf := d.facts
		nowSW := f.SoftwareVersion
		nowBoot := formatFactTime(f.BootTime)
		nowCfg := formatFactTime(f.LastConfigChange)
		for _, field := range []struct{ name, from, to string }{
			{"software_version", pf.softwareVersion, nowSW},
			{"boot_time", pf.bootTime, nowBoot},
			{"last_config_change", pf.lastConfigChange, nowCfg},
		} {
			if field.from != "" && field.to != "" && field.from != field.to {
				j.add(Entry{Timestamp: ev.At, Type: "device", Device: ev.Device, Domain: "system", Change: "changed", Field: field.name, From: field.from, To: field.to})
			}
		}
		if nowSW != "" {
			pf.softwareVersion = nowSW
		}
		if nowBoot != "" {
			pf.bootTime = nowBoot
		}
		if nowCfg != "" {
			pf.lastConfigChange = nowCfg
		}
		d.facts = pf
	}
}

func formatFactTime(t *time.Time) string {
	if t == nil {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

func (j *Journal) add(e Entry) {
	j.mu.Lock()
	j.seq++
	e.Seq = j.seq
	if len(j.ring) < cap(j.ring) {
		j.ring = append(j.ring, e)
		j.mu.Unlock()
		return
	}
	j.ring[j.head] = e
	j.head = (j.head + 1) % len(j.ring)
	j.mu.Unlock()
}

// Since returns up to limit entries with a sequence above since, oldest first,
// for one device when device is not empty.
func (j *Journal) Since(since uint64, device string, limit int) Page {
	j.mu.RLock()
	defer j.mu.RUnlock()
	// Sequences restart with the process: a since above the last one written
	// was issued by an earlier process, and nothing it saw exists here.
	p := Page{Events: []Entry{}, Newest: j.seq, Gap: since > j.seq}
	n := len(j.ring)
	if n == 0 {
		return p
	}
	p.Oldest = j.ring[j.head].Seq // at least 1
	p.Gap = p.Gap || since != 0 && since < p.Oldest-1
	if since >= j.seq {
		return p
	}
	start := 0
	if since >= p.Oldest {
		start = int(since - p.Oldest + 1)
	}
	for k := start; k < n && len(p.Events) < limit; k++ {
		e := j.ring[(j.head+k)%n]
		if device != "" && e.Device != device {
			continue
		}
		p.Events = append(p.Events, e)
	}
	return p
}

// Tail returns up to the newest limit entries (ordered oldest to newest),
// optionally filtered to one device.
func (j *Journal) Tail(device string, limit int) Page {
	j.mu.RLock()
	defer j.mu.RUnlock()
	p := Page{Events: []Entry{}, Newest: j.seq}
	n := len(j.ring)
	if n == 0 {
		return p
	}
	p.Oldest = j.ring[j.head].Seq
	rev := make([]Entry, 0, min(limit, n))
	for k := n - 1; k >= 0 && len(rev) < limit; k-- {
		e := j.ring[(j.head+k)%n]
		if device != "" && e.Device != device {
			continue
		}
		rev = append(rev, e)
	}
	slices.Reverse(rev)
	p.Events = rev
	return p
}
