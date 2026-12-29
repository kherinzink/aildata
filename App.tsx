import React, { useEffect, useMemo, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, Text, View, TouchableOpacity, ScrollView, SafeAreaView, ActivityIndicator, useWindowDimensions } from 'react-native';
import { initializeDatabase, getTableNames, getStorageMode, getCurrentSessionUser, getChangeReports, logoutUser, setUnauthorizedCallback, AuthUser } from './src/services/dataService';
import { SpreadsheetView } from './src/views/SpreadsheetView';
import { DashboardView } from './src/views/DashboardView';
import { ImportFileView } from './src/views/ImportFileView';
import { AddRecordView } from './src/views/AddRecordView';
import { AuthView } from './src/views/AuthView';
import { AdminView } from './src/views/AdminView';
import { AnalyticsView } from './src/views/AnalyticsView';
import { MyPenpalsView } from './src/views/MyPenpalsView';
import { PenpalCoordinatorView } from './src/views/PenpalCoordinatorView';
import { ChangeReportsView } from './src/views/ChangeReportsView';
import { AccountSecurityModal } from './src/components/AccountSecurityModal';
import { ThemeColors } from './src/theme/colors';
import { ThemeProvider, useTheme } from './src/theme/ThemeContext';
import { getRollingBibleQuoteForPageLoad } from './src/assets/bibleQuotes';

export default function App() {
  const [checkingSession, setCheckingSession] = useState<boolean>(true);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [showSecurityModal, setShowSecurityModal] = useState<boolean>(false);

  const hydrateSession = async () => {
    const user = await getCurrentSessionUser();
    if (user) {
      setCurrentUser(user);
      setIsAuthenticated(true);
    } else {
      setCurrentUser(null);
      setIsAuthenticated(false);
    }
    setCheckingSession(false);
  };

  useEffect(() => {
    setUnauthorizedCallback(() => {
      setIsAuthenticated(false);
      setCurrentUser(null);
      setShowSecurityModal(false);
    });
    hydrateSession();
  }, []);

  const handleLoginSuccess = async () => {
    await hydrateSession();
  };

  const handleLogout = async () => {
    setShowSecurityModal(false);
    await logoutUser();
    setIsAuthenticated(false);
    setCurrentUser(null);
  };

  return (
    <ThemeProvider userId={currentUser?.id ?? null}>
      <AppWorkspace
        checkingSession={checkingSession}
        isAuthenticated={isAuthenticated}
        currentUser={currentUser}
        showSecurityModal={showSecurityModal}
        setShowSecurityModal={setShowSecurityModal}
        hydrateSession={hydrateSession}
        onLoginSuccess={handleLoginSuccess}
        onLogout={handleLogout}
      />
    </ThemeProvider>
  );
}

interface AppWorkspaceProps {
  checkingSession: boolean;
  isAuthenticated: boolean;
  currentUser: AuthUser | null;
  showSecurityModal: boolean;
  setShowSecurityModal: (visible: boolean) => void;
  hydrateSession: () => Promise<void>;
  onLoginSuccess: () => Promise<void>;
  onLogout: () => Promise<void>;
}

