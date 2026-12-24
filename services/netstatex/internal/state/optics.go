package state

import (
	"math"
	"sort"
	"strings"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

type opticEntity struct {
	Optic
	channels    map[int]*OpticChannel
	moduleLevel bool // lane 0 holds a module-level reading (Junos single-lane modules), superseded by the first real lane
}

type opticDOMOverlay struct {
	thresholds   OpticThresholds
	temperatureC *float64
	channels     map[int]*OpticChannel
	lastUpdate   time.Time
}

type opticsStore struct {
	store        *Store
	optics       map[string]*opticEntity     // by component name; read back under opticInterface
	opticDOM     map[string]*opticDOMOverlay // by interface name (Junos native /junos/system/linecard/optics)
	compToIface  map[string]string           // lazy cached component -> resolved interface name
	ifaceToComp  map[string]string           // lazy cached unique interface -> component name
	indexDirty   bool
	lastIfaceGen uint64
	pendingSync  map[string]struct{} // components touched during pre-sync burst
}

func (os *opticsStore) ensurePortIndexLocked(dev *device) {
	if dev.TransceiverPort == nil || dev.ifaces == nil {
		os.compToIface = nil
		os.ifaceToComp = nil
		os.indexDirty = false
		return
	}
	if !os.indexDirty && os.compToIface != nil && os.lastIfaceGen == dev.ifaces.gen {
		return
	}
	resolved := os.buildOpticPortIndex(dev)
	os.compToIface = resolved
	os.lastIfaceGen = dev.ifaces.gen
	os.indexDirty = false
	if len(resolved) == 0 {
		os.ifaceToComp = nil
		return
	}
	rev := make(map[string]string, len(resolved))
	for comp, iface := range resolved {
		if iface != comp {
			rev[iface] = comp
		}
	}
	os.ifaceToComp = rev
}

func (os *opticsStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	dom := dev.domains[semantic.DomainOptics]
	preSync := dom != nil && dom.connected && !dom.synced
	wantsFull := ctx.hasSink && os.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainOptics)

	var touched map[*opticEntity]bool
	var newlyPresent map[*opticEntity]bool
	var order []*opticEntity
	for _, o := range batch {
		wasPresent := false
		if !o.Scope().ByInterface {
			if prev := os.optics[o.Interface]; prev != nil {
				wasPresent = prev.Present
			}
		}
		op, removed := os.applyOptic(dev, o)
		if removed {
			if os.pendingSync != nil {
				delete(os.pendingSync, o.Interface)
			}
			if ctx.hasSink {
				ctx.events = append(ctx.events, Event{
					Kind: OpticUpdate, Device: dev.Name, At: o.RecvTS, Removed: true,
					Optic: &Optic{Device: dev.Name, Interface: os.opticInterfaceCached(dev, o.Interface), Component: o.Interface},
				})
			}
			continue
		}
		if op != nil {
			if !wasPresent && op.Present {
				if newlyPresent == nil {
					newlyPresent = map[*opticEntity]bool{}
				}
				newlyPresent[op] = true
			}
			if preSync {
				if op.Present {
					if os.pendingSync == nil {
						os.pendingSync = map[string]struct{}{}
					}
					os.pendingSync[op.Interface] = struct{}{}
				}
				continue
			}
			if !wantsFull && !newlyPresent[op] {
				continue
			}
			if touched == nil {
				touched = map[*opticEntity]bool{}
			}
			if !touched[op] {
				touched[op] = true
				order = append(order, op)
			}
		}
	}
	if !ctx.hasSink || preSync {
		return
	}
	for _, op := range order {
		if os.optics[op.Interface] != op || !op.Present {
			continue // removed later in this same batch, or still hidden
		}
		snap := os.snapshotOpticWithName(dev, op, os.opticInterfaceCached(dev, op.Interface))
		ctx.events = append(ctx.events, Event{Kind: OpticUpdate, Device: dev.Name, At: op.LastUpdate, Optic: &snap})
	}
}

