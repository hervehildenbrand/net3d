// Package api serves NetStateX's public interfaces: the versioned REST API, the
// WebSocket stream and the Prometheus endpoint. Wire types are defined here,
// deliberately separate from the internal state structs.
package api

import (
	"time"

	"github.com/hervehildenbrand/netstatex/internal/state"
)

// LagDTO is the v1 wire form of a LAG bundle's aggregation state.
type LagDTO struct {
	Type          *string  `json:"type"`
	SpeedBps      *uint64  `json:"speed_bps"`
	MinLinks      *uint64  `json:"min_links"`
	Members       []string `json:"members"`
	ActiveMembers int      `json:"active_members"`
	Degraded      bool     `json:"degraded"`
}

// LACPDTO is the v1 wire form of one physical member's LACP protocol state.
type LACPDTO struct {
	Bundle                 *string `json:"bundle"`
	SyncState              *string `json:"sync_state"`
	Activity               *string `json:"activity"`
	Collecting             *bool   `json:"collecting"`
	Distributing           *bool   `json:"distributing"`
	LACPErrors             *uint64 `json:"lacp_errors,omitempty"`
	LACPRxErrors           *uint64 `json:"lacp_rx_errors,omitempty"`
	LACPTxErrors           *uint64 `json:"lacp_tx_errors,omitempty"`
	ActorSyncTransitions   *uint64 `json:"actor_sync_transitions,omitempty"`
	PartnerSyncTransitions *uint64 `json:"partner_sync_transitions,omitempty"`
	Selected               *bool   `json:"selected,omitempty"`
	Timeout                *string `json:"timeout,omitempty"`
}

// InterfaceDTO is the v1 wire form of an interface. Null means unknown.
type InterfaceDTO struct {
	Device         string   `json:"device"`
	Interface      string   `json:"interface"`
	OperState      *string  `json:"oper_state"`
	AdminState     *string  `json:"admin_state"`
	Description    *string  `json:"description"`
	MTU            *uint64  `json:"mtu"`
	Type           *string  `json:"if_type"`
	AggregateID    *string  `json:"aggregate_id,omitempty"`
	LAG            *LagDTO  `json:"lag,omitempty"`
	LACP           *LACPDTO `json:"lacp,omitempty"`
	TelemetryState string   `json:"telemetry_state"`
	RateState      string   `json:"rate_state"`
	CapacityBps    *uint64  `json:"capacity_bps"`

	RxOctets           *uint64 `json:"rx_octets"`
	TxOctets           *uint64 `json:"tx_octets"`
	RxPackets          *uint64 `json:"rx_packets"`
	TxPackets          *uint64 `json:"tx_packets"`
	RxErrors           *uint64 `json:"rx_errors"`
	TxErrors           *uint64 `json:"tx_errors"`
	RxDiscards         *uint64 `json:"rx_discards"`
	TxDiscards         *uint64 `json:"tx_discards"`
	RxFCSErrors        *uint64 `json:"rx_fcs_errors"`
	RxUnicastPackets   *uint64 `json:"rx_unicast_packets"`
	TxUnicastPackets   *uint64 `json:"tx_unicast_packets"`
	RxMulticastPackets *uint64 `json:"rx_multicast_packets"`
	TxMulticastPackets *uint64 `json:"tx_multicast_packets"`
	RxBroadcastPackets *uint64 `json:"rx_broadcast_packets"`
	TxBroadcastPackets *uint64 `json:"tx_broadcast_packets"`
	RxPausePackets     *uint64 `json:"rx_pause_packets"`
	TxPausePackets     *uint64 `json:"tx_pause_packets"`
	CarrierTransitions *uint64 `json:"carrier_transitions"`

	RxBps           *float64 `json:"rx_bps"`
	TxBps           *float64 `json:"tx_bps"`
	RxUtilization   *float64 `json:"rx_utilization"`
	TxUtilization   *float64 `json:"tx_utilization"`
	RxPps           *float64 `json:"rx_pps"`
	TxPps           *float64 `json:"tx_pps"`
	RxErrorsRate    *float64 `json:"rx_errors_rate"`
	TxErrorsRate    *float64 `json:"tx_errors_rate"`
	RxDiscardsRate  *float64 `json:"rx_discards_rate"`
	TxDiscardsRate  *float64 `json:"tx_discards_rate"`
	RxFCSErrorsRate *float64 `json:"rx_fcs_errors_rate"`
	RxUnicastPps    *float64 `json:"rx_unicast_pps"`
	TxUnicastPps    *float64 `json:"tx_unicast_pps"`
	RxMulticastPps  *float64 `json:"rx_multicast_pps"`
	TxMulticastPps  *float64 `json:"tx_multicast_pps"`
	RxBroadcastPps  *float64 `json:"rx_broadcast_pps"`
	TxBroadcastPps  *float64 `json:"tx_broadcast_pps"`
	RxPausePps      *float64 `json:"rx_pause_pps"`
	TxPausePps      *float64 `json:"tx_pause_pps"`

	LastUpdate      time.Time  `json:"last_update"`
	DeviceTimestamp *time.Time `json:"device_timestamp"`
}

// ManagementAddressDTO is one LLDP management address.
type ManagementAddressDTO struct {
	Address string `json:"address"`
	Type    string `json:"type,omitempty"`
}

// LLDPNeighborDTO is the v1 wire form of a neighbor.
type LLDPNeighborDTO struct {
	Device                  string                 `json:"device"`
	LocalInterface          string                 `json:"local_interface"`
	NeighborID              string                 `json:"neighbor_id"`
	RemoteSystemName        *string                `json:"remote_system_name"`
	RemoteChassisID         string                 `json:"remote_chassis_id"`
	RemoteChassisIDType     string                 `json:"remote_chassis_id_type"`
	RemotePortID            string                 `json:"remote_port_id"`
	RemotePortIDType        string                 `json:"remote_port_id_type"`
	RemotePortDescription   *string                `json:"remote_port_description"`
	RemoteSystemDescription *string                `json:"remote_system_description"`
	ManagementAddresses     []ManagementAddressDTO `json:"management_addresses"`
	FirstSeen               time.Time              `json:"first_seen"`
	LastSeen                time.Time              `json:"last_seen"`
	NeighborState           string                 `json:"neighbor_state"`
	Unstable                bool                   `json:"unstable"`
	TelemetryState          string                 `json:"telemetry_state"`
}

// DomainDTO is telemetry health of one semantic domain.
type DomainDTO struct {
	State       string     `json:"state"`
	Connected   bool       `json:"connected"`
	Synced      bool       `json:"synced"` // initial sync done: the snapshot is complete, absence means gone
	LastReceive *time.Time `json:"last_receive"`
	LastError   *string    `json:"last_error"`
	// DelaySeconds is how late the domain's data arrives; only "interface" measures it.
	DelaySeconds *float64 `json:"delay_seconds,omitempty"`
}

// LocalLLDPDTO is a device's own LLDP identity.
type LocalLLDPDTO struct {
	ChassisID     *string `json:"chassis_id"`
	ChassisIDType *string `json:"chassis_id_type"`
	SystemName    *string `json:"system_name"`
}

// FactsDTO is the v1 wire form of live device system and chassis identity.
type FactsDTO struct {
	Hostname         *string    `json:"hostname"`
	SoftwareVersion  *string    `json:"software_version"`
	BootTime         *time.Time `json:"boot_time"`
	LastConfigChange *time.Time `json:"last_config_change,omitempty"`
	ClockSkewSeconds *float64   `json:"clock_skew_seconds,omitempty"`
	Vendor           *string    `json:"vendor"`
	Model            *string    `json:"model"`
	SerialNo         *string    `json:"serial_no"`
	HardwareVersion  *string    `json:"hardware_version"`
	Description      *string    `json:"description"`
	LastRebootReason *string    `json:"last_reboot_reason"`
	LastRebootTime   *time.Time `json:"last_reboot_time"`
}

// DeviceDTO is the v1 wire form of a device.
type DeviceDTO struct {
	Name      string               `json:"name"`
	Platform  string               `json:"platform"`
	Address   string               `json:"address"`
	LLDP      LocalLLDPDTO         `json:"lldp"`
	Facts     *FactsDTO            `json:"facts,omitempty"`
	Telemetry map[string]DomainDTO `json:"telemetry"`
}

// LinkEndDTO is one side of a link; device and interface are null when
// unresolved, chassis id while the device's own identity is unknown.
type LinkEndDTO struct {
	Device     *string `json:"device"`
	Interface  *string `json:"interface"`
	ChassisID  *string `json:"chassis_id"`
	PortID     string  `json:"port_id,omitempty"`
	SystemName *string `json:"system_name"`
}

// LinkDTO is the v1 wire form of an LLDP adjacency.
type LinkDTO struct {
	A         LinkEndDTO `json:"a"`
	B         LinkEndDTO `json:"b"`
	State     string     `json:"state"`
	Confirmed bool       `json:"confirmed"`
	LastSeen  time.Time  `json:"last_seen"`
}

// HealthDTO is the process health summary.
type HealthDTO struct {
	Status  string `json:"status"`
	Version string `json:"version"`
	Devices struct {
		Total   int `json:"total"`
		Live    int `json:"live"`
		Stale   int `json:"stale"`
		Unknown int `json:"unknown"`
	} `json:"devices"`
}

