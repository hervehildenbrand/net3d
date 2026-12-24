package api

import (
	"strconv"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

// StreamStats carries per-domain ingest counters from the engine.
type StreamStats struct {
	Updates      uint64
	Unmapped     uint64
	Prefiltered  uint64
	DecodeErrors uint64
}

// EngineStats are NetStateX's own counters, exported alongside network metrics.
type EngineStats struct {
	Updates            uint64
	DecodeErrors       uint64
	Unmapped           uint64
	Prefiltered        uint64 // the part of Unmapped dropped before decoding
	Reconnects         uint64 // cumulative engine stream disconnections, monotonic across reloads
	ReconnectsByDevice map[string]uint64
	ByStream           map[string]StreamStats
	WebSocketClients   int
}

// StatsSource provides the current engine counters at scrape time.
type StatsSource interface{ EngineStats() EngineStats }

var ifLabels = []string{"device", "interface"}

func gauge(name, help string) *prometheus.Desc {
	return prometheus.NewDesc(name, help, ifLabels, nil)
}

var laneLabels = []string{"device", "interface", "channel"}

func laneGauge(name, help string) *prometheus.Desc {
	return prometheus.NewDesc(name, help, laneLabels, nil)
}

// domainCollector pairs one domain's Prometheus descriptors with its per-device
// scrape callback so Describe and Collect iterate the same table and a
// descriptor can never be added to one without the other.
type domainCollector struct {
	descs   []*prometheus.Desc
	collect func(ch chan<- prometheus.Metric, dev state.DeviceState)
}

// Collector exports current state to Prometheus. It reads the store during each
// scrape, so there is no series bookkeeping and no risk of exporting values the
// store no longer holds. Unknown values produce no series at all: a missing
// series means "not reported", which is different from zero.
type Collector struct {
	store     *state.Store
	domains   []domainCollector
	selfDescs []*prometheus.Desc
	selfFn    func(ch chan<- prometheus.Metric)
}

// NewCollector builds the collector; register it with a Prometheus registry.
func NewCollector(store *state.Store, stats StatsSource) *Collector {
	selfDescs, selfFn := newSelfCollector(store, stats)
	return &Collector{
		store: store,
		domains: []domainCollector{
			newFactsCollector(),
			newInterfaceCollector(store),
			newLLDPCollector(store),
			newOpticsCollector(store),
			newISISCollector(store),
			newBGPCollector(store),
			newBFDCollector(store),
			newOSPFCollector(store),
			newHardwareCollector(store),
			newAlarmsCollector(store),
			newResourcesCollector(store),
			newNTPCollector(store),
			newQoSCollector(store),
			newPipelineCollector(store),
			newForwardingCollector(store),
			newEVPNCollector(store),
			newVXLANCollector(store),
		},
		selfDescs: selfDescs,
		selfFn:    selfFn,
	}
}

// Describe implements prometheus.Collector.
func (c *Collector) Describe(ch chan<- *prometheus.Desc) {
	for _, dc := range c.domains {
		for _, d := range dc.descs {
			ch <- d
		}
	}
	for _, d := range c.selfDescs {
		ch <- d
	}
}

// Collect implements prometheus.Collector.
func (c *Collector) Collect(ch chan<- prometheus.Metric) {
	for _, d := range c.store.Devices() {
		for _, dc := range c.domains {
			dc.collect(ch, d)
		}
	}
	c.selfFn(ch)
}

func newFactsCollector() domainCollector {
	deviceInfo := prometheus.NewDesc("netstatex_device_info", "Live device identity learned from system and chassis telemetry; value is always 1.", []string{"device", "platform", "hostname", "software_version", "vendor", "model", "hardware_version"}, nil)
	deviceBootTime := prometheus.NewDesc("netstatex_device_boot_time_seconds", "Device last boot time as Unix epoch seconds.", []string{"device"}, nil)
	deviceLastConfig := prometheus.NewDesc("netstatex_device_last_config_timestamp_seconds", "Device last configuration change time as Unix epoch seconds.", []string{"device"}, nil)
	deviceClockSkew := prometheus.NewDesc("netstatex_device_clock_skew_seconds", "Device clock minus collector receive time in seconds.", []string{"device"}, nil)
	return domainCollector{
		descs: []*prometheus.Desc{deviceInfo, deviceBootTime, deviceLastConfig, deviceClockSkew},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			if d.Facts == nil {
				return
			}
			f := d.Facts
			ch <- prometheus.MustNewConstMetric(deviceInfo, prometheus.GaugeValue, 1,
				d.Name, d.Platform, f.Hostname, f.SoftwareVersion, f.Vendor, f.Model, f.HardwareVersion)
			labels := []string{d.Name}
			if f.BootTime != nil {
				send(ch, deviceBootTime, float64(f.BootTime.Unix()), labels)
			}
			if f.LastConfigChange != nil {
				send(ch, deviceLastConfig, float64(f.LastConfigChange.Unix()), labels)
			}
			sendFloat(ch, deviceClockSkew, f.ClockSkewSeconds, labels)
		},
	}
}

