import React, { useEffect, useState } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { authClient, isWebAuthnSupported } from '../services/authClient';
import { AuthUser, updateMyDisplayName } from '../services/dataService';
import { QrCodeSvg } from './QrCodeSvg';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

interface AccountSecurityModalProps {
  visible: boolean;
  user: AuthUser | null;
  onClose: () => void;
  onSecurityChanged: () => void;
  mandatoryEnrollment?: boolean;
  onSignOut?: () => void;
}

interface PasskeyItem {
  id: string;
  name?: string | null;
  deviceType?: string;
  createdAt?: string | Date;
}

interface SessionItem {
  id: string;
  token?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  createdAt?: string | Date;
  expiresAt?: string | Date;
}

function extractSecretFromTotpUri(uri: string): string {
  try {
    const parsed = new URL(uri);
    return parsed.searchParams.get('secret') || '';
  } catch {
    const match = uri.match(/secret=([^&]+)/i);
    return match ? decodeURIComponent(match[1]) : '';
  }
}

export function AccountSecurityModal({
  visible,
  user,
  onClose,
  onSecurityChanged,
  mandatoryEnrollment = false,
  onSignOut,
}: AccountSecurityModalProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Profile Display Name State
  const [displayNameDraft, setDisplayNameDraft] = useState<string>(user?.name || '');
  const [savingName, setSavingName] = useState<boolean>(false);

  // TOTP 2FA State
  const [twoFactorEnabled, setTwoFactorEnabled] = useState<boolean>(Boolean(user?.twoFactorEnabled));
  const [totpPassword, setTotpPassword] = useState('');
  const [setupUri, setSetupUri] = useState<string | null>(null);
  const [setupBackupCodes, setSetupBackupCodes] = useState<string[]>([]);
  const [verifyCode, setVerifyCode] = useState('');
  const [totpBusy, setTotpBusy] = useState(false);

  // Passkey State
  const [passkeys, setPasskeys] = useState<PasskeyItem[]>([]);
  const [newPasskeyName, setNewPasskeyName] = useState('');
  const [passkeyBusy, setPasskeyBusy] = useState(false);

  // Active Sessions State
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [sessionsBusy, setSessionsBusy] = useState(false);

  const webAuthnAvailable = isWebAuthnSupported();

  const loadSecurityData = async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const [pkRes, sessRes] = await Promise.all([
        authClient.passkey.listUserPasskeys().catch(() => ({ data: [], error: null })),
        authClient.listSessions().catch(() => ({ data: [], error: null })),
      ]);

      if (Array.isArray(pkRes?.data)) {
        setPasskeys(pkRes.data as PasskeyItem[]);
      }
      if (Array.isArray(sessRes?.data)) {
        setSessions(sessRes.data as SessionItem[]);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to load account security details.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (visible) {
      setTwoFactorEnabled(Boolean(user?.twoFactorEnabled));
      setDisplayNameDraft(user?.name || '');
      setStatusMessage(null);
      setErrorMessage(null);
      setSetupUri(null);
      setSetupBackupCodes([]);
      setTotpPassword('');
      setVerifyCode('');
      loadSecurityData();
    }
  }, [visible, user?.twoFactorEnabled, user?.name]);

  const handleSaveDisplayName = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    const trimmed = displayNameDraft.trim();
    if (!trimmed) {
      setErrorMessage('Display name cannot be empty.');
      return;
    }
    setSavingName(true);
    try {
      const res = await updateMyDisplayName(trimmed);
      setDisplayNameDraft(res.user?.name || trimmed);
      const syncNote =
        res.syncedActiveMatches > 0
          ? ` Updated ${res.syncedActiveMatches} matched penpal${res.syncedActiveMatches === 1 ? '' : 's'}.`
          : '';
      setStatusMessage(`Display name updated to "${res.user?.name || trimmed}".${syncNote}`);
      onSecurityChanged();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to update display name.');
    } finally {
      setSavingName(false);
    }
  };

  const copyToClipboard = async (text: string, label: string) => {
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(text);
        setStatusMessage(`Copied ${label} to clipboard.`);
      } catch {
        setErrorMessage(`Could not copy ${label} automatically. Please copy it manually.`);
      }
    }
  };

  const handleStartEnable2FA = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    if (!totpPassword) {
      setErrorMessage('Enter your current password to enable Two-Factor Authentication.');
      return;
    }

    setTotpBusy(true);
    try {
      const res = await authClient.twoFactor.enable({ password: totpPassword });
      if (res.error) {
        throw new Error(res.error.message || 'Could not initiate 2FA enrollment.');
      }
      const data = res.data as { totpURI?: string; backupCodes?: string[] } | null;
      if (!data?.totpURI) {
        throw new Error('Server did not return a TOTP enrollment secret.');
      }
      setSetupUri(data.totpURI);
      setSetupBackupCodes(Array.isArray(data.backupCodes) ? data.backupCodes : []);
      setTotpPassword('');
      setStatusMessage('Add this setup key to your authenticator app, save your backup codes, then enter the 6-digit code below to confirm.');
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to enable 2FA.');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleConfirmEnable2FA = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    if (!verifyCode.trim()) {
      setErrorMessage('Enter the 6-digit code generated by your authenticator app.');
      return;
    }

    setTotpBusy(true);
    try {
      const res = await authClient.twoFactor.verifyTotp({ code: verifyCode.trim() });
      if (res.error) {
        throw new Error(res.error.message || 'Invalid verification code.');
      }
      setTwoFactorEnabled(true);
      setSetupUri(null);
      setVerifyCode('');
      setStatusMessage('Two-Factor Authentication (TOTP) is now active on your account.');
      onSecurityChanged();
    } catch (err: any) {
      setErrorMessage(err.message || 'Verification failed.');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleDisable2FA = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    if (!totpPassword) {
      setErrorMessage('Enter your current password to disable Two-Factor Authentication.');
      return;
    }

    setTotpBusy(true);
    try {
      const res = await authClient.twoFactor.disable({ password: totpPassword });
      if (res.error) {
        throw new Error(res.error.message || 'Failed to disable 2FA.');
      }
      setTwoFactorEnabled(false);
      setTotpPassword('');
      setSetupUri(null);
      setSetupBackupCodes([]);
      setStatusMessage('Two-Factor Authentication has been disabled.');
      onSecurityChanged();
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to disable 2FA.');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleAddPasskey = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setPasskeyBusy(true);
    try {
      const label = newPasskeyName.trim() || `${Platform.OS === 'web' ? 'Browser' : 'Device'} Passkey`;
      const res = await authClient.passkey.addPasskey({ name: label });
      if (res?.error) {
        throw new Error(res.error.message || 'Passkey registration failed or was cancelled.');
      }
      setNewPasskeyName('');
      setStatusMessage(`Registered passkey "${label}".`);
      await loadSecurityData();
      onSecurityChanged();
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to add passkey.');
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleDeletePasskey = async (id: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setPasskeyBusy(true);
    try {
      const res = await authClient.passkey.deletePasskey({ id });
      if (res?.error) {
        throw new Error(res.error.message || 'Could not remove passkey.');
      }
      setStatusMessage('Passkey removed.');
      await loadSecurityData();
      onSecurityChanged();
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to remove passkey.');
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleRevokeOtherSessions = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setSessionsBusy(true);
    try {
      const res = await authClient.revokeOtherSessions();
      if (res?.error) {
        throw new Error(res.error.message || 'Failed to sign out other devices.');
      }
      setStatusMessage('Signed out all other active devices.');
      await loadSecurityData();
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to revoke other sessions.');
    } finally {
      setSessionsBusy(false);
    }
  };

  const totpSecret = setupUri ? extractSecretFromTotpUri(setupUri) : '';

  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent
      onRequestClose={mandatoryEnrollment ? () => {} : onClose}
    >
      <View style={styles.overlay}>
        <View style={styles.modalCard}>
          <View style={styles.modalHeader}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.modalTitle}>
                {mandatoryEnrollment ? '🛡️ MFA Enrollment Required' : '👤 Account & Security'}
              </Text>
              <Text style={styles.modalSubtitle}>
                {user?.name && user.name !== user.email ? `${user.name} (${user.email})` : user?.email} • {(user?.role || 'viewer').replace(/_/g, ' ').toUpperCase()}
              </Text>
            </View>
            {mandatoryEnrollment ? (
              onSignOut ? (
                <TouchableOpacity style={styles.signOutGateBtn} onPress={onSignOut}>
                  <Text style={styles.signOutGateBtnText}>Sign Out</Text>
                </TouchableOpacity>
              ) : null
            ) : (
              <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
                <Text style={styles.closeBtnText}>✕</Text>
              </TouchableOpacity>
            )}
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {mandatoryEnrollment && (
              <View style={styles.mandatoryBanner}>
                <Text style={styles.mandatoryBannerTitle}>Multi-Factor Authentication Required</Text>
                <Text style={styles.mandatoryBannerText}>
                  All Aildata accounts require MFA before accessing records. Enroll an Authenticator App (2FA / TOTP) or register a Passkey below to unlock your workspace.
                </Text>
              </View>
            )}
            {statusMessage && (
              <View style={styles.successBox}>
                <Text style={styles.successText}>{statusMessage}</Text>
              </View>
            )}
            {errorMessage && (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{errorMessage}</Text>
              </View>
            )}

            {loading ? (
              <ActivityIndicator size="large" color={theme.primaryText} style={{ marginVertical: 24 }} />
            ) : (
              <>
                {/* 0. Profile & Friendly Display Name (available once MFA is enrolled) */}
                {!mandatoryEnrollment && (
                  <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                      <Text style={styles.sectionTitle}>👤 Profile Display Name</Text>
                    </View>
                    <Text style={styles.helperText}>
                      Choose a friendly name shown in the header, team lists, and outreach notes.
                      {user?.role !== 'viewer'
                        ? ' Updating your display name also updates your name on any matched penpals.'
                        : ''}
                    </Text>
                    <View style={styles.addRow}>
                      <TextInput
                        style={[styles.input, { flex: 1, marginBottom: 0 }]}
                        placeholder="e.g., Jane D."
                        placeholderTextColor={theme.placeholder}
                        value={displayNameDraft}
                        onChangeText={setDisplayNameDraft}
                        maxLength={80}
                      />
                      <TouchableOpacity
                        style={[
                          styles.secondaryActionBtn,
                          (savingName || !displayNameDraft.trim() || displayNameDraft.trim() === (user?.name || '').trim()) && { opacity: 0.5 },
                        ]}
                        onPress={handleSaveDisplayName}
                        disabled={
                          savingName ||
                          !displayNameDraft.trim() ||
                          displayNameDraft.trim() === (user?.name || '').trim()
                        }
                      >
                        {savingName ? (
                          <ActivityIndicator color="#fff" size="small" />
                        ) : (
                          <Text style={styles.secondaryActionBtnText}>Save Name</Text>
                        )}
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

                {/* 1. Passkeys (WebAuthn) Section — Fastest 1-Click Option (No Phone / No Copy-Paste) */}
                <View style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <Text style={styles.sectionTitle}>Option 1: Passkey (Fastest — 1 Click)</Text>
                    <View style={[styles.pill, passkeys.length > 0 ? styles.pillBlue : styles.pillSlate]}>
                      <Text style={[styles.pillText, passkeys.length > 0 ? styles.pillBlueText : styles.pillSlateText]}>
                        {passkeys.length} REGISTERED
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.helperText}>
                    Works right on your laptop or phone (Touch ID, Face ID, Windows Hello, password manager, or YubiKey) — no authenticator app or copy-pasting required.
                  </Text>

                  {passkeys.map(pk => (
                    <View key={pk.id} style={styles.listRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.listRowTitle}>🔑 {pk.name || 'Unnamed Passkey'}</Text>
                        <Text style={styles.listRowMeta}>
                          {pk.deviceType || 'Passkey'}
                          {pk.createdAt ? ` • Added ${new Date(pk.createdAt).toLocaleDateString()}` : ''}
                        </Text>
                      </View>
                      <TouchableOpacity
                        style={styles.smallDangerBtn}
                        onPress={() => handleDeletePasskey(pk.id)}
                        disabled={passkeyBusy}
                      >
                        <Text style={styles.smallDangerBtnText}>Remove</Text>
                      </TouchableOpacity>
                    </View>
                  ))}

                  {webAuthnAvailable ? (
                    <View style={styles.addRow}>
                      <TextInput
                        style={[styles.input, { flex: 1, marginBottom: 0 }]}
                        placeholder="Passkey label (e.g. Laptop Touch ID)"
                        placeholderTextColor={theme.placeholder}
                        value={newPasskeyName}
                        onChangeText={setNewPasskeyName}
                      />
                      <TouchableOpacity
                        style={styles.secondaryActionBtn}
                        onPress={handleAddPasskey}
                        disabled={passkeyBusy}
                      >
                        {passkeyBusy ? (
                          <ActivityIndicator color="#fff" size="small" />
                        ) : (
                          <Text style={styles.secondaryActionBtnText}>+ Add Passkey</Text>
                        )}
                      </TouchableOpacity>
                    </View>
                  ) : (
                    <Text style={styles.mutedNote}>
                      Passkey registration requires a WebAuthn-capable browser.
                    </Text>
                  )}
                </View>

                {/* 2. TOTP 2FA Section — Offline Scannable QR Code + Manual Fallback */}
                <View style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <Text style={styles.sectionTitle}>Option 2: Authenticator App (2FA / TOTP)</Text>
                    <View style={[styles.pill, twoFactorEnabled ? styles.pillGreen : styles.pillSlate]}>
                      <Text style={[styles.pillText, twoFactorEnabled ? styles.pillGreenText : styles.pillSlateText]}>
                        {twoFactorEnabled ? '✓ ENABLED' : 'OFF'}
                      </Text>
                    </View>
                  </View>

                  {!twoFactorEnabled && !setupUri && (
                    <>
                      <Text style={styles.helperText}>
                        Works with any standard 6-digit TOTP app on desktop or phone — Apple Passwords, Bitwarden, 1Password, Microsoft Authenticator, Authy, Google Authenticator, etc. (no Google account needed).
                      </Text>
                      <TextInput
                        style={styles.input}
                        placeholder="Confirm current password"
                        placeholderTextColor={theme.placeholder}
                        secureTextEntry
                        value={totpPassword}
                        onChangeText={setTotpPassword}
                      />
                      <TouchableOpacity
                        style={styles.primaryBtn}
                        onPress={handleStartEnable2FA}
                        disabled={totpBusy}
                      >
                        {totpBusy ? (
                          <ActivityIndicator color="#fff" size="small" />
                        ) : (
                          <Text style={styles.primaryBtnText}>Set Up Authenticator App (QR Code)</Text>
                        )}
                      </TouchableOpacity>
                    </>
                  )}

                  {!twoFactorEnabled && setupUri && (
                    <View style={styles.setupBox}>
                      <Text style={styles.setupStepTitle}>Step 1: Scan QR Code (or Copy Manual Key)</Text>
                      <Text style={styles.helperText}>
                        Scan this locally-generated QR code with any authenticator app or password manager:
                      </Text>
                      <View style={[styles.qrWrapper, { backgroundColor: '#ffffff' }]}>
                        <QrCodeSvg value={setupUri} size={196} />
                      </View>
                      <Text style={[styles.helperText, { marginTop: 8, marginBottom: 4 }]}>
                        Can't scan? Enter this manual secret key (Account: {user?.email}, Issuer: Aildata):
                      </Text>
                      <View style={styles.codeBox}>
                        <Text selectable style={styles.monoCode}>{totpSecret || setupUri}</Text>
                      </View>
                      {Platform.OS === 'web' && (
                        <View style={styles.inlineBtns}>
                          <TouchableOpacity
                            style={styles.smallBtn}
                            onPress={() => copyToClipboard(totpSecret || setupUri, 'setup key')}
                          >
                            <Text style={styles.smallBtnText}>Copy Secret Key</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={styles.smallBtn}
                            onPress={() => copyToClipboard(setupUri, 'otpauth URI')}
                          >
                            <Text style={styles.smallBtnText}>Copy otpauth:// URI</Text>
                          </TouchableOpacity>
                        </View>
                      )}

                      {setupBackupCodes.length > 0 && (
                        <>
                          <Text style={[styles.setupStepTitle, { marginTop: 12 }]}>
                            Step 2: Save Recovery Backup Codes
                          </Text>
                          <Text style={styles.helperText}>
                            Store these single-use codes safely in case you lose access to your authenticator device:
                          </Text>
                          <View style={styles.codeBox}>
                            <Text selectable style={styles.monoCode}>{setupBackupCodes.join('   ')}</Text>
                          </View>
                          {Platform.OS === 'web' && (
                            <TouchableOpacity
                              style={[styles.smallBtn, { alignSelf: 'flex-start', marginBottom: 10 }]}
                              onPress={() => copyToClipboard(setupBackupCodes.join('\n'), 'backup codes')}
                            >
                              <Text style={styles.smallBtnText}>Copy Backup Codes</Text>
                            </TouchableOpacity>
                          )}
                        </>
                      )}

                      <Text style={[styles.setupStepTitle, { marginTop: 12 }]}>
                        Step 3: Enter 6-Digit Verification Code
                      </Text>
                      <TextInput
                        style={styles.input}
                        placeholder="000000"
                        placeholderTextColor={theme.placeholder}
                        keyboardType="number-pad"
                        value={verifyCode}
                        onChangeText={setVerifyCode}
                      />
                      <TouchableOpacity
                        style={styles.primaryBtn}
                        onPress={handleConfirmEnable2FA}
                        disabled={totpBusy}
                      >
                        {totpBusy ? (
                          <ActivityIndicator color="#fff" size="small" />
                        ) : (
                          <Text style={styles.primaryBtnText}>Verify & Activate 2FA</Text>
                        )}
                      </TouchableOpacity>
                    </View>
                  )}

                  {twoFactorEnabled && (
                    <>
                      <Text style={styles.helperText}>
                        Two-factor authentication is active. You will be prompted for a 6-digit code on untrusted devices.
                      </Text>
                      <TextInput
                        style={styles.input}
                        placeholder="Confirm current password to disable 2FA"
                        placeholderTextColor={theme.placeholder}
                        secureTextEntry
                        value={totpPassword}
                        onChangeText={setTotpPassword}
                      />
                      <TouchableOpacity
                        style={styles.dangerBtn}
                        onPress={handleDisable2FA}
                        disabled={totpBusy}
                      >
                        {totpBusy ? (
                          <ActivityIndicator color={theme.dangerText} size="small" />
                        ) : (
                          <Text style={styles.dangerBtnText}>Disable Two-Factor Authentication</Text>
                        )}
                      </TouchableOpacity>
                    </>
                  )}
                </View>

                {/* 3. Active Sessions Section */}
                <View style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <Text style={styles.sectionTitle}>Active Sessions ({sessions.length})</Text>
                    {sessions.length > 1 && (
                      <TouchableOpacity
                        style={styles.smallDangerBtn}
                        onPress={handleRevokeOtherSessions}
                        disabled={sessionsBusy}
                      >
                        <Text style={styles.smallDangerBtnText}>
                          {sessionsBusy ? 'Revoking...' : 'Sign Out Other Devices'}
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                  {sessions.length === 0 ? (
                    <Text style={styles.mutedNote}>Current session active.</Text>
                  ) : (
                    sessions.map((s, idx) => (
                      <View key={s.id || String(idx)} style={styles.listRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.listRowTitle} numberOfLines={1}>
                            {s.userAgent ? s.userAgent.slice(0, 68) : 'Web Session'}
                          </Text>
                          <Text style={styles.listRowMeta}>
                            IP: {s.ipAddress || 'Unknown'}
                            {s.createdAt ? ` • Started ${new Date(s.createdAt).toLocaleString()}` : ''}
                          </Text>
                        </View>
                      </View>
                    ))
                  )}
                </View>
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const baseStyles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 600,
    maxHeight: '90%',
    backgroundColor: '#ffffff',
    borderRadius: 14,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.2,
    shadowRadius: 20,
    elevation: 10,
  },
  modalHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#f2fafb',
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#0f172a',
  },
  modalSubtitle: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  closeBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#e2e8f0',
  },
  closeBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#334155',
  },
  body: {
    flex: 1,
  },
  bodyContent: {
    padding: 20,
    gap: 16,
  },
  successBox: {
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#bbf7d0',
    borderRadius: 8,
    padding: 12,
  },
  successText: {
    color: '#166534',
    fontSize: 13,
  },
  errorBox: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 8,
    padding: 12,
  },
  errorText: {
    color: '#991b1b',
    fontSize: 13,
  },
  section: {
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 10,
    padding: 16,
    backgroundColor: '#ffffff',
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
    gap: 8,
    flexWrap: 'wrap',
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
  },
  helperText: {
    fontSize: 12,
    color: '#475569',
    lineHeight: 18,
    marginBottom: 10,
  },
  pill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
  },
  pillGreen: { backgroundColor: '#dcfce7' },
  pillGreenText: { color: '#166534' },
  pillBlue: { backgroundColor: '#d0f3f8' },
  pillBlueText: { color: '#1c576d' },
  pillSlate: { backgroundColor: '#f1f5f9' },
  pillSlateText: { color: '#475569' },
  pillText: {
    fontSize: 10,
    fontWeight: '700',
  },
  input: {
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#0f172a',
    marginBottom: 10,
  },
  primaryBtn: {
    backgroundColor: '#1c576d',
    borderRadius: 8,
    paddingVertical: 11,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '600',
  },
  dangerBtn: {
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  dangerBtnText: {
    color: '#991b1b',
    fontSize: 13,
    fontWeight: '600',
  },
  setupBox: {
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 12,
    marginTop: 4,
  },
  setupStepTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1e293b',
    marginBottom: 4,
  },
  codeBox: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    padding: 10,
    marginBottom: 8,
  },
  monoCode: {
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
    fontSize: 12,
    color: '#0f172a',
    lineHeight: 18,
  },
  inlineBtns: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 6,
  },
  smallBtn: {
    backgroundColor: '#e2e8f0',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  smallBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1e293b',
  },
  smallDangerBtn: {
    backgroundColor: '#fee2e2',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  smallDangerBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#991b1b',
  },
  listRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    gap: 10,
  },
  listRowTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: '#1e293b',
  },
  listRowMeta: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  addRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    marginTop: 10,
    flexWrap: 'wrap',
  },
  secondaryActionBtn: {
    backgroundColor: '#0f172a',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
    alignItems: 'center',
  },
  secondaryActionBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '600',
  },
  mutedNote: {
    fontSize: 12,
    color: '#64748b',
    fontStyle: 'italic',
  },
  mandatoryBanner: {
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#f59e0b',
    borderRadius: 10,
    padding: 12,
    marginBottom: 14,
  },
  mandatoryBannerTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#92400e',
    marginBottom: 4,
  },
  mandatoryBannerText: {
    fontSize: 12,
    color: '#78350f',
    lineHeight: 18,
  },
  signOutGateBtn: {
    backgroundColor: '#fee2e2',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: '#fca5a5',
  },
  signOutGateBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#991b1b',
  },
  qrWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 10,
  },
});
