import * as Application from "expo-application";
import { defaultMinSize } from '@expo/ui/jetpack-compose/modifiers';
import { vexTheme } from '@/ui/vex-theme';
import { useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Column,
  Host,
  RNHostView,
  Text as UniversalText,
  TextInput as UniversalTextInput,
} from "@expo/ui";
import * as WebBrowser from "expo-web-browser";
import { router } from "expo-router";
import {
  Linking,
  Platform,
  useWindowDimensions,
  View,
} from "react-native";
import { useCallback, useState, useEffect, useRef } from "react";
import {
  requestEmailOTP,
  confirmEmailOTP,
  exchangeAppAuthCode,
} from "@/api/vexApi";
import { validatedApiBaseUrl } from "@/api/config";
import { signInWithGoogleAndroid, isGoogleSignInCancelled } from "@/native/googleAuth";
import { loadSession, useSession } from "@/auth/session-context";
import {
  authCallbackAttemptKey,
  getOrCreateAuthCallbackAttempt,
  resolveAuthCallbackExchange,
  type AuthCallbackAttempt,
} from "@/auth/callbackParams";
import { loadSessionWithRetry, loadWithRetry } from "@/auth/sessionLoadRetry";
import {
  authenticateWithBiometrics,
  getBiometricAuthAvailability,
} from "@/native/biometricAuth";
import { getOrCreateDeviceId } from "@/native/appInfo";
import {
  playErrorHaptic,
  playLightImpactHaptic,
  playSelectionHaptic,
  playSuccessHaptic,
  playWarningHaptic,
} from "@/native/haptics";
import { OTPCodeInput } from "@/components/otp-code-input";
import { AndroidSignInWelcome, UniversalSignInWelcome } from "@/components/universal-sign-in-welcome";
import { SignInBottomSheet } from "@/components/sign-in-bottom-sheet";
import { resetVpnProfileCache } from "@/vpn/profile";
import * as SecureStore from "@/native/secureStore";
import { generateRandomString, generateChallenge } from "@/auth/pkce";
import { buildAppWebAuthUrl } from "@/auth/webAuthUrl";
import {
  emailOTPRequestErrorMessage,
  isEmailOTPExpired,
  isEmailOTPRequestCooldownError,
  isInvalidOrExpiredEmailOTPError,
  normalizeEmailOTPCode,
} from "@/auth/emailOtp";
import { type AuthEntryStep } from "@/auth/authEntry";
import {
  openWebAuthUrl,
  supportsWebsiteAuth,
  getDeviceDetails,
  parseQueryString,
  isAppAuthCallbackUrl,
} from "@/auth/systemAuth";

WebBrowser.maybeCompleteAuthSession();

