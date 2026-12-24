package semantic

import (
	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
)

func init() {
	RegisterClassifier("network-instances", classifyBGP)
}

// Explicit allowlist of BGP neighbor state leaves. auth-password is
// deliberately absent and will always be dropped as unmapped.
var bgpNeighborStateLeaves = map[string]Field{
	"peer-as":                 BGPPeerAS,
	"local-as":                BGPLocalAS,
	"peer-type":               BGPPeerType,
	"peer-group":              BGPPeerGroup,
	"description":             BGPDescription,
	"session-state":           BGPSessionState,
	"last-established":        BGPLastEstablished,
	"established-transitions": BGPEstablishedTransitions,
}

var bgpNeighborPrefixLeaves = map[string]Field{
	"received":  BGPPrefixesReceived,
	"accepted":  BGPPrefixesAccepted,
	"installed": BGPPrefixesInstalled,
	"sent":      BGPPrefixesSent,
}

var bgpNeighborMsgRxLeaves = map[string]Field{
	"UPDATE":                          BGPUpdatesReceived,
	"NOTIFICATION":                    BGPNotificationsReceived,
	"last-notification-error-code":    BGPLastNotifErrorCodeReceived,
	"last-notification-error-subcode": BGPLastNotifErrorSubcodeReceived,
	"last-notification-time":          BGPLastNotifTimeReceived,
}

var bgpNeighborMsgTxLeaves = map[string]Field{
	"UPDATE":                          BGPUpdatesSent,
	"NOTIFICATION":                    BGPNotificationsSent,
	"last-notification-error-code":    BGPLastNotifErrorCodeSent,
	"last-notification-error-subcode": BGPLastNotifErrorSubcodeSent,
	"last-notification-time":          BGPLastNotifTimeSent,
}

var bgpNeighborQueueLeaves = map[string]Field{
	"input":  BGPQueueInput,
	"output": BGPQueueOutput,
}

var bgpGroupStateLeaves = map[string]Field{
	"peer-type": BGPGroupPeerType,
	"peer-as":   BGPGroupPeerAS,
}

var bgpGroupPrefixLeaves = map[string]Field{
	"received":  BGPGroupPrefixesReceived,
	"accepted":  BGPGroupPrefixesAccepted,
	"installed": BGPGroupPrefixesInstalled,
	"sent":      BGPGroupPrefixesSent,
}

