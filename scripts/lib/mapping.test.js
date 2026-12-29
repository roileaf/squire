import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discordIds, validateMappings } from './mapping.js';

const ID1 = '111111111111111111';
const ID2 = '222222222222222222';

test('valid rows pass; blank discord ids are ignored', () => {
  assert.deepEqual(
    validateMappings([
      { discordId: ID1, foundryUserId: 'u1', actorId: 'a1' },
      { discordId: ID2, foundryUserId: 'u2', actorId: 'a2' },
      { discordId: '', foundryUserId: 'u3', actorId: 'a1' },
    ]),
    { ok: true },
  );
});

test('duplicate discord id rejected', () => {
  const res = validateMappings([
    { discordId: ID1, foundryUserId: 'u1', actorId: 'a1' },
    { discordId: ID1, foundryUserId: 'u2', actorId: 'a2' },
  ]);
  assert.deepEqual(res, { ok: false, error: 'duplicate-discord', discordId: ID1 });
});

test('two Discord users on one PC rejected', () => {
  const res = validateMappings([
    { discordId: ID1, foundryUserId: 'u1', actorId: 'a1' },
    { discordId: ID2, foundryUserId: 'u2', actorId: 'a1' },
  ]);
  assert.deepEqual(res, { ok: false, error: 'duplicate-actor', actorId: 'a1' });
});

test('rows without a PC do not count as duplicate actors', () => {
  assert.deepEqual(
    validateMappings([
      { discordId: ID1, foundryUserId: 'u1', actorId: null },
      { discordId: ID2, foundryUserId: 'u2', actorId: null },
    ]),
    { ok: true },
  );
});

for (const bad of ['abc', '1234', '1234567890123456789012', '12345678901234567x']) {
  test(`bad discord id "${bad}" rejected`, () => {
    const res = validateMappings([{ discordId: bad, foundryUserId: 'u1', actorId: 'a1' }]);
    assert.deepEqual(res, { ok: false, error: 'bad-id', discordId: bad });
  });
}

test('surrounding whitespace is tolerated', () => {
  assert.deepEqual(validateMappings([{ discordId: ` ${ID1} `, foundryUserId: 'u1', actorId: 'a1' }]), { ok: true });
});

test('discordIds reads a typed list: commas, spaces or lines, each ID once, and names the first that is not one', () => {
  assert.deepEqual(discordIds(` ${ID1}, ${ID2}\n${ID1} `), { ids: [ID1, ID2], bad: null });
  assert.deepEqual(discordIds(`${ID1}, bob, 12`), { ids: [ID1], bad: 'bob' });
  for (const empty of ['', '  ', null, undefined]) assert.deepEqual(discordIds(empty), { ids: [], bad: null });
});
