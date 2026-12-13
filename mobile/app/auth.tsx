import { authResetRecovery, AuthResetCooldownError, authRequestDiagnostics } from "../../shared/auth-reset-recovery";
import { apiBase } from "../src/api-base";
import { AppVersion } from "../src/app-version";
import { authFailure, needsSignInVerification } from "../../shared/auth-failure";
import { beginTelemetry } from "../../shared/analytics";
import { useEffect, useState, useRef } from "react";
import { ActivityIndicator, Alert, Image, Platform, Pressable, Switch, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router, useLocalSearchParams } from "expo-router";
import { useSignIn, useSignUp } from "@clerk/expo";
import { useSignInWithApple } from "@clerk/expo/apple";
import { Ionicons } from "@expo/vector-icons";
import { useSSO } from "@clerk/expo/experimental";
import { AuthVerification } from "../src/auth-verification";
import { alreadySignedIn } from "../src/session-recovery";
import { useAccess } from "../src/access";
import { useSession } from "../src/session";
import { setRememberSession } from "../src/auth-token-cache";
import { Body, Button, Card, Field, Heading, Icon, Notice, Screen, useTheme } from "../src/ui";
import { Text } from "../src/app-text";
import { GoogleIcon } from "../src/google-icon";
import * as WebBrowser from "expo-web-browser";
type Step =
  | "sign-in"
  | "sign-up"
  | "reset"
  | "reset-code"
  | "new-password"
  | "email-verification"
  | "finish-sign-up"
  | "extra-verification"
  | "finish-sign-in";
type AuthStage = Step | "password" | "send_email_code" | "verify_email_code" | "finalize_sign_in" | "google_oauth" | "prepare_password_reset" | "submit_new_password";

