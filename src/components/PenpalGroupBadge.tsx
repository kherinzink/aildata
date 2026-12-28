import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/ThemeContext';
import { getGroupColorStyle } from '../theme/groupColors';

interface PenpalGroupBadgeProps {
  name: string;
  color: string;
}

/** Small color-themed pill showing a penpal group's name. */
export function PenpalGroupBadge({ name, color }: PenpalGroupBadgeProps) {
  const { theme } = useTheme();
  const c = getGroupColorStyle(color, theme.isDark);
  return (
    <View style={[styles.badge, { backgroundColor: c.bg, borderColor: c.border }]}>
      <View style={[styles.dot, { backgroundColor: c.solid }]} />
      <Text style={[styles.text, { color: c.text }]} numberOfLines={1}>{name}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  text: { fontSize: 11, fontWeight: '700' },
});
