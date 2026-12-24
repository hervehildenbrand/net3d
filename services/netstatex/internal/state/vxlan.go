package state

import (
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

type vxlanBinding struct {
	vni        uint64
	lastUpdate time.Time
}

type vxlanVNIExtra struct {
	operState      string
	floodVTEPCount *uint64
	lastUpdate     time.Time
}

func (e *vxlanVNIExtra) hasData() bool {
	return e.operState != "" || e.floodVTEPCount != nil
}

type vxlanTunnelRecord struct {
	iface           string
	operState       string
	adminState      string
	sourceInterface string
	sourceVTEP      string
	udpPort         *uint64
	vlanBindings    map[string]*vxlanBinding
	vrfBindings     map[string]*vxlanBinding
	vniExtras       map[uint64]*vxlanVNIExtra
	lastUpdate      time.Time
}

func (t *vxlanTunnelRecord) hasData() bool {
	return t.operState != "" || t.adminState != "" || t.sourceInterface != "" ||
		t.sourceVTEP != "" || t.udpPort != nil ||
		len(t.vlanBindings) > 0 || len(t.vrfBindings) > 0 || len(t.vniExtras) > 0
}

func (t *vxlanTunnelRecord) hasJournalState() bool {
	if t.operState != "" {
		return true
	}
	for _, ex := range t.vniExtras {
		if ex.operState != "" {
			return true
		}
	}
	return false
}

func (t *vxlanTunnelRecord) snapshotHeader() VXLANTunnel {
	return VXLANTunnel{
		Interface:       t.iface,
		OperState:       t.operState,
		AdminState:      t.adminState,
		SourceInterface: t.sourceInterface,
		SourceVTEP:      t.sourceVTEP,
		UDPPort:         cloneUintPtr(t.udpPort),
		VNIs:            []VXLANVNI{},
		LastUpdate:      t.lastUpdate,
	}
}

func (t *vxlanTunnelRecord) snapshotVNIs() ([]VXLANVNI, time.Time) {
	byVNI := make(map[uint64]VXLANVNI, len(t.vlanBindings)+len(t.vrfBindings)+len(t.vniExtras))
	for vlan, b := range t.vlanBindings {
		v := byVNI[b.vni]
		v.VNI = b.vni
		if v.Type == "" {
			v.Type = "l2"
		}
		if v.VLAN == "" || vlan < v.VLAN {
			v.VLAN = vlan
		}
		if b.lastUpdate.After(v.LastUpdate) {
			v.LastUpdate = b.lastUpdate
		}
		byVNI[b.vni] = v
	}
	for vrf, b := range t.vrfBindings {
		v := byVNI[b.vni]
		v.VNI = b.vni
		v.Type = "l3"
		if v.VRF == "" || vrf < v.VRF {
			v.VRF = vrf
		}
		if b.lastUpdate.After(v.LastUpdate) {
			v.LastUpdate = b.lastUpdate
		}
		byVNI[b.vni] = v
	}
	for vni, ex := range t.vniExtras {
		v := byVNI[vni]
		v.VNI = vni
		if v.Type == "" {
			v.Type = "l2"
		}
		v.OperState = ex.operState
		v.FloodVTEPCount = cloneUintPtr(ex.floodVTEPCount)
		if ex.lastUpdate.After(v.LastUpdate) {
			v.LastUpdate = ex.lastUpdate
		}
		byVNI[vni] = v
	}
	vnis := make([]VXLANVNI, 0, len(byVNI))
	maxTS := t.lastUpdate
	for _, v := range byVNI {
		vnis = append(vnis, v)
		if v.LastUpdate.After(maxTS) {
			maxTS = v.LastUpdate
		}
	}
	sort.Slice(vnis, func(i, j int) bool { return vnis[i].VNI < vnis[j].VNI })
	return vnis, maxTS
}

func (t *vxlanTunnelRecord) snapshot() VXLANTunnel {
	out := t.snapshotHeader()
	out.VNIs, out.LastUpdate = t.snapshotVNIs()
	out.L2VNICount, out.L3VNICount, out.VNIDownCount = countVXLANVNIs(out.VNIs)
	return out
}

func countMergedTunnelVNIs(tuns []*vxlanTunnelRecord) (l2, l3, down int) {
	var totalCap int
	for _, t := range tuns {
		totalCap += len(t.vlanBindings) + len(t.vrfBindings) + len(t.vniExtras)
	}
	if totalCap == 0 {
		return 0, 0, 0
	}
	type vniMeta struct {
		isL3      bool
		operState string
	}
	byVNI := make(map[uint64]vniMeta, totalCap)
	for _, t := range tuns {
		for _, b := range t.vlanBindings {
			if _, ok := byVNI[b.vni]; !ok {
				byVNI[b.vni] = vniMeta{}
			}
		}
		for _, b := range t.vrfBindings {
			m := byVNI[b.vni]
			m.isL3 = true
			byVNI[b.vni] = m
		}
		for vni, ex := range t.vniExtras {
			m := byVNI[vni]
			if m.operState == "" || (ex.operState != "" && ex.operState != "UP") {
				m.operState = ex.operState
			}
			byVNI[vni] = m
		}
	}
	for _, m := range byVNI {
		if m.isL3 {
			l3++
		} else {
			l2++
		}
		if m.operState != "" && m.operState != "UP" {
			down++
		}
	}
	return l2, l3, down
}

func countVXLANVNIs(vnis []VXLANVNI) (l2, l3, down int) {
	for _, v := range vnis {
		if v.Type == "l3" {
			l3++
		} else {
			l2++
		}
		if v.OperState != "" && v.OperState != "UP" {
			down++
		}
	}
	return l2, l3, down
}

type vxlanStore struct {
	store        *Store
	tunnels      map[string]*vxlanTunnelRecord
	remoteVTEPs  map[string]map[string]time.Time // vtepIP -> tunnelType -> lastUpdate
	pendingEvent bool
}

func (vs *vxlanStore) hasData() bool {
	return len(vs.tunnels) > 0 || len(vs.remoteVTEPs) > 0
}

func tunnelsHaveJournalState(m map[string]*vxlanTunnelRecord) bool {
	for _, t := range m {
		if t.hasJournalState() {
			return true
		}
	}
	return false
}

func (vs *vxlanStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	hadData := vs.hasData()
	var touched, journalDirty bool
	var latestTS time.Time
	for _, o := range batch {
		t, jd := vs.applyObs(o)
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
	wantsFull := vs.store.wantsFullSnapshot(semantic.DomainVXLAN)
	if !wantsFull && !journalDirty {
		return
	}
	dom := dev.domains[semantic.DomainVXLAN]
	if dom != nil && dom.connected && !dom.synced {
		vs.pendingEvent = true
		return
	}
	snap := vs.snapshot(dev)
	if snap.HasData() || hadData {
		at := latestTS
		if snap.LastUpdate.After(at) {
			at = snap.LastUpdate
		}
		ctx.events = append(ctx.events, Event{Kind: VXLANUpdate, Device: dev.Name, At: at, VXLAN: &snap})
	}
}

func (vs *vxlanStore) applyObs(o semantic.Observation) (touched, journalDirty bool) {
	if o.Delete && (o.Field == "" || o.Field == semantic.VXLANTunnelEntity) {
		return vs.applyDelete(o)
	}
	switch o.Field {
	case semantic.VXLANRemoteVTEP:
		return vs.applyRemoteVTEPObs(o)
	case semantic.VXLANOperState, semantic.VXLANAdminState,
		semantic.VXLANSourceInterface, semantic.VXLANSourceVTEP,
		semantic.VXLANUDPPort,
		semantic.VXLANVNIVlan, semantic.VXLANVNIVrf,
		semantic.VXLANVNIOperState, semantic.VXLANVNIFloodVTEPCount:
		return vs.applyTunnelObs(o)
	default:
		return false, false
	}
}

func (vs *vxlanStore) deleteTunnel(iface string) (touched, journalDirty bool) {
	if iface == "" {
		if len(vs.tunnels) == 0 {
			return false, false
		}
		jd := tunnelsHaveJournalState(vs.tunnels)
		vs.tunnels = nil
		return true, jd
	}
	t := vs.tunnels[iface]
	if t == nil {
		return false, false
	}
	jd := t.hasJournalState()
	delete(vs.tunnels, iface)
	return true, jd
}

func (vs *vxlanStore) deleteRemoteVTEP(ip, tunnelType string) (touched, journalDirty bool) {
	if len(vs.remoteVTEPs) == 0 {
		return false, false
	}
	if ip != "" {
		byType := vs.remoteVTEPs[ip]
		if byType == nil {
			return false, false
		}
		if tunnelType != "" {
			if _, ok := byType[tunnelType]; !ok {
				return false, false
			}
			delete(byType, tunnelType)
			if len(byType) == 0 {
				delete(vs.remoteVTEPs, ip)
				return true, true
			}
			return true, false
		}
		delete(vs.remoteVTEPs, ip)
		return true, true
	}
	if tunnelType != "" {
		for peerIP, byType := range vs.remoteVTEPs {
			if _, ok := byType[tunnelType]; !ok {
				continue
			}
			touched = true
			delete(byType, tunnelType)
			if len(byType) == 0 {
				delete(vs.remoteVTEPs, peerIP)
				journalDirty = true
			}
		}
		return touched, journalDirty
	}
	vs.remoteVTEPs = nil
	return true, true
}

func (vs *vxlanStore) applyDelete(o semantic.Observation) (touched, journalDirty bool) {
	switch o.Field {
	case semantic.VXLANTunnelEntity:
		return vs.deleteTunnel(o.Interface)
	case "":
		if o.Interface != "" {
			return vs.deleteTunnel(o.Interface)
		}
		if o.NeighborKey != "" {
			return vs.deleteRemoteVTEP(o.NeighborKey, o.Scope().Key)
		}
		if !vs.hasData() {
			return false, false
		}
		jd := len(vs.remoteVTEPs) > 0 || tunnelsHaveJournalState(vs.tunnels)
		vs.tunnels = nil
		vs.remoteVTEPs = nil
		return true, jd
	default:
		return false, false
	}
}

func (vs *vxlanStore) applyRemoteVTEPObs(o semantic.Observation) (touched, journalDirty bool) {
	tunnelType := o.Scope().Key
	if o.Delete {
		return vs.deleteRemoteVTEP(o.NeighborKey, tunnelType)
	}
	ip := o.NeighborKey
	if ip == "" {
		return false, false
	}
	if vs.remoteVTEPs == nil {
		vs.remoteVTEPs = map[string]map[string]time.Time{}
	}
	byType := vs.remoteVTEPs[ip]
	if byType == nil {
		byType = map[string]time.Time{}
		vs.remoteVTEPs[ip] = byType
		journalDirty = true
	}
	byType[tunnelType] = o.RecvTS
	return true, journalDirty
}

func vxlanVLANKey(o semantic.Observation) string {
	if sc := o.Scope(); sc.Key != "" {
		return sc.Key
	}
	return strings.TrimPrefix(o.NeighborKey, "vlan:")
}

func vxlanVRFKey(o semantic.Observation) string {
	if sc := o.Scope(); sc.NetworkInstance != "" {
		return sc.NetworkInstance
	}
	return strings.TrimPrefix(o.NeighborKey, "vrf:")
}

func vxlanVNIKey(o semantic.Observation) (uint64, bool) {
	raw := o.Scope().Key
	if raw == "" {
		raw = strings.TrimPrefix(o.NeighborKey, "vni:")
	}
	if raw == "" {
		return 0, false
	}
	v, err := strconv.ParseUint(raw, 10, 64)
	if err != nil {
		return 0, false
	}
	return v, true
}

func (vs *vxlanStore) applyTunnelObs(o semantic.Observation) (touched, journalDirty bool) {
	if o.Interface == "" {
		return false, false
	}
	t := vs.tunnels[o.Interface]
	var created bool
	if t == nil {
		if o.Delete {
			return false, false
		}
		if vs.tunnels == nil {
			vs.tunnels = map[string]*vxlanTunnelRecord{}
		}
		t = &vxlanTunnelRecord{iface: o.Interface}
		vs.tunnels[o.Interface] = t
		created = true
	}

	switch o.Field {
	case semantic.VXLANOperState:
		touched, journalDirty = setStrFieldWithChange(&t.operState, o)
	case semantic.VXLANAdminState:
		touched, _ = setStrFieldWithChange(&t.adminState, o)
	case semantic.VXLANSourceInterface:
		touched, _ = setStrFieldWithChange(&t.sourceInterface, o)
	case semantic.VXLANSourceVTEP:
		touched, _ = setStrFieldWithChange(&t.sourceVTEP, o)
	case semantic.VXLANUDPPort:
		touched, _ = setUintInPlace(&t.udpPort, o)
	case semantic.VXLANVNIVlan:
		vlan := vxlanVLANKey(o)
		if vlan == "" {
			break
		}
		if o.Delete {
			touched = deleteMapKey(t.vlanBindings, vlan)
			break
		}
		if t.vlanBindings == nil {
			t.vlanBindings = map[string]*vxlanBinding{}
		}
		b := t.vlanBindings[vlan]
		if b == nil {
			b = &vxlanBinding{}
			t.vlanBindings[vlan] = b
		}
		b.vni = o.Uint
		if o.RecvTS.After(b.lastUpdate) {
			b.lastUpdate = o.RecvTS
		}
		touched = true
	case semantic.VXLANVNIVrf:
		vrf := vxlanVRFKey(o)
		if vrf == "" {
			break
		}
		if o.Delete {
			touched = deleteMapKey(t.vrfBindings, vrf)
			break
		}
		if t.vrfBindings == nil {
			t.vrfBindings = map[string]*vxlanBinding{}
		}
		b := t.vrfBindings[vrf]
		if b == nil {
			b = &vxlanBinding{}
			t.vrfBindings[vrf] = b
		}
		b.vni = o.Uint
		if o.RecvTS.After(b.lastUpdate) {
			b.lastUpdate = o.RecvTS
		}
		touched = true
	case semantic.VXLANVNIOperState, semantic.VXLANVNIFloodVTEPCount:
		touched, journalDirty = applyVNIExtraObs(t, o)
	}

	if touched {
		if !t.hasData() {
			delete(vs.tunnels, o.Interface)
			if created {
				return false, false
			}
			return true, journalDirty
		}
		if o.RecvTS.After(t.lastUpdate) {
			t.lastUpdate = o.RecvTS
		}
	} else if created {
		delete(vs.tunnels, o.Interface)
	}
	return touched, journalDirty
}

func applyVNIExtraObs(t *vxlanTunnelRecord, o semantic.Observation) (touched, journalDirty bool) {
	vni, ok := vxlanVNIKey(o)
	if !ok {
		return false, false
	}
	ex := t.vniExtras[vni]
	var created bool
	if ex == nil {
		if o.Delete {
			return false, false
		}
		if t.vniExtras == nil {
			t.vniExtras = map[uint64]*vxlanVNIExtra{}
		}
		ex = &vxlanVNIExtra{}
		t.vniExtras[vni] = ex
		created = true
	}
	switch o.Field {
	case semantic.VXLANVNIOperState:
		touched, journalDirty = setStrFieldWithChange(&ex.operState, o)
	case semantic.VXLANVNIFloodVTEPCount:
		touched, _ = setUintInPlace(&ex.floodVTEPCount, o)
	}
	if touched {
		if !ex.hasData() {
			delete(t.vniExtras, vni)
			if created {
				return false, false
			}
			return true, journalDirty
		}
		if o.RecvTS.After(ex.lastUpdate) {
			ex.lastUpdate = o.RecvTS
		}
	} else if created {
		delete(t.vniExtras, vni)
	}
	return touched, journalDirty
}

func (vs *vxlanStore) Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event {
	var removedNonJournal, removedJournal bool
	for iface, t := range vs.tunnels {
		for vlan, b := range t.vlanBindings {
			if b.lastUpdate.Before(since) {
				delete(t.vlanBindings, vlan)
				removedNonJournal = true
			}
		}
		for vrf, b := range t.vrfBindings {
			if b.lastUpdate.Before(since) {
				delete(t.vrfBindings, vrf)
				removedNonJournal = true
			}
		}
		for vni, ex := range t.vniExtras {
			if ex.lastUpdate.Before(since) {
				if ex.operState != "" {
					removedJournal = true
				} else {
					removedNonJournal = true
				}
				delete(t.vniExtras, vni)
			}
		}
		if t.lastUpdate.Before(since) || !t.hasData() {
			if t.operState != "" {
				removedJournal = true
			} else {
				removedNonJournal = true
			}
			delete(vs.tunnels, iface)
		}
	}
	for ip, byType := range vs.remoteVTEPs {
		for tt, ts := range byType {
			if ts.Before(since) {
				delete(byType, tt)
				removedNonJournal = true
			}
		}
		if len(byType) == 0 {
			delete(vs.remoteVTEPs, ip)
			removedJournal = true
		}
	}

	pending := vs.pendingEvent
	vs.pendingEvent = false
	if ctx == nil || !ctx.hasSink {
		return nil
	}
	wantsFull := vs.store.wantsFullSnapshot(semantic.DomainVXLAN)
	if !pending && !removedJournal && (!wantsFull || !removedNonJournal) {
		return nil
	}
	snap := vs.snapshot(dev)
	return []Event{{Kind: VXLANUpdate, Device: dev.Name, At: now, VXLAN: &snap}}
}

func (vs *vxlanStore) Tick(_ *device, _ time.Time) []Event { return nil }

func (vs *vxlanStore) snapshot(dev *device) VXLANState {
	st := Unknown
	if dom := dev.domains[semantic.DomainVXLAN]; dom != nil {
		st = dom.state
	}
	out := VXLANState{
		Device:         dev.Name,
		TelemetryState: st,
		RemoteVTEPs:    make([]string, 0, len(vs.remoteVTEPs)),
		Tunnels:        make([]VXLANTunnel, 0, len(vs.tunnels)),
		VNIs:           []VXLANVNI{},
	}
	for _, t := range vs.tunnels {
		tun := t.snapshot()
		out.Tunnels = append(out.Tunnels, tun)
		if tun.LastUpdate.After(out.LastUpdate) {
			out.LastUpdate = tun.LastUpdate
		}
	}
	sort.Slice(out.Tunnels, func(i, j int) bool { return out.Tunnels[i].Interface < out.Tunnels[j].Interface })
	if len(out.Tunnels) > 0 {
		primary := out.Tunnels[0]
		out.Interface = primary.Interface
		out.OperState = primary.OperState
		out.AdminState = primary.AdminState
		out.SourceInterface = primary.SourceInterface
		out.SourceVTEP = primary.SourceVTEP
		out.UDPPort = cloneUintPtr(primary.UDPPort)
		if len(out.Tunnels) == 1 {
			out.VNIs = cloneVXLANVNIs(primary.VNIs)
			out.L2VNICount = primary.L2VNICount
			out.L3VNICount = primary.L3VNICount
			out.VNIDownCount = primary.VNIDownCount
		} else {
			out.VNIs = mergeTunnelVNIs(out.Tunnels)
			out.L2VNICount, out.L3VNICount, out.VNIDownCount = countVXLANVNIs(out.VNIs)
		}
	}

	for ip, byType := range vs.remoteVTEPs {
		out.RemoteVTEPs = append(out.RemoteVTEPs, ip)
		for _, ts := range byType {
			if ts.After(out.LastUpdate) {
				out.LastUpdate = ts
			}
		}
	}
	sort.Strings(out.RemoteVTEPs)
	out.RemoteVTEPCount = len(out.RemoteVTEPs)
	return out
}

func cloneVXLANVNIs(in []VXLANVNI) []VXLANVNI {
	out := make([]VXLANVNI, len(in))
	for i, v := range in {
		v.FloodVTEPCount = cloneUintPtr(v.FloodVTEPCount)
		out[i] = v
	}
	return out
}

func (vs *vxlanStore) snapshotFiltered(dev *device, includeVNIs, includeTunnels bool) VXLANState {
	if includeVNIs && includeTunnels {
		return vs.snapshot(dev)
	}
	st := Unknown
	if dom := dev.domains[semantic.DomainVXLAN]; dom != nil {
		st = dom.state
	}
	out := VXLANState{
		Device:         dev.Name,
		TelemetryState: st,
		RemoteVTEPs:    make([]string, 0, len(vs.remoteVTEPs)),
		Tunnels:        []VXLANTunnel{},
		VNIs:           []VXLANVNI{},
	}
	if len(vs.tunnels) > 0 {
		tuns := make([]*vxlanTunnelRecord, 0, len(vs.tunnels))
		for _, t := range vs.tunnels {
			tuns = append(tuns, t)
		}
		sort.Slice(tuns, func(i, j int) bool { return tuns[i].iface < tuns[j].iface })

		primary := tuns[0]
		out.Interface = primary.iface
		out.OperState = primary.operState
		out.AdminState = primary.adminState
		out.SourceInterface = primary.sourceInterface
		out.SourceVTEP = primary.sourceVTEP
		out.UDPPort = cloneUintPtr(primary.udpPort)

		if includeVNIs {
			if len(tuns) == 1 {
				out.VNIs, out.LastUpdate = primary.snapshotVNIs()
			} else {
				lists := make([][]VXLANVNI, len(tuns))
				for i, t := range tuns {
					vnis, maxTS := t.snapshotVNIs()
					lists[i] = vnis
					if maxTS.After(out.LastUpdate) {
						out.LastUpdate = maxTS
					}
				}
				out.VNIs = mergeVNILists(lists)
			}
			out.L2VNICount, out.L3VNICount, out.VNIDownCount = countVXLANVNIs(out.VNIs)
		} else {
			if includeTunnels {
				out.Tunnels = make([]VXLANTunnel, 0, len(tuns))
			}
			for _, t := range tuns {
				if t.lastUpdate.After(out.LastUpdate) {
					out.LastUpdate = t.lastUpdate
				}
				if includeTunnels {
					tun := t.snapshotHeader()
					tun.L2VNICount, tun.L3VNICount, tun.VNIDownCount = countMergedTunnelVNIs([]*vxlanTunnelRecord{t})
					out.Tunnels = append(out.Tunnels, tun)
				}
			}
			out.L2VNICount, out.L3VNICount, out.VNIDownCount = countMergedTunnelVNIs(tuns)
		}
	}

	for ip, byType := range vs.remoteVTEPs {
		out.RemoteVTEPs = append(out.RemoteVTEPs, ip)
		for _, ts := range byType {
			if ts.After(out.LastUpdate) {
				out.LastUpdate = ts
			}
		}
	}
	sort.Strings(out.RemoteVTEPs)
	out.RemoteVTEPCount = len(out.RemoteVTEPs)
	return out
}

func mergeTunnelVNIs(tunnels []VXLANTunnel) []VXLANVNI {
	lists := make([][]VXLANVNI, len(tunnels))
	for i, tun := range tunnels {
		lists[i] = tun.VNIs
	}
	return mergeVNILists(lists)
}

func mergeVNILists(lists [][]VXLANVNI) []VXLANVNI {
	byVNI := map[uint64]VXLANVNI{}
	for _, list := range lists {
		for _, v := range list {
			cur, ok := byVNI[v.VNI]
			if !ok {
				v.FloodVTEPCount = cloneUintPtr(v.FloodVTEPCount)
				byVNI[v.VNI] = v
				continue
			}
			if v.Type == "l3" {
				cur.Type = "l3"
			}
			if cur.VLAN == "" && v.VLAN != "" {
				cur.VLAN = v.VLAN
			}
			if cur.VRF == "" && v.VRF != "" {
				cur.VRF = v.VRF
			}
			if cur.OperState == "" || (v.OperState != "" && v.OperState != "UP") {
				cur.OperState = v.OperState
			}
			if cur.FloodVTEPCount == nil && v.FloodVTEPCount != nil {
				cur.FloodVTEPCount = cloneUintPtr(v.FloodVTEPCount)
			}
			if v.LastUpdate.After(cur.LastUpdate) {
				cur.LastUpdate = v.LastUpdate
			}
			byVNI[v.VNI] = cur
		}
	}
	out := make([]VXLANVNI, 0, len(byVNI))
	for _, v := range byVNI {
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].VNI < out[j].VNI })
	return out
}