// ErrorDTO is the error envelope.
type ErrorDTO struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func optString(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func optTime(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	u := t.UTC()
	return &u
}

func lagDTO(l *state.LAG) *LagDTO {
	if l == nil {
		return nil
	}
	return &LagDTO{
		Type:          optString(l.Type),
		SpeedBps:      l.SpeedBps,
		MinLinks:      l.MinLinks,
		Members:       strs(l.Members),
		ActiveMembers: l.ActiveMembers,
		Degraded:      l.Degraded,
	}
}

func lacpDTO(l *state.LACPState) *LACPDTO {
	if l == nil {
		return nil
	}
	return &LACPDTO{
		Bundle:                 optString(l.Bundle),
		SyncState:              optString(l.SyncState),
		Activity:               optString(l.Activity),
		Collecting:             l.Collecting,
		Distributing:           l.Distributing,
		LACPErrors:             l.LACPErrors,
		LACPRxErrors:           l.LACPRxErrors,
		LACPTxErrors:           l.LACPTxErrors,
		ActorSyncTransitions:   l.ActorSyncTransitions,
		PartnerSyncTransitions: l.PartnerSyncTransitions,
		Selected:               l.Selected,
		Timeout:                optString(l.Timeout),
	}
}

func interfaceDTO(i state.InterfaceState) InterfaceDTO {
	return InterfaceDTO{
		Device: i.Device, Interface: i.Name, OperState: optString(i.OperState), AdminState: optString(i.AdminState),
		Description: optString(i.Description), MTU: i.MTU, Type: optString(i.Type),
		AggregateID: optString(i.AggregateID), LAG: lagDTO(i.LAG), LACP: lacpDTO(i.LACP),
		TelemetryState: string(i.TelemetryState), RateState: string(i.RateState), CapacityBps: i.CapacityBps,
		RxOctets: i.RxOctets, TxOctets: i.TxOctets, RxPackets: i.RxPkts, TxPackets: i.TxPkts,
		RxErrors: i.RxErrors, TxErrors: i.TxErrors, RxDiscards: i.RxDiscards, TxDiscards: i.TxDiscards,
		RxFCSErrors:      i.RxFCSErrors,
		RxUnicastPackets: i.RxUnicastPkts, TxUnicastPackets: i.TxUnicastPkts,
		RxMulticastPackets: i.RxMulticastPkts, TxMulticastPackets: i.TxMulticastPkts,
		RxBroadcastPackets: i.RxBroadcastPkts, TxBroadcastPackets: i.TxBroadcastPkts,
		RxPausePackets: i.RxPausePkts, TxPausePackets: i.TxPausePkts,
		CarrierTransitions: i.CarrierTransitions,
		RxBps:              i.RxBps, TxBps: i.TxBps, RxUtilization: i.RxUtilization, TxUtilization: i.TxUtilization,
		RxPps: i.RxPps, TxPps: i.TxPps, RxErrorsRate: i.RxErrorsRate, TxErrorsRate: i.TxErrorsRate,
		RxDiscardsRate: i.RxDiscardsRate, TxDiscardsRate: i.TxDiscardsRate,
		RxFCSErrorsRate: i.RxFCSErrorsRate,
		RxUnicastPps:    i.RxUnicastPps, TxUnicastPps: i.TxUnicastPps,
		RxMulticastPps: i.RxMulticastPps, TxMulticastPps: i.TxMulticastPps,
		RxBroadcastPps: i.RxBroadcastPps, TxBroadcastPps: i.TxBroadcastPps,
		RxPausePps: i.RxPausePps, TxPausePps: i.TxPausePps,
		LastUpdate: i.LastUpdate.UTC(), DeviceTimestamp: optTime(i.DeviceTS),
	}
}

// InterfaceDTOs renders store snapshots in the v1 wire form; the CLI's JSON output uses it so both agree.
func InterfaceDTOs(in []state.InterfaceState) []InterfaceDTO {
	out := make([]InterfaceDTO, 0, len(in))
	for _, i := range in {
		out = append(out, interfaceDTO(i))
	}
	return out
}

func neighborDTO(n state.LLDPNeighbor) LLDPNeighborDTO {
	addrs := make([]ManagementAddressDTO, 0, len(n.ManagementAddresses))
	for _, a := range n.ManagementAddresses {
		addrs = append(addrs, ManagementAddressDTO{Address: a, Type: n.ManagementAddressType})
	}
	return LLDPNeighborDTO{
		Device: n.Device, LocalInterface: n.LocalInterface, NeighborID: n.NeighborID,
		RemoteSystemName: optString(n.RemoteSystemName), RemoteChassisID: n.ChassisID, RemoteChassisIDType: n.ChassisIDType,
		RemotePortID: n.PortID, RemotePortIDType: n.PortIDType,
		RemotePortDescription: optString(n.RemotePortDescription), RemoteSystemDescription: optString(n.RemoteSystemDescription),
		ManagementAddresses: addrs, FirstSeen: n.FirstSeen.UTC(), LastSeen: n.LastSeen.UTC(),
		NeighborState: string(n.NeighborState), Unstable: n.Unstable, TelemetryState: string(n.TelemetryState),
	}
}

// NeighborDTOs renders store snapshots in the v1 wire form; the CLI's JSON output uses it so both agree.
func NeighborDTOs(in []state.LLDPNeighbor) []LLDPNeighborDTO {
	out := make([]LLDPNeighborDTO, 0, len(in))
	for _, n := range in {
		out = append(out, neighborDTO(n))
	}
	return out
}

// OpticThresholdsDTO is the v1 wire form of device-reported transceiver DOM power thresholds (dBm).
type OpticThresholdsDTO struct {
	RxHighAlarmDBm *float64 `json:"rx_high_alarm_dbm,omitempty"`
	RxHighWarnDBm  *float64 `json:"rx_high_warn_dbm,omitempty"`
	RxLowWarnDBm   *float64 `json:"rx_low_warn_dbm,omitempty"`
	RxLowAlarmDBm  *float64 `json:"rx_low_alarm_dbm,omitempty"`
	TxHighAlarmDBm *float64 `json:"tx_high_alarm_dbm,omitempty"`
	TxHighWarnDBm  *float64 `json:"tx_high_warn_dbm,omitempty"`
	TxLowWarnDBm   *float64 `json:"tx_low_warn_dbm,omitempty"`
	TxLowAlarmDBm  *float64 `json:"tx_low_alarm_dbm,omitempty"`
}

// OpticChannelDTO is one lane. Null means not reported.
type OpticChannelDTO struct {
	Index                  int      `json:"index"`
	RxPowerDBm             *float64 `json:"rx_power_dbm"`
	TxPowerDBm             *float64 `json:"tx_power_dbm"`
	BiasMA                 *float64 `json:"laser_bias_ma"`
	RxLOS                  *bool    `json:"rx_los"`
	TxFault                *bool    `json:"tx_fault"`
	RxCDRLOL               *bool    `json:"rx_cdr_lol,omitempty"`
	RxLowAlarm             *bool    `json:"rx_low_alarm,omitempty"`
	RxLowWarn              *bool    `json:"rx_low_warn,omitempty"`
	RxHighAlarm            *bool    `json:"rx_high_alarm,omitempty"`
	RxHighWarn             *bool    `json:"rx_high_warn,omitempty"`
	TxLowAlarm             *bool    `json:"tx_low_alarm,omitempty"`
	TxLowWarn              *bool    `json:"tx_low_warn,omitempty"`
	TxHighAlarm            *bool    `json:"tx_high_alarm,omitempty"`
	TxHighWarn             *bool    `json:"tx_high_warn,omitempty"`
	FECCorrectedBits       *uint64  `json:"fec_corrected_bits,omitempty"`
	FECUncorrectableBlocks *uint64  `json:"fec_uncorrectable_blocks,omitempty"`
}

// OpticDTO is the v1 wire form of a transceiver.
type OpticDTO struct {
	Device                 string              `json:"device"`
	Interface              string              `json:"interface"`
	Present                bool                `json:"present"`
	FormFactor             *string             `json:"form_factor"`
	Vendor                 *string             `json:"vendor"`
	VendorPart             *string             `json:"vendor_part"`
	SerialNo               *string             `json:"serial_no"`
	PMD                    *string             `json:"ethernet_pmd"`
	TemperatureC           *float64            `json:"temperature_c,omitempty"`
	SupplyVoltageV         *float64            `json:"supply_voltage_v,omitempty"`
	FECMode                *string             `json:"fec_mode,omitempty"`
	FECStatus              *string             `json:"fec_status,omitempty"`
	FECCorrectedBits       *uint64             `json:"fec_corrected_bits,omitempty"`
	FECUncorrectableBlocks *uint64             `json:"fec_uncorrectable_blocks,omitempty"`
	FaultCondition         *bool               `json:"fault_condition,omitempty"`
	Thresholds             *OpticThresholdsDTO `json:"thresholds,omitempty"`
	Channels               []OpticChannelDTO   `json:"channels"`
	TelemetryState         string              `json:"telemetry_state"`
	LastUpdate             time.Time           `json:"last_update"`
}

func opticThresholdsDTO(t *state.OpticThresholds) *OpticThresholdsDTO {
	if t == nil {
		return nil
	}
	return &OpticThresholdsDTO{
		RxHighAlarmDBm: t.RxHighAlarmDBm,
		RxHighWarnDBm:  t.RxHighWarnDBm,
		RxLowWarnDBm:   t.RxLowWarnDBm,
		RxLowAlarmDBm:  t.RxLowAlarmDBm,
		TxHighAlarmDBm: t.TxHighAlarmDBm,
		TxHighWarnDBm:  t.TxHighWarnDBm,
		TxLowWarnDBm:   t.TxLowWarnDBm,
		TxLowAlarmDBm:  t.TxLowAlarmDBm,
	}
}

func opticDTO(o state.Optic) OpticDTO {
	chs := make([]OpticChannelDTO, 0, len(o.Channels))
	for _, c := range o.Channels {
		chs = append(chs, OpticChannelDTO{
			Index: c.Index, RxPowerDBm: c.RxPowerDBm, TxPowerDBm: c.TxPowerDBm, BiasMA: c.BiasMA,
			RxLOS: c.RxLOS, TxFault: c.TxFault, RxCDRLOL: c.RxCDRLOL,
			RxLowAlarm: c.RxLowAlarm, RxLowWarn: c.RxLowWarn, RxHighAlarm: c.RxHighAlarm, RxHighWarn: c.RxHighWarn,
			TxLowAlarm: c.TxLowAlarm, TxLowWarn: c.TxLowWarn, TxHighAlarm: c.TxHighAlarm, TxHighWarn: c.TxHighWarn,
			FECCorrectedBits: c.FECCorrectedBits, FECUncorrectableBlocks: c.FECUncorrectableBlocks,
		})
	}
	return OpticDTO{Device: o.Device, Interface: o.Interface, Present: o.Present, FormFactor: optString(o.FormFactor), Vendor: optString(o.Vendor),
		VendorPart: optString(o.VendorPart), SerialNo: optString(o.SerialNo), PMD: optString(o.PMD),
		TemperatureC: o.TemperatureC, SupplyVoltageV: o.SupplyVoltageV,
		FECMode: optString(o.FECMode), FECStatus: optString(o.FECStatus),
		FECCorrectedBits: o.FECCorrectedBits, FECUncorrectableBlocks: o.FECUncorrectableBlocks, FaultCondition: o.FaultCondition,
		Thresholds: opticThresholdsDTO(o.Thresholds), Channels: chs,
		TelemetryState: string(o.TelemetryState), LastUpdate: o.LastUpdate.UTC()}
}

// OpticDTOs renders store snapshots in the v1 wire form; the CLI's JSON output uses it so both agree.
func OpticDTOs(in []state.Optic) []OpticDTO {
	out := make([]OpticDTO, 0, len(in))
	for _, o := range in {
		out = append(out, opticDTO(o))
	}
	return out
}

// ISISAdjacencyDTO is the v1 wire form of an IS-IS adjacency. Null means unknown.
type ISISAdjacencyDTO struct {
	Device           string     `json:"device"`
	Interface        string     `json:"interface"`
	Level            int        `json:"level"`
	SystemID         string     `json:"system_id"`
	State            string     `json:"state"`
	Type             *string    `json:"type"`
	NeighborIPv4     *string    `json:"neighbor_ipv4"`
	NeighborIPv6     *string    `json:"neighbor_ipv6"`
	NeighborHostname *string    `json:"neighbor_hostname"`
	AreaAddresses    []string   `json:"area_addresses"`
	UpSince          *time.Time `json:"up_since"`
	TelemetryState   string     `json:"telemetry_state"`
	LastUpdate       time.Time  `json:"last_update"`
}

func isisAdjacencyDTO(a state.ISISAdjacency) ISISAdjacencyDTO {
	areas := a.AreaAddresses
	if areas == nil {
		areas = []string{}
	}
	var upSince *time.Time
	if a.UpSince != nil {
		u := a.UpSince.UTC()
		upSince = &u
	}
	return ISISAdjacencyDTO{
		Device: a.Device, Interface: a.Interface, Level: a.Level, SystemID: a.SystemID,
		State: a.State, Type: optString(a.Type), NeighborIPv4: a.NeighborIPv4, NeighborIPv6: a.NeighborIPv6,
		NeighborHostname: a.NeighborHostname,
		AreaAddresses:    areas, UpSince: upSince, TelemetryState: string(a.TelemetryState), LastUpdate: a.LastUpdate.UTC(),
	}
}

// ISISAdjacencyDTOs renders store snapshots in the v1 wire form; the CLI's JSON output uses it so both agree.
func ISISAdjacencyDTOs(in []state.ISISAdjacency) []ISISAdjacencyDTO {
	out := make([]ISISAdjacencyDTO, 0, len(in))
	for _, a := range in {
		out = append(out, isisAdjacencyDTO(a))
	}
	return out
}

// LabelBlockDTO is one SRGB block.
type LabelBlockDTO struct {
	Base  uint64 `json:"base"`
	Range uint64 `json:"range"`
}

// PrefixSIDDTO is one prefix-SID. Label is null when it cannot be derived.
type PrefixSIDDTO struct {
	Prefix    string   `json:"prefix"`
	Index     uint64   `json:"index"`
	Label     *uint64  `json:"label"`
	Flags     []string `json:"flags"`
	Algorithm uint64   `json:"algorithm"`
}

// AdjSIDDTO is one adjacency SID. Label is null unless the SID is an absolute value.
type AdjSIDDTO struct {
	Value  uint64   `json:"value"`
	Label  *uint64  `json:"label"`
	Flags  []string `json:"flags"`
	Weight uint64   `json:"weight"`
}

// ISISNodeDTO is the v1 wire form of an IS-IS node, merged from its LSP fragments.
type ISISNodeDTO struct {
	Level        int             `json:"level"`
	SystemID     string          `json:"system_id"`
	Hostname     *string         `json:"hostname"`
	RouterID     *string         `json:"router_id"`
	SRGB         []LabelBlockDTO `json:"srgb"`
	SRFlags      []string        `json:"sr_flags"`
	SRAlgorithms []string        `json:"sr_algorithms"`
	PrefixSIDs   []PrefixSIDDTO  `json:"prefix_sids"`
	Sources      []string        `json:"sources"`
	LastUpdate   time.Time       `json:"last_update"`
}

// ISISLinkEndDTO is one end of an IS-IS link. Metric is null, and Addresses and
// AdjSIDs are empty, when that end does not advertise the link.
type ISISLinkEndDTO struct {
	SystemID          string      `json:"system_id"`
	Hostname          *string     `json:"hostname"`
	Metric            *uint64     `json:"metric"`
	Addresses         []string    `json:"addresses"`
	NeighborAddresses []string    `json:"neighbor_addresses"`
	AdjSIDs           []AdjSIDDTO `json:"adj_sids"`
}

// ISISLinkDTO is the v1 wire form of an undirected IS-IS link, A.SystemID < B.SystemID.
type ISISLinkDTO struct {
	Level  int            `json:"level"`
	A      ISISLinkEndDTO `json:"a"`
	B      ISISLinkEndDTO `json:"b"`
	TwoWay bool           `json:"two_way"`
}

// TopologySourceDTO is one device whose LSDB the topology is read from.
type TopologySourceDTO struct {
	Device         string    `json:"device"`
	TelemetryState string    `json:"telemetry_state"`
	SyncedAt       time.Time `json:"synced_at"`
}

// TopologyDTO is the v1 wire form of the IS-IS topology.
type TopologyDTO struct {
	Sources []TopologySourceDTO `json:"sources"`
	Nodes   []ISISNodeDTO       `json:"nodes"`
	Links   []ISISLinkDTO       `json:"links"`
}

func strs(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func labelBlockDTO(b state.LabelBlock) LabelBlockDTO {
	return LabelBlockDTO{Base: b.Base, Range: b.Range}
}

func prefixSIDDTO(p state.PrefixSID) PrefixSIDDTO {
	return PrefixSIDDTO{Prefix: p.Prefix, Index: p.Index, Label: p.Label, Flags: strs(p.Flags), Algorithm: p.Algorithm}
}

func adjSIDDTO(a state.AdjSID) AdjSIDDTO {
	return AdjSIDDTO{Value: a.Value, Label: a.Label, Flags: strs(a.Flags), Weight: a.Weight}
}

func isisNodeDTO(n state.ISISNode) ISISNodeDTO {
	srgb := make([]LabelBlockDTO, 0, len(n.SRGB))
	for _, b := range n.SRGB {
		srgb = append(srgb, labelBlockDTO(b))
	}
	sids := make([]PrefixSIDDTO, 0, len(n.PrefixSIDs))
	for _, p := range n.PrefixSIDs {
		sids = append(sids, prefixSIDDTO(p))
	}
	return ISISNodeDTO{
		Level: n.Level, SystemID: n.SystemID, Hostname: optString(n.Hostname), RouterID: optString(n.RouterID),
		SRGB: srgb, SRFlags: strs(n.SRFlags), SRAlgorithms: strs(n.SRAlgorithms), PrefixSIDs: sids,
		Sources: strs(n.Sources), LastUpdate: n.LastUpdate.UTC(),
	}
}

func isisLinkEndDTO(e state.ISISLinkEnd) ISISLinkEndDTO {
	adjSIDs := make([]AdjSIDDTO, 0, len(e.AdjSIDs))
	for _, a := range e.AdjSIDs {
		adjSIDs = append(adjSIDs, adjSIDDTO(a))
	}
	return ISISLinkEndDTO{
		SystemID: e.SystemID, Hostname: optString(e.Hostname), Metric: e.Metric,
		Addresses: strs(e.Addresses), NeighborAddresses: strs(e.NeighborAddresses), AdjSIDs: adjSIDs,
	}
}

// ISISTopologyDTO renders the store's IS-IS topology in the v1 wire form; the
// CLI's JSON output uses it so both agree.
func ISISTopologyDTO(t state.Topology) TopologyDTO {
	sources := make([]TopologySourceDTO, 0, len(t.Sources))
	for _, s := range t.Sources {
		sources = append(sources, TopologySourceDTO{Device: s.Device, TelemetryState: string(s.TelemetryState), SyncedAt: s.SyncedAt.UTC()})
	}
	nodes := make([]ISISNodeDTO, 0, len(t.Nodes))
	for _, n := range t.Nodes {
		nodes = append(nodes, isisNodeDTO(n))
	}
	links := make([]ISISLinkDTO, 0, len(t.Links))
	for _, l := range t.Links {
		links = append(links, ISISLinkDTO{Level: l.Level, A: isisLinkEndDTO(l.A), B: isisLinkEndDTO(l.B), TwoWay: l.TwoWay})
	}
	return TopologyDTO{Sources: sources, Nodes: nodes, Links: links}
}

func linkEndDTO(e state.LinkEnd) LinkEndDTO {
	return LinkEndDTO{Device: optString(e.Device), Interface: optString(e.Interface), ChassisID: optString(e.ChassisID), PortID: e.PortID, SystemName: optString(e.SystemName)}
}

// LinkDTOs renders store snapshots in the v1 wire form; the CLI's JSON output uses it so both agree.
func LinkDTOs(in []state.Link) []LinkDTO {
	out := make([]LinkDTO, 0, len(in))
	for _, l := range in {
		out = append(out, LinkDTO{A: linkEndDTO(l.A), B: linkEndDTO(l.B), State: string(l.State), Confirmed: l.Confirmed, LastSeen: l.LastSeen.UTC()})
	}
	return out
}

func optUTCTime(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

func factsDTO(f *state.Facts) *FactsDTO {
	if f == nil {
		return nil
	}
	return &FactsDTO{
		Hostname:         optString(f.Hostname),
		SoftwareVersion:  optString(f.SoftwareVersion),
		BootTime:         optUTCTime(f.BootTime),
		LastConfigChange: optUTCTime(f.LastConfigChange),
		ClockSkewSeconds: f.ClockSkewSeconds,
		Vendor:           optString(f.Vendor),
		Model:            optString(f.Model),
		SerialNo:         optString(f.SerialNo),
		HardwareVersion:  optString(f.HardwareVersion),
		Description:      optString(f.Description),
		LastRebootReason: optString(f.LastRebootReason),
		LastRebootTime:   optUTCTime(f.LastRebootTime),
	}
}

func deviceDTO(d state.DeviceState) DeviceDTO {
	out := DeviceDTO{Name: d.Name, Platform: d.Platform, Address: d.Address,
		LLDP:      LocalLLDPDTO{ChassisID: optString(d.LLDP.ChassisID), ChassisIDType: optString(d.LLDP.ChassisIDType), SystemName: optString(d.LLDP.SystemName)},
		Facts:     factsDTO(d.Facts),
		Telemetry: map[string]DomainDTO{}}
	for dom, h := range d.Domains {
		dto := DomainDTO{State: string(h.TelemetryState), Connected: h.Connected, Synced: h.Synced, LastReceive: optTime(h.LastReceive), LastError: optString(h.LastError)}
		if h.Delay != nil {
			s := h.Delay.Seconds()
			dto.DelaySeconds = &s
		}
		out.Telemetry[string(dom)] = dto
	}
	return out
}

// BGPPrefixesDTO is the v1 wire form of per-AFI/SAFI prefix counts.
type BGPPrefixesDTO struct {
	Received  *uint64 `json:"received"`
	Accepted  *uint64 `json:"accepted"`
	Installed *uint64 `json:"installed"`
	Sent      *uint64 `json:"sent"`
	Active    *bool   `json:"active,omitempty"`
}

// BGPNeighborDTO is the v1 wire form of one BGP neighbor.
type BGPNeighborDTO struct {
	Device                               string                    `json:"device"`
	NetworkInstance                      string                    `json:"network_instance"`
	NeighborAddress                      string                    `json:"neighbor_address"`
	PeerAS                               *uint64                   `json:"peer_as"`
	LocalAS                              *uint64                   `json:"local_as"`
	PeerType                             *string                   `json:"peer_type"`
	PeerGroup                            *string                   `json:"peer_group"`
	Description                          *string                   `json:"description"`
	SessionState                         *string                   `json:"session_state"`
	LastEstablished                      *time.Time                `json:"last_established"`
	EstablishedTransitions               *uint64                   `json:"established_transitions"`
	UpdatesReceived                      *uint64                   `json:"updates_received,omitempty"`
	UpdatesSent                          *uint64                   `json:"updates_sent,omitempty"`
	NotificationsReceived                *uint64                   `json:"notifications_received,omitempty"`
	NotificationsSent                    *uint64                   `json:"notifications_sent,omitempty"`
	LastNotificationErrorCodeReceived    *string                   `json:"last_notification_error_code_received,omitempty"`
	LastNotificationErrorSubcodeReceived *string                   `json:"last_notification_error_subcode_received,omitempty"`
	LastNotificationTimeReceived         *time.Time                `json:"last_notification_time_received,omitempty"`
	LastNotificationErrorCodeSent        *string                   `json:"last_notification_error_code_sent,omitempty"`
	LastNotificationErrorSubcodeSent     *string                   `json:"last_notification_error_subcode_sent,omitempty"`
	LastNotificationTimeSent             *time.Time                `json:"last_notification_time_sent,omitempty"`
	QueueInput                           *uint64                   `json:"queue_input,omitempty"`
	QueueOutput                          *uint64                   `json:"queue_output,omitempty"`
	NegotiatedHoldTime                   *float64                  `json:"negotiated_hold_time,omitempty"`
	AFISAFIs                             map[string]BGPPrefixesDTO `json:"afi_safis"`
	TelemetryState                       string                    `json:"telemetry_state"`
	LastUpdate                           time.Time                 `json:"last_update"`
}

// BGPPeerGroupDTO is the v1 wire form of one BGP peer-group.
type BGPPeerGroupDTO struct {
	Device          string                    `json:"device"`
	NetworkInstance string                    `json:"network_instance"`
	PeerGroup       string                    `json:"peer_group"`
	PeerType        *string                   `json:"peer_type"`
	PeerAS          *uint64                   `json:"peer_as"`
	AFISAFIs        map[string]BGPPrefixesDTO `json:"afi_safis"`
	Interfaces      []string                  `json:"interfaces"`
	TelemetryState  string                    `json:"telemetry_state"`
	LastUpdate      time.Time                 `json:"last_update"`
}

// BGPDeviceSummaryDTO is the v1 wire form of one device's aggregated BGP neighbor counts.
type BGPDeviceSummaryDTO struct {
	Device                string    `json:"device"`
	TelemetryState        string    `json:"telemetry_state"`
	PeerCount             int       `json:"peer_count"`
	EstablishedCount      int       `json:"established_count"`
	DownCount             int       `json:"down_count"`
	PrefixesReceived      *uint64   `json:"prefixes_received,omitempty"`
	PrefixesAccepted      *uint64   `json:"prefixes_accepted,omitempty"`
	PrefixesInstalled     *uint64   `json:"prefixes_installed,omitempty"`
	PrefixesSent          *uint64   `json:"prefixes_sent,omitempty"`
	NotificationsReceived *uint64   `json:"notifications_received,omitempty"`
	NotificationsSent     *uint64   `json:"notifications_sent,omitempty"`
	QueueInput            *uint64   `json:"queue_input,omitempty"`
	QueueOutput           *uint64   `json:"queue_output,omitempty"`
	LastUpdate            time.Time `json:"last_update"`
}

// BGPDeviceSummaryDTOs renders store BGP device summaries in the v1 wire form.
func BGPDeviceSummaryDTOs(in []state.BGPDeviceSummary) []BGPDeviceSummaryDTO {
	out := make([]BGPDeviceSummaryDTO, 0, len(in))
	for _, s := range in {
		out = append(out, BGPDeviceSummaryDTO{
			Device:                s.Device,
			TelemetryState:        string(s.TelemetryState),
			PeerCount:             s.PeerCount,
			EstablishedCount:      s.EstablishedCount,
			DownCount:             s.DownCount,
			PrefixesReceived:      s.PrefixesReceived,
			PrefixesAccepted:      s.PrefixesAccepted,
			PrefixesInstalled:     s.PrefixesInstalled,
			PrefixesSent:          s.PrefixesSent,
			NotificationsReceived: s.NotificationsReceived,
			NotificationsSent:     s.NotificationsSent,
			QueueInput:            s.QueueInput,
			QueueOutput:           s.QueueOutput,
			LastUpdate:            s.LastUpdate.UTC(),
		})
	}
	return out
}

func bgpAFIDTOs(in map[string]state.BGPPrefixes) map[string]BGPPrefixesDTO {
	out := make(map[string]BGPPrefixesDTO, len(in))
	for afi, p := range in {
		out[afi] = BGPPrefixesDTO{Received: p.Received, Accepted: p.Accepted, Installed: p.Installed, Sent: p.Sent, Active: p.Active}
	}
	return out
}

// BGPNeighborDTOs renders store snapshots in the v1 wire form.
func BGPNeighborDTOs(in []state.BGPNeighbor) []BGPNeighborDTO {
	out := make([]BGPNeighborDTO, 0, len(in))
	for _, n := range in {
		out = append(out, BGPNeighborDTO{
			Device:                               n.Device,
			NetworkInstance:                      n.NetworkInstance,
			NeighborAddress:                      n.NeighborAddress,
			PeerAS:                               n.PeerAS,
			LocalAS:                              n.LocalAS,
			PeerType:                             optString(n.PeerType),
			PeerGroup:                            optString(n.PeerGroup),
			Description:                          optString(n.Description),
			SessionState:                         optString(n.SessionState),
			LastEstablished:                      optUTCTime(n.LastEstablished),
			EstablishedTransitions:               n.EstablishedTransitions,
			UpdatesReceived:                      n.UpdatesReceived,
			UpdatesSent:                          n.UpdatesSent,
			NotificationsReceived:                n.NotificationsReceived,
			NotificationsSent:                    n.NotificationsSent,
			LastNotificationErrorCodeReceived:    optString(n.LastNotificationErrorCodeReceived),
			LastNotificationErrorSubcodeReceived: optString(n.LastNotificationErrorSubcodeReceived),
			LastNotificationTimeReceived:         optUTCTime(n.LastNotificationTimeReceived),
			LastNotificationErrorCodeSent:        optString(n.LastNotificationErrorCodeSent),
			LastNotificationErrorSubcodeSent:     optString(n.LastNotificationErrorSubcodeSent),
			LastNotificationTimeSent:             optUTCTime(n.LastNotificationTimeSent),
			QueueInput:                           n.QueueInput,
			QueueOutput:                          n.QueueOutput,
			NegotiatedHoldTime:                   n.NegotiatedHoldTime,
			AFISAFIs:                             bgpAFIDTOs(n.AFISAFIs),
			TelemetryState:                       string(n.TelemetryState),
			LastUpdate:                           n.LastUpdate.UTC(),
		})
	}
	return out
}

// BGPPeerGroupDTOs renders store snapshots in the v1 wire form.
func BGPPeerGroupDTOs(in []state.BGPPeerGroup) []BGPPeerGroupDTO {
	out := make([]BGPPeerGroupDTO, 0, len(in))
	for _, g := range in {
		out = append(out, BGPPeerGroupDTO{
			Device:          g.Device,
			NetworkInstance: g.NetworkInstance,
			PeerGroup:       g.PeerGroup,
			PeerType:        optString(g.PeerType),
			PeerAS:          g.PeerAS,
			AFISAFIs:        bgpAFIDTOs(g.AFISAFIs),
			Interfaces:      strs(g.Interfaces),
			TelemetryState:  string(g.TelemetryState),
			LastUpdate:      g.LastUpdate.UTC(),
		})
	}
	return out
}

// BFDSessionDTO is the v1 wire form of one BFD peer session.
type BFDSessionDTO struct {
	Device               string     `json:"device"`
	Interface            string     `json:"interface"`
	LocalDiscriminator   string     `json:"local_discriminator"`
	SessionState         string     `json:"session_state"`
	RemoteSessionState   *string    `json:"remote_session_state"`
	LocalDiagnosticCode  *string    `json:"local_diagnostic_code"`
	RemoteDiagnosticCode *string    `json:"remote_diagnostic_code"`
	LocalAddress         *string    `json:"local_address"`
	RemoteAddress        *string    `json:"remote_address"`
	FailureTransitions   *uint64    `json:"failure_transitions"`
	LastFailureTime      *time.Time `json:"last_failure_time"`
	SubscribedProtocols  []string   `json:"subscribed_protocols"`
	RemoteMinRxInterval  *uint64    `json:"remote_min_rx_interval,omitempty"`
	DesiredMinTxInterval *uint64    `json:"desired_min_tx_interval,omitempty"`
	DetectionMultiplier  *uint64    `json:"detection_multiplier,omitempty"`
	TelemetryState       string     `json:"telemetry_state"`
	LastUpdate           time.Time  `json:"last_update"`
}

func bfdSessionDTO(b state.BFDSession) BFDSessionDTO {
	return BFDSessionDTO{
		Device:               b.Device,
		Interface:            b.Interface,
		LocalDiscriminator:   b.LocalDiscriminator,
		SessionState:         b.SessionState,
		RemoteSessionState:   optString(b.RemoteSessionState),
		LocalDiagnosticCode:  optString(b.LocalDiagnosticCode),
		RemoteDiagnosticCode: optString(b.RemoteDiagnosticCode),
		LocalAddress:         optString(b.LocalAddress),
		RemoteAddress:        optString(b.RemoteAddress),
		FailureTransitions:   b.FailureTransitions,
		LastFailureTime:      optUTCTime(b.LastFailureTime),
		SubscribedProtocols:  strs(b.SubscribedProtocols),
		RemoteMinRxInterval:  b.RemoteMinRxInterval,
		DesiredMinTxInterval: b.DesiredMinTxInterval,
		DetectionMultiplier:  b.DetectionMultiplier,
		TelemetryState:       string(b.TelemetryState),
		LastUpdate:           b.LastUpdate.UTC(),
	}
}

// BFDSessionDTOs renders store BFD snapshots in the v1 wire form.
func BFDSessionDTOs(in []state.BFDSession) []BFDSessionDTO {
	out := make([]BFDSessionDTO, 0, len(in))
	for _, b := range in {
		out = append(out, bfdSessionDTO(b))
	}
	return out
}

// OSPFAdjacencyDTO is the v1 wire form of one OSPFv2 neighbor adjacency.
type OSPFAdjacencyDTO struct {
	Device                    string     `json:"device"`
	NetworkInstance           string     `json:"network_instance,omitempty"`
	Interface                 string     `json:"interface"`
	Area                      string     `json:"area"`
	NeighborRouterID          string     `json:"neighbor_router_id"`
	RemoteAddress             *string    `json:"remote_address,omitempty"`
	DesignatedRouter          *string    `json:"designated_router,omitempty"`
	BackupDesignatedRouter    *string    `json:"backup_designated_router,omitempty"`
	State                     string     `json:"state"`
	Priority                  *uint64    `json:"priority,omitempty"`
	StateChanges              *uint64    `json:"state_changes,omitempty"`
	RetransmissionQueueLength *uint64    `json:"retransmission_queue_length,omitempty"`
	UpSince                   *time.Time `json:"up_since"`
	TelemetryState            string     `json:"telemetry_state"`
	LastUpdate                time.Time  `json:"last_update"`
}

func ospfAdjacencyDTO(a state.OSPFAdjacency) OSPFAdjacencyDTO {
	return OSPFAdjacencyDTO{
		Device:                    a.Device,
		NetworkInstance:           a.NetworkInstance,
		Interface:                 a.Interface,
		Area:                      a.Area,
		NeighborRouterID:          a.NeighborRouterID,
		RemoteAddress:             optString(a.RemoteAddress),
		DesignatedRouter:          optString(a.DesignatedRouter),
		BackupDesignatedRouter:    optString(a.BackupDesignatedRouter),
		State:                     a.State,
		Priority:                  a.Priority,
		StateChanges:              a.StateChanges,
		RetransmissionQueueLength: a.RetransmissionQueueLength,
		UpSince:                   optUTCTime(a.UpSince),
		TelemetryState:            string(a.TelemetryState),
		LastUpdate:                a.LastUpdate.UTC(),
	}
}

// OSPFAdjacencyDTOs renders store OSPF snapshots in the v1 wire form.
func OSPFAdjacencyDTOs(in []state.OSPFAdjacency) []OSPFAdjacencyDTO {
	out := make([]OSPFAdjacencyDTO, 0, len(in))
	for _, a := range in {
		out = append(out, ospfAdjacencyDTO(a))
	}
	return out
}

// PSUStateDTO is the v1 wire form of one power supply unit.
type PSUStateDTO struct {
	Name             string    `json:"name"`
	OperStatus       *string   `json:"oper_status"`
	Empty            *bool     `json:"empty,omitempty"`
	Enabled          *bool     `json:"enabled,omitempty"`
	EquipmentFailure *bool     `json:"equipment_failure,omitempty"`
	CapacityW        *float64  `json:"capacity_w"`
	InputPowerW      *float64  `json:"input_power_w"`
	OutputPowerW     *float64  `json:"output_power_w"`
	UsedPowerW       *float64  `json:"used_power_w,omitempty"`
	InputVoltageV    *float64  `json:"input_voltage_v"`
	OutputVoltageV   *float64  `json:"output_voltage_v"`
	InputCurrentA    *float64  `json:"input_current_a,omitempty"`
	OutputCurrentA   *float64  `json:"output_current_a,omitempty"`
	Fault            bool      `json:"fault"`
	LastUpdate       time.Time `json:"last_update"`
}

// FanStateDTO is the v1 wire form of one fan module.
type FanStateDTO struct {
	Name             string    `json:"name"`
	OperStatus       *string   `json:"oper_status"`
	Empty            *bool     `json:"empty,omitempty"`
	EquipmentFailure *bool     `json:"equipment_failure,omitempty"`
	SpeedRPM         *uint64   `json:"speed_rpm"`
	Fault            bool      `json:"fault"`
	LastUpdate       time.Time `json:"last_update"`
}

// TempSensorStateDTO is the v1 wire form of one chassis temperature sensor.
type TempSensorStateDTO struct {
	Name            string    `json:"name"`
	Description     *string   `json:"description,omitempty"`
	InstantC        float64   `json:"instant_c"`
	AvgC            *float64  `json:"avg_c,omitempty"`
	MaxC            *float64  `json:"max_c,omitempty"`
	Alarm           *bool     `json:"alarm"`
	AlarmThresholdC *float64  `json:"alarm_threshold_c,omitempty"`
	LowAlarmC       *float64  `json:"low_alarm_c,omitempty"`
	LowWarnC        *float64  `json:"low_warn_c,omitempty"`
	HighWarnC       *float64  `json:"high_warn_c,omitempty"`
	HighAlarmC      *float64  `json:"high_alarm_c,omitempty"`
	HighShutdownC   *float64  `json:"high_shutdown_c,omitempty"`
	LastUpdate      time.Time `json:"last_update"`
}

// HardwareModuleDTO is the v1 wire form of one chassis, controller card,
// linecard, fabric module, CPU, or HA/memory-reporting hardware component.
type HardwareModuleDTO struct {
	Name                 string     `json:"name"`
	Type                 *string    `json:"type,omitempty"`
	OperStatus           *string    `json:"oper_status,omitempty"`
	Empty                *bool      `json:"empty,omitempty"`
	EquipmentFailure     *bool      `json:"equipment_failure,omitempty"`
	EquipmentMismatch    *bool      `json:"equipment_mismatch,omitempty"`
	FirmwareVersion      *string    `json:"firmware_version,omitempty"`
	RedundantRole        *string    `json:"redundant_role,omitempty"`
	SwitchoverReady      *bool      `json:"switchover_ready,omitempty"`
	LastSwitchoverTime   *time.Time `json:"last_switchover_time,omitempty"`
	LastSwitchoverReason *string    `json:"last_switchover_reason,omitempty"`
	LastRebootTime       *time.Time `json:"last_reboot_time,omitempty"`
	LastRebootReason     *string    `json:"last_reboot_reason,omitempty"`
	MemoryAvailableBytes *uint64    `json:"memory_available_bytes,omitempty"`
	MemoryUtilizedBytes  *uint64    `json:"memory_utilized_bytes,omitempty"`
	LastUpdate           time.Time  `json:"last_update"`
}

// DeviceHardwareDTO is the v1 wire form of one device's PSU, fan, thermal, and module telemetry.
type DeviceHardwareDTO struct {
	Device         string               `json:"device"`
	TotalPowerW    *float64             `json:"total_power_w"`
	PowerCapacityW *float64             `json:"power_capacity_w"`
	MaxTempC       *float64             `json:"max_temp_c"`
	TempAlarmCount int                  `json:"temp_alarm_count"`
	PSUFaultCount  int                  `json:"psu_fault_count"`
	FanFaultCount  int                  `json:"fan_fault_count"`
	PSUs           []PSUStateDTO        `json:"psus"`
	Fans           []FanStateDTO        `json:"fans"`
	TempSensors    []TempSensorStateDTO `json:"temp_sensors"`
	Modules        []HardwareModuleDTO  `json:"modules,omitempty"`
	TelemetryState string               `json:"telemetry_state"`
	LastUpdate     time.Time            `json:"last_update"`
}

func deviceHardwareDTO(h state.DeviceHardware) DeviceHardwareDTO {
	psus := make([]PSUStateDTO, 0, len(h.PSUs))
	for _, p := range h.PSUs {
		psus = append(psus, PSUStateDTO{
			Name:             p.Name,
			OperStatus:       optString(p.OperStatus),
			Empty:            p.Empty,
			Enabled:          p.Enabled,
			EquipmentFailure: p.EquipmentFailure,
			CapacityW:        p.CapacityW,
			InputPowerW:      p.InputPowerW,
			OutputPowerW:     p.OutputPowerW,
			UsedPowerW:       p.UsedPowerW,
			InputVoltageV:    p.InputVoltageV,
			OutputVoltageV:   p.OutputVoltageV,
			InputCurrentA:    p.InputCurrentA,
			OutputCurrentA:   p.OutputCurrentA,
			Fault:            p.Fault,
			LastUpdate:       p.LastUpdate.UTC(),
		})
	}
	fans := make([]FanStateDTO, 0, len(h.Fans))
	for _, f := range h.Fans {
		fans = append(fans, FanStateDTO{
			Name:             f.Name,
			OperStatus:       optString(f.OperStatus),
			Empty:            f.Empty,
			EquipmentFailure: f.EquipmentFailure,
			SpeedRPM:         f.SpeedRPM,
			Fault:            f.Fault,
			LastUpdate:       f.LastUpdate.UTC(),
		})
	}
	temps := make([]TempSensorStateDTO, 0, len(h.TempSensors))
	for _, t := range h.TempSensors {
		temps = append(temps, TempSensorStateDTO{
			Name:            t.Name,
			Description:     optString(t.Description),
			InstantC:        t.InstantC,
			AvgC:            t.AvgC,
			MaxC:            t.MaxC,
			Alarm:           t.Alarm,
			AlarmThresholdC: t.AlarmThresholdC,
			LowAlarmC:       t.LowAlarmC,
			LowWarnC:        t.LowWarnC,
			HighWarnC:       t.HighWarnC,
			HighAlarmC:      t.HighAlarmC,
			HighShutdownC:   t.HighShutdownC,
			LastUpdate:      t.LastUpdate.UTC(),
		})
	}
	modules := make([]HardwareModuleDTO, 0, len(h.Modules))
	for _, m := range h.Modules {
		modules = append(modules, HardwareModuleDTO{
			Name:                 m.Name,
			Type:                 optString(m.Type),
			OperStatus:           optString(m.OperStatus),
			Empty:                m.Empty,
			EquipmentFailure:     m.EquipmentFailure,
			EquipmentMismatch:    m.EquipmentMismatch,
			FirmwareVersion:      optString(m.FirmwareVersion),
			RedundantRole:        optString(m.RedundantRole),
			SwitchoverReady:      m.SwitchoverReady,
			LastSwitchoverTime:   optUTCTime(m.LastSwitchoverTime),
			LastSwitchoverReason: optString(m.LastSwitchoverReason),
			LastRebootTime:       optUTCTime(m.LastRebootTime),
			LastRebootReason:     optString(m.LastRebootReason),
			MemoryAvailableBytes: m.MemoryAvailableBytes,
			MemoryUtilizedBytes:  m.MemoryUtilizedBytes,
			LastUpdate:           m.LastUpdate.UTC(),
		})
	}
	return DeviceHardwareDTO{
		Device:         h.Device,
		TotalPowerW:    h.TotalPowerW,
		PowerCapacityW: h.PowerCapacityW,
		MaxTempC:       h.MaxTempC,
		TempAlarmCount: h.TempAlarmCount,
		PSUFaultCount:  h.PSUFaultCount,
		FanFaultCount:  h.FanFaultCount,
		PSUs:           psus,
		Fans:           fans,
		TempSensors:    temps,
		Modules:        modules,
		TelemetryState: string(h.TelemetryState),
		LastUpdate:     h.LastUpdate.UTC(),
	}
}

// DeviceHardwareDTOs renders store hardware snapshots in the v1 wire form.
func DeviceHardwareDTOs(in []state.DeviceHardware) []DeviceHardwareDTO {
	out := make([]DeviceHardwareDTO, 0, len(in))
	for _, h := range in {
		out = append(out, deviceHardwareDTO(h))
	}
	return out
}

// AlarmDTO represents an OpenConfig system alarm in REST and WebSocket JSON payloads.
type AlarmDTO struct {
	Device         string     `json:"device"`
	ID             string     `json:"id"`
	Resource       *string    `json:"resource,omitempty"`
	Severity       *string    `json:"severity,omitempty"`
	Text           *string    `json:"text,omitempty"`
	TypeID         *string    `json:"type_id,omitempty"`
	TimeCreated    *time.Time `json:"time_created,omitempty"`
	State          string     `json:"state"`
	TelemetryState string     `json:"telemetry_state"`
	LastUpdate     time.Time  `json:"last_update"`
}

func alarmDTO(a state.Alarm) AlarmDTO {
	return AlarmDTO{
		Device:         a.Device,
		ID:             a.ID,
		Resource:       optString(a.Resource),
		Severity:       optString(a.Severity),
		Text:           optString(a.Text),
		TypeID:         optString(a.TypeID),
		TimeCreated:    optUTCTime(a.TimeCreated),
		State:          a.State,
		TelemetryState: string(a.TelemetryState),
		LastUpdate:     a.LastUpdate.UTC(),
	}
}

// AlarmDTOs converts a slice of state alarms into JSON DTOs.
func AlarmDTOs(in []state.Alarm) []AlarmDTO {
	out := make([]AlarmDTO, len(in))
	for i, a := range in {
		out[i] = alarmDTO(a)
	}
	return out
}

// CPUCoreDTO is the v1 wire form of one OpenConfig CPU core utilization entry.
type CPUCoreDTO struct {
	Index          string    `json:"index"`
	TotalInstant   *float64  `json:"total_instant,omitempty"`
	TotalAvg       *float64  `json:"total_avg,omitempty"`
	TotalMin       *float64  `json:"total_min,omitempty"`
	TotalMax       *float64  `json:"total_max,omitempty"`
	UserInstant    *float64  `json:"user_instant,omitempty"`
	UserAvg        *float64  `json:"user_avg,omitempty"`
	UserMin        *float64  `json:"user_min,omitempty"`
	UserMax        *float64  `json:"user_max,omitempty"`
	KernelInstant  *float64  `json:"kernel_instant,omitempty"`
	KernelAvg      *float64  `json:"kernel_avg,omitempty"`
	KernelMin      *float64  `json:"kernel_min,omitempty"`
	KernelMax      *float64  `json:"kernel_max,omitempty"`
	IdleInstant    *float64  `json:"idle_instant,omitempty"`
	IdleAvg        *float64  `json:"idle_avg,omitempty"`
	IdleMin        *float64  `json:"idle_min,omitempty"`
	IdleMax        *float64  `json:"idle_max,omitempty"`
	WaitInstant    *float64  `json:"wait_instant,omitempty"`
	WaitAvg        *float64  `json:"wait_avg,omitempty"`
	WaitMin        *float64  `json:"wait_min,omitempty"`
	WaitMax        *float64  `json:"wait_max,omitempty"`
	NiceInstant    *float64  `json:"nice_instant,omitempty"`
	NiceAvg        *float64  `json:"nice_avg,omitempty"`
	NiceMin        *float64  `json:"nice_min,omitempty"`
	NiceMax        *float64  `json:"nice_max,omitempty"`
	SoftIRQInstant *float64  `json:"soft_irq_instant,omitempty"`
	SoftIRQAvg     *float64  `json:"soft_irq_avg,omitempty"`
	SoftIRQMin     *float64  `json:"soft_irq_min,omitempty"`
	SoftIRQMax     *float64  `json:"soft_irq_max,omitempty"`
	HardIRQInstant *float64  `json:"hard_irq_instant,omitempty"`
	HardIRQAvg     *float64  `json:"hard_irq_avg,omitempty"`
	HardIRQMin     *float64  `json:"hard_irq_min,omitempty"`
	HardIRQMax     *float64  `json:"hard_irq_max,omitempty"`
	LastUpdate     time.Time `json:"last_update"`
}

// ComponentCPUDTO is the v1 wire form of one component CPU utilization entry.
type ComponentCPUDTO struct {
	Name       string    `json:"name"`
	InstantPct *float64  `json:"instant_pct,omitempty"`
	AvgPct     *float64  `json:"avg_pct,omitempty"`
	MinPct     *float64  `json:"min_pct,omitempty"`
	MaxPct     *float64  `json:"max_pct,omitempty"`
	LastUpdate time.Time `json:"last_update"`
}

// MemoryDTO is the v1 wire form of rolled-up device memory telemetry.
type MemoryDTO struct {
	TotalBytes     *uint64  `json:"total_bytes"`
	ReservedBytes  *uint64  `json:"reserved_bytes"`
	UsedBytes      *uint64  `json:"used_bytes"`
	FreeBytes      *uint64  `json:"free_bytes"`
	UtilizationPct *float64 `json:"utilization_pct"`
}

// NodeMemoryDTO is the v1 wire form of one IOS-XR native per-node memory summary.
type NodeMemoryDTO struct {
	Node           string    `json:"node"`
	TotalBytes     *uint64   `json:"total_bytes"`
	FreeBytes      *uint64   `json:"free_bytes"`
	FreeAppBytes   *uint64   `json:"free_app_bytes,omitempty"`
	ReservedBytes  *uint64   `json:"reserved_bytes"`
	UsedBytes      *uint64   `json:"used_bytes"`
	UtilizationPct *float64  `json:"utilization_pct"`
	LastUpdate     time.Time `json:"last_update"`
}

// DeviceResourcesDTO is the v1 wire form of one device's CPU and memory telemetry.
type DeviceResourcesDTO struct {
	Device         string            `json:"device"`
	CPUTotalPct    *float64          `json:"cpu_total_pct"`
	CPUCores       []CPUCoreDTO      `json:"cpu_cores"`
	ComponentCPUs  []ComponentCPUDTO `json:"component_cpus"`
	Memory         MemoryDTO         `json:"memory"`
	NodeMemory     []NodeMemoryDTO   `json:"node_memory,omitempty"`
	TelemetryState string            `json:"telemetry_state"`
	LastUpdate     time.Time         `json:"last_update"`
}

func cpuCoreDTO(c state.CPUCoreState) CPUCoreDTO {
	return CPUCoreDTO{
		Index:          c.Index,
		TotalInstant:   c.TotalInstant,
		TotalAvg:       c.TotalAvg,
		TotalMin:       c.TotalMin,
		TotalMax:       c.TotalMax,
		UserInstant:    c.UserInstant,
		UserAvg:        c.UserAvg,
		UserMin:        c.UserMin,
		UserMax:        c.UserMax,
		KernelInstant:  c.KernelInstant,
		KernelAvg:      c.KernelAvg,
		KernelMin:      c.KernelMin,
		KernelMax:      c.KernelMax,
		IdleInstant:    c.IdleInstant,
		IdleAvg:        c.IdleAvg,
		IdleMin:        c.IdleMin,
		IdleMax:        c.IdleMax,
		WaitInstant:    c.WaitInstant,
		WaitAvg:        c.WaitAvg,
		WaitMin:        c.WaitMin,
		WaitMax:        c.WaitMax,
		NiceInstant:    c.NiceInstant,
		NiceAvg:        c.NiceAvg,
		NiceMin:        c.NiceMin,
		NiceMax:        c.NiceMax,
		SoftIRQInstant: c.SoftIRQInstant,
		SoftIRQAvg:     c.SoftIRQAvg,
		SoftIRQMin:     c.SoftIRQMin,
		SoftIRQMax:     c.SoftIRQMax,
		HardIRQInstant: c.HardIRQInstant,
		HardIRQAvg:     c.HardIRQAvg,
		HardIRQMin:     c.HardIRQMin,
		HardIRQMax:     c.HardIRQMax,
		LastUpdate:     c.LastUpdate.UTC(),
	}
}

func deviceResourcesDTO(r state.DeviceResources) DeviceResourcesDTO {
	cores := make([]CPUCoreDTO, 0, len(r.CPUCores))
	for _, c := range r.CPUCores {
		cores = append(cores, cpuCoreDTO(c))
	}
	comps := make([]ComponentCPUDTO, 0, len(r.ComponentCPUs))
	for _, cc := range r.ComponentCPUs {
		comps = append(comps, ComponentCPUDTO{
			Name:       cc.Name,
			InstantPct: cc.InstantPct,
			AvgPct:     cc.AvgPct,
			MinPct:     cc.MinPct,
			MaxPct:     cc.MaxPct,
			LastUpdate: cc.LastUpdate.UTC(),
		})
	}
	var nodes []NodeMemoryDTO
	if len(r.NodeMemory) > 0 {
		nodes = make([]NodeMemoryDTO, 0, len(r.NodeMemory))
		for _, n := range r.NodeMemory {
			nodes = append(nodes, NodeMemoryDTO{
				Node:           n.Node,
				TotalBytes:     n.TotalBytes,
				FreeBytes:      n.FreeBytes,
				FreeAppBytes:   n.FreeAppBytes,
				ReservedBytes:  n.ReservedBytes,
				UsedBytes:      n.UsedBytes,
				UtilizationPct: n.UtilizationPct,
				LastUpdate:     n.LastUpdate.UTC(),
			})
		}
	}
	return DeviceResourcesDTO{
		Device:        r.Device,
		CPUTotalPct:   r.CPUTotalPct,
		CPUCores:      cores,
		ComponentCPUs: comps,
		Memory: MemoryDTO{
			TotalBytes:     r.Memory.TotalBytes,
			ReservedBytes:  r.Memory.ReservedBytes,
			UsedBytes:      r.Memory.UsedBytes,
			FreeBytes:      r.Memory.FreeBytes,
			UtilizationPct: r.Memory.UtilizationPct,
		},
		NodeMemory:     nodes,
		TelemetryState: string(r.TelemetryState),
		LastUpdate:     r.LastUpdate.UTC(),
	}
}

// DeviceResourcesDTOs renders store resource snapshots in the v1 wire form.
func DeviceResourcesDTOs(in []state.DeviceResources) []DeviceResourcesDTO {
	out := make([]DeviceResourcesDTO, 0, len(in))
	for _, r := range in {
		out = append(out, deviceResourcesDTO(r))
	}
	return out
}

// NTPServerDTO is the v1 wire form of one configured or active NTP server/peer.
type NTPServerDTO struct {
	Address               string    `json:"address"`
	Port                  *uint64   `json:"port,omitempty"`
	Version               *uint64   `json:"version,omitempty"`
	AssociationType       *string   `json:"association_type,omitempty"`
	Iburst                *bool     `json:"iburst,omitempty"`
	Prefer                *bool     `json:"prefer,omitempty"`
	NetworkInstance       *string   `json:"network_instance,omitempty"`
	Stratum               *uint64   `json:"stratum"`
	PollInterval          *uint64   `json:"poll_interval,omitempty"`
	RootDelaySeconds      *float64  `json:"root_delay_seconds,omitempty"`
	RootDispersionSeconds *float64  `json:"root_dispersion_seconds,omitempty"`
	OffsetSeconds         *float64  `json:"offset_seconds"`
	IsSysPeer             *bool     `json:"is_sys_peer,omitempty"`
	Reachability          *uint64   `json:"reachability,omitempty"`
	PeerStatus            *string   `json:"peer_status,omitempty"`
	Reachable             *bool     `json:"reachable"`
	LastUpdate            time.Time `json:"last_update"`
}

// DeviceNTPDTO is the v1 wire form of one device's NTP telemetry.
type DeviceNTPDTO struct {
	Device                string         `json:"device"`
	Enabled               *bool          `json:"enabled"`
	AuthEnabled           *bool          `json:"auth_enabled,omitempty"`
	AuthMismatch          *uint64        `json:"auth_mismatch,omitempty"`
	Synchronized          *bool          `json:"synchronized"`
	SystemPeer            *string        `json:"system_peer"`
	Stratum               *uint64        `json:"stratum"`
	OffsetSeconds         *float64       `json:"offset_seconds"`
	RootDelaySeconds      *float64       `json:"root_delay_seconds"`
	RootDispersionSeconds *float64       `json:"root_dispersion_seconds"`
	ActiveNode            *string        `json:"active_node,omitempty"`
	Servers               []NTPServerDTO `json:"servers"`
	TelemetryState        string         `json:"telemetry_state"`
	LastUpdate            time.Time      `json:"last_update"`
}

func deviceNTPDTO(n state.DeviceNTP) DeviceNTPDTO {
	servers := make([]NTPServerDTO, 0, len(n.Servers))
	for _, s := range n.Servers {
		servers = append(servers, NTPServerDTO{
			Address:               s.Address,
			Port:                  s.Port,
			Version:               s.Version,
			AssociationType:       optString(s.AssociationType),
			Iburst:                s.Iburst,
			Prefer:                s.Prefer,
			NetworkInstance:       optString(s.NetworkInstance),
			Stratum:               s.Stratum,
			PollInterval:          s.PollInterval,
			RootDelaySeconds:      s.RootDelaySeconds,
			RootDispersionSeconds: s.RootDispersionSeconds,
			OffsetSeconds:         s.OffsetSeconds,
			IsSysPeer:             s.IsSysPeer,
			Reachability:          s.Reachability,
			PeerStatus:            optString(s.PeerStatus),
			Reachable:             s.Reachable,
			LastUpdate:            s.LastUpdate.UTC(),
		})
	}
	return DeviceNTPDTO{
		Device:                n.Device,
		Enabled:               n.Enabled,
		AuthEnabled:           n.AuthEnabled,
		AuthMismatch:          n.AuthMismatch,
		Synchronized:          n.Synchronized,
		SystemPeer:            optString(n.SystemPeer),
		Stratum:               n.Stratum,
		OffsetSeconds:         n.OffsetSeconds,
		RootDelaySeconds:      n.RootDelaySeconds,
		RootDispersionSeconds: n.RootDispersionSeconds,
		ActiveNode:            optString(n.ActiveNode),
		Servers:               servers,
		TelemetryState:        string(n.TelemetryState),
		LastUpdate:            n.LastUpdate.UTC(),
	}
}

// DeviceNTPDTOs renders store NTP snapshots in the v1 wire form.
func DeviceNTPDTOs(in []state.DeviceNTP) []DeviceNTPDTO {
	out := make([]DeviceNTPDTO, 0, len(in))
	for _, n := range in {
		out = append(out, deviceNTPDTO(n))
	}
	return out
}

// QoSQueueDTO is the v1 wire form of one per-interface QoS output queue.
type QoSQueueDTO struct {
	Interface       string    `json:"interface"`
	Queue           string    `json:"queue"`
	TransmitPkts    *uint64   `json:"transmit_pkts"`
	TransmitOctets  *uint64   `json:"transmit_octets"`
	DroppedPkts     *uint64   `json:"dropped_pkts"`
	DroppedOctets   *uint64   `json:"dropped_octets"`
	WREDDroppedPkts *uint64   `json:"wred_dropped_pkts,omitempty"`
	ECNMarkedPkts   *uint64   `json:"ecn_marked_pkts,omitempty"`
	MaxLenBytes     *uint64   `json:"max_len_bytes,omitempty"`
	AvgLenBytes     *uint64   `json:"avg_len_bytes,omitempty"`
	DroppedPps      *float64  `json:"dropped_pps"`
	DroppedBps      *float64  `json:"dropped_bps"`
	WREDDroppedPps  *float64  `json:"wred_dropped_pps,omitempty"`
	ECNMarkedPps    *float64  `json:"ecn_marked_pps,omitempty"`
	LastUpdate      time.Time `json:"last_update"`
}

// QoSPFCDTO is the v1 wire form of one per-interface, per-priority PFC entry.
type QoSPFCDTO struct {
	Interface        string    `json:"interface"`
	Priority         string    `json:"priority"`
	RxPausePkts      *uint64   `json:"rx_pause_pkts"`
	TxPausePkts      *uint64   `json:"tx_pause_pkts"`
	RxPausePps       *float64  `json:"rx_pause_pps"`
	TxPausePps       *float64  `json:"tx_pause_pps"`
	WatchdogDetected *uint64   `json:"watchdog_detected,omitempty"`
	WatchdogRestored *uint64   `json:"watchdog_restored,omitempty"`
	LastUpdate       time.Time `json:"last_update"`
}

// DeviceQoSDTO is the v1 wire form of one device's QoS telemetry.
type DeviceQoSDTO struct {
	Device              string        `json:"device"`
	Queues              []QoSQueueDTO `json:"queues"`
	PFC                 []QoSPFCDTO   `json:"pfc"`
	TotalDroppedPkts    *uint64       `json:"total_dropped_pkts"`
	TotalDroppedPps     *float64      `json:"total_dropped_pps"`
	QueuesTotal         int           `json:"queues_total"`
	QueuesWithDrops     int           `json:"queues_with_drops"`
	InterfacesWithDrops int           `json:"interfaces_with_drops"`
	TelemetryState      string        `json:"telemetry_state"`
	LastUpdate          time.Time     `json:"last_update"`
}

// InterfaceQoSDTO is the v1 wire form of one interface's QoS telemetry.
type InterfaceQoSDTO struct {
	Device    string        `json:"device"`
	Interface string        `json:"interface"`
	Queues    []QoSQueueDTO `json:"queues"`
	PFC       []QoSPFCDTO   `json:"pfc"`
}

func qosQueueDTOs(in []state.QoSQueue) []QoSQueueDTO {
	out := make([]QoSQueueDTO, 0, len(in))
	for _, q := range in {
		out = append(out, QoSQueueDTO{
			Interface:       q.Interface,
			Queue:           q.Queue,
			TransmitPkts:    q.TransmitPkts,
			TransmitOctets:  q.TransmitOctets,
			DroppedPkts:     q.DroppedPkts,
			DroppedOctets:   q.DroppedOctets,
			WREDDroppedPkts: q.WREDDroppedPkts,
			ECNMarkedPkts:   q.ECNMarkedPkts,
			MaxLenBytes:     q.MaxLenBytes,
			AvgLenBytes:     q.AvgLenBytes,
			DroppedPps:      q.DroppedPps,
			DroppedBps:      q.DroppedBps,
			WREDDroppedPps:  q.WREDDroppedPps,
			ECNMarkedPps:    q.ECNMarkedPps,
			LastUpdate:      q.LastUpdate.UTC(),
		})
	}
	return out
}

func qosPFCDTOs(in []state.QoSPFC) []QoSPFCDTO {
	out := make([]QoSPFCDTO, 0, len(in))
	for _, p := range in {
		out = append(out, QoSPFCDTO{
			Interface:        p.Interface,
			Priority:         p.Priority,
			RxPausePkts:      p.RxPausePkts,
			TxPausePkts:      p.TxPausePkts,
			RxPausePps:       p.RxPausePps,
			TxPausePps:       p.TxPausePps,
			WatchdogDetected: p.WatchdogDetected,
			WatchdogRestored: p.WatchdogRestored,
			LastUpdate:       p.LastUpdate.UTC(),
		})
	}
	return out
}

func deviceQoSDTO(q state.DeviceQoS) DeviceQoSDTO {
	queuesTotal := q.QueuesTotal
	if queuesTotal == 0 {
		queuesTotal = len(q.Queues)
	}
	return DeviceQoSDTO{
		Device:              q.Device,
		Queues:              qosQueueDTOs(q.Queues),
		PFC:                 qosPFCDTOs(q.PFC),
		TotalDroppedPkts:    q.TotalDroppedPkts,
		TotalDroppedPps:     q.TotalDroppedPps,
		QueuesTotal:         queuesTotal,
		QueuesWithDrops:     q.QueuesWithDrops,
		InterfacesWithDrops: q.InterfacesWithDrops,
		TelemetryState:      string(q.TelemetryState),
		LastUpdate:          q.LastUpdate.UTC(),
	}
}

// DeviceQoSDTOs renders store QoS snapshots in the v1 wire form.
func DeviceQoSDTOs(in []state.DeviceQoS) []DeviceQoSDTO {
	out := make([]DeviceQoSDTO, 0, len(in))
	for _, q := range in {
		out = append(out, deviceQoSDTO(q))
	}
	return out
}

// PipelineCounterDTO is the v1 wire form of one allowlisted ASIC/NPU counter.
type PipelineCounterDTO struct {
	Reason     string    `json:"reason"`
	Count      *uint64   `json:"count"`
	RatePerSec *float64  `json:"rate_per_sec"`
	LastUpdate time.Time `json:"last_update"`
}

// PipelineResourceDTO is the v1 wire form of one ASIC/NPU hardware table or memory pool.
type PipelineResourceDTO struct {
	Resource       string    `json:"resource"`
	Used           *uint64   `json:"used"`
	Max            *uint64   `json:"max"`
	UtilizationPct *float64  `json:"utilization_pct"`
	LastUpdate     time.Time `json:"last_update"`
}

// PipelineComponentDTO is the v1 wire form of one ASIC/NPU's pipeline telemetry.
type PipelineComponentDTO struct {
	Component    string                `json:"component"`
	Drops        []PipelineCounterDTO  `json:"drops"`
	Errors       []PipelineCounterDTO  `json:"errors"`
	ControlPlane []PipelineCounterDTO  `json:"control_plane"`
	Fabric       []PipelineCounterDTO  `json:"fabric"`
	Resources    []PipelineResourceDTO `json:"resources"`
	LastUpdate   time.Time             `json:"last_update"`
}

// DevicePipelineDTO is the v1 wire form of one device's pipeline telemetry.
type DevicePipelineDTO struct {
	Device                    string                 `json:"device"`
	Components                []PipelineComponentDTO `json:"components"`
	TotalDropRate             *float64               `json:"total_drop_rate"`
	TotalErrorRate            *float64               `json:"total_error_rate"`
	MaxResourceUtilizationPct *float64               `json:"max_resource_utilization_pct"`
	TelemetryState            string                 `json:"telemetry_state"`
	LastUpdate                time.Time              `json:"last_update"`
}

func pipelineCounterDTOs(in []state.PipelineCounter) []PipelineCounterDTO {
	out := make([]PipelineCounterDTO, 0, len(in))
	for _, c := range in {
		out = append(out, PipelineCounterDTO{
			Reason:     c.Reason,
			Count:      c.Count,
			RatePerSec: c.RatePerSec,
			LastUpdate: c.LastUpdate.UTC(),
		})
	}
	return out
}

func pipelineResourceDTOs(in []state.PipelineResource) []PipelineResourceDTO {
	out := make([]PipelineResourceDTO, 0, len(in))
	for _, r := range in {
		out = append(out, PipelineResourceDTO{
			Resource:       r.Resource,
			Used:           r.Used,
			Max:            r.Max,
			UtilizationPct: r.UtilizationPct,
			LastUpdate:     r.LastUpdate.UTC(),
		})
	}
	return out
}

func devicePipelineDTO(p state.DevicePipeline) DevicePipelineDTO {
	comps := make([]PipelineComponentDTO, 0, len(p.Components))
	for _, c := range p.Components {
		comps = append(comps, PipelineComponentDTO{
			Component:    c.Component,
			Drops:        pipelineCounterDTOs(c.Drops),
			Errors:       pipelineCounterDTOs(c.Errors),
			ControlPlane: pipelineCounterDTOs(c.ControlPlane),
			Fabric:       pipelineCounterDTOs(c.Fabric),
			Resources:    pipelineResourceDTOs(c.Resources),
			LastUpdate:   c.LastUpdate.UTC(),
		})
	}
	return DevicePipelineDTO{
		Device:                    p.Device,
		Components:                comps,
		TotalDropRate:             p.TotalDropRate,
		TotalErrorRate:            p.TotalErrorRate,
		MaxResourceUtilizationPct: p.MaxResourceUtilizationPct,
		TelemetryState:            string(p.TelemetryState),
		LastUpdate:                p.LastUpdate.UTC(),
	}
}

// DevicePipelineDTOs renders store pipeline snapshots in the v1 wire form.
func DevicePipelineDTOs(in []state.DevicePipeline) []DevicePipelineDTO {
	out := make([]DevicePipelineDTO, 0, len(in))
	for _, p := range in {
		out = append(out, devicePipelineDTO(p))
	}
	return out
}

// NetworkInstanceForwardingDTO is the v1 wire form of one VRF/network-instance forwarding summary.
type NetworkInstanceForwardingDTO struct {
	Name               string    `json:"name"`
	Type               *string   `json:"type,omitempty"`
	Enabled            *bool     `json:"enabled"`
	RouteDistinguisher *string   `json:"route_distinguisher,omitempty"`
	Description        *string   `json:"description,omitempty"`
	AFTStateSynced     *bool     `json:"aft_state_synced"`
	IPv4UnicastEntries *uint64   `json:"ipv4_unicast_entries"`
	IPv6UnicastEntries *uint64   `json:"ipv6_unicast_entries"`
	MPLSEntries        *uint64   `json:"mpls_entries"`
	NextHopEntries     *uint64   `json:"next_hop_entries"`
	NextHopGroups      *uint64   `json:"next_hop_groups,omitempty"`
	MACEntries         *uint64   `json:"mac_entries,omitempty"`
	FIBAnomalies       *uint64   `json:"fib_anomalies,omitempty"`
	LastUpdate         time.Time `json:"last_update"`
}

// DeviceForwardingDTO is the v1 wire form of one device's forwarding telemetry.
type DeviceForwardingDTO struct {
	Device           string                         `json:"device"`
	Instances        []NetworkInstanceForwardingDTO `json:"instances"`
	VRFCount         int                            `json:"vrf_count"`
	TotalIPv4Entries *uint64                        `json:"total_ipv4_entries"`
	TotalIPv6Entries *uint64                        `json:"total_ipv6_entries"`
	TotalMPLSEntries *uint64                        `json:"total_mpls_entries"`
	TotalNextHops    *uint64                        `json:"total_next_hops"`
	AllSynced        *bool                          `json:"all_synced"`
	FIBAnomalies     *uint64                        `json:"fib_anomalies"`
	TelemetryState   string                         `json:"telemetry_state"`
	LastUpdate       time.Time                      `json:"last_update"`
}

func deviceForwardingDTO(f state.DeviceForwarding) DeviceForwardingDTO {
	insts := make([]NetworkInstanceForwardingDTO, 0, len(f.Instances))
	for _, inst := range f.Instances {
		insts = append(insts, NetworkInstanceForwardingDTO{
			Name:               inst.Name,
			Type:               optString(inst.Type),
			Enabled:            inst.Enabled,
			RouteDistinguisher: optString(inst.RouteDistinguisher),
			Description:        optString(inst.Description),
			AFTStateSynced:     inst.AFTStateSynced,
			IPv4UnicastEntries: inst.IPv4UnicastEntries,
			IPv6UnicastEntries: inst.IPv6UnicastEntries,
			MPLSEntries:        inst.MPLSEntries,
			NextHopEntries:     inst.NextHopEntries,
			NextHopGroups:      inst.NextHopGroups,
			MACEntries:         inst.MACEntries,
			FIBAnomalies:       inst.FIBAnomalies,
			LastUpdate:         inst.LastUpdate.UTC(),
		})
	}
	return DeviceForwardingDTO{
		Device:           f.Device,
		Instances:        insts,
		VRFCount:         f.VRFCount,
		TotalIPv4Entries: f.TotalIPv4Entries,
		TotalIPv6Entries: f.TotalIPv6Entries,
		TotalMPLSEntries: f.TotalMPLSEntries,
		TotalNextHops:    f.TotalNextHops,
		AllSynced:        f.AllSynced,
		FIBAnomalies:     f.FIBAnomalies,
		TelemetryState:   string(f.TelemetryState),
		LastUpdate:       f.LastUpdate.UTC(),
	}
}

// DeviceForwardingDTOs renders store forwarding snapshots in the v1 wire form.
func DeviceForwardingDTOs(in []state.DeviceForwarding) []DeviceForwardingDTO {
	out := make([]DeviceForwardingDTO, 0, len(in))
	for _, f := range in {
		out = append(out, deviceForwardingDTO(f))
	}
	return out
}

// EVPNInstanceDTO is the v1 wire form of one EVPN instance (EVI).
type EVPNInstanceDTO struct {
	Name               string    `json:"name"`
	VNI                *uint64   `json:"vni,omitempty"`
	VLAN               *uint64   `json:"vlan,omitempty"`
	VRF                *string   `json:"vrf,omitempty"`
	RouteDistinguisher *string   `json:"route_distinguisher,omitempty"`
	ImportRTs          []string  `json:"import_rts,omitempty"`
	ExportRTs          []string  `json:"export_rts,omitempty"`
	OperState          *string   `json:"oper_state,omitempty"`
	Type2Routes        *uint64   `json:"type2_routes,omitempty"`
	Type3Routes        *uint64   `json:"type3_routes,omitempty"`
	Type5Routes        *uint64   `json:"type5_routes,omitempty"`
	MACCount           *uint64   `json:"mac_count,omitempty"`
	IPCount            *uint64   `json:"ip_count,omitempty"`
	LastUpdate         time.Time `json:"last_update"`
}

// EVPNESIDTO is the v1 wire form of one EVPN Ethernet Segment (ESI).
type EVPNESIDTO struct {
	ESI                 string    `json:"esi"`
	Interface           *string   `json:"interface,omitempty"`
	OperState           *string   `json:"oper_state,omitempty"`
	DesignatedForwarder *bool     `json:"designated_forwarder,omitempty"`
	RedundancyMode      *string   `json:"redundancy_mode,omitempty"`
	LastUpdate          time.Time `json:"last_update"`
}

// EVPNStateDTO is the v1 wire form of one device's EVPN telemetry.
type EVPNStateDTO struct {
	Device         string            `json:"device"`
	TelemetryState string            `json:"telemetry_state"`
	VXLANEnabled   *bool             `json:"vxlan_enabled,omitempty"`
	EVICount       int               `json:"evi_count"`
	L2VNICount     int               `json:"l2_vni_count"`
	L3VNICount     int               `json:"l3_vni_count"`
	ESICount       int               `json:"esi_count"`
	ESIDownCount   int               `json:"esi_down_count"`
	MACCount       *uint64           `json:"mac_count,omitempty"`
	IPCount        *uint64           `json:"ip_count,omitempty"`
	Type2Routes    *uint64           `json:"type2_routes,omitempty"`
	Type3Routes    *uint64           `json:"type3_routes,omitempty"`
	Type5Routes    *uint64           `json:"type5_routes,omitempty"`
	Instances      []EVPNInstanceDTO `json:"instances"`
	ESIs           []EVPNESIDTO      `json:"esis"`
	LastUpdate     time.Time         `json:"last_update"`
}

func evpnStateDTO(e state.EVPNState) EVPNStateDTO {
	insts := make([]EVPNInstanceDTO, 0, len(e.Instances))
	for _, inst := range e.Instances {
		insts = append(insts, EVPNInstanceDTO{
			Name:               inst.Name,
			VNI:                inst.VNI,
			VLAN:               inst.VLAN,
			VRF:                optString(inst.VRF),
			RouteDistinguisher: optString(inst.RouteDistinguisher),
			ImportRTs:          inst.ImportRTs,
			ExportRTs:          inst.ExportRTs,
			OperState:          optString(inst.OperState),
			Type2Routes:        inst.Type2Routes,
			Type3Routes:        inst.Type3Routes,
			Type5Routes:        inst.Type5Routes,
			MACCount:           inst.MACCount,
			IPCount:            inst.IPCount,
			LastUpdate:         inst.LastUpdate.UTC(),
		})
	}
	esis := make([]EVPNESIDTO, 0, len(e.ESIs))
	for _, esi := range e.ESIs {
		esis = append(esis, EVPNESIDTO{
			ESI:                 esi.ESI,
			Interface:           optString(esi.Interface),
			OperState:           optString(esi.OperState),
			DesignatedForwarder: esi.DesignatedForwarder,
			RedundancyMode:      optString(esi.RedundancyMode),
			LastUpdate:          esi.LastUpdate.UTC(),
		})
	}
	return EVPNStateDTO{
		Device:         e.Device,
		TelemetryState: string(e.TelemetryState),
		VXLANEnabled:   e.VXLANEnabled,
		EVICount:       e.EVICount,
		L2VNICount:     e.L2VNICount,
		L3VNICount:     e.L3VNICount,
		ESICount:       e.ESICount,
		ESIDownCount:   e.ESIDownCount,
		MACCount:       e.MACCount,
		IPCount:        e.IPCount,
		Type2Routes:    e.Type2Routes,
		Type3Routes:    e.Type3Routes,
		Type5Routes:    e.Type5Routes,
		Instances:      insts,
		ESIs:           esis,
		LastUpdate:     e.LastUpdate.UTC(),
	}
}

// EVPNStateDTOs renders store EVPN snapshots in the v1 wire form.
func EVPNStateDTOs(in []state.EVPNState) []EVPNStateDTO {
	out := make([]EVPNStateDTO, 0, len(in))
	for _, e := range in {
		out = append(out, evpnStateDTO(e))
	}
	return out
}

// VXLANVNIDTO is the v1 wire form of one deduplicated VXLAN VNI mapping.
type VXLANVNIDTO struct {
	VNI            uint64    `json:"vni"`
	Type           string    `json:"type"`
	VLAN           *string   `json:"vlan,omitempty"`
	VRF            *string   `json:"vrf,omitempty"`
	OperState      *string   `json:"oper_state,omitempty"`
	FloodVTEPCount *uint64   `json:"flood_vtep_count,omitempty"`
	LastUpdate     time.Time `json:"last_update"`
}

// VXLANTunnelDTO is the v1 wire form of one VXLAN tunnel interface (VTI).
type VXLANTunnelDTO struct {
	Interface       string        `json:"interface"`
	OperState       *string       `json:"oper_state,omitempty"`
	AdminState      *string       `json:"admin_state,omitempty"`
	SourceInterface *string       `json:"source_interface,omitempty"`
	SourceVTEP      *string       `json:"source_vtep,omitempty"`
	UDPPort         *uint64       `json:"udp_port,omitempty"`
	L2VNICount      int           `json:"l2_vni_count"`
	L3VNICount      int           `json:"l3_vni_count"`
	VNIDownCount    int           `json:"vni_down_count"`
	VNIs            []VXLANVNIDTO `json:"vnis"`
	LastUpdate      time.Time     `json:"last_update"`
}

// VXLANStateDTO is the v1 wire form of one device's VXLAN telemetry.
type VXLANStateDTO struct {
	Device          string           `json:"device"`
	TelemetryState  string           `json:"telemetry_state"`
	Interface       *string          `json:"interface,omitempty"`
	OperState       *string          `json:"oper_state,omitempty"`
	AdminState      *string          `json:"admin_state,omitempty"`
	SourceInterface *string          `json:"source_interface,omitempty"`
	SourceVTEP      *string          `json:"source_vtep,omitempty"`
	UDPPort         *uint64          `json:"udp_port,omitempty"`
	L2VNICount      int              `json:"l2_vni_count"`
	L3VNICount      int              `json:"l3_vni_count"`
	VNIDownCount    int              `json:"vni_down_count"`
	RemoteVTEPCount int              `json:"remote_vtep_count"`
	RemoteVTEPs     []string         `json:"remote_vteps"`
	Tunnels         []VXLANTunnelDTO `json:"tunnels"`
	VNIs            []VXLANVNIDTO    `json:"vnis"`
	LastUpdate      time.Time        `json:"last_update"`
}

func vxlanVNIDTOs(in []state.VXLANVNI) []VXLANVNIDTO {
	out := make([]VXLANVNIDTO, 0, len(in))
	for _, v := range in {
		out = append(out, VXLANVNIDTO{
			VNI:            v.VNI,
			Type:           v.Type,
			VLAN:           optString(v.VLAN),
			VRF:            optString(v.VRF),
			OperState:      optString(v.OperState),
			FloodVTEPCount: v.FloodVTEPCount,
			LastUpdate:     v.LastUpdate.UTC(),
		})
	}
	return out
}

func vxlanStateDTO(v state.VXLANState) VXLANStateDTO {
	tuns := make([]VXLANTunnelDTO, 0, len(v.Tunnels))
	for _, t := range v.Tunnels {
		tuns = append(tuns, VXLANTunnelDTO{
			Interface:       t.Interface,
			OperState:       optString(t.OperState),
			AdminState:      optString(t.AdminState),
			SourceInterface: optString(t.SourceInterface),
			SourceVTEP:      optString(t.SourceVTEP),
			UDPPort:         t.UDPPort,
			L2VNICount:      t.L2VNICount,
			L3VNICount:      t.L3VNICount,
			VNIDownCount:    t.VNIDownCount,
			VNIs:            vxlanVNIDTOs(t.VNIs),
			LastUpdate:      t.LastUpdate.UTC(),
		})
	}
	return VXLANStateDTO{
		Device:          v.Device,
		TelemetryState:  string(v.TelemetryState),
		Interface:       optString(v.Interface),
		OperState:       optString(v.OperState),
		AdminState:      optString(v.AdminState),
		SourceInterface: optString(v.SourceInterface),
		SourceVTEP:      optString(v.SourceVTEP),
		UDPPort:         v.UDPPort,
		L2VNICount:      v.L2VNICount,
		L3VNICount:      v.L3VNICount,
		VNIDownCount:    v.VNIDownCount,
		RemoteVTEPCount: v.RemoteVTEPCount,
		RemoteVTEPs:     strs(v.RemoteVTEPs),
		Tunnels:         tuns,
		VNIs:            vxlanVNIDTOs(v.VNIs),
		LastUpdate:      v.LastUpdate.UTC(),
	}
}

// VXLANStateDTOs renders store VXLAN snapshots in the v1 wire form.
func VXLANStateDTOs(in []state.VXLANState) []VXLANStateDTO {
	out := make([]VXLANStateDTO, 0, len(in))
	for _, v := range in {
		out = append(out, vxlanStateDTO(v))
	}
	return out
}
