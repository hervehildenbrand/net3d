package state

import (
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

type ocMemoryRecord struct {
	physical   *uint64
	reserved   *uint64
	used       *uint64
	free       *uint64
	lastUpdate time.Time
}

func (m ocMemoryRecord) hasData() bool {
	return m.physical != nil || m.reserved != nil || m.used != nil || m.free != nil
}

type nodeMemRecord struct {
	node       string
	total      *uint64
	free       *uint64
	freeApp    *uint64
	reserved   *uint64
	lastUpdate time.Time
}

func (n *nodeMemRecord) hasData() bool {
	return n.total != nil || n.free != nil || n.freeApp != nil || n.reserved != nil
}

type resourcesStore struct {
	store        *Store
	cpus         map[string]*CPUCoreState
	compCPUs     map[string]*ComponentCPUState
	ocMem        ocMemoryRecord
	nodes        map[string]*nodeMemRecord
	pendingEvent bool
}

var cpuCoreFields = map[semantic.Field]func(*CPUCoreState) **float64{
	semantic.CPUTotalInstant:   func(c *CPUCoreState) **float64 { return &c.TotalInstant },
	semantic.CPUTotalAvg:       func(c *CPUCoreState) **float64 { return &c.TotalAvg },
	semantic.CPUTotalMin:       func(c *CPUCoreState) **float64 { return &c.TotalMin },
	semantic.CPUTotalMax:       func(c *CPUCoreState) **float64 { return &c.TotalMax },
	semantic.CPUUserInstant:    func(c *CPUCoreState) **float64 { return &c.UserInstant },
	semantic.CPUUserAvg:        func(c *CPUCoreState) **float64 { return &c.UserAvg },
	semantic.CPUUserMin:        func(c *CPUCoreState) **float64 { return &c.UserMin },
	semantic.CPUUserMax:        func(c *CPUCoreState) **float64 { return &c.UserMax },
	semantic.CPUKernelInstant:  func(c *CPUCoreState) **float64 { return &c.KernelInstant },
	semantic.CPUKernelAvg:      func(c *CPUCoreState) **float64 { return &c.KernelAvg },
	semantic.CPUKernelMin:      func(c *CPUCoreState) **float64 { return &c.KernelMin },
	semantic.CPUKernelMax:      func(c *CPUCoreState) **float64 { return &c.KernelMax },
	semantic.CPUIdleInstant:    func(c *CPUCoreState) **float64 { return &c.IdleInstant },
	semantic.CPUIdleAvg:        func(c *CPUCoreState) **float64 { return &c.IdleAvg },
	semantic.CPUIdleMin:        func(c *CPUCoreState) **float64 { return &c.IdleMin },
	semantic.CPUIdleMax:        func(c *CPUCoreState) **float64 { return &c.IdleMax },
	semantic.CPUWaitInstant:    func(c *CPUCoreState) **float64 { return &c.WaitInstant },
	semantic.CPUWaitAvg:        func(c *CPUCoreState) **float64 { return &c.WaitAvg },
	semantic.CPUWaitMin:        func(c *CPUCoreState) **float64 { return &c.WaitMin },
	semantic.CPUWaitMax:        func(c *CPUCoreState) **float64 { return &c.WaitMax },
	semantic.CPUNiceInstant:    func(c *CPUCoreState) **float64 { return &c.NiceInstant },
	semantic.CPUNiceAvg:        func(c *CPUCoreState) **float64 { return &c.NiceAvg },
	semantic.CPUNiceMin:        func(c *CPUCoreState) **float64 { return &c.NiceMin },
	semantic.CPUNiceMax:        func(c *CPUCoreState) **float64 { return &c.NiceMax },
	semantic.CPUSoftIRQInstant: func(c *CPUCoreState) **float64 { return &c.SoftIRQInstant },
	semantic.CPUSoftIRQAvg:     func(c *CPUCoreState) **float64 { return &c.SoftIRQAvg },
	semantic.CPUSoftIRQMin:     func(c *CPUCoreState) **float64 { return &c.SoftIRQMin },
	semantic.CPUSoftIRQMax:     func(c *CPUCoreState) **float64 { return &c.SoftIRQMax },
	semantic.CPUHardIRQInstant: func(c *CPUCoreState) **float64 { return &c.HardIRQInstant },
	semantic.CPUHardIRQAvg:     func(c *CPUCoreState) **float64 { return &c.HardIRQAvg },
	semantic.CPUHardIRQMin:     func(c *CPUCoreState) **float64 { return &c.HardIRQMin },
	semantic.CPUHardIRQMax:     func(c *CPUCoreState) **float64 { return &c.HardIRQMax },
}

var compCPUFieldsMap = map[semantic.Field]func(*ComponentCPUState) **float64{
	semantic.CompCPUInstant: func(c *ComponentCPUState) **float64 { return &c.InstantPct },
	semantic.CompCPUAvg:     func(c *ComponentCPUState) **float64 { return &c.AvgPct },
	semantic.CompCPUMin:     func(c *ComponentCPUState) **float64 { return &c.MinPct },
	semantic.CompCPUMax:     func(c *ComponentCPUState) **float64 { return &c.MaxPct },
}

func clampPct(v float64) (float64, bool) {
	if math.IsNaN(v) {
		return 0, false
	}
	if v <= 0 {
		return 0, true
	}
	if v > 100 {
		return 100, true
	}
	return v, true
}

func setClampedPct(dst **float64, o semantic.Observation) bool {
	if o.Delete {
		*dst = nil
		return true
	}
	v, ok := clampPct(o.Float)
	if !ok {
		return false
	}
	setFloatPtrInPlace(dst, v)
	return true
}

func cpuCoreHasData(c *CPUCoreState) bool {
	return c.TotalInstant != nil || c.TotalAvg != nil || c.TotalMin != nil || c.TotalMax != nil ||
		c.UserInstant != nil || c.UserAvg != nil || c.UserMin != nil || c.UserMax != nil ||
		c.KernelInstant != nil || c.KernelAvg != nil || c.KernelMin != nil || c.KernelMax != nil ||
		c.IdleInstant != nil || c.IdleAvg != nil || c.IdleMin != nil || c.IdleMax != nil ||
		c.WaitInstant != nil || c.WaitAvg != nil || c.WaitMin != nil || c.WaitMax != nil ||
		c.NiceInstant != nil || c.NiceAvg != nil || c.NiceMin != nil || c.NiceMax != nil ||
		c.SoftIRQInstant != nil || c.SoftIRQAvg != nil || c.SoftIRQMin != nil || c.SoftIRQMax != nil ||
		c.HardIRQInstant != nil || c.HardIRQAvg != nil || c.HardIRQMin != nil || c.HardIRQMax != nil
}

func compCPUHasData(c *ComponentCPUState) bool {
	return c.InstantPct != nil || c.AvgPct != nil || c.MinPct != nil || c.MaxPct != nil
}

func cloneCPUCore(c CPUCoreState) CPUCoreState {
	cp := c
	cp.TotalInstant = cloneFloatPtr(c.TotalInstant)
	cp.TotalAvg = cloneFloatPtr(c.TotalAvg)
	cp.TotalMin = cloneFloatPtr(c.TotalMin)
	cp.TotalMax = cloneFloatPtr(c.TotalMax)
	cp.UserInstant = cloneFloatPtr(c.UserInstant)
	cp.UserAvg = cloneFloatPtr(c.UserAvg)
	cp.UserMin = cloneFloatPtr(c.UserMin)
	cp.UserMax = cloneFloatPtr(c.UserMax)
	cp.KernelInstant = cloneFloatPtr(c.KernelInstant)
	cp.KernelAvg = cloneFloatPtr(c.KernelAvg)
	cp.KernelMin = cloneFloatPtr(c.KernelMin)
	cp.KernelMax = cloneFloatPtr(c.KernelMax)
	cp.IdleInstant = cloneFloatPtr(c.IdleInstant)
	cp.IdleAvg = cloneFloatPtr(c.IdleAvg)
	cp.IdleMin = cloneFloatPtr(c.IdleMin)
	cp.IdleMax = cloneFloatPtr(c.IdleMax)
	cp.WaitInstant = cloneFloatPtr(c.WaitInstant)
	cp.WaitAvg = cloneFloatPtr(c.WaitAvg)
	cp.WaitMin = cloneFloatPtr(c.WaitMin)
	cp.WaitMax = cloneFloatPtr(c.WaitMax)
	cp.NiceInstant = cloneFloatPtr(c.NiceInstant)
	cp.NiceAvg = cloneFloatPtr(c.NiceAvg)
	cp.NiceMin = cloneFloatPtr(c.NiceMin)
	cp.NiceMax = cloneFloatPtr(c.NiceMax)
	cp.SoftIRQInstant = cloneFloatPtr(c.SoftIRQInstant)
	cp.SoftIRQAvg = cloneFloatPtr(c.SoftIRQAvg)
	cp.SoftIRQMin = cloneFloatPtr(c.SoftIRQMin)
	cp.SoftIRQMax = cloneFloatPtr(c.SoftIRQMax)
	cp.HardIRQInstant = cloneFloatPtr(c.HardIRQInstant)
	cp.HardIRQAvg = cloneFloatPtr(c.HardIRQAvg)
	cp.HardIRQMin = cloneFloatPtr(c.HardIRQMin)
	cp.HardIRQMax = cloneFloatPtr(c.HardIRQMax)
	return cp
}

func cloneComponentCPU(c ComponentCPUState) ComponentCPUState {
	cp := c
	cp.InstantPct = cloneFloatPtr(c.InstantPct)
	cp.AvgPct = cloneFloatPtr(c.AvgPct)
	cp.MinPct = cloneFloatPtr(c.MinPct)
	cp.MaxPct = cloneFloatPtr(c.MaxPct)
	return cp
}

func (rs *resourcesStore) hasData() bool {
	return len(rs.cpus) > 0 || len(rs.compCPUs) > 0 || rs.ocMem.hasData() || len(rs.nodes) > 0
}

func (rs *resourcesStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	hadData := rs.hasData()
	var touched bool
	var latestTS time.Time
	for _, o := range batch {
		if rs.applyObs(o) {
			touched = true
			if o.RecvTS.After(latestTS) {
				latestTS = o.RecvTS
			}
		}
	}
	if !ctx.hasSink || !touched || !rs.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainResources) {
		return
	}
	dom := dev.domains[semantic.DomainResources]
	if dom != nil && dom.connected && !dom.synced {
		rs.pendingEvent = true
		return
	}
	snap := rs.snapshot(dev)
	if snap.HasData() || hadData {
		at := latestTS
		if snap.LastUpdate.After(at) {
			at = snap.LastUpdate
		}
		ctx.events = append(ctx.events, Event{Kind: ResourcesUpdate, Device: dev.Name, At: at, Resources: &snap})
	}
}

