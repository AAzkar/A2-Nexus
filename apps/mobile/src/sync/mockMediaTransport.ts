import type { MediaTransport } from "./mediaTransport";

/**
 * Stand-in for the real signed-URL media upload endpoints, which don't
 * exist yet (no Supabase Storage bucket has been provisioned). Delete once
 * `/sync/media-upload-url` and `/sync/media-confirm` ship.
 */
export function createMockMediaTransport(): MediaTransport {
  const uploaded = new Map<string, string>();

  return {
    async getUploadUrl(mediaClientUuid) {
      return `mock://upload/${mediaClientUuid}`;
    },
    async uploadBytes(_uploadUrl, _localPath) {
      // No real network call — this stands in for a signed PUT.
    },
    async confirmUpload(mediaClientUuid) {
      const remotePath = `mock-evidence/${mediaClientUuid}.jpg`;
      uploaded.set(mediaClientUuid, remotePath);
      return { remotePath };
    },
  };
}
