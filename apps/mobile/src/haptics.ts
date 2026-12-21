import * as Haptics from "expo-haptics";

export function hapticSelect() {
  return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
}

export function hapticDelete() {
  return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
}
