// npm run check:fixtures — fails if any committed fixture leaks a user
// name, personal path, IP address, device name or serial number
// (ADR 0006, SPEC-SECURITY §8; the repo is treated as public), or if a
// snapshot fixture is internally inconsistent (tools/lib/fixture-consistency.ts).
// The same scan runs in the local gate as tools/lib/fixture-scan.test.ts.

import { scanFixtures } from './lib/fixture-scan.ts';
import { fail } from './lib/walk.ts';

fail(scanFixtures(), 'fixtures contain no personal data and are internally consistent');
