package state

import (
	"slices"
	"sort"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func boolPtr(b bool) *bool { return &b }

func cloneUintPtr(p *uint64) *uint64 {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneBoolPtr(p *bool) *bool {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneLAG(l *LAG) *LAG {
	if l == nil {
		return nil
	}
	cp := *l
	cp.SpeedBps = cloneUintPtr(l.SpeedBps)
	cp.MinLinks = cloneUintPtr(l.MinLinks)
	if l.Members != nil {
		cp.Members = slices.Clone(l.Members)
	}
	return &cp
}

func cloneLACP(l *LACPState) *LACPState {
	if l == nil {
		return nil
	}
	cp := *l
	cp.Collecting = cloneBoolPtr(l.Collecting)
	cp.Distributing = cloneBoolPtr(l.Distributing)
	cp.LACPErrors = cloneUintPtr(l.LACPErrors)
	cp.LACPRxErrors = cloneUintPtr(l.LACPRxErrors)
	cp.LACPTxErrors = cloneUintPtr(l.LACPTxErrors)
	cp.ActorSyncTransitions = cloneUintPtr(l.ActorSyncTransitions)
	cp.PartnerSyncTransitions = cloneUintPtr(l.PartnerSyncTransitions)
	cp.Selected = cloneBoolPtr(l.Selected)
	return &cp
}

func snapshotInterface(i *intf) InterfaceState {
	snap := i.InterfaceState
	snap.LAG = cloneLAG(i.LAG)
	snap.LACP = cloneLACP(i.LACP)
	return snap
}

func isLACPHealthy(l *LACPState) bool {
	if l == nil {
		return true
	}
	if l.SyncState != "" && l.SyncState != "IN_SYNC" {
		return false
	}
	if l.Collecting != nil && !*l.Collecting {
		return false
	}
	if l.Distributing != nil && !*l.Distributing {
		return false
	}
	return true
}

func isMemberActive(mi *intf) bool {
	if mi == nil {
		return false
	}
	if !isLACPHealthy(mi.LACP) {
		return false
	}
	if mi.OperState != "" {
		return mi.OperState == "UP"
	}
	// If oper-status has not arrived yet, count active only when LACP confirms IN_SYNC.
	return mi.LACP != nil && mi.LACP.SyncState == "IN_SYNC"
}

func (is *interfaceStore) recomputeLAG(i *intf) {
	if !i.hasLag {
		i.LAG = nil
		if i.portSpeedBps != nil {
			i.CapacityBps = cloneUintPtr(i.portSpeedBps)
		}
		return
	}
	memberSet := map[string]bool{}
	for _, m := range i.explicitLagMembers {
		if m != "" {
			memberSet[m] = true
		}
	}
	for name, other := range is.interfaces {
		if other.AggregateID == i.Name || (other.LACP != nil && other.LACP.Bundle == i.Name) {
			memberSet[name] = true
		}
	}
	members := make([]string, 0, len(memberSet))
	for m := range memberSet {
		members = append(members, m)
	}
	sort.Strings(members)

	active := 0
	for _, m := range members {
		if isMemberActive(is.interfaces[m]) {
			active++
		}
	}

	degraded := false
	if i.AdminState != "DOWN" {
		if len(members) > 0 && active < len(members) {
			degraded = true
		}
		if i.lagMinLinks != nil && uint64(active) < *i.lagMinLinks {
			degraded = true
		}
	}

	i.LAG = &LAG{
		Type:          i.lagType,
		SpeedBps:      cloneUintPtr(i.lagSpeedBps),
		MinLinks:      cloneUintPtr(i.lagMinLinks),
		Members:       members,
		ActiveMembers: active,
		Degraded:      degraded,
	}
	if i.lagSpeedBps != nil && *i.lagSpeedBps > 0 {
		i.CapacityBps = cloneUintPtr(i.lagSpeedBps)
	} else if i.portSpeedBps != nil {
		i.CapacityBps = cloneUintPtr(i.portSpeedBps)
	} else {
		i.CapacityBps = nil
	}
}

// affectsLAG reports whether o can change a LAG bundle's membership, speed,
// min-links, capacity, or active/degraded status. Counter and slow metadata
// samples cannot, so skipping LAG scans on them keeps counter ingestion O(1).
func affectsLAG(o semantic.Observation) bool {
	if o.Delete && o.Field == "" {
		return true
	}
	switch o.Field {
	case semantic.OperStatus, semantic.AdminStatus, semantic.PortSpeed,
		semantic.AggregateID, semantic.LagType, semantic.LagSpeed, semantic.LagMinLinks, semantic.LagMembers,
		semantic.LACPMember, semantic.LACPSyncState, semantic.LACPActivity, semantic.LACPCollecting, semantic.LACPDistributing,
		semantic.LACPErrors, semantic.LACPRxErrors, semantic.LACPTxErrors,
		semantic.LACPActorSyncTransitions, semantic.LACPPartnerSyncTransitions,
		semantic.LACPSelected, semantic.LACPTimeout:
		return true
	}
	return false
}

func (is *interfaceStore) bundlesForMember(memberName, prevAgg, prevLacpBundle string) []string {
	seen := map[string]bool{}
	add := func(b string) {
		if b != "" && b != memberName {
			seen[b] = true
		}
	}
	add(prevAgg)
	add(prevLacpBundle)
	if mi := is.interfaces[memberName]; mi != nil {
		add(mi.AggregateID)
		if mi.LACP != nil {
			add(mi.LACP.Bundle)
		}
	}
	for bName, b := range is.interfaces {
		if b.hasLag && slices.Contains(b.explicitLagMembers, memberName) {
			add(bName)
		}
	}
	out := make([]string, 0, len(seen))
	for b := range seen {
		out = append(out, b)
	}
	sort.Strings(out)
	return out
}

func (i *intf) applyLAGOrLACP(o semantic.Observation) bool {
	if o.Delete {
		switch o.Field {
		case semantic.AggregateID:
			i.AggregateID = ""
		case semantic.LagType:
			i.lagType = ""
		case semantic.LagSpeed:
			i.lagSpeedBps = nil
		case semantic.LagMinLinks:
			i.lagMinLinks = nil
		case semantic.LagMembers:
			i.explicitLagMembers = nil
		case semantic.LACPMember, semantic.LACPSyncState, semantic.LACPActivity, semantic.LACPCollecting, semantic.LACPDistributing,
			semantic.LACPErrors, semantic.LACPRxErrors, semantic.LACPTxErrors,
			semantic.LACPActorSyncTransitions, semantic.LACPPartnerSyncTransitions,
			semantic.LACPSelected, semantic.LACPTimeout:
			if i.LACP == nil {
				return true
			}
			if bundle := o.Scope().Key; bundle != "" && i.LACP.Bundle != "" && i.LACP.Bundle != bundle {
				return true
			}
			switch o.Field {
			case semantic.LACPMember:
				i.LACP = nil
			case semantic.LACPSyncState:
				i.LACP.SyncState = ""
			case semantic.LACPActivity:
				i.LACP.Activity = ""
			case semantic.LACPCollecting:
				i.LACP.Collecting = nil
			case semantic.LACPDistributing:
				i.LACP.Distributing = nil
			case semantic.LACPErrors:
				i.LACP.LACPErrors = nil
			case semantic.LACPRxErrors:
				i.LACP.LACPRxErrors = nil
			case semantic.LACPTxErrors:
				i.LACP.LACPTxErrors = nil
			case semantic.LACPActorSyncTransitions:
				i.LACP.ActorSyncTransitions = nil
			case semantic.LACPPartnerSyncTransitions:
				i.LACP.PartnerSyncTransitions = nil
			case semantic.LACPSelected:
				i.LACP.Selected = nil
			case semantic.LACPTimeout:
				i.LACP.Timeout = ""
			}
		default:
			return false
		}
		return true
	}

	switch o.Field {
	case semantic.AggregateID:
		i.AggregateID = o.Str
	case semantic.LagType:
		i.hasLag = true
		i.lagType = o.Str
	case semantic.LagSpeed:
		i.hasLag = true
		if o.Uint > 0 {
			bps := o.Uint * 1_000_000 // OpenConfig lag-speed is in Mbps
			i.lagSpeedBps = &bps
		} else {
			i.lagSpeedBps = nil
		}
	case semantic.LagMinLinks:
		i.hasLag = true
		v := o.Uint
		i.lagMinLinks = &v
	case semantic.LagMembers:
		i.hasLag = true
		i.explicitLagMembers = slices.Clone(o.Strs)
	case semantic.LACPSyncState, semantic.LACPActivity, semantic.LACPCollecting, semantic.LACPDistributing,
		semantic.LACPErrors, semantic.LACPRxErrors, semantic.LACPTxErrors,
		semantic.LACPActorSyncTransitions, semantic.LACPPartnerSyncTransitions,
		semantic.LACPSelected, semantic.LACPTimeout:
		bundle := o.Scope().Key
		if i.LACP == nil || (bundle != "" && i.LACP.Bundle != "" && i.LACP.Bundle != bundle) {
			i.LACP = &LACPState{Bundle: bundle}
		} else if bundle != "" {
			i.LACP.Bundle = bundle
		}
		switch o.Field {
		case semantic.LACPSyncState:
			i.LACP.SyncState = o.Str
		case semantic.LACPActivity:
			i.LACP.Activity = o.Str
		case semantic.LACPCollecting:
			i.LACP.Collecting = boolPtr(o.Bool)
		case semantic.LACPDistributing:
			i.LACP.Distributing = boolPtr(o.Bool)
		case semantic.LACPErrors:
			i.LACP.LACPErrors = uintPtr(o.Uint)
		case semantic.LACPRxErrors:
			i.LACP.LACPRxErrors = uintPtr(o.Uint)
		case semantic.LACPTxErrors:
			i.LACP.LACPTxErrors = uintPtr(o.Uint)
		case semantic.LACPActorSyncTransitions:
			i.LACP.ActorSyncTransitions = uintPtr(o.Uint)
		case semantic.LACPPartnerSyncTransitions:
			i.LACP.PartnerSyncTransitions = uintPtr(o.Uint)
		case semantic.LACPSelected:
			i.LACP.Selected = boolPtr(o.Bool)
		case semantic.LACPTimeout:
			i.LACP.Timeout = o.Str
		}
	default:
		return false
	}
	return true
}
