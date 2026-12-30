package state

import (
	"math"
	"sort"
	"strings"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

type hwComponent struct {
	name                 string
	compType             string
	parent               string
	operStatus           string
	empty                *bool
	equipFailure         *bool
	equipMismatch        *bool
	firmwareVersion      string
	redundantRole        string
	switchoverReady      *bool
	lastSwitchoverTime   *time.Time
	lastSwitchoverReason string
	lastRebootTime       *time.Time
	lastRebootReason     string
	memoryAvailable      *uint64
	memoryUtilized       *uint64
	allocatedPower       *uint64
	usedPower            *uint64
	tempInstant          *float64
	tempAvg              *float64
	tempMax              *float64
	tempAlarm            *bool
	tempAlarmThreshold   *float64
	tempDescription      string
	tempLowAlarm         *float64
	tempLowWarn          *float64
	tempHighWarn         *float64
	tempHighAlarm        *float64
	tempHighShutdown     *float64
	psuEnabled           *bool
	psuCapacity          *float64
	psuInputPower        *float64
	psuOutputPower       *float64
	psuInputVoltage      *float64
	psuOutputVoltage     *float64
	psuInputCurrent      *float64
	psuOutputCurrent     *float64
	psuSlotEmpty         *bool
	psuNativeState       string
	fanSpeedRPM          *uint64
	lastUpdate           time.Time
}

type hardwareStore struct {
	store          *Store
	components     map[string]*hwComponent
	compTypes      map[string]string
	compPending    map[string]map[semantic.Field]semantic.Observation
	storeAll       bool
	maxEntities    int
	pendingEvent   bool
	pendingRemoved bool
}

func isSkippedComponent(compType, name string) bool {
	switch compType {
	case "PORT", "TRANSCEIVER", "STORAGE":
		return true
	case "", "SENSOR":
		return strings.HasPrefix(name, "DomTemperatureSensor") ||
			strings.HasSuffix(name, "-Module Temp") ||
			strings.HasPrefix(name, "FanSensor") ||
			strings.HasPrefix(name, "FanPSensor")
	default:
		return false
	}
}

func hwStrChanged(dst *string, val string) bool {
	if *dst == val {
		return false
	}
	*dst = val
	return true
}

func (hs *hardwareStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	var rs *resourcesStore
	var beforeTotal, beforeUsed uint64
	var beforeOK bool
	wantsRes := ctx.hasSink && hs.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainResources)
	if wantsRes && usesControllerCardMemory(dev.Platform) {
		if rs = domainStoreOf[*resourcesStore](dev, semantic.DomainResources); rs != nil {
			beforeTotal, beforeUsed, _, beforeOK = activeControllerCardMem(dev)
		}
	}
	var touchedHW, removedHW, journalDirty bool
	var hwAt time.Time
	dom := dev.domains[semantic.DomainHardware]
	for _, o := range batch {
		native := o.Field == semantic.PSUSlotEmpty || o.Field == semantic.PSUNativeState
		if dom != nil && dom.connected && !dom.synced {
			// Start each EOS supply fresh on its first replay. One feed cannot
			// prove that the other feed's pre-disconnect fault still exists.
			c := hs.components[o.Interface]
			if c != nil && c.lastUpdate.Before(dom.connectedAt) && (native || c.psuSlotEmpty != nil || c.psuNativeState != "") {
				if hwComponentRelevant(c) {
					removedHW, touchedHW, journalDirty = true, true, true
				}
				// Keep a known supply's place at the cap, but wait for fresh data.
				if hs.compTypes[o.Interface] == "POWER_SUPPLY" {
					*c = hwComponent{name: o.Interface}
				} else {
					delete(hs.components, o.Interface)
					delete(hs.compTypes, o.Interface)
				}
				delete(hs.compPending, o.Interface)
			}
		}
		if !native && hs.applyHardwareFact(dev, o) {
			ctx.markFacts(o.RecvTS)
		}
		if touched, changed := hs.applyHardwareEnv(o, native); touched {
			touchedHW = true
			hwAt = o.RecvTS
			if (o.Delete && (o.Field == "" || o.Field == semantic.CompEntity)) || (native && changed) {
				removedHW = true
			}
			if changed {
				journalDirty = true
			}
		}
	}
	if ctx.hasSink && touchedHW {
		wantsFull := hs.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainHardware)
		if wantsFull || journalDirty {
			if dom != nil && dom.connected && !dom.synced {
				hs.pendingEvent = true
				if removedHW {
					hs.pendingRemoved = true
				}
			} else {
				snap := hs.snapshot(dev)
				if snap.HasData() || removedHW {
					ctx.events = append(ctx.events, Event{Kind: HardwareUpdate, Device: dev.Name, At: hwAt, Hardware: &snap})
				}
			}
		}
	}
	if rs != nil && touchedHW {
		afterTotal, afterUsed, _, afterOK := activeControllerCardMem(dev)
		if beforeOK != afterOK || beforeTotal != afterTotal || beforeUsed != afterUsed {
			resSnap := rs.snapshot(dev)
			ctx.events = append(ctx.events, Event{Kind: ResourcesUpdate, Device: dev.Name, At: hwAt, Resources: &resSnap})
		}
	}
}

