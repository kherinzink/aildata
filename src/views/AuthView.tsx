import React, { useState, useEffect } from 'react';
import { StyleSheet, Text, View, TextInput, TouchableOpacity, ActivityIndicator, ScrollView } from 'react-native';
import {
  loginUser,
  getSetupStatus,
  validateInvite,
  activateAccount,
  verifyTotpLogin,
  verifyBackupCodeLogin,
  signInWithPasskey,
  signInWithGoogle,
} from '../services/dataService';
import { isWebAuthnSupported } from '../services/authClient';
import { THEME } from '../theme/colors';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

interface AuthViewProps {
  onLoginSuccess: () => void;
}

export function AuthView({ onLoginSuccess }: AuthViewProps) {
  const { theme, isDark, toggleTheme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const [googleEnabled, setGoogleEnabled] = useState<boolean>(false);
  const [checkingSetup, setCheckingSetup] = useState<boolean>(true);

  // Invite Flow State
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState<string | null>(null);
  const [inviteName, setInviteName] = useState<string>('');
  const [inviteRole, setInviteRole] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  // Two-Factor Challenge State
  const [requiresTwoFactor, setRequiresTwoFactor] = useState<boolean>(false);
  const [useBackupCode, setUseBackupCode] = useState<boolean>(false);
  const [twoFactorCode, setTwoFactorCode] = useState<string>('');

  // Form Fields
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [altLoading, setAltLoading] = useState<'passkey' | 'google' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const webAuthnAvailable = isWebAuthnSupported();

  useEffect(() => {
    let isMounted = true;

    let tokenFromUrl: string | null = null;
    let oauthErrorMessage: string | null = null;

    if (typeof window !== 'undefined' && window.location) {
      if (window.location.hash.includes('invite=')) {
        const hashParams = new URLSearchParams(window.location.hash.split('?')[1] || window.location.hash.substring(1));
        tokenFromUrl = hashParams.get('invite');
      }
      const searchParams = new URLSearchParams(window.location.search);
      if (!tokenFromUrl) {
        tokenFromUrl = searchParams.get('invite');
      }
      const authError = searchParams.get('authError') || searchParams.get('error');
      if (authError) {
        oauthErrorMessage =
          authError === 'oauth_denied' || authError === 'signup_disabled' || authError === 'unable_to_create_user'
            ? 'Google sign-in is restricted to invited Aildata team members. Ask an administrator to invite your Google email address first.'
            : `Sign-in could not be completed (${authError}).`;
      }
      if ((tokenFromUrl || authError) && window.history?.replaceState) {
        window.history.replaceState(null, '', window.location.pathname);
      }
    }

    if (oauthErrorMessage) {
      setError(oauthErrorMessage);
    }

    if (tokenFromUrl) {
      setInviteToken(tokenFromUrl);
      Promise.all([validateInvite(tokenFromUrl), getSetupStatus()])
        .then(([inviteRes, setupRes]) => {
          if (!isMounted) return;
          setGoogleEnabled(setupRes.googleEnabled);
          if (inviteRes.valid && inviteRes.email) {
            setInviteEmail(inviteRes.email);
            setInviteName(inviteRes.name && inviteRes.name !== inviteRes.email ? inviteRes.name : '');
            setInviteRole(inviteRes.role || 'viewer');
          } else {
            setInviteError(inviteRes.error || 'Invitation link is invalid or expired.');
          }
          setCheckingSetup(false);
        })
        .catch(() => {
          if (isMounted) {
            setInviteError('Failed to validate invitation link.');
            setCheckingSetup(false);
          }
        });
      return () => { isMounted = false; };
    }

    getSetupStatus()
      .then(res => {
        if (isMounted) {
          setGoogleEnabled(res.googleEnabled);
          setCheckingSetup(false);
        }
      })
      .catch(() => {
        if (isMounted) setCheckingSetup(false);
      });

    return () => { isMounted = false; };
  }, []);

  const handleActivateSubmit = async () => {
    setError(null);
    if (!password || !confirmPassword) {
      setError('Please choose and confirm your password.');
      return;
    }

    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    if (!inviteToken) return;

    setLoading(true);
    try {
      await activateAccount(inviteToken, password, inviteName.trim() || undefined);
      if (typeof window !== 'undefined' && window.history) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
      onLoginSuccess();
    } catch (err: any) {
      setError(err.message || 'Activation failed');
    } finally {
      setLoading(false);
    }
  };

  const handleStandardSubmit = async () => {
    setError(null);
    if (!email || !password) {
      setError('Please enter both email and password.');
      return;
    }

    setLoading(true);
    try {
      const result = await loginUser(email, password);
      if (result.twoFactorRedirect) {
        setRequiresTwoFactor(true);
        setTwoFactorCode('');
        setUseBackupCode(false);
      } else {
        onLoginSuccess();
      }
    } catch (err: any) {
      setError(err.message || 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const handleTwoFactorSubmit = async () => {
    setError(null);
    if (!twoFactorCode.trim()) {
      setError(useBackupCode ? 'Please enter a recovery backup code.' : 'Please enter the 6-digit code from your authenticator app.');
      return;
    }

    setLoading(true);
    try {
      if (useBackupCode) {
        await verifyBackupCodeLogin(twoFactorCode, true);
      } else {
        await verifyTotpLogin(twoFactorCode, true);
      }
      onLoginSuccess();
    } catch (err: any) {
      setError(err.message || 'Verification failed');
    } finally {
      setLoading(false);
    }
  };

  const handlePasskeySignIn = async () => {
    setError(null);
    setAltLoading('passkey');
    try {
      await signInWithPasskey();
      onLoginSuccess();
    } catch (err: any) {
      setError(err.message || 'Passkey sign-in failed');
    } finally {
      setAltLoading(null);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setAltLoading('google');
    try {
      await signInWithGoogle();
    } catch (err: any) {
      setError(err.message || 'Google sign-in failed');
      setAltLoading(null);
    }
  };

  if (checkingSetup) {
    return (
      <View style={styles.container}>
        <ActivityIndicator size="large" color={theme.primaryText} />
      </View>
    );
  }

  const renderThemeToggle = () => (
    <View style={styles.themeToggleRow}>
      <TouchableOpacity
        style={styles.themeToggleBtn}
        onPress={toggleTheme}
        accessibilityRole="button"
        accessibilityLabel={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
      >
        <Text style={styles.themeToggleBtnText}>{isDark ? '☀️ Light Mode' : '🌙 Dark Mode'}</Text>
      </TouchableOpacity>
    </View>
  );

  // 1. Invite Error View
  if (inviteToken && inviteError) {
    return (
      <View style={styles.container}>
        <View style={styles.card}>
          {renderThemeToggle()}
          <Text style={styles.title}>Aildata Security Portal</Text>
          <Text style={styles.subtitle}>Invitation Link Expired or Invalid</Text>
          <Text style={styles.errorText}>{inviteError}</Text>
          <TouchableOpacity
            style={styles.button}
            onPress={() => {
              setInviteToken(null);
              setInviteError(null);
              if (typeof window !== 'undefined' && window.history) {
                window.history.replaceState({}, document.title, window.location.pathname);
              }
            }}
          >
            <Text style={styles.buttonText}>Go to Sign In</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // 2. Invite Activation View
  if (inviteToken && inviteEmail) {
    return (
      <ScrollView contentContainerStyle={styles.scrollContainer}>
        <View style={styles.card}>
          {renderThemeToggle()}
          <Text style={styles.title}>Aildata Account Activation</Text>
          <Text style={styles.subtitle}>
            Welcome! You have been invited to join Aildata. Create a password to activate your account{googleEnabled ? ', or sign in with your invited Google account.' : '.'}
          </Text>

          <View style={styles.inviteBadge}>
            <Text style={styles.inviteBadgeText}>
              Account: <Text style={{ fontWeight: '700' }}>{inviteEmail}</Text> • Role:{' '}
              <Text style={{ fontWeight: '700' }}>{(inviteRole || 'viewer').replace(/_/g, ' ').toUpperCase()}</Text>
            </Text>
          </View>

          {error && <Text style={styles.errorText}>{error}</Text>}

          <Text style={styles.label}>Your Display Name (Friendly Name)</Text>
          <TextInput
            style={styles.input}
            placeholder="e.g., Jane D. (shown in rosters & notes)"
            placeholderTextColor={theme.placeholder}
            value={inviteName}
            onChangeText={setInviteName}
            maxLength={80}
          />

          <Text style={styles.label}>Choose Your Password</Text>
          <TextInput
            style={styles.input}
            placeholder="Minimum 8 characters"
            placeholderTextColor={theme.placeholder}
            secureTextEntry
            value={password}
            onChangeText={setPassword}
          />

          <Text style={styles.label}>Confirm Password</Text>
          <TextInput
            style={styles.input}
            placeholder="Repeat your password"
            placeholderTextColor={theme.placeholder}
            secureTextEntry
            value={confirmPassword}
            onChangeText={setConfirmPassword}
          />

          <TouchableOpacity style={styles.button} onPress={handleActivateSubmit} disabled={loading || altLoading !== null}>
            {loading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.buttonText}>Activate Account & Sign In</Text>
            )}
          </TouchableOpacity>

          {googleEnabled && (
            <>
              <View style={styles.dividerRow}>
                <View style={styles.dividerLine} />
                <Text style={styles.dividerText}>OR</Text>
                <View style={styles.dividerLine} />
              </View>
              <TouchableOpacity
                style={styles.secondaryButton}
                onPress={handleGoogleSignIn}
                disabled={loading || altLoading !== null}
              >
                {altLoading === 'google' ? (
                  <ActivityIndicator color={theme.primaryText} />
                ) : (
                  <Text style={styles.secondaryButtonText}>Sign in with Google ({inviteEmail})</Text>
                )}
              </TouchableOpacity>
            </>
          )}
        </View>
      </ScrollView>
    );
  }

  // 3. Two-Factor Authentication Challenge View
  if (requiresTwoFactor) {
    return (
      <ScrollView contentContainerStyle={styles.scrollContainer}>
        <View style={styles.card}>
          {renderThemeToggle()}
          <Text style={styles.title}>Two-Factor Verification</Text>
          <Text style={styles.subtitle}>
            {useBackupCode
              ? 'Enter one of your single-use recovery backup codes to sign in.'
              : 'Enter the 6-digit verification code from your authenticator app.'}
          </Text>

          {error && <Text style={styles.errorText}>{error}</Text>}

          <Text style={styles.label}>{useBackupCode ? 'Recovery Backup Code' : 'Authenticator Code'}</Text>
          <TextInput
            style={[styles.input, styles.codeInput]}
            placeholder={useBackupCode ? 'xxxxx-xxxxx' : '000000'}
            placeholderTextColor={theme.placeholder}
            autoCapitalize="none"
            keyboardType={useBackupCode ? 'default' : 'number-pad'}
            value={twoFactorCode}
            onChangeText={setTwoFactorCode}
            onSubmitEditing={handleTwoFactorSubmit}
          />

          <TouchableOpacity style={styles.button} onPress={handleTwoFactorSubmit} disabled={loading}>
            {loading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.buttonText}>Verify & Sign In</Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.linkButton}
            onPress={() => {
              setUseBackupCode(!useBackupCode);
              setTwoFactorCode('');
              setError(null);
            }}
          >
            <Text style={styles.linkButtonText}>
              {useBackupCode ? 'Use 6-digit authenticator code instead' : 'Lost your device? Use a backup code'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.linkButton}
            onPress={() => {
              setRequiresTwoFactor(false);
              setTwoFactorCode('');
              setError(null);
            }}
          >
            <Text style={styles.mutedLinkText}>← Back to Sign In</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    );
  }

  // 4. Standard Login View
  return (
    <ScrollView contentContainerStyle={styles.scrollContainer}>
      <View style={styles.card}>
        {renderThemeToggle()}
        <Text style={styles.title}>Aildata Security Portal</Text>
        <Text style={styles.subtitle}>
          Sign in to access your secure workspace
        </Text>

        {error && <Text style={styles.errorText}>{error}</Text>}

        <Text style={styles.label}>Email Address</Text>
        <TextInput
          style={styles.input}
          placeholder="e.g. admin@aildata.org"
          placeholderTextColor={theme.placeholder}
          autoCapitalize="none"
          keyboardType="email-address"
          value={email}
          onChangeText={setEmail}
        />

        <Text style={styles.label}>Password</Text>
        <TextInput
          style={styles.input}
          placeholder="••••••••••••"
          placeholderTextColor={theme.placeholder}
          secureTextEntry
          value={password}
          onChangeText={setPassword}
          onSubmitEditing={handleStandardSubmit}
        />

        <TouchableOpacity
          style={styles.button}
          onPress={handleStandardSubmit}
          disabled={loading || altLoading !== null}
        >
          {loading ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.buttonText}>Sign In</Text>
          )}
        </TouchableOpacity>

        {(webAuthnAvailable || googleEnabled) && (
          <>
            <View style={styles.dividerRow}>
              <View style={styles.dividerLine} />
              <Text style={styles.dividerText}>OR CONTINUE WITH</Text>
              <View style={styles.dividerLine} />
            </View>

            {webAuthnAvailable && (
              <TouchableOpacity
                style={styles.secondaryButton}
                onPress={handlePasskeySignIn}
                disabled={loading || altLoading !== null}
              >
                {altLoading === 'passkey' ? (
                  <ActivityIndicator color={theme.primaryText} />
                ) : (
                  <Text style={styles.secondaryButtonText}>🔑 Sign in with Passkey</Text>
                )}
              </TouchableOpacity>
            )}

            {googleEnabled && (
              <TouchableOpacity
                style={[styles.secondaryButton, { marginTop: 10 }]}
                onPress={handleGoogleSignIn}
                disabled={loading || altLoading !== null}
              >
                {altLoading === 'google' ? (
                  <ActivityIndicator color={theme.primaryText} />
                ) : (
                  <Text style={styles.secondaryButtonText}>🌐 Sign in with Google</Text>
                )}
              </TouchableOpacity>
            )}
          </>
        )}
      </View>
    </ScrollView>
  );
}

const baseStyles = StyleSheet.create({
  themeToggleRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginBottom: 8,
  },
  themeToggleBtn: {
    backgroundColor: THEME.accentTint,
    borderWidth: 1,
    borderColor: THEME.accentBorder,
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  themeToggleBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: THEME.primary,
  },
  container: {
    flex: 1,
    backgroundColor: THEME.canvas,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  scrollContainer: {
    flexGrow: 1,
    backgroundColor: THEME.canvas,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 440,
    backgroundColor: THEME.surface,
    borderRadius: 12,
    borderTopWidth: 5,
    borderTopColor: THEME.primary,
    borderWidth: 1,
    borderColor: THEME.border,
    padding: 30,
    shadowColor: THEME.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 12,
    elevation: 5,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    color: THEME.primary,
    marginBottom: 6,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 14,
    color: '#64748b',
    marginBottom: 20,
    textAlign: 'center',
    lineHeight: 20,
  },
  inviteBadge: {
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#bbf7d0',
    borderRadius: 8,
    padding: 12,
    marginBottom: 16,
  },
  inviteBadgeText: {
    color: '#166534',
    fontSize: 13,
    textAlign: 'center',
  },
  setupBanner: {
    backgroundColor: THEME.accentTint,
    borderWidth: 1,
    borderColor: THEME.accent,
    borderRadius: 8,
    padding: 12,
    marginBottom: 16,
  },
  setupBannerText: {
    color: THEME.primary,
    fontSize: 12,
    fontWeight: '500',
    lineHeight: 18,
  },
  errorText: {
    backgroundColor: '#fee2e2',
    color: '#991b1b',
    padding: 10,
    borderRadius: 6,
    fontSize: 13,
    marginBottom: 16,
    textAlign: 'center',
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: '#334155',
    marginBottom: 6,
  },
  input: {
    backgroundColor: THEME.surfaceSubtle,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: THEME.textPrimary,
    marginBottom: 16,
  },
  codeInput: {
    textAlign: 'center',
    letterSpacing: 4,
    fontSize: 20,
    fontWeight: '700',
  },
  button: {
    backgroundColor: THEME.primary,
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 8,
  },
  buttonText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '600',
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: 18,
    gap: 10,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: '#e2e8f0',
  },
  dividerText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#94a3b8',
    letterSpacing: 0.5,
  },
  secondaryButton: {
    backgroundColor: THEME.accentTint,
    borderWidth: 1,
    borderColor: THEME.accent,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
  },
  secondaryButtonText: {
    color: THEME.primary,
    fontSize: 14,
    fontWeight: '600',
  },
  linkButton: {
    marginTop: 14,
    alignItems: 'center',
  },
  linkButtonText: {
    color: THEME.primary,
    fontSize: 13,
    fontWeight: '600',
  },
  mutedLinkText: {
    color: '#64748b',
    fontSize: 13,
    fontWeight: '500',
  },
});