func (rs *resourcesStore) Tick(_ *device, _ time.Time) []Event { return nil }

func applyPctEntry[T any](
	m *map[string]*T,
	key string,
	o semantic.Observation,
	newEntry func(string) *T,
	lastUpd func(*T) *time.Time,
	acc func(*T) **float64,
	hasData func(*T) bool,
) bool {
	if key == "" {
		return false
	}
	entry := (*m)[key]
	if entry == nil {
		if o.Delete {
			return false
		}
		entry = newEntry(key)
		if !setClampedPct(acc(entry), o) {
			return false
		}
		if *m == nil {
			*m = map[string]*T{}
		}
		*lastUpd(entry) = o.RecvTS
		(*m)[key] = entry
		return true
	}
	if ts := lastUpd(entry); o.RecvTS.After(*ts) {
		*ts = o.RecvTS
	}
	updated := setClampedPct(acc(entry), o)
	if !hasData(entry) {
		delete(*m, key)
	}
	return updated
}

func (rs *resourcesStore) applyObs(o semantic.Observation) bool {
	if o.Delete && (o.Field == "" || o.Field == semantic.CompCPUEntity || o.Field == semantic.NodeMemEntity) {
		return rs.applyEntityDelete(o)
	}
	if acc, ok := cpuCoreFields[o.Field]; ok {
		return applyPctEntry(
			&rs.cpus, o.NeighborKey, o,
			func(k string) *CPUCoreState { return &CPUCoreState{Index: k} },
			func(c *CPUCoreState) *time.Time { return &c.LastUpdate },
			acc, cpuCoreHasData,
		)
	}
	if acc, ok := compCPUFieldsMap[o.Field]; ok {
		return applyPctEntry(
			&rs.compCPUs, o.Interface, o,
			func(k string) *ComponentCPUState { return &ComponentCPUState{Name: k} },
			func(c *ComponentCPUState) *time.Time { return &c.LastUpdate },
			acc, compCPUHasData,
		)
	}
	switch o.Field {
	case semantic.MemPhysical:
		return rs.applyOCMem(&rs.ocMem.physical, o)
	case semantic.MemReserved:
		return rs.applyOCMem(&rs.ocMem.reserved, o)
	case semantic.MemUsed:
		return rs.applyOCMem(&rs.ocMem.used, o)
	case semantic.MemFree:
		return rs.applyOCMem(&rs.ocMem.free, o)
	case semantic.NodeMemTotal, semantic.NodeMemFree, semantic.NodeMemFreeApp, semantic.NodeMemReserved:
		return rs.applyNodeMem(o)
	}
	return false
}