func (hs *hardwareStore) Tick(_ *device, _ time.Time) []Event { return nil }

func cloneFloatPtr(v *float64) *float64 {
	if v == nil {
		return nil
	}
	x := *v
	return &x
}

func floatPtr(v float64) *float64 { return &v }

// Allow a bounded number of EOS supply alarms through a full component table.
const nativePSUHeadroom = 16

func (hs *hardwareStore) applyHardwareEnv(o semantic.Observation, native bool) (bool, bool) {
	comp := o.Interface
	if comp == "" {
		return false, false
	}
	if o.Delete && (o.Field == "" || o.Field == semantic.CompEntity) {
		c := hs.components[comp]
		wasRel := c != nil && hwComponentRelevant(c)
		delete(hs.components, comp)
		delete(hs.compTypes, comp)
		delete(hs.compPending, comp)
		if c != nil && (c.psuSlotEmpty != nil || c.psuNativeState != "") {
			// The EOS native feed owns these two values: only it clears them.
			hs.components[comp] = &hwComponent{name: comp, psuSlotEmpty: c.psuSlotEmpty, psuNativeState: c.psuNativeState, lastUpdate: c.lastUpdate}
		}
		return wasRel, wasRel
	}
	c := hs.components[comp]
	if c == nil {
		if o.Delete {
			return false, false
		}
		if !hs.storeAll && isSkippedComponent(hs.compTypes[comp], comp) {
			return false, false
		}
		if !canInsertEntity(len(hs.components), hs.maxEntities) &&
			(!native || len(hs.components)-hs.maxEntities >= nativePSUHeadroom) {
			return false, false
		}
		if hs.components == nil {
			hs.components = map[string]*hwComponent{}
		}
		c = &hwComponent{name: comp}
		hs.components[comp] = c
	}
	if o.RecvTS.After(c.lastUpdate) {
		c.lastUpdate = o.RecvTS
	}
	wasRel := hwComponentRelevant(c)
	journalChanged := o.Delete
	switch o.Field {
	case semantic.CompType:
		if o.Delete {
			c.compType = ""
		} else {
			journalChanged = hwStrChanged(&c.compType, strings.TrimSpace(o.Str))
		}
	case semantic.CompParent:
		if o.Delete {
			c.parent = ""
		} else {
			journalChanged = hwStrChanged(&c.parent, strings.TrimSpace(o.Str))
		}
	case semantic.CompOperStatus:
		if o.Delete {
			c.operStatus = ""
		} else {
			// EOS can replay the status without repeating the component type.
			if hs.compTypes[comp] == "POWER_SUPPLY" {
				c.compType = "POWER_SUPPLY"
			}
			journalChanged = hwStrChanged(&c.operStatus, strings.TrimSpace(o.Str))
		}
	case semantic.CompEmpty:
		if o.Delete {
			c.empty = nil
		} else {
			journalChanged = setBoolPtrInPlace(&c.empty, o.Bool)
		}
	case semantic.CompEquipFailure:
		if o.Delete {
			c.equipFailure = nil
		} else {
			journalChanged = setBoolPtrInPlace(&c.equipFailure, o.Bool)
		}
	case semantic.CompEquipMismatch:
		if o.Delete {
			c.equipMismatch = nil
		} else {
			journalChanged = setBoolPtrInPlace(&c.equipMismatch, o.Bool)
		}
	case semantic.CompFirmwareVersion:
		if o.Delete {
			c.firmwareVersion = ""
		} else {
			c.firmwareVersion = strings.TrimSpace(o.Str)
		}
	case semantic.CompRedundantRole:
		if o.Delete {
			c.redundantRole = ""
		} else {
			journalChanged = hwStrChanged(&c.redundantRole, strings.TrimSpace(o.Str))
		}
	case semantic.CompSwitchoverReady:
		if o.Delete {
			c.switchoverReady = nil
		} else {
			journalChanged = setBoolPtrInPlace(&c.switchoverReady, o.Bool)
		}
	case semantic.CompLastSwitchoverTime:
		if o.Delete {
			c.lastSwitchoverTime = nil
		} else {
			c.lastSwitchoverTime = decodeEpochTime(o.Uint)
		}
	case semantic.CompLastSwitchoverReason:
		if o.Delete {
			c.lastSwitchoverReason = ""
		} else if v := strings.TrimSpace(o.Str); v != "" {
			// Guard against an empty trigger/details leaf overwriting a non-empty reason.
			c.lastSwitchoverReason = v
		}
	case semantic.CompLastRebootTime:
		if o.Delete {
			c.lastRebootTime = nil
		} else {
			c.lastRebootTime = decodeEpochTime(o.Uint)
		}
	case semantic.CompLastRebootReason:
		if o.Delete {
			c.lastRebootReason = ""
		} else {
			c.lastRebootReason = strings.TrimSpace(o.Str)
		}
	case semantic.CompMemoryAvailable:
		if o.Delete {
			c.memoryAvailable = nil
		} else {
			setUintPtrInPlace(&c.memoryAvailable, o.Uint)
		}
	case semantic.CompMemoryUtilized:
		if o.Delete {
			c.memoryUtilized = nil
		} else {
			setUintPtrInPlace(&c.memoryUtilized, o.Uint)
		}
	case semantic.CompAllocatedPower:
		if o.Delete {
			c.allocatedPower = nil
		} else {
			setUintPtrInPlace(&c.allocatedPower, o.Uint)
		}
	case semantic.CompUsedPower:
		if o.Delete {
			c.usedPower = nil
		} else {
			setUintPtrInPlace(&c.usedPower, o.Uint)
		}
	case semantic.CompTempInstant:
		if o.Delete {
			c.tempInstant = nil
		} else {
			setFloatPtrInPlace(&c.tempInstant, o.Float)
		}
	case semantic.CompTempAvg:
		if o.Delete {
			c.tempAvg = nil
		} else {
			setFloatPtrInPlace(&c.tempAvg, o.Float)
		}
	case semantic.CompTempMax:
		if o.Delete {
			c.tempMax = nil
		} else {
			setFloatPtrInPlace(&c.tempMax, o.Float)
		}
	case semantic.CompTempAlarm:
		if o.Delete {
			c.tempAlarm = nil
		} else {
			journalChanged = setBoolPtrInPlace(&c.tempAlarm, o.Bool)
		}
	case semantic.CompTempAlarmThreshold:
		if o.Delete {
			c.tempAlarmThreshold = nil
		} else {
			setFloatPtrInPlace(&c.tempAlarmThreshold, o.Float)
		}
	case semantic.CompTempDescription:
		if o.Delete {
			c.tempDescription = ""
		} else {
			c.tempDescription = strings.TrimSpace(o.Str)
		}
	case semantic.CompTempLowAlarmThreshold:
		if o.Delete {
			c.tempLowAlarm = nil
		} else {
			setFloatPtrInPlace(&c.tempLowAlarm, o.Float)
		}
	case semantic.CompTempLowWarnThreshold:
		if o.Delete {
			c.tempLowWarn = nil
		} else {
			setFloatPtrInPlace(&c.tempLowWarn, o.Float)
		}
	case semantic.CompTempHighWarnThreshold:
		if o.Delete {
			c.tempHighWarn = nil
		} else {
			setFloatPtrInPlace(&c.tempHighWarn, o.Float)
		}
	case semantic.CompTempHighAlarmThreshold:
		if o.Delete {
			c.tempHighAlarm = nil
		} else {
			setFloatPtrInPlace(&c.tempHighAlarm, o.Float)
		}
	case semantic.CompTempHighShutdownThreshold:
		if o.Delete {
			c.tempHighShutdown = nil
		} else {
			setFloatPtrInPlace(&c.tempHighShutdown, o.Float)
		}
	case semantic.PSUEnabled:
		if o.Delete {
			c.psuEnabled = nil
		} else {
			journalChanged = setBoolPtrInPlace(&c.psuEnabled, o.Bool)
		}
	case semantic.PSUCapacity:
		if o.Delete {
			c.psuCapacity = nil
		} else {
			setFloatPtrInPlace(&c.psuCapacity, o.Float)
		}
	case semantic.PSUInputPower:
		if o.Delete {
			c.psuInputPower = nil
		} else {
			setFloatPtrInPlace(&c.psuInputPower, o.Float)
		}
	case semantic.PSUOutputPower:
		if o.Delete {
			c.psuOutputPower = nil
		} else {
			setFloatPtrInPlace(&c.psuOutputPower, o.Float)
		}
	case semantic.PSUInputVoltage:
		if o.Delete {
			c.psuInputVoltage = nil
		} else {
			setFloatPtrInPlace(&c.psuInputVoltage, o.Float)
		}
	case semantic.PSUOutputVoltage:
		if o.Delete {
			c.psuOutputVoltage = nil
		} else {
			setFloatPtrInPlace(&c.psuOutputVoltage, o.Float)
		}
	case semantic.PSUInputCurrent:
		if o.Delete {
			c.psuInputCurrent = nil
		} else {
			setFloatPtrInPlace(&c.psuInputCurrent, o.Float)
		}
	case semantic.PSUOutputCurrent:
		if o.Delete {
			c.psuOutputCurrent = nil
		} else {
			setFloatPtrInPlace(&c.psuOutputCurrent, o.Float)
		}
	case semantic.PSUSlotEmpty:
		if o.Delete {
			c.psuSlotEmpty = nil
		} else {
			journalChanged = setBoolPtrInPlace(&c.psuSlotEmpty, o.Bool)
			if o.Bool {
				// A replacement must never inherit the old unit's readings.
				*c = hwComponent{name: comp, psuSlotEmpty: c.psuSlotEmpty, psuNativeState: c.psuNativeState, lastUpdate: c.lastUpdate}
			}
		}
	case semantic.PSUNativeState:
		if o.Delete {
			c.psuNativeState = ""
		} else {
			journalChanged = hwStrChanged(&c.psuNativeState, strings.TrimSpace(o.Str))
		}
	case semantic.FanSpeedRPM:
		if o.Delete {
			c.fanSpeedRPM = nil
		} else {
			prevZero := c.fanSpeedRPM != nil && *c.fanSpeedRPM == 0
			journalChanged = prevZero != (o.Uint == 0)
			setUintPtrInPlace(&c.fanSpeedRPM, o.Uint)
		}
	default:
		return false, false
	}
	nowRel := hwComponentRelevant(c)
	if !hs.storeAll && o.Field == semantic.CompType && !o.Delete && isSkippedComponent(c.compType, comp) {
		delete(hs.components, comp)
		return wasRel, wasRel
	}
	touched := wasRel || nowRel
	return touched, touched && (journalChanged || wasRel != nowRel)
}

