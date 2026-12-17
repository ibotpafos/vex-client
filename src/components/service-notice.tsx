import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useServiceNotice } from '@/status/use-service-notice';
import { vexColors } from '@/ui/vex-ui';
import { vexTheme } from '@/ui/vex-theme';

export function ServiceNotice() {
  const { notice } = useServiceNotice();
  const [expandedMessage, setExpandedMessage] = useState<string | null>(null);
  if (!notice) return null;
  const { title, message, unavailable } = notice;
  const expanded = expandedMessage === message;
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.panel} testID="service-notice">
      {message && message.length > 90 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={`${title}. ${message}. ${expanded ? 'Свернуть' : 'Подробнее'}`}
          onPress={() => setExpandedMessage(expanded ? null : message)}
          style={({ pressed }) => [styles.disclosure, pressed && styles.pressed]}
        >
          <View style={styles.heading}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.action}>{expanded ? 'Свернуть' : 'Подробнее'}</Text>
          </View>
          <Text numberOfLines={expanded ? undefined : 2} style={styles.text}>{message}</Text>
        </Pressable>
      ) : (
        <>
          <Text style={styles.title}>{title}</Text>
          {message ? <Text style={styles.text}>{message}</Text> : null}
        </>
      )}
      {unavailable ? <Text style={styles.text}>{message ? 'Нет свежих данных, восстановление не подтверждено.' : 'Статус неизвестен. Повторяем проверку.'}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { backgroundColor: 'rgba(13, 23, 30, 0.96)', borderColor: vexColors.line, borderRadius: 20, borderWidth: 1, paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
  disclosure: { gap: 4, minHeight: 48 },
  pressed: { opacity: 0.75 },
  heading: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8 },
  action: { color: vexTheme.colors.accentStrong, fontSize: 13, lineHeight: 20 },
  title: { color: vexTheme.colors.warning, fontSize: 14, fontWeight: '600', lineHeight: 20 },
  text: { color: vexColors.textSoft, fontSize: 13, lineHeight: 18 },
});
