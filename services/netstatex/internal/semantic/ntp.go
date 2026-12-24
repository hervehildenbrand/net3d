package semantic

import gnmipb "github.com/openconfig/gnmi/proto/gnmi"

func init() {
	RegisterClassifier("system", classifyNTP)
}

var ntpStateLeaves = map[string]Field{
	"enabled":         NTPEnabled,
	"enable-ntp-auth": NTPAuthEnabled,
	"auth-mismatch":   NTPAuthMismatch,
	"system-peer":     NTPSystemPeer,
}

var ntpServerLeaves = map[string]Field{
	"address":          NTPServerAddress,
	"port":             NTPPort,
	"version":          NTPVersion,
	"association-type": NTPAssociationType,
	"iburst":           NTPIburst,
	"prefer":           NTPPrefer,
	"network-instance": NTPNetworkInstance,
	"stratum":          NTPStratum,
	"poll-interval":    NTPPollInterval,
	"root-delay":       NTPRootDelay,
	"root-dispersion":  NTPRootDispersion,
	"offset":           NTPOffset,
}

// classifyNTP maps OpenConfig /system/ntp/state/* (including Arista augments
// system-peer and auth-mismatch) and /system/ntp/servers/server[address=X]/state/*
// leaves and deletes into DomainNTP. Interface stays empty and Extra stays nil.
func classifyNTP(elems []*gnmipb.PathElem) (Observation, bool) {
	// elems[0] == "system"
	if len(elems) < 2 || name(elems[1]) != "ntp" {
		return Observation{}, false
	}
	if len(elems) == 2 {
		return Observation{Domain: DomainNTP}, true
	}
	switch name(elems[2]) {
	case "state":
		if len(elems) == 3 {
			return Observation{Domain: DomainNTP, Field: NTPSysEntity}, true
		}
		if len(elems) == 4 {
			if f, ok := ntpStateLeaves[name(elems[3])]; ok {
				return Observation{Domain: DomainNTP, Field: f}, true
			}
		}
	case "servers":
		if len(elems) == 3 {
			return Observation{Domain: DomainNTP, Field: NTPServersEntity}, true
		}
		if len(elems) >= 4 && name(elems[3]) == "server" {
			addr := elems[3].GetKey()["address"]
			if len(elems) == 4 {
				if addr == "" {
					return Observation{Domain: DomainNTP, Field: NTPServersEntity}, true
				}
				return Observation{Domain: DomainNTP, NeighborKey: addr}, true
			}
			if addr == "" {
				return Observation{}, false
			}
			if len(elems) == 5 && name(elems[4]) == "state" {
				return Observation{Domain: DomainNTP, NeighborKey: addr}, true
			}
			if len(elems) == 6 && name(elems[4]) == "state" {
				if f, ok := ntpServerLeaves[name(elems[5])]; ok {
					return Observation{Domain: DomainNTP, NeighborKey: addr, Field: f}, true
				}
			}
		}
	}
	return Observation{}, false
}