// classifyBGP recognises OpenConfig BGP neighbor/peer-group leaves and
// network-instance interface bindings under /network-instances.
// It never matches IS-IS paths or top-level network-instance deletes (leaving
// those for classifyISIS), and never maps auth-password or BGP RIB paths.
func classifyBGP(elems []*gnmipb.PathElem) (Observation, bool) {
	// elems[0] == "network-instances"
	if len(elems) < 4 || name(elems[1]) != "network-instance" {
		return Observation{}, false
	}
	ni := elems[1].GetKey()["name"]
	if ni == "" {
		return Observation{}, false
	}
	o := Observation{Domain: DomainBGP}

	// /network-instances/network-instance[name=X]/interfaces/interface[id=Y](/state/interface)
	if name(elems[2]) == "interfaces" && name(elems[3]) == "interface" {
		key := elems[3].GetKey()["id"]
		if key == "" {
			return Observation{}, false
		}
		rest := elems[4:]
		if len(rest) == 0 {
			o.Extra = &Scope{NetworkInstance: ni, Key: key}
			return o, true // delete scope for one NI interface member
		}
		if len(rest) == 2 && name(rest[0]) == "state" && name(rest[1]) == "interface" {
			o.Field = NIInterface
			o.Extra = &Scope{NetworkInstance: ni, Key: key}
			return o, true
		}
		return Observation{}, false
	}

	// /network-instances/network-instance[name=X]/protocols/protocol[identifier=BGP]/bgp/...
	if len(elems) < 6 || name(elems[2]) != "protocols" || name(elems[3]) != "protocol" || name(elems[4]) != "bgp" {
		return Observation{}, false
	}
	if gnmi.StripPrefix(elems[3].GetKey()["identifier"]) != "BGP" {
		return Observation{}, false
	}
	rest := elems[5:]
	switch name(rest[0]) {
	case "neighbors":
		if len(rest) < 2 || name(rest[1]) != "neighbor" {
			return Observation{}, false
		}
		o.NeighborKey = rest[1].GetKey()["neighbor-address"]
		if o.NeighborKey == "" {
			return Observation{}, false
		}
		sub := rest[2:]
		switch {
		case len(sub) == 0:
			o.Extra = &Scope{NetworkInstance: ni}
			return o, true // entity delete for one BGP neighbor
		case len(sub) == 2 && name(sub[0]) == "state":
			if f, ok := bgpNeighborStateLeaves[name(sub[1])]; ok {
				o.Field = f
				o.Extra = &Scope{NetworkInstance: ni}
				return o, true
			}
		case len(sub) == 4 && name(sub[0]) == "state" && name(sub[1]) == "messages":
			var table map[string]Field
			switch name(sub[2]) {
			case "received":
				table = bgpNeighborMsgRxLeaves
			case "sent":
				table = bgpNeighborMsgTxLeaves
			}
			if f, ok := table[name(sub[3])]; ok {
				o.Field = f
				o.Extra = &Scope{NetworkInstance: ni}
				return o, true
			}
		case len(sub) == 3 && name(sub[0]) == "state" && name(sub[1]) == "queues":
			if f, ok := bgpNeighborQueueLeaves[name(sub[2])]; ok {
				o.Field = f
				o.Extra = &Scope{NetworkInstance: ni}
				return o, true
			}
		case len(sub) == 3 && name(sub[0]) == "timers" && name(sub[1]) == "state" && name(sub[2]) == "negotiated-hold-time":
			o.Field = BGPNegotiatedHoldTime
			o.Extra = &Scope{NetworkInstance: ni}
			return o, true
		case (len(sub) == 2 || (len(sub) == 3 && name(sub[2]) == "state")) && name(sub[0]) == "afi-safis" && name(sub[1]) == "afi-safi":
			afi := gnmi.StripPrefix(sub[1].GetKey()["afi-safi-name"])
			if afi == "" {
				return Observation{}, false
			}
			o.Field = BGPAFISEntity
			o.Extra = &Scope{NetworkInstance: ni, AFI: afi}
			return o, true
		case len(sub) >= 4 && name(sub[0]) == "afi-safis" && name(sub[1]) == "afi-safi" && name(sub[2]) == "state":
			afi := gnmi.StripPrefix(sub[1].GetKey()["afi-safi-name"])
			if afi == "" {
				return Observation{}, false
			}
			switch {
			case len(sub) == 4 && name(sub[3]) == "active":
				o.Field = BGPAFISActive
				o.Extra = &Scope{NetworkInstance: ni, AFI: afi}
				return o, true
			case len(sub) == 5 && name(sub[3]) == "prefixes":
				if f, ok := bgpNeighborPrefixLeaves[name(sub[4])]; ok {
					o.Field = f
					o.Extra = &Scope{NetworkInstance: ni, AFI: afi}
					return o, true
				}
			}
		}
	case "peer-groups":
		if len(rest) < 2 || name(rest[1]) != "peer-group" {
			return Observation{}, false
		}
		pg := rest[1].GetKey()["peer-group-name"]
		if pg == "" {
			return Observation{}, false
		}
		sub := rest[2:]
		switch {
		case len(sub) == 0:
			o.Extra = &Scope{NetworkInstance: ni, PeerGroup: pg}
			return o, true // entity delete for one BGP peer-group
		case len(sub) == 2 && name(sub[0]) == "state":
			if f, ok := bgpGroupStateLeaves[name(sub[1])]; ok {
				o.Field = f
				o.Extra = &Scope{NetworkInstance: ni, PeerGroup: pg}
				return o, true
			}
		case (len(sub) == 2 || (len(sub) == 3 && name(sub[2]) == "state")) && name(sub[0]) == "afi-safis" && name(sub[1]) == "afi-safi":
			afi := gnmi.StripPrefix(sub[1].GetKey()["afi-safi-name"])
			if afi == "" {
				return Observation{}, false
			}
			o.Field = BGPAFISEntity
			o.Extra = &Scope{NetworkInstance: ni, PeerGroup: pg, AFI: afi}
			return o, true
		case len(sub) == 5 && name(sub[0]) == "afi-safis" && name(sub[1]) == "afi-safi" &&
			name(sub[2]) == "state" && name(sub[3]) == "prefixes":
			afi := gnmi.StripPrefix(sub[1].GetKey()["afi-safi-name"])
			if afi == "" {
				return Observation{}, false
			}
			if f, ok := bgpGroupPrefixLeaves[name(sub[4])]; ok {
				o.Field = f
				o.Extra = &Scope{NetworkInstance: ni, PeerGroup: pg, AFI: afi}
				return o, true
			}
		}
	}
	return Observation{}, false
}
