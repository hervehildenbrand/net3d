package state

import (
	"fmt"
	"math"
	"sync"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
)

func ntpObs(dev string, f semantic.Field, sec float64) semantic.Observation {
	return semantic.Observation{
		Domain:   semantic.DomainNTP,
		Device:   dev,
		Field:    f,
		DeviceTS: at(sec),
		RecvTS:   at(sec),
	}
}

func ntpSrvObs(dev, addr string, f semantic.Field, sec float64) semantic.Observation {
	o := ntpObs(dev, f, sec)
	o.NeighborKey = addr
	return o
}

func ntpXRObs(dev, node, peer string, f semantic.Field, sec float64) semantic.Observation {
	o := ntpObs(dev, f, sec)
	o.NeighborKey = peer
	o.Extra = &semantic.Scope{Key: node}
	return o
}

func TestNTP_syncDerivation_allVendors(t *testing.T) {
	t.Run("eos_system_peer_true_and_empty_false", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name: "eos1", Platform: "arista-eos", Address: "192.0.2.1:6030",
			Domains: []semantic.Domain{semantic.DomainNTP},
		})

		en := ntpObs("eos1", semantic.NTPEnabled, 1)
		en.Bool = true
		auth := ntpObs("eos1", semantic.NTPAuthEnabled, 1)
		auth.Bool = false
		mm := ntpObs("eos1", semantic.NTPAuthMismatch, 1)
		mm.Uint = 0
		sp := ntpObs("eos1", semantic.NTPSystemPeer, 1)
		sp.Str = "10.2.0.17"
		s1 := ntpSrvObs("eos1", "10.2.0.17", semantic.NTPServerAddress, 1)
		s1.Str = "10.2.0.17"
		s1Pref := ntpSrvObs("eos1", "10.2.0.17", semantic.NTPPrefer, 1)
		s1Pref.Bool = true
		s2 := ntpSrvObs("eos1", "10.2.0.18", semantic.NTPServerAddress, 1)
		s2.Str = "10.2.0.18"

		st.Apply([]semantic.Observation{en, auth, mm, sp, s1, s1Pref, s2})

		got, ok := st.NTP("eos1")
		if !ok {
			t.Fatal("NTP(eos1) = false, want true")
		}
		if got.Enabled == nil || !*got.Enabled ||
			got.AuthEnabled == nil || *got.AuthEnabled ||
			got.AuthMismatch == nil || *got.AuthMismatch != 0 ||
			got.Synchronized == nil || !*got.Synchronized ||
			got.SystemPeer != "10.2.0.17" ||
			got.Stratum != nil || got.OffsetSeconds != nil {
			t.Fatalf("eos1 synced snapshot = %+v", got)
		}
		if len(got.Servers) != 2 || got.Servers[0].Address != "10.2.0.17" || got.Servers[1].Address != "10.2.0.18" {
			t.Fatalf("eos1 servers = %+v", got.Servers)
		}
		if got.Servers[0].Reachable == nil || !*got.Servers[0].Reachable {
			t.Fatalf("eos1 system peer reachable = %v, want true", got.Servers[0].Reachable)
		}
		if got.Servers[1].Reachable != nil {
			t.Fatalf("eos1 non-selected peer reachable = %v, want nil", *got.Servers[1].Reachable)
		}

		// Empty SystemPeer explicitly observed -> Synchronized = false.
		spEmpty := ntpObs("eos1", semantic.NTPSystemPeer, 2)
		spEmpty.Str = ""
		st.Apply([]semantic.Observation{spEmpty})
		got, _ = st.NTP("eos1")
		if got.Synchronized == nil || *got.Synchronized || got.SystemPeer != "" {
			t.Fatalf("eos1 empty system-peer = %+v, want Synchronized=false, SystemPeer=\"\"", got)
		}
		if got.Servers[0].Reachable != nil {
			t.Fatalf("eos1 server reachable after empty system-peer = %v, want nil", *got.Servers[0].Reachable)
		}

		// Explicitly observed empty system-peer even with zero servers -> Synchronized = false.
		st.AddDevice(Device{
			Name: "eos2", Platform: "arista-eos", Address: "192.0.2.2:6030",
			Domains: []semantic.Domain{semantic.DomainNTP},
		})
		sp2 := ntpObs("eos2", semantic.NTPSystemPeer, 1)
		sp2.Str = ""
		st.Apply([]semantic.Observation{sp2})
		got2, _ := st.NTP("eos2")
		if got2.Synchronized == nil || *got2.Synchronized || !got2.HasData() {
			t.Fatalf("eos2 explicit empty system-peer = %+v, want Synchronized=false and HasData=true", got2)
		}

		// Delete NTPSystemPeer leaf -> reverts Synchronized to nil when no server stratum exists.
		spDel := ntpObs("eos1", semantic.NTPSystemPeer, 3)
		spDel.Delete = true
		st.Apply([]semantic.Observation{spDel})
		got, _ = st.NTP("eos1")
		if got.Synchronized != nil {
			t.Fatalf("eos1 after deleting system-peer = %v, want nil", *got.Synchronized)
		}
	})

	t.Run("iosxr_native_multi_node_and_peer_selection", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.3:57400",
			Domains: []semantic.Domain{semantic.DomainNTP},
		})

		lcEn := ntpXRObs("xr1", "0/0/CPU0", "", semantic.NTPEnabled, 1)
		lcEn.Bool = false
		lcSync := ntpXRObs("xr1", "0/0/CPU0", "", semantic.NTPSynced, 1)
		lcSync.Bool = false
		lcStrat := ntpXRObs("xr1", "0/0/CPU0", "", semantic.NTPSysStratum, 1)
		lcStrat.Uint = 16

		rpEn := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPEnabled, 1)
		rpEn.Bool = true
		rpSync := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSynced, 1)
		rpSync.Bool = true
		rpStrat := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSysStratum, 1)
		rpStrat.Uint = 15
		rpOff := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSysOffset, 1)
		rpOff.Float = 1.5e-5
		rpDelay := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSysRootDelay, 1)
		rpDelay.Float = 0.000203
		rpDisp := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSysRootDispersion, 1)
		rpDisp.Float = 0.00996

		p1Addr := ntpXRObs("xr1", "0/RP0/CPU0", "10.2.0.17", semantic.NTPServerAddress, 1)
		p1Addr.Str = "10.2.0.17"
		p1Strat := ntpXRObs("xr1", "0/RP0/CPU0", "10.2.0.17", semantic.NTPStratum, 1)
		p1Strat.Uint = 1
		p1Off := ntpXRObs("xr1", "0/RP0/CPU0", "10.2.0.17", semantic.NTPOffset, 1)
		p1Off.Float = 1.5e-5
		p1Sys := ntpXRObs("xr1", "0/RP0/CPU0", "10.2.0.17", semantic.NTPIsSysPeer, 1)
		p1Sys.Bool = true
		p1Reach := ntpXRObs("xr1", "0/RP0/CPU0", "10.2.0.17", semantic.NTPReachability, 1)
		p1Reach.Uint = 255
		p1Stat := ntpXRObs("xr1", "0/RP0/CPU0", "10.2.0.17", semantic.NTPPeerStatus, 1)
		p1Stat.Str = "ntp-peer-status-active"

		p2Addr := ntpXRObs("xr1", "0/RP0/CPU0", "10.2.0.18", semantic.NTPServerAddress, 1)
		p2Addr.Str = "10.2.0.18"
		p2Strat := ntpXRObs("xr1", "0/RP0/CPU0", "10.2.0.18", semantic.NTPStratum, 1)
		p2Strat.Uint = 2
		p2Sys := ntpXRObs("xr1", "0/RP0/CPU0", "10.2.0.18", semantic.NTPIsSysPeer, 1)
		p2Sys.Bool = false
		p2Reach := ntpXRObs("xr1", "0/RP0/CPU0", "10.2.0.18", semantic.NTPReachability, 1)
		p2Reach.Uint = 0

		st.Apply([]semantic.Observation{
			lcEn, lcSync, lcStrat,
			rpEn, rpSync, rpStrat, rpOff, rpDelay, rpDisp,
			p1Addr, p1Strat, p1Off, p1Sys, p1Reach, p1Stat,
			p2Addr, p2Strat, p2Sys, p2Reach,
		})

		got, ok := st.NTP("xr1")
		if !ok {
			t.Fatal("NTP(xr1) = false, want true")
		}
		if got.ActiveNode != "0/RP0/CPU0" ||
			got.Enabled == nil || !*got.Enabled ||
			got.Synchronized == nil || !*got.Synchronized ||
			got.Stratum == nil || *got.Stratum != 15 ||
			got.OffsetSeconds == nil || math.Abs(*got.OffsetSeconds-1.5e-5) > 1e-12 ||
			got.RootDelaySeconds == nil || math.Abs(*got.RootDelaySeconds-0.000203) > 1e-12 ||
			got.RootDispersionSeconds == nil || math.Abs(*got.RootDispersionSeconds-0.00996) > 1e-12 ||
			got.SystemPeer != "10.2.0.17" {
			t.Fatalf("xr1 snapshot = %+v", got)
		}
		if len(got.Servers) != 2 {
			t.Fatalf("xr1 servers len = %d, want 2", len(got.Servers))
		}
		if got.Servers[0].Reachable == nil || !*got.Servers[0].Reachable {
			t.Fatalf("xr1 peer0 reachable = %v, want true (reach=255)", got.Servers[0].Reachable)
		}
		if got.Servers[1].Reachable == nil || *got.Servers[1].Reachable {
			t.Fatalf("xr1 peer1 reachable = %v, want false (reach=0)", got.Servers[1].Reachable)
		}

		// Tie-break test: prefer Enabled over disabled, RSP/RP over linecard, Synced among same-tier nodes, sorted node name.
		st.AddDevice(Device{Name: "xr2", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainNTP}})
		n0 := ntpXRObs("xr2", "0/0/CPU0", "", semantic.NTPEnabled, 1)
		n0.Bool = false
		n1 := ntpXRObs("xr2", "0/RSP1/CPU0", "", semantic.NTPEnabled, 1)
		n1.Bool = false
		n2 := ntpXRObs("xr2", "0/RSP0/CPU0", "", semantic.NTPEnabled, 1)
		n2.Bool = false
		st.Apply([]semantic.Observation{n0, n1, n2})
		got2, _ := st.NTP("xr2")
		if got2.ActiveNode != "0/RSP0/CPU0" {
			t.Fatalf("xr2 active node = %q, want 0/RSP0/CPU0", got2.ActiveNode)
		}
		n1En := ntpXRObs("xr2", "0/RSP1/CPU0", "", semantic.NTPEnabled, 2)
		n1En.Bool = true
		st.Apply([]semantic.Observation{n1En})
		if got2, _ = st.NTP("xr2"); got2.ActiveNode != "0/RSP1/CPU0" {
			t.Fatalf("xr2 enabled active node = %q, want 0/RSP1/CPU0", got2.ActiveNode)
		}
		n0Sync := ntpXRObs("xr2", "0/0/CPU0", "", semantic.NTPSynced, 3)
		n0Sync.Bool = true
		st.Apply([]semantic.Observation{n0Sync})
		if got2, _ = st.NTP("xr2"); got2.ActiveNode != "0/RSP1/CPU0" {
			t.Fatalf("xr2 enabled RP must beat disabled synced linecard: active node = %q, want 0/RSP1/CPU0", got2.ActiveNode)
		}
	})

	t.Run("iosxr_enabled_rp_beats_disabled_dlrsc_linecard", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name: "lab-xr-n540-02", Platform: "cisco-iosxr", Address: "192.0.2.10:9339",
			Domains: []semantic.Domain{semantic.DomainNTP},
		})

		// Linecard 0/0/CPU0 reports is-ntp-enabled=false but loop-filter-state=ntp-loop-flt-sync
		// due to IOS-XR internal DLRSC chassis clock sync, with peer "DLRSC node".
		lcEn := ntpXRObs("lab-xr-n540-02", "0/0/CPU0", "", semantic.NTPEnabled, 1)
		lcEn.Bool = false
		lcSync := ntpXRObs("lab-xr-n540-02", "0/0/CPU0", "", semantic.NTPSynced, 1)
		lcSync.Bool = true
		lcStrat := ntpXRObs("lab-xr-n540-02", "0/0/CPU0", "", semantic.NTPSysStratum, 1)
		lcStrat.Uint = 15
		dlrscAddr := ntpXRObs("lab-xr-n540-02", "0/0/CPU0", "DLRSC node", semantic.NTPServerAddress, 1)
		dlrscAddr.Str = "DLRSC node"
		dlrscStrat := ntpXRObs("lab-xr-n540-02", "0/0/CPU0", "DLRSC node", semantic.NTPStratum, 1)
		dlrscStrat.Uint = 14
		dlrscSys := ntpXRObs("lab-xr-n540-02", "0/0/CPU0", "DLRSC node", semantic.NTPIsSysPeer, 1)
		dlrscSys.Bool = true
		dlrscReach := ntpXRObs("lab-xr-n540-02", "0/0/CPU0", "DLRSC node", semantic.NTPReachability, 1)
		dlrscReach.Uint = 255

		// Route Processor 0/RP0/CPU0 has NTP enabled with real peers, currently unsynchronized.
		rpEn := ntpXRObs("lab-xr-n540-02", "0/RP0/CPU0", "", semantic.NTPEnabled, 1)
		rpEn.Bool = true
		rpSync := ntpXRObs("lab-xr-n540-02", "0/RP0/CPU0", "", semantic.NTPSynced, 1)
		rpSync.Bool = false
		rpStrat := ntpXRObs("lab-xr-n540-02", "0/RP0/CPU0", "", semantic.NTPSysStratum, 1)
		rpStrat.Uint = 16
		p1Addr := ntpXRObs("lab-xr-n540-02", "0/RP0/CPU0", "10.2.0.17", semantic.NTPServerAddress, 1)
		p1Addr.Str = "10.2.0.17"
		p1Strat := ntpXRObs("lab-xr-n540-02", "0/RP0/CPU0", "10.2.0.17", semantic.NTPStratum, 1)
		p1Strat.Uint = 16
		p1Sys := ntpXRObs("lab-xr-n540-02", "0/RP0/CPU0", "10.2.0.17", semantic.NTPIsSysPeer, 1)
		p1Sys.Bool = false
		p1Reach := ntpXRObs("lab-xr-n540-02", "0/RP0/CPU0", "10.2.0.17", semantic.NTPReachability, 1)
		p1Reach.Uint = 0
		p2Addr := ntpXRObs("lab-xr-n540-02", "0/RP0/CPU0", "10.2.0.18", semantic.NTPServerAddress, 1)
		p2Addr.Str = "10.2.0.18"
		p2Strat := ntpXRObs("lab-xr-n540-02", "0/RP0/CPU0", "10.2.0.18", semantic.NTPStratum, 1)
		p2Strat.Uint = 16
		p2Sys := ntpXRObs("lab-xr-n540-02", "0/RP0/CPU0", "10.2.0.18", semantic.NTPIsSysPeer, 1)
		p2Sys.Bool = false
		p2Reach := ntpXRObs("lab-xr-n540-02", "0/RP0/CPU0", "10.2.0.18", semantic.NTPReachability, 1)
		p2Reach.Uint = 0

		st.Apply([]semantic.Observation{
			lcEn, lcSync, lcStrat, dlrscAddr, dlrscStrat, dlrscSys, dlrscReach,
			rpEn, rpSync, rpStrat,
			p1Addr, p1Strat, p1Sys, p1Reach,
			p2Addr, p2Strat, p2Sys, p2Reach,
		})

		got, ok := st.NTP("lab-xr-n540-02")
		if !ok {
			t.Fatal("NTP(lab-xr-n540-02) = false, want true")
		}
		if got.ActiveNode != "0/RP0/CPU0" ||
			got.Enabled == nil || !*got.Enabled ||
			got.Synchronized == nil || *got.Synchronized ||
			got.Stratum == nil || *got.Stratum != 16 ||
			got.SystemPeer != "" {
			t.Fatalf("lab-xr-n540-02 snapshot = %+v, want ActiveNode=0/RP0/CPU0 Enabled=true Synchronized=false", got)
		}
		if len(got.Servers) != 2 || got.Servers[0].Address != "10.2.0.17" || got.Servers[1].Address != "10.2.0.18" {
			t.Fatalf("lab-xr-n540-02 servers = %+v, want real RP peers [10.2.0.17 10.2.0.18] (not DLRSC node)", got.Servers)
		}

		// Dual-RP tie-breaking: among two enabled RPs, prefer synced; if both synced, prefer sorted node name.
		st.AddDevice(Device{Name: "xr-dual-rp", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainNTP}})
		rp0En := ntpXRObs("xr-dual-rp", "0/RP0/CPU0", "", semantic.NTPEnabled, 1)
		rp0En.Bool = true
		rp0Sync := ntpXRObs("xr-dual-rp", "0/RP0/CPU0", "", semantic.NTPSynced, 1)
		rp0Sync.Bool = false
		rp1En := ntpXRObs("xr-dual-rp", "0/RP1/CPU0", "", semantic.NTPEnabled, 1)
		rp1En.Bool = true
		rp1Sync := ntpXRObs("xr-dual-rp", "0/RP1/CPU0", "", semantic.NTPSynced, 1)
		rp1Sync.Bool = true
		st.Apply([]semantic.Observation{rp0En, rp0Sync, rp1En, rp1Sync})
		if dual, _ := st.NTP("xr-dual-rp"); dual.ActiveNode != "0/RP1/CPU0" {
			t.Fatalf("xr-dual-rp unsynced vs synced active node = %q, want 0/RP1/CPU0", dual.ActiveNode)
		}

		rp0SyncNow := ntpXRObs("xr-dual-rp", "0/RP0/CPU0", "", semantic.NTPSynced, 2)
		rp0SyncNow.Bool = true
		st.Apply([]semantic.Observation{rp0SyncNow})
		if dual, _ := st.NTP("xr-dual-rp"); dual.ActiveNode != "0/RP0/CPU0" {
			t.Fatalf("xr-dual-rp both synced active node = %q, want 0/RP0/CPU0", dual.ActiveNode)
		}

		// When NTP is disabled on all nodes, RP still beats a DLRSC-synced linecard.
		st.AddDevice(Device{Name: "xr-all-disabled", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainNTP}})
		dLCEn := ntpXRObs("xr-all-disabled", "0/0/CPU0", "", semantic.NTPEnabled, 1)
		dLCEn.Bool = false
		dLCSync := ntpXRObs("xr-all-disabled", "0/0/CPU0", "", semantic.NTPSynced, 1)
		dLCSync.Bool = true
		dRPEn := ntpXRObs("xr-all-disabled", "0/RP0/CPU0", "", semantic.NTPEnabled, 1)
		dRPEn.Bool = false
		dRPSync := ntpXRObs("xr-all-disabled", "0/RP0/CPU0", "", semantic.NTPSynced, 1)
		dRPSync.Bool = false
		st.Apply([]semantic.Observation{dLCEn, dLCSync, dRPEn, dRPSync})
		if disabled, _ := st.NTP("xr-all-disabled"); disabled.ActiveNode != "0/RP0/CPU0" {
			t.Fatalf("xr-all-disabled active node = %q, want 0/RP0/CPU0", disabled.ActiveNode)
		}
	})

	t.Run("junos_evo_server_stratum_rollup_and_unsynced", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name: "ptx1", Platform: "juniper-junos-evo", Address: "192.0.2.4:32767",
			Domains: []semantic.Domain{semantic.DomainNTP},
		})

		en := ntpObs("ptx1", semantic.NTPEnabled, 1)
		en.Bool = true
		// Server A: stratum 2, prefer true
		aStrat := ntpSrvObs("ptx1", "10.0.0.1", semantic.NTPStratum, 1)
		aStrat.Uint = 2
		aPref := ntpSrvObs("ptx1", "10.0.0.1", semantic.NTPPrefer, 1)
		aPref.Bool = true
		aOff := ntpSrvObs("ptx1", "10.0.0.1", semantic.NTPOffset, 1)
		aOff.Float = -0.0005
		// Server B: stratum 1, prefer false
		bStrat := ntpSrvObs("ptx1", "10.0.0.2", semantic.NTPStratum, 1)
		bStrat.Uint = 1
		bPref := ntpSrvObs("ptx1", "10.0.0.2", semantic.NTPPrefer, 1)
		bPref.Bool = false
		bOff := ntpSrvObs("ptx1", "10.0.0.2", semantic.NTPOffset, 1)
		bOff.Float = -0.0002
		// Server C: stratum 1, prefer true -> MUST win lowest stratum + prefer!
		cStrat := ntpSrvObs("ptx1", "10.0.0.3", semantic.NTPStratum, 1)
		cStrat.Uint = 1
		cPref := ntpSrvObs("ptx1", "10.0.0.3", semantic.NTPPrefer, 1)
		cPref.Bool = true
		cOff := ntpSrvObs("ptx1", "10.0.0.3", semantic.NTPOffset, 1)
		cOff.Float = -0.000154
		cDelay := ntpSrvObs("ptx1", "10.0.0.3", semantic.NTPRootDelay, 1)
		cDelay.Float = 0.002
		cDisp := ntpSrvObs("ptx1", "10.0.0.3", semantic.NTPRootDispersion, 1)
		cDisp.Float = 0.015
		// Server D: stratum 16 -> unreachable
		dStrat := ntpSrvObs("ptx1", "10.0.0.4", semantic.NTPStratum, 1)
		dStrat.Uint = 16
		// Server E: stratum 1, prefer true, lexicographically after Server C (10.0.0.3 < 10.0.0.5)
		eStrat := ntpSrvObs("ptx1", "10.0.0.5", semantic.NTPStratum, 1)
		eStrat.Uint = 1
		ePref := ntpSrvObs("ptx1", "10.0.0.5", semantic.NTPPrefer, 1)
		ePref.Bool = true

		st.Apply([]semantic.Observation{
			en,
			aStrat, aPref, aOff,
			bStrat, bPref, bOff,
			cStrat, cPref, cOff, cDelay, cDisp,
			dStrat,
			eStrat, ePref,
		})

		got, ok := st.NTP("ptx1")
		if !ok {
			t.Fatal("NTP(ptx1) = false, want true")
		}
		if got.Synchronized == nil || !*got.Synchronized ||
			got.SystemPeer != "10.0.0.3" ||
			got.Stratum == nil || *got.Stratum != 1 ||
			got.OffsetSeconds == nil || math.Abs(*got.OffsetSeconds-(-0.000154)) > 1e-12 ||
			got.RootDelaySeconds == nil || math.Abs(*got.RootDelaySeconds-0.002) > 1e-12 ||
			got.RootDispersionSeconds == nil || math.Abs(*got.RootDispersionSeconds-0.015) > 1e-12 {
			t.Fatalf("ptx1 synced snapshot = %+v", got)
		}
		if got.Servers[0].Reachable == nil || !*got.Servers[0].Reachable {
			t.Fatalf("ptx1 server A reachable = %v, want true", got.Servers[0].Reachable)
		}
		if got.Servers[3].Reachable == nil || *got.Servers[3].Reachable {
			t.Fatalf("ptx1 server D (stratum 16) reachable = %v, want false", got.Servers[3].Reachable)
		}

		// When all servers report stratum 16 or 0, Synchronized = false.
		st.AddDevice(Device{Name: "ptx2", Platform: "juniper-junos-evo", Domains: []semantic.Domain{semantic.DomainNTP}})
		s16 := ntpSrvObs("ptx2", "10.0.0.1", semantic.NTPStratum, 1)
		s16.Uint = 16
		s0 := ntpSrvObs("ptx2", "10.0.0.2", semantic.NTPStratum, 1)
		s0.Uint = 0
		st.Apply([]semantic.Observation{s16, s0})
		got2, _ := st.NTP("ptx2")
		if got2.Synchronized == nil || *got2.Synchronized || got2.Stratum != nil || got2.SystemPeer != "" {
			t.Fatalf("ptx2 unsynced snapshot = %+v, want Synchronized=false and nil stratum/systemPeer", got2)
		}
	})

	t.Run("junos_mx_acx_config_only_keeps_synchronized_and_reachable_nil", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name: "mx1", Platform: "juniper-junos", Address: "192.0.2.5:32767",
			Domains: []semantic.Domain{semantic.DomainNTP},
		})

		en := ntpObs("mx1", semantic.NTPEnabled, 1)
		en.Bool = true
		auth := ntpObs("mx1", semantic.NTPAuthEnabled, 1)
		auth.Bool = false
		sAddr := ntpSrvObs("mx1", "10.2.0.17", semantic.NTPServerAddress, 1)
		sAddr.Str = "10.2.0.17"
		sPort := ntpSrvObs("mx1", "10.2.0.17", semantic.NTPPort, 1)
		sPort.Uint = 123
		sPref := ntpSrvObs("mx1", "10.2.0.17", semantic.NTPPrefer, 1)
		sPref.Bool = true
		sIb := ntpSrvObs("mx1", "10.2.0.17", semantic.NTPIburst, 1)
		sIb.Bool = true
		st.Apply([]semantic.Observation{en, auth, sAddr, sPort, sPref, sIb})

		got, ok := st.NTP("mx1")
		if !ok || !got.HasData() {
			t.Fatalf("mx1 = (%+v, %v), want HasData=true", got, ok)
		}
		if got.Synchronized != nil {
			t.Fatalf("mx1 Synchronized = %v, MUST be nil (unknown) on config-only platform", *got.Synchronized)
		}
		if got.Stratum != nil || got.OffsetSeconds != nil || got.SystemPeer != "" {
			t.Fatalf("mx1 operational fields must stay nil/empty: %+v", got)
		}
		if len(got.Servers) != 1 || got.Servers[0].Reachable != nil || got.Servers[0].Stratum != nil {
			t.Fatalf("mx1 server Reachable/Stratum must stay nil: %+v", got.Servers)
		}
	})
}