// HasData reports whether VXLANState holds any VTI tunnel or remote VTEP telemetry.
func (v VXLANState) HasData() bool {
	return len(v.Tunnels) > 0 || len(v.RemoteVTEPs) > 0
}

func (vs *vxlanStore) promSummary(dev *device) VXLANPromSummary {
	st := Unknown
	if dom := dev.domains[semantic.DomainVXLAN]; dom != nil {
		st = dom.state
	}
	out := VXLANPromSummary{
		Device:          dev.Name,
		TelemetryState:  st,
		RemoteVTEPCount: len(vs.remoteVTEPs),
		hasData:         vs.hasData(),
	}
	if len(vs.tunnels) == 0 {
		return out
	}
	out.Tunnels = make([]VXLANPromTunnel, 0, len(vs.tunnels))
	var totalCap int
	for _, t := range vs.tunnels {
		out.Tunnels = append(out.Tunnels, VXLANPromTunnel{
			Interface: t.iface,
			OperState: t.operState,
		})
		totalCap += len(t.vlanBindings) + len(t.vrfBindings) + len(t.vniExtras)
	}
	if len(out.Tunnels) > 1 {
		sort.Slice(out.Tunnels, func(i, j int) bool { return out.Tunnels[i].Interface < out.Tunnels[j].Interface })
	}
	if totalCap == 0 {
		return out
	}
	vniIsL3 := make(map[uint64]bool, totalCap)
	for _, t := range vs.tunnels {
		for _, b := range t.vlanBindings {
			if _, ok := vniIsL3[b.vni]; !ok {
				vniIsL3[b.vni] = false
			}
		}
		for vni := range t.vniExtras {
			if _, ok := vniIsL3[vni]; !ok {
				vniIsL3[vni] = false
			}
		}
		for _, b := range t.vrfBindings {
			vniIsL3[b.vni] = true
		}
	}
	for _, isL3 := range vniIsL3 {
		if isL3 {
			out.L3VNICount++
		} else {
			out.L2VNICount++
		}
	}
	return out
}