func (os *opticsStore) Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event {
	var events []Event
	pending := os.pendingSync
	os.pendingSync = nil
	for name, op := range os.optics {
		if op.LastUpdate.Before(since) {
			wasVisible := op.Present
			iface := os.opticInterfaceCached(dev, name)
			delete(os.optics, name)
			delete(pending, name)
			os.indexDirty = true
			if wasVisible {
				events = append(events, Event{
					Kind: OpticUpdate, Device: dev.Name, At: now, Removed: true,
					Optic: &Optic{Device: dev.Name, Interface: iface, Component: name},
				})
			}
		}
	}
	for name, ov := range os.opticDOM {
		if ov.lastUpdate.Before(since) {
			delete(os.opticDOM, name)
		}
	}
	if ctx != nil && ctx.hasSink && len(pending) > 0 {
		os.ensurePortIndexLocked(dev)
		names := make([]string, 0, len(pending))
		for name := range pending {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			op := os.optics[name]
			if op == nil || !op.Present {
				continue
			}
			snap := os.snapshotOpticWithName(dev, op, os.opticInterfaceCached(dev, op.Interface))
			events = append(events, Event{Kind: OpticUpdate, Device: dev.Name, At: op.LastUpdate, Optic: &snap})
		}
	}
	return events
}

func (os *opticsStore) opticInterfaceCached(dev *device, component string) string {
	if dev.TransceiverPort == nil || dev.ifaces == nil {
		return component
	}
	os.ensurePortIndexLocked(dev)
	if mapped, ok := os.compToIface[component]; ok {
		return mapped
	}
	return os.opticInterface(dev, component)
}

func (os *opticsStore) Tick(_ *device, _ time.Time) []Event { return nil }