func TestNTP_reconcileDeletesAndDeepCopy(t *testing.T) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second}, sk)
	st.AddDevice(Device{Name: "evo1", Platform: "juniper-junos-evo", Domains: []semantic.Domain{semantic.DomainNTP}})
	st.AddDevice(Device{Name: "xr1", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainNTP}})

	// OC Reconcile drops vanished servers.
	st.SetStream("evo1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(1))
	s1 := ntpSrvObs("evo1", "10.0.0.1", semantic.NTPStratum, 2)
	s1.Uint = 1
	s2 := ntpSrvObs("evo1", "10.0.0.2", semantic.NTPStratum, 2)
	s2.Uint = 2
	st.Apply([]semantic.Observation{s1, s2})
	st.SetStream("evo1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(3))

	st.SetStream("evo1", semantic.DomainNTP, gnmi.StreamDisconnected, nil, at(5))
	st.SetStream("evo1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(10))
	s1b := ntpSrvObs("evo1", "10.0.0.1", semantic.NTPStratum, 11)
	s1b.Uint = 1
	st.Apply([]semantic.Observation{s1b})
	sk.reset()
	st.SetStream("evo1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(12))

	evo, _ := st.NTP("evo1")
	if len(evo.Servers) != 1 || evo.Servers[0].Address != "10.0.0.1" {
		t.Fatalf("evo1 after reconcile = %+v, want only 10.0.0.1", evo.Servers)
	}
	if sk.count(NTPUpdate) != 1 {
		t.Fatalf("expected 1 NTPUpdate on reconcile drop, got %d (%+v)", sk.count(NTPUpdate), sk.events)
	}

	// Deep-copy isolation: mutating returned DeviceNTP pointers and slice must not mutate store.
	*evo.Synchronized = false
	*evo.Stratum = 99
	*evo.Servers[0].Stratum = 99
	*evo.Servers[0].Reachable = false
	evo.Servers = append(evo.Servers, NTPServerState{Address: "injected"})
	evo2, _ := st.NTP("evo1")
	if !*evo2.Synchronized || *evo2.Stratum != 1 || len(evo2.Servers) != 1 || *evo2.Servers[0].Stratum != 1 || !*evo2.Servers[0].Reachable {
		t.Fatalf("store mutated through returned snapshot: %+v", evo2)
	}

	// IOS-XR Reconcile drops vanished peers and vanished nodes.
	st.SetStream("xr1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(1))
	nLC := ntpXRObs("xr1", "0/0/CPU0", "", semantic.NTPEnabled, 2)
	nLC.Bool = false
	nRP := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSynced, 2)
	nRP.Bool = true
	pA := ntpXRObs("xr1", "0/RP0/CPU0", "10.0.0.1", semantic.NTPIsSysPeer, 2)
	pA.Bool = true
	pB := ntpXRObs("xr1", "0/RP0/CPU0", "10.0.0.2", semantic.NTPReachability, 2)
	pB.Uint = 255
	st.Apply([]semantic.Observation{nLC, nRP, pA, pB})
	st.SetStream("xr1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(3))

	st.SetStream("xr1", semantic.DomainNTP, gnmi.StreamDisconnected, nil, at(5))
	st.SetStream("xr1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(10))
	nRP2 := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSynced, 11)
	nRP2.Bool = true
	pA2 := ntpXRObs("xr1", "0/RP0/CPU0", "10.0.0.1", semantic.NTPIsSysPeer, 11)
	pA2.Bool = true
	st.Apply([]semantic.Observation{nRP2, pA2})
	st.SetStream("xr1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(12))

	xr, _ := st.NTP("xr1")
	if xr.ActiveNode != "0/RP0/CPU0" || len(xr.Servers) != 1 || xr.Servers[0].Address != "10.0.0.1" {
		t.Fatalf("xr1 after reconcile = %+v", xr)
	}

	// Entity deletes: OC server, IOS-XR peer, IOS-XR node, and full device NTP state.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "evo1", NeighborKey: "10.0.0.1", Delete: true, RecvTS: at(20)},
		{Domain: semantic.DomainNTP, Device: "xr1", NeighborKey: "10.0.0.1", Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, Delete: true, RecvTS: at(20)},
	})
	if e, _ := st.NTP("evo1"); e.HasData() {
		t.Fatalf("evo1 after server delete still has data: %+v", e)
	}
	if x, _ := st.NTP("xr1"); len(x.Servers) != 0 || x.SystemPeer != "" {
		t.Fatalf("xr1 after peer delete = %+v", x)
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, Delete: true, RecvTS: at(21)},
	})
	if x, _ := st.NTP("xr1"); x.HasData() {
		t.Fatalf("xr1 after node delete still has data: %+v", x)
	}

	// Empty keys entity delete clears full device NTP state (both OC and IOS-XR).
	en := ntpObs("evo1", semantic.NTPEnabled, 22)
	en.Bool = true
	st.Apply([]semantic.Observation{en, s1b})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainNTP, Device: "evo1", Delete: true, RecvTS: at(23)}})
	if e, _ := st.NTP("evo1"); e.HasData() {
		t.Fatalf("evo1 after full device NTP delete still has data: %+v", e)
	}

	// NaN / Inf float observations are ignored safely without corrupting state.
	badOff := ntpSrvObs("evo1", "10.0.0.9", semantic.NTPOffset, 24)
	badOff.Float = math.NaN()
	badInf := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSysOffset, 24)
	badInf.Float = math.Inf(1)
	st.Apply([]semantic.Observation{badOff, badInf})
	if len(st.AllNTP()) != 0 {
		t.Fatalf("NaN/Inf created NTP data: %+v", st.AllNTP())
	}

	// Reconcile with nil sink skips building snapshot and emits nothing.
	stNoSink := New(Options{StaleAfter: 5 * time.Second}, nil)
	stNoSink.AddDevice(Device{Name: "d1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainNTP}})
	stNoSink.SetStream("d1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(1))
	srvD1 := ntpSrvObs("d1", "10.0.0.1", semantic.NTPServerAddress, 2)
	srvD1.Str = "10.0.0.1"
	stNoSink.Apply([]semantic.Observation{srvD1})
	if d1, _ := stNoSink.NTP("d1"); !d1.HasData() {
		t.Fatalf("d1 missing server before reconcile: %+v", d1)
	}
	stNoSink.SetStream("d1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(3))
	stNoSink.SetStream("d1", semantic.DomainNTP, gnmi.StreamDisconnected, nil, at(4))
	stNoSink.SetStream("d1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(10))
	stNoSink.SetStream("d1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(11))
	if d1, _ := stNoSink.NTP("d1"); d1.HasData() {
		t.Fatalf("nil-sink reconcile did not drop vanished server: %+v", d1)
	}

	// Unknown and removed devices return false.
	if _, ok := st.NTP("nope"); ok {
		t.Fatal("NTP(nope) = true, want false")
	}
	devXR := st.getDevice("xr1")
	devXR.mu.Lock()
	devXR.removed = true
	devXR.mu.Unlock()
	if _, ok := st.NTP("xr1"); ok {
		t.Fatal("NTP(dev.removed=true) = true, want false")
	}
	st.RemoveDevice("evo1", at(30))
	if _, ok := st.NTP("evo1"); ok {
		t.Fatal("NTP(removed) = true, want false")
	}
}

func TestNTP_leafDeletesAndAllServerFields(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "oc1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainNTP}})
	st.AddDevice(Device{Name: "xr1", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainNTP}})

	// Populate all OC sys and server leaves.
	mk := func(dev, srv string, f semantic.Field, sec float64) semantic.Observation {
		return ntpSrvObs(dev, srv, f, sec)
	}
	en := ntpObs("oc1", semantic.NTPEnabled, 1)
	en.Bool = true
	auth := ntpObs("oc1", semantic.NTPAuthEnabled, 1)
	auth.Bool = true
	mm := ntpObs("oc1", semantic.NTPAuthMismatch, 1)
	mm.Uint = 2

	addr := mk("oc1", "10.0.0.1", semantic.NTPServerAddress, 1)
	addr.Str = "10.0.0.1"
	port := mk("oc1", "10.0.0.1", semantic.NTPPort, 1)
	port.Uint = 123
	ver := mk("oc1", "10.0.0.1", semantic.NTPVersion, 1)
	ver.Uint = 4
	assoc := mk("oc1", "10.0.0.1", semantic.NTPAssociationType, 1)
	assoc.Str = "SERVER"
	ib := mk("oc1", "10.0.0.1", semantic.NTPIburst, 1)
	ib.Bool = true
	pref := mk("oc1", "10.0.0.1", semantic.NTPPrefer, 1)
	pref.Bool = true
	ni := mk("oc1", "10.0.0.1", semantic.NTPNetworkInstance, 1)
	ni.Str = "MGMT"
	poll := mk("oc1", "10.0.0.1", semantic.NTPPollInterval, 1)
	poll.Uint = 64

	st.Apply([]semantic.Observation{en, auth, mm, addr, port, ver, assoc, ib, pref, ni, poll})
	got, _ := st.NTP("oc1")
	if len(got.Servers) != 1 || *got.Servers[0].Port != 123 || *got.Servers[0].Version != 4 ||
		got.Servers[0].AssociationType != "SERVER" || !*got.Servers[0].Iburst || !*got.Servers[0].Prefer ||
		got.Servers[0].NetworkInstance != "MGMT" || *got.Servers[0].PollInterval != 64 {
		t.Fatalf("oc1 server leaves = %+v", got.Servers)
	}

	// Delete every sys and server leaf (plus non-matching/no-op deletes).
	del := func(o semantic.Observation) semantic.Observation {
		o.Delete = true
		o.RecvTS = at(2)
		return o
	}
	st.Apply([]semantic.Observation{
		del(ntpObs("oc1", semantic.NTPEnabled, 2)),
		del(ntpObs("oc1", semantic.NTPAuthEnabled, 2)),
		del(ntpObs("oc1", semantic.NTPAuthMismatch, 2)),
		del(ntpObs("oc1", semantic.SysHostname, 2)),
		del(ntpObs("oc1", semantic.NTPSystemPeer, 2)),
		del(ntpSrvObs("oc1", "ghost", semantic.NTPPort, 2)),
		del(ntpSrvObs("oc1", "ghost", "", 2)),
		del(ntpObs("oc1", "", 2)),
	})
	st.Apply([]semantic.Observation{
		del(addr), del(port), del(ver), del(assoc), del(ib), del(pref), del(ni), del(poll),
		del(mk("oc1", "10.0.0.1", semantic.NTPRootDelay, 2)),
		del(mk("oc1", "10.0.0.1", semantic.NTPRootDispersion, 2)),
		del(mk("oc1", "10.0.0.1", semantic.NTPOffset, 2)),
	})
	if emptyOC, _ := st.NTP("oc1"); emptyOC.HasData() {
		t.Fatalf("oc1 after all leaf deletes still has data: %+v", emptyOC)
	}
	// Deleting sys leaves when sys is empty returns cleanly without creating data.
	st.Apply([]semantic.Observation{
		del(ntpObs("oc1", semantic.NTPEnabled, 3)),
		del(ntpObs("oc1", "", 3)),
		{Domain: semantic.DomainNTP, Device: "oc1", Field: semantic.SysHostname, RecvTS: at(3)},
		{Domain: semantic.DomainNTP, Device: "oc1", NeighborKey: "bad", Field: semantic.SysHostname, RecvTS: at(3)},
	})
	if emptyOC, _ := st.NTP("oc1"); emptyOC.HasData() {
		t.Fatalf("oc1 after no-op deletes still has data: %+v", emptyOC)
	}

	// IOS-XR node: peer arrives before status, then leaf deletes remove peer and node cleanly.
	pReach := ntpXRObs("xr1", "0/RP0/CPU0", "10.0.0.1", semantic.NTPReachability, 1)
	pReach.Uint = 255
	pStat := ntpXRObs("xr1", "0/RP0/CPU0", "10.0.0.1", semantic.NTPPeerStatus, 1)
	pStat.Str = "active"
	st.Apply([]semantic.Observation{pReach, pStat})
	xr, _ := st.NTP("xr1")
	if xr.ActiveNode != "0/RP0/CPU0" || len(xr.Servers) != 1 || xr.Servers[0].PeerStatus != "active" {
		t.Fatalf("xr1 peer-first = %+v", xr)
	}
	st.Apply([]semantic.Observation{
		del(ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPEnabled, 2)),
		del(ntpXRObs("xr1", "missing", "", semantic.NTPEnabled, 2)),
		del(ntpXRObs("xr1", "missing", "10.0.0.1", semantic.NTPReachability, 2)),
		del(ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.SysHostname, 2)),
		del(ntpXRObs("xr1", "0/RP0/CPU0", "10.0.0.1", semantic.SysHostname, 2)),
		del(ntpXRObs("xr1", "missing", "10.0.0.1", "", 2)),
		del(ntpXRObs("xr1", "0/RP0/CPU0", "missing", "", 2)),
		del(ntpXRObs("xr1", "missing", "", "", 2)),
		del(pReach),
		del(pStat),
	})
	if emptyXR, _ := st.NTP("xr1"); emptyXR.HasData() {
		t.Fatalf("xr1 after leaf deletes still has data: %+v", emptyXR)
	}
	if all := st.AllNTP(); len(all) != 0 {
		t.Fatalf("AllNTP after full cleanup = %+v, want empty", all)
	}
}

func TestNTP_concurrentApplyTickStreamAddRemove_raceFree(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, SinkFunc(func(Event) {}))
	const nDevs = 8
	for d := range nDevs {
		name := fmt.Sprintf("ndev%02d", d)
		st.AddDevice(Device{Name: name, Platform: "juniper-junos-evo", Domains: []semantic.Domain{semantic.DomainNTP}})
	}

	var wg sync.WaitGroup
	for d := range nDevs {
		name := fmt.Sprintf("ndev%02d", d)
		wg.Go(func() {
			for i := range 60 {
				ts := t0.Add(time.Duration(i+1) * time.Second)
				s := ntpSrvObs(name, "10.2.0.17", semantic.NTPStratum, float64(i+1))
				s.Uint = 1
				s.RecvTS = ts
				off := ntpSrvObs(name, "10.2.0.17", semantic.NTPOffset, float64(i+1))
				off.Float = -0.0001 * float64(i%5)
				off.RecvTS = ts
				st.Apply([]semantic.Observation{s, off})
				if i%15 == 0 {
					st.SetStream(name, semantic.DomainNTP, gnmi.StreamConnected, nil, ts)
					st.SetStream(name, semantic.DomainNTP, gnmi.StreamSynced, nil, ts)
				}
			}
		})
	}
	wg.Go(func() {
		for i := range 40 {
			st.Tick(t0.Add(time.Duration(i) * time.Second))
			_ = st.AllNTP()
			for d := range nDevs {
				_, _ = st.NTP(fmt.Sprintf("ndev%02d", d))
			}
		}
	})
	wg.Go(func() {
		for i := range 20 {
			dyn := fmt.Sprintf("dyn-ntp-%d", i)
			st.AddDevice(Device{Name: dyn, Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainNTP}})
			syncObs := ntpXRObs(dyn, "0/RP0/CPU0", "", semantic.NTPSynced, 0)
			syncObs.Bool = true
			syncObs.RecvTS = t0
			st.Apply([]semantic.Observation{syncObs})
			_, _ = st.NTP(dyn)
			st.RemoveDevice(dyn, t0.Add(time.Second))
		}
	})
	wg.Wait()
}

