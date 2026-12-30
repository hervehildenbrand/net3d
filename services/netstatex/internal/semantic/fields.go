// Package semantic maps gNMI paths to NetStateX's canonical fields and metrics.
// It is the only place that knows OpenConfig path shapes; everything above it
// works with Observations and metric names such as interface.rx_bps.
package semantic

import "time"

// Domain is a semantic area with its own subscription stream and telemetry health.
type Domain string

const (
	DomainInterface  Domain = "interface"
	DomainLLDP       Domain = "lldp"
	DomainOptics     Domain = "optics"
	DomainISIS       Domain = "isis"
	DomainLSDB       Domain = "lsdb"
	DomainBGP        Domain = "bgp"
	DomainSystem     Domain = "system"
	DomainHardware   Domain = "hardware"
	DomainBFD        Domain = "bfd"
	DomainOSPF       Domain = "ospf"
	DomainAlarms     Domain = "alarms"
	DomainResources  Domain = "resources"
	DomainNTP        Domain = "ntp"
	DomainQoS        Domain = "qos"
	DomainPipeline   Domain = "pipeline"
	DomainForwarding Domain = "forwarding"
	DomainEVPN       Domain = "evpn"
	DomainVXLAN      Domain = "vxlan"
)

var allDomains = [...]Domain{
	DomainInterface,
	DomainLLDP,
	DomainOptics,
	DomainISIS,
	DomainLSDB,
	DomainBGP,
	DomainSystem,
	DomainHardware,
	DomainBFD,
	DomainOSPF,
	DomainAlarms,
	DomainResources,
	DomainNTP,
	DomainQoS,
	DomainPipeline,
	DomainForwarding,
	DomainEVPN,
	DomainVXLAN,
}

// AllDomains returns a fresh slice of all canonical telemetry domains in
// deterministic order.
func AllDomains() []Domain {
	out := make([]Domain, len(allDomains))
	copy(out, allDomains[:])
	return out
}

// ValidDomain reports whether name is a canonical telemetry domain.
func ValidDomain(name string) (Domain, bool) {
	d := Domain(name)
	for _, known := range allDomains {
		if d == known {
			return d, true
		}
	}
	return "", false
}

// Field is a canonical leaf. Counters are cumulative and feed the rate tracker;
// the others are state or text.
type Field string

