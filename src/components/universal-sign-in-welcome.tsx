import { vexTheme } from '@/ui/vex-theme';
import { Button, Column, ScrollView, Spacer, Text } from "@expo/ui";
import { defaultMinSize } from '@expo/ui/jetpack-compose/modifiers';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image, Platform, ScrollView as NativeScrollView, StyleSheet, Text as NativeText, useWindowDimensions, View } from "react-native";
import { VexPressable } from "@/ui/vex-ui";

import { vexMobileType } from "@/ui/vex-mobile-visual";
import { welcomeMinimumSize } from './welcome-minimum-size';

type UniversalSignInWelcomeProps = {
  onContinue: () => void;
};

// Keep the first Android frame independent of the Compose authentication sheet.
export function AndroidSignInWelcome({ onContinue, onGoogle, onWebsite, biometric, busy, error, notice }: UniversalSignInWelcomeProps & {
  onGoogle?: () => void;
  onWebsite?: () => void;
  biometric?: { label: string; press: () => void };
  busy?: boolean;
  error?: string | null;
  notice?: string | null;
}) {
  const insets = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  const compact = height < 500 || fontScale > 1.5;
  const action = (label: string, press: () => void, primary = false) => (
    <VexPressable accessibilityRole="button" disabled={busy} onPress={press}
      style={({ pressed }) => [styles.continueButton, !primary && styles.secondary, pressed && styles.pressed]}>
      <NativeText style={[styles.continueLabel, !primary && styles.secondaryLabel]}>{label}</NativeText>
    </VexPressable>
  );
  return (
    <NativeScrollView style={styles.androidScreen} contentContainerStyle={{
      flexGrow: 1, paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20,
      paddingLeft: insets.left + 24, paddingRight: insets.right + 24,
    }}>
      <View style={styles.intro}>
        <Image accessible={false} fadeDuration={0} resizeMode="contain"
          source={require('../../assets/vex-logo-header.png')}
          style={compact ? styles.smallLogo : styles.logo} />
        <NativeText accessibilityRole="header" style={styles.title}>Вход в VEX</NativeText>
      </View>
      <View style={{ gap: 10 }}>
        {error || notice || busy ? <NativeText accessibilityLiveRegion="polite" style={[styles.subtitle, error && styles.error]}>
          {error || (busy ? 'Выполняется вход…' : notice)}
        </NativeText> : null}
        {biometric && action(biometric.label, biometric.press, true)}
        {onGoogle && action('Войти через Google', onGoogle, !biometric)}
        {action('Войти по почте', onContinue, !onGoogle && !biometric)}
        {onWebsite && action('Войти через сайт', onWebsite)}
      </View>
    </NativeScrollView>
  );
}

/** Content rendered inside the sign-in screen's shared Expo UI Host. */
export function UniversalSignInWelcome({ onContinue }: UniversalSignInWelcomeProps) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const topPadding = height < 600 ? 24 : 64;
  const minHeight = Math.max(0, height - insets.top - insets.bottom - topPadding - 20);
  const minimumContent = Platform.OS === 'android' || Platform.OS === 'ios'
    ? [welcomeMinimumSize({ minHeight })] : undefined;
  const contentStyle = { ...styles.content, paddingTop: topPadding, paddingLeft: 24 + insets.left, paddingRight: 24 + insets.right,
    ...(Platform.OS === 'web' ? { minHeight } : null) };

  return (
    <ScrollView>
      <Column alignment="center" spacing={16} style={contentStyle} modifiers={minimumContent}>
        <Spacer flexible />
        <Text textStyle={styles.brand}>VEX</Text>
        <Text textStyle={styles.title}>{"Вход в VEX"}</Text>
        <Text textStyle={styles.subtitle}>Войдите или создайте аккаунт.</Text>
        <Spacer flexible />
        <Button
          label="Продолжить"
          onPress={onContinue}
          style={{ width: Math.max(0, width - insets.left - insets.right - 48), borderRadius: 10 }}
          modifiers={Platform.OS === 'android' ? [defaultMinSize({ minHeight: 48 })] : undefined}
        />
      </Column>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  androidScreen: { flex: 1, backgroundColor: vexTheme.colors.background },
  logo: { width: 112, height: 112 },
  smallLogo: { width: 64, height: 64 },
  secondary: { backgroundColor: vexTheme.colors.field },
  secondaryLabel: { color: vexTheme.colors.text },
  error: { color: vexTheme.colors.danger },
  intro: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingVertical: 24 },
  continueButton: {
    width: '100%', maxWidth: 480, alignSelf: 'center',
    backgroundColor: vexTheme.colors.accent, borderRadius: 28, minHeight: 48,
    paddingVertical: 12, paddingHorizontal: 16, justifyContent: 'center',
  },
  pressed: { opacity: 0.75 },
  continueLabel: { color: vexTheme.colors.accentInk, fontWeight: '600', fontSize: 15, textAlign: 'center' },
  content: {
    backgroundColor: vexTheme.colors.background,
    flex: 1,
    paddingBottom: 20,
    paddingHorizontal: 24,
    paddingTop: 64,
  },
  brand: {
    color: "#F2F8F8",
    ...vexMobileType.wordmark,
  },
  title: {
    color: vexTheme.colors.text,
    fontSize: 28,
    fontWeight: "600",
    textAlign: "center",
  },
  subtitle: {
    color: vexTheme.colors.textSecondary,
    fontSize: 16,
    lineHeight: 24,
    textAlign: "center",
  },
});
