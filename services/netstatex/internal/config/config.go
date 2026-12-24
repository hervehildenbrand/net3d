// Package config loads and validates netstatex.yaml.
package config

import (
	"fmt"
	"io"
	"net"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/hervehildenbrand/netstatex/internal/platform"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

// Config is the whole netstatex.yaml.
type Config struct {
	Server    ServerConfig    `yaml:"server"`
	Telemetry TelemetryConfig `yaml:"telemetry"`
	Logging   LoggingConfig   `yaml:"logging"`
	API       APIConfig       `yaml:"api"`
	Devices   []DeviceConfig  `yaml:"devices"`
}

type ServerConfig struct {
	Listen string           `yaml:"listen"`
	TLS    ServerTLSConfig  `yaml:"tls"`
	Auth   ServerAuthConfig `yaml:"auth"`
	// WebSocketOrigins are extra browser origins (host patterns) allowed to open the stream.
	WebSocketOrigins []string `yaml:"websocket_origins"`
	// DebugPprof mounts /debug/pprof/* on the API mux when true; requires a loopback listen host.
	DebugPprof bool `yaml:"debug_pprof,omitempty"`
}

// ServerTLSConfig makes the API listener terminate TLS itself. Both files or neither.
type ServerTLSConfig struct {
	CertFile string `yaml:"cert_file"`
	KeyFile  string `yaml:"key_file"`
}

// ServerAuthConfig requires a bearer token on every request but /ready. The
// token comes from exactly one source; a literal is deliberately not offered.
type ServerAuthConfig struct {
	BearerTokenEnv  string `yaml:"bearer_token_env"`
	BearerTokenFile string `yaml:"bearer_token_file"`

	token string
}

// Token returns the resolved bearer token, empty when authentication is off.
func (a ServerAuthConfig) Token() string { return a.token }

// DomainConfig configures enablement, optional sample interval, and optional
// silence resubscribe timeout for one telemetry domain under telemetry.domains
// (fleet default) or devices[].domains (per-device override).
type DomainConfig struct {
	Enabled            *bool          `yaml:"enabled,omitempty"`
	SampleInterval     *time.Duration `yaml:"sample_interval,omitempty"`
	SilenceResubscribe *OffDuration   `yaml:"silence_resubscribe,omitempty"`
	MaxEntities        *int           `yaml:"max_entities,omitempty"` // enforced on hardware and qos; 0/nil = unlimited
	DropsOnlyStore     *bool          `yaml:"drops_only_store,omitempty"`
	StoreAllComponents *bool          `yaml:"store_all_components,omitempty"`
}

// TCPKeepaliveConfig configures OS-level TCP keepalive probes on gNMI connections.
type TCPKeepaliveConfig struct {
	Enabled  *bool         `yaml:"enabled,omitempty"`
	Idle     time.Duration `yaml:"idle,omitempty"`
	Interval time.Duration `yaml:"interval,omitempty"`
	Count    int           `yaml:"count,omitempty"`
}

// StartupStaggerConfig paces initial gNMI stream subscriptions across devices
// and per-device ON_CHANGE streams on startup to avoid router auth bursts.
type StartupStaggerConfig struct {
	DeviceSpread OffDuration `yaml:"device_spread,omitempty"`
	StreamStep   OffDuration `yaml:"stream_step,omitempty"`
}

type TelemetryConfig struct {
	InterfaceSampleInterval time.Duration `yaml:"interface_sample_interval"`
	LLDPSampleInterval      time.Duration `yaml:"lldp_sample_interval"`
	BGPSampleInterval       time.Duration `yaml:"bgp_sample_interval"`
	StaleAfter              time.Duration `yaml:"stale_after"`
	LLDPRemovedRetention    time.Duration `yaml:"lldp_removed_retention"`
	// LateAfter marks interface data stale once it arrives this late; 0 only measures.
	LateAfter      OffDuration             `yaml:"late_after"`
	Encoding       string                  `yaml:"encoding"`
	TCPKeepalive   TCPKeepaliveConfig      `yaml:"tcp_keepalive,omitempty"`
	StartupStagger StartupStaggerConfig    `yaml:"startup_stagger,omitempty"`
	Domains        map[string]DomainConfig `yaml:"domains,omitempty"`
}

// OffDuration is a duration that 0 switches off. YAML refuses a bare integer
// for a time.Duration, and "late_after: 0" is how an operator turns the flag off.
type OffDuration time.Duration

// UnmarshalYAML accepts what time.ParseDuration does: "90s", "0s" and "0".
func (d *OffDuration) UnmarshalYAML(n *yaml.Node) error {
	v, err := time.ParseDuration(n.Value)
	if err != nil {
		return fmt.Errorf("line %d: %w", n.Line, err)
	}
	*d = OffDuration(v)
	return nil
}

type LoggingConfig struct {
	Level  string `yaml:"level"`
	Format string `yaml:"format"`
}

type APIConfig struct {
	REST       bool `yaml:"rest"`
	WebSocket  bool `yaml:"websocket"`
	Prometheus bool `yaml:"prometheus"`
	// EventsBuffer is how many state transitions /api/v1/events keeps; 0 disables it.
	EventsBuffer int `yaml:"events_buffer"`
}

type DeviceConfig struct {
	Name     string     `yaml:"name"`
	Address  string     `yaml:"address"`
	Port     int        `yaml:"port"`
	Platform string     `yaml:"platform"`
	Encoding string     `yaml:"encoding"`
	Auth     AuthConfig `yaml:"auth"`
	TLS      TLSConfig  `yaml:"tls"`
	// ISISLSDB opts the device in as an IS-IS LSDB source (the isis_lsdb
	// stream). Junos only: EOS 4.34 exports an empty OpenConfig LSDB.
	ISISLSDB bool `yaml:"isis_lsdb"`
	// BGP opts the device into the OpenConfig BGP stream (neighbors, peer-groups,
	// and network-instance interfaces).
	BGP bool `yaml:"bgp"`
	// Domains overrides per-domain enablement and sample intervals for this device.
	Domains map[string]DomainConfig `yaml:"domains,omitempty"`
	// Nudge sends a periodic authenticated gNMI Get while at least one stream is
	// connected, keeping Junos MX204 gRPC delivery from stalling; 0 disables it.
	Nudge OffDuration `yaml:"nudge,omitempty"`
}

// Target returns host:port for dialing, bracketing bare IPv6 literals while
// preserving gRPC URI targets (scheme://...) and already-bracketed IPv6 hosts.
func (d DeviceConfig) Target() string {
	if strings.Contains(d.Address, "://") {
		return fmt.Sprintf("%s:%d", d.Address, d.Port)
	}
	host := strings.TrimSuffix(strings.TrimPrefix(d.Address, "["), "]")
	return net.JoinHostPort(host, strconv.Itoa(d.Port))
}

// AuthConfig carries the username and exactly one password source. The literal
// form exists for throwaway labs; password_env and password_file are preferred.
type AuthConfig struct {
	Username        string `yaml:"username"`
	PasswordLiteral string `yaml:"password"`
	PasswordEnv     string `yaml:"password_env"`
	PasswordFile    string `yaml:"password_file"`

	password string
}

// Password returns the resolved password.
func (a AuthConfig) Password() string { return a.password }

type TLSConfig struct {
	Enabled    bool   `yaml:"enabled"`
	CAFile     string `yaml:"ca_file"`
	CertFile   string `yaml:"cert_file"`
	KeyFile    string `yaml:"key_file"`
	ServerName string `yaml:"server_name"`
	SkipVerify bool   `yaml:"skip_verify"`
}

var encodings = []string{"json_ietf", "json", "proto"}

// PlatformOptions resolves the effective platform.Options for d by layering
// fleet-wide telemetry.domains, device-level legacy aliases (isis_lsdb, bgp),
// and per-device domains overrides. Domains unsupported by d's platform are
// omitted so global fleet toggles never leak onto unsupported vendors.
func (c *Config) PlatformOptions(d DeviceConfig) platform.Options {
	opts := platform.Options{
		InterfaceInterval: c.Telemetry.InterfaceSampleInterval,
		LLDPInterval:      c.Telemetry.LLDPSampleInterval,
		BGPInterval:       c.Telemetry.BGPSampleInterval,
		LSDB:              d.ISISLSDB,
		BGP:               d.BGP,
	}
	adapter, hasAdapter := platform.Lookup(d.Platform)
	supported := func(dom semantic.Domain) bool {
		return !hasAdapter || adapter.SupportsDomain(dom)
	}
	var domains map[semantic.Domain]platform.DomainSetting
	merge := func(src map[string]DomainConfig) {
		for name, dc := range src {
			if dc.isEmpty() {
				continue
			}
			dom, ok := semantic.ValidDomain(name)
			if !ok || !supported(dom) {
				continue
			}
			if domains == nil {
				domains = map[semantic.Domain]platform.DomainSetting{}
			}
			cur := domains[dom]
			if dc.Enabled != nil {
				v := *dc.Enabled
				cur.Enabled = &v
			}
			if dc.SampleInterval != nil {
				cur.SampleInterval = *dc.SampleInterval
			}
			if dc.SilenceResubscribe != nil {
				v := time.Duration(*dc.SilenceResubscribe)
				cur.SilenceResubscribe = &v
			}
			if dc.MaxEntities != nil {
				v := *dc.MaxEntities
				cur.MaxEntities = &v
			}
			if dc.DropsOnlyStore != nil {
				v := *dc.DropsOnlyStore
				cur.DropsOnlyStore = &v
			}
			if dc.StoreAllComponents != nil {
				v := *dc.StoreAllComponents
				cur.StoreAllComponents = &v
			}
			domains[dom] = cur
		}
	}
	merge(c.Telemetry.Domains)
	if d.ISISLSDB && supported(semantic.DomainLSDB) {
		if domains == nil {
			domains = map[semantic.Domain]platform.DomainSetting{}
		}
		cur := domains[semantic.DomainLSDB]
		v := true
		cur.Enabled = &v
		domains[semantic.DomainLSDB] = cur
	}
	if d.BGP && supported(semantic.DomainBGP) {
		if domains == nil {
			domains = map[semantic.Domain]platform.DomainSetting{}
		}
		cur := domains[semantic.DomainBGP]
		v := true
		cur.Enabled = &v
		domains[semantic.DomainBGP] = cur
	}
	merge(d.Domains)
	if cur, ok := domains[semantic.DomainLSDB]; ok && cur.SilenceResubscribe == nil && (cur.Enabled == nil || *cur.Enabled) {
		v := platform.DefaultLSDBSilenceResubscribe
		cur.SilenceResubscribe = &v
		domains[semantic.DomainLSDB] = cur
	}
	if len(domains) > 0 {
		opts.Domains = domains
	}
	return opts
}

func boolPtr(b bool) *bool { return &b }

// Default returns the configuration with every default applied and no devices.
func Default() *Config {
	return &Config{
		Server: ServerConfig{Listen: "127.0.0.1:8080"},
		Telemetry: TelemetryConfig{
			InterfaceSampleInterval: time.Second,
			LLDPSampleInterval:      30 * time.Second,
			BGPSampleInterval:       30 * time.Second,
			StaleAfter:              5 * time.Second,
			LLDPRemovedRetention:    10 * time.Minute,
			LateAfter:               OffDuration(time.Minute),
			Encoding:                "json_ietf",
			TCPKeepalive: TCPKeepaliveConfig{
				Enabled:  boolPtr(true),
				Idle:     60 * time.Second,
				Interval: 15 * time.Second,
				Count:    4,
			},
			StartupStagger: StartupStaggerConfig{
				DeviceSpread: OffDuration(4 * time.Second),
				StreamStep:   OffDuration(250 * time.Millisecond),
			},
		},
		Logging: LoggingConfig{Level: "info", Format: "text"},
		API:     APIConfig{REST: true, WebSocket: true, Prometheus: true, EventsBuffer: 1000},
	}
}

// Load reads, parses and validates a YAML file.
func Load(path string) (*Config, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	return Parse(f)
}

// Parse decodes YAML, applies defaults, resolves secrets and validates.
func Parse(r io.Reader) (*Config, error) {
	cfg := Default()
	dec := yaml.NewDecoder(r)
	dec.KnownFields(true)
	if err := dec.Decode(cfg); err != nil {
		return nil, fmt.Errorf("parse config: %w", err)
	}
	if err := cfg.finalize(); err != nil {
		return nil, err
	}
	return cfg, nil
}

func (c *Config) finalize() error {
	if c.Server.Listen == "" {
		return fmt.Errorf("server.listen must not be empty")
	}
	if c.Server.DebugPprof {
		if err := validateLoopbackListen(c.Server.Listen); err != nil {
			return err
		}
	}
	if c.API.EventsBuffer < 0 {
		return fmt.Errorf("api.events_buffer must not be negative")
	}
	if (c.Server.TLS.CertFile == "") != (c.Server.TLS.KeyFile == "") {
		return fmt.Errorf("server.tls.cert_file and key_file must be set together")
	}
	for _, p := range c.Server.WebSocketOrigins {
		if _, err := path.Match(p, ""); err != nil { // the WebSocket origin check uses path.Match
			return fmt.Errorf("server.websocket_origins: %q: %w", p, err)
		}
	}
	if err := c.Server.Auth.resolve(); err != nil {
		return fmt.Errorf("server.auth: %w", err)
	}
	if err := c.Telemetry.validate(); err != nil {
		return err
	}
	c.Telemetry.Domains = pruneEmptyDomains(c.Telemetry.Domains)
	if len(c.Devices) == 0 {
		return fmt.Errorf("no devices configured")
	}
	seen := map[string]bool{}
	targets := map[string]string{} // Target() -> device name
	for i := range c.Devices {
		d := &c.Devices[i]
		if d.Name == "" {
			return fmt.Errorf("devices[%d]: name is required", i)
		}
		if seen[d.Name] {
			return fmt.Errorf("duplicate device name %q", d.Name)
		}
		seen[d.Name] = true
		if err := d.finalize(c.Telemetry.Encoding); err != nil {
			return fmt.Errorf("device %q: %w", d.Name, err)
		}
		adapter, _ := platform.Lookup(d.Platform)
		if len(adapter.Streams(c.PlatformOptions(*d))) == 0 {
			return fmt.Errorf("device %q: has no enabled domains", d.Name)
		}
		target := d.Target()
		if other, ok := targets[target]; ok {
			return fmt.Errorf("devices %q and %q both target %s", other, d.Name, target)
		}
		targets[target] = d.Name
	}
	return nil
}

func validDomainsList() string {
	all := semantic.AllDomains()
	names := make([]string, len(all))
	for i, d := range all {
		names[i] = string(d)
	}
	return strings.Join(names, ", ")
}

func sortedDomainKeys(m map[string]DomainConfig) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func (dc DomainConfig) isEmpty() bool {
	return dc.Enabled == nil && dc.SampleInterval == nil && dc.SilenceResubscribe == nil &&
		dc.MaxEntities == nil && dc.DropsOnlyStore == nil && dc.StoreAllComponents == nil
}

func pruneEmptyDomains(domains map[string]DomainConfig) map[string]DomainConfig {
	for name, dc := range domains {
		if dc.isEmpty() {
			delete(domains, name)
		}
	}
	if len(domains) == 0 {
		return nil
	}
	return domains
}

func domainSupportsMaxEntities(name string) bool {
	return name == string(semantic.DomainHardware) || name == string(semantic.DomainQoS)
}

func validateDomainEntries(prefix string, domains map[string]DomainConfig) error {
	for _, name := range sortedDomainKeys(domains) {
		if _, ok := semantic.ValidDomain(name); !ok {
			return fmt.Errorf("%s: unknown domain %q (supported: %s)", prefix, name, validDomainsList())
		}
		dc := domains[name]
		if dc.SampleInterval != nil && *dc.SampleInterval <= 0 {
			return fmt.Errorf("%s.%s.sample_interval must be positive", prefix, name)
		}
		if dc.SilenceResubscribe != nil && *dc.SilenceResubscribe < 0 {
			return fmt.Errorf("%s.%s.silence_resubscribe must not be negative", prefix, name)
		}
		if dc.MaxEntities != nil {
			if !domainSupportsMaxEntities(name) {
				return fmt.Errorf("%s.%s.max_entities is only supported on domains %q and %q", prefix, name, semantic.DomainHardware, semantic.DomainQoS)
			}
			if *dc.MaxEntities < 0 {
				return fmt.Errorf("%s.%s.max_entities must not be negative", prefix, name)
			}
		}
		if dc.DropsOnlyStore != nil && name != string(semantic.DomainQoS) {
			return fmt.Errorf("%s.%s.drops_only_store is only supported on domain %q", prefix, name, semantic.DomainQoS)
		}
		if dc.StoreAllComponents != nil && name != string(semantic.DomainHardware) {
			return fmt.Errorf("%s.%s.store_all_components is only supported on domain %q", prefix, name, semantic.DomainHardware)
		}
	}
	return nil
}

func (k TCPKeepaliveConfig) validate() error {
	if k.Idle < 0 {
		return fmt.Errorf("telemetry.tcp_keepalive.idle must not be negative")
	}
	if k.Interval < 0 {
		return fmt.Errorf("telemetry.tcp_keepalive.interval must not be negative")
	}
	if k.Count < 0 {
		return fmt.Errorf("telemetry.tcp_keepalive.count must not be negative")
	}
	return nil
}

func (s StartupStaggerConfig) validate() error {
	if s.DeviceSpread < 0 {
		return fmt.Errorf("telemetry.startup_stagger.device_spread must not be negative")
	}
	if s.StreamStep < 0 {
		return fmt.Errorf("telemetry.startup_stagger.stream_step must not be negative")
	}
	return nil
}

func (t TelemetryConfig) validate() error {
	for name, v := range map[string]time.Duration{
		"interface_sample_interval": t.InterfaceSampleInterval,
		"lldp_sample_interval":      t.LLDPSampleInterval,
		"bgp_sample_interval":       t.BGPSampleInterval,
		"stale_after":               t.StaleAfter,
		"lldp_removed_retention":    t.LLDPRemovedRetention,
	} {
		if v <= 0 {
			return fmt.Errorf("telemetry.%s must be positive", name)
		}
	}
	if t.InterfaceSampleInterval >= t.StaleAfter {
		return fmt.Errorf("telemetry.interface_sample_interval (%s) must be less than telemetry.stale_after (%s)", t.InterfaceSampleInterval, t.StaleAfter)
	}
	if t.LateAfter < 0 { // 0 is valid: it turns the flag off
		return fmt.Errorf("telemetry.late_after must not be negative")
	}
	if !contains(encodings, t.Encoding) {
		return fmt.Errorf("telemetry.encoding %q not supported (%s)", t.Encoding, strings.Join(encodings, ", "))
	}
	if err := t.TCPKeepalive.validate(); err != nil {
		return err
	}
	if err := t.StartupStagger.validate(); err != nil {
		return err
	}
	return validateDomainEntries("telemetry.domains", t.Domains)
}

func (d *DeviceConfig) finalize(defaultEncoding string) error {
	if d.Address == "" {
		return fmt.Errorf("address is required")
	}
	if d.Port == 0 {
		d.Port = 6030
	}
	if d.Port < 1 || d.Port > 65535 {
		return fmt.Errorf("port %d out of range 1-65535", d.Port)
	}
	if d.Encoding == "" {
		d.Encoding = defaultEncoding
	}
	if !contains(encodings, d.Encoding) {
		return fmt.Errorf("encoding %q not supported (%s)", d.Encoding, strings.Join(encodings, ", "))
	}
	adapter, ok := platform.Lookup(d.Platform)
	if !ok {
		return fmt.Errorf("unknown platform %q (supported: %s)", d.Platform, strings.Join(platform.Names(), ", "))
	}
	if d.Auth.Username == "" {
		return fmt.Errorf("auth.username is required")
	}
	if err := d.Auth.resolve(); err != nil {
		return fmt.Errorf("auth: %w", err)
	}
	if d.TLS.Enabled && d.TLS.CAFile == "" && !d.TLS.SkipVerify {
		return fmt.Errorf("tls.enabled requires ca_file (or skip_verify for labs)")
	}
	if err := validateDomainEntries("domains", d.Domains); err != nil {
		return err
	}
	d.Domains = pruneEmptyDomains(d.Domains)
	if d.BGP {
		if dc, ok := d.Domains[string(semantic.DomainBGP)]; ok && dc.Enabled != nil && !*dc.Enabled {
			return fmt.Errorf("conflict: bgp: true cannot be combined with domains.bgp.enabled: false")
		}
	}
	if d.ISISLSDB {
		if dc, ok := d.Domains[string(semantic.DomainLSDB)]; ok && dc.Enabled != nil && !*dc.Enabled {
			return fmt.Errorf("conflict: isis_lsdb: true cannot be combined with domains.lsdb.enabled: false")
		}
	}
	for _, name := range sortedDomainKeys(d.Domains) {
		dom, _ := semantic.ValidDomain(name)
		dc := d.Domains[name]
		if !adapter.SupportsDomain(dom) && ((dc.Enabled != nil && *dc.Enabled) || dc.SampleInterval != nil || (dc.SilenceResubscribe != nil && *dc.SilenceResubscribe > 0) || (dc.MaxEntities != nil && *dc.MaxEntities > 0) || dc.DropsOnlyStore != nil || dc.StoreAllComponents != nil) {
			return fmt.Errorf("domains.%s: domain %q is not supported on platform %q", name, dom, d.Platform)
		}
	}
	if d.ISISLSDB && !adapter.SupportsDomain(semantic.DomainLSDB) {
		return fmt.Errorf("isis_lsdb: supported on juniper-junos and juniper-junos-evo only (EOS 4.34 exports an empty OpenConfig LSDB)")
	}
	if d.BGP && !adapter.SupportsDomain(semantic.DomainBGP) {
		return fmt.Errorf("bgp: domain %q is not supported on platform %q", semantic.DomainBGP, d.Platform)
	}
	if d.Nudge < 0 {
		return fmt.Errorf("nudge must not be negative")
	}
	if d.Nudge > 0 && time.Duration(d.Nudge) < 100*time.Millisecond {
		return fmt.Errorf("nudge must be at least 100ms")
	}
	return nil
}

func (a *AuthConfig) resolve() error {
	sources := 0
	if a.PasswordFile != "" {
		sources++
	}
	if a.PasswordEnv != "" {
		sources++
	}
	if a.PasswordLiteral != "" {
		sources++
	}
	if sources == 0 {
		return fmt.Errorf("no password source (set password_env or password_file)")
	}
	if sources > 1 {
		return fmt.Errorf("set only one password source (password, password_env, or password_file)")
	}
	switch {
	case a.PasswordFile != "":
		b, err := os.ReadFile(a.PasswordFile)
		if err != nil {
			return fmt.Errorf("password_file: %w", err)
		}
		a.password = strings.TrimRight(string(b), "\r\n")
	case a.PasswordEnv != "":
		v, ok := os.LookupEnv(a.PasswordEnv)
		if !ok || v == "" {
			return fmt.Errorf("password_env %s is not set", a.PasswordEnv)
		}
		a.password = v
	case a.PasswordLiteral != "":
		a.password = a.PasswordLiteral
	}
	if a.password == "" {
		return fmt.Errorf("password is empty")
	}
	return nil
}

func (a *ServerAuthConfig) resolve() error {
	switch {
	case a.BearerTokenEnv != "" && a.BearerTokenFile != "":
		return fmt.Errorf("set bearer_token_env or bearer_token_file, not both")
	case a.BearerTokenFile != "":
		b, err := os.ReadFile(a.BearerTokenFile)
		if err != nil {
			return fmt.Errorf("bearer_token_file: %w", err)
		}
		a.token = strings.TrimRight(string(b), "\r\n")
	case a.BearerTokenEnv != "":
		v, ok := os.LookupEnv(a.BearerTokenEnv)
		if !ok || v == "" {
			return fmt.Errorf("bearer_token_env %s is not set", a.BearerTokenEnv)
		}
		a.token = v
	}
	a.token = strings.TrimSpace(a.token)
	if (a.BearerTokenEnv != "" || a.BearerTokenFile != "") && a.token == "" {
		return fmt.Errorf("bearer token is empty")
	}
	return nil
}

func validateLoopbackListen(addr string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("server.debug_pprof requires loopback server.listen host:port: %w", err)
	}
	if strings.EqualFold(host, "localhost") {
		return nil
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		return nil
	}
	return fmt.Errorf("server.debug_pprof requires a loopback server.listen host (127.0.0.1, ::1, or localhost), got %q", addr)
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}