func newInterfaceCollector(store *state.Store) domainCollector {
	operState := gauge("network_interface_oper_state", "Interface operational state (1 = UP, 0 = anything else).")
	telemetryLive := gauge("network_interface_telemetry_live", "Whether telemetry for this interface is currently live (1) or not (0).")
	rxBps := gauge("network_interface_rx_bits_per_second", "Received bits per second.")
	txBps := gauge("network_interface_tx_bits_per_second", "Transmitted bits per second.")
	rxUtil := gauge("network_interface_rx_utilization_ratio", "Received traffic as a fraction of interface capacity.")
	txUtil := gauge("network_interface_tx_utilization_ratio", "Transmitted traffic as a fraction of interface capacity.")
	capacity := gauge("network_interface_capacity_bits_per_second", "Interface capacity in bits per second.")
	rxPps := gauge("network_interface_rx_packets_per_second", "Received packets per second.")
	txPps := gauge("network_interface_tx_packets_per_second", "Transmitted packets per second.")
	carrierTransitions := gauge("network_interface_carrier_transitions_total", "Link up/down transitions (cumulative device counter).")
	info := prometheus.NewDesc("network_interface_info", "Interface identity as labels; the value is always 1.", []string{"device", "interface", "description", "type"}, nil)
	lagMembers := gauge("network_interface_lag_member_count", "Configured member count of a LAG bundle.")
	lagActive := gauge("network_interface_lag_active_members", "Number of healthy active members in a LAG bundle.")
	lagMinLinks := gauge("network_interface_lag_min_links", "Configured minimum active links for a LAG bundle.")
	lagDegraded := gauge("network_interface_lag_degraded", "Whether the LAG bundle is degraded (1) or healthy (0).")
	rxBytes := gauge("network_interface_rx_bytes_total", "Received octets (cumulative device counter).")
	txBytes := gauge("network_interface_tx_bytes_total", "Transmitted octets (cumulative device counter).")
	rxPackets := gauge("network_interface_rx_packets_total", "Received packets (cumulative device counter).")
	txPackets := gauge("network_interface_tx_packets_total", "Transmitted packets (cumulative device counter).")
	rxErrors := gauge("network_interface_rx_errors_total", "Input errors (cumulative device counter).")
	txErrors := gauge("network_interface_tx_errors_total", "Output errors (cumulative device counter).")
	rxDiscards := gauge("network_interface_rx_discards_total", "Input discards (cumulative device counter).")
	txDiscards := gauge("network_interface_tx_discards_total", "Output discards (cumulative device counter).")
	rxFCSErrors := gauge("network_interface_rx_fcs_errors_total", "Received FCS errors (cumulative device counter).")
	rxFCSErrorsRate := gauge("network_interface_rx_fcs_errors_per_second", "Received FCS errors per second.")
	rxUnicastPkts := gauge("network_interface_rx_unicast_packets_total", "Received unicast packets (cumulative device counter).")
	rxUnicastPps := gauge("network_interface_rx_unicast_packets_per_second", "Received unicast packets per second.")
	txUnicastPkts := gauge("network_interface_tx_unicast_packets_total", "Transmitted unicast packets (cumulative device counter).")
	txUnicastPps := gauge("network_interface_tx_unicast_packets_per_second", "Transmitted unicast packets per second.")
	rxMulticastPkts := gauge("network_interface_rx_multicast_packets_total", "Received multicast packets (cumulative device counter).")
	rxMulticastPps := gauge("network_interface_rx_multicast_packets_per_second", "Received multicast packets per second.")
	txMulticastPkts := gauge("network_interface_tx_multicast_packets_total", "Transmitted multicast packets (cumulative device counter).")
	txMulticastPps := gauge("network_interface_tx_multicast_packets_per_second", "Transmitted multicast packets per second.")
	rxBroadcastPkts := gauge("network_interface_rx_broadcast_packets_total", "Received broadcast packets (cumulative device counter).")
	rxBroadcastPps := gauge("network_interface_rx_broadcast_packets_per_second", "Received broadcast packets per second.")
	txBroadcastPkts := gauge("network_interface_tx_broadcast_packets_total", "Transmitted broadcast packets (cumulative device counter).")
	txBroadcastPps := gauge("network_interface_tx_broadcast_packets_per_second", "Transmitted broadcast packets per second.")
	rxPausePkts := gauge("network_interface_rx_pause_packets_total", "Received pause frames (cumulative device counter).")
	rxPausePps := gauge("network_interface_rx_pause_packets_per_second", "Received pause frames per second.")
	txPausePkts := gauge("network_interface_tx_pause_packets_total", "Transmitted pause frames (cumulative device counter).")
	txPausePps := gauge("network_interface_tx_pause_packets_per_second", "Transmitted pause frames per second.")
	telemetryDelay := prometheus.NewDesc("netstatex_telemetry_delay_seconds", "How late the freshest interface counter sample arrived, against the device's best since its stream connected.", []string{"device"}, nil)
	return domainCollector{
		descs: []*prometheus.Desc{
			telemetryDelay, operState, telemetryLive, rxBps, txBps, rxUtil, txUtil, capacity,
			rxPps, txPps, carrierTransitions, info, lagMembers, lagActive, lagMinLinks, lagDegraded,
			rxBytes, txBytes, rxPackets, txPackets, rxErrors, txErrors, rxDiscards, txDiscards,
			rxFCSErrors, rxFCSErrorsRate,
			rxUnicastPkts, rxUnicastPps, txUnicastPkts, txUnicastPps,
			rxMulticastPkts, rxMulticastPps, txMulticastPkts, txMulticastPps,
			rxBroadcastPkts, rxBroadcastPps, txBroadcastPkts, txBroadcastPps,
			rxPausePkts, rxPausePps, txPausePkts, txPausePps,
		},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			if delay := d.Domains[semantic.DomainInterface].Delay; delay != nil {
				send(ch, telemetryDelay, delay.Seconds(), []string{d.Name})
			}
			ifs, _ := store.Interfaces(d.Name)
			for _, i := range ifs {
				labels := []string{i.Device, i.Name}
				send(ch, operState, boolValue(i.OperState == "UP"), labels)
				send(ch, telemetryLive, boolValue(i.TelemetryState == state.Live), labels)
				// Rates are absent while telemetry is stale or still initializing; raw
				// counters keep their last observed value so rate() stays meaningful.
				sendFloat(ch, rxBps, i.RxBps, labels)
				sendFloat(ch, txBps, i.TxBps, labels)
				sendRatio(ch, rxUtil, i.RxUtilization, labels)
				sendRatio(ch, txUtil, i.TxUtilization, labels)
				sendFloat(ch, rxPps, i.RxPps, labels)
				sendFloat(ch, txPps, i.TxPps, labels)
				sendFloat(ch, rxFCSErrorsRate, i.RxFCSErrorsRate, labels)
				sendFloat(ch, rxUnicastPps, i.RxUnicastPps, labels)
				sendFloat(ch, txUnicastPps, i.TxUnicastPps, labels)
				sendFloat(ch, rxMulticastPps, i.RxMulticastPps, labels)
				sendFloat(ch, txMulticastPps, i.TxMulticastPps, labels)
				sendFloat(ch, rxBroadcastPps, i.RxBroadcastPps, labels)
				sendFloat(ch, txBroadcastPps, i.TxBroadcastPps, labels)
				sendFloat(ch, rxPausePps, i.RxPausePps, labels)
				sendFloat(ch, txPausePps, i.TxPausePps, labels)
				sendUint(ch, capacity, i.CapacityBps, labels, prometheus.GaugeValue)
				sendUint(ch, rxBytes, i.RxOctets, labels, prometheus.CounterValue)
				sendUint(ch, txBytes, i.TxOctets, labels, prometheus.CounterValue)
				sendUint(ch, rxPackets, i.RxPkts, labels, prometheus.CounterValue)
				sendUint(ch, txPackets, i.TxPkts, labels, prometheus.CounterValue)
				sendUint(ch, rxErrors, i.RxErrors, labels, prometheus.CounterValue)
				sendUint(ch, txErrors, i.TxErrors, labels, prometheus.CounterValue)
				sendUint(ch, rxDiscards, i.RxDiscards, labels, prometheus.CounterValue)
				sendUint(ch, txDiscards, i.TxDiscards, labels, prometheus.CounterValue)
				sendUint(ch, rxFCSErrors, i.RxFCSErrors, labels, prometheus.CounterValue)
				sendUint(ch, rxUnicastPkts, i.RxUnicastPkts, labels, prometheus.CounterValue)
				sendUint(ch, txUnicastPkts, i.TxUnicastPkts, labels, prometheus.CounterValue)
				sendUint(ch, rxMulticastPkts, i.RxMulticastPkts, labels, prometheus.CounterValue)
				sendUint(ch, txMulticastPkts, i.TxMulticastPkts, labels, prometheus.CounterValue)
				sendUint(ch, rxBroadcastPkts, i.RxBroadcastPkts, labels, prometheus.CounterValue)
				sendUint(ch, txBroadcastPkts, i.TxBroadcastPkts, labels, prometheus.CounterValue)
				sendUint(ch, rxPausePkts, i.RxPausePkts, labels, prometheus.CounterValue)
				sendUint(ch, txPausePkts, i.TxPausePkts, labels, prometheus.CounterValue)
				sendUint(ch, carrierTransitions, i.CarrierTransitions, labels, prometheus.CounterValue)
				if i.LAG != nil {
					send(ch, lagMembers, float64(len(i.LAG.Members)), labels)
					send(ch, lagActive, float64(i.LAG.ActiveMembers), labels)
					sendUint(ch, lagMinLinks, i.LAG.MinLinks, labels, prometheus.GaugeValue)
					send(ch, lagDegraded, boolValue(i.LAG.Degraded), labels)
				}
				ch <- prometheus.MustNewConstMetric(info, prometheus.GaugeValue, 1, i.Device, i.Name, i.Description, i.Type)
			}
		},
	}
}

