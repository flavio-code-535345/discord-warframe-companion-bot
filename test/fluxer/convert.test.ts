import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AuditLogEvent, DiscordAPIError } from 'discord.js';
import { auditEntry } from '../../src/fluxer/audit.js';
import { fluxerCode, fluxerFieldCodes, translateError } from '../../src/fluxer/errors.js';
import { VoiceConnections } from '../../src/fluxer/gateway.js';

const failed = (body: { code: string | number; message: string; errors?: unknown }, status = 400): DiscordAPIError => new DiscordAPIError(body as never, body.code, status, 'PATCH', 'https://fluxer.example/api/v1/x', {});

describe('errors of Fluxer', () => {
  it("get Discord's number, which the rest of the bot compares, and keep their name", () => {
    for (const [name, number] of [['UNKNOWN_MESSAGE', 10008], ['UNKNOWN_CHANNEL', 10003], ['UNKNOWN_MEMBER', 10007], ['CANNOT_SEND_MESSAGES_TO_USER', 50007], ['MISSING_PERMISSIONS', 50013]] as const) {
      const err = translateError(failed({ code: name, message: 'No' }, 404)) as DiscordAPIError;
      assert.equal(err.code, number, name);
      assert.equal(fluxerCode(err), name);
    }
    const own = translateError(failed({ code: 'SLOWMODE_RATE_LIMITED', message: 'Slow down' })) as DiscordAPIError;
    assert.equal(own.code, 'SLOWMODE_RATE_LIMITED');
    assert.equal(fluxerCode(own), 'SLOWMODE_RATE_LIMITED');
  });

  it('say which field of a form was wrong, and why', () => {
    const err = translateError(failed({ code: 'INVALID_FORM_BODY', message: 'Input validation error.', errors: [{ path: 'name', code: 'STRING_LENGTH_INVALID', message: 'Name is too long' }, { path: 'topic', code: 'BAD' }] })) as DiscordAPIError;
    assert.equal(err.code, 50035);
    assert.equal(err.message, 'Input validation error.\nname: Name is too long\ntopic: BAD');
    assert.deepEqual(fluxerFieldCodes(err), ['STRING_LENGTH_INVALID', 'BAD']);
    const ban = translateError(failed({ code: 'INVALID_FORM_BODY', message: 'x', errors: [{ path: 'user_id', code: 'USER_IS_NOT_BANNED', message: 'not banned' }] })) as DiscordAPIError;
    assert.equal(ban.code, 10026);
  });

  it('leave everything else alone', () => {
    const plain = new Error('socket hang up');
    assert.equal(translateError(plain), plain);
    assert.equal(fluxerCode(plain), null);
    const numbered = failed({ code: 50013, message: 'Missing Permissions' }, 403);
    assert.equal((translateError(numbered) as DiscordAPIError).code, 50013);
  });
});

describe("entries of Fluxer's audit log", () => {
  const names: Record<string, string> = { r1: 'PC', r2: 'Squad Finder' };
  const entry = (d: Record<string, unknown>, authorOf: (id: string) => string | undefined = () => undefined) => auditEntry({ id: '9', user_id: 'u1', ...d }, authorOf, (id) => names[id]) as Record<string, any> | null;

  it('names the roles a member got and lost', () => {
    const e = entry({ action_type: AuditLogEvent.MemberRoleUpdate, target_id: 'u2', changes: [{ key: 'roles', old_value: ['r1', 'r3'], new_value: ['r3', 'r2'] }] })!;
    assert.deepEqual(e.changes, [{ key: '$add', new_value: [{ id: 'r2', name: 'Squad Finder' }] }, { key: '$remove', new_value: [{ id: 'r1', name: 'PC' }] }]);
    const other = entry({ action_type: AuditLogEvent.MemberRoleUpdate, changes: [{ key: 'roles', new_value: { added: ['r1'], removed: [] } }] })!;
    assert.deepEqual(other.changes, [{ key: '$add', new_value: [{ id: 'r1', name: 'PC' }] }]);
  });

  it('points a permission change at its channel, and an invite at its code', () => {
    const overwrite = entry({ action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: 'r1', options: { channel_id: 'c1', id: 'r1', type: 0, role_name: 'PC' }, changes: [] })!;
    assert.deepEqual([overwrite.target_id, overwrite.options.type], ['c1', '0']);
    const invite = entry({ action_type: AuditLogEvent.InviteDelete, target_id: 'abc', changes: [{ key: 'uses', old_value: 1 }] })!;
    assert.deepEqual(invite.changes, [{ key: 'code', old_value: 'abc' }, { key: 'uses', old_value: 1 }]);
  });

  it('tells who wrote a message that somebody else deleted, and nothing when it was their own', () => {
    const wrote = (id: string) => ({ m1: 'u1', m2: 'u2' })[id];
    assert.equal(entry({ action_type: AuditLogEvent.MessageDelete, target_id: 'm1', options: { channel_id: 'c1' } }, wrote), null);
    const e = entry({ action_type: AuditLogEvent.MessageDelete, target_id: 'm2', options: { channel_id: 'c1' } }, wrote)!;
    assert.deepEqual([e.target_id, e.options.count], ['u2', 1]);
    assert.equal(entry({ action_type: AuditLogEvent.MessageDelete, target_id: 'm3' }, wrote)!.target_id, null, 'nobody knows');
    assert.equal(entry({ action_type: AuditLogEvent.MessageBulkDelete, target_id: null, options: { channel_id: 'c1', count: 5 } })!.target_id, 'c1');
  });

  it('has no person behind what Fluxer did itself', () => {
    assert.equal(entry({ user_id: '0', action_type: AuditLogEvent.GuildUpdate })!.user_id, null);
  });
});

describe('people in voice with several apps', () => {
  const state = (connection: string, channel: string | null) => ({ guild_id: 'g', user_id: 'u', connection_id: connection, channel_id: channel });
  it('have left when the last one is gone', () => {
    const voice = new VoiceConnections();
    assert.equal(voice.update(state('phone', 'a')).channel_id, 'a');
    assert.equal(voice.update(state('desktop', 'b')).channel_id, 'b');
    assert.equal(voice.update(state('desktop', null)).channel_id, 'a', 'the phone is still there');
    assert.equal(voice.update(state('phone', null)).channel_id, null);
  });
  it('are one person when Ordis connects', () => {
    const voice = new VoiceConnections();
    assert.deepEqual(voice.reset('g', [state('phone', 'a'), state('desktop', 'b')]).map((s) => s.channel_id), ['b']);
    assert.equal(voice.update(state('desktop', null)).channel_id, 'a');
    voice.reset('g', []);
    assert.equal(voice.update(state('phone', null)).channel_id, null);
  });
});
