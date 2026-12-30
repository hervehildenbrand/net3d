// Package platform holds the small per-vendor adapters: which subscriptions to
// open for each semantic domain and how to read platform-specific values. The
// generic OpenConfig adapter is the default; vendor adapters only encode
// behaviour that was validated on real hardware.
package platform

import (
	"regexp"
	"sort"
	"strconv"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

// DefaultLSDBSilenceResubscribe is the default per-stream silence ceiling for
// DomainLSDB streams when no explicit silence_resubscribe override is set.
const DefaultLSDBSilenceResubscribe = 30 * time.Minute

// DomainSetting overrides enablement, sample interval, and silence watchdog
// timeout for one telemetry domain. A nil Enabled inherits the adapter default
// (or legacy Options.LSDB / Options.BGP); a non-positive SampleInterval inherits
// the domain default or legacy interval; a nil SilenceResubscribe inherits the
// stream default.
type DomainSetting struct {
	Enabled            *bool
	SampleInterval     time.Duration
	SilenceResubscribe *time.Duration
	MaxEntities        *int
	DropsOnlyStore     *bool
	StoreAllComponents *bool
}

// Options carries the intervals and per-device opt-ins from the configuration.
type Options struct {
	InterfaceInterval time.Duration
	LLDPInterval      time.Duration
	BGPInterval       time.Duration
	// LSDB opts the device in as an IS-IS LSDB source (config's isis_lsdb).
	LSDB bool
	// BGP opts the device into the OpenConfig BGP stream (config's bgp).
	BGP bool
	// Domains carries declarative per-domain enable/disable and sample interval
	// overrides merged from telemetry.domains and devices[].domains.
	Domains map[semantic.Domain]DomainSetting
}

// Adapter describes how to collect from one platform family.
type Adapter interface {
	Name() string
	// Streams returns one gnmi.Stream per enabled semantic domain in canonical
	// semantic.AllDomains() order (stream name == domain).
	Streams(o Options) []gnmi.Stream
	// SupportsDomain reports whether this platform defines a stream for d
	// (either enabled by default or opt-in).
	SupportsDomain(d semantic.Domain) bool
	// DefaultDomains returns the domains enabled by default on this platform
	// in canonical semantic.AllDomains() order.
	DefaultDomains() []semantic.Domain
	// Capacity converts a port-speed identity such as SPEED_100GB into bits per second.
	Capacity(speed string) (uint64, bool)
	// LLDPAging is true when neighbors are collected with SAMPLE and must be aged out
	// by the collector; false when the device sends deletes (ON_CHANGE).
	LLDPAging() bool
	// PerInterfaceStaleness is true when idle interfaces keep being sampled, so an
	// interface that stops reporting while others continue can be called stale.
	PerInterfaceStaleness() bool
	// NoPortCounters is true when the forwarding engine exports no port counters
	// (ACX5448); the store then marks a port that never carried one UNSUPPORTED.
	NoPortCounters() bool
	// CounterMaxGap is non-zero when the device serves counters from a cache
	// refreshed far more slowly than the sample interval. It is the largest
	// device-timestamp span that is still a normal reading on this platform, so the
	// collector neither reads the duplicates between refreshes as zero traffic nor
	// discards the refresh itself as a telemetry gap. Zero means the device really
	// re-reads its counters every interval.
	CounterMaxGap() time.Duration
	// TransceiverPort reads the port a transceiver component sits in out of its
	// component name, as the port suffix of the owning interface: Junos names the
	// module in et-0/0/1 FPC0:PIC0:PORT1:Xcvr0, and IOS XR names the native optics
	// controller for TenGigE0/0/0/3 Optics0/0/0/3. False where the component name
	// already is the interface name (EOS).
	TransceiverPort(component string) (string, bool)
	// PseudoInterface is true for a name the device exports under
	// /interfaces/interface that is one of its internal pseudo devices, never
	// an operator's interface: Junos's dsc, esi, fti0-7 and the like. The
	// engine drops every observation about such a name before the store.
	PseudoInterface(name string) bool
}

var registry = map[string]Adapter{
	"openconfig":        generic{},
	"arista-eos":        eos{},
	"cisco-iosxr":       iosxr{},
	"juniper-junos":     junos{},
	"juniper-junos-acx": junosACX{},
	"juniper-junos-evo": junosEvo{},
}

// Lookup returns the adapter for a configured platform name.
func Lookup(name string) (Adapter, bool) {
	a, ok := registry[name]
	return a, ok
}

// Names lists supported platform names, sorted.
func Names() []string {
	out := make([]string, 0, len(registry))
	for n := range registry {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}

func path(elems ...string) *gnmipb.Path {
	p := &gnmipb.Path{}
	for _, e := range elems {
		p.Elem = append(p.Elem, &gnmipb.PathElem{Name: e})
	}
	return p
}

func pathWithOrigin(origin string, elems ...string) *gnmipb.Path {
	p := path(elems...)
	p.Origin = origin
	return p
}

func sample(p *gnmipb.Path, every time.Duration) *gnmipb.Subscription {
	return &gnmipb.Subscription{Path: p, Mode: gnmipb.SubscriptionMode_SAMPLE, SampleInterval: uint64(every)}
}

func onChange(p *gnmipb.Path) *gnmipb.Subscription {
	return &gnmipb.Subscription{Path: p, Mode: gnmipb.SubscriptionMode_ON_CHANGE}
}

var (
	counters    = path("interfaces", "interface", "state", "counters")
	ethInPause  = path("interfaces", "interface", "ethernet", "state", "counters", "in-mac-pause-frames")
	ethOutPause = path("interfaces", "interface", "ethernet", "state", "counters", "out-mac-pause-frames")
	operStatus  = path("interfaces", "interface", "state", "oper-status")
	adminStatus = path("interfaces", "interface", "state", "admin-status")
	portSpeed   = path("interfaces", "interface", "ethernet", "state", "port-speed")
	lldpNeigh   = path("lldp", "interfaces", "interface", "neighbors")
)

func ethPauseSubs(every time.Duration) []*gnmipb.Subscription {
	return []*gnmipb.Subscription{sample(ethInPause, every), sample(ethOutPause, every)}
}

var (
	ifDescription   = path("interfaces", "interface", "state", "description")
	ifMTU           = path("interfaces", "interface", "state", "mtu")
	ifType          = path("interfaces", "interface", "state", "type")
	aggState        = path("interfaces", "interface", "aggregation", "state")
	aggregateID     = path("interfaces", "interface", "ethernet", "state", "aggregate-id")
	lacpMemberState = path("lacp", "interfaces", "interface", "members", "member", "state")
	lacpInterfaces  = path("lacp", "interfaces", "interface")
)

// metadata is the slow-changing interface identity. SAMPLE 30 s on every
// platform: ON_CHANGE for these leaves has not been validated on hardware, and
// three leaves per interface per half minute is negligible load. On IOS XR the
// state/counters subscription already delivers these leaves, so there the three
// samples are redundant and kept only for uniformity across adapters.
func metadata() []*gnmipb.Subscription {
	return []*gnmipb.Subscription{sample(ifDescription, 30*time.Second), sample(ifMTU, 30*time.Second), sample(ifType, 30*time.Second)}
}

// lagSubs appends LAG aggregation and LACP subscriptions to the interface stream.
func lagSubs(withAggID bool, lacpSub *gnmipb.Subscription) []*gnmipb.Subscription {
	subs := []*gnmipb.Subscription{sample(aggState, 30*time.Second)}
	if withAggID {
		subs = append(subs, sample(aggregateID, 30*time.Second))
	}
	return append(subs, lacpSub)
}

var (
	lldpChassisID     = path("lldp", "state", "chassis-id")
	lldpChassisIDType = path("lldp", "state", "chassis-id-type")
	lldpSystemName    = path("lldp", "state", "system-name")
)

// localIdentity is the device's own LLDP chassis id and system name, which
// never change in practice. SAMPLE 60 s on every platform; the three leaves are
// named individually so the frame counters under /lldp/state stay out.
func localIdentity() []*gnmipb.Subscription {
	return []*gnmipb.Subscription{sample(lldpChassisID, 60*time.Second), sample(lldpChassisIDType, 60*time.Second), sample(lldpSystemName, 60*time.Second)}
}

var (
	xcvrRoot          = path("components", "component", "transceiver")
	xcvrState         = path("components", "component", "transceiver", "state")
	xcvrChannel       = path("components", "component", "transceiver", "physical-channels", "channel", "state")
	junosNativeOptics = path("junos", "system", "linecard", "optics")
)

// optics is the third stream. Identity every minute, lane power every 30 s:
// optical readings drift over minutes, and one notification per lane per
// half minute is nothing next to counters. Its own RPC, so a platform that
// rejects the transceiver paths cannot take counters down with it.
func optics(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	stateEvery := max(every, 60*time.Second)
	return gnmi.Stream{Name: string(semantic.DomainOptics), Subscriptions: []*gnmipb.Subscription{
		sample(xcvrState, stateEvery), sample(xcvrChannel, every)}}
}

// opticsEOS subscribes to /components/component/transceiver as one container:
// EOS 4.28 rejects /transceiver/thresholds with InvalidArgument, while EOS
// 4.32/4.34/4.36 deliver state, physical-channels and EEPROM thresholds under
// the parent container in a single subscription.
func opticsEOS(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	return gnmi.Stream{Name: string(semantic.DomainOptics), Subscriptions: []*gnmipb.Subscription{
		sample(xcvrRoot, every)}}
}

// opticsJunos pairs OpenConfig transceiver identity and per-lane power with
// Junos native /junos/system/linecard/optics, which exports EEPROM DOM power
// thresholds, per-lane hardware alarm/warning flags and RX LOS on both MX204
// (Junos 23.4, where OpenConfig /transceiver/thresholds is rejected) and
// PTX10001-36MR (Junos Evolved 24.4).
func opticsJunos(every time.Duration) gnmi.Stream {
	every = clampJunos(every, 30*time.Second)
	stateEvery := max(every, 60*time.Second)
	return gnmi.Stream{Name: string(semantic.DomainOptics), Subscriptions: []*gnmipb.Subscription{
		sample(xcvrState, stateEvery), sample(xcvrChannel, every), sample(junosNativeOptics, every)}}
}

const iosxrOpticsOrigin = "Cisco-IOS-XR-controller-optics-oper"

func xrOpticsPath(tail ...string) *gnmipb.Path {
	elems := make([]string, 0, 4+len(tail))
	elems = append(elems, "optics-oper", "optics-ports", "optics-port", "optics-info")
	elems = append(elems, tail...)
	return pathWithOrigin(iosxrOpticsOrigin, elems...)
}

// opticsIOSXR collects transceiver identity, DOM thresholds, per-lane power/bias,
// and RX-LOS / TX-fault from Cisco's native controller-optics-oper model: OpenConfig
// /components/component/transceiver is empty on NCS 540 IOS-XR 25.2.2, and
// subscribing to targeted subpaths under optics-info cuts wire traffic 16x vs the
// full container (34 KB vs 547 KB on xr02).
func opticsIOSXR(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	slow := max(every, 60*time.Second)
	return gnmi.Stream{Name: string(semantic.DomainOptics), Subscriptions: []*gnmipb.Subscription{
		sample(xrOpticsPath("optics-present"), slow),
		sample(xrOpticsPath("form-factor"), slow),
		sample(xrOpticsPath("derived-optics-type"), slow),
		sample(xrOpticsPath("transceiver-info"), slow),
		sample(xrOpticsPath("lane-data"), every),
		sample(xrOpticsPath("optics-alarm-info", "rx-los", "is-detected"), every),
		sample(xrOpticsPath("optics-alarm-info", "tx-fault", "is-detected"), every),
		sample(xrOpticsPath("temperature"), every),
		sample(xrOpticsPath("voltage"), every),
		sample(xrOpticsPath("rx-high-threshold"), slow),
		sample(xrOpticsPath("rx-high-warning-threshold"), slow),
		sample(xrOpticsPath("rx-low-warning-threshold"), slow),
		sample(xrOpticsPath("rx-low-threshold"), slow),
		sample(xrOpticsPath("tx-high-threshold"), slow),
		sample(xrOpticsPath("tx-high-warning-threshold"), slow),
		sample(xrOpticsPath("tx-low-warning-threshold"), slow),
		sample(xrOpticsPath("tx-low-threshold"), slow),
	}}
}

var (
	sysState               = path("system", "state")
	sysHostname            = path("system", "state", "hostname")
	sysSoftwareVersion     = path("system", "state", "software-version")
	sysBootTime            = path("system", "state", "boot-time")
	sysCurrentDatetime     = path("system", "state", "current-datetime")
	sysLastConfigTimestamp = path("system", "state", "last-configuration-timestamp")
	compState              = path("components", "component", "state")
	psuState               = path("components", "component", "power-supply", "state")
	fanState               = path("components", "component", "fan", "state")
	eosTempSensorConfig    = pathWithOrigin("eos_native", "Sysdb", "environment", "temperature", "config", "tempSensor")
	eosPSUSlots            = pathWithOrigin("eos_native", "Sysdb", "hardware", "entmib", "fixedSystem", "powerSupplySlot")
	eosPSUStatus           = pathWithOrigin("eos_native", "Sysdb", "environment", "archer", "power", "status", "powerSupply")
	xrEnvmonTemps          = pathWithOrigin("Cisco-IOS-XR-sysadmin-fretta-envmon-ui", "environment", "oper", "temperatures")
)

// system collects live device identity, clock, and configuration timestamp every minute.
// Explicit leaves keep unmapped banners out on Junos Evolved and generic OpenConfig.
func system(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 60 * time.Second
	}
	return gnmi.Stream{Name: string(semantic.DomainSystem), Subscriptions: []*gnmipb.Subscription{
		sample(sysHostname, every),
		sample(sysSoftwareVersion, every),
		sample(sysBootTime, every),
		sample(sysCurrentDatetime, every),
		sample(sysLastConfigTimestamp, every),
	}}
}

// systemEOS subscribes to /system/state as one container on Arista EOS: EOS 4.28
// rejects /system/state/software-version and /system/state/last-configuration-timestamp
// as individual leaf paths with InvalidArgument, whereas /system/state succeeds on
// both EOS 4.28 and 4.34.
func systemEOS(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 60 * time.Second
	}
	return gnmi.Stream{Name: string(semantic.DomainSystem), Subscriptions: []*gnmipb.Subscription{
		sample(sysState, every),
	}}
}