// newLLDPCollector exports only a count per local interface: neighbor identities
// would be unbounded label cardinality. Full neighbor data is in REST and WebSocket.
func newLLDPCollector(store *state.Store) domainCollector {
	neighborCount := gauge("network_lldp_neighbor_count", "Number of LLDP neighbors currently present on a local interface.")
	return domainCollector{
		descs: []*prometheus.Desc{neighborCount},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			ns, _ := store.Neighbors(d.Name)
			counts := map[string]int{}
			for _, n := range ns {
				if n.NeighborState == state.Present {
					counts[n.LocalInterface]++
				}
			}
			for iface, n := range counts {
				send(ch, neighborCount, float64(n), []string{d.Name, iface})
			}
		},
	}
}

func newOpticsCollector(store *state.Store) domainCollector {
	opticPresent := gauge("network_optic_present", "Whether a transceiver is present in the port (1) or not reported (absent series).")
	opticTemp := gauge("network_optic_temperature_celsius", "Transceiver DOM module temperature in degrees Celsius.")
	opticVoltage := gauge("network_optic_supply_voltage_volts", "Transceiver DOM supply voltage in volts.")
	opticFECCorr := gauge("network_optic_fec_corrected_bits_total", "Cumulative transceiver FEC corrected bits.")
	opticFECUncorr := gauge("network_optic_fec_uncorrectable_blocks_total", "Cumulative transceiver FEC uncorrectable blocks.")
	opticRx := laneGauge("network_optic_rx_power_dbm", "Received optical power per lane, dBm.")
	opticTx := laneGauge("network_optic_tx_power_dbm", "Transmitted optical power per lane, dBm.")
	opticBias := laneGauge("network_optic_laser_bias_ma", "Laser bias current per lane, mA.")
	opticLOS := laneGauge("network_optic_rx_los", "Loss of signal on the lane (1) or not (0).")
	opticTxFault := laneGauge("network_optic_tx_fault", "Transmitter fault on the lane (1) or not (0).")
	opticRxCDRLOL := laneGauge("network_optic_rx_cdr_lol", "Receiver CDR loss of lock on the lane (1) or not (0).")
	opticRxLowAlarm := laneGauge("network_optic_rx_low_alarm", "Received optical power low alarm on the lane (1) or not (0).")
	opticRxLowWarn := laneGauge("network_optic_rx_low_warn", "Received optical power low warning on the lane (1) or not (0).")
	opticRxHighAlarm := laneGauge("network_optic_rx_high_alarm", "Received optical power high alarm on the lane (1) or not (0).")
	opticRxHighWarn := laneGauge("network_optic_rx_high_warn", "Received optical power high warning on the lane (1) or not (0).")
	opticTxLowAlarm := laneGauge("network_optic_tx_low_alarm", "Transmitted optical power low alarm on the lane (1) or not (0).")
	opticTxLowWarn := laneGauge("network_optic_tx_low_warn", "Transmitted optical power low warning on the lane (1) or not (0).")
	opticTxHighAlarm := laneGauge("network_optic_tx_high_alarm", "Transmitted optical power high alarm on the lane (1) or not (0).")
	opticTxHighWarn := laneGauge("network_optic_tx_high_warn", "Transmitted optical power high warning on the lane (1) or not (0).")
	return domainCollector{
		descs: []*prometheus.Desc{
			opticPresent, opticTemp, opticVoltage, opticFECCorr, opticFECUncorr,
			opticRx, opticTx, opticBias,
			opticLOS, opticTxFault, opticRxCDRLOL,
			opticRxLowAlarm, opticRxLowWarn, opticRxHighAlarm, opticRxHighWarn,
			opticTxLowAlarm, opticTxLowWarn, opticTxHighAlarm, opticTxHighWarn,
		},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			os, _ := store.Optics(d.Name)
			for _, o := range os {
				ifL := []string{o.Device, o.Interface}
				send(ch, opticPresent, boolValue(o.Present), ifL)
				sendFloat(ch, opticTemp, o.TemperatureC, ifL)
				sendFloat(ch, opticVoltage, o.SupplyVoltageV, ifL)
				sendUint(ch, opticFECCorr, o.FECCorrectedBits, ifL, prometheus.CounterValue)
				sendUint(ch, opticFECUncorr, o.FECUncorrectableBlocks, ifL, prometheus.CounterValue)
				for _, l := range o.Channels {
					labels := []string{o.Device, o.Interface, strconv.Itoa(l.Index)}
					sendFloat(ch, opticRx, l.RxPowerDBm, labels)
					sendFloat(ch, opticTx, l.TxPowerDBm, labels)
					sendFloat(ch, opticBias, l.BiasMA, labels)
					sendBool(ch, opticLOS, l.RxLOS, labels)
					sendBool(ch, opticTxFault, l.TxFault, labels)
					sendBool(ch, opticRxCDRLOL, l.RxCDRLOL, labels)
					sendBool(ch, opticRxLowAlarm, l.RxLowAlarm, labels)
					sendBool(ch, opticRxLowWarn, l.RxLowWarn, labels)
					sendBool(ch, opticRxHighAlarm, l.RxHighAlarm, labels)
					sendBool(ch, opticRxHighWarn, l.RxHighWarn, labels)
					sendBool(ch, opticTxLowAlarm, l.TxLowAlarm, labels)
					sendBool(ch, opticTxLowWarn, l.TxLowWarn, labels)
					sendBool(ch, opticTxHighAlarm, l.TxHighAlarm, labels)
					sendBool(ch, opticTxHighWarn, l.TxHighWarn, labels)
				}
			}
		},
	}
}

func newISISCollector(store *state.Store) domainCollector {
	isisAdjUp := prometheus.NewDesc("network_isis_adjacency_up", "Whether the IS-IS adjacency is UP (1) or not (0).", []string{"device", "interface", "level", "system_id"}, nil)
	return domainCollector{
		descs: []*prometheus.Desc{isisAdjUp},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			as, _ := store.AdjacenciesRaw(d.Name)
			for _, a := range as {
				if a.State == string(state.Removed) {
					continue
				}
				labels := []string{a.Device, a.Interface, strconv.Itoa(a.Level), a.SystemID}
				send(ch, isisAdjUp, boolValue(a.State == "UP"), labels)
			}
		},
	}
}

type bgpPrefixDescs struct {
	received, accepted, installed, sent *prometheus.Desc
}