// VXLAN returns a deep-copied snapshot of one device's VXLAN telemetry.
// Returns false when the device does not exist or does not have DomainVXLAN enabled.
func (s *Store) VXLAN(deviceName string) (VXLANState, bool) {
	return readDeviceDomain(s, deviceName, semantic.DomainVXLAN, func(dev *device, vs *vxlanStore) VXLANState {
		return vs.snapshot(dev)
	})
}

// AllVXLAN returns VXLAN telemetry sorted by device name for every device that
// has DomainVXLAN enabled and reported data.
func (s *Store) AllVXLAN() []VXLANState {
	return s.AllVXLANFiltered(nil, true, true)
}

// AllVXLANFiltered returns VXLAN telemetry sorted by device name for matching devices
// (or all devices when devices is nil), skipping VNI and/or tunnel slice cloning when
// includeVNIs or includeTunnels is false.
func (s *Store) AllVXLANFiltered(devices map[string]struct{}, includeVNIs, includeTunnels bool) []VXLANState {
	return readDeviceDomains(s, devices, semantic.DomainVXLAN, func(dev *device, vs *vxlanStore) VXLANState {
		return vs.snapshotFiltered(dev, includeVNIs, includeTunnels)
	})
}

// VXLANPromSummary returns a compact read-only VXLAN summary for Prometheus scrapes
// without copying/sorting VNI or remote VTEP slices.
func (s *Store) VXLANPromSummary(deviceName string) (VXLANPromSummary, bool) {
	return readDeviceDomain(s, deviceName, semantic.DomainVXLAN, func(dev *device, vs *vxlanStore) VXLANPromSummary {
		return vs.promSummary(dev)
	})
}

// AllVXLANPromSummaries returns compact read-only VXLAN summaries sorted by device
// name for every device that has DomainVXLAN enabled and reported data.
func (s *Store) AllVXLANPromSummaries() []VXLANPromSummary {
	return readAllDeviceDomains(s, semantic.DomainVXLAN, func(dev *device, vs *vxlanStore) VXLANPromSummary {
		return vs.promSummary(dev)
	})
}