function AppWorkspace({
  checkingSession,
  isAuthenticated,
  currentUser,
  showSecurityModal,
  setShowSecurityModal,
  hydrateSession,
  onLoginSuccess,
  onLogout,
}: AppWorkspaceProps) {
  const { theme, isDark, toggleTheme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { width: windowWidth } = useWindowDimensions();
  const isMobileViewport = windowWidth < 768;
  const subtitleQuote = useMemo(() => getRollingBibleQuoteForPageLoad(), []);
  const [showMobileQuote, setShowMobileQuote] = useState<boolean>(false);

  const [activeTab, setActiveTab] = useState<'my_penpals' | 'dashboard' | 'penpals' | 'change_reports' | 'analytics' | 'spreadsheet' | 'insert' | 'import' | 'admin'>('dashboard');
  const [dbStatus, setDbStatus] = useState<string>('Initializing...');
  const [storageMode, setStorageMode] = useState<string>('');
  const [tables, setTables] = useState<string[]>([]);
  const [pendingReportsCount, setPendingReportsCount] = useState<number>(0);
  const [refreshKey, setRefreshKey] = useState<number>(0);

  const loadData = async (roleOverride?: string) => {
    try {
      await initializeDatabase();
      setStorageMode(getStorageMode());
      setDbStatus('Connected & Secured');
      const effectiveRole = (roleOverride || currentUser?.role || '').toLowerCase();
      if (effectiveRole === 'admin' || effectiveRole === 'analyst') {
        const tableList = await getTableNames();
        setTables(tableList);
      } else {
        setTables([]);
      }
      if (effectiveRole === 'admin' || effectiveRole === 'analyst') {
        try {
          const repRes = await getChangeReports({ status: 'pending', limit: 1, offset: 0 });
          setPendingReportsCount(repRes.counts?.pending || 0);
        } catch {
          // Non-fatal badge fetch error
        }
      } else {
        setPendingReportsCount(0);
      }
      setRefreshKey(prev => prev + 1);
    } catch (error: any) {
      setDbStatus(`Error: ${error.message}`);
    }
  };

  const mfaEnrolled = currentUser?.mfaEnrolled !== false;

  useEffect(() => {
    if (isAuthenticated && mfaEnrolled) {
      const userRole = (currentUser?.role || 'viewer').toLowerCase();
      if (userRole === 'penpal') {
        setActiveTab('my_penpals');
      } else if (userRole === 'viewer' && activeTab === 'my_penpals') {
        setActiveTab('dashboard');
      }
      loadData(userRole);
    }
  }, [isAuthenticated, mfaEnrolled, currentUser?.role]);

  if (checkingSession) {
    return (
      <SafeAreaView style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <ActivityIndicator size="large" color={theme.primaryText} />
      </SafeAreaView>
    );
  }

  if (!isAuthenticated) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <AuthView onLoginSuccess={onLoginSuccess} />
      </SafeAreaView>
    );
  }

  // Mandatory MFA gate across all 5 roles (penpal, viewer, penpal_coordinator, analyst, admin)
  if (currentUser && currentUser.mfaEnrolled === false) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <AccountSecurityModal
          visible={true}
          user={currentUser}
          mandatoryEnrollment={true}
          onClose={() => {}}
          onSignOut={onLogout}
          onSecurityChanged={hydrateSession}
        />
      </SafeAreaView>
    );
  }

  const role = (currentUser?.role || 'viewer').toLowerCase();
  const isPenpal = role === 'penpal';
  const isViewer = role === 'viewer';
  const isAdmin = role === 'admin';
  const canUseMyPenpals = !isViewer;
  const canModify = role === 'admin' || role === 'analyst';
  const canManagePenpals = role === 'admin' || role === 'analyst' || role === 'penpal_coordinator';
  // Penpal coordinators are scoped to their group(s) and have no cross-cohort analytics
  const canAccessAnalytics = role === 'admin' || role === 'analyst';

  const formatRoleLabel = (userRole: string) => {
    if (userRole === 'penpal_coordinator') return 'PENPAL COORDINATOR';
    return userRole.toUpperCase();
  };

  const getRoleBadgeStyle = (userRole: string) => {
    if (userRole === 'admin') return { bg: theme.dangerBg, border: theme.dangerBorder, text: theme.dangerText };
    if (userRole === 'analyst') return { bg: isDark ? theme.accentSoft : theme.accent, border: theme.accentBorder, text: theme.primaryText };
    if (userRole === 'penpal_coordinator') return { bg: theme.purpleBg, border: theme.purpleBorder, text: theme.purpleText };
    if (userRole === 'penpal') return { bg: theme.accentTint, border: theme.accentBorder, text: theme.primaryText };
    return { bg: theme.successBg, border: theme.successBorder, text: theme.successText };
  };

  const roleStyle = getRoleBadgeStyle(role);

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="light" />
      
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.titleContainer}>
          <Text style={styles.title}>Abide In Love - Database</Text>
          {isMobileViewport ? (
            <View style={styles.mobileSubtitleWrap}>
              <View style={styles.mobileSubtitleRow}>
                <Text style={styles.subtitle}>Uplifting Immigrants</Text>
                <TouchableOpacity
                  style={styles.quoteToggleBtn}
                  onPress={() => setShowMobileQuote(prev => !prev)}
                  accessibilityRole="button"
                  accessibilityLabel={showMobileQuote ? 'Hide scripture quote' : 'Show scripture quote'}
                >
                  <Text style={styles.quoteToggleText}>
                    {showMobileQuote ? '▾ Hide quote' : '▸ Quote'}
                  </Text>
                </TouchableOpacity>
              </View>
              {showMobileQuote && (
                <Text style={styles.subtitle}>
                  <Text style={styles.subtitleQuote}>"{subtitleQuote.text}"</Text>
                  {' - '}
                  <Text style={styles.subtitleReference}>{subtitleQuote.reference}</Text>
                </Text>
              )}
            </View>
          ) : (
            <Text style={styles.subtitle}>
              Uplifting Immigrants -{' '}
              <Text style={styles.subtitleQuote}>"{subtitleQuote.text}"</Text>
              {' - '}
              <Text style={styles.subtitleReference}>{subtitleQuote.reference}</Text>
            </Text>
          )}
        </View>
        <View style={styles.headerRight}>
          {currentUser?.email && (
            <TouchableOpacity
              style={[styles.userBadge, { backgroundColor: roleStyle.bg, borderColor: roleStyle.border }]}
              onPress={() => setShowSecurityModal(true)}
              accessibilityRole="button"
              accessibilityLabel="Account & Security Settings"
            >
              <Text style={[styles.userText, { color: roleStyle.text }]} numberOfLines={1}>
                👤 {currentUser.name || currentUser.email} • {formatRoleLabel(role)}
              </Text>
            </TouchableOpacity>
          )}
          <View style={styles.badge}>
            <Text style={styles.badgeText}>
              {dbStatus.includes('Connected') ? '● Connected' : dbStatus} | {storageMode || 'D1'}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.themeToggleButton}
            onPress={toggleTheme}
            accessibilityRole="button"
            accessibilityLabel={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          >
            <Text style={styles.themeToggleText}>{isDark ? '☀️ Light' : '🌙 Dark'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.logoutButton} onPress={onLogout}>
            <Text style={styles.logoutText}>Sign Out</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Navigation Tabs */}
      <View style={styles.tabBarContainer}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabBarScroll}
        >
          {isPenpal ? (
            <>
              <TouchableOpacity
                style={[styles.tab, activeTab === 'my_penpals' && styles.activeTab]}
                onPress={() => {
                  setActiveTab('my_penpals');
                  loadData('penpal');
                }}
              >
                <Text style={[styles.tabText, activeTab === 'my_penpals' && styles.activeTabText]}>✉️ My Penpals</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.tab, activeTab === 'dashboard' && styles.activeTab]}
                onPress={() => {
                  setActiveTab('dashboard');
                  loadData('penpal');
                }}
              >
                <Text style={[styles.tabText, activeTab === 'dashboard' && styles.activeTabText]}>📈 Dashboard</Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <TouchableOpacity 
                style={[styles.tab, activeTab === 'dashboard' && styles.activeTab]} 
                onPress={() => {
                  setActiveTab('dashboard');
                  loadData();
                }}
              >
                <Text style={[styles.tabText, activeTab === 'dashboard' && styles.activeTabText]}>📈 Dashboard</Text>
              </TouchableOpacity>

              {canUseMyPenpals && (
                <TouchableOpacity
                  style={[styles.tab, activeTab === 'my_penpals' && styles.activeTab]}
                  onPress={() => {
                    setActiveTab('my_penpals');
                    loadData();
                  }}
                >
                  <Text style={[styles.tabText, activeTab === 'my_penpals' && styles.activeTabText]}>✉️ My Penpals</Text>
                </TouchableOpacity>
              )}

              {canManagePenpals && (
                <TouchableOpacity
                  style={[styles.tab, activeTab === 'penpals' && styles.activeTab]}
                  onPress={() => {
                    setActiveTab('penpals');
                    loadData();
                  }}
                >
                  <Text style={[styles.tabText, activeTab === 'penpals' && styles.activeTabText]}>🤝 Penpal Coord</Text>
                </TouchableOpacity>
              )}

              {canModify && (
                <TouchableOpacity
                  style={[styles.tab, activeTab === 'change_reports' && styles.activeTab]}
                  onPress={() => {
                    setActiveTab('change_reports');
                    loadData();
                  }}
                >
                  <Text style={[styles.tabText, activeTab === 'change_reports' && styles.activeTabText]}>
                    📝 Change Reports{pendingReportsCount > 0 ? ` (${pendingReportsCount})` : ''}
                  </Text>
                </TouchableOpacity>
              )}

              {canAccessAnalytics && (
                <TouchableOpacity 
                  style={[styles.tab, activeTab === 'analytics' && styles.activeTab]} 
                  onPress={() => setActiveTab('analytics')}
                >
                  <Text style={[styles.tabText, activeTab === 'analytics' && styles.activeTabText]}>🔬 Analytics</Text>
                </TouchableOpacity>
              )}

              <TouchableOpacity 
                style={[styles.tab, activeTab === 'spreadsheet' && styles.activeTab]} 
                onPress={() => {
                  setActiveTab('spreadsheet');
                  loadData();
                }}
              >
                <Text style={[styles.tabText, activeTab === 'spreadsheet' && styles.activeTabText]}>📊 Spreadsheet Grid</Text>
              </TouchableOpacity>

              {canModify && (
                <TouchableOpacity 
                  style={[styles.tab, activeTab === 'import' && styles.activeTab]} 
                  onPress={() => setActiveTab('import')}
                >
                  <Text style={[styles.tabText, activeTab === 'import' && styles.activeTabText]}>📂 Import File</Text>
                </TouchableOpacity>
              )}

              {canModify && (
                <TouchableOpacity 
                  style={[styles.tab, activeTab === 'insert' && styles.activeTab]} 
                  onPress={() => setActiveTab('insert')}
                >
                  <Text style={[styles.tabText, activeTab === 'insert' && styles.activeTabText]}>➕ Add Record</Text>
                </TouchableOpacity>
              )}

              {isAdmin && (
                <TouchableOpacity 
                  style={[styles.tab, activeTab === 'admin' && styles.activeTab]} 
                  onPress={() => {
                    setActiveTab('admin');
                    loadData();
                  }}
                >
                  <Text style={[styles.tabText, activeTab === 'admin' && styles.activeTabText]}>🛡️ Admin</Text>
                </TouchableOpacity>
              )}
            </>
          )}
        </ScrollView>
      </View>

      {/* Active View Content */}
      <View style={styles.contentContainer}>
        {canUseMyPenpals && activeTab === 'my_penpals' && (
          <MyPenpalsView currentUser={currentUser} refreshKey={refreshKey} />
        )}
        {activeTab === 'dashboard' && (
          <DashboardView 
            refreshKey={refreshKey}
            storageMode={storageMode} 
            tables={tables} 
            currentUser={currentUser} 
            onDataChanged={loadData} 
          />
        )}
        {!isPenpal && activeTab === 'penpals' && canManagePenpals && (
          <PenpalCoordinatorView refreshKey={refreshKey} onDataChanged={loadData} />
        )}
        {!isPenpal && activeTab === 'change_reports' && canModify && (
          <ChangeReportsView refreshKey={refreshKey} onDataChanged={loadData} />
        )}
        {!isPenpal && activeTab === 'analytics' && canAccessAnalytics && <AnalyticsView onDataChanged={loadData} isAdmin={isAdmin} />}
        {!isPenpal && activeTab === 'spreadsheet' && <SpreadsheetView refreshKey={refreshKey} />}
        {!isPenpal && activeTab === 'import' && canModify && <ImportFileView onImportComplete={loadData} isAdmin={isAdmin} />}
        {!isPenpal && activeTab === 'admin' && isAdmin && (
          <AdminView 
            currentUser={currentUser}
            storageMode={storageMode}
            onDataChanged={async () => {
              await hydrateSession();
              await loadData();
            }}
            onForceRelogin={onLogout}
          />
        )}
        {!isPenpal && activeTab === 'insert' && canModify && (
          <AddRecordView
            onRecordSaved={async (navigateToGrid) => {
              await loadData();
              if (navigateToGrid) {
                setActiveTab('spreadsheet');
              }
            }}
          />
        )}
      </View>

      <AccountSecurityModal
        visible={showSecurityModal}
        user={currentUser}
        onClose={() => setShowSecurityModal(false)}
        onSecurityChanged={async () => {
          await hydrateSession();
          setRefreshKey(prev => prev + 1);
        }}
      />
    </SafeAreaView>
  );
}

