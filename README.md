# HaNix portal

The HaNix management portal is intentionally deferred. Core fleet
deployment, orchestration, storage, registry and recovery must remain usable
without this repository. Portal work requires a separate authorization and
must use authenticated core API boundaries rather than becoming a source of
runtime cluster state.
