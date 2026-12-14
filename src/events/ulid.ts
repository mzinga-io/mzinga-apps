import { randomBytes } from "crypto";

// Crockford's base32, as in the ULID specification.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TIME_LENGTH = 10;
const RANDOM_LENGTH = 16;

const encodeTime = (time: number): string => {
  let value = time;
  let result = "";
  for (let i = 0; i < TIME_LENGTH; i++) {
    result = ALPHABET[value % 32] + result;
    value = Math.floor(value / 32);
  }
  return result;
};

const encodeRandom = (): string => {
  // 16 characters of 5 bits each: 80 random bits.
  const bytes = randomBytes(RANDOM_LENGTH);
  let result = "";
  for (let i = 0; i < RANDOM_LENGTH; i++) {
    result += ALPHABET[bytes[i] % 32];
  }
  return result;
};

/**
 * A ULID (https://github.com/ulid/spec): 26 characters, sortable by creation
 * time to the millisecond, unique without coordination between instances.
 */
export const Ulid = (time: number = Date.now()): string =>
  encodeTime(time) + encodeRandom();