func TestNTP_subcontainerDeletesPreserveSiblings(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "eos1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainNTP}})
	st.AddDevice(Device{Name: "xr1", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainNTP}})

	// 1. OpenConfig: /system/ntp/servers delete must preserve sys; /system/ntp/state delete must preserve servers.
	en := ntpObs("eos1", semantic.NTPEnabled, 1)
	en.Bool = true
	sp := ntpObs("eos1", semantic.NTPSystemPeer, 1)
	sp.Str = "10.0.0.1"
	s1 := ntpSrvObs("eos1", "10.0.0.1", semantic.NTPServerAddress, 1)
	s1.Str = "10.0.0.1"
	st.Apply([]semantic.Observation{en, sp, s1})

	srvDel := semantic.Normalize("eos1", gnmitest.Delete(2, gnmitest.Path("system", "ntp", "servers")), at(2))
	st.Apply(srvDel.Observations)
	eosSnap, _ := st.NTP("eos1")
	if len(eosSnap.Servers) != 0 {
		t.Fatalf("servers after /system/ntp/servers delete = %+v, want empty", eosSnap.Servers)
	}
	if eosSnap.Enabled == nil || !*eosSnap.Enabled || eosSnap.SystemPeer != "10.0.0.1" {
		t.Fatalf("OC /system/ntp/servers delete cross-wiped sys: %+v", eosSnap)
	}

	// Re-add server, then delete /system/ntp/state -> servers must survive!
	s1b := ntpSrvObs("eos1", "10.0.0.1", semantic.NTPServerAddress, 3)
	s1b.Str = "10.0.0.1"
	st.Apply([]semantic.Observation{s1b})
	stateDel := semantic.Normalize("eos1", gnmitest.Delete(4, gnmitest.Path("system", "ntp", "state")), at(4))
	st.Apply(stateDel.Observations)
	eosSnap, _ = st.NTP("eos1")
	if eosSnap.Enabled != nil || eosSnap.SystemPeer != "" {
		t.Fatalf("sys after /system/ntp/state delete = %+v, want cleared", eosSnap)
	}
	if len(eosSnap.Servers) != 1 || eosSnap.Servers[0].Address != "10.0.0.1" {
		t.Fatalf("OC /system/ntp/state delete cross-wiped servers: %+v", eosSnap.Servers)
	}

	// 2. IOS-XR native: associations delete preserves node status; status delete preserves node peers.
	xrSync := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSynced, 1)
	xrSync.Bool = true
	xrStrat := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSysStratum, 1)
	xrStrat.Uint = 15
	xrPeer := ntpXRObs("xr1", "0/RP0/CPU0", "10.0.0.1", semantic.NTPStratum, 1)
	xrPeer.Uint = 1
	st.Apply([]semantic.Observation{xrSync, xrStrat, xrPeer})

	xrAssocDel := semantic.Normalize("xr1", &gnmipb.SubscribeResponse{
		Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
			Timestamp: 2,
			Prefix:    &gnmipb.Path{Origin: "Cisco-IOS-XR-ip-ntp-oper"},
			Delete:    []*gnmipb.Path{gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations")},
		}},
	}, at(2))
	st.Apply(xrAssocDel.Observations)
	xrSnap, _ := st.NTP("xr1")
	if len(xrSnap.Servers) != 0 {
		t.Fatalf("xr1 servers after associations delete = %+v, want empty", xrSnap.Servers)
	}
	if xrSnap.Synchronized == nil || !*xrSnap.Synchronized || xrSnap.Stratum == nil || *xrSnap.Stratum != 15 {
		t.Fatalf("IOS-XR associations delete cross-wiped node status: %+v", xrSnap)
	}

	// Re-add peer, then delete status -> peer must survive!
	xrPeer2 := ntpXRObs("xr1", "0/RP0/CPU0", "10.0.0.1", semantic.NTPStratum, 3)
	xrPeer2.Uint = 1
	st.Apply([]semantic.Observation{xrPeer2})
	xrStatusDel := semantic.Normalize("xr1", &gnmipb.SubscribeResponse{
		Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
			Timestamp: 4,
			Prefix:    &gnmipb.Path{Origin: "Cisco-IOS-XR-ip-ntp-oper"},
			Delete:    []*gnmipb.Path{gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "status")},
		}},
	}, at(4))
	st.Apply(xrStatusDel.Observations)
	xrSnap, _ = st.NTP("xr1")
	if xrSnap.Synchronized != nil || xrSnap.Stratum != nil {
		t.Fatalf("xr1 status after status delete = %+v, want cleared", xrSnap)
	}
	if len(xrSnap.Servers) != 1 || xrSnap.Servers[0].Address != "10.0.0.1" {
		t.Fatalf("IOS-XR status delete cross-wiped peers: %+v", xrSnap.Servers)
	}

	// Finally peer-summary-info delete clears remaining peer and prunes empty node cleanly.
	xrPSIDel := semantic.Normalize("xr1", &gnmipb.SubscribeResponse{
		Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
			Timestamp: 5,
			Prefix:    &gnmipb.Path{Origin: "Cisco-IOS-XR-ip-ntp-oper"},
			Delete:    []*gnmipb.Path{gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations", "peer-summary-info")},
		}},
	}, at(5))
	st.Apply(xrPSIDel.Observations)
	if xrSnap, _ = st.NTP("xr1"); xrSnap.HasData() {
		t.Fatalf("xr1 after peer-summary-info delete still has data: %+v", xrSnap)
	}
}

