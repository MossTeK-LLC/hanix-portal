# HaNix portal

# HaNix Portal

The portal is the first registry-managed HaNix application. It is a small
authenticated status surface over live etcd records and does not own cluster
state or scheduling.

Build with `nix flake check` and run with `HANIX_PORTAL_TOKEN` supplied through
the fleet secret mechanism. `/health` is intentionally unauthenticated for
readiness; `/` and `/api/status` require a bearer token.