// applyOptic returns the touched optic, or removed=true when a previously
// visible module is gone (an entity delete, or present reported as anything
// but PRESENT). An entity is created hidden (Present false) for any leaf of
// an unknown component, because EOS sends a module's identity leaves in an
// earlier notification than present, and an empty cage sends form-factor
// before present=NOT_PRESENT; a hidden entity that never becomes present
// vanishes silently instead of being reported removed.
func (os *opticsStore) applyOptic(dev *device, o semantic.Observation) (*opticEntity, bool) {
	sc := o.Scope()
	if sc.ByInterface {
		return os.applyOpticDOM(dev, o), false
	}
	gone := (o.Delete && (o.Field == "" || o.Field == semantic.OpticPresent)) ||
		(o.Field == semantic.OpticPresent && !o.Delete && o.Str != "PRESENT")
	if gone {
		op := os.optics[o.Interface]
		if op == nil {
			return nil, false
		}
		wasVisible := op.Present
		delete(os.opticDOM, os.opticInterfaceCached(dev, o.Interface))
		delete(os.optics, o.Interface)
		os.indexDirty = true
		return nil, wasVisible
	}
	op := os.optics[o.Interface]
	if op == nil {
		if o.Delete {
			return nil, false
		}
		if os.optics == nil {
			os.optics = map[string]*opticEntity{}
		}
		op = &opticEntity{Optic: Optic{Device: dev.Name, Interface: o.Interface}, channels: map[int]*OpticChannel{}}
		os.optics[o.Interface] = op
		os.indexDirty = true
	}
	if o.RecvTS.After(op.LastUpdate) {
		op.LastUpdate = o.RecvTS
	}
	text := strings.TrimSpace(o.Str)
	if o.Delete {
		text = ""
	}
	switch o.Field {
	case semantic.OpticPresent:
		if !op.Present {
			op.Present = true
			os.indexDirty = true
		}
	case semantic.OpticFormFactor:
		op.FormFactor = text
	case semantic.OpticVendor:
		op.Vendor = text
	case semantic.OpticVendorPart:
		op.VendorPart = text
	case semantic.OpticSerial:
		op.SerialNo = text
	case semantic.OpticPMD:
		op.PMD = text
	case semantic.OpticTemperatureC:
		setFiniteFloatInPlace(&op.TemperatureC, o)
	case semantic.OpticSupplyVoltage:
		setFiniteFloatInPlace(&op.SupplyVoltageV, o)
	case semantic.OpticFECMode:
		op.FECMode = text
	case semantic.OpticFECStatus:
		op.FECStatus = text
	case semantic.OpticFECCorrectedBits:
		setUintInPlace(&op.FECCorrectedBits, o)
	case semantic.OpticFECUncorrectableBlocks:
		setUintInPlace(&op.FECUncorrectableBlocks, o)
	case semantic.OpticFaultCondition:
		setBoolInPlace(&op.FaultCondition, o)
	case semantic.OpticRxHighAlarmThreshold, semantic.OpticRxHighWarnThreshold,
		semantic.OpticRxLowWarnThreshold, semantic.OpticRxLowAlarmThreshold,
		semantic.OpticTxHighAlarmThreshold, semantic.OpticTxHighWarnThreshold,
		semantic.OpticTxLowWarnThreshold, semantic.OpticTxLowAlarmThreshold:
		if op.Thresholds == nil {
			if o.Delete {
				return op, false
			}
			op.Thresholds = &OpticThresholds{}
		}
		setOpticThreshold(op.Thresholds, o)
		if op.Thresholds.empty() {
			op.Thresholds = nil
		}
	case semantic.OpticRxPower, semantic.OpticTxPower, semantic.OpticBias,
		semantic.OpticRxLOS, semantic.OpticTxFault, semantic.OpticRxCDRLOL,
		semantic.OpticRxLowAlarm, semantic.OpticRxLowWarn, semantic.OpticRxHighAlarm, semantic.OpticRxHighWarn,
		semantic.OpticTxLowAlarm, semantic.OpticTxLowWarn, semantic.OpticTxHighAlarm, semantic.OpticTxHighWarn,
		semantic.OpticLaneFECCorrectedBits, semantic.OpticLaneFECUncorrectableBlocks:
		idx := sc.Channel
		if idx < 0 { // module-level reading: lane 0 unless the module has real lanes
			if len(op.channels) > 0 && !op.moduleLevel {
				return nil, false
			}
			if o.Delete && op.channels[0] == nil {
				return op, false
			}
			idx, op.moduleLevel = 0, true
		} else if op.moduleLevel { // the first real lane supersedes the module-level reading
			if o.Delete {
				return op, false
			}
			delete(op.channels, 0)
			op.moduleLevel = false
		}
		ch := op.channels[idx]
		if ch == nil {
			if o.Delete {
				return op, false
			}
			ch = &OpticChannel{Index: idx}
			op.channels[idx] = ch
		}
		setOpticChannelLeaf(ch, o)
	}
	return op, false
}

func (os *opticsStore) applyOpticDOM(dev *device, o semantic.Observation) *opticEntity {
	dom := os.opticDOM[o.Interface]
	if dom == nil {
		if o.Delete {
			return nil
		}
		if os.opticDOM == nil {
			os.opticDOM = map[string]*opticDOMOverlay{}
		}
		dom = &opticDOMOverlay{channels: map[int]*OpticChannel{}}
		os.opticDOM[o.Interface] = dom
	}
	if o.RecvTS.After(dom.lastUpdate) {
		dom.lastUpdate = o.RecvTS
	}
	switch o.Field {
	case semantic.OpticTemperatureC:
		setFiniteFloatInPlace(&dom.temperatureC, o)
	case semantic.OpticRxHighAlarmThreshold, semantic.OpticRxHighWarnThreshold,
		semantic.OpticRxLowWarnThreshold, semantic.OpticRxLowAlarmThreshold,
		semantic.OpticTxHighAlarmThreshold, semantic.OpticTxHighWarnThreshold,
		semantic.OpticTxLowWarnThreshold, semantic.OpticTxLowAlarmThreshold:
		setOpticThreshold(&dom.thresholds, o)
	case semantic.OpticRxLOS, semantic.OpticTxFault,
		semantic.OpticRxLowAlarm, semantic.OpticRxLowWarn, semantic.OpticRxHighAlarm, semantic.OpticRxHighWarn,
		semantic.OpticTxLowAlarm, semantic.OpticTxLowWarn, semantic.OpticTxHighAlarm, semantic.OpticTxHighWarn,
		semantic.OpticLaneFECCorrectedBits, semantic.OpticLaneFECUncorrectableBlocks:
		chIdx := o.Scope().Channel
		if chIdx < 0 {
			return nil
		}
		ch := dom.channels[chIdx]
		if ch == nil {
			if o.Delete {
				return nil
			}
			ch = &OpticChannel{Index: chIdx}
			dom.channels[chIdx] = ch
		}
		setOpticChannelLeaf(ch, o)
	}
	// If a visible transceiver already resolves to this interface, mark it touched
	// so live subscribers receive the updated thresholds and hardware alarm flags.
	if op := os.optics[o.Interface]; op != nil && op.Present {
		if o.RecvTS.After(op.LastUpdate) {
			op.LastUpdate = o.RecvTS
		}
		return op
	}
	if dev.TransceiverPort != nil {
		os.ensurePortIndexLocked(dev)
		if comp, ok := os.ifaceToComp[o.Interface]; ok {
			if cand := os.optics[comp]; cand != nil && cand.Present {
				if o.RecvTS.After(cand.LastUpdate) {
					cand.LastUpdate = o.RecvTS
				}
				return cand
			}
		}
	}
	return nil
}

