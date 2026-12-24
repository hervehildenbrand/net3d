package cli

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"os/signal"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"golang.org/x/term"

	"github.com/hervehildenbrand/netstatex/internal/api"
	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/platform"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

// probe is what test-target learns; the text and the JSON output both render it.
type probe struct {
	Connection  string                  `json:"connection"` // "ok", or the error
	GNMIVersion string                  `json:"gnmi_version,omitempty"`
	Models      map[string]string       `json:"models,omitempty"` // model → "supported (v)" or "not advertised"
	Streams     map[string]*streamProbe `json:"streams,omitempty"`
	ClockOffset *float64                `json:"clock_offset_seconds,omitempty"` // device clock minus collector clock
	OK          bool                    `json:"ok"`
}

type streamProbe struct {
	OK            bool   `json:"ok"`
	Error         string `json:"error,omitempty"`
	Entities      int    `json:"entities"` // interfaces with counters (with status where the platform has no port counters), or neighbours
	Notifications int    `json:"notifications"`
	Millis        int64  `json:"millis"`
	Note          string `json:"note,omitempty"`
}

// probeSpec binds one telemetry domain's Capabilities model check, entity
// counting rule, and test-target text rendering into a single table entry.
type probeSpec struct {
	domain      semantic.Domain
	label       string
	noun        string
	ocModel     string
	countEntity func(o semantic.Observation, adapter platform.Adapter) string
}