func deleteMapKey[K comparable, V any](m map[K]V, k K) bool {
	if _, ok := m[k]; !ok {
		return false
	}
	delete(m, k)
	return true
}

func (rs *resourcesStore) applyEntityDelete(o semantic.Observation) bool {
	switch o.Field {
	case semantic.CompCPUEntity:
		return o.Interface != "" && deleteMapKey(rs.compCPUs, o.Interface)
	case semantic.NodeMemEntity:
		return o.Interface != "" && deleteMapKey(rs.nodes, o.Interface)
	case "":
		switch {
		case o.NeighborKey != "":
			return deleteMapKey(rs.cpus, o.NeighborKey)
		case o.Interface != "":
			removed := deleteMapKey(rs.compCPUs, o.Interface)
			if deleteMapKey(rs.nodes, o.Interface) {
				removed = true
			}
			return removed
		default:
			if !rs.ocMem.hasData() {
				return false
			}
			rs.ocMem = ocMemoryRecord{}
			return true
		}
	default:
		return false
	}
}

func (rs *resourcesStore) applyOCMem(dst **uint64, o semantic.Observation) bool {
	had := rs.ocMem.hasData()
	if o.Delete && !had {
		return false
	}
	setUintObs(dst, o)
	if o.RecvTS.After(rs.ocMem.lastUpdate) {
		rs.ocMem.lastUpdate = o.RecvTS
	}
	if !rs.ocMem.hasData() {
		rs.ocMem = ocMemoryRecord{}
		return had
	}
	return true
}