func setOpticThreshold(t *OpticThresholds, o semantic.Observation) {
	var dst **float64
	switch o.Field {
	case semantic.OpticRxHighAlarmThreshold:
		dst = &t.RxHighAlarmDBm
	case semantic.OpticRxHighWarnThreshold:
		dst = &t.RxHighWarnDBm
	case semantic.OpticRxLowWarnThreshold:
		dst = &t.RxLowWarnDBm
	case semantic.OpticRxLowAlarmThreshold:
		dst = &t.RxLowAlarmDBm
	case semantic.OpticTxHighAlarmThreshold:
		dst = &t.TxHighAlarmDBm
	case semantic.OpticTxHighWarnThreshold:
		dst = &t.TxHighWarnDBm
	case semantic.OpticTxLowWarnThreshold:
		dst = &t.TxLowWarnDBm
	case semantic.OpticTxLowAlarmThreshold:
		dst = &t.TxLowAlarmDBm
	default:
		return
	}
	setFiniteFloatInPlace(dst, o)
}

func (t *OpticThresholds) empty() bool {
	return t.RxHighAlarmDBm == nil && t.RxHighWarnDBm == nil && t.RxLowWarnDBm == nil && t.RxLowAlarmDBm == nil &&
		t.TxHighAlarmDBm == nil && t.TxHighWarnDBm == nil && t.TxLowWarnDBm == nil && t.TxLowAlarmDBm == nil
}

func mergeOpticThresholds(dst *OpticThresholds, src OpticThresholds) {
	if src.RxHighAlarmDBm != nil {
		dst.RxHighAlarmDBm = cloneFloatPtr(src.RxHighAlarmDBm)
	}
	if src.RxHighWarnDBm != nil {
		dst.RxHighWarnDBm = cloneFloatPtr(src.RxHighWarnDBm)
	}
	if src.RxLowWarnDBm != nil {
		dst.RxLowWarnDBm = cloneFloatPtr(src.RxLowWarnDBm)
	}
	if src.RxLowAlarmDBm != nil {
		dst.RxLowAlarmDBm = cloneFloatPtr(src.RxLowAlarmDBm)
	}
	if src.TxHighAlarmDBm != nil {
		dst.TxHighAlarmDBm = cloneFloatPtr(src.TxHighAlarmDBm)
	}
	if src.TxHighWarnDBm != nil {
		dst.TxHighWarnDBm = cloneFloatPtr(src.TxHighWarnDBm)
	}
	if src.TxLowWarnDBm != nil {
		dst.TxLowWarnDBm = cloneFloatPtr(src.TxLowWarnDBm)
	}
	if src.TxLowAlarmDBm != nil {
		dst.TxLowAlarmDBm = cloneFloatPtr(src.TxLowAlarmDBm)
	}
}