const (
	RxOctets        Field = "rx_octets"
	TxOctets        Field = "tx_octets"
	RxPkts          Field = "rx_packets"
	TxPkts          Field = "tx_packets"
	RxErrors        Field = "rx_errors"
	TxErrors        Field = "tx_errors"
	RxDiscards      Field = "rx_discards"
	TxDiscards      Field = "tx_discards"
	RxFCSErrors     Field = "rx_fcs_errors"
	RxUnicastPkts   Field = "rx_unicast_packets"
	TxUnicastPkts   Field = "tx_unicast_packets"
	RxMulticastPkts Field = "rx_multicast_packets"
	TxMulticastPkts Field = "tx_multicast_packets"
	RxBroadcastPkts Field = "rx_broadcast_packets"
	TxBroadcastPkts Field = "tx_broadcast_packets"
	RxPausePkts     Field = "rx_pause_packets"
	TxPausePkts     Field = "tx_pause_packets"

	OperStatus  Field = "oper_state"
	AdminStatus Field = "admin_state"
	PortSpeed   Field = "port_speed"

	// Description, MTU and IfType are the interface's slow-changing identity.
	// CarrierTransitions is the device's cumulative link up/down count: a raw
	// counter published as such, never converted to a rate.
	Description        Field = "description"
	MTU                Field = "mtu"
	IfType             Field = "type"
	CarrierTransitions Field = "carrier_transitions"

	// LAG aggregation & LACP member leaves (DomainInterface).
	// For LACP leaves, Interface is the physical member interface and Key is the bundle name.
	AggregateID                Field = "aggregate_id"
	LagType                    Field = "lag_type"
	LagSpeed                   Field = "lag_speed"
	LagMinLinks                Field = "lag_min_links"
	LagMembers                 Field = "lag_members"
	LACPSyncState              Field = "lacp_sync_state"
	LACPActivity               Field = "lacp_activity"
	LACPCollecting             Field = "lacp_collecting"
	LACPDistributing           Field = "lacp_distributing"
	LACPErrors                 Field = "lacp_errors"
	LACPRxErrors               Field = "lacp_rx_errors"
	LACPTxErrors               Field = "lacp_tx_errors"
	LACPActorSyncTransitions   Field = "lacp_actor_sync_transitions"
	LACPPartnerSyncTransitions Field = "lacp_partner_sync_transitions"
	LACPSelected               Field = "lacp_selected"
	LACPTimeout                Field = "lacp_timeout"
	LACPMember                 Field = "lacp_member" // entity delete marker for one LACP member

	LLDPChassisID     Field = "chassis_id"
	LLDPChassisIDType Field = "chassis_id_type"
	LLDPPortID        Field = "port_id"
	LLDPPortIDType    Field = "port_id_type"
	LLDPSystemName    Field = "remote_system_name"
	LLDPSystemDesc    Field = "remote_system_description"
	LLDPPortDesc      Field = "remote_port_description"
	LLDPMgmtAddr      Field = "management_address"
	LLDPMgmtAddrType  Field = "management_address_type"
	// LLDPLastUpdate is the device's last-LLDPDU time (Arista augment). It is a
	// liveness heartbeat, never a semantic change.
	LLDPLastUpdate Field = "last_update_time"

	// The device's own LLDP identity, from /lldp/state. Observations carry an
	// empty Interface: they belong to the device, not to a neighbour.
	LLDPLocalChassisID     Field = "local_chassis_id"
	LLDPLocalChassisIDType Field = "local_chassis_id_type"
	LLDPLocalSystemName    Field = "local_system_name"

	// Optics: the transceiver in a port, keyed by the device's component name:
	// the interface name on EOS and IOS XR, FPC0:PIC0:PORT1:Xcvr0 on Junos
	// (internal/state reads it back under et-0/0/1). Channel leaves carry
	// Observation.Channel; a module-level reading carries -1.
	OpticPresent    Field = "present"
	OpticFormFactor Field = "form_factor"
	OpticVendor     Field = "vendor"
	OpticVendorPart Field = "vendor_part"
	OpticSerial     Field = "serial_no"
	OpticPMD        Field = "ethernet_pmd"
	OpticRxPower    Field = "rx_power_dbm"
	OpticTxPower    Field = "tx_power_dbm"
	OpticBias       Field = "laser_bias_ma"
	OpticRxLOS      Field = "rx_los"
	OpticTxFault    Field = "tx_fault"
	OpticRxCDRLOL   Field = "rx_cdr_lol"

	// Module-level transceiver DOM, voltage, FEC, and fault leaves (Channel == -1).
	OpticTemperatureC           Field = "temperature_c"
	OpticSupplyVoltage          Field = "supply_voltage_v"
	OpticFECMode                Field = "fec_mode"
	OpticFECStatus              Field = "fec_status"
	OpticFECCorrectedBits       Field = "fec_corrected_bits"
	OpticFECUncorrectableBlocks Field = "fec_uncorrectable_blocks"
	OpticFaultCondition         Field = "fault_condition"

	// Per-lane transceiver FEC counters (Junos native lanediags/lane).
	OpticLaneFECCorrectedBits       Field = "lane_fec_corrected_bits"
	OpticLaneFECUncorrectableBlocks Field = "lane_fec_uncorrectable_blocks"

	// Transceiver EEPROM DOM power thresholds (module-level, Channel == -1, dBm).
	OpticRxHighAlarmThreshold Field = "rx_high_alarm_dbm"
	OpticRxHighWarnThreshold  Field = "rx_high_warn_dbm"
	OpticRxLowWarnThreshold   Field = "rx_low_warn_dbm"
	OpticRxLowAlarmThreshold  Field = "rx_low_alarm_dbm"
	OpticTxHighAlarmThreshold Field = "tx_high_alarm_dbm"
	OpticTxHighWarnThreshold  Field = "tx_high_warn_dbm"
	OpticTxLowWarnThreshold   Field = "tx_low_warn_dbm"
	OpticTxLowAlarmThreshold  Field = "tx_low_alarm_dbm"

	// Device-reported per-lane optical power alarm/warning flags (Junos native).
	OpticRxLowAlarm  Field = "rx_low_alarm"
	OpticRxLowWarn   Field = "rx_low_warn"
	OpticRxHighAlarm Field = "rx_high_alarm"
	OpticRxHighWarn  Field = "rx_high_warn"
	OpticTxLowAlarm  Field = "tx_low_alarm"
	OpticTxLowWarn   Field = "tx_low_warn"
	OpticTxHighAlarm Field = "tx_high_alarm"
	OpticTxHighWarn  Field = "tx_high_warn"

	// IS-IS adjacency leaves. Interface holds the interface-id and NeighborKey
	// the neighbour's system-id; see Observation.Level for the IS-IS level.
	ISISAdjState      Field = "adjacency_state"
	ISISAdjType       Field = "adjacency_type"
	ISISNeighborIPv4  Field = "neighbor_ipv4"
	ISISNeighborIPv6  Field = "neighbor_ipv6"
	ISISAreaAddresses Field = "area_addresses"
	ISISUpTimestamp   Field = "up_timestamp"

	// IS-IS LSDB leaves, per LSP (Observation.Level and LSP). Neighbour leaves carry
	// the neighbour's system-id in NeighborKey, prefix leaves carry Prefix, and SID
	// and SRGB leaves carry their list key in Key. LSDBHostname is a leaf-list on
	// Junos (Strs); its first element is the hostname.
	LSDBSequence           Field = "sequence"
	LSDBHostname           Field = "hostname"
	LSDBRouterID           Field = "router_id"
	LSDBSRGBLabel          Field = "srgb_label" // the SRGB base label; Key is the block's range
	LSDBSRFlags            Field = "sr_flags"
	LSDBSRAlgorithms       Field = "sr_algorithms"
	LSDBMetric             Field = "metric" // a neighbour's or a prefix's
	LSDBLocalAddrs         Field = "local_addresses"
	LSDBNeighborAddrs      Field = "neighbor_addresses"
	LSDBAdjSIDFlags        Field = "adj_sid_flags"
	LSDBAdjSIDWeight       Field = "adj_sid_weight"
	LSDBPrefixSIDFlags     Field = "prefix_sid_flags"
	LSDBPrefixSIDAlgorithm Field = "prefix_sid_algorithm"

	// IS-IS LSDB entities. They only name what a delete removes (KindEntity):
	// their values arrive on the leaves above.
	LSDBRouterCap Field = "router_capability"
	LSDBNeighbor  Field = "neighbor"
	LSDBAdjSID    Field = "adj_sid"
	LSDBPrefix    Field = "prefix"
	LSDBPrefixSID Field = "prefix_sid"

	// BGP neighbor and peer-group leaves (DomainBGP). NetworkInstance names the
	// VRF/routing-instance (e.g. DEFAULT, INET, VRF_SCRUB), NeighborKey holds
	// neighbor-address, PeerGroup holds peer-group-name, and AFI holds the
	// prefix-stripped afi-safi-name (e.g. IPV4_UNICAST). auth-password is
	// intentionally omitted and never decoded.
	BGPPeerAS                        Field = "bgp_peer_as"
	BGPLocalAS                       Field = "bgp_local_as"
	BGPPeerType                      Field = "bgp_peer_type"
	BGPPeerGroup                     Field = "bgp_peer_group"
	BGPDescription                   Field = "bgp_description"
	BGPSessionState                  Field = "bgp_session_state"
	BGPLastEstablished               Field = "bgp_last_established"
	BGPEstablishedTransitions        Field = "bgp_established_transitions"
	BGPUpdatesReceived               Field = "bgp_updates_received"
	BGPUpdatesSent                   Field = "bgp_updates_sent"
	BGPNotificationsReceived         Field = "bgp_notifications_received"
	BGPNotificationsSent             Field = "bgp_notifications_sent"
	BGPLastNotifErrorCodeReceived    Field = "bgp_last_notification_error_code_received"
	BGPLastNotifErrorSubcodeReceived Field = "bgp_last_notification_error_subcode_received"
	BGPLastNotifTimeReceived         Field = "bgp_last_notification_time_received"
	BGPLastNotifErrorCodeSent        Field = "bgp_last_notification_error_code_sent"
	BGPLastNotifErrorSubcodeSent     Field = "bgp_last_notification_error_subcode_sent"
	BGPLastNotifTimeSent             Field = "bgp_last_notification_time_sent"
	BGPQueueInput                    Field = "bgp_queue_input"
	BGPQueueOutput                   Field = "bgp_queue_output"
	BGPNegotiatedHoldTime            Field = "bgp_negotiated_hold_time"
	BGPPrefixesReceived              Field = "bgp_prefixes_received"
	BGPPrefixesAccepted              Field = "bgp_prefixes_accepted"
	BGPPrefixesInstalled             Field = "bgp_prefixes_installed"
	BGPPrefixesSent                  Field = "bgp_prefixes_sent"
	BGPAFISActive                    Field = "bgp_afi_safi_active"

	BGPGroupPeerType          Field = "bgp_group_peer_type"
	BGPGroupPeerAS            Field = "bgp_group_peer_as"
	BGPGroupPrefixesReceived  Field = "bgp_group_prefixes_received"
	BGPGroupPrefixesAccepted  Field = "bgp_group_prefixes_accepted"
	BGPGroupPrefixesInstalled Field = "bgp_group_prefixes_installed"
	BGPGroupPrefixesSent      Field = "bgp_group_prefixes_sent"
	BGPAFISEntity             Field = "bgp_afi_safi"

	// NIInterface maps a network-instance interface member (Key = id, e.g.
	// xe-0/1/2.100) to its base physical interface name (Str = xe-0/1/2).
	NIInterface Field = "ni_interface"

	// System identity leaves (DomainSystem, Interface == "").
	SysHostname            Field = "sys_hostname"
	SysSoftwareVersion     Field = "sys_software_version"
	SysBootTime            Field = "sys_boot_time"
	SysCurrentDatetime     Field = "sys_current_datetime"
	SysLastConfigTimestamp Field = "sys_last_config_timestamp"

	// Platform component identity and environmental leaves (DomainHardware, Interface == component name).
	CompEntity                    Field = "comp_entity"
	CompType                      Field = "comp_type"
	CompParent                    Field = "comp_parent"
	CompMfgName                   Field = "comp_mfg_name"
	CompPartNo                    Field = "comp_part_no"
	CompSerialNo                  Field = "comp_serial_no"
	CompHardwareVersion           Field = "comp_hardware_version"
	CompSoftwareVersion           Field = "comp_software_version"
	CompFirmwareVersion           Field = "comp_firmware_version"
	CompDescription               Field = "comp_description"
	CompLastRebootReason          Field = "comp_last_reboot_reason"
	CompLastRebootTime            Field = "comp_last_reboot_time"
	CompRedundantRole             Field = "comp_redundant_role"
	CompSwitchoverReady           Field = "comp_switchover_ready"
	CompLastSwitchoverTime        Field = "comp_last_switchover_time"
	CompLastSwitchoverReason      Field = "comp_last_switchover_reason"
	CompOperStatus                Field = "comp_oper_status"
	CompEmpty                     Field = "comp_empty"
	CompEquipFailure              Field = "comp_equipment_failure"
	CompEquipMismatch             Field = "comp_equipment_mismatch"
	CompMemoryAvailable           Field = "comp_memory_available"
	CompMemoryUtilized            Field = "comp_memory_utilized"
	CompAllocatedPower            Field = "comp_allocated_power"
	CompUsedPower                 Field = "comp_used_power"
	CompTempInstant               Field = "comp_temp_instant"
	CompTempAvg                   Field = "comp_temp_avg"
	CompTempMax                   Field = "comp_temp_max"
	CompTempAlarm                 Field = "comp_temp_alarm"
	CompTempAlarmThreshold        Field = "comp_temp_alarm_threshold"
	CompTempDescription           Field = "comp_temp_description"
	CompTempLowAlarmThreshold     Field = "comp_temp_low_alarm_threshold"
	CompTempLowWarnThreshold      Field = "comp_temp_low_warn_threshold"
	CompTempHighWarnThreshold     Field = "comp_temp_high_warn_threshold"
	CompTempHighAlarmThreshold    Field = "comp_temp_high_alarm_threshold"
	CompTempHighShutdownThreshold Field = "comp_temp_high_shutdown_threshold"
	PSUEnabled                    Field = "psu_enabled"
	PSUCapacity                   Field = "psu_capacity"
	PSUInputPower                 Field = "psu_input_power"
	PSUOutputPower                Field = "psu_output_power"
	PSUInputVoltage               Field = "psu_input_voltage"
	PSUOutputVoltage              Field = "psu_output_voltage"
	PSUInputCurrent               Field = "psu_input_current"
	PSUOutputCurrent              Field = "psu_output_current"
	PSUSlotEmpty                  Field = "psu_slot_empty"
	PSUNativeState                Field = "psu_native_state"
	FanSpeedRPM                   Field = "fan_speed_rpm"

	// BFD peer session leaves (DomainBFD). Interface holds interface[id] and
	// NeighborKey holds peer[local-discriminator].
	BFDSessionState         Field = "bfd_session_state"
	BFDRemoteSessionState   Field = "bfd_remote_session_state"
	BFDLocalDiag            Field = "bfd_local_diagnostic_code"
	BFDRemoteDiag           Field = "bfd_remote_diagnostic_code"
	BFDFailureTransitions   Field = "bfd_failure_transitions"
	BFDLastFailureTime      Field = "bfd_last_failure_time"
	BFDLocalAddress         Field = "bfd_local_address"
	BFDRemoteAddress        Field = "bfd_remote_address"
	BFDSubscribedProtocols  Field = "bfd_subscribed_protocols"
	BFDRemoteMinRxInterval  Field = "bfd_remote_min_rx_interval"
	BFDDesiredMinTxInterval Field = "bfd_desired_min_tx_interval"
	BFDDetectionMultiplier  Field = "bfd_detection_multiplier"

	// OSPFv2 adjacency leaves (DomainOSPF). Interface holds interface[id],
	// Area holds area[identifier], and NeighborKey holds neighbor[router-id].
	OSPFAdjState                  Field = "ospf_adjacency_state"
	OSPFStateChanges              Field = "ospf_state_changes"
	OSPFLastEstablished           Field = "ospf_last_established"
	OSPFUpSeconds                 Field = "ospf_up_seconds" // IOS XR native; no area, its list is not keyed by one
	OSPFPriority                  Field = "ospf_priority"
	OSPFDeadTime                  Field = "ospf_dead_time"
	OSPFRemoteAddress             Field = "ospf_remote_address"
	OSPFDesignatedRouter          Field = "ospf_designated_router"
	OSPFBackupDesignatedRouter    Field = "ospf_backup_designated_router"
	OSPFRetransmissionQueueLength Field = "ospf_retransmission_queue_length"

	AlarmID          Field = "alarm_id"
	AlarmResource    Field = "alarm_resource"
	AlarmSeverity    Field = "alarm_severity"
	AlarmText        Field = "alarm_text"
	AlarmTypeID      Field = "alarm_type_id"
	AlarmTimeCreated Field = "alarm_time_created"

	// Device CPU utilization leaves (DomainResources). NeighborKey holds cpu[index]
	// (e.g. "0", "ALL") while Interface and Extra stay empty/nil.
	CPUTotalInstant   Field = "cpu_total_instant"
	CPUTotalAvg       Field = "cpu_total_avg"
	CPUTotalMin       Field = "cpu_total_min"
	CPUTotalMax       Field = "cpu_total_max"
	CPUUserInstant    Field = "cpu_user_instant"
	CPUUserAvg        Field = "cpu_user_avg"
	CPUUserMin        Field = "cpu_user_min"
	CPUUserMax        Field = "cpu_user_max"
	CPUKernelInstant  Field = "cpu_kernel_instant"
	CPUKernelAvg      Field = "cpu_kernel_avg"
	CPUKernelMin      Field = "cpu_kernel_min"
	CPUKernelMax      Field = "cpu_kernel_max"
	CPUIdleInstant    Field = "cpu_idle_instant"
	CPUIdleAvg        Field = "cpu_idle_avg"
	CPUIdleMin        Field = "cpu_idle_min"
	CPUIdleMax        Field = "cpu_idle_max"
	CPUWaitInstant    Field = "cpu_wait_instant"
	CPUWaitAvg        Field = "cpu_wait_avg"
	CPUWaitMin        Field = "cpu_wait_min"
	CPUWaitMax        Field = "cpu_wait_max"
	CPUNiceInstant    Field = "cpu_nice_instant"
	CPUNiceAvg        Field = "cpu_nice_avg"
	CPUNiceMin        Field = "cpu_nice_min"
	CPUNiceMax        Field = "cpu_nice_max"
	CPUSoftIRQInstant Field = "cpu_soft_irq_instant"
	CPUSoftIRQAvg     Field = "cpu_soft_irq_avg"
	CPUSoftIRQMin     Field = "cpu_soft_irq_min"
	CPUSoftIRQMax     Field = "cpu_soft_irq_max"
	CPUHardIRQInstant Field = "cpu_hard_irq_instant"
	CPUHardIRQAvg     Field = "cpu_hard_irq_avg"
	CPUHardIRQMin     Field = "cpu_hard_irq_min"
	CPUHardIRQMax     Field = "cpu_hard_irq_max"

	// System memory leaves (DomainResources, Interface == "", Extra == nil).
	MemPhysical Field = "mem_physical"
	MemReserved Field = "mem_reserved"
	MemUsed     Field = "mem_used"
	MemFree     Field = "mem_free"

	// Component CPU utilization leaves (DomainResources, Interface == component name).
	CompCPUInstant Field = "comp_cpu_instant"
	CompCPUAvg     Field = "comp_cpu_avg"
	CompCPUMin     Field = "comp_cpu_min"
	CompCPUMax     Field = "comp_cpu_max"
	CompCPUEntity  Field = "comp_cpu"

	// IOS-XR native per-node memory summary leaves (DomainResources, Interface == node-name).
	NodeMemTotal    Field = "node_mem_total"
	NodeMemFree     Field = "node_mem_free"
	NodeMemFreeApp  Field = "node_mem_free_app"
	NodeMemReserved Field = "node_mem_reserved"
	NodeMemEntity   Field = "node_memory"

	// NTP system and server/peer leaves (DomainNTP).
	// Device-level OpenConfig /system/ntp/state (+ Arista augments) leave Interface, NeighborKey, and Extra empty/nil.
	NTPEnabled      Field = "ntp_enabled"
	NTPAuthEnabled  Field = "ntp_auth_enabled"
	NTPAuthMismatch Field = "ntp_auth_mismatch"
	NTPSystemPeer   Field = "ntp_system_peer"
	NTPSysEntity    Field = "ntp_sys"

	// OpenConfig /system/ntp/servers/server[address=X]/state and IOS-XR native peer leaves:
	// NeighborKey holds server/peer address; IOS-XR native observations carry Extra = &Scope{Key: node}.
	NTPServerAddress   Field = "ntp_server_address"
	NTPPort            Field = "ntp_port"
	NTPVersion         Field = "ntp_version"
	NTPAssociationType Field = "ntp_association_type"
	NTPIburst          Field = "ntp_iburst"
	NTPPrefer          Field = "ntp_prefer"
	NTPNetworkInstance Field = "ntp_network_instance"
	NTPStratum         Field = "ntp_stratum"
	NTPPollInterval    Field = "ntp_poll_interval"
	NTPRootDelay       Field = "ntp_root_delay"      // canonical seconds
	NTPRootDispersion  Field = "ntp_root_dispersion" // canonical seconds
	NTPOffset          Field = "ntp_offset"          // canonical seconds
	NTPServersEntity   Field = "ntp_servers"

	// IOS-XR native Cisco-IOS-XR-ip-ntp-oper node status & peer health leaves (Extra = &Scope{Key: node}).
	NTPSynced            Field = "ntp_synced"
	NTPSysStratum        Field = "ntp_sys_stratum"
	NTPSysOffset         Field = "ntp_sys_offset"          // canonical seconds
	NTPSysRootDelay      Field = "ntp_sys_root_delay"      // canonical seconds
	NTPSysRootDispersion Field = "ntp_sys_root_dispersion" // canonical seconds
	NTPIsSysPeer         Field = "ntp_is_sys_peer"
	NTPReachability      Field = "ntp_reachability"
	NTPPeerStatus        Field = "ntp_peer_status"

	// QoS output queue and PFC leaves (DomainQoS).
	// Interface holds interface name, NeighborKey holds queue name or PFC priority, Extra is nil.
	QoSQueueTransmitPkts    Field = "qos_queue_transmit_pkts"
	QoSQueueTransmitOctets  Field = "qos_queue_transmit_octets"
	QoSQueueDroppedPkts     Field = "qos_queue_dropped_pkts"
	QoSQueueDroppedOctets   Field = "qos_queue_dropped_octets"
	QoSQueueWREDDroppedPkts Field = "qos_queue_wred_dropped_pkts"
	QoSQueueECNMarkedPkts   Field = "qos_queue_ecn_marked_pkts"
	QoSQueueMaxLenBytes     Field = "qos_queue_max_len_bytes"
	QoSQueueAvgLenBytes     Field = "qos_queue_avg_len_bytes"
	QoSQueueEntity          Field = "qos_queue"
	QoSPFCRxPausePkts       Field = "qos_pfc_rx_pause_pkts"
	QoSPFCTxPausePkts       Field = "qos_pfc_tx_pause_pkts"
	QoSPFCWatchdogDetected  Field = "qos_pfc_watchdog_detected"
	QoSPFCWatchdogRestored  Field = "qos_pfc_watchdog_restored"
	QoSPFCEntity            Field = "qos_pfc"

	// ASIC / NPU pipeline counters and resource utilization leaves (DomainPipeline).
	// Interface holds the component/NPU name, NeighborKey holds the canonical allowlisted reason or resource, Extra is nil.
	PipelineDropCounter         Field = "pipeline_drop_counter"
	PipelineErrorCounter        Field = "pipeline_error_counter"
	PipelineControlPlaneCounter Field = "pipeline_control_plane_counter"
	PipelineFabricCounter       Field = "pipeline_fabric_counter"
	PipelineResourceUsed        Field = "pipeline_resource_used"
	PipelineResourceMax         Field = "pipeline_resource_max"
	PipelineResourceUtilPct     Field = "pipeline_resource_util_pct"
	PipelineComponentEntity     Field = "pipeline_component"

	// Forwarding / AFT summary and VRF health leaves (DomainForwarding).
	// Interface holds the network-instance name (DEFAULT, VRF_A, ...); Extra is nil on OpenConfig paths
	// and &Scope{Key: node, AFI: proto} on Cisco IOS-XR native fib-common-oper summaries.
	FwdNIType               Field = "fwd_ni_type"
	FwdNIEnabled            Field = "fwd_ni_enabled"
	FwdNIRouteDistinguisher Field = "fwd_ni_route_distinguisher"
	FwdNIDescription        Field = "fwd_ni_description"
	FwdAFTStateSynced       Field = "fwd_aft_state_synced"
	FwdIPv4UnicastEntries   Field = "fwd_ipv4_unicast_entries"
	FwdIPv6UnicastEntries   Field = "fwd_ipv6_unicast_entries"
	FwdMPLSEntries          Field = "fwd_mpls_entries"
	FwdNextHopEntries       Field = "fwd_next_hop_entries"
	FwdNextHopGroupEntries  Field = "fwd_next_hop_group_entries"
	FwdMACEntries           Field = "fwd_mac_entries"
	FwdFIBAnomalies         Field = "fwd_fib_anomalies"
	FwdNIEntity             Field = "fwd_ni"
	FwdIntfVRFName          Field = "fwd_intf_vrf_name"
	FwdIntfVRFID            Field = "fwd_intf_vrf_id"
	FwdIntfVRFEntity        Field = "fwd_intf_vrf"
	FwdEOSRouteBucket       Field = "fwd_eos_route_bucket"

	// EVPN instance (EVI) and Ethernet Segment (ESI) leaves (DomainEVPN).
	// EVI leaves key Interface by EVI ID (e.g. "403" or "l3:<brId>") with Extra == nil;
	// ESI leaves key NeighborKey by ESI identifier; EVPNVXLANEnabled is device-level (Interface == "").
	EVPNVNI                    Field = "evpn_vni"
	EVPNVlan                   Field = "evpn_vlan"
	EVPNVrf                    Field = "evpn_vrf"
	EVPNRouteDistinguisher     Field = "evpn_route_distinguisher"
	EVPNImportRT               Field = "evpn_import_rt"
	EVPNExportRT               Field = "evpn_export_rt"
	EVPNType2Routes            Field = "evpn_type2_routes"
	EVPNType3Routes            Field = "evpn_type3_routes"
	EVPNType5Routes            Field = "evpn_type5_routes"
	EVPNMacCount               Field = "evpn_mac_count"
	EVPNIpCount                Field = "evpn_ip_count"
	EVPNOperState              Field = "evpn_oper_state"
	EVPNEntity                 Field = "evpn_instance"
	EVPNVXLANEnabled           Field = "evpn_vxlan_enabled"
	EVPNESIState               Field = "evpn_esi_state"
	EVPNESIDesignatedForwarder Field = "evpn_esi_designated_forwarder"
	EVPNESIRedundancyMode      Field = "evpn_esi_redundancy_mode"
	EVPNESIInterface           Field = "evpn_esi_interface"
	EVPNESIEntity              Field = "evpn_esi"

	// VXLAN tunnel interface, VNI binding, and remote VTEP membership leaves (DomainVXLAN).
	// Tunnel leaves key Interface by VTI name (e.g. "Vxlan1") with Extra == nil.
	// VXLANVNIVlan keys NeighborKey by "vlan:" + vlan with Extra.Key = vlan;
	// VXLANVNIVrf keys NeighborKey by "vrf:" + vrf with Extra.NetworkInstance = vrf;
	// VXLANRemoteVTEP leaves Interface empty and sets NeighborKey = remote IP, Extra.Key = EOS tunnel type.
	VXLANOperState         Field = "vxlan_oper_state"
	VXLANAdminState        Field = "vxlan_admin_state"
	VXLANSourceInterface   Field = "vxlan_source_interface"
	VXLANSourceVTEP        Field = "vxlan_source_vtep"
	VXLANUDPPort           Field = "vxlan_udp_port"
	VXLANTunnelEntity      Field = "vxlan_tunnel"
	VXLANVNIVlan           Field = "vxlan_vni_vlan"
	VXLANVNIVrf            Field = "vxlan_vni_vrf"
	VXLANVNIOperState      Field = "vxlan_vni_oper_state"
	VXLANVNIFloodVTEPCount Field = "vxlan_vni_flood_vtep_count"
	VXLANRemoteVTEP        Field = "vxlan_remote_vtep"
)

