# Security

## Reporting a vulnerability

Report privately through GitHub's "Report a vulnerability" form on the Security tab,
or by email to the maintainer. Please do not open a public issue for an unfixed
vulnerability. Include what you did, what happened, and the version
(`netstatex version`). Expect an acknowledgement within a week.

## Security properties

NetStateX is an observation system and is read-only toward network devices:

- Only the gNMI `Capabilities`, `Get` and `Subscribe` RPCs are used. `Set` is not
  implemented, so a compromised NetStateX cannot reconfigure a device.
- Device credentials need read access only. Give it a dedicated user rather than
  an administrative account.
- Credentials are read from an environment variable or a file, never stored in the
  configuration file, and never written to logs or the API.
- gNMI transport supports TLS 1.2+, CA verification and client certificates.
  `skip_verify` exists for labs and disables verification: do not use it in production.
- The API binds to loopback by default. Reaching it from elsewhere means turning on
  `server.tls` and `server.auth` (one shared bearer token, `Authorization: Bearer`
  header only, from an environment variable or a file, never the configuration file)
  or keeping a reverse proxy in front of it. Authentication failures are not logged.
  A browser WebSocket cannot send that header, so browser clients need a same-origin
  proxy that injects it.
- The API exposes operational state only: no raw vendor payloads, no credentials.
- The container image runs as a non-root user from a distroless base. There is no
  built-in `HEALTHCHECK` (distroless has no shell); configure an orchestrator probe
  against `/ready`.

## Threat notes

Anyone who can reach the API can read your network's operational state, including
LLDP neighbor identities. Treat the bind address as a security decision.
