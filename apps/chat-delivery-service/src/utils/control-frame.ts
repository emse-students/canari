import type Redis from 'ioredis';

/**
 * Publishes one control frame to ONE device over the gateway's generic control path
 * (`isWelcomeRequest` is that flag's name; the inner `type` drives the client). Returns how many
 * gateway subscribers received it. Throws when Redis refuses the publish.
 *
 * Shared by every server-originated frame (revocation, PIN reset, key-package shortage, a call
 * ring) so the envelope cannot drift between them. The payload is cleartext to Redis and the
 * gateway: ids and flags only, never message or key material.
 */
export async function publishControlFrame(
  redis: Redis,
  userId: string,
  deviceId: string,
  payload: Record<string, unknown>
): Promise<number> {
  return redis.publish(
    'chat:messages',
    JSON.stringify({
      recipientId: userId,
      deviceId,
      proto: Buffer.from(JSON.stringify(payload)).toString('base64'),
      isWelcomeRequest: true,
      senderId: userId,
      senderDeviceId: deviceId,
    })
  );
}