func setFiniteFloatInPlace(dst **float64, o semantic.Observation) {
	if o.Delete || math.IsNaN(o.Float) || math.IsInf(o.Float, 0) {
		*dst = nil
		return
	}
	setFloatPtrInPlace(dst, o.Float)
}

func setOpticChannelLeaf(ch *OpticChannel, o semantic.Observation) {
	var (
		fp **float64
		bp **bool
		up **uint64
	)
	switch o.Field {
	case semantic.OpticRxPower:
		fp = &ch.RxPowerDBm
	case semantic.OpticTxPower:
		fp = &ch.TxPowerDBm
	case semantic.OpticBias:
		fp = &ch.BiasMA
	case semantic.OpticRxLOS:
		bp = &ch.RxLOS
	case semantic.OpticTxFault:
		bp = &ch.TxFault
	case semantic.OpticRxCDRLOL:
		bp = &ch.RxCDRLOL
	case semantic.OpticRxLowAlarm:
		bp = &ch.RxLowAlarm
	case semantic.OpticRxLowWarn:
		bp = &ch.RxLowWarn
	case semantic.OpticRxHighAlarm:
		bp = &ch.RxHighAlarm
	case semantic.OpticRxHighWarn:
		bp = &ch.RxHighWarn
	case semantic.OpticTxLowAlarm:
		bp = &ch.TxLowAlarm
	case semantic.OpticTxLowWarn:
		bp = &ch.TxLowWarn
	case semantic.OpticTxHighAlarm:
		bp = &ch.TxHighAlarm
	case semantic.OpticTxHighWarn:
		bp = &ch.TxHighWarn
	case semantic.OpticLaneFECCorrectedBits:
		up = &ch.FECCorrectedBits
	case semantic.OpticLaneFECUncorrectableBlocks:
		up = &ch.FECUncorrectableBlocks
	default:
		return
	}
	switch {
	case fp != nil:
		if o.Delete {
			*fp = nil
		} else {
			setFloatPtrInPlace(fp, o.Float)
		}
	case bp != nil:
		if o.Delete {
			*bp = nil
		} else {
			setBoolPtrInPlace(bp, o.Bool)
		}
	case up != nil:
		if o.Delete {
			*up = nil
		} else {
			setUintPtrInPlace(up, o.Uint)
		}
	}
}

func cloneOpticThresholds(t *OpticThresholds) *OpticThresholds {
	if t == nil {
		return nil
	}
	return &OpticThresholds{
		RxHighAlarmDBm: cloneFloatPtr(t.RxHighAlarmDBm),
		RxHighWarnDBm:  cloneFloatPtr(t.RxHighWarnDBm),
		RxLowWarnDBm:   cloneFloatPtr(t.RxLowWarnDBm),
		RxLowAlarmDBm:  cloneFloatPtr(t.RxLowAlarmDBm),
		TxHighAlarmDBm: cloneFloatPtr(t.TxHighAlarmDBm),
		TxHighWarnDBm:  cloneFloatPtr(t.TxHighWarnDBm),
		TxLowWarnDBm:   cloneFloatPtr(t.TxLowWarnDBm),
		TxLowAlarmDBm:  cloneFloatPtr(t.TxLowAlarmDBm),
	}
}

func cloneOpticChannel(ch OpticChannel) OpticChannel {
	return OpticChannel{
		Index:                  ch.Index,
		RxPowerDBm:             cloneFloatPtr(ch.RxPowerDBm),
		TxPowerDBm:             cloneFloatPtr(ch.TxPowerDBm),
		BiasMA:                 cloneFloatPtr(ch.BiasMA),
		RxLOS:                  cloneBoolPtr(ch.RxLOS),
		TxFault:                cloneBoolPtr(ch.TxFault),
		RxCDRLOL:               cloneBoolPtr(ch.RxCDRLOL),
		RxLowAlarm:             cloneBoolPtr(ch.RxLowAlarm),
		RxLowWarn:              cloneBoolPtr(ch.RxLowWarn),
		RxHighAlarm:            cloneBoolPtr(ch.RxHighAlarm),
		RxHighWarn:             cloneBoolPtr(ch.RxHighWarn),
		TxLowAlarm:             cloneBoolPtr(ch.TxLowAlarm),
		TxLowWarn:              cloneBoolPtr(ch.TxLowWarn),
		TxHighAlarm:            cloneBoolPtr(ch.TxHighAlarm),
		TxHighWarn:             cloneBoolPtr(ch.TxHighWarn),
		FECCorrectedBits:       cloneUintPtr(ch.FECCorrectedBits),
		FECUncorrectableBlocks: cloneUintPtr(ch.FECUncorrectableBlocks),
	}
}