func hasPSUMetrics(c *hwComponent) bool {
	return c.psuCapacity != nil || c.psuInputPower != nil || c.psuOutputPower != nil ||
		c.psuInputVoltage != nil || c.psuOutputVoltage != nil ||
		c.psuInputCurrent != nil || c.psuOutputCurrent != nil || c.psuEnabled != nil
}

// iosxrPSUSensorParent extracts the parent PSU name from IOS-XR child sensor
// components (e.g. "0/PM0-Output Power" -> "0/PM0") before state/parent arrives.
func iosxrPSUSensorParent(name string) (string, bool) {
	for _, suffix := range []string{"-Output Power", "-Input Power", "-Input Voltage", "-Output Voltage", "-Input Current", "-Output Current"} {
		if parent, ok := strings.CutSuffix(name, suffix); ok && parent != "" {
			return parent, true
		}
	}
	return "", false
}

// iosxrFanSensorParent extracts the parent FAN name from IOS-XR child speed
// sensor components (e.g. "0/FT0-FAN_0 speed" / "0/PM0-FAN_0 Speed").
func iosxrFanSensorParent(name string) (string, bool) {
	if len(name) > len(" speed") && strings.EqualFold(name[len(name)-len(" speed"):], " speed") {
		return name[:len(name)-len(" speed")], true
	}
	return "", false
}