export default function SignInScreen() {
  const queryClient = useQueryClient();
  const { width } = useWindowDimensions();
  const { loadError, signIn } = useSession();
  const [entryStep, setEntryStep] = useState<AuthEntryStep>("welcome");
  const [email, setEmail] = useState("");
  const [emailOTPCode, setEmailOTPCode] = useState("");
  const [emailOTPChallenge, setEmailOTPChallenge] = useState<{
    email: string;
    challengeId: string;
    expiresAt?: string;
  } | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [isAuthBusy, setIsAuthBusy] = useState(false);
  const [biometricAuthLabel, setBiometricAuthLabel] = useState("");
  const authSubmitInFlight = useRef(false);
  const callbackAttemptRef = useRef<AuthCallbackAttempt<void> | null>(null);
  const handledCallbackUrls = useRef(new Set<string>());
  const retryableCallbackUrls = useRef<Record<string, number>>({});
  const canUseBiometricAuth = Boolean(biometricAuthLabel);

  useEffect(() => {
    if (loadError && !authError) {
      setAuthError(loadError);
    }
  }, [authError, loadError]);

  const handleCallbackUrl = useCallback(
    async (url: string) => {
      if (!url) return;
      if (handledCallbackUrls.current.has(url)) return;
      handledCallbackUrls.current.add(url);

      if (__DEV__) console.log("Received auth callback");
      playLightImpactHaptic();
      setIsAuthBusy(true);
      setAuthError(null);

      try {
        const params = parseQueryString(url);
        const code = params["code"];
        const state = params["state"];

        const attemptKey = authCallbackAttemptKey({ code, state });
        const attempt = getOrCreateAuthCallbackAttempt(
          callbackAttemptRef.current,
          attemptKey,
          async () => {
            const [savedState, savedVerifier] = await Promise.all([
              loadWithRetry(() => SecureStore.getItemAsync("vex.auth.pkce.state")),
              loadWithRetry(() => SecureStore.getItemAsync("vex.auth.pkce.verifier")),
            ]);
            const exchange = resolveAuthCallbackExchange(
              { code, state },
              savedState,
              savedVerifier,
            );
            const sessionData = await exchangeAppAuthCode(exchange.code, exchange.verifier);

            resetVpnProfileCache();
            await signIn(sessionData);
            await SecureStore.deleteItemAsync("vex.auth.pkce.state");
            await SecureStore.deleteItemAsync("vex.auth.pkce.verifier");
            await queryClient.invalidateQueries({ queryKey: ["entitlement"] });
            await queryClient.invalidateQueries({ queryKey: ["vpn-profile"] });
          },
        );
        callbackAttemptRef.current = attempt;
        await attempt.promise;
        playSuccessHaptic();
        router.replace("/");
      } catch (err) {
        console.error("Failed to handle callback URL:", err);
        playErrorHaptic();
        setAuthError(
          err instanceof Error ? err.message : "Не удалось завершить вход.",
        );
        const now = Date.now();
        if (now - (retryableCallbackUrls.current[url] ?? 0) > 5_000) {
          retryableCallbackUrls.current[url] = now;
          handledCallbackUrls.current.delete(url);
        }
      } finally {
        setIsAuthBusy(false);
      }
    },
    [queryClient, signIn],
  );

  const handleCallbackUrls = useCallback(
    (urls: string[] | null | undefined) => {
      const callbackUrl = urls?.find(isAppAuthCallbackUrl);
      if (callbackUrl) {
        handleCallbackUrl(callbackUrl);
      }
    },
    [handleCallbackUrl],
  );

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;

    async function initDeepLink() {
      if (disposed) {
        return;
      }
      if (Platform.OS === "android" || Platform.OS === "ios") {
        const initialUrl = await Linking.getInitialURL();
        if (disposed) {
          return;
        }
        handleCallbackUrls(initialUrl ? [initialUrl] : []);
        const subscription = Linking.addEventListener("url", ({ url }) => {
          handleCallbackUrls([url]);
        });
        unlisten = () => subscription.remove();
        return;
      }

    }

    initDeepLink();

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, [handleCallbackUrls]);

  useEffect(() => {
    let mounted = true;

    async function loadBiometricAuthState() {
      const [storedSession, availability] = await Promise.all([
        loadSessionWithRetry(loadSession),
        getBiometricAuthAvailability(),
      ]);

      if (mounted && storedSession && availability.isAvailable) {
        setBiometricAuthLabel(availability.label);
      }
    }

    loadBiometricAuthState().catch(() => undefined);

    return () => {
      mounted = false;
    };
  }, []);

  const handleWebAuthStart = useCallback(async (provider?: "google") => {
    if (authSubmitInFlight.current) return;
    authSubmitInFlight.current = true;
    playLightImpactHaptic();
    setIsAuthBusy(true);
    setAuthError(null);

    try {
      const baseUrl = validatedApiBaseUrl().toString();
      const verifier = generateRandomString(64);
      const challenge = await generateChallenge(verifier);
      const state = generateRandomString(16);

      await SecureStore.setItemAsync("vex.auth.pkce.verifier", verifier);
      await SecureStore.setItemAsync("vex.auth.pkce.state", state);

      const deviceId = await getOrCreateDeviceId();
      const { platform, deviceName } = getDeviceDetails();

      const webAuthUrl = buildAppWebAuthUrl({
        baseUrl,
        challenge,
        deviceId,
        deviceName,
        platform,
        state,
        provider,
      });

      if (__DEV__) console.log("Opening Web Auth URL for platform:", platform);
      const callbackUrl = await openWebAuthUrl(webAuthUrl);
      if (isAppAuthCallbackUrl(callbackUrl)) {
        await handleCallbackUrl(callbackUrl);
      }
    } catch (err) {
      console.error("Failed to start web auth:", err);
      playErrorHaptic();
      setAuthError(
        err instanceof Error
          ? err.message
          : "Не удалось запустить веб-авторизацию.",
      );
    } finally {
      authSubmitInFlight.current = false;
      setIsAuthBusy(false);
    }
  }, [handleCallbackUrl]);

  const handleGoogleSignIn = useCallback(async () => {
    if (Platform.OS !== "android" || Application.applicationId !== "com.vexguard.app") {
      await handleWebAuthStart("google");
      return;
    }
    if (authSubmitInFlight.current) return;
    authSubmitInFlight.current = true;
    setIsAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    playLightImpactHaptic();
    try {
      const nextSession = await signInWithGoogleAndroid();
      resetVpnProfileCache();
      await signIn(nextSession);
      setEmailOTPCode("");
      setEmailOTPChallenge(null);
      await queryClient.invalidateQueries({ queryKey: ["entitlement"] });
      await queryClient.invalidateQueries({ queryKey: ["vpn-profile"] });
      playSuccessHaptic();
      router.replace("/");
    } catch (error) {
      if (!isGoogleSignInCancelled(error)) {
        playErrorHaptic();
        setAuthError("Не удалось войти через Google. Нажмите «Войти через сайт» и выберите Google.");
      }
    } finally {
      authSubmitInFlight.current = false;
      setIsAuthBusy(false);
    }
  }, [handleWebAuthStart, queryClient, signIn]);

  const handleEmailChange = useCallback((value: string) => {
    setEmail(value);
    setEmailOTPCode("");
    setEmailOTPChallenge(null);
    setAuthNotice(null);
  }, []);

  const handleAuthSubmit = useCallback(async () => {
    if (authSubmitInFlight.current || isAuthBusy) {
      playWarningHaptic();
      return;
    }
    const normalizedEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      playWarningHaptic();
      setAuthError("Укажите почту в формате name@example.com");
      return;
    }

    authSubmitInFlight.current = true;
    playLightImpactHaptic();
    setIsAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      if (!emailOTPChallenge || emailOTPChallenge.email !== normalizedEmail) {
        const challenge = await requestEmailOTP(normalizedEmail);
        setEmailOTPChallenge({
          email: normalizedEmail,
          challengeId: challenge.challengeId,
          expiresAt: challenge.expiresAt,
        });
        setEmailOTPCode("");
        setAuthNotice("Код отправлен на email.");
        playSuccessHaptic();
        return;
      }
      if (isEmailOTPExpired(emailOTPChallenge.expiresAt)) {
        const challenge = await requestEmailOTP(normalizedEmail);
        setEmailOTPChallenge({
          email: normalizedEmail,
          challengeId: challenge.challengeId,
          expiresAt: challenge.expiresAt,
        });
        setEmailOTPCode("");
        setAuthNotice("Срок прошлого кода истёк. Мы отправили новый.");
        playSuccessHaptic();
        return;
      }
      const code = normalizeEmailOTPCode(emailOTPCode);
      if (code.length !== 6) {
        playWarningHaptic();
        setAuthError("Введите 6 цифр кода из письма.");
        return;
      }
      const nextSession = await confirmEmailOTP(
        normalizedEmail,
        emailOTPChallenge.challengeId,
        code,
      );
      resetVpnProfileCache();
      await signIn(nextSession);
      setEmailOTPCode("");
      setEmailOTPChallenge(null);
      await queryClient.invalidateQueries({ queryKey: ["entitlement"] });
      await queryClient.invalidateQueries({ queryKey: ["vpn-profile"] });
      playSuccessHaptic();
      router.replace("/");
    } catch (error) {
      playErrorHaptic();
      if (isEmailOTPRequestCooldownError(error)) {
        setAuthNotice(emailOTPRequestErrorMessage(error));
        return;
      }
      setAuthError(isInvalidOrExpiredEmailOTPError(error)
        ? "Проверьте код из письма или запросите новый."
        : emailOTPRequestErrorMessage(error));
    } finally {
      authSubmitInFlight.current = false;
      setIsAuthBusy(false);
    }
  }, [
    email,
    emailOTPChallenge,
    emailOTPCode,
    isAuthBusy,
    queryClient,
    signIn,
  ]);

  const handleEmailOTPResend = useCallback(async () => {
    if (authSubmitInFlight.current || isAuthBusy) {
      playWarningHaptic();
      return;
    }
    const normalizedEmail = email.trim();
    if (!normalizedEmail) {
      setAuthError("Введите email.");
      return;
    }
    authSubmitInFlight.current = true;
    setIsAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const challenge = await requestEmailOTP(normalizedEmail);
      setEmailOTPChallenge({
        email: normalizedEmail,
        challengeId: challenge.challengeId,
        expiresAt: challenge.expiresAt,
      });
      setEmailOTPCode("");
      setAuthNotice("Новый код отправлен на email.");
      playSuccessHaptic();
    } catch (error) {
      playErrorHaptic();
      if (isEmailOTPRequestCooldownError(error)) {
        setAuthNotice(emailOTPRequestErrorMessage(error));
        return;
      }
      setAuthError(emailOTPRequestErrorMessage(error));
    } finally {
      authSubmitInFlight.current = false;
      setIsAuthBusy(false);
    }
  }, [email, isAuthBusy]);

  const handleBiometricAuth = useCallback(async () => {
    if (isAuthBusy) {
      playWarningHaptic();
      return;
    }

    playLightImpactHaptic();
    setIsAuthBusy(true);
    setAuthError(null);

    try {
      const storedSession = await loadSessionWithRetry(loadSession);
      if (!storedSession) {
        setBiometricAuthLabel("");
        throw new Error(
          "Сохраненная сессия не найдена. Войдите по email-коду.",
        );
      }

      if (!(await authenticateWithBiometrics())) {
        throw new Error("Биометрическая проверка не подтверждена.");
      }

      resetVpnProfileCache();
      await signIn(storedSession);
      await queryClient.invalidateQueries({ queryKey: ["entitlement"] });
      await queryClient.invalidateQueries({ queryKey: ["vpn-profile"] });
      playSuccessHaptic();
      router.replace("/");
    } catch (error) {
      playErrorHaptic();
      setAuthError(
        error instanceof Error
          ? error.message
          : "Не удалось войти по биометрии.",
      );
    } finally {
      setIsAuthBusy(false);
    }
  }, [isAuthBusy, queryClient, signIn]);

  const sheetTitle = emailOTPChallenge ? "Проверьте почту" : "Войти в VEX";
  const sheetIntro = "Введите email — пришлём одноразовый код.";
  const sheetButtonStyle = { width: Math.max(0, width - 40), borderRadius: 10 };
  const sheetButtonModifiers = Platform.OS === "android" ? [defaultMinSize({ minHeight: 48 })] : undefined;
  const onContinue = () => {
    playLightImpactHaptic();
    setAuthError(null);
    setAuthNotice(null);
    requestAnimationFrame(() => setEntryStep("email"));
  };
  const android = Platform.OS === "android";
  const welcome = android ? <AndroidSignInWelcome onContinue={onContinue}
    busy={isAuthBusy} error={entryStep === "welcome" ? authError : null}
    notice={entryStep === "welcome" ? authNotice : null}
    onGoogle={supportsWebsiteAuth() ? handleGoogleSignIn : undefined}
    onWebsite={supportsWebsiteAuth() ? () => { void handleWebAuthStart(); } : undefined}
    biometric={canUseBiometricAuth ? { label: `Войти по ${biometricAuthLabel}`, press: handleBiometricAuth } : undefined}
  /> : null;
  if (android && entryStep === "welcome") return welcome;
  const emailContent = (
    <Column spacing={12} style={styles.sheetContent} testID="sign-in-sheet">
      <Column spacing={12}>
        <UniversalText textStyle={styles.sheetTitle}>{sheetTitle}</UniversalText>
        {!emailOTPChallenge ? (
          <UniversalText textStyle={styles.sheetIntro}>{sheetIntro}</UniversalText>
        ) : null}
        {emailOTPChallenge ? (
          <UniversalText textStyle={styles.emailRecipient}>
            {`Код отправлен на ${emailOTPChallenge.email}`}
          </UniversalText>
        ) : (
          <UniversalTextInput
              autoCapitalize="none"
              autoComplete="off"
              keyboardType="email-address"
              onChangeText={handleEmailChange}
              onFocus={playSelectionHaptic}
              placeholder="Email"
              placeholderTextColor={vexTheme.colors.textMuted}
              style={styles.emailInput}
              textStyle={styles.emailInputText}
            />
        )}
        {emailOTPChallenge ? (
          <>
            <RNHostView matchContents>
              <View style={{ width: sheetButtonStyle.width }}>
                <OTPCodeInput disabled={isAuthBusy} onChangeText={setEmailOTPCode} value={emailOTPCode} />
              </View>
            </RNHostView>
          </>
        ) : null}
        {authNotice && authNotice !== "Код отправлен на email." ? (
          <UniversalText textStyle={styles.notice}>{authNotice}</UniversalText>
        ) : null}
        {authError ? <UniversalText textStyle={styles.error}>{authError}</UniversalText> : null}
        <Button
          disabled={isAuthBusy}
          label={isAuthBusy ? "Подождите…" : emailOTPChallenge ? "Подтвердить" : "Получить код"}
          onPress={() => { void handleAuthSubmit(); }}
          style={sheetButtonStyle} modifiers={sheetButtonModifiers}
        />
        {emailOTPChallenge ? (
          <Button disabled={isAuthBusy} onPress={() => { void handleEmailOTPResend(); }} style={sheetButtonStyle} modifiers={sheetButtonModifiers} variant="text">
            <UniversalText textStyle={styles.secondaryButtonText}>Отправить новый код</UniversalText>
          </Button>
        ) : null}
        {emailOTPChallenge ? (
          <Button disabled={isAuthBusy} label="Изменить почту" variant="text"
            style={sheetButtonStyle} modifiers={sheetButtonModifiers}
            onPress={() => { handleEmailChange(""); setAuthError(null); setAuthNotice(null); }} />
        ) : null}
        {!android && canUseBiometricAuth ? (
          <Button disabled={isAuthBusy} onPress={() => { void handleBiometricAuth(); }} style={sheetButtonStyle} modifiers={sheetButtonModifiers} variant="outlined">
            <UniversalText textStyle={styles.secondaryButtonText}>{`Войти по ${biometricAuthLabel}`}</UniversalText>
          </Button>
        ) : null}
        {!android && !emailOTPChallenge && supportsWebsiteAuth() ? (
          <Button disabled={isAuthBusy} onPress={handleGoogleSignIn} style={sheetButtonStyle} modifiers={sheetButtonModifiers} variant="outlined">
            <UniversalText textStyle={styles.secondaryButtonText}>Войти через Google</UniversalText>
          </Button>
        ) : null}
        {!android && !emailOTPChallenge && supportsWebsiteAuth() ? (
          <Button disabled={isAuthBusy} onPress={() => { void handleWebAuthStart(); }} style={sheetButtonStyle} modifiers={sheetButtonModifiers} variant="outlined">
            <UniversalText textStyle={styles.secondaryButtonText}>Войти через сайт</UniversalText>
          </Button>
        ) : null}
      </Column>
    </Column>
  );

  const host = (
    <Host
      colorScheme="dark"
      seedColor={vexTheme.colors.accent}
      style={android ? styles.androidSheetHost : styles.fullScreenHost}
      useViewportSizeMeasurement
    >
      {!android ? <UniversalSignInWelcome onContinue={onContinue} /> : null}
      <SignInBottomSheet
        isPresented={entryStep === "email"}
        onDismiss={() => { setEntryStep("welcome"); setAuthError(null); setAuthNotice(null); if (!emailOTPChallenge) setEmail(""); }}
      >
        {emailContent}
      </SignInBottomSheet>
    </Host>
  );
  return android ? <>{welcome}{host}</> : host;
}