const createStyles = (theme: ThemeColors) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.canvas,
      width: '100%',
      maxWidth: '100%',
    },
    header: {
      paddingHorizontal: 16,
      paddingVertical: 13,
      backgroundColor: theme.headerBg,
      borderBottomWidth: 2,
      borderBottomColor: theme.headerBorder,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 10,
      width: '100%',
      maxWidth: '100%',
    },
    titleContainer: {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 260,
      minWidth: 220,
    },
    headerRight: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
      flexShrink: 1,
    },
    title: {
      fontSize: 20,
      fontWeight: 'bold',
      color: theme.textOnPrimary,
    },
    subtitle: {
      fontSize: 12,
      lineHeight: 17,
      color: theme.textAccentOnPrimary,
      marginTop: 3,
    },
    subtitleQuote: {
      fontStyle: 'italic',
    },
    subtitleReference: {
      fontWeight: '600',
    },
    mobileSubtitleWrap: {
      marginTop: 3,
      gap: 4,
    },
    mobileSubtitleRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: 8,
    },
    quoteToggleBtn: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 10,
      backgroundColor: 'rgba(180, 237, 244, 0.14)',
      borderWidth: 1,
      borderColor: 'rgba(180, 237, 244, 0.35)',
    },
    quoteToggleText: {
      color: theme.textAccentOnPrimary,
      fontSize: 10,
      fontWeight: '700',
    },
    userBadge: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 16,
      borderWidth: 1,
      maxWidth: 220,
    },
    userText: {
      fontSize: 11,
      fontWeight: '700',
    },
    badge: {
      backgroundColor: 'rgba(180, 237, 244, 0.16)',
      borderWidth: 1,
      borderColor: 'rgba(180, 237, 244, 0.45)',
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 16,
    },
    badgeText: {
      color: theme.accent,
      fontSize: 11,
      fontWeight: '600',
    },
    themeToggleButton: {
      backgroundColor: 'rgba(180, 237, 244, 0.18)',
      borderWidth: 1,
      borderColor: theme.headerBorder,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 16,
    },
    themeToggleText: {
      color: theme.textOnPrimary,
      fontSize: 11,
      fontWeight: '700',
    },
    logoutButton: {
      backgroundColor: theme.dangerBg,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 16,
    },
    logoutText: {
      color: theme.dangerText,
      fontSize: 11,
      fontWeight: '700',
    },
    tabBarContainer: {
      backgroundColor: theme.surface,
      borderBottomWidth: 1,
      borderBottomColor: theme.border,
      width: '100%',
      maxWidth: '100%',
    },
    tabBarScroll: {
      flexDirection: 'row',
      paddingHorizontal: 8,
      alignItems: 'center',
    },
    tab: {
      paddingVertical: 12,
      paddingHorizontal: 14,
      marginRight: 4,
      borderBottomWidth: 3,
      borderBottomColor: 'transparent',
    },
    activeTab: {
      borderBottomColor: theme.isDark ? theme.headerBorder : theme.primary,
      backgroundColor: theme.accentTint,
    },
    tabText: {
      fontSize: 14,
      fontWeight: '500',
      color: theme.textMuted,
    },
    activeTabText: {
      color: theme.primaryText,
      fontWeight: '700',
    },
    contentContainer: {
      flex: 1,
      minHeight: 0,
    },
  });