func isChildHardwareSensor(c *hwComponent) bool {
	if hasPSUMetrics(c) {
		if c.compType == "SENSOR" {
			return true
		}
		if c.compType == "" {
			_, ok := iosxrPSUSensorParent(c.name)
			return ok
		}
	}
	if c.fanSpeedRPM != nil {
		if c.compType == "SENSOR" {
			return true
		}
		if c.compType == "" {
			_, ok := iosxrFanSensorParent(c.name)
			return ok
		}
	}
	return false
}

func isModuleType(compType string) bool {
	switch compType {
	case "CHASSIS", "CONTROLLER_CARD", "LINECARD", "FABRIC", "CPU":
		return true
	default:
		return false
	}
}

func hasNonZeroModuleTelemetry(c *hwComponent) bool {
	if (c.memoryAvailable != nil && *c.memoryAvailable > 0) ||
		(c.memoryUtilized != nil && *c.memoryUtilized > 0) {
		return true
	}
	return c.redundantRole != "" ||
		(c.switchoverReady != nil && *c.switchoverReady) ||
		c.lastSwitchoverTime != nil ||
		c.lastSwitchoverReason != "" ||
		(c.equipMismatch != nil && *c.equipMismatch)
}

func isModuleComponent(c *hwComponent) bool {
	return isModuleType(c.compType) || hasNonZeroModuleTelemetry(c)
}

func hwComponentRelevant(c *hwComponent) bool {
	return (c.compType == "CHASSIS" && c.usedPower != nil && *c.usedPower > 0) ||
		c.compType == "FAN_TRAY" ||
		isPSUComponent(c) || isFanComponent(c) || isChassisTempSensor(c) ||
		isChildHardwareSensor(c) || isModuleComponent(c)
}

