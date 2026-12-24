package semantic

import gnmipb "github.com/openconfig/gnmi/proto/gnmi"

func init() {
	RegisterClassifier("qos", classifyQoS)
	RegisterClassifier("interfaces", classifyJunosPFCEthernet)
}

var qosQueueLeaves = map[string]Field{
	"transmit-pkts":     QoSQueueTransmitPkts,
	"transmit-octets":   QoSQueueTransmitOctets,
	"dropped-pkts":      QoSQueueDroppedPkts,
	"dropped-octets":    QoSQueueDroppedOctets,
	"wred-dropped-pkts": QoSQueueWREDDroppedPkts,
	"ecn-marked-pkts":   QoSQueueECNMarkedPkts,
	"max-queue-len":     QoSQueueMaxLenBytes,
	"avg-queue-len":     QoSQueueAvgLenBytes,
}

// shortcut: OpenConfig /qos/.../pfc is kept minimal (canonical OC leaves only)
// because none of the 6 hardware targets answered /qos/.../pfc; Junos EVO uses
// classifyJunosPFCEthernet instead.
var qosPFCLeaves = map[string]Field{
	"rx-pause-pkts":     QoSPFCRxPausePkts,
	"tx-pause-pkts":     QoSPFCTxPausePkts,
	"watchdog-detected": QoSPFCWatchdogDetected,
	"watchdog-restored": QoSPFCWatchdogRestored,
}

// classifyQoS maps OpenConfig /qos/interfaces/interface[interface-id=X]/...
// output queue and PFC leaves into DomainQoS. Interface holds the interface
// name, NeighborKey holds the queue name or PFC priority, and Extra is nil.
func classifyQoS(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 3 || name(elems[1]) != "interfaces" || name(elems[2]) != "interface" {
		return Observation{}, false
	}
	k := elems[2].GetKey()
	iface := k["interface-id"]
	if iface == "" {
		iface = k["name"]
	}
	if iface == "" {
		return Observation{}, false
	}
	rest := elems[3:]
	if len(rest) == 0 {
		return Observation{Domain: DomainQoS, Interface: iface}, true
	}
	switch name(rest[0]) {
	case "output":
		if len(rest) < 3 || name(rest[1]) != "queues" || name(rest[2]) != "queue" {
			return Observation{}, false
		}
		queue := rest[2].GetKey()["name"]
		if queue == "" {
			return Observation{}, false
		}
		if len(rest) == 3 {
			return Observation{Domain: DomainQoS, Interface: iface, NeighborKey: queue, Field: QoSQueueEntity}, true
		}
		if len(rest) == 5 && name(rest[3]) == "state" {
			if f, ok := qosQueueLeaves[name(rest[4])]; ok {
				return Observation{Domain: DomainQoS, Interface: iface, NeighborKey: queue, Field: f}, true
			}
		}
	case "pfc":
		if len(rest) < 3 || name(rest[1]) != "pfc-priorities" || name(rest[2]) != "pfc-priority" {
			return Observation{}, false
		}
		pk := rest[2].GetKey()
		prio := pk["dot1p"]
		if prio == "" {
			prio = pk["priority"]
		}
		if prio == "" {
			return Observation{}, false
		}
		if len(rest) == 3 {
			return Observation{Domain: DomainQoS, Interface: iface, NeighborKey: prio, Field: QoSPFCEntity}, true
		}
		if len(rest) == 5 && name(rest[3]) == "state" {
			if f, ok := qosPFCLeaves[name(rest[4])]; ok {
				return Observation{Domain: DomainQoS, Interface: iface, NeighborKey: prio, Field: f}, true
			}
		}
		if len(rest) == 6 && name(rest[3]) == "state" && name(rest[4]) == "statistics" {
			if f, ok := qosPFCLeaves[name(rest[5])]; ok {
				return Observation{Domain: DomainQoS, Interface: iface, NeighborKey: prio, Field: f}, true
			}
		}
	}
	return Observation{}, false
}

// classifyJunosPFCEthernet maps Junos Evolved's
// /interfaces/interface[name=X]/ethernet/state/counters/jnx-pfc-statistics[priority=P]/{in,out}-mac-pause-frames
// into DomainQoS PFC observations without interfering with DomainInterface ethernet counters.
func classifyJunosPFCEthernet(elems []*gnmipb.PathElem) (Observation, bool) {
	if len(elems) < 6 || name(elems[1]) != "interface" || name(elems[2]) != "ethernet" ||
		name(elems[3]) != "state" || name(elems[4]) != "counters" || name(elems[5]) != "jnx-pfc-statistics" {
		return Observation{}, false
	}
	iface := elems[1].GetKey()["name"]
	prio := elems[5].GetKey()["priority"]
	if iface == "" || prio == "" {
		return Observation{}, false
	}
	if len(elems) == 6 {
		return Observation{Domain: DomainQoS, Interface: iface, NeighborKey: prio, Field: QoSPFCEntity}, true
	}
	if len(elems) == 7 {
		switch name(elems[6]) {
		case "in-mac-pause-frames":
			return Observation{Domain: DomainQoS, Interface: iface, NeighborKey: prio, Field: QoSPFCRxPausePkts}, true
		case "out-mac-pause-frames":
			return Observation{Domain: DomainQoS, Interface: iface, NeighborKey: prio, Field: QoSPFCTxPausePkts}, true
		}
	}
	return Observation{}, false
}