// IsCounter reports whether the field is a cumulative counter (Uint carries it).
func (f Field) IsCounter() bool {
	return fieldSpecs[f].Kind == KindCounter
}

// Scope holds non-core identity qualifiers for domains that require more than
// (Device, Interface, NeighborKey). Hot interface, LLDP, hardware, system, and
// BFD observations leave Observation.Extra nil so the counter hot path allocates
// nothing extra.
type Scope struct {
	NetworkInstance string // bgp, ospf: network-instance / VRF name (DEFAULT, default, INET, ...)
	PeerGroup       string // bgp: peer-group-name for peer-group observations
	AFI             string // bgp: afi-safi-name with module prefix stripped (IPV4_UNICAST, IPV6_UNICAST, ...)
	Area            string // ospf: area identifier
	LSP             string // lsdb: the lsp-id
	Prefix          string // lsdb: an extended-ipv4-reachability prefix
	Key             string // lacp: bundle name; lsdb: innermost list key; bgp NIInterface: interface id (e.g. xe-0/1/2.100); ntp (IOS-XR): node name (e.g. 0/RP0/CPU0)
	Level           int    // isis/lsdb: IS-IS level-number
	Channel         int    // optics: physical channel index (-1 for module-level)
	ByInterface     bool   // optics: true when Interface is already the resolved interface name (Junos native)
}