// systemIOSXR subscribes to the four live system leaves supported on IOS XR 25.2.2,
// omitting last-configuration-timestamp which closes the stream with EOF on hardware.
func systemIOSXR(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 60 * time.Second
	}
	return gnmi.Stream{Name: string(semantic.DomainSystem), Subscriptions: []*gnmipb.Subscription{
		sample(sysHostname, every),
		sample(sysSoftwareVersion, every),
		sample(sysBootTime, every),
		sample(sysCurrentDatetime, every),
	}}
}

// systemContainer subscribes to /system/state as one container for Junos 23.4
// (MX204 and ACX5448), which lack software-version/boot-time under /system/state
// and where ACX ignores leaf paths.
func systemContainer(every time.Duration) gnmi.Stream {
	every = clampJunos(every, 60*time.Second)
	return gnmi.Stream{Name: string(semantic.DomainSystem), Subscriptions: []*gnmipb.Subscription{
		sample(sysState, every),
	}}
}

// hardware collects component identity, temperature, PSU power, and fan RPM.
// Its own RPC so platforms with restricted component trees cannot affect counters or optics.
func hardware(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	compEvery := max(every, 60*time.Second)
	return gnmi.Stream{Name: string(semantic.DomainHardware), Subscriptions: []*gnmipb.Subscription{
		sample(compState, compEvery),
		sample(psuState, every),
		sample(fanState, every),
	}}
}