func (rs *resourcesStore) applyNodeMem(o semantic.Observation) bool {
	if o.Interface == "" {
		return false
	}
	n := rs.nodes[o.Interface]
	if n == nil {
		if o.Delete {
			return false
		}
		if rs.nodes == nil {
			rs.nodes = map[string]*nodeMemRecord{}
		}
		n = &nodeMemRecord{node: o.Interface}
		rs.nodes[o.Interface] = n
	}
	if o.RecvTS.After(n.lastUpdate) {
		n.lastUpdate = o.RecvTS
	}
	switch o.Field {
	case semantic.NodeMemTotal:
		setUintObs(&n.total, o)
	case semantic.NodeMemFree:
		setUintObs(&n.free, o)
	case semantic.NodeMemFreeApp:
		setUintObs(&n.freeApp, o)
	case semantic.NodeMemReserved:
		setUintObs(&n.reserved, o)
	}
	if !n.hasData() {
		delete(rs.nodes, o.Interface)
	}
	return true
}

func lessCPUIndex(a, b string) bool {
	if a == b {
		return false
	}
	if a == "ALL" {
		return true
	}
	if b == "ALL" {
		return false
	}
	ua, erra := strconv.ParseUint(a, 10, 64)
	ub, errb := strconv.ParseUint(b, 10, 64)
	switch {
	case erra == nil && errb == nil:
		if ua != ub {
			return ua < ub
		}
		return a < b
	case erra == nil:
		return true
	case errb == nil:
		return false
	default:
		return a < b
	}
}

