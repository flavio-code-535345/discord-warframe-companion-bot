import { DiscordAPIError } from 'discord.js';

/**
 * Fluxer names its errors ("UNKNOWN_MESSAGE"), Discord numbers them (10008). discord.js and Ordis compare the numbers: a board whose
 * message is gone is posted again on 10008, a closed DM is 50007. So a Fluxer error with a counterpart gets Discord's number, and keeps
 * its own name in `fluxerCode` for the checks that only exist there.
 */
const NUMBERS: Record<string, number> = {
  UNKNOWN_CHANNEL: 10003,
  UNKNOWN_GUILD: 10004,
  UNKNOWN_INVITE: 10006,
  UNKNOWN_MEMBER: 10007,
  UNKNOWN_MESSAGE: 10008,
  UNKNOWN_ROLE: 10011,
  UNKNOWN_USER: 10013,
  UNKNOWN_EMOJI: 10014,
  UNKNOWN_WEBHOOK: 10015,
  UNKNOWN_BAN: 10026,
  MAX_GUILD_CHANNELS: 30013,
  MAX_GUILD_ROLES: 30005,
  MAX_REACTIONS: 30010,
  UNAUTHORIZED: 40001,
  MISSING_ACCESS: 50001,
  ACCESS_DENIED: 50001,
  CANNOT_EDIT_OTHER_USER_MESSAGE: 50005,
  CANNOT_SEND_EMPTY_MESSAGE: 50006,
  CANNOT_SEND_MESSAGES_TO_USER: 50007,
  DIRECT_MESSAGES_DISABLED: 50007,
  COMMUNITY_MEMBER_DMS_DISABLED: 50007,
  CANNOT_SEND_MESSAGES_IN_NON_TEXT_CHANNEL: 50008,
  MISSING_PERMISSIONS: 50013,
  INVALID_FORM_BODY: 50035,
  TWO_FACTOR_REQUIRED: 60003,
};

/** An API error from Fluxer: `code` is Discord's number where there is one, `fluxerCode` Fluxer's own name. */
export type FluxerError = DiscordAPIError & { fluxerCode: string };

/** The names of a failed form's fields with what is wrong with each: "name: Name is too long". */
export function fieldErrors(raw: unknown): { path: string; code: string; message: string }[] {
  const errors = (raw as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errors)) return [];
  return errors
    .filter((e): e is Record<string, unknown> => typeof e === 'object' && e !== null)
    .map((e) => ({ path: String(e.path ?? ''), code: String(e.code ?? ''), message: String(e.message ?? e.code ?? '') }))
    .slice(0, 10);
}

/** Gives a Fluxer error the shape the rest of the bot expects of Discord's. Anything else comes back as it is. */
export function translateError(err: unknown): unknown {
  if (!(err instanceof DiscordAPIError) || typeof err.code !== 'string') return err;
  const name = err.code;
  const known = err as FluxerError;
  known.fluxerCode = name;
  if (NUMBERS[name]) known.code = NUMBERS[name];
  const raw = err.rawError as unknown as { message?: unknown } | null;
  const fields = fieldErrors(raw);
  // An unbanned person who was not banned is a form error there, and "Unknown Ban" on Discord.
  if (fields.some((f) => f.code === 'USER_IS_NOT_BANNED')) known.code = NUMBERS.UNKNOWN_BAN!;
  const text = typeof raw?.message === 'string' && raw.message ? raw.message : name;
  err.message = [text, ...fields.map((f) => `${f.path || '?'}: ${f.message}`)].join('\n');
  return err;
}

/** Fluxer's own name of an error ("SLOWMODE_RATE_LIMITED"), or null when it is something else. */
export const fluxerCode = (err: unknown): string | null => (err instanceof DiscordAPIError ? ((err as Partial<FluxerError>).fluxerCode ?? null) : null);

/** The field codes of a failed form ("VOICE_CHANNELS_CANNOT_BE_ABOVE_TEXT_CHANNELS"). */
export const fluxerFieldCodes = (err: unknown): string[] => (err instanceof DiscordAPIError ? fieldErrors(err.rawError).map((f) => f.code) : []);
