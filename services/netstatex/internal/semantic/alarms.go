package semantic

import gnmipb "github.com/openconfig/gnmi/proto/gnmi"

func init() {
	RegisterClassifier("system", classifyAlarms)
}

var alarmStateFields = map[string]Field{
	"id":           AlarmID,
	"resource":     AlarmResource,
	"severity":     AlarmSeverity,
	"text":         AlarmText,
	"type-id":      AlarmTypeID,
	"time-created": AlarmTimeCreated,
}

func classifyAlarms(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 2 || name(elems[1]) != "alarms" {
		return Observation{}, false
	}
	if len(elems) == 2 {
		return Observation{Domain: DomainAlarms}, true
	}
	if name(elems[2]) != "alarm" {
		return Observation{}, false
	}
	id := elems[2].GetKey()["id"]
	if len(elems) == 3 {
		return Observation{Domain: DomainAlarms, NeighborKey: id}, true
	}
	if id == "" || name(elems[3]) != "state" {
		return Observation{}, false
	}
	if len(elems) == 4 {
		return Observation{Domain: DomainAlarms, NeighborKey: id}, true
	}
	if len(elems) != 5 {
		return Observation{}, false
	}
	f, ok := alarmStateFields[name(elems[4])]
	if !ok {
		return Observation{}, false
	}
	return Observation{Domain: DomainAlarms, NeighborKey: id, Field: f}, true
}
