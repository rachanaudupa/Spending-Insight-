// Face ID unlock using a passkey on this phone (WebAuthn with the PRF
// extension, iOS 18 or later). Nothing is sent anywhere: there is no server.
// The passkey gives back a secret only after Face ID; that secret unlocks a
// copy of the data key (see crypto.js).
import { b64 } from "./crypto.js";

const rand = (n) => crypto.getRandomValues(new Uint8Array(n));

export function bioAvailable() {
  return typeof window !== "undefined" && "PublicKeyCredential" in window && !!navigator.credentials;
}

export class BioUnsupported extends Error {}

async function getSecret(credId, prfSalt) {
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: rand(32),
      rpId: location.hostname,
      allowCredentials: [{ type: "public-key", id: b64.decode(credId) }],
      userVerification: "required",
      timeout: 60_000,
      extensions: { prf: { eval: { first: b64.decode(prfSalt) } } },
    },
  });
  const first = cred?.getClientExtensionResults?.().prf?.results?.first;
  if (!first) throw new BioUnsupported("This phone didn't give Face ID access. It needs iOS 18 or later.");
  return new Uint8Array(first);
}

/** Make a passkey and get its secret. Face ID is asked for (once or twice). */
export async function createBio() {
  const prfSalt = b64.encode(rand(32));
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: rand(32),
      rp: { name: "Spending Insights", id: location.hostname },
      user: { id: rand(16), name: "Spending Insights", displayName: "Spending Insights" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
      timeout: 60_000,
      extensions: { prf: { eval: { first: b64.decode(prfSalt) } } },
    },
  });
  const credId = b64.encode(new Uint8Array(cred.rawId));
  const ext = cred.getClientExtensionResults?.().prf;
  if (ext && ext.enabled === false) throw new BioUnsupported("This phone can't use Face ID here. It needs iOS 18 or later.");
  // Some phones give the secret straight away; others need a second Face ID.
  const secret = ext?.results?.first ? new Uint8Array(ext.results.first) : await getSecret(credId, prfSalt);
  return { credId, prfSalt, secret };
}

export const bioSecret = getSecret;
