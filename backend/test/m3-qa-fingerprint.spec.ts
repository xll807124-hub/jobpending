import { EventKeys } from '../src/deletion-events';

const suite = process.env.EVENT_HMAC_KEYS && process.env.EVENT_HMAC_ACTIVE_VERSION ? describe : describe.skip;
suite('M3 QA state fingerprint date canonicalization', () => {
  it('detects timestamp tampering and treats a Date and its ISO string as the same instant', () => {
    const keys = new EventKeys();
    const base = { card: { id: 'card-a', created_at: new Date('2026-12-01T05:00:00.000Z'), deleted_at: null }, actions: [{ id: 'action-a', ended_at: new Date('2026-12-01T05:01:00.000Z') }] };
    const sameInstantAsStrings = { card: { id: 'card-a', created_at: '2026-12-01T05:00:00.000Z', deleted_at: null }, actions: [{ id: 'action-a', ended_at: '2026-12-01T05:01:00.000Z' }] };
    const tampered = { card: { ...base.card, created_at: new Date('2026-12-01T05:00:01.000Z') }, actions: base.actions };
    expect(keys.fingerprint(base)).toBe(keys.fingerprint(sameInstantAsStrings));
    expect(keys.fingerprint(tampered)).not.toBe(keys.fingerprint(base));
  });
});
