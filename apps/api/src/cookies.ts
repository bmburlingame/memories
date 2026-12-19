import { createSign } from "node:crypto";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

export interface SignedCookieSet {
  policy: string;
  signature: string;
  keyPairId: string;
  expiresAt: number;
}

function cloudFrontBase64(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/=/g, "_")
    .replace(/\//g, "~");
}

export function signMediaCookies(options: {
  domain: string;
  keyPairId: string;
  privateKeyPem: string;
  ttlSeconds?: number;
}): SignedCookieSet {
  const expiresAt = Math.floor(Date.now() / 1000) + (options.ttlSeconds ?? 60 * 60);
  const policy = JSON.stringify({
    Statement: [
      {
        Resource: `https://${options.domain}/derived/*`,
        Condition: { DateLessThan: { "AWS:EpochTime": expiresAt } },
      },
    ],
  });
  const signer = createSign("RSA-SHA1");
  signer.update(policy);
  const signature = cloudFrontBase64(signer.sign(options.privateKeyPem));
  return {
    policy: cloudFrontBase64(policy),
    signature,
    keyPairId: options.keyPairId,
    expiresAt,
  };
}

export async function loadPrivateKey(secretArn: string): Promise<string> {
  const client = new SecretsManagerClient({});
  const result = await client.send(new GetSecretValueCommand({ SecretId: secretArn }));
  if (!result.SecretString) throw new Error("CloudFront signing key secret is empty");
  return result.SecretString;
}

export function cookieHeaders(cookies: SignedCookieSet, domain: string): string[] {
  const attrs = `Domain=${domain}; Path=/derived; Secure; HttpOnly; SameSite=None`;
  return [
    `CloudFront-Policy=${cookies.policy}; ${attrs}`,
    `CloudFront-Signature=${cookies.signature}; ${attrs}`,
    `CloudFront-Key-Pair-Id=${cookies.keyPairId}; ${attrs}`,
  ];
}

export function clearCookieHeaders(domain: string): string[] {
  const attrs = `Domain=${domain}; Path=/derived; Secure; HttpOnly; SameSite=None; Max-Age=0`;
  return [
    `CloudFront-Policy=; ${attrs}`,
    `CloudFront-Signature=; ${attrs}`,
    `CloudFront-Key-Pair-Id=; ${attrs}`,
  ];
}
