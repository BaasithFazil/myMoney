import { random, equal } from "./security.js";
const hash = async (bytes) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
const encode = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const algorithm = { name: "ECDSA", namedCurve: "P-256" };
function check(ok) {
  if (!ok) throw Error("Passkey verification failed.");
}
export async function platformAvailable() {
  try {
    return !!(
      window.isSecureContext &&
      navigator.credentials &&
      window.AuthenticatorAttestationResponse?.prototype.getPublicKey &&
      (await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.())
    );
  } catch {
    return false;
  }
}
async function checkResponse(response, authData, type, challenge) {
  const client = JSON.parse(new TextDecoder().decode(response.clientDataJSON));
  check(
    client.type === type &&
      client.origin === location.origin &&
      !client.crossOrigin &&
      client.challenge === encode(challenge),
  );
  const rp = await hash(new TextEncoder().encode(location.hostname));
  const data = new Uint8Array(authData);
  // The signed flags must indicate both presence and local user verification.
  check(
    data.length >= 37 && equal(data.slice(0, 32), rp) && (data[32] & 5) === 5,
  );
  return data;
}
export async function enroll() {
  const challenge = random();
  const userId = random();
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { id: location.hostname, name: "MyMoney" },
      user: {
        id: userId,
        name: "MyMoney on this device",
        displayName: "MyMoney",
      },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        residentKey: "required",
        userVerification: "required",
      },
      timeout: 60000,
      attestation: "none",
    },
  });
  const response = credential.response;
  const data = await checkResponse(
    response,
    response.getAuthenticatorData(),
    "webauthn.create",
    challenge,
  );
  const id = new Uint8Array(credential.rawId);
  check(
    (data[32] & 64) !== 0 &&
      data.length >= 55 &&
      id.length === data[53] * 256 + data[54] &&
      equal(id, data.slice(55, 55 + id.length)),
  );
  const publicKey = response.getPublicKey();
  check(publicKey && response.getPublicKeyAlgorithm() === -7);
  await crypto.subtle.importKey("spki", publicKey, algorithm, false, [
    "verify",
  ]);
  return { id, userId, publicKey };
}

// WebAuthn supplies DER ECDSA signatures. Web Crypto expects two 32-byte integers.
function rawSignature(buffer) {
  const der = new Uint8Array(buffer),
    raw = new Uint8Array(64);
  check(der[0] === 48 && der[1] === der.length - 2);
  let index = 2;
  for (const offset of [0, 32]) {
    check(der[index++] === 2);
    const length = der[index++];
    check(
      length > 0 &&
        length <= 33 &&
        index + length <= der.length &&
        der[index] < 128,
    );
    const pad = der[index] === 0 ? 1 : 0;
    check(!pad || (length > 1 && der[index + 1] >= 128));
    check(length - pad <= 32);
    raw.set(der.slice(index + pad, index + length), offset + 32 - length + pad);
    index += length;
  }
  check(index === der.length);
  return raw;
}
export async function authenticate(passkey) {
  const challenge = random();
  const credential = await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId: location.hostname,
      allowCredentials: [{ type: "public-key", id: passkey.id }],
      userVerification: "required",
      timeout: 60000,
    },
  });
  check(equal(new Uint8Array(credential.rawId), passkey.id));
  const r = credential.response;
  if (r.userHandle) check(equal(new Uint8Array(r.userHandle), passkey.userId));
  const data = await checkResponse(
    r,
    r.authenticatorData,
    "webauthn.get",
    challenge,
  );
  const signed = new Uint8Array(data.length + 32);
  signed.set(data);
  signed.set(await hash(r.clientDataJSON), data.length);
  const key = await crypto.subtle.importKey(
    "spki",
    passkey.publicKey,
    algorithm,
    false,
    ["verify"],
  );
  check(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      rawSignature(r.signature),
      signed,
    ),
  );
}
