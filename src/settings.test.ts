import { readFileSync } from 'fs';
import { join } from 'path';

import { ACCESSORY_UUID_PREFIX, PLUGIN_NAME } from './settings';

describe('settings', () => {
  it('registers accessories under the actual package name', () => {
    const { name } = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8'));
    expect(PLUGIN_NAME).toBe(name);
  });

  it('keeps the UUID prefix of the original package, so HomeKit recognizes existing accessories', () => {
    expect(ACCESSORY_UUID_PREFIX).toBe('homebridge-verisure');
  });
});
