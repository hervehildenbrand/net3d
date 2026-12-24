package config

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/platform"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

const minimal = `
devices:
  - name: lab-arista
    address: 10.1.9.69
    platform: arista-eos
    auth:
      username: netstatex
      password_env: NETSTATEX_TEST_PASSWORD
`

func TestParse_minimal_appliesDefaults(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	cfg, err := Parse(strings.NewReader(minimal))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if cfg.Server.Listen != "127.0.0.1:8080" {
		t.Errorf("listen = %q", cfg.Server.Listen)
	}
	if cfg.Telemetry.InterfaceSampleInterval != time.Second || cfg.Telemetry.LLDPSampleInterval != 30*time.Second ||
		cfg.Telemetry.StaleAfter != 5*time.Second || cfg.Telemetry.LLDPRemovedRetention != 10*time.Minute ||
		cfg.Telemetry.Encoding != "json_ietf" {
		t.Errorf("telemetry defaults = %+v", cfg.Telemetry)
	}
	if !cfg.API.REST || !cfg.API.WebSocket || !cfg.API.Prometheus {
		t.Errorf("api defaults = %+v", cfg.API)
	}
	if cfg.Logging.Level != "info" || cfg.Logging.Format != "text" {
		t.Errorf("logging defaults = %+v", cfg.Logging)
	}
	d := cfg.Devices[0]
	if d.Port != 6030 || d.Encoding != "json_ietf" || d.TLS.Enabled {
		t.Errorf("device defaults = %+v", d)
	}
	if d.Auth.password != "secret" {
		t.Errorf("password not resolved from env")
	}
}

func TestParse_explicitFalseAPI_isHonored(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	cfg, err := Parse(strings.NewReader(minimal + "\napi:\n  prometheus: false\n"))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if cfg.API.Prometheus || !cfg.API.REST {
		t.Errorf("api = %+v", cfg.API)
	}
}

