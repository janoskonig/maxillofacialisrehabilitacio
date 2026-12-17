import { vi } from 'vitest';

// Keep route-level SQL fixtures isolated from the cross-cutting control read.
// The stop tests opt into the actual query. Integration tests use a separate config.
vi.mock('@/lib/clinical-write-state', () => ({ databaseWritePaused: async () => false }));
