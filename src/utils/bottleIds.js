export const BOTTLES_PER_LETTER = 100;

/**
 * Converts a 0-based letter index into Excel-style uppercase letters:
 * 0 -> 'A', 1 -> 'B', ..., 25 -> 'Z', 26 -> 'AA', 27 -> 'AB', ...
 */
export function indexToLetterPrefix(index) {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Invalid letter index: ${index}`);
  }
  let n = index;
  let result = '';
  while (true) {
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26) - 1;
    if (n < 0) break;
  }
  return result;
}

/**
 * Converts an uppercase letter prefix ('A'..'Z', 'AA'..) back into a 0-based index.
 */
export function letterPrefixToIndex(prefix) {
  if (typeof prefix !== 'string' || !/^[A-Z]+$/.test(prefix)) {
    return null;
  }
  let index = 0;
  for (let i = 0; i < prefix.length; i += 1) {
    index = index * 26 + (prefix.charCodeAt(i) - 64);
  }
  return index - 1;
}

/**
 * Converts a 1-based sequential integer into permanent Bottle ID format:
 * 1 -> 'A-1', 100 -> 'A-100', 101 -> 'B-1', 200 -> 'B-100', 201 -> 'C-1', ...
 */
export function formatBottleId(sequenceNumber) {
  if (!Number.isInteger(sequenceNumber) || sequenceNumber < 1) {
    throw new Error(`Sequence number must be a positive integer. Received: ${sequenceNumber}`);
  }
  const zeroBased = sequenceNumber - 1;
  const letterIndex = Math.floor(zeroBased / BOTTLES_PER_LETTER);
  const numberInLetter = (zeroBased % BOTTLES_PER_LETTER) + 1;
  return `${indexToLetterPrefix(letterIndex)}-${numberInLetter}`;
}

/**
 * Parses a Bottle ID (e.g. 'A-1', 'B-100', 'AA-5') into { prefix, letterIndex, number, sequenceNumber }.
 * Returns null if the string is not a valid Bottle ID.
 */
export function parseBottleId(bottleId) {
  if (typeof bottleId !== 'string') return null;
  const match = /^([A-Z]+)-([1-9][0-9]*)$/.exec(bottleId.trim());
  if (!match) return null;

  const prefix = match[1];
  const number = Number(match[2]);
  if (!Number.isInteger(number) || number < 1 || number > BOTTLES_PER_LETTER) {
    return null;
  }

  const letterIndex = letterPrefixToIndex(prefix);
  if (letterIndex === null) return null;

  return {
    prefix,
    letterIndex,
    number,
    sequenceNumber: letterIndex * BOTTLES_PER_LETTER + number,
  };
}

/**
 * Natural comparator for Bottle IDs ('A-2' < 'A-10' < 'A-100' < 'B-1').
 */
export function compareBottleIds(a, b) {
  const pa = parseBottleId(a);
  const pb = parseBottleId(b);
  if (pa && pb) {
    return pa.sequenceNumber - pb.sequenceNumber;
  }
  return String(a || '').localeCompare(String(b || ''));
}

/**
 * Generates an array of { sequenceNumber, bottleId } starting at startSequence (inclusive).
 */
export function generateSequenceBottleIds(startSequence, count) {
  if (!Number.isInteger(startSequence) || startSequence < 1) {
    throw new Error('startSequence must be a positive integer.');
  }
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('count must be a positive integer.');
  }
  const list = [];
  for (let i = 0; i < count; i += 1) {
    const seq = startSequence + i;
    list.push({
      sequenceNumber: seq,
      bottleId: formatBottleId(seq),
    });
  }
  return list;
}

/**
 * Deterministic Firestore document ID enforcing (referenceId, bottleId) uniqueness at the database key level.
 */
export function makeBottleDocId(referenceId, bottleId) {
  return `${referenceId}__${bottleId}`;
}