func computeCPUTotalPct(cores []CPUCoreState) *float64 {
	var sum float64
	var count int
	for i := range cores {
		c := &cores[i]
		v := c.TotalInstant
		if v == nil {
			v = c.TotalAvg
		}
		if c.Index == "ALL" {
			if v != nil {
				return cloneFloatPtr(v)
			}
			continue
		}
		if v != nil {
			sum += *v
			count++
		}
	}
	if count == 0 {
		return nil
	}
	return floatPtr(sum / float64(count))
}

func memoryUtilization(total, used *uint64) *float64 {
	if total == nil || *total == 0 || used == nil {
		return nil
	}
	pct, ok := clampPct(float64(*used) / float64(*total) * 100)
	if !ok {
		return nil
	}
	return &pct
}

func isJunosPlatform(platform string) bool {
	return platform == "juniper-junos" || platform == "juniper-junos-evo" || platform == "juniper-junos-acx"
}

func usesControllerCardMemory(platform string) bool {
	return platform == "juniper-junos" || platform == "juniper-junos-evo"
}

func controllerCardMemoryBetter(a, b *hwComponent) bool {
	aPri := strings.EqualFold(a.redundantRole, "PRIMARY")
	bPri := strings.EqualFold(b.redundantRole, "PRIMARY")
	if aPri != bPri {
		return aPri
	}
	aAct := strings.EqualFold(a.operStatus, "ACTIVE")
	bAct := strings.EqualFold(b.operStatus, "ACTIVE")
	if aAct != bAct {
		return aAct
	}
	return a.name < b.name
}

// activeControllerCardMem returns the active Routing Engine's (available, utilized)
// memory bytes from DomainHardware on Junos MX/PTX platforms with zero allocations.
func activeControllerCardMem(dev *device) (total, used uint64, ts time.Time, ok bool) {
	if !usesControllerCardMemory(dev.Platform) {
		return 0, 0, time.Time{}, false
	}
	hs := domainStoreOf[*hardwareStore](dev, semantic.DomainHardware)
	if hs == nil {
		return 0, 0, time.Time{}, false
	}
	var chosen *hwComponent
	for _, c := range hs.components {
		if c.compType != "CONTROLLER_CARD" || c.memoryAvailable == nil || *c.memoryAvailable == 0 || c.memoryUtilized == nil {
			continue
		}
		if chosen == nil || controllerCardMemoryBetter(c, chosen) {
			chosen = c
		}
	}
	if chosen == nil {
		return 0, 0, time.Time{}, false
	}
	return *chosen.memoryAvailable, *chosen.memoryUtilized, chosen.lastUpdate, true
}

// selectControllerCardMemory derives Routing Engine memory from DomainHardware's
// active CONTROLLER_CARD component (e.g. Routing Engine0 on MX204, RE0 on PTX EVO),
// which matches CLI `show chassis routing-engine` and SNMP jnxOperatingBuffer.
func selectControllerCardMemory(dev *device) (MemoryState, time.Time, bool) {
	total, used, ts, ok := activeControllerCardMem(dev)
	if !ok {
		return MemoryState{}, time.Time{}, false
	}
	out := MemoryState{
		TotalBytes:     &total,
		UsedBytes:      &used,
		UtilizationPct: memoryUtilization(&total, &used),
	}
	if total >= used {
		free := total - used
		out.FreeBytes = &free
	}
	return out, ts, true
}

