package state

import (
	"slices"
	"sort"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

type evpnInstanceRecord struct {
	name               string
	vni                *uint64
	vlan               *uint64
	vrf                string
	routeDistinguisher string
	importRTs          []string
	exportRTs          []string
	operState          string
	type2Routes        *uint64
	type3Routes        *uint64
	type5Routes        *uint64
	macCount           *uint64
	ipCount            *uint64
	lastUpdate         time.Time
}

func (r *evpnInstanceRecord) hasData() bool {
	return r.vni != nil || r.vlan != nil || r.vrf != "" || r.routeDistinguisher != "" ||
		len(r.importRTs) > 0 || len(r.exportRTs) > 0 || r.operState != "" ||
		r.type2Routes != nil || r.type3Routes != nil || r.type5Routes != nil ||
		r.macCount != nil || r.ipCount != nil
}

func (r *evpnInstanceRecord) snapshot() EVPNInstance {
	return EVPNInstance{
		Name:               r.name,
		VNI:                cloneUintPtr(r.vni),
		VLAN:               cloneUintPtr(r.vlan),
		VRF:                r.vrf,
		RouteDistinguisher: r.routeDistinguisher,
		ImportRTs:          slices.Clone(r.importRTs),
		ExportRTs:          slices.Clone(r.exportRTs),
		OperState:          r.operState,
		Type2Routes:        cloneUintPtr(r.type2Routes),
		Type3Routes:        cloneUintPtr(r.type3Routes),
		Type5Routes:        cloneUintPtr(r.type5Routes),
		MACCount:           cloneUintPtr(r.macCount),
		IPCount:            cloneUintPtr(r.ipCount),
		LastUpdate:         r.lastUpdate,
	}
}

type evpnESIRecord struct {
	esi                 string
	iface               string
	operState           string
	designatedForwarder *bool
	redundancyMode      string
	lastUpdate          time.Time
}

func (r *evpnESIRecord) hasData() bool {
	return r.iface != "" || r.operState != "" || r.designatedForwarder != nil || r.redundancyMode != ""
}

func (r *evpnESIRecord) snapshot() EVPNESI {
	return EVPNESI{
		ESI:                 r.esi,
		Interface:           r.iface,
		OperState:           r.operState,
		DesignatedForwarder: cloneBoolPtr(r.designatedForwarder),
		RedundancyMode:      r.redundancyMode,
		LastUpdate:          r.lastUpdate,
	}
}

type evpnStore struct {
	store           *Store
	vxlanEnabled    *bool
	vxlanLastUpdate time.Time
	instances       map[string]*evpnInstanceRecord
	esis            map[string]*evpnESIRecord
	pendingEvent    bool
}

func (es *evpnStore) hasData() bool {
	return es.vxlanEnabled != nil || len(es.instances) > 0 || len(es.esis) > 0
}

func setStrFieldWithChange(dst *string, o semantic.Observation) (touched, valChanged bool) {
	if o.Delete {
		if *dst == "" {
			return false, false
		}
		*dst = ""
		return true, true
	}
	changed := *dst != o.Str
	*dst = o.Str
	return true, changed
}

func setStrSliceField(dst *[]string, o semantic.Observation) bool {
	if o.Delete {
		if len(*dst) == 0 {
			return false
		}
		*dst = nil
		return true
	}
	if !slices.Equal(*dst, o.Strs) {
		*dst = slices.Clone(o.Strs)
	}
	return true
}

func instancesHaveOperState(m map[string]*evpnInstanceRecord) bool {
	for _, r := range m {
		if r.operState != "" {
			return true
		}
	}
	return false
}

func (es *evpnStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	hadData := es.hasData()
	var touched, journalDirty bool
	var latestTS time.Time
	for _, o := range batch {
		t, jd := es.applyObs(o)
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
	wantsFull := es.store.wantsFullSnapshot(semantic.DomainEVPN)
	if !wantsFull && !journalDirty {
		return
	}
	dom := dev.domains[semantic.DomainEVPN]
	if dom != nil && dom.connected && !dom.synced {
		es.pendingEvent = true
		return
	}
	snap := es.snapshot(dev)
	if snap.HasData() || hadData {
		at := latestTS
		if snap.LastUpdate.After(at) {
			at = snap.LastUpdate
		}
		ctx.events = append(ctx.events, Event{Kind: EVPNUpdate, Device: dev.Name, At: at, EVPN: &snap})
	}
}

func (es *evpnStore) applyObs(o semantic.Observation) (touched, journalDirty bool) {
	if o.Delete && (o.Field == "" || o.Field == semantic.EVPNEntity || o.Field == semantic.EVPNESIEntity) {
		return es.applyDelete(o)
	}
	switch o.Field {
	case semantic.EVPNVXLANEnabled:
		touched, _ = setBoolInPlace(&es.vxlanEnabled, o)
		if touched {
			if o.Delete {
				es.vxlanLastUpdate = time.Time{}
			} else if o.RecvTS.After(es.vxlanLastUpdate) {
				es.vxlanLastUpdate = o.RecvTS
			}
		}
		return touched, false
	case semantic.EVPNESIState, semantic.EVPNESIDesignatedForwarder,
		semantic.EVPNESIRedundancyMode, semantic.EVPNESIInterface:
		return es.applyESIObs(o)
	case semantic.EVPNVNI, semantic.EVPNVlan, semantic.EVPNVrf,
		semantic.EVPNRouteDistinguisher, semantic.EVPNImportRT, semantic.EVPNExportRT,
		semantic.EVPNOperState, semantic.EVPNType2Routes, semantic.EVPNType3Routes,
		semantic.EVPNType5Routes, semantic.EVPNMacCount, semantic.EVPNIpCount:
		return es.applyInstanceObs(o)
	default:
		return false, false
	}
}

func (es *evpnStore) deleteInstance(name string) (touched, journalDirty bool) {
	if name == "" {
		if len(es.instances) == 0 {
			return false, false
		}
		jd := instancesHaveOperState(es.instances)
		es.instances = nil
		return true, jd
	}
	r := es.instances[name]
	if r == nil {
		return false, false
	}
	jd := r.operState != ""
	delete(es.instances, name)
	return true, jd
}

func (es *evpnStore) deleteESI(esi string) (touched, journalDirty bool) {
	if esi == "" {
		if len(es.esis) == 0 {
			return false, false
		}
		es.esis = nil
		return true, true
	}
	deleted := deleteMapKey(es.esis, esi)
	return deleted, deleted
}

func (es *evpnStore) applyDelete(o semantic.Observation) (touched, journalDirty bool) {
	switch o.Field {
	case semantic.EVPNEntity:
		return es.deleteInstance(o.Interface)
	case semantic.EVPNESIEntity:
		return es.deleteESI(o.NeighborKey)
	case "":
		if o.Interface != "" {
			return es.deleteInstance(o.Interface)
		}
		if o.NeighborKey != "" {
			return es.deleteESI(o.NeighborKey)
		}
		if !es.hasData() {
			return false, false
		}
		jd := len(es.esis) > 0 || instancesHaveOperState(es.instances)
		es.vxlanEnabled = nil
		es.vxlanLastUpdate = time.Time{}
		es.instances = nil
		es.esis = nil
		return true, jd
	default:
		return false, false
	}
}

func (es *evpnStore) applyInstanceObs(o semantic.Observation) (touched, journalDirty bool) {
	if o.Interface == "" {
		return false, false
	}
	r := es.instances[o.Interface]
	var created bool
	if r == nil {
		if o.Delete {
			return false, false
		}
		if es.instances == nil {
			es.instances = map[string]*evpnInstanceRecord{}
		}
		r = &evpnInstanceRecord{name: o.Interface}
		es.instances[o.Interface] = r
		created = true
	}
	switch o.Field {
	case semantic.EVPNVNI:
		touched, _ = setUintInPlace(&r.vni, o)
	case semantic.EVPNVlan:
		touched, _ = setUintInPlace(&r.vlan, o)
	case semantic.EVPNVrf:
		touched, _ = setStrFieldWithChange(&r.vrf, o)
	case semantic.EVPNRouteDistinguisher:
		touched, _ = setStrFieldWithChange(&r.routeDistinguisher, o)
	case semantic.EVPNImportRT:
		touched = setStrSliceField(&r.importRTs, o)
	case semantic.EVPNExportRT:
		touched = setStrSliceField(&r.exportRTs, o)
	case semantic.EVPNOperState:
		touched, journalDirty = setStrFieldWithChange(&r.operState, o)
	case semantic.EVPNType2Routes:
		touched, _ = setUintInPlace(&r.type2Routes, o)
	case semantic.EVPNType3Routes:
		touched, _ = setUintInPlace(&r.type3Routes, o)
	case semantic.EVPNType5Routes:
		touched, _ = setUintInPlace(&r.type5Routes, o)
	case semantic.EVPNMacCount:
		touched, _ = setUintInPlace(&r.macCount, o)
	case semantic.EVPNIpCount:
		touched, _ = setUintInPlace(&r.ipCount, o)
	}
	if touched {
		if !r.hasData() {
			delete(es.instances, o.Interface)
			if created {
				return false, false
			}
			return true, journalDirty
		}
		if o.RecvTS.After(r.lastUpdate) {
			r.lastUpdate = o.RecvTS
		}
	}
	return touched, journalDirty
}

func (es *evpnStore) applyESIObs(o semantic.Observation) (touched, journalDirty bool) {
	if o.NeighborKey == "" {
		return false, false
	}
	r := es.esis[o.NeighborKey]
	var created bool
	if r == nil {
		if o.Delete {
			return false, false
		}
		if es.esis == nil {
			es.esis = map[string]*evpnESIRecord{}
		}
		r = &evpnESIRecord{esi: o.NeighborKey}
		es.esis[o.NeighborKey] = r
		created = true
	}
	switch o.Field {
	case semantic.EVPNESIState:
		touched, journalDirty = setStrFieldWithChange(&r.operState, o)
	case semantic.EVPNESIDesignatedForwarder:
		touched, journalDirty = setBoolInPlace(&r.designatedForwarder, o)
	case semantic.EVPNESIRedundancyMode:
		touched, _ = setStrFieldWithChange(&r.redundancyMode, o)
	case semantic.EVPNESIInterface:
		touched, _ = setStrFieldWithChange(&r.iface, o)
	}
	if touched {
		if !r.hasData() {
			delete(es.esis, o.NeighborKey)
			if created {
				return false, false
			}
			return true, true
		}
		if o.RecvTS.After(r.lastUpdate) {
			r.lastUpdate = o.RecvTS
		}
	}
	return touched, journalDirty || created
}

func (es *evpnStore) Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event {
	var removedNonJournal, removedJournal bool
	if es.vxlanEnabled != nil && es.vxlanLastUpdate.Before(since) {
		es.vxlanEnabled = nil
		es.vxlanLastUpdate = time.Time{}
		removedNonJournal = true
	}
	for name, r := range es.instances {
		if r.lastUpdate.Before(since) {
			if r.operState != "" {
				removedJournal = true
			} else {
				removedNonJournal = true
			}
			delete(es.instances, name)
		}
	}
	if pruneBefore(es.esis, since, func(r *evpnESIRecord) time.Time { return r.lastUpdate }) {
		removedJournal = true
	}
	pending := es.pendingEvent
	es.pendingEvent = false
	if ctx == nil || !ctx.hasSink {
		return nil
	}
	wantsFull := es.store.wantsFullSnapshot(semantic.DomainEVPN)
	if !pending && !removedJournal && (!wantsFull || !removedNonJournal) {
		return nil
	}
	snap := es.snapshot(dev)
	return []Event{{Kind: EVPNUpdate, Device: dev.Name, At: now, EVPN: &snap}}
}

func (es *evpnStore) Tick(_ *device, _ time.Time) []Event { return nil }

func (es *evpnStore) snapshot(dev *device) EVPNState {
	st := Unknown
	if dom := dev.domains[semantic.DomainEVPN]; dom != nil {
		st = dom.state
	}
	out := EVPNState{
		Device:         dev.Name,
		TelemetryState: st,
		VXLANEnabled:   cloneBoolPtr(es.vxlanEnabled),
		Instances:      make([]EVPNInstance, 0, len(es.instances)),
		ESIs:           make([]EVPNESI, 0, len(es.esis)),
		LastUpdate:     es.vxlanLastUpdate,
	}
	var (
		totMAC, totIP, totT2, totT3, totT5 uint64
		hasMAC, hasIP, hasT2, hasT3, hasT5 bool
	)
	for _, r := range es.instances {
		inst := r.snapshot()
		out.Instances = append(out.Instances, inst)
		if inst.LastUpdate.After(out.LastUpdate) {
			out.LastUpdate = inst.LastUpdate
		}
		if inst.VRF != "" {
			out.L3VNICount++
		} else if inst.VNI != nil || inst.VLAN != nil {
			out.L2VNICount++
		}
		if inst.MACCount != nil {
			totMAC += *inst.MACCount
			hasMAC = true
		}
		if inst.IPCount != nil {
			totIP += *inst.IPCount
			hasIP = true
		}
		if inst.Type2Routes != nil {
			totT2 += *inst.Type2Routes
			hasT2 = true
		}
		if inst.Type3Routes != nil {
			totT3 += *inst.Type3Routes
			hasT3 = true
		}
		if inst.Type5Routes != nil {
			totT5 += *inst.Type5Routes
			hasT5 = true
		}
	}
	sort.Slice(out.Instances, func(i, j int) bool { return out.Instances[i].Name < out.Instances[j].Name })
	out.EVICount = len(out.Instances)

	for _, r := range es.esis {
		esi := r.snapshot()
		out.ESIs = append(out.ESIs, esi)
		if esi.LastUpdate.After(out.LastUpdate) {
			out.LastUpdate = esi.LastUpdate
		}
		if esi.OperState != "" && esi.OperState != "UP" {
			out.ESIDownCount++
		}
	}
	sort.Slice(out.ESIs, func(i, j int) bool { return out.ESIs[i].ESI < out.ESIs[j].ESI })
	out.ESICount = len(out.ESIs)

	if hasMAC {
		out.MACCount = uintPtr(totMAC)
	}
	if hasIP {
		out.IPCount = uintPtr(totIP)
	}
	if hasT2 {
		out.Type2Routes = uintPtr(totT2)
	}
	if hasT3 {
		out.Type3Routes = uintPtr(totT3)
	}
	if hasT5 {
		out.Type5Routes = uintPtr(totT5)
	}
	return out
}

// HasData reports whether EVPNState holds any VXLAN, EVI, or ESI telemetry.
func (e EVPNState) HasData() bool {
	return len(e.Instances) > 0 || len(e.ESIs) > 0 || e.VXLANEnabled != nil
}

func (es *evpnStore) promSummary(dev *device) EVPNPromSummary {
	st := Unknown
	if dom := dev.domains[semantic.DomainEVPN]; dom != nil {
		st = dom.state
	}
	out := EVPNPromSummary{
		Device:         dev.Name,
		TelemetryState: st,
		EVICount:       len(es.instances),
		hasData:        es.hasData(),
	}
	var (
		totMAC, totT2, totT3, totT5 uint64
		hasMAC, hasT2, hasT3, hasT5 bool
	)
	for _, r := range es.instances {
		if r.macCount != nil {
			totMAC += *r.macCount
			hasMAC = true
		}
		if r.type2Routes != nil {
			totT2 += *r.type2Routes
			hasT2 = true
		}
		if r.type3Routes != nil {
			totT3 += *r.type3Routes
			hasT3 = true
		}
		if r.type5Routes != nil {
			totT5 += *r.type5Routes
			hasT5 = true
		}
	}
	if hasMAC {
		out.MACCount = uintPtr(totMAC)
	}
	if hasT2 {
		out.Type2Routes = uintPtr(totT2)
	}
	if hasT3 {
		out.Type3Routes = uintPtr(totT3)
	}
	if hasT5 {
		out.Type5Routes = uintPtr(totT5)
	}
	if len(es.esis) > 0 {
		out.ESIs = make([]EVPNESI, 0, len(es.esis))
		for _, r := range es.esis {
			out.ESIs = append(out.ESIs, r.snapshot())
		}
		sort.Slice(out.ESIs, func(i, j int) bool { return out.ESIs[i].ESI < out.ESIs[j].ESI })
	}
	return out
}

func (es *evpnStore) snapshotSummary(dev *device) EVPNState {
	st := Unknown
	if dom := dev.domains[semantic.DomainEVPN]; dom != nil {
		st = dom.state
	}
	out := EVPNState{
		Device:         dev.Name,
		TelemetryState: st,
		VXLANEnabled:   cloneBoolPtr(es.vxlanEnabled),
		Instances:      []EVPNInstance{},
		ESIs:           make([]EVPNESI, 0, len(es.esis)),
		LastUpdate:     es.vxlanLastUpdate,
	}
	var (
		totMAC, totIP, totT2, totT3, totT5 uint64
		hasMAC, hasIP, hasT2, hasT3, hasT5 bool
	)
	for _, r := range es.instances {
		if r.lastUpdate.After(out.LastUpdate) {
			out.LastUpdate = r.lastUpdate
		}
		if r.vrf != "" {
			out.L3VNICount++
		} else if r.vni != nil || r.vlan != nil {
			out.L2VNICount++
		}
		addUintPtr(&totMAC, &hasMAC, r.macCount)
		addUintPtr(&totIP, &hasIP, r.ipCount)
		addUintPtr(&totT2, &hasT2, r.type2Routes)
		addUintPtr(&totT3, &hasT3, r.type3Routes)
		addUintPtr(&totT5, &hasT5, r.type5Routes)
	}
	out.EVICount = len(es.instances)

	for _, r := range es.esis {
		esi := r.snapshot()
		out.ESIs = append(out.ESIs, esi)
		if esi.LastUpdate.After(out.LastUpdate) {
			out.LastUpdate = esi.LastUpdate
		}
		if esi.OperState != "" && esi.OperState != "UP" {
			out.ESIDownCount++
		}
	}
	sort.Slice(out.ESIs, func(i, j int) bool { return out.ESIs[i].ESI < out.ESIs[j].ESI })
	out.ESICount = len(out.ESIs)

	out.MACCount = optSumUintPtr(totMAC, hasMAC)
	out.IPCount = optSumUintPtr(totIP, hasIP)
	out.Type2Routes = optSumUintPtr(totT2, hasT2)
	out.Type3Routes = optSumUintPtr(totT3, hasT3)
	out.Type5Routes = optSumUintPtr(totT5, hasT5)
	return out
}

// EVPN returns a deep-copied snapshot of one device's EVPN telemetry.
// Returns false when the device does not exist or does not have DomainEVPN enabled.
func (s *Store) EVPN(deviceName string) (EVPNState, bool) {
	return readDeviceDomain(s, deviceName, semantic.DomainEVPN, func(dev *device, es *evpnStore) EVPNState {
		return es.snapshot(dev)
	})
}

// AllEVPN returns EVPN telemetry sorted by device name for every device that has
// DomainEVPN enabled and reported data.
func (s *Store) AllEVPN() []EVPNState {
	return s.AllEVPNFiltered(nil)
}

// AllEVPNFiltered returns EVPN telemetry sorted by device name for matching devices
// (or all devices when devices is nil) that have DomainEVPN enabled and reported data.
func (s *Store) AllEVPNFiltered(devices map[string]struct{}) []EVPNState {
	return readDeviceDomains(s, devices, semantic.DomainEVPN, func(dev *device, es *evpnStore) EVPNState {
		return es.snapshot(dev)
	})
}

// AllEVPNSummary returns EVPN telemetry sorted by device name with empty Instances
// slices (skipping instance and RT cloning/sorting) while keeping all counts and ESIs.
func (s *Store) AllEVPNSummary(devices map[string]struct{}) []EVPNState {
	return readDeviceDomains(s, devices, semantic.DomainEVPN, func(dev *device, es *evpnStore) EVPNState {
		return es.snapshotSummary(dev)
	})
}

// EVPNPromSummary returns a compact read-only EVPN summary for Prometheus scrapes
// without copying/sorting Instances or cloning RT slices.
func (s *Store) EVPNPromSummary(deviceName string) (EVPNPromSummary, bool) {
	return readDeviceDomain(s, deviceName, semantic.DomainEVPN, func(dev *device, es *evpnStore) EVPNPromSummary {
		return es.promSummary(dev)
	})
}

// AllEVPNPromSummaries returns compact read-only EVPN summaries sorted by device
// name for every device that has DomainEVPN enabled and reported data.
func (s *Store) AllEVPNPromSummaries() []EVPNPromSummary {
	return readAllDeviceDomains(s, semantic.DomainEVPN, func(dev *device, es *evpnStore) EVPNPromSummary {
		return es.promSummary(dev)
	})
}
