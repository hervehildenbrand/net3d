package semantic

import gnmipb "github.com/openconfig/gnmi/proto/gnmi"

func init() {
	RegisterClassifier("system", classifySystem)
	RegisterClassifier("components", classifyHardwareComponent)
}

func classifyHardwareComponent(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 3 || name(elems[1]) != "component" || name(elems[2]) == "transceiver" || name(elems[2]) == "cpu" {
		return Observation{}, false
	}
	compName := elems[1].GetKey()["name"]
	if len(elems) == 3 {
		if compName != "" && name(elems[2]) == "state" {
			return Observation{Domain: DomainHardware, Interface: compName, Field: CompEntity}, true
		}
		return Observation{}, false
	}
	return classifyHardware(compName, elems[2:])
}

var systemLeaves = map[string]Field{
	"hostname":                     SysHostname,
	"software-version":             SysSoftwareVersion,
	"boot-time":                    SysBootTime,
	"current-datetime":             SysCurrentDatetime,
	"last-configuration-timestamp": SysLastConfigTimestamp,
}

var compStateLeaves = map[string]Field{
	"type":                 CompType,
	"parent":               CompParent,
	"mfg-name":             CompMfgName,
	"part-no":              CompPartNo,
	"serial-no":            CompSerialNo,
	"hardware-version":     CompHardwareVersion,
	"software-version":     CompSoftwareVersion,
	"firmware-version":     CompFirmwareVersion,
	"description":          CompDescription,
	"last-reboot-reason":   CompLastRebootReason,
	"last-reboot-time":     CompLastRebootTime,
	"redundant-role":       CompRedundantRole,
	"switchover-ready":     CompSwitchoverReady,
	"last-switchover-time": CompLastSwitchoverTime,
	"oper-status":          CompOperStatus,
	"empty":                CompEmpty,
	"equipment-failure":    CompEquipFailure,
	"equipment-mismatch":   CompEquipMismatch,
	"allocated-power":      CompAllocatedPower,
	"used-power":           CompUsedPower,
}

var compMemoryLeaves = map[string]Field{
	"available": CompMemoryAvailable,
	"utilized":  CompMemoryUtilized,
}

var compSwitchoverReasonLeaves = map[string]Field{
	"details": CompLastSwitchoverReason,
	"trigger": CompLastSwitchoverReason,
}

var compTempLeaves = map[string]Field{
	"instant":         CompTempInstant,
	"avg":             CompTempAvg,
	"max":             CompTempMax,
	"alarm-status":    CompTempAlarm,
	"alarm-threshold": CompTempAlarmThreshold,
}

var psuStateLeaves = map[string]Field{
	"enabled":        PSUEnabled,
	"capacity":       PSUCapacity,
	"input-power":    PSUInputPower,
	"output-power":   PSUOutputPower,
	"input-voltage":  PSUInputVoltage,
	"output-voltage": PSUOutputVoltage,
	"input-current":  PSUInputCurrent,
	"output-current": PSUOutputCurrent,
}

var fanStateLeaves = map[string]Field{
	"speed": FanSpeedRPM,
}

// classifySystem maps /system/state/{hostname,software-version,boot-time,current-datetime,last-configuration-timestamp} into DomainSystem.
func classifySystem(elems []*gnmipb.PathElem) (Observation, bool) {
	// elems[0] == "system"
	if len(elems) != 3 || name(elems[1]) != "state" {
		return Observation{}, false
	}
	f, ok := systemLeaves[name(elems[2])]
	if !ok {
		return Observation{}, false
	}
	return Observation{Domain: DomainSystem, Field: f}, true
}

// classifyHardware maps non-transceiver leaves under /components/component[name=X]/...
// into DomainHardware. Interface holds the component name.
func classifyHardware(compName string, rest []*gnmipb.PathElem) (Observation, bool) {
	if compName == "" || len(rest) < 2 {
		return Observation{}, false
	}
	o := Observation{Domain: DomainHardware, Interface: compName}
	switch {
	case len(rest) == 2 && name(rest[0]) == "state":
		if f, ok := compStateLeaves[name(rest[1])]; ok {
			o.Field = f
			return o, true
		}
	case len(rest) == 3 && name(rest[0]) == "state" && name(rest[1]) == "memory":
		if f, ok := compMemoryLeaves[name(rest[2])]; ok {
			o.Field = f
			return o, true
		}
	case len(rest) == 3 && name(rest[0]) == "state" && name(rest[1]) == "last-switchover-reason":
		if f, ok := compSwitchoverReasonLeaves[name(rest[2])]; ok {
			o.Field = f
			return o, true
		}
	case len(rest) == 3 && name(rest[0]) == "state" && name(rest[1]) == "temperature":
		if f, ok := compTempLeaves[name(rest[2])]; ok {
			o.Field = f
			return o, true
		}
	case len(rest) == 3 && name(rest[0]) == "power-supply" && name(rest[1]) == "state":
		if f, ok := psuStateLeaves[name(rest[2])]; ok {
			o.Field = f
			return o, true
		}
	case len(rest) == 3 && name(rest[0]) == "fan" && name(rest[1]) == "state":
		if f, ok := fanStateLeaves[name(rest[2])]; ok {
			o.Field = f
			return o, true
		}
	}
	return Observation{}, false
}