func rollupOCMemory(m ocMemoryRecord, platform string) MemoryState {
	out := MemoryState{
		TotalBytes:    cloneUintPtr(m.physical),
		ReservedBytes: cloneUintPtr(m.reserved),
	}
	// Junos /system/memory/state/used is unreliable across all three families:
	// FreeBSD Junos 23.4 (MX204, ACX5448) reports a narrow ~4% subset, while
	// Junos Evolved (PTX) includes Linux page cache (~50% vs ~17% RE utilization).
	// Keep physical + reserved and leave usage fields nil (like EOS 4.28); MX204
	// and PTX EVO populate authoritative RE memory from CONTROLLER_CARD hardware.
	if isJunosPlatform(platform) {
		return out
	}
	out.FreeBytes = cloneUintPtr(m.free)
	switch {
	case m.used != nil:
		out.UsedBytes = cloneUintPtr(m.used)
	case m.physical != nil && m.free != nil && *m.physical >= *m.free:
		u := *m.physical - *m.free
		out.UsedBytes = &u
	}
	out.UtilizationPct = memoryUtilization(out.TotalBytes, out.UsedBytes)
	return out
}

func buildNodeMemoryState(n *nodeMemRecord) NodeMemoryState {
	nm := NodeMemoryState{
		Node:          n.node,
		TotalBytes:    cloneUintPtr(n.total),
		FreeBytes:     cloneUintPtr(n.free),
		FreeAppBytes:  cloneUintPtr(n.freeApp),
		ReservedBytes: cloneUintPtr(n.reserved),
		LastUpdate:    n.lastUpdate,
	}
	if n.total != nil && n.free != nil && *n.total >= *n.free {
		u := *n.total - *n.free
		nm.UsedBytes = &u
	}
	nm.UtilizationPct = memoryUtilization(nm.TotalBytes, nm.UsedBytes)
	return nm
}

func isRPNode(node string) bool {
	return strings.Contains(node, "RP") || strings.Contains(node, "RSP")
}

func selectPrimaryNodeMemory(nodes []NodeMemoryState) MemoryState {
	if len(nodes) == 0 {
		return MemoryState{}
	}
	var chosen *NodeMemoryState
	for i := range nodes {
		n := &nodes[i]
		if n.TotalBytes != nil && *n.TotalBytes > 0 && isRPNode(n.Node) {
			chosen = n
			break
		}
	}
	if chosen == nil {
		for i := range nodes {
			n := &nodes[i]
			if n.TotalBytes != nil && *n.TotalBytes > 0 {
				chosen = n
				break
			}
		}
	}
	if chosen == nil {
		for i := range nodes {
			if isRPNode(nodes[i].Node) {
				chosen = &nodes[i]
				break
			}
		}
	}
	if chosen == nil {
		chosen = &nodes[0]
	}
	return MemoryState{
		TotalBytes:     cloneUintPtr(chosen.TotalBytes),
		ReservedBytes:  cloneUintPtr(chosen.ReservedBytes),
		UsedBytes:      cloneUintPtr(chosen.UsedBytes),
		FreeBytes:      cloneUintPtr(chosen.FreeBytes),
		UtilizationPct: cloneFloatPtr(chosen.UtilizationPct),
	}
}

func (rs *resourcesStore) snapshot(dev *device) DeviceResources {
	domState := Unknown
	if dom := dev.domains[semantic.DomainResources]; dom != nil {
		domState = dom.state
	}
	res := DeviceResources{
		Device:         dev.Name,
		CPUCores:       make([]CPUCoreState, 0, len(rs.cpus)),
		ComponentCPUs:  make([]ComponentCPUState, 0, len(rs.compCPUs)),
		TelemetryState: domState,
	}

	for _, c := range rs.cpus {
		if c.LastUpdate.After(res.LastUpdate) {
			res.LastUpdate = c.LastUpdate
		}
		res.CPUCores = append(res.CPUCores, cloneCPUCore(*c))
	}
	sort.Slice(res.CPUCores, func(i, j int) bool {
		return lessCPUIndex(res.CPUCores[i].Index, res.CPUCores[j].Index)
	})
	res.CPUTotalPct = computeCPUTotalPct(res.CPUCores)

	for _, cc := range rs.compCPUs {
		if cc.LastUpdate.After(res.LastUpdate) {
			res.LastUpdate = cc.LastUpdate
		}
		res.ComponentCPUs = append(res.ComponentCPUs, cloneComponentCPU(*cc))
	}
	sort.Slice(res.ComponentCPUs, func(i, j int) bool {
		return res.ComponentCPUs[i].Name < res.ComponentCPUs[j].Name
	})

	if len(rs.nodes) > 0 {
		res.NodeMemory = make([]NodeMemoryState, 0, len(rs.nodes))
		for _, n := range rs.nodes {
			if n.lastUpdate.After(res.LastUpdate) {
				res.LastUpdate = n.lastUpdate
			}
			res.NodeMemory = append(res.NodeMemory, buildNodeMemoryState(n))
		}
		sort.Slice(res.NodeMemory, func(i, j int) bool {
			return res.NodeMemory[i].Node < res.NodeMemory[j].Node
		})
	}

	if mem, ts, ok := selectControllerCardMemory(dev); ok {
		if ts.After(res.LastUpdate) {
			res.LastUpdate = ts
		}
		res.Memory = mem
	} else if rs.ocMem.hasData() {
		if rs.ocMem.lastUpdate.After(res.LastUpdate) {
			res.LastUpdate = rs.ocMem.lastUpdate
		}
		res.Memory = rollupOCMemory(rs.ocMem, dev.Platform)
	} else if len(res.NodeMemory) > 0 {
		res.Memory = selectPrimaryNodeMemory(res.NodeMemory)
	}

	return res
}