const styles = {
  error: {
    color: vexTheme.colors.danger,
    fontSize: 14,
    lineHeight: 20,
  },
  emailInput: {
    backgroundColor: vexTheme.colors.field,
    borderColor: vexTheme.colors.lineStrong,
    borderRadius: 10,
    borderWidth: 1,
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  emailInputText: {
    color: vexTheme.colors.text,
    fontSize: 17,
  },
  emailRecipient: {
    color: vexTheme.colors.textSecondary,
    fontSize: 16,
    lineHeight: 24,
  },
  fullScreenHost: {
    flex: 1,
  },
  androidSheetHost: { position: 'absolute' as const, top: 0, bottom: 0, left: 0, right: 0 },
  notice: {
    color: vexTheme.colors.accent,
    fontSize: 14,
    lineHeight: 20,
  },
  sheetContent: {
    backgroundColor: vexTheme.colors.background,
    paddingBottom: 20,
    paddingHorizontal: 20,
  },
  sheetIntro: {
    color: vexTheme.colors.textSecondary,
    fontSize: 16,
    lineHeight: 24,
  },
  secondaryButtonText: {
    color: vexTheme.colors.text,
    fontSize: 16,
    fontWeight: "600" as const,
  },
  sheetTitle: {
    color: vexTheme.colors.text,
    fontSize: 28,
    fontWeight: "600" as const,
  },
};
