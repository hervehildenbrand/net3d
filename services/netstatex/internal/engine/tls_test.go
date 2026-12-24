package engine

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/config"
)

func writeSelfSigned(t *testing.T, dir string) (certFile, keyFile string) {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "test"}, NotBefore: time.Now(), NotAfter: time.Now().Add(time.Hour), IsCA: true, BasicConstraintsValid: true}
	der, _ := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	certFile, keyFile = filepath.Join(dir, "c.pem"), filepath.Join(dir, "k.pem")
	kb, _ := x509.MarshalECPrivateKey(key)
	if err := os.WriteFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb}), 0o600); err != nil {
		t.Fatal(err)
	}
	return
}

func TestTLSConfig(t *testing.T) {
	if c, err := tlsConfig(config.TLSConfig{}); err != nil || c != nil {
		t.Fatalf("disabled TLS must yield nil: %v %v", c, err)
	}
	c, err := tlsConfig(config.TLSConfig{Enabled: true, SkipVerify: true, ServerName: "sw1"})
	if err != nil || !c.InsecureSkipVerify || c.MinVersion != tls.VersionTLS12 || c.ServerName != "sw1" {
		t.Fatalf("skip-verify config = %+v, %v", c, err)
	}
	if _, err := tlsConfig(config.TLSConfig{Enabled: true, CAFile: "/nonexistent/ca.pem"}); err == nil {
		t.Fatal("missing CA must fail")
	}
	dir := t.TempDir()
	cert, key := writeSelfSigned(t, dir)
	c, err = tlsConfig(config.TLSConfig{Enabled: true, CAFile: cert, CertFile: cert, KeyFile: key})
	if err != nil || c.RootCAs == nil || len(c.Certificates) != 1 || c.InsecureSkipVerify {
		t.Fatalf("mTLS config = %+v, %v", c, err)
	}
	if _, err := tlsConfig(config.TLSConfig{Enabled: true, CAFile: cert, CertFile: cert}); err == nil {
		t.Fatal("cert without key must fail")
	}
}
