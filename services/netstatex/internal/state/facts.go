package state

import (
	"strings"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

type systemStore struct{}

var systemStoreSingleton DomainStore = &systemStore{}

func (*systemStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	for _, o := range batch {
		if dev.applySystem(o) {
			ctx.markFacts(o.RecvTS)
		}
	}
}

func (*systemStore) Reconcile(_ *device, _, _ time.Time, _ *applyCtx) []Event { return nil }
func (*systemStore) Tick(_ *device, _ time.Time) []Event                      { return nil }

func (f Facts) empty() bool {
	return f.Hostname == "" && f.SoftwareVersion == "" && f.BootTime == nil &&
		f.LastConfigChange == nil && f.ClockSkewSeconds == nil &&
		f.Vendor == "" && f.Model == "" && f.SerialNo == "" &&
		f.HardwareVersion == "" && f.Description == "" &&
		f.LastRebootReason == "" && f.LastRebootTime == nil
}

func cloneTimePtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

func cloneFacts(f Facts) *Facts {
	if f.empty() {
		return nil
	}
	cp := f
	cp.BootTime = cloneTimePtr(f.BootTime)
	cp.LastConfigChange = cloneTimePtr(f.LastConfigChange)
	cp.ClockSkewSeconds = cloneFloatPtr(f.ClockSkewSeconds)
	cp.LastRebootTime = cloneTimePtr(f.LastRebootTime)
	return &cp
}

func swapTimePtr(dst **time.Time, v *time.Time) bool {
	if *dst == nil && v == nil {
		return false
	}
	if *dst != nil && v != nil && (*dst).Equal(*v) {
		return false
	}
	*dst = cloneTimePtr(v)
	return true
}

func applyEpochFact(dst **time.Time, o semantic.Observation) bool {
	var t *time.Time
	if !o.Delete {
		t = decodeEpochTime(o.Uint)
	}
	return swapTimePtr(dst, t)
}

func (dev *device) applySystem(o semantic.Observation) bool {
	switch o.Field {
	case semantic.SysHostname:
		v := ""
		if !o.Delete {
			v = strings.TrimSpace(o.Str)
		}
		return swap(&dev.facts.Hostname, v)
	case semantic.SysSoftwareVersion:
		v := ""
		if !o.Delete {
			v = strings.TrimSpace(o.Str)
		}
		dev.sysSoftwareVersion = v
		return dev.recomputeSoftwareVersion()
	case semantic.SysBootTime:
		return applyEpochFact(&dev.facts.BootTime, o)
	case semantic.SysLastConfigTimestamp:
		return applyEpochFact(&dev.facts.LastConfigChange, o)
	case semantic.SysCurrentDatetime:
		if o.Delete {
			dev.facts.ClockSkewSeconds = nil
			return false
		}
		deviceClock, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(o.Str))
		if err != nil {
			return false
		}
		// Update volatile clock skew in place without marking facts dirty so 60s
		// current-datetime ticks do not flood DeviceUpdate events or the journal.
		dev.facts.ClockSkewSeconds = floatPtr(deviceClock.Sub(o.RecvTS).Seconds())
		return false
	}
	return false
}

func (dev *device) recomputeSoftwareVersion() bool {
	want := dev.sysSoftwareVersion
	if want == "" {
		want = dev.compSoftwareVersion
	}
	return swap(&dev.facts.SoftwareVersion, want)
}

func (hs *hardwareStore) applyHardwareFact(dev *device, o semantic.Observation) bool {
	comp := o.Interface
	if comp == "" {
		return false
	}
	if o.Field == semantic.CompType {
		if o.Delete {
			delete(hs.compTypes, comp)
			return false
		}
		if hs.compTypes == nil {
			hs.compTypes = map[string]string{}
		}
		ct := strings.TrimSpace(o.Str)
		hs.compTypes[comp] = ct
		changed := false
		if pending := hs.compPending[comp]; pending != nil {
			delete(hs.compPending, comp)
			for _, po := range pending {
				if dev.applyTypedComponentFact(ct, po) {
					changed = true
				}
			}
		}
		return changed
	}
	ct, known := hs.compTypes[comp]
	if !known {
		if o.Delete {
			if p := hs.compPending[comp]; p != nil {
				delete(p, o.Field)
			}
			return false
		}
		if hs.compPending == nil {
			hs.compPending = map[string]map[semantic.Field]semantic.Observation{}
		}
		if hs.compPending[comp] == nil {
			hs.compPending[comp] = map[semantic.Field]semantic.Observation{}
		}
		hs.compPending[comp][o.Field] = o
		return false
	}
	return dev.applyTypedComponentFact(ct, o)
}

func (dev *device) applyTypedComponentFact(compType string, o semantic.Observation) bool {
	switch compType {
	case "CHASSIS":
		v := ""
		if !o.Delete {
			v = strings.TrimSpace(o.Str)
		}
		switch o.Field {
		case semantic.CompMfgName:
			return swap(&dev.facts.Vendor, v)
		case semantic.CompPartNo:
			if v == "BUILTIN" || v == "N/A" {
				return false
			}
			return swap(&dev.facts.Model, v)
		case semantic.CompSerialNo:
			if v == "BUILTIN" || v == "N/A" {
				return false
			}
			return swap(&dev.facts.SerialNo, v)
		case semantic.CompHardwareVersion:
			return swap(&dev.facts.HardwareVersion, v)
		case semantic.CompDescription:
			return swap(&dev.facts.Description, v)
		case semantic.CompLastRebootReason:
			return swap(&dev.facts.LastRebootReason, v)
		case semantic.CompLastRebootTime:
			return applyEpochFact(&dev.facts.LastRebootTime, o)
		case semantic.CompSoftwareVersion:
			if v != "" && dev.compSoftwareVersion == "" {
				dev.compSoftwareVersion = v
				return dev.recomputeSoftwareVersion()
			}
		}
	case "OPERATING_SYSTEM", "CONTROLLER_CARD":
		if o.Field == semantic.CompSoftwareVersion && !o.Delete {
			if v := strings.TrimSpace(o.Str); v != "" {
				dev.compSoftwareVersion = v
				return dev.recomputeSoftwareVersion()
			}
		}
	}
	return false
}