// hardwareEOS pairs OpenConfig hardware state with EOS native Sysdb temperature
// threshold config over ON_CHANGE (validated on EOS 4.28 and 4.34 with initial
// sync once and 0 B steady-state traffic), and with the native supply slot list
// and supply status (validated read-only on EOS 4.28 to 4.36; the status subtree
// also streams watt readings, which are ignored).
func hardwareEOS(every time.Duration) gnmi.Stream {
	st := hardware(every)
	st.Subscriptions = append(st.Subscriptions, onChange(eosTempSensorConfig), onChange(eosPSUSlots), onChange(eosPSUStatus))
	return st
}

// hardwareIOSXR pairs OpenConfig hardware state with IOS XR's native envmon
// temperature table sampled at >= 60 s to collect per-sensor multi-level limits.
func hardwareIOSXR(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	compEvery := max(every, 60*time.Second)
	st := hardware(every)
	st.Subscriptions = append(st.Subscriptions, sample(xrEnvmonTemps, compEvery))
	return st
}

// hardwareStateOnly subscribes only to /components/component/state for platforms
// where /power-supply/state and /fan/state are rejected (Junos 23.4 MX204).
func hardwareStateOnly(every time.Duration) gnmi.Stream {
	every = clampJunos(every, 60*time.Second)
	return gnmi.Stream{Name: string(semantic.DomainHardware), Subscriptions: []*gnmipb.Subscription{
		sample(compState, every),
	}}
}

var bfdInterfaces = path("bfd", "interfaces", "interface")

// bfd is its own RPC so platforms without BFD sessions or model support cannot affect other domains.
func bfd() gnmi.Stream {
	return gnmi.Stream{Name: string(semantic.DomainBFD), Subscriptions: []*gnmipb.Subscription{
		onChange(bfdInterfaces),
	}}
}

func bfdSample(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	return gnmi.Stream{Name: string(semantic.DomainBFD), Subscriptions: []*gnmipb.Subscription{
		sample(bfdInterfaces, every),
	}}
}

var isisAdj = path("network-instances", "network-instance", "protocols", "protocol", "isis",
	"interfaces", "interface", "levels", "level", "adjacencies", "adjacency", "state")

// isis is its own RPC: a device without IS-IS or the model cannot take the other domains down.
func isis() gnmi.Stream {
	return gnmi.Stream{Name: string(semantic.DomainISIS), Subscriptions: []*gnmipb.Subscription{onChange(isisAdj)}}
}

var (
	ospfAdj            = path("network-instances", "network-instance", "protocols", "protocol", "ospfv2", "areas", "area", "interfaces", "interface", "neighbors", "neighbor", "state")
	xrOSPFUptime       = pathWithOrigin("Cisco-IOS-XR-ipv4-ospf-oper", "ospf", "processes", "process", "default-vrf", "adjacency-information", "neighbors", "neighbor", "neighbor-up-time")
	eosOSPFExport      = pathWithOrigin("eos_native", "Shark", "routing", "ospf", "ospfExport")
	eosEVPNInstances   = path("arista", "eos", "evpn", "evpn-instances", "evpn-instance")
	eosSysdbEVPNStatus = pathWithOrigin("eos_native", "Sysdb", "evpn", "status")
	eosSysdbVXLANVTI   = pathWithOrigin("eos_native", "Sysdb", "interface", "status", "eth", "vxlan", "vtiStatus")
	eosSysdbVXLANVTEPs = pathWithOrigin("eos_native", "Sysdb", "vxlan", "vtepHwStatus", "vtepStatus")
)

// ospf is its own RPC so devices without OSPFv2 cannot affect other domains.
func ospf() gnmi.Stream {
	return gnmi.Stream{Name: string(semantic.DomainOSPF), Subscriptions: []*gnmipb.Subscription{onChange(ospfAdj)}}
}

// ospfIOSXR adds the native neighbor uptime: XR's OpenConfig last-established-time
// counts from boot, not from the epoch. XR does not serve the native leaf
// event-driven, so it is sampled.
func ospfIOSXR() gnmi.Stream {
	st := ospf()
	st.Subscriptions = append(st.Subscriptions, sample(xrOSPFUptime, 30*time.Second))
	return st
}

// ospfEOS subscribes to EOS native Shark/routing/ospf/ospfExport in ON_CHANGE mode:
// EOS 4.28 and 4.34 reject OpenConfig ospfv2 neighbor/state paths with InvalidArgument.
func ospfEOS() gnmi.Stream {
	return gnmi.Stream{Name: string(semantic.DomainOSPF), Subscriptions: []*gnmipb.Subscription{onChange(eosOSPFExport)}}
}

// evpnEOS subscribes to bounded Arista EOS EVPN instance state and Sysdb
// IMET/L3-VRF status in ON_CHANGE mode, never subscribing to per-MAC or per-IP tables.
func evpnEOS() gnmi.Stream {
	return gnmi.Stream{
		Name:          string(semantic.DomainEVPN),
		SkipPrefilter: true,
		Subscriptions: []*gnmipb.Subscription{
			onChange(eosEVPNInstances),
			onChange(eosSysdbEVPNStatus),
		},
	}
}

// vxlanEOS subscribes to bounded Arista EOS Sysdb VTI tunnel/VNI status and
// hardware remote VTEP status in ON_CHANGE mode, never subscribing to per-MAC FDB tables.
func vxlanEOS() gnmi.Stream {
	return gnmi.Stream{
		Name:          string(semantic.DomainVXLAN),
		SkipPrefilter: true,
		Subscriptions: []*gnmipb.Subscription{
			onChange(eosSysdbVXLANVTI),
			onChange(eosSysdbVXLANVTEPs),
		},
	}
}

var lsdbPath = path("network-instances", "network-instance", "protocols", "protocol", "isis",
	"levels", "level", "link-state-database")

// lsdb is its own RPC, opted in per device (isis_lsdb): ON_CHANGE on the whole
// subtree, so LSP purges arrive. DedicatedConn keeps the 5k+ notification
// initial dump off Junos jsd's multiplexed 14-stream connection (~45 s vs >5 min).
func lsdb() gnmi.Stream {
	return gnmi.Stream{
		Name:           string(semantic.DomainLSDB),
		DedicatedConn:  true,
		SilenceTimeout: DefaultLSDBSilenceResubscribe,
		Subscriptions:  []*gnmipb.Subscription{onChange(lsdbPath)},
	}
}