// HasData reports whether Memory holds any reported memory telemetry.
func (m MemoryState) HasData() bool {
	return m.TotalBytes != nil || m.ReservedBytes != nil || m.UsedBytes != nil || m.FreeBytes != nil
}

// HasData reports whether DeviceResources holds any CPU or memory telemetry.
func (r DeviceResources) HasData() bool {
	return r.CPUTotalPct != nil || len(r.CPUCores) > 0 || len(r.ComponentCPUs) > 0 ||
		r.Memory.HasData() || len(r.NodeMemory) > 0
}

func pruneBefore[K comparable, T any](m map[K]*T, since time.Time, lastUpd func(*T) time.Time) bool {
	var removed bool
	for k, v := range m {
		if lastUpd(v).Before(since) {
			delete(m, k)
			removed = true
		}
	}
	return removed
}

func (rs *resourcesStore) Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event {
	removed := pruneBefore(rs.cpus, since, func(c *CPUCoreState) time.Time { return c.LastUpdate })
	if pruneBefore(rs.compCPUs, since, func(c *ComponentCPUState) time.Time { return c.LastUpdate }) {
		removed = true
	}
	if pruneBefore(rs.nodes, since, func(n *nodeMemRecord) time.Time { return n.lastUpdate }) {
		removed = true
	}
	if rs.ocMem.hasData() && rs.ocMem.lastUpdate.Before(since) {
		rs.ocMem = ocMemoryRecord{}
		removed = true
	}
	pending := rs.pendingEvent
	rs.pendingEvent = false
	if (!removed && !pending) || ctx == nil || !ctx.hasSink || !rs.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainResources) {
		return nil
	}
	snap := rs.snapshot(dev)
	return []Event{{Kind: ResourcesUpdate, Device: dev.Name, At: now, Resources: &snap}}
}

func (s *Store) resourcesOf(dev *device) DeviceResources {
	rs := domainStoreOf[*resourcesStore](dev, semantic.DomainResources)
	if rs == nil {
		return DeviceResources{
			Device:         dev.Name,
			CPUCores:       []CPUCoreState{},
			ComponentCPUs:  []ComponentCPUState{},
			TelemetryState: Unknown,
		}
	}
	return rs.snapshot(dev)
}

// Resources returns a deep-copied snapshot of one device's CPU and memory telemetry.
func (s *Store) Resources(deviceName string) (DeviceResources, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return DeviceResources{}, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return DeviceResources{}, false
	}
	return s.resourcesOf(dev), true
}

// AllResources returns resource telemetry sorted by device name for every device
// that has reported CPU or memory telemetry.
func (s *Store) AllResources() []DeviceResources {
	devs := s.sortedDevices()
	out := make([]DeviceResources, 0, len(devs))
	for _, dev := range devs {
		dev.mu.RLock()
		if !dev.removed {
			res := s.resourcesOf(dev)
			if res.HasData() {
				out = append(out, res)
			}
		}
		dev.mu.RUnlock()
	}
	return out
}