func (os *opticsStore) snapshotOptic(dev *device, op *opticEntity) Optic {
	return os.snapshotOpticWithName(dev, op, os.opticInterface(dev, op.Interface))
}

func (os *opticsStore) snapshotOpticWithName(dev *device, op *opticEntity, iface string) Optic {
	snap := op.Optic
	snap.Component = op.Interface
	snap.Interface = iface
	snap.TemperatureC = cloneFloatPtr(op.TemperatureC)
	snap.SupplyVoltageV = cloneFloatPtr(op.SupplyVoltageV)
	snap.FECCorrectedBits = cloneUintPtr(op.FECCorrectedBits)
	snap.FECUncorrectableBlocks = cloneUintPtr(op.FECUncorrectableBlocks)
	snap.FaultCondition = cloneBoolPtr(op.FaultCondition)
	if dom := dev.domains[semantic.DomainOptics]; dom != nil {
		snap.TelemetryState = dom.state
	}
	snap.Thresholds = cloneOpticThresholds(op.Thresholds)
	dom := os.opticDOM[snap.Interface]
	if dom == nil {
		snap.Channels = make([]OpticChannel, 0, len(op.channels))
		for _, ch := range op.channels {
			snap.Channels = append(snap.Channels, cloneOpticChannel(*ch))
		}
		sort.Slice(snap.Channels, func(a, b int) bool { return snap.Channels[a].Index < snap.Channels[b].Index })
		return snap
	}
	byIdx := make(map[int]OpticChannel, len(op.channels))
	for idx, ch := range op.channels {
		byIdx[idx] = *ch
	}
	if dom.temperatureC != nil {
		snap.TemperatureC = cloneFloatPtr(dom.temperatureC)
	}
	if !dom.thresholds.empty() {
		if snap.Thresholds == nil {
			snap.Thresholds = &OpticThresholds{}
		}
		mergeOpticThresholds(snap.Thresholds, dom.thresholds)
	}
	for idx, dch := range dom.channels {
		ch, ok := byIdx[idx]
		if !ok {
			ch = OpticChannel{Index: idx}
		}
		if ch.RxLOS == nil && dch.RxLOS != nil {
			ch.RxLOS = dch.RxLOS
		}
		if ch.TxFault == nil && dch.TxFault != nil {
			ch.TxFault = dch.TxFault
		}
		if dch.RxLowAlarm != nil {
			ch.RxLowAlarm = dch.RxLowAlarm
		}
		if dch.RxLowWarn != nil {
			ch.RxLowWarn = dch.RxLowWarn
		}
		if dch.RxHighAlarm != nil {
			ch.RxHighAlarm = dch.RxHighAlarm
		}
		if dch.RxHighWarn != nil {
			ch.RxHighWarn = dch.RxHighWarn
		}
		if dch.TxLowAlarm != nil {
			ch.TxLowAlarm = dch.TxLowAlarm
		}
		if dch.TxLowWarn != nil {
			ch.TxLowWarn = dch.TxLowWarn
		}
		if dch.TxHighAlarm != nil {
			ch.TxHighAlarm = dch.TxHighAlarm
		}
		if dch.TxHighWarn != nil {
			ch.TxHighWarn = dch.TxHighWarn
		}
		if dch.FECCorrectedBits != nil {
			ch.FECCorrectedBits = dch.FECCorrectedBits
		}
		if dch.FECUncorrectableBlocks != nil {
			ch.FECUncorrectableBlocks = dch.FECUncorrectableBlocks
		}
		byIdx[idx] = ch
	}
	if dom.lastUpdate.After(snap.LastUpdate) {
		snap.LastUpdate = dom.lastUpdate
	}
	snap.Channels = make([]OpticChannel, 0, len(byIdx))
	for _, ch := range byIdx {
		snap.Channels = append(snap.Channels, cloneOpticChannel(ch))
	}
	sort.Slice(snap.Channels, func(a, b int) bool { return snap.Channels[a].Index < snap.Channels[b].Index })
	return snap
}