// Explicit non-secret BGP leaves. Never subscribe to the full neighbor/state
// or peer-group/state containers (both Junos and EOS send auth-password inside
// them) and never subscribe to /rib.
// bgpEOSLeafPaths holds the 13 neighbor paths and peer-group peer-as supported
// on both EOS 4.28 and 4.34; bgpLeafPaths adds the two peer-group paths
// (state/peer-type and afi-safis/afi-safi/state/prefixes) that EOS rejects
// with InvalidArgument.
var bgpEOSLeafPaths = []*gnmipb.Path{
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "peer-as"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "local-as"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "peer-type"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "peer-group"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "description"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "session-state"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "last-established"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "established-transitions"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "messages"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "state", "queues"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "timers", "state", "negotiated-hold-time"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "afi-safis", "afi-safi", "state", "active"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "neighbors", "neighbor", "afi-safis", "afi-safi", "state", "prefixes"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "peer-groups", "peer-group", "state", "peer-as"),
}

var bgpLeafPaths = append(append([]*gnmipb.Path(nil), bgpEOSLeafPaths...),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "peer-groups", "peer-group", "state", "peer-type"),
	path("network-instances", "network-instance", "protocols", "protocol", "bgp", "peer-groups", "peer-group", "afi-safis", "afi-safi", "state", "prefixes"),
)

var niIfacePath = path("network-instances", "network-instance", "interfaces", "interface", "state", "interface")

func bgpStreamFrom(paths []*gnmipb.Path, every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	subs := make([]*gnmipb.Subscription, 0, len(paths)+1)
	for _, p := range paths {
		subs = append(subs, sample(p, every))
	}
	niEvery := max(every, 60*time.Second)
	subs = append(subs, sample(niIfacePath, niEvery))
	return gnmi.Stream{Name: string(semantic.DomainBGP), Subscriptions: subs}
}

// bgpStream is its own RPC, opted in per device (bgp: true). SAMPLE mode is
// used across all BGP leaves because Junos 23.4R2 does not push prefix counter
// updates under ON_CHANGE and SAMPLE keeps domain liveness fed.
func bgpStream(every time.Duration) gnmi.Stream {
	return bgpStreamFrom(bgpLeafPaths, every)
}

// bgpEOS omits peer-groups/peer-group/state/peer-type and
// peer-groups/peer-group/afi-safis/afi-safi/state/prefixes, which EOS 4.28 and
// 4.34 reject with InvalidArgument, while keeping peer-groups/peer-group/state/peer-as
// and never subscribing to bare peer-group/state or neighbor/state containers.
func bgpEOS(every time.Duration) gnmi.Stream {
	return bgpStreamFrom(bgpEOSLeafPaths, every)
}

var speedRE = regexp.MustCompile(`^SPEED_(\d+)(MB|GB)$`)

// capacity parses the openconfig-if-ethernet speed identities.
func capacity(speed string) (uint64, bool) {
	m := speedRE.FindStringSubmatch(speed)
	if m == nil {
		return 0, false
	}
	n, err := strconv.ParseUint(m[1], 10, 64)
	if err != nil || n == 0 {
		return 0, false
	}
	if m[2] == "GB" {
		return n * 1_000_000_000, true
	}
	return n * 1_000_000, true
}

// domainSpec describes one semantic domain's stream builder and default
// enablement for a platform adapter.
type domainSpec struct {
	defaultOn bool
	build     func(every time.Duration) gnmi.Stream
}

func fixedStream(fn func() gnmi.Stream) func(time.Duration) gnmi.Stream {
	return func(time.Duration) gnmi.Stream { return fn() }
}

func domainEnabled(d semantic.Domain, spec domainSpec, o Options) bool {
	if setting, ok := o.Domains[d]; ok && setting.Enabled != nil {
		return *setting.Enabled
	}
	switch d {
	case semantic.DomainLSDB:
		if o.LSDB {
			return true
		}
	case semantic.DomainBGP:
		if o.BGP {
			return true
		}
	}
	return spec.defaultOn
}

func resolveInterval(d semantic.Domain, o Options) time.Duration {
	if setting, ok := o.Domains[d]; ok && setting.SampleInterval > 0 {
		return setting.SampleInterval
	}
	switch d {
	case semantic.DomainInterface:
		return o.InterfaceInterval
	case semantic.DomainLLDP:
		return o.LLDPInterval
	case semantic.DomainBGP:
		return o.BGPInterval
	default:
		return 0
	}
}

func buildStreams(specs map[semantic.Domain]domainSpec, o Options) []gnmi.Stream {
	all := semantic.AllDomains()
	out := make([]gnmi.Stream, 0, len(specs))
	for _, d := range all {
		spec, ok := specs[d]
		if !ok || !domainEnabled(d, spec, o) {
			continue
		}
		st := spec.build(resolveInterval(d, o))
		if setting, ok := o.Domains[d]; ok && setting.SilenceResubscribe != nil {
			st.SilenceTimeout = *setting.SilenceResubscribe
		}
		out = append(out, st)
	}
	return out
}

func defaultDomains(specs map[semantic.Domain]domainSpec) []semantic.Domain {
	all := semantic.AllDomains()
	out := make([]semantic.Domain, 0, len(specs))
	for _, d := range all {
		if spec, ok := specs[d]; ok && spec.defaultOn {
			out = append(out, d)
		}
	}
	return out
}

func lldpOnChange() gnmi.Stream {
	return gnmi.Stream{Name: string(semantic.DomainLLDP), Subscriptions: append([]*gnmipb.Subscription{onChange(lldpNeigh)}, localIdentity()...)}
}

func clampJunos(every, fallback time.Duration) time.Duration {
	if every <= 0 {
		every = fallback
	}
	return max(every, junosMinSample)
}

var genericStreams = map[semantic.Domain]domainSpec{
	semantic.DomainInterface: {defaultOn: true, build: func(every time.Duration) gnmi.Stream {
		subs := append(append([]*gnmipb.Subscription{
			sample(counters, every),
			sample(operStatus, 10*every),
			sample(adminStatus, 10*every),
			sample(portSpeed, 30*time.Second),
		}, metadata()...), lagSubs(true, sample(lacpMemberState, 30*time.Second))...)
		return gnmi.Stream{Name: string(semantic.DomainInterface), Subscriptions: append(subs, ethPauseSubs(every)...)}
	}},
	semantic.DomainLLDP: {defaultOn: true, build: func(every time.Duration) gnmi.Stream {
		return gnmi.Stream{Name: string(semantic.DomainLLDP), Subscriptions: append([]*gnmipb.Subscription{sample(lldpNeigh, every)}, localIdentity()...)}
	}},
	semantic.DomainOptics:     {defaultOn: true, build: optics},
	semantic.DomainBGP:        {defaultOn: false, build: bgpStream},
	semantic.DomainSystem:     {defaultOn: true, build: system},
	semantic.DomainHardware:   {defaultOn: true, build: hardware},
	semantic.DomainBFD:        {defaultOn: true, build: bfdSample},
	semantic.DomainAlarms:     {defaultOn: true, build: alarmsSample},
	semantic.DomainResources:  {defaultOn: true, build: resources},
	semantic.DomainNTP:        {defaultOn: true, build: ntp},
	semantic.DomainQoS:        {defaultOn: false, build: qos},
	semantic.DomainPipeline:   {defaultOn: false, build: pipeline},
	semantic.DomainForwarding: {defaultOn: false, build: forwarding},
}

// generic is the plain OpenConfig adapter: SAMPLE everywhere, because SAMPLE is
// the one mode every implementation supports the same way.
type generic struct{}

func (generic) Name() string                          { return "openconfig" }
func (generic) Streams(o Options) []gnmi.Stream       { return buildStreams(genericStreams, o) }
func (generic) SupportsDomain(d semantic.Domain) bool { _, ok := genericStreams[d]; return ok }
func (generic) DefaultDomains() []semantic.Domain     { return defaultDomains(genericStreams) }
func (generic) Capacity(s string) (uint64, bool)      { return capacity(s) }
func (generic) LLDPAging() bool                       { return true }

