# Local release regression reconciliation

Held cfef011 source and all run receipts remain unchanged in the earlier checkout. This successor fixes one actual regression and fixture/runtime seams found by canonical tests.

- The new worker waits naturally by omitting skipWaiting. clients.claim remains at natural activation, preserving the existing first-visit auth test instead of weakening its controller assertion. Existing controlled pages prevent activation until closed. The real-worker fixture also checks first-visit control.
- The two mixed-PDF OCR cases failed because the reused dependency junction placed the raw PDF.js module outside Vite's serving allow list. They passed unchanged after a clean physical dependency install inside the exact cfef011 checkout. No parser, Vite allow list or filesystem restriction was relaxed.
- The two public pricing cases moved from dev E2E (which never started their hardcoded port 4189) to the built-page production smoke suite. Their viewport, fixed catalog, no-card link and no-obsolete-offer assertions remain.
- Two report offer fixtures still fabricated $79 and a second-attempt discount. The approved new-sale catalog and both server/client validation require $29.99 monthly and zero discount. The fixtures now model a valid current quote, retaining dismissal, focus, late-response and delayed-decline race assertions. Existing subscriber rates and billing code are unchanged.
- Billing has two paid cards plus a separate Free no-card continuation. The old four-card assertion is updated to that contract. Multi-document conflict tests now select the multiple-file input, not the separate single-camera control.
- WebKit's second signup in a page.route-based mock escaped interception after worker control and hit the static loopback server (405). The same assertions passed with workers blocked. Only that provider-parity case uses this fixture isolation, and it now counts both actual mocked POST responses. Worker/auth-callback acceptance remains enabled in its own suite.
- Native smoke initially never reached a browser because the external runner used PowerShell for every npm script, consuming the literal @auth argument. The normal Windows shell is used for ordinary scripts; PowerShell is reserved for the long unmodified npm test registry. No repository test script is relaxed.

All outcomes remain local/synthetic. SQL transactional runtime, hosted Auth/Storage/billing, complete deployed legacy-state transition and physical iPhone acceptance remain separate gates. No provider or hosted configuration changed.