func TestNTP_noEmptyServerLeakOrSpuriousDeleteEvents(t *testing.T) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second}, sk)
	st.AddDevice(Device{Name: "eos1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainNTP}})
	st.AddDevice(Device{Name: "xr1", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainNTP}})
	st.SetStream("eos1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(0))
	st.SetStream("xr1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(0))

	// Empty string server leaves on an absent server MUST NOT create an empty server entry or emit events.
	sk.reset()
	st.Apply([]semantic.Observation{
		ntpSrvObs("eos1", "10.0.0.1", semantic.NTPServerAddress, 1),
		ntpSrvObs("eos1", "10.0.0.2", semantic.NTPAssociationType, 1),
		ntpSrvObs("eos1", "10.0.0.3", semantic.NTPNetworkInstance, 1),
		ntpXRObs("xr1", "0/RP0/CPU0", "10.0.0.4", semantic.NTPPeerStatus, 1),
	})
	if got, _ := st.NTP("eos1"); len(got.Servers) != 0 {
		t.Fatalf("empty server leaves leaked servers into eos1: %+v", got.Servers)
	}
	if got, _ := st.NTP("xr1"); len(got.Servers) != 0 {
		t.Fatalf("empty peer leaf leaked peers into xr1: %+v", got.Servers)
	}
	if sk.count(NTPUpdate) != 0 {
		t.Fatalf("empty server leaves emitted spurious NTPUpdate: %+v", sk.events)
	}

	// Create valid OC server & XR node with only one field each, then delete UNSET fields -> 0 events!
	s1 := ntpSrvObs("eos1", "10.0.0.10", semantic.NTPServerAddress, 2)
	s1.Str = "10.0.0.10"
	xrEn := ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPEnabled, 2)
	xrEn.Bool = true
	st.Apply([]semantic.Observation{s1, xrEn})
	sk.reset()

	del := func(o semantic.Observation) semantic.Observation {
		o.Delete = true
		return o
	}
	st.Apply([]semantic.Observation{
		del(ntpSrvObs("eos1", "10.0.0.10", semantic.NTPPort, 3)),
		del(ntpSrvObs("eos1", "10.0.0.10", semantic.NTPAssociationType, 3)),
		del(ntpSrvObs("eos1", "10.0.0.10", semantic.NTPIburst, 3)),
		del(ntpSrvObs("eos1", "10.0.0.10", semantic.NTPOffset, 3)),
		del(ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSynced, 3)),
		del(ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSysStratum, 3)),
		del(ntpXRObs("xr1", "0/RP0/CPU0", "", semantic.NTPSysOffset, 3)),
	})
	if sk.count(NTPUpdate) != 0 {
		t.Fatalf("redundant deletes on unset fields emitted spurious NTPUpdate: %+v", sk.events)
	}
}