const iosxrMemoryOrigin = "Cisco-IOS-XR-nto-misc-oper"

var (
	sysCPUsState   = path("system", "cpus", "cpu", "state")
	sysMemoryState = path("system", "memory", "state")
	compCPUState   = path("components", "component", "cpu", "utilization", "state")
	xrMemSummary   = pathWithOrigin(iosxrMemoryOrigin, "memory-summary", "nodes", "node", "summary")
)

func resourcesStream(subs ...*gnmipb.Subscription) gnmi.Stream {
	return gnmi.Stream{
		Name:          string(semantic.DomainResources),
		SkipPrefilter: true,
		Subscriptions: subs,
	}
}

func resources(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	return resourcesStream(
		sample(sysCPUsState, every),
		sample(sysMemoryState, every),
		sample(compCPUState, every),
	)
}

func resourcesJunos(every time.Duration) gnmi.Stream {
	return resources(clampJunos(every, 30*time.Second))
}

func resourcesJunosACX(every time.Duration) gnmi.Stream {
	every = clampJunos(every, 30*time.Second)
	return resourcesStream(
		sample(sysCPUsState, every),
		sample(sysMemoryState, every),
	)
}

func resourcesIOSXR(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	return resourcesStream(
		sample(sysCPUsState, every),
		sample(compCPUState, every),
		sample(xrMemSummary, every),
	)
}

const iosxrNTPOperOrigin = "Cisco-IOS-XR-ip-ntp-oper"

var (
	ntpState       = path("system", "ntp", "state")
	ntpServerState = path("system", "ntp", "servers", "server", "state")
	xrNTPStatus    = pathWithOrigin(iosxrNTPOperOrigin, "ntp", "nodes", "node", "status")
	xrNTPAssocs    = pathWithOrigin(iosxrNTPOperOrigin, "ntp", "nodes", "node", "associations")
)

func ntpStream(subs ...*gnmipb.Subscription) gnmi.Stream {
	return gnmi.Stream{
		Name:          string(semantic.DomainNTP),
		SkipPrefilter: true,
		Subscriptions: subs,
	}
}

func ntp(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 60 * time.Second
	}
	return ntpStream(
		sample(ntpState, every),
		sample(ntpServerState, every),
	)
}

func ntpJunos(every time.Duration) gnmi.Stream {
	return ntp(clampJunos(every, 60*time.Second))
}

func ntpIOSXR(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 60 * time.Second
	}
	return ntpStream(
		sample(xrNTPStatus, every),
		sample(xrNTPAssocs, every),
	)
}

const iosxrQoSOperOrigin = "Cisco-IOS-XR-qos-ma-oper"

var (
	ocQoSQueues = path("qos", "interfaces", "interface", "output", "queues", "queue", "state")
	junosEvoPFC = path("interfaces", "interface", "ethernet", "state", "counters", "jnx-pfc-statistics")
	xrQoSStats  = pathWithOrigin(iosxrQoSOperOrigin, "qos", "interface-table", "interface", "output", "service-policy-names", "service-policy-instance", "statistics")
)

func qosStream(subs ...*gnmipb.Subscription) gnmi.Stream {
	return gnmi.Stream{
		Name:          string(semantic.DomainQoS),
		SkipPrefilter: true,
		Subscriptions: subs,
	}
}

func qos(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	return qosStream(sample(ocQoSQueues, every))
}

func qosIOSXR(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	return qosStream(
		sample(ocQoSQueues, every),
		sample(xrQoSStats, every),
	)
}

func qosJunos(every time.Duration) gnmi.Stream {
	return qosStream(sample(ocQoSQueues, clampJunos(every, 30*time.Second)))
}

func qosJunosEvo(every time.Duration) gnmi.Stream {
	every = clampJunos(every, 30*time.Second)
	return qosStream(
		sample(ocQoSQueues, every),
		sample(junosEvoPFC, every),
	)
}

const iosxrDPANPUStatsOrigin = "Cisco-IOS-XR-fretta-bcm-dpa-npu-stats-oper"

var (
	ocICRoot     = path("components", "component", "integrated-circuit")
	ocPCRoot     = path("components", "component", "integrated-circuit", "pipeline-counters")
	ocPCDrop     = path("components", "component", "integrated-circuit", "pipeline-counters", "drop")
	ocPCErrors   = path("components", "component", "integrated-circuit", "pipeline-counters", "errors")
	ocICUtil     = path("components", "component", "integrated-circuit", "utilization")
	junosNPUMem  = path("junos", "system", "linecard", "npu", "memory")
	xrDPATrapIDs = pathWithOrigin(iosxrDPANPUStatsOrigin, "dpa", "stats", "nodes", "node", "npu-numbers", "npu-number", "display", "trap-ids")
)

func pipelineStream(subs ...*gnmipb.Subscription) gnmi.Stream {
	return gnmi.Stream{
		Name:          string(semantic.DomainPipeline),
		SkipPrefilter: true,
		Subscriptions: subs,
	}
}

func pipeline(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	return pipelineStream(
		sample(ocPCRoot, every),
		sample(ocICUtil, every),
	)
}

// pipelineEOS subscribes to /components/component/integrated-circuit as a single
// container: EOS 4.28 rejects /pipeline-counters/{errors,control-plane-traffic}
// and /utilization individually, whereas the parent container succeeds on both
// EOS 4.28 and EOS 4.34.
func pipelineEOS(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	return pipelineStream(sample(ocICRoot, every))
}

func pipelineIOSXR(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 30 * time.Second
	}
	return pipelineStream(
		sample(ocPCDrop, every),
		sample(ocPCErrors, every),
		sample(ocICUtil, every),
		sample(xrDPATrapIDs, every),
	)
}

func pipelineJunos(every time.Duration) gnmi.Stream {
	every = clampJunos(every, 30*time.Second)
	return pipelineStream(
		sample(ocPCRoot, every),
		sample(junosNPUMem, every),
	)
}

func pipelineJunosEvo(every time.Duration) gnmi.Stream {
	every = clampJunos(every, 30*time.Second)
	// ocPCRoot already delivers drop, errors, and control-plane-traffic on EVO;
	// omit a second ocPCCP subscription to avoid duplicate counter deliveries.
	return pipelineStream(
		sample(ocPCRoot, every),
		sample(ocICUtil, every),
	)
}

const iosxrFIBCommonOrigin = "Cisco-IOS-XR-fib-common-oper"

// Summary-only forwarding paths. Never subscribe to /ipv4-entry, /ipv6-entry,
// /label-entry, /rib, or a bare /afts container.
var (
	ocNIState          = path("network-instances", "network-instance", "state")
	ocAFTSynced        = path("network-instances", "network-instance", "afts", "state-synced")
	ocAFTSummaries     = path("network-instances", "network-instance", "afts", "aft-summaries")
	xrFIBSummary       = pathWithOrigin(iosxrFIBCommonOrigin, "fib", "nodes", "node", "protocols", "protocol", "vrfs", "vrf", "summary")
	eosL3IntfStatus    = pathWithOrigin("eos_native", "Sysdb", "l3", "intf", "input", "status", "system", "intfStatus")
	eosRouteSummaryAgg = pathWithOrigin("eos_native", "Shark", "routing", "routeSummary", "aggregated")
)

func forwardingStream(subs ...*gnmipb.Subscription) gnmi.Stream {
	return gnmi.Stream{
		Name:          string(semantic.DomainForwarding),
		SkipPrefilter: true,
		Subscriptions: subs,
	}
}

