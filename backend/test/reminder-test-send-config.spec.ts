import { testSendEnabled } from '../src/reminders';

describe('test message availability', () => {
  it('is available in production by default and can be explicitly disabled', () => {
    expect(testSendEnabled({ NODE_ENV: 'production' })).toBe(true);
    expect(testSendEnabled({ NODE_ENV: 'production', REMINDER_TEST_SEND_ENABLED: 'false' })).toBe(false);
  });

  it('stays opt-in outside production', () => {
    expect(testSendEnabled({ NODE_ENV: 'test' })).toBe(false);
    expect(testSendEnabled({ NODE_ENV: 'test', REMINDER_TEST_SEND_ENABLED: 'true' })).toBe(true);
  });
});
