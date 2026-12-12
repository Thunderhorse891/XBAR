# Deferred update safety

A controller change now announces an available update without forced reload. A global idle/settled assertion does not exist for every draft, upload, synchronization and auth callback, so elapsed time or URL cleanup is not used as proof. The notice asks the user to finish sign-in, save and wait for upload/sync completion, then close all XBAR tabs and reopen. It does not offer an unsafe force-refresh button. No caches, tokens, IndexedDB or local originals are cleared, and the worker itself is unchanged.

The runtime regression models takeover events including unresolved callbacks beyond the former timer. The local browser regression exercises the actual setup form and notice in one document with a synthetic controllerchange. It is not a real worker deployment transition, physical iPhone, persisted auth/IDB acceptance, or proof that an already-installed older runtime has this new guard.

BLOCKED: a prior-version tab can still run its own old takeover listener. A release must independently prove the old-to-new persistent-profile transition, including unsaved uploads, sessions and IDB. Retaining old chunk availability and choosing a safe legacy transition need release coordination. This patch does not waive that gate.