func sendBGPPrefixes(ch chan<- prometheus.Metric, d bgpPrefixDescs, p state.BGPPrefixes, labels []string) {
	sendUint(ch, d.received, p.Received, labels, prometheus.GaugeValue)
	sendUint(ch, d.accepted, p.Accepted, labels, prometheus.GaugeValue)
	sendUint(ch, d.installed, p.Installed, labels, prometheus.GaugeValue)
	sendUint(ch, d.sent, p.Sent, labels, prometheus.GaugeValue)
}

func newBGPCollector(store *state.Store) domainCollector {
	nbrLabels := []string{"device", "network_instance", "neighbor", "peer_as", "peer_group"}
	nbrAFILabels := []string{"device", "network_instance", "neighbor", "afi_safi"}
	groupAFILabels := []string{"device", "network_instance", "peer_group", "afi_safi"}

	nbrState := prometheus.NewDesc("network_bgp_neighbor_state", "Whether the BGP neighbor session is ESTABLISHED (1) or not (0).", nbrLabels, nil)
	nbrTransitions := prometheus.NewDesc("network_bgp_neighbor_transitions_total", "Cumulative BGP neighbor transitions into ESTABLISHED state.", nbrLabels, nil)
	nbrNotifRx := prometheus.NewDesc("network_bgp_neighbor_notifications_received_total", "Cumulative BGP NOTIFICATION messages received from a neighbor.", nbrLabels, nil)
	nbrNotifSent := prometheus.NewDesc("network_bgp_neighbor_notifications_sent_total", "Cumulative BGP NOTIFICATION messages sent to a neighbor.", nbrLabels, nil)
	nbrQueueIn := prometheus.NewDesc("network_bgp_neighbor_queue_input", "Messages queued on a BGP neighbor input queue.", nbrLabels, nil)
	nbrQueueOut := prometheus.NewDesc("network_bgp_neighbor_queue_output", "Messages queued on a BGP neighbor output queue.", nbrLabels, nil)

	nbrPrefixes := bgpPrefixDescs{
		received:  prometheus.NewDesc("network_bgp_neighbor_prefixes_received", "BGP prefixes received from a neighbor and AFI/SAFI.", nbrAFILabels, nil),
		accepted:  prometheus.NewDesc("network_bgp_neighbor_prefixes_accepted", "BGP prefixes accepted from a neighbor and AFI/SAFI.", nbrAFILabels, nil),
		installed: prometheus.NewDesc("network_bgp_neighbor_prefixes_installed", "BGP prefixes installed from a neighbor and AFI/SAFI.", nbrAFILabels, nil),
		sent:      prometheus.NewDesc("network_bgp_neighbor_prefixes_sent", "BGP prefixes advertised to a neighbor and AFI/SAFI.", nbrAFILabels, nil),
	}

	groupPrefixes := bgpPrefixDescs{
		received:  prometheus.NewDesc("network_bgp_peer_group_prefixes_received", "BGP prefixes received by a peer-group and AFI/SAFI.", groupAFILabels, nil),
		accepted:  prometheus.NewDesc("network_bgp_peer_group_prefixes_accepted", "BGP prefixes accepted by a peer-group and AFI/SAFI.", groupAFILabels, nil),
		installed: prometheus.NewDesc("network_bgp_peer_group_prefixes_installed", "BGP prefixes installed by a peer-group and AFI/SAFI.", groupAFILabels, nil),
		sent:      prometheus.NewDesc("network_bgp_peer_group_prefixes_sent", "BGP prefixes advertised by a peer-group and AFI/SAFI.", groupAFILabels, nil),
	}

	return domainCollector{
		descs: []*prometheus.Desc{
			nbrState, nbrTransitions, nbrNotifRx, nbrNotifSent, nbrQueueIn, nbrQueueOut,
			nbrPrefixes.received, nbrPrefixes.accepted, nbrPrefixes.installed, nbrPrefixes.sent,
			groupPrefixes.received, groupPrefixes.accepted, groupPrefixes.installed, groupPrefixes.sent,
		},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			ns, _ := store.BGPNeighbors(d.Name)
			for _, n := range ns {
				peerAS := ""
				if n.PeerAS != nil {
					peerAS = strconv.FormatUint(*n.PeerAS, 10)
				}
				labels := []string{n.Device, n.NetworkInstance, n.NeighborAddress, peerAS, n.PeerGroup}
				if n.SessionState != "" {
					send(ch, nbrState, boolValue(n.SessionState == "ESTABLISHED"), labels)
				}
				sendUint(ch, nbrTransitions, n.EstablishedTransitions, labels, prometheus.CounterValue)
				sendUint(ch, nbrNotifRx, n.NotificationsReceived, labels, prometheus.CounterValue)
				sendUint(ch, nbrNotifSent, n.NotificationsSent, labels, prometheus.CounterValue)
				sendUint(ch, nbrQueueIn, n.QueueInput, labels, prometheus.GaugeValue)
				sendUint(ch, nbrQueueOut, n.QueueOutput, labels, prometheus.GaugeValue)
				for afi, p := range n.AFISAFIs {
					sendBGPPrefixes(ch, nbrPrefixes, p, []string{n.Device, n.NetworkInstance, n.NeighborAddress, afi})
				}
			}

			pgs, _ := store.BGPPeerGroupsRaw(d.Name)
			for _, g := range pgs {
				for afi, p := range g.AFISAFIs {
					sendBGPPrefixes(ch, groupPrefixes, p, []string{g.Device, g.NetworkInstance, g.PeerGroup, afi})
				}
			}
		},
	}
}

func newBFDCollector(store *state.Store) domainCollector {
	bfdSessionUp := prometheus.NewDesc("network_bfd_session_up", "Whether the BFD peer session is UP (1) or not (0).", []string{"device", "interface", "discriminator"}, nil)
	bfdFailureTransitions := prometheus.NewDesc("network_bfd_failure_transitions_total", "Cumulative BFD session failure transitions.", []string{"device", "interface", "discriminator"}, nil)
	return domainCollector{
		descs: []*prometheus.Desc{bfdSessionUp, bfdFailureTransitions},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			ss, _ := store.BFDSessions(d.Name)
			for _, s := range ss {
				if s.SessionState == string(state.Removed) {
					continue
				}
				labels := []string{s.Device, s.Interface, s.LocalDiscriminator}
				send(ch, bfdSessionUp, boolValue(s.SessionState == "UP"), labels)
				sendUint(ch, bfdFailureTransitions, s.FailureTransitions, labels, prometheus.CounterValue)
			}
		},
	}
}

func newOSPFCollector(store *state.Store) domainCollector {
	ospfAdjUp := prometheus.NewDesc("network_ospf_adjacency_up", "Whether the OSPF adjacency is FULL or TWO_WAY (1) or not (0).", []string{"device", "interface", "area", "neighbor_router_id"}, nil)
	return domainCollector{
		descs: []*prometheus.Desc{ospfAdjUp},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			as, _ := store.OSPFAdjacencies(d.Name)
			if len(as) == 0 {
				return
			}
			type ospfPromKey struct{ iface, area, rid string }
			seen := make(map[ospfPromKey]float64, len(as))
			order := make([]ospfPromKey, 0, len(as))
			for _, a := range as {
				if a.State == string(state.Removed) {
					continue
				}
				k := ospfPromKey{a.Interface, a.Area, a.NeighborRouterID}
				v := boolValue(a.State == "FULL" || a.State == "TWO_WAY")
				if prev, ok := seen[k]; ok {
					if v < prev {
						seen[k] = v
					}
					continue
				}
				seen[k] = v
				order = append(order, k)
			}
			for _, k := range order {
				send(ch, ospfAdjUp, seen[k], []string{d.Name, k.iface, k.area, k.rid})
			}
		},
	}
}

