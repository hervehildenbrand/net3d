// Package state is the in-memory current-state engine: it applies normalized
// observations, derives rates and utilization, tracks telemetry health per
// device and domain, runs the LLDP neighbor lifecycle, and emits change events.
package state

import (
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

// TelemetryState says whether NetStateX is currently receiving data for an entity.
type TelemetryState string

const (
	Unknown TelemetryState = "UNKNOWN" // never received valid data
	Live    TelemetryState = "LIVE"    // updates arriving within tolerance
	Stale   TelemetryState = "STALE"   // data was received before but stopped
)

// RateState says whether derived rates on an interface are trustworthy.
type RateState string

const (
	RateInitializing RateState = "INITIALIZING" // waiting for a second sample
	RateOK           RateState = "OK"
	RateStale        RateState = "STALE"
	// RateUnsupported: the platform exports no counters for this port (ACX5448),
	// so its rates and utilization stay null while it is monitored.
	RateUnsupported RateState = "UNSUPPORTED"
)

// NeighborState is the LLDP lifecycle state.
type NeighborState string

const (
	Present NeighborState = "PRESENT"
	Removed NeighborState = "REMOVED"
)

// LAG holds aggregate-bundle state on a LAG interface (Port-Channel, ae, Bundle-Ether).
type LAG struct {
	Type          string
	SpeedBps      *uint64
	MinLinks      *uint64
	Members       []string
	ActiveMembers int
	Degraded      bool
}

// LACPState holds per-member LACP protocol state on a physical bundle member.
type LACPState struct {
	Bundle                 string
	SyncState              string
	Activity               string
	Collecting             *bool
	Distributing           *bool
	LACPErrors             *uint64
	LACPRxErrors           *uint64
	LACPTxErrors           *uint64
	ActorSyncTransitions   *uint64
	PartnerSyncTransitions *uint64
	Selected               *bool
	Timeout                string
}

// InterfaceState is the canonical, vendor-neutral view of one interface.
// Pointer fields are nil when the value is unknown (never zero for unknown).
type InterfaceState struct {
	Device     string
	Name       string
	OperState  string
	AdminState string

	Description string  // "" when the device reports none
	MTU         *uint64 // nil when not reported; EOS 4.34.0F reports 0 on every port
	Type        string  // IANA interface type, module prefix stripped (ethernetCsmacd)
	// CarrierTransitions is the device's cumulative link up/down count.
	CarrierTransitions *uint64

	AggregateID string
	LAG         *LAG
	LACP        *LACPState

	CapacityBps *uint64

	RxOctets, TxOctets               *uint64
	RxPkts, TxPkts                   *uint64
	RxErrors, TxErrors               *uint64
	RxDiscards, TxDiscards           *uint64
	RxFCSErrors                      *uint64
	RxUnicastPkts, TxUnicastPkts     *uint64
	RxMulticastPkts, TxMulticastPkts *uint64
	RxBroadcastPkts, TxBroadcastPkts *uint64
	RxPausePkts, TxPausePkts         *uint64

	RxBps, TxBps                   *float64
	RxPps, TxPps                   *float64
	RxErrorsRate, TxErrorsRate     *float64
	RxDiscardsRate, TxDiscardsRate *float64
	RxFCSErrorsRate                *float64
	RxUnicastPps, TxUnicastPps     *float64
	RxMulticastPps, TxMulticastPps *float64
	RxBroadcastPps, TxBroadcastPps *float64
	RxPausePps, TxPausePps         *float64
	RxUtilization, TxUtilization   *float64

	RateState      RateState
	TelemetryState TelemetryState
	LastUpdate     time.Time // collector receive time of the latest observation
	DeviceTS       time.Time // device timestamp of the latest observation
}

// LLDPNeighbor is the canonical view of one neighbor on one local interface.
type LLDPNeighbor struct {
	Device         string
	LocalInterface string
	NeighborID     string // chassis_id + "|" + port_id

	ChassisID     string
	ChassisIDType string
	PortID        string
	PortIDType    string

	RemoteSystemName        string
	RemoteSystemDescription string
	RemotePortDescription   string
	ManagementAddresses     []string
	ManagementAddressType   string
	// Unstable is true while the descriptive attributes above keep flipping
	// between two sets (two LLDP agents sharing one identity); they are held.
	Unstable bool

	NeighborState  NeighborState
	TelemetryState TelemetryState
	FirstSeen      time.Time
	LastSeen       time.Time
}

// OpticThresholds holds device-reported transceiver EEPROM DOM power thresholds (dBm).
// Nil fields mean not reported by the transceiver or platform.
type OpticThresholds struct {
	RxHighAlarmDBm *float64
	RxHighWarnDBm  *float64
	RxLowWarnDBm   *float64
	RxLowAlarmDBm  *float64
	TxHighAlarmDBm *float64
	TxHighWarnDBm  *float64
	TxLowWarnDBm   *float64
	TxLowAlarmDBm  *float64
}

// OpticChannel is one physical lane of a transceiver. Nil means not reported.
type OpticChannel struct {
	Index                          int
	RxPowerDBm, TxPowerDBm, BiasMA *float64
	RxLOS, TxFault, RxCDRLOL       *bool
	RxLowAlarm, RxLowWarn          *bool
	RxHighAlarm, RxHighWarn        *bool
	TxLowAlarm, TxLowWarn          *bool
	TxHighAlarm, TxHighWarn        *bool
	FECCorrectedBits               *uint64
	FECUncorrectableBlocks         *uint64
}

// Optic is the transceiver in one port. Interface is the name it is reported
// under: the component name on EOS, where the two coincide; on platforms that
// name components by port (Junos FPC:PIC:PORT:Xcvr, IOS XR Optics<a/b/c/d>),
// the one known interface owning that port, else the component name. Only
// present modules are stored.
type Optic struct {
	Device, Interface string
	// Component is the name the device reports the module under. Interface
	// is resolved from it on every read and can change once the port's
	// interface is learned; Component does not. Internal: no DTO carries it.
	Component              string
	Present                bool
	FormFactor             string
	Vendor                 string
	VendorPart             string
	SerialNo               string
	PMD                    string
	TemperatureC           *float64
	SupplyVoltageV         *float64
	FECMode                string
	FECStatus              string
	FECCorrectedBits       *uint64
	FECUncorrectableBlocks *uint64
	FaultCondition         *bool
	Thresholds             *OpticThresholds
	Channels               []OpticChannel // sorted by Index; a copy on every read
	TelemetryState         TelemetryState
	LastUpdate             time.Time
}

// ISISAdjacency is one IS-IS adjacency, keyed by (Interface, Level, SystemID):
// one neighbour can hold adjacencies on several interfaces. Pointer fields are
// nil when unknown.
type ISISAdjacency struct {
	Device, Interface, SystemID string
	Level                       int
	State, Type                 string  // device values; State "REMOVED" after a delete or a resync miss
	NeighborIPv4, NeighborIPv6  *string // Junos sends "" for IPv6, read as unknown
	NeighborHostname            *string // from any LSDB source; nil when none names the system-id
	AreaAddresses               []string
	UpSince                     *time.Time
	TelemetryState              TelemetryState
	LastUpdate                  time.Time
}

// LabelBlock is one SRGB block.
type LabelBlock struct{ Base, Range uint64 }

// PrefixSID is one prefix-SID; Label is nil when it cannot be derived.
type PrefixSID struct {
	Prefix    string
	Index     uint64 // the SID value: an index, or a label when Flags has VALUE
	Label     *uint64
	Flags     []string
	Algorithm uint64
}

// AdjSID is one adjacency SID; Label is nil unless Flags has VALUE.
type AdjSID struct {
	Value  uint64
	Label  *uint64
	Flags  []string
	Weight uint64
}

// ISISNode is one IS-IS router at one level, merged from its LSP fragments.
type ISISNode struct {
	Level                        int
	SystemID, Hostname, RouterID string // Hostname "" = unknown
	SRGB                         []LabelBlock
	SRFlags, SRAlgorithms        []string
	PrefixSIDs                   []PrefixSID
	Sources                      []string // the LSDB sources holding any of its fragments
	LastUpdate                   time.Time
}

// ISISLinkEnd is one end of an IS-IS link and what that end advertises.
type ISISLinkEnd struct {
	SystemID, Hostname           string
	Metric                       *uint64 // nil: this end does not advertise the link
	Addresses, NeighborAddresses []string
	AdjSIDs                      []AdjSID
}

// ISISLink is one undirected link, A.SystemID < B.SystemID. TwoWay means both
// ends advertise it.
type ISISLink struct {
	Level  int
	A, B   ISISLinkEnd
	TwoWay bool
}

// TopologySource is one device whose LSDB the topology is read from.
type TopologySource struct {
	Device         string
	TelemetryState TelemetryState
	SyncedAt       time.Time
}

// Topology is the IS-IS topology joined across the LSDB sources.
type Topology struct {
	Sources []TopologySource
	Nodes   []ISISNode
	Links   []ISISLink
}

// BGPPrefixes holds per-AFI/SAFI prefix counts. Nil means not reported.
type BGPPrefixes struct {
	Received  *uint64
	Accepted  *uint64
	Installed *uint64
	Sent      *uint64
	Active    *bool
}

// BGPNeighbor is one BGP neighbor inside one network-instance on one device.
type BGPNeighbor struct {
	Device                               string
	NetworkInstance                      string
	NeighborAddress                      string
	PeerAS                               *uint64
	LocalAS                              *uint64
	PeerType                             string
	PeerGroup                            string
	Description                          string
	SessionState                         string
	LastEstablished                      *time.Time
	EstablishedTransitions               *uint64
	UpdatesReceived                      *uint64
	UpdatesSent                          *uint64
	NotificationsReceived                *uint64
	NotificationsSent                    *uint64
	LastNotificationErrorCodeReceived    string
	LastNotificationErrorSubcodeReceived string
	LastNotificationTimeReceived         *time.Time
	LastNotificationErrorCodeSent        string
	LastNotificationErrorSubcodeSent     string
	LastNotificationTimeSent             *time.Time
	QueueInput                           *uint64
	QueueOutput                          *uint64
	NegotiatedHoldTime                   *float64
	AFISAFIs                             map[string]BGPPrefixes
	TelemetryState                       TelemetryState
	LastUpdate                           time.Time
}

// BGPPeerGroup is one BGP peer-group inside one network-instance on one device.
// Interfaces carries the sorted base interface names belonging to NetworkInstance.
type BGPPeerGroup struct {
	Device          string
	NetworkInstance string
	PeerGroup       string
	PeerType        string
	PeerAS          *uint64
	AFISAFIs        map[string]BGPPrefixes
	Interfaces      []string
	TelemetryState  TelemetryState
	LastUpdate      time.Time
}

// BGPDeviceSummary holds per-device aggregated BGP neighbor counts and sums
// without cloning individual neighbor records or AFI/SAFI maps.
type BGPDeviceSummary struct {
	Device                string
	TelemetryState        TelemetryState
	PeerCount             int
	EstablishedCount      int
	DownCount             int
	PrefixesReceived      *uint64
	PrefixesAccepted      *uint64
	PrefixesInstalled     *uint64
	PrefixesSent          *uint64
	NotificationsReceived *uint64
	NotificationsSent     *uint64
	QueueInput            *uint64
	QueueOutput           *uint64
	LastUpdate            time.Time
}

// DomainHealth is telemetry health of one semantic domain on one device.
type DomainHealth struct {
	TelemetryState TelemetryState
	Connected      bool
	LastReceive    time.Time
	LastError      string
	Synced         bool // from the stream's sync until its next disconnect
	// Delay is how late the freshest counter sample of the last tick arrived,
	// against the smallest lateness since the stream connected. Nil while unknown;
	// only the interface domain measures it.
	Delay *time.Duration
}

// LocalLLDP is the device's own LLDP identity, what its neighbours see.
type LocalLLDP struct {
	ChassisID     string
	ChassisIDType string
	SystemName    string
}

// Facts holds live device identity learned from /system/state and the CHASSIS
// component under /components/component/state.
type Facts struct {
	Hostname         string
	SoftwareVersion  string
	BootTime         *time.Time
	LastConfigChange *time.Time
	ClockSkewSeconds *float64
	Vendor           string
	Model            string
	SerialNo         string
	HardwareVersion  string
	Description      string
	LastRebootReason string
	LastRebootTime   *time.Time
}

// DeviceState is the per-device summary.
type DeviceState struct {
	Name     string
	Platform string
	Address  string
	LLDP     LocalLLDP
	Facts    *Facts
	Domains  map[semantic.Domain]DomainHealth
}

// LinkEnd is one side of an LLDP adjacency. Device and Interface are empty
// when that side is not a monitored device or its interface is unresolved.
type LinkEnd struct {
	Device, Interface, ChassisID, PortID, SystemName string
}

// Link is one adjacency as device A sees it. Confirmed means B is monitored
// and sees A back on B.Interface.
type Link struct {
	A, B      LinkEnd
	State     NeighborState
	Confirmed bool
	LastSeen  time.Time
}

// BFDSession is one BFD peer session on one interface, keyed by (Interface, LocalDiscriminator).
type BFDSession struct {
	Device               string
	Interface            string
	LocalDiscriminator   string
	LocalAddress         string
	RemoteAddress        string
	SessionState         string // UP, DOWN, INIT, ADMIN_DOWN, REMOVED
	RemoteSessionState   string
	LocalDiagnosticCode  string
	RemoteDiagnosticCode string
	FailureTransitions   *uint64
	LastFailureTime      *time.Time
	SubscribedProtocols  []string
	RemoteMinRxInterval  *uint64
	DesiredMinTxInterval *uint64
	DetectionMultiplier  *uint64
	TelemetryState       TelemetryState
	LastUpdate           time.Time
}

// OSPFAdjacency is one OSPFv2 neighbor adjacency, keyed by (NetworkInstance, Interface, Area, NeighborRouterID).
type OSPFAdjacency struct {
	Device                    string
	NetworkInstance           string
	Interface                 string
	Area                      string
	NeighborRouterID          string
	RemoteAddress             string
	DesignatedRouter          string
	BackupDesignatedRouter    string
	State                     string // FULL, TWO_WAY, INIT, DOWN, ..., REMOVED
	Priority                  *uint64
	StateChanges              *uint64
	DeadTime                  *uint64
	RetransmissionQueueLength *uint64
	UpSince                   *time.Time
	TelemetryState            TelemetryState
	LastUpdate                time.Time
}

// PSUState is one power supply unit's live telemetry.
type PSUState struct {
	Name             string
	OperStatus       string
	Empty            *bool
	Enabled          *bool
	EquipmentFailure *bool
	CapacityW        *float64
	InputPowerW      *float64
	OutputPowerW     *float64
	UsedPowerW       *float64
	InputVoltageV    *float64
	OutputVoltageV   *float64
	InputCurrentA    *float64
	OutputCurrentA   *float64
	Fault            bool
	LastUpdate       time.Time
}

// FanState is one chassis or PSU fan's live telemetry.
type FanState struct {
	Name             string
	OperStatus       string
	Empty            *bool
	EquipmentFailure *bool
	SpeedRPM         *uint64
	Fault            bool
	LastUpdate       time.Time
}

// TempSensorState is one chassis or board temperature sensor reading.
type TempSensorState struct {
	Name            string
	Description     string
	InstantC        float64
	AvgC            *float64
	MaxC            *float64
	Alarm           *bool
	AlarmThresholdC *float64
	LowAlarmC       *float64
	LowWarnC        *float64
	HighWarnC       *float64
	HighAlarmC      *float64
	HighShutdownC   *float64
	LastUpdate      time.Time
}

// HardwareModuleState holds non-environmental telemetry (memory, firmware,
// HA redundancy/switchover, reboot, and equipment mismatch) for chassis,
// controller cards, linecards, fabric modules, CPUs, or components reporting
// non-zero memory or HA state.
type HardwareModuleState struct {
	Name                 string
	Type                 string
	OperStatus           string
	Empty                *bool
	EquipmentFailure     *bool
	EquipmentMismatch    *bool
	FirmwareVersion      string
	RedundantRole        string
	SwitchoverReady      *bool
	LastSwitchoverTime   *time.Time
	LastSwitchoverReason string
	LastRebootTime       *time.Time
	LastRebootReason     string
	MemoryAvailableBytes *uint64
	MemoryUtilizedBytes  *uint64
	LastUpdate           time.Time
}

// DeviceHardware is one device's rolled-up PSU power, fan health, thermal, and module telemetry.
type DeviceHardware struct {
	Device         string
	TotalPowerW    *float64
	PowerCapacityW *float64
	MaxTempC       *float64
	TempAlarmCount int
	PSUFaultCount  int
	FanFaultCount  int
	PSUs           []PSUState
	Fans           []FanState
	TempSensors    []TempSensorState
	Modules        []HardwareModuleState
	TelemetryState TelemetryState
	LastUpdate     time.Time
}

// CPUCoreState holds OpenConfig /system/cpus/cpu[index=X]/state utilization buckets (0..100%).
type CPUCoreState struct {
	Index string

	TotalInstant   *float64
	TotalAvg       *float64
	TotalMin       *float64
	TotalMax       *float64
	UserInstant    *float64
	UserAvg        *float64
	UserMin        *float64
	UserMax        *float64
	KernelInstant  *float64
	KernelAvg      *float64
	KernelMin      *float64
	KernelMax      *float64
	IdleInstant    *float64
	IdleAvg        *float64
	IdleMin        *float64
	IdleMax        *float64
	WaitInstant    *float64
	WaitAvg        *float64
	WaitMin        *float64
	WaitMax        *float64
	NiceInstant    *float64
	NiceAvg        *float64
	NiceMin        *float64
	NiceMax        *float64
	SoftIRQInstant *float64
	SoftIRQAvg     *float64
	SoftIRQMin     *float64
	SoftIRQMax     *float64
	HardIRQInstant *float64
	HardIRQAvg     *float64
	HardIRQMin     *float64
	HardIRQMax     *float64

	LastUpdate time.Time
}

// ComponentCPUState holds OpenConfig /components/component[name=X]/cpu/utilization/state readings (0..100%).
type ComponentCPUState struct {
	Name       string
	InstantPct *float64
	AvgPct     *float64
	MinPct     *float64
	MaxPct     *float64
	LastUpdate time.Time
}

// MemoryState holds rolled-up device memory telemetry. Nil fields mean unknown/unreported.
type MemoryState struct {
	TotalBytes     *uint64
	ReservedBytes  *uint64
	UsedBytes      *uint64
	FreeBytes      *uint64
	UtilizationPct *float64
}

// NodeMemoryState holds per-node IOS-XR native memory summary readings.
type NodeMemoryState struct {
	Node           string
	TotalBytes     *uint64
	FreeBytes      *uint64
	FreeAppBytes   *uint64
	ReservedBytes  *uint64
	UsedBytes      *uint64
	UtilizationPct *float64
	LastUpdate     time.Time
}

// DeviceResources is one device's rolled-up CPU and memory telemetry.
type DeviceResources struct {
	Device         string
	CPUTotalPct    *float64
	CPUCores       []CPUCoreState
	ComponentCPUs  []ComponentCPUState
	Memory         MemoryState
	NodeMemory     []NodeMemoryState
	TelemetryState TelemetryState
	LastUpdate     time.Time
}

// NTPServerState holds telemetry for one configured or active NTP server/peer.
type NTPServerState struct {
	Address               string
	Port                  *uint64
	Version               *uint64
	AssociationType       string
	Iburst                *bool
	Prefer                *bool
	NetworkInstance       string
	Stratum               *uint64
	PollInterval          *uint64
	RootDelaySeconds      *float64
	RootDispersionSeconds *float64
	OffsetSeconds         *float64
	IsSysPeer             *bool
	Reachability          *uint64
	PeerStatus            string
	Reachable             *bool
	LastUpdate            time.Time
}

// DeviceNTP is one device's rolled-up NTP synchronization status and server/peer table.
type DeviceNTP struct {
	Device                string
	Enabled               *bool
	AuthEnabled           *bool
	AuthMismatch          *uint64
	Synchronized          *bool
	SystemPeer            string
	Stratum               *uint64
	OffsetSeconds         *float64
	RootDelaySeconds      *float64
	RootDispersionSeconds *float64
	ActiveNode            string
	Servers               []NTPServerState
	TelemetryState        TelemetryState
	LastUpdate            time.Time
}

// QoSQueue holds per-interface, per-queue output counters, derived drop/ECN rates, and buffer depth.
type QoSQueue struct {
	Interface       string
	Queue           string
	TransmitPkts    *uint64
	TransmitOctets  *uint64
	DroppedPkts     *uint64
	DroppedOctets   *uint64
	WREDDroppedPkts *uint64
	ECNMarkedPkts   *uint64
	MaxLenBytes     *uint64
	AvgLenBytes     *uint64
	DroppedPps      *float64
	DroppedBps      *float64
	WREDDroppedPps  *float64
	ECNMarkedPps    *float64
	LastUpdate      time.Time
}

// QoSPFC holds per-interface, per-priority PFC pause counters, rates, and watchdog transitions.
type QoSPFC struct {
	Interface        string
	Priority         string
	RxPausePkts      *uint64
	TxPausePkts      *uint64
	RxPausePps       *float64
	TxPausePps       *float64
	WatchdogDetected *uint64
	WatchdogRestored *uint64
	LastUpdate       time.Time
}

// DeviceQoS is one device's rolled-up QoS output queue and PFC telemetry.
type DeviceQoS struct {
	Device              string
	Queues              []QoSQueue
	PFC                 []QoSPFC
	TotalDroppedPkts    *uint64
	TotalDroppedPps     *float64
	QueuesTotal         int
	QueuesWithDrops     int
	InterfacesWithDrops int
	TelemetryState      TelemetryState
	LastUpdate          time.Time
}

// PipelineCounter holds one allowlisted ASIC/NPU counter and its derived rate.
type PipelineCounter struct {
	Reason     string
	Count      *uint64
	RatePerSec *float64
	LastUpdate time.Time
}

// PipelineResource holds one allowlisted ASIC/NPU table or memory pool utilization entry.
type PipelineResource struct {
	Resource       string
	Used           *uint64
	Max            *uint64
	UtilizationPct *float64
	LastUpdate     time.Time
}

// PipelineComponent holds pipeline counters and resource tables for one ASIC/NPU.
type PipelineComponent struct {
	Component    string
	Drops        []PipelineCounter
	Errors       []PipelineCounter
	ControlPlane []PipelineCounter
	Fabric       []PipelineCounter
	Resources    []PipelineResource
	LastUpdate   time.Time
}

// DevicePipeline is one device's rolled-up ASIC/NPU pipeline telemetry.
type DevicePipeline struct {
	Device                    string
	Components                []PipelineComponent
	TotalDropRate             *float64
	TotalErrorRate            *float64
	MaxResourceUtilizationPct *float64
	TelemetryState            TelemetryState
	LastUpdate                time.Time
}

// NetworkInstanceForwarding holds one VRF/network-instance's forwarding summary and sync state.
type NetworkInstanceForwarding struct {
	Name               string
	Type               string
	Enabled            *bool
	RouteDistinguisher string
	Description        string
	AFTStateSynced     *bool
	IPv4UnicastEntries *uint64
	IPv6UnicastEntries *uint64
	MPLSEntries        *uint64
	NextHopEntries     *uint64
	NextHopGroups      *uint64
	MACEntries         *uint64
	FIBAnomalies       *uint64
	LastUpdate         time.Time
}

// DeviceForwarding is one device's rolled-up VRF inventory and AFT/FIB forwarding summary.
type DeviceForwarding struct {
	Device           string
	Instances        []NetworkInstanceForwarding
	VRFCount         int
	TotalIPv4Entries *uint64
	TotalIPv6Entries *uint64
	TotalMPLSEntries *uint64
	TotalNextHops    *uint64
	AllSynced        *bool
	FIBAnomalies     *uint64
	TelemetryState   TelemetryState
	LastUpdate       time.Time
}

// EVPNInstance holds one EVPN instance (EVI) configuration, operational state,
// and summary route/MAC/IP counts.
type EVPNInstance struct {
	Name               string
	VNI                *uint64
	VLAN               *uint64
	VRF                string
	RouteDistinguisher string
	ImportRTs          []string
	ExportRTs          []string
	OperState          string
	Type2Routes        *uint64
	Type3Routes        *uint64
	Type5Routes        *uint64
	MACCount           *uint64
	IPCount            *uint64
	LastUpdate         time.Time
}

// EVPNESI holds one EVPN Ethernet Segment (ESI) operational and DF state.
type EVPNESI struct {
	ESI                 string
	Interface           string
	OperState           string
	DesignatedForwarder *bool
	RedundancyMode      string
	LastUpdate          time.Time
}

// EVPNState is one device's rolled-up EVPN VXLAN, EVI, and ESI telemetry.
type EVPNState struct {
	Device         string
	TelemetryState TelemetryState
	VXLANEnabled   *bool
	EVICount       int
	L2VNICount     int
	L3VNICount     int
	ESICount       int
	ESIDownCount   int
	MACCount       *uint64
	IPCount        *uint64
	Type2Routes    *uint64
	Type3Routes    *uint64
	Type5Routes    *uint64
	Instances      []EVPNInstance
	ESIs           []EVPNESI
	LastUpdate     time.Time
}

// EVPNPromSummary is a compact read-only summary of one device's EVPN telemetry
// for Prometheus scrapes without copying/sorting Instances or RT slices.
type EVPNPromSummary struct {
	Device         string
	TelemetryState TelemetryState
	EVICount       int
	MACCount       *uint64
	Type2Routes    *uint64
	Type3Routes    *uint64
	Type5Routes    *uint64
	ESIs           []EVPNESI
	hasData        bool
}

// HasData reports whether the EVPN summary holds any active EVPN telemetry.
func (e EVPNPromSummary) HasData() bool {
	return e.hasData || e.EVICount > 0 || len(e.ESIs) > 0 ||
		e.MACCount != nil || e.Type2Routes != nil || e.Type3Routes != nil || e.Type5Routes != nil
}

// VXLANVNI holds one deduplicated L2 or L3 VNI mapping on a VXLAN tunnel interface.
type VXLANVNI struct {
	VNI            uint64
	Type           string // "l2" or "l3"
	VLAN           string
	VRF            string
	OperState      string
	FloodVTEPCount *uint64
	LastUpdate     time.Time
}

// VXLANTunnel holds operational state and VNI mappings for one VXLAN VTI (e.g. Vxlan1).
type VXLANTunnel struct {
	Interface       string
	OperState       string
	AdminState      string
	SourceInterface string
	SourceVTEP      string
	UDPPort         *uint64
	L2VNICount      int
	L3VNICount      int
	VNIDownCount    int
	VNIs            []VXLANVNI
	LastUpdate      time.Time
}

// VXLANState is one device's rolled-up VXLAN tunnel, VNI, and remote VTEP telemetry.
type VXLANState struct {
	Device          string
	TelemetryState  TelemetryState
	Interface       string
	OperState       string
	AdminState      string
	SourceInterface string
	SourceVTEP      string
	UDPPort         *uint64
	L2VNICount      int
	L3VNICount      int
	VNIDownCount    int
	RemoteVTEPCount int
	RemoteVTEPs     []string
	Tunnels         []VXLANTunnel
	VNIs            []VXLANVNI
	LastUpdate      time.Time
}

// VXLANPromTunnel holds one VXLAN VTI's interface name and operational state
// for Prometheus scrapes.
type VXLANPromTunnel struct {
	Interface string
	OperState string
}

// VXLANPromSummary is a compact read-only summary of one device's VXLAN telemetry
// for Prometheus scrapes without copying/sorting VNI or remote VTEP lists.
type VXLANPromSummary struct {
	Device          string
	TelemetryState  TelemetryState
	L2VNICount      int
	L3VNICount      int
	RemoteVTEPCount int
	Tunnels         []VXLANPromTunnel
	hasData         bool
}

// HasData reports whether the VXLAN summary holds any active VXLAN telemetry.
func (v VXLANPromSummary) HasData() bool {
	return v.hasData || len(v.Tunnels) > 0 || v.RemoteVTEPCount > 0 || v.L2VNICount > 0 || v.L3VNICount > 0
}

// Health summarises devices by their worst domain.
type Health struct {
	Total, Live, Stale, Unknown int
}

// EventKind is the type of a change event.
type EventKind string

// Alarm is one OpenConfig system alarm record keyed by Alarm.ID.
type Alarm struct {
	Device         string
	ID             string
	Resource       string
	Severity       string
	Text           string
	TypeID         string
	TimeCreated    *time.Time
	State          string // ACTIVE | CLEARED
	TelemetryState TelemetryState
	LastUpdate     time.Time
}

const (
	InterfaceUpdate  EventKind = "interface_update"
	LLDPUpdate       EventKind = "lldp_update"
	DeviceUpdate     EventKind = "device_update"
	OpticUpdate      EventKind = "optic_update"
	ISISUpdate       EventKind = "isis_update"
	BFDUpdate        EventKind = "bfd_update"
	HardwareUpdate   EventKind = "hardware_update"
	OSPFUpdate       EventKind = "ospf_update"
	AlarmUpdate      EventKind = "alarm_update"
	ResourcesUpdate  EventKind = "resources_update"
	NTPUpdate        EventKind = "ntp_update"
	QoSUpdate        EventKind = "qos_update"
	PipelineUpdate   EventKind = "pipeline_update"
	ForwardingUpdate EventKind = "forwarding_update"
	EVPNUpdate       EventKind = "evpn_update"
	VXLANUpdate      EventKind = "vxlan_update"
)

// Event is one change. Exactly one of Interface, Neighbor, Optic, Adjacency, BFDSession, OSPFAdjacency, Alarm, Hardware, Resources, NTP, QoS, Pipeline, Forwarding, EVPN, VXLAN, State is set.
type Event struct {
	Kind          EventKind
	Device        string
	At            time.Time
	Interface     *InterfaceState
	Neighbor      *LLDPNeighbor
	Optic         *Optic
	Adjacency     *ISISAdjacency
	BFDSession    *BFDSession
	OSPFAdjacency *OSPFAdjacency
	Alarm         *Alarm
	Hardware      *DeviceHardware
	Resources     *DeviceResources
	NTP           *DeviceNTP
	QoS           *DeviceQoS
	Pipeline      *DevicePipeline
	Forwarding    *DeviceForwarding
	EVPN          *EVPNState
	VXLAN         *VXLANState
	State         *DeviceState
	// Change is appeared|changed|disappeared for LLDP and IS-IS events. An
	// IS-IS "changed" is a new adjacency state; any other leaf is published
	// with no Change.
	Change string
	// Removed marks an interface or device that no longer exists.
	Removed bool
}

// Sink receives events. Publish must not block on slow consumers.
type Sink interface{ Publish(Event) }

// DomainSnapshotSink is optionally implemented by sinks that know whether any
// consumer (such as a live WebSocket subscriber) wants full per-device snapshots
// on routine counter ticks for high-cardinality domains. When false, those
// domain stores emit snapshots only on journal-tracked state transitions.
type DomainSnapshotSink interface {
	Sink
	WantsFullSnapshot(d semantic.Domain) bool
}

// DeviceDomainSnapshotSink extends DomainSnapshotSink with per-(device, domain)
// subscriber interest so a single WebSocket client watching one device does not
// force full-device snapshot builds on every other device in the fleet.
type DeviceDomainSnapshotSink interface {
	Sink
	WantsDeviceDomainSnapshot(device string, d semantic.Domain) bool
}

// Device describes a device to add to the store.
type Device struct {
	Name     string
	Platform string
	Address  string
	// Capacity converts a port-speed identity to bits per second.
	Capacity func(speed string) (uint64, bool)
	// PerInterfaceStaleness enables staleness of one interface while the device is live.
	PerInterfaceStaleness bool
	// NoPortCounters is true when the forwarding engine exports no port counters
	// (ACX5448): an interface that never carried one is UNSUPPORTED, not INITIALIZING.
	NoPortCounters bool
	// LLDPAging enables collector-side aging of neighbors (SAMPLE-mode platforms).
	LLDPAging bool
	// CounterMaxGap is non-zero for a device whose counters come from a cache slower
	// than the sample interval: repeated samples are not zero traffic, and a refresh
	// spanning up to this long is a normal reading rather than a telemetry gap.
	CounterMaxGap time.Duration
	// TransceiverPort reads the port a transceiver component sits in out of its
	// component name (Junos: FPC0:PIC0:PORT1:Xcvr0 -> 0/0/1, the a/b/c of et-0/0/1).
	// Nil on platforms whose component name is the interface name.
	TransceiverPort func(component string) (string, bool)
	// Domains are the device's stream names; nil means interface, lldp and optics.
	Domains []semantic.Domain
	// InterfaceInterval and LLDPInterval override Options.InterfaceInterval and
	// Options.LLDPInterval for this device when positive (per-domain sample_interval
	// overrides and platform clamping such as Junos's 2 s floor).
	InterfaceInterval time.Duration
	LLDPInterval      time.Duration
	BGPInterval       time.Duration
	NTPInterval       time.Duration
	QoSInterval       time.Duration
	PipelineInterval  time.Duration
	// MaxEntities caps per-device retained entities per domain (currently enforced on hardware and qos; 0/nil = unlimited).
	MaxEntities map[semantic.Domain]int
	// DropsOnlyStore skips retaining zero-drop QoS queues when true.
	DropsOnlyStore bool
	// StoreAllComponents retains unrendered hardware components (PORT, TRANSCEIVER, STORAGE, DOM/Fan sensor mirrors) when true.
	StoreAllComponents bool
}

// Options are the timing parameters.
type Options struct {
	StaleAfter           time.Duration
	InterfaceInterval    time.Duration
	LLDPInterval         time.Duration
	LLDPRemovedRetention time.Duration
	// LateAfter marks interface data stale once it arrives this late. 0 never
	// marks; the delay is measured either way.
	LateAfter time.Duration
}

// SinkFunc adapts a function to Sink (lets a hub be created after the store).
type SinkFunc func(Event)

// Publish calls f.
func (f SinkFunc) Publish(e Event) { f(e) }
