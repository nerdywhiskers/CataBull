#!/usr/bin/env node

import assert from 'assert/strict';
import { createHostCheck, hostnameFromHeader } from '../dashboard-web/lib/trusted-hosts.mjs';

console.log('\ntrusted hosts');

assert.equal(hostnameFromHeader('LOCALHOST:3737'), 'localhost');
assert.equal(hostnameFromHeader('[::1]:3737'), '[::1]');
for (const bad of [undefined, '', 'localhost@evil.example', 'localhost, evil.example', 'localhost/x', 'localhost:x']) {
  assert.equal(hostnameFromHeader(bad), '', `malformed: ${bad}`);
}

const status = { available: true, dnsName: 'laptop.tail1234.ts.net', ip: '100.64.0.9' };
let mode = 'off';
let clock = 0;
let lookups = 0;
let current = status;
const allowed = createHostCheck({
  tailnetMode: () => mode,
  detectTailnet: () => { lookups++; return current; },
  now: () => clock,
});

for (const host of ['localhost', 'localhost:3737', '127.0.0.1:3737', '[::1]:3737']) assert.equal(allowed(host), true, host);
for (const host of ['evil.example:3737', 'localhost.evil.example', '127.0.0.1.evil.example', 'laptop.tail1234.ts.net:3737']) {
  assert.equal(allowed(host), false, host);
}
assert.equal(lookups, 0, 'no Tailscale lookup while the mode is off');

mode = 'serve';
for (const host of ['laptop.tail1234.ts.net:3737', 'laptop:3737', '100.64.0.9:3737']) assert.equal(allowed(host), true, host);
for (const host of ['evil.example:3737', 'other.tail1234.ts.net:3737', 'laptop.evil.example']) assert.equal(allowed(host), false, host);
assert.equal(lookups, 1, 'lookups are cached');

current = { available: false };
clock = 30_000;
assert.equal(allowed('laptop.tail1234.ts.net'), false, 'names expire when Tailscale goes away');
assert.equal(lookups, 2);

mode = 'off';
current = status;
clock = 60_000;
assert.equal(allowed('laptop.tail1234.ts.net'), false, 'turning the mode off applies at once');

console.log('  trusted host checks passed');