// eosPSUFault reports what EOS shows only on its native feeds: a fixed-system
// slot with no supply in it, or a supply whose state is neither ok nor unknown.
func eosPSUFault(c *hwComponent) bool {
	if c.psuSlotEmpty != nil && *c.psuSlotEmpty {
		return true
	}
	return c.psuNativeState != "" && !strings.EqualFold(c.psuNativeState, "ok") && !strings.EqualFold(c.psuNativeState, "unknown")
}

func isPSUComponent(c *hwComponent) bool {
	if eosPSUFault(c) || c.compType == "POWER_SUPPLY" {
		return true
	}
	if c.compType != "" {
		return false
	}
	if _, isChild := iosxrPSUSensorParent(c.name); isChild {
		return false
	}
	return hasPSUMetrics(c)
}

// isFanComponent selects true FAN components and strictly excludes EOS SENSOR
// mirrors (FanSensor1/1, FanPSensor1/1) and IOS-XR child speed sensors
// (0/FT0-FAN_0 speed, 0/PM0-FAN_0 Speed).
func isFanComponent(c *hwComponent) bool {
	if c.compType == "FAN" {
		return true
	}
	if c.compType != "" || c.fanSpeedRPM == nil {
		return false
	}
	if _, isChild := iosxrFanSensorParent(c.name); isChild {
		return false
	}
	return !strings.Contains(strings.ToLower(c.name), "sensor")
}

// isChassisTempSensor keeps chassis/board/RE sensors with positive readings,
// excluding transceiver/port DOM temperatures and Junos 0.0°C placeholders.
func isChassisTempSensor(c *hwComponent) bool {
	if c.tempInstant == nil || *c.tempInstant <= 0 {
		return false
	}
	if c.compType == "TRANSCEIVER" || c.compType == "PORT" {
		return false
	}
	if strings.HasPrefix(c.name, "DomTemperatureSensor") || strings.HasSuffix(c.name, "-Module Temp") {
		return false
	}
	return true
}

func validTempLimit(v *float64, mustBePositive bool) *float64 {
	if v == nil {
		return nil
	}
	x := *v
	if math.IsNaN(x) || math.IsInf(x, 0) || x < -40 || x > 150 {
		return nil
	}
	if mustBePositive && x <= 0 {
		return nil
	}
	return floatPtr(x)
}

func sanitizeTempThresholds(
	lowAlarm, lowWarn, highWarn, highAlarm, highShutdown, legacyAlarm *float64,
) (lowA, lowW, highW, highA, highShut, alarmThr *float64) {
	lowA = validTempLimit(lowAlarm, false)
	lowW = validTempLimit(lowWarn, false)
	highW = validTempLimit(highWarn, true)
	highA = validTempLimit(highAlarm, true)
	legacy := validTempLimit(legacyAlarm, true)
	if highA == nil {
		highA = legacy
	}
	if lowA != nil && lowW != nil && *lowA >= *lowW {
		return nil, nil, nil, nil, nil, nil
	}
	if highW != nil && highA != nil && *highW >= *highA {
		return nil, nil, nil, nil, nil, nil
	}
	lowBound := lowW
	if lowBound == nil {
		lowBound = lowA
	}
	highBound := highW
	if highBound == nil {
		highBound = highA
	}
	if lowBound != nil && highBound != nil && *lowBound >= *highBound {
		return nil, nil, nil, nil, nil, nil
	}
	if lowA != nil && highA != nil && *lowA >= *highA {
		return nil, nil, nil, nil, nil, nil
	}
	highShut = validTempLimit(highShutdown, true)
	if highShut != nil {
		if (highA != nil && *highShut <= *highA) ||
			(highW != nil && *highShut <= *highW) ||
			(lowBound != nil && *highShut <= *lowBound) {
			highShut = nil
		}
	}
	alarmThr = cloneFloatPtr(highA)
	return lowA, lowW, highW, highA, highShut, alarmThr
}

func isPSUFault(p PSUState) bool {
	if p.Empty != nil && *p.Empty {
		return false
	}
	if p.EquipmentFailure != nil && *p.EquipmentFailure {
		return true
	}
	if p.Enabled != nil && !*p.Enabled {
		return true
	}
	if p.OperStatus != "" && p.OperStatus != "ACTIVE" {
		return true
	}
	return false
}

func isFanFault(f FanState) bool {
	if f.Empty != nil && *f.Empty {
		return false
	}
	if f.EquipmentFailure != nil && *f.EquipmentFailure {
		return true
	}
	if f.OperStatus != "" && f.OperStatus != "ACTIVE" {
		return true
	}
	if f.SpeedRPM != nil && *f.SpeedRPM == 0 {
		return true
	}
	return false
}