func TestNTP_iosxrSampleReplacesRemovedPeersAndDecodesLog2Poll(t *testing.T) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second}, sk)
	st.AddDevice(Device{Name: "xr1", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainNTP}})
	st.SetStream("xr1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(0))

	applyNotif := func(sec float64, pfxElems []*gnmipb.PathElem, updates []*gnmipb.Update) {
		t.Helper()
		resp := &gnmipb.SubscribeResponse{
			Response: &gnmipb.SubscribeResponse_Update{
				Update: &gnmipb.Notification{
					Timestamp: int64(sec * 1e9),
					Prefix:    &gnmipb.Path{Origin: "Cisco-IOS-XR-ip-ntp-oper", Elem: pfxElems},
					Update:    updates,
				},
			},
		}
		res := semantic.Normalize("xr1", resp, at(sec))
		if res.DecodeErrors != 0 {
			t.Fatalf("t=%v decodeErrors=%d", sec, res.DecodeErrors)
		}
		st.Apply(res.Observations)
	}

	nodePfx := func(node, sub string) []*gnmipb.PathElem {
		return []*gnmipb.PathElem{
			{Name: "ntp"}, {Name: "nodes"},
			{Name: "node", Key: map[string]string{"node": node}},
			{Name: sub},
		}
	}
	peerUps := func(addr string, reach, strat, hostPoll uint64, sysPeer bool) []*gnmipb.Update {
		return []*gnmipb.Update{
			{Path: gnmitest.Path("peer-summary-info", "peer-info-common", "address"), Val: gnmitest.Str(addr)},
			{Path: gnmitest.Path("peer-summary-info", "peer-info-common", "reachability"), Val: gnmitest.Uint(reach)},
			{Path: gnmitest.Path("peer-summary-info", "peer-info-common", "stratum"), Val: gnmitest.Uint(strat)},
			{Path: gnmitest.Path("peer-summary-info", "peer-info-common", "host-poll"), Val: gnmitest.Uint(hostPoll)},
			{Path: gnmitest.Path("peer-summary-info", "peer-info-common", "is-sys-peer"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: sysPeer}}},
		}
	}

	// Initial status + 4 legacy unreachable peers on 0/RP0/CPU0, plus DLRSC linecard on 0/0/CPU0.
	applyNotif(1, nodePfx("0/RP0/CPU0", "status"), []*gnmipb.Update{
		{Path: gnmitest.Path("is-ntp-enabled"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
		{Path: gnmitest.Path("loop-filter-state"), Val: gnmitest.Str("ntp-loop-flt-n-set")},
		{Path: gnmitest.Path("sys-stratum"), Val: gnmitest.Uint(16)},
	})
	var legacy []*gnmipb.Update
	legacy = append(legacy,
		&gnmipb.Update{Path: gnmitest.Path("is-ntp-enabled"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
		&gnmipb.Update{Path: gnmitest.Path("sys-leap"), Val: gnmitest.Str("ntp-leap-not-in-sync")},
	)
	for _, ip := range []string{"10.3.0.11", "198.51.100.11", "198.51.100.12", "198.51.100.13"} {
		legacy = append(legacy, peerUps(ip, 0, 16, 10, false)...)
	}
	applyNotif(1, nodePfx("0/RP0/CPU0", "associations"), legacy)
	st.SetStream("xr1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(2))

	got, _ := st.NTP("xr1")
	if len(got.Servers) != 4 {
		t.Fatalf("initial servers = %d, want 4", len(got.Servers))
	}
	if got.Servers[0].PollInterval == nil || *got.Servers[0].PollInterval != 1024 {
		t.Fatalf("initial host-poll=10 decoded as %v, want 1024 seconds", got.Servers[0].PollInterval)
	}

	// Next 60s SAMPLE after replacing legacy servers with 3 OOB servers (no stream reconnect!).
	var migrated []*gnmipb.Update
	migrated = append(migrated,
		&gnmipb.Update{Path: gnmitest.Path("is-ntp-enabled"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
		&gnmipb.Update{Path: gnmitest.Path("sys-leap"), Val: gnmitest.Str("ntp-leap-no-warning")},
	)
	migrated = append(migrated, peerUps("10.2.0.15", 255, 1, 6, true)...)
	migrated = append(migrated, peerUps("10.2.0.16", 255, 1, 6, false)...)
	migrated = append(migrated, peerUps("10.2.0.17", 255, 1, 6, false)...)
	applyNotif(61, nodePfx("0/RP0/CPU0", "associations"), migrated)

	got, _ = st.NTP("xr1")
	if len(got.Servers) != 3 {
		t.Fatalf("after server replacement got %d servers (%+v), want 3 (stale legacy peers leaked)", len(got.Servers), got.Servers)
	}
	for i, wantAddr := range []string{"10.2.0.15", "10.2.0.16", "10.2.0.17"} {
		if got.Servers[i].Address != wantAddr {
			t.Fatalf("server[%d] = %q, want %q", i, got.Servers[i].Address, wantAddr)
		}
		if got.Servers[i].Reachable == nil || !*got.Servers[i].Reachable {
			t.Fatalf("server[%d] reachable = %v, want true", i, got.Servers[i].Reachable)
		}
		if got.Servers[i].PollInterval == nil || *got.Servers[i].PollInterval != 64 {
			t.Fatalf("server[%d] host-poll=6 decoded as %v, want 64 seconds", i, got.Servers[i].PollInterval)
		}
	}
	// Node status from prior status sample must survive associations replacement.
	if got.Enabled == nil || !*got.Enabled || got.Stratum == nil || *got.Stratum != 16 {
		t.Fatalf("node status wiped by associations replacement: %+v", got)
	}

	// Empty associations sample (all servers unconfigured) must clear all peers while keeping status.
	applyNotif(121, nodePfx("0/RP0/CPU0", "associations"), []*gnmipb.Update{
		{Path: gnmitest.Path("is-ntp-enabled"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
		{Path: gnmitest.Path("sys-leap"), Val: gnmitest.Str("ntp-leap-not-in-sync")},
	})
	got, _ = st.NTP("xr1")
	if len(got.Servers) != 0 {
		t.Fatalf("empty associations sample left %d stale peers: %+v", len(got.Servers), got.Servers)
	}
	if got.Enabled == nil || !*got.Enabled {
		t.Fatalf("empty associations sample wiped node status: %+v", got)
	}
}

func TestNTPStore_domainSnapshotSink_skipsRoutineOffsetsAndCoalescesSync(t *testing.T) {
	noWS := &domainFilteredSink{wantsFull: false}
	st := New(Options{StaleAfter: 5 * time.Second}, noWS)
	st.AddDevice(Device{Name: "r1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainNTP}})
	st.SetStream("r1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(1)},
		{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPOffset, Float: 0.001, RecvTS: at(1)},
	})
	countNTP := func() int {
		n := 0
		for _, ev := range noWS.events {
			if ev.Kind == NTPUpdate {
				n++
			}
		}
		return n
	}
	if got := countNTP(); got != 0 {
		t.Fatalf("pre-sync NTPUpdate = %d, want 0", got)
	}
	st.SetStream("r1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(2))
	if got := countNTP(); got != 1 {
		t.Fatalf("post-sync NTPUpdate = %d, want 1", got)
	}
	// Routine post-sync offset/delay updates must NOT emit NTPUpdate when wantsFull=false.
	st.Apply([]semantic.Observation{{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPOffset, Float: 0.002, RecvTS: at(3)}})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPRootDelay, Float: 0.01, RecvTS: at(3)}})
	if got := countNTP(); got != 1 {
		t.Fatalf("routine post-sync NTP offset emitted NTPUpdate: got %d, want 1", got)
	}
	// SystemPeer transition MUST still emit NTPUpdate for the journal.
	st.Apply([]semantic.Observation{{Domain: semantic.DomainNTP, Device: "r1", Field: semantic.NTPSystemPeer, Str: "10.0.0.2", RecvTS: at(4)}})
	if got := countNTP(); got != 2 {
		t.Fatalf("NTPSystemPeer transition did not emit NTPUpdate: got %d, want 2", got)
	}
}

func TestNTPStore_sampleAging_expiresVanishedServersWhenConnectedAndSynced(t *testing.T) {
	t.Run("sampled_connected_and_synced_expires_after_3x_interval", func(t *testing.T) {
		sk := &sink{}
		st := New(Options{StaleAfter: 5 * time.Second}, sk)
		st.AddDevice(Device{
			Name: "r1", Platform: "arista-eos",
			Domains:     []semantic.Domain{semantic.DomainNTP},
			NTPInterval: 60 * time.Second,
		})
		st.SetStream("r1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(0))
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainNTP, Device: "r1", Field: semantic.NTPEnabled, Bool: true, RecvTS: at(0)},
			{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(0)},
			{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.2", Field: semantic.NTPStratum, Uint: 3, RecvTS: at(0)},
		})
		st.SetStream("r1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(1))

		// Refresh 10.0.0.1 at t=180s (exact 3*60s boundary): both servers still kept.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(180)},
		})
		sk.events = nil
		st.Tick(at(180))
		if got, _ := st.NTP("r1"); len(got.Servers) != 2 {
			t.Fatalf("at 180s: servers = %d, want 2", len(got.Servers))
		}

		// Next healthy poll at t=181s advances dom.lastRecv past 3 * 60s:
		// 10.0.0.2 expires, 10.0.0.1 and Enabled survive, NTPUpdate emitted.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(181)},
		})
		sk.events = nil
		// Within the 30s NTP tick cadence after at(180), at(181) is skipped; aging fires at at(210).
		st.Tick(at(181))
		if got, _ := st.NTP("r1"); len(got.Servers) != 2 {
			t.Fatalf("at 181s (before next NTP tick): servers = %d, want 2", len(got.Servers))
		}
		st.Tick(at(210))
		got, _ := st.NTP("r1")
		if len(got.Servers) != 1 || got.Servers[0].Address != "10.0.0.1" {
			t.Fatalf("at 181s: servers = %+v, want only 10.0.0.1", got.Servers)
		}
		if got.Enabled == nil || !*got.Enabled {
			t.Fatalf("at 181s: system Enabled lost: %+v", got)
		}
		if sk.count(NTPUpdate) != 1 {
			t.Fatalf("at 181s: NTPUpdate events = %d, want 1", sk.count(NTPUpdate))
		}
	})

	t.Run("iosxr_node_peers_expire_and_empty_nodes_cleanup", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name: "xr1", Platform: "cisco-iosxr",
			Domains:     []semantic.Domain{semantic.DomainNTP},
			NTPInterval: 60 * time.Second,
		})
		st.SetStream("xr1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(0))
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainNTP, Device: "xr1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(0), Extra: &semantic.Scope{Key: "0/RP0/CPU0"}},
			{Domain: semantic.DomainNTP, Device: "xr1", NeighborKey: "10.0.0.2", Field: semantic.NTPStratum, Uint: 3, RecvTS: at(0), Extra: &semantic.Scope{Key: "0/RP0/CPU0"}},
		})
		st.SetStream("xr1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(1))
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainNTP, Device: "xr1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(181), Extra: &semantic.Scope{Key: "0/RP0/CPU0"}},
		})
		st.Tick(at(181))
		got, _ := st.NTP("xr1")
		if len(got.Servers) != 1 || got.Servers[0].Address != "10.0.0.1" {
			t.Fatalf("iosxr at 181s: servers = %+v, want only 10.0.0.1", got.Servers)
		}
	})

	t.Run("silent_stream_stall_preserves_servers_while_live", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name: "r1", Platform: "arista-eos",
			Domains:     []semantic.Domain{semantic.DomainNTP},
			NTPInterval: 60 * time.Second,
		})
		st.SetStream("r1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(0))
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(0)},
		})
		st.SetStream("r1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(1))
		// Silent sensor stall for 10 minutes: must NOT wipe last-known NTP servers.
		st.Tick(at(600))
		if got, _ := st.NTP("r1"); len(got.Servers) != 1 {
			t.Fatalf("silent stream stall wiped NTP servers: %+v", got.Servers)
		}
	})

	t.Run("no_aging_when_onchange_disconnected_or_unsynced", func(t *testing.T) {
		for _, tc := range []struct {
			name       string
			interval   time.Duration
			sync       bool
			disconnect bool
		}{
			{"onchange_zero_interval", 0, true, false},
			{"not_synced_yet", 60 * time.Second, false, false},
			{"disconnected_stale", 60 * time.Second, true, true},
		} {
			t.Run(tc.name, func(t *testing.T) {
				st := New(Options{StaleAfter: 5 * time.Second}, nil)
				st.AddDevice(Device{
					Name: "r1", Platform: "arista-eos",
					Domains:     []semantic.Domain{semantic.DomainNTP},
					NTPInterval: tc.interval,
				})
				st.SetStream("r1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(0))
				st.Apply([]semantic.Observation{
					{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(0)},
				})
				if tc.sync {
					st.SetStream("r1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(1))
				}
				if tc.disconnect {
					st.SetStream("r1", semantic.DomainNTP, gnmi.StreamDisconnected, nil, at(2))
				}
				st.Tick(at(600))
				if got, _ := st.NTP("r1"); len(got.Servers) != 1 {
					t.Fatalf("%s: server unexpectedly aged out: %+v", tc.name, got.Servers)
				}
			})
		}
	})
}

func TestNTPStore_UnchangedJournalField_SkipsSnapshotWhenNoWSClient(t *testing.T) {
	noWS := &domainFilteredSink{wantsFull: false}
	st := New(Options{StaleAfter: 5 * time.Second}, noWS)
	st.AddDevice(Device{Name: "r1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainNTP}})
	st.SetStream("r1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(0))
	st.SetStream("r1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(0))

	countNTP := func() int {
		n := 0
		for _, ev := range noWS.events {
			if ev.Kind == NTPUpdate {
				n++
			}
		}
		return n
	}

	batch := []semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "r1", Field: semantic.NTPSystemPeer, Str: "10.0.0.1", RecvTS: at(1)},
		{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(1)},
		{Domain: semantic.DomainNTP, Device: "r1", Field: semantic.NTPSynced, Bool: true, Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, RecvTS: at(1)},
	}
	st.Apply(batch)
	if got := countNTP(); got != 1 {
		t.Fatalf("first batch NTPUpdate = %d, want 1", got)
	}

	// Second identical batch with journal-only sink must emit 0 events.
	noWS.events = nil
	identical := []semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "r1", Field: semantic.NTPSystemPeer, Str: "10.0.0.1", RecvTS: at(2)},
		{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(2)},
		{Domain: semantic.DomainNTP, Device: "r1", Field: semantic.NTPSynced, Bool: true, Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, RecvTS: at(2)},
	}
	st.Apply(identical)
	if got := countNTP(); got != 0 {
		t.Fatalf("unchanged NTP batch without WS client emitted %d NTPUpdate events, want 0", got)
	}

	// Unsync transition must immediately emit 1 event.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "r1", Field: semantic.NTPSynced, Bool: false, Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, RecvTS: at(3)},
	})
	if got := countNTP(); got != 1 {
		t.Fatalf("NTPSynced=false transition emitted %d NTPUpdate events, want 1", got)
	}

	// SystemPeer clearing to empty string on EOS must also emit 1 event.
	noWS.events = nil
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "r1", Field: semantic.NTPSystemPeer, Str: "", RecvTS: at(4)},
	})
	if got := countNTP(); got != 1 {
		t.Fatalf("NTPSystemPeer=\"\" transition emitted %d NTPUpdate events, want 1", got)
	}
	// Repeating empty NTPSystemPeer must emit 0 events.
	noWS.events = nil
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "r1", Field: semantic.NTPSystemPeer, Str: "", RecvTS: at(5)},
	})
	if got := countNTP(); got != 0 {
		t.Fatalf("repeated empty NTPSystemPeer emitted %d NTPUpdate events, want 0", got)
	}

	// When a WS client connects (wantsFull == true), identical batch emits again.
	noWS.events = nil
	noWS.wantsFull = true
	st.Apply(identical)
	if got := countNTP(); got != 1 {
		t.Fatalf("identical NTP batch with WS client emitted %d NTPUpdate events, want 1", got)
	}
}
