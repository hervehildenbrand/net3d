package semantic

import gnmipb "github.com/openconfig/gnmi/proto/gnmi"

func init() {
	RegisterClassifier("system", classifySystemResources)
	RegisterClassifier("components", classifyComponentCPU)
	RegisterClassifier("memory-summary", classifyIOSXRMemory)
}

var cpuStatIndex = map[string]int{
	"instant": 0,
	"avg":     1,
	"min":     2,
	"max":     3,
}

var sysCPULeaves = map[string][4]Field{
	"total":              {CPUTotalInstant, CPUTotalAvg, CPUTotalMin, CPUTotalMax},
	"user":               {CPUUserInstant, CPUUserAvg, CPUUserMin, CPUUserMax},
	"kernel":             {CPUKernelInstant, CPUKernelAvg, CPUKernelMin, CPUKernelMax},
	"idle":               {CPUIdleInstant, CPUIdleAvg, CPUIdleMin, CPUIdleMax},
	"wait":               {CPUWaitInstant, CPUWaitAvg, CPUWaitMin, CPUWaitMax},
	"nice":               {CPUNiceInstant, CPUNiceAvg, CPUNiceMin, CPUNiceMax},
	"software-interrupt": {CPUSoftIRQInstant, CPUSoftIRQAvg, CPUSoftIRQMin, CPUSoftIRQMax},
	"hardware-interrupt": {CPUHardIRQInstant, CPUHardIRQAvg, CPUHardIRQMin, CPUHardIRQMax},
}

var sysMemoryLeaves = map[string]Field{
	"physical": MemPhysical,
	"reserved": MemReserved,
	"used":     MemUsed,
	"free":     MemFree,
}

var compCPUFields = [4]Field{
	CompCPUInstant,
	CompCPUAvg,
	CompCPUMin,
	CompCPUMax,
}

var iosxrMemoryLeaves = map[string]Field{
	"ram-memory":              NodeMemTotal,
	"free-physical-memory":    NodeMemFree,
	"free-application-memory": NodeMemFreeApp,
	"reserved-memory":         NodeMemReserved,
}

// classifySystemResources maps OpenConfig /system/cpus/cpu[index=X]/state/...
// and /system/memory/state/... leaves (plus entity/container deletes) into
// DomainResources, leaving Interface empty and Extra nil.
func classifySystemResources(elems []*gnmipb.PathElem) (Observation, bool) {
	// elems[0] == "system"
	if len(elems) < 2 {
		return Observation{}, false
	}
	switch name(elems[1]) {
	case "cpus":
		if len(elems) < 3 || name(elems[2]) != "cpu" {
			return Observation{}, false
		}
		idx := elems[2].GetKey()["index"]
		if idx == "" {
			return Observation{}, false
		}
		o := Observation{Domain: DomainResources, NeighborKey: idx}
		switch len(elems) {
		case 3:
			return o, true
		case 4:
			if name(elems[3]) == "state" {
				return o, true
			}
		case 6:
			if name(elems[3]) == "state" {
				if bucket, ok := sysCPULeaves[name(elems[4])]; ok {
					if statIdx, ok := cpuStatIndex[name(elems[5])]; ok {
						o.Field = bucket[statIdx]
						return o, true
					}
				}
			}
		}
	case "memory":
		o := Observation{Domain: DomainResources}
		switch len(elems) {
		case 2:
			return o, true
		case 3:
			if name(elems[2]) == "state" {
				return o, true
			}
		case 4:
			if name(elems[2]) == "state" {
				if f, ok := sysMemoryLeaves[name(elems[3])]; ok {
					o.Field = f
					return o, true
				}
			}
		}
	}
	return Observation{}, false
}

// classifyComponentCPU maps /components/component[name=X]/cpu/utilization/state/...
// leaves (and /cpu subtree deletes) into DomainResources with Interface set to
// the component name. Root /components/component[name=X] deletes remain owned
// by classifyOpticsComponent.
func classifyComponentCPU(elems []*gnmipb.PathElem) (Observation, bool) {
	// elems[0] == "components"
	if len(elems) < 3 || name(elems[1]) != "component" || name(elems[2]) != "cpu" {
		return Observation{}, false
	}
	compName := elems[1].GetKey()["name"]
	if compName == "" {
		return Observation{}, false
	}
	o := Observation{Domain: DomainResources, Interface: compName}
	switch len(elems) {
	case 3:
		o.Field = CompCPUEntity
		return o, true
	case 4:
		if name(elems[3]) == "utilization" {
			o.Field = CompCPUEntity
			return o, true
		}
	case 5:
		if name(elems[3]) == "utilization" && name(elems[4]) == "state" {
			o.Field = CompCPUEntity
			return o, true
		}
	case 6:
		if name(elems[3]) == "utilization" && name(elems[4]) == "state" {
			if statIdx, ok := cpuStatIndex[name(elems[5])]; ok {
				o.Field = compCPUFields[statIdx]
				return o, true
			}
		}
	}
	return Observation{}, false
}

// classifyIOSXRMemory maps Cisco-IOS-XR-nto-misc-oper
// /memory-summary/nodes/node[node-name=X]/summary/* into DomainResources with
// Interface set to node-name.
func classifyIOSXRMemory(elems []*gnmipb.PathElem) (Observation, bool) {
	// elems[0] == "memory-summary"
	if len(elems) < 3 || name(elems[1]) != "nodes" || name(elems[2]) != "node" {
		return Observation{}, false
	}
	nodeName := elems[2].GetKey()["node-name"]
	if nodeName == "" {
		return Observation{}, false
	}
	o := Observation{Domain: DomainResources, Interface: nodeName}
	switch len(elems) {
	case 3:
		o.Field = NodeMemEntity
		return o, true
	case 4:
		if name(elems[3]) == "summary" {
			o.Field = NodeMemEntity
			return o, true
		}
	case 5:
		if name(elems[3]) == "summary" {
			if f, ok := iosxrMemoryLeaves[name(elems[4])]; ok {
				o.Field = f
				return o, true
			}
		}
	}
	return Observation{}, false
}
