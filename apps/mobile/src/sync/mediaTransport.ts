/**
 * The client side of docs/SYNC_PROTOCOL.md's media upload steps:
 * GET /sync/media-upload-url -> signed PUT URL, PUT the bytes,
 * POST /sync/media-confirm. Split into three steps (not one) so a crash
 * mid-upload leaves the media row still "pending" rather than falsely
 * confirmed — the sync worker just retries `uploadAndConfirm` from
 * whichever step didn't complete.
 */
export interface MediaTransport {
  getUploadUrl(mediaClientUuid: string): Promise<string>;
  uploadBytes(uploadUrl: string, localPath: string): Promise<void>;
  confirmUpload(mediaClientUuid: string): Promise<{ remotePath: string }>;
}
