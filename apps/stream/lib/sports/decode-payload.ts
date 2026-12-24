const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const PAYLOAD_MARKER = "k1";
const IV_LENGTH = 12;
const AES_KEY_LENGTHS = [16, 24, 32];
const STDIN = 0;

function parseKey(base64Key: string): Buffer<ArrayBuffer> {
  const key = Buffer.from(base64Key, "base64");
  if (!AES_KEY_LENGTHS.includes(key.length)) {
    throw new Error(`An AES key is 16, 24 or 32 bytes, got ${key.length}`);
  }
  return key;
}

/** Strips the marker, reverses the text, undoes the substitution, decodes base64url. */
function unscramble(
  payload: string,
  mixedAlphabet: string,
): Buffer<ArrayBuffer> {
  if (!payload.startsWith(PAYLOAD_MARKER)) {
    throw new Error(`Payload does not start with "${PAYLOAD_MARKER}"`);
  }

  const base64url = [...payload.slice(PAYLOAD_MARKER.length)]
    .reverse()
    .map((character) => {
      const plain = BASE64URL_ALPHABET[mixedAlphabet.indexOf(character)];
      if (plain === undefined) {
        throw new Error(`"${character}" is not in the mixed alphabet`);
      }
      return plain;
    })
    .join("");

  return Buffer.from(base64url, "base64url");
}

/** Returns the decrypted text. The message is a 12-byte IV, then ciphertext and GCM tag. */
export async function decodePayload(
  payload: string,
  base64Key: string,
  mixedAlphabet: string,
): Promise<string> {
  const message = unscramble(payload.trim(), mixedAlphabet);
  const key = await crypto.subtle.importKey(
    "raw",
    parseKey(base64Key),
    "AES-GCM",
    false,
    ["decrypt"],
  );

  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: message.subarray(0, IV_LENGTH) },
      key,
      message.subarray(IV_LENGTH),
    );
    return new TextDecoder().decode(plaintext);
  } catch (cause) {
    throw new Error(
      "Decryption failed: wrong key, wrong alphabet or damaged payload",
      { cause },
    );
  }
}