func newHardwareCollector(store *state.Store) domainCollector {
	devicePowerW := prometheus.NewDesc("network_device_power_watts", "Live total device power draw in watts.", []string{"device"}, nil)
	psuPowerW := prometheus.NewDesc("network_psu_power_watts", "Live power supply unit draw in watts.", []string{"device", "psu"}, nil)
	psuInputCurrentA := prometheus.NewDesc("network_psu_input_current_amps", "Power supply unit input current in amperes.", []string{"device", "psu"}, nil)
	psuOutputCurrentA := prometheus.NewDesc("network_psu_output_current_amps", "Power supply unit output current in amperes.", []string{"device", "psu"}, nil)
	psuHealthy := prometheus.NewDesc("network_psu_healthy", "Whether the power supply unit is healthy (1) or faulted (0).", []string{"device", "psu"}, nil)
	fanSpeedRPM := prometheus.NewDesc("network_fan_speed_rpm", "Fan rotational speed in RPM.", []string{"device", "fan"}, nil)
	fanHealthy := prometheus.NewDesc("network_fan_healthy", "Whether the fan is healthy (1) or faulted (0).", []string{"device", "fan"}, nil)
	tempCelsius := prometheus.NewDesc("network_temperature_celsius", "Current hardware temperature reading in degrees Celsius.", []string{"device", "sensor"}, nil)
	tempAlarm := prometheus.NewDesc("network_temperature_alarm", "Whether the temperature sensor is currently in alarm (1) or normal (0).", []string{"device", "sensor"}, nil)
	tempHighWarn := prometheus.NewDesc("network_temperature_high_warn_celsius", "Hardware temperature high warning threshold in degrees Celsius.", []string{"device", "sensor"}, nil)
	tempHighAlarm := prometheus.NewDesc("network_temperature_high_alarm_celsius", "Hardware temperature high alarm threshold in degrees Celsius.", []string{"device", "sensor"}, nil)
	tempLowWarn := prometheus.NewDesc("network_temperature_low_warn_celsius", "Hardware temperature low warning threshold in degrees Celsius.", []string{"device", "sensor"}, nil)
	tempLowAlarm := prometheus.NewDesc("network_temperature_low_alarm_celsius", "Hardware temperature low alarm threshold in degrees Celsius.", []string{"device", "sensor"}, nil)
	hwSwitchoverReady := prometheus.NewDesc("network_hardware_switchover_ready", "Whether the hardware component is ready for redundancy switchover (1) or not (0).", []string{"device", "component"}, nil)
	hwEquipMismatch := prometheus.NewDesc("network_hardware_equipment_mismatch", "Whether the hardware component has an equipment mismatch (1) or not (0).", []string{"device", "component"}, nil)
	hwLastSwitchover := prometheus.NewDesc("network_hardware_last_switchover_timestamp_seconds", "Component last redundancy switchover time as Unix epoch seconds.", []string{"device", "component"}, nil)
	hwLastReboot := prometheus.NewDesc("network_hardware_last_reboot_timestamp_seconds", "Component last reboot time as Unix epoch seconds.", []string{"device", "component"}, nil)
	compMemAvail := prometheus.NewDesc("network_component_memory_available_bytes", "Available component memory in bytes.", []string{"device", "component"}, nil)
	compMemUtil := prometheus.NewDesc("network_component_memory_utilized_bytes", "Utilized component memory in bytes.", []string{"device", "component"}, nil)
	return domainCollector{
		descs: []*prometheus.Desc{
			devicePowerW, psuPowerW, psuInputCurrentA, psuOutputCurrentA, psuHealthy,
			fanSpeedRPM, fanHealthy, tempCelsius, tempAlarm,
			tempHighWarn, tempHighAlarm, tempLowWarn, tempLowAlarm,
			hwSwitchoverReady, hwEquipMismatch, hwLastSwitchover, hwLastReboot,
			compMemAvail, compMemUtil,
		},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			hw, ok := store.Hardware(d.Name)
			if !ok {
				return
			}
			sendFloat(ch, devicePowerW, hw.TotalPowerW, []string{hw.Device})
			for _, p := range hw.PSUs {
				if p.Empty != nil && *p.Empty {
					continue
				}
				labels := []string{hw.Device, p.Name}
				send(ch, psuHealthy, boolValue(!p.Fault), labels)
				pw := p.InputPowerW
				if pw == nil {
					pw = p.OutputPowerW
				}
				if pw == nil {
					pw = p.UsedPowerW
				}
				sendFloat(ch, psuPowerW, pw, labels)
				sendFloat(ch, psuInputCurrentA, p.InputCurrentA, labels)
				sendFloat(ch, psuOutputCurrentA, p.OutputCurrentA, labels)
			}
			for _, f := range hw.Fans {
				if f.Empty != nil && *f.Empty {
					continue
				}
				labels := []string{hw.Device, f.Name}
				send(ch, fanHealthy, boolValue(!f.Fault), labels)
				sendUint(ch, fanSpeedRPM, f.SpeedRPM, labels, prometheus.GaugeValue)
			}
			for _, ts := range hw.TempSensors {
				labels := []string{hw.Device, ts.Name}
				send(ch, tempCelsius, ts.InstantC, labels)
				if ts.Alarm != nil {
					send(ch, tempAlarm, boolValue(*ts.Alarm), labels)
				}
				sendFloat(ch, tempHighWarn, ts.HighWarnC, labels)
				sendFloat(ch, tempHighAlarm, ts.HighAlarmC, labels)
				sendFloat(ch, tempLowWarn, ts.LowWarnC, labels)
				sendFloat(ch, tempLowAlarm, ts.LowAlarmC, labels)
			}
			for _, m := range hw.Modules {
				labels := []string{hw.Device, m.Name}
				if m.SwitchoverReady != nil {
					send(ch, hwSwitchoverReady, boolValue(*m.SwitchoverReady), labels)
				}
				if m.EquipmentMismatch != nil {
					send(ch, hwEquipMismatch, boolValue(*m.EquipmentMismatch), labels)
				}
				if m.LastSwitchoverTime != nil {
					send(ch, hwLastSwitchover, float64(m.LastSwitchoverTime.Unix()), labels)
				}
				if m.LastRebootTime != nil {
					send(ch, hwLastReboot, float64(m.LastRebootTime.Unix()), labels)
				}
				sendUint(ch, compMemAvail, m.MemoryAvailableBytes, labels, prometheus.GaugeValue)
				sendUint(ch, compMemUtil, m.MemoryUtilizedBytes, labels, prometheus.GaugeValue)
			}
		},
	}
}