var probeSpecs = []probeSpec{
	{
		domain:  semantic.DomainInterface,
		label:   "Interface counters",
		noun:    "interfaces",
		ocModel: "openconfig-interfaces",
		countEntity: func(o semantic.Observation, adapter platform.Adapter) string {
			counted := o.Field.IsCounter()
			if adapter.NoPortCounters() {
				counted = o.Field == semantic.OperStatus // no port counters: count the ports by status
			}
			if counted && !adapter.PseudoInterface(o.Interface) { // Junos internal devices are not ports
				return o.Interface
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainLLDP,
		label:   "LLDP",
		noun:    "neighbors",
		ocModel: "openconfig-lldp",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Field == semantic.LLDPChassisID {
				return o.Interface + "/" + o.NeighborKey
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainOptics,
		label:   "Optics",
		noun:    "transceivers",
		ocModel: "openconfig-platform-transceiver",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Field == semantic.OpticPresent && o.Str == "PRESENT" {
				return o.Interface
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainISIS,
		label:   "IS-IS",
		noun:    "adjacencies",
		ocModel: "openconfig-isis",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Field == semantic.ISISAdjState && o.Str == "UP" {
				return fmt.Sprintf("%s/%d/%s", o.Interface, o.Scope().Level, o.NeighborKey)
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainLSDB,
		label:   "IS-IS LSDB",
		noun:    "LSPs",
		ocModel: "openconfig-isis",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if !o.Delete {
				if sc := o.Scope(); sc.LSP != "" {
					return fmt.Sprintf("%d/%s", sc.Level, sc.LSP)
				}
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainOSPF,
		label:   "OSPF",
		noun:    "adjacencies",
		ocModel: "openconfig-ospfv2",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Field == semantic.OSPFAdjState && o.Str != "" {
				sc := o.Scope()
				if sc.NetworkInstance != "" {
					return sc.NetworkInstance + "/" + o.Interface + "/" + sc.Area + "/" + o.NeighborKey
				}
				return o.Interface + "/" + sc.Area + "/" + o.NeighborKey
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainBGP,
		label:   "BGP",
		noun:    "neighbors",
		ocModel: "openconfig-bgp",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Field == semantic.BGPSessionState && o.Str != "" {
				return o.Scope().NetworkInstance + "/" + o.NeighborKey
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainSystem,
		label:   "System",
		noun:    "facts",
		ocModel: "openconfig-system",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Field == semantic.SysHostname || o.Field == semantic.SysSoftwareVersion || o.Field == semantic.SysBootTime {
				return string(o.Field)
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainHardware,
		label:   "Hardware",
		noun:    "components",
		ocModel: "openconfig-platform",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Field == semantic.CompType && o.Interface != "" {
				return o.Interface
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainBFD,
		label:   "BFD",
		noun:    "sessions",
		ocModel: "openconfig-bfd",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Field == semantic.BFDSessionState && o.Str != "" {
				return o.Interface + "/" + o.NeighborKey
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainAlarms,
		label:   "Alarms",
		noun:    "alarms",
		ocModel: "openconfig-alarms",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if !o.Delete && o.NeighborKey != "" && (o.Field == semantic.AlarmSeverity || o.Field == semantic.AlarmText || o.Field == semantic.AlarmResource) {
				return o.NeighborKey
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainResources,
		label:   "Resources",
		noun:    "entities",
		ocModel: "openconfig-system",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Delete || o.Field == "" {
				return ""
			}
			switch o.Field {
			case semantic.CPUTotalInstant, semantic.CPUTotalAvg, semantic.CPUTotalMin, semantic.CPUTotalMax,
				semantic.CPUUserInstant, semantic.CPUUserAvg, semantic.CPUUserMin, semantic.CPUUserMax,
				semantic.CPUKernelInstant, semantic.CPUKernelAvg, semantic.CPUKernelMin, semantic.CPUKernelMax,
				semantic.CPUIdleInstant, semantic.CPUIdleAvg, semantic.CPUIdleMin, semantic.CPUIdleMax,
				semantic.CPUWaitInstant, semantic.CPUWaitAvg, semantic.CPUWaitMin, semantic.CPUWaitMax,
				semantic.CPUNiceInstant, semantic.CPUNiceAvg, semantic.CPUNiceMin, semantic.CPUNiceMax,
				semantic.CPUSoftIRQInstant, semantic.CPUSoftIRQAvg, semantic.CPUSoftIRQMin, semantic.CPUSoftIRQMax,
				semantic.CPUHardIRQInstant, semantic.CPUHardIRQAvg, semantic.CPUHardIRQMin, semantic.CPUHardIRQMax:
				if o.NeighborKey != "" {
					return "cpu:" + o.NeighborKey
				}
			case semantic.CompCPUInstant, semantic.CompCPUAvg, semantic.CompCPUMin, semantic.CompCPUMax:
				if o.Interface != "" {
					return "comp:" + o.Interface
				}
			case semantic.MemPhysical, semantic.MemReserved, semantic.MemUsed, semantic.MemFree:
				return "mem:system"
			case semantic.NodeMemTotal, semantic.NodeMemFree, semantic.NodeMemFreeApp, semantic.NodeMemReserved:
				if o.Interface != "" {
					return "mem:" + o.Interface
				}
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainNTP,
		label:   "NTP",
		noun:    "entities",
		ocModel: "openconfig-system",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Delete || o.Field == "" {
				return ""
			}
			if o.NeighborKey != "" {
				return "peer:" + o.NeighborKey
			}
			switch o.Field {
			case semantic.NTPEnabled, semantic.NTPAuthEnabled, semantic.NTPAuthMismatch,
				semantic.NTPSystemPeer, semantic.NTPSynced, semantic.NTPSysStratum,
				semantic.NTPSysOffset, semantic.NTPSysRootDelay, semantic.NTPSysRootDispersion:
				return "state"
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainQoS,
		label:   "QoS",
		noun:    "queues",
		ocModel: "openconfig-qos",
		countEntity: func(o semantic.Observation, adapter platform.Adapter) string {
			if o.Delete || o.Field == "" || o.Interface == "" || o.NeighborKey == "" || adapter.PseudoInterface(o.Interface) {
				return ""
			}
			switch o.Field {
			case semantic.QoSQueueTransmitPkts, semantic.QoSQueueTransmitOctets,
				semantic.QoSQueueDroppedPkts, semantic.QoSQueueDroppedOctets,
				semantic.QoSQueueWREDDroppedPkts, semantic.QoSQueueECNMarkedPkts,
				semantic.QoSQueueMaxLenBytes, semantic.QoSQueueAvgLenBytes:
				return "q:" + o.Interface + "/" + o.NeighborKey
			case semantic.QoSPFCRxPausePkts, semantic.QoSPFCTxPausePkts,
				semantic.QoSPFCWatchdogDetected, semantic.QoSPFCWatchdogRestored:
				return "pfc:" + o.Interface + "/" + o.NeighborKey
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainPipeline,
		label:   "Pipeline",
		noun:    "components",
		ocModel: "openconfig-platform-pipeline-counters",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Delete || o.Field == "" || o.Interface == "" {
				return ""
			}
			switch o.Field {
			case semantic.PipelineDropCounter, semantic.PipelineErrorCounter,
				semantic.PipelineControlPlaneCounter, semantic.PipelineFabricCounter,
				semantic.PipelineResourceUsed, semantic.PipelineResourceMax,
				semantic.PipelineResourceUtilPct:
				return o.Interface
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainForwarding,
		label:   "Forwarding",
		noun:    "VRFs",
		ocModel: "openconfig-aft-summary",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Delete || o.Field == "" || o.Interface == "" {
				return ""
			}
			switch o.Field {
			case semantic.FwdNIType, semantic.FwdNIEnabled, semantic.FwdNIRouteDistinguisher,
				semantic.FwdNIDescription, semantic.FwdAFTStateSynced,
				semantic.FwdIPv4UnicastEntries, semantic.FwdIPv6UnicastEntries,
				semantic.FwdMPLSEntries, semantic.FwdNextHopEntries,
				semantic.FwdNextHopGroupEntries, semantic.FwdMACEntries,
				semantic.FwdFIBAnomalies:
				return o.Interface
			case semantic.FwdIntfVRFName:
				return o.Str
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainEVPN,
		label:   "EVPN",
		noun:    "instances",
		ocModel: "openconfig-evpn",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Delete || o.Field == "" {
				return ""
			}
			switch o.Field {
			case semantic.EVPNVNI, semantic.EVPNVlan, semantic.EVPNVrf,
				semantic.EVPNRouteDistinguisher, semantic.EVPNOperState:
				if o.Interface != "" {
					return o.Interface
				}
			case semantic.EVPNESIState:
				if o.NeighborKey != "" {
					return "esi:" + o.NeighborKey
				}
			}
			return ""
		},
	},
	{
		domain:  semantic.DomainVXLAN,
		label:   "VXLAN",
		noun:    "VNIs",
		ocModel: "arista-exp-eos-vxlan",
		countEntity: func(o semantic.Observation, _ platform.Adapter) string {
			if o.Delete || o.Field == "" || o.Uint == 0 {
				return ""
			}
			switch o.Field {
			case semantic.VXLANVNIVlan, semantic.VXLANVNIVrf:
				return "vni:" + strconv.FormatUint(o.Uint, 10)
			}
			return ""
		},
	},
}

var probeSpecByDomain = func() map[semantic.Domain]probeSpec {
	m := make(map[semantic.Domain]probeSpec, len(probeSpecs))
	for _, s := range probeSpecs {
		m[s.domain] = s
	}
	return m
}()

// testTarget is the semantic self-check: can NetStateX get what it needs from
// this device, without the operator knowing any path.
func (c *CLI) testTarget(args []string) int {
	fs, cfgPath := c.flags("test-target")
	timeout := fs.Duration("timeout", 10*time.Second, "timeout per probe")
	output := fs.String("o", "text", "output format: text or json")
	if err := fs.Parse(args); err != nil || fs.NArg() != 1 {
		fmt.Fprintln(c.Stderr, "usage: netstatex test-target [-config file] [-timeout d] [-o text|json] <device>")
		return 2
	}
	if *output != "text" && *output != "json" {
		return c.fail(fmt.Errorf("unknown output %q (text|json)", *output))
	}
	dev := fs.Arg(0)
	_, e, err := c.load(*cfgPath, nil, dev)
	if err != nil {
		return c.fail(err)
	}
	session, adapter, ok := e.Session(dev)
	if !ok {
		return c.fail(fmt.Errorf("device %q is not in the configuration", dev))
	}
	defer func() { _ = session.Close() }()
	streams, _ := e.DeviceStreams(dev)
	p := runProbe(session, adapter, dev, streams, *timeout)
	if *output == "json" {
		enc := json.NewEncoder(c.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(p)
	} else {
		c.printProbe(p)
	}
	if !p.OK {
		return 1
	}
	return 0
}

func runProbe(session *gnmi.Session, adapter platform.Adapter, device string, streams []gnmi.Stream, timeout time.Duration) probe {
	p := probe{Models: map[string]string{}, Streams: map[string]*streamProbe{}}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	caps, err := session.Capabilities(ctx)
	cancel()
	if err != nil {
		p.Connection = err.Error()
		return p
	}
	p.Connection, p.GNMIVersion, p.OK = "ok", caps.GetGNMIVersion(), true
	for _, spec := range probeSpecs {
		if spec.ocModel != "" {
			if _, seen := p.Models[spec.ocModel]; !seen {
				p.Models[spec.ocModel] = modelStatus(caps, spec.ocModel)
			}
		}
	}
	var newest, newestRecvAt time.Time
	for _, st := range streams {
		sp := &streamProbe{}
		p.Streams[st.Name] = sp
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		started := time.Now()
		resps, err := session.Once(ctx, st.Subscriptions)
		cancel()
		if err != nil {
			sp.Error, p.OK = err.Error(), false
			continue
		}
		recvAt := time.Now()
		sp.OK, sp.Notifications, sp.Millis = true, len(resps), time.Since(started).Milliseconds()
		if st.Name == string(semantic.DomainInterface) && adapter.NoPortCounters() {
			sp.Note = "port counters not supported on this platform, status only"
		}
		spec := probeSpecByDomain[semantic.Domain(st.Name)]
		entities := map[string]bool{}
		for _, r := range resps {
			for _, o := range semantic.Normalize(device, r, recvAt).Observations {
				if o.DeviceTS.After(newest) {
					newest = o.DeviceTS
					newestRecvAt = recvAt
				}
				if o.Domain == spec.domain && spec.countEntity != nil {
					if key := spec.countEntity(o, adapter); key != "" {
						entities[key] = true
					}
				}
			}
		}
		sp.Entities = len(entities)
	}
	if !newest.IsZero() {
		off := newest.Sub(newestRecvAt).Seconds()
		p.ClockOffset = &off
	}
	return p
}

// printProbe renders the probe as the lines the tests know.
func (c *CLI) printProbe(p probe) {
	out := c.Stdout
	if p.Connection != "ok" {
		fmt.Fprintf(out, "Connection: FAILED (%s)\n", p.Connection)
		return
	}
	fmt.Fprintln(out, "Connection: OK")
	fmt.Fprintf(out, "gNMI: %s\n", p.GNMIVersion)
	fmt.Fprintf(out, "OpenConfig interfaces: %s\n", p.Models["openconfig-interfaces"])
	fmt.Fprintf(out, "OpenConfig LLDP: %s\n", p.Models["openconfig-lldp"])
	for _, spec := range probeSpecs {
		s := p.Streams[string(spec.domain)]
		if s == nil {
			continue
		}
		if !s.OK {
			fmt.Fprintf(out, "%s: FAILED (%s)\n", spec.label, s.Error)
			continue
		}
		note := ""
		if s.Note != "" {
			note = "; " + s.Note
		}
		fmt.Fprintf(out, "%s: OK (%d %s, %d notifications in %s)%s\n", spec.label, s.Entities, spec.noun, s.Notifications, time.Duration(s.Millis)*time.Millisecond, note)
	}
	if p.ClockOffset != nil {
		offset := time.Duration(*p.ClockOffset * float64(time.Second)).Round(time.Second)
		note := ""
		if offset < -time.Second || offset > time.Second {
			note = "  (device clock differs from collector; rates use deltas only, staleness uses collector time)"
		}
		fmt.Fprintf(out, "Device clock offset: %s%s\n", offset, note)
	}
}

func modelStatus(caps *gnmipb.CapabilityResponse, name string) string {
	for _, m := range caps.GetSupportedModels() {
		if m.GetName() == name {
			return fmt.Sprintf("supported (%s)", m.GetVersion())
		}
	}
	return "not advertised"
}

// devices turns the positional device argument into the list load narrows to;
// all is nil. A repeated name collapses to one device.
func devices(arg string) []string {
	if arg == "all" {
		return nil
	}
	return slices.Compact(slices.Sorted(strings.SplitSeq(arg, ",")))
}

// subscribe runs the engine for the named devices and prints the current-state tables.
func (c *CLI) subscribe(args []string) int {
	fs, cfgPath := c.flags("subscribe")
	duration := fs.Duration("duration", 0, "stop after this long (default: until SIGINT)")
	refresh := fs.Duration("refresh", 2*time.Second, "table refresh period")
	sortBy := fs.String("sort", "", "initial sort column: a header without spaces, e.g. rx or lastupdate (default: the table's first column)")
	var filters []string
	fs.Func("filter", "keep rows matching <column><op><value>,...; repeat the flag for alternatives: -filter state!=up -filter rx>1G", func(s string) error {
		filters = append(filters, s)
		return nil
	})
	down := fs.Bool("down", false, "also show the ports that are not UP (the d key toggles this)")
	if err := fs.Parse(args); err != nil || fs.NArg() < 1 || fs.NArg() > 2 {
		fmt.Fprintln(c.Stderr, "usage: netstatex subscribe [-config file] [-duration d] [-refresh d] [-sort column] [-filter expr]... [-down] <device>[,<device>...]|all [interface|lldp|optics|links|isis|isis-nodes|isis-links|ospf|bfd]")
		return 2
	}
	if *refresh <= 0 {
		return c.fail(fmt.Errorf("refresh must be positive (got %s)", *refresh))
	}
	domain := "interface"
	if fs.NArg() == 2 {
		domain = fs.Arg(1)
	}
	if !slices.Contains([]string{"interface", "lldp", "optics", "links", "isis", "isis-nodes", "isis-links", "ospf", "bfd"}, domain) {
		return c.fail(fmt.Errorf("unknown domain %q (interface|lldp|optics|links|isis|isis-nodes|isis-links|ospf|bfd)", domain))
	}
	header := headerFor(domain)
	col := 0
	if *sortBy != "" {
		var err error
		col, err = column(header, *sortBy)
		if err != nil {
			return c.fail(err)
		}
	}
	v := view{tty: isTerminal(c.Stdout), col: col, down: *down}
	v.color = colorEnabled(v.tty)
	// The interface table opens on the ports that are UP; d and -down show the
	// rest. The rule is compiled by the -filter parser, so it is exactly the
	// state=up condition operators already know. Only this table hides
	// anything: an LLDP neighbour or a link is worth seeing whatever its state.
	if domain == "interface" {
		v.upOnly, _ = parseCond(header, "state=up")
	}
	// Both the sort column and the filter are settled before a session opens or
	// the terminal goes raw, so a typo costs neither an RPC nor a cooked terminal.
	if len(filters) > 0 {
		keep, err := parseFilters(header, filters)
		if err != nil {
			return c.fail(err)
		}
		v.keep = keep
		// A -filter that constrains state is the operator asking to see states,
		// so it starts with the hidden ports shown, exactly as -down does; d
		// still toggles them. A prefix test on the term is enough: no other
		// column name starts with "state". Any of the flags counts.
		for _, f := range filters {
			for term := range strings.SplitSeq(f, ",") {
				if strings.HasPrefix(strings.ToLower(strings.TrimSpace(term)), "state") {
					v.down = true
				}
			}
		}
	}
	// Raw mode delivers keys without Enter or echo. It is entered before load
	// builds the logger so the engine's lines go through the CRLF writer: with
	// newline translation off they would stair-step down the screen. ISIG is
	// off too, so Ctrl-C arrives as byte 3 and view.key quits; SIGTERM still
	// cancels through the signal context. The deferred Restore covers every
	// exit but SIGKILL, after which `reset` puts the terminal right.
	if f, ok := c.Stdin.(*os.File); ok && v.tty {
		if old, err := term.MakeRaw(int(f.Fd())); err == nil {
			defer func() { _ = term.Restore(int(f.Fd()), old) }()
			c.Stderr = crlfWriter{c.Stderr}
		}
	}
	_, e, err := c.load(*cfgPath, nil, devices(fs.Arg(0))...)
	if err != nil {
		return c.fail(err)
	}
	ctx, stop := signal.NotifyContext(c.baseContext(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *duration > 0 {
		// A timer, not a deadline: gRPC sends a deadline to the device, which may
		// then end the streams first and leave a last table full of STALE.
		defer time.AfterFunc(*duration, stop).Stop()
	}
	done := make(chan struct{})
	go func() { e.Run(ctx); close(done) }()
	ticker := time.NewTicker(*refresh)
	defer ticker.Stop()
	keys := readKeys(ctx, c.Stdin)
	for {
		select {
		case <-ticker.C:
			c.printTable(e.Store(), domain, v)
		case b := <-keys:
			// Quitting cancels the signal context; the engine drains and done
			// closes, so the last frame is printed on the way out.
			if v.key(b, len(header)) {
				stop()
				continue
			}
			c.printTable(e.Store(), domain, v)
		case <-done:
			c.printTable(e.Store(), domain, v)
			return 0
		}
	}
}

// snapshot streams the named devices until the domains the requested output
// depends on (domainsFor) are live for all of them, and rates have had two
// intervals to form, or -wait runs out, then prints once and exits. A device
// missing one of those domains makes the exit code 1, naming the domain; what
// was collected is printed anyway, since a partial answer beats none.
func (c *CLI) snapshot(args []string) int {
	fs, cfgPath := c.flags("snapshot")
	wait := fs.Duration("wait", 30*time.Second, "give up on devices that have not synced after this long")
	output := fs.String("o", "table", "output format: table or json")
	sortBy := fs.String("sort", "", "sort column for the table (default: the table's first column)")
	var filters []string
	fs.Func("filter", "keep rows matching <column><op><value>,...; repeat the flag for alternatives", func(s string) error {
		filters = append(filters, s)
		return nil
	})
	if err := fs.Parse(args); err != nil || fs.NArg() < 1 || fs.NArg() > 2 {
		fmt.Fprintln(c.Stderr, "usage: netstatex snapshot [-config file] [-wait d] [-o table|json] [-sort column] [-filter expr]... <device>[,<device>...]|all [interface|lldp|optics|links|isis|isis-nodes|isis-links|ospf|bfd]")
		return 2
	}
	if *output != "table" && *output != "json" {
		return c.fail(fmt.Errorf("unknown output %q (table|json)", *output))
	}
	domain := "interface"
	if fs.NArg() == 2 {
		domain = fs.Arg(1)
	}
	if !slices.Contains([]string{"interface", "lldp", "optics", "links", "isis", "isis-nodes", "isis-links", "ospf", "bfd"}, domain) {
		return c.fail(fmt.Errorf("unknown domain %q (interface|lldp|optics|links|isis|isis-nodes|isis-links|ospf|bfd)", domain))
	}
	header := headerFor(domain)
	col := 0
	if *sortBy != "" {
		var err error
		col, err = column(header, *sortBy)
		if err != nil {
			return c.fail(err)
		}
	}
	// Unlike subscribe's interface table, a snapshot hides nothing: upOnly
	// stays nil, and a script asks for what it wants with -filter.
	v := view{col: col}
	if len(filters) > 0 {
		keep, err := parseFilters(header, filters)
		if err != nil {
			return c.fail(err)
		}
		v.keep = keep
	}
	_, e, err := c.load(*cfgPath, nil, devices(fs.Arg(0))...)
	if err != nil {
		return c.fail(err)
	}
	need := domainsFor(domain)
	// A primary domain no device in scope streams (e.g. isis on an openconfig-only
	// device) would sit in notLive forever; catch it before burning -wait.
	// Secondary enrichment domains (such as lldp for the interface table's
	// NEIGHBOR column) are still waited on when present, never fatal when disabled.
	if none := domainsNotStreamed(e.Store(), need[:1]); len(none) > 0 {
		names := make([]string, len(none))
		for i, dom := range none {
			names[i] = string(dom)
		}
		return c.fail(fmt.Errorf("no device streams %s", strings.Join(names, ", ")))
	}
	// The deadline bounds the waiting only; on the streams it would reach the
	// devices, which could then end them first (see subscribe).
	runCtx, stop := context.WithCancel(c.baseContext())
	defer stop()
	waitCtx, cancel := context.WithTimeout(runCtx, *wait)
	defer cancel()
	done := make(chan struct{})
	go func() { e.Run(runCtx); close(done) }()
	ifInterval, _ := e.Intervals()
	missing := awaitSync(waitCtx, e.Store(), need, 2*ifInterval)
	stop()
	<-done
	if *output == "json" {
		c.printJSON(e.Store(), domain, v)
	} else {
		c.printTable(e.Store(), domain, v)
	}
	if len(missing) > 0 {
		fmt.Fprintf(c.Stderr, "error: not synced within -wait: %s (the output above is partial)\n", strings.Join(missing, ", "))
		return 1
	}
	return 0
}

// domainsFor lists the state domains the requested output domain's printed
// columns actually depend on: an interface snapshot's NEIGHBOR cell comes
// from LLDP, so it waits for both; lldp and links (links are built from LLDP)
// wait for lldp alone; optics waits for optics alone. Optics is its own gNMI
// RPC exactly so a platform that rejects the transceiver paths cannot take an
// unrelated domain down with it (see the doc comment on optics in
// internal/platform/platform.go); waiting on every domain regardless of what
// is printed defeated that.
func domainsFor(domain string) []semantic.Domain {
	switch domain {
	case "lldp", "links":
		return []semantic.Domain{semantic.DomainLLDP}
	case "optics":
		return []semantic.Domain{semantic.DomainOptics}
	case "isis":
		return []semantic.Domain{semantic.DomainISIS}
	case "isis-nodes", "isis-links":
		return []semantic.Domain{semantic.DomainLSDB}
	case "ospf":
		return []semantic.Domain{semantic.DomainOSPF}
	case "bfd":
		return []semantic.Domain{semantic.DomainBFD}
	default:
		return []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP}
	}
}

// awaitSync polls until every domain need lists is live for every device,
// then lets settle elapse so counters get their second sample, and checks
// once more: a device that dropped during the settle is still reported.
func awaitSync(ctx context.Context, st *state.Store, need []semantic.Domain, settle time.Duration) []string {
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	for {
		if missing := notLive(st, need); len(missing) == 0 {
			select {
			case <-time.After(settle):
			case <-ctx.Done():
			}
			return notLive(st, need)
		}
		select {
		case <-ctx.Done():
			return notLive(st, need)
		case <-tick.C:
		}
	}
}

// notLive names each device missing one of need's domains, as "name (domain, ...)".
// A device that does not register a domain at all (not every platform streams
// isis) is skipped for it: it would never go live, and that is not a fault.
func notLive(st *state.Store, need []semantic.Domain) []string {
	var out []string
	for _, d := range st.Devices() {
		var missing []string
		for _, dom := range need {
			health, ok := d.Domains[dom]
			if !ok {
				continue
			}
			if health.TelemetryState != state.Live || !health.Synced {
				missing = append(missing, string(dom))
			}
		}
		if len(missing) > 0 {
			out = append(out, fmt.Sprintf("%s (%s)", d.Name, strings.Join(missing, ", ")))
		}
	}
	return out
}

// domainsNotStreamed lists, from need, the domains no device in scope
// registers at all: notLive would never flag them missing, so waiting on one
// would hang until -wait expires instead of failing.
func domainsNotStreamed(st *state.Store, need []semantic.Domain) []semantic.Domain {
	have := map[semantic.Domain]bool{}
	for _, d := range st.Devices() {
		for dom := range d.Domains {
			have[dom] = true
		}
	}
	var out []semantic.Domain
	for _, dom := range need {
		if !have[dom] {
			out = append(out, dom)
		}
	}
	return out
}

// isTerminal reports whether w is a character device. Live output redraws in
// place only there, so pipes, redirects and test buffers stay byte-clean.
func isTerminal(w io.Writer) bool {
	f, ok := w.(*os.File)
	if !ok {
		return false
	}
	st, err := f.Stat()
	return err == nil && st.Mode()&os.ModeCharDevice != 0
}

// printTable writes one frame of the live table for every device in the store,
// which holds only those load narrowed the configuration to.
func (c *CLI) printTable(st *state.Store, domain string, v view) {
	var rows [][]cell
	switch domain {
	case "lldp":
		for _, n := range st.AllNeighbors() {
			rows = append(rows, lldpRow(n))
		}
	case "optics":
		for _, o := range st.AllOptics() {
			rows = append(rows, opticRow(o))
		}
	case "links":
		for _, l := range st.Links() {
			rows = append(rows, linkRow(l))
		}
	case "isis":
		for _, a := range st.AllAdjacencies() {
			rows = append(rows, isisRow(a))
		}
	case "isis-nodes":
		for _, n := range st.Topology().Nodes {
			rows = append(rows, isisNodeRow(n))
		}
	case "isis-links":
		for _, l := range st.Topology().Links {
			rows = append(rows, isisLinkRow(l))
		}
	case "bfd":
		for _, b := range st.AllBFDSessions() {
			rows = append(rows, bfdRow(b))
		}
	case "ospf":
		for _, a := range st.AllOSPFAdjacencies() {
			rows = append(rows, ospfRow(a))
		}
	default:
		for _, d := range st.Devices() {
			ifs, _ := st.Interfaces(d.Name)
			ns, _ := st.Neighbors(d.Name)
			nb := neighborText(ns)
			for _, i := range ifs {
				rows = append(rows, ifaceRow(i, orDash(nb[i.Name])))
			}
		}
	}
	// Read the window each frame so a resize is honoured by the next one.
	if f, ok := c.Stdout.(*os.File); ok && v.tty {
		if w, h, err := term.GetSize(int(f.Fd())); err == nil {
			v.width, v.height = w, h
		}
	}
	fmt.Fprint(c.Stdout, render(headerFor(domain), rows, v))
}

// printJSON writes the REST wire form of the rows the table filter keeps.
func (c *CLI) printJSON(st *state.Store, domain string, v view) {
	enc := json.NewEncoder(c.Stdout)
	enc.SetIndent("", "  ")
	keep := v.rowFilter(headerFor(domain))
	switch domain {
	case "lldp":
		var out []state.LLDPNeighbor
		for _, n := range st.AllNeighbors() {
			if keep == nil || keep(lldpRow(n)) {
				out = append(out, n)
			}
		}
		_ = enc.Encode(api.NeighborDTOs(out))
	case "optics":
		var out []state.Optic
		for _, o := range st.AllOptics() {
			if keep == nil || keep(opticRow(o)) {
				out = append(out, o)
			}
		}
		_ = enc.Encode(api.OpticDTOs(out))
	case "links":
		var out []state.Link
		for _, l := range st.Links() {
			if keep == nil || keep(linkRow(l)) {
				out = append(out, l)
			}
		}
		_ = enc.Encode(api.LinkDTOs(out))
	case "isis":
		var out []state.ISISAdjacency
		for _, a := range st.AllAdjacencies() {
			if keep == nil || keep(isisRow(a)) {
				out = append(out, a)
			}
		}
		_ = enc.Encode(api.ISISAdjacencyDTOs(out))
	case "isis-nodes":
		topo := st.Topology()
		dto := api.ISISTopologyDTO(topo)
		out := make([]api.ISISNodeDTO, 0, len(dto.Nodes))
		for i, n := range topo.Nodes {
			if keep == nil || keep(isisNodeRow(n)) {
				out = append(out, dto.Nodes[i])
			}
		}
		_ = enc.Encode(out)
	case "isis-links":
		topo := st.Topology()
		dto := api.ISISTopologyDTO(topo)
		out := make([]api.ISISLinkDTO, 0, len(dto.Links))
		for i, l := range topo.Links {
			if keep == nil || keep(isisLinkRow(l)) {
				out = append(out, dto.Links[i])
			}
		}
		_ = enc.Encode(out)
	case "bfd":
		var out []state.BFDSession
		for _, b := range st.AllBFDSessions() {
			if keep == nil || keep(bfdRow(b)) {
				out = append(out, b)
			}
		}
		_ = enc.Encode(api.BFDSessionDTOs(out))
	case "ospf":
		var out []state.OSPFAdjacency
		for _, a := range st.AllOSPFAdjacencies() {
			if keep == nil || keep(ospfRow(a)) {
				out = append(out, a)
			}
		}
		_ = enc.Encode(api.OSPFAdjacencyDTOs(out))
	default:
		var out []state.InterfaceState
		for _, d := range st.Devices() {
			ifs, _ := st.Interfaces(d.Name)
			ns, _ := st.Neighbors(d.Name)
			nb := neighborText(ns) // the same NEIGHBOR cell printTable builds, so a filter on it agrees
			for _, i := range ifs {
				if keep == nil || keep(ifaceRow(i, orDash(nb[i.Name]))) {
					out = append(out, i)
				}
			}
		}
		_ = enc.Encode(api.InterfaceDTOs(out))
	}
}

func orDash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

func ago(t time.Time) string {
	if t.IsZero() {
		return "-"
	}
	return time.Since(t).Round(time.Millisecond).String() + " ago"
}

func formatPct(p *float64) string {
	if p == nil {
		return "-"
	}
	return fmt.Sprintf("%.2f%%", *p)
}

// formatBits renders bits per second for humans.
func formatBits(bps *float64) string {
	if bps == nil || math.IsNaN(*bps) || math.IsInf(*bps, 0) || *bps < 0 {
		return "-" // not a rate
	}
	v := *bps
	switch {
	case v < 1e3:
		return fmt.Sprintf("%.0f bps", v)
	case v < 1e6:
		return fmt.Sprintf("%.1f kbps", v/1e3)
	case v < 1e9:
		return fmt.Sprintf("%.1f Mbps", v/1e6)
	}
	return fmt.Sprintf("%.1f Gbps", v/1e9)
}
