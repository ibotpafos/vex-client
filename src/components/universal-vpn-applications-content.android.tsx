import { ChevronLeft } from 'lucide-react-native';
import { FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { VexPressable, VexScreen, vexSharedStyles } from '@/ui/vex-ui';
import { vexTheme } from '@/ui/vex-theme';
import type { UniversalVpnApplicationsContentProps } from './universal-vpn-applications-content';

const colors = vexTheme.colors;

export function UniversalVpnApplicationsContent({
  applications, loading, mode, onBack, onModeChange, onQueryChange, onToggleApplication, selectedPackages,
}: UniversalVpnApplicationsContentProps) {
  return (
    <VexScreen>
      <View style={styles.header}>
        <VexPressable accessibilityLabel="Назад" accessibilityRole="button" onPress={onBack} style={vexSharedStyles.iconButton}>
          <ChevronLeft color={colors.text} size={22} />
        </VexPressable>
        <Text style={[vexSharedStyles.title, styles.copy]}>Приложения через VPN</Text>
      </View>
      <View style={styles.modes}>
        {(['all', 'selected'] as const).map(option => (
          <VexPressable key={option} testID={`vpn-mode-${option}`} disabled={loading}
            accessibilityRole="radio" accessibilityState={{checked: mode === option, disabled: loading}}
            onPress={() => onModeChange(option)} style={[styles.mode, mode === option && styles.active]}>
            <Text style={[styles.label, mode === option && styles.accent]}>
              {option === 'all' ? 'Все приложения' : `Выбранные (${selectedPackages.size})`}
            </Text>
          </VexPressable>
        ))}
      </View>
      <TextInput accessibilityLabel="Поиск приложений" placeholder="Поиск приложений"
        placeholderTextColor={colors.textMuted} autoCapitalize="none" autoCorrect={false}
        onChangeText={onQueryChange} returnKeyType="search" style={styles.search} />
      <FlatList
        testID="vpn-applications-list" data={applications} extraData={selectedPackages}
        keyExtractor={item => item.packageName} initialNumToRender={7} maxToRenderPerBatch={3}
        windowSize={5} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        ListEmptyComponent={<Text accessibilityLiveRegion="polite" style={styles.detail}>
          {loading ? 'Загружаем приложения…' : 'Ничего не найдено. Измените запрос.'}
        </Text>}
        renderItem={({item}) => {
          const checked = selectedPackages.has(item.packageName);
          return (
            <VexPressable testID={`vpn-application-${item.packageName}`} accessibilityRole="checkbox"
              accessibilityState={{checked}} onPress={() => onToggleApplication(item.packageName)}
              style={({pressed}) => [styles.row, (pressed || checked) && styles.active]}>
              <Text style={styles.accent}>{checked ? '✓' : '○'}</Text>
              <View style={styles.copy}>
                <Text style={styles.label}>{item.label}</Text>
                <Text style={styles.detail} numberOfLines={1}>{item.packageName}</Text>
              </View>
            </VexPressable>
          );
        }}
      />
    </VexScreen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  modes: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  mode: { flexGrow: 1, minHeight: 48, padding: 10, alignItems: 'center', justifyContent: 'center', borderRadius: 16, backgroundColor: colors.surface },
  search: { backgroundColor: colors.field, borderRadius: 16, paddingHorizontal: 16, minHeight: 50, color: colors.text, fontSize: 16 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, minHeight: 66, borderRadius: 16 },
  active: { backgroundColor: colors.accentMuted },
  copy: { flex: 1, gap: 4 },
  label: { color: colors.text, fontSize: 15, fontWeight: '600' },
  detail: { color: colors.textSecondary, fontSize: 13 },
  accent: { color: colors.accent, fontWeight: '600' },
});