func newSelfCollector(store *state.Store, stats StatsSource) ([]*prometheus.Desc, func(ch chan<- prometheus.Metric)) {
	devicesTotal := prometheus.NewDesc("netstatex_devices_total", "Configured devices.", nil, nil)
	devicesConnected := prometheus.NewDesc("netstatex_devices_connected", "Devices with at least one live telemetry domain.", nil, nil)
	devicesStale := prometheus.NewDesc("netstatex_stale_devices", "Devices with at least one stale telemetry domain.", nil, nil)
	updates := prometheus.NewDesc("netstatex_telemetry_updates_total", "Telemetry notifications received from devices.", nil, nil)
	decodeErrors := prometheus.NewDesc("netstatex_telemetry_decode_errors_total", "Telemetry values that could not be decoded.", nil, nil)
	unmapped := prometheus.NewDesc("netstatex_telemetry_unmapped_total", "Telemetry updates on paths NetStateX does not model.", nil, nil)
	prefiltered := prometheus.NewDesc("netstatex_telemetry_prefiltered_total", "Telemetry updates on unmodelled paths dropped before decoding; also counted in netstatex_telemetry_unmapped_total.", nil, nil)
	reconnects := prometheus.NewDesc("netstatex_gnmi_reconnects_total", "gNMI stream disconnections that triggered a reconnect, per device.", []string{"device"}, nil)
	wsClients := prometheus.NewDesc("netstatex_websocket_clients", "Connected WebSocket clients.", nil, nil)
	descs := []*prometheus.Desc{
		devicesTotal, devicesConnected, devicesStale,
		updates, decodeErrors, unmapped, prefiltered, reconnects, wsClients,
	}
	collect := func(ch chan<- prometheus.Metric) {
		h := store.Health()
		send(ch, devicesTotal, float64(h.Total), nil)
		send(ch, devicesConnected, float64(h.Live), nil)
		send(ch, devicesStale, float64(h.Stale), nil)
		if stats == nil {
			return
		}
		s := stats.EngineStats()
		ch <- prometheus.MustNewConstMetric(updates, prometheus.CounterValue, float64(s.Updates))
		ch <- prometheus.MustNewConstMetric(decodeErrors, prometheus.CounterValue, float64(s.DecodeErrors))
		ch <- prometheus.MustNewConstMetric(unmapped, prometheus.CounterValue, float64(s.Unmapped))
		ch <- prometheus.MustNewConstMetric(prefiltered, prometheus.CounterValue, float64(s.Prefiltered))
		for device, n := range s.ReconnectsByDevice {
			ch <- prometheus.MustNewConstMetric(reconnects, prometheus.CounterValue, float64(n), device)
		}
		send(ch, wsClients, float64(s.WebSocketClients), nil)
	}
	return descs, collect
}

func send(ch chan<- prometheus.Metric, d *prometheus.Desc, v float64, labels []string) {
	ch <- prometheus.MustNewConstMetric(d, prometheus.GaugeValue, v, labels...)
}

func sendFloat(ch chan<- prometheus.Metric, d *prometheus.Desc, v *float64, labels []string) {
	if v != nil {
		send(ch, d, *v, labels)
	}
}

func sendBool(ch chan<- prometheus.Metric, d *prometheus.Desc, v *bool, labels []string) {
	if v != nil {
		send(ch, d, boolValue(*v), labels)
	}
}

// sendRatio converts a percentage into the 0..1 ratio Prometheus conventions expect.
func sendRatio(ch chan<- prometheus.Metric, d *prometheus.Desc, pct *float64, labels []string) {
	if pct != nil {
		send(ch, d, *pct/100, labels)
	}
}

func sendUint(ch chan<- prometheus.Metric, d *prometheus.Desc, v *uint64, labels []string, t prometheus.ValueType) {
	if v != nil {
		ch <- prometheus.MustNewConstMetric(d, t, float64(*v), labels...)
	}
}

func boolValue(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

var alarmSeverityNames = [5]string{"CRITICAL", "MAJOR", "MINOR", "WARNING", "UNKNOWN"}

func canonicalAlarmSeverityIdx(sev string) int {
	switch sev {
	case "CRITICAL":
		return 0
	case "MAJOR":
		return 1
	case "MINOR":
		return 2
	case "WARNING":
		return 3
	default:
		return 4
	}
}

func newAlarmsCollector(store *state.Store) domainCollector {
	desc := prometheus.NewDesc(
		"network_device_alarms_active",
		"Number of currently active device alarms by device and severity.",
		[]string{"device", "severity"},
		nil,
	)
	return domainCollector{
		descs: []*prometheus.Desc{desc},
		collect: func(ch chan<- prometheus.Metric, dev state.DeviceState) {
			alarms, ok := store.Alarms(dev.Name)
			if !ok {
				return
			}
			var counts [5]int
			for _, a := range alarms {
				if a.State != "ACTIVE" {
					continue
				}
				counts[canonicalAlarmSeverityIdx(a.Severity)]++
			}
			for i, n := range counts {
				if n == 0 {
					continue
				}
				ch <- prometheus.MustNewConstMetric(
					desc,
					prometheus.GaugeValue,
					float64(n),
					dev.Name,
					alarmSeverityNames[i],
				)
			}
		},
	}
}

func newResourcesCollector(store *state.Store) domainCollector {
	devLabels := []string{"device"}
	compLabels := []string{"device", "component"}
	cpuUtil := prometheus.NewDesc("network_device_cpu_utilization_ratio", "Device aggregate CPU utilization as a fraction (0..1).", devLabels, nil)
	compCPUUtil := prometheus.NewDesc("network_component_cpu_utilization_ratio", "Hardware component CPU utilization as a fraction (0..1).", compLabels, nil)
	memTotal := prometheus.NewDesc("network_device_memory_total_bytes", "Total device physical memory in bytes.", devLabels, nil)
	memUsed := prometheus.NewDesc("network_device_memory_used_bytes", "Used device memory in bytes.", devLabels, nil)
	memFree := prometheus.NewDesc("network_device_memory_free_bytes", "Free device memory in bytes.", devLabels, nil)
	memUtil := prometheus.NewDesc("network_device_memory_utilization_ratio", "Device memory utilization as a fraction (0..1).", devLabels, nil)
	return domainCollector{
		descs: []*prometheus.Desc{cpuUtil, compCPUUtil, memTotal, memUsed, memFree, memUtil},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			res, ok := store.Resources(d.Name)
			if !ok {
				return
			}
			labels := []string{res.Device}
			sendRatio(ch, cpuUtil, res.CPUTotalPct, labels)
			for _, cc := range res.ComponentCPUs {
				pct := cc.InstantPct
				if pct == nil {
					pct = cc.AvgPct
				}
				sendRatio(ch, compCPUUtil, pct, []string{res.Device, cc.Name})
			}
			sendUint(ch, memTotal, res.Memory.TotalBytes, labels, prometheus.GaugeValue)
			sendUint(ch, memUsed, res.Memory.UsedBytes, labels, prometheus.GaugeValue)
			sendUint(ch, memFree, res.Memory.FreeBytes, labels, prometheus.GaugeValue)
			sendRatio(ch, memUtil, res.Memory.UtilizationPct, labels)
		},
	}
}