func forwarding(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 60 * time.Second
	}
	return forwardingStream(
		sample(ocNIState, every),
		sample(ocAFTSynced, every),
		sample(ocAFTSummaries, every),
	)
}

// forwardingEOS pairs OpenConfig VRF inventory with EOS native Shark per-VRF
// IPv4/IPv6 route summaries and Sysdb L3 interface vrfId-to-name mappings over
// ON_CHANGE: EOS rejects OpenConfig afts/aft-summaries on 4.28 and returns zero
// updates on 4.34/4.36, whereas both native paths sync cleanly across 4.28–4.36
// without ever subscribing to full FIB or RIB entry tables.
func forwardingEOS(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 60 * time.Second
	}
	return forwardingStream(
		sample(ocNIState, every),
		onChange(eosL3IntfStatus),
		onChange(eosRouteSummaryAgg),
	)
}

func forwardingIOSXR(every time.Duration) gnmi.Stream {
	if every <= 0 {
		every = 60 * time.Second
	}
	return forwardingStream(
		sample(ocNIState, every),
		sample(xrFIBSummary, every),
	)
}

func forwardingJunos(every time.Duration) gnmi.Stream {
	return forwardingStream(sample(ocNIState, clampJunos(every, 60*time.Second)))
}

func alarmsStream(mode gnmipb.SubscriptionMode, every time.Duration) gnmi.Stream {
	sub := &gnmipb.Subscription{
		Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{
			{Name: "system"},
			{Name: "alarms"},
			{Name: "alarm"},
		}},
		Mode: mode,
	}
	if mode == gnmipb.SubscriptionMode_SAMPLE {
		if every <= 0 {
			every = 30 * time.Second
		}
		sub.SampleInterval = uint64(every.Nanoseconds())
	}
	return gnmi.Stream{
		Name:          string(semantic.DomainAlarms),
		SkipPrefilter: true,
		Subscriptions: []*gnmipb.Subscription{sub},
	}
}

func alarms() gnmi.Stream {
	return alarmsStream(gnmipb.SubscriptionMode_ON_CHANGE, 0)
}

func alarmsSample(every time.Duration) gnmi.Stream {
	return alarmsStream(gnmipb.SubscriptionMode_SAMPLE, every)
}
func (generic) PerInterfaceStaleness() bool           { return true }
func (generic) NoPortCounters() bool                  { return false }
func (generic) CounterMaxGap() time.Duration          { return 0 }
func (generic) TransceiverPort(string) (string, bool) { return "", false }
func (generic) PseudoInterface(string) bool           { return false }

var eosStreams = map[semantic.Domain]domainSpec{
	semantic.DomainInterface: {defaultOn: true, build: func(every time.Duration) gnmi.Stream {
		subs := append(append([]*gnmipb.Subscription{
			sample(counters, every),
			onChange(operStatus),
			onChange(adminStatus),
			onChange(portSpeed),
		}, metadata()...), lagSubs(true, onChange(lacpMemberState))...)
		return gnmi.Stream{Name: string(semantic.DomainInterface), Subscriptions: append(subs, ethPauseSubs(every)...)}
	}},
	semantic.DomainLLDP:       {defaultOn: true, build: fixedStream(lldpOnChange)},
	semantic.DomainOptics:     {defaultOn: true, build: opticsEOS},
	semantic.DomainISIS:       {defaultOn: true, build: fixedStream(isis)},
	semantic.DomainBGP:        {defaultOn: false, build: bgpEOS},
	semantic.DomainSystem:     {defaultOn: true, build: systemEOS},
	semantic.DomainHardware:   {defaultOn: true, build: hardwareEOS},
	semantic.DomainBFD:        {defaultOn: true, build: fixedStream(bfd)},
	semantic.DomainOSPF:       {defaultOn: false, build: fixedStream(ospfEOS)},
	semantic.DomainAlarms:     {defaultOn: false, build: fixedStream(alarms)},
	semantic.DomainResources:  {defaultOn: true, build: resources},
	semantic.DomainNTP:        {defaultOn: true, build: ntp},
	semantic.DomainQoS:        {defaultOn: false, build: qos},
	semantic.DomainPipeline:   {defaultOn: false, build: pipelineEOS},
	semantic.DomainForwarding: {defaultOn: false, build: forwardingEOS},
	semantic.DomainEVPN:       {defaultOn: false, build: fixedStream(evpnEOS)},
	semantic.DomainVXLAN:      {defaultOn: false, build: fixedStream(vxlanEOS)},
}

// eos encodes what was validated on EOS 4.34.0F: ON_CHANGE works for status and
// LLDP (deletes expected from the device), counters are sampled, and idle
// interfaces keep reporting every interval.
type eos struct{}

func (eos) Name() string                          { return "arista-eos" }
func (eos) Streams(o Options) []gnmi.Stream       { return buildStreams(eosStreams, o) }
func (eos) SupportsDomain(d semantic.Domain) bool { _, ok := eosStreams[d]; return ok }
func (eos) DefaultDomains() []semantic.Domain     { return defaultDomains(eosStreams) }
func (eos) Capacity(s string) (uint64, bool)      { return capacity(s) }
func (eos) LLDPAging() bool                       { return false }
func (eos) PerInterfaceStaleness() bool           { return true }
func (eos) NoPortCounters() bool                  { return false }
func (eos) CounterMaxGap() time.Duration          { return 0 }
func (eos) TransceiverPort(string) (string, bool) { return "", false }
func (eos) PseudoInterface(string) bool           { return false }

var iosxrStreams = map[semantic.Domain]domainSpec{
	semantic.DomainInterface: {defaultOn: true, build: func(every time.Duration) gnmi.Stream {
		subs := append(append([]*gnmipb.Subscription{
			sample(counters, every),
			onChange(operStatus),
			onChange(adminStatus),
			onChange(portSpeed),
		}, metadata()...), lagSubs(true, sample(lacpMemberState, 30*time.Second))...)
		return gnmi.Stream{Name: string(semantic.DomainInterface), Subscriptions: append(subs, ethPauseSubs(every)...)}
	}},
	semantic.DomainLLDP:       {defaultOn: true, build: fixedStream(lldpOnChange)},
	semantic.DomainOptics:     {defaultOn: true, build: opticsIOSXR},
	semantic.DomainISIS:       {defaultOn: false, build: fixedStream(isis)},
	semantic.DomainBGP:        {defaultOn: false, build: bgpStream},
	semantic.DomainSystem:     {defaultOn: true, build: systemIOSXR},
	semantic.DomainHardware:   {defaultOn: true, build: hardwareIOSXR},
	semantic.DomainBFD:        {defaultOn: true, build: fixedStream(bfd)},
	semantic.DomainOSPF:       {defaultOn: true, build: fixedStream(ospfIOSXR)},
	semantic.DomainAlarms:     {defaultOn: true, build: fixedStream(alarms)},
	semantic.DomainResources:  {defaultOn: true, build: resourcesIOSXR},
	semantic.DomainNTP:        {defaultOn: true, build: ntpIOSXR},
	semantic.DomainQoS:        {defaultOn: false, build: qosIOSXR},
	semantic.DomainPipeline:   {defaultOn: false, build: pipelineIOSXR},
	semantic.DomainForwarding: {defaultOn: false, build: forwardingIOSXR},
}

