import { Pressable, StyleSheet, Text, View } from "react-native";

/**
 * The three sync states from docs/SYNC_PROTOCOL.md ("Sync status UI"),
 * minus "Needs attention" (no rejection path exercised yet — rejections
 * require the real /sync/events endpoint).
 */
export function SyncStatusBar({
  pending,
  syncing,
  onSyncNow,
}: {
  pending: number;
  syncing: boolean;
  onSyncNow: () => void;
}) {
  const label = syncing
    ? "Syncing…"
    : pending === 0
      ? "Synced"
      : `${pending} item${pending === 1 ? "" : "s"} will sync`;

  return (
    <View style={styles.bar}>
      <Text style={styles.label}>{label}</Text>
      <Pressable
        onPress={onSyncNow}
        disabled={syncing}
        style={[styles.button, syncing && styles.buttonDisabled]}
        hitSlop={8}
      >
        <Text style={styles.buttonText}>Sync now</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#ccc",
    backgroundColor: "#fafafa",
  },
  label: {
    fontSize: 14,
    color: "#333",
  },
  button: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 8,
    backgroundColor: "#1d4ed8",
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  buttonText: {
    color: "white",
    fontWeight: "600",
  },
});
