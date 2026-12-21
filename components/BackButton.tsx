import { COLORS } from "@/constants/MyColors";
import { Ionicons } from "@expo/vector-icons";
import { useRouter, type Href } from "expo-router";
import { Pressable, StyleSheet } from "react-native";

type BackButtonProps = {
  targetPath?: string;
  /** Provede se před návratem. Když vrátí false, zůstane se na obrazovce. */
  onPress?: () => void | Promise<void | boolean>;
};

export default function BackButton({ targetPath, onPress }: BackButtonProps) {
  const router = useRouter();

  const handlePress = async () => {
    if (onPress && (await onPress()) === false) return;

    if (typeof targetPath === "string") {
      // Vrátí se na už otevřenou obrazovku (push by ji pokaždé otevřel znovu navrch)
      router.dismissTo(targetPath as Href);
    } else if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/home"); // po obnovení stránky není kam se vracet
    }
  };

  return (
    <Pressable style={styles.backButton} onPress={handlePress}>
      <Ionicons name="arrow-back" size={28} color={COLORS.primary}/>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backButton: {
    position: "absolute",
    top: 35,
    zIndex: 100,
    padding: 10,
  },
});