// Observation is one normalized fact about one entity.
//
// Delete=true with an empty Field removes the entity (interface, one neighbor, or
// every neighbor of an interface when NeighborKey is empty in the LLDP domain; in
// the isis domain, the adjacencies selected by whichever of Interface, Scope.Level
// and NeighborKey are present, with "" and 0 meaning all; in the lsdb domain, the
// LSP, or every LSP of the level when Scope.LSP is "", of every level when
// Scope.Level is 0).
// Delete=true with an entity Field (lsdb/lacp, KindEntity) removes that entity:
// its router capability, the neighbour (NeighborKey) or prefix (Scope.Prefix),
// or their adjacency or prefix SID (Scope.Key), where "" means all of them.
// Delete=true with any other Field nulls that leaf; with LSDBSRGBLabel, Scope.Key
// selects the SRGB block ("" for all).
type Observation struct {
	Domain      Domain
	Device      string
	Interface   string
	NeighborKey string // neighbor identity within the domain: LLDP's device-generated list key, IS-IS's system-id, BGP's neighbor-address, BFD's local-discriminator, or OSPF's router-id
	Field       Field
	Str         string   // enums (module prefix stripped) and text
	Strs        []string // leaf-lists (ISISAreaAddresses, LagMembers, BFDSubscribedProtocols, and LSDB lists)
	DeviceTS    time.Time
	RecvTS      time.Time
	Extra       *Scope  // optional non-core identity qualifiers; nil on hot counter/interface/LLDP/system/hardware/BFD paths
	Uint        uint64  // counters, LLDPLastUpdate, MTU, CarrierTransitions, ISISUpTimestamp, numeric LSDB/BGP/BFD/OSPF/hardware leaves
	Float       float64 // decimal leaves (optical power, bias, thresholds, hardware sensors)
	Bool        bool    // boolean leaves (rx-los, tx-failure, LACP collecting/distributing, hardware alarms/flags)
	Delete      bool
}

// Scope returns the observation's optional scope, or Scope{Channel: -1} when
// Extra is nil so an omitted scope never collides with optical lane 0.
func (o Observation) Scope() Scope {
	if o.Extra == nil {
		return Scope{Channel: -1}
	}
	return *o.Extra
}

// Result is what one SubscribeResponse normalizes to.
type Result struct {
	Observations []Observation
	Sync         bool
	// Unmapped counts updates on paths NetStateX does not model (diagnostic only).
	Unmapped int
	// DecodeErrors counts values that did not fit their field's type.
	DecodeErrors int
	// FirstDecodeErr describes the first of them; zero when there are none.
	FirstDecodeErr DecodeErrorDetail
}

// DecodeErrorDetail says why a value was rejected. It never carries the payload:
// Reason is one of a fixed set of labels.
type DecodeErrorDetail struct {
	Field     Field
	ValueType string // TypedValue oneof name, "nil" or "other"
	Reason    string
}