func newNTPCollector(store *state.Store) domainCollector {
	devLabels := []string{"device"}
	srvLabels := []string{"device", "server"}
	ntpSync := prometheus.NewDesc("network_ntp_synchronized", "Whether the device clock is synchronized via NTP (1) or not (0).", devLabels, nil)
	ntpStratum := prometheus.NewDesc("network_ntp_stratum", "Device NTP stratum level.", devLabels, nil)
	ntpOffset := prometheus.NewDesc("network_ntp_offset_seconds", "Clock offset between the device and its active NTP peer in seconds.", devLabels, nil)
	srvStratum := prometheus.NewDesc("network_ntp_server_stratum", "NTP server stratum level.", srvLabels, nil)
	srvOffset := prometheus.NewDesc("network_ntp_server_offset_seconds", "Clock offset to a specific NTP server in seconds.", srvLabels, nil)
	srvReachable := prometheus.NewDesc("network_ntp_server_reachable", "Whether the NTP server is reachable (1) or unreachable (0).", srvLabels, nil)
	return domainCollector{
		descs: []*prometheus.Desc{ntpSync, ntpStratum, ntpOffset, srvStratum, srvOffset, srvReachable},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			ntp, ok := store.NTP(d.Name)
			if !ok || !ntp.HasData() {
				return
			}
			labels := []string{ntp.Device}
			sendBool(ch, ntpSync, ntp.Synchronized, labels)
			sendUint(ch, ntpStratum, ntp.Stratum, labels, prometheus.GaugeValue)
			sendFloat(ch, ntpOffset, ntp.OffsetSeconds, labels)
			for _, srv := range ntp.Servers {
				sl := []string{ntp.Device, srv.Address}
				sendUint(ch, srvStratum, srv.Stratum, sl, prometheus.GaugeValue)
				sendFloat(ch, srvOffset, srv.OffsetSeconds, sl)
				sendBool(ch, srvReachable, srv.Reachable, sl)
			}
		},
	}
}

func newQoSCollector(store *state.Store) domainCollector {
	qLabels := []string{"device", "interface", "queue"}
	pLabels := []string{"device", "interface", "priority"}
	qTotal := prometheus.NewDesc("network_qos_queues_total", "Total output queues tracked on a device.", []string{"device"}, nil)
	qDroppedPkts := prometheus.NewDesc("network_qos_queue_dropped_packets_total", "Cumulative output queue dropped packets.", qLabels, nil)
	qDroppedPps := prometheus.NewDesc("network_qos_queue_dropped_packets_per_second", "Current output queue packet drop rate.", qLabels, nil)
	qDroppedBytes := prometheus.NewDesc("network_qos_queue_dropped_bytes_total", "Cumulative output queue dropped bytes.", qLabels, nil)
	qWREDDropped := prometheus.NewDesc("network_qos_queue_wred_dropped_packets_total", "Cumulative output queue WRED-dropped packets.", qLabels, nil)
	qECNMarked := prometheus.NewDesc("network_qos_queue_ecn_marked_packets_total", "Cumulative output queue ECN-marked packets.", qLabels, nil)
	qMaxLen := prometheus.NewDesc("network_qos_queue_max_length_bytes", "Maximum observed output queue buffer depth in bytes.", qLabels, nil)
	pfcRxPause := prometheus.NewDesc("network_qos_pfc_rx_pause_packets_total", "Cumulative PFC pause frames received per priority.", pLabels, nil)
	pfcTxPause := prometheus.NewDesc("network_qos_pfc_tx_pause_packets_total", "Cumulative PFC pause frames transmitted per priority.", pLabels, nil)
	pfcWatchdog := prometheus.NewDesc("network_qos_pfc_watchdog_detected_total", "Cumulative PFC watchdog storm detections per priority.", pLabels, nil)
	return domainCollector{
		descs: []*prometheus.Desc{
			qTotal, qDroppedPkts, qDroppedPps, qDroppedBytes, qWREDDropped, qECNMarked, qMaxLen,
			pfcRxPause, pfcTxPause, pfcWatchdog,
		},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			// Request dropsOnly=true so Prometheus scrapes skip deep-copying
			// and sorting hundreds of thousands of idle zero-drop queues/PFC
			// rows while keeping QueuesTotal exact across the fleet.
			q, ok := store.QoSFiltered(d.Name, true)
			if !ok || !q.HasData() {
				return
			}
			queuesTotal := q.QueuesTotal
			if queuesTotal == 0 {
				queuesTotal = len(q.Queues)
			}
			send(ch, qTotal, float64(queuesTotal), []string{q.Device})
			for _, queue := range q.Queues {
				ql := []string{q.Device, queue.Interface, queue.Queue}
				sendUint(ch, qDroppedPkts, queue.DroppedPkts, ql, prometheus.CounterValue)
				sendFloat(ch, qDroppedPps, queue.DroppedPps, ql)
				sendUint(ch, qDroppedBytes, queue.DroppedOctets, ql, prometheus.CounterValue)
				sendUint(ch, qWREDDropped, queue.WREDDroppedPkts, ql, prometheus.CounterValue)
				sendUint(ch, qECNMarked, queue.ECNMarkedPkts, ql, prometheus.CounterValue)
				sendUint(ch, qMaxLen, queue.MaxLenBytes, ql, prometheus.GaugeValue)
			}
			for _, p := range q.PFC {
				pl := []string{q.Device, p.Interface, p.Priority}
				sendUint(ch, pfcRxPause, p.RxPausePkts, pl, prometheus.CounterValue)
				sendUint(ch, pfcTxPause, p.TxPausePkts, pl, prometheus.CounterValue)
				sendUint(ch, pfcWatchdog, p.WatchdogDetected, pl, prometheus.CounterValue)
			}
		},
	}
}

func newPipelineCollector(store *state.Store) domainCollector {
	reasonLabels := []string{"device", "component", "reason"}
	resLabels := []string{"device", "component", "resource"}
	dropsTotal := prometheus.NewDesc("network_pipeline_drops_total", "Cumulative ASIC/NPU pipeline drops per reason.", reasonLabels, nil)
	dropsRate := prometheus.NewDesc("network_pipeline_drops_per_second", "Current ASIC/NPU pipeline drop rate per reason.", reasonLabels, nil)
	errorsTotal := prometheus.NewDesc("network_pipeline_errors_total", "Cumulative ASIC/NPU hardware errors per reason.", reasonLabels, nil)
	errorsRate := prometheus.NewDesc("network_pipeline_errors_per_second", "Current ASIC/NPU hardware error rate per reason.", reasonLabels, nil)
	resUsed := prometheus.NewDesc("network_pipeline_resource_used", "Current entries or bytes used in an ASIC/NPU hardware table or memory pool.", resLabels, nil)
	resMax := prometheus.NewDesc("network_pipeline_resource_max", "Maximum capacity of an ASIC/NPU hardware table or memory pool.", resLabels, nil)
	resUtil := prometheus.NewDesc("network_pipeline_resource_utilization_ratio", "ASIC/NPU hardware table or memory pool utilization as a fraction (0..1).", resLabels, nil)
	return domainCollector{
		descs: []*prometheus.Desc{dropsTotal, dropsRate, errorsTotal, errorsRate, resUsed, resMax, resUtil},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			p, ok := store.Pipeline(d.Name)
			if !ok || !p.HasData() {
				return
			}
			for _, comp := range p.Components {
				for _, dr := range comp.Drops {
					l := []string{p.Device, comp.Component, dr.Reason}
					sendUint(ch, dropsTotal, dr.Count, l, prometheus.CounterValue)
					sendFloat(ch, dropsRate, dr.RatePerSec, l)
				}
				for _, er := range comp.Errors {
					l := []string{p.Device, comp.Component, er.Reason}
					sendUint(ch, errorsTotal, er.Count, l, prometheus.CounterValue)
					sendFloat(ch, errorsRate, er.RatePerSec, l)
				}
				for _, r := range comp.Resources {
					l := []string{p.Device, comp.Component, r.Resource}
					sendUint(ch, resUsed, r.Used, l, prometheus.GaugeValue)
					sendUint(ch, resMax, r.Max, l, prometheus.GaugeValue)
					sendRatio(ch, resUtil, r.UtilizationPct, l)
				}
			}
		},
	}
}

