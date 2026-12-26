import React, { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, Text, View, TouchableOpacity, ScrollView, SafeAreaView, ActivityIndicator } from 'react-native';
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
import { THEME } from './src/theme/colors';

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
      if (effectiveRole !== 'penpal') {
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

  const handleLoginSuccess = async () => {
    await hydrateSession();
  };

  const handleLogout = async () => {
    setShowSecurityModal(false);
    await logoutUser();
    setIsAuthenticated(false);
    setCurrentUser(null);
  };

  if (checkingSession) {
    return (
      <SafeAreaView style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <StatusBar style="dark" />
        <ActivityIndicator size="large" color={THEME.primary} />
      </SafeAreaView>
    );
  }

  if (!isAuthenticated) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="dark" />
        <AuthView onLoginSuccess={handleLoginSuccess} />
      </SafeAreaView>
    );
  }

  // Mandatory MFA gate across all roles (viewer, analyst, admin)
  if (currentUser && currentUser.mfaEnrolled === false) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="dark" />
        <AccountSecurityModal
          visible={true}
          user={currentUser}
          mandatoryEnrollment={true}
          onClose={() => {}}
          onSignOut={handleLogout}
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
  const canAccessAnalytics = role === 'admin' || role === 'analyst' || role === 'penpal_coordinator';

  const formatRoleLabel = (userRole: string) => {
    if (userRole === 'penpal_coordinator') return 'PENPAL COORDINATOR';
    return userRole.toUpperCase();
  };

  const getRoleBadgeStyle = (userRole: string) => {
    if (userRole === 'admin') return { bg: '#fef2f2', border: '#fca5a5', text: '#991b1b' };
    if (userRole === 'analyst') return { bg: THEME.accent, border: THEME.accentBorder, text: THEME.primary };
    if (userRole === 'penpal_coordinator') return { bg: '#f5f3ff', border: '#c4b5fd', text: '#6d28d9' };
    if (userRole === 'penpal') return { bg: THEME.accentTint, border: THEME.accent, text: THEME.primary };
    return { bg: '#f0fdf4', border: '#bbf7d0', text: '#166534' };
  };

  const roleStyle = getRoleBadgeStyle(role);

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="light" />
      
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.titleContainer}>
          <Text style={styles.title}>Aildata Workspace</Text>
          <Text style={styles.subtitle}>Secure Relational Database & Ingestion Framework</Text>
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
          <TouchableOpacity style={styles.logoutButton} onPress={handleLogout}>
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
        {!isPenpal && activeTab === 'analytics' && canAccessAnalytics && <AnalyticsView onDataChanged={loadData} />}
        {!isPenpal && activeTab === 'spreadsheet' && <SpreadsheetView refreshKey={refreshKey} />}
        {!isPenpal && activeTab === 'import' && canModify && <ImportFileView onImportComplete={loadData} />}
        {!isPenpal && activeTab === 'admin' && isAdmin && (
          <AdminView 
            currentUser={currentUser}
            storageMode={storageMode}
            onDataChanged={async () => {
              await hydrateSession();
              await loadData();
            }}
            onForceRelogin={handleLogout}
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

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: THEME.canvas,
    width: '100%',
    maxWidth: '100%',
  },
  header: {
    paddingHorizontal: 16,
    paddingVertical: 13,
    backgroundColor: THEME.primary,
    borderBottomWidth: 2,
    borderBottomColor: THEME.accent,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
    width: '100%',
    maxWidth: '100%',
  },
  titleContainer: {
    flexShrink: 1,
    minWidth: 180,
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
    color: THEME.textOnPrimary,
  },
  subtitle: {
    fontSize: 12,
    color: THEME.textAccentOnPrimary,
    marginTop: 2,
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
    color: THEME.accent,
    fontSize: 11,
    fontWeight: '600',
  },
  logoutButton: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 16,
  },
  logoutText: {
    color: '#991b1b',
    fontSize: 11,
    fontWeight: '700',
  },
  tabBarContainer: {
    backgroundColor: THEME.surface,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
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
    borderBottomColor: THEME.primary,
    backgroundColor: THEME.accentTint,
  },
  tabText: {
    fontSize: 14,
    fontWeight: '500',
    color: THEME.textMuted,
  },
  activeTabText: {
    color: THEME.primary,
    fontWeight: '700',
  },
  contentContainer: {
    flex: 1,
  },
});