// iosxr encodes what was measured on IOS XR 25.2.2.
// ON_CHANGE is accepted on every path, but counters stay on SAMPLE: XR only
// refreshes physical interface counters about every 45 s, so ON_CHANGE would leave
// a stable router silent for minutes and the arrival timers would call it stale.
// SAMPLE therefore delivers duplicates between cache refreshes, which is what
// CachedCounters tells the rate tracker to fold. This platform needs
// `encoding: proto` in the device configuration; under JSON_IETF it answers with
// one opaque container blob per notification instead of per-leaf values.
type iosxr struct{}

func (iosxr) Name() string                          { return "cisco-iosxr" }
func (iosxr) Streams(o Options) []gnmi.Stream       { return buildStreams(iosxrStreams, o) }
func (iosxr) SupportsDomain(d semantic.Domain) bool { _, ok := iosxrStreams[d]; return ok }
func (iosxr) DefaultDomains() []semantic.Domain     { return defaultDomains(iosxrStreams) }
func (iosxr) Capacity(s string) (uint64, bool)      { return capacity(s) }
func (iosxr) LLDPAging() bool                       { return false }
func (iosxr) PerInterfaceStaleness() bool           { return true }
func (iosxr) NoPortCounters() bool                  { return false }

// 120 s: refreshes take up to about 46 s, doubled so one missed refresh
// still yields a rate rather than a gap.
func (iosxr) CounterMaxGap() time.Duration { return 120 * time.Second }

var iosxrOpticsRE = regexp.MustCompile(`^Optics(\d+/\d+/\d+/\d+)$`)

func (iosxr) TransceiverPort(component string) (string, bool) {
	m := iosxrOpticsRE.FindStringSubmatch(component)
	if m == nil {
		return "", false
	}
	return m[1], true
}
func (iosxr) PseudoInterface(name string) bool { return name == "Null0" }

// junosMinSample is the shortest sample_interval an MX204 honoured: a 1 s
// request delivers nothing, not even the sync, while 2 s and 5 s arrive on time. Clamping keeps a 1 s configuration
// shared with EOS and XR from taking the interface stream down; the store's
// rate tracker folds only samples closer than half the configured interval and
// tolerates any gap below stale_after, so 2 s samples on a 1 s configuration
// are read correctly.
const junosMinSample = 2 * time.Second

func bgpJunos(every time.Duration) gnmi.Stream {
	return bgpStream(clampJunos(every, 30*time.Second))
}

var junosStreams = map[semantic.Domain]domainSpec{
	semantic.DomainInterface: {defaultOn: true, build: func(every time.Duration) gnmi.Stream {
		return gnmi.Stream{Name: string(semantic.DomainInterface), Subscriptions: append(append([]*gnmipb.Subscription{
			sample(counters, max(every, junosMinSample)),
			onChange(operStatus),
			onChange(adminStatus),
			onChange(portSpeed),
		}, metadata()...), lagSubs(false, sample(lacpInterfaces, 30*time.Second))...)}
	}},
	semantic.DomainLLDP:       {defaultOn: true, build: fixedStream(lldpOnChange)},
	semantic.DomainOptics:     {defaultOn: true, build: opticsJunos},
	semantic.DomainISIS:       {defaultOn: true, build: fixedStream(isis)},
	semantic.DomainLSDB:       {defaultOn: false, build: fixedStream(lsdb)},
	semantic.DomainBGP:        {defaultOn: false, build: bgpJunos},
	semantic.DomainSystem:     {defaultOn: true, build: systemContainer},
	semantic.DomainHardware:   {defaultOn: true, build: hardwareStateOnly},
	semantic.DomainBFD:        {defaultOn: true, build: fixedStream(bfd)},
	semantic.DomainOSPF:       {defaultOn: false, build: fixedStream(ospf)},
	semantic.DomainAlarms:     {defaultOn: true, build: fixedStream(alarms)},
	semantic.DomainResources:  {defaultOn: true, build: resourcesJunos},
	semantic.DomainNTP:        {defaultOn: true, build: ntpJunos},
	semantic.DomainQoS:        {defaultOn: false, build: qosJunos},
	semantic.DomainPipeline:   {defaultOn: false, build: pipelineJunos},
	semantic.DomainForwarding: {defaultOn: false, build: forwardingJunos},
}

// junos encodes what was measured on Junos 23.4R2-S4.11 (MX204): the EOS shape works as is, leaf paths
// and mixed modes included, with PROTO as the encoding the device config needs;
// counters are fresh every sample with no cache; ON_CHANGE delivers an initial
// sync then changes only, so LLDP needs no aging. The two differences are the
// 2 s floor and zero suppression: the forwarding engine sends a zero-valued
// counter once and then only non-zero ones, so a port that never carried a byte
// is silent by design and per-interface staleness would misread it as a fault.
type junos struct{}

func (junos) Name() string                          { return "juniper-junos" }
func (junos) Streams(o Options) []gnmi.Stream       { return buildStreams(junosStreams, o) }
func (junos) SupportsDomain(d semantic.Domain) bool { _, ok := junosStreams[d]; return ok }
func (junos) DefaultDomains() []semantic.Domain     { return defaultDomains(junosStreams) }
func (junos) Capacity(s string) (uint64, bool)      { return capacity(s) }
func (junos) LLDPAging() bool                       { return false }
func (junos) PerInterfaceStaleness() bool           { return false }
func (junos) NoPortCounters() bool                  { return false }
func (junos) CounterMaxGap() time.Duration          { return 0 }

// counterLeaves are the 16 verified leaves the normalizer maps under
// state/counters on Junos Evolved, avoiding the container's per-queue flood
// and excluding rejected state/counters/{in,out}-pause-pkts and in-unknown-proto-pkts.
var counterLeaves = []*gnmipb.Path{
	path("interfaces", "interface", "state", "counters", "in-octets"),
	path("interfaces", "interface", "state", "counters", "out-octets"),
	path("interfaces", "interface", "state", "counters", "in-pkts"),
	path("interfaces", "interface", "state", "counters", "out-pkts"),
	path("interfaces", "interface", "state", "counters", "in-errors"),
	path("interfaces", "interface", "state", "counters", "out-errors"),
	path("interfaces", "interface", "state", "counters", "in-discards"),
	path("interfaces", "interface", "state", "counters", "out-discards"),
	path("interfaces", "interface", "state", "counters", "carrier-transitions"),
	path("interfaces", "interface", "state", "counters", "in-fcs-errors"),
	path("interfaces", "interface", "state", "counters", "in-unicast-pkts"),
	path("interfaces", "interface", "state", "counters", "out-unicast-pkts"),
	path("interfaces", "interface", "state", "counters", "in-multicast-pkts"),
	path("interfaces", "interface", "state", "counters", "out-multicast-pkts"),
	path("interfaces", "interface", "state", "counters", "in-broadcast-pkts"),
	path("interfaces", "interface", "state", "counters", "out-broadcast-pkts"),
}