func TestParse_passwordFile_trimsTrailingNewline(t *testing.T) {
	dir := t.TempDir()
	f := filepath.Join(dir, "pw")
	if err := os.WriteFile(f, []byte("from-file\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	y := strings.Replace(minimal, "password_env: NETSTATEX_TEST_PASSWORD", "password_file: "+f, 1)
	cfg, err := Parse(strings.NewReader(y))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if got := cfg.Devices[0].Auth.Password(); got != "from-file" {
		t.Errorf("password = %q", got)
	}
}

func TestParse_missingPasswordSource_fails(t *testing.T) {
	y := strings.Replace(minimal, "      password_env: NETSTATEX_TEST_PASSWORD\n", "", 1)
	_, err := Parse(strings.NewReader(y))
	if err == nil || !strings.Contains(err.Error(), "password") {
		t.Fatalf("err = %v, want password error", err)
	}
}

func TestParse_unsetPasswordEnv_fails(t *testing.T) {
	_ = os.Unsetenv("NETSTATEX_TEST_PASSWORD")
	_, err := Parse(strings.NewReader(minimal))
	if err == nil || !strings.Contains(err.Error(), "NETSTATEX_TEST_PASSWORD") {
		t.Fatalf("err = %v, want unset env error", err)
	}
}

func TestParse_unknownPlatform_fails(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	y := strings.Replace(minimal, "arista-eos", "cisco-nxos", 1)
	_, err := Parse(strings.NewReader(y))
	if err == nil || !strings.Contains(err.Error(), "platform") {
		t.Fatalf("err = %v, want platform error", err)
	}
}

func TestParse_badDuration_fails(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	_, err := Parse(strings.NewReader(minimal + "\ntelemetry:\n  stale_after: soon\n"))
	if err == nil {
		t.Fatal("want error for bad duration")
	}
}

func TestParse_duplicateDeviceNames_fail(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	dup := minimal + strings.TrimPrefix(minimal, "\ndevices:\n")
	_, err := Parse(strings.NewReader(dup))
	if err == nil || !strings.Contains(err.Error(), "duplicate") {
		t.Fatalf("err = %v, want duplicate error", err)
	}
}

func TestParse_portOutOfRange_failsNamingDevice(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	for _, port := range []string{"-1", "65536", "100000"} {
		y := strings.Replace(minimal, "platform:", "port: "+port+"\n    platform:", 1)
		_, err := Parse(strings.NewReader(y))
		if err == nil || !strings.Contains(err.Error(), `"lab-arista"`) || !strings.Contains(err.Error(), "port") {
			t.Errorf("port %s: err = %v, want port error naming lab-arista", port, err)
		}
	}
}

func TestParse_duplicateTarget_failsNamingBothDevices(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	// The second entry spells out the default port the first one gets implicitly.
	second := strings.Replace(strings.TrimPrefix(minimal, "\ndevices:\n"), "lab-arista", "lab-arista-2", 1)
	second = strings.Replace(second, "platform:", "port: 6030\n    platform:", 1)
	_, err := Parse(strings.NewReader(minimal + second))
	if err == nil || !strings.Contains(err.Error(), `"lab-arista"`) || !strings.Contains(err.Error(), `"lab-arista-2"`) {
		t.Fatalf("err = %v, want duplicate target error naming both devices", err)
	}
}

func TestParse_sameAddressDifferentPorts_isAccepted(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	second := strings.Replace(strings.TrimPrefix(minimal, "\ndevices:\n"), "lab-arista", "lab-arista-2", 1)
	second = strings.Replace(second, "platform:", "port: 57400\n    platform:", 1)
	if _, err := Parse(strings.NewReader(minimal + second)); err != nil {
		t.Fatalf("err = %v, want nil", err)
	}
}

func TestParse_unknownField_fails(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	_, err := Parse(strings.NewReader(minimal + "\nserver:\n  listne: ':9000'\n"))
	if err == nil || !strings.Contains(err.Error(), "listne") {
		t.Fatalf("err = %v, want unknown field error", err)
	}
}

func TestParse_noDevices_fails(t *testing.T) {
	_, err := Parse(strings.NewReader("server:\n  listen: ':8080'\n"))
	if err == nil || !strings.Contains(err.Error(), "device") {
		t.Fatalf("err = %v, want no-devices error", err)
	}
}

func TestParse_tlsEnabledWithoutCA_requiresSkipVerify(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	_, err := Parse(strings.NewReader(minimal + "    tls:\n      enabled: true\n"))
	if err == nil || !strings.Contains(err.Error(), "ca_file") {
		t.Fatalf("err = %v, want ca_file error", err)
	}
}

func TestLoad_readsFile(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	f := filepath.Join(t.TempDir(), "netstatex.yaml")
	if err := os.WriteFile(f, []byte(minimal), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(f)
	if err != nil || len(cfg.Devices) != 1 {
		t.Fatalf("Load: cfg=%v err=%v", cfg, err)
	}
}

func TestParse_serverAuthAndTLS(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	t.Setenv("NSX_API_TOKEN", "tok-from-env")
	cfg, err := Parse(strings.NewReader("server:\n  auth:\n    bearer_token_env: NSX_API_TOKEN\n" + minimal))
	if err != nil || cfg.Server.Auth.Token() != "tok-from-env" {
		t.Fatalf("env token: %q %v", cfg.Server.Auth.Token(), err)
	}
	f := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(f, []byte("tok-from-file\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err = Parse(strings.NewReader("server:\n  auth:\n    bearer_token_file: " + f + "\n" + minimal))
	if err != nil || cfg.Server.Auth.Token() != "tok-from-file" {
		t.Fatalf("file token: %q %v", cfg.Server.Auth.Token(), err)
	}
	cfg, err = Parse(strings.NewReader(minimal))
	if err != nil || cfg.Server.Auth.Token() != "" {
		t.Fatalf("no auth by default: %q %v", cfg.Server.Auth.Token(), err)
	}
	for name, body := range map[string]string{
		"both sources": "server:\n  auth:\n    bearer_token_env: NSX_API_TOKEN\n    bearer_token_file: " + f + "\n",
		"unset env":    "server:\n  auth:\n    bearer_token_env: NSX_API_TOKEN_MISSING\n",
		"missing file": "server:\n  auth:\n    bearer_token_file: /nonexistent/token\n",
		"cert only":    "server:\n  tls:\n    cert_file: /tmp/c.pem\n",
		"key only":     "server:\n  tls:\n    key_file: /tmp/k.pem\n",
	} {
		if _, err := Parse(strings.NewReader(body + minimal)); err == nil || !strings.Contains(err.Error(), "server.") {
			t.Errorf("%s: accepted, or error does not name the section: %v", name, err)
		}
	}
	cfg, err = Parse(strings.NewReader("server:\n  tls:\n    cert_file: /tmp/c.pem\n    key_file: /tmp/k.pem\n" + minimal))
	if err != nil || cfg.Server.TLS.CertFile != "/tmp/c.pem" || cfg.Server.TLS.KeyFile != "/tmp/k.pem" {
		t.Fatalf("tls pair: %+v %v", cfg.Server.TLS, err)
	}
}

func TestParse_serverAuthTokenIsTrimmed(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")

	f := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(f, []byte("tok-with-space \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Parse(strings.NewReader("server:\n  auth:\n    bearer_token_file: " + f + "\n" + minimal))
	if err != nil || cfg.Server.Auth.Token() != "tok-with-space" {
		t.Fatalf("file token: %q %v", cfg.Server.Auth.Token(), err)
	}

	blank := filepath.Join(t.TempDir(), "blank-token")
	if err := os.WriteFile(blank, []byte("  \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Parse(strings.NewReader("server:\n  auth:\n    bearer_token_file: " + blank + "\n" + minimal)); err == nil || !strings.Contains(err.Error(), "server.auth") {
		t.Fatalf("blank file token: err = %v, want server.auth error", err)
	}

	t.Setenv("NSX_API_TOKEN_BLANK", " ")
	if _, err := Parse(strings.NewReader("server:\n  auth:\n    bearer_token_env: NSX_API_TOKEN_BLANK\n" + minimal)); err == nil || !strings.Contains(err.Error(), "server.auth") {
		t.Fatalf("blank env token: err = %v, want server.auth error", err)
	}
}

func TestParse_juniperJunosEvo_isASupportedPlatform(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	if _, err := Parse(strings.NewReader(strings.Replace(minimal, "arista-eos", "juniper-junos-evo", 1))); err != nil {
		t.Fatalf("Parse: %v", err)
	}
}

func TestParse_juniperJunos_isASupportedPlatform(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	if _, err := Parse(strings.NewReader(strings.Replace(minimal, "arista-eos", "juniper-junos", 1))); err != nil {
		t.Fatalf("Parse: %v", err)
	}
}

func TestParse_juniperJunosACX_isASupportedPlatform(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	if _, err := Parse(strings.NewReader(strings.Replace(minimal, "arista-eos", "juniper-junos-acx", 1))); err != nil {
		t.Fatalf("Parse: %v", err)
	}
}

// isis_lsdb was not measured on the ACX5448.
func TestParse_isisLSDB_rejectedOnACX(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	_, err := Parse(strings.NewReader(strings.Replace(minimal, "arista-eos", "juniper-junos-acx", 1) + "    isis_lsdb: true\n"))
	if err == nil || !strings.Contains(err.Error(), "isis_lsdb: supported on juniper-junos and juniper-junos-evo only") {
		t.Fatalf("err = %v, want the isis_lsdb rejection", err)
	}
}

func TestParse_isisLSDB_junosOnly(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	for _, platform := range []string{"juniper-junos", "juniper-junos-evo"} {
		y := strings.Replace(minimal, "arista-eos", platform, 1) + "    isis_lsdb: true\n"
		cfg, err := Parse(strings.NewReader(y))
		if err != nil {
			t.Fatalf("%s: Parse: %v", platform, err)
		}
		if !cfg.Devices[0].ISISLSDB {
			t.Errorf("%s: ISISLSDB not set", platform)
		}
	}
	const want = "isis_lsdb: supported on juniper-junos and juniper-junos-evo only (EOS 4.34 exports an empty OpenConfig LSDB)"
	_, err := Parse(strings.NewReader(minimal + "    isis_lsdb: true\n"))
	if err == nil || !strings.Contains(err.Error(), want) {
		t.Fatalf("err = %v, want %q", err, want)
	}
}

func TestParse_eventsBuffer_defaultAndValidation(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	cfg, err := Parse(strings.NewReader(minimal))
	if err != nil || cfg.API.EventsBuffer != 1000 {
		t.Fatalf("default events_buffer = %d, %v", cfg.API.EventsBuffer, err)
	}
	cfg, err = Parse(strings.NewReader("api:\n  events_buffer: 0\n" + minimal))
	if err != nil || cfg.API.EventsBuffer != 0 {
		t.Fatalf("explicit 0 must disable: %d, %v", cfg.API.EventsBuffer, err)
	}
	if _, err := Parse(strings.NewReader("api:\n  events_buffer: -1\n" + minimal)); err == nil || !strings.Contains(err.Error(), "events_buffer") {
		t.Fatalf("negative accepted: %v", err)
	}
}

func TestParse_bgpOption_andSampleInterval(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	cfg, err := Parse(strings.NewReader(minimal))
	if err != nil {
		t.Fatalf("Parse default: %v", err)
	}
	if cfg.Telemetry.BGPSampleInterval != 30*time.Second {
		t.Fatalf("default bgp_sample_interval = %v, want 30s", cfg.Telemetry.BGPSampleInterval)
	}
	if cfg.Devices[0].BGP {
		t.Fatalf("default device.BGP = true, want false")
	}

	y := "telemetry:\n  bgp_sample_interval: 15s\n" + strings.Replace(minimal, "arista-eos", "juniper-junos", 1) + "    bgp: true\n"
	cfg, err = Parse(strings.NewReader(y))
	if err != nil {
		t.Fatalf("Parse bgp: %v", err)
	}
	if cfg.Telemetry.BGPSampleInterval != 15*time.Second || !cfg.Devices[0].BGP {
		t.Fatalf("bgp config = interval %v, bgp %v", cfg.Telemetry.BGPSampleInterval, cfg.Devices[0].BGP)
	}

	if _, err := Parse(strings.NewReader("telemetry:\n  bgp_sample_interval: 0s\n" + minimal)); err == nil || !strings.Contains(err.Error(), "bgp_sample_interval") {
		t.Fatalf("zero bgp_sample_interval accepted: %v", err)
	}
}

func TestParse_websocketOrigins_areKept(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	cfg, err := Parse(strings.NewReader(minimal + "\nserver:\n  websocket_origins: [\"dash.example.net\", \"*.example.org\"]\n"))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if got := cfg.Server.WebSocketOrigins; len(got) != 2 || got[0] != "dash.example.net" || got[1] != "*.example.org" {
		t.Errorf("websocket_origins = %v", got)
	}
}

func TestParse_malformedWebsocketOrigin_fails(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	_, err := Parse(strings.NewReader(minimal + "\nserver:\n  websocket_origins: [\"dash[.example.net\"]\n"))
	if err == nil || !strings.Contains(err.Error(), "server.websocket_origins") {
		t.Fatalf("err = %v, want server.websocket_origins error", err)
	}
}

func TestParse_domains_globalSkipUnsupported_deviceRejectUnsupportedAndConflicts(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")

	t.Run("global ospf enabled on mixed openconfig and IOS-XR skips openconfig and enables IOS-XR", func(t *testing.T) {
		y := `
telemetry:
  domains:
    ospf:
      enabled: true
    optics:
      enabled: false
      sample_interval: 45s
devices:
  - name: oc1
    address: 10.0.0.1
    platform: openconfig
    auth: { username: u, password_env: NETSTATEX_TEST_PASSWORD }
    domains:
      optics:
        enabled: true
  - name: xr1
    address: 10.0.0.2
    platform: cisco-iosxr
    auth: { username: u, password_env: NETSTATEX_TEST_PASSWORD }
`
		cfg, err := Parse(strings.NewReader(y))
		if err != nil {
			t.Fatalf("Parse mixed-vendor global ospf: %v", err)
		}
		ocOpts := cfg.PlatformOptions(cfg.Devices[0])
		if _, has := ocOpts.Domains[semantic.DomainOSPF]; has {
			t.Errorf("openconfig PlatformOptions should skip unsupported ospf, got %+v", ocOpts.Domains)
		}
		optSetting, has := ocOpts.Domains[semantic.DomainOptics]
		if !has || optSetting.Enabled == nil || !*optSetting.Enabled || optSetting.SampleInterval != 45*time.Second {
			t.Errorf("openconfig optics override should merge device enabled=true with global interval=45s, got %+v", optSetting)
		}
		ocAdapter, _ := platform.Lookup("openconfig")
		for _, st := range ocAdapter.Streams(ocOpts) {
			if st.Name == "ospf" {
				t.Errorf("openconfig streams unexpectedly included ospf")
			}
		}

		xrOpts := cfg.PlatformOptions(cfg.Devices[1])
		ospfSetting, has := xrOpts.Domains[semantic.DomainOSPF]
		if !has || ospfSetting.Enabled == nil || !*ospfSetting.Enabled {
			t.Errorf("xr PlatformOptions missing ospf enabled=true: %+v", xrOpts.Domains)
		}
		xrOptSetting, has := xrOpts.Domains[semantic.DomainOptics]
		if !has || xrOptSetting.Enabled == nil || *xrOptSetting.Enabled {
			t.Errorf("xr PlatformOptions should inherit global optics enabled=false: %+v", xrOptSetting)
		}
		xrAdapter, _ := platform.Lookup("cisco-iosxr")
		hasOSPF, hasOptics := false, false
		for _, st := range xrAdapter.Streams(xrOpts) {
			if st.Name == "ospf" {
				hasOSPF = true
			}
			if st.Name == "optics" {
				hasOptics = true
			}
		}
		if !hasOSPF || hasOptics {
			t.Errorf("xr streams: hasOSPF=%v (want true), hasOptics=%v (want false)", hasOSPF, hasOptics)
		}
	})

	t.Run("per-device arista-eos ospf opt-in is accepted", func(t *testing.T) {
		y := minimal + "    domains:\n      ospf:\n        enabled: true\n"
		cfg, err := Parse(strings.NewReader(y))
		if err != nil {
			t.Fatalf("Parse eos ospf opt-in: %v", err)
		}
		eosOpts := cfg.PlatformOptions(cfg.Devices[0])
		eosAdapter, _ := platform.Lookup("arista-eos")
		hasOSPF := false
		for _, st := range eosAdapter.Streams(eosOpts) {
			if st.Name == "ospf" {
				hasOSPF = true
			}
		}
		if !hasOSPF {
			t.Errorf("arista-eos streams did not include opted-in ospf")
		}
	})

	t.Run("per-device unsupported domain enabled true fails naming platform and domain", func(t *testing.T) {
		y := minimal + "    domains:\n      lsdb:\n        enabled: true\n"
		_, err := Parse(strings.NewReader(y))
		if err == nil || !strings.Contains(err.Error(), "arista-eos") || !strings.Contains(err.Error(), "lsdb") {
			t.Fatalf("err = %v, want error naming arista-eos and lsdb", err)
		}
	})

	t.Run("per-device unsupported domain sample_interval fails naming platform and domain", func(t *testing.T) {
		y := minimal + "    domains:\n      lsdb:\n        sample_interval: 15s\n"
		_, err := Parse(strings.NewReader(y))
		if err == nil || !strings.Contains(err.Error(), "arista-eos") || !strings.Contains(err.Error(), "lsdb") {
			t.Fatalf("err = %v, want error naming arista-eos and lsdb", err)
		}
	})

	t.Run("per-device unsupported domain enabled false is permitted", func(t *testing.T) {
		y := "telemetry:\n  domains:\n    lsdb:\n      enabled: true\n" + minimal + "    domains:\n      lsdb:\n        enabled: false\n"
		if _, err := Parse(strings.NewReader(y)); err != nil {
			t.Fatalf("enabled: false on unsupported domain should be permitted, got: %v", err)
		}
	})

	t.Run("unknown domain name rejected per-device and globally", func(t *testing.T) {
		if _, err := Parse(strings.NewReader(minimal + "    domains:\n      unknown_dom:\n        enabled: true\n")); err == nil || !strings.Contains(err.Error(), "unknown_dom") {
			t.Fatalf("per-device unknown domain err = %v", err)
		}
		if _, err := Parse(strings.NewReader("telemetry:\n  domains:\n    unknown_dom:\n      enabled: true\n" + minimal)); err == nil || !strings.Contains(err.Error(), "unknown_dom") {
			t.Fatalf("global unknown domain err = %v", err)
		}
	})

	t.Run("non-positive sample_interval rejected per-device and globally", func(t *testing.T) {
		for _, dur := range []string{"0s", "-5s"} {
			if _, err := Parse(strings.NewReader(minimal + "    domains:\n      optics:\n        sample_interval: " + dur + "\n")); err == nil || !strings.Contains(err.Error(), "sample_interval") {
				t.Errorf("per-device %s: err = %v, want sample_interval error", dur, err)
			}
			if _, err := Parse(strings.NewReader("telemetry:\n  domains:\n    optics:\n      sample_interval: " + dur + "\n" + minimal)); err == nil || !strings.Contains(err.Error(), "sample_interval") {
				t.Errorf("global %s: err = %v, want sample_interval error", dur, err)
			}
		}
	})

	t.Run("legacy alias conflicts fail validation", func(t *testing.T) {
		yBGP := minimal + "    bgp: true\n    domains:\n      bgp:\n        enabled: false\n"
		if _, err := Parse(strings.NewReader(yBGP)); err == nil || !strings.Contains(err.Error(), "conflict") {
			t.Errorf("bgp conflict: err = %v, want conflict error", err)
		}
		yLSDB := strings.Replace(minimal, "arista-eos", "juniper-junos", 1) + "    isis_lsdb: true\n    domains:\n      lsdb:\n        enabled: false\n"
		if _, err := Parse(strings.NewReader(yLSDB)); err == nil || !strings.Contains(err.Error(), "conflict") {
			t.Errorf("lsdb conflict: err = %v, want conflict error", err)
		}
	})

	t.Run("legacy bgp on unsupported ACX rejected", func(t *testing.T) {
		y := strings.Replace(minimal, "arista-eos", "juniper-junos-acx", 1) + "    bgp: true\n"
		if _, err := Parse(strings.NewReader(y)); err == nil || !strings.Contains(err.Error(), "juniper-junos-acx") || !strings.Contains(err.Error(), "bgp") {
			t.Fatalf("acx bgp: err = %v, want error naming platform and domain", err)
		}
	})

	t.Run("device legacy bgp true overrides global domains bgp false", func(t *testing.T) {
		y := "telemetry:\n  domains:\n    bgp:\n      enabled: false\n" + minimal + "    bgp: true\n"
		cfg, err := Parse(strings.NewReader(y))
		if err != nil {
			t.Fatalf("Parse: %v", err)
		}
		opts := cfg.PlatformOptions(cfg.Devices[0])
		a, _ := platform.Lookup("arista-eos")
		hasBGP := false
		for _, st := range a.Streams(opts) {
			if st.Name == "bgp" {
				hasBGP = true
			}
		}
		if !hasBGP {
			t.Fatalf("device legacy bgp: true did not override global telemetry.domains.bgp.enabled: false; opts=%+v", opts)
		}
	})

	t.Run("disabling every supported domain on a device fails", func(t *testing.T) {
		y := strings.Replace(minimal, "arista-eos", "juniper-junos-acx", 1) + `    domains:
      interface: { enabled: false }
      lldp: { enabled: false }
      isis: { enabled: false }
      system: { enabled: false }
      resources: { enabled: false }
      ntp: { enabled: false }
`
		if _, err := Parse(strings.NewReader(y)); err == nil || !strings.Contains(err.Error(), "has no enabled domains") {
			t.Fatalf("all disabled per-device: err = %v, want 'has no enabled domains'", err)
		}
	})

	t.Run("disabling every supported domain globally fails for affected device", func(t *testing.T) {
		y := `
telemetry:
  domains:
    interface: { enabled: false }
    lldp: { enabled: false }
    isis: { enabled: false }
    system: { enabled: false }
    resources: { enabled: false }
    ntp: { enabled: false }
` + strings.Replace(minimal, "arista-eos", "juniper-junos-acx", 1)
		if _, err := Parse(strings.NewReader(y)); err == nil || !strings.Contains(err.Error(), "has no enabled domains") {
			t.Fatalf("all disabled globally: err = %v, want 'has no enabled domains'", err)
		}
	})

	t.Run("empty domain blocks are pruned during finalize and ignored by PlatformOptions", func(t *testing.T) {
		base, err := Parse(strings.NewReader(minimal))
		if err != nil {
			t.Fatalf("Parse base: %v", err)
		}
		withEmptyGlobal, err := Parse(strings.NewReader("telemetry:\n  domains:\n    optics: {}\n    lldp:\n" + minimal))
		if err != nil {
			t.Fatalf("Parse empty global domains: %v", err)
		}
		withEmptyDevice, err := Parse(strings.NewReader(minimal + "    domains:\n      optics: {}\n"))
		if err != nil {
			t.Fatalf("Parse empty device domains: %v", err)
		}
		if withEmptyGlobal.Telemetry.Domains != nil {
			t.Fatalf("empty global domains not pruned to nil: %+v", withEmptyGlobal.Telemetry.Domains)
		}
		if withEmptyDevice.Devices[0].Domains != nil || !reflect.DeepEqual(withEmptyDevice.Devices[0], base.Devices[0]) {
			t.Fatalf("empty device domains not pruned to nil: got %+v, want %+v", withEmptyDevice.Devices[0], base.Devices[0])
		}
		baseOpts := base.PlatformOptions(base.Devices[0])
		if got := withEmptyGlobal.PlatformOptions(withEmptyGlobal.Devices[0]); got.Domains != nil || !reflect.DeepEqual(got, baseOpts) {
			t.Fatalf("empty global domain block altered PlatformOptions: got %+v, want %+v", got, baseOpts)
		}
		if got := withEmptyDevice.PlatformOptions(withEmptyDevice.Devices[0]); got.Domains != nil || !reflect.DeepEqual(got, baseOpts) {
			t.Fatalf("empty device domain block altered PlatformOptions: got %+v, want %+v", got, baseOpts)
		}
		// Mixed empty + populated entries prune only the empty key.
		mixed, err := Parse(strings.NewReader(minimal + "    domains:\n      optics:\n        enabled: false\n      lldp: {}\n"))
		if err != nil {
			t.Fatalf("Parse mixed device domains: %v", err)
		}
		if len(mixed.Devices[0].Domains) != 1 || mixed.Devices[0].Domains["optics"].Enabled == nil || *mixed.Devices[0].Domains["optics"].Enabled {
			t.Fatalf("mixed device domains = %+v, want only optics enabled=false", mixed.Devices[0].Domains)
		}
		// Unknown domain names with empty blocks must still fail validation before pruning.
		if _, err := Parse(strings.NewReader(minimal + "    domains:\n      bogus: {}\n")); err == nil || !strings.Contains(err.Error(), "bogus") {
			t.Fatalf("per-device empty bogus domain err = %v, want error naming bogus", err)
		}
		if _, err := Parse(strings.NewReader("telemetry:\n  domains:\n    bogus: {}\n" + minimal)); err == nil || !strings.Contains(err.Error(), "bogus") {
			t.Fatalf("global empty bogus domain err = %v, want error naming bogus", err)
		}
		// Callers building Config in memory without Parse must still ignore empty entries in PlatformOptions.
		inMem := *base
		inMem.Telemetry.Domains = map[string]DomainConfig{"optics": {}}
		if got := inMem.PlatformOptions(inMem.Devices[0]); got.Domains != nil || !reflect.DeepEqual(got, baseOpts) {
			t.Fatalf("in-memory empty domain altered PlatformOptions: got %+v, want %+v", got, baseOpts)
		}
	})
}

// A config written before late_after existed gets the limit; 0 is the documented
// way to switch the flag off, so it must not be caught by the positive-only check.
func TestParse_lateAfter_defaultsTo60sAcceptsZeroRejectsNegative(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	for in, want := range map[string]time.Duration{
		"":                                  60 * time.Second,
		"telemetry:\n  late_after: 0\n":     0,
		"telemetry:\n  late_after: 0s\n":    0,
		"telemetry:\n  late_after: 90s\n":   90 * time.Second,
		"telemetry:\n  stale_after: 9s\n":   60 * time.Second,
		"telemetry:\n  late_after: 500ms\n": 500 * time.Millisecond,
	} {
		cfg, err := Parse(strings.NewReader(in + minimal))
		if err != nil {
			t.Fatalf("%q: %v", in, err)
		}
		if got := time.Duration(cfg.Telemetry.LateAfter); got != want {
			t.Errorf("%q: late_after = %v, want %v", in, got, want)
		}
	}
	_, err := Parse(strings.NewReader("telemetry:\n  late_after: -1s\n" + minimal))
	if err == nil || !strings.Contains(err.Error(), "telemetry.late_after") {
		t.Fatalf("negative late_after: err = %v, want one naming telemetry.late_after", err)
	}
	if _, err := Parse(strings.NewReader("telemetry:\n  late_after: soon\n" + minimal)); err == nil || !strings.Contains(err.Error(), "line 2") {
		t.Fatalf("unparsable late_after: err = %v, want one naming line 2", err)
	}
}

func TestParse_nudge_acceptsDurationRejectsBelow100ms(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	for _, tc := range []struct {
		line string
		want time.Duration
	}{
		{"", 0},
		{"    nudge: 0\n", 0},
		{"    nudge: 0s\n", 0},
		{"    nudge: 100ms\n", 100 * time.Millisecond},
		{"    nudge: 500ms\n", 500 * time.Millisecond},
		{"    nudge: 5s\n", 5 * time.Second},
	} {
		cfg, err := Parse(strings.NewReader(minimal + tc.line))
		if err != nil {
			t.Fatalf("%q: %v", tc.line, err)
		}
		if got := time.Duration(cfg.Devices[0].Nudge); got != tc.want {
			t.Errorf("%q: nudge = %v, want %v", tc.line, got, tc.want)
		}
	}
	for _, bad := range []string{
		"    nudge: 50ms\n",
		"    nudge: 99ms\n",
		"    nudge: -1s\n",
	} {
		_, err := Parse(strings.NewReader(minimal + bad))
		if err == nil || !strings.Contains(err.Error(), "lab-arista") || !strings.Contains(err.Error(), "nudge") {
			t.Fatalf("%q: err = %v, want error naming lab-arista and nudge", bad, err)
		}
	}
	if _, err := Parse(strings.NewReader(minimal + "    nudge: soon\n")); err == nil || !strings.Contains(err.Error(), "line") {
		t.Fatalf("unparsable nudge: err = %v, want error naming line", err)
	}
}

func TestParse_interfaceSampleIntervalNotLessThanStaleAfter_fails(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	for _, y := range []string{
		"telemetry:\n  interface_sample_interval: 5s\n  stale_after: 5s\n" + minimal,
		"telemetry:\n  interface_sample_interval: 10s\n  stale_after: 5s\n" + minimal,
	} {
		_, err := Parse(strings.NewReader(y))
		if err == nil || !strings.Contains(err.Error(), "interface_sample_interval") {
			t.Fatalf("%q: err = %v, want error naming interface_sample_interval", y, err)
		}
	}
	// Per-device sample_interval >= stale_after remains valid (store/engine scale per-device thresholds).
	perDev := minimal + "    domains:\n      interface:\n        sample_interval: 10s\n"
	if _, err := Parse(strings.NewReader(perDev)); err != nil {
		t.Fatalf("per-device interface sample_interval >= stale_after rejected: %v", err)
	}
}

func TestDeviceConfig_Target_ipv6AndURIs(t *testing.T) {
	cases := []struct {
		addr string
		port int
		want string
	}{
		{"192.0.2.69", 6030, "192.0.2.69:6030"},
		{"rtr1.example.com", 32767, "rtr1.example.com:32767"},
		{"2001:db8::1", 6030, "[2001:db8::1]:6030"},
		{"[2001:db8::1]", 6030, "[2001:db8::1]:6030"},
		{"passthrough:///gnmitest", 6030, "passthrough:///gnmitest:6030"},
		{"passthrough:///gnmitest", 6031, "passthrough:///gnmitest:6031"},
	}
	for _, tc := range cases {
		d := DeviceConfig{Address: tc.addr, Port: tc.port}
		if got := d.Target(); got != tc.want {
			t.Errorf("Target(%q, %d) = %q, want %q", tc.addr, tc.port, got, tc.want)
		}
	}
}

func TestParse_authPassword_exclusivityNonEmptyAndSpacePreservation(t *testing.T) {
	dir := t.TempDir()
	pwFile := filepath.Join(dir, "pw")
	if err := os.WriteFile(pwFile, []byte(" my secret pass \r\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NETSTATEX_TEST_PASSWORD", " env pass ")

	// Multiple password sources must be rejected.
	for _, tc := range []struct {
		name string
		auth string
	}{
		{"literal_and_env", "password: lit\n      password_env: NETSTATEX_TEST_PASSWORD"},
		{"env_and_file", "password_env: NETSTATEX_TEST_PASSWORD\n      password_file: " + pwFile},
		{"literal_and_file", "password: lit\n      password_file: " + pwFile},
		{"all_three", "password: lit\n      password_env: NETSTATEX_TEST_PASSWORD\n      password_file: " + pwFile},
	} {
		t.Run("multiple_"+tc.name, func(t *testing.T) {
			y := strings.Replace(minimal, "password_env: NETSTATEX_TEST_PASSWORD", tc.auth, 1)
			if _, err := Parse(strings.NewReader(y)); err == nil {
				t.Fatalf("%s: expected error for multiple password sources", tc.name)
			}
		})
	}

	// Empty / newline-only password_file must be rejected.
	for _, tc := range []struct {
		name, content string
	}{
		{"empty", ""},
		{"lf_only", "\n"},
		{"crlf_only", "\r\n"},
	} {
		t.Run("empty_file_"+tc.name, func(t *testing.T) {
			f := filepath.Join(dir, "empty-"+tc.name)
			if err := os.WriteFile(f, []byte(tc.content), 0o600); err != nil {
				t.Fatal(err)
			}
			y := strings.Replace(minimal, "password_env: NETSTATEX_TEST_PASSWORD", "password_file: "+f, 1)
			if _, err := Parse(strings.NewReader(y)); err == nil {
				t.Fatalf("%s: expected error for empty password_file", tc.name)
			}
		})
	}

	// Intentional spaces must be preserved (only trailing \r\n trimmed from password_file).
	yFile := strings.Replace(minimal, "password_env: NETSTATEX_TEST_PASSWORD", "password_file: "+pwFile, 1)
	cfg, err := Parse(strings.NewReader(yFile))
	if err != nil {
		t.Fatalf("password_file with spaces: %v", err)
	}
	if got := cfg.Devices[0].Auth.Password(); got != " my secret pass " {
		t.Fatalf("password_file = %q, want %q", got, " my secret pass ")
	}

	cfgEnv, err := Parse(strings.NewReader(minimal))
	if err != nil {
		t.Fatalf("password_env with spaces: %v", err)
	}
	if got := cfgEnv.Devices[0].Auth.Password(); got != " env pass " {
		t.Fatalf("password_env = %q, want %q", got, " env pass ")
	}

	yLit := strings.Replace(minimal, "password_env: NETSTATEX_TEST_PASSWORD", `password: " lit pass "`, 1)
	cfgLit, err := Parse(strings.NewReader(yLit))
	if err != nil {
		t.Fatalf("password literal with spaces: %v", err)
	}
	if got := cfgLit.Devices[0].Auth.Password(); got != " lit pass " {
		t.Fatalf("password literal = %q, want %q", got, " lit pass ")
	}
}

func TestConfig_TCPKeepaliveAndSilenceResubscribe_DefaultsAndOverrides(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")
	junosBase := strings.Replace(minimal, "arista-eos", "juniper-junos", 1) + "    isis_lsdb: true\n"

	// Defaults: TCP keepalive enabled 60s/15s/4, LSDB silence_resubscribe 30m, other domains 0.
	cfg, err := Parse(strings.NewReader(junosBase))
	if err != nil {
		t.Fatalf("Parse defaults: %v", err)
	}
	tk := cfg.Telemetry.TCPKeepalive
	if tk.Enabled == nil || !*tk.Enabled || tk.Idle != 60*time.Second || tk.Interval != 15*time.Second || tk.Count != 4 {
		t.Fatalf("default tcp_keepalive = %+v, want enabled=true idle=60s interval=15s count=4", tk)
	}
	opts := cfg.PlatformOptions(cfg.Devices[0])
	lsdbSetting, hasLSDB := opts.Domains[semantic.DomainLSDB]
	if !hasLSDB || lsdbSetting.SilenceResubscribe == nil || *lsdbSetting.SilenceResubscribe != 30*time.Minute {
		t.Fatalf("default LSDB PlatformOptions = %+v, want silence_resubscribe=30m", lsdbSetting)
	}
	if isisSetting, has := opts.Domains[semantic.DomainISIS]; has && isisSetting.SilenceResubscribe != nil && *isisSetting.SilenceResubscribe != 0 {
		t.Fatalf("default ISIS SilenceResubscribe = %v, want unset/0", *isisSetting.SilenceResubscribe)
	}

	// Overrides: partial tcp_keepalive override, enabled: false, per-domain 15m and 0.
	custom := `
telemetry:
  tcp_keepalive:
    idle: 30s
    interval: 10s
    count: 3
  domains:
    lsdb:
      silence_resubscribe: 15m
    isis:
      silence_resubscribe: 20m
` + junosBase + `    domains:
      isis:
        silence_resubscribe: 0
`
	cfg, err = Parse(strings.NewReader(custom))
	if err != nil {
		t.Fatalf("Parse custom: %v", err)
	}
	tk = cfg.Telemetry.TCPKeepalive
	if tk.Enabled == nil || !*tk.Enabled || tk.Idle != 30*time.Second || tk.Interval != 10*time.Second || tk.Count != 3 {
		t.Fatalf("custom tcp_keepalive = %+v, want enabled=true idle=30s interval=10s count=3", tk)
	}
	opts = cfg.PlatformOptions(cfg.Devices[0])
	if got := opts.Domains[semantic.DomainLSDB].SilenceResubscribe; got == nil || *got != 15*time.Minute {
		t.Fatalf("custom LSDB SilenceResubscribe = %v, want 15m", got)
	}
	if got := opts.Domains[semantic.DomainISIS].SilenceResubscribe; got == nil || *got != 0 {
		t.Fatalf("custom ISIS SilenceResubscribe = %v, want 0", got)
	}

	// Explicit disable of tcp_keepalive and LSDB silence_resubscribe.
	disabled := `
telemetry:
  tcp_keepalive:
    enabled: false
` + junosBase + `    domains:
      lsdb:
        silence_resubscribe: 0
`
	cfg, err = Parse(strings.NewReader(disabled))
	if err != nil {
		t.Fatalf("Parse disabled: %v", err)
	}
	if cfg.Telemetry.TCPKeepalive.Enabled == nil || *cfg.Telemetry.TCPKeepalive.Enabled {
		t.Fatalf("disabled tcp_keepalive.Enabled = %v, want false", cfg.Telemetry.TCPKeepalive.Enabled)
	}
	if got := cfg.PlatformOptions(cfg.Devices[0]).Domains[semantic.DomainLSDB].SilenceResubscribe; got == nil || *got != 0 {
		t.Fatalf("disabled LSDB SilenceResubscribe = %v, want 0", got)
	}

	// Reject negative values and unsupported device domains.
	for _, tc := range []struct {
		name, yaml, want string
	}{
		{"negative idle", "telemetry:\n  tcp_keepalive:\n    idle: -1s\n" + minimal, "tcp_keepalive.idle"},
		{"negative interval", "telemetry:\n  tcp_keepalive:\n    interval: -1s\n" + minimal, "tcp_keepalive.interval"},
		{"negative count", "telemetry:\n  tcp_keepalive:\n    count: -1\n" + minimal, "tcp_keepalive.count"},
		{"negative global silence", "telemetry:\n  domains:\n    isis:\n      silence_resubscribe: -1s\n" + minimal, "silence_resubscribe"},
		{"negative device silence", minimal + "    domains:\n      isis:\n        silence_resubscribe: -5m\n", "silence_resubscribe"},
		{"unsupported device silence", minimal + "    domains:\n      lsdb:\n        silence_resubscribe: 15m\n", "lsdb"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := Parse(strings.NewReader(tc.yaml)); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("%s: err = %v, want error containing %q", tc.name, err, tc.want)
			}
		})
	}
}

func TestConfig_StartupStagger_DefaultsAndZeroOff(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")

	// Defaults: device_spread 4s, stream_step 250ms.
	cfg, err := Parse(strings.NewReader(minimal))
	if err != nil {
		t.Fatalf("Parse defaults: %v", err)
	}
	st := cfg.Telemetry.StartupStagger
	if st.DeviceSpread != OffDuration(4*time.Second) || st.StreamStep != OffDuration(250*time.Millisecond) {
		t.Fatalf("default startup_stagger = %+v, want DeviceSpread=4s StreamStep=250ms", st)
	}

	// Independent 0 disables one knob while leaving the other at its default.
	cfg, err = Parse(strings.NewReader("telemetry:\n  startup_stagger:\n    device_spread: 0\n" + minimal))
	if err != nil {
		t.Fatalf("Parse device_spread=0: %v", err)
	}
	if cfg.Telemetry.StartupStagger.DeviceSpread != 0 || cfg.Telemetry.StartupStagger.StreamStep != OffDuration(250*time.Millisecond) {
		t.Fatalf("device_spread=0 startup_stagger = %+v, want DeviceSpread=0 StreamStep=250ms", cfg.Telemetry.StartupStagger)
	}

	cfg, err = Parse(strings.NewReader("telemetry:\n  startup_stagger:\n    stream_step: 0s\n" + minimal))
	if err != nil {
		t.Fatalf("Parse stream_step=0s: %v", err)
	}
	if cfg.Telemetry.StartupStagger.DeviceSpread != OffDuration(4*time.Second) || cfg.Telemetry.StartupStagger.StreamStep != 0 {
		t.Fatalf("stream_step=0s startup_stagger = %+v, want DeviceSpread=4s StreamStep=0", cfg.Telemetry.StartupStagger)
	}

	// Explicit custom values.
	cfg, err = Parse(strings.NewReader("telemetry:\n  startup_stagger:\n    device_spread: 10s\n    stream_step: 500ms\n" + minimal))
	if err != nil {
		t.Fatalf("Parse custom: %v", err)
	}
	if cfg.Telemetry.StartupStagger.DeviceSpread != OffDuration(10*time.Second) || cfg.Telemetry.StartupStagger.StreamStep != OffDuration(500*time.Millisecond) {
		t.Fatalf("custom startup_stagger = %+v, want DeviceSpread=10s StreamStep=500ms", cfg.Telemetry.StartupStagger)
	}

	// Negative values rejected.
	for _, tc := range []struct {
		name, yaml, want string
	}{
		{"negative device_spread", "telemetry:\n  startup_stagger:\n    device_spread: -1s\n" + minimal, "startup_stagger.device_spread"},
		{"negative stream_step", "telemetry:\n  startup_stagger:\n    stream_step: -10ms\n" + minimal, "startup_stagger.stream_step"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := Parse(strings.NewReader(tc.yaml)); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("%s: err = %v, want error containing %q", tc.name, err, tc.want)
			}
		})
	}
}

func TestConfig_DebugPprof_RejectsNonLoopbackListen(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")

	cfg, err := Parse(strings.NewReader(minimal))
	if err != nil {
		t.Fatalf("Parse default: %v", err)
	}
	if cfg.Server.DebugPprof {
		t.Fatalf("default server.debug_pprof = true, want false")
	}

	for _, listen := range []string{"127.0.0.1:8090", "[::1]:8090", "localhost:8090", "LOCALHOST:8090"} {
		t.Run("accept_"+listen, func(t *testing.T) {
			y := "server:\n  listen: \"" + listen + "\"\n  debug_pprof: true\n" + minimal
			got, err := Parse(strings.NewReader(y))
			if err != nil {
				t.Fatalf("listen %q with debug_pprof=true failed: %v", listen, err)
			}
			if !got.Server.DebugPprof {
				t.Fatalf("listen %q: DebugPprof = false, want true", listen)
			}
		})
	}

	for _, listen := range []string{"0.0.0.0:8090", "[::]:8090", ":8090", "10.0.0.1:8090", "example.com:8090", "127.0.0.1"} {
		t.Run("reject_"+listen, func(t *testing.T) {
			y := "server:\n  listen: \"" + listen + "\"\n  debug_pprof: true\n" + minimal
			if _, err := Parse(strings.NewReader(y)); err == nil || !strings.Contains(err.Error(), "debug_pprof") {
				t.Fatalf("listen %q with debug_pprof=true: err = %v, want error naming debug_pprof", listen, err)
			}
		})
	}

	// Non-loopback listen remains allowed when debug_pprof is false.
	if _, err := Parse(strings.NewReader("server:\n  listen: \"0.0.0.0:8090\"\n  debug_pprof: false\n" + minimal)); err != nil {
		t.Fatalf("0.0.0.0:8090 with debug_pprof=false rejected: %v", err)
	}
}

func TestConfig_DomainPolicyOptions_ValidationAndMerge(t *testing.T) {
	t.Setenv("NETSTATEX_TEST_PASSWORD", "secret")

	y := `telemetry:
  domains:
    qos:
      enabled: true
      max_entities: 500
      drops_only_store: true
    hardware:
      store_all_components: true
      max_entities: 200
` + minimal + `    domains:
      qos:
        drops_only_store: false
        max_entities: 100
`
	cfg, err := Parse(strings.NewReader(y))
	if err != nil {
		t.Fatalf("Parse valid domain policy options: %v", err)
	}
	opts := cfg.PlatformOptions(cfg.Devices[0])
	qos := opts.Domains[semantic.DomainQoS]
	if qos.MaxEntities == nil || *qos.MaxEntities != 100 || qos.DropsOnlyStore == nil || *qos.DropsOnlyStore {
		t.Fatalf("resolved qos setting = %+v, want MaxEntities=100 DropsOnlyStore=false", qos)
	}
	hw := opts.Domains[semantic.DomainHardware]
	if hw.StoreAllComponents == nil || !*hw.StoreAllComponents || hw.MaxEntities == nil || *hw.MaxEntities != 200 {
		t.Fatalf("resolved hardware setting = %+v, want StoreAllComponents=true MaxEntities=200", hw)
	}
	// Mutating resolved options must not alias cfg.
	*qos.MaxEntities = 999
	if *cfg.Devices[0].Domains["qos"].MaxEntities != 100 {
		t.Fatal("PlatformOptions aliased DeviceConfig.Domains MaxEntities pointer")
	}

	for _, tc := range []struct {
		name, yaml, want string
	}{
		{"negative max_entities global", "telemetry:\n  domains:\n    qos:\n      max_entities: -1\n" + minimal, "max_entities"},
		{"negative max_entities device", minimal + "    domains:\n      hardware:\n        max_entities: -5\n", "max_entities"},
		{"max_entities on unsupported domain global", "telemetry:\n  domains:\n    bgp:\n      max_entities: 1000\n" + minimal, "max_entities"},
		{"max_entities on unsupported domain device", minimal + "    domains:\n      interface:\n        max_entities: 50\n", "max_entities"},
		{"max_entities zero on unsupported domain", "telemetry:\n  domains:\n    bgp:\n      max_entities: 0\n" + minimal, "max_entities"},
		{"drops_only_store on non-qos global", "telemetry:\n  domains:\n    interface:\n      drops_only_store: true\n" + minimal, "drops_only_store"},
		{"drops_only_store on non-qos device", minimal + "    domains:\n      hardware:\n        drops_only_store: false\n", "drops_only_store"},
		{"store_all_components on non-hardware global", "telemetry:\n  domains:\n    qos:\n      store_all_components: true\n" + minimal, "store_all_components"},
		{"store_all_components on non-hardware device", minimal + "    domains:\n      interface:\n        store_all_components: false\n", "store_all_components"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := Parse(strings.NewReader(tc.yaml)); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("%s: err = %v, want error containing %q", tc.name, err, tc.want)
			}
		})
	}
}