func newForwardingCollector(store *state.Store) domainCollector {
	devLabels := []string{"device"}
	niLabels := []string{"device", "network_instance"}
	routeLabels := []string{"device", "network_instance", "afi"}
	vrfCount := prometheus.NewDesc("network_forwarding_vrf_count", "Number of active VRFs/network-instances reported on a device.", devLabels, nil)
	aftSynced := prometheus.NewDesc("network_forwarding_aft_synced", "Whether a network-instance AFT state is synchronized (1) or not (0).", niLabels, nil)
	routes := prometheus.NewDesc("network_forwarding_routes", "Number of forwarding table entries per network-instance and address family.", routeLabels, nil)
	nextHops := prometheus.NewDesc("network_forwarding_nexthops", "Number of forwarding next-hop entries per network-instance.", niLabels, nil)
	nextHopGroups := prometheus.NewDesc("network_forwarding_nexthop_groups", "Number of forwarding next-hop groups per network-instance.", niLabels, nil)
	fibAnomalies := prometheus.NewDesc("network_forwarding_fib_anomalies", "Active FIB/CEF anomaly count (drops, unresolved, incomplete next-hops) on a device.", devLabels, nil)
	return domainCollector{
		descs: []*prometheus.Desc{vrfCount, aftSynced, routes, nextHops, nextHopGroups, fibAnomalies},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			f, ok := store.Forwarding(d.Name)
			if !ok || !f.HasData() {
				return
			}
			send(ch, vrfCount, float64(f.VRFCount), []string{f.Device})
			sendUint(ch, fibAnomalies, f.FIBAnomalies, []string{f.Device}, prometheus.GaugeValue)
			for _, inst := range f.Instances {
				nl := []string{f.Device, inst.Name}
				sendBool(ch, aftSynced, inst.AFTStateSynced, nl)
				sendUint(ch, routes, inst.IPv4UnicastEntries, []string{f.Device, inst.Name, "ipv4_unicast"}, prometheus.GaugeValue)
				sendUint(ch, routes, inst.IPv6UnicastEntries, []string{f.Device, inst.Name, "ipv6_unicast"}, prometheus.GaugeValue)
				sendUint(ch, routes, inst.MPLSEntries, []string{f.Device, inst.Name, "mpls"}, prometheus.GaugeValue)
				sendUint(ch, routes, inst.MACEntries, []string{f.Device, inst.Name, "mac"}, prometheus.GaugeValue)
				sendUint(ch, nextHops, inst.NextHopEntries, nl, prometheus.GaugeValue)
				sendUint(ch, nextHopGroups, inst.NextHopGroups, nl, prometheus.GaugeValue)
			}
		},
	}
}

func newEVPNCollector(store *state.Store) domainCollector {
	devLabels := []string{"device"}
	routeLabels := []string{"device", "route_type"}
	esiLabels := []string{"device", "esi", "interface"}
	instancesTotal := prometheus.NewDesc("network_evpn_instances_total", "Number of active EVPN instances (EVIs) reported on a device.", devLabels, nil)
	macEntriesTotal := prometheus.NewDesc("network_evpn_mac_entries_total", "Total EVPN MAC entries across all EVPN instances on a device.", devLabels, nil)
	routesTotal := prometheus.NewDesc("network_evpn_routes_total", "Total EVPN routes across all EVPN instances on a device by route type.", routeLabels, nil)
	esiUp := prometheus.NewDesc("network_evpn_esi_up", "Whether an EVPN Ethernet Segment (ESI) is operationally UP (1) or not (0).", esiLabels, nil)
	return domainCollector{
		descs: []*prometheus.Desc{instancesTotal, macEntriesTotal, routesTotal, esiUp},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			e, ok := store.EVPNPromSummary(d.Name)
			if !ok || !e.HasData() {
				return
			}
			dl := []string{e.Device}
			send(ch, instancesTotal, float64(e.EVICount), dl)
			sendUint(ch, macEntriesTotal, e.MACCount, dl, prometheus.GaugeValue)
			sendUint(ch, routesTotal, e.Type2Routes, []string{e.Device, "type2"}, prometheus.GaugeValue)
			sendUint(ch, routesTotal, e.Type3Routes, []string{e.Device, "type3"}, prometheus.GaugeValue)
			sendUint(ch, routesTotal, e.Type5Routes, []string{e.Device, "type5"}, prometheus.GaugeValue)
			for _, esi := range e.ESIs {
				if esi.OperState == "" {
					continue
				}
				send(ch, esiUp, boolValue(esi.OperState == "UP"), []string{e.Device, esi.ESI, esi.Interface})
			}
		},
	}
}

func newVXLANCollector(store *state.Store) domainCollector {
	devLabels := []string{"device"}
	vtiLabels := []string{"device", "interface"}
	vniLabels := []string{"device", "type"}
	ifaceUp := prometheus.NewDesc("network_vxlan_interface_up", "Whether the VXLAN tunnel interface (VTI) is operationally UP (1) or not (0).", vtiLabels, nil)
	vniCount := prometheus.NewDesc("network_vxlan_vni_count", "Number of active VXLAN VNIs by type (l2 or l3).", vniLabels, nil)
	remoteVTEPs := prometheus.NewDesc("network_vxlan_remote_vteps", "Number of distinct remote VTEPs learned by the VXLAN data plane.", devLabels, nil)
	return domainCollector{
		descs: []*prometheus.Desc{ifaceUp, vniCount, remoteVTEPs},
		collect: func(ch chan<- prometheus.Metric, d state.DeviceState) {
			v, ok := store.VXLANPromSummary(d.Name)
			if !ok || !v.HasData() {
				return
			}
			for _, t := range v.Tunnels {
				if t.OperState == "" {
					continue
				}
				send(ch, ifaceUp, boolValue(t.OperState == "UP"), []string{v.Device, t.Interface})
			}
			send(ch, vniCount, float64(v.L2VNICount), []string{v.Device, "l2"})
			send(ch, vniCount, float64(v.L3VNICount), []string{v.Device, "l3"})
			send(ch, remoteVTEPs, float64(v.RemoteVTEPCount), []string{v.Device})
		},
	}
}