export default function Authentication() {
  const access = useAccess();
  return access.configured ? (
    <AuthForm />
  ) : (
    <Screen>
      <Notice>Sign-in is not configured for this build.</Notice>
      <Button title="Back" onPress={() => router.back()} />
    </Screen>
  );
}
function AuthForm() {
  const { active, welcomeAllowed, beginAuthEntry, recoverSession, duringAuthentication } = useAccess();
  const session = useSession();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ mode?: string; restartSSO?: string }>();
  useEffect(() => {
    if (!active) beginAuthEntry(params.mode === "sign-up" ? "sign-up" : "sign-in");
  }, [active, beginAuthEntry, params.mode]);
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const { startSSOFlow } = useSSO();
  const { startAppleAuthenticationFlow } = useSignInWithApple();
  const [step, setStep] = useState<Step>(
    params.mode === "sign-up" ? "sign-up" : "sign-in",
  );
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(true);
  const [terms, setTerms] = useState(false);

  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState(
    params.restartSSO === "1" ? "Sign-in was interrupted. Please try again." : "",
  );
  const pending = useRef(false);
  const resetRecovery = authResetRecovery(`native:${apiBase()}`);
  const [resetWait, setResetWait] = useState(0);
  useEffect(() => {
    const update = () => setResetWait(resetRecovery.remaining(email));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [resetRecovery, email]);
  const check = async (result: Promise<{ error: unknown }>) => {
    const { error } = await result;
    if (error) throw error;
  };
  const sendResetCode = async (identifier: string, setStage: (stage: AuthStage) => void) => {
    if (!resetRecovery.begin(identifier)) {
      if (resetRecovery.canVerify(identifier, signIn.id)) setStep("reset-code");
      throw new AuthResetCooldownError(resetRecovery.remaining(identifier));
    }
    setResetWait(resetRecovery.remaining(identifier));
    let failure: unknown;
    try {
      if (!resetRecovery.reusable(identifier, signIn.id)) {
        setStage("prepare_password_reset");
        await check(signIn.create({ identifier }));
        resetRecovery.prepared(identifier, signIn.id);
      }
      setStage("send_email_code");
      resetRecovery.requested(identifier);
      await check(signIn.resetPasswordEmailCode.sendCode());
      setCode("");
      setStep("reset-code");
      setMessage("Check your email for the reset code.");
    } catch (e) {
      failure = e;
      const problem = authFailure(e);
      if (resetRecovery.canVerify(identifier, signIn.id) && ["provider_unavailable", "network", "rate_limited"].includes(problem.reason)) {
        setStep("reset-code");
        setMessage("If a code arrived, you can enter it below. Otherwise wait before requesting another.");
      }
      throw e;
    } finally {
      resetRecovery.finish(identifier, failure);
      setResetWait(resetRecovery.remaining(identifier));
    }
  };
  const run = async (
    action: (setStage: (stage: AuthStage) => void) => Promise<void>,
    method = step === "sign-in" || step === "sign-up" ? "password"
      : step === "reset" || step === "reset-code" || step === "new-password" ? "password_reset"
      : "verification",
    initialStage: AuthStage = step,
  ) => {
    if (pending.current || active) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    const finish = beginTelemetry("flow", { operation: `auth_${step}`, phase: "authentication_step", method });
    let stage = initialStage;
    try {
      await duringAuthentication(() => action(next => { stage = next; }));
      finish("completed", { auth_stage: stage, ...resetRecovery.diagnostics(email) });
    } catch (e) {
      if (e instanceof AuthResetCooldownError) {
        finish("canceled", { reason: "reset_cooldown", ...resetRecovery.diagnostics(email) });
        setError(e.message);
        return;
      }
      const failure = authFailure(e, step === "sign-up" ? "sign-up" : step === "new-password" ? "new-password" : "sign-in");
      const sessionConflict = failure.reason === "session_exists" || alreadySignedIn(e);
      if (sessionConflict && await recoverSession()) {
        finish("completed", { ...failure, auth_stage: stage, recovery: "existing_session" });
        return;
      }
      finish(failure.reason === "user_canceled" ? "canceled" : "failed", {
        ...failure, ...resetRecovery.diagnostics(email), ...authRequestDiagnostics(e), auth_stage: stage, reason: sessionConflict ? "session_recovery_failed" : failure.reason,
      });
      if (failure.reason === "user_canceled") return;
      if (step === "sign-in" && method === "password" && failure.reason === "credentials") {
        setPassword("");
        setError("Check your email and password, or use Forgot password or Google.");
      } else if (sessionConflict) {
        setError("Clover could not resume your sign-in. Check your connection and try again.");
      } else if (failure.reason === "rate_limited") {
        setError("Too many attempts. Wait a bit before trying again.");
      } else if (stage === "password" && failure.reason === "password_reset_required") {
        setPassword("");
        setStep("reset");
        const identifier = email.trim();
        setEmail(identifier);
        if (Platform.OS === "android") {
          const finishReset = beginTelemetry("flow", {
            operation: "auth_reset", phase: "authentication_step", method: "password_reset",
          });
          let resetStage: AuthStage = "prepare_password_reset";
          try {
            await duringAuthentication(() => sendResetCode(identifier, next => { resetStage = next; }));
            finishReset("completed", { auth_stage: resetStage, ...resetRecovery.diagnostics(identifier) });
          } catch (resetError) {
            if (resetError instanceof AuthResetCooldownError) {
              finishReset("canceled", { reason: "reset_cooldown", ...resetRecovery.diagnostics(identifier) });
              setError(resetError.message);
              return;
            }
            const resetFailure = authFailure(resetError);
            finishReset("failed", { ...resetFailure, ...resetRecovery.diagnostics(identifier), ...authRequestDiagnostics(resetError), auth_stage: resetStage });
            setError(resetFailure.reason === "rate_limited"
              ? "Too many attempts. Wait a bit before requesting a new code."
              : "Clover couldn't confirm the reset request. Check for a code, or retry when the wait ends.");
          }
        } else {
          setError("For your security, choose a new password. Send a reset code to continue.");
        }
      } else if (failure.reason === "password_rejected_compromised") {
        setPassword("");
        setRepeat("");
        setError("Choose a different password that has not appeared in a data breach.");
      } else if (method === "password_reset" && stage === "prepare_password_reset" && failure.reason === "credentials") {
        setError("We couldn't start recovery. Check your details or try your usual sign-in method.");
      } else if (method === "password_reset" && stage !== "finalize_sign_in" && (failure.reason === "provider_unavailable" || failure.reason === "network")) {
        setError("Clover couldn't reach the secure sign-in service. Please try again.");
      } else if (stage === "send_email_code") {
        setError(step === "reset" ? "Clover couldn't send the reset code. Tap Send reset code to try again." : "Clover couldn't send the code. Tap Resend code to try again.");
      } else if (stage === "finalize_sign_in") {
        setError("Clover couldn't finish signing you in. Tap Finish signing in to try again.");
      } else if (step === "sign-in" && (failure.status === 422 || failure.reason === "method_unavailable")) {
        setError(method === "google"
          ? "Google sign-in couldn't continue. Try again or sign in with email."
          : "Sign-in couldn't continue. Check your details or try another sign-in method.");
      } else {
        const problem = e as { message?: string; errors?: { longMessage?: string; message?: string }[] } | null;
        setError(problem?.errors?.[0]?.longMessage ?? problem?.errors?.[0]?.message ?? problem?.message ?? "Unable to continue. Please try again.");
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const finishSignIn = async (setStage: (stage: AuthStage) => void) => {
    if (signIn.status === "complete") {
      setStep("finish-sign-in");
      setStage("finalize_sign_in");
      await check(signIn.finalize());
    } else if (needsSignInVerification(signIn.status) && signIn.supportedSecondFactors?.some(factor => factor.strategy === "email_code")) {
      setCode("");
      setStep("email-verification");
      setStage("send_email_code");
      await check(signIn.mfa.sendEmailCode());
    } else {
      setStep("extra-verification");
      setMessage(
        "Your account needs an additional security check to finish signing in.",
      );
    }
  };
  const submit = async (setStage: (stage: AuthStage) => void) => {
    await setRememberSession(remember);
    if (step === "sign-in") {
      beginAuthEntry("sign-in");
      setStage("password");
      await check(signIn.password({ emailAddress: email.trim(), password }));
      setPassword("");
      await finishSignIn(setStage);
    } else if (step === "finish-sign-in") {
      setStage("finalize_sign_in");
      await check(signIn.finalize());
    } else if (step === "email-verification") {
      setStage("verify_email_code");
      await check(signIn.mfa.verifyEmailCode({ code: code.trim() }));
      setCode("");
      await finishSignIn(setStage);
    } else if (step === "sign-up") {
      await check(
        signUp.password({
          emailAddress: email.trim(),
          password,
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          legalAccepted: terms,
        }),
      );
      setPassword("");
      setRepeat("");
      if (signUp.status === "complete") {
        beginAuthEntry("sign-up");
        await check(signUp.finalize());
      } else {
        throw new Error("Clover couldn't finish creating your account. Check your details or continue with Google or Apple.");
      }
    } else if (step === "reset") {
      await sendResetCode(email.trim(), setStage);
    } else if (step === "reset-code") {
      await check(
        signIn.resetPasswordEmailCode.verifyCode({ code: code.trim() }),
      );
      setCode("");
      setStep("new-password");
    } else if (step === "new-password") {
      setStage("submit_new_password");
      await check(
        signIn.resetPasswordEmailCode.submitPassword({
          password,
          signOutOfOtherSessions: true,
        }),
      );
      setPassword("");
      setRepeat("");
      await finishSignIn(setStage);
    }
  };
  const continueSocialAuth = (signupIncomplete: boolean, signInStatus?: string | null) => {
    if (needsSignInVerification(signInStatus)) {
      setStep("extra-verification");
      setMessage("Complete your account verification to continue.");
    } else if (signupIncomplete) {
      setStep("finish-sign-up");
      setMessage("");
    } else {
      throw new Error("Sign-in couldn't continue. Try again or sign in with email.");
    }
  };
  const confirmSocialTerms = () => step !== "sign-up" || terms ? Promise.resolve(true) : new Promise<boolean>(resolve => {
    Alert.alert("Create your Clover account", "To continue, agree to Clover's Terms of Service and Privacy Policy. You can read both links on this screen.", [
      { text: "Not now", style: "cancel", onPress: () => resolve(false) },
      { text: "I agree", onPress: () => { setTerms(true); resolve(true); } },
    ], { cancelable: false });
  });
  const openLegal = async (page: "terms-of-service" | "privacy-policy") => {
    try { await WebBrowser.openBrowserAsync(`https://clover.ph/${page}`); }
    catch { setError("Unable to open this page. Please try again."); }
  };
  const initial = step === "sign-in" || step === "sign-up";
  const passwordStep = initial || step === "new-password";
  const title = {
    "sign-in": "Welcome back",
    "sign-up": "Create your account",
    reset: "Forgot password?",
    "reset-code": "Check your email",
    "new-password": "Reset password",
    "finish-sign-up": "Finish creating your account",
    "extra-verification": "Verify your account",
    "email-verification": "Verify your account",
    "finish-sign-in": "Finish signing in",
  }[step];
  const valid = step === "finish-sign-in" || (
    step === "extra-verification"
      ? false
      : step === "reset-code" || step === "email-verification"
        ? code.trim().length > 0
        : step === "reset"
          ? email.includes("@")
          : Boolean(
              password &&
              (step === "new-password" || email.includes("@")) &&
              (step !== "new-password" || password === repeat) &&
              (step !== "sign-up" || (terms && firstName.trim() && lastName.trim())),
            ));
  // Authentication has already succeeded. Do not flash an empty sign-in or
  // sign-up card while the account's onboarding/landing decision loads.
  if (active) return (
    <Screen>
      <View style={{ flex: 1, minHeight: 240, justifyContent: "center", gap: 16 }}>
        {session.error ? <>
          <Notice>{session.error}</Notice>
          {error ? <Notice>{error}</Notice> : null}
          <Button title="Try again" disabled={busy} onPress={session.refresh} />
          <Button title="Sign out" secondary disabled={busy} onPress={() => {
            setBusy(true);
            void session.signOut().catch(() => setError("Unable to sign out. Please try again.")).finally(() => setBusy(false));
          }} />
        </> : <ActivityIndicator color={colors.teal} accessibilityLabel="Opening Clover" />}
      </View>
    </Screen>
  );
  return (
    <View style={{ flex: 1 }}>
    <Screen>
      <View style={{ paddingVertical: 8, maxWidth: 520, width: "100%", alignSelf: "center" }}>
        {welcomeAllowed && <Pressable accessibilityRole="button" accessibilityLabel="Back to tutorial" onPress={() => router.back()} style={{ minHeight: 44, alignSelf: "flex-start", justifyContent: "center", marginBottom: 8 }}>
          <Icon name="arrow-back" size={24} color={colors.teal} />
        </Pressable>}
        <Card style={{ borderRadius: 24 }}>
          <Image
            source={require("../assets/welcome-clover.png")}
            accessibilityLabel="Clover"
            style={{ width: 64, height: 64, alignSelf: "center" }}
            resizeMode="contain"
          />
          <Heading>{title}</Heading>
          {!active ? <>
          {initial || step === "reset" ? (
            <Field
              label="Email address"
              placeholder={step === "sign-in" ? "alex@example.com" : undefined}
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              autoComplete="email"
              editable={!busy}
            />
          ) : null}
          {step === "sign-up" ? (
            <>
              <Field label="First name" value={firstName} onChangeText={setFirstName} autoComplete="given-name" autoCapitalize="words" editable={!busy} />
              <Field label="Last name" value={lastName} onChangeText={setLastName} autoComplete="family-name" autoCapitalize="words" editable={!busy} />
              <View nativeID="clerk-captcha" />
            </>
          ) : null}
          {passwordStep ? (
            <>
              <Field
                label={step === "new-password" ? "New password" : "Password"}
                placeholder={step === "sign-in" ? "********" : undefined}
                value={password}
                onChangeText={setPassword}
                secureTextEntry={!visible}
                trailing={<Pressable accessibilityRole="button" accessibilityLabel={visible ? "Hide password" : "Show password"}
                  accessibilityState={{ checked: visible }} disabled={busy} onPress={() => setVisible(v => !v)}
                  style={{ width: 44, minHeight: 48, alignItems: "center", justifyContent: "center" }}>
                  <Icon name={visible ? "eye-off-outline" : "eye-outline"} size={22} color={colors.muted} />
                </Pressable>}
                autoCapitalize="none"
                autoComplete={
                  step === "sign-in" ? "current-password" : "new-password"
                }
                editable={!busy}
              />
              {step === "new-password" ? (
                <Field
                  label="Confirm password"
                  value={repeat}
                  onChangeText={setRepeat}
                  secureTextEntry={!visible}
                trailing={<Pressable accessibilityRole="button" accessibilityLabel={visible ? "Hide password" : "Show password"}
                  accessibilityState={{ checked: visible }} disabled={busy} onPress={() => setVisible(v => !v)}
                  style={{ width: 44, minHeight: 48, alignItems: "center", justifyContent: "center" }}>
                  <Icon name={visible ? "eye-off-outline" : "eye-outline"} size={22} color={colors.muted} />
                </Pressable>}
                  autoCapitalize="none"
                  autoComplete="new-password"
                  editable={!busy}
                />
              ) : null}
            </>
          ) : null}
          {step === "reset-code" || step === "email-verification" ? (
            <>
              <Body>Enter the code from your email ({email}).</Body>
              <Field
                label="Verification code"
                value={code}
                onChangeText={setCode}
                autoComplete="one-time-code"
                keyboardType="number-pad"
                editable={!busy}
              />
              <Button
                title={step === "reset-code" && resetWait > 0 ? `Resend code in ${resetWait}s` : "Resend code"}
                secondary
                disabled={busy || (step === "reset-code" && resetWait > 0)}
                onPress={() =>
                  void run(async setStage => {
                    if (step === "email-verification") {
                      setStage("send_email_code");
                      await check(signIn.mfa.sendEmailCode());
                    } else await sendResetCode(email.trim(), setStage);
                  })
                }
              />
            </>
          ) : null}
          {step === "sign-in" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Forgot password?"
              style={{ alignSelf: "flex-end", minHeight: 44, justifyContent: "center" }}
              disabled={busy}
              onPress={() => {
                        setStep(resetRecovery.canVerify(email, signIn.id) ? "reset-code" : "reset");
                setPassword("");
                setError("");
              }}
            ><Text style={{ color: colors.teal, fontFamily: "Poppins-Medium", fontSize: 14 }}>Forgot password?</Text></Pressable>
          ) : null}
          {initial && Platform.OS !== "web" ? (
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
            >
              <Switch
                accessibilityLabel="Stay signed in"
                value={remember}
                onValueChange={setRemember}
                disabled={busy}
              />
              <View style={{ flex: 1 }}><Body>Stay signed in</Body></View>
            </View>
          ) : null}
          {step === "sign-up" ? (
            <>
              <View
                style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
              >
                <Switch
                  accessibilityLabel="Agree to terms and privacy policy"
                  value={terms}
                  onValueChange={setTerms}
                  disabled={busy}
                />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.ink, fontSize: 14, lineHeight: 22 }}>
                    I agree to the <Text accessibilityRole="link" style={{ color: colors.teal, textDecorationLine: "underline" }} onPress={() => void openLegal("terms-of-service")}>Terms of Service</Text> and <Text accessibilityRole="link" style={{ color: colors.teal, textDecorationLine: "underline" }} onPress={() => void openLegal("privacy-policy")}>Privacy Policy</Text>.
                  </Text>
                </View>
              </View>
            </>
          ) : null}
          {step !== "extra-verification" && step !== "finish-sign-up" ? (
            <Button
              fullWidth
              title={
                busy
                  ? "Please wait…"
                  : step === "sign-in"
                    ? "Sign In"
                    : step === "sign-up"
                      ? "Create account"
                      : step === "finish-sign-in"
                        ? "Finish signing in"
                        : step === "reset" ? (resetWait > 0 ? `Send reset code in ${resetWait}s` : "Send reset code")
                        : step === "new-password" ? "Save new password"
                          : "Continue"
              }
              disabled={busy || !valid || (step === "reset" && resetWait > 0)}
              onPress={() => void run(submit)}
            />
          ) : (
            <AuthVerification signup={step === "finish-sign-up"} />
          )}
          {initial ? (
            <>
              {Platform.OS === "ios" ? <Button title="Sign in with Apple" fullWidth secondary leading={<Ionicons name="logo-apple" size={20} color={colors.ink} />} disabled={busy} onPress={() => void run(async () => {
                if (!(await confirmSocialTerms())) throw { code: "ERR_REQUEST_CANCELED" };
                await setRememberSession(remember);
                const result = await startAppleAuthenticationFlow();
                if (result.createdSessionId && result.setActive) await result.setActive({ session: result.createdSessionId });
                else continueSocialAuth(result.signUp?.status === "missing_requirements", result.signIn?.status);
              }, "apple")} /> : null}
              {(["google"] as const).map((provider) => (
                <Button
                  key={provider}
                  title="Continue with Google"
                  fullWidth
                  leading={<GoogleIcon />}
                  secondary
                  disabled={busy}
                  onPress={() =>
                    void run(async () => {
                      if (!(await confirmSocialTerms())) throw { code: "ERR_REQUEST_CANCELED" };
                      await setRememberSession(remember);
                      const result = await startSSOFlow({
                        strategy: `oauth_${provider}`,
                      });
                      if (result.authSessionResult?.type === "cancel" || result.authSessionResult?.type === "dismiss")
                        throw { code: "ERR_REQUEST_CANCELED" };
                      if (result.createdSessionId || result.signIn?.existingSession) return;
                      continueSocialAuth(result.signUp?.status === "missing_requirements", result.signIn?.status);
                    }, "google", "google_oauth")
                  }
                />
              ))}
              <Pressable accessibilityRole="link" disabled={busy} onPress={() => {
                beginAuthEntry(step === "sign-in" ? "sign-up" : "sign-in");
                setStep(step === "sign-in" ? "sign-up" : "sign-in");
                setPassword(""); setRepeat(""); setCode(""); setError("");
              }} style={{ minHeight: 44, justifyContent: "center", alignItems: "center" }}>
                <Text style={{ color: "#0967C8", fontSize: 14, fontFamily: "Poppins-Medium" }}>{step === "sign-in" ? "Create an account" : "Already have an account? Sign in"}</Text>
              </Pressable>
            </>
          ) : (
            <Button
              title="Back to sign in"
              secondary
              disabled={busy}
              onPress={() => {
                        setStep("sign-in");
                setCode("");
                setPassword("");
                setRepeat("");
                setError("");
              }}
            />
          )}
          </> : null}
          {error ? <Notice>{error}</Notice> : null}
          {message ? <Body>{message}</Body> : null}
        </Card>
        <AppVersion />
      </View>
    </Screen>
    </View>
  );
}
