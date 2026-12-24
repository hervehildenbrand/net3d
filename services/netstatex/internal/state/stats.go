package state

import (
	"math"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

// DeviceStatsRollup aggregates per-device interface, LAG, and transceiver metrics
// without copying InterfaceState or Optic slices.
type DeviceStatsRollup struct {
	IfTotal                int
	IfOperUp               int
	IfStale                int
	RxBps                  float64
	TxBps                  float64
	CapacityBps            uint64
	RxPps                  float64
	TxPps                  float64
	LagTotal               int
	LagDegraded            int
	FCSActivePorts         int
	ErrorSum               uint64
	DiscardSum             uint64
	OpticsPresent          int
	OpticsRxLOS            int
	OpticsTxFault          int
	OpticsDOMAlarms        int
	OpticsDOMWarnings      int
	OpticsMaxTempC         *float64
	OpticsFECUncorrectable int
}

// StatsRollup holds fleet-wide per-device interface/optics rollups and active
// entity counts per semantic domain.
type StatsRollup struct {
	ByDevice      map[string]DeviceStatsRollup
	EntityCounts  map[semantic.Domain]int
	TotalEntities int
}

// StatsRollup computes a single-pass rollup across all non-removed devices,
// locking each device individually after snapshotting the device pointer slice.
func (s *Store) StatsRollup() StatsRollup {
	if s == nil {
		return StatsRollup{
			ByDevice:     map[string]DeviceStatsRollup{},
			EntityCounts: map[semantic.Domain]int{},
		}
	}
	devs := s.sortedDevices()
	out := StatsRollup{
		ByDevice:     make(map[string]DeviceStatsRollup, len(devs)),
		EntityCounts: make(map[semantic.Domain]int, len(canonicalDomains)),
	}
	addCount := func(dom semantic.Domain, n int) {
		if n <= 0 {
			return
		}
		out.EntityCounts[dom] += n
		out.TotalEntities += n
	}

	var vxlanScratch map[uint64]struct{}
	for _, dev := range devs {
		dev.mu.RLock()
		if dev.removed {
			dev.mu.RUnlock()
			continue
		}
		var rollup DeviceStatsRollup
		addCount(semantic.DomainInterface, rollupInterfaces(dev.ifaces, &rollup))
		for dom, ds := range dev.stores {
			if ds == nil {
				continue
			}
			addCount(dom, countDomainStoreEntities(dev, dom, ds, &rollup, &vxlanScratch))
		}
		dev.mu.RUnlock()
		if rollup.IfTotal > 0 || rollup.OpticsPresent > 0 {
			out.ByDevice[dev.Name] = rollup
		}
	}
	return out
}

func rollupInterfaces(is *interfaceStore, r *DeviceStatsRollup) int {
	if is == nil || len(is.interfaces) == 0 {
		return 0
	}
	for _, i := range is.interfaces {
		r.IfTotal++
		if i.OperState == "UP" {
			r.IfOperUp++
		}
		if i.TelemetryState != Live {
			r.IfStale++
		}
		if i.RxBps != nil && *i.RxBps > 0 {
			r.RxBps += *i.RxBps
		}
		if i.TxBps != nil && *i.TxBps > 0 {
			r.TxBps += *i.TxBps
		}
		if i.CapacityBps != nil && *i.CapacityBps > 0 {
			r.CapacityBps += *i.CapacityBps
		}
		if i.RxPps != nil && *i.RxPps > 0 {
			r.RxPps += *i.RxPps
		}
		if i.TxPps != nil && *i.TxPps > 0 {
			r.TxPps += *i.TxPps
		}
		if i.LAG != nil {
			r.LagTotal++
			if i.LAG.Degraded {
				r.LagDegraded++
			}
		}
		if i.RxFCSErrorsRate != nil && *i.RxFCSErrorsRate > 0 {
			r.FCSActivePorts++
		}
		if i.RxErrors != nil {
			r.ErrorSum += *i.RxErrors
		}
		if i.TxErrors != nil {
			r.ErrorSum += *i.TxErrors
		}
		if i.RxDiscards != nil {
			r.DiscardSum += *i.RxDiscards
		}
		if i.TxDiscards != nil {
			r.DiscardSum += *i.TxDiscards
		}
	}
	return len(is.interfaces)
}

func rollupOptics(dev *device, os *opticsStore, r *DeviceStatsRollup) int {
	if os == nil || len(os.optics) == 0 {
		return 0
	}
	var resolved map[string]string
	if len(os.opticDOM) > 0 {
		resolved = os.buildOpticPortIndex(dev)
	}
	for _, op := range os.optics {
		if !op.Present {
			continue
		}
		r.OpticsPresent++
		if op.FECUncorrectableBlocks != nil && *op.FECUncorrectableBlocks > 0 {
			r.OpticsFECUncorrectable++
		}
		var dom *opticDOMOverlay
		if len(os.opticDOM) > 0 {
			iface := op.Interface
			if resolved != nil {
				if mapped, ok := resolved[op.Interface]; ok {
					iface = mapped
				}
			}
			dom = os.opticDOM[iface]
		}
		tempC := op.TemperatureC
		if dom != nil && dom.temperatureC != nil {
			tempC = dom.temperatureC
		}
		if tempC != nil && !math.IsNaN(*tempC) && !math.IsInf(*tempC, 0) {
			if r.OpticsMaxTempC == nil {
				v := *tempC
				r.OpticsMaxTempC = &v
			} else if *tempC > *r.OpticsMaxTempC {
				*r.OpticsMaxTempC = *tempC
			}
		}
		rollupOpticChannels(op.channels, dom, r)
	}
	return r.OpticsPresent
}

func rollupOpticChannels(channels map[int]*OpticChannel, dom *opticDOMOverlay, r *DeviceStatsRollup) {
	if dom == nil || len(dom.channels) == 0 {
		for _, ch := range channels {
			countOpticLane(ch, nil, r)
		}
		return
	}
	for idx, ch := range channels {
		countOpticLane(ch, dom.channels[idx], r)
	}
	for idx, dch := range dom.channels {
		if _, ok := channels[idx]; !ok {
			countOpticLane(nil, dch, r)
		}
	}
}

func boolTrue(p *bool) bool { return p != nil && *p }

func pickBool(base, overlay *bool, overlayWins bool) *bool {
	if overlayWins {
		if overlay != nil {
			return overlay
		}
		return base
	}
	if base != nil {
		return base
	}
	return overlay
}

func countOpticLane(base, overlay *OpticChannel, r *DeviceStatsRollup) {
	var rxLOS, txFault *bool
	var alarms, warns [4]*bool
	switch {
	case overlay == nil:
		rxLOS, txFault = base.RxLOS, base.TxFault
		alarms = [4]*bool{base.RxLowAlarm, base.RxHighAlarm, base.TxLowAlarm, base.TxHighAlarm}
		warns = [4]*bool{base.RxLowWarn, base.RxHighWarn, base.TxLowWarn, base.TxHighWarn}
	case base == nil:
		rxLOS, txFault = overlay.RxLOS, overlay.TxFault
		alarms = [4]*bool{overlay.RxLowAlarm, overlay.RxHighAlarm, overlay.TxLowAlarm, overlay.TxHighAlarm}
		warns = [4]*bool{overlay.RxLowWarn, overlay.RxHighWarn, overlay.TxLowWarn, overlay.TxHighWarn}
	default:
		rxLOS = pickBool(base.RxLOS, overlay.RxLOS, false)
		txFault = pickBool(base.TxFault, overlay.TxFault, false)
		alarms = [4]*bool{
			pickBool(base.RxLowAlarm, overlay.RxLowAlarm, true),
			pickBool(base.RxHighAlarm, overlay.RxHighAlarm, true),
			pickBool(base.TxLowAlarm, overlay.TxLowAlarm, true),
			pickBool(base.TxHighAlarm, overlay.TxHighAlarm, true),
		}
		warns = [4]*bool{
			pickBool(base.RxLowWarn, overlay.RxLowWarn, true),
			pickBool(base.RxHighWarn, overlay.RxHighWarn, true),
			pickBool(base.TxLowWarn, overlay.TxLowWarn, true),
			pickBool(base.TxHighWarn, overlay.TxHighWarn, true),
		}
	}
	if boolTrue(rxLOS) {
		r.OpticsRxLOS++
	}
	if boolTrue(txFault) {
		r.OpticsTxFault++
	}
	for _, p := range alarms {
		if boolTrue(p) {
			r.OpticsDOMAlarms++
		}
	}
	for _, p := range warns {
		if boolTrue(p) {
			r.OpticsDOMWarnings++
		}
	}
}

func countDomainStoreEntities(dev *device, dom semantic.Domain, ds DomainStore, rollup *DeviceStatsRollup, vxlanScratch *map[uint64]struct{}) int {
	switch dom {
	case semantic.DomainInterface:
		return 0 // counted via dev.ifaces above
	case semantic.DomainOptics:
		if os, ok := ds.(*opticsStore); ok {
			return rollupOptics(dev, os, rollup)
		}
	case semantic.DomainLLDP:
		if ls, ok := ds.(*lldpStore); ok {
			n := 0
			for _, nb := range ls.neighbors {
				if nb.NeighborState == Present {
					n++
				}
			}
			return n
		}
	case semantic.DomainISIS:
		if is, ok := ds.(*isisStore); ok {
			return countVisible(&is.adjacencies, isisVisible)
		}
	case semantic.DomainLSDB:
		if ls, ok := ds.(*lsdbSource); ok {
			return len(ls.committed)
		}
	case semantic.DomainBGP:
		if bs, ok := ds.(*bgpStore); ok {
			return len(bs.neighbors)
		}
	case semantic.DomainBFD:
		if bs, ok := ds.(*bfdStore); ok {
			return countVisible(&bs.sessions, bfdVisible)
		}
	case semantic.DomainOSPF:
		if os, ok := ds.(*ospfStore); ok {
			return countVisible(&os.adjacencies, ospfVisible)
		}
	case semantic.DomainHardware:
		if hs, ok := ds.(*hardwareStore); ok {
			return len(hs.components)
		}
	case semantic.DomainAlarms:
		if as, ok := ds.(*alarmsStore); ok {
			return countVisible(&as.alarms, alarmVisible)
		}
	case semantic.DomainResources:
		if rs, ok := ds.(*resourcesStore); ok {
			if rs.hasData() {
				return 1
			}
			if _, _, _, hasRE := activeControllerCardMem(dev); hasRE {
				return 1
			}
		}
	case semantic.DomainNTP:
		if ns, ok := ds.(*ntpStore); ok {
			return countNTPServers(ns)
		}
	case semantic.DomainQoS:
		if qs, ok := ds.(*qosStore); ok {
			return len(qs.queues)
		}
	case semantic.DomainPipeline:
		if ps, ok := ds.(*pipelineStore); ok {
			n := 0
			for _, c := range ps.components {
				n += len(c.drops) + len(c.errors) + len(c.controlPlane) + len(c.fabric) + len(c.resources)
			}
			return n
		}
	case semantic.DomainForwarding:
		if fs, ok := ds.(*forwardingStore); ok {
			return countForwardingVRFs(fs)
		}
	case semantic.DomainEVPN:
		if es, ok := ds.(*evpnStore); ok {
			return len(es.instances)
		}
	case semantic.DomainVXLAN:
		if vs, ok := ds.(*vxlanStore); ok {
			return countVXLANVNIsCached(vs, vxlanScratch)
		}
	}
	return 0
}

func countVisible[K comparable, V any](t *retainedTable[K, V], visible func(*V) bool) int {
	n := 0
	t.Range(func(_ K, v *V) {
		if visible(v) {
			n++
		}
	})
	return n
}

func countNTPServers(ns *ntpStore) int {
	if len(ns.nodes) > 0 {
		var chosen *ntpNodeRecord
		for _, n := range ns.nodes {
			if nodeBetter(n, chosen) {
				chosen = n
			}
		}
		if chosen != nil {
			return len(chosen.peers)
		}
		return 0
	}
	return len(ns.servers)
}

func countForwardingVRFs(fs *forwardingStore) int {
	if len(fs.eosVRFSummaries) == 0 {
		return len(fs.instances)
	}
	n := len(fs.instances)
	var seenEOS map[string]struct{}
	for vrfID := range fs.eosVRFSummaries {
		name := fs.resolveEOSVRFName(vrfID)
		if name == "" {
			continue
		}
		if name == "default" && fs.instances["DEFAULT"] != nil && fs.instances["default"] == nil {
			name = "DEFAULT"
		}
		if fs.instances[name] != nil {
			continue
		}
		if seenEOS == nil {
			seenEOS = make(map[string]struct{}, len(fs.eosVRFSummaries))
		}
		if _, dup := seenEOS[name]; !dup {
			seenEOS[name] = struct{}{}
			n++
		}
	}
	return n
}

func countVXLANVNIsCached(vs *vxlanStore, scratch *map[uint64]struct{}) int {
	if len(vs.tunnels) == 0 {
		return 0
	}
	totalCap := 0
	for _, t := range vs.tunnels {
		totalCap += len(t.vlanBindings) + len(t.vrfBindings) + len(t.vniExtras)
	}
	if totalCap == 0 {
		return 0
	}
	if *scratch == nil {
		*scratch = make(map[uint64]struct{}, totalCap)
	} else {
		clear(*scratch)
	}
	seen := *scratch
	for _, t := range vs.tunnels {
		for _, b := range t.vlanBindings {
			seen[b.vni] = struct{}{}
		}
		for _, b := range t.vrfBindings {
			seen[b.vni] = struct{}{}
		}
		for vni := range t.vniExtras {
			seen[vni] = struct{}{}
		}
	}
	return len(seen)
}