func (s *Store) hardwareOf(dev *device) DeviceHardware {
	hs := domainStoreOf[*hardwareStore](dev, semantic.DomainHardware)
	if hs == nil {
		return DeviceHardware{
			Device:         dev.Name,
			PSUs:           []PSUState{},
			Fans:           []FanState{},
			TempSensors:    []TempSensorState{},
			Modules:        []HardwareModuleState{},
			TelemetryState: Unknown,
		}
	}
	return hs.snapshot(dev)
}

func (hs *hardwareStore) snapshot(dev *device) DeviceHardware {
	domState := Unknown
	if dom := dev.domains[semantic.DomainHardware]; dom != nil {
		domState = dom.state
	}
	hw := DeviceHardware{
		Device:         dev.Name,
		PSUs:           []PSUState{},
		Fans:           []FanState{},
		TempSensors:    []TempSensorState{},
		Modules:        []HardwareModuleState{},
		TelemetryState: domState,
	}

	var sumIn, sumOut, sumPSUUsed, sumChassisUsed, sumCap float64
	var hasIn, hasOut, hasPSUUsed, hasChassisUsed, hasCap bool

	// Index child SENSOR components (IOS-XR splits PSU power/voltage and fan RPM
	// onto sibling SENSOR components whose parent points at the PSU or FAN).
	psuChildren := map[string][]*hwComponent{}
	fanChildren := map[string][]*hwComponent{}
	for _, c := range hs.components {
		if !isChildHardwareSensor(c) {
			continue
		}
		if hasPSUMetrics(c) {
			parent := c.parent
			if parent == "" {
				parent, _ = iosxrPSUSensorParent(c.name)
			}
			if parent != "" {
				psuChildren[parent] = append(psuChildren[parent], c)
			}
		}
		if c.fanSpeedRPM != nil {
			parent := c.parent
			if parent == "" {
				parent, _ = iosxrFanSensorParent(c.name)
			}
			if parent != "" {
				fanChildren[parent] = append(fanChildren[parent], c)
			}
		}
	}
	for _, list := range psuChildren {
		if len(list) > 1 {
			sort.Slice(list, func(i, j int) bool { return list[i].name < list[j].name })
		}
	}
	for _, list := range fanChildren {
		if len(list) > 1 {
			sort.Slice(list, func(i, j int) bool { return list[i].name < list[j].name })
		}
	}

	for _, c := range hs.components {
		if c.lastUpdate.After(hw.LastUpdate) {
			hw.LastUpdate = c.lastUpdate
		}
		if c.compType == "CHASSIS" && c.usedPower != nil && *c.usedPower > 0 {
			sumChassisUsed += float64(*c.usedPower)
			hasChassisUsed = true
		}
		if isPSUComponent(c) {
			p := PSUState{
				Name:             c.name,
				OperStatus:       c.operStatus,
				Empty:            cloneBoolPtr(c.empty),
				Enabled:          cloneBoolPtr(c.psuEnabled),
				EquipmentFailure: cloneBoolPtr(c.equipFailure),
				CapacityW:        cloneFloatPtr(c.psuCapacity),
				InputPowerW:      cloneFloatPtr(c.psuInputPower),
				OutputPowerW:     cloneFloatPtr(c.psuOutputPower),
				InputVoltageV:    cloneFloatPtr(c.psuInputVoltage),
				OutputVoltageV:   cloneFloatPtr(c.psuOutputVoltage),
				InputCurrentA:    cloneFloatPtr(c.psuInputCurrent),
				OutputCurrentA:   cloneFloatPtr(c.psuOutputCurrent),
				LastUpdate:       c.lastUpdate,
			}
			if p.Empty == nil || !*p.Empty {
				for _, child := range psuChildren[c.name] {
					if p.Enabled == nil && child.psuEnabled != nil {
						p.Enabled = cloneBoolPtr(child.psuEnabled)
					}
					if p.CapacityW == nil && child.psuCapacity != nil {
						p.CapacityW = cloneFloatPtr(child.psuCapacity)
					}
					if p.InputPowerW == nil && child.psuInputPower != nil {
						p.InputPowerW = cloneFloatPtr(child.psuInputPower)
					}
					if p.OutputPowerW == nil && child.psuOutputPower != nil {
						p.OutputPowerW = cloneFloatPtr(child.psuOutputPower)
					}
					if p.InputVoltageV == nil && child.psuInputVoltage != nil {
						p.InputVoltageV = cloneFloatPtr(child.psuInputVoltage)
					}
					if p.OutputVoltageV == nil && child.psuOutputVoltage != nil {
						p.OutputVoltageV = cloneFloatPtr(child.psuOutputVoltage)
					}
					if p.InputCurrentA == nil && child.psuInputCurrent != nil {
						p.InputCurrentA = cloneFloatPtr(child.psuInputCurrent)
					}
					if p.OutputCurrentA == nil && child.psuOutputCurrent != nil {
						p.OutputCurrentA = cloneFloatPtr(child.psuOutputCurrent)
					}
					if child.lastUpdate.After(p.LastUpdate) {
						p.LastUpdate = child.lastUpdate
					}
				}
			}
			if p.CapacityW == nil && c.allocatedPower != nil && *c.allocatedPower > 0 {
				p.CapacityW = floatPtr(float64(*c.allocatedPower))
			}
			if c.usedPower != nil && *c.usedPower > 0 {
				p.UsedPowerW = floatPtr(float64(*c.usedPower))
			}
			if c.psuSlotEmpty != nil && *c.psuSlotEmpty {
				// No supply in the slot: whatever OpenConfig last said about it is stale.
				p = PSUState{Name: c.name, Empty: boolPtr(true), LastUpdate: c.lastUpdate}
			}
			p.Fault = isPSUFault(p) || eosPSUFault(c)
			if p.Fault {
				hw.PSUFaultCount++
			}
			if p.Empty == nil || !*p.Empty {
				if p.CapacityW != nil && *p.CapacityW > 0 {
					sumCap += *p.CapacityW
					hasCap = true
				}
				if p.InputPowerW != nil && *p.InputPowerW > 0 {
					sumIn += *p.InputPowerW
					hasIn = true
				}
				if p.OutputPowerW != nil && *p.OutputPowerW > 0 {
					sumOut += *p.OutputPowerW
					hasOut = true
				}
				if p.UsedPowerW != nil && *p.UsedPowerW > 0 {
					sumPSUUsed += *p.UsedPowerW
					hasPSUUsed = true
				}
			}
			hw.PSUs = append(hw.PSUs, p)
		}
		if isFanComponent(c) {
			operStatus := c.operStatus
			if operStatus == "" && c.parent != "" {
				if parentComp := hs.components[c.parent]; parentComp != nil && parentComp.compType == "FAN_TRAY" {
					operStatus = parentComp.operStatus
				}
			}
			f := FanState{
				Name:             c.name,
				OperStatus:       operStatus,
				Empty:            cloneBoolPtr(c.empty),
				EquipmentFailure: cloneBoolPtr(c.equipFailure),
				SpeedRPM:         cloneUintPtr(c.fanSpeedRPM),
				LastUpdate:       c.lastUpdate,
			}
			for _, child := range fanChildren[c.name] {
				if f.SpeedRPM == nil && child.fanSpeedRPM != nil {
					f.SpeedRPM = cloneUintPtr(child.fanSpeedRPM)
				}
				if child.lastUpdate.After(f.LastUpdate) {
					f.LastUpdate = child.lastUpdate
				}
			}
			f.Fault = isFanFault(f)
			if f.Fault {
				hw.FanFaultCount++
			}
			hw.Fans = append(hw.Fans, f)
		}
		if isChassisTempSensor(c) {
			lowA, lowW, highW, highA, highShut, alarmThr := sanitizeTempThresholds(
				c.tempLowAlarm, c.tempLowWarn, c.tempHighWarn, c.tempHighAlarm, c.tempHighShutdown, c.tempAlarmThreshold,
			)
			ts := TempSensorState{
				Name:            c.name,
				Description:     c.tempDescription,
				InstantC:        *c.tempInstant,
				AvgC:            cloneFloatPtr(c.tempAvg),
				MaxC:            cloneFloatPtr(c.tempMax),
				Alarm:           cloneBoolPtr(c.tempAlarm),
				AlarmThresholdC: alarmThr,
				LowAlarmC:       lowA,
				LowWarnC:        lowW,
				HighWarnC:       highW,
				HighAlarmC:      highA,
				HighShutdownC:   highShut,
				LastUpdate:      c.lastUpdate,
			}
			if ts.Alarm != nil && *ts.Alarm {
				hw.TempAlarmCount++
			}
			if hw.MaxTempC == nil || ts.InstantC > *hw.MaxTempC {
				v := ts.InstantC
				hw.MaxTempC = &v
			}
			hw.TempSensors = append(hw.TempSensors, ts)
		}
		if isModuleComponent(c) {
			hw.Modules = append(hw.Modules, HardwareModuleState{
				Name:                 c.name,
				Type:                 c.compType,
				OperStatus:           c.operStatus,
				Empty:                cloneBoolPtr(c.empty),
				EquipmentFailure:     cloneBoolPtr(c.equipFailure),
				EquipmentMismatch:    cloneBoolPtr(c.equipMismatch),
				FirmwareVersion:      c.firmwareVersion,
				RedundantRole:        c.redundantRole,
				SwitchoverReady:      cloneBoolPtr(c.switchoverReady),
				LastSwitchoverTime:   cloneTimePtr(c.lastSwitchoverTime),
				LastSwitchoverReason: c.lastSwitchoverReason,
				LastRebootTime:       cloneTimePtr(c.lastRebootTime),
				LastRebootReason:     c.lastRebootReason,
				MemoryAvailableBytes: cloneUintPtr(c.memoryAvailable),
				MemoryUtilizedBytes:  cloneUintPtr(c.memoryUtilized),
				LastUpdate:           c.lastUpdate,
			})
		}
	}

	// Power rollup precedence (never double-count CHASSIS + PSUs):
	// 1) sum(PSU input_power) -> 2) sum(PSU output_power) -> 3) sum(PSU used_power) -> 4) CHASSIS used_power.
	switch {
	case hasIn:
		hw.TotalPowerW = floatPtr(sumIn)
	case hasOut:
		hw.TotalPowerW = floatPtr(sumOut)
	case hasPSUUsed:
		hw.TotalPowerW = floatPtr(sumPSUUsed)
	case hasChassisUsed:
		hw.TotalPowerW = floatPtr(sumChassisUsed)
	}
	if hasCap {
		hw.PowerCapacityW = floatPtr(sumCap)
	}

	sort.Slice(hw.PSUs, func(i, j int) bool { return hw.PSUs[i].Name < hw.PSUs[j].Name })
	sort.Slice(hw.Fans, func(i, j int) bool { return hw.Fans[i].Name < hw.Fans[j].Name })
	sort.Slice(hw.TempSensors, func(i, j int) bool { return hw.TempSensors[i].Name < hw.TempSensors[j].Name })
	sort.Slice(hw.Modules, func(i, j int) bool { return hw.Modules[i].Name < hw.Modules[j].Name })
	return hw
}

