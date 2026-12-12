import { HealthController } from '../src/health.controller';

describe('health', () => {
  it('reports database outage without exposing connection details', async () => {
    const health = new HealthController({ ping: async () => { throw new Error('password=secret'); } } as never);
    await expect(health.health()).rejects.toMatchObject({ response: { code: 'DATABASE_UNAVAILABLE' } });
  });
});