func isPortDelim(b byte) bool {
	return b == '-' || (b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z')
}

func portHasDelim(port string) bool {
	for i := range len(port) {
		if isPortDelim(port[i]) {
			return true
		}
	}
	return false
}

// portSuffix returns the maximal delimiter-free suffix of ifaceName following
// its last '-' or ASCII letter (e.g. "et-0/0/1" -> "0/0/1", "TenGigE0/0/0/3" -> "0/0/0/3").
func portSuffix(ifaceName string) (string, bool) {
	for i := len(ifaceName) - 1; i >= 0; i-- {
		if isPortDelim(ifaceName[i]) {
			if i+1 < len(ifaceName) {
				return ifaceName[i+1:], true
			}
			return "", false
		}
	}
	return "", false
}

// matchesTransceiverPort reports whether ifaceName owns port: either Junos
// "<prefix>-<port>" (et-0/0/1) or IOS-XR "<AlphaPrefix><port>" (TenGigE0/0/0/3,
// TwentyFiveGigE0/0/0/31, HundredGigE0/0/1/0). Breakouts (xe-0/1/6:0), logical
// units (et-0/0/1.0, TenGigE0/0/0/14.3001), and digit-prefixed port numbers
// (TenGigE10/0/0/3 vs 0/0/0/3) never match.
func matchesTransceiverPort(ifaceName, port string) bool {
	if !strings.HasSuffix(ifaceName, port) || len(ifaceName) <= len(port) {
		return false
	}
	return isPortDelim(ifaceName[len(ifaceName)-len(port)-1])
}

func resolvePortInterfaces(ifaces map[string]*intf, component, port string) string {
	var anyName, ethName string
	var anyCnt, ethCnt int
	for name, iface := range ifaces {
		if matchesTransceiverPort(name, port) {
			anyCnt++
			anyName = name
			if iface.Type == "ethernetCsmacd" {
				ethCnt++
				ethName = name
			}
		}
	}
	if anyCnt == 1 {
		return anyName
	}
	// The PTX10001-36MR has pfh-0/0/0 (type other, the PFE host port) next
	// to et-0/0/0: among several claimants, only Ethernet ports count.
	if anyCnt > 1 && ethCnt == 1 {
		return ethName
	}
	return component
}

// opticInterface is the name an optic is reported under. Optics stay keyed by
// the component name the device sent; when the platform names components by
// port (Junos FPC0:PIC0:PORT1:Xcvr0 -> 0/0/1) and exactly one known interface
// ends in "-<port>", that interface is the name.
func (os *opticsStore) opticInterface(dev *device, component string) string {
	if dev.TransceiverPort == nil || dev.ifaces == nil {
		return component
	}
	port, ok := dev.TransceiverPort(component)
	if !ok {
		return component
	}
	for other, op := range os.optics {
		if other == component || !op.Present {
			continue
		}
		if p, ok := dev.TransceiverPort(other); ok && p == port {
			return component // two present components claim the port: neither owns it, so names never collide
		}
	}
	return resolvePortInterfaces(dev.ifaces.interfaces, component, port)
}

type opticPortMatch struct {
	anyName string
	anyCnt  int
	ethName string
	ethCnt  int
}

// buildOpticPortIndex builds a one-shot per-read resolution map from component
// name to interface name for present optics on port-named platforms, turning
// O(optics^2 + optics*interfaces) scans into a single pass over optics and
// interfaces without persistent invalidation state.
func (os *opticsStore) buildOpticPortIndex(dev *device) map[string]string {
	if dev.TransceiverPort == nil || dev.ifaces == nil || len(os.optics) == 0 {
		return nil
	}
	compPort := make(map[string]string, len(os.optics))
	portCount := make(map[string]int, len(os.optics))
	for comp, op := range os.optics {
		if !op.Present {
			continue
		}
		if port, ok := dev.TransceiverPort(comp); ok {
			compPort[comp] = port
			portCount[port]++
		}
	}
	if len(compPort) == 0 {
		return nil
	}
	matches := make(map[string]opticPortMatch, len(portCount))
	for name, iface := range dev.ifaces.interfaces {
		suffix, ok := portSuffix(name)
		if !ok || portCount[suffix] != 1 {
			continue
		}
		m := matches[suffix]
		m.anyCnt++
		m.anyName = name
		if iface.Type == "ethernetCsmacd" {
			m.ethCnt++
			m.ethName = name
		}
		matches[suffix] = m
	}
	resolved := make(map[string]string, len(compPort))
	for comp, port := range compPort {
		if portCount[port] != 1 {
			resolved[comp] = comp
			continue
		}
		if port == "" || portHasDelim(port) {
			resolved[comp] = resolvePortInterfaces(dev.ifaces.interfaces, comp, port)
			continue
		}
		m := matches[port]
		switch {
		case m.anyCnt == 1:
			resolved[comp] = m.anyName
		case m.anyCnt > 1 && m.ethCnt == 1:
			resolved[comp] = m.ethName
		default:
			resolved[comp] = comp
		}
	}
	return resolved
}

func (s *Store) opticsOf(dev *device) []Optic {
	os := domainStoreOf[*opticsStore](dev, semantic.DomainOptics)
	if os == nil {
		return []Optic{}
	}
	resolved := os.buildOpticPortIndex(dev)
	out := make([]Optic, 0, len(os.optics))
	for _, op := range os.optics {
		if !op.Present {
			continue // identity leaves arrived, present has not yet
		}
		iface := op.Interface
		if resolved != nil {
			if mapped, ok := resolved[op.Interface]; ok {
				iface = mapped
			}
		}
		out = append(out, os.snapshotOpticWithName(dev, op, iface))
	}
	sort.Slice(out, func(a, b int) bool { return out[a].Interface < out[b].Interface })
	return out
}

// Optics lists a device's present transceivers sorted by interface.
func (s *Store) Optics(deviceName string) ([]Optic, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	return s.opticsOf(dev), true
}

// Optic returns one transceiver.
func (s *Store) Optic(deviceName, name string) (Optic, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return Optic{}, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return Optic{}, false
	}
	os := domainStoreOf[*opticsStore](dev, semantic.DomainOptics)
	if os == nil {
		return Optic{}, false
	}
	op := os.optics[name]
	iface := name
	if op == nil && dev.TransceiverPort != nil { // asked by interface name on a port-named platform
		if !os.indexDirty && os.compToIface != nil && (dev.ifaces == nil || os.lastIfaceGen == dev.ifaces.gen) {
			if comp, ok := os.ifaceToComp[name]; ok {
				op = os.optics[comp]
			}
		} else {
			resolved := os.buildOpticPortIndex(dev)
			for comp, mapped := range resolved {
				if mapped == name {
					op = os.optics[comp]
					break
				}
			}
		}
	}
	if op == nil || !op.Present {
		return Optic{}, false
	}
	if op.Interface == name {
		if !os.indexDirty && os.compToIface != nil && (dev.ifaces == nil || os.lastIfaceGen == dev.ifaces.gen) {
			if mapped, ok := os.compToIface[op.Interface]; ok {
				iface = mapped
			}
		} else {
			iface = os.opticInterface(dev, op.Interface)
		}
	}
	return os.snapshotOpticWithName(dev, op, iface), true
}

// AllOptics lists transceivers across devices, devices sorted by name.
func (s *Store) AllOptics() []Optic {
	var out []Optic
	for _, dev := range s.sortedDevices() {
		dev.mu.RLock()
		if !dev.removed {
			out = append(out, s.opticsOf(dev)...)
		}
		dev.mu.RUnlock()
	}
	return out
}
