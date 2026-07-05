import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { SITES, type Site } from "../state/siteData";

export function SiteListScreen({
  onSelectSite,
}: {
  onSelectSite: (site: Site) => void;
}) {
  return (
    <View style={styles.container}>
      <Text style={styles.header}>Assigned sites</Text>
      <FlatList
        data={SITES}
        keyExtractor={(site) => site.id}
        renderItem={({ item }) => (
          <Pressable
            style={styles.row}
            onPress={() => onSelectSite(item)}
            hitSlop={8}
          >
            <Text style={styles.siteName}>{item.name}</Text>
            <Text style={styles.siteAddress}>{item.address}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingTop: 24,
  },
  header: {
    fontSize: 22,
    fontWeight: "700",
    paddingHorizontal: 16,
    marginBottom: 12,
  },
  row: {
    minHeight: 60,
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#ddd",
  },
  siteName: {
    fontSize: 17,
    fontWeight: "600",
  },
  siteAddress: {
    fontSize: 14,
    color: "#666",
    marginTop: 2,
  },
});
