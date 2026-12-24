package semantic

import gnmipb "github.com/openconfig/gnmi/proto/gnmi"

func init() {
	RegisterClassifier("bfd", classifyBFD)
}

var bfdInterfaceLeaves = map[string]Field{
	"desired-minimum-tx-interval": BFDDesiredMinTxInterval,
	"detection-multiplier":        BFDDetectionMultiplier,
}

var bfdPeerLeaves = map[string]Field{
	"session-state":                   BFDSessionState,
	"remote-session-state":            BFDRemoteSessionState,
	"local-diagnostic-code":           BFDLocalDiag,
	"remote-diagnostic-code":          BFDRemoteDiag,
	"failure-transitions":             BFDFailureTransitions,
	"last-failure-time":               BFDLastFailureTime,
	"local-address":                   BFDLocalAddress,
	"remote-address":                  BFDRemoteAddress,
	"subscribed-protocols":            BFDSubscribedProtocols,
	"remote-minimum-receive-interval": BFDRemoteMinRxInterval,
}

// classifyBFD maps /bfd/interfaces/interface[id=X]/state/* (interface-level timers)
// and /bfd/interfaces/interface[id=X]/peers/peer[local-discriminator=D]/state/*
// into DomainBFD. Interface holds interface[id]; NeighborKey holds
// peer[local-discriminator] for peer leaves and is empty for interface leaves.
func classifyBFD(elems []*gnmipb.PathElem) (Observation, bool) {
	// elems[0] == "bfd"
	if len(elems) < 3 || name(elems[1]) != "interfaces" || name(elems[2]) != "interface" {
		return Observation{}, false
	}
	iface := elems[2].GetKey()["id"]
	if iface == "" {
		return Observation{}, false
	}
	o := Observation{Domain: DomainBFD, Interface: iface}
	rest := elems[3:]
	if len(rest) == 0 {
		return o, true // entity delete: all peers on interface
	}
	if len(rest) == 2 && name(rest[0]) == "state" {
		if f, ok := bfdInterfaceLeaves[name(rest[1])]; ok {
			o.Field = f
			return o, true
		}
		return Observation{}, false
	}
	if len(rest) < 2 || name(rest[0]) != "peers" || name(rest[1]) != "peer" {
		return Observation{}, false
	}
	disc := rest[1].GetKey()["local-discriminator"]
	if disc == "" {
		return Observation{}, false
	}
	o.NeighborKey = disc
	sub := rest[2:]
	if len(sub) == 0 {
		return o, true // entity delete: one peer
	}
	if len(sub) == 2 && name(sub[0]) == "state" {
		if f, ok := bfdPeerLeaves[name(sub[1])]; ok {
			o.Field = f
			return o, true
		}
	}
	return Observation{}, false
}