var junosEvoStreams = map[semantic.Domain]domainSpec{
	semantic.DomainInterface: {defaultOn: true, build: func(every time.Duration) gnmi.Stream {
		every = max(every, junosMinSample)
		subs := make([]*gnmipb.Subscription, 0, len(counterLeaves)+11)
		for _, p := range counterLeaves {
			subs = append(subs, sample(p, every))
		}
		subs = append(subs, ethPauseSubs(every)...)
		subs = append(subs, onChange(operStatus), onChange(adminStatus), onChange(portSpeed))
		subs = append(subs, metadata()...)
		subs = append(subs, lagSubs(true, sample(lacpInterfaces, 30*time.Second))...)
		return gnmi.Stream{Name: string(semantic.DomainInterface), Subscriptions: subs}
	}},
	semantic.DomainLLDP:       {defaultOn: true, build: fixedStream(lldpOnChange)},
	semantic.DomainOptics:     {defaultOn: true, build: opticsJunos},
	semantic.DomainISIS:       {defaultOn: true, build: fixedStream(isis)},
	semantic.DomainLSDB:       {defaultOn: false, build: fixedStream(lsdb)},
	semantic.DomainBGP:        {defaultOn: false, build: bgpJunos},
	semantic.DomainSystem:     {defaultOn: true, build: func(every time.Duration) gnmi.Stream { return system(clampJunos(every, 60*time.Second)) }},
	semantic.DomainHardware:   {defaultOn: true, build: func(every time.Duration) gnmi.Stream { return hardware(clampJunos(every, 30*time.Second)) }},
	semantic.DomainBFD:        {defaultOn: true, build: fixedStream(bfd)},
	semantic.DomainOSPF:       {defaultOn: false, build: fixedStream(ospf)},
	semantic.DomainAlarms:     {defaultOn: true, build: fixedStream(alarms)},
	semantic.DomainResources:  {defaultOn: true, build: resourcesJunos},
	semantic.DomainNTP:        {defaultOn: true, build: ntpJunos},
	semantic.DomainQoS:        {defaultOn: false, build: qosJunosEvo},
	semantic.DomainPipeline:   {defaultOn: false, build: pipelineJunosEvo},
	semantic.DomainForwarding: {defaultOn: false, build: forwardingJunos},
}

// junosEvo is junos with one measured difference
// (PTX10001-36MR, Junos Evolved 24.4R2-S4.11): under Evolved the counters container also carries per-queue
// statistics (82 % of the stream, discarded by the collector), while the nine
// counter leaves subscribed individually deliver exactly themselves. The MX204
// answers the leaf form with the container plus extra leaves, so the container
// stays right there. Everything else (floor, zero suppression, ON_CHANGE, the
// FPC/PIC/PORT triple) measured the same.
type junosEvo struct{ junos }

func (junosEvo) Name() string                          { return "juniper-junos-evo" }
func (junosEvo) Streams(o Options) []gnmi.Stream       { return buildStreams(junosEvoStreams, o) }
func (junosEvo) SupportsDomain(d semantic.Domain) bool { _, ok := junosEvoStreams[d]; return ok }
func (junosEvo) DefaultDomains() []semantic.Domain     { return defaultDomains(junosEvoStreams) }

// junosACX is junos on the ACX5448 (23.4R2-S8.7): the forwarding engine exports
// no port counters and no optics, and 23.4 silently ignores leaf paths, so status,
// speed and metadata come from two ON_CHANGE containers. The counters container
// stays: the routing-engine interfaces (em0, lo0, ...) answer it every sample,
// which keeps the interface domain's arrival timer fed.
type junosACX struct{ junos }

var (
	ifState  = path("interfaces", "interface", "state")
	ethState = path("interfaces", "interface", "ethernet", "state")
)

var junosACXStreams = map[semantic.Domain]domainSpec{
	semantic.DomainInterface: {defaultOn: true, build: func(every time.Duration) gnmi.Stream {
		return gnmi.Stream{Name: string(semantic.DomainInterface), Subscriptions: append([]*gnmipb.Subscription{
			sample(counters, max(every, junosMinSample)),
			onChange(ifState),
			onChange(ethState),
		}, lagSubs(false, sample(lacpInterfaces, 30*time.Second))...)}
	}},
	semantic.DomainLLDP:       {defaultOn: true, build: fixedStream(lldpOnChange)},
	semantic.DomainISIS:       {defaultOn: true, build: fixedStream(isis)},
	semantic.DomainSystem:     {defaultOn: true, build: systemContainer},
	semantic.DomainResources:  {defaultOn: true, build: resourcesJunosACX},
	semantic.DomainNTP:        {defaultOn: true, build: ntpJunos},
	semantic.DomainForwarding: {defaultOn: false, build: forwardingJunos},
}

func (junosACX) Name() string                          { return "juniper-junos-acx" }
func (junosACX) Streams(o Options) []gnmi.Stream       { return buildStreams(junosACXStreams, o) }
func (junosACX) SupportsDomain(d semantic.Domain) bool { _, ok := junosACXStreams[d]; return ok }
func (junosACX) DefaultDomains() []semantic.Domain     { return defaultDomains(junosACXStreams) }
func (junosACX) NoPortCounters() bool                  { return true }
func (junosACX) TransceiverPort(string) (string, bool) { return "", false }

// isJunosPseudoInterface matches the internal pseudo devices Junos exports
// under /interfaces/interface without regex overhead: an MX204
// sent cbp0, demux0, dsc, esi, fti0-7, gre, ipip, irb, jsrv, lc-0/0/0, lsi,
// mif, mtun, pfe-0/0/0, pfh-0/0/0, pimd, pime, pip0, pp0, rbeb, tap and vtep;
// a PTX10001 (Evolved) the same set plus .dlb0-5, .rlb0-5 and .local.
// Physical ports, aggregates, lo0, fxp0, em* and re0:mgmt-0 stay.
func isJunosPseudoInterface(name string) bool {
	if len(name) == 0 {
		return false
	}
	if name[0] == '.' {
		return true
	}
	// (lc|pfe|pfh)-\d+/\d+/\d+$
	if len(name) >= 8 {
		var rest string
		switch {
		case len(name) > 3 && name[0] == 'l' && name[1] == 'c' && name[2] == '-':
			rest = name[3:]
		case len(name) > 4 && name[0] == 'p' && name[1] == 'f' && (name[2] == 'e' || name[2] == 'h') && name[3] == '-':
			rest = name[4:]
		}
		if rest != "" {
			return matchTripleDigits(rest)
		}
	}
	// (cbp|demux|dsc|esi|fti|gre|ipip|irb|jsrv|lsi|mif|mtun|pimd|pime|pip|pp|rbeb|tap|vtep)\d*$
	end := len(name)
	for end > 0 && name[end-1] >= '0' && name[end-1] <= '9' {
		end--
	}
	switch name[:end] {
	case "cbp", "demux", "dsc", "esi", "fti", "gre", "ipip", "irb", "jsrv",
		"lsi", "mif", "mtun", "pimd", "pime", "pip", "pp", "rbeb", "tap", "vtep":
		return true
	}
	return false
}

func matchTripleDigits(s string) bool {
	slashes := 0
	digits := 0
	for i := range len(s) {
		c := s[i]
		if c >= '0' && c <= '9' {
			digits++
			continue
		}
		if c == '/' && digits > 0 && slashes < 2 {
			slashes++
			digits = 0
			continue
		}
		return false
	}
	return slashes == 2 && digits > 0
}

func (junos) PseudoInterface(name string) bool { return isJunosPseudoInterface(name) }

// xcvrRE reads the FPC/PIC/PORT triple out of a Junos transceiver component
// name: FPC0:PIC0:PORT1:Xcvr0, with or without a CHASSIS0: prefix, and the bare
// FPC0:PIC0:PORT1 in case the transceiver container hangs off the port itself.
// On the MX204 the triple is the interface's a/b/c; the state/transceiver
// leafref, which would make this unnecessary, reports PORT0 for every port
// there.
var xcvrRE = regexp.MustCompile(`(?:^|:)FPC(\d+):PIC(\d+):PORT(\d+)(?::Xcvr\d+)?$`)

func (junos) TransceiverPort(component string) (string, bool) {
	m := xcvrRE.FindStringSubmatch(component)
	if m == nil {
		return "", false
	}
	return m[1] + "/" + m[2] + "/" + m[3], true
}