// HasData reports whether the snapshot holds any PSU, fan, temperature, power, or module telemetry.
func (hw DeviceHardware) HasData() bool {
	return len(hw.PSUs) > 0 || len(hw.Fans) > 0 || len(hw.TempSensors) > 0 ||
		hw.TotalPowerW != nil || len(hw.Modules) > 0
}

func (hs *hardwareStore) Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event {
	var rs *resourcesStore
	var beforeTotal, beforeUsed uint64
	var beforeOK bool
	wantsRes := ctx != nil && ctx.hasSink && hs.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainResources)
	if wantsRes && usesControllerCardMemory(dev.Platform) {
		if rs = domainStoreOf[*resourcesStore](dev, semantic.DomainResources); rs != nil {
			beforeTotal, beforeUsed, _, beforeOK = activeControllerCardMem(dev)
		}
	}
	var removed bool
	for k, c := range hs.components {
		if c.lastUpdate.Before(since) {
			delete(hs.components, k)
			// Every hardware leaf refreshes components, so its fact maps go stale together.
			delete(hs.compTypes, k)
			delete(hs.compPending, k)
			removed = true
		}
	}
	pending := hs.pendingEvent
	pendRem := hs.pendingRemoved
	hs.pendingEvent = false
	hs.pendingRemoved = false
	if !removed && !pending {
		return nil
	}
	var evs []Event
	if ctx != nil && ctx.hasSink {
		snap := hs.snapshot(dev)
		if removed || pendRem || snap.HasData() {
			evs = append(evs, Event{Kind: HardwareUpdate, Device: dev.Name, At: now, Hardware: &snap})
		}
	}
	if rs != nil {
		afterTotal, afterUsed, _, afterOK := activeControllerCardMem(dev)
		if beforeOK != afterOK || beforeTotal != afterTotal || beforeUsed != afterUsed {
			resSnap := rs.snapshot(dev)
			evs = append(evs, Event{Kind: ResourcesUpdate, Device: dev.Name, At: now, Resources: &resSnap})
		}
	}
	return evs
}

// Hardware returns one device's rolled-up PSU, fan, and temperature telemetry.
func (s *Store) Hardware(deviceName string) (DeviceHardware, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return DeviceHardware{}, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return DeviceHardware{}, false
	}
	return s.hardwareOf(dev), true
}

// AllHardware returns hardware telemetry for every device that has reported
// at least one PSU, fan, temperature sensor, chassis power, or module reading.
func (s *Store) AllHardware() []DeviceHardware {
	devs := s.sortedDevices()
	out := make([]DeviceHardware, 0, len(devs))
	for _, dev := range devs {
		dev.mu.RLock()
		if !dev.removed {
			hw := s.hardwareOf(dev)
			if hw.HasData() {
				out = append(out, hw)
			}
		}
		dev.mu.RUnlock()
	}
	return out
}
