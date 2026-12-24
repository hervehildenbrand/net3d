# Contributing

Thanks for considering a contribution.

## Ground rules

- Tests come first. Every behaviour change arrives with a test that failed before
  the change. Rate maths, state transitions and the LLDP lifecycle are the parts
  most likely to be subtly wrong, so they carry the most tests.
- Never break the public API contract inside `/api/v1`. Field names and semantics
  in [docs/api.md](docs/api.md) are a promise. Adding fields is fine.
- Vendor-specific behaviour belongs in a platform adapter and must be justified by
  real hardware, not documentation. Say which platform, which OS version, and what
  you observed.
- Null means unknown; zero means the device reported zero. Never substitute one
  for the other.
- No new dependency where the standard library will do.

## Workflow

```
make check      # gofmt, go vet, go test -race
make cover      # coverage report, fails below 80%
make build      # ./netstatex
```

CI runs the same checks plus a Docker build. Never make CI
depend on physical hardware: use the in-memory gNMI target in
`internal/gnmi/gnmitest`, which serves Capabilities and scripted Subscribe streams
including counter resets, stream drops and LLDP add and remove.

Integration tests against real hardware are separate and opt-in; they must never
write to a device.

## Adding a platform

1. Validate on hardware first with `netstatex test-target` and `gnmic`.
2. Record what you saw in `docs/platforms.md`, with OS version and date.
3. Add sanitized captures under `testdata/<os>-<version>/` (e.g. `eos-4.34.0F`,
   `juniper-junos-23.4R2-S4.11`, `cisco-iosxr-25.2.2`) and a normalizer test that
   reads them.
4. Add the adapter in `internal/platform` only for the differences you measured.

## Commits

Conventional commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`). Explain why
the change is needed, not only what changed.
