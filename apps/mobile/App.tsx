import { StatusBar } from "expo-status-bar";
import { useState } from "react";
import {
  ActivityIndicator,
  SafeAreaView,
  StyleSheet,
  View,
} from "react-native";
import { useOutboxDb } from "./src/state/useOutboxDb";
import { useSyncStatus } from "./src/state/useSyncStatus";
import { SyncStatusBar } from "./src/components/SyncStatusBar";
import { SiteListScreen } from "./src/screens/SiteListScreen";
import { ShiftScreen } from "./src/screens/ShiftScreen";
import type { Site } from "./src/state/siteData";

// TODO: replace with real device identity once auth/device registration exists.
const DEVICE_ID = "dev-simulator";

export default function App() {
  const db = useOutboxDb();
  const { pending, syncing, syncNow, refresh } = useSyncStatus(db, DEVICE_ID);
  const [selectedSite, setSelectedSite] = useState<Site | null>(null);

  if (!db) {
    return (
      <SafeAreaView style={styles.centered}>
        <ActivityIndicator />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="auto" />
      <View style={styles.screen}>
        {selectedSite ? (
          <ShiftScreen
            db={db}
            site={selectedSite}
            onBack={() => setSelectedSite(null)}
            onEventWritten={refresh}
          />
        ) : (
          <SiteListScreen onSelectSite={setSelectedSite} />
        )}
      </View>
      <SyncStatusBar pending={pending} syncing={syncing} onSyncNow={syncNow} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#fff",
  },
  screen: {
    flex: 1,
  },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
