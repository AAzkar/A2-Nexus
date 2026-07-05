import { createClient } from "../supabase/client";

const EVIDENCE_BUCKET = "evidence";

export interface GetUploadUrlInput {
  media_client_uuid: string;
  shift_client_uuid: string;
  task_id?: string;
  content_type: string;
}

interface GetUploadUrlResponse {
  path: string;
  token: string;
}

/** Requests a signed upload slot from the `media-upload-url` function. */
async function getUploadUrl(
  input: GetUploadUrlInput,
): Promise<GetUploadUrlResponse> {
  const supabase = createClient();
  const { data, error } = await supabase.functions.invoke<GetUploadUrlResponse>(
    "media-upload-url",
    { body: input },
  );
  if (error || !data) {
    throw error ?? new Error("media-upload-url returned no data");
  }
  return data;
}

/** Confirms a completed upload via the `media-confirm` function. */
async function confirmUpload(
  mediaClientUuid: string,
  bytes?: number,
): Promise<void> {
  const supabase = createClient();
  const { error } = await supabase.functions.invoke("media-confirm", {
    body: { media_client_uuid: mediaClientUuid, bytes },
  });
  if (error) throw error;
}

/**
 * Full upload pipeline for one photo: get a signed slot, upload the bytes,
 * confirm. The `photo_captured` event is written by the caller only after
 * this resolves — see apps/web/src/app/field/site/[siteId]/page.tsx for why
 * that ordering deliberately differs from docs/SYNC_PROTOCOL.md's
 * "events before media" rule (that rule exists for a durable offline queue,
 * which this app doesn't have).
 */
export async function uploadEvidencePhoto(input: {
  shiftClientUuid: string;
  taskId?: string;
  file: File;
}): Promise<{ mediaClientUuid: string }> {
  const mediaClientUuid = crypto.randomUUID();
  const supabase = createClient();

  const { path, token } = await getUploadUrl({
    media_client_uuid: mediaClientUuid,
    shift_client_uuid: input.shiftClientUuid,
    task_id: input.taskId,
    content_type: input.file.type,
  });

  const { error: uploadError } = await supabase.storage
    .from(EVIDENCE_BUCKET)
    .uploadToSignedUrl(path, token, input.file);
  if (uploadError) throw uploadError;

  await confirmUpload(mediaClientUuid, input.file.size);

  return { mediaClientUuid };
}
