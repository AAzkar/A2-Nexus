import * as ImagePicker from "expo-image-picker";
import { File, Paths } from "expo-file-system";
import * as Crypto from "expo-crypto";

export interface CapturedPhoto {
  mediaClientUuid: string;
  localPath: string;
  bytes: number;
}

/**
 * Launches the camera and copies the captured photo into the app's
 * document directory (safe from being cleared as cache pressure builds —
 * "never delete a local file until media-confirm succeeds" per
 * docs/SYNC_PROTOCOL.md means it needs a stable home, not a cache one).
 *
 * Returns null if the user cancels. Camera support on web is unreliable by
 * design (Expo docs: "essentially unavailable on web since it uses the
 * system camera interface") — this is a real device/simulator feature,
 * not something verifiable in the web preview used for other UI checks.
 */
export async function capturePhoto(): Promise<CapturedPhoto | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) {
    throw new Error("Camera permission was not granted");
  }

  const result = await ImagePicker.launchCameraAsync({ quality: 0.7 });
  if (result.canceled || result.assets.length === 0) {
    return null;
  }

  const asset = result.assets[0]!;
  const mediaClientUuid = Crypto.randomUUID();
  const sourceFile = new File(asset.uri);
  const destFile = new File(Paths.document, `${mediaClientUuid}.jpg`);
  await sourceFile.copy(destFile);

  return {
    mediaClientUuid,
    localPath: destFile.uri,
    bytes: destFile.size ?? 0,
  };
}
